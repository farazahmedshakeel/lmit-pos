import { code128Svg } from './code128.js';

const SIZES = { '50x30': [50, 30], '40x30': [40, 30], '38x25': [38, 25], '58x40': [58, 40], '70x40': [70, 40] };

export function openLabelDesigner({ state, esc, openModal, closeModal, toast, money }) {
  const ar = state.lang === 'ar';
  const L = (a, e) => (ar ? a : e);
  const seller = state.settings?.seller || {};
  const products = (state.allProducts || state.products || []).filter((p) => p.active !== 0);
  const cfg = JSON.parse(localStorage.getItem('label_cfg') || 'null') || { size: '50x30', layout: 'roll', name: true, price: true, barcode: true, store: false, copies: 1, both: false };
  const pick = new Set();
  let query = '';

  const nameOf = (p) => (cfg.both ? `${p.name_ar}${p.name_en ? ` / ${p.name_en}` : ''}` : ar ? p.name_ar : p.name_en || p.name_ar);
  const labelHtml = (p) => {
    const [w, h] = SIZES[cfg.size];
    const bars = cfg.barcode && p.barcode ? code128Svg(p.barcode, { height: 40 }) : '';
    return `<div class="lb" style="width:${w}mm;height:${h}mm">
      ${cfg.store ? `<div class="lb-store">${esc(seller.name || '')}</div>` : ''}
      ${cfg.name ? `<div class="lb-name">${esc(nameOf(p))}</div>` : ''}
      ${bars ? `<div class="lb-bars">${bars}</div><div class="lb-code">${esc(p.barcode)}</div>` : ''}
      ${cfg.price ? `<div class="lb-price">${money(p.price)} <small>${esc(state.settings?.store?.currency || 'SAR')}</small></div>` : ''}
    </div>`;
  };
  const css = `
    .lb{box-sizing:border-box;padding:1.2mm 1.6mm;display:flex;flex-direction:column;justify-content:space-between;overflow:hidden;font-family:system-ui,sans-serif;color:#000;background:#fff;page-break-inside:avoid;text-align:center}
    .lb-store{font-size:6pt;opacity:.7}.lb-name{font-size:8pt;font-weight:700;line-height:1.1;max-height:2.4em;overflow:hidden}
    .lb-bars{flex:1;min-height:0;margin:.5mm 0}.lb-bars svg{width:100%;height:100%}.lb-code{font-size:6.5pt;letter-spacing:.08em;direction:ltr}
    .lb-price{font-size:12pt;font-weight:800}.lb-price small{font-size:7pt;font-weight:600}`;

  const render = () => {
    const shown = products.filter((p) => !query || `${p.name_ar} ${p.name_en} ${p.barcode}`.toLowerCase().includes(query.toLowerCase()));
    const first = products.find((p) => pick.has(p.id)) || products[0];
    openModal(`
      <h2>${L('مصمم ملصقات الباركود', 'Barcode label designer')}</h2>
      <div class="lb-grid">
        <div>
          <div class="settings-form-grid">
            <label class="field"><span>${L('المقاس (مم)', 'Size (mm)')}</span><select id="lb-size">${Object.keys(SIZES).map((k) => `<option ${cfg.size === k ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
            <label class="field"><span>${L('الطباعة', 'Output')}</span><select id="lb-layout"><option value="roll" ${cfg.layout === 'roll' ? 'selected' : ''}>${L('رول ملصقات', 'Label roll')}</option><option value="sheet" ${cfg.layout === 'sheet' ? 'selected' : ''}>${L('ورقة A4', 'A4 sheet')}</option></select></label>
            <label class="field"><span>${L('عدد النسخ لكل صنف', 'Copies per item')}</span><input id="lb-copies" type="number" min="1" max="500" value="${cfg.copies}"></label>
          </div>
          <label class="row"><input type="checkbox" id="lb-name" ${cfg.name ? 'checked' : ''}> <span>${L('اسم الصنف', 'Item name')}</span></label>
          <label class="row"><input type="checkbox" id="lb-both" ${cfg.both ? 'checked' : ''}> <span>${L('عربي وإنجليزي معاً', 'Arabic and English together')}</span></label>
          <label class="row"><input type="checkbox" id="lb-price" ${cfg.price ? 'checked' : ''}> <span>${L('السعر', 'Price')}</span></label>
          <label class="row"><input type="checkbox" id="lb-barcode" ${cfg.barcode ? 'checked' : ''}> <span>${L('الباركود', 'Barcode')}</span></label>
          <label class="row"><input type="checkbox" id="lb-store" ${cfg.store ? 'checked' : ''}> <span>${L('اسم المتجر', 'Store name')}</span></label>
          <div class="lb-preview" id="lb-preview">${first ? labelHtml(first) : ''}</div>
        </div>
        <div>
          <input id="lb-search" placeholder="${L('بحث عن صنف', 'Search items')}" value="${esc(query)}" style="width:100%;margin-bottom:8px">
          <div class="row" style="margin-bottom:6px"><button class="btn line sm" id="lb-all">${L('تحديد الظاهر', 'Select shown')}</button><button class="btn line sm" id="lb-none">${L('إلغاء التحديد', 'Clear')}</button><b id="lb-count">${pick.size}</b></div>
          <div class="lb-list">${shown.slice(0, 200).map((p) => `<label class="row"><input type="checkbox" data-lb-id="${p.id}" ${pick.has(p.id) ? 'checked' : ''}>
            <span>${esc(ar ? p.name_ar : p.name_en || p.name_ar)} ${p.barcode ? '' : `<small class="muted">${L('بلا باركود', 'no barcode')}</small>`}</span></label>`).join('')}</div>
        </div>
      </div>
      <div class="row" style="margin-top:14px"><button class="btn grow" id="lb-print">${L('طباعة الملصقات', 'Print labels')}</button><button class="btn line" id="lb-close">${L('إغلاق', 'Close')}</button></div>`, 'wide');
    bind();
  };
  const read = () => {
    cfg.size = document.getElementById('lb-size').value; cfg.layout = document.getElementById('lb-layout').value;
    cfg.copies = Math.max(1, Math.min(500, Number(document.getElementById('lb-copies').value) || 1));
    for (const k of ['name', 'both', 'price', 'barcode', 'store']) cfg[k] = document.getElementById(`lb-${k}`).checked;
    localStorage.setItem('label_cfg', JSON.stringify(cfg));
  };
  const bind = () => {
    document.querySelectorAll('.lb-grid select, .lb-grid input[type=checkbox]:not([data-lb-id]), #lb-copies').forEach((el) => el.addEventListener('change', () => { read(); render(); }));
    document.querySelectorAll('[data-lb-id]').forEach((el) => el.addEventListener('change', () => {
      const id = Number(el.dataset.lbId); if (el.checked) pick.add(id); else pick.delete(id);
      document.getElementById('lb-count').textContent = pick.size;
      const first = products.find((p) => pick.has(p.id));
      if (first) document.getElementById('lb-preview').innerHTML = labelHtml(first);
    }));
    document.getElementById('lb-search').addEventListener('change', (e) => { read(); query = e.target.value; render(); });
    document.getElementById('lb-all').addEventListener('click', () => {
      products.filter((p) => !query || `${p.name_ar} ${p.name_en} ${p.barcode}`.toLowerCase().includes(query.toLowerCase())).forEach((p) => pick.add(p.id)); read(); render();
    });
    document.getElementById('lb-none').addEventListener('click', () => { pick.clear(); read(); render(); });
    document.getElementById('lb-close').addEventListener('click', closeModal);
    document.getElementById('lb-print').addEventListener('click', () => {
      read();
      const chosen = products.filter((p) => pick.has(p.id));
      if (!chosen.length) { toast(L('اختر صنفاً واحداً على الأقل', 'Select at least one item'), true); return; }
      const [w, h] = SIZES[cfg.size];
      const labels = chosen.flatMap((p) => Array.from({ length: cfg.copies }, () => labelHtml(p))).join('');
      const page = cfg.layout === 'roll' ? `@page{size:${w}mm ${h}mm;margin:0}.lb{page-break-after:always}` : `@page{size:A4;margin:8mm}.sheet{display:flex;flex-wrap:wrap;gap:2mm}.lb{border:.2mm dashed #bbb}`;
      const win = window.open('', '_blank');
      if (!win) { toast(L('اسمح بالنوافذ المنبثقة للطباعة', 'Allow pop-ups to print'), true); return; }
      win.document.write(`<!doctype html><html dir="${ar ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><title>${L('ملصقات', 'Labels')}</title><style>body{margin:0}${css}${page}</style></head><body><div class="sheet">${labels}</div></body></html>`);
      win.document.close(); win.focus(); setTimeout(() => win.print(), 300);
    });
  };
  document.head.querySelector('#lb-style')?.remove();
  const style = document.createElement('style'); style.id = 'lb-style';
  style.textContent = `${css}.lb-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}.lb-list{max-height:300px;overflow:auto;border:1px solid var(--line);border-radius:10px;padding:6px;display:grid;gap:4px}
    .lb-preview{margin-top:10px;padding:12px;background:#f1efe8;border-radius:10px;display:flex;justify-content:center;overflow:auto}.lb-preview .lb{border:1px solid #bbb;transform-origin:top center}
    @media(max-width:720px){.lb-grid{grid-template-columns:1fr}}`;
  document.head.appendChild(style);
  render();
}
