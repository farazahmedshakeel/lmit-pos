import { generateKey } from '/home/user/workspace/sns-pos/lib/zatca/ec.js';
import { buildCsr, certBytesFromToken, parseCertificate } from '/home/user/workspace/sns-pos/lib/zatca/csr.js';
import { bytesToB64, bytesToHex } from '/home/user/workspace/sns-pos/lib/zatca/util.js';
import { ENVIRONMENTS, complianceCsid, complianceInvoice, productionCsid } from '/home/user/workspace/sns-pos/lib/zatca/fatoora.js';
import { buildComplianceSamples, signSale } from '/home/user/workspace/sns-pos/lib/zatca/service.js';
import { writeFileSync } from 'node:fs';
const base = ENVIRONMENTS.sandbox.base;
const key = generateKey();
const keyHex = bytesToHex(new Uint8Array(32).map((_, i) => Number((key.d >> BigInt(8 * (31 - i))) & 0xffn)));
const csr = buildCsr({ countryName:'SA', organizationUnitName:'SNS STORE HQ', organizationName:'SNS STORE', commonName:'SNS-POS-001', serialNumber:'1-SNSPOS|2-1.0|3-dump0006', organizationIdentifier:'399999999900003', invoiceType:'0100', locationAddress:'Riyadh', industryBusinessCategory:'Coffee shop' }, key, 'sandbox');
const r = await complianceCsid(base, csr.csrB64, '123345');
const ccsidToken = r.data.binarySecurityToken, ccsidSecret = r.data.secret, requestId = r.data.requestID;
const seller = { vat: '399999999900003', name: 'Test Seller', address: 'Test Street', city: 'Riyadh' };
const { samples } = buildComplianceSamples({ zatca: { keyHex, ccsid: { token: ccsidToken } }, seller, numberPrefix: 'SNS' });
for (const s of samples) {
    const cr = await complianceInvoice(base, { csid: ccsidToken, secret: ccsidSecret, subtype: s.subtype, invoiceHashB64: s.invoiceHashB64, invoiceB64: bytesToB64(new TextEncoder().encode(s.signedXml)), uuid: s.uuid });
  console.log('compliance', s.kind, cr.status, (cr.data && cr.data.reportingStatus) || 'NO-DATA');
}
console.log('requestID =', requestId);
const pr = await productionCsid(base, { csid: ccsidToken, secret: ccsidSecret, requestId });
console.log('pcsid status', pr.status, String(pr.text||'').slice(0,400));
if (!pr.ok) process.exit(1);
const pcsidToken = pr.data.binarySecurityToken;
writeFileSync('/tmp/ztest/pcsid-token.b64', pcsidToken);
writeFileSync('/tmp/ztest/pcsid.der', certBytesFromToken(pcsidToken));
const sale = { uuid: crypto.randomUUID(), number: 'SNS-0001', items: [{ name_en: 'Coffee', qty: 2, price: 11500, line_total: 23000, line_vat: 3450, line_net: 19550 }], payment: 'cash' };
const signed = signSale({ sale, zatca: { keyHex, pcsid: { token: pcsidToken }, icv: 0, pih: samples[2].invoiceHashB64 }, seller });
writeFileSync('/tmp/ztest/prod-sample.xml', signed.signedXml);
console.log('saved prod sample; icv', signed.icv);
const { reportInvoice, flattenValidation } = await import('/home/user/workspace/sns-pos/lib/zatca/fatoora.js');
const rep = await reportInvoice(base, { csid: pcsidToken, secret: pr.data.secret, invoiceHashB64: signed.invoiceHashB64, invoiceB64: bytesToB64(new TextEncoder().encode(signed.signedXml)), uuid: sale.uuid });
console.log('reporting:', rep.status, rep.data && (rep.data.reportingStatus || ''));
if (!rep.ok) { console.log(flattenValidation(rep.data).join(' | ').slice(0, 900)); }
