import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReceiptBytes, receiptText, shapeArabic, visualArabic, encodeText, PAPER_COLUMNS, isArabic,
} from '../public/js/escpos.js';
import { thermalCss, withPaper } from '../public/js/paper.js';
import { initPrinting, fitAutoPageHeight } from '../public/js/printing.js';

test('thermal @page auto height becomes a real page height before browser print', () => {
  const fake = (px, css) => {
    const style = { textContent: css };
    return {
      _style: style,
      documentElement: { scrollHeight: px },
      body: { scrollHeight: px, offsetHeight: px, getBoundingClientRect: () => ({ height: px }) },
      querySelectorAll: (sel) => (sel === 'style' ? [style] : []),
    };
  };
  // 756 px at 96 dpi is 200.03 mm, rounded up plus 2 mm safety = 203 mm.
  const roll = fake(756, '@page{size:72mm auto;margin:0}body{width:68mm}');
  fitAutoPageHeight(roll);
  assert.equal(roll._style.textContent, '@page{size:72mm 203mm;margin:0}body{width:68mm}');
  // A4 documents keep their own page size.
  const a4 = fake(1000, '@page{size:A4;margin:0}');
  fitAutoPageHeight(a4);
  assert.equal(a4._style.textContent, '@page{size:A4;margin:0}');
  // A document with no height yet is left unchanged.
  const empty = fake(0, '@page{size:72mm auto;margin:0}');
  fitAutoPageHeight(empty);
  assert.equal(empty._style.textContent, '@page{size:72mm auto;margin:0}');
});

const doc = {
  kind: 'receipt',
  title: 'SIMPLIFIED TAX INVOICE',
  copy_label: 'DUPLICATE',
  store: { name: 'SnS Store', vat: '300000000000003', phone: '0500000000' },
  invoice: { number: 'SNS-000010', iso: '2026-12-21T10:00:00+03:00' },
  meta: [{ label: 'Cashier', value: 'Sara' }],
  items: [{ name: 'Arabic coffee', qty: 2, price: 1000, total: 2000 }],
  totals: [
    { label: 'Net (excl. VAT)', value: '17.39' },
    { label: 'VAT', value: '2.61' },
    { label: 'TOTAL', value: '20.00', bold: true },
  ],
  payment: 'Cash',
  qr: 'AQVTU25T',
};

const hasSeq = (bytes, seq) => {
  outer: for (let i = 0; i <= bytes.length - seq.length; i++) {
    for (let j = 0; j < seq.length; j++) if (bytes[i + j] !== seq[j]) continue outer;
    return true;
  }
  return false;
};
const countSeq = (bytes, seq) => {
  let n = 0;
  outer: for (let i = 0; i <= bytes.length - seq.length; i++) {
    for (let j = 0; j < seq.length; j++) if (bytes[i + j] !== seq[j]) continue outer;
    n++;
  }
  return n;
};

test('thermal reports use the printable page width of the roll', () => {
  const css80 = thermalCss('80', true);
  const css58 = thermalCss('58', true);
  assert.match(css80, /@page\{size:72mm auto;margin:0\}/);
  assert.match(css80, /body\{width:72mm/);
  assert.match(css58, /@page\{size:48mm auto;margin:0\}/);
  assert.match(css58, /body\{width:48mm/);
  // Thermal reports replace the report's A4 page rule. Keeping size:A4 with
  // the desktop page size makes Chrome shrink or cut the report.
  const a4Html = '<html><head><style>@page{size:A4;margin:14mm}h1{font-size:20px}</style></head><body>x</body></html>';
  const styled = withPaper(a4Html, '80', true);
  assert.equal(/size\s*:\s*A4/i.test(styled), false);
  assert.match(styled, /@page\{size:72mm auto;margin:0\}/);
  assert.match(styled, /body\{width:72mm/);
  // A4 reports keep their own page rule.
  assert.equal(withPaper(a4Html, 'a4', true), a4Html);
});

test('paper widths map to 32 and 48 columns', () => {
  assert.equal(PAPER_COLUMNS['58'], 32);
  assert.equal(PAPER_COLUMNS['80'], 48);
});

test('receipt bytes start with ESC @, include totals and cut, and carry a QR command', () => {
  const bytes = buildReceiptBytes(doc, { encoding: 'utf8', paperWidth: '80', autocut: true });
  assert.ok(hasSeq(bytes, [0x1B, 0x40]), 'init command');
  assert.ok(hasSeq(bytes, [0x1D, 0x56, 0x42, 0x00]), 'cut command');
  assert.ok(hasSeq(bytes, [0x1D, 0x28, 0x6B]), 'QR command');
  const text = new TextDecoder().decode(bytes);
  assert.match(text, /20\.00/);
  assert.match(text, /17\.39/);
  assert.match(text, /2\.61/);
  assert.match(text, /SNS-000010/);
  assert.match(text, /DUPLICATE/);
  assert.match(text, /Arabic coffee/);
});

test('drawer pulse is only sent when the receipt asks for it', () => {
  const plain = buildReceiptBytes(doc, { encoding: 'utf8' });
  assert.ok(!hasSeq(plain, [0x1B, 0x70]), 'no drawer by default');
  const withDrawer = buildReceiptBytes({ ...doc, openDrawer: true }, { encoding: 'utf8' });
  assert.ok(hasSeq(withDrawer, [0x1B, 0x70, 0x00, 0x19, 0xFA]), 'drawer pulse');
});

test('copies repeat the receipt and the cut', () => {
  const one = buildReceiptBytes(doc, { encoding: 'utf8', copies: 1 });
  const two = buildReceiptBytes(doc, { encoding: 'utf8', copies: 2 });
  assert.equal(countSeq(two, [0x1D, 0x56, 0x42, 0x00]), countSeq(one, [0x1D, 0x56, 0x42, 0x00]) * 2);
  assert.equal(countSeq(two, [0x1B, 0x40]), 2);
  assert.ok(two.length > one.length * 1.8);
});

test('autocut off removes the cut command', () => {
  const bytes = buildReceiptBytes(doc, { encoding: 'utf8', autocut: false });
  assert.ok(!hasSeq(bytes, [0x1D, 0x56, 0x42, 0x00]));
});

test('58mm and 80mm differ in divider width', () => {
  const narrow = new TextDecoder().decode(buildReceiptBytes(doc, { encoding: 'utf8', paperWidth: '58' }));
  const wide = new TextDecoder().decode(buildReceiptBytes(doc, { encoding: 'utf8', paperWidth: '80' }));
  assert.ok(narrow.includes('-'.repeat(32)));
  assert.ok(wide.includes('-'.repeat(48)));
});

test('Arabic shaping produces presentation forms and visual order for UTF-8 output', () => {
  assert.ok(isArabic('ق'));
  const shaped = shapeArabic('قهوة');
  assert.notEqual(shaped, 'قهوة');
  assert.match(shaped, /[\uFB50-\uFEFF]/);
  const visual = visualArabic('قهوة عربية');
  assert.ok(visual.length > 0);
  const bytes = buildReceiptBytes({ ...doc, store: { name: 'متجر سنس' }, title: 'فاتورة' }, { encoding: 'utf8', arabic: true });
  const text = new TextDecoder().decode(bytes);
  assert.match(text, /[\uFB50-\uFEFF]/);
});

test('cp1256 partitions Arabic text and cp1252 falls back safely', () => {
  const cp = encodeText('قهوة', 'cp1256');
  assert.deepEqual([...cp], [0xDD, 0xE2, 0xE3, 0xC9]);
  const latin = encodeText('Total 10.00', 'cp1252');
  assert.equal(new TextDecoder('latin1').decode(latin), 'Total 10.00\n'.replace('\n', ''));
  const utf = encodeText('قهوة', 'utf8');
  assert.equal(new TextDecoder().decode(utf), 'قهوة');
});

test('desktop network printer jobs go through the built-in print agent', async () => {
  const origWindow = globalThis.window;
  const origFetch = globalThis.fetch;
  const prevWindow = globalThis.window;
  globalThis.window = {
    location: { hostname: '127.0.0.1', origin: 'http://127.0.0.1:47821' },
    snsDesktop: { isDesktop: true, printAgent: { url: 'http://127.0.0.1:17890', token: 'desktop-token-0123456789abcdef0123' } },
  };
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ ok: true, printed: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const svc = initPrinting({ state: { lang: 'en', settings: {}, branches: [] }, api: async () => ({}), toast() {} });
    const printer = { name: 'Counter', host: '192.168.1.50', port: 9100, transport: 'agent' };
    const result = await svc.dispatch(printer, { ...doc }, 'job-12345678');
    assert.equal(result.ok, true);
    assert.equal(calls.length, 1, 'one print request');
    assert.equal(calls[0].url, 'http://127.0.0.1:17890/print');
    assert.equal(calls[0].url.includes('/local-print'), false);
    assert.equal(calls[0].init.headers['X-Print-Token'], 'desktop-token-0123456789abcdef0123');
    assert.equal(JSON.parse(calls[0].init.body).job_id, 'job-12345678');
    // A duplicate job id is reported as already printed, not printed again.
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ ok: true, duplicate: true, printed: false }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const again = await svc.dispatch(printer, { ...doc }, 'job-12345678');
    assert.equal(again.ok, true);
    assert.equal(again.duplicate, true);
  } finally {
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = origWindow;
    globalThis.fetch = origFetch;
  }
});

test('receiptText mirrors the structured document without recalculating', () => {
  const text = receiptText(doc, 48);
  assert.match(text, /SNS-000010/);
  assert.match(text, /TOTAL/);
  assert.match(text, /20\.00/);
  assert.match(text, /Arabic coffee/);
});

test('ePOS and Star printer copies repeat the QR code and cut on every copy', () => {
  const svc = initPrinting({ state: { lang: 'en', settings: {}, branches: [] }, api: async () => ({}), toast() {} });
  const printer = { copies: 2, autocut: true };
  const epos = svc.eposXml({ ...doc, qr: 'AQVTU25T' }, printer);
  assert.equal((epos.match(/<symbol type="qrcode_model_2"/g) || []).length, 2);
  assert.equal((epos.match(/<cut type="partial"\/>/g) || []).length, 2);
  const star = svc.starXml({ ...doc, qr: 'AQVTU25T' }, printer);
  assert.equal((star.match(/<barcode type="qrcode"/g) || []).length, 2);
  assert.equal((star.match(/<cutpaper /g) || []).length, 2);
  assert.equal((star.match(/<initialize\/>/g) || []).length, 1);
});

test('Star and ePOS receipts print the header, CRN, note and second footer', () => {
  const svc = initPrinting({ state: { lang: 'en', settings: {}, branches: [] }, api: async () => ({}), toast() {} });
  const full = {
    ...doc,
    header: 'Welcome',
    note: 'Keep cold',
    footer: 'First footer',
    footer2: 'Thank you',
    store: { ...doc.store, crn: '1010101010' },
  };
  const printer = { copies: 1, autocut: true };
  const star = svc.starXml(full, printer);
  const epos = svc.eposXml(full, printer);
  for (const value of ['Welcome', '1010101010', 'Keep cold', 'First footer', 'Thank you']) {
    assert.ok(star.includes(value), `Star receipt has ${value}`);
    assert.ok(epos.includes(value), `ePOS receipt has ${value}`);
  }
});

test('sale receipt respects the thank-you toggle and alignment', () => {
  const state = {
    lang: 'ar',
    settings: { receipt: { footer_ar: 'شكراً لزيارتكم', footer_en: 'Thank you', show_thank_you: true, thank_you_pos: 'left' } },
    branches: [],
  };
  const svc = initPrinting({ state, api: async () => ({}), toast() {} });
  const sale = { number: 'S-1', iso: '', gross: 115, discount: 0, net: 100, vat: 15, total: 115, payment: 'cash', paid: 115 };
  let doc2 = svc.buildSaleDoc(sale, []);
  assert.equal(doc2.footer, 'شكراً لزيارتكم');
  assert.equal(doc2.footer2, '', 'thank-you is printed once');
  assert.equal(doc2.footer_align, 'left');
  const bytes = buildReceiptBytes(doc2, { encoding: 'utf8', arabic: true, paperWidth: '80' });
  assert.ok(hasSeq(bytes, [0x1B, 0x61, 0x00]), 'ESC/POS left alignment command');
  state.settings.receipt.show_thank_you = false;
  doc2 = svc.buildSaleDoc(sale, []);
  assert.equal(doc2.footer, '', 'thank-you hidden when toggled off');
  state.settings.receipt.show_thank_you = true;
  state.settings.receipt.thank_you_pos = 'right';
  doc2 = svc.buildSaleDoc(sale, []);
  assert.equal(doc2.footer_align, 'right');
  const epos = svc.eposXml(doc2, { copies: 1 });
  assert.match(epos, /<alignment align="right"\/><text >شكراً لزيارتكم/);
});

test('network receipts use receipt contact, composed address and display toggles', () => {
  const state = {
    lang: 'en',
    settings: {
      seller: { name: 'Shop', street: 'King St', district: 'Olaya', city: 'Riyadh', vat: '300000000000003' },
      store: { phone: '0110000000', email: 'store@example.com' },
      receipt: { phone: '0501112222', show_phone: true, show_address: true, show_email: true },
    },
    branches: [],
  };
  const svc = initPrinting({ state, api: async () => ({}), toast() {} });
  const sale = { number: 'S-1', iso: '', gross: 115, discount: 0, net: 100, vat: 15, total: 115, payment: 'cash' };
  let doc = svc.buildSaleDoc(sale, []);
  assert.equal(doc.store.phone, '0501112222');
  assert.equal(doc.store.address, 'King St، Olaya، Riyadh');
  assert.equal(doc.store.email, 'store@example.com');
  for (const xml of [svc.eposXml(doc, { copies: 1 }), svc.starXml(doc, { copies: 1 })]) {
    assert.ok(xml.includes('0501112222'));
    assert.ok(xml.includes('store@example.com'));
  }
  state.settings.receipt.show_phone = false;
  state.settings.receipt.show_address = false;
  state.settings.receipt.show_email = false;
  state.settings.receipt.show_vat_no = false;
  doc = svc.buildSaleDoc(sale, []);
  assert.equal(doc.store.phone, '');
  assert.equal(doc.store.address, '');
  assert.equal(doc.store.email, '');
  assert.equal(doc.store.vat, '');
});

test('register reports use the footer for the report language', () => {
  const state = {
    lang: 'en',
    settings: { receipt: { lang: 'en', footer_ar: 'شكراً لزيارتكم', footer_en: 'Thank you for your visit' } },
    branches: [],
  };
  const svc = initPrinting({ state, api: async () => ({}), toast() {} });
  const session = { register: 1, closed_at: Date.now(), opening: 0, status: 'closed' };
  assert.equal(svc.buildReportDoc(session).footer, 'Thank you for your visit');
  state.settings.receipt.lang = 'ar';
  assert.equal(svc.buildReportDoc(session).footer, 'شكراً لزيارتكم');
  state.settings.receipt.show_thank_you = false;
  assert.equal(svc.buildReportDoc(session).footer, '', 'the report follows the thank-you toggle');
  state.settings.receipt.show_thank_you = true;
  state.settings.receipt.thank_you_pos = 'right';
  assert.equal(svc.buildReportDoc(session).footer_align, 'right');
});

test('long words in ESC/POS receipts wrap and are not cut off', () => {
  const longDoc = { ...doc, items: [{ name: `${'A'.repeat(50)}END`, qty: 1, price: 100, total: 100 }] };
  const wide = new TextDecoder().decode(buildReceiptBytes(longDoc, { encoding: 'utf8', paperWidth: '80' }));
  assert.match(wide, /A{48}\nA{2}END/);
  const narrow = new TextDecoder().decode(buildReceiptBytes(longDoc, { encoding: 'utf8', paperWidth: '58' }));
  assert.match(narrow, /A{32}\nA{18}END/);
});

test('receipt QR supports long ZATCA payloads up to version 40', async () => {
  const { qrEncode } = await import('../public/js/qr.js');
  const qr = qrEncode('A'.repeat(496));
  assert.equal(qr.size, 17 + qr.version * 4);
  assert.ok(qr.version >= 15, 'long payload uses a version above 14');
  assert.doesNotThrow(() => qrEncode('A'.repeat(2300)));
  assert.throws(() => qrEncode('A'.repeat(2400)), /qr_payload_too_long/);
});

test('default network printer stays inside its own branch', () => {
  const state = {
    lang: 'en', settings: {}, branches: [], branchId: 2,
    printers: [
      { id: 1, branch_id: 1, enabled: true, transport: 'agent', is_default: true },
      { id: 2, branch_id: 2, enabled: true, transport: 'agent', is_default: false },
    ],
  };
  const svc = initPrinting({ state, api: async () => ({}), toast() {} });
  assert.equal(svc.defaultPrinter(2), null, 'branch 2 does not use branch 1 printer');
  state.printers[1].is_default = true;
  assert.equal(svc.defaultPrinter(2).id, 2);
  assert.equal(svc.defaultPrinter(3), null, 'a branch with no printer gets none');
});

test('smart center tips show the riyal icon, not raw SVG text', async () => {
  const { initSmart } = await import('../public/js/smart.js');
  const riyal = '<svg class="riyal-icon" viewBox="0 0 1 1"><path d="M0 0"/></svg>';
  const data = {
    daily: {
      today: { total: 1000, profit: 200, expenses: 0, refunds: 0, refund_count: 0, count: 1 },
      yesterday: { profit: 100 }, change_pct: 0, top: [], busiest_hour: null, receivables: 0,
    },
    notifications: [], weekly: { total: 1000, count: 1, profit: 200, change_pct: 0 },
    suggestions: [{ id: 1 }], suggestions_total: 59690, expiring: [], forecast: [], low_stock: [], alerts: [],
  };
  const state = { lang: 'en', smart: { tab: 'overview', data, loading: false, chat: [] } };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const svc = initSmart({ state, esc, api: async () => ({}), sar: () => `596.90 ${riyal}`, toast() {} });
  const html = svc.viewSmart();
  assert.match(html, /products need reordering, about 596\.90 <svg class="riyal-icon"/);
  assert.equal(html.includes('&lt;svg'), false, 'the SVG is not escaped as text');
});
