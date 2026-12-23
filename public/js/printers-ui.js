// Settings > Devices > Printers interface.

const TRANSPORTS = [
  ['browser', 'This device / system print (easiest)', 'هذا الجهاز / طباعة النظام (الأسهل)'],
  ['usb', 'USB cable (Android tablet or computer)', 'كابل USB (تابلت أندرويد أو كمبيوتر)'],
  ['bluetooth', 'Bluetooth (Android tablet or computer)', 'بلوتوث (تابلت أندرويد أو كمبيوتر)'],
  ['agent', 'Network printer (Wi-Fi / Ethernet)', 'طابعة الشبكة (واي فاي / إيثرنت)'],
  ['epson_epos', 'Epson network printer (iPad)', 'طابعة Epson بالشبكة (iPad)'],
  ['star_webprnt', 'Star network printer (iPad)', 'طابعة Star بالشبكة (iPad)'],
];
const HELPER_URL = '/downloads/SnS-Print-Helper-Setup.exe';
const MANUFACTURERS = ['Epson', 'Star', 'Xprinter', 'Bixolon', 'Rongta', 'Sunmi', 'Gprinter', 'Generic ESC/POS'];
const ENCODINGS = [['cp1256', 'Windows-1256 (Arabic)'], ['cp1252', 'Windows-1252 (Latin)'], ['utf8', 'UTF-8']];

export function initPrintersUI({ state, api, esc, toast, openModal, closeModal, can, printing }) {
  const ar = () => state.lang === 'ar';
  const L = (a, e) => (ar() ? a : e);
  const fmt = (ts) => (ts ? new Date(ts).toLocaleString(ar() ? 'ar-SA' : 'en-GB') : '-');
  let agentState = { checked: false, ok: false, error: '' };
  let sysPrinters = [];
  let sysLoading = false;
  let sysLoaded = false;
  let sysError = '';
  const isDesktop = () => !!(printing.isDesktop && printing.isDesktop());
  const chevronSvg = `<svg class="chev-svg" viewBox="0 0 56 56" aria-hidden="true"><circle class="chev-ring" cx="28" cy="28" r="25"/><path class="chev-mark" d="M15 22 L28 35 L41 22"/></svg>`;
  function kindLabel(kind) {
    if (kind === '80') return ar() ? 'إيصال 80 مم' : '80mm receipt';
    if (kind === '58') return ar() ? 'إيصال 58 مم' : '58mm receipt';
    if (kind === 'a4') return ar() ? 'A4' : 'A4';
    return ar() ? 'طابعة' : 'Printer';
  }
  function winListHtml() {
    const chosen = printing.getWindowsPrinter?.() || '';
    if (sysLoading) return `<p class="muted">${L('جار قراءة طابعات Windows...', 'Reading Windows printers...')}</p>`;
    if (sysError) return `<p class="err">${esc(sysError)}</p>`;
    if (!sysPrinters.length) return `<p class="muted">${L('لا توجد طابعات. ثبّت تعريف الطابعة في Windows ثم اضغط تحديث.', 'No printers found. Install the printer driver in Windows, then tap Refresh.')}</p>`;
    return sysPrinters.map((p) => {
      const selected = chosen ? chosen === p.name : false;
      return `<div class="wpr-row${selected ? ' is-selected' : ''}">
        <div class="wpr-info">
          <b>${esc(p.displayName || p.name)}</b>
          <span class="wpr-kind">${esc(kindLabel(p.kind))}</span>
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
      device: ar()
        ? ['اضغط طباعة على أي إيصال.', 'اختر الطابعة في النافذة التي تفتح.', 'اجعلها الطابعة الافتراضية في إعدادات الجهاز حتى لا تختارها كل مرة.']
        : ['Tap Print on any receipt.', 'Pick your printer in the window that opens.', 'Set it as the default printer in device settings to skip the picker.'],
      network: ar()
        ? ['اضغط إضافة طابعة بالأسفل.', 'اختر Windows agent أو Epson ePOS أو Star WebPRNT.', 'أدخل عنوان IP للطابعة مثل 192.168.1.50 ثم احفظ.']
        : ['Tap Add printer below.', 'Choose Windows agent, Epson ePOS or Star WebPRNT.', 'Enter the printer IP address, for example 192.168.1.50, then save.'],
      airprint: ar()
        ? ['صل الجهاز بنفس شبكة الواي فاي للطابعة.', 'اضغط طباعة على أي إيصال.', 'اختر طابعة AirPrint في النافذة التي تفتح.']
        : ['Connect the device to the same Wi-Fi as the printer.', 'Tap Print on any receipt.', 'Pick the AirPrint printer in the window that opens.'],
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
    if (p.last_status === 'online') return `<span class="pill">${L('متصل', 'Connected')}</span>`;
    if (p.last_status === 'offline') return `<span class="pill no">${L('غير متصل', 'Disconnected')}</span>`;
    return `<span class="pill partial">${L('لم يُختبر بعد', 'Not tested yet')}</span>`;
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
    if (!can('settings.manage')) return '';
    const list = state.printers || [];
    const desktop = isDesktop();
    const mode = printing.getPrintMode?.() || 'auto';
    const winCard = desktop ? `<div class="card" id="win-printers-card">
      <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
        <div><h2 style="margin:0">${L('طابعات Windows', 'Windows printers')}</h2>
          <p class="muted" style="font-size:12.5px;margin:2px 0 0">${L('الطابعات المثبتة في لوحة تحكم Windows. اختر طابعة الإيصالات مرة واحدة.', 'Printers installed in Windows Control Panel. Pick the receipt printer once.')}</p></div>
        <button class="btn line sm" id="wp-refresh">${L('تحديث', 'Refresh')}</button>
      </div>
      <div class="wpr-list" id="wp-list">${sysLoaded || sysLoading ? winListHtml() : `<p class="muted">${L('جار قراءة طابعات Windows...', 'Reading Windows printers...')}</p>`}</div>
      <div class="print-mode-row" role="radiogroup" aria-label="${L('وقت المعاينة', 'Print preview timing')}">
        <span>${L('الطباعة', 'Printing')}</span>
        <label><input type="radio" name="print-mode" value="auto" ${mode === 'auto' ? 'checked' : ''}> ${L('في الخلفية مباشرة', 'Print in background')}</label>
        <label><input type="radio" name="print-mode" value="preview" ${mode === 'preview' ? 'checked' : ''}> ${L('اعرض المعاينة أولاً', 'Show preview first')}</label>
      </div>
      <p class="muted" style="font-size:12px;margin:6px 0 0">${L('الطابعة المختارة: ', 'Selected printer: ')}<b id="wp-chosen">${esc(printing.getWindowsPrinter?.() || L('الطابعة الافتراضية في Windows', 'Windows default printer'))}</b></p>
    </div>` : '';
    const quickCard = `<div class="card print-quick" id="quick-setup">
      <h2>${L('توصيل طابعة', 'Connect a printer')}</h2>
      <div class="print-quick-grid">
        <button class="pq-opt" data-pq="device">${L('هذا الجهاز (USB / Bluetooth)', 'This device (USB / Bluetooth)')}</button>
        <button class="pq-opt" data-pq="network">${L('طابعة شبكة (IP)', 'Network printer (IP)')}</button>
        <button class="pq-opt" data-pq="airprint">${L('iPad / iPhone (AirPrint)', 'iPad / iPhone (AirPrint)')}</button>
      </div>
      <div class="chev-hint" id="pq-hint" hidden></div>
    </div>`;
    const rows = list.map((p) => `<tr>
      <td><b>${esc(p.name)}</b>${p.is_default ? ` <span class="pill">${L('افتراضي', 'Default')}</span>` : ''}${p.last_error ? `<div class="muted" style="font-size:11px">${esc(p.last_error)}</div>` : ''}</td>
      <td><div dir="ltr">${esc(p.transport === 'browser' ? L('هذا الجهاز', 'This device') : p.transport === 'usb' ? 'USB' : p.transport === 'bluetooth' ? 'Bluetooth' : `${p.host}${p.port ? `:${p.port}` : ''}`)}</div><small class="muted">${esc(transportLabel(p))}</small></td>
      <td>${esc(branchName(p.branch_id))}${p.terminal ? `<br><small class="muted">${esc(p.terminal)}</small>` : ''}</td>
      <td dir="ltr">${esc(p.paper_width)}mm · ×${p.copies || 1}</td>
      <td>${statusPill(p)}<br><small class="muted">${p.last_ok_at ? `${L('آخر اختبار', 'Last OK')}: ${fmt(p.last_ok_at)}` : L('لم يُختبر', 'Never tested')}</small></td>
      <td class="inv-actions">
        ${p.transport !== 'browser' ? `        ${['agent', 'usb', 'bluetooth', 'epson_epos', 'star_webprnt'].includes(p.transport) ? `<button class="btn line sm" data-printer-test="${p.id}">${L('اختبار الاتصال', 'Test')}</button>` : ''}` : ''}
        <button class="btn line sm" data-printer-receipt="${p.id}">${L('طباعة اختبار', 'Test receipt')}</button>
        <button class="btn line sm" data-printer-edit="${p.id}">${L('تعديل', 'Edit')}</button>
        <button class="btn sm danger" data-printer-del="${p.id}">${L('حذف', 'Delete')}</button>
      </td>
    </tr>`).join('');
    return `${winCard}${quickCard}<div class="card">
      <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
        <div><h2 style="margin:0">${L('الطابعات', 'Printers')}</h2>
          <p class="muted" style="font-size:12px;margin:2px 0 0">${L('أضف طابعة الفواتير بثلاث خطوات. اختر طريقة الاتصال، ثم اختر الطابعة، ثم اطبع صفحة اختبار.', 'Add your receipt printer in three steps: choose the connection, pick the printer, print a test page.')}</p></div>
        <div class="row">
          <button class="btn line sm" id="pr-agent-btn">${L('ربط طابعة الشبكة', 'Connect network printer')}</button>
          <button class="btn brass sm" id="pr-add">${L('إضافة طابعة', 'Add printer')}</button>
        </div>
      </div>
      <div class="printer-agent" id="pr-agent-status">
        ${agentState.checked ? (agentState.ok
          ? `<span class="pill">${L('مساعد الطباعة متصل', 'Print helper connected')}</span> <small class="muted">${esc(agentState.url || '')}</small>`
          : `<span class="pill no">${L('مساعد الطباعة غير متصل', 'Print helper not running')}</span> <small class="muted">${L('اضغط «ربط طابعة الشبكة» للتنزيل والتشغيل.', 'Press “Connect network printer” to download and start it.')}</small>`) : `<small class="muted">${L('جار التحقق من مساعد الطباعة...', 'Checking print helper...')}</small>`}
      </div>
      <div class="prod-table-wrap"><table class="list">
        <thead><tr><th>${L('الطابعة', 'Printer')}</th><th>${L('الاتصال', 'Connection')}</th><th>${L('الفرع', 'Branch')}</th><th>${L('الورق', 'Paper')}</th><th>${L('الحالة', 'Status')}</th><th></th></tr></thead>
        <tbody>${rows || `<tr><td colspan="6" class="muted">${L('لا توجد طابعات بعد. اضغط «إضافة طابعة» للبدء.', 'No printers yet. Press “Add printer” to start.')}</td></tr>`}</tbody>
      </table></div>
      <div class="printer-info muted">
        <b>${L('أي جهاز يناسبك:', 'Any device works:')}</b>
        ${L('Android وiPhone وiPad وWindows: اختر «هذا الجهاز / طباعة النظام» للطباعة العادية. Android مع Chrome: يمكنك أيضاً استخدام USB أو بلوتوث. كمبيوتر Windows مع طابعة شبكة: استخدم «ربط طابعة الشبكة».', 'Android, iPhone, iPad and Windows: choose “This device / system print” for normal printing. Android with Chrome: you can also use USB or Bluetooth. Windows with a network printer: use “Connect network printer”.')}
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

  async function refreshAgent() {
    const h = await printing.agentHealth();
    agentState = { checked: true, ok: h.ok, error: h.error || '', url: h.url || printing.getAgentConfig?.().url };
    const el = document.getElementById('pr-agent-status');
    if (el) el.innerHTML = h.ok
      ? `<span class="pill">${L('مساعد الطباعة متصل', 'Print helper connected')}</span> <small class="muted">${esc(h.url || '')} · v${esc(h.version || '')}</small>`
      : `<span class="pill no">${L('مساعد الطباعة غير متصل', 'Print helper not running')}</span> <small class="muted">${L('اضغط «ربط طابعة الشبكة» للتنزيل والتشغيل.', 'Press “Connect network printer” to download and start it.')}</small>`;
    return h;
  }

  function agentModal() {
    const cfg = printing.getAgentConfig ? printing.getAgentConfig() : { url: '', token: '' };
    openModal(`<h2>${L('ربط طابعة الشبكة', 'Connect a network printer')}</h2>
      <p style="font-size:13px">${L('طابعات الشبكة (واي فاي أو كابل الشبكة) تحتاج مساعداً صغيراً على كمبيوتر Windows. نزّله مرة واحدة، وشغّله، وسيتصل SnS Pos به تلقائياً.', 'Wi-Fi and Ethernet receipt printers need a small helper on a Windows computer. Download it once, run it, and SnS Pos connects to it by itself.')}</p>
      <ol style="font-size:13px;line-height:1.9;padding-inline-start:20px;margin:8px 0">
        <li>${L('اضغط «تنزيل المساعد».', 'Press “Download helper”.')}</li>
        <li>${L('افتح الملف الذي نزل. سيظهر دليل قصير؛ اضغط «التالي» ثم «تثبيت». لا تحتاج أي برامج أخرى.', 'Open the downloaded file. A short guide appears; press Next, then Install. You do not need any other software.')}</li>
        <li>${L('ارجع هنا واضغط «اتصال».', 'Come back here and press “Connect”.')}</li>
      </ol>
      <p class="muted" style="font-size:12px">${L('لإزالة المساعد لاحقاً: افتح إعدادات Windows > التطبيقات > SnS Pos Printer Helper.', 'To remove the helper later, open Windows Settings > Apps > SnS Pos Printer Helper.')}</p>
      <div class="printer-agent" id="ag-status">${agentState.ok ? `<span class="pill">${L('مساعد الطباعة متصل وجاهز', 'Print helper is connected and ready')}</span>` : `<span class="pill no">${L('مساعد الطباعة غير متصل', 'Print helper not running')}</span>`}</div>
      <div class="row" style="margin-top:10px;flex-wrap:wrap">
        <a class="btn brass grow" href="${HELPER_URL}" download>${L('تنزيل المساعد', 'Download helper')}</a>
        <button class="btn grow" id="ag-connect">${L('اتصال', 'Connect')}</button>
      </div>
      <div class="err" id="ag-err" hidden></div>
      <details style="margin-top:12px"><summary class="muted" style="font-size:12px;cursor:pointer">${L('إعدادات متقدمة', 'Advanced settings')}</summary>
        <label class="field"><span>${L('عنوان المساعد', 'Helper address')}</span><input id="ag-url" dir="ltr" value="${esc(cfg.url)}" placeholder="http://127.0.0.1:17890"></label>
        <p class="muted" style="font-size:12px">${L('لا تحتاج لتغيير هذا إلا إذا طلب منك الدعم الفني.', 'You only need to change this if support asks you to.')}</p>
      </details>
      <div class="row" style="margin-top:12px">
        <button class="btn line grow" id="ag-cancel">${L('إغلاق', 'Close')}</button>
      </div>`);
    document.getElementById('ag-cancel').addEventListener('click', closeModal);
    document.getElementById('ag-connect').addEventListener('click', async () => {
      const err = document.getElementById('ag-err');
      err.hidden = true;
      printing.setAgentConfig({ url: document.getElementById('ag-url').value.trim(), token: cfg.token });
      const h = await printing.autoPairAgent();
      agentState = { checked: true, ok: !!h.ok, error: h.error || '', url: h.url || cfg.url };
      await refreshAgent();
      const box = document.getElementById('ag-status');
      if (box) box.innerHTML = h.ok ? `<span class="pill">${L('مساعد الطباعة متصل وجاهز', 'Print helper is connected and ready')}</span>` : `<span class="pill no">${L('مساعد الطباعة غير متصل', 'Print helper not running')}</span>`;
      if (!h.ok) { err.textContent = L('لم نجد المساعد. نزّله وشغّله أولاً، ثم اضغط «اتصال» مرة أخرى.', 'We could not find the helper. Download and run it first, then press “Connect” again.'); err.hidden = false; }
      else toast(L('تم الاتصال بمساعد الطباعة', 'Print helper connected'));
    });
  }

  function printerForm(existing) {
    const p = existing || {
      name: '', transport: 'browser', host: '', port: 9100, manufacturer: 'Generic ESC/POS', model: '',
      branch_id: state.branchId || 1, terminal: '', paper_width: '80', copies: 1, autocut: true,
      encoding: 'cp1256', arabic: true, drawer: false, is_default: (state.printers || []).length === 0, enabled: true,
    };
    const branches = (state.branches && state.branches.length ? state.branches : [{ id: 1, name: 'Main' }]);
    const isLocal = ['usb', 'bluetooth'].includes(p.transport);
    const hint = (t) => ({
      browser: L('يستخدم شاشة الطباعة العادية في الجهاز. تعمل على أندرويد وiPhone وiPad وWindows بدون إعداد.', 'Uses the normal print screen on this device. Works on Android, iPhone, iPad and Windows with no setup.'),
      usb: L('وصّل كابل الطابعة وشغّلها، ثم اضغط «ابحث عن طابعة USB». يعمل في Chrome أو Edge على أندرويد أو كمبيوتر.', 'Plug in the printer cable and turn the printer on, then press “Find USB printer”. Works in Chrome or Edge on Android or a computer.'),
      bluetooth: L('شغّل الطابعة وقرّبها من الجهاز، ثم اضغط «ابحث عن طابعة بلوتوث». يعمل في Chrome على أندرويد أو كمبيوتر.', 'Turn the printer on and keep it near, then press “Find Bluetooth printer”. Works in Chrome on Android or a computer.'),
      agent: L('للطابعة الموصولة بالواي فاي أو كابل الشبكة. ثبّت مساعد الطباعة مرة واحدة على كمبيوتر Windows، ثم أدخل عنوان الطابعة.', 'For a printer on Wi-Fi or Ethernet. Install the print helper once on a Windows computer, then enter the printer address.'),
      epson_epos: L('لطابعة Epson متصلة بالشبكة وتعمل من iPad أو Safari.', 'For an Epson network printer used from iPad or Safari.'),
      star_webprnt: L('لطابعة Star متصلة بالشبكة وتعمل من iPad أو Safari.', 'For a Star network printer used from iPad or Safari.'),
    }[p.transport] || '');
    openModal(`<h2>${existing ? L('تعديل طابعة', 'Edit printer') : L('إضافة طابعة', 'Add printer')}</h2>
      <div class="err" id="prf-err" hidden></div>
      <div class="settings-form-grid">
        <label class="field"><span class="req">${L('اسم الطابعة', 'Printer name')}</span><input id="prf-name" value="${esc(p.name)}" placeholder="${L('طابعة الكاشير', 'Cashier printer')}"></label>
        <label class="field"><span>${L('كيف تتصل الطابعة؟', 'How is the printer connected?')}</span><select id="prf-transport">${TRANSPORTS.map(([v, e, a]) => `<option value="${v}" ${p.transport === v ? 'selected' : ''}>${esc(ar() ? a : e)}</option>`).join('')}</select></label>
        <div class="field" style="grid-column:1/-1" id="prf-find-wrap">
          <button class="btn line" id="prf-find" type="button">${L('ابحث عن الطابعة', 'Find printer')}</button>
          <div class="muted" id="prf-device" style="font-size:12px;margin-top:4px"></div>
          <input type="hidden" id="prf-device-host" value="${isLocal ? esc(p.host || '') : ''}">
        </div>
        <label class="field" id="prf-host-wrap"><span class="req">${L('عنوان الطابعة في الشبكة', 'Printer network address')}</span><input id="prf-host" dir="ltr" value="${esc(p.host || '')}" placeholder="192.168.1.50"></label>
        <label class="field" id="prf-port-wrap"><span>${L('المنفذ', 'Port')}</span><input id="prf-port" dir="ltr" type="number" min="1" max="65535" value="${Number(p.port) || 9100}"></label>
        <label class="field"><span>${L('الفرع', 'Branch')}</span><select id="prf-branch">${branches.map((b) => `<option value="${b.id}" ${Number(p.branch_id) === Number(b.id) ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
        <label class="field"><span>${L('الاستخدام', 'Purpose')}</span><select id="prf-terminal">${['', 'Sales receipts', 'Kitchen', 'Bar', 'Labels', 'Other'].map((v) => `<option value="${v}" ${(p.terminal || '') === v ? 'selected' : ''}>${v ? esc(v) : L('فواتير البيع', 'Sales receipts')}</option>`).join('')}</select></label>
        <label class="field"><span>${L('عرض الورق', 'Paper width')}</span><select id="prf-paper">${['58', '80'].map((w) => `<option value="${w}" ${String(p.paper_width) === w ? 'selected' : ''}>${w} mm</option>`).join('')}</select></label>
      </div>
      <p class="muted" style="font-size:12.5px;margin:6px 0" id="prf-hint">${esc(hint)}</p>
      <label class="row"><input type="checkbox" id="prf-default" ${p.is_default ? 'checked' : ''}> <span>${L('استخدمها لطباعة الفواتير تلقائياً', 'Use this printer for receipts automatically')}</span></label>
      <details style="margin-top:10px"><summary class="muted" style="font-size:12.5px;cursor:pointer">${L('إعدادات متقدمة', 'Advanced settings')}</summary>
        <div class="settings-form-grid" style="margin-top:8px">
          <label class="field"><span>${L('الشركة المصنعة', 'Manufacturer')}</span><select id="prf-make">${MANUFACTURERS.map((m) => `<option value="${m}" ${p.manufacturer === m ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
          <label class="field"><span>${L('الطراز', 'Model')}</span><input id="prf-model" dir="ltr" value="${esc(p.model || '')}" placeholder="TM-T88VI"></label>
          <label class="field"><span>${L('عدد النسخ', 'Copies')}</span><input id="prf-copies" type="number" min="1" max="5" value="${Number(p.copies) || 1}"></label>
          <label class="field" id="prf-enc-wrap"><span>${L('لغة الطباعة', 'Print language')}</span><select id="prf-enc">${ENCODINGS.map(([v, l]) => `<option value="${v}" ${p.encoding === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        </div>
        <div class="row" style="gap:14px;flex-wrap:wrap;margin:8px 0">
          <label class="row" id="prf-arabic-wrap"><input type="checkbox" id="prf-arabic" ${p.arabic !== 0 && p.arabic !== false ? 'checked' : ''}> <span>${L('طباعة النص العربي', 'Print Arabic text')}</span></label>
          <label class="row"><input type="checkbox" id="prf-cut" ${p.autocut !== 0 && p.autocut !== false ? 'checked' : ''}> <span>${L('قص الورق بعد الفاتورة', 'Cut paper after the receipt')}</span></label>
          <label class="row"><input type="checkbox" id="prf-drawer" ${p.drawer ? 'checked' : ''}> <span>${L('فتح درج النقود عند الدفع النقدي', 'Open cash drawer on cash payment')}</span></label>
          <label class="row"><input type="checkbox" id="prf-enabled" ${p.enabled !== 0 && p.enabled !== false ? 'checked' : ''}> <span>${L('الطابعة مفعلة', 'Printer is active')}</span></label>
        </div>
      </details>
      <div class="row" style="margin-top:12px;flex-wrap:wrap">
        <button class="btn grow" id="prf-save">${L('حفظ', 'Save')}</button>
        <button class="btn brass grow" id="prf-save-test">${L('حفظ وطباعة صفحة اختبار', 'Save and print test page')}</button>
        <button class="btn line" id="prf-cancel">${L('إلغاء', 'Cancel')}</button>
      </div>`);
    const q = (id) => document.getElementById(id);
    const syncTransport = () => {
      const t = q('prf-transport').value;
      const local = ['usb', 'bluetooth'].includes(t);
      const net = ['agent', 'epson_epos', 'star_webprnt'].includes(t);
      q('prf-find-wrap').hidden = !local;
      q('prf-host-wrap').hidden = !net;
      q('prf-port-wrap').hidden = !net;
      q('prf-hint').textContent = hint(t);
      q('prf-find').textContent = t === 'bluetooth' ? L('ابحث عن طابعة بلوتوث', 'Find Bluetooth printer') : L('ابحث عن طابعة USB', 'Find USB printer');
      if (!existing && net) q('prf-port').value = t === 'agent' ? 9100 : 80;
      const epos = t === 'epson_epos' || t === 'star_webprnt';
      q('prf-enc-wrap').hidden = epos;
      q('prf-arabic-wrap').hidden = epos;
    };
    q('prf-transport').addEventListener('change', syncTransport);
    syncTransport();
    const dv = q('prf-device');
    if (isLocal && p.host) dv.textContent = L('الطابعة المختارة محفوظة. اضغط البحث لاختيار طابعة أخرى.', 'A printer is saved. Press Find to choose another one.');
    q('prf-find').addEventListener('click', async () => {
      const err = q('prf-err');
      err.hidden = true;
      const t = q('prf-transport').value;
      dv.textContent = L('جار البحث...', 'Looking for printers...');
      try {
        const picked = t === 'bluetooth' ? await printing.pickBt() : await printing.pickUsb();
        q('prf-device-host').value = picked.host;
        if (!q('prf-name').value.trim()) q('prf-name').value = picked.name;
        dv.textContent = `✓ ${picked.name}`;
      } catch (e) {
        dv.textContent = '';
        if (e?.name !== 'NotFoundError') { err.textContent = e?.message || L('لم نجد طابعة. تأكد من توصيلها وتشغيلها.', 'No printer found. Check that it is connected and turned on.'); err.hidden = false; }
      }
    });
    q('prf-cancel').addEventListener('click', closeModal);
    const save = async (withTest) => {
      const err = q('prf-err');
      err.hidden = true;
      const transport = q('prf-transport').value;
      const local = ['usb', 'bluetooth'].includes(transport);
      const net = ['agent', 'epson_epos', 'star_webprnt'].includes(transport);
      const name = q('prf-name').value.trim();
      if (!name) { err.textContent = L('أدخل اسماً للطابعة.', 'Enter a name for the printer.'); err.hidden = false; return; }
      let host = '';
      let port = 0;
      if (local) {
        host = q('prf-device-host').value.trim();
        if (!host) { err.textContent = L('اضغط «ابحث عن الطابعة» واختر طابعتك أولاً.', 'Press “Find printer” and choose your printer first.'); err.hidden = false; return; }
      } else if (net) {
        host = q('prf-host').value.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
        port = Number(q('prf-port').value);
        if (!/^[A-Za-z0-9.\-:[\]]+$/.test(host)) { err.textContent = L('أدخل عنوان الطابعة كما هو مكتوب عليها، مثل 192.168.1.50', 'Enter the printer address, for example 192.168.1.50'); err.hidden = false; return; }
        if (!Number.isInteger(port) || port < 1 || port > 65535) { err.textContent = L('أدخل رقم منفذ صحيحاً بين 1 و 65535.', 'Enter a valid port number between 1 and 65535.'); err.hidden = false; return; }
      }
      const body = {
        name, transport, host, port,
        manufacturer: q('prf-make').value, model: q('prf-model').value.trim(),
        branch_id: Number(q('prf-branch').value), terminal: q('prf-terminal').value.trim(),
        paper_width: q('prf-paper').value, copies: Number(q('prf-copies').value) || 1,
        autocut: q('prf-cut').checked, encoding: q('prf-enc').value,
        arabic: q('prf-arabic').checked, drawer: q('prf-drawer').checked,
        is_default: q('prf-default').checked, enabled: q('prf-enabled').checked,
      };
      try {
        const saved = await printing.savePrinter(existing ? { ...body, id: existing.id } : body);
        await load();
        closeModal(); renderPrintersSection();
        if (!withTest) { toast(L('تم حفظ الطابعة', 'Printer saved')); return; }
        if (transport === 'browser') { toast(L('تم الحفظ. اضغط «طباعة اختبار» لفتح شاشة الطباعة.', 'Saved. Press “Test receipt” to open the print screen.')); return; }
        toast(L('جار إرسال صفحة الاختبار...', 'Sending the test page...'));
        const res = await printing.testReceipt(saved);
        if (res.ok) toast(L('تمت طباعة صفحة الاختبار', 'Test page printed'));
        else toast(res.error || L('لم تُطبع صفحة الاختبار. تأكد أن الطابعة مشغلة وموصولة.', 'The test page did not print. Check that the printer is on and connected.'), true);
        await load(); renderPrintersSection();
      } catch (e) { err.textContent = e.message; err.hidden = false; }
    };
    q('prf-save').addEventListener('click', () => save(false));
    q('prf-save-test').addEventListener('click', () => save(true));
  }

  async function testConnection(p) {
    if (p.transport === 'usb' || p.transport === 'bluetooth') {
      const res = await printing.deviceCheck(p);
      await printing.reportStatus(p.id, !!res.ok, res.ok ? '' : (res.error || 'Printer not available'), 'test');
      toast(res.ok ? L('الطابعة موصولة وجاهزة', 'Printer is connected and ready') : (res.error || L('الطابعة غير موصولة. تحقق من تشغيلها وتوصيلها.', 'Printer is not connected. Check that it is on and connected.')), !res.ok);
    } else if (p.transport === 'agent') {
      try {
        await printing.autoPairAgent();
        const res = await printing.agentProbe(p.host, Number(p.port) || 9100);
        await printing.reportStatus(p.id, !!res.ok, res.ok ? '' : (res.error || 'No connection'), 'test');
        toast(res.ok ? L('الطابعة متصلة وتستجيب', 'Printer is connected and answers') : L(`الطابعة غير متصلة. تأكد أنها مشغلة وعلى نفس الشبكة. (${res.error || 'no answer'})`, `Printer is not connected. Check that it is on and on the same network. (${res.error || 'no answer'})`), !res.ok);
      } catch (e) {
        await printing.reportStatus(p.id, false, e.message, 'test');
        toast(L(`تعذر الوصول إلى الطابعة. تأكد من تشغيل مساعد الطباعة والطابعة. (${e.message})`, `Could not reach the printer. Check that the print helper and the printer are running. (${e.message})`), true);
      }
    } else {
      // Epson / Star network printers: the browser can only confirm an HTTP reply.
      const port = Number(p.port) || 80;
      const url = `http://${p.host}${port !== 80 ? `:${port}` : ''}/`;
      try {
        const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 5000);
        let res;
        try { res = await fetch(url, { mode: 'cors', signal: ctrl.signal }); } finally { clearTimeout(timer); }
        const ok = res.type !== 'opaque';
        await printing.reportStatus(p.id, ok, ok ? '' : 'No readable reply', 'test');
        toast(ok ? L('الطابعة تستجيب. اطبع صفحة اختبار للتأكيد.', 'Printer answers. Print a test page to confirm.') : L('لم نؤكد رد الطابعة. اطبع صفحة اختبار للتأكيد.', 'The printer reply could not be confirmed. Print a test page to confirm.'), !ok);
      } catch {
        await printing.reportStatus(p.id, false, 'No answer from printer', 'test');
        toast(L('الطابعة غير متصلة أو المتصفح منع الاختبار. تأكد من الشبكة واطبع صفحة اختبار.', 'The printer did not answer or the browser blocked the test. Check the network and print a test page.'), true);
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
    document.getElementById('wp-refresh')?.addEventListener('click', () => loadSystem());
    document.querySelectorAll('[data-wp-pick]').forEach((b) => b.addEventListener('click', () => {
      printing.setWindowsPrinter(b.dataset.wpPick);
      renderPrintersSection();
      toast(L('تم اختيار طابعة الإيصالات', 'Receipt printer selected'));
    }));
    document.querySelectorAll('[data-wp-test]').forEach((b) => b.addEventListener('click', async () => {
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>@page{size:80mm auto;margin:0}body{font-family:system-ui,sans-serif;width:72mm;margin:0 auto;padding:4mm 0;font-size:12px;text-align:center}h1{font-size:16px;margin:0 0 4px}hr{border:0;border-top:1px dashed #000}</style></head><body><h1>SnS POS</h1><div>${L('طباعة اختبار', 'Test print')}</div><hr><div>${L('إذا قرأت هذا، الطابعة جاهزة.', 'If you can read this, the printer is ready.')}</div><hr><div>SnS POS</div></body></html>`;
      const res = await printing.printWithWindowsPrinter(html, { deviceName: b.dataset.wpTest });
      toast(res.ok ? L('تم إرسال صفحة الاختبار', 'Test page sent') : (res.error || L('تعذرت الطباعة', 'The print did not start')), !res.ok);
    }));
    document.querySelectorAll('input[name="print-mode"]').forEach((el) => el.addEventListener('change', () => {
      printing.setPrintMode(el.value);
      toast(el.value === 'preview' ? L('ستظهر المعاينة قبل الطباعة', 'The receipt preview will show first') : L('ستُطبع الإيصالات في الخلفية', 'Receipts will print in the background'));
    }));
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
    await printing.autoPairAgent?.();
    await load();
    renderPrintersSection();
    loadSystem();
    refreshAgent();
  }

  return { load, sectionHtml, wire, initSection, refreshAgent, renderPrintersSection, agentState: () => agentState };
}
