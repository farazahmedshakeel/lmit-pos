// Operational alerts: manager notifications for low stock, failed payments,
// printer failures, unusual discounts, excessive refunds and register
// discrepancies. Events are recorded by the POS worker; low stock is also
import { UI_BN, UI_UR } from './i18n-extra.js';
// evaluated live from the current product list.

export function initAlerts({ state, api, toast, openModal, closeModal, sar, can, esc, render, navigate }) {
  const ar = () => state.lang === 'ar';
  const L = (a, e, b, u) => (ar() ? a : (state.lang === 'bn' ? (b || UI_BN[e] || e) : state.lang === 'ur' ? (u || UI_UR[e] || e) : e));
  const stateKey = 'alertsData';
  // The store logo is kept on this computer only. Saving alert settings must
  // not drop it from memory until the next data load.
  const keepLocalLogo = (settings) => {
    const logo = state.settings?.seller?.logo;
    if (settings?.seller && logo && !settings.seller.logo) settings.seller.logo = logo;
    return settings;
  };

  async function load() {
    if (state.onlineReadOnly) return;
    if (!state.authed || !can('reports.view') || (!window.snsDesktop && !navigator.onLine)) { paintBadge(); return; }
    try { state[stateKey] = await api('GET', '/api/alerts'); } catch { /* keep last known */ }
    paintBadge();
  }
  function unread() {
    const d = state[stateKey] || {};
    return (d.alerts || []).filter((a) => a.status !== 'read').length + (d.low_stock || []).length;
  }
  function paintBadge() {
    const b = document.getElementById('alerts-badge');
    if (!b) return;
    const n = unread();
    b.textContent = n > 99 ? '99+' : String(n);
    b.hidden = n === 0;
  }
  function bellHtml() {
    if (!can('reports.view')) return '';
    const n = unread();
    return `<button class="ghost alerts-btn" id="alerts-btn" type="button">${L('التنبيهات', 'Alerts')}<span class="alerts-badge" id="alerts-badge" ${n ? '' : 'hidden'}>${n > 99 ? '99+' : n}</span></button>`;
  }
  const TYPE_LABEL = {
    low_stock: ['مخزون منخفض', 'Low stock'],
    payment_failed: ['فشل دفع', 'Payment failed'],
    printer_failed: ['فشل طابعة', 'Printer failure'],
    unusual_discount: ['خصم غير معتاد', 'Unusual discount'],
    excessive_refund: ['مرتجعات كثيرة', 'Excessive refunds'],
    register_discrepancy: ['فرق في الصندوق', 'Register discrepancy'],
  };
  function timeText(ts) { return new Date(ts).toLocaleString(ar() ? 'ar-SA' : 'en-GB'); }
  async function markRead(id) {
    try { await api('POST', `/api/alerts/${id}/read`, {}); } catch (e) { toast(e.message, true); }
    await load(); openPanel();
  }
  async function markAll() {
    try { await api('POST', '/api/alerts/read-all', {}); toast(L('تم تعليم التنبيهات كمقروءة', 'All alerts marked as read')); } catch (e) { toast(e.message, true); }
    await load(); openPanel();
  }
  function openPanel() {
    const d = state[stateKey] || { alerts: [], low_stock: [] };
    const rows = (d.alerts || []).map((a) => `<div class="alert-row ${esc(a.severity || 'warn')}${a.status === 'read' ? ' read' : ''}">
      <div class="grow">
        <div class="alert-head"><span class="sm-chip ${a.severity === 'critical' ? 'bad' : a.severity === 'warn' ? 'warn' : 'info'}">${esc(ar() ? (TYPE_LABEL[a.type]?.[0] || a.type) : (TYPE_LABEL[a.type]?.[1] || a.type))}</span>
        <small class="muted">${esc(timeText(a.ts))}</small></div>
        <b>${esc(a.title || '')}</b>
        ${a.detail ? `<div class="muted">${esc(a.detail)}</div>` : ''}
      </div>
      ${a.status !== 'read' ? `<button class="btn line sm" data-alert-read="${a.id}">${L('مقروء', 'Mark read')}</button>` : ''}
    </div>`).join('');
    const low = (d.low_stock || []).map((p) => `<div class="alert-row warn">
      <div class="grow"><div class="alert-head"><span class="sm-chip warn">${L('مخزون منخفض', 'Low stock')}</span></div>
      <b>${esc(state.lang === 'ar' ? (p.name_ar || p.name_en) : (p.name_en || p.name_ar))}</b>
      <div class="muted">${L('المخزون', 'Stock')}: ${p.stock} · ${L('حد التنبيه', 'Alert level')}: ${p.low_stock}</div></div>
      <button class="btn line sm" data-alert-go="inventory">${L('فتح', 'Open')}</button></div>`).join('');
    const settings = state.settings.alerts || {};
    openModal(`<h2>${L('التنبيهات التشغيلية', 'Operational alerts')}</h2>
      <p class="muted" style="font-size:12.5px">${L('تنبيهات للمدراء عن المخزون والمدفوعات والطابعات والخصومات والمرتجعات وفروقات الصندوق.', 'Notifications for managers about stock, payments, printers, discounts, refunds and register differences.')}</p>
      <div class="alerts-list">
        ${low}${rows || (low ? '' : `<p class="muted">${L('لا توجد تنبيهات.', 'No alerts.')}</p>`)}
      </div>
      <details class="advanced" style="margin-top:10px"><summary>${L('حدود التنبيه', 'Alert thresholds')}</summary>
        <div class="settings-form-grid">
          <label class="field"><span>${L('خصم غير معتاد إذا تجاوز %', 'Unusual discount above %')}</span><input type="number" min="0" max="100" id="al-disc-pct" value="${Number(settings.discount_pct ?? 15)}"></label>
          <label class="field"><span>${L('مرتجع كبير إذا تجاوز (ر.س)', 'Large refund above (SAR)')}</span><input type="number" min="0" step="0.5" id="al-refund-amt" value="${(Number(settings.refund_amount ?? 50000) / 100).toFixed(2)}"></label>
          <label class="field"><span>${L('عدد المرتجعات اليومية الأقصى', 'Max refunds per day')}</span><input type="number" min="0" id="al-refund-count" value="${Number(settings.refund_count ?? 3)}"></label>
          <label class="field"><span>${L('فرق الصندوق المسموح (ر.س)', 'Allowed register difference (SAR)')}</span><input type="number" min="0" step="0.5" id="al-cash-diff" value="${(Number(settings.cash_diff ?? 2000) / 100).toFixed(2)}"></label>
        </div>
        <div class="row" style="gap:12px;flex-wrap:wrap;margin:6px 0">
          ${[['low_stock', 'المخزون', 'Low stock'], ['payment_failed', 'فشل الدفع', 'Failed payments'], ['printer_failed', 'فشل الطابعة', 'Printer failures'], ['unusual_discount', 'الخصومات', 'Unusual discounts'], ['excessive_refund', 'المرتجعات', 'Excessive refunds'], ['register_discrepancy', 'فروقات الصندوق', 'Register differences']].map(([k, a, e]) => `<label class="row"><input type="checkbox" data-alert-flag="${k}" ${settings[k] !== false ? 'checked' : ''}> <span>${L(a, e)}</span></label>`).join('')}
        </div>
        <button class="btn sm" id="al-save">${L('حفظ الحدود', 'Save thresholds')}</button>
      </details>
      <div class="row" style="margin-top:14px">
        <button class="btn line grow" id="al-read-all">${L('تعليم الكل كمقروء', 'Mark all read')}</button>
        <button class="btn grow" id="al-close">${L('إغلاق', 'Close')}</button>
      </div>`);
    document.getElementById('al-close').addEventListener('click', closeModal);
    document.getElementById('al-read-all').addEventListener('click', markAll);
    document.querySelectorAll('[data-alert-read]').forEach((b) => b.addEventListener('click', () => markRead(Number(b.dataset.alertRead))));
    document.querySelectorAll('[data-alert-go]').forEach((b) => b.addEventListener('click', () => {
      closeModal();
      if (navigate) navigate(b.dataset.alertGo); else { state.view = b.dataset.alertGo; render(); }
    }));
    document.getElementById('al-save')?.addEventListener('click', async () => {
      const alerts = {
        discount_pct: Math.max(0, Math.min(100, Number(document.getElementById('al-disc-pct').value) || 0)),
        refund_amount: Math.round((Number(document.getElementById('al-refund-amt').value) || 0) * 100),
        refund_count: Math.max(0, Math.round(Number(document.getElementById('al-refund-count').value) || 0)),
        cash_diff: Math.round((Number(document.getElementById('al-cash-diff').value) || 0) * 100),
      };
      document.querySelectorAll('[data-alert-flag]').forEach((c) => { alerts[c.dataset.alertFlag] = c.checked; });
      try {
        const res = await api('PUT', '/api/settings', { alerts });
        state.settings = keepLocalLogo(res.settings);
        toast(L('تم حفظ حدود التنبيه', 'Alert thresholds saved'));
        closeModal();
      } catch (e) { toast(e.message, true); }
    });
  }
  function wireBell() {
    document.getElementById('alerts-btn')?.addEventListener('click', async () => {
      await load();
      openPanel();
    });
    paintBadge();
  }
  function settingsCard() {
    const s = state.settings.alerts || {};
    return `<div class="card">
      <h2>${L('التنبيهات التشغيلية', 'Operational alerts')}</h2>
      <p class="muted" style="font-size:12px">${L('ينبه النظام المدراء عند انخفاض المخزون أو فشل الدفع أو فشل الطابعة أو الخصومات غير المعتادة أو المرتجعات الكثيرة أو فروقات الصندوق.', 'Managers are notified about low stock, failed payments, printer failures, unusual discounts, excessive refunds and register differences.')}</p>
      <div class="row" style="gap:12px;flex-wrap:wrap;margin:6px 0">
        ${[['low_stock', 'المخزون', 'Low stock'], ['payment_failed', 'فشل الدفع', 'Failed payments'], ['printer_failed', 'فشل الطابعة', 'Printer failures'], ['unusual_discount', 'الخصومات', 'Unusual discounts'], ['excessive_refund', 'المرتجعات', 'Excessive refunds'], ['register_discrepancy', 'فروقات الصندوق', 'Register differences']].map(([k, a, e]) => `<label class="row"><input type="checkbox" data-alertcfg-flag="${k}" ${s[k] !== false ? 'checked' : ''}> <span>${L(a, e)}</span></label>`).join('')}
      </div>
      <div class="settings-form-grid">
        <label class="field"><span>${L('خصم غير معتاد إذا تجاوز %', 'Unusual discount above %')}</span><input type="number" min="0" max="100" id="alertcfg-disc" value="${Number(s.discount_pct ?? 15)}"></label>
        <label class="field"><span>${L('مرتجع كبير إذا تجاوز (ر.س)', 'Large refund above (SAR)')}</span><input type="number" min="0" step="0.5" id="alertcfg-refund" value="${(Number(s.refund_amount ?? 50000) / 100).toFixed(2)}"></label>
        <label class="field"><span>${L('عدد المرتجعات اليومية الأقصى', 'Max refunds per day')}</span><input type="number" min="0" id="alertcfg-refund-count" value="${Number(s.refund_count ?? 3)}"></label>
        <label class="field"><span>${L('فرق الصندوق المسموح (ر.س)', 'Allowed register difference (SAR)')}</span><input type="number" min="0" step="0.5" id="alertcfg-cash" value="${(Number(s.cash_diff ?? 2000) / 100).toFixed(2)}"></label>
      </div>
      <button class="btn" id="alertcfg-save" style="margin-top:8px">${L('حفظ التنبيهات', 'Save alerts')}</button>
    </div>`;
  }
  function wireSettingsCard() {
    document.getElementById('alertcfg-save')?.addEventListener('click', async () => {
      const alerts = {
        discount_pct: Math.max(0, Math.min(100, Number(document.getElementById('alertcfg-disc').value) || 0)),
        refund_amount: Math.round((Number(document.getElementById('alertcfg-refund').value) || 0) * 100),
        refund_count: Math.max(0, Math.round(Number(document.getElementById('alertcfg-refund-count').value) || 0)),
        cash_diff: Math.round((Number(document.getElementById('alertcfg-cash').value) || 0) * 100),
      };
      document.querySelectorAll('[data-alertcfg-flag]').forEach((c) => { alerts[c.dataset.alertcfgFlag] = c.checked; });
      try {
        const res = await api('PUT', '/api/settings', { alerts });
        state.settings = keepLocalLogo(res.settings);
        toast(L('تم حفظ إعدادات التنبيهات', 'Alert settings saved'));
        await load();
        render();
      } catch (e) { toast(e.message, true); }
    });
  }

  return { load, bellHtml, wireBell, settingsCard, wireSettingsCard, openPanel, paintBadge, unread };
}
