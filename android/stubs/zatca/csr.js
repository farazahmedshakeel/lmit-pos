// Android build stub for old WebView devices without BigInt (Chrome 62).
function unsupported() {
  throw new Error('ZATCA signing needs Android System WebView 67 or newer. Update Android System WebView and open the app again.');
}
export const OID = {};
export const CERTIFICATE_TEMPLATE_BY_ENV = {};
export function certBytesFromToken() { unsupported(); }
export function buildCsr() { unsupported(); }
export function parseCertificate() { unsupported(); }
