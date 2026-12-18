// DO-side ZATCA service: turns sale data into signed UBL documents, builds
// the compliance-check samples, and reports invoices. Pure sync crypto so it
// can run inside a Durable Object transaction.

import { buildPayload, SUBTYPE, DOC_CODE } from './ubl.js';
import { signInvoice, PIH_SEED } from './xades.js';
import { parseCertificate, certBytesFromToken } from './csr.js';
import { bytesToB64, hexToBytes } from './util.js';
import { complianceCsid, complianceInvoice, productionCsid, reportInvoice, flattenValidation } from './fatoora.js';

export function keyFromHex(hex) {
  const bytes = hexToBytes(hex);
  let d = 0n;
  for (const b of bytes) d = (d << 8n) | BigInt(b);
  return { d };
}

function riyadhParts(date = new Date()) {
  const local = new Date(date.toLocaleString('en-US', { timeZone: 'Asia/Riyadh' }));
  const pad = (n) => String(n).padStart(2, '0');
  return {
    date: `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`,
    time: `${pad(local.getHours())}:${pad(local.getMinutes())}:${pad(local.getSeconds())}`,
    // ZATCA KSA-25: IssueTime and the QR timestamp must match exactly; the
    // working samples carry a trailing 'Z'.
    timeZ: `${pad(local.getHours())}:${pad(local.getMinutes())}:${pad(local.getSeconds())}Z`,
  };
}

/**
 * Sign one sale as a simplified tax invoice.
 * sale: { uuid, number, iso, items: [{name_en|name_ar, qty, price, line_total, line_vat, line_net}], payment, discount }
 * zatca: the stored settings object (needs keyHex, pcsid, icv, pih, env)
 * seller: { name, vat, address }
 * Returns { icv, pihUsed, pihNext, invoiceHashB64, qrB64, signedXml, totals }.
 */
export function signSale({ sale, zatca, seller }) {
  const key = keyFromHex(zatca.keyHex);
  const certInfo = parseCertificate(certBytesFromToken(zatca.pcsid.token));
  if (!certInfo) throw new Error('bad_certificate');
  const { date, time, timeZ } = riyadhParts();

  // Allocate a cart-level discount across lines (largest line first) so the
  // document totals stay consistent with the line sums.
  const lines = sale.items.map((it) => ({
    name: it.name_en || it.name_ar || 'Item',
    qty: it.qty,
    unitPriceHal: it.price,
    taxCategory: Number(it.tax) === 0 ? 'Z' : 'S',
    taxPercent: Number(it.tax) === 0 ? 0 : 15,
  }));
  let discount = Math.max(0, sale.discount || 0);
  if (discount > 0) {
    const order = lines.map((l, i) => [i, l.unitPriceHal * l.qty]).sort((a, b) => b[1] - a[1]);
    for (const [i, gross] of order) {
      if (discount <= 0) break;
      const cut = Math.min(discount, gross);
      lines[i].unitPriceHal = Math.round(((gross - cut) / lines[i].qty));
      discount -= cut;
    }
  }

  const doc = {
    uuid: sale.uuid, number: sale.number, issueDate: date, issueTime: timeZ,
    docCode: DOC_CODE.invoice, subtype: SUBTYPE.simplified,
    icv: zatca.icv + 1, pih: zatca.pih || PIH_SEED,
    supplier: {
      vat: seller.vat, name: seller.name,
      street: seller.street || seller.address || '', building: seller.building || '',
      district: seller.district || '', city: seller.city || '', postal: seller.postal || '',
      country: 'SA',
    },
    lines, paymentCode: '10', deliveryDate: date,
  };
  const payload = buildPayload(doc);
  const signed = signInvoice({
    payloadXml: payload.xml,
    // use the normalized base64 cert (sandbox tokens are double-encoded)
    key, certB64: zatca.pcsid.certB64 || bytesToB64(certBytesFromToken(zatca.pcsid.token)), certInfo,
    tags1to5: {
      name: seller.name, vatNumber: seller.vat,
      // QR tag 3: literal issue date+time, no timezone offset (ZATCA SDK format)
      timestamp: `${date}T${timeZ}`, total: money(payload.totals.total), vat: money(payload.totals.vat),
    },
    signingTime: new Date().toISOString().replace(/\.\d+Z$/, ''),
  });
  return {
    icv: doc.icv, pihUsed: doc.pih, pihNext: signed.pihNext,
    invoiceHashB64: signed.invoiceHashB64, qrB64: signed.qrB64,
    signedXml: signed.signedXml, totals: payload.totals,
  };
}

function b64ToBytesLocal(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function money(halalas) {
  const sign = halalas < 0 ? '-' : '';
  const v = Math.abs(Math.round(halalas));
  return `${sign}${Math.floor(v / 100)}.${String(v % 100).padStart(2, '0')}`;
}

/**
 * Build the three compliance-check samples (simplified invoice, credit note,
 * debit note), chained among themselves from the PIH seed.
 */
export function buildComplianceSamples({ zatca, seller, numberPrefix }) {
  const key = keyFromHex(zatca.keyHex);
  const certInfo = parseCertificate(certBytesFromToken(zatca.ccsid.token));
  if (!certInfo) throw new Error('bad_certificate');
  const { date, time, timeZ } = riyadhParts();
  const base = {
    issueDate: date, issueTime: timeZ,
    supplier: {
      vat: seller.vat, name: seller.name,
      street: seller.street || seller.address || '', building: seller.building || '',
      district: seller.district || '', city: seller.city || '', postal: seller.postal || '',
      country: 'SA',
    },
    lines: [{ name: 'Sample item', qty: 1, unitPriceHal: 11500, taxCategory: 'S', taxPercent: 15 }],
    paymentCode: '10', deliveryDate: date,
  };
  const state = zatca.samples || { icv: 0, pih: PIH_SEED };
  const out = [];
  const kinds = [
    { key: 'invoice', code: DOC_CODE.invoice, label: 'Simplified invoice' },
    { key: 'credit', code: DOC_CODE.credit, label: 'Simplified credit note', ref: true },
    { key: 'debit', code: DOC_CODE.debit, label: 'Simplified debit note', ref: true },
  ];
  let pih = state.pih;
  for (const kind of kinds) {
    const icv = state.icv + 1;
    const docUuid = crypto.randomUUID();
    const doc = {
      ...base,
      uuid: docUuid,
      number: `${numberPrefix}-C${icv}`,
      docCode: kind.code, subtype: SUBTYPE.simplified,
      icv, pih,
      ...(kind.ref ? { billingRef: { id: `${numberPrefix}-C0`, uuid: crypto.randomUUID() } } : {}),
    };
    const payload = buildPayload(doc);
    const signed = signInvoice({
      payloadXml: payload.xml, key, certB64: zatca.ccsid.certB64 || bytesToB64(certBytesFromToken(zatca.ccsid.token)), certInfo,
      tags1to5: {
        name: seller.name, vatNumber: seller.vat, timestamp: `${date}T${timeZ}`,
        total: money(payload.totals.total), vat: money(payload.totals.vat),
      },
      signingTime: new Date().toISOString().replace(/\.\d+Z$/, ''),
    });
    out.push({
      kind: kind.key, label: kind.label, uuid: docUuid, subtype: SUBTYPE.simplified,
      signedXml: signed.signedXml, invoiceHashB64: signed.invoiceHashB64, icv, pih,
    });
    pih = signed.pihNext;
  }
  return { samples: out, next: { icv: state.icv + 3, pih } };
}

export { complianceCsid, complianceInvoice, productionCsid, reportInvoice, flattenValidation };
