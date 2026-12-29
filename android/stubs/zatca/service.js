// Android build stub for old WebView devices without BigInt (Chrome 62).
// The network-only ZATCA calls stay in fatoora.js; the BigInt crypto is stubbed.
export {
  complianceCsid, complianceInvoice, productionCsid, reportInvoice, flattenValidation,
} from './fatoora.js';
function unsupported() {
  throw new Error('ZATCA signing needs Android System WebView 67 or newer. Update Android System WebView and open the app again.');
}
export function keyFromHex() { unsupported(); }
export function signSale() { unsupported(); }
export function buildComplianceSamples() { unsupported(); }
