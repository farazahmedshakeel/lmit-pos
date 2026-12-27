// ESC/POS receipt builder. Shared by the browser printing service and the
// SnS Print Agent (Node), so the same bytes go to the printer on every platform.
// Only documented ESC/POS commands are used; unsupported commands are ignored by
// most printers, and every capability (cut, drawer, QR) can be switched off.

const enc = new TextEncoder();

export const PAPER_COLUMNS = { '58': 32, '80': 48 };

// Arabic letters: [isolated, final, initial, medial]. A missing form means the
// letter does not join on that side. Presentation forms are in the Unicode
// Arabic Presentation Forms-B block.
const FORMS = {
  '\u0621': ['\uFE80'], '\u0622': ['\uFE81', '\uFE82'], '\u0623': ['\uFE83', '\uFE84'],
  '\u0624': ['\uFE85', '\uFE86'], '\u0625': ['\uFE87', '\uFE88'], '\u0626': ['\uFE89', '\uFE8A', '\uFE8B', '\uFE8C'],
  '\u0627': ['\uFE8D', '\uFE8E'], '\u0628': ['\uFE8F', '\uFE90', '\uFE91', '\uFE92'],
  '\u0629': ['\uFE93', '\uFE94'], '\u062A': ['\uFE95', '\uFE96', '\uFE97', '\uFE98'],
  '\u062B': ['\uFE99', '\uFE9A', '\uFE9B', '\uFE9C'], '\u062C': ['\uFE9D', '\uFE9E', '\uFE9F', '\uFEA0'],
  '\u062D': ['\uFEA1', '\uFEA2', '\uFEA3', '\uFEA4'], '\u062E': ['\uFEA5', '\uFEA6', '\uFEA7', '\uFEA8'],
  '\u062F': ['\uFEA9', '\uFEAA'], '\u0630': ['\uFEAB', '\uFEAC'], '\u0631': ['\uFEAD', '\uFEAE'],
  '\u0632': ['\uFEAF', '\uFEB0'], '\u0633': ['\uFEB1', '\uFEB2', '\uFEB3', '\uFEB4'],
  '\u0634': ['\uFEB5', '\uFEB6', '\uFEB7', '\uFEB8'], '\u0635': ['\uFEB9', '\uFEBA', '\uFEBB', '\uFEBC'],
  '\u0636': ['\uFEBD', '\uFEBE', '\uFEBF', '\uFEC0'], '\u0637': ['\uFEC1', '\uFEC2', '\uFEC3', '\uFEC4'],
  '\u0638': ['\uFEC5', '\uFEC6', '\uFEC7', '\uFEC8'], '\u0639': ['\uFEC9', '\uFECA', '\uFECB', '\uFECC'],
  '\u063A': ['\uFECD', '\uFECE', '\uFECF', '\uFED0'], '\u0641': ['\uFED1', '\uFED2', '\uFED3', '\uFED4'],
  '\u0642': ['\uFED5', '\uFED6', '\uFED7', '\uFED8'], '\u0643': ['\uFED9', '\uFEDA', '\uFEDB', '\uFEDC'],
  '\u0644': ['\uFEDD', '\uFEDE', '\uFEDF', '\uFEE0'], '\u0645': ['\uFEE1', '\uFEE2', '\uFEE3', '\uFEE4'],
  '\u0646': ['\uFEE5', '\uFEE6', '\uFEE7', '\uFEE8'], '\u0647': ['\uFEE9', '\uFEEA', '\uFEEB', '\uFEEC'],
  '\u0648': ['\uFEED', '\uFEEE'], '\u0649': ['\uFEEF', '\uFEF0'], '\u064A': ['\uFEF1', '\uFEF2', '\uFEF3', '\uFEF4'],
};
const LAM_ALEF = {
  '\u0622': ['\uFEF5', '\uFEF6'], '\u0623': ['\uFEF7', '\uFEF8'],
  '\u0625': ['\uFEF9', '\uFEFA'], '\u0627': ['\uFEFB', '\uFEFC'],
};
const DIACRITICS = /[\u064B-\u0652\u0670\u0640]/;
export const isArabic = (ch) => !!FORMS[ch];
const joinsLeft = (ch) => !!FORMS[ch] && FORMS[ch].length >= 3;
const joinsRight = (ch) => !!FORMS[ch] && FORMS[ch].length >= 2;

// Convert Arabic letters to their contextual presentation forms.
export function shapeArabic(text) {
  const chars = [...String(text)].filter((c) => !DIACRITICS.test(c));
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const prev = chars[i - 1];
    const next = chars[i + 1];
    const connectPrev = !!prev && joinsLeft(prev);
    if (ch === '\u0644' && next && LAM_ALEF[next]) {
      out += LAM_ALEF[next][connectPrev ? 1 : 0];
      i++;
      continue;
    }
    const forms = FORMS[ch];
    if (!forms) { out += ch; continue; }
    const connectNext = !!next && joinsRight(next);
    let form;
    if (connectPrev && connectNext && forms[3]) form = forms[3];
    else if (connectPrev && forms[1]) form = forms[1];
    else if (connectNext && forms[2]) form = forms[2];
    else form = forms[0];
    out += form;
  }
  return out;
}

// Rearrange a line for printers that expect visual (left-to-right) order.
// Arabic runs are shaped and reversed; Latin words and numbers stay readable.
export function visualArabic(text) {
  const line = String(text);
  if (!/[\u0600-\u06FF]/.test(line)) return line;
  const tokens = [];
  let run = '', kind = '';
  const push = () => { if (run) { tokens.push({ kind, text: run }); run = ''; } };
  for (const ch of line) {
    const k = /[\u0621-\u064A\u0671-\u06D3]/.test(ch) ? 'ar' : (/\s/.test(ch) ? 'sp' : 'lt');
    if (k !== kind) { push(); kind = k; }
    run += ch;
  }
  push();
  const shaped = tokens.map((t) => (t.kind === 'ar' ? [...shapeArabic(t.text)].reverse().join('') : t.text));
  const firstStrong = tokens.find((t) => t.kind !== 'sp');
  if (firstStrong?.kind === 'ar') return shaped.reverse().join('');
  return shaped.join('');
}

// Windows-1256 table for the base Arabic letters. Presentation forms are not in
// CP1256, so a CP1256 printer receives logical base letters and relies on its own
// Arabic firmware for shaping.
const CP1256 = {
  '\u0621': 0xC1, '\u0622': 0xC2, '\u0623': 0xC3, '\u0624': 0xC4, '\u0625': 0xC5, '\u0626': 0xC6,
  '\u0627': 0xC7, '\u0628': 0xC8, '\u0629': 0xC9, '\u062A': 0xCA, '\u062B': 0xCB, '\u062C': 0xCC,
  '\u062D': 0xCD, '\u062E': 0xCE, '\u062F': 0xCF, '\u0630': 0xD0, '\u0631': 0xD1, '\u0632': 0xD2,
  '\u0633': 0xD3, '\u0634': 0xD4, '\u0635': 0xD5, '\u0636': 0xD6, '\u0637': 0xD8, '\u0638': 0xD9,
  '\u0639': 0xDA, '\u063A': 0xDB, '\u0641': 0xDC, '\u0642': 0xDD, '\u0643': 0xDE, '\u0644': 0xDF,
  '\u0645': 0xE0, '\u0646': 0xE1, '\u0647': 0xE2, '\u0648': 0xE3, '\u0649': 0xE4, '\u064A': 0xE5,
  '\u060C': 0xA1, '\u061F': 0xBF,
};

export function encodeText(text, encoding = 'cp1256') {
  if (encoding === 'utf8' || encoding === 'utf-8') return enc.encode(String(text));
  const bytes = [];
  for (const ch of String(text)) {
    const cp = ch.codePointAt(0);
    if (ch === '\n') bytes.push(0x0A);
    else if (cp < 0x80) bytes.push(cp);
    else if (encoding === 'cp1256' && CP1256[ch] !== undefined) bytes.push(CP1256[ch]);
    else if (cp >= 0xA0 && cp <= 0xFF) bytes.push(cp);
    else if (encoding === 'cp1256' && ch === '\uFE8D') bytes.push(CP1256['\u0627']);
    else bytes.push(0x3F);
  }
  return Uint8Array.from(bytes);
}

export function concatBytes(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const CMD = {
  init: [0x1B, 0x40],
  cut: [0x1D, 0x56, 0x42, 0x00], // GS V B 0: feed and partial cut
  feed: (n = 3) => [0x1B, 0x64, Math.max(0, Math.min(10, n))],
  drawer: [0x1B, 0x70, 0x00, 0x19, 0xFA], // ESC p m t1 t2 (pin 2)
  bold: (on) => [0x1B, 0x45, on ? 1 : 0],
  size: (w, h) => [0x1D, 0x21, ((w ? 1 : 0) << 4) | (h ? 1 : 0)],
  align: (a) => [0x1B, 0x61, a === 'center' ? 1 : a === 'right' ? 2 : 0],
};

function wrap(text, width) {
  const value = String(text ?? '');
  if (value.length <= width) return [value];
  const words = value.split(/\s+/);
  const lines = [];
  let line = '';
  // Break a word that is longer than the paper into full lines. Do not drop the rest.
  const addWord = (word) => {
    if (word.length <= width) { line = word; return; }
    for (let i = 0; i < word.length; i += width) {
      const part = word.slice(i, i + width);
      if (part.length === width) lines.push(part);
      else line = part;
    }
  };
  for (const word of words) {
    if (!word) continue;
    if (!line) { addWord(word); continue; }
    if (line.length + 1 + word.length <= width) { line += ` ${word}`; continue; }
    lines.push(line);
    line = '';
    addWord(word);
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

function twoSides(left, right, width) {
  const l = String(left ?? ''), r = String(right ?? '');
  const room = Math.max(0, width - r.length - 1);
  return `${l.length > room ? l.slice(0, room) : l}${' '.repeat(Math.max(1, width - Math.min(l.length, room) - r.length))}${r}`;
}

// Build the printable ESC/POS bytes for a structured receipt document.
// All money values in the document are already-final integers in halalas taken
// from the stored transaction; nothing is recalculated here.
export function buildReceiptBytes(doc = {}, opts = {}) {
  const encoding = ['cp1256', 'cp1252', 'utf8'].includes(opts.encoding) ? opts.encoding : 'cp1256';
  const width = PAPER_COLUMNS[String(opts.paperWidth || opts.paper_width || '80')] || 48;
  const arabic = opts.arabic !== false;
  const autocut = opts.autocut !== false;
  const copies = Math.max(1, Math.min(5, Number(opts.copies) || 1));
  const render = (text) => (arabic && encoding === 'utf8' ? visualArabic(text) : String(text ?? ''));
  const parts = [];
  const cmd = (...bytes) => parts.push(Uint8Array.from(bytes));
  const text = (value, { bold = false, w = 1, h = 1, align = 'left', feed = 0 } = {}) => {
    if (bold) cmd(...CMD.bold(true));
    if (w > 1 || h > 1) cmd(...CMD.size(w > 1, h > 1));
    if (align !== 'left') cmd(...CMD.align(align));
    parts.push(encodeText(render(value) + '\n', encoding));
    if (w > 1 || h > 1) cmd(...CMD.size(false, false));
    if (bold) cmd(...CMD.bold(false));
    if (align !== 'left') cmd(...CMD.align('left'));
    if (feed) cmd(...CMD.feed(feed));
  };
  const divider = (ch = '-') => text(ch.repeat(width));
  const money = (h) => (Number(h || 0) / 100).toFixed(2);
  const store = doc.store || {};
  const ar = doc.lang === 'ar';
  const L = (a, e) => (ar ? a : e);

  for (let copy = 0; copy < copies; copy++) {
    cmd(...CMD.init);
    if (store.name) text(store.name, { bold: true, align: 'center', w: width >= 40 ? 2 : 1, h: width >= 40 ? 2 : 1 });
    if (store.branch) text(store.branch, { align: 'center' });
    if (store.address) for (const l of wrap(store.address, width)) text(l, { align: 'center' });
    if (store.phone) text(`${L('هاتف', 'Tel')}: ${store.phone}`, { align: 'center' });
    if (store.vat) text(`${L('الرقم الضريبي', 'VAT')}: ${store.vat}`, { align: 'center' });
    if (store.crn) text(`${L('السجل التجاري', 'CR')}: ${store.crn}`, { align: 'center' });
    divider('=');
    if (doc.title) text(doc.title, { bold: true, align: 'center' });
    if (doc.header) text(doc.header, { align: 'center' });
    if (doc.invoice?.number) text(twoSides(`# ${doc.invoice.number}`, doc.invoice.iso ? String(doc.invoice.iso).slice(0, 16).replace('T', ' ') : '', width));
    if (doc.invoice?.iso && !doc.invoice.number) text(String(doc.invoice.iso).slice(0, 16).replace('T', ' '), { align: 'center' });
    if (doc.copy_label) text(doc.copy_label, { align: 'center', bold: true });
    divider('-');
    if (Array.isArray(doc.meta)) for (const row of doc.meta) if (row?.label) text(twoSides(row.label, row.value ?? '', width));
    if (Array.isArray(doc.items) && doc.items.length) {
      divider('-');
      for (const item of doc.items) {
        const name = item.name || '';
        for (const lineText of wrap(name, width)) text(lineText);
        const detail = `${item.qty} x ${money(item.price)}`;
        text(twoSides(`  ${detail}`, money(item.total), width));
      }
      divider('-');
    }
    if (Array.isArray(doc.totals)) for (const row of doc.totals) {
      if (!row || row.label === undefined) continue;
      text(twoSides(row.label, row.value ?? '', width), { bold: !!row.bold });
    }
    if (doc.payment) text(twoSides(L('الدفع', 'Payment'), doc.payment, width), { bold: true });
    if (doc.note) for (const l of wrap(doc.note, width)) text(l);
    if (doc.qr && opts.qr !== false) {
      try {
        const data = enc.encode(String(doc.qr));
        const len = data.length + 3;
        const pL = len & 0xFF, pH = (len >> 8) & 0xFF;
        cmd(...CMD.align('center'));
        cmd(0x1D, 0x28, 0x6B, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00); // model 2
        cmd(0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x43, 0x06); // module size
        cmd(0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x45, 0x31); // error correction M
        cmd(0x1D, 0x28, 0x6B, pL, pH, 0x31, 0x50, 0x30, ...data); // store data
        cmd(0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x51, 0x30); // print
        cmd(...CMD.align('left'));
        cmd(...CMD.feed(1));
      } catch { /* QR is optional */ }
    }
    divider('-');
    if (doc.footer) for (const l of wrap(doc.footer, width)) text(l, { align: doc.footer_align || 'center' });
    if (doc.footer2) text(doc.footer2, { align: doc.footer_align || 'center' });
    cmd(...CMD.feed(3));
    if (doc.openDrawer) cmd(...CMD.drawer);
    if (autocut) cmd(...CMD.cut);
  }
  return concatBytes(parts);
}

// Plain text preview of the same document, useful for kitchen tickets or logs.
export function receiptText(doc = {}, width = 48) {
  const out = [];
  const money = (h) => (Number(h || 0) / 100).toFixed(2);
  if (doc.store?.name) out.push(doc.store.name);
  if (doc.title) out.push(doc.title);
  if (doc.header) out.push(doc.header);
  if (doc.copy_label) out.push(doc.copy_label);
  if (doc.invoice?.number) out.push(`# ${doc.invoice.number}`);
  for (const row of doc.meta || []) if (row?.label) out.push(twoSides(row.label, row.value ?? '', width));
  for (const item of doc.items || []) {
    out.push(...wrap(item.name || '', width));
    out.push(twoSides(`  ${item.qty} x ${money(item.price)}`, money(item.total), width));
  }
  for (const row of doc.totals || []) if (row?.label !== undefined) out.push(twoSides(row.label, row.value ?? '', width));
  if (doc.footer) out.push(doc.footer);
  if (doc.footer2) out.push(doc.footer2);
  return out.join('\n');
}
