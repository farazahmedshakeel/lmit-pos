// Pure point-of-sale business logic. Shared by the worker and the tests.
// All money values are integer halalas (1 SAR = 100). VAT is 15%, inclusive.

export const VAT_RATE = 15;

export function vatOf(totalHalalas) {
  return Math.round((totalHalalas * VAT_RATE) / (100 + VAT_RATE));
}

export function money(halalas) {
  const sign = halalas < 0 ? '-' : '';
  const v = Math.abs(Math.round(halalas));
  return `${sign}${Math.floor(v / 100)}.${String(v % 100).padStart(2, '0')}`;
}

export function parseMoney(input) {
  const text = String(input ?? '').trim();
  if (!/^-?\d{1,9}(\.\d{1,2})?$/.test(text)) throw new Error('bad_money');
  const negative = text.startsWith('-');
  const [whole, frac = ''] = text.replace('-', '').split('.');
  const halalas = Number(whole) * 100 + Number((frac + '00').slice(0, 2));
  return negative ? -halalas : halalas;
}

// ZATCA phase 2 TLV QR payload (tags 1-5), base64 encoded.
export function tlvQr({ name, vatNumber, timestamp, total, vat }) {
  const enc = new TextEncoder();
  const bytes = [];
  for (const [tag, value] of [[1, name], [2, vatNumber], [3, timestamp], [4, money(total)], [5, money(vat)]]) {
    const v = enc.encode(String(value ?? ''));
    bytes.push(tag, v.length, ...v);
  }
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function invoiceNumber(sequence, prefix) {
  return `${String(prefix || 'SNS')}-${String(sequence).padStart(6, '0')}`;
}

// Stable serialization for the invoice hash chain.
export function canonicalInvoice(invoice) {
  const sort = (value) => {
    if (Array.isArray(value)) return value.map(sort);
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sort(value[k])]));
    return value;
  };
  return JSON.stringify(sort(invoice));
}

export async function invoiceHash(previousHash, invoice) {
  const data = new TextEncoder().encode(`${previousHash}\n${canonicalInvoice(invoice)}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function uuid() {
  return crypto.randomUUID();
}

// Splits a cart of items into totals. Prices are VAT-inclusive halalas.
export function cartTotals(items, discountHalalas = 0) {
  const gross = items.reduce((sum, item) => sum + item.price * item.qty, 0);
  const discount = Math.min(Math.max(0, Math.round(discountHalalas)), gross);
  const total = gross - discount;
  const vat = vatOf(total);
  return { gross, discount, total, net: total - vat, vat };
}

export function riyadhNow(now = new Date()) {
  return new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Riyadh' }));
}

// ISO 8601 with the Riyadh offset, for example 2026-11-08T14:03:21+03:00
export function riyadhIso(now = new Date()) {
  const local = riyadhNow(now);
  const pad = (n) => String(n).padStart(2, '0');
  return `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}T${pad(local.getHours())}:${pad(local.getMinutes())}:${pad(local.getSeconds())}+03:00`;
}
