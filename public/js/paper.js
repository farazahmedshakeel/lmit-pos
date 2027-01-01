// Paper size choice for every printed report: A4, 80mm or 58mm receipt rolls.
const KEY = 'pos_report_paper';
export const lastPaper = () => { try { const v = localStorage.getItem(KEY); return ['a4', '80', '58'].includes(v) ? v : 'a4'; } catch { return 'a4'; } };

// Shared styles for report documents. The thermal overrides below keep the
// same width, type scale and spacing as a customer receipt, without products
// or a QR code.
export function reportBaseCss() {
  return `
    .rep{font-family:'IBM Plex Sans Arabic',system-ui,sans-serif;color:#111;font-size:12px}
    .rep-head{text-align:center;margin:0 0 10px}
    .rep-store{font-size:20px;font-weight:800;line-height:1.25;overflow-wrap:anywhere}
    .rep-title{font-size:15px;font-weight:700;margin-top:3px}
    .rep-sub{font-size:11px;color:#555;margin-top:3px;line-height:1.45}
    .rep h2,.rep h3{font-size:13px;margin:12px 0 4px}
    .rep table{width:100%;border-collapse:collapse;margin:10px 0}
    .rep th,.rep td{border-bottom:1px solid #ddd;padding:6px;text-align:start;vertical-align:top}
    .rep th{background:#f4f1ea}
    .rep tfoot td{border-top:2px solid #111;background:#f4f1ea;font-weight:700}
    .rep .rep-kv{display:flex;justify-content:space-between;align-items:baseline;gap:12px;padding:6px 0;border-bottom:1px solid #ddd}
    @supports not (gap:1px){.rep .rep-kv>*+*{margin-left:12px}html[dir="rtl"] .rep .rep-kv>*+*{margin-left:0;margin-right:12px}}
    .rep .rep-kv span{min-width:0}
    .rep .rep-kv b{font-weight:700;white-space:nowrap;text-align:end}
    .rep .rep-kv.tot{border-top:2px solid #111;border-bottom:0;font-weight:800;margin-top:2px}
    .rep .rep-note{margin-top:8px;font-size:11px;color:#555}
    .rep .riyal-icon{display:inline-block;width:.8em;height:1em;vertical-align:-.12em;margin-inline-start:.18em}
    .rep td .riyal-icon{margin-inline-start:0}
    @supports not (margin-inline-start:0){html[dir="rtl"] .rep .riyal-icon{margin-right:.18em}html[dir="ltr"] .rep .riyal-icon{margin-left:.18em}html[dir="rtl"] .rep td .riyal-icon{margin-right:0}html[dir="ltr"] .rep td .riyal-icon{margin-left:0}}
  `;
}

// Extra CSS for thermal rolls. A4 keeps each report's own styles untouched.
// stack=true turns wide tables into one block per row so nothing is cut off.
export function thermalCss(paper, stack, scope = '') {
  if (paper === 'a4') return '';
  // Print on the printable width of the roll (72mm on an 80mm roll, 48mm on a
  // 58mm roll), the same width the desktop app sends as the page size.
  const pageW = paper === '58' ? 48 : 72;
  const fs = paper === '58' ? 11.5 : 12.5;
  const side = paper === '58' ? '1.5mm' : '2mm';
  const top = paper === '58' ? '10px' : '14px';
  const s = (sel) => sel.split(',').map((x) => `${scope} ${x.trim()}`.trim()).join(',');
  return `
  ${scope ? '' : `@page{size:${pageW}mm auto;margin:0}`}
  ${scope ? '' : `html,body{margin:0;padding:0;background:#fff}body{width:${pageW}mm;max-width:${pageW}mm;margin:0 auto;padding:${top} ${side} 6mm;font-family:'IBM Plex Sans Arabic',system-ui,sans-serif;font-size:${fs}px;line-height:1.35;color:#000;box-sizing:border-box;overflow-wrap:anywhere`}
  ${s('.rep')}{font-size:${fs}px;color:#000}
  ${s('.rep-head')}{text-align:center;margin:0 0 5px}
  ${s('.rep-store')}{font-size:1.45em;font-weight:800;line-height:1.2}
  ${s('.rep-title')}{font-size:1.06em;font-weight:800;margin-top:4px;padding:4px 0;border-top:1.2px solid #000;border-bottom:1.2px solid #000}
  ${s('.rep-sub')}{font-size:.86em;color:#000;margin-top:3px;line-height:1.4}
  ${s('h1')}{font-size:1.25em;font-weight:800;text-align:center;margin:0 0 4px}
  ${s('h2,h3')}{font-size:1.05em;margin:8px 0 3px;padding-top:5px;border-top:1px solid #000}
  ${s('table')}{width:100%;border-collapse:collapse;margin:5px 0}
  ${s('th,td')}{padding:3px 1px;border:0;border-bottom:1px dashed #000;font-size:${fs}px;background:none;text-align:start;vertical-align:top}
  ${s('td:last-child')}{text-align:end}
  ${s('tfoot td')}{font-weight:800;border-top:1.5px solid #000;border-bottom:0;background:none}
  ${s('.rep-kv')}{display:flex;justify-content:space-between;align-items:baseline;gap:10px;padding:3px 0;border-bottom:1px dashed #000}
  @supports not (gap:1px){${s('.rep-kv')}>*+*{margin-left:10px}html[dir="rtl"] ${s('.rep-kv')}>*+*{margin-left:0;margin-right:10px}}
  ${s('.rep-kv span')}{min-width:0}
  ${s('.rep-kv b')}{font-weight:700;white-space:nowrap;text-align:end}
  ${s('.rep-kv.tot')}{border-top:1.5px solid #000;border-bottom:0;font-weight:800;margin-top:2px;padding-top:4px}
  ${s('.rep-note')}{color:#000;font-size:.88em;margin-top:7px}
  ${stack ? `
  ${s('thead')}{display:none}
  ${s('tr')}{display:block;padding:3px 0;border-bottom:1px solid #000;break-inside:avoid}
  ${s('tfoot tr')}{border-top:2px solid #000;padding-top:4px}
  ${s('td')}{display:flex;justify-content:space-between;gap:6px;border:0;padding:1px 0;text-align:start}
  ${s('td[data-l]::before')}{content:attr(data-l);font-weight:600}
  @supports not (gap:1px){html[dir="rtl"] ${s('td[data-l]::before')}{margin-left:6px}html[dir="ltr"] ${s('td[data-l]::before')}{margin-right:6px}}
  ${s('td:empty')}{display:none}
  ${s('tfoot td')}{border:0;padding:1px 0}
  ` : ''}
  ${s('.muted')}{color:#000}`;
}

export function withPaper(html, paper, stack) {
  const css = thermalCss(paper, stack);
  if (!css) return html;
  // Remove the A4 @page from the report HTML. An invalid "72mm auto" rule is
  // ignored by Chrome, so keeping "size: A4" makes the desktop print shrink or
  // cut the report. fitAutoPageHeight sets the real height before browser print.
  const clean = String(html).replace(/@page\s*\{[^}]*\}/gi, '');
  return clean.replace('</head>', `<style>${css}</style></head>`);
}

// Small paper picker; resolves 'a4' | '80' | '58' or null when dismissed.
export function pickPaper(lang) {
  const ar = lang === 'ar';
  return new Promise((resolve) => {
    const last = lastPaper();
    const back = document.createElement('div');
    back.className = 'paper-back';
    back.innerHTML = `<div class="paper-box" role="dialog"><b>${ar ? 'حجم ورق الطباعة' : 'Print paper size'}</b>
      <div class="paper-opts">
        <button type="button" data-p="80" class="btn ${last === '80' ? '' : 'line'}">80mm<small>${ar ? 'إيصال' : 'Receipt'}</small></button>
        <button type="button" data-p="58" class="btn ${last === '58' ? '' : 'line'}">58mm<small>${ar ? 'إيصال صغير' : 'Small receipt'}</small></button>
        <button type="button" data-p="a4" class="btn ${last === 'a4' ? '' : 'line'}">A4<small>${ar ? 'ورقة كاملة' : 'Full page'}</small></button>
      </div>
      <button type="button" class="btn line sm" data-p="">${ar ? 'إلغاء' : 'Cancel'}</button></div>`;
    const done = (v) => { back.remove(); if (v) { try { localStorage.setItem(KEY, v); } catch { /* ignore */ } } resolve(v || null); };
    back.addEventListener('click', (e) => {
      const b = e.target.closest('[data-p]');
      if (b) done(b.dataset.p); else if (e.target === back) done('');
    });
    document.body.appendChild(back);
    back.querySelector(`[data-p="${last}"]`)?.focus();
  });
}
