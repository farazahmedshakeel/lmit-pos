import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  vatOf, money, parseMoney, tlvQr, invoiceNumber, canonicalInvoice, invoiceHash, cartTotals, riyadhIso,
} from '../lib/pos-core.js';

test('money formatting round trips', () => {
  assert.equal(money(0), '0.00');
  assert.equal(money(1250), '12.50');
  assert.equal(money(100000), '1000.00');
  assert.equal(money(5), '0.05');
  assert.equal(money(-730), '-7.30');
  assert.equal(parseMoney('12.50'), 1250);
  assert.equal(parseMoney('0.05'), 5);
  assert.equal(parseMoney('1000'), 100000);
  assert.throws(() => parseMoney('abc'));
  assert.throws(() => parseMoney('1.234'));
});

test('VAT is 15 percent inclusive', () => {
  assert.equal(vatOf(11500), 1500);
  assert.equal(vatOf(100), 13); // 100 halalas -> 13 halalas VAT (rounded)
  assert.equal(vatOf(0), 0);
  const total = 5750;
  const vat = vatOf(total);
  assert.equal(total - vat + vat, total);
});

test('cart totals with discount', () => {
  const items = [{ price: 1200, qty: 2 }, { price: 800, qty: 1 }];
  const t = cartTotals(items, 500);
  assert.equal(t.gross, 3200);
  assert.equal(t.discount, 500);
  assert.equal(t.total, 2700);
  assert.equal(t.vat, vatOf(2700));
  assert.equal(t.net, 2700 - t.vat);
  // discount cannot exceed the gross
  const t2 = cartTotals(items, 99999);
  assert.equal(t2.total, 0);
});

test('invoice numbers are sequential and zero padded', () => {
  assert.equal(invoiceNumber(1, 'SNS'), 'SNS-000001');
  assert.equal(invoiceNumber(123456, 'SNS'), 'SNS-123456');
  assert.equal(invoiceNumber(7, 'POS'), 'POS-000007');
});

test('TLV QR payload matches the ZATCA tag layout', () => {
  const qr = tlvQr({ name: 'SNS STORE', vatNumber: '310000000000003', timestamp: '2026-11-08T14:03:21+03:00', total: 11500, vat: 1500 });
  const bytes = atob(qr);
  // tag 1, length 9, "SNS STORE"
  assert.equal(bytes.charCodeAt(0), 1);
  assert.equal(bytes.charCodeAt(1), 9);
  assert.equal(bytes.slice(2, 11), 'SNS STORE');
  // tag 2, length 15, the VAT number
  assert.equal(bytes.charCodeAt(11), 2);
  assert.equal(bytes.charCodeAt(12), 15);
  assert.equal(bytes.slice(13, 28), '310000000000003');
  // tag 4 total and tag 5 VAT amounts
  assert.ok(bytes.includes('115.00'));
  assert.ok(bytes.includes('15.00'));
});

test('hash chain is deterministic and order sensitive', async () => {
  const invoice = { uuid: 'u1', number: 'SNS-000001', items: [{ qty: 1, price: 100 }], total: 115, vat: 15 };
  const h1 = await invoiceHash('', invoice);
  const h1again = await invoiceHash('', invoice);
  assert.equal(h1, h1again);
  assert.equal(h1.length, 64);
  const h2 = await invoiceHash(h1, invoice);
  assert.notEqual(h1, h2);
  // key order does not matter
  const shuffled = { total: 115, vat: 15, items: [{ price: 100, qty: 1 }], number: 'SNS-000001', uuid: 'u1' };
  assert.equal(await invoiceHash('', shuffled), h1);
  assert.equal(canonicalInvoice({ b: 1, a: 2 }), canonicalInvoice({ a: 2, b: 1 }));
});

test('Riyadh timestamp is ISO 8601 with a plus three offset', () => {
  const iso = riyadhIso(new Date('2026-11-08T11:03:21Z'));
  assert.equal(iso, '2026-11-08T14:03:21+03:00');
});
