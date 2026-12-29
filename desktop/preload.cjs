// Bridge between the POS interface and the Windows desktop process.
// Only printer listing and silent printing are exposed.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('snsDesktop', {
  isDesktop: true,
  platform: process.platform,
  listPrinters: () => ipcRenderer.invoke('sns:printers'),
  printHtml: (payload) => ipcRenderer.invoke('sns:print-html', payload),
  getAgentConfig: () => ipcRenderer.invoke('sns:agent-config'),
});
