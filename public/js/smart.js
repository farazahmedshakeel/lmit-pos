import { pickPaper, withPaper, reportBaseCss } from './paper.js';
import { isDesktopPOS, getWindowsPrinter, printWithWindowsPrinter, printHtmlInFrame, getPreview } from './printing.js';
import { showPrintPreview } from './print-preview.js';
import { UI_BN, UI_UR } from './i18n-extra.js';
// Smart Center and Business Automation Center. Self-contained UI; the app passes in its helpers.
const TABS = ['overview', 'team', 'stock', 'monitor', 'reconcile', 'ask'];
const AUTOMATIONS = [
  { key: 'low_stock', ar: 'تنبيهات نقص المخزون', en: 'Low-stock notifications',
    hint: ['تنبيه عند وصول الصنف لحد التنبيه أو عندما يكفي أيام قليلة فقط', 'Alert when an item reaches its limit or only has a few days of cover'],
    fields: [['use_forecast', 'bool', 'الاعتماد على توقع المبيعات', 'Use sales forecast'], ['days_left', 'num', 'تنبيه عندما يكفي (أيام)', 'Alert when cover is below (days)']] },
  { key: 'expiry', ar: 'تنبيهات الصلاحية', en: 'Expiration alerts',
    hint: ['أصناف تنتهي صلاحيتها قريباً أو انتهت فعلاً', 'Items about to expire or already expired'],
    fields: [['days_ahead', 'num', 'التنبيه قبل (أيام)', 'Warn ahead (days)']] },
  { key: 'daily_summary', ar: 'ملخص الإغلاق اليومي', en: 'Daily closing summary',
    hint: ['ملخص كامل لليوم للمالك: مبيعات، ربح، مصروفات، أبرز الأصناف', 'Complete owner summary: sales, profit, expenses, top items'],
    tip: ['ملخص اليوم يُرسل تلقائياً كل يوم الساعة 11:30 صباحاً. يمكنك أيضاً إرساله يدوياً مرة واحدة إضافية من الإعدادات. الحد الأقصى إرسالان في اليوم: واحد تلقائي وواحد يدوي. كل إرسال جديد يضيف المبيعات التي تمت بعد آخر إرسال.',
      'Today\'s summary is sent automatically every day at 11:30 AM. You can also send it once more by hand from Settings. The limit is 2 sends a day: one automatic and one manual. Each new send adds the sales made after the last send.'],
    fields: [['show_on_dashboard', 'bool', 'عرضه في لوحة التحكم', 'Show on the dashboard']] },
  { key: 'sales_report', ar: 'تقارير المبيعات', en: 'Sales reports',
    hint: ['مقارنة الأسبوع الحالي بالسابق', 'Compare the last 7 days with the previous week'],
    fields: [] },
  { key: 'customer_reminders', ar: 'تذكير العملاء', en: 'Customer reminders',
    hint: ['عملاء عليهم أرصدة آجلة تحتاج متابعة', 'Customers with outstanding credit balances'],
    fields: [['min_balance', 'money', 'الحد الأدنى للرصيد (ر.س)', 'Minimum balance (SAR)']] },
  { key: 'purchase_suggestions', ar: 'اقتراحات الشراء', en: 'Purchase suggestions',
    hint: ['كميات وتواريخ إعادة الطلب حسب سرعة البيع', 'Reorder quantities and timing from sales velocity'],
    fields: [['cover_days', 'num', 'تغطية المخزون (أيام)', 'Stock cover target (days)'], ['lead_days', 'num', 'مدة وصول الطلب (أيام)', 'Supplier lead time (days)']] },
  { key: 'unusual', ar: 'تنبيهات العمليات غير المعتادة', en: 'Unusual transaction alerts',
    hint: ['إلغاءات وخصومات ومرتجعات وفروقات صندوق خارج المعتاد', 'Voids, discounts, Refunds and register gaps outside the norm'],
    fields: [['max_discount_pct', 'num', 'أعلى نسبة خصم %', 'Max discount %'], ['max_voids', 'num', 'أعلى عدد إلغاءات (7 أيام)', 'Max voids (7 days)'],
      ['max_refunds', 'num', 'أعلى عدد مرتجعات (7 أيام)', 'Max Refunds (7 days)'], ['night_sales', 'bool', 'تنبيه البيع بعد منتصف الليل', 'Flag sales after midnight'],
      ['cash_gap', 'money', 'فرق الصندوق المسموح (ر.س)', 'Allowed register gap (SAR)']] },
  { key: 'employee_activity', ar: 'نشاط الموظفين', en: 'Employee activity notifications',
    hint: ['عمليات حساسة مثل حذف المنتجات وتعديل المخزون وإعادة فتح الصندوق', 'Sensitive actions such as deleting products, stock edits, reopening the register'],
    fields: [['sensitive_limit', 'num', 'حد العمليات الحساسة (7 أيام)', 'Sensitive action limit (7 days)']] },
];

const STATUS = {
  out: ['نفد', 'Out', 'bad'], critical: ['حرج', 'Critical', 'bad'], soon: ['قريباً', 'Soon', 'warn'],
  ok: ['جيد', 'Healthy', 'ok'], slow: ['راكد', 'Slow', 'muted'],
};
const SEV = { critical: ['حرج', 'Critical', 'bad'], warn: ['تنبيه', 'Warning', 'warn'], info: ['معلومة', 'Info', 'ok'] };

export function initSmart(ctx) {
  const { state, esc, api, sar, toast } = ctx;
  // Money text from sar() contains the riyal SVG. Tip text is escaped as plain
  // text, so keep the SVG aside and put it back after escaping.
  const riyalSvg = (() => { const m = /<svg[\s\S]*?<\/svg>/.exec(String(sar(0))); return m ? m[0] : ''; })();
  const escTip = (x) => {
    const text = String(x ?? '');
    if (!riyalSvg) return esc(text);
    return text.split(riyalSvg).map((part) => esc(part)).join(riyalSvg);
  };
  const ar = () => state.lang === 'ar';
  const bn = () => state.lang === 'bn';
  const ur = () => state.lang === 'ur';
  const L = (a, e, b, u) => (ar() ? a : bn() ? (b || UI_BN[e] || e) : ur() ? (u || UI_UR[e] || e) : e);
  const storeName = () => {
    const s = state.settings?.seller || {};
    const st = state.settings?.store || {};
    return s.name || s.name_ar || st.name || '';
  };
  const fmtWhen = (ms) => {
    if (!ms) return '-';
    try { return new Date(Number(ms)).toLocaleString(printAr() ? 'ar-SA' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' }); }
    catch { return String(ms); }
  };
  const printAr = () => { const l = state.settings?.receipt?.lang; return (l === 'ar' || l === 'en' ? l : state.lang) === 'ar'; };
  const LP = (a, e) => (printAr() ? a : e);
  const nmPrint = (x) => (printAr() ? x.name_ar : x.name_en || x.name_ar);
  const nm = (x) => (ar() ? x.name_ar : x.name_en || x.name_ar);
  const sm = () => {
    if (!state.smart) state.smart = { tab: 'overview', data: null, loading: false, chat: [] };
    return state.smart;
  };
  const pct = (v) => (v === null || v === undefined ? '' : `<span class="sm-delta ${v >= 0 ? 'up' : 'down'}">${v >= 0 ? '+' : ''}${v}%</span>`);
  const chip = (map, k) => `<span class="sm-chip ${map[k][2]}">${esc(ar() ? map[k][0] : map[k][1])}</span>`;
  const kpi = (label, value, extra = '') => `<div class="sm-kpi"><span>${esc(label)}</span><b>${value}</b>${extra ? `<small>${extra}</small>` : ''}</div>`;
  const table = (head, rows, empty) => rows.length
    ? `<div class="sm-scroll"><table class="list"><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
    : `<p class="muted">${esc(empty || L('لا توجد بيانات.', 'No data.'))}</p>`;
  const hour = (h) => (h === null || h === undefined ? '-' : `${String(h).padStart(2, '0')}:00`);

  async function load(force) {
    const s = sm();
    if (s.loading || (s.data && !force)) return;
    s.loading = true;
    try { s.data = await api('GET', '/api/insights'); } catch (e) { toast(e.message, true); }
    s.loading = false;
    ctx.render();
  }

  // ---------- employee sales ----------
  const tm = () => {
    const s = sm();
    if (!s.team) s.team = { loaded: false, loading: false, employees: [], branches: [], selected: '', branch: '', from: '', to: '', data: null, dataLoading: false, day: '', dayBranch: 0, dayData: null, dayLoading: false };
    return s.team;
  };
  const payLabel = (m) => {
    const map = {
      cash: L('نقد', 'Cash'), card: L('شبكة / مدى', 'Card / Mada'), transfer: L('تحويل', 'Transfer'),
      other: L('أخرى', 'Other'), credit: L('آجل', 'Credit'), split: L('مقسّم', 'Split'),
    };
    return map[m] || m;
  };
  const roleLabel = (r) => ({
    owner: L('المالك', 'Owner'), admin: L('مدير', 'Admin'), manager: L('مدير فرع', 'Manager'),
    cashier: L('كاشير', 'Cashier'), inventory: L('مخزون', 'Inventory'),
  }[r] || r || '');
  const fmtTime = (ts) => {
    try { return new Date(Number(ts)).toLocaleTimeString(ar() ? 'ar-SA' : 'en-GB', { hour: '2-digit', minute: '2-digit' }); }
    catch { return ''; }
  };
  async function loadTeam(force) {
    const t = tm();
    if (t.loading || (t.loaded && !force)) return;
    t.loading = true;
    try {
      const res = await api('GET', '/api/employee-sales');
      t.employees = res.employees || [];
      t.branches = res.branches || [];
      t.loaded = true;
    } catch (e) { toast(e.message, true); }
    t.loading = false;
    ctx.render();
  }
  const todayKey = () => new Date(Date.now() + 10800000).toISOString().slice(0, 10);
  async function loadTeamEmployee() {
    const t = tm();
    if (!t.selected) { t.data = null; t.dataLoading = false; return; }
    t.dataLoading = true;
    try {
      const qs = new URLSearchParams({ employee: t.selected });
      if (t.branch) qs.set('branch', t.branch);
      if (t.from) qs.set('from', t.from);
      if (t.to) qs.set('to', t.to);
      t.data = await api('GET', `/api/employee-sales?${qs}`);
    } catch (e) { t.data = null; toast(e.message, true); }
    t.dataLoading = false;
    ctx.render();
  }
  async function loadTeamDay(day, branchId) {
    const t = tm();
    if (!t.selected || !day) return;
    if (t.day === day && Number(t.dayBranch) === Number(branchId || 0)) { t.day = ''; t.dayBranch = 0; t.dayData = null; ctx.render(); return; }
    t.day = day; t.dayBranch = Number(branchId) || 0; t.dayData = null; t.dayLoading = true;
    ctx.render();
    try {
      const qs = new URLSearchParams({ employee: t.selected, day });
      const b = t.branch || t.dayBranch;
      if (b) qs.set('branch', b);
      t.dayData = await api('GET', `/api/employee-sales?${qs}`);
    } catch (e) { toast(e.message, true); }
    t.dayLoading = false;
    ctx.render();
  }
  function team() {
    const t = tm();
    if (!t.loaded && !t.loading) loadTeam();
    if (t.selected && !t.data && !t.dataLoading) loadTeamEmployee();
    const picker = t.employees.length
      ? `<div class="sm-emp-list">${t.employees.map((e) => `<button class="sm-emp-btn${t.selected === e.name ? ' is-active' : ''}" data-sm-emp="${esc(e.name)}">
          <b>${esc(e.name)}</b>
          <small>${esc(e.branch_name || '')}${e.role ? ` · ${esc(roleLabel(e.role))}` : ''}${e.active === false ? ` · ${L('موقوف', 'Inactive')}` : ''}</small>
          <span>${Number(e.sales_count) || 0} ${L('فاتورة', 'sales')} · ${sar(e.total || 0)}</span>
        </button>`).join('')}</div>`
      : `<p class="muted">${t.loading ? L('جار تحميل الموظفين...', 'Loading employees...') : L('لا يوجد موظفون أو مبيعات بعد.', 'No employees or sales yet.')}</p>`;
    const branchSel = t.branches.length > 1 || t.branches.length === 1
      ? `<label class="field" style="max-width:240px;margin:0"><span>${L('الفرع', 'Branch')}</span><select id="sm-emp-branch">
          <option value="">${L('كل الفروع', 'All branches')}</option>
          ${t.branches.map((b) => `<option value="${b.id}" ${String(t.branch) === String(b.id) ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
        </select></label>` : '';
    const dateBar = `<div class="sm-emp-dates">
        <label class="field"><span>${L('من', 'From')}</span><input type="date" id="sm-emp-from" value="${esc(t.from || '')}"></label>
        <label class="field"><span>${L('إلى', 'To')}</span><input type="date" id="sm-emp-to" value="${esc(t.to || '')}"></label>
        <button type="button" class="btn line sm" id="sm-emp-today">${L('اليوم', 'Today')}</button>
        <button type="button" class="btn line sm" id="sm-emp-clear">${L('مسح', 'Clear')}</button>
      </div>`;
    let body = '';
    if (!t.selected) {
      body = `<section class="card"><p class="muted">${L('اختر موظفاً لعرض مبيعاته، أيامه وطرق الدفع.', 'Choose an employee to see their sales, days and payment methods.')}</p></section>`;
    } else if (t.dataLoading || (!t.data && !t.loaded)) {
      body = `<section class="card"><p class="muted">${L('جار تحميل مبيعات الموظف...', 'Loading employee sales...')}</p></section>`;
    } else if (t.data) {
      const smy = t.data.summary;
      const byBranch = (smy.by_branch || []).length > 1
        ? `<section class="card"><h2>${L('المبيعات حسب الفرع', 'Sales by branch')}</h2>
            ${table([L('الفرع', 'Branch'), L('الفواتير', 'Invoices'), L('الإجمالي', 'Total'), L('نقد', 'Cash'), L('شبكة / تحويل', 'Card / transfer'), L('آجل', 'Credit'), L('المرتجعات', 'Refunds')],
              smy.by_branch.map((b) => `<tr><td>${esc(b.branch_name)}</td><td>${b.count}</td><td><b>${sar(b.total)}</b></td><td>${sar(b.cash)}</td>
                <td>${sar(b.card + b.transfer)}</td><td>${sar(b.credit)}</td><td>${b.refund_count ? `${b.refund_count} · ${sar(b.refunds)}` : '-'}</td></tr>`))}</section>` : '';
      const dayRows = (t.data.days || []).map((r) => `<tr${t.day === r.day && Number(t.dayBranch) === Number(r.branch_id) ? ' class="is-open"' : ''}>
          <td dir="ltr">${esc(r.day)}</td>
          <td>${esc(r.branch_name)}</td>
          <td>${r.count}</td>
          <td>${sar(r.cash)}</td>
          <td>${sar(r.card + r.transfer)}</td>
          <td>${sar(r.credit)}</td>
          <td>${r.refund_count ? `${r.refund_count} · ${sar(r.refunds)}` : '-'}</td>
          <td><b>${sar(r.total)}</b></td>
          <td><button class="btn line sm" data-sm-empday="${esc(r.day)}" data-sm-empbranch="${r.branch_id}">${t.day === r.day && Number(t.dayBranch) === Number(r.branch_id) ? L('إخفاء', 'Hide') : L('التفاصيل', 'Details')}</button></td>
        </tr>`);
      let dayDetail = '';
      if (t.dayLoading) dayDetail = `<section class="card"><p class="muted">${L('جار تحميل مبيعات اليوم...', 'Loading day sales...')}</p></section>`;
      else if (t.dayData) {
        const dd = t.dayData;
        const ds = dd.summary;
        const branchLabel = dd.branch_id ? ((t.data.branches || []).find((b) => Number(b.id) === Number(dd.branch_id))?.name || '') : '';
        dayDetail = `<section class="card sm-emp-day" id="sm-emp-day">
          <div class="sm-row"><h2>${L('مبيعات اليوم', 'Sales for day')} · <span dir="ltr">${esc(dd.day || t.day)}</span>${branchLabel ? ` · ${esc(branchLabel)}` : ''}</h2>
            <button class="btn line sm" id="sm-empday-close">${L('إغلاق', 'Close')}</button></div>
          <div class="sm-grid">
            ${kpi(L('إجمالي اليوم', 'Day total'), sar(ds.total))}
            ${kpi(L('الفواتير', 'Invoices'), ds.count)}
            ${kpi(L('نقد', 'Cash'), sar(ds.cash))}
            ${kpi(L('شبكة / تحويل', 'Card / transfer'), sar(ds.card + ds.transfer))}
            ${kpi(L('آجل', 'Credit'), sar(ds.credit))}
            ${kpi(L('المرتجعات', 'Refunds'), sar(ds.refunds), `${ds.refund_count} ${L('عملية', 'items')}`)}
          </div>
          ${(dd.sales || []).length ? table([L('الوقت', 'Time'), L('الفاتورة', 'Invoice'), L('الفرع', 'Branch'), L('طريقة الدفع', 'Payment methods'), L('الإجمالي', 'Total')],
            dd.sales.map((x) => `<tr><td dir="ltr">${esc(fmtTime(x.ts))}</td><td dir="ltr">${esc(x.number || '')}</td><td>${esc(x.branch_name || '')}</td>
              <td>${x.methods.length ? x.methods.map((m) => `${esc(payLabel(m.method))} ${sar(m.amount)}`).join(' + ') : esc(payLabel(x.payment))}</td>
              <td><b>${sar(x.total)}</b></td></tr>`)) : `<p class="muted">${L('لا توجد فواتير في هذا اليوم.', 'No invoices on this day.')}</p>`}
        </section>`;
      }
      body = `
        <div class="sm-grid">
          ${kpi(L('إجمالي المبيعات', 'Total sales'), sar(smy.total))}
          ${kpi(L('عدد الفواتير', 'Sales count'), smy.count, `${L('متوسط', 'avg')} ${sar(smy.avg_basket)}`)}
          ${kpi(L('نقد', 'Cash'), sar(smy.cash))}
          ${kpi(L('شبكة / تحويل', 'Card / transfer'), sar(smy.card + smy.transfer))}
          ${kpi(L('آجل', 'Credit'), sar(smy.credit))}
          ${kpi(L('المرتجعات', 'Refunds'), sar(smy.refunds), `${smy.refund_count} ${L('عملية', 'items')}`)}
        </div>
        ${byBranch}
        <section class="card">
          <div class="sm-row"><h2>${L('المبيعات اليومية', 'Daily sales')}</h2><span class="muted">${L('مرتبة من الأحدث', 'Newest first')}</span></div>
          ${dayRows.length ? table([L('اليوم', 'Day'), L('الفرع', 'Branch'), L('الفواتير', 'Invoices'), L('نقد', 'Cash'), L('شبكة / تحويل', 'Card / transfer'), L('آجل', 'Credit'), L('المرتجعات', 'Refunds'), L('إجمالي اليوم', 'Day total'), ''], dayRows, L('لا توجد مبيعات لهذا الموظف.', 'No sales for this employee.'))
            : `<p class="muted">${L('لا توجد مبيعات لهذا الموظف في هذا الفرع.', 'No sales for this employee in this branch.')}</p>`}
        </section>
        ${dayDetail}`;
    } else {
      body = `<section class="card"><p class="muted">${L('لا توجد بيانات.', 'No data.')}</p></section>`;
    }
    return `
      ${picker}
      <div class="sm-emp-toolbar">
        <div><h2 style="margin:0">${t.selected ? `${L('مبيعات الموظف', 'Sales of')} ${esc(t.selected)}` : L('الموظفون', 'Employees')}</h2>
          <p class="muted" style="margin:2px 0 0;font-size:12.5px">${L('اضغط على اسم الموظف لعرض مبيعاته وأيامه وطرق الدفع وإجمالي كل يوم.', 'Tap an employee to see their sales, days, payment methods and each day total.')}</p></div>
        <div class="sm-emp-filters">${branchSel}${dateBar}</div>
      </div>
      ${body}`;
  }

  function overview(d) {
    const t = d.daily.today; const y = d.daily.yesterday;
    const notes = d.notifications.filter((n) => n.group !== 'daily_summary');
    return `
      <div class="sm-grid">
        ${kpi(L('مبيعات اليوم', 'Sales today'), sar(t.total), pct(d.daily.change_pct))}
        ${kpi(L('عدد الفواتير', 'Invoices'), t.count, `${L('متوسط', 'avg')} ${sar(t.basket)}`)}
        ${kpi(L('الربح التقريبي', 'Estimated profit'), sar(t.profit), `${L('أمس', 'yesterday')} ${sar(y.profit)}`)}
        ${kpi(L('المصروفات', 'Expenses'), sar(t.expenses))}
        ${kpi(L('المرتجعات', 'Refunds'), sar(t.refunds), `${t.refund_count} ${L('عملية', 'items')}`)}
        ${kpi(L('أرصدة العملاء', 'Customer balances'), sar(d.daily.receivables))}
      </div>
      <div class="sm-cols">
        <section class="card">
          <h2>${L('يحتاج انتباهك', 'Needs your attention')}</h2>
          ${notes.length ? `<ul class="sm-list">${notes.slice(0, 12).map((n) => `<li>${chip(SEV, n.severity)}<span>${esc(ar() ? n.ar : n.en)}</span>
            ${n.target ? `<button class="btn line sm" data-sm-go="${n.target}">${L('فتح', 'Open')}</button>` : ''}</li>`).join('')}</ul>`
            : `<p class="muted">${L('لا توجد تنبيهات. كل شيء على ما يرام.', 'No alerts. Everything looks fine.')}</p>`}
        </section>
        <section class="card">
          <h2>${L('أبرز الأصناف اليوم', 'Top items today')}</h2>
          ${table([L('الصنف', 'Item'), L('الكمية', 'Qty'), L('الإجمالي', 'Total')],
            d.daily.top.map((p) => `<tr><td>${esc(nm(p))}</td><td>${p.qty}</td><td>${sar(p.total)}</td></tr>`), L('لا توجد مبيعات اليوم.', 'No sales today.'))}
          <p class="muted">${L('أكثر ساعة ازدحاماً', 'Busiest hour')}: ${hour(d.daily.busiest_hour)}</p>
        </section>
      </div>
      <section class="card">
        <h2>${L('آخر 7 أيام', 'Last 7 days')}</h2>
        <div class="sm-grid">
          ${kpi(L('المبيعات', 'Sales'), sar(d.weekly.total), pct(d.weekly.change_pct))}
          ${kpi(L('الفواتير', 'Invoices'), d.weekly.count)}
          ${kpi(L('الربح التقريبي', 'Estimated profit'), sar(d.weekly.profit))}
        </div>
      </section>
      <section class="card" id="sm-tips">
        <h2>${L('نصائح ذكية اليوم', 'Smart tips for today')}</h2>
        ${smartTips(d)}
      </section>`;
  }

  // Short, data-based suggestions built from the same insights payload.
  function smartTips(d) {
    const tips = [];
    const add = (text) => { if (text && tips.length < 5) tips.push(text); };
    if (d.suggestions?.length) add(L(`${d.suggestions.length} صنف يحتاج إعادة طلب بقيمة ${sar(d.suggestions_total)}.`, `${d.suggestions.length} products need reordering, about ${sar(d.suggestions_total)}.`));
    const expired = (d.expiring || []).filter((x) => x.expired).length;
    if (expired) add(L(`${expired} صنف منتهي الصلاحية. اعزله أو أتلفه.`, `${expired} products are expired. Remove or dispose of them.`));
    const soon = (d.expiring || []).filter((x) => !x.expired && x.days <= 7).length;
    if (soon) add(L(`${soon} صنف ينتهي خلال 7 أيام. اعمل عليه بعروض أو خصم.`, `${soon} products expire in 7 days. Promote them.`));
    const slow = (d.forecast || []).filter((f) => f.status === 'slow' && f.stock > 0).length;
    if (slow) add(L(`${slow} صنف راكد لم يُبع. قلل طلبه أو اعرضه.`, `${slow} products are not selling. Order less or promote them.`));
    if (d.weekly?.change_pct !== null && d.weekly?.change_pct !== undefined && d.weekly.change_pct <= -10) add(L(`المبيعات أقل من الأسبوع السابق بنسبة ${Math.abs(d.weekly.change_pct)}%. راجع الأصناف الأكثر مبيعاً.`, `Sales are ${Math.abs(d.weekly.change_pct)}% below last week. Check your best sellers.`));
    if (d.daily?.busiest_hour !== null && d.daily?.busiest_hour !== undefined) add(L(`أكثر ساعة ازدحاماً ${hour(d.daily.busiest_hour)}. جهز الكاشير والمواد قبلها.`, `Busiest hour is ${hour(d.daily.busiest_hour)}. Prepare the till and stock before it.`));
    if (d.daily?.receivables > 0) add(L(`على العملاء ${sar(d.daily.receivables)}. تابع التحصيل.`, `Customers owe ${sar(d.daily.receivables)}. Follow up on collection.`));
    if (!tips.length) add(L('كل شيء جيد: المخزون كافٍ ولا توجد تنبيهات عاجلة.', 'All good: stock is enough and there are no urgent alerts.'));
    return `<ul class="sm-list">${tips.map((x) => `<li><span>${escTip(x)}</span></li>`).join('')}</ul>`;
  }

  function stock(d) {
    const bySupplier = new Map();
    for (const f of d.suggestions) {
      const k = f.supplier || L('بدون مورد محدد', 'No supplier on record');
      if (!bySupplier.has(k)) bySupplier.set(k, []);
      bySupplier.get(k).push(f);
    }
    const groups = [...bySupplier.entries()].map(([sup, list]) => `
      <section class="card">
        <div class="sm-row"><h2>${esc(sup)}</h2><b>${sar(list.reduce((a, f) => a + f.suggest * f.unit_cost, 0))}</b></div>
        ${table([L('الصنف', 'Item'), L('المخزون', 'Stock'), L('يكفي', 'Cover'), L('اطلب', 'Order'), L('موعد الطلب', 'Order by'), L('التكلفة', 'Cost')],
          list.map((f) => `<tr><td>${esc(nm(f))}</td><td>${f.stock}</td><td>${f.days_left === null ? '-' : `${f.days_left} ${L('يوم', 'd')}`}</td>
            <td><b>${f.suggest}</b></td><td dir="ltr">${f.reorder_on || '-'}</td><td>${sar(f.suggest * f.unit_cost)}</td></tr>`))}
      </section>`).join('');
    return `
      <div class="sm-row"><h2>${L('اقتراحات الشراء', 'Purchase suggestions')}</h2>
        <div><button class="btn line sm" id="sm-copy-order" ${d.suggestions.length ? '' : 'disabled'}>${L('نسخ قائمة الطلب', 'Copy order list')}</button>
        <button class="btn line sm" id="sm-print-order" ${d.suggestions.length ? '' : 'disabled'}>${L('طباعة', 'Print')}</button></div></div>
      <p class="muted">${L('الكمية المقترحة تغطي', 'Quantities cover')} ${d.automation.purchase_suggestions.cover_days} ${L('يوماً من المبيعات المتوقعة. الإجمالي التقديري', 'days of forecast sales. Estimated total')}: <b>${sar(d.suggestions_total)}</b></p>
      ${groups || `<section class="card"><p class="muted">${L('المخزون كافٍ ولا توجد اقتراحات.', 'Stock is sufficient. No suggestions.')}</p></section>`}
      <section class="card">
        <h2>${L('توقع المخزون', 'Stock forecast')}</h2>
        ${table([L('الصنف', 'Item'), L('المخزون', 'Stock'), L('البيع اليومي', 'Daily sales'), L('يكفي (أيام)', 'Days left'), L('الحالة', 'Status')],
          d.forecast.slice(0, 80).map((f) => `<tr><td>${esc(nm(f))}</td><td>${f.stock}</td><td>${f.avg_daily}</td><td>${f.days_left ?? '-'}</td><td>${chip(STATUS, f.status)}</td></tr>`))}
      </section>
      <section class="card">
        <h2>${L('قريبة الانتهاء', 'Expiring soon')}</h2>
        ${table([L('الصنف', 'Item'), L('الكمية', 'Qty'), L('تاريخ الانتهاء', 'Expiry'), L('المتبقي', 'Left')],
          d.expiring.map((e) => `<tr><td>${esc(nm(e))}</td><td>${e.stock}</td><td dir="ltr">${e.expiry}</td>
            <td>${e.expired ? `<span class="sm-chip bad">${L('منتهي', 'Expired')}</span>` : `${e.days} ${L('يوم', 'd')}`}</td></tr>`), L('لا توجد أصناف قريبة الانتهاء.', 'Nothing is close to expiry.'))}
      </section>`;
  }

  function monitor(d) {
    const act = d.alerts;
    const names = { 'sale.void': ['إلغاء فاتورة', 'Voided sale'], 'sale.return': ['مرتجع', 'Refund'], 'sale.price_override': ['تعديل سعر', 'Price override'],
      'stock.adjust': ['تعديل مخزون', 'Stock adjustment'], 'product.delete': ['حذف منتج', 'Deleted product'], 'expense.delete': ['حذف مصروف', 'Deleted expense'],
      'register.reopen': ['إعادة فتح الصندوق', 'Reopened register'], 'product.archive': ['أرشفة منتج', 'Archived product'] };
    return `
      <section class="card">
        <h2>${L('تنبيهات غير معتادة', 'Unusual activity')}</h2>
        ${act.length ? `<ul class="sm-list">${act.map((a) => `<li>${chip(SEV, a.severity)}<span>${esc(ar() ? a.ar : a.en)}</span></li>`).join('')}</ul>`
          : `<p class="muted">${L('لا توجد عمليات غير معتادة خلال 7 أيام.', 'No unusual activity in the last 7 days.')}</p>`}
      </section>
      <section class="card">
        <h2>${L('أداء الكاشير (7 أيام)', 'Cashier performance (7 days)')}</h2>
        ${table([L('الموظف', 'Employee'), L('الفواتير', 'Sales'), L('الإجمالي', 'Total'), L('ملغاة', 'Voids'), L('الخصم %', 'Discount %'), L('المرتجعات', 'Refunds'), L('ليلاً', 'Night')],
          d.monitoring.cashiers.map((c) => `<tr><td>${esc(c.name)}</td><td>${c.sales}</td><td>${sar(c.total)}</td><td>${c.voids}</td><td>${c.discount_pct}</td><td>${c.refunds}</td><td>${c.night}</td></tr>`))}
      </section>
      <section class="card">
        <h2>${L('العمليات الحساسة (7 أيام)', 'Sensitive actions (7 days)')}</h2>
        ${table([L('الموظف', 'Employee'), L('العمليات', 'Actions'), L('التفاصيل', 'Details')],
          d.monitoring.activity.map((a) => `<tr><td>${esc(a.actor)}</td><td>${a.n}</td><td>${a.actions.map((x) => `${esc(names[x.action]?.[ar() ? 0 : 1] || x.action)}: ${x.n}`).join(' ، ')}</td></tr>`),
          L('لا توجد عمليات حساسة.', 'No sensitive actions.'))}
      </section>`;
  }

  function reconcile(d) {
    return `
      <section class="card">
        <h2>${L('مطابقة النقد والشبكة والمبيعات', 'Cash, card and sales reconciliation')}</h2>
        <p class="muted">${L('أدخل مبلغ تسوية الشبكة الذي وصل للبنك لكل يوم وسيحسب النظام الفرق تلقائياً. فرق الصندوق يأتي من إغلاق الصندوق.',
          'Enter the card settlement your bank paid out for each day and the difference is calculated automatically. Register differences come from closing the register.')}</p>
        ${table([L('اليوم', 'Day'), L('المبيعات', 'Sales'), L('نقد', 'Cash'), L('شبكة وتحويل', 'Card and transfer'), L('آجل', 'Credit'), L('المرتجعات', 'Refunds'),
          L('فرق الصندوق', 'Register diff'), L('تسوية البنك', 'Bank settlement'), L('الفرق', 'Gap')],
          d.reconcile.filter((r, i) => i === 0 || r.sales || r.sessions || r.settled !== null).map((r) => `<tr><td dir="ltr">${r.day}</td><td>${sar(r.sales)}</td><td>${sar(r.cash)}</td><td>${sar(r.card + r.transfer)}</td><td>${sar(r.credit)}</td>
            <td>${sar(r.refunds_cash + r.refunds_card)}</td>
            <td>${r.sessions ? `<span class="${r.difference ? 'sm-neg' : ''}">${r.difference < 0 ? '-' : ''}${sar(Math.abs(r.difference))}</span>` : '-'}</td>
            <td><input class="sm-settle" type="number" min="0" step="0.01" data-day="${r.day}" value="${r.settled === null ? '' : (r.settled / 100).toFixed(2)}" placeholder="${(r.card_expected / 100).toFixed(2)}"></td>
            <td>${r.card_gap === null ? '-' : `<span class="${Math.abs(r.card_gap) >= 100 ? 'sm-neg' : 'sm-pos'}">${r.card_gap < 0 ? '-' : ''}${sar(Math.abs(r.card_gap))}</span>`}</td></tr>`))}
      </section>`;
  }

  function ask() {
    const s = sm();
    const samples = [L('ملخص اليوم', 'Today summary'), L('كم مبيعات اليوم؟', 'What are today\'s sales?'),
      L('ما الربح هذا الأسبوع؟', 'What was the profit this week?'), L('كم الضريبة هذا الشهر؟', 'How much VAT this month?'),
      L('كم عدد الفواتير اليوم؟', 'How many invoices today?'), L('كم الخصومات هذا الأسبوع؟', 'What discounts this week?'),
      L('ما أكثر المنتجات مبيعاً هذا الشهر؟', 'Best selling products this month?'), L('ما الأصناف الناقصة؟', 'Which products are running out?'),
      L('ما الأصناف التي تنتهي صلاحيتها؟', 'Which products are expiring?'), L('ما قيمة المخزون؟', 'What is the stock value?'),
      L('من عليه دين؟', 'Who owes money?'), L('أفضل العملاء هذا الشهر؟', 'Top customers this month?'),
      L('كم علينا للموردين؟', 'What do we owe suppliers?'), L('كم المشتريات هذا الشهر؟', 'Purchases this month?'),
      L('كم المصروفات هذا الأسبوع؟', 'What were expenses this week?'), L('فرق الصندوق هذا الأسبوع؟', 'Register difference this week?'),
      L('أكبر فاتورة اليوم؟', 'Largest invoice today?'), L('ما أكثر المنتجات ربحاً؟', 'Most profitable products?'),
      L('ما الأصناف التي نفدت؟', 'Which products are out of stock?'), L('كم عدد الأصناف؟', 'How many products are there?'),
      L('ما الأصناف بدون باركود؟', 'Which products have no barcode?'), L('ما الأصناف بدون تكلفة؟', 'Which products have no cost?'),
      L('ما أفضل يوم هذا الشهر؟', 'What was the best day this month?'), L('قارن الأسبوع بالأسبوع الماضي', 'Compare this week with last week')];
    return `
      <section class="card">
        <h2>${L('اسأل عن أداء متجرك', 'Ask about your business')}</h2>
        <p class="muted">${L('الأسئلة تُجاب من بيانات متجرك الفعلية فقط.', 'Answers come only from your store\'s actual records.')}</p>
        <div class="sm-chat" id="sm-chat">${s.chat.map((m) => m.q
          ? `<div class="sm-msg me">${esc(m.q)}</div>`
          : `<div class="sm-msg bot">${esc(m.answer)}${m.rows?.length ? `<table class="list"><tbody>${m.rows.map((r) => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td></tr>`).join('')}</tbody></table>` : ''}</div>`).join('')
          || `<p class="muted">${L('اختر سؤالاً أو اكتب سؤالك.', 'Pick a question or type your own.')}</p>`}</div>
        <div class="sm-samples">${samples.map((q) => `<button class="btn line sm" data-sm-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>
        <form class="sm-ask" id="sm-ask-form"><input id="sm-q" placeholder="${L('اكتب سؤالك هنا', 'Type your question')}" autocomplete="off"><button class="btn">${L('اسأل', 'Ask')}</button></form>
      </section>`;
  }

  async function printHtml(title, body, stack = false, forcedPaper = '') {
    const paper = forcedPaper || await pickPaper(printAr() ? 'ar' : 'en');
    if (!paper) return;
    const pl = printAr() ? 'ar' : 'en';
    const html = `<!doctype html><html dir="${pl === 'ar' ? 'rtl' : 'ltr'}" lang="${pl}"><head><meta charset="utf-8"><title>${esc(title)}</title>
      <style>@page{size:A4;margin:0}body{margin:0;padding:12mm;box-sizing:border-box}${reportBaseCss()}</style></head><body><div class="rep">
      <div class="rep-head"><div class="rep-store">${esc(storeName())}</div><div class="rep-title">${esc(title)}</div></div>${body}</div></body></html>`;
    const styled = withPaper(html, paper, stack);
    const send = async () => {
      // Windows app: print straight to the chosen printer, without a pop-up window.
      if (isDesktopPOS() && window.snsDesktop?.printHtml) {
        // Thermal reports print on the printable width (72mm/48mm), not the full roll width.
        const widthMm = paper === 'a4' ? 210 : paper === '58' ? 48 : 72;
        const res = await printWithWindowsPrinter(styled, {
          deviceName: getWindowsPrinter(), widthMm, pageSize: paper === 'a4' ? 'A4' : null, jobKind: 'report',
        });
        const err = res?.error || L('تعذرت الطباعة', 'The print did not start');
        toast(res?.ok ? L('تم إرسال المستند للطباعة', 'Document sent to the printer') : err, !res?.ok);
        return;
      }
      // Plain web page: print in a hidden frame, so pop-up blockers never stop it.
      await printHtmlInFrame(styled);
    };
    if (getPreview('report')) {
      showPrintPreview({ title, html: styled, lang: state.lang, onPrint: () => { send().catch((e) => toast(e?.message || L('تعذرت الطباعة', 'The print did not start'), true)); } });
      return;
    }
    await send();
  }
  const kv = (label, value, bold = false) => `<div class="rep-kv${bold ? ' tot' : ''}"><span>${esc(label)}</span><b>${value}</b></div>`;
  function dailyReport(d) {
    const t = d.daily.today;
    const rec = d.reconcile?.[0] || { cash: 0, card: 0, transfer: 0, credit: 0 };
    const body = `
      ${kv(LP('عدد الفواتير', 'Invoices'), String(t.count ?? 0))}
      ${kv(LP('المبيعات', 'Sales'), sar(t.total || 0))}
      ${kv(LP('صافي قبل الضريبة', 'Net before VAT'), sar(t.net || 0))}
      ${kv(LP('ضريبة القيمة المضافة', 'VAT'), sar(t.vat || 0))}
      ${kv(LP('الخصومات', 'Discounts'), sar(t.discount || 0))}
      ${kv(LP('المرتجعات', 'Refunds'), sar(t.refunds || 0))}
      ${kv(LP('تكلفة البضاعة', 'Cost of goods'), sar(t.cost || 0))}
      ${kv(LP('المصروفات', 'Expenses'), sar(t.expenses || 0))}
      ${kv(LP('الربح التقريبي', 'Estimated profit'), sar(t.profit || 0), true)}
      <h3>${LP('طرق الدفع', 'Payment methods')}</h3>
      ${kv(LP('نقد', 'Cash'), sar(rec.cash || 0))}
      ${kv(LP('شبكة وتحويل', 'Card and transfer'), sar((rec.card || 0) + (rec.transfer || 0)))}
      ${kv(LP('آجل', 'Credit'), sar(rec.credit || 0))}
      <div class="rep-note">${LP('أصناف قاربت على النفاد', 'Low-stock items')}: ${d.daily.low_stock_count} · ${LP('قريبة الانتهاء', 'Expiring')}: ${d.daily.expiring_count} · ${LP('تنبيهات', 'Alerts')}: ${d.daily.open_alerts}</div>`;
    printHtml(`${LP('تقرير الإغلاق اليومي', 'Daily closing report')} · ${d.daily.day}`, body, false, '80');
  }
  function sessionReport(session) {
    const body = `
      <div class="rep-sub">${esc(session.register || '')}${session.employee ? ` · ${esc(session.employee)}` : ''}<br>${esc(fmtWhen(session.opened_at))} → ${esc(fmtWhen(session.closed_at))}</div>
      ${kv(LP('الرصيد الافتتاحي', 'Opening'), sar(session.opening || 0))}
      ${kv(LP('مبيعات نقدية', 'Cash sales'), sar(session.cashSales || 0))}
      ${kv(LP('مبيعات بطاقة', 'Card sales'), sar(session.cardSales || 0))}
      ${Number(session.otherSales) ? kv(LP('مبيعات أخرى', 'Other sales'), sar(session.otherSales)) : ''}
      ${kv(LP('مرتجعات نقدية', 'Cash refunds'), sar(session.cashRefunds || 0))}
      ${kv(LP('المصروفات', 'Expenses'), sar(session.expenses || 0))}
      ${kv(LP('إجمالي المبيعات', 'Total sales'), sar(session.total || 0))}
      ${kv(LP('الضريبة', 'VAT'), sar(session.vat || 0))}
      ${kv(LP('النقد المتوقع', 'Expected cash'), sar(session.expectedCash || 0), true)}
      ${session.counted === null || session.counted === undefined ? '' : kv(LP('النقد الفعلي', 'Counted cash'), sar(session.counted || 0))}
      ${session.counted === null || session.counted === undefined ? '' : kv(LP('الفرق', 'Difference'), sar(session.difference || 0), true)}`;
    printHtml(`${LP('تقرير إغلاق الصندوق', 'Register closing report')} · ${LP('نهاية اليوم', 'End of day')}`, body, false, '80');
  }
  function orderText(d) {
    return d.suggestions.map((f) => `${nm(f)}: ${f.suggest}${f.supplier ? ` (${f.supplier})` : ''}`).join('\n');
  }

  function eodPickerHtml(s) {
    if (!Array.isArray(s.eodList)) return '';
    const rows = s.eodList.map((r) => `<tr><td dir="ltr">${esc(fmtWhen(r.closed_at || r.opened_at))}</td><td>${esc(r.register || '')}</td><td>${esc(r.employee || '')}</td><td>${sar(r.expected || 0)}</td>
      <td><button class="btn line sm" data-sm-closing="${r.id}">${L('طباعة 80 مم', 'Print 80mm')}</button></td></tr>`);
    const list = s.eodList.length
      ? table([L('التاريخ', 'Date'), L('الصندوق', 'Register'), L('الكاشير', 'Cashier'), L('النقد المتوقع', 'Expected cash'), ''], rows, L('لا توجد جلسات مغلقة.', 'No closed sessions.'))
      : `<p class="muted">${L('لا توجد جلسات مغلقة.', 'No closed sessions.')}</p>`;
    return `<section class="card" id="sm-eod-list">
      <div class="sm-row"><h2>${L('اختر جلسة صندوق مغلقة', 'Choose a closed register session')}</h2>
      <button class="btn line sm" id="sm-eod-close">${L('إغلاق', 'Close')}</button></div>
      ${list}
    </section>`;
  }

  function viewSmart() {
    const s = sm();
    if (!s.data) { load(); return `<div class="card"><p class="muted">${L('جار التحليل...', 'Analysing...')}</p></div>`; }
    const d = s.data;
    const names = { overview: L('نظرة عامة', 'Overview'), team: L('الموظفون', 'Employees'), stock: L('المخزون والشراء', 'Stock and purchasing'), monitor: L('الرقابة', 'Monitoring'),
      reconcile: L('المطابقة', 'Reconciliation'), ask: L('اسأل المساعد', 'Ask') };
    const badge = (tab) => ({ stock: d.low_stock.length + d.expiring.length, monitor: d.alerts.length }[tab] || 0);
    const body = { overview: () => overview(d), team: () => team(), stock: () => stock(d), monitor: () => monitor(d), reconcile: () => reconcile(d), ask }[s.tab]();
    return `
      <div class="page-head"><h1>${L('المركز الذكي', 'Smart Center')}</h1>
        <div><button class="btn line sm" id="sm-refresh">${L('تحديث', 'Refresh')}</button>
        <button class="btn line sm" id="sm-eod">${L('إعادة طباعة نهاية اليوم', 'Reprint end of day')}</button>
        <button class="btn sm" id="sm-daily">${L('تقرير اليوم (80 مم)', 'Daily report (80mm)')}</button></div></div>
      ${eodPickerHtml(s)}
      <nav class="sm-tabs" role="tablist">${TABS.map((tab) => `<button role="tab" data-sm-tab="${tab}" aria-selected="${s.tab === tab}">${esc(names[tab])}${badge(tab) ? `<i>${badge(tab)}</i>` : ''}</button>`).join('')}</nav>
      ${body}`;
  }

  function wireSmart() {
    const s = sm();
    document.querySelectorAll('[data-sm-tab]').forEach((b) => b.addEventListener('click', () => { s.tab = b.dataset.smTab; ctx.render(); }));
    document.getElementById('sm-refresh')?.addEventListener('click', () => { s.data = null; s.team = null; load(true); ctx.render(); });
    document.querySelectorAll('[data-sm-emp]').forEach((b) => b.addEventListener('click', () => {
      const t = tm();
      if (!b.dataset.smEmp || t.selected === b.dataset.smEmp) return;
      t.selected = b.dataset.smEmp; t.data = null; t.dataLoading = true; t.day = ''; t.dayBranch = 0; t.dayData = null;
      ctx.render();
      loadTeamEmployee();
    }));
    const reloadTeam = () => {
      const t = tm();
      t.day = ''; t.dayBranch = 0; t.dayData = null;
      if (t.selected) { t.data = null; t.dataLoading = true; ctx.render(); loadTeamEmployee(); }
      else ctx.render();
    };
    document.getElementById('sm-emp-branch')?.addEventListener('change', (e) => {
      tm().branch = String(e.target.value || '');
      reloadTeam();
    });
    document.getElementById('sm-emp-from')?.addEventListener('change', (e) => {
      tm().from = String(e.target.value || '');
      reloadTeam();
    });
    document.getElementById('sm-emp-to')?.addEventListener('change', (e) => {
      tm().to = String(e.target.value || '');
      reloadTeam();
    });
    document.getElementById('sm-emp-today')?.addEventListener('click', () => {
      const t = tm(); const day = todayKey();
      t.from = day; t.to = day;
      reloadTeam();
    });
    document.getElementById('sm-emp-clear')?.addEventListener('click', () => {
      const t = tm();
      t.from = ''; t.to = '';
      reloadTeam();
    });
    document.querySelectorAll('[data-sm-empday]').forEach((b) => b.addEventListener('click', () => {
      loadTeamDay(b.dataset.smEmpday, Number(b.dataset.smEmpbranch) || 0);
    }));
    document.getElementById('sm-empday-close')?.addEventListener('click', () => { const t = tm(); t.day = ''; t.dayBranch = 0; t.dayData = null; ctx.render(); });
    document.getElementById('sm-daily')?.addEventListener('click', () => s.data && dailyReport(s.data));
    document.getElementById('sm-eod')?.addEventListener('click', async () => {
      try {
        const res = await api('GET', `/api/cash?branch=${encodeURIComponent(state.branchId || '')}`);
        s.eodList = (res.recent || []).filter((r) => r.status === 'closed');
        ctx.render();
      } catch (e) { toast(e.message, true); }
    });
    document.getElementById('sm-eod-close')?.addEventListener('click', () => { s.eodList = null; ctx.render(); });
    document.querySelectorAll('[data-sm-closing]').forEach((b) => b.addEventListener('click', async () => {
      try {
        const res = await api('GET', `/api/cash/${b.dataset.smClosing}`);
        sessionReport(res.session);
      } catch (e) { toast(e.message, true); }
    }));
    document.querySelectorAll('[data-sm-go]').forEach((b) => b.addEventListener('click', () => { state.view = b.dataset.smGo; ctx.render(); }));
    document.getElementById('sm-copy-order')?.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(orderText(s.data)); toast(L('تم نسخ القائمة', 'List copied')); } catch { toast(orderText(s.data)); }
    });
    document.getElementById('sm-print-order')?.addEventListener('click', () => printHtml(LP('طلب شراء مقترح', 'Suggested purchase order'),
      `<table><tbody>${s.data.suggestions.map((f) => `<tr><td data-l="${esc(LP('الصنف', 'Item'))}">${esc(nmPrint(f))}</td><td data-l="${esc(LP('الكمية', 'Qty'))}">${f.suggest}</td><td data-l="${esc(LP('المورد', 'Supplier'))}">${esc(f.supplier)}</td></tr>`).join('')}</tbody></table>`, true));
    document.querySelectorAll('.sm-settle').forEach((i) => i.addEventListener('change', async () => {
      try {
        await api('PUT', '/api/settlements', { day: i.dataset.day, amount: Math.round(Number(i.value || 0) * 100) });
        s.data = null; await load(true);
      } catch (e) { toast(e.message, true); }
    }));
    const ask1 = async (q) => {
      if (!q.trim()) return;
      s.chat.push({ q });
      ctx.render();
      try { const r = await api('POST', '/api/assistant', { question: q, lang: state.lang }); s.chat.push(r); } catch (e) { s.chat.push({ answer: e.message }); }
      ctx.render();
      document.getElementById('sm-chat')?.lastElementChild?.scrollIntoView({ block: 'nearest' });
    };
    document.getElementById('sm-ask-form')?.addEventListener('submit', (e) => { e.preventDefault(); ask1(document.getElementById('sm-q').value); });
    document.querySelectorAll('[data-sm-q]').forEach((b) => b.addEventListener('click', () => ask1(b.dataset.smQ)));
  }

  // ---------- Business Automation Center (inside Settings) ----------
  async function loadAutomation() {
    if (state.automation) return;
    try { state.automation = (await api('GET', '/api/automation')).automation; ctx.render(); } catch { /* shown on next open */ }
  }
  function automationCard() {
    const a = state.automation;
    if (!a) { loadAutomation(); return `<div class="card"><h2>${L('مركز أتمتة الأعمال', 'Business Automation Center')}</h2><p class="muted">${L('جار التحميل...', 'Loading...')}</p></div>`; }
    const canEdit = ctx.can('settings.manage');
    return `<div class="card sm-auto" id="sm-auto">
      <h2>${L('مركز أتمتة الأعمال', 'Business Automation Center')}</h2>
      <p class="muted">${L('تحكم في السلوك التلقائي للنظام. كل أتمتة لها تفعيل وإعدادات وتفضيلات إشعار مستقلة. تظهر الإشعارات داخل التطبيق في المركز الذكي ولوحة التحكم.',
        'Control what runs automatically. Each automation has its own switch, settings and notification preferences. Notifications appear inside the app, in the Smart Center and on the dashboard.')}</p>
      <div class="err" id="sm-auto-err" hidden></div>
      ${AUTOMATIONS.map((def) => {
        const cfg = a[def.key];
        return `<details class="sm-auto-item" ${cfg.enabled ? '' : ''}>
          <summary><label class="sm-switch"><input type="checkbox" data-au="${def.key}.enabled" ${cfg.enabled ? 'checked' : ''} ${canEdit ? '' : 'disabled'}><span></span></label>
            <div><b>${esc(ar() ? def.ar : def.en)}</b><small>${esc(def.hint[ar() ? 0 : 1])}</small></div></summary>
          <div class="sm-auto-body">
            ${def.fields.map(([f, type, la, le]) => type === 'bool'
              ? `<label class="row"><input type="checkbox" data-au="${def.key}.${f}" ${cfg[f] ? 'checked' : ''} ${canEdit ? '' : 'disabled'}> <span>${esc(ar() ? la : le)}</span></label>`
              : `<label class="field"><span>${esc(ar() ? la : le)}</span><input type="number" min="0" step="${type === 'money' ? '0.01' : '1'}" data-au="${def.key}.${f}" data-type="${type}"
                value="${type === 'money' ? (cfg[f] / 100).toFixed(2) : cfg[f]}" ${canEdit ? '' : 'disabled'}></label>`).join('')}
            ${def.key === 'sales_report' ? `<label class="field"><span>${L('الفترة', 'Period')}</span><select data-au="sales_report.period" ${canEdit ? '' : 'disabled'}>
              ${[['daily', 'يومي', 'Daily'], ['weekly', 'أسبوعي', 'Weekly'], ['monthly', 'شهري', 'Monthly']].map(([v, x, y]) => `<option value="${v}" ${cfg.period === v ? 'selected' : ''}>${ar() ? x : y}</option>`).join('')}</select></label>` : ''}
            ${def.tip ? `<div class="sm-auto-tip"><b>${L('ملاحظة', 'Tip')}</b> ${esc(def.tip[ar() ? 0 : 1])}</div>` : ''}
            <div class="sm-pref"><b>${L('تفضيلات الإشعار', 'Notification preferences')}</b>
              <label class="row"><input type="checkbox" data-au="${def.key}.notify" ${cfg.notify ? 'checked' : ''} ${canEdit ? '' : 'disabled'}> <span>${L('إشعار داخل التطبيق', 'In-app notification')}</span></label>
              <label class="field"><span>${L('أقل مستوى للإشعار', 'Minimum level')}</span><select data-au="${def.key}.severity_min" ${canEdit ? '' : 'disabled'}>
                ${['info', 'warn', 'critical'].map((v) => `<option value="${v}" ${cfg.severity_min === v ? 'selected' : ''}>${esc(SEV[v][ar() ? 0 : 1])}</option>`).join('')}</select></label>
            </div>
          </div></details>`;
      }).join('')}
      ${canEdit ? `<button class="btn" id="sm-auto-save">${L('حفظ الأتمتة', 'Save automations')}</button>` : ''}
    </div>`;
  }
  function wireAutomation() {
    document.getElementById('sm-auto-save')?.addEventListener('click', async () => {
      const out = {};
      document.querySelectorAll('[data-au]').forEach((el) => {
        const [key, field] = el.dataset.au.split('.');
        if (!out[key]) out[key] = {};
        if (el.type === 'checkbox') out[key][field] = el.checked;
        else if (el.dataset.type === 'money') out[key][field] = Math.round(Number(el.value || 0) * 100);
        else if (el.type === 'number') out[key][field] = Math.round(Number(el.value || 0));
        else out[key][field] = el.value;
      });
      try {
        state.automation = (await api('PUT', '/api/automation', { automation: out })).automation;
        if (state.smart) state.smart.data = null;
        toast(L('تم حفظ الأتمتة', 'Automations saved'));
      } catch (e) {
        const box = document.getElementById('sm-auto-err'); if (box) { box.textContent = e.message; box.hidden = false; }
      }
    });
  }

  // Compact attention card for the dashboard.
  function dashboardCard() {
    const s = sm();
    if (!s.dashLoaded && !s.dashLoading) {
      s.dashLoading = true;
      api('GET', '/api/insights').then((d) => { s.data = d; s.dashLoaded = true; s.dashLoading = false; ctx.render(); }).catch(() => { s.dashLoading = false; });
    }
    const d = s.data; if (!d) return '';
    const list = d.notifications.filter((n) => n.group !== 'daily_summary' && n.group !== 'sales_report').slice(0, 4);
    if (!list.length) return '';
    return `<div class="card sm-dash"><div class="sm-row"><h2>${L('يحتاج انتباهك', 'Needs your attention')}</h2>
      <button class="btn line sm" data-sm-go="insights">${L('المركز الذكي', 'Smart Center')}</button></div>
      <ul class="sm-list">${list.map((n) => `<li>${chip(SEV, n.severity)}<span>${esc(ar() ? n.ar : n.en)}</span></li>`).join('')}</ul></div>`;
  }
  function wireDashboardCard() {
    document.querySelectorAll('.sm-dash [data-sm-go]').forEach((b) => b.addEventListener('click', () => { state.view = b.dataset.smGo; ctx.render(); }));
  }

  return { viewSmart, wireSmart, automationCard, wireAutomation, dashboardCard, wireDashboardCard };
}
