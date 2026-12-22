// SnS PoS desktop shell.
// User edition opens the SnS PoS selling screen in a native desktop window.
// Admin edition is a fully offline testing console. It needs no account and no internet.
const { app, BrowserWindow, shell } = require('electron');
const path = require('path');

const edition = require('./package.json').edition === 'admin' ? 'admin' : 'user';
const isAdmin = edition === 'admin';

function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    title: isAdmin ? 'SnS PoS Admin (Offline Test)' : 'SnS PoS',
    backgroundColor: '#0E2B2D',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (isAdmin) {
    win.loadFile(path.join(__dirname, 'app', 'admin.html'));
  } else {
    win.loadURL('https://sns-pos.obiz.workers.dev/');
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(() => {
  app.setAppUserModelId(isAdmin ? 'com.snspos.admin' : 'com.snspos.user');
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
