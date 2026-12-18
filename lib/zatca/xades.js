// XAdES-BES (enveloped) signing of a ZATCA UBL document, plus the full
// 9-tag QR TLV payload and the PIH chain link for the next invoice.
//
// Digests follow the ZATCA reference pipeline:
//   tag 6 / ds:DigestValue = base64(SHA-256 of the canonical business payload)
//   tag 7 = base64(ECDSA-SHA256 signature of the raw 32-byte digest)
//   tag 8 = raw DER SPKI of the EGS public key (88 bytes, NOT base64)
//   tag 9 = raw DER of the ZATCA CA signature over the EGS certificate
//   PIH(next) = base64(lowercase-hex SHA-256 of this payload)
//
// The strings that get hashed or signed are emitted in C14N 1.1 form with the
// namespace declarations they inherit in the final document declared on the
// apex element itself.

import { signDigest } from './ec.js';
import { sha256Sync } from './sha256.js';
import { bytesToB64, b64ToBytes, b64OfHexDigest } from './util.js';

const DS = 'http://www.w3.org/2000/09/xmldsig#';
const XADES = 'http://uri.etsi.org/01903/v1.3.2#';
const SIG_UB = 'urn:oasis:names:specification:ubl:schema:xsd:CommonSignatureComponents-2';
const SAC_UB = 'urn:oasis:names:specification:ubl:schema:xsd:SignatureAggregateComponents-2';
const SBC_UB = 'urn:oasis:names:specification:ubl:schema:xsd:SignatureBasicComponents-2';

function tlvBytes(tag, value) {
  const len = value.length;
  const l = len < 0x80 ? [len] : (() => {
    const b = [];
    for (let v = len; v > 0; v >>= 8) b.unshift(v & 0xff);
    return [0x80 | b.length, ...b];
  })();
  return [tag, ...l, ...value];
}

/** Full QR TLV (tags 1-9) base64. tags1to5 = { name, vatNumber, timestamp, total, vat } (strings). */
function qrPayload(tags1to5, { invoiceHashB64, signatureB64, spki, caSignatureB64 }) {
  const enc = new TextEncoder();
  const parts = [];
  const push = (tag, value) => parts.push(...tlvBytes(tag, value));
  push(1, enc.encode(String(tags1to5.name ?? '')));
  push(2, enc.encode(String(tags1to5.vatNumber ?? '')));
  push(3, enc.encode(String(tags1to5.timestamp ?? '')));
  push(4, enc.encode(String(tags1to5.total ?? '')));
  push(5, enc.encode(String(tags1to5.vat ?? '')));
  // tags 6-7 carry the base64 STRINGS as UTF-8 text (not the decoded bytes)
  push(6, enc.encode(String(invoiceHashB64 ?? '')));
  push(7, enc.encode(String(signatureB64 ?? '')));
  push(8, spki); // raw SPKI DER bytes
  if (caSignatureB64) push(9, b64ToBytes(caSignatureB64));
  const bin = String.fromCharCode(...parts);
  return btoa(bin);
}

/**
 * Sign a canonical business payload and assemble the full UBL document.
 * params: { payloadXml, key, certB64, certInfo, tags1to5, signingTime }
 * certInfo comes from parseCertificate (same cert as certB64).
 * Returns { signedXml, invoiceHashB64, pihNext, qrB64 }.
 */
export function signInvoice({ payloadXml, key, certB64, certInfo, tags1to5, signingTime }) {
  const certDer = b64ToBytes(certB64);
  const digest = sha256Sync(payloadXml);
  const invoiceHashB64 = bytesToB64(digest);
  const pihNext = b64OfHexDigest(digest);
  // ZATCA quirk: the ECDSA signature (QR tag 7 AND ds:SignatureValue) is over
  // SHA-256(invoice-hash-bytes) — a double hash — not over the payload digest
  // directly (verified against the official SDK sample + live sandbox).
  const signatureB64 = bytesToB64(signDigest(sha256Sync(digest), key.d));
  const qrB64 = qrPayload(tags1to5, {
    invoiceHashB64,
    signatureB64,
    spki: certInfo.spkiDer,
    caSignatureB64: certInfo.caSignature,
  });

  // ZATCA gateway quirk: the CertDigest and SignedProperties digests are
  // base64 of the SHA-256 HEX string (88 chars), not base64 of the raw digest
  // (verified against the official sample + live reporting endpoint; the
  // sandbox compliance endpoint does not check these, production does).
  // Also, the certificate is hashed as its base64 TEXT.
  const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const certDigestB64 = btoa(hex(sha256Sync(new TextEncoder().encode(certB64))));
  // SignedProperties hash rule — pinned to the golden bytes of the ZATCA
  // reference implementation (flutter zatca 0.8.2 test goldens, and matching
  // an accepted live invoice): the gateway hashes the SP element AS SUBMITTED
  // with exactly one change — each ds:* child gets an inline xmlns:ds
  // declaration, and the expanded empty ds:DigestMethod becomes self-closed.
  // The SP root declares xmlns:xades itself; submitted DigestMethod is
  // EXPANDED (open+close pair); indentation is 32/36/40/44/48/52.
  const SP = (a) => ' '.repeat(a);
  const issuerStr = certInfo.issuerName || certInfo.issuerNameB64;
  const signedProps =
    `<xades:SignedProperties xmlns:xades="${XADES}" Id="xadesSignedProperties">\n` +
    `${SP(36)}<xades:SignedSignatureProperties>\n` +
    `${SP(40)}<xades:SigningTime>${signingTime}</xades:SigningTime>\n` +
    `${SP(40)}<xades:SigningCertificate>\n` +
    `${SP(44)}<xades:Cert>\n` +
    `${SP(48)}<xades:CertDigest>\n` +
    `${SP(52)}<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"></ds:DigestMethod>\n` +
    `${SP(52)}<ds:DigestValue>${certDigestB64}</ds:DigestValue>\n` +
    `${SP(48)}</xades:CertDigest>\n` +
    `${SP(48)}<xades:IssuerSerial>\n` +
    `${SP(52)}<ds:X509IssuerName>${issuerStr}</ds:X509IssuerName>\n` +
    `${SP(52)}<ds:X509SerialNumber>${certInfo.serialDec}</ds:X509SerialNumber>\n` +
    `${SP(48)}</xades:IssuerSerial>\n` +
    `${SP(44)}</xades:Cert>\n` +
    `${SP(40)}</xades:SigningCertificate>\n` +
    `${SP(36)}</xades:SignedSignatureProperties>\n` +
    `${SP(32)}</xades:SignedProperties>`;
  // hash input: the submitted element + inline xmlns:ds on each ds:* child,
  // with the expanded ds:DigestMethod replaced by its self-closed form.
  const dsDecl = ` xmlns:ds="${DS}"`;
  const spHashInput = signedProps
    .replaceAll(
      '<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"></ds:DigestMethod>',
      `<ds:DigestMethod${dsDecl} Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>`,
    )
    .replaceAll('<ds:DigestValue>', `<ds:DigestValue${dsDecl}>`)
    .replaceAll('<ds:X509IssuerName>', `<ds:X509IssuerName${dsDecl}>`)
    .replaceAll('<ds:X509SerialNumber>', `<ds:X509SerialNumber${dsDecl}>`);
  const propsDigestB64 = btoa(hex(sha256Sync(spHashInput)));

  // ZATCA: ds:SignatureValue is the SAME ECDSA signature as QR tag 7
  // (over the invoice hash bytes), not a standard SignedInfo signature.
  const signatureValueB64 = signatureB64;

  // Full document: reopen the payload root, insert UBLExtensions + Signature + QR.
  const open = '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">';
  if (!payloadXml.startsWith(open)) throw new Error('payload_root');
  const body = payloadXml.slice(open.length, -'</Invoice>'.length);

  // SignedInfo mirrors the official ZATCA samples exactly: no redundant
  // xmlns:ds on ds:SignedInfo (inherited from ds:Signature), the three
  // XPath exclusion transforms on the invoice reference, and a signature
  // properties reference whose URI MATCHES the SP element Id
  // (#xadesSignedProperties) — a mismatched URI makes the gateway reject
  // with "Invalid signed properties hashing".
  const signatureBlock =
    `<ds:Signature xmlns:ds="${DS}" Id="signature">` +
    '<ds:SignedInfo>' +
    '<ds:CanonicalizationMethod Algorithm="http://www.w3.org/2006/12/xml-c14n11"/>' +
    '<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256"/>' +
    '<ds:Reference Id="invoiceSignedData" URI="">' +
    '<ds:Transforms>' +
    '<ds:Transform Algorithm="http://www.w3.org/TR/1999/REC-xpath-19991116">' +
    '<ds:XPath>not(//ancestor-or-self::ext:UBLExtensions)</ds:XPath>' +
    '</ds:Transform>' +
    '<ds:Transform Algorithm="http://www.w3.org/TR/1999/REC-xpath-19991116">' +
    '<ds:XPath>not(//ancestor-or-self::cac:Signature)</ds:XPath>' +
    '</ds:Transform>' +
    '<ds:Transform Algorithm="http://www.w3.org/TR/1999/REC-xpath-19991116">' +
    '<ds:XPath>not(//ancestor-or-self::cac:AdditionalDocumentReference[cbc:ID=\'QR\'])</ds:XPath>' +
    '</ds:Transform>' +
    '<ds:Transform Algorithm="http://www.w3.org/2006/12/xml-c14n11"/>' +
    '</ds:Transforms>' +
    '<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>' +
    `<ds:DigestValue>${invoiceHashB64}</ds:DigestValue>` +
    '</ds:Reference>' +
    '<ds:Reference Type="http://www.w3.org/2000/09/xmldsig#SignatureProperties" URI="#xadesSignedProperties">' +
    '<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>' +
    `<ds:DigestValue>${propsDigestB64}</ds:DigestValue>` +
    '</ds:Reference>' +
    '</ds:SignedInfo>' +
    `<ds:SignatureValue>${signatureValueB64}</ds:SignatureValue>` +
    '<ds:KeyInfo><ds:X509Data>' +
    `<ds:X509Certificate>${certB64}</ds:X509Certificate>` +
    '</ds:X509Data></ds:KeyInfo>' +
    '<ds:Object><xades:QualifyingProperties Target="signature" xmlns:xades="' + XADES + '">' +
    signedProps +
    '</xades:QualifyingProperties></ds:Object>' +
    '</ds:Signature>';

  const ublExtensions =
    '<ext:UBLExtensions xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2">' +
    '<ext:UBLExtension><ext:ExtensionContent>' +
    `<sig:UBLDocumentSignatures xmlns:sig="${SIG_UB}" xmlns:sac="${SAC_UB}" xmlns:sbc="${SBC_UB}">` +
    '<sac:SignatureInformation>' +
    '<cbc:ID>urn:oasis:names:specification:ubl:signature:1</cbc:ID>' +
    '<sbc:ReferencedSignatureID>urn:oasis:names:specification:ubl:signature:Invoice</sbc:ReferencedSignatureID>' +
    signatureBlock +
    '</sac:SignatureInformation>' +
    '</sig:UBLDocumentSignatures>' +
    '</ext:ExtensionContent></ext:UBLExtension>' +
    '</ext:UBLExtensions>';

  const qrAdr =
    '<cac:AdditionalDocumentReference><cbc:ID>QR</cbc:ID>' +
    `<cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${qrB64}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment>` +
    '</cac:AdditionalDocumentReference>';

  const cacSignature =
    '<cac:Signature><cbc:ID>urn:oasis:names:specification:ubl:signature:Invoice</cbc:ID>' +
    '<cbc:SignatureMethod>urn:oasis:names:specification:ubl:dsig:enveloped:xades</cbc:SignatureMethod></cac:Signature>';

  // body currently: '<cbc:ProfileID>...' — insert extensions right after the root open,
  // QR ADR + cac:Signature before <cac:AccountingSupplierParty>.
  const supplierAt = body.indexOf('<cac:AccountingSupplierParty>');
  if (supplierAt < 0) throw new Error('payload_supplier');
  const fullBody = ublExtensions + body.slice(0, supplierAt) + qrAdr + cacSignature + body.slice(supplierAt);
  const signedXml = '<?xml version="1.0" encoding="UTF-8"?>\n' + open + fullBody + '</Invoice>';

  return { signedXml, invoiceHashB64, pihNext, qrB64 };
}

/** PIH seed for the first invoice of a chain (ZATCA constant). */
export const PIH_SEED = 'NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2YiZA==';
