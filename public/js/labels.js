import { code128Svg, code128ModuleCount } from './code128.js';
import { isDesktopPOS, listWindowsPrinters, printWithWindowsPrinter, printHtmlInFrame, getPreview } from './printing.js';
import { showPrintPreview } from './print-preview.js';

const SIZES = { '50x30': [50, 30], '40x30': [40, 30], '38x25': [38, 25], '58x40': [58, 40], '70x40': [70, 40] };
// 2 dots at 203 dpi. Below this a Code 128 symbol is not reliable on a label printer.
const MIN_MODULE_MM = 0.25;
const MAX_COPIES = 100;
const MAX_JOB_LABELS = 500;
const CONFIRM_ABOVE = 100;

export function openLabelDesigner({ state, esc, openModal, closeModal, toast, money }) {
  const ar = state.lang === 'ar';
  const L = (a, e) => (ar ? a : e);
  const labelAr = () => { const l = state.settings?.receipt?.lang; return (l === 'ar' || l === 'en' ? l : state.lang) === 'ar'; };
  const seller = state.settings?.seller || {};
  const products = state.products.filter((p) => p.active !== 0);
  const savedCfg = JSON.parse(localStorage.getItem('label_cfg') || 'null');
  const cfg = savedCfg || { size: '50x30', layout: 'roll', name: true, price: true, barcode: true, store: false, copies: 1, both: false, printer: '' };
  if (!SIZES[cfg.size]) cfg.size = '50x30';
  if (cfg.layout !== 'sheet') cfg.layout = 'roll';
  cfg.copies = Math.max(1, Math.min(MAX_COPIES, Number(cfg.copies) || 1));
  if (cfg.printer === undefined) cfg.printer = '';
  // Only pick a label printer automatically before the user has chosen one.
  let autoPrinterAllowed = !(savedCfg && savedCfg.printer !== undefined);
  let printerMeta = [];
  let confirmTotal = 0;
  const pick = new Set();
  let query = '';

  const nameOf = (p) => (cfg.both ? `${p.name_ar}${p.name_en ? ` / ${p.name_en}` : ''}` : labelAr() ? p.name_ar : p.name_en || p.name_ar);
  const labelHtml = (p) => {
    const [w, h] = SIZES[cfg.size];
    const bars = cfg.barcode && p.barcode ? code128Svg(p.barcode, { height: 40 }) : '';
    // 0.25mm less than the page height avoids a rounding spill onto a second label page.
    return `<div class="lb${h <= 25 ? ' lb-compact' : ''}" style="width:${w}mm;height:calc(${h}mm - 0.25mm)">
      ${cfg.store ? `<div class="lb-store">${esc(seller.name || '')}</div>` : ''}
      ${cfg.name ? `<div class="lb-name">${esc(nameOf(p))}</div>` : ''}
      ${bars ? `<div class="lb-bars">${bars}</div><div class="lb-code">${esc(p.barcode)}</div>` : ''}
      ${cfg.price ? `<div class="lb-price">${money(p.price)} <small>${esc(state.settings?.store?.currency || 'SAR')}</small></div>` : ''}
    </div>`;
  };
  const css = `
    .lb{box-sizing:border-box;max-width:100%;padding:1.2mm 1.6mm;display:flex;flex-direction:column;justify-content:space-between;overflow:hidden;font-family:system-ui,sans-serif;color:#000;background:#fff;page-break-inside:avoid;break-inside:avoid;text-align:center}
    .lb-store{font-size:6pt;line-height:1.1;opacity:.75}.lb-name{font-size:8pt;font-weight:700;line-height:1.1;max-height:2.2em;overflow:hidden}
    .lb-bars{flex:1 1 auto;min-height:7mm;margin:.4mm 0;display:flex;align-items:stretch}.lb-bars svg{display:block;width:100%;height:100%}
    .lb-code{font-size:6.5pt;line-height:1.05;letter-spacing:.06em;direction:ltr}
    .lb-price{font-size:12pt;line-height:1.05;font-weight:800}.lb-price small{font-size:7pt;font-weight:600}
    .lb-compact{padding:1mm 1.6mm}.lb-compact .lb-store{font-size:5.5pt}.lb-compact .lb-name{font-size:7pt;max-height:1.15em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .lb-compact .lb-bars{min-height:6mm;margin:.2mm 0}.lb-compact .lb-code{font-size:6pt}.lb-compact .lb-price{font-size:10pt}`;

  // Warn when a long barcode would be too dense to scan on this label width.
  const barcodeNotice = (p, w) => {
    if (!cfg.barcode || !p.barcode) return null;
    const modules = code128ModuleCount(p.barcode);
    const moduleMm = Math.max(0, w - 3.2) / modules; // 1.6mm padding on each side
    return moduleMm < MIN_MODULE_MM ? { moduleMm } : null;
  };
  const updateBarcodeWarn = () => {
    const box = document.getElementById('lb-warn');
    if (!box) return;
    const [w] = SIZES[cfg.size];
    const selected = products.filter((p) => pick.has(p.id));
    const candidates = selected.length ? selected : products.slice(0, 1);
    const bad = candidates.find((p) => barcodeNotice(p, w));
    if (!bad) { box.hidden = true; box.textContent = ''; return; }
    const info = barcodeNotice(bad, w);
    box.hidden = false;
    box.textContent = labelAr()
      ? `الباركود ${bad.barcode} طويل لمقاس ${cfg.size} مم (${info.moduleMm.toFixed(2)} مم لكل خط عند 203 نقطة/بوصة). قد لا يُقرأ بالماسح. استخدم ملصقاً أعرض أو باركوداً أقصر.`
      : `Barcode ${bad.barcode} is long for a ${cfg.size} mm label (${info.moduleMm.toFixed(2)} mm per bar at 203 dpi). It may not scan. Use a wider label or a shorter barcode.`;
  };

  const totalCount = () => products.filter((p) => pick.has(p.id)).length * cfg.copies;
  const resetConfirm = () => {
    confirmTotal = 0;
    const c = document.getElementById('lb-confirm');
    if (c) { c.hidden = true; c.textContent = ''; }
  };
  const refreshTotal = () => {
    const n = totalCount();
    const b = document.getElementById('lb-print');
    if (b) b.textContent = `${L('طباعة الملصقات', 'Print labels')} (${n})`;
    if (confirmTotal && confirmTotal !== n) resetConfirm();
  };

  const guide = `<details class="lb-guide">
    <summary>${L('دليل إعداد طابعة الملصقات (Zebra / Bixolon)', 'Label printer setup guide (Zebra / Bixolon)')}</summary>
    <ol>${(ar ? [
      'ثبّت تعريف الشركة في Windows: Zebra ZDesigner أو تعريف Bixolon. استخدم USB أو أضف الطابعة بعنوان IP.',
      'افتح إعدادات Windows > Bluetooth والأجهزة > الطابعات والماسحات > طابعة الملصقات > تفضيلات الطباعة. اجعل حجم الورق (المقاس) نفس مقاس البرنامج، مثلاً 50 × 30 مم. اجعل الاتجاه عمودي.',
      'اجعل نوع الوسيط Gap للملصقات المنفصلة بفجوة أو Black mark حسب الرول. اجعل طريقة الطباعة Direct Thermal للملصقات الحرارية. اجعل المقياس 100% أو الحجم الفعلي. أوقف "ملاءمة الصفحة".',
      'شغّل معايرة الوسيط مرة واحدة من أداة الطابعة أو التعريف حتى تقف الطابعة عند الفجوة. الفجوة بين الملصقات عادة 2-3 مم.',
      'في هذه النافذة اختر طابعة الملصقات في خانة طابعة الملصقات. البرنامج لا يرسل الملصقات إلى طابعة الإيصالات. اختر رول ملصقات لطابعة Zebra أو Bixolon.',
      'اجعل المقاس (مم) في البرنامج نفس مقاس الورق في Windows. اطبع نسخة واحدة كتجربة. الصنف الواحد يجب أن يطبع ملصقاً واحداً فقط، لا اثنين.',
      'إذا كان الباركود باهتاً أو لا يُقرأ: استخدم 203 أو 300 نقطة/بوصة، وقلل السرعة، وزد التعتيم قليلاً، ولا تصغّر بالمقياس. استخدم ملصقاً أعرض للباركود الطويل. البرنامج يحفظ هامشاً أبيض على كل جانب من الباركود؛ لا تقصه.',
      'إذا خرجت ملصقات فارغة أو ملصقان للصنف الواحد: حجم الورق في Windows أو حجم الصفحة غير مطابق. اجعلهما بنفس العرض × الطول ثم أعد المحاولة.',
      'لطباعة ورقة A4 على طابعة عادية: اختر ورقة A4 والمقياس 100% وحجم A4.',
      'في المتصفح (بدون تطبيق Windows): اختر طابعة الملصقات في نافذة الطباعة، ولا تختر طابعة الإيصالات.',
    ] : [
      'Install the printer maker driver in Windows: Zebra ZDesigner or the Bixolon Windows driver. Use USB, or add the network printer with its IP address.',
      'Open Windows Settings > Bluetooth & devices > Printers & scanners > your label printer > Printing preferences. Set Paper size (stock) to the same size as in the app, for example 50 x 30 mm. Set Orientation to Portrait.',
      'Set Media type to Gap for die-cut labels with gaps, or Black mark if your roll uses marks. Set Print method to Direct Thermal for thermal labels. Set Scaling to 100% or Actual size. Turn off "Fit to page".',
      'Run media calibration once from the printer utility or driver so the printer stops at the gap. The gap between labels is usually 2-3 mm.',
      'In this window, choose your label printer in the Label printer box. The app does not send labels to the receipt printer. Choose Label roll for a Zebra or Bixolon roll printer.',
      'Match Size (mm) in the app to the stock in Windows. Print 1 copy as a test. One item must give one label only, not two.',
      'If the barcode is faint or does not scan: use 203 or 300 dpi, lower the print speed, raise darkness a little, and do not shrink with "Fit to page". Use a wider label for long barcodes. The app keeps a white quiet zone on each side of the barcode; do not cut it.',
      'If the printer sends blank labels or two labels per item: the Windows stock size or page size does not match. Set both to the same width x height, then try again.',
      'To print an A4 sheet on a normal printer: choose A4 sheet, A4 paper, and 100% scale.',
      'In a web browser (no Windows app): choose the label printer in the print dialog. Never choose the receipt printer.',
    ]).map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    <p class="muted">${L('أسماء الإعدادات تختلف بين التعريفات. ابحث عن: حجم الورق، الاتجاه، نوع الوسيط، طريقة الطباعة، المقياس. الحد الأقصى 500 ملصق في كل عملية طباعة، والمهام فوق 100 ملصق تطلب تأكيداً.', 'Setting names differ between drivers. Look for: paper size, orientation, media type, print method, and scale. Each print job is limited to 500 labels, and jobs over 100 labels ask for confirmation.')}</p>
  </details>`;

  const render = () => {
    confirmTotal = 0;
    const shown = products.filter((p) => !query || `${p.name_ar} ${p.name_en} ${p.barcode}`.toLowerCase().includes(query.toLowerCase()));
    const first = products.find((p) => pick.has(p.id)) || products[0];
    openModal(`
      <h2>${L('مصمم ملصقات الباركود', 'Barcode label designer')}</h2>
      <div class="lb-grid">
        <div>
          <div class="settings-form-grid">
            <label class="field"><span>${L('المقاس (مم)', 'Size (mm)')}</span><select id="lb-size">${Object.keys(SIZES).map((k) => `<option ${cfg.size === k ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
            <label class="field"><span>${L('الطباعة', 'Output')}</span><select id="lb-layout"><option value="roll" ${cfg.layout === 'roll' ? 'selected' : ''}>${L('رول ملصقات', 'Label roll')}</option><option value="sheet" ${cfg.layout === 'sheet' ? 'selected' : ''}>${L('ورقة A4', 'A4 sheet')}</option></select></label>
            <label class="field"><span>${L('عدد النسخ لكل صنف', 'Copies per item')}</span><input id="lb-copies" type="number" min="1" max="${MAX_COPIES}" value="${cfg.copies}"></label>
            ${isDesktopPOS() ? `<label class="field"><span>${L('طابعة الملصقات', 'Label printer')}</span><select id="lb-printer"><option value="">${L('اختر طابعة...', 'Choose a printer...')}</option></select><small class="muted lb-note" id="lb-printer-note"></small></label>` : ''}
          </div>
          <label class="row"><input type="checkbox" id="lb-name" ${cfg.name ? 'checked' : ''}> <span>${L('اسم الصنف', 'Item name')}</span></label>
          <label class="row"><input type="checkbox" id="lb-both" ${cfg.both ? 'checked' : ''}> <span>${L('عربي وإنجليزي معاً', 'Arabic and English together')}</span></label>
          <label class="row"><input type="checkbox" id="lb-price" ${cfg.price ? 'checked' : ''}> <span>${L('السعر', 'Price')}</span></label>
          <label class="row"><input type="checkbox" id="lb-barcode" ${cfg.barcode ? 'checked' : ''}> <span>${L('الباركود', 'Barcode')}</span></label>
          <label class="row"><input type="checkbox" id="lb-store" ${cfg.store ? 'checked' : ''}> <span>${L('اسم المتجر', 'Store name')}</span></label>
          <div class="lb-preview" id="lb-preview">${first ? labelHtml(first) : ''}</div>
          <div class="lb-warn" id="lb-warn" hidden></div>
        </div>
        <div>
          <input id="lb-search" placeholder="${L('بحث عن صنف', 'Search items')}" value="${esc(query)}" style="width:100%;margin-bottom:8px">
          <div class="row" style="margin-bottom:6px"><button class="btn line sm" id="lb-all">${L('تحديد الظاهر', 'Select shown')}</button><button class="btn line sm" id="lb-none">${L('إلغاء التحديد', 'Clear')}</button><b id="lb-count">${pick.size}</b></div>
          <div class="lb-list">${shown.slice(0, 200).map((p) => `<label class="row"><input type="checkbox" data-lb-id="${p.id}" ${pick.has(p.id) ? 'checked' : ''}>
            <span>${esc(ar ? p.name_ar : p.name_en || p.name_ar)} ${p.barcode ? '' : `<small class="muted">${L('بلا باركود', 'no barcode')}</small>`}</span></label>`).join('')}</div>
        </div>
      </div>
      ${guide}
      <div class="lb-warn" id="lb-confirm" hidden></div>
      <div class="row" style="margin-top:14px"><button class="btn grow" id="lb-print">${L('طباعة الملصقات', 'Print labels')} (${totalCount()})</button><button class="btn line" id="lb-close">${L('إغلاق', 'Close')}</button></div>`, 'wide');
    bind();
    updateBarcodeWarn();
    refreshTotal();
    const printerSelect = document.getElementById('lb-printer');
    if (printerSelect) {
      const mySel = printerSelect;
      listWindowsPrinters().then((res) => {
        const sel = mySel;
        if (!sel.isConnected || sel !== document.getElementById('lb-printer') || !res?.ok) return;
        printerMeta = res.printers || [];
        const printers = printerMeta.slice().sort((a, b) => (a.kind === 'label' ? 0 : 1) - (b.kind === 'label' ? 0 : 1));
        if (autoPrinterAllowed && !cfg.printer && cfg.layout === 'roll') {
          const labelPrinters = printers.filter((p) => p.active && p.kind === 'label');
          if (labelPrinters.length === 1) {
            cfg.printer = labelPrinters[0].name;
            localStorage.setItem('label_cfg', JSON.stringify(cfg));
          }
        }
        for (const p of printers) {
          const option = document.createElement('option');
          option.value = p.name;
          option.textContent = `${p.displayName || p.name}${p.kind === 'label' ? ` (${L('ملصقات', 'labels')})` : p.kind === '80' || p.kind === '58' ? ` (${L('إيصالات', 'receipt')})` : ''}`;
          sel.appendChild(option);
        }
        sel.value = cfg.printer || '';
        const note = document.getElementById('lb-printer-note');
        if (note) {
          const chosen = printers.find((p) => p.name === sel.value);
          if (!sel.value) {
            note.textContent = L('اختر طابعة الملصقات. لا تُرسل الملصقات إلى طابعة الإيصالات.', 'Choose your label printer. Labels are never sent to the receipt printer.');
            note.className = 'muted lb-note warn';
          } else if (chosen && (chosen.kind === '80' || chosen.kind === '58')) {
            note.textContent = L('هذه طابعة إيصالات. اختر طابعة الملصقات.', 'This is a receipt printer. Choose your label printer.');
            note.className = 'muted lb-note warn';
          } else if (chosen && chosen.kind === 'label') {
            note.textContent = L('طابعة الملصقات مختارة. تأكد أن مقاس ورق Windows يطابق مقاس الملصق.', 'Label printer selected. Make sure the Windows paper size matches the selected label size.');
            note.className = 'muted lb-note';
          } else {
            note.textContent = L('تأكد أن هذه طابعة ملصقات وأن مقاس ورق Windows يطابق مقاس الملصق.', 'Make sure this is a label printer and its Windows paper size matches the selected label size.');
            note.className = 'muted lb-note';
          }
        }
      }).catch(() => {});
    }
  };
  const read = () => {
    cfg.size = document.getElementById('lb-size').value; cfg.layout = document.getElementById('lb-layout').value;
    const copiesEl = document.getElementById('lb-copies');
    cfg.copies = Math.max(1, Math.min(MAX_COPIES, Number(copiesEl?.value) || 1));
    if (copiesEl && Number(copiesEl.value) !== cfg.copies) copiesEl.value = String(cfg.copies);
    for (const k of ['name', 'both', 'price', 'barcode', 'store']) cfg[k] = document.getElementById(`lb-${k}`).checked;
    const printerEl = document.getElementById('lb-printer');
    if (printerEl) cfg.printer = printerEl.value;
    localStorage.setItem('label_cfg', JSON.stringify(cfg));
  };
  const sendLabels = async (html, w, h, sheet) => {
    // The Windows app prints straight to the selected printer without a pop-up window.
    if (isDesktopPOS() && window.snsDesktop?.printHtml) {
      const res = await printWithWindowsPrinter(html, {
        deviceName: cfg.printer,
        widthMm: sheet ? 210 : w,
        pageSize: sheet ? 'A4' : { width: Math.round(w * 1000), height: Math.round(h * 1000) },
        jobKind: 'label',
      });
      if (res?.ok) toast(L('تم إرسال الملصقات للطباعة', 'Labels sent to the printer'));
      else toast(res?.error || L('تعذرت الطباعة. راجع الطابعة في إعدادات Windows.', 'The print did not start. Check the printer in Windows settings.'), true);
      return;
    }
    // Plain web page: print in a hidden frame, so pop-up blockers never stop it.
    await printHtmlInFrame(html);
  };
  const printLabels = async () => {
    read();
    const chosen = products.filter((p) => pick.has(p.id));
    if (!chosen.length) { toast(L('اختر صنفاً واحداً على الأقل', 'Select at least one item'), true); return; }
    const desktop = isDesktopPOS() && !!window.snsDesktop?.printHtml;
    if (desktop) {
      const printerError = !cfg.printer
        ? L('اختر طابعة الملصقات أولاً. لا تُرسل الملصقات إلى طابعة الإيصالات.', 'Choose your label printer first. Labels are never sent to the receipt printer.')
        : (() => {
          const info = printerMeta.find((p) => p.name === cfg.printer);
          return info && (info.kind === '80' || info.kind === '58')
            ? L('هذه الطابعة طابعة إيصالات. اختر طابعة الملصقات.', 'This is a receipt printer. Choose your label printer.')
            : '';
        })();
      if (printerError) {
        toast(printerError, true);
        const sel = document.getElementById('lb-printer');
        if (sel) { sel.classList.add('err'); sel.focus?.(); }
        return;
      }
    }
    const total = chosen.length * cfg.copies;
    if (total > MAX_JOB_LABELS) {
      toast(L(`الحد الأقصى ${MAX_JOB_LABELS} ملصقاً في العملية الواحدة. اطبع في دفعات أصغر.`, `The limit is ${MAX_JOB_LABELS} labels per job. Print in smaller batches.`), true);
      return;
    }
    if (total > CONFIRM_ABOVE && confirmTotal !== total) {
      confirmTotal = total;
      const c = document.getElementById('lb-confirm');
      if (c) {
        c.hidden = false;
        c.textContent = L(`هذه العملية ستطبع ${total} ملصقاً. تحقق من طابعة الملصقات والمقاس، ثم اضغط زر الطباعة مرة أخرى للتأكيد.`,
          `This job will print ${total} labels. Check the label printer and size, then press Print labels again to confirm.`);
      }
      return;
    }
    resetConfirm();
    const [w, h] = SIZES[cfg.size];
    const labels = chosen.flatMap((p) => Array.from({ length: cfg.copies }, () => labelHtml(p))).join('');
    const sheet = cfg.layout === 'sheet';
    const title = labelAr() ? 'ملصقات' : 'Labels';
    const pageCss = sheet
      ? `@page{size:A4;margin:0}html,body{margin:0;padding:0;background:#fff}.sheet{box-sizing:border-box;padding:8mm;display:flex;flex-wrap:wrap;gap:2mm;align-content:flex-start}@media print{.sheet .lb{border:.2mm dashed #bbb}}`
      : `@page{size:${w}mm ${h}mm;margin:0}html,body{margin:0;padding:0;background:#fff}@media print{html,body{width:auto!important;margin:0!important;padding:0!important}.lb{max-width:100%!important;margin:0!important;break-after:page;page-break-after:always}.lb:last-child{break-after:auto;page-break-after:auto}}`;
    const makeHtml = (forPreview) => {
      const guideCss = forPreview
        ? (sheet
          ? 'body{background:#e9e6dd;padding:6mm}.sheet{box-sizing:border-box;width:210mm;min-height:297mm;background:#fff;box-shadow:0 0 0 .2mm #bbb;margin:0 auto}.lb{outline:.2mm dashed #999}'
          : 'body{background:#e9e6dd;padding:4mm;display:flex;flex-direction:column;align-items:center}.lb{outline:.2mm dashed #999}')
        : '';
      const pl = labelAr() ? 'ar' : 'en';
      return `<!doctype html><html dir="${pl === 'ar' ? 'rtl' : 'ltr'}" lang="${pl}"><head><meta charset="utf-8"><title>${title}</title><style>${css}${pageCss}${guideCss}</style></head><body>${sheet ? `<div class="sheet">${labels}</div>` : labels}</body></html>`;
    };
    const html = makeHtml(false);
    if (getPreview('label')) {
      showPrintPreview({
        title: L('معاينة ملصقات الباركود', 'Barcode label preview'),
        html: makeHtml(true),
        lang: labelAr() ? 'ar' : 'en',
        onPrint: () => { sendLabels(html, w, h, sheet); },
      });
      return;
    }
    await sendLabels(html, w, h, sheet);
  };
  const bind = () => {
    document.querySelectorAll('.lb-grid select, .lb-grid input[type=checkbox]:not([data-lb-id]), #lb-copies').forEach((el) => el.addEventListener('change', () => { read(); render(); }));
    document.getElementById('lb-printer')?.addEventListener('change', () => { autoPrinterAllowed = false; });
    document.querySelectorAll('[data-lb-id]').forEach((el) => el.addEventListener('change', () => {
      const id = Number(el.dataset.lbId); if (el.checked) pick.add(id); else pick.delete(id);
      document.getElementById('lb-count').textContent = pick.size;
      const first = products.find((p) => pick.has(p.id));
      if (first) document.getElementById('lb-preview').innerHTML = labelHtml(first);
      updateBarcodeWarn();
      refreshTotal();
    }));
    document.getElementById('lb-search').addEventListener('change', (e) => { read(); query = e.target.value; render(); });
    document.getElementById('lb-all').addEventListener('click', () => {
      products.filter((p) => !query || `${p.name_ar} ${p.name_en} ${p.barcode}`.toLowerCase().includes(query.toLowerCase())).forEach((p) => pick.add(p.id)); read(); render();
    });
    document.getElementById('lb-none').addEventListener('click', () => { pick.clear(); read(); render(); });
    document.getElementById('lb-close').addEventListener('click', closeModal);
    document.getElementById('lb-print').addEventListener('click', printLabels);
  };
  document.head.querySelector('#lb-style')?.remove();
  const style = document.createElement('style'); style.id = 'lb-style';
  style.textContent = `${css}.lb-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}.lb-list{max-height:300px;overflow:auto;border:1px solid var(--line);border-radius:10px;padding:6px;display:grid;gap:4px}
    .lb-preview{margin-top:10px;padding:12px;background:#f1efe8;border-radius:10px;display:flex;justify-content:center;overflow:auto}.lb-preview .lb{border:1px solid #bbb;transform-origin:top center}
    .lb-warn{margin-top:8px;padding:8px 10px;border-radius:8px;background:#fff4e0;border:1px solid #e0b36a;color:#7a4b00;font-size:12px;line-height:1.45}
    .lb-note{display:block;margin-top:4px;font-size:11.5px}.lb-note.warn{color:#8a4d00}
    .lb-guide{margin-top:12px;border:1px solid var(--line);border-radius:10px;padding:8px 12px;background:var(--cream-50)}.lb-guide summary{cursor:pointer;font-weight:700;font-size:13px}.lb-guide ol{margin:8px 0 4px;padding-inline-start:20px;font-size:12.5px;line-height:1.55}.lb-guide li{margin-bottom:4px}.lb-guide .muted{font-size:11.5px;margin:4px 0 0}
    @media(max-width:720px){.lb-grid{grid-template-columns:1fr}}`;
  document.head.appendChild(style);
  render();
}
