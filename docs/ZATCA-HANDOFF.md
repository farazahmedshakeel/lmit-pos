# ZATCA Phase 2 — Status (2026-11-08, updated)

## Status: FULL FLOW WORKING LIVE — reporting returns 202 REPORTED

Live-verified against the sandbox (https://gw-fatoora.zatca.gov.sa/e-invoicing/developer-portal):

- CSR -> compliance CSID (OTP 123345): OK
- All 3 compliance samples (invoice 388, credit 381, debit 383): **202 REPORTED**
- production CSID: OK
- reporting a real signed invoice: **202 REPORTED** (commit 15e7987, deployed)

The last error (`signed-properties-hashing`) is FIXED. Root cause was NOT the
SP hash formula at all: the `ds:Reference` for the signature properties pointed
at `URI="#xades-signed-properties"` while the element's Id is
`xadesSignedProperties` — the gateway could not resolve the reference. Fixed by
mirroring the official samples: `Type="...#SignatureProperties"
URI="#xadesSignedProperties"` plus the official 3-XPath-transform form on the
invoice reference (replacing the enveloped-signature transform), no redundant
`xmlns:ds` on `ds:SignedInfo`, and SP bytes pinned to the reference-implementation
golden form (36-space indent, expanded DigestMethod as submitted, self-closed in
the hashed copy, inline xmlns:ds on each ds:* child in the hash input, hash =
base64(hex(sha256(...)))).

## Remaining work

1. Simplify the ZATCA wizard UI in public/js/app.js (loadZatca/renderZatcaCard/zatcaAction/wireZatca ~lines 725-800): button-driven, Arabic-first, plain terms (no CSID/CSR/ICV jargon). IN PROGRESS.
2. User must still replace placeholder VAT 300000000000003 in Settings (sandbox testing uses 399999999900003).
3. Seller address warnings (BR-KSA-08/09/37/66) remain until the user fills real CRN/street/building/postal in Settings — warnings only.

## Earlier fixes (all committed, for reference)

1. **worker.js**: stores `certB64` (real base64 of cert DER) next to ccsid/pcsid tokens; sandbox tokens are double-base64-encoded, the raw token must never go into the XML.
2. **lib/zatca/service.js**: uses `zatca.pcsid.certB64 || bytesToB64(certBytesFromToken(...))` (same for ccsid).
3. **lib/zatca/ubl.js**: credit/debit notes (381/383) now emit `cac:PaymentMeans/cbc:InstructionNote` with the reason (BR-KSA-17 / KSA-10). DOC_CODE values are NUMBERS — compare with String().
4. **lib/zatca/fatoora.js**: productionCsid sends `compliance_request_id` as a HEADER (underscore name) + body.
5. **lib/zatca/csr.js**: `parseCertificate` now returns `issuerName` as RFC 4514 string (e.g. `CN=PRZEINVOICESCA4-CA, DC=extgazt, DC=gov, DC=local`) — fixed an OID-decode float bug (Math.floor). xades.js uses it for X509IssuerName.
6. **lib/zatca/xades.js**:
   - CertDigest = base64(hex(sha256(base64-text-of-cert))) — NOT raw digest (matches official sample byte-for-byte).
   - SignedProperties digest = base64(hex(sha256(hash-input form))) — hex form confirmed.
   - signingTime format `YYYY-MM-DDTHH:mm:ss` (no Z suffix).
   - ds:SignatureValue = same ECDSA value as QR tag 7 (double-hash quirk).

## Test harness (all in /tmp/ztest — recreate if sandbox resets; copies in repo dev-tools/)

- `dump3.mjs` — full live flow: keygen -> CSR -> CCSID -> 3 compliance samples (all REPORTED) -> PCSID -> signSale -> reportInvoice. This is the main loop; each run is a fresh EGS (sandbox has no visible rate limit).
- `SpProbe.java` + `zatca-sdk.jar` — SDK SP-hash oracle (needs openjdk-17-jdk-headless, installed).
- `zsdk/` — SDK validator config (ccsid.pem + pih.txt must match the cert/PIH of the invoice being validated).
- SDK validator: `cd /tmp/ztest/zsdk && SDK_CONFIG=... java -jar ../zatca-sdk.jar -validate -invoice <xml>` (signatureValue check is broken on Java 17 for everyone, ignore it).
