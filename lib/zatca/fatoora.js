// ZATCA Fatoora API client (onboarding + compliance checks + reporting).
// Base URLs and endpoints per the ZATCA developer portal manual and swagger.
//   POST {base}/compliance                     OTP header, {csr}
//   POST {base}/compliance/invoices/{subtype}  Basic(CCSID:secret), {invoiceHash, invoice, uuid}
//   POST {base}/production/csids               Basic(CCSID:secret), {compliance_request_id}
//   POST {base}/invoices/reporting/single      Basic(PCSID:secret), {invoiceHash, invoice, uuid}

export const ENVIRONMENTS = {
  sandbox: {
    label: 'Sandbox (developer portal)',
    base: 'https://gw-fatoora.zatca.gov.sa/e-invoicing/developer-portal',
    otpHint: 'Fixed test OTP: 123345',
    testVat: '399999999900003',
  },
  simulation: {
    label: 'Simulation (Fatoora simulation portal)',
    base: 'https://gw-fatoora.zatca.gov.sa/e-invoicing/simulation',
    otpHint: 'OTP from the Fatoora Simulation Portal',
  },
  production: {
    label: 'Production (Fatoora portal)',
    base: 'https://gw-fatoora.zatca.gov.sa/e-invoicing/core',
    otpHint: 'OTP from the Fatoora Portal (single use, 1 hour)',
  },
};

async function call(method, url, { otp, auth, body, headers: extraHeaders } = {}) {
  const headers = {
    'Accept-Version': 'V2',
    'Accept-Language': 'en',
    'Content-Type': 'application/json',
    ...(extraHeaders || {}),
  };
  if (otp) headers.OTP = String(otp);
  if (auth) headers.Authorization = 'Basic ' + btoa(`${auth.user}:${auth.pass}`);
  let response;
  try {
    response = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch (e) {
    return { ok: false, network: true, message: String(e && e.message || e) };
  }
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* error body may be plain text */ }
  const ok = response.status >= 200 && response.status < 300;
  return { ok, status: response.status, data, text: ok ? undefined : text.slice(0, 2000) };
}

/** Flatten ZATCA validation results into readable messages. */
export function flattenValidation(data) {
  const out = [];
  const vr = data && (data.validationResults || (Array.isArray(data) ? data : null));
  if (vr && typeof vr === 'object') {
    const errs = vr.errorMessages || vr.error || [];
    const warns = vr.warningMessages || vr.warning || [];
    for (const e of errs) out.push(`Error: ${e.message || e.error || JSON.stringify(e)}`);
    for (const w of warns) out.push(`Warning: ${w.message || w.warning || JSON.stringify(w)}`);
  }
  if (!out.length && data && data.statusInfo) out.push(data.statusInfo.status || '');
  return out;
}

export async function complianceCsid(base, csrB64, otp) {
  return call('POST', `${base}/compliance`, { otp, body: { csr: csrB64 } });
}

export async function complianceInvoice(base, { csid, secret, invoiceHashB64, invoiceB64, uuid }) {
  // Current API (verified live): POST /compliance/invoices with no subtype in
  // the path. The old /compliance/invoices/{invoiceType} form 404s.
  return call('POST', `${base}/compliance/invoices`, {
    auth: { user: csid, pass: secret },
    body: { invoiceHash: invoiceHashB64, invoice: invoiceB64, uuid },
  });
}

export async function productionCsid(base, { csid, secret, requestId }) {
  // The gateway requires compliance_request_id as a header; the body field is
  // kept for older gateway versions.
  return call('POST', `${base}/production/csids`, {
    auth: { user: csid, pass: secret },
    headers: { compliance_request_id: String(requestId || '') },
    body: { compliance_request_id: requestId },
  });
}

export async function reportInvoice(base, { csid, secret, invoiceHashB64, invoiceB64, uuid }) {
  return call('POST', `${base}/invoices/reporting/single`, {
    auth: { user: csid, pass: secret },
    body: { invoiceHash: invoiceHashB64, invoice: invoiceB64, uuid },
  });
}
