// Paper size choice for every printed report: A4, 80mm or 58mm receipt rolls.
const KEY = 'pos_report_paper';
export const lastPaper = () => { try { const v = localStorage.getItem(KEY); return ['a4', '80', '58'].includes(v) ? v : 'a4'; } catch { return 'a4'; } };

// Extra CSS for thermal rolls. A4 keeps each report's own styles untouched.
// stack=true turns wide tables into one block per row so nothing is cut off.
export function thermalCss(paper, stack, scope = '') {
  if (paper === 'a4') return '';
  // Print on the printable width of the roll (72mm on an 80mm roll, 48mm on a
  // 58mm roll), the same width the desktop app sends as the page size.
  const pageW = paper === '58' ? 48 : 72;
  // The body keeps a small side margin inside the printable width so nothing is cut off.
  const inner = pageW - 4;
  const fs = paper === '58' ? 10 : 11.5;
  const s = (sel) => sel.split(',').map((x) => `${scope} ${x.trim()}`.trim()).join(',');
  return `
  ${scope ? '' : `@page{size:${pageW}mm auto;margin:0}`}
  ${scope ? '' : `html,body{background:#fff}body{width:${inner}mm;margin:0 auto;padding:3mm 1mm;font-size:${fs}px;line-height:1.35;color:#000;box-sizing:border-box}`}
  ${s('h1')}{font-size:${fs + 3}px;margin:0 0 3px}${s('h2,h3')}{font-size:${fs + 1}px;margin:6px 0 2px}
  ${s('table')}{width:100%;border-collapse:collapse;margin:4px 0}
  ${s('th,td')}{padding:2px 0;border:0;border-bottom:1px dashed #000;font-size:${fs}px;background:none;vertical-align:top}
  ${s('td:last-child')}{text-align:end}
  ${stack ? `
  ${s('thead')}{display:none}
  ${s('tr')}{display:block;padding:3px 0;border-bottom:1px solid #000;break-inside:avoid}
  ${s('td')}{display:flex;justify-content:space-between;gap:6px;border:0;padding:1px 0;text-align:start}
  ${s('td[data-l]::before')}{content:attr(data-l);font-weight:600}
  ${s('td:empty')}{display:none}
  ${s('tfoot tr')}{border-top:2px solid #000;font-weight:700}` : ''}
  ${s('.muted')}{color:#000}`;
}

export function withPaper(html, paper, stack) {
  const css = thermalCss(paper, stack);
  return css ? html.replace('</head>', `<style>${css}</style></head>`) : html;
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
