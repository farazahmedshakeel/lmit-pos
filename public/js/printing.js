// Central printing service for SnS PoS.
// Structured print jobs go to a printer through one of the supported transports:
//   agent        - SnS Print Agent on the local PC (Windows/macOS/Linux), raw ESC/POS over TCP
//   epson_epos   - Epson ePOS-Print XML over HTTP (works from Safari on iPadOS where supported)
//   star_webprnt - Star WebPRNT XML over HTTP (works from Safari on iPadOS where supported)
//   browser      - the existing browser print dialog (AirPrint / system printer), opt-in only
// Every job is recorded by the POS worker before it is sent, and its status is
// only marked "completed" after the transport confirms it. The agent de-duplicates
// by job id, so retrying a job never prints the same receipt twice.

import { buildReceiptBytes, receiptText, PAPER_COLUMNS } from './escpos.js';

const AGENT_KEY = 'pos_print_agent';

export function getAgentConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(AGENT_KEY) || '{}');
    return {
      url: String(saved.url || 'http://127.0.0.1:17890').replace(/\/+$/, ''),
      token: String(saved.token || ''),
    };
  } catch { return { url: 'http://127.0.0.1:17890', token: '' }; }
}
export function setAgentConfig(cfg) {
  localStorage.setItem(AGENT_KEY, JSON.stringify({ url: String(cfg.url || '').replace(/\/+$/, ''), token: String(cfg.token || '') }));
}

// ---------- Windows desktop printer bridge ----------
const WIN_PRINTER_KEY = 'pos_windows_printer';
const PRINT_MODE_KEY = 'pos_print_mode';

export function isDesktopPOS() {
  return typeof window !== 'undefined' && !!(window.snsDesktop && window.snsDesktop.isDesktop);
}
export function getWindowsPrinter() {
  try { return localStorage.getItem(WIN_PRINTER_KEY) || ''; } catch { return ''; }
}
export function setWindowsPrinter(name) {
  try { localStorage.setItem(WIN_PRINTER_KEY, String(name || '')); } catch { /* ignore */ }
}
export function getPrintMode() {
  try { return localStorage.getItem(PRINT_MODE_KEY) === 'preview' ? 'preview' : 'auto'; } catch { return 'auto'; }
}
export function setPrintMode(mode) {
  try { localStorage.setItem(PRINT_MODE_KEY, mode === 'preview' ? 'preview' : 'auto'); } catch { /* ignore */ }
}
export async function listWindowsPrinters() {
  if (!isDesktopPOS()) return { ok: false, printers: [], error: 'System printers are available in the Windows app.' };
  try { return await window.snsDesktop.listPrinters(); }
  catch (e) { return { ok: false, printers: [], error: e?.message || 'Could not read the Windows printer list.' }; }
}
export async function printWithWindowsPrinter(html, { deviceName = '', widthMm = 80 } = {}) {
  if (!isDesktopPOS()) return { ok: false, error: 'System printing is available in the Windows app.' };
  try { return await window.snsDesktop.printHtml({ html, deviceName: deviceName || getWindowsPrinter(), widthMm }); }
  catch (e) { return { ok: false, error: e?.message || 'The printer did not accept the job.' }; }
}

async function fetchWithTimeout(url, options = {}, ms = 9000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, { ...options, signal: ctrl.signal }); }
  finally { clearTimeout(timer); }
}

const xmlEsc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const money = (h) => (Number(h || 0) / 100).toFixed(2);

export function initPrinting(ctx) {
  const { state, api, toast } = ctx;
  const ar = () => state.lang === 'ar';
  const L = (a, e) => (ar() ? a : e);

  async function loadPrinters() {
    const res = await api('GET', '/api/printers');
    state.printers = res.printers || [];
    return state.printers;
  }
  async function loadJobs(params = '') {
    const res = await api('GET', `/api/print-jobs${params ? `?${params}` : ''}`);
    state.printJobs = res.jobs || [];
    return state.printJobs;
  }
  async function savePrinter(printer) {
    const res = printer.id
      ? await api('PUT', `/api/printers/${printer.id}`, printer)
      : await api('POST', '/api/printers', printer);
    await loadPrinters();
    return res.printer;
  }
  async function deletePrinter(id) {
    await api('DELETE', `/api/printers/${id}`);
    state.printers = (state.printers || []).filter((p) => p.id !== id);
  }
  async function reportStatus(printerId, ok, message = '', kind = 'test') {
    try { await api('POST', `/api/printers/${printerId}/status`, { ok, message: String(message).slice(0, 300), kind }); } catch { /* best effort */ }
    await loadPrinters().catch(() => {});
  }
  function defaultPrinter(branchId = state.branchId) {
    const list = (state.printers || []).filter((p) => p.enabled && ['browser', 'agent', 'epson_epos', 'star_webprnt', 'usb', 'bluetooth'].includes(p.transport));
    const inBranch = list.filter((p) => !branchId || Number(p.branch_id) === Number(branchId));
    return inBranch.find((p) => p.is_default) || list.find((p) => p.is_default) || null;
  }

  // ---------- agent ----------
  async function agentHealth() {
    const cfg = getAgentConfig();
    try {
      const res = await fetchWithTimeout(`${cfg.url}/health`, { headers: cfg.token ? { 'X-Print-Token': cfg.token } : {} }, 2500);
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      const data = await res.json().catch(() => ({}));
      return { ok: true, ...data, url: cfg.url };
    } catch (e) {
      return { ok: false, error: e?.name === 'AbortError' ? 'timeout' : (e?.message || 'not reachable') };
    }
  }
  async function agentProbe(host, port) {
    const cfg = getAgentConfig();
    const res = await fetchWithTimeout(`${cfg.url}/probe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cfg.token ? { 'X-Print-Token': cfg.token } : {}) },
      body: JSON.stringify({ host, port: Number(port) }),
    }, 6000);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Agent HTTP ${res.status}`);
    return data;
  }

  // ---------- document builders (from stored transaction data only) ----------
  function storeBlock() {
    const seller = state.settings.seller || {};
    const store = state.settings.store || {};
    const branch = (state.branches || []).find((b) => b.id === state.branchId);
    const years = (name) => String(name || '');
    void years;
    return {
      name: seller.name || 'SnS POS',
      branch: seller.branch_name || branch?.name || '',
      address: seller.address || '',
      phone: store.phone || '',
      vat: seller.vat || '',
      crn: seller.crn || '',
    };
  }
  function receiptLang() {
    const lang = state.settings.receipt?.lang || 'auto';
    return lang === 'auto' ? (state.lang === 'ar' ? 'ar' : 'en') : lang;
  }
  function payLabel(method) {
    const map = ar()
      ? { cash: 'نقداً', card: 'بطاقة', mada: 'مدى', transfer: 'تحويل', credit: 'آجل', split: 'مقسّم', other: 'أخرى' }
      : { cash: 'Cash', card: 'Card', mada: 'Mada', transfer: 'Transfer', credit: 'Credit', split: 'Split', other: 'Other' };
    return map[method] || method || '';
  }
  function buildSaleDoc(sale, items, { type = 'receipt', duplicate = false } = {}) {
    const receipt = state.settings.receipt || {};
    const lang = receiptLang();
    const pick = (it) => (lang === 'ar' ? (it.name_ar || it.name_en) : (it.name_en || it.name_ar));
    const label = (a, e) => (lang === 'ar' ? a : e);
    const title = type === 'refund' || sale.kind === 'return'
      ? label('إشعار مرتجع', 'REFUND RECEIPT')
      : duplicate ? label('نسخة من الفاتورة', 'RECEIPT COPY') : label('فاتورة ضريبية مبسطة', 'SIMPLIFIED TAX INVOICE');
    const totals = [
      { label: label('الإجمالي قبل الخصم', 'Subtotal'), value: money(sale.gross) },
    ];
    if (Number(sale.discount) > 0) totals.push({ label: label('الخصم', 'Discount'), value: `-${money(sale.discount)}` });
    totals.push({ label: label('الصافي قبل الضريبة', 'Net (excl. VAT)'), value: money(sale.net) });
    totals.push({ label: label('ضريبة القيمة المضافة', 'VAT'), value: money(sale.vat) });
    totals.push({ label: label('الإجمالي', 'TOTAL'), value: money(sale.total), bold: true });
    if (Number(sale.paid) > 0 && sale.payment === 'cash') {
      totals.push({ label: label('المدفوع', 'Paid'), value: money(sale.paid) });
      totals.push({ label: label('الباقي', 'Change'), value: money(sale.change_due || 0) });
    }
    const meta = [];
    if (receipt.show_cashier !== false) meta.push({ label: label('الكاشير', 'Cashier'), value: sale.cashier || sale.employee || '' });
    if (receipt.show_branch !== false && sale.branch_id) {
      const br = (state.branches || []).find((b) => b.id === sale.branch_id);
      if (br) meta.push({ label: label('الفرع', 'Branch'), value: br.name });
    }
    if (sale.note) meta.push({ label: label('ملاحظة', 'Note'), value: sale.note });
    return {
      kind: type,
      title,
      copy_label: duplicate ? label('نسخة مكررة', 'DUPLICATE') : '',
      header: lang === 'ar' ? (receipt.header_ar || '') : (receipt.header_en || ''),
      footer: lang === 'ar' ? (receipt.footer_ar || '') : (receipt.footer_en || ''),
      footer2: lang === 'ar' ? (receipt.thank_you_ar || '') : (receipt.thank_you_en || ''),
      store: storeBlock(),
      invoice: { number: sale.number || '', iso: sale.iso || '' },
      hijri: receipt.show_hijri !== false ? sale.hijri || '' : '',
      meta,
      items: (items || []).map((it) => ({
        name: pick(it) || '', qty: it.qty, price: it.price, total: it.line_total ?? it.price * it.qty,
      })),
      totals,
      payment: receipt.show_payment !== false ? `${payLabel(sale.payment)}${sale.payment === 'split' ? '' : ''}` : '',
      payment_method: sale.payment || '',
      qr: receipt.show_barcode === false || sale.qr ? sale.qr || '' : sale.qr || '',
    };
  }
  function buildReportDoc(session, { type = 'register_report' } = {}) {
    const label = (a, e) => (ar() ? a : e);
    return {
      kind: type,
      title: label('تقرير إغلاق الصندوق', 'REGISTER REPORT'),
      store: storeBlock(),
      invoice: { number: session.register ? `${session.register}` : '', iso: new Date(session.closed_at || Date.now()).toISOString() },
      meta: [
        { label: label('الكاشير', 'Cashier'), value: session.employee || '' },
        { label: label('الحالة', 'Status'), value: session.status || '' },
        { label: label('عدد الفواتير', 'Sales'), value: String(session.salesCount ?? 0) },
      ],
      items: [],
      totals: [
        { label: label('الرصيد الافتتاحي', 'Opening'), value: money(session.opening || 0) },
        { label: label('مبيعات نقدية', 'Cash sales'), value: money(session.cashSales || 0) },
        { label: label('مبيعات بطاقة', 'Card sales'), value: money(session.cardSales || 0) },
        { label: label('مرتجعات نقدية', 'Cash refunds'), value: money(session.cashRefunds || 0) },
        { label: label('المصروفات', 'Expenses'), value: money(session.expenses || 0) },
        { label: label('إجمالي المبيعات', 'Total sales'), value: money(session.total || 0) },
        { label: label('الضريبة', 'VAT'), value: money(session.vat || 0) },
        { label: label('النقد المتوقع', 'Expected cash'), value: money(session.expectedCash || 0), bold: true },
        ...(session.counted === null || session.counted === undefined ? [] : [
          { label: label('النقد الفعلي', 'Counted cash'), value: money(session.counted) },
          { label: label('الفرق', 'Difference'), value: money(session.difference || 0), bold: true },
        ]),
      ],
      footer: state.settings.receipt?.footer_ar && ar() ? state.settings.receipt.footer_ar : '',
    };
  }
  function buildTestDoc() {
    const label = (a, e) => (ar() ? a : e);
    return {
      kind: 'test',
      title: label('اختبار الطباعة', 'TEST RECEIPT'),
      store: storeBlock(),
      invoice: { number: 'TEST', iso: new Date().toISOString() },
      meta: [
        { label: label('التاريخ', 'Date'), value: new Date().toLocaleString() },
        { label: label('الحالة', 'Status'), value: label('الطباعة تعمل', 'Printer is working') },
      ],
      items: [{ name: label('صنف تجريبي', 'Test item'), qty: 1, price: 1000, total: 1000 }],
      totals: [{ label: label('الإجمالي', 'TOTAL'), value: '10.00', bold: true }],
      footer: label('إيصال اختبار من نظام SnS', 'Test receipt from SnS POS'),
    };
  }
  function buildKitchenDoc(ticket) {
    return {
      kind: 'kitchen_ticket',
      title: ticket?.title || (ar() ? 'تذكرة المطبخ' : 'KITCHEN TICKET'),
      store: { ...storeBlock(), address: '', phone: '', vat: '', crn: '' },
      invoice: { number: ticket?.number || '', iso: new Date().toISOString() },
      meta: ticket?.meta || [],
      items: ticket?.items || [],
      totals: [],
      footer: ticket?.note || '',
    };
  }

  // ---------- device payload builders ----------
  function eposXml(doc, printer) {
    const out = [];
    const push = (s) => out.push(s);
    const text = (value, { align = 'left', bold = false, dw = false, dh = false } = {}) => {
      if (value === '' || value === null || value === undefined) return;
      const attrs = [];
      if (bold) attrs.push('font="font_b"');
      if (dw) attrs.push('width="2"');
      if (dh) attrs.push('height="2"');
      push(`<alignment align="${align}"/><text ${attrs.join(' ')}>${xmlEsc(value)}&#10;</text>`);
    };
    push('<initialize/>');
    const s = doc.store || {};
    if (s.name) text(s.name, { align: 'center', bold: true, dw: true, dh: true });
    if (s.branch) text(s.branch, { align: 'center' });
    if (s.address) text(s.address, { align: 'center' });
    if (s.phone) text(`Tel: ${s.phone}`, { align: 'center' });
    if (s.vat) text(`VAT: ${s.vat}`, { align: 'center' });
    if (s.crn) text(`CR: ${s.crn}`, { align: 'center' });
    text('------------------------------------------------');
    if (doc.title) text(doc.title, { align: 'center', bold: true });
    if (doc.header) text(doc.header, { align: 'center' });
    if (doc.invoice?.number) text(`# ${doc.invoice.number}  ${String(doc.invoice.iso || '').slice(0, 16).replace('T', ' ')}`);
    if (doc.copy_label) text(doc.copy_label, { align: 'center', bold: true });
    for (const row of doc.meta || []) if (row?.label) text(`${row.label}: ${row.value ?? ''}`);
    text('------------------------------------------------');
    for (const item of doc.items || []) {
      text(item.name || '');
      text(`  ${item.qty} x ${money(item.price)} = ${money(item.total)}`);
    }
    text('------------------------------------------------');
    for (const row of doc.totals || []) if (row?.label !== undefined) text(`${row.label}: ${row.value ?? ''}`, { bold: !!row.bold });
    if (doc.payment) text(`Payment: ${doc.payment}`);
    if (doc.note) text(doc.note);
    if (doc.footer) text(doc.footer, { align: 'center' });
    if (doc.footer2) text(doc.footer2, { align: 'center' });
    const copies = Math.max(1, Math.min(5, Number(printer.copies) || 1));
    let body = out.join('');
    // ePOS printers support a native QR symbol; the TLV code is printed as a QR.
    if (doc.qr) body += `<symbol type="qrcode_model_2" level="level_m" width="6" align="center">${xmlEsc(doc.qr)}</symbol>`;
    body += '<feed line="3"/>';
    if (doc.openDrawer) body += '<pulse drawer="drawer_1" time="200"/>';
    if (printer.autocut) body += '<cut type="partial"/>';
    while (copies-- > 1) {
      body += out.join('');
      if (doc.openDrawer) body += '<pulse drawer="drawer_1" time="200"/>';
      if (printer.autocut) body += '<cut type="partial"/>';
    }
    return `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">${body}</epos-print></s:Body></s:Envelope>`;
  }

  function starXml(doc, printer) {
    const out = [];
    const text = (value, { align = 'left', bold = false, dw = false, dh = false } = {}) => {
      if (value === '' || value === null || value === undefined) return;
      const attrs = [];
      if (bold) attrs.push('emphasis="true"');
      if (dw) attrs.push('width="2"');
      if (dh) attrs.push('height="2"');
      out.push(`<alignment position="${align}"/><text ${attrs.join(' ')}>${xmlEsc(value)}&#10;</text>`);
    };
    const s = doc.store || {};
    if (s.name) text(s.name, { align: 'center', bold: true, dw: true, dh: true });
    if (s.branch) text(s.branch, { align: 'center' });
    if (s.address) text(s.address, { align: 'center' });
    if (s.phone) text(`Tel: ${s.phone}`, { align: 'center' });
    if (s.vat) text(`VAT: ${s.vat}`, { align: 'center' });
    text('------------------------------------------------');
    if (doc.title) text(doc.title, { align: 'center', bold: true });
    if (doc.copy_label) text(doc.copy_label, { align: 'center', bold: true });
    if (doc.invoice?.number) text(`# ${doc.invoice.number}  ${String(doc.invoice.iso || '').slice(0, 16).replace('T', ' ')}`);
    for (const row of doc.meta || []) if (row?.label) text(`${row.label}: ${row.value ?? ''}`);
    text('------------------------------------------------');
    for (const item of doc.items || []) {
      text(item.name || '');
      text(`  ${item.qty} x ${money(item.price)} = ${money(item.total)}`);
    }
    text('------------------------------------------------');
    for (const row of doc.totals || []) if (row?.label !== undefined) text(`${row.label}: ${row.value ?? ''}`, { bold: !!row.bold });
    if (doc.payment) text(`Payment: ${doc.payment}`);
    if (doc.footer) text(doc.footer, { align: 'center' });
    const copies = Math.max(1, Math.min(5, Number(printer.copies) || 1));
    let body = `<initialize/>${out.join('')}`;
    if (doc.qr) body += `<barcode type="qrcode" level="m" align="center">${xmlEsc(doc.qr)}</barcode>`;
    body += '<feed lines="3"/>';
    if (doc.openDrawer) body += '<pulse drawer="drawer1" time="200"/>';
    if (printer.autocut) body += '<cutpaper linefeed="1" type="partial"/>';
    while (copies-- > 1) {
      body += out.join('');
      if (printer.autocut) body += '<cutpaper linefeed="1" type="partial"/>';
    }
    return `<?xml version="1.0" encoding="utf-8"?><document xmlns="http://www.star-m.jp/starwebprnt/document">${body}</document>`;
  }

  function endpoint(printer, fallbackPort) {
    const host = printer.host;
    const port = Number(printer.port) || fallbackPort;
    return `http://${host}${port && port !== 80 ? `:${port}` : ''}`;
  }

  function receiptBytes(doc, printer) {
    return buildReceiptBytes(doc, {
      encoding: ['cp1256', 'cp1252', 'utf8'].includes(printer.encoding) ? printer.encoding : 'cp1256',
      paperWidth: String(printer.paper_width || '80') === '58' ? '58' : '80',
      copies: Number(printer.copies) || 1,
      autocut: printer.autocut !== 0 && printer.autocut !== false,
      arabic: printer.arabic !== 0 && printer.arabic !== false,
    });
  }
  function toBase64(bytes) {
    let out = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    return btoa(out);
  }
  const BLE_SERVICES = [
    '000018f0-0000-1000-8000-00805f9b34fb',
    '49535343-fe7d-4ae5-8fa9-9fafd205e455',
    'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  ];
  const usbParts = (host) => {
    const m = /^usb:([0-9a-f]+):([0-9a-f]+)$/i.exec(String(host || ''));
    return m ? { vendorId: parseInt(m[1], 16), productId: parseInt(m[2], 16) } : null;
  };
  async function findUsb(printer) {
    if (!navigator.usb) throw new Error(L('هذا المتصفح لا يدعم طابعات USB. استخدم Chrome أو Edge على أندرويد أو كمبيوتر.', 'This browser cannot use USB printers. Use Chrome or Edge on Android or a computer.'));
    const ids = usbParts(printer?.host);
    const devices = await navigator.usb.getDevices();
    const device = ids ? devices.find((d) => d.vendorId === ids.vendorId && d.productId === ids.productId) : devices[0];
    if (!device) throw new Error(L('طابعة USB غير موصولة. وصّل الكابل وشغّل الطابعة ثم أعد المحاولة.', 'The USB printer is not connected. Plug it in, turn it on and try again.'));
    return device;
  }
  async function pickUsb() {
    if (!navigator.usb) throw new Error(L('هذا المتصفح لا يدعم طابعات USB. استخدم Chrome أو Edge.', 'This browser cannot use USB printers. Use Chrome or Edge.'));
    const device = await navigator.usb.requestDevice({ filters: [] });
    const hex = (n) => Number(n).toString(16).padStart(4, '0');
    return { name: device.productName || device.manufacturerName || L('طابعة USB', 'USB printer'), host: `usb:${hex(device.vendorId)}:${hex(device.productId)}` };
  }
  async function usbPrint(printer, bytes) {
    let device;
    try {
      device = await findUsb(printer);
      await device.open();
      if (!device.configuration) await device.selectConfiguration(1);
      const iface = device.configuration.interfaces.find((i) => i.alternate.endpoints.some((e) => e.direction === 'out' && e.type === 'bulk'));
      if (!iface) throw new Error(L('لم نجد منفذ طباعة في هذه الطابعة.', 'No printer output was found on this device.'));
      await device.claimInterface(iface.interfaceNumber);
      const ep = iface.alternate.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk');
      const size = Math.max(64, Math.min(4096, ep.packetSize || 64));
      for (let i = 0; i < bytes.length; i += size) await device.transferOut(ep.endpointNumber, bytes.slice(i, i + size));
      await device.releaseInterface(iface.interfaceNumber).catch(() => {});
      await device.close().catch(() => {});
      return { ok: true, confirmed: true, message: L('تمت الطباعة عبر USB', 'Printed through USB') };
    } catch (e) {
      try { if (device?.opened) await device.close(); } catch { /* already closed */ }
      return { ok: false, error: e?.message || L('تعذرت الطباعة عبر USB.', 'Could not print through USB.') };
    }
  }
  async function findBt(printer) {
    if (!navigator.bluetooth) throw new Error(L('هذا المتصفح لا يدعم طابعات البلوتوث. استخدم Chrome على أندرويد أو كمبيوتر.', 'This browser cannot use Bluetooth printers. Use Chrome on Android or a computer.'));
    const id = String(printer?.host || '').replace(/^bt:/, '');
    const devices = navigator.bluetooth.getDevices ? await navigator.bluetooth.getDevices() : [];
    const device = devices.find((d) => d.id === id);
    if (!device) throw new Error(L('طابعة البلوتوث غير متصلة. قرّب الطابعة وشغّلها ثم أعد المحاولة.', 'The Bluetooth printer is not available. Keep it near, turn it on and try again.'));
    return device;
  }
  async function pickBt() {
    if (!navigator.bluetooth) throw new Error(L('هذا المتصفح لا يدعم طابعات البلوتوث. استخدم Chrome على أندرويد أو كمبيوتر.', 'This browser cannot use Bluetooth printers. Use Chrome on Android or a computer.'));
    const device = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: BLE_SERVICES });
    return { name: device.name || L('طابعة بلوتوث', 'Bluetooth printer'), host: `bt:${device.id}` };
  }
  async function btPrint(printer, bytes) {
    let device;
    try {
      device = await findBt(printer);
      const server = await device.gatt.connect();
      let char = null;
      for (const service of await server.getPrimaryServices()) {
        for (const c of await service.getCharacteristics()) {
          if (c.properties.writeWithoutResponse || c.properties.write) { char = c; break; }
        }
        if (char) break;
      }
      if (!char) throw new Error(L('هذه الطابعة لا تقبل بيانات الطباعة.', 'This printer does not accept print data.'));
      const size = 100;
      for (let i = 0; i < bytes.length; i += size) {
        const part = bytes.slice(i, i + size);
        if (char.properties.writeWithoutResponse && char.writeValueWithoutResponse) await char.writeValueWithoutResponse(part);
        else await char.writeValue(part);
        await new Promise((r) => setTimeout(r, 20));
      }
      device.gatt.disconnect();
      return { ok: true, confirmed: true, message: L('تمت الطباعة عبر البلوتوث', 'Printed through Bluetooth') };
    } catch (e) {
      try { device?.gatt?.disconnect(); } catch { /* already disconnected */ }
      return { ok: false, error: e?.message || L('تعذرت الطباعة عبر البلوتوث.', 'Could not print through Bluetooth.') };
    }
  }
  async function autoPairAgent() {
    const cfg = getAgentConfig();
    try {
      const res = await fetchWithTimeout(`${cfg.url}/health`, { headers: { 'X-Pair-Request': '1', ...(cfg.token ? { 'X-Print-Token': cfg.token } : {}) } }, 2500);
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      const data = await res.json().catch(() => ({}));
      if (data.pair_token && data.pair_token !== cfg.token) {
        setAgentConfig({ url: cfg.url, token: data.pair_token });
        await fetchWithTimeout(`${cfg.url}/pair`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Print-Token': data.pair_token }, body: '{}' }, 2500).catch(() => {});
        return { ...data, ok: true, paired: true, url: cfg.url };
      }
      return { ...data, ok: true, url: cfg.url };
    } catch (e) {
      return { ok: false, error: e?.name === 'AbortError' ? 'timeout' : (e?.message || 'not reachable') };
    }
  }
  async function deviceCheck(printer) {
    if (printer.transport === 'usb') {
      if (!navigator.usb) return { ok: false, error: 'USB printing needs Chrome or Edge.' };
      try {
        const device = await findUsb(printer);
        await device.open();
        if (!device.configuration) await device.selectConfiguration(1);
        const iface = device.configuration.interfaces.find((i) => i.alternate.endpoints.some((e) => e.direction === 'out' && e.type === 'bulk'));
        if (!iface) throw new Error('No printer output was found.');
        await device.close().catch(() => {});
        return { ok: true };
      } catch (e) { return { ok: false, error: e?.message || 'USB printer not available' }; }
    }
    if (printer.transport === 'bluetooth') {
      if (!navigator.bluetooth) return { ok: false, error: 'Bluetooth printing needs Chrome.' };
      try {
        const device = await findBt(printer);
        const server = await device.gatt.connect();
        await server.getPrimaryServices();
        device.gatt.disconnect();
        return { ok: true };
      } catch (e) { return { ok: false, error: e?.message || 'Bluetooth printer not available' }; }
    }
    return { ok: true };
  }

  // Send one job to one printer. Returns { ok, message, error, duplicate }.
  async function dispatch(printer, doc, jobId) {
    const transport = printer.transport || 'agent';
    const payloadDoc = { ...doc, openDrawer: !!printer.drawer && (doc.payment_method === 'cash' || doc.payment_method === 'split') };
    if (transport === 'usb') return usbPrint(printer, receiptBytes(payloadDoc, printer));
    if (transport === 'bluetooth') return btPrint(printer, receiptBytes(payloadDoc, printer));
    if (transport === 'agent') {
      let cfg = getAgentConfig();
      if (!cfg.token) {
        const paired = await autoPairAgent();
        cfg = getAgentConfig();
        if (!cfg.token) return { ok: false, error: paired.error || L('شغّل مساعد الطباعة ثم أعد المحاولة.', 'Start the print helper, then try again.') };
      }
      try {
        const bytes = receiptBytes(payloadDoc, printer);
        const res = await fetchWithTimeout(`${cfg.url}/print`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'X-Print-Token': cfg.token },
          body: JSON.stringify({
            job_id: jobId,
            printer: { name: printer.name, host: printer.host, port: Number(printer.port) || 9100 },
            bytes_base64: toBase64(bytes),
          }),
        }, 15000);
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) return { ok: false, error: data.error || data.message || `Agent HTTP ${res.status}` };
        if (data.duplicate) return { ok: true, duplicate: true, message: L('هذه النسخة طُبعت بالفعل ولم تُعد طباعتها.', 'This job was already printed; it was not printed again.') };
        return { ok: true, confirmed: !!data.printed, message: L('تمت الطباعة', 'Printed') };
      } catch (e) {
        return { ok: false, error: e?.name === 'AbortError' ? L('انتهت مهلة مساعد الطباعة', 'Print helper timed out') : L(`تعذر الوصول إلى مساعد الطباعة (${e?.message || e})`, `Could not reach the print helper (${e?.message || e})`) };
      }
    }
    if (transport === 'epson_epos') {
      const url = `${endpoint(printer, 80)}/cgi-bin/epos/service.cgi?devid=local_printer&timeout=10000`;
      try {
        const res = await fetchWithTimeout(url, {
          method: 'POST', mode: 'cors', headers: { 'content-type': 'text/xml; charset=utf-8', SOAPAction: '""' },
          body: eposXml(payloadDoc, printer),
        }, 12000);
        const text = await res.text().catch(() => '');
        if (!res.ok) return { ok: false, error: `ePOS HTTP ${res.status}` };
        if (!/<response[^>]*success="true"/i.test(text)) return { ok: false, error: L('رفض الطابعة أمر الطباعة (ePOS).', 'The ePOS printer did not confirm the job.') };
        return { ok: true, confirmed: true, message: L('تمت الطباعة عبر ePOS', 'Printed through ePOS-Print') };
      } catch (e) {
        return { ok: false, error: e?.name === 'AbortError' ? 'ePOS timeout' : L('تعذر الوصول إلى طابعة ePOS. تحقق من الشبكة ودعم المتصفح.', 'Could not reach the ePOS printer. Check the network and browser support.') };
      }
    }
    if (transport === 'star_webprnt') {
      const url = `${endpoint(printer, 80)}/StarWebPRNT/SendMessage`;
      try {
        const res = await fetchWithTimeout(url, {
          method: 'POST', mode: 'cors', headers: { 'content-type': 'text/xml; charset=utf-8' },
          body: starXml(payloadDoc, printer),
        }, 12000);
        const text = await res.text().catch(() => '');
        if (!res.ok) return { ok: false, error: `WebPRNT HTTP ${res.status}` };
        if (/<error/i.test(text)) return { ok: false, error: L('رفضت طابعة Star الأمر.', 'The Star printer did not confirm the job.') };
        return { ok: true, confirmed: true, message: L('تمت الطباعة عبر Star WebPRNT', 'Printed through Star WebPRNT') };
      } catch (e) {
        return { ok: false, error: e?.name === 'AbortError' ? 'WebPRNT timeout' : L('تعذر الوصول إلى طابعة Star WebPRNT. تحقق من الشبكة ودعم المتصفح.', 'Could not reach the Star WebPRNT printer. Check the network and browser support.') };
      }
    }
    return { ok: false, error: L('نوع الاتصال غير مدعوم لهذه الطابعة.', 'This printer transport is not supported.') };
  }

  async function createJobRecord({ jobId, type, printer, saleId, doc }) {
    try {
      return await api('POST', '/api/print-jobs', {
        job_id: jobId, type, printer_id: printer.id, sale_id: saleId || null, payload: doc,
      });
    } catch (e) {
      // The job log is required; without it printing is not attempted.
      throw new Error(e.message || 'Could not create the print job.');
    }
  }
  async function updateJob(id, status, error = '') {
    try { await api('PATCH', `/api/print-jobs/${id}`, { status, error: String(error || '').slice(0, 300) }); }
    catch { /* the local result is still shown */ }
  }

  // Run a structured job to a given printer and record the result.
  async function runJob(printer, doc, { type = doc.kind || 'receipt', saleId = null, jobId = null, existingJob = null } = {}) {
    if (!printer) throw new Error(L('لم يتم اختيار طابعة.', 'No printer selected.'));
    if (!printer.enabled && printer.enabled !== undefined) throw new Error(L('الطابعة معطلة.', 'This printer is disabled.'));
    const id = existingJob?.id || null;
    const jobKey = jobId || existingJob?.job_id || null;
    if (printer.transport === 'browser') return { ok: false, fallback: true };
    let job;
    if (existingJob?.id) {
      // Retry: reset the same job server-side. The job id stays the same so the
      // agent never prints it twice if the first attempt actually reached the printer.
      job = (await api('POST', `/api/print-jobs/${existingJob.id}/retry`, {})).job;
    } else {
      job = (await createJobRecord({ jobId: jobKey || crypto.randomUUID(), type, printer, saleId, doc })).job;
    }
    const result = await dispatch(printer, doc, job.job_id);
    if (result.ok) await updateJob(job.id, 'completed', '');
    else await updateJob(job.id, 'failed', result.error || 'Print failed');
    await reportStatus(printer.id, result.ok, result.ok ? '' : result.error, 'job');
    return { ...result, job };
  }

  async function printSaleReceipt(sale, items, { duplicate = false, type = 'receipt' } = {}) {
    const printer = defaultPrinter(sale.branch_id || state.branchId);
    if (!printer || printer.transport === 'browser') return { ok: false, fallback: true, printer };
    const doc = buildSaleDoc(sale, items, { type: type === 'refund' ? 'refund' : 'receipt', duplicate });
    try {
      const result = await runJob(printer, doc, { type: duplicate ? 'duplicate' : type, saleId: sale.id });
      if (!result.ok && result.error) toast(result.error, true);
      return result;
    } catch (e) { toast(e.message, true); return { ok: false, error: e.message }; }
  }
  async function printDocument(printer, doc, opts = {}) {
    try {
      const result = await runJob(printer, doc, opts);
      if (!result.ok && result.error) toast(result.error, true);
      return result;
    } catch (e) { toast(e.message, true); return { ok: false, error: e.message }; }
  }
  async function retryJob(job) {
    const printer = (state.printers || []).find((p) => p.id === job.printer_id);
    if (!printer) { toast(L('الطابعة غير موجودة.', 'Printer not found.'), true); return { ok: false }; }
    const doc = job.payload || {};
    try {
      const result = await runJob(printer, doc, { type: job.type, saleId: job.sale_id, existingJob: job });
      toast(result.ok ? (result.duplicate ? result.message : L('تمت إعادة الطباعة', 'Reprinted')) : result.error, !result.ok);
      return result;
    } catch (e) { toast(e.message, true); return { ok: false, error: e.message }; }
  }
  async function testReceipt(printer) {
    return printDocument(printer, buildTestDoc(), { type: 'test' });
  }

  return {
    loadPrinters, loadJobs, savePrinter, deletePrinter, reportStatus, defaultPrinter,
    agentHealth, agentProbe, autoPairAgent, deviceCheck, pickUsb, pickBt,
    buildSaleDoc, buildReportDoc, buildTestDoc, buildKitchenDoc,
    dispatch, runJob, printSaleReceipt, printDocument, retryJob, testReceipt,
    eposXml, starXml, getAgentConfig, setAgentConfig,
    isDesktop: isDesktopPOS, listSystemPrinters: listWindowsPrinters, printWithWindowsPrinter,
    getWindowsPrinter, setWindowsPrinter, getPrintMode, setPrintMode,
  };
}

export { buildReceiptBytes, receiptText, PAPER_COLUMNS };
