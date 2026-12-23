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

  function persist() {
    if (!state.authed || !state.dataReady) return;
    try {
      const hasSale = state.cart.length || state.cartNote || state.cartCustomer || state.cartDiscount || state.cartPaid;
      if (!hasSale) { localStorage.removeItem(KEY); last = ''; return; }
      const data = snapshot();
      const text = JSON.stringify(data);
      if (text === last) return;
      last = text;
      localStorage.setItem(KEY, text);
    } catch { /* storage full or blocked: recovery is optional */ }
  }

  function save() {
    if (!state.authed || !state.dataReady) return;
    if (timer) return;
    timer = setTimeout(() => { timer = null; persist(); }, 250);
  }

  // Closing the app must never lose the open bill. Write the draft immediately.
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', () => { if (timer) { clearTimeout(timer); timer = null; } persist(); });
    window.addEventListener('pagehide', persist);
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
    // Put the open bill back exactly as it was, without asking. A sale left in the
    // cart before shutdown is waiting for the cashier when the app opens again.
    state.cart = live;
    state.cartDiscount = Number(draft.cartDiscount) || 0;
    state.cartCustomer = state.customers.some((c) => c.id === Number(draft.cartCustomer)) ? Number(draft.cartCustomer) : null;
    state.cartNote = draft.cartNote || '';
    state.cartPayment = draft.cartPayment || 'cash';
    state.cartPaid = draft.cartPaid || '';
    state.posSel = []; state.posActive = -1;
    state.view = 'pos';
    render();
    save();
    toast(L('تمت استعادة الطلب من آخر جلسة', 'Sale restored from your last session'));
  }

  return { save, clear, offer };
}
