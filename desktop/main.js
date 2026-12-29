// SnS PoS Windows desktop application.
// The app starts its own local server and SQLite database inside this machine.
// No browser, hosted website, Cloudflare Worker, or internet connection is used.
import { app, BrowserWindow, Menu, dialog, shell, ipcMain, net } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startLocalServer } from './local/server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function readEdition() {
  if (process.env.SNS_EDITION === 'admin') return 'admin';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    if (pkg.edition === 'admin') return 'admin';
    if (pkg.edition === 'test') return 'test';
    return 'user';
  } catch {
    return 'user';
  }
}

const edition = readEdition();
const isAdmin = edition === 'admin';
const isTest = edition === 'test';
const appTitle = isAdmin ? 'SnS PoS Admin' : isTest ? 'SnS PoS Test' : 'SnS PoS';

let mainWindow = null;
let localServer = null;
let serverClosed = false;
let printAgentProcess = null;
let agentRestartAttempts = 0;
let agentRestartTimer = null;
let agentManualStop = false;
let agentDataDir = null;
let agentPort = null;

// Native message boxes and the hidden print window can leave the POS window
// without keyboard focus on Windows. Put focus back so typed forms keep working.
function focusMain() {
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible() || mainWindow.isMinimized()) return;
  try { mainWindow.focus(); mainWindow.webContents.focus(); } catch { /* ignore */ }
}

function resolveDataDir() {
  if (process.env.SNS_DATA_DIR) return process.env.SNS_DATA_DIR;
  const candidates = [];
  if (process.platform === 'win32') {
    const folder = isTest ? 'SnS PoS Test' : 'SnS PoS';
    candidates.push(path.join(process.env.ProgramData || 'C:\\ProgramData', folder));
  }
  candidates.push(path.join(app.getPath('userData'), 'data'));
  for (const candidate of candidates) {
    try {
      fs.mkdirSync(candidate, { recursive: true });
      fs.accessSync(candidate, fs.constants.W_OK);
      return candidate;
    } catch { /* try next location */ }
  }
  return path.join(app.getPath('userData'), 'data');
}

function buildMenu() {
  const template = [
    {
      label: '&File',
      submenu: [
        { label: 'Exit', accelerator: 'Alt+F4', role: 'quit' },
      ],
    },
    {
      label: '&Edit',
      submenu: [
        { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
      ],
    },
    {
      label: '&View',
      submenu: [
        { role: 'reload' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { role: 'resetzoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
      ],
    },
    {
      label: '&Help',
      submenu: [
        {
          label: `About ${appTitle}`,
          click: async () => {
            await dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: `About ${appTitle}`,
              message: `${appTitle} ${app.getVersion()}`,
              detail: `Offline supermarket point of sale.\nAll sales, stock, reports and backups are stored on this computer.${isTest ? '\nTest edition: no sign-in is needed.' : ''}`,
              buttons: ['OK'],
            });
            focusMain();
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- Windows printers ----------
// Electron reads the printers installed in Windows Control Panel. We rank them
// so the receipt printer is offered first and its state is shown in the list.
const LABEL_RE = /(label|zebra|zdesigner|zd[0-9]{2,3}|gk420|gt800|gx[0-9]{3}|godex|argox|datamax|dymo|brother\s*ql|ql-?[0-9]{3}|tsc\b|barcode|sticker|slp[-\s]?[a-z0-9])/i;
const RECEIPT58_RE = /(58\s*mm|58mm|rp58|xp-?58|tm-?m10|mobile\s*printer|portable)/i;
const RECEIPT80_RE = /(80\s*mm|80mm|receipt|thermal|\bpos\b|epson|tm[- ]?[a-z]|xprinter|xp-?|rongta|rp80|gprinter|gp-?80|bixolon|srp-?|sunmi|\bstar\b|tsp\d|citizen|ct-?s|zebra|godex)/i;
const A4_RE = /(a4|laser|office|pdf|inkjet|deskjet|pixma|laserjet|officejet|onenote|xps|fax)/i;

function rankPrinter(p) {
  const text = `${p.name || ''} ${p.displayName || ''} ${p.description || ''}`;
  const opts = p.options || {};
  const accepting = String(opts['printer-is-accepting-jobs'] ?? 'true').toLowerCase() !== 'false';
  const state = String(opts['printer-state'] ?? '').toLowerCase();
  const stopped = state === 'stopped' || state === '5';
  const active = accepting && !stopped;
  let kind = 'other';
  if (LABEL_RE.test(text)) kind = 'label';
  else if (RECEIPT58_RE.test(text)) kind = '58';
  else if (RECEIPT80_RE.test(text)) kind = '80';
  else if (A4_RE.test(text)) kind = 'a4';
  let score = kind === 'label' ? 55 : kind === '80' ? 60 : kind === '58' ? 40 : kind === 'a4' ? 10 : 0;
  if (/receipt|thermal|\bpos\b/i.test(text)) score += 20;
  if (/epson|xprinter|rongta|gprinter|bixolon|sunmi|star/i.test(text)) score += 10;
  if (p.isDefault) score += 15;
  score += active ? 20 : -30;
  return {
    name: p.name,
    displayName: p.displayName || p.name,
    description: p.description || '',
    isDefault: !!p.isDefault,
    active,
    kind,
    score,
  };
}

// ---------- Built-in print agent ----------
// The desktop app ships the SnS Print Agent and starts it automatically, so
// users never install Node.js, copy files, or enter a pairing token by hand.
function agentConfigPath(dataDir) {
  return path.join(dataDir, 'print-agent', 'config.json');
}
function ensureAgentConfig(dataDir, port) {
  const dir = path.join(dataDir, 'print-agent');
  fs.mkdirSync(dir, { recursive: true });
  const configPath = path.join(dir, 'config.json');
  let config = null;
  try { config = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch { config = null; }
  if (!config || !config.token || String(config.token).length < 16) {
    const bytes = crypto.randomBytes(24);
    const token = Buffer.from(bytes).toString('hex');
    const origins = new Set([
      'https://sns-pos.obiz.workers.dev',
      'http://localhost:3000', 'http://127.0.0.1:3000',
      'http://localhost:47821', 'http://127.0.0.1:47821',
      'http://localhost:47822', 'http://127.0.0.1:47822',
      'http://localhost:47823', 'http://127.0.0.1:47823',
      `http://localhost:${port}`, `http://127.0.0.1:${port}`,
    ]);
    config = {
      host: '127.0.0.1',
      port: 17890,
      token,
      allowedOrigins: [...origins],
      printerTimeoutMs: 8000,
      stateFile: path.join(dir, 'printed-jobs.json'),
    };
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  } else {
    // Keep the local origin list up to date after upgrades.
    const origins = new Set(config.allowedOrigins || []);
    origins.add(`http://localhost:${port}`);
    origins.add(`http://127.0.0.1:${port}`);
    origins.add('http://localhost:47821'); origins.add('http://127.0.0.1:47821');
    origins.add('http://localhost:47823'); origins.add('http://127.0.0.1:47823');
    config.allowedOrigins = [...origins];
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  }
  return { config, configPath, url: 'http://127.0.0.1:17890', token: config.token };
}
function scheduleAgentRestart() {
  if (agentManualStop || agentRestartTimer) return;
  const delay = Math.min(30000, 1000 * Math.pow(2, Math.min(agentRestartAttempts, 5)));
  agentRestartAttempts += 1;
  console.log(`Print agent will restart in ${delay} ms (attempt ${agentRestartAttempts}).`);
  agentRestartTimer = setTimeout(() => {
    agentRestartTimer = null;
    if (agentManualStop) return;
    spawnPrintAgent();
  }, delay);
}

function spawnPrintAgent() {
  if (agentManualStop) return null;
  if (printAgentProcess && !printAgentProcess.killed) return printAgentProcess;
  let configPath;
  try {
    const ensured = ensureAgentConfig(agentDataDir, agentPort);
    configPath = ensured.configPath;
  } catch (e) {
    console.error('Print agent config error:', e?.message || e);
    scheduleAgentRestart();
    return null;
  }
  const agentScript = path.join(__dirname, 'agent', 'sns-print-agent.mjs');
  if (!fs.existsSync(agentScript)) {
    console.error('Print agent script is missing:', agentScript);
    return null;
  }
  try {
    const child = spawn(process.execPath, [agentScript, '--config', configPath], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: false,
    });
    printAgentProcess = child;
    child.stdout?.on('data', (d) => console.log('[print-agent]', String(d).trim()));
    child.stderr?.on('data', (d) => console.error('[print-agent]', String(d).trim()));
    // Reset the backoff once the agent has stayed up for 30 seconds.
    const stableTimer = setTimeout(() => { agentRestartAttempts = 0; }, 30000);
    child.on('exit', (code) => {
      clearTimeout(stableTimer);
      console.log('Print agent exited with code', code);
      printAgentProcess = null;
      if (!agentManualStop) scheduleAgentRestart();
    });
    child.on('error', (e) => {
      console.error('Print agent spawn error:', e?.message || e);
      printAgentProcess = null;
      if (!agentManualStop) scheduleAgentRestart();
    });
    return child;
  } catch (e) {
    console.error('Could not start print agent:', e?.message || e);
    scheduleAgentRestart();
    return null;
  }
}

function startPrintAgent(dataDir, port) {
  agentDataDir = dataDir;
  agentPort = port;
  agentManualStop = false;
  if (agentRestartTimer) { clearTimeout(agentRestartTimer); agentRestartTimer = null; }
  return spawnPrintAgent();
}
function stopPrintAgent() {
  agentManualStop = true;
  if (agentRestartTimer) { clearTimeout(agentRestartTimer); agentRestartTimer = null; }
  if (printAgentProcess && !printAgentProcess.killed) {
    try { printAgentProcess.kill(); } catch { /* ignore */ }
  }
  printAgentProcess = null;
}

function registerDesktopIpc() {
  ipcMain.handle('sns:printers', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, printers: [], error: 'The POS window is not ready.' };
    try {
      const raw = await mainWindow.webContents.getPrintersAsync();
      const printers = raw.map(rankPrinter).sort((a, b) => b.score - a.score || a.displayName.localeCompare(b.displayName));
      let recommended = '';
      const bestReceipt = printers.find((p) => p.active && (p.kind === '80' || p.kind === '58'));
      const bestAny = printers.find((p) => p.active && p.kind !== 'a4') || printers.find((p) => p.active);
      recommended = (bestReceipt || bestAny || {}).name || '';
      return { ok: true, printers: printers.map((p) => ({ ...p, recommended: p.name === recommended })) };
    } catch (error) {
      return { ok: false, printers: [], error: error?.message || String(error) };
    }
  });

  ipcMain.handle('sns:print-html', async (_event, payload = {}) => {
    const html = String(payload.html || '');
    if (!html) return { ok: false, error: 'Nothing to print.' };
    const widthMm = Number(payload.widthMm) || 80;
    const heightMm = Number(payload.heightMm) || 0;
    const requestedPageSize = payload.pageSize || null;
    const jobKind = ['receipt', 'report', 'label'].includes(payload.jobKind) ? payload.jobKind : '';
    const contentPx = Math.max(120, Math.round((widthMm * 96) / 25.4));
    let deviceName = String(payload.deviceName || '');
    // Keep label jobs and receipt/report jobs on separate printers. Never send a
    // label roll to the receipt printer, and never send a receipt to a label printer.
    let ranked = [];
    if (jobKind && mainWindow && !mainWindow.isDestroyed()) {
      try {
        const raw = await mainWindow.webContents.getPrintersAsync();
        ranked = raw.map(rankPrinter).sort((a, b) => b.score - a.score || a.displayName.localeCompare(b.displayName));
      } catch { /* keep the explicit printer name */ }
    }
    if (jobKind === 'label') {
      const chosen = ranked.find((p) => p.name === deviceName);
      if (!deviceName) {
        const labels = ranked.filter((p) => p.active && p.kind === 'label');
        if (labels.length === 1) deviceName = labels[0].name;
        else return labels.length
          ? { ok: false, code: 'choose_label_printer', error: 'Choose a label printer in the Label designer.' }
          : { ok: false, code: 'no_label_printer', error: 'No label printer found. Install the label printer driver in Windows.' };
      } else if (chosen && (chosen.kind === '80' || chosen.kind === '58')) {
        return { ok: false, code: 'label_needs_label_printer', error: 'The selected printer is a receipt printer. Choose a label printer in the Label designer.' };
      }
    } else if (jobKind) {
      const chosen = ranked.find((p) => p.name === deviceName);
      if (chosen && chosen.kind === 'label') {
        return { ok: false, code: 'receipt_needs_receipt_printer', error: 'The selected printer is a label printer. Choose a receipt printer in Settings > Printers.' };
      }
      if (!deviceName) {
        // Pick a receipt printer, not a label printer, PDF printer or random Windows default.
        const best = ranked.find((p) => p.active && (p.kind === '80' || p.kind === '58'));
        if (best) deviceName = best.name;
      }
    } else if (!deviceName && mainWindow && !mainWindow.isDestroyed()) {
      try {
        const raw = await mainWindow.webContents.getPrintersAsync();
        ranked = raw.map(rankPrinter).sort((a, b) => b.score - a.score);
        const best = ranked.find((p) => p.active && (p.kind === '80' || p.kind === '58'));
        if (best) deviceName = best.name;
      } catch { /* use the Windows default printer */ }
    }
    const wasFocused = !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused();
    const win = new BrowserWindow({
      // Keep the hidden window wider than the 720px mobile CSS breakpoint, while
      // the print page keeps its real paper width. Screen measurement then matches
      // the desktop print layout, so thermal page height is correct.
      width: Math.max(contentPx, 820),
      height: 1200,
      useContentSize: true,
      frame: false,
      show: false,
      focusable: false,
      skipTaskbar: true,
      title: 'SnS PoS print',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
    });
    win.setMenuBarVisibility(false);
    const tmpFile = path.join(app.getPath('temp'), `sns-print-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
    try {
      // Write a temp file instead of a data URL so long label rolls also print.
      fs.writeFileSync(tmpFile, html, 'utf8');
      await win.loadFile(tmpFile);
      // Wait for the receipt font and images so the printout does not use a fallback box.
      await Promise.race([
        win.webContents.executeJavaScript("(async () => { const images = Array.from(document.images); await Promise.all(images.map((img) => img.complete ? Promise.resolve() : new Promise((done) => { img.addEventListener('load', done, { once: true }); img.addEventListener('error', done, { once: true }); }))); if (document.fonts && document.fonts.ready) await document.fonts.ready; return true; })()").catch(() => true),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 150));
      // Measure the page at the real paper width. A receipt must use its full
      // height, otherwise the printer shrinks or clips it into a small slip.
      // Measure the printed element, not documentElement: the hidden window is
      // 1200px tall, so documentElement.scrollHeight is always at least that tall.
      const measuredMm = await win.webContents.executeJavaScript(
        "(() => { const el = document.querySelector('#modal-root > .receipt') || document.querySelector('#modal-root > *') || document.body; if (!el) return 0; const r = el.getBoundingClientRect(); return Math.ceil(Math.max(el.scrollHeight || 0, r.height || 0) * 25.4 / 96); })()",
      ).catch(() => 0);
      let pageSize = requestedPageSize;
      if (!pageSize) {
        if (widthMm === 210) pageSize = 'A4';
        else {
          // The standalone print document is measured at the real printed width
          // after fonts load. Prefer that height; heightMm is only a fallback.
          const need = Math.max(Number(measuredMm) > 0 ? Number(measuredMm) : heightMm, 0) + 2;
          if (need > 0) pageSize = { width: Math.round(widthMm * 1000), height: Math.round(Math.min(3000, need) * 1000) };
        }
      } else if (typeof pageSize === 'object') {
        pageSize = { width: Math.round(Number(pageSize.width)), height: Math.round(Number(pageSize.height)) };
      }
      const options = {
        silent: true,
        printBackground: true,
        // The print HTML adds safe margins for each paper size (80mm, 58mm, A4,
        // labels), so @page margins are not needed and never fight the driver.
        margins: { marginType: 'none', top: 0, bottom: 0, left: 0, right: 0 },
        scaleFactor: 100,
        ...(deviceName ? { deviceName } : {}),
      };
      if (pageSize && typeof pageSize === 'object') {
        options.pageSize = pageSize;
      } else if (typeof pageSize === 'string' && pageSize) {
        options.pageSize = pageSize;
      } else {
        // Thermal drivers keep their own configured roll size.
        options.usePrinterDefaultPageSize = true;
      }
      const result = await new Promise((resolve) => {
        let settled = false;
        const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
        const timer = setTimeout(() => finish({ ok: false, error: 'The printer did not respond in time.' }), 20000);
        win.webContents.print(
          options,
          (success, failureReason) => {
            clearTimeout(timer);
            if (success) finish({ ok: true });
            else finish({ ok: false, error: failureReason || 'The printer did not accept the job.' });
          },
        );
      });
      return result;
    } catch (error) {
      return { ok: false, error: error?.message || String(error) };
    } finally {
      if (!win.isDestroyed()) win.destroy();
      try { fs.rmSync(tmpFile, { force: true }); } catch { /* ignore */ }
      // The hidden print window must never leave the forms without keyboard focus.
      if (wasFocused) focusMain();
    }
  });

  // Expose the auto-started print agent address and token to the POS page so it
  // can pair itself without any manual setup.
  ipcMain.handle('sns:agent-config', async () => {
    try {
      const dataDir = resolveDataDir();
      const info = ensureAgentConfig(dataDir, Number(process.env.SNS_PORT) || 47821);
      return { ok: true, url: info.url, token: info.token };
    } catch (e) {
      return { ok: false, error: e?.message || String(e) };
    }
  });
}

function createWindow(baseUrl) {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    title: appTitle,
    backgroundColor: '#0E2B2D',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      devTools: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });
  mainWindow = win;
  win.once('ready-to-show', () => {
    win.maximize();
    win.show();
    win.focus();
  });
  win.on('closed', () => { mainWindow = null; });
  // Windows shutdown/logoff does not always reach will-quit. Save a backup now.
  win.on('session-end', () => {
    try { localServer?.createBackup('shutdown'); } catch { /* never block shutdown */ }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:\/\/|mailto:)/i.test(url) && !url.startsWith(baseUrl)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(baseUrl)) {
      event.preventDefault();
      if (/^(https?:\/\/|mailto:)/i.test(url)) shell.openExternal(url);
    }
  });
  win.loadURL(baseUrl);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      focusMain();
    }
  });

  app.whenReady().then(async () => {
    app.setAppUserModelId(isAdmin ? 'com.snspos.admin' : isTest ? 'com.snspos.test' : 'com.snspos.user');
    buildMenu();
    registerDesktopIpc();
    try {
      const dataDir = resolveDataDir();
      // A fixed local port keeps the browser storage (chosen printer, print mode,
      // language and saved layout) after the app is closed and opened again.
      const preferredPort = Number(process.env.SNS_PORT) || (isAdmin ? 47822 : isTest ? 47823 : 47821);
      // Start the built-in print agent so network printers work without setup.
      startPrintAgent(dataDir, preferredPort);
      localServer = await startLocalServer({
        dataDir,
        publicDir: path.join(__dirname, 'public'),
        port: preferredPort,
        adminOnly: isAdmin,
        noLogin: isTest || process.env.SNS_NO_LOGIN === '1',
        onlineLock: !isTest && !isAdmin && process.env.SNS_NO_LOGIN !== '1',
        netFetch: (url, init) => net.fetch(url, init),
      });
      createWindow(`http://127.0.0.1:${localServer.port}/`);
    } catch (error) {
      dialog.showErrorBox(`${appTitle} could not start`, `The local POS server could not start.\n\n${error?.message || error}`);
      app.quit();
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && localServer) {
      createWindow(`http://127.0.0.1:${localServer.port}/`);
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('will-quit', (event) => {
    stopPrintAgent();
    if (localServer && !serverClosed) {
      event.preventDefault();
      serverClosed = true;
      localServer.close().finally(() => app.quit());
    }
  });
}
