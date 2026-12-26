import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReceiptBytes, receiptText, shapeArabic, visualArabic, encodeText, PAPER_COLUMNS, isArabic,
} from '../public/js/escpos.js';
import { thermalCss } from '../public/js/paper.js';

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
  assert.match(css80, /body\{width:68mm/);
  assert.match(css58, /@page\{size:48mm auto;margin:0\}/);
  assert.match(css58, /body\{width:44mm/);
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

test('receiptText mirrors the structured document without recalculating', () => {
  const text = receiptText(doc, 48);
  assert.match(text, /SNS-000010/);
  assert.match(text, /TOTAL/);
  assert.match(text, /20\.00/);
  assert.match(text, /Arabic coffee/);
});
