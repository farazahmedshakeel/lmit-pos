// Settings > Printers for the Android app.
// One printer manager for built-in printer services (SUNMI, iMin, PAX,
// Topwise / Hala, iPOS), Bluetooth, USB, network ESC/POS and the Android print
// service, with simple role assignments and a retry log.
import { showPrintPreview } from './print-preview.js';
import * as AP from './android-print.js';
import { UI_BN, UI_UR } from './i18n-extra.js';

export function initAndroidPrintersUI({ state, esc, toast, openModal, closeModal, can, printing }) {
  const ar = () => state.lang === 'ar';
  const L = (a, e, b, u) => (ar() ? a : (state.lang === 'bn' ? (b || UI_BN[e] || e) : state.lang === 'ur' ? (u || UI_UR[e] || e) : e));
  const fmt = (ts) => (ts ? new Date(ts).toLocaleString(ar() ? 'ar-SA' : 'en-GB') : '-');
  let detected = { ok: true, printers: [], bluetoothPermission: true, adapters: [], device: '' };
  let loading = false;
  let loaded = false;
  let error = '';
  let btEventBound = false;

  function kindLabel(p) {
    if (p.source === 'system') return L('نافذة طباعة Android', 'Android print dialog');
    const narrow = Number(p.paperMm) <= 58 || Number(p.dots) < 576;
    return narrow ? L('إيصال 58 مم', '58mm receipt') : L('إيصال 80 مم', '80mm receipt');
  }
  function statusPill(status) {
    if (status === 'connected') return `<span class="pill">${L('متصل', 'Connected')}</span>`;
    if (status === 'needs_permission') return `<span class="pill partial">${L('يحتاج إذناً', 'Permission needed')}</span>`;
    if (status === 'offline') return `<span class="pill no">${L('غير متصل', 'Offline')}</span>`;
    if (status === 'error') return `<span class="pill no">${L('فشلت الطباعة', 'Print failed')}</span>`;
    return `<span class="pill partial">${L('لم يُختبر', 'Not tested')}</span>`;
  }
  function scanButton() {
    return `<button class="btn line sm" id="apr-refresh">${loading ? L('جار البحث...', 'Scanning...') : L('إعادة البحث', 'Scan again')}</button>`;
  }

  function detectedRows() {
    const list = detected.printers || [];
    if (!list.length) {
      return `<p class="muted">${L('لم يتم العثور على طابعات. أضف طابعة يدوياً بالأسفل.', 'No printers found. Add a printer below.')}</p>`;
    }
    return list.map((p) => {
      const added = AP.isAddedTarget(p);
      return `<div class="wpr-row">
        <div class="wpr-info">
          <b>${esc(p.displayName || p.name)}</b>
          <span class="wpr-kind">${esc(kindLabel(p))}</span>
          ${p.recommended ? `<span class="wpr-badge">${L('تلقائية', 'Automatic')}</span>` : ''}
          ${p.transport === 'bluetooth' ? `<span class="wpr-badge soft">${L('بلوتوث', 'Bluetooth')}</span>` : ''}
          ${p.transport === 'usb' ? `<span class="wpr-badge soft">USB</span>` : ''}
          ${p.transport === 'tcp' && p.source === 'tcp' ? `<span class="wpr-badge soft">IP</span>` : ''}
          ${p.description ? `<small class="muted">${esc(p.description)}</small>` : ''}
        </div>
        ${statusPill(p.status || (p.active === false ? 'offline' : 'connected'))}
        <div class="row" style="gap:6px">
          ${added ? `<span class="pill">${L('مضافة', 'Added')}</span>` : `<button class="btn line sm" data-apr-add="${esc(p.id)}">${L('إضافة', 'Add')}</button>`}
          <button class="btn sm line" data-apr-test-detected="${esc(p.id)}">${L('طباعة اختبار', 'Test print')}</button>
        </div>
      </div>`;
    }).join('');
  }

  function savedRows() {
    const saved = AP.savedPrinters();
    if (!saved.length) {
      return `<p class="muted">${L('لا توجد طابعات محفوظة بعد. اضغط «إضافة» بجانب طابعة مكتشفة، أو أضف طابعة شبكة أو بلوتوث.', 'No saved printers yet. Tap Add next to a detected printer, or add a network or Bluetooth printer.')}</p>`;
    }
    return saved.map((p) => {
      const status = AP.statusForSaved(p, detected, detected.bluetoothPermission !== false);
      return `<div class="wpr-row">
        <div class="wpr-info">
          <b>${esc(p.name)}</b>
          <span class="wpr-kind">${esc(AP.transportLabel(p))}</span>
          ${p.transport !== 'system' ? `<span class="wpr-kind">· ${Number(p.paperMm) || 80}mm</span>` : ''}
          ${p.description ? `<small class="muted">${esc(p.description)}</small>` : ''}
          ${p.lastError && status === 'error' ? `<small class="muted" style="color:var(--danger,#b42318)">${esc(p.lastError)}</small>` : ''}
        </div>
        ${statusPill(status)}
        <div class="row" style="gap:6px">
          <button class="btn sm" data-apr-test-saved="${esc(p.id)}">${L('طباعة اختبار', 'Test print')}</button>
          <button class="btn sm line" data-apr-edit="${esc(p.id)}">${L('تعديل', 'Edit')}</button>
          <button class="btn sm danger" data-apr-del="${esc(p.id)}">${L('حذف', 'Remove')}</button>
        </div>
      </div>`;
    }).join('');
  }

  function assignCard() {
    const saved = AP.savedPrinters();
    const asg = AP.getAssignments();
    const sel = (key, label) => `<label class="field"><span>${label}</span><select data-apr-assign="${key}">
      <option value="">${L('تلقائي (أفضل طابعة مكتشفة)', 'Automatic (best detected printer)')}</option>
      ${saved.map((p) => `<option value="${esc(p.id)}" ${asg[key] === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
    </select></label>`;
    return `<div class="card">
      <h2>${L('تعيين الطابعات', 'Printer assignments')}</h2>
      <p class="muted" style="font-size:12.5px;margin:2px 0 10px">${L('اختر الطابعة لكل نوع مستند. «تلقائي» يستخدم أفضل طابعة مدمجة أو موصولة تلقائياً.', 'Choose the printer for each document type. Automatic uses the best built-in or connected printer.')}</p>
      <div class="settings-form-grid">
        ${sel('receipt', L('فواتير العملاء', 'Customer receipts'))}
        ${sel('kitchen', L('تذاكر المطبخ', 'Kitchen tickets'))}
        ${sel('report', L('التقارير', 'Reports'))}
        ${sel('label', L('الملصقات', 'Labels'))}
      </div>
    </div>`;
  }

  function previewOptions() {
    const pv = (kind, label) => `<label><input type="checkbox" data-print-preview="${kind}" ${printing.getPreview?.(kind) ? 'checked' : ''}> ${label}</label>`;
    return `<div class="row" style="gap:14px;flex-wrap:wrap;margin:10px 0 0">
      ${pv('receipt', L('معاينة الإيصال', 'Receipt preview'))}
      ${pv('report', L('معاينة التقرير', 'Report preview'))}
      ${pv('label', L('معاينة الملصق', 'Label preview'))}
    </div>`;
  }

  function logRows() {
    const jobs = AP.listLog();
    if (!jobs.length) return `<p class="muted">${L('لا يوجد سجل طباعة بعد.', 'No print jobs yet.')}</p>`;
    const typeLabel = { receipt: ['فاتورة', 'Receipt'], kitchen: ['تذكرة مطبخ', 'Kitchen ticket'], report: ['تقرير', 'Report'], label: ['ملصق', 'Label'], a4: ['ورقة ملصقات', 'Label sheet'], test: ['اختبار', 'Test'] };
    return `<div class="prod-table-wrap"><table class="list">
      <thead><tr><th>${L('الوقت', 'Time')}</th><th>${L('الطابعة', 'Printer')}</th><th>${L('النوع', 'Type')}</th><th>${L('الحالة', 'Status')}</th><th></th></tr></thead>
      <tbody>${jobs.map((j) => `<tr>
        <td>${fmt(j.ts)}</td>
        <td>${esc(j.printerName || '')}</td>
        <td>${esc(ar() ? (typeLabel[j.kind]?.[0] || j.kind) : (typeLabel[j.kind]?.[1] || j.kind))}</td>
        <td><span class="pill ${j.ok ? '' : 'no'}">${j.ok ? L('تمت', 'Printed') : L('فشلت', 'Failed')}</span>${j.error ? `<div class="muted" style="font-size:11px;max-width:260px">${esc(j.error)}</div>` : ''}</td>
        <td style="text-align:end">${!j.ok && j.html ? `<button class="btn line sm" data-apr-retry="${esc(j.id)}">${L('إعادة', 'Retry')}</button>` : ''}</td>
      </tr>`).join('')}</tbody>
    </table></div>`;
  }

  function sectionHtml() {
    if (!can('settings.manage')) return '';
    const btNote = detected.bluetoothPermission === false
      ? `<div class="printer-agent"><span class="pill partial">${L('إذن البلوتوث مطلوب', 'Bluetooth permission needed')}</span>
          <small class="muted">${L('اسمح بالوصول إلى الأجهزة القريبة لعرض الطابعات المقترنة.', 'Allow nearby devices to list paired printers.')}</small>
          <button class="btn line sm" id="apr-bt-allow">${L('السماح للبلوتوث', 'Allow Bluetooth')}</button></div>`
      : '';
    const body = (!loaded && loading)
      ? `<p class="muted">${L('جار البحث عن الطابعات المدمجة والموصولة...', 'Scanning built-in and connected printers...')}</p>`
      : `${error ? `<p class="err">${esc(error)}</p>` : ''}
         ${btNote}
         <div class="wpr-list">${detectedRows()}</div>`;
    return `<div class="card" id="android-printers-card">
        <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
          <div><h2 style="margin:0">${L('SnS PoS · الطابعات', 'SnS PoS · Printers')}</h2>
            <p class="muted" style="font-size:12.5px;margin:2px 0 0">${L('الطابعات المدمجة وUSB والبلوتوث والشبكة. يتم اكتشاف الطابعات المدمجة والموصولة تلقائياً.', 'Built-in, USB, Bluetooth and network printers. Built-in and connected printers are detected automatically.')}</p></div>
          ${scanButton()}
        </div>
        <h3 style="margin:12px 0 2px;font-size:14px">${L('الطابعات المكتشفة', 'Detected printers')}</h3>
        ${body}
        <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:12px">
          <h3 style="margin:0;font-size:14px">${L('الطابعات المحفوظة على هذا الجهاز', 'Saved on this device')}</h3>
          <button class="btn brass sm" id="apr-add-btn">${L('إضافة طابعة', 'Add printer')}</button>
        </div>
        <div class="wpr-list">${savedRows()}</div>
        ${previewOptions()}
      </div>
      ${assignCard()}
      <div class="card">
        <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
          <h2 style="margin:0">${L('سجل الطباعة', 'Print history')}</h2>
          ${AP.listLog().length ? `<button class="btn line sm" id="apr-clear-log">${L('مسح', 'Clear')}</button>` : ''}
        </div>
        ${logRows()}
        <p class="muted" style="font-size:12px;margin:8px 0 0">${L('إعادة إرسال مهمة فاشلة لا تعيد البيع ولا تنشئ فاتورة جديدة.', 'Retrying a failed job never repeats the sale and never creates a new invoice.')}</p>
      </div>`;
  }

  function render() {
    const host = document.getElementById('settings-printers-body');
    if (host) { host.innerHTML = sectionHtml(); wire(); }
  }

  async function refresh() {
    if (loading) return;
    loading = true;
    if (loaded) render(); else render();
    try {
      detected = await AP.detectPrinters();
      error = detected.ok ? '' : (detected.error || L('تعذر قراءة قائمة الطابعات.', 'Could not read the printer list.'));
    } catch (e) {
      error = e?.message || L('تعذر قراءة قائمة الطابعات.', 'Could not read the printer list.');
    }
    loading = false; loaded = true;
    render();
  }

  function testHtml(target) {
    const narrow = Number(target.paperMm) <= 58 || Number(target.dots) < 576;
    const pw = narrow ? 48 : 72;
    const h = Math.round(pw * 1.7);
    const pl = state.settings?.receipt?.lang;
    const pAr = (pl === 'ar' || pl === 'en' ? pl : state.lang) === 'ar';
    const PT = (a, e) => (pAr ? a : e);
    const seller = state.settings?.seller || {};
    const storeName = seller.name || seller.name_ar || state.settings?.store?.name || 'SnS PoS';
    return `<!doctype html><html dir="${pAr ? 'rtl' : 'ltr'}" lang="${pAr ? 'ar' : 'en'}"><head><meta charset="utf-8"><style>*{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff}@page{size:${pw}mm ${h}mm;margin:0}body{font-family:system-ui,'Segoe UI',Tahoma,sans-serif;width:${pw}mm;padding:4mm 3mm;box-sizing:border-box;font-size:13px;line-height:1.5;color:#000;text-align:center}h1{font-size:18px;margin:0 0 2px}.muted{font-size:11.5px}.line{border-top:1px dashed #000;margin:4mm 0}.row{display:flex;justify-content:space-between;font-size:12.5px}</style></head><body><h1>${esc(storeName)}</h1><div class="muted">${PT('اختبار طابعة الإيصالات', 'Receipt printer test')}</div><div class="line"></div><div>${PT('إذا قرأت هذا النص بوضوح كامل، الطابعة جاهزة.', 'If you can read this text clearly, the printer is ready.')}</div><div class="line"></div><div class="row"><span>${PT('الطابعة', 'Printer')}</span><b>${esc(target.name || target.displayName || '')}</b></div><div class="row"><span>${PT('عرض الورق', 'Paper width')}</span><b>${narrow ? 58 : 80} mm</b></div><div class="line"></div><div class="muted">${PT('صفحة اختبار فقط. إيصال البيع يظهر من زر الطباعة في الفاتورة.', 'Test page only. A sale receipt prints from the Print button on the invoice.')}</div></body></html>`;
  }

  async function sendTest(target) {
    if (!target) return { ok: false };
    const widthMm = Number(target.paperMm) <= 58 || Number(target.dots) < 576 ? 48 : 72;
    const html = testHtml(target);
    const send = async () => {
      const res = await AP.printHtml(html, { target, widthMm, heightMm: Math.round(widthMm * 1.7), jobKind: 'receipt' });
      toast(res?.ok ? L('تم إرسال صفحة الاختبار', 'Test page sent') : (res?.error || L('تعذرت الطباعة', 'The print did not start')), !res?.ok);
      render();
      return res;
    };
    if (printing.getPreview?.('receipt')) {
      showPrintPreview({
        title: L('معاينة صفحة الاختبار', 'Test page preview'), html, lang: state.lang,
        onPrint: () => { send().catch((e) => toast(e?.message || L('تعذرت الطباعة', 'The print did not start'), true)); },
      });
    } else {
      await send();
    }
    return { ok: true };
  }

  function typeForTarget(t) {
    const tr = t.transport || t.source;
    if (['sunmi', 'imin', 'pax', 'topwise', 'ipos', 'builtin'].includes(tr)) return 'builtin';
    if (tr === 'tcp') return 'network';
    if (tr === 'bluetooth') return 'bluetooth';
    if (tr === 'usb') return 'usb';
    if (tr === 'system') return 'system';
    return 'network';
  }

  async function openAddModal(pre = null) {
    const initialType = pre ? typeForTarget(pre) : 'network';
    const options = [
      ['network', L('طابعة شبكة (ESC/POS عبر TCP)', 'Network printer (ESC/POS TCP)')],
      ['bluetooth', L('طابعة بلوتوث', 'Bluetooth printer')],
      ['usb', L('طابعة USB', 'USB printer')],
      ['builtin', L('طابعة مدمجة (SUNMI / iMin / PAX / Topwise / iPOS)', 'Built-in printer (SUNMI / iMin / PAX / Topwise / iPOS)')],
      ['system', L('خدمة طباعة Android (نافذة النظام / PDF)', 'Android system print service (print dialog / PDF)')],
    ];
    openModal(`<h2>${L('إضافة طابعة', 'Add printer')}</h2>
      <div class="err" id="apr-err" hidden></div>
      <div class="settings-form-grid">
        <label class="field"><span class="req">${L('اسم الطابعة', 'Printer name')}</span><input id="apr-name" maxlength="60" placeholder="${L('طابعة الكاشير', 'Cashier printer')}"></label>
        <label class="field"><span>${L('نوع الاتصال', 'Connection type')}</span><select id="apr-type">${options.map(([v, l]) => `<option value="${v}" ${v === initialType ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label class="field" data-apr-row="network"><span class="req">${L('عنوان IP أو اسم الجهاز', 'IP address or host name')}</span><input id="apr-host" dir="ltr" placeholder="192.168.1.50" value="${esc(pre && (pre.transport === 'tcp') ? (pre.address || '') : '')}"></label>
        <label class="field" data-apr-row="network"><span>${L('المنفذ', 'Port')}</span><input id="apr-port" dir="ltr" type="number" min="1" max="65535" value="${Number(pre && pre.port) || 9100}"></label>
        <label class="field" data-apr-row="network bluetooth usb builtin"><span>${L('عرض الورق', 'Paper width')}</span><select id="apr-paper"><option value="80">80 mm</option><option value="58">58 mm</option></select></label>
        <label class="field" data-apr-row="bluetooth"><span>${L('طابعة بلوتوث مقترنة', 'Paired Bluetooth printer')}</span><select id="apr-bt"><option value="">${L('جار القراءة...', 'Reading...')}</option></select></label>
        <label class="field" data-apr-row="usb"><span>${L('طابعة USB موصولة', 'Connected USB printer')}</span><select id="apr-usb"></select></label>
        <label class="field" data-apr-row="builtin"><span>${L('الطابعة المدمجة المكتشفة', 'Detected built-in printer')}</span><select id="apr-builtin"></select></label>
      </div>
      <div class="chev-hint" data-apr-row="bluetooth" id="apr-bt-note"></div>
      <p class="muted" data-apr-row="network" style="font-size:12px;margin:8px 0 0">${L('ESC/POS عبر الشبكة (Wi-Fi أو Ethernet). المنفذ الشائع 9100. تأكد أن الجهاز والطابعة على نفس الشبكة.', 'ESC/POS over Wi-Fi or Ethernet. Port 9100 is common. Keep the device and printer on the same network.')}</p>
      <p class="muted" data-apr-row="builtin" style="font-size:12px;margin:8px 0 0">${L('تعمل الطابعة المدمجة عبر خدمة الشركة المصنعة (SUNMI أو iMin أو PAX أو Topwise/Hala أو iPOS). إذا لم تظهر، فقد لا تسمح الشركة المصنعة للتطبيقات بالوصول إليها.', 'The built-in printer uses the manufacturer service (SUNMI, iMin, PAX, Topwise/Hala or iPOS). If it is not listed, the firmware may not allow apps to use it.')}</p>
      <p class="muted" data-apr-row="system" style="font-size:12px;margin:8px 0 0">${L('تفتح هذه الطابعة نافذة طباعة Android. اختر خدمة الطباعة أو «حفظ كملف PDF».', 'This printer opens the Android print window. Choose a print service or Save as PDF.')}</p>
      <div class="row" style="margin-top:12px">
        <button class="btn grow" id="apr-save">${L('حفظ', 'Save')}</button>
        <button class="btn line" id="apr-cancel">${L('إلغاء', 'Cancel')}</button>
      </div>`);
    const $ = (id) => document.getElementById(id);
    const typeEl = $('apr-type'), nameEl = $('apr-name'), paperEl = $('apr-paper');
    const btSel = $('apr-bt'), usbSel = $('apr-usb'), builtSel = $('apr-builtin');
    const errEl = $('apr-err');
    const showErr = (msg) => { errEl.textContent = msg; errEl.hidden = false; };
    const currentType = () => typeEl.value;
    const syncRows = () => {
      const t = currentType();
      document.querySelectorAll('[data-apr-row]').forEach((el) => {
        const rows = (el.dataset.aprRow || '').split(' ');
        el.hidden = !rows.includes(t);
      });
    };
    const det = await AP.detectPrinters();
    // USB and built-in choices from the last detection.
    const usbList = (det.printers || []).filter((p) => p.transport === 'usb');
    usbSel.innerHTML = usbList.length
      ? usbList.map((p) => `<option value="${esc(p.address)}">${esc(p.displayName || p.name)}</option>`).join('')
      : `<option value="">${L('لا توجد طابعة USB موصولة', 'No USB printer connected')}</option>`;
    const builtList = (det.printers || []).filter((p) => p.source === 'builtin');
    builtSel.innerHTML = builtList.length
      ? builtList.map((p) => `<option value="${esc(p.id)}">${esc(p.displayName || p.name)}</option>`).join('')
      : `<option value="">${L('لا توجد طابعة مدمجة مكتشفة', 'No built-in printer detected')}</option>`;
    const btNote = $('apr-bt-note');
    const waitForBluetoothPermission = async () => {
      const started = Date.now();
      while (Date.now() - started < 60000) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        const bt = await AP.pairedBluetoothDevices();
        if (bt && bt.permission !== false) return true;
      }
      return false;
    };
    const loadBluetooth = async () => {
      btSel.innerHTML = `<option value="">${L('جار القراءة...', 'Reading...')}</option>`;
      const bt = await AP.pairedBluetoothDevices();
      btNote.hidden = false;
      if (bt.permission === false || !bt.ok && bt.permission !== undefined) {
        btSel.innerHTML = `<option value="">${L('إذن البلوتوث مطلوب', 'Bluetooth permission needed')}</option>`;
        btNote.innerHTML = `<div class="chev-text"><b>${L('إذن البلوتوث', 'Bluetooth permission')}</b><p>${L('اسمح بالوصول إلى الأجهزة القريبة ثم اضغط الزر.', 'Allow nearby devices, then tap the button.')}</p><button class="btn line sm" id="apr-bt-allow-modal">${L('السماح للبلوتوث', 'Allow Bluetooth')}</button></div>`;
        $('apr-bt-allow-modal')?.addEventListener('click', async () => {
          await AP.ensureBluetoothPermission();
          await waitForBluetoothPermission();
          if ($('apr-cancel')) await loadBluetooth();
        });
        return;
      }
      const devices = Array.isArray(bt.devices) ? bt.devices.slice() : [];
      devices.sort((a, b) => Number(!!b.printerLike) - Number(!!a.printerLike));
      if (!devices.length) {
        btSel.innerHTML = `<option value="">${L('لا توجد أجهزة بلوتوث مقترنة', 'No paired Bluetooth devices')}</option>`;
        btNote.innerHTML = `<div class="chev-text"><b>${L('الاقتران أولاً', 'Pair first')}</b><ol><li>${L('افتح إعدادات البلوتوث في Android.', 'Open Bluetooth settings in Android.')}</li><li>${L('اقترن بالطابعة (رمز 0000 أو 1234 غالباً).', 'Pair the printer (PIN is often 0000 or 1234).')}</li><li>${L('ارجع هنا واضغط «إعادة البحث».', 'Come back here and tap Scan again.')}</li></ol></div>`;
        return;
      }
      btSel.innerHTML = devices.map((d) => `<option value="${esc(d.address)}">${esc(d.name)}${d.printerLike ? '' : ` (${L('جهاز آخر', 'other device')})`}</option>`).join('');
      btNote.innerHTML = `<div class="chev-text"><b>${L('طابعة بلوتوث', 'Bluetooth printer')}</b><p>${L('تُستخدم بروتوكول ESC/POS عبر SPP. إن لم تظهر الطابعة فاقترن بها أولاً من إعدادات Android.', 'Uses ESC/POS over SPP. If it is not listed, pair it first in Android settings.')}</p></div>`;
      if (pre && pre.transport === 'bluetooth' && pre.address) btSel.value = pre.address;
    };
    if (initialType === 'bluetooth') await loadBluetooth();
    // Default name and paper from the chosen target.
    const suggestName = () => {
      const t = currentType();
      let suggestion = '';
      if (t === 'network') suggestion = L('طابعة الشبكة', 'Network printer');
      else if (t === 'bluetooth') {
        const o = btSel.options[btSel.selectedIndex];
        suggestion = (o && o.value) ? o.textContent : L('طابعة البلوتوث', 'Bluetooth printer');
      } else if (t === 'usb') {
        const p = usbList.find((x) => x.address === usbSel.value);
        suggestion = p ? (p.displayName || p.name) : L('طابعة USB', 'USB printer');
      } else if (t === 'builtin') {
        const p = builtList.find((x) => x.id === builtSel.value);
        suggestion = p ? (p.displayName || p.name) : L('طابعة مدمجة', 'Built-in printer');
        if (p) paperEl.value = Number(p.paperMm) === 58 ? '58' : '80';
      } else suggestion = L('نظام الطباعة', 'System print');
      if (!nameEl.value.trim() || nameEl.dataset.auto === '1') {
        nameEl.value = suggestion;
        nameEl.dataset.auto = '1';
        if (pre && pre.name) nameEl.value = pre.name;
      }
    };
    if (pre) {
      nameEl.value = pre.name || pre.displayName || '';
      if (pre.address) {
        if (initialType === 'network') $('apr-host').value = pre.address;
        if (initialType === 'usb') usbSel.value = pre.address;
      }
      if (pre.paperMm) paperEl.value = Number(pre.paperMm) === 58 ? '58' : '80';
      if (initialType === 'builtin') { builtSel.value = pre.id || ''; }
    } else {
      // Most portable Bluetooth printers are 58mm; the user can pick 80mm here.
      if (initialType === 'bluetooth') paperEl.value = '58';
      suggestName();
    }
    syncRows();
    typeEl.addEventListener('change', async () => {
      syncRows();
      nameEl.dataset.auto = '1';
      if (currentType() === 'bluetooth' && btSel.options.length <= 1) await loadBluetooth();
      suggestName();
    });
    usbSel.addEventListener('change', () => { if (nameEl.dataset.auto === '1') suggestName(); });
    builtSel.addEventListener('change', () => { if (nameEl.dataset.auto === '1') suggestName(); else { const p = builtList.find((x) => x.id === builtSel.value); if (p) paperEl.value = Number(p.paperMm) === 58 ? '58' : '80'; } });
    btSel.addEventListener('change', () => { if (nameEl.dataset.auto === '1') suggestName(); });
    nameEl.addEventListener('input', () => { nameEl.dataset.auto = nameEl.value.trim() ? '0' : '1'; });
    $('apr-cancel').addEventListener('click', closeModal);
    $('apr-save').addEventListener('click', async () => {
      errEl.hidden = true;
      const t = currentType();
      const name = nameEl.value.trim();
      if (!name) { showErr(L('أدخل اسم الطابعة.', 'Enter a printer name.')); return; }
      const entry = { name, source: t, transport: t, brand: '', address: '', port: 0, paperMm: Number(paperEl.value) === 58 ? 58 : 80, dots: 576, adapter: '' };
      if (t === 'network') {
        const host = $('apr-host').value.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
        const port = Number($('apr-port').value);
        if (!/^[A-Za-z0-9.\-:\[\]]+$/.test(host)) { showErr(L('أدخل عنوان IP أو اسم جهاز صحيح بدون http.', 'Enter a valid IP address or host name without http.')); return; }
        if (!Number.isInteger(port) || port < 1 || port > 65535) { showErr(L('أدخل منفذاً صحيحاً بين 1 و 65535.', 'Enter a valid port between 1 and 65535.')); return; }
        entry.source = 'tcp'; entry.transport = 'tcp'; entry.address = host; entry.port = port;
        entry.brand = 'Network'; entry.dots = entry.paperMm === 58 ? 384 : 576;
        entry.description = `Network ESC/POS · ${host}:${port}`;
      } else if (t === 'bluetooth') {
        const o = btSel.options[btSel.selectedIndex];
        if (!btSel.value) { showErr(L('اختر طابعة بلوتوث مقترنة. إن لم توجد، اقترن بها من إعدادات Android أولاً.', 'Choose a paired Bluetooth printer. If none is listed, pair it in Android settings first.')); return; }
        entry.source = 'bluetooth'; entry.transport = 'bluetooth'; entry.address = btSel.value; entry.brand = 'Bluetooth';
        // Bluetooth printers can be 58mm or 80mm. Use the chosen width, not a fixed 58mm.
        entry.paperMm = Number(paperEl.value) === 58 ? 58 : 80; entry.dots = entry.paperMm === 58 ? 384 : 576;
        entry.description = `Paired Bluetooth printer · ${o ? o.textContent : btSel.value}`;
      } else if (t === 'usb') {
        const p = usbList.find((x) => x.address === usbSel.value);
        if (!p) { showErr(L('اختر طابعة USB موصولة.', 'Choose a connected USB printer.')); return; }
        entry.source = 'usb'; entry.transport = 'usb'; entry.address = p.address; entry.brand = 'USB';
        entry.dots = entry.paperMm === 58 ? 384 : 576;
        entry.description = p.description || 'USB OTG / host printer';
      } else if (t === 'builtin') {
        const p = builtList.find((x) => x.id === builtSel.value);
        if (!p) { showErr(L('لا توجد طابعة مدمجة مكتشفة على هذا الجهاز.', 'No built-in printer was detected on this device.')); return; }
        entry.source = 'builtin'; entry.transport = p.transport; entry.adapter = p.adapter || '';
        entry.address = p.address || ''; entry.port = Number(p.port) || 0; entry.brand = p.brand || '';
        entry.paperMm = Number(p.paperMm) || 80; entry.dots = Number(p.dots) || 384;
        entry.description = p.description || 'Built-in printer';
      } else {
        entry.source = 'system'; entry.transport = 'system'; entry.brand = 'Android'; entry.paperMm = 80; entry.dots = 576;
        entry.description = 'Android system print service';
      }
      const added = AP.addSaved(entry);
      closeModal();
      await refresh();
      toast(L(`تم حفظ الطابعة: ${added.name}`, `Printer saved: ${added.name}`));
    });
  }

  function openEditModal(p) {
    openModal(`<h2>${L('تعديل طابعة', 'Edit printer')}</h2>
      <div class="err" id="apr-err" hidden></div>
      <div class="settings-form-grid">
        <label class="field"><span class="req">${L('اسم الطابعة', 'Printer name')}</span><input id="apr-name" maxlength="60" value="${esc(p.name)}"></label>
        ${p.transport === 'tcp' ? `<label class="field"><span>${L('عنوان IP', 'IP address')}</span><input id="apr-host" dir="ltr" value="${esc(p.address || '')}"></label>
          <label class="field"><span>${L('المنفذ', 'Port')}</span><input id="apr-port" dir="ltr" type="number" min="1" max="65535" value="${Number(p.port) || 9100}"></label>` : ''}
        ${p.transport !== 'system' ? `<label class="field"><span>${L('عرض الورق', 'Paper width')}</span><select id="apr-paper"><option value="80" ${Number(p.paperMm) !== 58 ? 'selected' : ''}>80 mm</option><option value="58" ${Number(p.paperMm) === 58 ? 'selected' : ''}>58 mm</option></select></label>` : ''}
      </div>
      <p class="muted" style="font-size:12px">${esc(AP.transportLabel(p))}</p>
      <div class="row" style="margin-top:10px">
        <button class="btn grow" id="apr-save">${L('حفظ', 'Save')}</button>
        <button class="btn line" id="apr-cancel">${L('إلغاء', 'Cancel')}</button>
      </div>`);
    const $ = (id) => document.getElementById(id);
    $('apr-cancel').addEventListener('click', closeModal);
    $('apr-save').addEventListener('click', async () => {
      const err = $('apr-err'); err.hidden = true;
      const name = $('apr-name').value.trim();
      if (!name) { err.textContent = L('أدخل اسم الطابعة.', 'Enter a printer name.'); err.hidden = false; return; }
      const patch = { name };
      if ($('apr-paper')) patch.paperMm = Number($('apr-paper').value) === 58 ? 58 : 80;
      if (p.transport === 'tcp') {
        const host = $('apr-host').value.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
        const port = Number($('apr-port').value);
        if (!/^[A-Za-z0-9.\-:\[\]]+$/.test(host)) { err.textContent = L('أدخل عنوان IP صحيح بدون http.', 'Enter a valid IP address without http.'); err.hidden = false; return; }
        if (!Number.isInteger(port) || port < 1 || port > 65535) { err.textContent = L('أدخل منفذاً صحيحاً بين 1 و 65535.', 'Enter a valid port between 1 and 65535.'); err.hidden = false; return; }
        patch.address = host; patch.port = port;
      }
      AP.updateSaved(p.id, patch);
      closeModal();
      render();
      toast(L('تم تحديث الطابعة', 'Printer updated'));
    });
  }

  function wire() {
    document.getElementById('apr-refresh')?.addEventListener('click', () => refresh());
    document.getElementById('apr-add-btn')?.addEventListener('click', () => openAddModal(null));
    document.getElementById('apr-bt-allow')?.addEventListener('click', async () => {
      await AP.ensureBluetoothPermission();
      const started = Date.now();
      while (Date.now() - started < 60000) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        const bt = await AP.pairedBluetoothDevices();
        if (bt && bt.permission !== false) break;
      }
      refresh();
    });
    document.getElementById('apr-clear-log')?.addEventListener('click', () => { AP.clearLog(); render(); });
    document.querySelectorAll('[data-apr-add]').forEach((b) => b.addEventListener('click', () => {
      const p = (detected.printers || []).find((x) => x.id === b.dataset.aprAdd);
      if (p) openAddModal(AP.targetFromDetected(p));
    }));
    document.querySelectorAll('[data-apr-test-detected]').forEach((b) => b.addEventListener('click', async () => {
      const p = (detected.printers || []).find((x) => x.id === b.dataset.aprTestDetected);
      if (p) await sendTest(AP.targetFromDetected(p));
      refresh();
    }));
    document.querySelectorAll('[data-apr-test-saved]').forEach((b) => b.addEventListener('click', async () => {
      const p = AP.savedPrinters().find((x) => x.id === b.dataset.aprTestSaved);
      if (!p) return;
      await sendTest(AP.targetFromSaved(p));
      render();
    }));
    document.querySelectorAll('[data-apr-edit]').forEach((b) => b.addEventListener('click', () => {
      const p = AP.savedPrinters().find((x) => x.id === b.dataset.aprEdit);
      if (p) openEditModal(p);
    }));
    document.querySelectorAll('[data-apr-del]').forEach((b) => b.addEventListener('click', async () => {
      const p = AP.savedPrinters().find((x) => x.id === b.dataset.aprDel);
      if (!p) return;
      if (!confirm(L(`حذف الطابعة «${p.name}» من هذا الجهاز؟`, `Remove printer "${p.name}" from this device?`))) return;
      AP.removeSaved(p.id);
      render();
      toast(L('تم حذف الطابعة', 'Printer removed'));
    }));
    document.querySelectorAll('[data-apr-assign]').forEach((sel) => sel.addEventListener('change', () => {
      AP.setAssignments({ [sel.dataset.aprAssign]: sel.value });
      render();
      toast(L('تم حفظ تعيين الطابعة', 'Printer assignment saved'));
    }));
    document.querySelectorAll('[data-apr-retry]').forEach((b) => b.addEventListener('click', async () => {
      const res = await AP.retryLog(b.dataset.aprRetry);
      toast(res?.ok ? L('تمت إعادة إرسال المهمة', 'Job sent again') : (res?.error || L('تعذرت إعادة الطباعة', 'Could not print again')), !res?.ok);
      render();
    }));
    document.querySelectorAll('[data-print-preview]').forEach((el) => {
      el.addEventListener('change', () => {
        printing.setPreview?.(el.dataset.printPreview, el.checked);
        document.querySelectorAll(`[data-print-preview="${el.dataset.printPreview}"]`).forEach((x) => { x.checked = el.checked; });
        toast(el.checked ? L('ستظهر المعاينة قبل الطباعة', 'The preview will show before printing') : L('سيتم الطباعة مباشرة', 'It will print directly'));
      });
    });
  }

  async function initSection() {
    if (!btEventBound) {
      btEventBound = true;
      window.addEventListener('sns-bt-permission', () => {
        if (document.getElementById('settings-printers-body')) refresh();
      });
    }
    if (loaded) { render(); return; }
    await refresh();
  }

  return { sectionHtml, wire, initSection, refresh, getDetected: () => detected };
}
