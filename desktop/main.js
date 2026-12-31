// SnS PoS Windows desktop application.
// The app starts its own local server and SQLite database inside this machine.
// No browser, hosted website, Cloudflare Worker, or internet connection is used.
import { app, BrowserWindow, Menu, dialog, shell, ipcMain, net } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { startLocalServer } from './local/server.js';
import { startPrintAgent } from './agent/sns-print-agent.mjs';
import { rankPrinters, routePrintJob } from './printer-rules.js';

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
// Keep the user edition on its existing profile folder, but give the admin and
// test editions their own browser storage and single-instance lock. Without
// this, launching one edition while another runs only focuses the open window,
// and the editions share the chosen printer, language and saved drafts.
if (isAdmin || isTest) {
  try { app.setPath('userData', path.join(app.getPath('appData'), appTitle)); } catch { /* keep default */ }
}

let mainWindow = null;
let localServer = null;
let serverClosed = false;
let printAgent = null;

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
    // Each edition keeps its own database and backups, so the admin app can
    // never open or restore the shop computer's live data by accident.
    const folder = isAdmin ? 'SnS PoS Admin' : isTest ? 'SnS PoS Test' : 'SnS PoS';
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

// The print agent runs inside the desktop app. The token is created once and
// kept in the local data folder, so the user never installs or pairs it.
function readPrintAgentConfig(dataDir) {
  const configDir = path.join(dataDir, 'config');
  const configPath = path.join(configDir, 'print-agent.json');
  const stateFile = path.join(configDir, 'print-agent-jobs.json');
  let token = '';
  try {
    const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (typeof saved?.token === 'string' && saved.token.length >= 16) token = saved.token;
  } catch { /* first run */ }
  if (!token) {
    token = crypto.randomBytes(24).toString('hex');
    try {
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(configPath, JSON.stringify({ host: '127.0.0.1', port: 17890, token }, null, 2));
    } catch { /* the agent still runs for this session */ }
  }
  return { host: '127.0.0.1', port: 17890, token, stateFile };
}

async function startEmbeddedPrintAgent(dataDir) {
  const cfg = readPrintAgentConfig(dataDir);
  return startPrintAgent({
    host: cfg.host,
    port: cfg.port,
    token: cfg.token,
    stateFile: cfg.stateFile,
    portFallback: true,
    allowedOrigins: [
      'https://sns-pos.obiz.workers.dev',
      'http://127.0.0.1:47821', 'http://localhost:47821',
      'http://127.0.0.1:47822', 'http://localhost:47822',
      'http://127.0.0.1:47823', 'http://localhost:47823',
    ],
    printerTimeoutMs: 8000,
  });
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
// Electron reads the printers installed in Windows Control Panel. Ranking and
// routing live in printer-rules.js so they can be tested without Electron.

function registerDesktopIpc() {
  // Preload reads this once to hand the built-in agent address and token to
  // the POS page. No token entry or separate install is needed on Windows.
  ipcMain.on('sns:print-agent-config', (event) => {
    event.returnValue = printAgent
      ? { url: printAgent.url, token: printAgent.token }
      : { url: '', token: '' };
  });

  ipcMain.handle('sns:printers', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, printers: [], error: 'The POS window is not ready.' };
    try {
      const printers = rankPrinters(await mainWindow.webContents.getPrintersAsync());
      let recommended = '';
      const bestReceipt = printers.find((p) => p.active && (p.kind === '80' || p.kind === '58'));
      const bestAny = printers.find((p) => p.active && p.kind !== 'a4' && p.kind !== 'label');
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
    const jobKind = ['receipt', 'report', 'label', 'a4'].includes(payload.jobKind) ? payload.jobKind : '';
    const contentPx = Math.max(120, Math.round((widthMm * 96) / 25.4));
    let deviceName = String(payload.deviceName || '');
    // Any selected printer is allowed. Only automatic choice prefers a printer
    // that matches the job type.
    let ranked = [];
    if (jobKind && mainWindow && !mainWindow.isDestroyed()) {
      try { ranked = rankPrinters(await mainWindow.webContents.getPrintersAsync()); }
      catch { /* keep the explicit printer name */ }
    }
    if (jobKind) {
      const route = routePrintJob(jobKind, ranked, deviceName);
      if (!route.ok) return route;
      deviceName = route.deviceName || '';
    } else if (!deviceName && mainWindow && !mainWindow.isDestroyed()) {
      try {
        ranked = rankPrinters(await mainWindow.webContents.getPrintersAsync());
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
  const sameOrigin = (url) => {
    try { return new URL(url).origin === new URL(baseUrl).origin; } catch { return false; }
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:\/\/|mailto:)/i.test(url) && !sameOrigin(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!sameOrigin(url)) {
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
      localServer = await startLocalServer({
        dataDir,
        publicDir: path.join(__dirname, 'public'),
        port: preferredPort,
        adminOnly: isAdmin,
        noLogin: isTest || process.env.SNS_NO_LOGIN === '1',
        onlineLock: !isTest && !isAdmin && process.env.SNS_NO_LOGIN !== '1',
        netFetch: (url, init) => net.fetch(url, init),
      });
      try {
        printAgent = await startEmbeddedPrintAgent(localServer.dataDir);
        console.log(`SnS PoS print agent: ${printAgent.url}`);
      } catch (error) {
        // Printing through the local server still works if the agent cannot start.
        console.error('SnS PoS print agent could not start:', error?.message || error);
      }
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
    if (localServer && !serverClosed) {
      event.preventDefault();
      serverClosed = true;
      Promise.resolve(printAgent?.close?.()).catch(() => {}).finally(() => {
        printAgent = null;
        localServer.close().finally(() => app.quit());
      });
    }
  });
}
