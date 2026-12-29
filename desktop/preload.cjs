// Bridge between the POS interface and the Windows desktop process.
// Only printer listing and silent printing are exposed.
const { contextBridge, ipcRenderer } = require('electron');

let printAgent = { url: '', token: '' };
try { printAgent = ipcRenderer.sendSync('sns:print-agent-config') || printAgent; } catch { /* agent not ready */ }

contextBridge.exposeInMainWorld('snsDesktop', {
  isDesktop: true,
  platform: process.platform,
  printAgent,
  listPrinters: () => ipcRenderer.invoke('sns:printers'),
  printHtml: (payload) => ipcRenderer.invoke('sns:print-html', payload),
});
