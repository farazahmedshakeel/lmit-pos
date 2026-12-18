// Live ZATCA sandbox end-to-end: CSR -> CCSID -> 3 compliance samples -> PCSID -> report.
import { generateKey } from '/home/user/workspace/sns-pos/lib/zatca/ec.js';
import { buildCsr } from '/home/user/workspace/sns-pos/lib/zatca/csr.js';
import { bytesToB64, bytesToHex } from '/home/user/workspace/sns-pos/lib/zatca/util.js';
import { ENVIRONMENTS, complianceCsid, complianceInvoice, productionCsid, reportInvoice, flattenValidation } from '/home/user/workspace/sns-pos/lib/zatca/fatoora.js';
import { keyFromHex, buildComplianceSamples, signSale } from '/home/user/workspace/sns-pos/lib/zatca/service.js';

const base = ENVIRONMENTS.sandbox.base;
const VAT = '399999999900003';
const seller = { vat: VAT, name: 'Test Seller', address: 'Test Street', city: 'Riyadh' };
const log = (...a) => console.log('[e2e]', ...a);

// 1. key + CSR
const key = generateKey();
const keyHex = bytesToHex(new Uint8Array(32).map((_, i) => Number((key.d >> BigInt(8 * (31 - i))) & 0xffn)));
const csr = buildCsr({
  countryName: 'SA', organizationUnitName: 'SNS STORE HQ', organizationName: 'SNS STORE',
  commonName: 'SNS-POS-001', serialNumber: '1-SNSPOS|2-1.0|3-e2etest01',
  organizationIdentifier: VAT, invoiceType: '0100',
  locationAddress: 'Riyadh', industryBusinessCategory: 'Coffee shop',
}, key, 'sandbox');
log('CSR built:', csr.csrB64.length, 'b64 chars');

// 2. compliance CSID (OTP 123345)
const csidRes = await complianceCsid(base, csr.csrB64, '123345');
log('compliance CSID status:', csidRes.status, csidRes.ok);
if (!csidRes.ok) { console.log(csidRes.text || csidRes.data); process.exit(1); }
const ccsidToken = csidRes.data.binarySecurityToken;
const ccsidSecret = csidRes.data.secret;
const requestId = csidRes.data.requestID;
log('CCSID ok. requestID:', requestId, 'status:', csidRes.data.responseStatus);

// 3. compliance samples
const zatca = { keyHex, ccsid: { token: ccsidToken } };
const { samples } = buildComplianceSamples({ zatca, seller, numberPrefix: 'SNS' });
for (const s of samples) {
  const r = await complianceInvoice(base, {
    csid: ccsidToken, secret: ccsidSecret, subtype: s.subtype,
    invoiceHashB64: s.invoiceHashB64,
    invoiceB64: bytesToB64(new TextEncoder().encode(s.signedXml)),
    uuid: s.uuid,
  });
  log(`compliance ${s.label} (${s.icv}):`, r.status, r.ok ? (r.data.reportingStatus || r.data.statusInfo?.status) : (r.text || '').slice(0, 600));
  if (r.data) { const v = flattenValidation(r.data); if (v.length) log('  validation:', v.slice(0, 5).join(' | ').slice(0, 800)); }
  if (!r.ok) process.exit(1);
}

// 4. production CSID
const pcsidRes = await productionCsid(base, { csid: ccsidToken, secret: ccsidSecret, requestId });
log('production CSID status:', pcsidRes.status, pcsidRes.ok);
if (!pcsidRes.ok) { console.log(pcsidRes.text || pcsidRes.data); process.exit(1); }
const pcsidToken = pcsidRes.data.binarySecurityToken;
const pcsidSecret = pcsidRes.data.secret;
log('PCSID ok. status:', pcsidRes.data.responseStatus);

// 5. report one simplified invoice through the real sale path
const zatcaActive = { keyHex, pcsid: { token: pcsidToken }, icv: 0, pih: null, env: 'sandbox' };
const sale = {
  uuid: crypto.randomUUID(), number: 'SNS-000001',
  items: [{ name_en: 'Latte', qty: 2, price: 1150, line_total: 2300, line_vat: 300, line_net: 2000 }],
  payment: 'cash', discount: 0,
};
const signed = signSale({ sale, zatca: zatcaActive, seller });
log('signed sale icv:', signed.icv, 'hash:', signed.invoiceHashB64.slice(0, 16) + '...');
const rep = await reportInvoice(base, {
  csid: pcsidToken, secret: pcsidSecret,
  invoiceHashB64: signed.invoiceHashB64,
  invoiceB64: bytesToB64(new TextEncoder().encode(signed.signedXml)),
  uuid: sale.uuid,
});
log('reporting:', rep.status, rep.ok ? (rep.data.reportingStatus || '') : (rep.text || '').slice(0, 800));
if (rep.data) { const v = flattenValidation(rep.data); if (v.length) log('  validation:', v.slice(0, 5).join(' | ').slice(0, 800)); }
log(rep.ok ? 'E2E SUCCESS' : 'E2E FAILED at reporting');
