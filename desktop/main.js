// SnS PoS Windows desktop application.
// The app starts its own local server and SQLite database inside this machine.
// No browser, hosted website, Cloudflare Worker, or internet connection is used.
import { app, BrowserWindow, Menu, dialog, shell } from 'electron';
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
    try {
      const dataDir = resolveDataDir();
      localServer = await startLocalServer({
        dataDir,
        publicDir: path.join(__dirname, 'public'),
        adminOnly: isAdmin,
        noLogin: isTest || process.env.SNS_NO_LOGIN === '1',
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
