import { code128Svg } from './code128.js';
import { isDesktopPOS, listWindowsPrinters, printWithWindowsPrinter, printHtmlInFrame, getPreview, setPreview } from './printing.js';
import { showPrintPreview } from './print-preview.js';
import { UI_BN, UI_UR } from './i18n-extra.js';

const MAX_COPIES = 100;
const MAX_JOB_LABELS = 500;
const CONFIRM_ABOVE = 100;

// Common label sizes in millimetres (width x height). Any other size is allowed
// through the custom width and height fields.
export const LABEL_PRESETS = {
  '50x30': { width: 50, height: 30 },
  '40x30': { width: 40, height: 30 },
  '38x25': { width: 38, height: 25 },
  '58x40': { width: 58, height: 40 },
  '70x40': { width: 70, height: 40 },
};

const clamp = (n, lo, hi, fallback) => {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.round(Math.max(lo, Math.min(hi, v)) * 10) / 10;
};

// Turns saved or typed settings into safe label values. Width and height are
// always in millimetres. Old saved settings that used a "size" key still work.
export function resolveLabelConfig(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const presetKey = Object.prototype.hasOwnProperty.call(LABEL_PRESETS, source.preset) ? source.preset : null;
  const legacy = LABEL_PRESETS[source.size];
  const fromPreset = presetKey ? LABEL_PRESETS[presetKey] : (legacy || LABEL_PRESETS['50x30']);
  const width = clamp(source.width ?? fromPreset.width, 10, 200, fromPreset.width);
  const height = clamp(source.height ?? fromPreset.height, 10, 300, fromPreset.height);
  let preset = presetKey || 'custom';
  if (!presetKey && !source.width && !source.height) preset = legacy ? source.size : '50x30';
  else if (!presetKey) {
    const match = Object.keys(LABEL_PRESETS).find((k) => LABEL_PRESETS[k].width === width && LABEL_PRESETS[k].height === height);
    preset = match || 'custom';
  }
  return {
    preset,
    width,
    height,
    gap: clamp(source.gap ?? 2, 0, 30, 2),
    align: ['left', 'center', 'right'].includes(source.align) ? source.align : 'center',
    layout: source.layout === 'sheet' ? 'sheet' : 'roll',
    media: source.media === 'continuous' ? 'continuous' : 'gap',
    name: source.name !== false,
    price: source.price !== false,
    barcode: source.barcode !== false,
    store: source.store === true,
    both: source.both === true,
    copies: Math.max(1, Math.min(MAX_COPIES, Math.round(Number(source.copies)) || 1)),
    currency_mode: source.currency_mode === 'sar' ? 'sar' : 'symbol',
    printer: typeof source.printer === 'string' ? source.printer.trim() : '',
  };
}

// Pick the printer list for the desktop label designer. Detected label printers
// come first. Every other installed printer is offered too, including 58/80 mm
// receipt printers, so the user can choose any printer for labels.
export function labelPrinterChoices(printers, saved = '') {
  const list = (Array.isArray(printers) ? printers : []).filter((p) => p && typeof p.name === 'string' && p.name);
  const savedName = String(saved || '').trim();
  const label = list.filter((p) => p.kind === 'label');
  const other = list.filter((p) => p.kind !== 'label');
  const savedPrinter = list.find((p) => p.name === savedName) || null;
  const savedUsable = !!savedPrinter;
  const savedMissing = !!savedName && !savedPrinter && list.length > 0;
  let chosen = savedUsable ? savedPrinter.name : '';
  let reason;
  if (savedUsable) {
    if (savedPrinter.kind === 'label') reason = savedPrinter.active === false ? 'saved-label-offline' : 'saved-label';
    else reason = 'saved-other';
  } else if (savedMissing) {
    reason = 'saved-missing';
  } else {
    const activeLabels = label.filter((p) => p.active !== false);
    if (activeLabels.length === 1) { chosen = activeLabels[0].name; reason = 'auto-single'; }
    else if (label.length > 1) reason = 'multiple-labels';
    else if (label.length === 1) reason = 'offline-label';
    else if (other.length) reason = 'no-label-found';
    else {
      // Do not clear a saved manual printer when the Windows list is empty or
      // failed to load. Keep it so the same printer works after a refresh.
      if (savedName) chosen = savedName;
      reason = 'no-printers';
    }
  }
  return { label, other, chosen, reason, savedMissing };
}

const alignPx = (align) => (align === 'left' ? 'flex-start' : align === 'right' ? 'flex-end' : 'center');
// Official Saudi Riyal sign (SAMA), inlined so printed labels never depend on a
// font that has the new Unicode glyph.
const LABEL_RIYAL_PATHS = '<path d="M699.62,1113.02h0c-20.06,44.48-33.32,92.75-38.4,143.37l424.51-90.24c20.06-44.47,33.31-92.75,38.4-143.37l-424.51,90.24Z"/><path d="M1085.73,895.8c20.06-44.47,33.32-92.75,38.4-143.37l-330.68,70.33v-135.2l292.27-62.11c20.06-44.47,33.32-92.75,38.4-143.37l-330.68,70.27V66.13c-50.67,28.45-95.67,66.32-132.25,110.99v403.35l-132.25,28.11V0c-50.67,28.44-95.67,66.32-132.25,110.99v525.69l-295.91,62.88c-20.06,44.47-33.33,92.75-38.42,143.37l334.33-71.05v170.26l-358.3,76.14c-20.06,44.47-33.32,92.75-38.4,143.37l375.04-79.7c30.53-6.35,56.77-24.4,73.83-49.24l68.78-101.97v-.02c7.14-10.55,11.3-23.27,11.3-36.97v-149.98l132.25-28.11v270.4l424.53-90.28Z"/>';
const labelRiyal = () => `<svg class="riyal-icon" viewBox="0 0 1124.14 1256.39" fill="currentColor" role="img" aria-label="SAR">${LABEL_RIYAL_PATHS}</svg>`;

// Label content. Kept pure so the same HTML is used for the preview, normal
// printing and the single test label.
export function buildLabelHtml(product, rawCfg, { esc = (v) => String(v ?? ''), money = (v) => String(v ?? ''), sellerName = '', currency = 'SAR', ar = false } = {}) {
  const cfg = resolveLabelConfig(rawCfg);
  const p = product || {};
  const name = cfg.both
    ? `${p.name_ar || ''}${p.name_en ? ` / ${p.name_en}` : ''}`
    : (ar ? (p.name_ar || p.name_en || '') : (p.name_en || p.name_ar || ''));
  const bars = cfg.barcode && p.barcode ? code128Svg(p.barcode, { height: 40 }) : '';
  const w = cfg.width;
  const h = cfg.height;
  const currencyMarkup = cfg.currency_mode === 'symbol' && String(currency || 'SAR').toUpperCase() === 'SAR'
    ? labelRiyal() : esc(currency || 'SAR');
  return `<div class="lb" style="width:${w}mm;height:${h}mm;text-align:${cfg.align};align-items:${alignPx(cfg.align)}">
      ${cfg.store ? `<div class="lb-store">${esc(sellerName)}</div>` : ''}
      ${cfg.name ? `<div class="lb-name">${esc(name)}</div>` : ''}
      ${bars ? `<div class="lb-bars">${bars}</div><div class="lb-code">${esc(p.barcode)}</div>` : ''}
      ${cfg.price ? `<div class="lb-price">${money(p.price)} <small class="lb-cur">${currencyMarkup}</small></div>` : ''}
    </div>`;
}

export function labelCss(rawCfg) {
  const cfg = resolveLabelConfig(rawCfg);
  // Short labels get one name line so the barcode and price never clip.
  const nameLines = cfg.height < 30 ? 1 : 2;
  // Very short labels (12-18 mm) need smaller type and a shorter barcode,
  // otherwise the price is hidden below the label edge.
  const compact = cfg.height < 19;
  const tight = cfg.height < 14;
  // 10-11 mm is the smallest allowed label. Use a smaller tier so the price
  // still stays inside the label edge when the barcode is on.
  const ultra = cfg.height < 12;
  const pad = ultra ? '0.3mm 0.8mm' : compact ? (tight ? '0.5mm 1mm' : '0.8mm 1.2mm') : '1.2mm 1.6mm';
  const nameFs = ultra ? '5pt' : compact ? (tight ? '6pt' : '7pt') : '8pt';
  const priceFs = ultra ? '8pt' : compact ? (tight ? '9pt' : '10.5pt') : '12pt';
  const codeFs = ultra ? '4pt' : compact ? (tight ? '5pt' : '5.8pt') : '6.5pt';
  const barMin = compact ? (ultra ? 0.6 : tight ? 1.5 : 3) : Math.max(5, Math.min(18, Math.round(Math.min(cfg.height * 0.32, cfg.height - 16.5) * 10) / 10));
  const barMargin = ultra ? '.2mm' : '.5mm';
  return `
    .lb{box-sizing:border-box;padding:${pad};display:flex;flex-direction:column;justify-content:space-between;overflow:hidden;font-family:system-ui,sans-serif;color:#000;background:#fff;page-break-inside:avoid;break-inside:avoid;text-align:${cfg.align}}
    .lb-store{font-size:6pt;opacity:.7;width:100%}.lb-name{font-size:${nameFs};font-weight:700;line-height:1.1;max-height:${nameLines === 1 ? '1.2em' : '2.4em'};display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:${nameLines};overflow:hidden;overflow-wrap:anywhere;width:100%}
    .lb-bars{flex:1 1 auto;min-height:${barMin}mm;margin:${barMargin} 0;width:100%}.lb-bars svg{width:100%;height:100%;display:block}.lb-code{font-size:${codeFs};letter-spacing:.08em;direction:ltr}
    .lb-price{font-size:${priceFs};font-weight:800;width:100%}.lb-price small{font-size:${compact ? '6.5pt' : '8pt'};font-weight:600}.lb-cur .riyal-icon{display:inline-block;width:1em;height:1.25em;vertical-align:-.2em;margin:0}`;
}

export function labelPageCss(rawCfg, single = false) {
  const cfg = resolveLabelConfig(rawCfg);
  if (cfg.layout === 'sheet' && !single) {
    // Use inline-block labels on A4 sheets. Flex containers can split rows
    // badly across pages in Chromium, which cuts labels at the page edge.
    const align = cfg.align === 'left' ? 'left' : cfg.align === 'right' ? 'right' : 'center';
    return `@page{size:A4;margin:0}html,body{margin:0;padding:0;background:#fff}.sheet{width:210mm;max-width:210mm;min-height:297mm;padding:8mm;box-sizing:border-box;font-size:0;line-height:0;text-align:${align}}.sheet .lb{display:inline-flex;vertical-align:top;margin:0 ${cfg.gap}mm ${cfg.gap}mm 0;border:.2mm dashed #bbb;break-inside:avoid;page-break-inside:avoid}`;
  }
  const gap = cfg.media === 'continuous' && !single ? cfg.gap : 0;
  const pageH = Math.round((cfg.height + gap) * 10) / 10;
  return `@page{size:${cfg.width}mm ${pageH}mm;margin:0}html,body{margin:0;padding:0;background:#fff}.lb{margin:0;break-after:page;page-break-after:always}.lb:last-child{break-after:auto;page-break-after:auto}`;
}

// Page size in millimetres for one printed label. Continuous media adds the
// spacing after the label because the app controls the feed length.
export function labelPageSize(rawCfg, single = false) {
  const cfg = resolveLabelConfig(rawCfg);
  if (cfg.layout === 'sheet' && !single) return { width: 210, height: 297 };
  const gap = cfg.media === 'continuous' && !single ? cfg.gap : 0;
  return { width: cfg.width, height: Math.round((cfg.height + gap) * 10) / 10 };
}

export function labelDocumentHtml({ labels, cfg, ar = false, single = false }) {
  const title = ar ? 'ملصقات' : 'Labels';
  const sheet = resolveLabelConfig(cfg).layout === 'sheet' && !single;
  return `<!doctype html><html dir="${ar ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0}${labelCss(cfg)}${labelPageCss(cfg, single)}</style></head><body>${sheet ? `<div class="sheet">${labels}</div>` : labels}</body></html>`;
}

// Simple visual guide shown inside the label designer.
export function labelGuideHtml(lang = false) {
  const ar = lang === true || lang === 'ar';
  const L = (a, e) => (lang === 'bn' ? (UI_BN[e] || e) : lang === 'ur' ? (UI_UR[e] || e) : (ar ? a : e));
  const widthSvg = `<svg viewBox="0 0 320 190" width="100%" role="img" aria-label="${L('قياس عرض وطول الملصق', 'Measuring label width and height')}" style="max-width:320px;background:#fff;border:1px solid #ddd;border-radius:8px">
    <rect x="70" y="45" width="190" height="110" rx="5" fill="#fff" stroke="#111" stroke-width="2"/>
    <text x="165" y="105" text-anchor="middle" font-size="14" fill="#111">${L('الملصق', 'Label')}</text>
    <line x1="70" y1="25" x2="260" y2="25" stroke="#0E2B2D" stroke-width="2"/>
    <line x1="70" y1="17" x2="70" y2="33" stroke="#0E2B2D" stroke-width="2"/>
    <line x1="260" y1="17" x2="260" y2="33" stroke="#0E2B2D" stroke-width="2"/>
    <text x="165" y="15" text-anchor="middle" font-size="12" fill="#0E2B2D">${L('العرض (مم)', 'Width (mm)')}</text>
    <line x1="45" y1="45" x2="45" y2="155" stroke="#0E2B2D" stroke-width="2"/>
    <line x1="37" y1="45" x2="53" y2="45" stroke="#0E2B2D" stroke-width="2"/>
    <line x1="37" y1="155" x2="53" y2="155" stroke="#0E2B2D" stroke-width="2"/>
    <text x="24" y="100" text-anchor="middle" font-size="12" fill="#0E2B2D" transform="rotate(-90 24 100)">${L('الطول (مم)', 'Height (mm)')}</text>
  </svg>`;
  const backingSvg = `<svg viewBox="0 0 420 175" width="100%" role="img" aria-label="${L('ورق الظهر والفراغ بين الملصقات', 'Backing paper and gap between labels')}" style="max-width:420px;background:#fff;border:1px solid #ddd;border-radius:8px">
    <rect x="20" y="15" width="380" height="145" rx="6" fill="#efe9da" stroke="#b9ad93" stroke-dasharray="5 4"/>
    <rect x="45" y="42" width="150" height="92" rx="4" fill="#fff" stroke="#111" stroke-width="2"/>
    <rect x="225" y="42" width="150" height="92" rx="4" fill="#fff" stroke="#111" stroke-width="2"/>
    <text x="120" y="93" text-anchor="middle" font-size="13" fill="#111">${L('ملصق', 'Label')}</text>
    <text x="300" y="93" text-anchor="middle" font-size="13" fill="#111">${L('ملصق', 'Label')}</text>
    <line x1="195" y1="88" x2="225" y2="88" stroke="#B4533A" stroke-width="2"/>
    <line x1="195" y1="80" x2="195" y2="96" stroke="#B4533A" stroke-width="2"/>
    <line x1="225" y1="80" x2="225" y2="96" stroke="#B4533A" stroke-width="2"/>
    <text x="210" y="72" text-anchor="middle" font-size="11" fill="#B4533A">${L('الفراغ', 'Gap')}</text>
    <text x="210" y="152" text-anchor="middle" font-size="11" fill="#7a6f58">${L('ورق الظهر (أوسع من الملصق)', 'Backing paper (wider than the label)')}</text>
  </svg>`;
  return `<div class="lb-guide-body">
    <p><b>${L('قِس الملصق نفسه، وليس ورق الظهر.', 'Measure the label itself, not the backing paper.')}</b></p>
    <div class="lb-guide-figs">${widthSvg}${backingSvg}</div>
    <ol>
      <li>${L('العرض: من الحافة اليسرى إلى الحافة اليمنى للملصق. الطول: من الحافة العلوية إلى السفلية. استخدم المسطرة بالمليمتر.', 'Width: from the left edge to the right edge of the label. Height: from the top edge to the bottom edge. Use a ruler in millimetres.')}</li>
      <li>${L('ورق الظهر (الرول) قد يكون أوسع من الملصق. لا تقِسه. اكتب مقاس الملصق اللاصق فقط.', 'The backing paper of a roll can be wider than the label. Do not measure it. Enter the size of the sticker only.')}</li>
      <li>${L('الفراغ: المسافة الفارغة بين ملصق والملصق الذي بعده. قِس من الحافة السفلية لملصق إلى الحافة العلوية للتالي. غالباً 2-3 مم، ويحدده الرول ولا يغيّره البرنامج.', 'Gap: the empty space between one label and the next. Measure from the bottom edge of one label to the top edge of the next. It is often 2-3 mm; the roll sets it and the app does not change it.')}</li>
      <li>${L('في ورقة A4 فقط، خانة «المسافة بين الملصقات» تضيف فراغاً بين الملصقات المطبوعة.', 'On A4 sheets only, the "Space between labels" field adds space between the printed labels.')}</li>
      <li>${L('اختر مقاساً جاهزاً أو «مخصص»، وأدخل العرض والطول بالمليمتر.', 'Choose a common size or "Custom", then enter the width and height in millimetres.')}</li>
      <li>${L('اضغط «طباعة ملصق تجريبي واحد»، ثم قِس الملصق المطبوع بالمسطرة. إذا كان مختلفاً، تأكد أن مقاس الورق في تعريف الطابعة في Windows يطابق المقاس هنا.', 'Click "Test print one label", then measure the printed label with a ruler. If it differs, check that the paper size in the Windows printer settings matches the size here.')}</li>
    </ol>
  </div>`;
}

export function openLabelDesigner({ state, esc, openModal, closeModal, toast, money }) {
  const ar = state.lang === 'ar';
  const L = (a, e) => (ar ? a : (state.lang === 'bn' ? (UI_BN[e] || e) : state.lang === 'ur' ? (UI_UR[e] || e) : e));
  const seller = state.settings?.seller || {};
  const products = state.products.filter((p) => p.active !== 0);
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('label_cfg') || 'null') || {}; } catch { saved = {}; }
  let cfg = resolveLabelConfig(saved);
  const pick = new Set();
  let query = '';
  const desktop = isDesktopPOS();
  let sysPrinters = [];
  let sysLoaded = false;
  let sysLoading = false;
  let sysError = '';

  const labelHtml = (p) => buildLabelHtml(p, cfg, {
    esc, money, sellerName: seller.name || '', currency: state.settings?.store?.currency || 'SAR', ar,
  });
  const persist = () => {
    try { localStorage.setItem('label_cfg', JSON.stringify(cfg)); } catch { /* keep in memory */ }
  };
  const printerHint = (choice) => {
    if (choice.savedMissing) return L('الطابعة المحفوظة غير مثبتة الآن. اختر طابعة من القائمة.', 'The saved printer is not installed now. Choose a printer from the list.');
    switch (choice.reason) {
      case 'multiple-labels': return L('تم العثور على أكثر من طابعة ملصقات. اختر الطابعة التي تريدها من القائمة.', 'More than one label printer was found. Choose the printer to use from the list.');
      case 'saved-label-offline':
      case 'offline-label': return L('طابعة الملصقات غير جاهزة. شغّلها أو اختر طابعة أخرى من القائمة.', 'The label printer is not ready. Turn it on or choose another printer from the list.');
      case 'no-label-found': return L('لم يتم اكتشاف طابعة ملصقات تلقائياً. اختر طابعتك من «طابعات أخرى» في القائمة.', 'No label printer was detected automatically. Choose your printer from Other printers in the list.');
      case 'no-printers': return L('لا توجد طابعات مثبتة. ثبّت تعريف الطابعة ثم اضغط تحديث الطابعات.', 'No printers are installed. Install the printer driver, then tap Refresh printers.');
      case 'saved-other': return L('تستخدم الطابعة التي اخترتها. يمكنك اختيار أي طابعة مثبتة.', 'Using your chosen printer. You can choose any installed printer.');
      case 'auto-single':
      case 'saved-label': return L('طابعة الملصقات جاهزة. يمكنك تغييرها من القائمة.', 'Label printer is ready. You can change it from the list.');
      default: return L('اختر طابعة الملصقات من القائمة.', 'Choose the label printer from the list.');
    }
  };
  const fillPrinterSelect = () => {
    if (!desktop) return;
    const sel = document.getElementById('lb-printer');
    const hint = document.getElementById('lb-printer-hint');
    if (!sel) return;
    if (!sysLoaded) {
      sel.innerHTML = `<option value="">${sysLoading ? L('جار قراءة الطابعات...', 'Reading printers...') : L('اختر طابعة الملصقات', 'Choose label printer')}</option>`;
      sel.value = '';
      if (hint) hint.textContent = sysError
        ? L('تعذر قراءة قائمة الطابعات. اضغط تحديث الطابعات.', 'Could not read the printer list. Tap Refresh printers.')
        : (sysLoading ? L('جار قراءة طابعات Windows...', 'Reading Windows printers...') : L('جار تحميل قائمة الطابعات...', 'Loading the printer list...'));
      return;
    }
    const choice = labelPrinterChoices(sysPrinters, cfg.printer);
    if (choice.chosen !== cfg.printer) { cfg.printer = choice.chosen; persist(); }
    const options = [`<option value="">${L('اختر طابعة الملصقات', 'Choose label printer')}</option>`];
    if (choice.label.length) {
      options.push(`<optgroup label="${esc(L('طابعات الملصقات', 'Label printers'))}">`);
      for (const p of choice.label) {
        options.push(`<option value="${esc(p.name)}">${esc(p.displayName || p.name)}${p.active === false ? ` (${L('غير جاهزة', 'not ready')})` : ''}</option>`);
      }
      options.push('</optgroup>');
    }
    if (choice.other.length) {
      options.push(`<optgroup label="${esc(L('طابعات أخرى - اختر طابعتك إذا لم تُكتشف', 'Other printers - choose yours if not detected'))}">`);
      for (const p of choice.other) {
        const tag = p.kind === 'a4' ? ` (${L('A4', 'A4')})` : '';
        options.push(`<option value="${esc(p.name)}">${esc(p.displayName || p.name)}${tag}</option>`);
      }
      options.push('</optgroup>');
    }
    sel.innerHTML = options.join('');
    sel.value = cfg.printer || '';
    if (hint) hint.textContent = printerHint(choice);
  };
  const loadSystemPrinters = async (force = false) => {
    if (!desktop || sysLoading || (sysLoaded && !force)) { fillPrinterSelect(); return; }
    sysLoading = true; sysError = '';
    fillPrinterSelect();
    try {
      const res = await listWindowsPrinters();
      if (!res?.ok) throw new Error(res?.error || L('تعذر قراءة قائمة الطابعات.', 'Could not read the printer list.'));
      sysPrinters = Array.isArray(res.printers) ? res.printers : [];
      sysLoaded = true;
    } catch (e) {
      sysPrinters = [];
      sysLoaded = false;
      sysError = e?.message || L('تعذر قراءة قائمة الطابعات.', 'Could not read the printer list.');
    }
    sysLoading = false;
    fillPrinterSelect();
  };

  const shownProducts = () => products.filter((p) => !query || `${p.name_ar} ${p.name_en} ${p.barcode}`.toLowerCase().includes(query.toLowerCase()));
  const listRowsHtml = (list) => list.slice(0, 200).map((p) => `<label class="row"><input type="checkbox" data-lb-id="${p.id}" ${pick.has(p.id) ? 'checked' : ''}>\n            <span>${esc(ar ? p.name_ar : p.name_en || p.name_ar)} ${p.barcode ? '' : `<small class="muted">${L('بلا باركود', 'no barcode')}</small>`}</span></label>`).join('');
  const designerCss = () => `${labelCss(cfg)}.lb-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px;grid-gap:16px}.lb-list{max-height:300px;overflow:auto;border:1px solid var(--line);border-radius:10px;padding:6px;display:grid;gap:4px;grid-gap:4px}
    .lb-preview{margin-top:10px;padding:12px;background:#f1efe8;border-radius:10px;display:flex;justify-content:center;overflow:auto}.lb-preview .lb{border:1px solid #bbb;transform-origin:top center}
    .lb-guide summary{cursor:pointer;font-weight:600}.lb-guide-body p{margin:8px 0}.lb-guide-figs{display:flex;flex-wrap:wrap;gap:10px;margin:8px 0}html.no-flex-gap .lb-guide-figs > * + *{margin-inline-start:10px}html.no-flex-gap[dir="rtl"] .lb-guide-figs > * + *{margin-right:10px}html.no-flex-gap[dir="ltr"] .lb-guide-figs > * + *{margin-left:10px}.lb-guide-body ol{margin:6px 0;padding-left:20px;padding-inline-start:20px;font-size:13px;line-height:1.5}html[dir="rtl"] .lb-guide-body ol{padding-right:20px;padding-left:0;padding-inline-start:20px}.lb-guide-body li{margin:3px 0}
    @media(max-width:720px){.lb-grid{grid-template-columns:1fr}}`;
  const render = () => {
    // Keep the live preview CSS in step with the current size and options.
    const styleEl = document.getElementById('lb-style');
    if (styleEl) styleEl.textContent = designerCss();
    const shown = shownProducts();
    const first = products.find((p) => pick.has(p.id)) || products[0];
    const presetOptions = [
      ...Object.keys(LABEL_PRESETS).map((k) => `<option value="${k}" ${cfg.preset === k ? 'selected' : ''}>${k.replace('x', ' × ')} mm</option>`),
      `<option value="custom" ${cfg.preset === 'custom' ? 'selected' : ''}>${L('مقاس مخصص', 'Custom size')}</option>`,
    ].join('');
    openModal(`
      <h2>${L('مصمم ملصقات الباركود', 'Barcode label designer')}</h2>
      <div class="lb-grid">
        <div>
          <div class="settings-form-grid">
            <label class="field"><span>${L('مقاس شائع', 'Common size')}</span><select id="lb-preset">${presetOptions}</select></label>
            <label class="field"><span>${L('العرض (مم)', 'Width (mm)')}</span><input id="lb-w" type="number" min="10" max="200" step="0.5" value="${cfg.width}"></label>
            <label class="field"><span>${L('الطول (مم)', 'Height (mm)')}</span><input id="lb-h" type="number" min="10" max="300" step="0.5" value="${cfg.height}"></label>
            <label class="field"><span>${L('المحاذاة', 'Alignment')}</span><select id="lb-align">
              <option value="left" ${cfg.align === 'left' ? 'selected' : ''}>${L('يسار', 'Left')}</option>
              <option value="center" ${cfg.align === 'center' ? 'selected' : ''}>${L('وسط', 'Center')}</option>
              <option value="right" ${cfg.align === 'right' ? 'selected' : ''}>${L('يمين', 'Right')}</option>
            </select></label>
            <label class="field"><span>${L('الطباعة', 'Output')}</span><select id="lb-layout"><option value="roll" ${cfg.layout === 'roll' ? 'selected' : ''}>${L('رول ملصقات', 'Label roll')}</option><option value="sheet" ${cfg.layout === 'sheet' ? 'selected' : ''}>${L('ورقة A4', 'A4 sheet')}</option></select></label>
            <label class="field"><span>${L('نوع الوسائط', 'Media type')}</span><select id="lb-media"><option value="gap" ${cfg.media === 'gap' ? 'selected' : ''}>${L('رول بفراغات (ملصقات)', 'Gap roll (labels)')}</option><option value="continuous" ${cfg.media === 'continuous' ? 'selected' : ''}>${L('رول متصل', 'Continuous roll')}</option></select></label>
            <label class="field"><span>${L('المسافة / الفيد بين الملصقات (مم)', 'Label spacing / feed (mm)')}</span><input id="lb-gap" type="number" min="0" max="30" step="0.5" value="${cfg.gap}"></label>
            <label class="field"><span>${L('رمز العملة', 'Currency symbol')}</span><select id="lb-currency"><option value="symbol" ${cfg.currency_mode === 'symbol' ? 'selected' : ''}>${L('رمز الريال الجديد', 'New riyal symbol')}</option><option value="sar" ${cfg.currency_mode === 'sar' ? 'selected' : ''}>SAR</option></select></label>
            <label class="field"><span>${L('عدد النسخ لكل صنف', 'Copies per item')}</span><input id="lb-copies" type="number" min="1" max="${MAX_COPIES}" value="${cfg.copies}"></label>
            ${desktop ? `<div style="grid-column:1/-1">
              <label class="field"><span>${L('طابعة الملصقات', 'Label printer')}</span><select id="lb-printer"><option value="">${L('اختر طابعة الملصقات', 'Choose label printer')}</option></select></label>
              <p class="muted" id="lb-printer-hint" style="font-size:11.5px;margin:-4px 0 6px">${L('جار تحميل قائمة الطابعات...', 'Loading the printer list...')}</p>
              <button type="button" class="btn line sm" id="lb-printer-refresh">${L('تحديث الطابعات', 'Refresh printers')}</button>
            </div>` : ''}
          </div>
          <label class="row"><input type="checkbox" id="lb-name" ${cfg.name ? 'checked' : ''}> <span>${L('اسم الصنف', 'Item name')}</span></label>
          <label class="row"><input type="checkbox" id="lb-both" ${cfg.both ? 'checked' : ''}> <span>${L('عربي وإنجليزي معاً', 'Arabic and English together')}</span></label>
          <label class="row"><input type="checkbox" id="lb-price" ${cfg.price ? 'checked' : ''}> <span>${L('السعر', 'Price')}</span></label>
          <label class="row"><input type="checkbox" id="lb-barcode" ${cfg.barcode ? 'checked' : ''}> <span>${L('الباركود', 'Barcode')}</span></label>
          <label class="row"><input type="checkbox" id="lb-store" ${cfg.store ? 'checked' : ''}> <span>${L('اسم المتجر', 'Store name')}</span></label>
          <label class="row"><input type="checkbox" id="lb-preview-on" ${getPreview('label') ? 'checked' : ''}> <span>${L('معاينة قبل الطباعة', 'Preview before printing')}</span></label>
          <div class="lb-preview" id="lb-preview">${first ? labelHtml(first) : ''}</div>
          <details class="lb-guide" style="margin-top:10px">
            <summary>${L('دليل قياس الملصق (بالصور)', 'How to measure a label (with pictures)')}</summary>
            ${labelGuideHtml(ar ? 'ar' : state.lang)}
          </details>
        </div>
        <div>
          <input id="lb-search" placeholder="${L('بحث عن صنف', 'Search items')}" value="${esc(query)}" style="width:100%;margin-bottom:8px">
          <div class="row" style="margin-bottom:6px"><button class="btn line sm" id="lb-all">${L('تحديد الظاهر', 'Select shown')}</button><button class="btn line sm" id="lb-none">${L('إلغاء التحديد', 'Clear')}</button><b id="lb-count">${pick.size}</b></div>
          <div class="lb-list" id="lb-list">${listRowsHtml(shown)}</div>
        </div>
      </div>
      <div class="row" style="margin-top:14px">
        <button class="btn grow" id="lb-print">${L('طباعة الملصقات', 'Print labels')}</button>
        <button class="btn line" id="lb-test">${L('طباعة ملصق تجريبي واحد', 'Test print one label')}</button>
        <button class="btn line" id="lb-close">${L('إغلاق', 'Close')}</button>
      </div>`, 'wide');
    bind();
    fillPrinterSelect();
  };
  const read = () => {
    const presetEl = document.getElementById('lb-preset');
    const preset = presetEl ? presetEl.value : cfg.preset;
    if (preset !== 'custom' && LABEL_PRESETS[preset]) {
      cfg.preset = preset;
      cfg.width = LABEL_PRESETS[preset].width;
      cfg.height = LABEL_PRESETS[preset].height;
    } else {
      cfg.preset = 'custom';
      cfg.width = clamp(document.getElementById('lb-w').value, 10, 200, 50);
      cfg.height = clamp(document.getElementById('lb-h').value, 10, 300, 30);
    }
    cfg.gap = clamp(document.getElementById('lb-gap').value, 0, 30, 2);
    const alignEl = document.getElementById('lb-align');
    cfg.align = alignEl && ['left', 'center', 'right'].includes(alignEl.value) ? alignEl.value : 'center';
    cfg.layout = document.getElementById('lb-layout').value === 'sheet' ? 'sheet' : 'roll';
    const mediaEl = document.getElementById('lb-media');
    cfg.media = mediaEl && mediaEl.value === 'continuous' ? 'continuous' : 'gap';
    cfg.copies = Math.max(1, Math.min(MAX_COPIES, Math.round(Number(document.getElementById('lb-copies').value)) || 1));
    for (const k of ['name', 'both', 'price', 'barcode', 'store']) cfg[k] = document.getElementById(`lb-${k}`).checked;
    const curEl = document.getElementById('lb-currency');
    if (curEl) cfg.currency_mode = curEl.value === 'sar' ? 'sar' : 'symbol';
    const printerEl = document.getElementById('lb-printer');
    // Keep the saved printer while the Windows list is still loading.
    if (printerEl && sysLoaded) cfg.printer = String(printerEl.value || '').trim();
    persist();
  };
  const labelError = (res) => {
    const byCode = {
      choose_label_printer: L('اختر طابعة الملصقات من قائمة طابعة الملصقات.', 'Choose your label printer in the Label printer list.'),
      no_label_printer: L('لم يتم اكتشاف طابعة ملصقات. اختر طابعتك من قائمة طابعة الملصقات.', 'No label printer was detected. Choose your printer in the Label printer list.'),
      label_printer_offline: L('طابعة الملصقات غير جاهزة. شغّلها أو اختر طابعة أخرى من القائمة.', 'The label printer is not ready. Turn it on or choose another printer from the list.'),
    };
    return byCode[res?.code] || res?.error || L('تعذرت الطباعة. راجع الطابعة في إعدادات Windows.', 'The print did not start. Check the printer in Windows settings.');
  };
  const printerErrorCodes = ['choose_label_printer', 'no_label_printer', 'label_printer_offline'];
  const focusPrinterSelect = () => {
    const sel = document.getElementById('lb-printer');
    if (!sel) return;
    sel.focus();
    sel.scrollIntoView?.({ block: 'center' });
  };
  const sheetPrinterFallback = () => {
    if (!Array.isArray(sysPrinters) || !sysPrinters.length) return null;
    return sysPrinters.find((p) => p.active !== false && p.kind === 'a4')
      || sysPrinters.find((p) => p.active !== false && p.kind !== 'label' && p.kind !== '80' && p.kind !== '58')
      || null;
  };
  const requireLabelPrinter = () => {
    if (cfg.layout === 'sheet') {
      if (desktop && sysLoaded && !cfg.printer) {
        const a4 = sheetPrinterFallback();
        if (a4) { cfg.printer = a4.name; persist(); fillPrinterSelect(); }
      }
      return true;
    }
    if (!desktop || cfg.printer || !sysLoaded) return true;
    const choice = labelPrinterChoices(sysPrinters, cfg.printer);
    if (choice.chosen) {
      cfg.printer = choice.chosen; persist();
      fillPrinterSelect(); return true;
    }
    toast(printerHint(choice), true);
    focusPrinterSelect();
    return false;
  };
  const sendToPrinter = async (labelsHtml, single = false) => {
    const sheet = cfg.layout === 'sheet' && !single;
    const html = labelDocumentHtml({ labels: labelsHtml, cfg, ar, single });
    const send = async () => {
      // The Windows app prints straight to the selected printer without a pop-up window.
      if (isDesktopPOS() && window.snsDesktop?.printHtml) {
        const page = labelPageSize(cfg, single);
        // An A4 label sheet must not go to a roll label printer. If the chosen
        // printer is a label printer, use an active A4 printer instead.
        let deviceName = cfg.printer || '';
        if (sheet) {
          const chosen = sysPrinters.find((p) => p.name === deviceName);
          if (!deviceName || (chosen && chosen.kind === 'label')) {
            deviceName = sheetPrinterFallback()?.name || '';
          }
        }
        const res = await printWithWindowsPrinter(html, {
          deviceName,
          widthMm: sheet ? 210 : page.width,
          pageSize: sheet ? 'A4' : { width: Math.round(page.width * 1000), height: Math.round(page.height * 1000) },
          jobKind: sheet ? 'a4' : 'label',
        });
        if (res?.ok) toast(single ? L('تم إرسال الملصق التجريبي للطباعة', 'Test label sent to the printer') : L('تم إرسال الملصقات للطباعة', 'Labels sent to the printer'));
        else {
          toast(labelError(res), true);
          if (printerErrorCodes.includes(res?.code)) focusPrinterSelect();
        }
        return;
      }
      // Plain web page: print in a hidden frame, so pop-up blockers never stop it.
      await printHtmlInFrame(html);
    };
    if (getPreview('label')) {
      showPrintPreview({ title: single ? L('معاينة الملصق التجريبي', 'Test label preview') : L('معاينة الملصقات', 'Label preview'), html, lang: ar ? 'ar' : 'en',
        onPrint: () => { send().catch((e) => toast(e?.message || L('تعذرت الطباعة', 'The print did not start'), true)); } });
      return;
    }
    await send();
  };
  const printLabels = async () => {
    read();
    const chosen = products.filter((p) => pick.has(p.id));
    if (!chosen.length) { toast(L('اختر صنفاً واحداً على الأقل', 'Select at least one item'), true); return; }
    if (!requireLabelPrinter()) return;
    const total = chosen.length * cfg.copies;
    if (total > MAX_JOB_LABELS) {
      toast(L(`عدد الملصقات ${total} أكبر من الحد الأقصى (${MAX_JOB_LABELS}). قلل النسخ أو الأصناف.`, `This job has ${total} labels, over the limit of ${MAX_JOB_LABELS}. Reduce copies or items.`), true);
      return;
    }
    if (total > CONFIRM_ABOVE && !confirm(L(`سيتم إرسال ${total} ملصقاً للطابعة. هل تريد المتابعة؟`, `This will send ${total} labels to the printer. Continue?`))) return;
    const labels = chosen.flatMap((p) => Array.from({ length: cfg.copies }, () => labelHtml(p))).join('');
    await sendToPrinter(labels, false);
  };
  const printTestLabel = async () => {
    read();
    const testProduct = products.find((p) => pick.has(p.id)) || products[0];
    if (!testProduct) { toast(L('أضف صنفاً أولاً', 'Add an item first'), true); return; }
    if (!requireLabelPrinter()) return;
    render();
    await sendToPrinter(labelHtml(testProduct), true);
  };
  const bind = () => {
    document.getElementById('lb-printer')?.addEventListener('change', (e) => {
      cfg.printer = String(e.target.value || '').trim();
      persist();
      fillPrinterSelect();
    });
    document.getElementById('lb-printer-refresh')?.addEventListener('click', () => loadSystemPrinters(true));
    document.getElementById('lb-preview-on')?.addEventListener('change', (e) => setPreview('label', e.target.checked));
    document.querySelectorAll('.lb-grid select:not(#lb-printer), .lb-grid input[type=checkbox]:not([data-lb-id]), #lb-copies').forEach((el) => el.addEventListener('change', () => {
      if (el.id === 'lb-w' || el.id === 'lb-h') {
        const presetEl = document.getElementById('lb-preset');
        if (presetEl) presetEl.value = 'custom';
      }
      read(); render();
    }));
    document.querySelectorAll('#lb-w, #lb-h, #lb-gap').forEach((el) => el.addEventListener('change', () => {
      if (el.id === 'lb-w' || el.id === 'lb-h') {
        const presetEl = document.getElementById('lb-preset');
        if (presetEl) presetEl.value = 'custom';
      }
      read(); render();
    }));
    const wireList = () => document.querySelectorAll('[data-lb-id]').forEach((el) => el.addEventListener('change', () => {
      const id = Number(el.dataset.lbId); if (el.checked) pick.add(id); else pick.delete(id);
      document.getElementById('lb-count').textContent = pick.size;
      const first = products.find((p) => pick.has(p.id));
      if (first) document.getElementById('lb-preview').innerHTML = labelHtml(first);
    }));
    wireList();
    document.getElementById('lb-search').addEventListener('input', (e) => {
      query = e.target.value;
      const list = document.getElementById('lb-list');
      if (list) list.innerHTML = listRowsHtml(shownProducts());
      wireList();
    });
    document.getElementById('lb-all').addEventListener('click', () => {
      shownProducts().forEach((p) => pick.add(p.id)); read(); render();
    });
    document.getElementById('lb-none').addEventListener('click', () => { pick.clear(); read(); render(); });
    document.getElementById('lb-close').addEventListener('click', closeModal);
    document.getElementById('lb-print').addEventListener('click', printLabels);
    document.getElementById('lb-test').addEventListener('click', printTestLabel);
  };
  document.head.querySelector('#lb-style')?.remove();
  const style = document.createElement('style'); style.id = 'lb-style';
  style.textContent = designerCss();
  document.head.appendChild(style);
  render();
  if (desktop) loadSystemPrinters();
}
