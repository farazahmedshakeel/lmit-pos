// Central printing service for SnS PoS.
import { UI_BN, UI_UR } from './i18n-extra.js';
// Structured print jobs go to a printer through one of the supported transports:
//   agent        - SnS Print Agent on the local PC (Windows/macOS/Linux), raw ESC/POS over TCP
//   epson_epos   - Epson ePOS-Print XML over HTTP (works from Safari on iPadOS where supported)
//   star_webprnt - Star WebPRNT XML over HTTP (works from Safari on iPadOS where supported)
//   browser      - the existing browser print dialog (AirPrint / system printer), opt-in only
// Every job is recorded by the POS worker before it is sent, and its status is
// only marked "completed" after the transport confirms it. The agent de-duplicates
// by job id, so retrying a job never prints the same receipt twice.

import { buildReceiptBytes, receiptText, PAPER_COLUMNS } from './escpos.js';
import { showPrintPreview } from './print-preview.js';
import { isAndroid as isAndroidDevice, printHtml as androidPrintHtml, receiptPrinterName, listAllPrinters, savedPrinters as androidSavedPrinters, setAssignments as setAndroidAssignments } from './android-print.js';

const AGENT_KEY = 'pos_print_agent';

export function getAgentConfig() {
  // The Windows desktop app runs the print agent inside itself and gives the
  // page its address and token, so no pairing steps are needed there.
  const builtIn = typeof window !== 'undefined' && window.snsDesktop ? window.snsDesktop.printAgent : null;
  if (builtIn && builtIn.url) {
    return { url: String(builtIn.url).replace(/\/+$/, ''), token: String(builtIn.token || '') };
  }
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
  if (isAndroidDevice()) return receiptPrinterName();
  try { return localStorage.getItem(WIN_PRINTER_KEY) || ''; } catch { return ''; }
}
export function setWindowsPrinter(name) {
  if (isAndroidDevice()) {
    const key = String(name || '');
    const match = androidSavedPrinters().find((p) => p.name === key || p.id === key);
    if (match) setAndroidAssignments({ receipt: match.id });
    return;
  }
  try { localStorage.setItem(WIN_PRINTER_KEY, String(name || '')); } catch { /* ignore */ }
}
export function getPrintMode() {
  try { return localStorage.getItem(PRINT_MODE_KEY) === 'preview' ? 'preview' : 'auto'; } catch { return 'auto'; }
}
export function setPrintMode(mode) {
  try {
    const m = mode === 'preview' ? 'preview' : 'auto';
    localStorage.setItem(PRINT_MODE_KEY, m);
    localStorage.setItem(PREVIEW_KEYS.receipt, m === 'preview' ? '1' : '0');
  } catch { /* ignore */ }
}
// Independent print preview switches: receipt, report and label.
const PREVIEW_KEYS = { receipt: 'pos_preview_receipt', report: 'pos_preview_report', label: 'pos_preview_label' };
export function getPreview(kind) {
  try {
    const key = PREVIEW_KEYS[kind];
    if (!key) return false;
    const v = localStorage.getItem(key);
    if (v === '1') return true;
    if (v === '0') return false;
    // Preview is on by default for receipts, reports and labels. The owner can
    // turn it off for any kind in Settings > Printers.
    return true;
  } catch { return true; }
}
export function setPreview(kind, on) {
  try {
    const key = PREVIEW_KEYS[kind];
    if (!key) return;
    localStorage.setItem(key, on ? '1' : '0');
    if (kind === 'receipt') localStorage.setItem(PRINT_MODE_KEY, on ? 'preview' : 'auto');
  } catch { /* ignore */ }
}
export async function listWindowsPrinters() {
  if (isAndroidDevice()) return listAllPrinters();
  if (!isDesktopPOS()) return { ok: false, printers: [], error: 'System printers are available in the Windows app.' };
  try { return await window.snsDesktop.listPrinters(); }
  catch (e) { return { ok: false, printers: [], error: e?.message || 'Could not read the Windows printer list.' }; }
}
export async function printWithWindowsPrinter(html, { deviceName, widthMm = 80, heightMm = 0, pageSize = null, jobKind = '', target = null } = {}) {
  if (isAndroidDevice()) {
    // Android: the printer assignment for the document type decides the printer.
    // The label designer may pass its own saved label printer name explicitly.
    const explicit = jobKind === 'label' || jobKind === 'a4' ? deviceName : undefined;
    return androidPrintHtml(html, { widthMm, heightMm, pageSize, jobKind, target, explicitName: explicit });
  }
  if (!isDesktopPOS()) return { ok: false, error: 'System printing is available in the Windows app.' };
  try {
    return await window.snsDesktop.printHtml({
      html, deviceName: deviceName === undefined ? getWindowsPrinter() : deviceName,
      widthMm, heightMm, pageSize, jobKind,
    });
  } catch (e) { return { ok: false, error: e?.message || 'The printer did not accept the job.' }; }
}

// Chrome drops @page { size: 72mm auto } because a length followed by "auto"
// is not valid CSS. Measure the finished document and use a real height so
// thermal receipts and reports print on the roll width, not on A4.
export function fitAutoPageHeight(doc) {
  if (!doc) return;
  const styles = Array.from(doc.querySelectorAll('style'));
  const test = /@page\s*\{[^}]*?size:\s*[\d.]+mm\s+auto\b/i;
  if (!styles.some((s) => test.test(s.textContent || ''))) return;
  const body = doc.body;
  const root = doc.documentElement;
  if (!body || !root) return;
  const rect = body.getBoundingClientRect ? body.getBoundingClientRect() : { height: 0 };
  const px = Math.max(root.scrollHeight || 0, body.scrollHeight || 0, body.offsetHeight || 0, rect.height || 0);
  if (!(px > 0)) return;
  const heightMm = Math.max(20, Math.ceil((px * 25.4) / 96) + 2);
  const replace = /(@page\s*\{[^}]*?size:\s*)([\d.]+)mm\s+auto\b/gi;
  for (const s of styles) {
    const css = s.textContent || '';
    if (!test.test(css)) continue;
    s.textContent = css.replace(replace, `$1$2mm ${heightMm}mm`);
  }
}

// Print an HTML document from a hidden frame. This opens the normal print dialog
// in web browsers without a pop-up window, so pop-up blockers cannot stop it.
export function printHtmlInFrame(html) {
  return new Promise((resolve) => {
    if (typeof document === 'undefined' || !document.body) { resolve(); return; }
    const clean = String(html || '').replace(/<script[\s\S]*?<\/script>/gi, '');
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
    let settled = false;
    let timer = null;
    const cleanup = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { frame.remove(); } catch { /* ignore */ }
      resolve();
    };
    document.body.appendChild(frame);
    const doc = frame.contentDocument || frame.contentWindow?.document;
    if (!doc) { cleanup(); return; }
    doc.open(); doc.write(clean); doc.close();
    const fw = frame.contentWindow;
    const run = async () => {
      // Wait briefly for styles and fonts to lay out, then print once.
      try { await Promise.race([doc.fonts?.ready || Promise.resolve(), new Promise((r) => setTimeout(r, 1200))]); } catch { /* ignore */ }
      try { fitAutoPageHeight(doc); } catch { /* ignore */ }
      setTimeout(() => {
        try { fw.addEventListener('afterprint', cleanup, { once: true }); } catch { /* ignore */ }
        try { fw.focus(); fw.print(); } catch { /* ignore */ }
        // Some browsers do not fire afterprint. Remove the hidden frame later.
        timer = setTimeout(cleanup, 60000);
      }, 150);
    };
    if (doc.readyState === 'complete') run();
    else frame.addEventListener('load', run, { once: true });
  });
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
  const L = (a, e) => (ar() ? a : (state.lang === 'bn' ? (UI_BN[e] || e) : state.lang === 'ur' ? (UI_UR[e] || e) : e));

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
    // Android prints documents through the device printer manager and assignments.
    if (isAndroidDevice()) return null;
    const list = (state.printers || []).filter((p) => p.enabled && (p.transport === 'browser' || p.transport === 'agent' || p.transport === 'epson_epos' || p.transport === 'star_webprnt'));
    // A branch must never send its receipts to another branch's printer.
    const inBranch = list.filter((p) => branchId && Number(p.branch_id) === Number(branchId));
    return inBranch.find((p) => p.is_default) || null;
  }

  // ---------- agent ----------
  async function agentHealth(override) {
    // Test connection can check the typed address without saving it first.
    const cfg = override
      ? { url: String(override.url || '').replace(/\/+$/, '') || 'http://127.0.0.1:17890', token: String(override.token || '') }
      : getAgentConfig();
    try {
      // /health needs no token, so keep it a simple GET without extra headers.
      const res = await fetchWithTimeout(`${cfg.url}/health`, {}, 3500);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false, status: res.status,
          code: res.status === 401 ? 'bad_token' : res.status === 403 ? 'origin' : 'http',
          error: data.error || `HTTP ${res.status}`, url: cfg.url,
        };
      }
      if (!data || data.name !== 'sns-print-agent') {
        return { ok: false, code: 'wrong_server', error: 'The address did not answer as the SnS Print Agent.', url: cfg.url };
      }
      return { ...data, ok: true, url: cfg.url };
    } catch (e) {
      return { ok: false, code: e?.name === 'AbortError' ? 'timeout' : 'unreachable', error: e?.message || 'not reachable', url: cfg.url };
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
    const receipt = state.settings.receipt || {};
    return {
      name: seller.name || seller.name_ar || store.name || '',
      branch: seller.branch_name || branch?.name || '',
      address: seller.address || [seller.street, seller.district, seller.city].filter(Boolean).join('، '),
      phone: receipt.phone || seller.phone || store.phone || '',
      email: seller.email || store.email || '',
      vat: seller.vat || '',
      crn: seller.crn || '',
    };
  }
  function receiptLang() {
    const lang = state.settings.receipt?.lang || 'auto';
    return lang === 'auto' ? (state.lang === 'ar' ? 'ar' : 'en') : lang;
  }
  function payLabel(method) {
    const map = receiptLang() === 'ar'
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
      { label: label('الإجمالي قبل الخصم', 'Subtotal'), value: money(sale.gross), bold: true },
    ];
    if (Number(sale.discount) > 0) totals.push({ label: label('الخصم', 'Discount'), value: `-${money(sale.discount)}`, bold: true });
    totals.push({ label: label('الصافي قبل الضريبة', 'Net (excl. VAT)'), value: money(sale.net), bold: true });
    totals.push({ label: label('ضريبة القيمة المضافة', 'VAT'), value: money(sale.vat), bold: true });
    totals.push({ label: label('الإجمالي', 'TOTAL'), value: money(sale.total), bold: true });
    if (Number(sale.paid) > 0 && sale.payment === 'cash') {
      totals.push({ label: label('المدفوع', 'Paid'), value: money(sale.paid), bold: true });
      totals.push({ label: label('الباقي', 'Change'), value: money(sale.change_due || 0), bold: true });
    }
    const meta = [];
    if (receipt.show_cashier !== false) meta.push({ label: label('الكاشير', 'Cashier'), value: sale.cashier || sale.employee || '' });
    if (receipt.show_branch !== false && sale.branch_id) {
      const br = (state.branches || []).find((b) => b.id === sale.branch_id);
      if (br) meta.push({ label: label('الفرع', 'Branch'), value: br.name });
    }
    if (sale.note) meta.push({ label: label('ملاحظة', 'Note'), value: sale.note });
    const showThanks = receipt.show_thank_you !== false;
    const thanksText = lang === 'ar' ? (receipt.thank_you_ar || receipt.footer_ar || '') : (receipt.thank_you_en || receipt.footer_en || '');
    return {
      kind: type,
      lang,
      title,
      copy_label: duplicate ? label('نسخة مكررة', 'DUPLICATE') : '',
      header: lang === 'ar' ? (receipt.header_ar || '') : (receipt.header_en || ''),
      footer: showThanks ? thanksText : '',
      footer2: '',
      footer_align: ['left', 'right'].includes(receipt.thank_you_pos) ? receipt.thank_you_pos : 'center',
      store: (() => {
        const s = storeBlock();
        return {
          ...s,
          address: receipt.show_address === false ? '' : s.address,
          phone: receipt.show_phone === false ? '' : s.phone,
          email: receipt.show_email === false ? '' : s.email,
          vat: receipt.show_vat_no === false ? '' : s.vat,
          crn: receipt.show_crn === false ? '' : s.crn,
        };
      })(),
      invoice: { number: sale.number || '', iso: sale.iso || '' },
      hijri: receipt.show_hijri !== false ? sale.hijri || '' : '',
      meta,
      items: (items || []).map((it) => ({
        name: pick(it) || '', qty: it.qty, price: it.price, total: it.line_total ?? it.price * it.qty,
      })),
      totals,
      payment: receipt.show_payment !== false ? `${payLabel(sale.payment)}${sale.payment === 'split' ? '' : ''}` : '',
      payment_method: sale.payment || '',
      // The ZATCA QR is part of the tax invoice and is always printed, independent of the number barcode setting.
      qr: sale.qr || '',
    };
  }
  function buildReportDoc(session, { type = 'register_report' } = {}) {
    const lang = receiptLang();
    const label = (a, e) => (lang === 'ar' ? a : e);
    return {
      kind: type,
      lang,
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
        { label: label('مبيعات نقدية', 'Cash sales'), value: money(session.byMethod?.cash ?? session.cashSales ?? 0) },
        { label: label('مبيعات مدى', 'Mada sales'), value: money(session.byMethod?.mada || 0) },
        { label: label('مبيعات بطاقة', 'Card sales'), value: money(session.byMethod?.card ?? Math.max(0, Number(session.cardSales || 0) - Number(session.byMethod?.mada || 0))) },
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
      footer: state.settings.receipt?.show_thank_you === false ? ''
        : (lang === 'ar' ? (state.settings.receipt?.thank_you_ar || state.settings.receipt?.footer_ar || '') : (state.settings.receipt?.thank_you_en || state.settings.receipt?.footer_en || '')),
      footer_align: ['left', 'right'].includes(state.settings.receipt?.thank_you_pos) ? state.settings.receipt.thank_you_pos : 'center',
    };
  }
  function buildTestDoc() {
    const lang = receiptLang();
    const label = (a, e) => (lang === 'ar' ? a : e);
    return {
      kind: 'test',
      lang,
      title: label('اختبار الطباعة', 'TEST RECEIPT'),
      store: storeBlock(),
      invoice: { number: 'TEST', iso: new Date().toISOString() },
      meta: [
        { label: label('التاريخ', 'Date'), value: new Date().toLocaleString() },
        { label: label('الحالة', 'Status'), value: label('الطباعة تعمل', 'Printer is working') },
      ],
      items: [{ name: label('صنف تجريبي', 'Test item'), qty: 1, price: 1000, total: 1000 }],
      totals: [{ label: label('الإجمالي', 'TOTAL'), value: '10.00', bold: true }],
      footer: label('إيصال اختبار', 'Test receipt'),
    };
  }
  function buildKitchenDoc(ticket) {
    const lang = receiptLang();
    return {
      kind: 'kitchen_ticket',
      lang,
      title: ticket?.title || (lang === 'ar' ? 'تذكرة المطبخ' : 'KITCHEN TICKET'),
      store: { ...storeBlock(), address: '', phone: '', email: '', vat: '', crn: '' },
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
    const ar = doc.lang === 'ar';
    if (s.name) text(s.name, { align: 'center', bold: true, dw: true, dh: true });
    if (s.branch) text(s.branch, { align: 'center' });
    if (s.address) text(s.address, { align: 'center' });
    if (s.phone) text(`${ar ? 'هاتف' : 'Tel'}: ${s.phone}`, { align: 'center' });
    if (s.email) text(s.email, { align: 'center' });
    if (s.vat) text(`${ar ? 'الرقم الضريبي' : 'VAT'}: ${s.vat}`, { align: 'center' });
    if (s.crn) text(`${ar ? 'السجل التجاري' : 'CR'}: ${s.crn}`, { align: 'center' });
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
    if (doc.payment) text(`${doc.lang === 'ar' ? 'الدفع' : 'Payment'}: ${doc.payment}`, { bold: true });
    if (doc.note) text(doc.note);
    if (doc.footer) text(doc.footer, { align: doc.footer_align || 'center' });
    if (doc.footer2) text(doc.footer2, { align: doc.footer_align || 'center' });
    const copies = Math.max(1, Math.min(5, Number(printer.copies) || 1));
    const base = out.join('');
    // Every copy gets its own QR, feed, drawer pulse and cut.
    const one = () => base
      + (doc.qr ? `<symbol type="qrcode_model_2" level="level_m" width="6" align="center">${xmlEsc(doc.qr)}</symbol>` : '')
      + '<feed line="3"/>'
      + (doc.openDrawer ? '<pulse drawer="drawer_1" time="200"/>' : '')
      + (printer.autocut ? '<cut type="partial"/>' : '');
    let body = '';
    for (let n = 0; n < copies; n++) body += one();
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
    const ar = doc.lang === 'ar';
    if (s.name) text(s.name, { align: 'center', bold: true, dw: true, dh: true });
    if (s.branch) text(s.branch, { align: 'center' });
    if (s.address) text(s.address, { align: 'center' });
    if (s.phone) text(`${ar ? 'هاتف' : 'Tel'}: ${s.phone}`, { align: 'center' });
    if (s.email) text(s.email, { align: 'center' });
    if (s.vat) text(`${ar ? 'الرقم الضريبي' : 'VAT'}: ${s.vat}`, { align: 'center' });
    if (s.crn) text(`${ar ? 'السجل التجاري' : 'CR'}: ${s.crn}`, { align: 'center' });
    text('------------------------------------------------');
    if (doc.title) text(doc.title, { align: 'center', bold: true });
    if (doc.header) text(doc.header, { align: 'center' });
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
    if (doc.payment) text(`${doc.lang === 'ar' ? 'الدفع' : 'Payment'}: ${doc.payment}`, { bold: true });
    if (doc.note) text(doc.note);
    if (doc.footer) text(doc.footer, { align: doc.footer_align || 'center' });
    if (doc.footer2) text(doc.footer2, { align: doc.footer_align || 'center' });
    const copies = Math.max(1, Math.min(5, Number(printer.copies) || 1));
    const base = out.join('');
    // Every copy gets its own QR, feed, drawer pulse and cut.
    const one = () => base
      + (doc.qr ? `<barcode type="qrcode" level="m" align="center">${xmlEsc(doc.qr)}</barcode>` : '')
      + '<feed lines="3"/>'
      + (doc.openDrawer ? '<pulse drawer="drawer1" time="200"/>' : '')
      + (printer.autocut ? '<cutpaper linefeed="1" type="partial"/>' : '');
    let body = '<initialize/>';
    for (let n = 0; n < copies; n++) body += one();
    return `<?xml version="1.0" encoding="utf-8"?><document xmlns="http://www.star-m.jp/starwebprnt/document">${body}</document>`;
  }

  function endpoint(printer, fallbackPort) {
    const host = printer.host;
    const port = Number(printer.port) || fallbackPort;
    return `http://${host}${port && port !== 80 ? `:${port}` : ''}`;
  }

  // Send one job to one printer. Returns { ok, message, error, duplicate }.
  function isLocalServer() {
    try { return window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost' || !!(typeof window !== 'undefined' && window.snsAndroid); } catch { return false; }
  }
  async function dispatch(printer, doc, jobId) {
    const transport = printer.transport || 'agent';
    const payloadDoc = { ...doc, openDrawer: !!printer.drawer && (doc.payment_method === 'cash' || doc.payment_method === 'split') };
    const cfg = getAgentConfig();
    // The desktop app runs the print agent inside itself. Send its network
    // printer jobs there so every job uses one path with duplicate protection
    // and the same errors. The local server route stays as a fallback when the
    // agent is not available, and for Android.
    const builtInDesktopAgent = typeof window !== 'undefined' && window.snsDesktop && window.snsDesktop.isDesktop
      && window.snsDesktop.printAgent && window.snsDesktop.printAgent.url;
    if (transport === 'agent' && builtInDesktopAgent) {
      try {
        const res = await fetchWithTimeout(`${cfg.url}/print`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'X-Print-Token': cfg.token },
          body: JSON.stringify({
            job_id: jobId,
            printer: {
              name: printer.name, host: printer.host, port: Number(printer.port) || 9100,
              paper_width: printer.paper_width || '80', copies: printer.copies || 1,
              autocut: printer.autocut !== 0 && printer.autocut !== false,
              encoding: printer.encoding || 'cp1256', arabic: printer.arabic !== 0 && printer.arabic !== false,
            },
            doc: payloadDoc,
          }),
        }, 15000);
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) return { ok: false, error: data.error || data.message || `Agent HTTP ${res.status}` };
        if (data.duplicate) return { ok: true, duplicate: true, message: L('هذه النسخة طُبعت بالفعل ولم تُعد طباعتها.', 'This job was already printed; it was not printed again.') };
        return { ok: true, confirmed: !!data.printed, message: L('تمت الطباعة', 'Printed') };
      } catch (e) {
        return { ok: false, error: e?.name === 'AbortError' ? L('انتهت مهلة وكيل الطباعة', 'Print agent timed out') : L(`تعذر الوصول إلى وكيل الطباعة (${e?.message || e})`, `Could not reach the print agent (${e?.message || e})`) };
      }
    }
    if (isLocalServer()) {
      try {
        const res = await fetchWithTimeout('/local-print', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ job_id: jobId, printer: { name: printer.name, host: printer.host, port: Number(printer.port) || 9100, paper_width: printer.paper_width || '80', copies: printer.copies || 1, autocut: printer.autocut !== 0 && printer.autocut !== false, encoding: printer.encoding || 'cp1256', arabic: printer.arabic !== 0 && printer.arabic !== false }, doc: payloadDoc }),
        }, 15000);
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) return { ok: false, error: data.error || `Print HTTP ${res.status}` };
        return { ok: true, confirmed: !!data.printed, message: L('تمت الطباعة', 'Printed') };
      } catch (e) {
        return { ok: false, error: e?.name === 'AbortError' ? 'Print timeout' : L(`تعذر الطباعة (${e?.message || e})`, `Could not print (${e?.message || e})`) };
      }
    }
    if (transport === 'agent') {
      if (!cfg.token) return { ok: false, error: L('لم يتم إقران وكيل الطباعة بعد. افتح الإعدادات وأدخل رمز الوكيل.', 'The print agent is not paired yet. Open printer settings and enter the agent token.') };
      try {
        const res = await fetchWithTimeout(`${cfg.url}/print`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'X-Print-Token': cfg.token },
          body: JSON.stringify({
            job_id: jobId,
            printer: {
              name: printer.name, host: printer.host, port: Number(printer.port) || 9100,
              paper_width: printer.paper_width || '80', copies: printer.copies || 1,
              autocut: printer.autocut !== 0 && printer.autocut !== false,
              encoding: printer.encoding || 'cp1256', arabic: printer.arabic !== 0 && printer.arabic !== false,
            },
            doc: payloadDoc,
          }),
        }, 15000);
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) return { ok: false, error: data.error || data.message || `Agent HTTP ${res.status}` };
        if (data.duplicate) return { ok: true, duplicate: true, message: L('هذه النسخة طُبعت بالفعل ولم تُعد طباعتها.', 'This job was already printed; it was not printed again.') };
        return { ok: true, confirmed: !!data.printed, message: L('تمت الطباعة', 'Printed') };
      } catch (e) {
        return { ok: false, error: e?.name === 'AbortError' ? L('انتهت مهلة وكيل الطباعة', 'Print agent timed out') : L(`تعذر الوصول إلى وكيل الطباعة (${e?.message || e})`, `Could not reach the print agent (${e?.message || e})`) };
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
    // Android prints the receipt from the styled receipt HTML through the assigned printer.
    if (isAndroidDevice()) return { ok: false, fallback: true };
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
  function testReceiptPreviewHtml(printer) {
    const doc = buildTestDoc();
    const narrow = String(printer?.paper_width) === '58';
    const width = narrow ? 48 : 72;
    const cols = narrow ? 32 : 48;
    const text = receiptText(doc, cols).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const dir = doc.lang === 'ar' ? 'rtl' : 'ltr';
    return `<!doctype html><html dir="${dir}" lang="${doc.lang}"><head><meta charset="utf-8"><style>@page{size:${width}mm auto;margin:0}html,body{margin:0;padding:0;background:#fff}body{width:${width}mm;padding:10px 6px;box-sizing:border-box;font-family:'IBM Plex Sans Arabic',Tahoma,system-ui,sans-serif;font-size:12px;line-height:1.4;color:#000}pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font-family:'IBM Plex Sans Arabic',Tahoma,ui-monospace,monospace;font-size:11px;line-height:1.45}</style></head><body><pre>${text}</pre></body></html>`;
  }
  async function testReceipt(printer) {
    const run = () => printDocument(printer, buildTestDoc(), { type: 'test' });
    if (getPreview('receipt')) {
      const html = testReceiptPreviewHtml(printer);
      return new Promise((resolve) => {
        showPrintPreview({
          title: state.lang === 'ar' ? 'معاينة إيصال الاختبار' : 'Test receipt preview',
          html, lang: state.lang,
          onPrint: async () => { resolve(await run()); },
          onCancel: () => resolve({ ok: false, cancelled: true }),
        });
      });
    }
    return run();
  }

  return {
    loadPrinters, loadJobs, savePrinter, deletePrinter, reportStatus, defaultPrinter,
    agentHealth, agentProbe, buildSaleDoc, buildReportDoc, buildTestDoc, buildKitchenDoc,
    dispatch, runJob, printSaleReceipt, printDocument, retryJob, testReceipt,
    eposXml, starXml, getAgentConfig, setAgentConfig,
    isDesktop: isDesktopPOS, isAndroid: isAndroidDevice, listSystemPrinters: listWindowsPrinters, printWithWindowsPrinter,
    getWindowsPrinter, setWindowsPrinter, getPrintMode, setPrintMode, getPreview, setPreview,
  };
}

export { buildReceiptBytes, receiptText, PAPER_COLUMNS };
