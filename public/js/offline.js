// Offline sales queue. A sale made without internet is kept on this device and sent
// to the store when the connection returns. Each sale has a reference so it can never
// be recorded twice.
import { connectionStatus } from './friendly.js';
import { UI_BN, UI_UR } from './i18n-extra.js';
// Each store link keeps its own queue, so a sale queued in one store is never
// sent to another store that is open in the same browser.
const scope = (() => {
  try { const m = /^\/s\/([a-z0-9][a-z0-9-]{1,40})(\/|$)/i.exec(location.pathname); return m ? `_${m[1].toLowerCase()}` : ''; }
  catch { return ''; }
})();
const QUEUE = `pos_offline_queue${scope}`;
const FAILED = `pos_offline_failed${scope}`;
const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch { return []; } };
const write = (k, v) => localStorage.setItem(k, JSON.stringify(v));

export const newRef = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
export const pendingCount = () => read(QUEUE).length;
export const failedList = () => read(FAILED);
export const enqueue = (entry) => { const q = read(QUEUE); q.push(entry); write(QUEUE, q); };

export function initOffline({ state, api, toast, render, loadData, openModal, closeModal, sar, esc }) {
  const ar = () => state.lang === 'ar';
  const L = (a, e, b, u) => (ar() ? a : (state.lang === 'bn' ? (b || UI_BN[e] || e) : state.lang === 'ur' ? (u || UI_UR[e] || e) : e));
  let flushing = false;
  let pill = document.getElementById('net-pill');
  if (!pill) {
    pill = document.createElement('button');
    pill.id = 'net-pill'; pill.type = 'button'; pill.hidden = true;
    document.body.appendChild(pill);
  }
  // The Windows app sells and queues to its own local server, so the browser
  // internet flag must not stop its sales from syncing.
  const browserOffline = () => !window.snsDesktop && !navigator.onLine;
  const paint = () => {
    const n = pendingCount(); const f = failedList().length; const off = browserOffline();
    pill.hidden = !(off || n || f);
    pill.className = f ? 'bad' : off ? 'warn' : 'ok';
    pill.title = L('حالة الاتصال والمزامنة', 'Connection and sync status');
    pill.textContent = connectionStatus({ online: !off, pending: n, failed: f }, state.lang);
  };
  async function flush() {
    if (flushing || !state.authed || browserOffline()) { paint(); return; }
    flushing = true;
    let sent = 0;
    try {
      for (;;) {
        const q = read(QUEUE);
        if (!q.length) break;
        const item = q[0];
        try {
          await api('POST', '/api/sales', item.body);
          sent++;
        } catch (e) {
          if (e.offline) break;
          const failed = failedList(); failed.push({ ...item, error: e.message }); write(FAILED, failed);
        }
        write(QUEUE, read(QUEUE).slice(1));
        paint();
      }
    } finally { flushing = false; }
    if (sent) {
      toast(L(`تم إرسال ${sent} عملية بيع بانتظار الإرسال. كل شيء الآن محدّث.`, `Sent ${sent} waiting sale${sent === 1 ? '' : 's'}. Everything is up to date.`));
      try { state.report = null; state.dashboard = null; state.loaded = {}; await loadData(); render(); } catch { /* next cycle */ }
    }
    paint();
  }
  function reviewFailed() {
    const list = failedList();
    if (!list.length) return;
    openModal(`<h2>${L('عمليات لم تُسجل', 'Sales that could not be recorded')}</h2>
      <p class="muted">${L('هذه المبيعات رفضها النظام عند الإرسال، مثلاً بسبب نفاد المخزون. راجعها ثم احذفها بعد معالجتها.', 'The store rejected these when syncing, for example because stock ran out. Review each one, then dismiss it.')}</p>
      ${list.map((x, i) => `<div class="card" style="margin-bottom:8px"><b>${new Date(x.at).toLocaleString(ar() ? 'ar-SA' : 'en-GB')}</b> · ${sar(x.total || 0)}
        <div class="muted">${esc(x.error)}</div><div class="muted">${esc((x.lines || []).join('، '))}</div>
        <div class="row" style="margin-top:6px">
          <button class="btn sm" data-retry-sale="${i}">${L('إعادة الإرسال', 'Retry sync')}</button>
          <button class="btn line sm" data-dismiss="${i}">${L('حذف من القائمة', 'Dismiss')}</button>
        </div></div>`).join('')}
      <button class="btn line" id="off-close">${L('إغلاق', 'Close')}</button>`);
    document.getElementById('off-close').addEventListener('click', () => { closeModal(); paint(); });
    document.querySelectorAll('[data-dismiss]').forEach((b) => b.addEventListener('click', () => {
      const l = failedList(); l.splice(Number(b.dataset.dismiss), 1); write(FAILED, l); paint(); closeModal(); reviewFailed();
    }));
    document.querySelectorAll('[data-retry-sale]').forEach((b) => b.addEventListener('click', () => {
      // Re-queue with the same client reference, so the server can never create a second invoice.
      const l = failedList();
      const item = l.splice(Number(b.dataset.retrySale), 1)[0];
      write(FAILED, l);
      if (item) enqueue({ at: item.at, body: item.body, total: item.total, lines: item.lines });
      closeModal(); paint(); flush();
    }));
  }
  pill.addEventListener('click', () => { if (failedList().length) reviewFailed(); else flush(); });
  window.addEventListener('online', () => { paint(); flush(); });
  window.addEventListener('offline', paint);
  setInterval(() => { if (pendingCount()) flush(); }, 20000);
  // The Android app bundles its files and runs the local server in the page, so it does not use a service worker.
  if ('serviceWorker' in navigator && !window.snsAndroid) navigator.serviceWorker.register('/sw.js').then((reg) => reg.update()).catch(() => {});
  paint();
  return { flush, paint };
}
