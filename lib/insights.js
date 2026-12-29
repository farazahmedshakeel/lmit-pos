// Business intelligence for the store: forecasting, purchase suggestions, monitoring,
// reconciliation, daily summaries and a rule-based assistant. All amounts are in halalas.
// Everything is computed from the store's own records on demand; nothing leaves the store.

const DAY = 86400000;
const TZ = 10800000; // Saudi time, UTC+3

export const AUTOMATION_DEFAULTS = {
  low_stock: { enabled: true, notify: true, severity_min: 'info', use_forecast: true, days_left: 5 },
  expiry: { enabled: true, notify: true, severity_min: 'info', days_ahead: 30 },
  daily_summary: { enabled: true, notify: true, severity_min: 'info', show_on_dashboard: true },
  sales_report: { enabled: false, notify: true, severity_min: 'info', period: 'weekly' },
  customer_reminders: { enabled: true, notify: true, severity_min: 'info', min_balance: 10000, days_overdue: 30 },
  purchase_suggestions: { enabled: true, notify: true, severity_min: 'info', cover_days: 14, lead_days: 2 },
  unusual: { enabled: true, notify: true, severity_min: 'warn', max_discount_pct: 15, max_voids: 3, max_refunds: 3, night_sales: true, cash_gap: 2000 },
  employee_activity: { enabled: true, notify: true, severity_min: 'warn', sensitive_limit: 5 },
};
const SEVERITY = { info: 1, warn: 2, critical: 3 };

export function mergeAutomation(saved = {}) {
  const out = {};
  for (const [key, def] of Object.entries(AUTOMATION_DEFAULTS)) {
    const cur = saved?.[key] && typeof saved[key] === 'object' ? saved[key] : {};
    const row = { ...def };
    for (const [field, dv] of Object.entries(def)) {
      const v = cur[field];
      if (v === undefined) continue;
      if (typeof dv === 'boolean') row[field] = Boolean(v);
      else if (typeof dv === 'number') {
        const n = Math.round(Number(v));
        if (Number.isFinite(n) && n >= 0 && n <= 100_000_000) row[field] = n;
      } else if (field === 'severity_min') row[field] = SEVERITY[v] ? v : dv;
      else if (field === 'period') row[field] = ['daily', 'weekly', 'monthly'].includes(v) ? v : dv;
    }
    out[key] = row;
  }
  return out;
}

const dayKey = (ts) => new Date(ts + TZ).toISOString().slice(0, 10);
const startOfDay = (ts) => Math.floor((ts + TZ) / DAY) * DAY - TZ;
const sar = (h) => (h / 100).toFixed(2);

export function buildInsights(db, autoRaw, now = Date.now()) {
  const auto = mergeAutomation(autoRaw);
  const { all, one } = db;
  const today0 = startOfDay(now);
  const out = { generated_at: now, automation: auto };

  // ---------- forecast and purchase suggestions ----------
  const first = one("SELECT MIN(ts) AS ts FROM sales WHERE status='completed'");
  const history = first?.ts ? Math.min(30, Math.max(7, Math.ceil((now - first.ts) / DAY))) : 7;
  const sold = all(
    `SELECT si.product_id AS pid, SUM(si.qty) AS q FROM sale_items si JOIN sales s ON s.id=si.sale_id
     WHERE s.status='completed' AND s.ts>=? GROUP BY si.product_id`, now - history * DAY);
  const soldMap = new Map(sold.map((r) => [r.pid, r.q]));
  const lastSupplier = new Map(all(
    `SELECT pi.product_id AS pid, su.name AS supplier, pi.cost AS cost, MAX(p.ts) AS ts
     FROM purchase_items pi JOIN purchases p ON p.id=pi.purchase_id LEFT JOIN suppliers su ON su.id=p.supplier_id
     WHERE pi.product_id IS NOT NULL GROUP BY pi.product_id`).map((r) => [r.pid, r]));
  const products = all('SELECT id,name_ar,name_en,stock,low_stock,cost,price,expiry,category FROM products WHERE active=1');
  const cover = auto.purchase_suggestions.cover_days;
  const lead = auto.purchase_suggestions.lead_days;
  out.forecast = products.map((p) => {
    const avg = (soldMap.get(p.id) || 0) / history;
    const daysLeft = avg > 0 ? p.stock / avg : null;
    let status = 'ok';
    if (avg > 0 && p.stock <= 0) status = 'out';
    else if (daysLeft !== null && daysLeft < 3) status = 'critical';
    else if (daysLeft !== null && daysLeft < 7) status = 'soon';
    else if (avg === 0 && p.stock > 0) status = 'slow';
    const target = Math.ceil(avg * cover);
    let suggest = Math.max(0, target - p.stock);
    if (avg === 0 && p.stock <= p.low_stock) suggest = Math.max(0, p.low_stock * 2 - p.stock);
    const sup = lastSupplier.get(p.id);
    return {
      id: p.id, name_ar: p.name_ar, name_en: p.name_en, stock: p.stock, low_stock: p.low_stock,
      avg_daily: Math.round(avg * 100) / 100, days_left: daysLeft === null ? null : Math.round(daysLeft * 10) / 10,
      status, suggest, unit_cost: sup?.cost ?? p.cost, supplier: sup?.supplier || '',
      reorder_on: daysLeft === null ? null : dayKey(now + Math.max(0, daysLeft - lead) * DAY),
    };
  });
  out.forecast.sort((a, b) => (a.days_left ?? 1e9) - (b.days_left ?? 1e9));
  out.suggestions = out.forecast.filter((f) => f.suggest > 0)
    .sort((a, b) => (a.days_left ?? 1e9) - (b.days_left ?? 1e9));
  out.suggestions_total = out.suggestions.reduce((s, f) => s + f.suggest * f.unit_cost, 0);

  // ---------- monitoring ----------
  const weekAgo = now - 7 * DAY;
  const perCashier = all(
    `SELECT cashier, COUNT(*) AS n, SUM(CASE WHEN status='completed' THEN total ELSE 0 END) AS total,
       SUM(CASE WHEN status='voided' THEN 1 ELSE 0 END) AS voids,
       SUM(CASE WHEN status='completed' THEN discount ELSE 0 END) AS disc,
       SUM(CASE WHEN status='completed' THEN gross ELSE 0 END) AS gross,
       SUM(CASE WHEN CAST(strftime('%H',(ts+${TZ})/1000,'unixepoch') AS INTEGER) < 5 THEN 1 ELSE 0 END) AS night
     FROM sales WHERE ts>=? GROUP BY cashier`, weekAgo);
  const refundsBy = new Map(all('SELECT employee, COUNT(*) AS n, SUM(total) AS total FROM returns WHERE ts>=? GROUP BY employee', weekAgo)
    .map((r) => [r.employee, r]));
  const audits = all(
    `SELECT actor, action, COUNT(*) AS n FROM audit_log WHERE ts>=? AND action IN
     ('sale.void','sale.return','sale.price_override','stock.adjust','product.delete','expense.delete','register.reopen','product.archive')
     GROUP BY actor, action`, weekAgo);
  const alerts = [];
  const u = auto.unusual;
  for (const c of perCashier) {
    const name = c.cashier || '-';
    const pct = c.gross ? (c.disc / c.gross) * 100 : 0;
    if (c.voids >= u.max_voids) alerts.push({ type: 'voids', severity: c.voids >= u.max_voids * 2 ? 'critical' : 'warn', who: name,
      ar: `${name}: ${c.voids} فواتير ملغاة خلال 7 أيام`, en: `${name}: ${c.voids} voided sales in 7 days`, group: 'unusual' });
    if (pct > u.max_discount_pct) alerts.push({ type: 'discount', severity: pct > u.max_discount_pct * 2 ? 'critical' : 'warn', who: name,
      ar: `${name}: نسبة الخصم ${pct.toFixed(1)}% من المبيعات`, en: `${name}: discounts are ${pct.toFixed(1)}% of sales`, group: 'unusual' });
    if (u.night_sales && c.night > 0) alerts.push({ type: 'night', severity: 'info', who: name,
      ar: `${name}: ${c.night} عمليات بيع بين 12 و5 فجراً`, en: `${name}: ${c.night} sales between midnight and 5 AM`, group: 'unusual' });
    const rf = refundsBy.get(c.cashier);
    if (rf && rf.n >= u.max_refunds) alerts.push({ type: 'refunds', severity: 'warn', who: name,
      ar: `${name}: ${rf.n} مرتجعات بقيمة ${sar(rf.total)}`, en: `${name}: ${rf.n} Refunds totalling ${sar(rf.total)}`, group: 'unusual' });
  }
  const gaps = all(
    `SELECT employee, difference, closed_at FROM cash_sessions WHERE status='closed' AND closed_at>=? AND ABS(COALESCE(difference,0))>=?`,
    weekAgo, u.cash_gap);
  for (const g of gaps) alerts.push({ type: 'cash_gap', severity: Math.abs(g.difference) >= u.cash_gap * 5 ? 'critical' : 'warn', who: g.employee,
    ar: `فرق في الصندوق ${sar(g.difference)} (${g.employee})`, en: `Register difference of ${sar(g.difference)} (${g.employee})`, group: 'unusual' });
  // Refund alerts must also cover an employee who only made refunds and no sales.
  for (const [employee, rf] of refundsBy) {
    if (perCashier.some((c) => c.cashier === employee)) continue;
    if (rf.n < u.max_refunds) continue;
    const name = employee || '-';
    alerts.push({ type: 'refunds', severity: 'warn', who: name,
      ar: `${name}: ${rf.n} مرتجعات بقيمة ${sar(rf.total)}`, en: `${name}: ${rf.n} Refunds totalling ${sar(rf.total)}`, group: 'unusual' });
  }
  const byActor = new Map();
  for (const a of audits) byActor.set(a.actor, (byActor.get(a.actor) || 0) + a.n);
  const sens = auto.employee_activity.sensitive_limit;
  const activity = [...byActor.entries()].map(([actor, n]) => ({
    actor, n, actions: audits.filter((a) => a.actor === actor).map((a) => ({ action: a.action, n: a.n })),
  })).sort((a, b) => b.n - a.n);
  for (const a of activity) if (a.n >= sens) alerts.push({ type: 'activity', severity: a.n >= sens * 3 ? 'critical' : 'warn', who: a.actor,
    ar: `${a.actor}: ${a.n} عمليات حساسة خلال 7 أيام`, en: `${a.actor}: ${a.n} sensitive actions in 7 days`, group: 'employee_activity' });
  out.monitoring = {
    cashiers: perCashier.map((c) => ({
      name: c.cashier || '-', sales: c.n, total: c.total, voids: c.voids,
      discount_pct: c.gross ? Math.round((c.disc / c.gross) * 1000) / 10 : 0,
      refunds: refundsBy.get(c.cashier)?.n || 0, refund_total: refundsBy.get(c.cashier)?.total || 0, night: c.night,
    })).sort((a, b) => b.total - a.total),
    activity,
  };

  // ---------- stock and expiry ----------
  const lows = [];
  for (const f of out.forecast) {
    const byThreshold = f.stock <= f.low_stock;
    const byForecast = auto.low_stock.use_forecast && f.days_left !== null && f.days_left <= auto.low_stock.days_left;
    if (byThreshold || byForecast) lows.push(f);
  }
  out.low_stock = lows;
  const today = dayKey(now);
  const limit = dayKey(now + auto.expiry.days_ahead * DAY);
  out.expiring = products.filter((p) => p.expiry && p.stock > 0 && p.expiry <= limit)
    .map((p) => ({ id: p.id, name_ar: p.name_ar, name_en: p.name_en, stock: p.stock, expiry: p.expiry, expired: p.expiry < today,
      days: Math.round((Date.parse(p.expiry) - Date.parse(today)) / DAY) }))
    .sort((a, b) => a.expiry.localeCompare(b.expiry));

  // ---------- customers ----------
  out.customer_reminders = all('SELECT id,name,phone,balance FROM customers WHERE active=1 AND balance>=? ORDER BY balance DESC LIMIT 50',
    Math.max(1, auto.customer_reminders.min_balance));
  // Total receivables must include small balances too, not only customers above
  // the reminder threshold.
  out.customer_reminders_total = out.customer_reminders.reduce((a, c) => a + c.balance, 0);
  out.receivables = one('SELECT COALESCE(SUM(balance),0) AS t FROM customers WHERE active=1 AND balance>0').t;

  // ---------- reconciliation (last 14 days) ----------
  const from = today0 - 13 * DAY;
  const sales = all("SELECT id, ts, total FROM sales WHERE status='completed' AND ts>=?", from);
  const pays = all('SELECT sale_id, method, SUM(amount) AS amount FROM payments WHERE sale_id IN (SELECT id FROM sales WHERE status=\'completed\' AND ts>=?) GROUP BY sale_id, method', from);
  const payBySale = new Map();
  for (const p of pays) { if (!payBySale.has(p.sale_id)) payBySale.set(p.sale_id, []); payBySale.get(p.sale_id).push(p); }
  const days = new Map();
  const slot = (k) => { if (!days.has(k)) days.set(k, { day: k, sales: 0, count: 0, cash: 0, card: 0, transfer: 0, credit: 0, refunds_cash: 0, refunds_card: 0, settled: null, counted: 0, expected: 0, difference: 0, sessions: 0 }); return days.get(k); };
  for (let i = 0; i < 14; i++) slot(dayKey(from + i * DAY));
  for (const s of sales) {
    const d = slot(dayKey(s.ts));
    d.sales += s.total; d.count += 1;
    const list = payBySale.get(s.id) || [];
    const paid = list.reduce((a, p) => a + p.amount, 0);
    let change = Math.max(0, paid - s.total);
    for (const p of list) {
      let amt = p.amount;
      if (p.method === 'cash' && change > 0) { const cut = Math.min(change, amt); amt -= cut; change -= cut; }
      if (p.method === 'cash') d.cash += amt;
      else if (p.method === 'transfer') d.transfer += amt;
      else d.card += amt;
    }
    d.credit += Math.max(0, s.total - Math.min(s.total, paid));
  }
  for (const r of all('SELECT ts, total, refund_method AS m FROM returns WHERE ts>=?', from)) {
    const d = slot(dayKey(r.ts));
    if (r.m === 'cash') d.refunds_cash += r.total; else if (r.m !== 'account') d.refunds_card += r.total;
  }
  for (const s of all("SELECT closed_at, expected, counted, difference FROM cash_sessions WHERE status='closed' AND closed_at>=?", from)) {
    const d = slot(dayKey(s.closed_at));
    d.sessions += 1; d.expected += s.expected || 0; d.counted += s.counted || 0; d.difference += s.difference || 0;
  }
  for (const r of all('SELECT day, SUM(amount) AS amount FROM settlements WHERE day>=? GROUP BY day', dayKey(from))) {
    const d = days.get(r.day); if (d) d.settled = r.amount;
  }
  out.reconcile = [...days.values()].sort((a, b) => b.day.localeCompare(a.day)).map((d) => ({
    ...d, card_expected: d.card + d.transfer - d.refunds_card,
    card_gap: d.settled === null ? null : d.settled - (d.card + d.transfer - d.refunds_card),
  }));
  for (const d of out.reconcile) {
    if (d.card_gap !== null && Math.abs(d.card_gap) >= 100) alerts.push({ type: 'settlement', severity: 'warn', who: '', day: d.day,
      ar: `فرق تسوية الشبكة ${d.day}: ${sar(d.card_gap)}`, en: `Card settlement gap on ${d.day}: ${sar(d.card_gap)}`, group: 'unusual' });
  }

  // ---------- daily summary ----------
  const sumDay = (start, end) => {
    const s = one("SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS total, COALESCE(SUM(net),0) AS net, COALESCE(SUM(vat),0) AS vat, COALESCE(SUM(discount),0) AS discount FROM sales WHERE status='completed' AND ts>=? AND ts<?", start, end);
    const r = one('SELECT COALESCE(SUM(total),0) AS total, COUNT(*) AS n FROM returns WHERE ts>=? AND ts<?', start, end);
    const e = one('SELECT COALESCE(SUM(amount),0) AS total FROM expenses WHERE ts>=? AND ts<?', start, end);
    const c = one(`SELECT COALESCE(SUM(COALESCE(si.cost, p.cost, 0)*si.qty),0) AS cost FROM sale_items si JOIN sales s ON s.id=si.sale_id LEFT JOIN products p ON p.id=si.product_id WHERE s.status='completed' AND s.ts>=? AND s.ts<?`, start, end);
    // A refund lowers the money kept and puts stock back, so profit follows both.
    const rn = one('SELECT COALESCE(SUM(net),0) AS net FROM returns WHERE ts>=? AND ts<?', start, end);
    const rc = one(`SELECT COALESCE(SUM(COALESCE(si.cost, p.cost, 0)*ri.qty),0) AS cost FROM return_items ri JOIN returns r ON r.id=ri.return_id
      LEFT JOIN (SELECT sale_id, product_id, SUM(COALESCE(cost,0) * qty) / SUM(qty) AS cost
          FROM sale_items WHERE product_id IS NOT NULL GROUP BY sale_id, product_id) si
        ON si.sale_id=r.sale_id AND si.product_id=ri.product_id LEFT JOIN products p ON p.id=ri.product_id
      WHERE r.ts>=? AND r.ts<?`, start, end);
    const netKept = s.net - Number(rn.net || 0);
    const costKept = Math.max(0, Number(c.cost || 0) - Number(rc.cost || 0));
    return { count: s.n, total: s.total, net: s.net, vat: s.vat, discount: s.discount, refunds: r.total, refund_count: r.n, expenses: e.total, cost: costKept,
      profit: netKept - costKept - e.total, basket: s.n ? Math.round(s.total / s.n) : 0 };
  };
  const t = sumDay(today0, today0 + DAY);
  const y = sumDay(today0 - DAY, today0);
  const top = all(
    `SELECT MAX(si.name_ar) AS name_ar, MAX(si.name_en) AS name_en, SUM(si.qty) AS qty, SUM(si.line_total) AS total FROM sale_items si JOIN sales s ON s.id=si.sale_id
     WHERE s.status='completed' AND s.ts>=? AND s.ts<? GROUP BY si.product_id ORDER BY total DESC LIMIT 3`, today0, today0 + DAY);
  const hours = all(
    `SELECT CAST(strftime('%H',(ts+${TZ})/1000,'unixepoch') AS INTEGER) AS h, COUNT(*) AS n FROM sales WHERE status='completed' AND ts>=? GROUP BY h ORDER BY n DESC LIMIT 1`, today0 - 29 * DAY);
  out.daily = { day: today, today: t, yesterday: y, top, busiest_hour: hours[0]?.h ?? null,
    change_pct: y.total ? Math.round(((t.total - y.total) / y.total) * 1000) / 10 : null,
    low_stock_count: out.low_stock.length, expiring_count: out.expiring.length,
    open_alerts: alerts.length, receivables: out.receivables };
  const weekSum = sumDay(today0 - 6 * DAY, today0 + DAY);
  const prevWeek = sumDay(today0 - 13 * DAY, today0 - 6 * DAY);
  out.weekly = { ...weekSum, previous: prevWeek.total,
    change_pct: prevWeek.total ? Math.round(((weekSum.total - prevWeek.total) / prevWeek.total) * 1000) / 10 : null };

  // ---------- notifications, filtered by each automation's own settings ----------
  const notes = [];
  const allow = (key, sev) => auto[key].enabled && auto[key].notify && SEVERITY[sev] >= SEVERITY[auto[key].severity_min];
  if (auto.low_stock.enabled) for (const f of out.low_stock.slice(0, 20)) {
    const sev = f.status === 'out' || f.stock <= 0 ? 'critical' : f.status === 'critical' ? 'warn' : 'info';
    if (allow('low_stock', sev)) notes.push({ group: 'low_stock', severity: sev,
      ar: `${f.name_ar}: المخزون ${f.stock}${f.days_left !== null ? ` (يكفي ${f.days_left} يوم)` : ''}`,
      en: `${f.name_en || f.name_ar}: stock ${f.stock}${f.days_left !== null ? ` (${f.days_left} days left)` : ''}`, target: 'inventory' });
  }
  if (auto.expiry.enabled) for (const e of out.expiring.slice(0, 20)) {
    const sev = e.expired ? 'critical' : e.days <= 7 ? 'warn' : 'info';
    if (allow('expiry', sev)) notes.push({ group: 'expiry', severity: sev,
      ar: `${e.name_ar}: ${e.expired ? 'منتهي الصلاحية' : `ينتهي بعد ${e.days} يوم`} (${e.expiry})`,
      en: `${e.name_en || e.name_ar}: ${e.expired ? 'expired' : `expires in ${e.days} days`} (${e.expiry})`, target: 'inventory' });
  }
  if (auto.customer_reminders.enabled && out.customer_reminders.length && allow('customer_reminders', 'info')) {
    notes.push({ group: 'customer_reminders', severity: 'info',
      ar: `${out.customer_reminders.length === 1 ? 'عميل واحد عليه' : `${out.customer_reminders.length} عملاء عليهم`} أرصدة بإجمالي ${sar(out.customer_reminders_total)}`,
      en: `${out.customer_reminders.length} customers owe ${sar(out.customer_reminders_total)} in total`, target: 'customers' });
  }
  if (auto.purchase_suggestions.enabled && out.suggestions.length && allow('purchase_suggestions', 'info')) {
    notes.push({ group: 'purchase_suggestions', severity: 'info',
      ar: `${out.suggestions.length === 1 ? 'صنف واحد يحتاج' : `${out.suggestions.length} أصناف تحتاج`} إعادة طلب بقيمة تقديرية ${sar(out.suggestions_total)}`,
      en: `${out.suggestions.length} products need reordering, about ${sar(out.suggestions_total)}`, target: 'insights' });
  }
  for (const a of alerts) if (allow(a.group, a.severity)) notes.push({ group: a.group, severity: a.severity, ar: a.ar, en: a.en, target: 'insights' });
  if (auto.daily_summary.enabled && auto.daily_summary.notify) notes.push({ group: 'daily_summary', severity: 'info',
    ar: `ملخص اليوم: ${out.daily.today.count} فواتير، المبيعات ${sar(t.total)}، الربح التقريبي ${sar(t.profit)}`,
    en: `Today: ${out.daily.today.count} sales, revenue ${sar(t.total)}, estimated profit ${sar(t.profit)}`, target: 'dashboard' });
  if (auto.sales_report.enabled && auto.sales_report.notify) notes.push({ group: 'sales_report', severity: 'info',
    ar: `تقرير آخر 7 أيام: ${sar(weekSum.total)}${out.weekly.change_pct !== null ? ` (${out.weekly.change_pct}% عن الأسبوع السابق)` : ''}`,
    en: `Last 7 days: ${sar(weekSum.total)}${out.weekly.change_pct !== null ? ` (${out.weekly.change_pct}% vs previous week)` : ''}`, target: 'reports' });
  notes.sort((a, b) => SEVERITY[b.severity] - SEVERITY[a.severity]);
  out.alerts = alerts.filter((a) => auto[a.group]?.enabled);
  out.notifications = notes;
  return out;
}

// ---------- employee sales (Smart Center > Employees) ----------
// The owner picks an employee and sees every completed sale grouped by day and
// branch, with payment methods, refunds and the total of each day. A day can be
// opened to see its invoices one by one. All amounts are in halalas.
const EMP_NAME = "COALESCE(NULLIF(s.employee,''), NULLIF(s.cashier,''), 'owner')";
function payKey(method) {
  const k = String(method || '').toLowerCase();
  if (k === 'mada') return 'card';
  if (k === 'cash' || k === 'card' || k === 'transfer' || k === 'other' || k === 'credit') return k;
  return 'other';
}
function salePaymentMethods(sale, rows) {
  const total = Number(sale.total) || 0;
  const list = Array.isArray(rows) ? rows : [];
  const kept = new Map();
  if (list.length) {
    let paid = 0;
    for (const p of list) {
      const amount = Number(p.amount) || 0;
      if (amount <= 0) continue;
      const key = payKey(p.method);
      kept.set(key, (kept.get(key) || 0) + amount);
      paid += amount;
    }
    // Extra cash handed over for change is not sales money.
    let change = Math.max(0, paid - total);
    if (change > 0 && kept.has('cash')) {
      const cut = Math.min(change, kept.get('cash'));
      if (cut > 0) { kept.set('cash', kept.get('cash') - cut); change -= cut; }
    }
    const paidKept = [...kept.values()].reduce((a, n) => a + n, 0);
    // A credit sale has no payment rows; any unpaid part of a sale is credit.
    if (total > paidKept) kept.set('credit', (kept.get('credit') || 0) + (total - paidKept));
  } else if (total > 0) {
    const key = String(sale.payment || '').toLowerCase() === 'credit' ? 'credit' : payKey(sale.payment);
    kept.set(key, total);
  }
  return [...kept.entries()].filter(([, amount]) => amount > 0).map(([method, amount]) => ({ method, amount }));
}

// One employee's sales with day and branch breakdowns.
// opts.employee = employee name; branchId = branch filter (0 = all); day = YYYY-MM-DD detail;
// from / to = optional YYYY-MM-DD range on the day list (empty = all days).
export function buildEmployeeSales(db, opts = {}, now = Date.now()) {
  const { all } = db;
  const branches = all('SELECT id,name FROM branches ORDER BY id').map((b) => ({ id: Number(b.id), name: b.name }));
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  const nameOfBranch = (id) => branchName.get(Number(id)) || `#${Number(id) || 1}`;

  // Employees come from the staff list and from everyone who already has sales
  // (including the owner and older cashier names).
  const byName = new Map();
  const slot = (name) => {
    if (!byName.has(name)) byName.set(name, {
      name, role: '', branch_id: 0, branch_name: '', active: true,
      sales_count: 0, total: 0, last_ts: 0, branches: [],
    });
    return byName.get(name);
  };
  const salesByEmp = all(`SELECT ${EMP_NAME} AS name, COALESCE(s.branch_id,1) AS branch_id, COUNT(*) AS n,
      COALESCE(SUM(s.total),0) AS total, MAX(s.ts) AS last_ts
    FROM sales s WHERE s.status='completed' AND COALESCE(s.kind,'sale')='sale'
    GROUP BY name, COALESCE(s.branch_id,1)`);
  for (const r of salesByEmp) {
    const e = slot(String(r.name || 'owner'));
    e.sales_count += Number(r.n) || 0;
    e.total += Number(r.total) || 0;
    e.last_ts = Math.max(e.last_ts, Number(r.last_ts) || 0);
    const bid = Number(r.branch_id) || 1;
    if (!e.branches.some((b) => b.id === bid)) e.branches.push({ id: bid, name: nameOfBranch(bid) });
    if (!e.branch_id) e.branch_id = bid;
  }
  for (const r of all('SELECT name, role, branch_id, active FROM employees')) {
    const name = String(r.name || '').trim();
    if (!name) continue;
    if (!r.active && !byName.has(name)) continue;
    const e = slot(name);
    e.role = r.role || '';
    const bid = Number(r.branch_id) || 0;
    if (bid) { e.branch_id = bid; if (!e.branches.some((b) => b.id === bid)) e.branches.push({ id: bid, name: nameOfBranch(bid) }); }
    e.active = !!r.active;
  }
  for (const e of byName.values()) {
    e.branch_name = nameOfBranch(e.branch_id);
    if (!e.branch_id && e.branches.length) e.branch_id = e.branches[0].id;
    if (!e.branches.length && e.branch_id) e.branches = [{ id: e.branch_id, name: e.branch_name }];
  }
  const employees = [...byName.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

  const employee = String(opts.employee || '').trim().slice(0, 100);
  if (!employee) return { employees, branches };
  const branchId = Number(opts.branchId) || 0;
  const dayRe = /^\d{4}-\d{2}-\d{2}$/;
  const day = dayRe.test(String(opts.day || '')) ? String(opts.day) : '';
  const from = dayRe.test(String(opts.from || '')) ? String(opts.from) : '';
  const to = dayRe.test(String(opts.to || '')) ? String(opts.to) : '';
  const where = ["s.status='completed'", "COALESCE(s.kind,'sale')='sale'", `${EMP_NAME}=?`];
  const params = [employee];
  if (branchId) { where.push('COALESCE(s.branch_id,1)=?'); params.push(branchId); }
  if (day) { where.push("date((s.ts+10800000)/1000,'unixepoch')=?"); params.push(day); }
  else {
    if (from) { where.push("date((s.ts+10800000)/1000,'unixepoch')>=?"); params.push(from); }
    if (to) { where.push("date((s.ts+10800000)/1000,'unixepoch')<=?"); params.push(to); }
  }
  const whereSql = where.join(' AND ');
  const sales = all(`SELECT s.id, s.number, s.ts, COALESCE(s.branch_id,1) AS branch_id, s.total, s.net, s.vat, s.discount,
      s.payment, COALESCE(s.change_due,0) AS change_due
    FROM sales s WHERE ${whereSql} ORDER BY s.ts DESC, s.id DESC`, ...params);
  const payRows = all(`SELECT p.sale_id, p.method, p.amount FROM payments p JOIN sales s ON s.id=p.sale_id
    WHERE ${whereSql}`, ...params);
  const paysBySale = new Map();
  for (const p of payRows) {
    if (!paysBySale.has(p.sale_id)) paysBySale.set(p.sale_id, []);
    paysBySale.get(p.sale_id).push(p);
  }
  const refunds = all(`SELECT r.ts, r.total, COALESCE(r.branch_id,1) AS branch_id FROM returns r
    WHERE r.employee=?${branchId ? ' AND COALESCE(r.branch_id,1)=?' : ''}`, ...(branchId ? [employee, branchId] : [employee]));

  const emptyBucket = (b) => ({
    count: 0, total: 0, net: 0, vat: 0, discount: 0,
    cash: 0, card: 0, transfer: 0, other: 0, credit: 0,
    refunds: 0, refund_count: 0,
  });
  const addMoney = (bucket, methods) => {
    for (const m of methods) bucket[m.method] = (bucket[m.method] || 0) + m.amount;
  };
  const buckets = new Map();
  const getBucket = (d, branch) => {
    const key = `${d}|${branch}`;
    if (!buckets.has(key)) buckets.set(key, {
      day: d, branch_id: Number(branch) || 1, branch_name: nameOfBranch(branch), ...emptyBucket(branch),
    });
    return buckets.get(key);
  };
  const detail = [];
  for (const s of sales) {
    const methods = salePaymentMethods(s, paysBySale.get(s.id));
    const d = dayKey(Number(s.ts));
    const bid = Number(s.branch_id) || 1;
    const bucket = getBucket(d, bid);
    bucket.count += 1;
    bucket.total += Number(s.total) || 0;
    bucket.net += Number(s.net) || 0;
    bucket.vat += Number(s.vat) || 0;
    bucket.discount += Number(s.discount) || 0;
    addMoney(bucket, methods);
    if (day) detail.push({
      id: s.id, number: s.number, ts: Number(s.ts), day: d,
      branch_id: bid, branch_name: nameOfBranch(bid), total: Number(s.total) || 0,
      net: Number(s.net) || 0, vat: Number(s.vat) || 0, discount: Number(s.discount) || 0,
      payment: s.payment || '', change_due: Number(s.change_due) || 0, methods,
    });
  }
  for (const r of refunds) {
    const ts = Number(r.ts) || 0;
    const refundDay = dayKey(ts);
    if (day && refundDay !== day) continue;
    if (!day && from && refundDay < from) continue;
    if (!day && to && refundDay > to) continue;
    const bucket = getBucket(refundDay, Number(r.branch_id) || 1);
    bucket.refunds += Number(r.total) || 0;
    bucket.refund_count += 1;
  }

  const days = [...buckets.values()].sort((a, b) => b.day.localeCompare(a.day) || a.branch_name.localeCompare(b.branch_name));
  const summary = emptyBucket(0);
  const branchMap = new Map();
  for (const r of days) {
    for (const k of ['count', 'total', 'net', 'vat', 'discount', 'cash', 'card', 'transfer', 'other', 'credit', 'refunds', 'refund_count']) {
      summary[k] += r[k] || 0;
    }
    if (!branchMap.has(r.branch_id)) branchMap.set(r.branch_id, {
      branch_id: r.branch_id, branch_name: r.branch_name, ...emptyBucket(r.branch_id),
    });
    const b = branchMap.get(r.branch_id);
    for (const k of ['count', 'total', 'net', 'vat', 'discount', 'cash', 'card', 'transfer', 'other', 'credit', 'refunds', 'refund_count']) {
      b[k] += r[k] || 0;
    }
  }
  summary.avg_basket = summary.count ? Math.round(summary.total / summary.count) : 0;
  summary.by_branch = [...branchMap.values()].sort((a, b) => b.total - a.total);
  return {
    employee, branch_id: branchId || null, day: day || null, from: from || null, to: to || null,
    employees, branches, summary, days, sales: day ? detail : undefined,
  };
}

// ---------- assistant ----------
const norm = (s) => String(s || '').toLowerCase().replace(/[\u064B-\u065F\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
const has = (q, words) => words.some((w) => q.includes(norm(w)));

export function askAssistant(db, question, lang = 'ar', now = Date.now()) {
  const { all, one } = db;
  const q = norm(question);
  const ar = lang !== 'en';
  const today0 = startOfDay(now);
  let from = today0; let to = today0 + DAY; let label = ar ? 'اليوم' : 'today';
  if (has(q, ['امس', 'yesterday'])) { from = today0 - DAY; to = today0; label = ar ? 'أمس' : 'yesterday'; }
  else if (has(q, ['اسبوع', 'week', '7 days', '7 ايام'])) { from = today0 - 6 * DAY; label = ar ? 'آخر 7 أيام' : 'the last 7 days'; }
  else if (has(q, ['شهر', 'month', '30'])) { from = today0 - 29 * DAY; label = ar ? 'آخر 30 يوماً' : 'the last 30 days'; }
  else if (has(q, ['سنه', 'year'])) { from = today0 - 364 * DAY; label = ar ? 'آخر سنة' : 'the last year'; }
  const range = [from, to];
  const money = (h) => `${sar(h || 0)} ${ar ? 'ر.س' : 'SAR'}`;
  const reply = (text, rows) => ({ answer: text, rows: rows || [] });
  const periodStats = () => {
    const s = one("SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS total, COALESCE(SUM(net),0) AS net, COALESCE(SUM(vat),0) AS vat, COALESCE(SUM(discount),0) AS discount FROM sales WHERE status='completed' AND ts>=? AND ts<?", ...range);
    const r = one('SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS total, COALESCE(SUM(net),0) AS net, COALESCE(SUM(vat),0) AS vat FROM returns WHERE ts>=? AND ts<?', ...range);
    const e = one('SELECT COALESCE(SUM(amount),0) AS t FROM expenses WHERE ts>=? AND ts<?', ...range);
    const c = one(`SELECT COALESCE(SUM(COALESCE(si.cost, p.cost, 0)*si.qty),0) AS c FROM sale_items si JOIN sales s ON s.id=si.sale_id LEFT JOIN products p ON p.id=si.product_id WHERE s.status='completed' AND s.ts>=? AND s.ts<?`, ...range);
    const rc = one(`SELECT COALESCE(SUM(COALESCE(si.cost, p.cost, 0)*ri.qty),0) AS c FROM return_items ri JOIN returns r ON r.id=ri.return_id
      LEFT JOIN (SELECT sale_id, product_id, SUM(COALESCE(cost,0) * qty) / SUM(qty) AS cost
          FROM sale_items WHERE product_id IS NOT NULL GROUP BY sale_id, product_id) si
        ON si.sale_id=r.sale_id AND si.product_id=ri.product_id LEFT JOIN products p ON p.id=ri.product_id
      WHERE r.ts>=? AND r.ts<?`, ...range);
    const netKept = s.net - Number(r.net || 0);
    const costKept = Math.max(0, Number(c.c || 0) - Number(rc.c || 0));
    const gp = netKept - costKept;
    return { s, r, e, netKept, costKept, gp, profit: gp - e.t };
  };

  if (has(q, ['ملخص', 'summary', 'daily report', 'تقرير اليوم', 'ملخص اليوم'])) {
    const k = periodStats();
    return reply(ar
      ? `ملخص ${label}: المبيعات ${money(k.s.total)} من ${k.s.n} فواتير. صافي المبيعات ${money(k.netKept)}. الربح التقريبي ${money(k.profit)}. المصروفات ${money(k.e.t)}. المرتجعات ${k.r.n} بقيمة ${money(k.r.total)}.`
      : `Summary for ${label}: sales ${money(k.s.total)} from ${k.s.n} invoices. Net sales ${money(k.netKept)}. Estimated profit ${money(k.profit)}. Expenses ${money(k.e.t)}. Refunds ${k.r.n} totalling ${money(k.r.total)}.`,
      [
        [ar ? 'المبيعات' : 'Sales', `${money(k.s.total)} (${k.s.n})`],
        [ar ? 'ضريبة القيمة المضافة' : 'VAT', money(k.s.vat)],
        [ar ? 'الخصومات' : 'Discounts', money(k.s.discount)],
        [ar ? 'صافي الربح التقريبي' : 'Estimated profit', money(k.profit)],
        [ar ? 'متوسط الفاتورة' : 'Average basket', money(k.s.n ? k.s.total / k.s.n : 0)],
      ]);
  }
  if (has(q, ['ضريبه', 'ضريبة', 'vat', 'tax'])) {
    const k = periodStats();
    const netVat = k.s.vat - Number(k.r.vat || 0);
    return reply(ar
      ? `ضريبة القيمة المضافة الصافية ${label}: ${money(netVat)} (ضريبة المبيعات ${money(k.s.vat)} ناقص ضريبة المرتجعات ${money(k.r.vat)}).`
      : `Net VAT for ${label}: ${money(netVat)} (sales VAT ${money(k.s.vat)} minus refund VAT ${money(k.r.vat)}).`,
      [[ar ? 'ضريبة المبيعات' : 'Sales VAT', money(k.s.vat)], [ar ? 'ضريبة المرتجعات' : 'Refund VAT', money(k.r.vat)], [ar ? 'الصافي' : 'Net VAT', money(netVat)]]);
  }
  if (has(q, ['صلاحيه', 'صلاحيت', 'انتهاء', 'ينتهي', 'تنتهي', 'expiry', 'expiration', 'expire', 'expired', 'expiring'])) {
    const ex = buildInsights(db, {}, now).expiring;
    const expired = ex.filter((x) => x.expired).length;
    return reply(ex.length
      ? (ar ? `${ex.length} صنفاً تنتهي صلاحيته قريباً أو انتهت (${expired} منتهي).` : `${ex.length} products are expiring soon or expired (${expired} expired).`)
      : (ar ? 'لا توجد أصناف قريبة من انتهاء الصلاحية.' : 'No products are expiring soon.'),
      ex.slice(0, 8).map((x) => [ar ? x.name_ar : x.name_en || x.name_ar,
        `${x.expiry}${x.expired ? (ar ? ' (منتهي)' : ' (expired)') : (ar ? ` (بعد ${x.days} يوم)` : ` (in ${x.days} days)`)}`]));
  }
  if (has(q, ['قيمه المخزون', 'قيمة المخزون', 'stock value', 'inventory value', 'capital in stock', 'راس المال'])) {
    const p = one("SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN stock>0 THEN stock ELSE 0 END),0) AS units, COALESCE(SUM(CASE WHEN stock>0 THEN stock*cost ELSE 0 END),0) AS cost, COALESCE(SUM(CASE WHEN stock>0 THEN stock*price ELSE 0 END),0) AS retail, COALESCE(SUM(CASE WHEN stock<=low_stock THEN 1 ELSE 0 END),0) AS low FROM products WHERE active=1");
    return reply(ar
      ? `قيمة المخزون: ${money(p.cost)} بالتكلفة و${money(p.retail)} بسعر البيع، ${p.units} وحدة في ${p.n} صنف. أصناف منخفضة: ${p.low}.`
      : `Stock value: ${money(p.cost)} at cost and ${money(p.retail)} at retail, ${p.units} units in ${p.n} products. Low stock: ${p.low}.`,
      [[ar ? 'بالتكلفة' : 'At cost', money(p.cost)], [ar ? 'بسعر البيع' : 'At retail', money(p.retail)], [ar ? 'الوحدات' : 'Units', String(p.units)]]);
  }
  if (has(q, ['مشتريات', 'مشترياتنا', 'purchases', 'purchase total', 'how much did we buy'])) {
    const p = one('SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS t, COALESCE(SUM(paid),0) AS paid FROM purchases WHERE ts>=? AND ts<?', ...range);
    const due = Math.max(0, p.t - p.paid);
    return reply(ar
      ? `المشتريات ${label}: ${money(p.t)} في ${p.n} عملية شراء. المدفوع ${money(p.paid)} والمتبقي ${money(due)}.`
      : `Purchases for ${label}: ${money(p.t)} across ${p.n} purchases. Paid ${money(p.paid)}, unpaid ${money(due)}.`,
      [[ar ? 'الإجمالي' : 'Total', money(p.t)], [ar ? 'المدفوع' : 'Paid', money(p.paid)], [ar ? 'المتبقي' : 'Unpaid', money(due)]]);
  }
  if (has(q, ['كم علينا للموردين', 'رصيد الموردين', 'مستحقات الموردين', 'supplier balance', 'supplier balances', 'owe suppliers', 'what do we owe suppliers'])) {
    const rows = all('SELECT name, balance FROM suppliers WHERE active=1 AND balance>0 ORDER BY balance DESC LIMIT 8');
    const tot = one('SELECT COALESCE(SUM(balance),0) AS t FROM suppliers WHERE active=1 AND balance>0').t;
    return reply(ar ? `مستحقات الموردين: ${money(tot)}.` : `Supplier balances owed: ${money(tot)}.`, rows.map((c) => [c.name, money(c.balance)]));
  }
  if (has(q, ['افضل العملاء', 'افضل عميل', 'اكثر العملاء', 'افضل زبائن', 'top customer', 'top customers', 'best customer', 'best customers', 'who buys most'])) {
    const rows = all(`SELECT c.name, COUNT(*) AS n, COALESCE(SUM(s.total),0) AS t FROM sales s JOIN customers c ON c.id=s.customer_id
      WHERE s.status='completed' AND s.customer_id IS NOT NULL AND s.ts>=? AND s.ts<? GROUP BY s.customer_id ORDER BY t DESC LIMIT 8`, ...range);
    return reply(rows.length ? (ar ? `أفضل العملاء ${label}:` : `Top customers for ${label}:`) : (ar ? 'لا توجد مبيعات مرتبطة بعملاء في هذه الفترة.' : 'No customer sales in that period.'),
      rows.map((x) => [x.name, `${x.n} / ${money(x.t)}`]));
  }
  if (has(q, ['عدد العملاء', 'كم عميل', 'عدد الزبائن', 'how many customers', 'customer count'])) {
    const c = one('SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN balance>0 THEN 1 ELSE 0 END),0) AS owing, COALESCE(SUM(CASE WHEN balance>0 THEN balance ELSE 0 END),0) AS due FROM customers WHERE active=1');
    return reply(ar ? `العملاء: ${c.n} عميل، منهم ${c.owing} عليهم أرصدة بإجمالي ${money(c.due)}.` : `Customers: ${c.n}; ${c.owing} have balances totalling ${money(c.due)}.`);
  }
  if (has(q, ['فرق الصندوق', 'فروقات الصندوق', 'عجز الصندوق', 'cash difference', 'register diff', 'register gap', 'over short', 'overshort'])) {
    const s = one("SELECT COUNT(*) AS n, COALESCE(SUM(difference),0) AS d FROM cash_sessions WHERE status='closed' AND closed_at>=? AND closed_at<?", ...range);
    const rows = all("SELECT employee, closed_at, difference FROM cash_sessions WHERE status='closed' AND closed_at>=? AND closed_at<? ORDER BY closed_at DESC LIMIT 8", ...range);
    return reply(ar ? `فرق الصندوق ${label}: ${money(s.d)} من ${s.n} صندوق مغلق.` : `Register difference for ${label}: ${money(s.d)} across ${s.n} closed registers.`,
      rows.map((x) => [`${x.employee || '-'} · ${dayKey(x.closed_at)}`, money(x.difference)]));
  }

  if (has(q, ['اكبر فاتوره', 'اكبر فاتورة', 'اعلى فاتوره', 'اعلى فاتورة', 'biggest sale', 'biggest invoice', 'largest invoice', 'largest sale', 'highest invoice'])) {
    const r = one("SELECT number, total FROM sales WHERE status='completed' AND ts>=? AND ts<? ORDER BY total DESC LIMIT 1", ...range);
    return reply(r ? (ar ? `أكبر فاتورة ${label}: ${money(r.total)} (${r.number}).` : `Largest invoice for ${label}: ${money(r.total)} (${r.number}).`) : (ar ? 'لا توجد فواتير في هذه الفترة.' : 'No invoices in that period.'));
  }
  if (has(q, ['اكثر ربح', 'اربح منتج', 'اكثر المنتجات ربحا', 'هامش الربح', 'most profit', 'most profitable', 'profit margin', 'highest margin', 'profitable products'])) {
    const rows = all(`SELECT si.name_ar, si.name_en, SUM(si.line_total) AS t, SUM(COALESCE(si.cost, p.cost, 0) * si.qty) AS cost FROM sale_items si JOIN sales s ON s.id=si.sale_id
      LEFT JOIN products p ON p.id=si.product_id WHERE s.status='completed' AND s.ts>=? AND s.ts<? GROUP BY si.product_id
      ORDER BY (SUM(si.line_total) - SUM(COALESCE(si.cost, p.cost, 0) * si.qty)) DESC LIMIT 8`, ...range);
    return reply(rows.length ? (ar ? `أكثر المنتجات ربحاً ${label} (بعد خصم التكلفة):` : `Most profitable products for ${label} (sales minus cost):`)
      : (ar ? 'لا توجد مبيعات في هذه الفترة.' : 'No sales in that period.'),
      rows.map((x) => { const profit = Number(x.t || 0) - Number(x.cost || 0); const pct = x.t ? Math.round((profit / x.t) * 1000) / 10 : 0;
        return [ar ? x.name_ar : x.name_en || x.name_ar, `${money(profit)} (${pct}%)`]; }));
  }
  if (has(q, ['عدد الاصناف', 'كم صنف', 'كم منتج', 'عدد المنتجات', 'how many products', 'product count', 'how many items'])) {
    const p = one('SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN active=1 THEN 1 ELSE 0 END),0) AS active FROM products');
    return reply(ar ? `الأصناف: ${p.n} صنفاً، منها ${p.active} نشط.` : `Products: ${p.n} in total, ${p.active} active.`);
  }
  if (has(q, ['بدون باركود', 'no barcode', 'missing barcode', 'without barcode'])) {
    const r = all("SELECT name_ar, name_en FROM products WHERE active=1 AND (barcode IS NULL OR TRIM(barcode)='') ORDER BY name_ar LIMIT 8");
    const n = one("SELECT COUNT(*) AS n FROM products WHERE active=1 AND (barcode IS NULL OR TRIM(barcode)='')").n;
    return reply(ar ? `${n} صنفاً بدون باركود.` : `${n} products have no barcode.`, r.map((x) => [ar ? x.name_ar : x.name_en || x.name_ar, '-']));
  }
  if (has(q, ['بدون تكلفه', 'بدون تكلفة', 'no cost', 'missing cost', 'without cost', 'zero cost'])) {
    const r = all('SELECT name_ar, name_en FROM products WHERE active=1 AND (cost IS NULL OR cost<=0) ORDER BY name_ar LIMIT 8');
    const n = one('SELECT COUNT(*) AS n FROM products WHERE active=1 AND (cost IS NULL OR cost<=0)').n;
    return reply(ar ? `${n} صنفاً بدون تكلفة. راجع التكلفة ليصبح الربح دقيقاً.` : `${n} products have no cost. Add costs to get accurate profit figures.`, r.map((x) => [ar ? x.name_ar : x.name_en || x.name_ar, '-']));
  }
  if (has(q, ['افضل يوم', 'اكثر يوم', 'best day', 'busiest day', 'top day'])) {
    const r = one(`SELECT strftime('%Y-%m-%d', (ts+${TZ})/1000, 'unixepoch') AS d, COALESCE(SUM(total),0) AS t, COUNT(*) AS n
      FROM sales WHERE status='completed' AND ts>=? AND ts<? GROUP BY d ORDER BY t DESC LIMIT 1`, ...range);
    return reply(r ? (ar ? `أفضل يوم ${label}: ${r.d} بمبيعات ${money(r.t)} من ${r.n} فواتير.` : `Best day for ${label}: ${r.d} with ${money(r.t)} from ${r.n} invoices.`) : (ar ? 'لا توجد مبيعات في هذه الفترة.' : 'No sales in that period.'));
  }
  if (has(q, ['مقارن', 'قارن', 'compare', 'comparison', 'عن الاسبوع السابق', 'vs last week', 'last week vs'])) {
    const w = buildInsights(db, {}, now).weekly;
    return reply(ar ? `مقارنة الأسابيع: آخر 7 أيام ${money(w.total)}، والأسبوع السابق ${money(w.previous)}${w.change_pct === null ? '.' : ` (${w.change_pct >= 0 ? '+' : ''}${w.change_pct}%).`}`
      : `Week comparison: last 7 days ${money(w.total)} against ${money(w.previous)} the week before${w.change_pct === null ? '.' : ` (${w.change_pct >= 0 ? '+' : ''}${w.change_pct}%).`}`);
  }
  if (has(q, ['نفد', 'نفذ', 'خلص المخزون', 'out of stock', 'sold out', 'zero stock'])) {
    const r = all('SELECT name_ar, name_en FROM products WHERE active=1 AND stock<=0 ORDER BY name_ar LIMIT 10');
    const n = one('SELECT COUNT(*) AS n FROM products WHERE active=1 AND stock<=0').n;
    return reply(ar ? (n ? `${n} صنفاً نفد مخزونه:` : 'لا توجد أصناف نفد مخزونها.') : (n ? `${n} products are out of stock:` : 'No products are out of stock.'),
      r.map((x) => [ar ? x.name_ar : x.name_en || x.name_ar, '0']));
  }
  if (has(q, ['ربح', 'profit', 'margin', 'هامش'])) {
    const s = one("SELECT COALESCE(SUM(net),0) AS net FROM sales WHERE status='completed' AND ts>=? AND ts<?", ...range);
    const c = one(`SELECT COALESCE(SUM(COALESCE(si.cost, p.cost, 0)*si.qty),0) AS c FROM sale_items si JOIN sales s ON s.id=si.sale_id LEFT JOIN products p ON p.id=si.product_id WHERE s.status='completed' AND s.ts>=? AND s.ts<?`, ...range);
    const e = one('SELECT COALESCE(SUM(amount),0) AS t FROM expenses WHERE ts>=? AND ts<?', ...range);
    const rn = one('SELECT COALESCE(SUM(net),0) AS net FROM returns WHERE ts>=? AND ts<?', ...range);
    const rc = one(`SELECT COALESCE(SUM(COALESCE(si.cost, p.cost, 0)*ri.qty),0) AS c FROM return_items ri JOIN returns r ON r.id=ri.return_id
      LEFT JOIN (SELECT sale_id, product_id, SUM(COALESCE(cost,0) * qty) / SUM(qty) AS cost
          FROM sale_items WHERE product_id IS NOT NULL GROUP BY sale_id, product_id) si
        ON si.sale_id=r.sale_id AND si.product_id=ri.product_id LEFT JOIN products p ON p.id=ri.product_id
      WHERE r.ts>=? AND r.ts<?`, ...range);
    const netKept = s.net - Number(rn.net || 0);
    const costKept = Math.max(0, Number(c.c || 0) - Number(rc.c || 0));
    const gp = netKept - costKept;
    return reply(ar ? `الربح التقريبي ${label}: ${money(gp - e.t)} (مبيعات صافية ${money(netKept)} - تكلفة ${money(costKept)} - مصروفات ${money(e.t)}).`
      : `Estimated profit for ${label}: ${money(gp - e.t)} (net sales ${money(netKept)} minus cost ${money(costKept)} minus expenses ${money(e.t)}).`);
  }
  if (has(q, ['خصم', 'خصومات', 'discount', 'discounts'])) {
    const k = periodStats();
    const count = one("SELECT COUNT(*) AS n FROM sales WHERE status='completed' AND discount>0 AND ts>=? AND ts<?", ...range).n;
    const gross = one("SELECT COALESCE(SUM(gross),0) AS g FROM sales WHERE status='completed' AND ts>=? AND ts<?", ...range).g || 0;
    const pct = gross ? Math.round((k.s.discount / gross) * 1000) / 10 : 0;
    return reply(ar ? `الخصومات ${label}: ${money(k.s.discount)} على ${count} فاتورة (${pct}% من إجمالي المبيعات).`
      : `Discounts for ${label}: ${money(k.s.discount)} on ${count} invoices (${pct}% of gross sales).`);
  }
  if (has(q, ['عدد الفواتير', 'كم فاتوره', 'كم فاتورة', 'how many invoices', 'invoice count', 'number of invoices', 'transactions', 'عدد العمليات'])) {
    const k = periodStats();
    return reply(ar ? `عدد الفواتير ${label}: ${k.s.n} فاتورة بإجمالي ${money(k.s.total)}، ومتوسط الفاتورة ${money(k.s.n ? k.s.total / k.s.n : 0)}.`
      : `Invoices for ${label}: ${k.s.n} invoices totalling ${money(k.s.total)}, average basket ${money(k.s.n ? k.s.total / k.s.n : 0)}.`);
  }
  if (has(q, ['مصروف', 'expense'])) {
    const e = all('SELECT category, SUM(amount) AS t FROM expenses WHERE ts>=? AND ts<? GROUP BY category ORDER BY t DESC LIMIT 5', ...range);
    const tot = e.reduce((a, r) => a + r.t, 0);
    return reply(ar ? `مصروفات ${label}: ${money(tot)}.` : `Expenses for ${label}: ${money(tot)}.`, e.map((r) => [r.category || '-', money(r.t)]));
  }
  if (has(q, ['مرتجع', 'استرجاع', 'refund', 'return'])) {
    const r = one('SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS t FROM returns WHERE ts>=? AND ts<?', ...range);
    return reply(ar ? `المرتجعات ${label}: ${r.n} بقيمة ${money(r.t)}.` : `Refunds for ${label}: ${r.n} totalling ${money(r.t)}.`);
  }
  if (has(q, ['اكثر مبيعا', 'اكثر المنتجات مبيعا', 'اكثر الاصناف مبيعا', 'الاكثر مبيعا', 'الاكثر', 'افضل منتج', 'best sell', 'top product', 'top sell', 'best product', 'most sold'])) {
    const r = all(`SELECT si.name_ar, si.name_en, SUM(si.qty) AS qty, SUM(si.line_total) AS t FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE s.status='completed' AND s.ts>=? AND s.ts<? GROUP BY si.product_id ORDER BY t DESC LIMIT 5`, ...range);
    return reply(r.length ? (ar ? `أكثر المنتجات مبيعاً ${label}:` : `Best selling products for ${label}:`) : (ar ? 'لا توجد مبيعات في هذه الفترة.' : 'No sales in that period.'),
      r.map((x) => [ar ? x.name_ar : x.name_en || x.name_ar, `${x.qty} / ${money(x.t)}`]));
  }
  if (has(q, ['راكد', 'اقل مبيع', 'slow', 'dead stock', 'worst', 'not selling'])) {
    const r = all(`SELECT p.name_ar, p.name_en, p.stock FROM products p WHERE p.active=1 AND p.stock>0 AND p.id NOT IN (SELECT DISTINCT si.product_id FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE s.ts>=?) ORDER BY p.stock DESC LIMIT 8`, today0 - 29 * DAY);
    return reply(ar ? 'منتجات لم تُبع خلال 30 يوماً:' : 'Products with no sales in 30 days:', r.map((x) => [ar ? x.name_ar : x.name_en || x.name_ar, String(x.stock)]));
  }
  if (has(q, ['نقص', 'ناقص', 'low stock', 'shortage', 'running out', 'out of stock', 'ينتهي المخزون', 'اعاده طلب', 'reorder', 'اطلب', 'purchase', 'شراء'])) {
    const ins = buildInsights(db, {}, now);
    const rows = ins.suggestions.slice(0, 8).map((f) => [ar ? f.name_ar : f.name_en || f.name_ar, `${ar ? 'اطلب' : 'order'} ${f.suggest}`]);
    return reply(rows.length ? (ar ? `${ins.suggestions.length} أصناف تحتاج إعادة طلب:` : `${ins.suggestions.length} products need reordering:`) : (ar ? 'المخزون كافٍ حالياً.' : 'Stock is sufficient right now.'), rows);
  }
  if (has(q, ['دين', 'مدين', 'اجل', 'رصيد العملاء', 'owe', 'debt', 'receivable', 'credit customers'])) {
    const r = all('SELECT name, balance FROM customers WHERE active=1 AND balance>0 ORDER BY balance DESC LIMIT 8');
    const tot = r.reduce((a, c) => a + c.balance, 0);
    return reply(ar ? `إجمالي أرصدة العملاء المستحقة: ${money(tot)}.` : `Customer balances owed: ${money(tot)}.`, r.map((c) => [c.name, money(c.balance)]));
  }
  if (has(q, ['كاشير', 'موظف', 'employee', 'cashier', 'staff'])) {
    const r = all(`SELECT cashier, COUNT(*) AS n, SUM(total) AS t FROM sales WHERE status='completed' AND ts>=? AND ts<? GROUP BY cashier ORDER BY t DESC LIMIT 8`, ...range);
    return reply(ar ? `أداء الموظفين ${label}:` : `Staff performance for ${label}:`, r.map((x) => [x.cashier || '-', `${x.n} / ${money(x.t)}`]));
  }
  if (has(q, ['نقد', 'بطاق', 'شبكه', 'مدى', 'cash', 'card', 'payment', 'دفع'])) {
    const r = all(`SELECT p.method, SUM(p.amount) AS t FROM payments p JOIN sales s ON s.id=p.sale_id WHERE s.status='completed' AND s.ts>=? AND s.ts<? GROUP BY p.method ORDER BY t DESC`, ...range);
    return reply(ar ? `طرق الدفع ${label}:` : `Payment methods for ${label}:`, r.map((x) => [x.method, money(x.t)]));
  }
  if (has(q, ['ساعه', 'وقت الذروه', 'busiest', 'peak', 'hour'])) {
    const r = one(`SELECT CAST(strftime('%H',(ts+${TZ})/1000,'unixepoch') AS INTEGER) AS h, COUNT(*) AS n FROM sales WHERE status='completed' AND ts>=? GROUP BY h ORDER BY n DESC LIMIT 1`, today0 - 29 * DAY);
    return reply(r ? (ar ? `أكثر ساعة ازدحاماً: ${r.h}:00 (${r.n} فواتير خلال 30 يوماً).` : `Busiest hour: ${r.h}:00 (${r.n} sales in 30 days).`) : (ar ? 'لا توجد بيانات.' : 'No data yet.'));
  }
  if (has(q, ['متوسط', 'average', 'basket'])) {
    const r = one("SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS t FROM sales WHERE status='completed' AND ts>=? AND ts<?", ...range);
    return reply(ar ? `متوسط الفاتورة ${label}: ${money(r.n ? r.t / r.n : 0)} من ${r.n} فواتير.` : `Average basket for ${label}: ${money(r.n ? r.t / r.n : 0)} across ${r.n} sales.`);
  }
  if (has(q, ['مبيعات', 'sales', 'revenue', 'ايراد', 'دخل', 'كم بعنا', 'sold', 'income'])) {
    const r = one("SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS t FROM sales WHERE status='completed' AND ts>=? AND ts<?", ...range);
    return reply(ar ? `مبيعات ${label}: ${money(r.t)} من ${r.n} فواتير.` : `Sales for ${label}: ${money(r.t)} from ${r.n} invoices.`);
  }
  return reply(ar
    ? 'جرب سؤالاً مثل: ملخص اليوم؟ كم الضريبة هذا الشهر؟ كم عدد الفواتير اليوم؟ ما الخصومات هذا الأسبوع؟ ما قيمة المخزون؟ ما الأصناف التي تنتهي صلاحيتها؟ كم علينا للموردين؟ أفضل العملاء هذا الشهر؟ كم المشتريات هذا الشهر؟ فرق الصندوق هذا الأسبوع؟ أكبر فاتورة اليوم؟ ما أكثر المنتجات ربحاً؟ ما الأصناف التي نفدت؟ ما الأصناف بدون باركود؟ قارن الأسبوع بالأسبوع الماضي؟'
    : 'Try a question such as: Today summary? How much VAT this month? How many invoices today? What discounts this week? What is the stock value? Which products are expiring? What do we owe suppliers? Top customers this month? Purchases this month? Register difference this week? Largest invoice today? Most profitable products? Which products are out of stock? Which products have no barcode? Compare this week with last week?');
}
