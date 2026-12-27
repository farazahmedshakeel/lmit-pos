// Unit tests for the ZATCA phase 2 pipeline (pure JS, no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { generateKey, signDigest, verifyDigest, pointBytes } from '../lib/zatca/ec.js';
import { sha256Sync } from '../lib/zatca/sha256.js';
import { buildCsr, parseCertificate } from '../lib/zatca/csr.js';
import { buildPayload } from '../lib/zatca/ubl.js';
import { signInvoice, PIH_SEED } from '../lib/zatca/xades.js';
import { bytesToHex, b64ToBytes, bytesToB64 } from '../lib/zatca/util.js';
import { seq, oid, bitString } from '../lib/zatca/asn1.js';

const REF = (s) => createHash('sha256').update(s).digest();

test('sha256Sync matches node crypto', () => {
  for (const s of ['', 'abc', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'x'.repeat(100), 'فاتورة ضريبية ١٢٣'])
    assert.equal(bytesToHex(sha256Sync(s)), REF(s).toString('hex'));
});

test('sha256Sync matches known vectors', () => {
  assert.equal(bytesToHex(sha256Sync('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(bytesToHex(sha256Sync('')), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('ecdsa sign/verify roundtrip', () => {
  const key = generateKey();
  const digest = sha256Sync('invoice payload');
  const sig = signDigest(digest, key.d);
  assert.ok(verifyDigest(digest, sig, key.pub));
  const other = generateKey();
  assert.equal(verifyDigest(digest, sig, other.pub), false);
});

test('public key point is on curve secp256k1', () => {
  const key = generateKey();
  const p = pointBytes(key.pub);
  assert.equal(p.length, 65);
  assert.equal(p[0], 0x04);
  const P = 2n ** 256n - 2n ** 32n - 977n;
  const x = BigInt('0x' + bytesToHex(p.subarray(1, 33)));
  const y = BigInt('0x' + bytesToHex(p.subarray(33)));
  assert.equal((y * y - x * x * x - 7n) % P, 0n);
});

test('csr builds and self-describes the ZATCA fields', () => {
  const key = generateKey();
  const csr = buildCsr({
    countryName: 'SA', organizationUnitName: 'SNS STORE HQ', organizationName: 'SNS STORE',
    commonName: 'SNS-POS-001', serialNumber: '1-SNSPOS|2-1.0|3-abc12345',
    organizationIdentifier: '399999999900003', invoiceType: '0100',
    locationAddress: 'Namas', industryBusinessCategory: 'Coffee shop',
  }, key, 'sandbox');
  assert.match(csr.csrPem, /^-----BEGIN CERTIFICATE REQUEST-----/);
  assert.ok(csr.csrB64.length > 100);
  // template name embedded via OID 1.3.6.1.4.1.311.20.2
  assert.ok(bytesToHex(csr.csrDer).includes(bytesToHex(oid('1.3.6.1.4.1.311.20.2'))));
});

test('ubl payload: canonical form, totals, chain fields', () => {
  const doc = {
    uuid: '11111111-2222-3333-4444-555555555555', number: 'SNS-000001',
    issueDate: '2026-11-08', issueTime: '10:00:00', docCode: 388, subtype: '0200000',
    icv: 1, pih: PIH_SEED,
    supplier: { vat: '399999999900003', name: 'SNS STORE', street: 'Al Sad', city: 'Namas', country: 'SA' },
    lines: [{ name: 'Latte', qty: 2, unitPriceHal: 1150, taxCategory: 'S', taxPercent: 15 }],
    paymentCode: '10',
  };
  const p = buildPayload(doc);
  // 2 x 11.50 = 23.00 incl VAT -> net 20.00, vat 3.00
  assert.equal(p.totals.total, 2300);
  assert.equal(p.totals.vat, 300);
  assert.equal(p.totals.net, 2000);
  // canonical emission rules
  assert.ok(p.xml.startsWith('<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac='));
  assert.ok(!p.xml.includes('<?xml'));
  assert.ok(!p.xml.includes('/>'));
  assert.ok(p.xml.includes('<cbc:InvoiceTypeCode name="0200000">388</cbc:InvoiceTypeCode>'));
  assert.ok(p.xml.includes(`<cbc:UUID>${doc.icv}</cbc:UUID>`.replace(doc.icv, '1')));
  assert.ok(p.xml.includes(PIH_SEED));
  assert.ok(p.xml.endsWith('</Invoice>'));
});

test('signed invoice: QR tags 6-9, hash chain, signature verifies', () => {
  const key = generateKey();
  const spki = seq(seq(oid('1.2.840.10045.2.1'), oid('1.3.132.0.10')), bitString(pointBytes(key.pub)));
  // self-signed-style fake cert: reuse SPKI DER inside a minimal structure the parser accepts is
  // not needed; parseCertificate is tested separately. Build a fake certInfo:
  const certInfo = {
    spkiDer: spki,
    caSignature: bytesToB64(signDigest(sha256Sync('cert tbs'), key.d)),
    serialDec: '42',
    issuerNameB64: bytesToB64(sha256Sync('issuer')),
  };
  const mk = (icv, pih, number) => {
    const doc = {
      uuid: crypto.randomUUID(), number, issueDate: '2026-11-08', issueTime: '10:00:00',
      docCode: 388, subtype: '0200000', icv, pih,
      supplier: { vat: '399999999900003', name: 'SNS STORE', street: 'Al Sad', city: 'Namas', country: 'SA' },
      lines: [{ name: 'Latte', qty: 1, unitPriceHal: 1150, taxCategory: 'S', taxPercent: 15 }],
      paymentCode: '10',
    };
    return buildPayload(doc);
  };
  const p1 = mk(1, PIH_SEED, 'SNS-000001');
  const s1 = signInvoice({
    payloadXml: p1.xml, key, certB64: bytesToB64(sha256Sync('cert')), certInfo,
    tags1to5: { name: 'SNS STORE', vatNumber: '399999999900003', timestamp: '2026-11-08T10:00:00+03:00', total: '11.50', vat: '1.50' },
    signingTime: '2026-11-08T10:00:00Z',
  });
  // tag 6 = base64(sha256(payload))
  assert.equal(s1.invoiceHashB64, bytesToB64(sha256Sync(p1.xml)));
  // PIH for the next invoice = base64(hex(sha256(payload)))
  const hex = bytesToHex(sha256Sync(p1.xml));
  assert.equal(s1.pihNext, bytesToB64(new TextEncoder().encode(hex)));
  // QR TLV: 9 tags, tag 8 is the raw 88-byte SPKI
  const tlv = b64ToBytes(s1.qrB64);
  const tags = {};
  let o = 0;
  while (o < tlv.length) {
    const tag = tlv[o]; let len = tlv[o + 1]; let q = o + 2;
    if (len & 0x80) { const n = len & 0x7f; len = 0; for (let i = 0; i < n; i++) len = (len << 8) | tlv[q++]; }
    tags[tag] = tlv.subarray(q, q + len); o = q + len;
  }
  for (const tag of [1, 2, 3, 4, 5, 6, 7, 8, 9]) assert.ok(tags[tag], `tag ${tag} missing`);
  assert.equal(tags[8].length, 88);
  assert.deepEqual([...tags[8]], [...spki]);
  // tags 6-7 carry base64 STRINGS as UTF-8 text (per ZATCA SDK format)
  assert.equal(new TextDecoder().decode(tags[6]), s1.invoiceHashB64);
  assert.ok(b64ToBytes(new TextDecoder().decode(tags[7])).length > 60);
  // tag 7 (the base64 string) decodes to a DER signature over SHA-256 of the
  // hash bytes (ZATCA double-hash quirk) and verifies against the signing key
  assert.ok(verifyDigest(sha256Sync(sha256Sync(p1.xml)), b64ToBytes(new TextDecoder().decode(tags[7])), key.pub));
  // chain: second invoice uses first's pihNext and produces the next link
  const p2 = mk(2, s1.pihNext, 'SNS-000002');
  const s2 = signInvoice({
    payloadXml: p2.xml, key, certB64: bytesToB64(sha256Sync('cert')), certInfo,
    tags1to5: { name: 'SNS STORE', vatNumber: '399999999900003', timestamp: '2026-11-08T10:05:00+03:00', total: '11.50', vat: '1.50' },
    signingTime: '2026-11-08T10:05:00Z',
  });
  assert.equal(s2.pihNext, bytesToB64(new TextEncoder().encode(bytesToHex(sha256Sync(p2.xml)))));
  assert.notEqual(s2.pihNext, s1.pihNext);
  // full document contains UBLExtensions, QR reference, signature, and the payload
  assert.ok(s1.signedXml.includes('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(s1.signedXml.includes('<ext:UBLExtensions'));
  assert.ok(s1.signedXml.includes('<cbc:ID>QR</cbc:ID>'));
  assert.ok(s1.signedXml.includes('Id="signature"'));
  assert.ok(s1.signedXml.includes('<xades:SigningTime>2026-11-08T10:00:00Z</xades:SigningTime>'));
  assert.ok(s1.signedXml.endsWith('</Invoice>'));
});

test('parseCertificate extracts SPKI, validity and CA signature', async () => {
  // Minimal but well-formed X.509: SEQUENCE(tbs, sigAlg, signatureValue)
  const { seq: s2, oid: o2, bitString: bs2, integer: i2, context: c2, tlv } = await import('../lib/zatca/asn1.js');
  const key = generateKey();
  const spki = s2(s2(o2('1.2.840.10045.2.1'), o2('1.3.132.0.10')), bs2(pointBytes(key.pub)));
  const utctime = (str) => tlv(0x17, new TextEncoder().encode(str));
  const validity = s2(utctime('260101000000Z'), utctime('310101000000Z'));
  const name = s2(); // empty Name
  const alg = s2(o2('1.2.840.10045.4.3.2'));
  const tbs = s2(c2(0, i2(0n)), i2(42n), alg, name, validity, name, spki);
  const caSig = signDigest(sha256Sync('tbs'), generateKey().d);
  const cert = s2(tbs, alg, bs2(caSig));
  const info = parseCertificate(cert);
  assert.ok(info);
  assert.equal(info.serialDec, '42');
  assert.equal(info.notBefore, '2026-01-01T00:00:00Z');
  assert.equal(info.notAfter, '2031-01-01T00:00:00Z');
  assert.deepEqual([...info.spkiDer], [...spki]);
  assert.equal(info.caSignature, bytesToB64(caSig));
  assert.ok(info.pub);
});

test('ubl payload keeps the exact discounted line gross', () => {
  const doc = {
    uuid: '11111111-2222-3333-4444-555555555555', number: 'SNS-000002',
    issueDate: '2026-11-08', issueTime: '10:00:00', docCode: 388, subtype: '0200000',
    icv: 2, pih: PIH_SEED,
    supplier: { vat: '399999999900003', name: 'SNS STORE', street: 'Al Sad', city: 'Namas', country: 'SA' },
    lines: [{ name: 'Tea', qty: 3, unitPriceHal: 100, grossHal: 290, taxCategory: 'S', taxPercent: 15 }],
    paymentCode: '10',
  };
  const p = buildPayload(doc);
  assert.equal(p.lines[0].gross, 290);
  assert.equal(p.totals.total, 290);
  assert.equal(p.totals.vat, 38);
});
