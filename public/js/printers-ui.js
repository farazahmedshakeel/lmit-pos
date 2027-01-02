// Settings > Devices > Printers interface.
import { showPrintPreview } from './print-preview.js';
import { initAndroidPrintersUI } from './android-printers-ui.js';
import { UI_BN, UI_UR } from './i18n-extra.js';

const TRANSPORTS = [
  ['agent', 'Windows Agent (ESC/POS TCP)', 'وكيل Windows (ESC/POS عبر الشبكة)'],
  ['epson_epos', 'Epson ePOS-Print (iPad supported)', 'Epson ePOS-Print (يدعم iPad)'],
  ['star_webprnt', 'Star WebPRNT (iPad supported)', 'Star WebPRNT (يدعم iPad)'],
  ['browser', 'Browser / AirPrint (system dialog)', 'المتصفح / AirPrint (نافذة النظام)'],
];
const MANUFACTURERS = ['Epson', 'Star', 'Xprinter', 'Bixolon', 'Rongta', 'Sunmi', 'Gprinter', 'Generic ESC/POS'];
const ENCODINGS = [['cp1256', 'Windows-1256 (Arabic)'], ['cp1252', 'Windows-1252 (Latin)'], ['utf8', 'UTF-8']];

export function initPrintersUI({ state, api, esc, toast, openModal, closeModal, can, printing }) {
  const ar = () => state.lang === 'ar';
  const L = (a, e, b, u) => (ar() ? a : (state.lang === 'bn' ? (b || UI_BN[e] || e) : state.lang === 'ur' ? (u || UI_UR[e] || e) : e));
  const fmt = (ts) => (ts ? new Date(ts).toLocaleString(ar() ? 'ar-SA' : 'en-GB') : '-');
  let agentState = { checked: false, ok: false, error: '' };
  let sysPrinters = [];
  let sysLoading = false;
  let sysLoaded = false;
  let sysError = '';
  const isDesktop = () => !!(printing.isDesktop && printing.isDesktop());
  const isAndroid = () => !!(window.snsDesktop && window.snsDesktop.platform === 'android');
  const deviceWord = () => (isAndroid() ? L('طابعات الجهاز', 'Device printers') : L('طابعات Windows', 'Windows printers'));
  // Android uses the universal printer manager (built-in adapters, USB, Bluetooth, network).
  const androidUI = isAndroid() ? initAndroidPrintersUI({ state, api, esc, toast, openModal, closeModal, can, printing }) : null;
  const savedLabelPrinter = () => {
    try { return String(JSON.parse(localStorage.getItem('label_cfg') || '{}').printer || '').trim(); } catch { return ''; }
  };
  const chevronSvg = `<svg class="chev-svg" viewBox="0 0 56 56" aria-hidden="true"><circle class="chev-ring" cx="28" cy="28" r="25"/><path class="chev-mark" d="M15 22 L28 35 L41 22"/></svg>`;
  function kindLabel(kind) {
    if (kind === '80') return ar() ? 'إيصال 80 مم' : '80mm receipt';
    if (kind === '58') return ar() ? 'إيصال 58 مم' : '58mm receipt';
    if (kind === 'a4') return ar() ? 'A4' : 'A4';
    if (kind === 'label') return ar() ? 'طابعة ملصقات' : 'Label printer';
    return ar() ? 'طابعة' : 'Printer';
  }
  function winListHtml() {
    const chosen = printing.getWindowsPrinter?.() || '';
    const labelName = savedLabelPrinter();
    if (sysLoading) return `<p class="muted">${isAndroid() ? L('جار البحث عن الطابعات المدمجة وطابعات النظام...', 'Scanning built-in and system printers...') : L('جار قراءة طابعات Windows...', 'Reading Windows printers...')}</p>`;
    if (sysError) return `<p class="err">${esc(sysError)}</p>`;
    if (!sysPrinters.length) return `<p class="muted">${isAndroid() ? L('لم يتم العثور على طابعة مدمجة. أضف طابعة شبكة (IP) أو استخدم خدمة طباعة النظام.', 'No built-in printer found. Add a network printer (IP) or use the system print service.') : L('لا توجد طابعات. ثبّت تعريف الطابعة في Windows ثم اضغط تحديث.', 'No printers found. Install the printer driver in Windows, then tap Refresh.')}</p>`;
    return sysPrinters.map((p) => {
      const selected = chosen ? chosen === p.name : false;
      const labelLike = p.kind === 'label' || (!!labelName && p.name === labelName);
      return `<div class="wpr-row${selected ? ' is-selected' : ''}">
        <div class="wpr-info">
          <b>${esc(p.displayName || p.name)}</b>
          <span class="wpr-kind">${esc(kindLabel(labelLike ? 'label' : p.kind))}</span>
          ${p.recommended ? `<span class="wpr-badge">${L('مقترحة', 'Recommended')}</span>` : ''}
          ${p.isDefault ? `<span class="wpr-badge soft">${L('افتراضية في Windows', 'Windows default')}</span>` : ''}
          ${p.description ? `<small class="muted">${esc(p.description)}</small>` : ''}
        </div>
        <span class="pill ${p.active ? '' : 'no'}">${p.active ? L('جاهزة', 'Ready') : L('غير متاحة', 'Inactive')}</span>
        <div class="row" style="gap:6px">
          <button class="btn sm ${selected ? '' : 'line'}" data-wp-pick="${esc(p.name)}">${selected ? L('مختارة', 'Selected') : L('استخدام', 'Use')}</button>
          <button class="btn sm line" data-wp-test="${esc(p.name)}">${L('طباعة اختبار', 'Test print')}</button>
        </div>
      </div>`;
    }).join('');
  }
  function quickHint(kind) {
    const rows = {
      device: isAndroid()
        ? (ar()
          ? ['تُكتشف الطابعة المدمجة تلقائياً (Sunmi وiMin وغيرها من خدمات الطباعة الداخلية).', 'اضغط تحديث واختر الطابعة المقترحة مرة واحدة.', 'اضغط طباعة اختبار للتأكد. يتم اختيار أفضل طابعة تلقائياً عند الطباعة.'].map((s) => s)
          : ['The built-in printer is detected automatically (Sunmi, iMin and other built-in print services).', 'Tap Refresh and pick the recommended printer once.', 'Tap Test print to confirm. The best printer is chosen automatically when printing.'])
        : ar()
          ? ['ثبّت تعريف طابعة USB أو Bluetooth في Windows أولاً.', 'اضغط تحديث واختر طابعة الإيصالات من قائمة طابعات Windows بالأعلى.', 'اضغط طباعة اختبار للتأكد. يتم اختيارها تلقائياً عند الطباعة.']
          : ['Install the Windows driver for the USB or Bluetooth printer first.', 'Tap Refresh and choose the receipt printer from the Windows printers list above.', 'Tap Test print to confirm. It is used automatically when printing.'],
      network: ar()
        ? ['اضغط إضافة طابعة بالأسفل.', 'اختر ESC/POS عبر الشبكة أو Epson ePOS أو Star WebPRNT.', 'أدخل عنوان IP للطابعة مثل 192.168.1.50 ثم احفظ.']
        : ['Tap Add printer below.', 'Choose network ESC/POS, Epson ePOS or Star WebPRNT.', 'Enter the printer IP address, for example 192.168.1.50, then save.'],
      airprint: ar()
        ? ['صل الجهاز بنفس شبكة الواي فاي للطابعة.', 'اضغط طباعة على أي إيصال.', 'اختر طابعة AirPrint في النافذة التي تفتح.']
        : ['Connect the device to the same Wi-Fi as the printer.', 'Tap Print on any receipt.', 'Pick the AirPrint printer in the window that opens.'],
      label: ar()
        ? ['ثبّت تعريف طابعة الملصقات في Windows لأي ماركة (Zebra، Bixolon، TSC، Godex، Xprinter، HPRT، أو طابعة ملصقات عامة).', 'في تفضيلات الطباعة اجعل حجم الورق نفس مقاس الملصق، والاتجاه عمودي، والمقياس 100%.', 'اجعل نوع الوسيط Gap أو Black mark، وطريقة الطباعة Direct Thermal للملصقات الحرارية.', 'شغّل معايرة الوسيط مرة واحدة حتى تقف الطابعة عند الفجوة.', 'افتح مصمم الملصقات واختر طابعتك من خانة طابعة الملصقات. إن لم تُكتشف تلقائياً فاخترها من «طابعات أخرى». اطبع ملصقاً تجريبياً واحداً: صنف واحد يجب أن يعطي ملصقاً واحداً فقط.']
        : ['Install the Windows driver for your label printer, any brand (Zebra, Bixolon, TSC, Godex, Xprinter, HPRT, or a generic label printer).', 'In Printing preferences set the paper (stock) size to your label size, orientation to Portrait, and scale to 100%.', 'Set Media type to Gap or Black mark, and Print method to Direct Thermal for thermal labels.', 'Run media calibration once so the printer stops at the label gap.', 'Open the Label designer and choose your printer in the Label printer box. If auto detection misses it, choose it from Other printers. Print 1 copy as a test: one item must give one label only.'],
    };
    return rows[kind] || [];
  }
  async function loadSystem() {
    if (!isDesktop()) { sysLoaded = true; return; }
    sysLoading = true; sysError = '';
    renderPrintersSection();
    try {
      const res = await printing.listSystemPrinters();
      sysPrinters = res.printers || [];
      if (!res.ok) sysError = res.error || L('تعذر قراءة قائمة الطابعات.', 'Could not read the printer list.');
      // Pick a receipt printer automatically the first time. A saved choice is
      // always kept, even when the user chose a label printer for receipts.
      if (res.ok) {
        const chosen = printing.getWindowsPrinter?.() || '';
        const pick = sysPrinters.find((p) => p.active && p.recommended && (p.kind === '80' || p.kind === '58'))
          || sysPrinters.find((p) => p.active && (p.kind === '80' || p.kind === '58'));
        if (!chosen && pick) printing.setWindowsPrinter(pick.name);
      }
    } catch (e) { sysError = e?.message || L('تعذر قراءة قائمة الطابعات.', 'Could not read the printer list.'); }
    sysLoading = false; sysLoaded = true;
    renderPrintersSection();
  }

  async function load() {
    try {
      const [p, j] = await Promise.all([api('GET', '/api/printers'), api('GET', '/api/print-jobs?limit=20')]);
      state.printers = p.printers || [];
      state.printJobs = j.jobs || [];
    } catch { /* keep the last list */ }
    return state.printers;
  }
  function branchName(id) {
    return (state.branches || []).find((b) => b.id === Number(id))?.name || `#${id || 1}`;
  }
  function transportLabel(p) {
    const t = TRANSPORTS.find((x) => x[0] === p.transport);
    return t ? (ar() ? t[2] : t[1]) : p.transport;
  }
  function statusPill(p) {
    if (!p.enabled) return `<span class="pill no">${L('معطلة', 'Disabled')}</span>`;
    if (p.last_status === 'online') return `<span class="pill">${L('متصل', 'Online')}</span>`;
    if (p.last_status === 'offline') return `<span class="pill no">${L('غير متصل', 'Offline')}</span>`;
    return `<span class="pill partial">${L('لم يُختبر', 'Not tested')}</span>`;
  }
  function jobsRows() {
    const jobs = state.printJobs || [];
    if (!jobs.length) return `<tr><td colspan="6" class="muted">${L('لا يوجد سجل طباعة بعد.', 'No print jobs yet.')}</td></tr>`;
    const typeLabel = { receipt: ['فاتورة', 'Receipt'], duplicate: ['نسخة', 'Duplicate'], refund: ['مرتجع', 'Refund'], register_report: ['تقرير صندوق', 'Register report'], kitchen_ticket: ['تذكرة مطبخ', 'Kitchen ticket'], label: ['ملصق', 'Label'], test: ['اختبار', 'Test'] };
    const st = { pending: ['بانتظار', 'Pending'], processing: ['قيد الإرسال', 'Processing'], completed: ['تمت', 'Completed'], failed: ['فشلت', 'Failed'] };
    return jobs.map((j) => `<tr>
      <td>${fmt(j.ts)}</td>
      <td>${esc(j.printer_name || '')}</td>
      <td>${esc(ar() ? (typeLabel[j.type]?.[0] || j.type) : (typeLabel[j.type]?.[1] || j.type))}</td>
      <td><span class="pill ${j.status === 'failed' ? 'no' : j.status === 'completed' ? '' : 'partial'}">${esc(ar() ? (st[j.status]?.[0] || j.status) : (st[j.status]?.[1] || j.status))}</span>${j.error ? `<div class="muted" style="font-size:11px;max-width:260px">${esc(j.error)}</div>` : ''}</td>
      <td>${esc(j.created_by || '')}</td>
      <td style="text-align:end">${j.status === 'failed' ? `<button class="btn line sm" data-job-retry="${j.id}">${L('إعادة', 'Retry')}</button>` : ''}</td>
    </tr>`).join('');
  }
  function sectionHtml() {
    if (androidUI) return androidUI.sectionHtml();
    if (!can('settings.manage')) return '';
    const list = state.printers || [];
    const desktop = isDesktop();
    const chosenWin = printing.getWindowsPrinter?.() || '';
    const chosenMissing = desktop && sysLoaded && sysPrinters.length > 0 && !!chosenWin && !sysPrinters.some((p) => p.name === chosenWin);
    const needsReceiptChoice = desktop && sysLoaded && sysPrinters.length > 0
      && !sysPrinters.some((p) => p.active && (p.kind === '80' || p.kind === '58'))
      && (!chosenWin || chosenMissing);
    const pv = (kind, label) => `<label><input type="checkbox" data-print-preview="${kind}" ${printing.getPreview?.(kind) ? 'checked' : ''}> ${label}</label>`;
    const winCard = desktop ? `<div class="card" id="win-printers-card">
      <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
        <div><h2 style="margin:0">${deviceWord()}</h2>
          <p class="muted" style="font-size:12.5px;margin:2px 0 0">${isAndroid() ? L('طابعات مدمجة وطابعات النظام تُكتشف تلقائياً. اختر طابعة الإيصالات مرة واحدة.', 'Built-in and system printers are detected automatically. Pick the receipt printer once.') : L('الطابعات المثبتة في لوحة تحكم Windows. اختر طابعة الإيصالات مرة واحدة.', 'Printers installed in Windows Control Panel. Pick the receipt printer once.')}</p></div>
        <button class="btn line sm" id="wp-refresh">${L('تحديث', 'Refresh')}</button>
      </div>
      <div class="wpr-list" id="wp-list">${sysLoaded || sysLoading ? winListHtml() : `<p class="muted">${isAndroid() ? L('جار البحث عن الطابعات المدمجة وطابعات النظام...', 'Scanning built-in and system printers...') : L('جار قراءة طابعات Windows...', 'Reading Windows printers...')}</p>`}</div>
      <p class="muted" style="font-size:12px;margin:6px 0 0">${L('الطابعة المختارة: ', 'Selected printer: ')}<b id="wp-chosen">${esc(chosenWin || (isAndroid() ? L('تلقائي', 'Automatic') : L('الطابعة الافتراضية في Windows', 'Windows default printer')))}</b></p>
      ${chosenMissing ? `<p class="muted" style="font-size:12px;margin:4px 0 0">${isAndroid() ? L('الطابعة المختارة غير موجودة الآن. اختر طابعة أخرى من القائمة.', 'The selected printer is not available now. Choose another printer from the list.') : L('الطابعة المختارة غير موجودة في قائمة Windows الآن. اختر طابعة أخرى من القائمة.', 'The selected printer is not in the Windows list now. Choose another printer from the list.')}</p>` : ''}
      ${needsReceiptChoice ? `<p class="muted" style="font-size:12px;margin:4px 0 0">${isAndroid() ? L('اختر طابعة من القائمة، أو ستتم الطباعة على أفضل طابعة مدمجة تلقائياً.', 'Choose a printer from the list, or printing uses the best built-in printer automatically.') : L('لم يتم اكتشاف طابعة إيصالات تلقائياً. اختر طابعتك من القائمة، أو ستمر الإيصالات إلى الطابعة الافتراضية في Windows.', 'No receipt printer was detected automatically. Choose your printer from the list, or receipts go to the Windows default printer.')}</p>` : ''}
    </div>` : '';
    const quickCard = `<div class="card print-quick" id="quick-setup">
      <h2>${L('توصيل طابعة', 'Connect a printer')}</h2>
      <div class="print-quick-grid">
        <button class="pq-opt" data-pq="device">${L('هذا الجهاز (USB / Bluetooth)', 'This device (USB / Bluetooth)')}</button>
        <button class="pq-opt" data-pq="network">${L('طابعة شبكة (IP)', 'Network printer (IP)')}</button>
        <button class="pq-opt" data-pq="airprint">${L('iPad / iPhone (AirPrint)', 'iPad / iPhone (AirPrint)')}</button>
        <button class="pq-opt" data-pq="label">${L('طابعة ملصقات (أي ماركة)', 'Label printer (any brand)')}</button>
      </div>
      <div class="chev-hint" id="pq-hint" hidden></div>
    </div>`;
    const rows = list.map((p) => `<tr>
      <td><b>${esc(p.name)}</b>${p.is_default ? ` <span class="pill">${L('افتراضي', 'Default')}</span>` : ''}${p.last_error ? `<div class="muted" style="font-size:11px">${esc(p.last_error)}</div>` : ''}</td>
      <td><div dir="ltr">${esc(p.transport === 'browser' ? 'Browser' : `${p.host}${p.port ? `:${p.port}` : ''}`)}</div><small class="muted">${esc(transportLabel(p))}</small></td>
      <td>${esc(branchName(p.branch_id))}${p.terminal ? `<br><small class="muted">${esc(p.terminal)}</small>` : ''}</td>
      <td dir="ltr">${esc(p.paper_width)}mm · ×${p.copies || 1}</td>
      <td>${statusPill(p)}<br><small class="muted">${p.last_ok_at ? `${L('آخر اختبار', 'Last OK')}: ${fmt(p.last_ok_at)}` : L('لم يُختبر', 'Never tested')}</small></td>
      <td class="inv-actions">
        ${p.transport !== 'browser' ? `<button class="btn line sm" data-printer-test="${p.id}">${L('اختبار الاتصال', 'Test')}</button>` : ''}
        <button class="btn line sm" data-printer-receipt="${p.id}">${L('طباعة اختبار', 'Test receipt')}</button>
        <button class="btn line sm" data-printer-edit="${p.id}">${L('تعديل', 'Edit')}</button>
        <button class="btn sm danger" data-printer-del="${p.id}">${L('حذف', 'Delete')}</button>
      </td>
    </tr>`).join('');
    return `${winCard}${quickCard}<div class="card">
      <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
        <div><h2 style="margin:0">${L('الطابعات', 'Printers')}</h2>
          <p class="muted" style="font-size:12px;margin:2px 0 0">${L('طابعات الحرارة عبر الشبكة (ESC/POS) للفواتير وتقارير الصندوق. تُحفظ إعدادات كل طابعة في المتجر.', 'Network thermal receipt printers (ESC/POS) for receipts and register reports. Each printer is saved in the store.')}</p></div>
        <div class="row">
          <button class="btn line sm" id="pr-agent-btn">${L('وكيل الطباعة', 'Print agent')}</button>
          <button class="btn brass sm" id="pr-add">${L('إضافة طابعة', 'Add printer')}</button>
        </div>
      </div>
      <div class="printer-agent" id="pr-agent-status">
        ${agentState.checked ? (agentState.ok
          ? `<span class="pill">${L('وكيل Windows متصل', 'Windows agent connected')}</span> <small class="muted">${esc(agentState.url || '')}</small>`
          : `<span class="pill no">${L('وكيل Windows غير متصل', 'Windows agent not detected')}</span> <small class="muted">${esc(agentState.error || '')}</small>`) : `<small class="muted">${L('جار التحقق من وكيل الطباعة...', 'Checking print agent...')}</small>`}
      </div>
      <div class="prod-table-wrap"><table class="list">
        <thead><tr><th>${L('الطابعة', 'Printer')}</th><th>${L('العنوان', 'Address')}</th><th>${L('الفرع', 'Branch')}</th><th>${L('الورق', 'Paper')}</th><th>${L('الحالة', 'Status')}</th><th></th></tr></thead>
        <tbody>${rows || `<tr><td colspan="6" class="muted">${L('لا توجد طابعات. أضف طابعة شبكة أو استخدم نافذة طباعة المتصفح.', 'No printers yet. Add a network printer or use the browser print dialog.')}</td></tr>`}</tbody>
      </table></div>
      <div class="printer-info muted">
        <b>${L('iPad / Safari:', 'iPad / Safari:')}</b>
        ${L('المتصفح لا يستطيع الاتصال بطابعة عبر TCP مباشرة. استخدم طابعة تدعم Epson ePOS-Print أو Star WebPRNT عبر الشبكة، أو وكيل طباعة محلي. AirPrint متاح كخيار إضافي عبر نافذة الطباعة فقط، ولا يدعم قص الورق أو درج النقود.', 'Safari cannot open raw TCP printer connections. Use a printer that supports Epson ePOS-Print or Star WebPRNT on the network, or a local print relay. AirPrint is an extra option through the system dialog only; it does not cut paper or open the cash drawer.')}
      </div>
    </div>
    <div class="card">
      <h2>${L('سجل الطباعة', 'Print history')}</h2>
      <div class="prod-table-wrap"><table class="list">
        <thead><tr><th>${L('الوقت', 'Time')}</th><th>${L('الطابعة', 'Printer')}</th><th>${L('النوع', 'Type')}</th><th>${L('الحالة', 'Status')}</th><th>${L('بواسطة', 'By')}</th><th></th></tr></thead>
        <tbody id="pr-jobs-body">${jobsRows()}</tbody>
      </table></div>
    </div>`;
  }

  function agentError(h) {
    const code = h?.code || '';
    const msg = String(h?.error || '');
    if (code === 'timeout') return L('وكيل الطباعة لم يجب. تأكد أن الوكيل يعمل على هذا الجهاز.', 'The print agent did not answer. Check that it is running on this PC.');
    if (code === 'bad_token') return L('رمز الوكيل غير صحيح. استخدم نفس الرمز الموجود في config.json.', 'The agent token is not correct. Use the same token as config.json.');
    if (code === 'origin') return L('هذا الموقع غير مسموح له بالاتصال بالوكيل.', 'This site is not allowed to reach the agent.');
    if (code === 'wrong_server') return L('هذا العنوان لا يستجيب كالتزامن من وكيل الطباعة. تأكد من العنوان مثل 127.0.0.1:17890.', 'This address did not answer as the SnS Print Agent. Check the address, for example 127.0.0.1:17890.');
    if (code === 'http') return `${L('الوكيل رد بخطأ', 'The agent answered')} ${h?.status || ''} ${msg}`.trim();
    // A browser network error (Failed to fetch) means the agent is off or the
    // browser blocked the local network request.
    return L('تعذر الوصول إلى وكيل الطباعة. تأكد أن الوكيل يعمل على هذا الجهاز (شغّل install-windows.ps1 مرة أخرى بعد التحديث). إذا طلب المتصفح السماح بالوصول إلى الشبكة المحلية اختر سماح ثم أعد المحاولة.',
      'Cannot reach the print agent. Check that it is running on this PC (run install-windows.ps1 again after the update). If the browser asks to allow local network access, choose Allow, then try again.');
  }

  async function refreshAgent(cfgOverride) {
    const h = await printing.agentHealth(cfgOverride);
    agentState = { checked: true, ok: h.ok, error: h.ok ? '' : agentError(h), url: h.url || printing.getAgentConfig?.().url };
    const el = document.getElementById('pr-agent-status');
    if (el) el.innerHTML = h.ok
      ? `<span class="pill">${L('وكيل Windows متصل', 'Windows agent connected')}</span> <small class="muted">${esc(h.url || '')} · v${esc(h.version || '')}</small>`
      : `<span class="pill no">${L('وكيل Windows غير متصل', 'Windows agent not detected')}</span> <small class="muted">${esc(agentState.error || '')}</small>`;
    return h;
  }

  function agentModal() {
    const cfg = printing.getAgentConfig ? printing.getAgentConfig() : { url: '', token: '' };
    if (printing.isDesktop && printing.isDesktop() && cfg.token) {
      openModal(`<h2>${L('وكيل الطباعة', 'SnS Print Agent')}</h2>
        <p class="muted" style="font-size:12.5px">${L('وكيل الطباعة يعمل تلقائياً داخل تطبيق SnS PoS. لا يحتاج إلى تثبيت منفصل أو رمز. أضف طابعة الشبكة فقط واستخدم اختبار الاتصال.', 'The print agent runs automatically inside SnS PoS. It needs no separate install and no token. Just add your network printer and use the connection test.')}</p>
        <p class="muted" style="font-size:12px">${esc(cfg.url)}</p>
        <div class="row" style="margin-top:12px">
          <button class="btn grow" id="ag-close">${L('إغلاق', 'Close')}</button>
        </div>`);
      document.getElementById('ag-close').addEventListener('click', closeModal);
      return;
    }
    openModal(`<h2>${L('وكيل الطباعة', 'SnS Print Agent')}</h2>
      <p class="muted" style="font-size:12.5px">${L('وكيل خفيف يعمل في الخلفية على جهاز Windows ويرسل أوامر ESC/POS إلى طابعات الشبكة. ثبّته من مجلد agent في المشروع ثم أدخل العنوان والرمز هنا.', 'A small background service for Windows that sends ESC/POS to network printers. Install it from the agent folder in the project, then enter its address and token here.')}</p>
      <label class="field"><span>${L('عنوان الوكيل المحلي', 'Local agent address')}</span><input id="ag-url" dir="ltr" value="${esc(cfg.url)}" placeholder="http://127.0.0.1:17890"></label>
      <label class="field"><span>${L('رمز الوكيل', 'Agent token')}</span><input id="ag-token" dir="ltr" type="password" autocomplete="off" value="${esc(cfg.token)}" placeholder="${L('نفس الرمز في config.json', 'Same token as config.json')}"></label>
      <p class="muted" style="font-size:12px">${L('لا يُرسل الرمز إلى الإنترنت؛ يُستخدم فقط للاتصال بالوكيل على هذا الجهاز.', 'The token is never sent to the internet; it is only used for the agent on this device.')}</p>
      <div class="err" id="ag-err" hidden></div>
      <div class="row" style="margin-top:12px">
        <button class="btn line grow" id="ag-test">${L('اختبار الاتصال', 'Test connection')}</button>
        <button class="btn grow" id="ag-save">${L('حفظ', 'Save')}</button>
        <button class="btn line" id="ag-cancel">${L('إلغاء', 'Cancel')}</button>
      </div>`);
    document.getElementById('ag-cancel').addEventListener('click', closeModal);
    document.getElementById('ag-save').addEventListener('click', async () => {
      printing.setAgentConfig({ url: document.getElementById('ag-url').value.trim(), token: document.getElementById('ag-token').value.trim() });
      const h = await refreshAgent();
      const e = document.getElementById('ag-err');
      if (h.ok) { toast(L('تم الحفظ والاتصال بالوكيل', 'Saved and connected to the agent')); closeModal(); }
      else { e.textContent = agentError(h); e.style.color = ''; e.hidden = false; }
    });
    document.getElementById('ag-test').addEventListener('click', async () => {
      // Test the address in the fields without saving it until the user taps Save.
      const h = await refreshAgent({ url: document.getElementById('ag-url').value.trim(), token: document.getElementById('ag-token').value.trim() });
      const e = document.getElementById('ag-err');
      e.textContent = h.ok ? L('الوكيل يعمل', 'Agent is running') : agentError(h);
      e.hidden = false; e.style.color = h.ok ? 'var(--ok)' : '';
    });
  }

  function printerForm(existing) {
    const p = existing || {
      name: '', transport: 'agent', host: '', port: 9100, manufacturer: 'Generic ESC/POS', model: '',
      branch_id: state.branchId || 1, terminal: '', paper_width: '80', copies: 1, autocut: true,
      encoding: 'cp1256', arabic: true, drawer: false, is_default: (state.printers || []).length === 0, enabled: true,
    };
    const branches = (state.branches && state.branches.length ? state.branches : [{ id: 1, name: 'Main' }]);
    openModal(`<h2>${existing ? L('تعديل طابعة', 'Edit printer') : L('إضافة طابعة', 'Add printer')}</h2>
      <div class="err" id="prf-err" hidden></div>
      <div class="settings-form-grid">
        <label class="field"><span class="req">${L('اسم الطابعة', 'Printer name')}</span><input id="prf-name" value="${esc(p.name)}" placeholder="${L('طابعة الكاشير', 'Cashier printer')}"></label>
        <label class="field"><span>${L('نوع الاتصال', 'Connection type')}</span><select id="prf-transport">${TRANSPORTS.map(([v, e, a]) => `<option value="${v}" ${p.transport === v ? 'selected' : ''}>${esc(ar() ? a : e)}</option>`).join('')}</select></label>
        <label class="field"><span>${L('الفرع', 'Branch')}</span><select id="prf-branch">${branches.map((b) => `<option value="${b.id}" ${Number(p.branch_id) === Number(b.id) ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
        <label class="field"><span>${L('الجهاز / الطرفية', 'Terminal')}</span><input id="prf-terminal" value="${esc(p.terminal || '')}" placeholder="${L('كاشير 1', 'Counter 1')}"></label>
        <label class="field" id="prf-host-wrap"><span class="req">${L('عنوان IP', 'IP address')}</span><input id="prf-host" dir="ltr" value="${esc(p.host || '')}" placeholder="192.168.1.50"></label>
        <label class="field" id="prf-port-wrap"><span>${L('المنفذ', 'Port')}</span><input id="prf-port" dir="ltr" type="number" min="1" max="65535" value="${Number(p.port) || 9100}"></label>
        <label class="field"><span>${L('الشركة المصنعة', 'Manufacturer')}</span><select id="prf-make">${MANUFACTURERS.map((m) => `<option value="${m}" ${p.manufacturer === m ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
        <label class="field"><span>${L('الطراز', 'Model')}</span><input id="prf-model" dir="ltr" value="${esc(p.model || '')}" placeholder="TM-T88VI"></label>
        <label class="field"><span>${L('عرض الورق', 'Paper width')}</span><select id="prf-paper">${['58', '80'].map((w) => `<option value="${w}" ${String(p.paper_width) === w ? 'selected' : ''}>${w} mm</option>`).join('')}</select></label>
        <label class="field"><span>${L('عدد النسخ', 'Copies')}</span><input id="prf-copies" type="number" min="1" max="5" value="${Number(p.copies) || 1}"></label>
        <label class="field"><span>${L('الترميز', 'Encoding')}</span><select id="prf-enc">${ENCODINGS.map(([v, l]) => `<option value="${v}" ${p.encoding === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      </div>
      <div class="row" style="gap:14px;flex-wrap:wrap;margin:8px 0">
        <label class="row"><input type="checkbox" id="prf-arabic" ${p.arabic !== 0 && p.arabic !== false ? 'checked' : ''}> <span>${L('دعم النص العربي', 'Arabic text support')}</span></label>
        <label class="row"><input type="checkbox" id="prf-cut" ${p.autocut !== 0 && p.autocut !== false ? 'checked' : ''}> <span>${L('قص الورق تلقائياً (إن دعمتها الطابعة)', 'Auto paper cut (if supported)')}</span></label>
        <label class="row"><input type="checkbox" id="prf-drawer" ${p.drawer ? 'checked' : ''}> <span>${L('فتح درج النقود عند الدفع النقدي', 'Open cash drawer on cash payment')}</span></label>
        <label class="row"><input type="checkbox" id="prf-default" ${p.is_default ? 'checked' : ''}> <span>${L('الطابعة الافتراضية للفواتير', 'Default receipt printer')}</span></label>
        <label class="row"><input type="checkbox" id="prf-enabled" ${p.enabled !== 0 && p.enabled !== false ? 'checked' : ''}> <span>${L('مفعلة', 'Enabled')}</span></label>
      </div>
      <p class="muted" style="font-size:12px">${L('القص ودرج النقود والترميز العربي تعتمد على طراز الطابعة وبرنامجها. لا يُعتبر الأمر ناجحاً إلا بعد تأكيد الطابعة.', 'Cutting, cash drawer and Arabic encoding depend on the printer model and firmware. A command is not reported as successful until the printer confirms it.')}</p>
      <div class="row" style="margin-top:10px">
        <button class="btn grow" id="prf-save">${L('حفظ', 'Save')}</button>
        <button class="btn line" id="prf-cancel">${L('إلغاء', 'Cancel')}</button>
      </div>`);
    const syncTransport = () => {
      const t = document.getElementById('prf-transport').value;
      const net = t !== 'browser';
      document.getElementById('prf-host-wrap').hidden = !net;
      document.getElementById('prf-port-wrap').hidden = !net;
      const port = document.getElementById('prf-port');
      if (!existing && net) port.value = t === 'agent' ? 9100 : 80;
      if (t === 'epson_epos' || t === 'star_webprnt') {
        document.getElementById('prf-arabic').checked = false;
      }
    };
    document.getElementById('prf-transport').addEventListener('change', syncTransport);
    syncTransport();
    document.getElementById('prf-cancel').addEventListener('click', closeModal);
    document.getElementById('prf-save').addEventListener('click', async () => {
      const err = document.getElementById('prf-err');
      err.hidden = true;
      const transport = document.getElementById('prf-transport').value;
      const host = document.getElementById('prf-host').value.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
      const port = Number(document.getElementById('prf-port').value);
      const name = document.getElementById('prf-name').value.trim();
      if (!name) { err.textContent = L('أدخل اسم الطابعة.', 'Enter a printer name.'); err.hidden = false; return; }
      if (transport !== 'browser') {
        if (!/^[A-Za-z0-9.\-:\[\]]+$/.test(host)) { err.textContent = L('أدخل عنوان IP أو اسم جهاز صحيح بدون http.', 'Enter a valid IP address or hostname without http.'); err.hidden = false; return; }
        if (!Number.isInteger(port) || port < 1 || port > 65535) { err.textContent = L('أدخل منفذاً صحيحاً بين 1 و 65535.', 'Enter a valid port between 1 and 65535.'); err.hidden = false; return; }
      }
      const body = {
        name, transport, host: transport === 'browser' ? '' : host, port: transport === 'browser' ? 0 : port,
        manufacturer: document.getElementById('prf-make').value, model: document.getElementById('prf-model').value.trim(),
        branch_id: Number(document.getElementById('prf-branch').value), terminal: document.getElementById('prf-terminal').value.trim(),
        paper_width: document.getElementById('prf-paper').value, copies: Number(document.getElementById('prf-copies').value) || 1,
        autocut: document.getElementById('prf-cut').checked, encoding: document.getElementById('prf-enc').value,
        arabic: document.getElementById('prf-arabic').checked, drawer: document.getElementById('prf-drawer').checked,
        is_default: document.getElementById('prf-default').checked, enabled: document.getElementById('prf-enabled').checked,
      };
      try {
        await printing.savePrinter(existing ? { ...body, id: existing.id } : body);
        await load();
        closeModal(); renderPrintersSection();
        toast(L('تم حفظ الطابعة', 'Printer saved'));
      } catch (e) { err.textContent = e.message; err.hidden = false; }
    });
  }

  async function testConnection(p) {
    if (p.transport === 'agent') {
      try {
        const res = await printing.agentProbe(p.host, Number(p.port) || 9100);
        await printing.reportStatus(p.id, !!res.ok, res.ok ? '' : (res.error || 'No connection'), 'test');
        toast(res.ok ? L('الطابعة متصلة', 'Printer is reachable') : (res.error || L('تعذر الاتصال بالطابعة', 'Printer is not reachable')), !res.ok);
      } catch (e) {
        await printing.reportStatus(p.id, false, e.message, 'test');
        toast(e.message, true);
      }
    } else {
      // ePOS / WebPRNT: the browser can only confirm an HTTP response. Safari may
      // block cross-origin reads; in that case the user must send a test receipt.
      const port = Number(p.port) || 80;
      const url = `http://${p.host}${port !== 80 ? `:${port}` : ''}/`;
      try {
        const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 5000);
        let res;
        try { res = await fetch(url, { mode: 'cors', signal: ctrl.signal }); } finally { clearTimeout(timer); }
        const ok = res.ok;
        await printing.reportStatus(p.id, ok, ok ? '' : `HTTP ${res.status}`, 'test');
        toast(ok ? L('الطابعة تستجيب على الشبكة. أرسل إيصال اختبار للتأكيد.', 'Printer answers on the network. Send a test receipt to confirm.') : L('لا يمكن تأكيد رد الطابعة من المتصفح. أرسل إيصال اختبار.', 'The browser cannot confirm the device reply. Send a test receipt.'), !ok);
      } catch {
        await printing.reportStatus(p.id, false, 'Connection test failed or blocked by CORS', 'test');
        toast(L('تعذر اختبار الاتصال من المتصفح. تأكد من العنوان أو أرسل إيصال اختبار.', 'Could not test from the browser. Check the address or send a test receipt.'), true);
      }
    }
    await load();
    renderPrintersSection();
  }

  function renderPrintersSection() {
    const host = document.getElementById('settings-printers-body');
    if (host) { host.innerHTML = sectionHtml(); wire(); }
  }

  function wire() {
    if (androidUI) { androidUI.wire(); return; }
    document.getElementById('wp-refresh')?.addEventListener('click', () => loadSystem());
    document.querySelectorAll('[data-wp-pick]').forEach((b) => b.addEventListener('click', () => {
      printing.setWindowsPrinter(b.dataset.wpPick);
      renderPrintersSection();
      toast(L('تم اختيار طابعة الإيصالات', 'Receipt printer selected'));
    }));
    document.querySelectorAll('[data-wp-test]').forEach((b) => b.addEventListener('click', async () => {
      const name = b.dataset.wpTest;
      const info = sysPrinters.find((x) => x.name === name);
      const w = info?.kind === '58' ? 58 : 80;
      // Print on the printable width of the roll, not the full paper width, so
      // the right side of the test page is not cut off.
      const pw = w === 58 ? 48 : 72;
      const h = Math.round(pw * 1.6);
      const pl = state.settings?.receipt?.lang;
      const pAr = (pl === 'ar' || pl === 'en' ? pl : state.lang) === 'ar';
      const PT = (a, e) => (pAr ? a : e);
      const seller = state.settings?.seller || {};
      const storeName = seller.name || seller.name_ar || state.settings?.store?.name || '';
      const html = `<!doctype html><html dir="${pAr ? 'rtl' : 'ltr'}" lang="${pAr ? 'ar' : 'en'}"><head><meta charset="utf-8"><style>*{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff}@page{size:${pw}mm ${h}mm;margin:0}body{font-family:system-ui,'Segoe UI',Tahoma,sans-serif;width:${pw}mm;padding:4mm 3mm;box-sizing:border-box;font-size:13px;line-height:1.5;color:#000;text-align:center}h1{font-size:19px;margin:0 0 2px}.muted{font-size:11.5px}.line{border-top:1px dashed #000;margin:4mm 0}.row{display:flex;justify-content:space-between;font-size:12.5px}</style></head><body><h1>${esc(storeName)}</h1><div class="muted">${PT('اختبار طابعة الإيصالات', 'Receipt printer test')}</div><div class="line"></div><div>${PT('إذا قرأت هذا النص بوضوح كامل، الطابعة جاهزة.', 'If you can read this text clearly, the printer is ready.')}</div><div class="line"></div><div class="row"><span>${PT('عرض الورق', 'Paper width')}</span><b>${w} mm</b></div><div class="row"><span>${PT('حجم الخط', 'Text size')}</span><b>13 px</b></div><div class="line"></div><div class="muted">${PT('صفحة اختبار فقط. إيصال البيع يظهر من زر الطباعة في الفاتورة.', 'Test page only. A sale receipt prints from the Print button on the invoice.')}</div></body></html>`;
      const send = async () => {
        const res = await printing.printWithWindowsPrinter(html, { deviceName: name, widthMm: pw, heightMm: h, jobKind: 'receipt' });
        const errText = res?.error || L('تعذرت الطباعة', 'The print did not start');
        toast(res?.ok ? L('تم إرسال صفحة الاختبار', 'Test page sent') : errText, !res?.ok);
      };
      if (printing.getPreview?.('receipt')) {
        showPrintPreview({ title: L('معاينة صفحة الاختبار', 'Test page preview'), html, lang: state.lang, onPrint: () => { send().catch((e) => toast(e?.message || L('تعذرت الطباعة', 'The print did not start'), true)); } });
      } else await send();
    }));
    document.querySelectorAll('[data-print-preview]').forEach((el) => {
      if (el.dataset.ppBound) return;
      el.dataset.ppBound = '1';
      el.addEventListener('change', () => {
        printing.setPreview?.(el.dataset.printPreview, el.checked);
        document.querySelectorAll(`[data-print-preview="${el.dataset.printPreview}"]`).forEach((x) => { x.checked = el.checked; });
        toast(el.checked ? L('ستظهر المعاينة قبل الطباعة', 'The preview will show before printing') : L('سيتم الطباعة مباشرة', 'It will print directly'));
      });
    });
    document.querySelectorAll('[data-pq]').forEach((b) => b.addEventListener('click', () => {
      const box = document.getElementById('pq-hint');
      if (!box) return;
      const steps = quickHint(b.dataset.pq);
      box.innerHTML = `${chevronSvg}<div class="chev-text"><b>${L('الخطوات', 'Steps')}</b><ol>${steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></div>`;
      box.hidden = false;
      box.classList.remove('show');
      void box.offsetWidth;
      box.classList.add('show');
      if (b.dataset.pq === 'network') printerForm(null);
    }));
    document.getElementById('pr-add')?.addEventListener('click', () => printerForm(null));
    document.getElementById('pr-agent-btn')?.addEventListener('click', agentModal);
    document.querySelectorAll('[data-printer-edit]').forEach((b) => b.addEventListener('click', () => {
      const p = (state.printers || []).find((x) => x.id === Number(b.dataset.printerEdit));
      if (p) printerForm(p);
    }));
    document.querySelectorAll('[data-printer-del]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm(L('حذف هذه الطابعة؟', 'Delete this printer?'))) return;
      try { await printing.deletePrinter(Number(b.dataset.printerDel)); await load(); renderPrintersSection(); }
      catch (e) { toast(e.message, true); }
    }));
    document.querySelectorAll('[data-printer-test]').forEach((b) => b.addEventListener('click', async () => {
      const p = (state.printers || []).find((x) => x.id === Number(b.dataset.printerTest));
      if (p) await testConnection(p);
    }));
    document.querySelectorAll('[data-printer-receipt]').forEach((b) => b.addEventListener('click', async () => {
      const p = (state.printers || []).find((x) => x.id === Number(b.dataset.printerReceipt));
      if (!p) return;
      if (p.transport === 'browser') { toast(L('طابعة المتصفح تستخدم نافذة الطباعة العادية.', 'Browser printers use the normal print dialog.')); return; }
      const res = await printing.testReceipt(p);
      if (res?.cancelled) return;
      if (res.ok) toast(L('تمت طباعة إيصال الاختبار', 'Test receipt printed'));
      await load(); renderPrintersSection();
    }));
    document.querySelectorAll('[data-job-retry]').forEach((b) => b.addEventListener('click', async () => {
      const job = (state.printJobs || []).find((j) => j.id === Number(b.dataset.jobRetry));
      if (!job) return;
      await printing.retryJob(job);
      await load(); renderPrintersSection();
    }));
  }

  async function initSection() {
    if (androidUI) { await load(); await androidUI.initSection(); return; }
    await load();
    renderPrintersSection();
    loadSystem();
    refreshAgent();
  }

  return { load, sectionHtml, wire, initSection, refreshAgent, renderPrintersSection, agentState: () => agentState };
}
