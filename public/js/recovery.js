// Transaction recovery: the open sale is saved on this device after every change.
// If the browser crashes or the page refreshes mid-sale, the customer's cart can
// be resumed instead of retyped. The draft is removed when the cart is cleared or
// the sale completes. Totals are always recalculated from current product data
// when the draft is resumed, and the server remains the source of truth at checkout.

const KEY = 'pos_tx_draft';

export function initRecovery({ state, render, openModal, closeModal, toast, sar, money, esc }) {
  let timer = null;
  let last = '';
  const ar = () => state.lang === 'ar';
  const L = (a, e) => (ar() ? a : e);

  function snapshot() {
    return {
      at: Date.now(),
      branchId: state.branchId,
      cart: state.cart.map((l) => ({
        id: l.id, name_ar: l.name_ar, name_en: l.name_en, price: l.price, qty: l.qty,
        discount: l.discount, tax: l.tax, barcode: l.barcode || '', sku: l.sku || '',
        unit: l.unit || '', image: l.image || '', note: l.note || '', priceCustom: !!l.priceCustom,
      })),
      cartDiscount: state.cartDiscount || 0,
      cartCustomer: state.cartCustomer || null,
      cartNote: state.cartNote || '',
      cartPayment: state.cartPayment || 'cash',
      cartPaid: state.cartPaid || '',
    };
  }

  function save() {
    if (!state.authed || !state.dataReady) return;
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      try {
        const hasSale = state.cart.length || state.cartNote || state.cartCustomer || state.cartDiscount || state.cartPaid;
        if (!hasSale) { localStorage.removeItem(KEY); last = ''; return; }
        const data = snapshot();
        const text = JSON.stringify(data);
        if (text === last) return;
        last = text;
        localStorage.setItem(KEY, text);
      } catch { /* storage full or blocked: recovery is optional */ }
    }, 250);
  }

  function clear() {
    try { localStorage.removeItem(KEY); } catch { /* ignore */ }
    last = '';
  }

  function readDraft() {
    try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
  }

  function offer() {
    if (!state.authed || !state.dataReady || state.cart.length) return;
    const draft = readDraft();
    if (!draft || !Array.isArray(draft.cart) || !draft.cart.length) return;
    if (state.branchId && draft.branchId && Number(draft.branchId) !== Number(state.branchId)) return;
    const all = [...(state.posProducts || []), ...(state.products || []), ...(state.allProducts || []), ...Object.values(state.productCache || {})];
    const live = draft.cart.map((line) => {
      const product = all.find((p) => p && p.id === Number(line.id));
      if (product && (product.active === 0 || product.stop_sale)) return null;
      if (!product && !line.name_ar && !line.name_en) return null;
      const base = product || {};
      return {
        ...line, name_ar: base.name_ar || line.name_ar || '', name_en: base.name_en || line.name_en || '',
        barcode: base.barcode || line.barcode || '', sku: base.sku || line.sku || '',
        image: base.image || line.image || '', unit: base.unit || line.unit || '',
        price: line.priceCustom ? line.price : (base.price ?? line.price),
      };
    }).filter(Boolean);
    if (!live.length) { clear(); return; }
    const total = live.reduce((sum, l) => {
      const gross = (Number(l.price) || 0) * (Number(l.qty) || 0);
      return sum + Math.round((gross * (100 - (Number(l.discount) || 0))) / 100);
    }, 0) - (Number(draft.cartDiscount) || 0);
    const when = new Date(draft.at).toLocaleString(ar() ? 'ar-SA' : 'en-GB');
    openModal(`<h2>${L('استعادة بيع غير مكتمل', 'Recover unfinished sale')}</h2>
      <p class="muted">${L('وجدنا طلباً لم يكتمل على هذا الجهاز.', 'An unfinished sale was found on this device.')}</p>
      <div class="card" style="margin:8px 0">
        <b>${esc(when)}</b>
        <div class="muted">${esc(live.map((l) => `${ar() ? l.name_ar : l.name_en} ×${l.qty}`).join(' · '))}</div>
        <div style="margin-top:6px">${L('الإجمالي التقديري', 'Estimated total')}: <b>${sar(Math.max(0, total))}</b></div>
      </div>
      <div class="row" style="margin-top:12px">
        <button class="btn grow" id="rec-resume">${L('متابعة الطلب', 'Resume sale')}</button>
        <button class="btn line danger-text" id="rec-discard">${L('تجاهل', 'Discard')}</button>
      </div>`);
    const finish = () => { $close(); if (state.view !== 'pos') { state.view = 'pos'; render(); } };
    const $close = () => { closeModal(); };
    document.getElementById('rec-resume').addEventListener('click', () => {
      state.cart = live;
      state.cartDiscount = Number(draft.cartDiscount) || 0;
      state.cartCustomer = state.customers.some((c) => c.id === Number(draft.cartCustomer)) ? Number(draft.cartCustomer) : null;
      state.cartNote = draft.cartNote || '';
      state.cartPayment = draft.cartPayment || 'cash';
      state.cartPaid = draft.cartPaid || '';
      state.posSel = []; state.posActive = -1;
      finish();
      toast(L('تم استعادة الطلب', 'Sale recovered'));
      save();
    });
    document.getElementById('rec-discard').addEventListener('click', () => {
      clear(); closeModal();
      toast(L('تم تجاهل الطلب غير المكتمل', 'Unfinished sale discarded'));
    });
  }

  return { save, clear, offer };
}
