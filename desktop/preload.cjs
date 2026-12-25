// Bridge between the POS interface and the Windows desktop process.
// Exposes printer access, native file dialogs and local database backup only.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('snsDesktop', {
  isDesktop: true,
  platform: process.platform,
  listPrinters: () => ipcRenderer.invoke('sns:printers'),
  printHtml: (payload) => ipcRenderer.invoke('sns:print-html', payload),
  saveFile: (payload) => ipcRenderer.invoke('sns:save-file', payload),
  openFile: (payload) => ipcRenderer.invoke('sns:open-file', payload),
  backupDatabase: () => ipcRenderer.invoke('sns:backup-db'),
});
