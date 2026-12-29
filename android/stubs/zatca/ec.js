// Android build stub for old WebView devices without BigInt (Chrome 62).
// ZATCA signing needs native BigInt, which is not available in these WebViews.
function unsupported() {
  throw new Error('ZATCA signing needs Android System WebView 67 or newer. Update Android System WebView and open the app again.');
}
export function randomScalar() { unsupported(); }
export function generateKey() { unsupported(); }
export function pointBytes() { unsupported(); }
export function signDigest() { unsupported(); }
export function ecdsaDer() { unsupported(); }
export function verifyDigest() { unsupported(); }
