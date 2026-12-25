// SnS PoS Windows desktop application.
// The app starts its own local server and SQLite database inside this machine.
// No browser, hosted website, Cloudflare Worker, or internet connection is used.
import { app, BrowserWindow, Menu, dialog, shell, ipcMain, net } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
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

async function createVerifiedBackup() {
  if (!localServer) return null;
  try {
    const backup = localServer.createBackup('manual');
    const folder = path.join(localServer.dataDir, 'backups');
    const res = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Backup complete',
      message: 'A verified backup was created.',
      detail: `${backup.name}\n${(backup.size / 1048576).toFixed(2)} MB`,
      buttons: ['Open Backup Folder', 'Close'],
      defaultId: 0, cancelId: 1, noLink: true,
    });
    if (res.response === 0) await shell.openPath(folder);
    return backup;
  } catch (error) {
    dialog.showErrorBox('Backup failed', error?.message || String(error));
    return null;
  }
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
        {
          label: 'Create Verified Backup Now',
          accelerator: 'CmdOrCtrl+Shift+B',
          click: () => { createVerifiedBackup(); },
        },
        {
          label: 'Open Backup Folder',
          click: () => { if (localServer) shell.openPath(path.join(localServer.dataDir, 'backups')); },
        },
        {
          label: 'Open Data Folder',
          click: () => { if (localServer) shell.openPath(localServer.dataDir); },
        },
        { type: 'separator' },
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
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: `About ${appTitle}`,
              message: `${appTitle} ${app.getVersion()}`,
              detail: `Offline supermarket point of sale.\nAll sales, stock, reports and backups are stored on this computer.${isTest ? '\nTest edition: no sign-in is needed.' : ''}`,
              buttons: ['OK'],
            });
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
const LABEL_RE = /(label|zebra|godex|argox|datamax|dymo|brother\s*ql|ql-?[0-9]{3}|tsc\b|barcode|sticker)/i;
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

function registerDesktopIpc() {
  ipcMain.handle('sns:save-file', async (_event, payload = {}) => {
    try {
      const safeName = path.basename(String(payload.defaultName || 'sns-file.txt')).replace(/[<>:"/\\|?*]/g, '-') || 'sns-file.txt';
      const ext = path.extname(safeName).replace('.', '').toLowerCase();
      const filters = ext === 'csv' ? [{ name: 'CSV file', extensions: ['csv'] }]
        : ext === 'json' ? [{ name: 'SnS backup', extensions: ['json'] }] : undefined;
      const result = await dialog.showSaveDialog(mainWindow, {
        title: 'Save file',
        defaultPath: path.join(app.getPath('documents'), safeName),
        filters,
      });
      if (result.canceled || !result.filePath) return { ok: false, canceled: true };
      fs.mkdirSync(path.dirname(result.filePath), { recursive: true });
      fs.writeFileSync(result.filePath, String(payload.text ?? ''), 'utf8');
      return { ok: true, path: result.filePath };
    } catch (error) {
      return { ok: false, error: error?.message || String(error) };
    }
  });

  ipcMain.handle('sns:open-file', async (_event, payload = {}) => {
    try {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: payload.title || 'Open file',
        properties: ['openFile'],
        filters: Array.isArray(payload.filters) ? payload.filters : undefined,
      });
      if (result.canceled || !result.filePaths?.length) return { ok: false, canceled: true };
      const filePath = result.filePaths[0];
      return { ok: true, name: path.basename(filePath), path: filePath, text: fs.readFileSync(filePath, 'utf8') };
    } catch (error) {
      return { ok: false, error: error?.message || String(error) };
    }
  });

  ipcMain.handle('sns:backup-db', async () => {
    const backup = await createVerifiedBackup();
    return backup ? { ok: true, backup } : { ok: false };
  });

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
    const deviceName = String(payload.deviceName || '');
    const widthMm = Number(payload.widthMm) || 80;
    const heightMm = Number(payload.heightMm) || 0;
    let pageSize = payload.pageSize || null;
    if (!pageSize) {
      if (widthMm === 210) pageSize = 'A4';
      else if (heightMm > 0) pageSize = { width: Math.round(widthMm * 1000), height: Math.round(heightMm * 1000) };
    }
    const win = new BrowserWindow({
      width: Math.max(360, Math.round((widthMm * 96) / 25.4) + 60),
      height: 900,
      show: false,
      title: 'SnS PoS print',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
    });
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
      const options = {
        silent: true,
        printBackground: true,
        margins: pageSize === 'A4' ? { marginType: 'default' } : { marginType: 'none' },
        ...(deviceName ? { deviceName } : {}),
      };
      if (pageSize && typeof pageSize === 'object') {
        options.pageSize = { width: Math.round(Number(pageSize.width)), height: Math.round(Number(pageSize.height)) };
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
  });
  win.on('closed', () => { mainWindow = null; });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(baseUrl)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(baseUrl)) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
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
      mainWindow.focus();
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
      localServer.close().finally(() => app.quit());
    }
  });
}
