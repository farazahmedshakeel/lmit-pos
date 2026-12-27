// Printer detection and routing rules for the SnS PoS desktop app.
// Kept separate from main.js (which loads Electron) so tests can import it.

// Label printers of any brand, including generic and no-name drivers.
const LABEL_RE = /(label|sticker|barcode|waybill|shipping|courier|parcel|postage|price\s*tag|\btag\s*printer\b|zebra|zdesigner|zd[0-9]{2,3}|gk420|gt800|gx[0-9]{3}|zt[0-9]{3}|lp[-\s]?2844|godex|argox|datamax|oneil|printronix|intermec|pc43|pc61|pd43|\bsato\b|cl4nx|dymo|brother\s*(?:ql|td)|ql[-\s]?[0-9]{3,4}|td[-\s]?(?:2|4)[0-9]{3}|\btsc\b|ttp[-\s]?[0-9]{3,4}|\bte[-\s]?[0-9]{3}\b|slp[-\s]?[a-z0-9]|bixolon\s*(?:xd|xt|xl)|xp[-\s]?(?:dt|tt)[0-9]{2,3}|xp[-\s]?(?:2|3|4|7)[0-9]{2,3}[a-z]?|gp[-\s]?(?:1[0-9]{3}|2[0-9]{3}|3[0-9]{3})|rongta\s*rp[-\s]?4[0-9]{2}|hprt\s*(?:sl[-\s]?42|n41)|sl[-\s]?42[a-z]*|\b(?:idprt|idp[-\s]?[0-9]{3})\b|munbyn|rollo|phomemo|niimbot|makeid|gainscha|zjiang|beeprt|netum|polono|jadens|nelko|arkscan|honeywell|citizen\s*cl[-\s]?s|cl[-\s]?s[0-9]{3}|toshiba\s*b[-\s]?(?:ex|sx|fv)|\bb[-\s](?:ex|sx|fv)[0-9]|epson\s*tm[-\s]?[lc][0-9]{2,4}|tm[-\s]?[lc][0-9]{2,4}|labelworks|\blw[-\s]?[0-9]{3,4}|4\s*[x×]\s*6|6\s*[x×]\s*4|100\s*[x×]\s*(?:100|120|150|180)|38\s*[x×]\s*25|40\s*[x×]\s*30|50\s*[x×]\s*(?:25|30|40)|58\s*[x×]\s*40|60\s*[x×]\s*40|70\s*[x×]\s*40)/i;
// Use explicit receipt names and sizes only. Generic words like "thermal",
// "POS", "portable" or "mobile printer" can belong to an unknown label
// printer. Keep those printers as "other" so the user can choose them
// manually in the Label designer.
const RECEIPT58_RE = /(58\s*mm|58mm|rp58|xp-?58|tm-?m10|tm[-\s]?p(?:20|60)|hprt\s*tp[-\s]?58)/i;
const RECEIPT80_RE = /(80\s*mm|80mm|receipt|epson|tm[- ]?[a-z]|xprinter|xp-?|rongta|rp80|gprinter|gp-?80|bixolon|srp-?|sunmi|\bstar\b|tsp\d|citizen|ct-?s|zebra|godex|hprt|tp[-\s]?80)/i;
const A4_RE = /(a4|laser|office|pdf|inkjet|deskjet|pixma|laserjet|officejet|onenote|xps|fax)/i;

function rankPrinter(p = {}) {
  const text = `${p.name || ''} ${p.displayName || ''} ${p.description || ''}`;
  const opts = p.options || {};
  const accepting = String(opts['printer-is-accepting-jobs'] ?? 'true').toLowerCase() !== 'false';
  const state = String(opts['printer-state'] ?? '').toLowerCase();
  const stopped = state === 'stopped' || state === '5';
  const active = accepting && !stopped;
  let kind = 'other';
  if (LABEL_RE.test(text)) kind = 'label';
  else if (RECEIPT58_RE.test(text)) kind = '58';
  else if (RECEIPT80_RE.test(text)) kind = '80';
  else if (A4_RE.test(text)) kind = 'a4';
  let score = kind === 'label' ? 55 : kind === '80' ? 60 : kind === '58' ? 40 : kind === 'a4' ? 10 : 0;
  if (/receipt|thermal|\bpos\b/i.test(text)) score += 20;
  if (/epson|xprinter|rongta|gprinter|bixolon|sunmi|star/i.test(text)) score += 10;
  if (p.isDefault) score += 15;
  score += active ? 20 : -30;
  return {
    name: p.name,
    displayName: p.displayName || p.name,
    description: p.description || '',
    isDefault: !!p.isDefault,
    active,
    kind,
    score,
  };
}

export function rankPrinters(raw = []) {
  return (Array.isArray(raw) ? raw : [])
    .map(rankPrinter)
    .sort((a, b) => b.score - a.score || String(a.displayName || '').localeCompare(String(b.displayName || '')));
}

// Decide the printer for one HTML print job.
// Returns { ok: true, deviceName } or { ok: false, code, error }.
// A label job never goes to a receipt printer, and a receipt/report job never
// goes to a label printer. An explicit printer choice from the UI is respected
// when the printer is not recognised (generic / other driver).
export function routePrintJob(jobKind, ranked = [], requestedName = '', labelPrinterName = '') {
  const requested = String(requestedName || '');
  const labelName = String(labelPrinterName || '').trim();
  // A generic printer chosen in the Label designer counts as a label printer
  // for receipt and report jobs, even when its driver name is unknown.
  const list = (Array.isArray(ranked) ? ranked : []).map((p) => (
    jobKind && jobKind !== 'label' && labelName && p.name === labelName ? { ...p, kind: 'label' } : p
  ));
  const chosen = list.find((p) => p.name === requested);
  const isReceiptKind = (p) => !!p && (p.kind === '80' || p.kind === '58');

  if (jobKind === 'label') {
    if (!requested) {
      const activeLabels = list.filter((p) => p.active && p.kind === 'label');
      if (activeLabels.length === 1) return { ok: true, deviceName: activeLabels[0].name };
      if (activeLabels.length > 1) {
        return { ok: false, code: 'choose_label_printer', error: 'More than one label printer was found. Choose a label printer in the Label designer.' };
      }
      const knownLabels = list.filter((p) => p.kind === 'label');
      if (knownLabels.length) {
        return { ok: false, code: 'label_printer_offline', error: 'The label printer is not ready. Check that it is on and connected, or choose another printer in the Label designer.' };
      }
      return { ok: false, code: 'no_label_printer', error: 'No label printer was detected. Choose your printer in the Label printer box in the Label designer.' };
    }
    if (isReceiptKind(chosen)) {
      return { ok: false, code: 'label_needs_label_printer', error: 'The selected printer is a receipt printer. Choose another printer in the Label designer.' };
    }
    return { ok: true, deviceName: requested };
  }

  if (jobKind) {
    // Receipt and report jobs.
    if ((chosen && chosen.kind === 'label') || (requested && labelName && requested === labelName)) {
      return { ok: false, code: 'receipt_needs_receipt_printer', error: 'The selected printer is a label printer. Choose a receipt printer in Settings > Printers.' };
    }
    if (!requested) {
      const best = list.find((p) => p.active && (p.kind === '80' || p.kind === '58'));
      if (best) return { ok: true, deviceName: best.name };
      const fallback = list.find((p) => p.isDefault);
      if (fallback && fallback.kind === 'label') {
        return { ok: false, code: 'choose_receipt_printer', error: 'No receipt printer was detected. Choose a receipt printer in Settings > Devices & printers.' };
      }
    }
    return { ok: true, deviceName: requested };
  }

  // Legacy call without a job kind: keep the old receipt printer choice.
  if (!requested) {
    const best = list.find((p) => p.active && (p.kind === '80' || p.kind === '58'));
    if (best) return { ok: true, deviceName: best.name };
  }
  return { ok: true, deviceName: requested };
}
