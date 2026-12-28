// Universal Android printer manager JS tests: discovery, saved printers,
// role assignments, print routing, failure log and safe retry.
import test from 'node:test';
import assert from 'node:assert/strict';

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}
globalThis.localStorage = makeStorage();

let sdkCalls = [];
let nextPrintResult = { ok: true };
let btPermission = true;
let withBuiltin = true;
const printers = () => {
  const list = [];
  if (withBuiltin) {
    list.push({
      id: 'builtin:sunmi', name: 'Built-in printer (SUNMI V2)', displayName: 'Built-in printer (SUNMI V2)',
      source: 'builtin', transport: 'sunmi', adapter: 'sunmi', brand: 'SUNMI', address: '', port: 0,
      paperMm: 58, dots: 384, kind: '58', active: true, status: 'connected', recommended: true,
      description: 'Automatically detected SUNMI built-in printer · 58mm',
    });
  }
  list.push({
    id: 'bluetooth:AA:BB:CC', name: 'Bluetooth printer (Kitchen BT)', displayName: 'Bluetooth printer (Kitchen BT)',
    source: 'bluetooth', transport: 'bluetooth', address: 'AA:BB:CC', port: 0,
    paperMm: 58, dots: 384, kind: '58', active: true, status: 'connected', recommended: false,
    description: 'Paired Bluetooth printer',
  });
  list.push({
    id: 'usb:/dev/bus/usb/001/002', name: 'USB printer (XP-80)', displayName: 'USB printer (XP-80)',
    source: 'usb', transport: 'usb', address: '/dev/bus/usb/001/002', port: 0,
    paperMm: 80, dots: 576, kind: '80', active: true, status: 'needs_permission', requiresPermission: true, recommended: false,
    description: 'USB OTG / host printer',
  });
  list.push({
    id: 'system', name: 'System print service', displayName: 'System print service',
    source: 'system', transport: 'system', brand: 'Android', paperMm: 80, dots: 576, kind: '80',
    active: true, status: 'connected', recommended: !withBuiltin, description: 'Android print dialog',
  });
  return list;
};

globalThis.window = {
  snsAndroid: {},
  snsDesktop: {
    platform: 'android', isDesktop: true,
    async listPrinters() {
      return { ok: true, printers: printers(), bluetoothPermission: btPermission, adapters: withBuiltin ? ['sunmi'] : [], device: 'SUNMI V2' };
    },
    async pairedBluetooth() {
      return { ok: true, devices: [{ name: 'Kitchen BT', address: 'AA:BB:CC', printerLike: true }] };
    },
    async ensureBluetoothPermission() { return { ok: true }; },
    async probeTarget(target) { sdkCalls.push({ type: 'probe', target }); return { ok: true, status: 'connected' }; },
    async printHtml(payload) {
      sdkCalls.push({ type: 'print', payload });
      return nextPrintResult;
    },
  },
};

const AP = await import('../public/js/android-print.js');

test.beforeEach(() => {
  localStorage.clear();
  sdkCalls = [];
  nextPrintResult = { ok: true };
  btPermission = true;
  withBuiltin = true;
});

test('detects built-in, Bluetooth, USB and system printers and marks built-in as recommended', async () => {
  const det = await AP.detectPrinters();
  assert.equal(det.ok, true);
  assert.equal(det.printers.length, 4);
  assert.equal(det.printers.find((p) => p.recommended).adapter, 'sunmi');
  assert.equal(det.printers.find((p) => p.transport === 'usb').status, 'needs_permission');
  assert.equal(AP.isAndroid(), true);
});

test('automatic receipt printing uses the best detected built-in printer', async () => {
  const res = await AP.printHtml('<p>receipt</p>', { jobKind: 'receipt', widthMm: 72, heightMm: 0 });
  assert.equal(res.ok, true);
  const call = sdkCalls.find((c) => c.type === 'print');
  assert.equal(call.payload.target.transport, 'sunmi');
  assert.equal(call.payload.target.dots, 384);
  assert.equal(call.payload.jobKind, 'receipt');
  assert.equal(call.payload.widthMm, 72);
});

test('saved network printer wins for receipts and status follows print results', async () => {
  const saved = AP.addSaved({ name: 'Counter LAN', transport: 'tcp', source: 'tcp', address: '192.168.1.50', port: 9100, paperMm: 80, dots: 576 });
  assert.equal(AP.getAssignments().receipt, saved.id, 'first saved printer becomes the receipt printer');
  nextPrintResult = { ok: false, error: 'Could not reach 192.168.1.50:9100.' };
  const failed = await AP.printHtml('<p>receipt</p>', { jobKind: 'receipt', widthMm: 72 });
  assert.equal(failed.ok, false);
  const call = sdkCalls.at(-1);
  assert.equal(call.payload.target.transport, 'tcp');
  assert.equal(call.payload.target.address, '192.168.1.50');
  assert.equal(call.payload.target.port, 9100);
  assert.equal(call.payload.target.dots, 576);
  let det = await AP.detectPrinters();
  assert.equal(AP.statusForSaved(AP.savedPrinters()[0], det, true), 'error');
  nextPrintResult = { ok: true };
  await AP.printHtml('<p>receipt</p>', { jobKind: 'receipt', widthMm: 72 });
  det = await AP.detectPrinters();
  assert.equal(AP.statusForSaved(AP.savedPrinters()[0], det, true), 'connected');
});

test('role assignments route kitchen, report and label jobs to their printers', async () => {
  const lan = AP.addSaved({ name: 'Counter LAN', transport: 'tcp', source: 'tcp', address: '192.168.1.50', port: 9100, paperMm: 80 });
  const bt = AP.addSaved({ name: 'Kitchen printer', transport: 'bluetooth', source: 'bluetooth', address: 'AA:BB:CC', paperMm: 58, dots: 384 });
  const sys = AP.addSaved({ name: 'PDF service', transport: 'system', source: 'system', paperMm: 80 });
  AP.setAssignments({ receipt: lan.id, kitchen: bt.id, report: sys.id, label: '' });

  await AP.printHtml('<p>kitchen</p>', { jobKind: 'kitchen_ticket' });
  assert.equal(sdkCalls.at(-1).payload.target.address, 'AA:BB:CC');
  assert.equal(sdkCalls.at(-1).payload.target.transport, 'bluetooth');

  // Report uses the report assignment even when the receipt printer name is passed.
  await AP.printHtml('<p>report</p>', { jobKind: 'report', deviceName: 'Counter LAN' });
  assert.equal(sdkCalls.at(-1).payload.target.transport, 'system');

  // A4 label sheets always use the Android system print service.
  await AP.printHtml('<p>sheet</p>', { jobKind: 'a4' });
  assert.equal(sdkCalls.at(-1).payload.target.transport, 'system');

  // A saved label printer wins for single labels.
  AP.setAssignments({ label: lan.id });
  await AP.printHtml('<p>label</p>', { jobKind: 'label' });
  assert.equal(sdkCalls.at(-1).payload.target.transport, 'tcp');
  assert.equal(sdkCalls.at(-1).payload.target.address, '192.168.1.50');
});

test('labels use the label designer printer when it matches a saved printer', async () => {
  const labelPrinter = AP.addSaved({ name: 'Shelf labels', transport: 'tcp', source: 'tcp', address: '192.168.1.70', port: 9100, paperMm: 58 });
  const receipt = AP.addSaved({ name: 'Counter LAN', transport: 'tcp', source: 'tcp', address: '192.168.1.50', port: 9100, paperMm: 80 });
  AP.setAssignments({ receipt: receipt.id, label: '' });
  await AP.printHtml('<p>label</p>', { jobKind: 'label', deviceName: labelPrinter.name });
  assert.equal(sdkCalls.at(-1).payload.target.address, '192.168.1.70');
  assert.equal(sdkCalls.at(-1).payload.target.id, labelPrinter.id);
});

test('failed print jobs are kept with their HTML and retry sends them again without touching assignments', async () => {
  const lan = AP.addSaved({ name: 'Counter LAN', transport: 'tcp', source: 'tcp', address: '192.168.1.50', port: 9100, paperMm: 80 });
  nextPrintResult = { ok: false, error: 'Printer is busy.' };
  await AP.printHtml('<p>sale 42</p>', { jobKind: 'receipt', widthMm: 72, heightMm: 0 });
  let log = AP.listLog();
  assert.equal(log.length, 1);
  assert.equal(log[0].ok, false);
  assert.equal(log[0].html, '<p>sale 42</p>');
  assert.equal(log[0].target.address, '192.168.1.50');

  nextPrintResult = { ok: true };
  const retried = await AP.retryLog(log[0].id);
  assert.equal(retried.ok, true);
  const last = sdkCalls.at(-1).payload;
  assert.equal(last.html, '<p>sale 42</p>');
  assert.equal(last.target.address, '192.168.1.50');
  assert.equal(last.jobKind, 'receipt');
  log = AP.listLog();
  assert.equal(log.length, 1);
  assert.equal(log[0].ok, true, 'a successful retry is recorded as a new completed job');
  assert.equal(AP.getAssignments().receipt, lan.id);
  assert.equal(AP.savedPrinters().length, 1);
});

test('removing a printer clears assignments that point to it and names stay unique', async () => {
  const a = AP.addSaved({ name: 'Counter LAN', transport: 'tcp', source: 'tcp', address: '192.168.1.50', port: 9100, paperMm: 80 });
  const b = AP.addSaved({ name: 'Counter LAN', transport: 'tcp', source: 'tcp', address: '192.168.1.51', port: 9100, paperMm: 80 });
  assert.notEqual(a.id, b.id);
  assert.equal(b.name, 'Counter LAN 2');
  AP.setAssignments({ receipt: a.id, kitchen: a.id, report: b.id });
  AP.removeSaved(a.id);
  assert.deepEqual(AP.getAssignments(), { receipt: '', kitchen: '', report: b.id, label: '' });
  assert.equal(AP.savedPrinters().length, 1);
  AP.removeSaved(b.id);
  assert.deepEqual(AP.getAssignments(), { receipt: '', kitchen: '', report: '', label: '' });
});

test('Bluetooth needs permission and saved Bluetooth status follows live detection', async () => {
  AP.addSaved({ name: 'Kitchen printer', transport: 'bluetooth', source: 'bluetooth', address: 'AA:BB:CC', paperMm: 58 });
  AP.setAssignments({ receipt: '', kitchen: '' });
  btPermission = false;
  assert.equal(AP.statusForSaved(AP.savedPrinters()[0], await AP.detectPrinters(), false), 'needs_permission');
  btPermission = true;
  const det = await AP.detectPrinters();
  assert.equal(AP.statusForSaved(AP.savedPrinters()[0], det, true), 'connected');
  // A printer that is no longer paired shows offline.
  const gone = { ...AP.savedPrinters()[0], address: '11:22:33' };
  assert.equal(AP.statusForSaved(gone, det, true), 'offline');
});

test('network and USB targets report their connection type and paper width', () => {
  const saved = AP.addSaved({ name: 'LAN 58', transport: 'tcp', source: 'tcp', address: '10.0.0.9', port: 9100, paperMm: 58 });
  assert.equal(saved.dots, 384, '58mm network printer uses 384 dots');
  const target = AP.targetFromSaved(saved);
  assert.equal(target.transport, 'tcp');
  assert.equal(target.dots, 384);
  assert.equal(target.port, 9100);
  const det = { printers: printers() };
  assert.equal(AP.isAddedTarget(AP.targetFromDetected(det.printers[0])), false);
});

test('probe records the test result on the saved printer', async () => {
  const lan = AP.addSaved({ name: 'Counter LAN', transport: 'tcp', source: 'tcp', address: '192.168.1.50', port: 9100, paperMm: 80 });
  globalThis.window.snsDesktop.probeTarget = async (target) => {
    sdkCalls.push({ type: 'probe', target });
    return target.address === '192.168.1.50' ? { ok: true, status: 'connected' } : { ok: false, status: 'offline', error: 'No route' };
  };
  const res = await AP.probePrinter(AP.targetFromSaved(lan));
  assert.equal(res.ok, true);
  assert.equal(AP.savedPrinters()[0].lastStatus, 'connected');
  assert.equal(AP.savedPrinters()[0].id, lan.id);
});
