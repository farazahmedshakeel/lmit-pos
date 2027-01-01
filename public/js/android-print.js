// Android universal printer manager (JS side).
// The native engine discovers printers and prints. This module stores the
// device's own printer list and role assignments (receipts, kitchen, reports,
// labels) in localStorage, routes each print job to the assigned printer, and
// keeps a short retry log so a failed job can be sent again without touching
// the sale.
const SAVED_KEY = 'pos_android_printers_v1';
const ASSIGN_KEY = 'pos_android_print_assign_v1';
const LOG_KEY = 'pos_android_print_log_v1';
const LEGACY_KEY = 'pos_windows_printer';
const ROLES = ['receipt', 'kitchen', 'report', 'label'];

export function isAndroid() {
  try { return typeof window !== 'undefined' && !!(window.snsAndroid && window.snsDesktop && window.snsDesktop.platform === 'android'); }
  catch { return false; }
}
function sdk() { return (typeof window !== 'undefined' && window.snsDesktop) ? window.snsDesktop : null; }
function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const value = JSON.parse(raw);
    return value && typeof value === 'object' ? value : fallback;
  } catch { return fallback; }
}
function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}
function uid() {
  return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
function cleanText(v, max = 120) { return String(v ?? '').trim().slice(0, max); }
function isArabic() { try { return (localStorage.getItem('pos_lang') || 'ar') === 'ar'; } catch { return true; } }

// ---------- saved printers & assignments ----------
export function savedPrinters() {
  const list = readJson(SAVED_KEY, []);
  return Array.isArray(list) ? list.filter((p) => p && p.id && p.name) : [];
}
function writeSaved(list) { return writeJson(SAVED_KEY, Array.isArray(list) ? list : []); }

export function getAssignments() {
  const saved = readJson(ASSIGN_KEY, {});
  const out = {};
  for (const key of ROLES) out[key] = typeof saved[key] === 'string' ? saved[key] : '';
  return out;
}
export function setAssignments(patch) {
  const next = { ...getAssignments(), ...(patch || {}) };
  for (const key of ROLES) next[key] = typeof next[key] === 'string' ? next[key] : '';
  writeJson(ASSIGN_KEY, next);
  return next;
}
export function assignedPrinter(kind) {
  const key = assignKey(kind);
  const id = getAssignments()[key];
  if (!id) return null;
  return savedPrinters().find((p) => p.id === id) || null;
}
// Sync helper used by the POS UI to show the receipt printer name.
export function receiptPrinterName() {
  const p = assignedPrinter('receipt');
  if (p) return p.name;
  try { return localStorage.getItem(LEGACY_KEY) || ''; } catch { return ''; }
}

export function addSaved(entry) {
  const list = savedPrinters();
  const item = {
    id: entry.id && !list.some((p) => p.id === entry.id) ? entry.id : uid(),
    name: cleanText(entry.name || entry.displayName || entry.brand || 'Printer'),
    transport: String(entry.transport || entry.source || 'system'),
    source: String(entry.source || entry.transport || 'system'),
    adapter: String(entry.adapter || ''),
    brand: cleanText(entry.brand || '', 60),
    address: cleanText(entry.address || '', 200),
    port: Number(entry.port) || 0,
    paperMm: Number(entry.paperMm) === 58 ? 58 : 80,
    dots: Number(entry.dots) >= 576 ? 576 : 384,
    description: cleanText(entry.description || '', 200),
    lastStatus: 'unknown',
    lastError: '',
    lastCheck: 0,
    createdAt: Date.now(),
  };
  // Keep names unique on this device.
  let base = item.name; let n = 2;
  while (list.some((p) => p.name.toLowerCase() === item.name.toLowerCase())) {
    item.name = `${base} ${n++}`;
  }
  list.push(item);
  writeSaved(list);
  const asg = getAssignments();
  if (!asg.receipt) setAssignments({ receipt: item.id });
  return item;
}
export function updateSaved(id, patch) {
  const list = savedPrinters();
  const idx = list.findIndex((p) => p.id === id);
  if (idx < 0) return null;
  const next = { ...list[idx] };
  if (patch.name !== undefined) next.name = cleanText(patch.name) || next.name;
  if (patch.paperMm !== undefined && next.transport !== 'system') {
    next.paperMm = Number(patch.paperMm) === 58 ? 58 : 80;
    // Built-in adapters report their own head width; keep it when saved.
    if (!(next.source === 'builtin' && next.adapter)) next.dots = next.paperMm === 58 ? 384 : 576;
  }
  if (patch.address !== undefined && next.transport === 'tcp') next.address = cleanText(patch.address, 200);
  if (patch.port !== undefined && next.transport === 'tcp') next.port = Number(patch.port) || 9100;
  list[idx] = next;
  writeSaved(list);
  return next;
}
export function removeSaved(id) {
  writeSaved(savedPrinters().filter((p) => p.id !== id));
  const asg = getAssignments();
  const patch = {};
  for (const key of ROLES) if (asg[key] === id) patch[key] = '';
  if (Object.keys(patch).length) setAssignments(patch);
}

// ---------- target shapes ----------
export function targetFromDetected(p) {
  return {
    id: p.id, name: p.name, displayName: p.displayName || p.name, description: p.description || '',
    source: p.source, transport: p.transport || p.source, adapter: p.adapter || '', brand: p.brand || '',
    address: p.address || '', port: Number(p.port) || 0, paperMm: Number(p.paperMm) || 80,
    dots: Number(p.dots) >= 576 ? 576 : 384, kind: p.kind || (Number(p.dots) >= 576 ? '80' : '58'),
    status: p.status || (p.active === false ? 'offline' : 'connected'), active: p.active !== false,
  };
}
export function targetFromSaved(p) {
  const transport = p.transport || p.source || 'system';
  let source = p.source || transport;
  if (['sunmi', 'imin', 'pax', 'topwise', 'ipos'].includes(transport)) source = 'builtin';
  return {
    id: p.id, name: p.name, displayName: p.name, description: p.description || '',
    source, transport, adapter: p.adapter || (['sunmi', 'imin', 'pax', 'topwise', 'ipos'].includes(transport) ? transport : ''),
    brand: p.brand || '', address: p.address || '', port: Number(p.port) || 0,
    paperMm: Number(p.paperMm) || 80, dots: Number(p.dots) >= 576 ? 576 : 384,
    kind: Number(p.dots) >= 576 ? '80' : '58', status: 'connected', active: true,
  };
}
export function transportLabel(p) {
  const t = p.transport || p.source || '';
  const ar = isArabic();
  const map = {
    sunmi: ['مدمجة · SUNMI', 'Built-in · SUNMI'],
    imin: ['مدمجة · iMin', 'Built-in · iMin'],
    pax: ['مدمجة · PAX', 'Built-in · PAX'],
    topwise: ['مدمجة · Topwise / Hala', 'Built-in · Topwise / Hala'],
    ipos: ['مدمجة · iPOS', 'Built-in · iPOS'],
    tcp: ['شبكة · ESC/POS', 'Network · ESC/POS'],
    bluetooth: ['بلوتوث', 'Bluetooth'],
    usb: ['USB', 'USB'],
    system: ['طباعة النظام', 'System print'],
    builtin: ['مدمجة', 'Built-in'],
  };
  const row = map[t];
  const label = row ? (ar ? row[0] : row[1]) : t;
  const addr = t === 'tcp' && p.address ? ` · ${p.address}${p.port ? `:${p.port}` : ''}` : '';
  return `${label}${addr}`;
}

// Live status of a saved printer using the latest discovery result.
export function statusForSaved(p, detection, btPermission = true) {
  const det = (detection && detection.printers) || [];
  const transport = p.transport || '';
  if (transport === 'system') return 'connected';
  if (transport === 'tcp') return p.lastStatus === 'connected' ? 'connected' : (p.lastStatus === 'error' ? 'error' : 'unknown');
  if (transport === 'bluetooth') {
    if (btPermission === false) return 'needs_permission';
    const d = det.find((x) => x.transport === 'bluetooth' && x.address === p.address);
    if (d) return d.status || (d.active === false ? 'offline' : 'connected');
    return 'offline';
  }
  if (transport === 'usb') {
    const d = det.find((x) => x.transport === 'usb' && x.address === p.address);
    return d ? (d.status || 'connected') : 'offline';
  }
  // Built-in adapters.
  const d = det.find((x) => x.source === 'builtin' && (
    (p.adapter && x.adapter === p.adapter) || (transport === 'tcp' && x.transport === 'tcp')
  ));
  return d ? (d.status || 'connected') : 'offline';
}
export function isAddedTarget(target) {
  const saved = savedPrinters();
  const t = target.transport || target.source;
  return saved.some((p) => {
    if ((p.transport || '') !== t) return false;
    if (t === 'system') return true;
    if (t === 'bluetooth' || t === 'usb') return p.address === (target.address || '');
    if (t === 'tcp') {
      if (target.source === 'builtin' || p.source === 'builtin') {
        return p.source === target.source && p.transport === 'tcp' && Number(p.port || 9100) === Number(target.port || 9100)
          && (p.address || '') === (target.address || '');
      }
      return p.address === (target.address || '') && Number(p.port || 9100) === Number(target.port || 9100);
    }
    return (p.adapter || p.transport) === (target.adapter || t);
  });
}

// ---------- device discovery ----------
export async function detectPrinters() {
  const s = sdk();
  if (!s || typeof s.listPrinters !== 'function') return { ok: false, printers: [], error: 'Printer detection is only available in the SnS PoS app.' };
  try {
    const res = await s.listPrinters();
    return {
      ok: res && res.ok !== false,
      printers: Array.isArray(res?.printers) ? res.printers : [],
      bluetoothPermission: res?.bluetoothPermission !== false,
      adapters: Array.isArray(res?.adapters) ? res.adapters : [],
      device: res?.device || '',
      error: res?.error || '',
    };
  } catch (e) {
    return { ok: false, printers: [], bluetoothPermission: true, adapters: [], error: e?.message || 'Could not read the printer list.' };
  }
}
export async function pairedBluetoothDevices() {
  const s = sdk();
  if (!s || typeof s.pairedBluetooth !== 'function') return { ok: false, devices: [], error: 'Bluetooth is not available.' };
  try { return await s.pairedBluetooth(); }
  catch (e) { return { ok: false, devices: [], error: e?.message || 'Could not read Bluetooth devices.' }; }
}
export async function ensureBluetoothPermission() {
  const s = sdk();
  if (!s || typeof s.ensureBluetoothPermission !== 'function') return { ok: false };
  try { return await s.ensureBluetoothPermission(); } catch { return { ok: false }; }
}
export async function probePrinter(target) {
  const s = sdk();
  if (!s || typeof s.probeTarget !== 'function') return { ok: false, error: 'Connection test is not available.' };
  let res;
  try { res = await s.probeTarget(target); }
  catch (e) { res = { ok: false, error: e?.message || 'Connection test failed.' }; }
  if (res && res.status !== 'needs_permission') recordResult(target, res.ok, res.ok ? '' : (res.error || 'Printer is not reachable.'));
  return res || { ok: false, error: 'Connection test failed.' };
}

// Merged list for the label designer and old lists: saved printers first.
export async function listAllPrinters() {
  const det = await detectPrinters();
  const saved = savedPrinters();
  const btPerm = det.bluetoothPermission !== false;
  const printers = [];
  for (const p of saved) {
    const status = statusForSaved(p, det, btPerm);
    printers.push({
      id: p.id, name: p.name, displayName: p.name,
      kind: p.transport === 'system' ? '80' : (Number(p.dots) >= 576 ? '80' : '58'),
      active: status === 'connected' || status === 'unknown' || status === 'needs_permission',
      recommended: getAssignments().receipt === p.id,
      description: `${transportLabel(p)} · ${p.paperMm || 80}mm`, source: p.source, transport: p.transport,
      paperMm: p.paperMm, saved: true, status,
    });
  }
  for (const p of det.printers || []) {
    if (!printers.some((x) => x.name === p.name)) printers.push(p);
  }
  return { ok: det.ok, printers, error: det.error || '', bluetoothPermission: btPerm };
}

// ---------- target resolution & printing ----------
function assignKey(jobKind) {
  const k = String(jobKind || '');
  if (k === 'kitchen' || k === 'kitchen_ticket') return 'kitchen';
  if (k === 'report' || k === 'register_report') return 'report';
  if (k === 'label') return 'label';
  return 'receipt';
}

export async function resolveTarget(jobKind, { explicitName = '', target = null } = {}) {
  if (target && (target.transport || target.source)) return target;
  const key = assignKey(jobKind);
  const saved = savedPrinters();
  const asg = getAssignments();
  const det = await detectPrinters();
  const list = det.printers || [];

  // A4 label sheets always use the Android print service (not a roll printer).
  if (String(jobKind) === 'a4') {
    const sys = list.find((p) => p.source === 'system');
    if (sys) return targetFromDetected(sys);
  }
  // Assignment controls the job. For labels, a label printer chosen in the
  // label designer also counts when no label assignment is set.
  const chosen = saved.find((p) => p.id === asg[key])
    || (key === 'label' && explicitName ? saved.find((p) => p.name === explicitName) : null);
  if (chosen) return targetFromSaved(chosen);
  // Report fallback: if no report printer is assigned, use the receipt printer.
  if (key === 'report' && asg.receipt) {
    const r = saved.find((p) => p.id === asg.receipt);
    if (r) return targetFromSaved(r);
  }
  // Explicit detected printer by name (for example label designer choice).
  if (explicitName) {
    const d = list.find((p) => p.name === explicitName || p.id === explicitName || p.displayName === explicitName);
    if (d) return targetFromDetected(d);
  }
  // Older selection stored by the first Android build.
  let legacy = '';
  try { legacy = localStorage.getItem(LEGACY_KEY) || ''; } catch { legacy = ''; }
  if (legacy) {
    const d = list.find((p) => p.name === legacy || p.id === legacy);
    if (d) return targetFromDetected(d);
    const s = saved.find((p) => p.name === legacy);
    if (s) return targetFromSaved(s);
  }
  const pick = list.find((p) => p.recommended) || list.find((p) => p.active && p.source === 'builtin') || list.find((p) => p.active);
  return pick ? targetFromDetected(pick) : null;
}

function recordResult(target, ok, error) {
  if (!target) return;
  const saved = savedPrinters();
  const t = target.transport || target.source;
  const idx = saved.findIndex((p) => {
    if (p.id === target.id) return true;
    if ((p.transport || '') !== t) return false;
    if (t === 'tcp') return p.address === (target.address || '') && Number(p.port || 9100) === Number(target.port || 9100) && p.source !== 'builtin' && target.source !== 'builtin';
    if (t === 'bluetooth' || t === 'usb') return p.address === (target.address || '');
    if (t === 'system') return true;
    return (p.adapter || p.transport) === (target.adapter || t) && p.source === 'builtin';
  });
  if (idx < 0) return;
  const next = { ...saved[idx] };
  if (next.transport === 'system') return;
  next.lastStatus = ok ? 'connected' : 'error';
  next.lastError = ok ? '' : cleanText(error || 'Print failed.', 200);
  next.lastCheck = Date.now();
  saved[idx] = next;
  writeSaved(saved);
}

export async function printHtml(html, { deviceName = '', widthMm = 80, heightMm = 0, pageSize = null, jobKind = '', target = null, explicitName = undefined } = {}) {
  const s = sdk();
  if (!s || typeof s.printHtml !== 'function') return { ok: false, error: 'Printing is only available in the SnS PoS app.' };
  const explicit = explicitName !== undefined ? explicitName : deviceName;
  // A4 documents (reports, tax return, A4 receipts and label sheets) must not be
  // shrunk onto a 58/80mm receipt head. Use the Android system print service
  // so the user gets a real A4 page or PDF.
  const a4 = String(pageSize || '').toUpperCase() === 'A4' || Number(widthMm) >= 200;
  const resolved = await resolveTarget(jobKind, {
    explicitName: explicit || '',
    target: target || (a4 ? { id: 'system', name: 'System print service', displayName: 'System print service', source: 'system', transport: 'system', dots: 576, paperMm: 80, kind: '80', status: 'connected', active: true } : null),
  });
  if (!resolved) {
    return { ok: false, error: isArabic() ? 'لم يتم العثور على طابعة. افتح الإعدادات > الطابعات وأضف طابعة.' : 'No printer was found. Open Settings > Printers and add a printer.' };
  }
  let result;
  try {
    result = await s.printHtml({
      html: String(html || ''),
      target: resolved,
      deviceName: resolved.name || resolved.displayName || '',
      widthMm: Number(widthMm) || 80,
      heightMm: Number(heightMm) || 0,
      pageSize: pageSize || null,
      jobKind: String(jobKind || ''),
    });
  } catch (e) {
    result = { ok: false, error: e?.message || 'The printer did not accept the job.' };
  }
  if (!result || typeof result !== 'object') result = { ok: false, error: 'The printer did not answer.' };
  const ok = !!result.ok;
  recordResult(resolved, ok, ok ? '' : (result.error || 'Print failed.'));
  addLog({
    kind: jobKind || 'receipt', printerName: resolved.name || resolved.displayName || '',
    target: resolved, ok, error: ok ? '' : (result.error || 'Print failed.'),
    html: ok ? '' : String(html || ''),
    opts: { widthMm: Number(widthMm) || 80, heightMm: Number(heightMm) || 0, pageSize: pageSize || null, jobKind: String(jobKind || '') },
  });
  return { ...result, ok, printer: resolved.name || resolved.displayName || '', target: resolved };
}

// ---------- local print log with retry (no sale is touched) ----------
export function listLog() {
  const list = readJson(LOG_KEY, []);
  return Array.isArray(list) ? list : [];
}
function writeLog(list) {
  let items = list.slice(0, 20);
  for (let attempt = 0; attempt < 4; attempt++) {
    if (writeJson(LOG_KEY, items)) return;
    // Storage full: drop the oldest heavy HTML payloads.
    let dropped = false;
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].html) { items[i] = { ...items[i], html: '' }; dropped = true; break; }
    }
    if (!dropped) items = items.slice(0, 10);
  }
}
function addLog(entry) {
  const item = {
    id: uid(), ts: Date.now(), kind: entry.kind || 'receipt', printerName: entry.printerName || '',
    target: entry.target || null, ok: !!entry.ok, error: entry.error || '',
    html: entry.html || '', opts: entry.opts || {},
  };
  const list = listLog().filter((j) => j.id !== item.id);
  list.unshift(item);
  writeLog(list);
}
export function clearLog() { writeLog([]); }
export async function retryLog(id) {
  const list = listLog();
  const job = list.find((j) => j.id === id);
  if (!job) return { ok: false, error: 'Print job not found.' };
  if (!job.html) return { ok: false, error: 'This job cannot be printed again. Print it again from the receipt or report.' };
  const res = await printHtml(job.html, { target: job.target, ...job.opts, explicitName: undefined });
  if (res.ok) {
    writeLog(listLog().filter((j) => j.id !== id));
  } else {
    const next = listLog().map((j) => (j.id === id ? { ...j, error: res.error || 'Print failed.', ts: Date.now() } : j));
    writeLog(next);
  }
  return res;
}
