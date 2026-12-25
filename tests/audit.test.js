import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedLocalAccount } from './helpers.js';

const root = path.resolve(import.meta.dirname, '..');
const { startLocalServer } = await import('../desktop/local/server.js');

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json', ...headers },
});

function client(base) {
  let cookie = '';
  let csrf = '';
  return {
    get cookie() { return cookie; },
    get csrf() { return csrf; },
    set(c, x) { cookie = c || ''; csrf = x || ''; },
    async call(method, url, body) {
      const headers = { ...(cookie ? { cookie } : {}), ...(csrf ? { 'x-csrf-token': csrf } : {}) };
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const set = res.headers.getSetCookie?.() || [];
      if (set[0]) cookie = set[0].split(';')[0];
      let data = {};
      try { data = await res.json(); } catch { /* empty */ }
      if (data.csrf) csrf = data.csrf;
      return { status: res.status, data };
    },
    async login(identifier, secret) {
      const r = await this.call('POST', '/api/login', { identifier, secret });
      if (r.status === 200) csrf = r.data.csrf;
      return r;
    },
    async logout() { return this.call('POST', '/api/logout', {}); },
  };
}

test('complete store workflow: auth, roles, products, sales, returns, stock, register, parties, reports, backup', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-audit-'));
  await seedLocalAccount(dataDir, { email: 'owner@store.local', password: 'ownerpass123' });
  let srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public') });
  let base = `http://127.0.0.1:${srv.port}`;
  const owner = client(base);
  try {
    // --- auth ---
    let r = await owner.login('owner@store.local', 'wrongpass');
    assert.equal(r.status, 401);
    assert.match(r.data.error.message, /not correct/i);
    r = await owner.login('nobody@store.local', 'ownerpass123');
    assert.equal(r.status, 401);
    r = await owner.login('owner@store.local', 'ownerpass123');
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.user?.role || 'owner', 'owner');
    let state = (await owner.call('GET', '/api/state')).data;
    assert.equal(state.authed, true);
    assert.equal(state.branches.length, 1);
    const branch1 = state.branches[0].id;

    // session survives a server restart on the same data folder
    const savedCookie = owner.cookie;
    const savedCsrf = owner.csrf;
    await srv.close();
    srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public') });
    base = `http://127.0.0.1:${srv.port}`;
    const owner2 = client(base);
    owner2.set(savedCookie, savedCsrf);
    state = (await owner2.call('GET', '/api/state')).data;
    assert.equal(state.authed, true, 'saved session works after restart');
    const authed = owner2;
    // logout and relogin
    assert.equal((await authed.logout()).status, 200);
    assert.equal((await authed.call('GET', '/api/state')).data.authed, false);
    r = await authed.login('owner@store.local', 'ownerpass123');
    assert.equal(r.status, 200);

    // --- settings ---
    r = await authed.call('PUT', '/api/settings', {
      seller: { name: 'Audit Market', vat: '300000000000003' },
      store: { currency: 'SAR', vat_rate: 15, vat_included: true, vat_enabled: true, allow_negative: false },
      receipt: { width: '80' },
    });
    assert.equal(r.status, 200, JSON.stringify(r.data));

    // --- branches and employees ---
    r = await authed.call('POST', '/api/branches', { name: 'Branch 2', phone: '0500000002', address: 'Riyadh' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const branch2 = r.data.branch.id;
    r = await authed.call('PUT', `/api/branches/${branch2}`, { name: 'Branch Two', phone: '0500000003' });
    assert.equal(r.status, 200);
    assert.equal((await authed.call('GET', '/api/branches')).data.branches.length, 2);

    r = await authed.call('POST', '/api/employees', { name: 'Ahmad', role: 'cashier', pin: '1234', branch_id: branch1 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const cashierId = r.data.employee.id;
    r = await authed.call('POST', '/api/employees', { name: 'Sara', role: 'manager', pin: '5678', branch_id: branch1 });
    assert.equal(r.status, 201);
    r = await authed.call('POST', '/api/employees', { name: 'Bad PIN', role: 'cashier', pin: '12', branch_id: branch1 });
    assert.equal(r.status, 400);

    const cashier = client(base);
    r = await cashier.login('Ahmad', '0000');
    assert.equal(r.status, 401);
    r = await cashier.login('Ahmad', '1234');
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.employee?.role, 'cashier');
    r = await cashier.call('GET', '/api/state');
    assert.equal(r.data.authed, true);
    // cashier cannot manage products, apply discounts, manage employees or settings
    assert.equal((await cashier.call('POST', '/api/products', { name_en: 'Nope', price: 100 })).status, 403);
    assert.equal((await cashier.call('POST', '/api/employees', { name: 'Nope', pin: '1111' })).status, 403);
    assert.equal((await cashier.call('PUT', '/api/settings', { seller: { name: 'Hacked' } })).status, 403);

    // --- products CRUD ---
    r = await authed.call('POST', '/api/products', {
      name_ar: 'ماء', name_en: 'Water 1L', barcode: 'AUD-001', category: 'Drinks', price: 1150, cost: 700, stock: 20, low_stock: 3, tax: 15, active: true, branch_id: branch1,
    });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const water = r.data.product.id;
    r = await authed.call('POST', '/api/products', {
      name_ar: 'شيبس', name_en: 'Chips', barcode: 'AUD-002', category: 'Snacks', price: 2000, cost: 1200, stock: 5, low_stock: 2, tax: 15, active: true, branch_id: branch1,
    });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const chips = r.data.product.id;
    r = await authed.call('POST', '/api/products', { name_en: 'Duplicate barcode', barcode: 'AUD-001', price: 500, stock: 1, branch_id: branch1 });
    assert.equal(r.status, 409, 'duplicate barcode is refused');
    r = await authed.call('POST', '/api/products', { name_ar: '', name_en: '', barcode: 'EMPTY', price: 100 });
    assert.equal(r.status, 400, 'product needs a name');
    r = await authed.call('PUT', `/api/products/${chips}`, { name_en: 'Chips Big', price: 2200, stock: 6, branch_id: branch1 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await authed.call('PUT', `/api/products/${chips}`, { price: -5 });
    assert.equal(r.status, 400, 'negative price is refused');
    r = await authed.call('POST', `/api/products/${chips}/stock`, { delta: -2, reason: 'damaged', note: 'broken bag', branch_id: branch1 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.stock, 4);

    // delete an unused product removes it
    r = await authed.call('POST', '/api/products', { name_en: 'Temp item', barcode: 'AUD-TMP', price: 100, stock: 1, branch_id: branch1 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const temp = r.data.product.id;
    r = await authed.call('DELETE', `/api/products/${temp}`);
    assert.equal(r.status, 200);
    assert.equal(r.data.archived, undefined);

    // --- large catalogue import (8000+ products) ---
    const big = [];
    for (let i = 0; i < 8100; i++) {
      big.push({ name_ar: `منتج ${i}`, name_en: `Bulk item ${i}`, barcode: `BLK-${String(i).padStart(5, '0')}`, category: `Cat ${i % 20}`, price: 100 + (i % 50) * 10, cost: 50 + (i % 50) * 5, stock: 10, low_stock: 2, tax: 15 });
    }
    r = await authed.call('POST', '/api/products/import', { products: big, branch_id: branch1 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.inserted, 8100);
    const list = (await authed.call('GET', `/api/products?branch=${branch1}`)).data;
    assert.ok(list.total >= 8102, `total was ${list.total}`);
    assert.equal(list.truncated, false, 'local app loads the full catalogue');
    assert.ok(list.products.some((p) => p.barcode === 'BLK-08099'), 'last imported barcode is present');
    assert.ok(list.products.some((p) => p.barcode === 'AUD-001'), 'first product is present');

    // --- cash register ---
    r = await authed.call('POST', '/api/cash/open', { opening: 50000, register: 'main', branch_id: branch1 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const sessionId = r.data.session.id;
    r = await authed.call('POST', '/api/cash/open', { opening: 1000, register: 'main', branch_id: branch1 });
    assert.equal(r.status, 409, 'register cannot open twice');

    // --- sales ---
    r = await authed.call('POST', '/api/sales', { items: [{ id: water, qty: 2 }], discount: 100, payment: 'cash', paid: 2500, cashier: 'Selftest', branch_id: branch1, client_ref: 'audit-cash-1' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const cashSale = r.data.sale;
    assert.equal(cashSale.gross, 2300);
    assert.equal(cashSale.discount, 100);
    assert.equal(cashSale.total, 2200);
    assert.equal(cashSale.payment, 'cash');
    assert.equal(cashSale.change_due ?? r.data.change, 300);
    // retry with the same client_ref must not create a second invoice or take stock twice
    r = await authed.call('POST', '/api/sales', { items: [{ id: water, qty: 2 }], discount: 100, payment: 'cash', paid: 2500, branch_id: branch1, client_ref: 'audit-cash-1' });
    assert.equal(r.status, 200);
    assert.equal(r.data.duplicate, true);
    assert.equal(r.data.sale.id, cashSale.id);

    // cashier cannot give a discount
    r = await cashier.call('POST', '/api/sales', { items: [{ id: water, qty: 1 }], discount: 100, payment: 'cash', paid: 1100, branch_id: branch1 });
    assert.equal(r.status, 403);
    // underpaid sale is refused and keeps stock
    r = await authed.call('POST', '/api/sales', { items: [{ id: water, qty: 1 }], payment: 'cash', paid: 100, branch_id: branch1 });
    assert.equal(r.status, 400);
    assert.equal(r.data.error.code, 'underpaid');
    // out of stock is refused
    r = await authed.call('POST', '/api/sales', { items: [{ id: chips, qty: 99 }], payment: 'cash', paid: 999999, branch_id: branch1 });
    assert.equal(r.status, 400);
    assert.equal(r.data.error.code, 'out_of_stock');
    // invalid quantity
    r = await authed.call('POST', '/api/sales', { items: [{ id: water, qty: 0 }], payment: 'cash', paid: 100, branch_id: branch1 });
    assert.equal(r.status, 400);

    // card / mada sale
    r = await authed.call('POST', '/api/sales', { items: [{ id: chips, qty: 1 }], payment: 'mada', paid: 2200, payments: [{ method: 'mada', amount: 2200, ref: 'POS-1' }], branch_id: branch1, client_ref: 'audit-mada-1' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const madaSale = r.data.sale;
    assert.equal(madaSale.payment, 'mada');
    assert.equal(madaSale.total, 2200);

    // split payment cash + card
    r = await authed.call('POST', '/api/sales', { items: [{ id: water, qty: 2 }], payment: 'split', payments: [{ method: 'cash', amount: 1000 }, { method: 'card', amount: 1300 }], branch_id: branch1, client_ref: 'audit-split-1' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.sale.payment, 'split');
    assert.equal(r.data.sale.total, 2300);
    const splitSale = r.data.sale;

    // transfer payment sale
    r = await authed.call('POST', '/api/sales', { items: [{ id: water, qty: 1 }], payment: 'transfer', paid: 1150, payments: [{ method: 'transfer', amount: 1150 }], branch_id: branch1, client_ref: 'audit-transfer-1' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.sale.payment, 'transfer');

    // product stock after sales: water started 20, cash sale -2, split -2, transfer -1 => 15; chips started 6, adjustment -2 => 4, mada -1 => 3
    let products = (await authed.call('GET', `/api/products?branch=${branch1}`)).data.products;
    const waterNow = () => products.find((p) => p.id === water);
    const chipsNow = () => products.find((p) => p.id === chips);
    assert.equal(waterNow().stock, 15, 'stock counts two lines and ignores duplicate retry');
    assert.equal(chipsNow().stock, 3, 'stock drops after adjust and sale');

    // --- customer credit sale and payment ---
    r = await authed.call('POST', '/api/customers', { name: 'Audit Customer', phone: '0501111111', credit_limit: 100000 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const customerId = r.data.customer.id;
    r = await authed.call('GET', '/api/customers?q=Audit');
    assert.equal(r.data.customers.length, 1);
    r = await authed.call('POST', '/api/sales', { items: [{ id: water, qty: 1 }], payment: 'credit', customer_id: customerId, branch_id: branch1, client_ref: 'audit-credit-1' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const creditSale = r.data.sale;
    assert.equal(creditSale.payment, 'credit');
    r = await authed.call('GET', `/api/customers/${customerId}`);
    assert.equal(r.data.customer.balance, 1150);
    r = await authed.call('POST', `/api/customers/${customerId}/payments`, { amount: 500, method: 'cash', branch_id: branch1 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await authed.call('GET', `/api/customers/${customerId}`);
    assert.equal(r.data.customer.balance, 650);

    // --- refunds ---
    // partial cash refund of the first cash sale (2 water, paid 2200 => 1100 each)
    r = await authed.call('POST', '/api/returns', { sale_id: cashSale.id, items: [{ product_id: water, qty: 1 }], refund_method: 'cash', reason: 'Audit partial return', branch_id: branch1 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.return.total, 1100);
    r = await authed.call('GET', `/api/sales/${cashSale.id}`);
    assert.equal(r.data.refunded, 1100);
    assert.equal(r.data.refunds.length, 1);
    // cannot refund more than sold
    r = await authed.call('POST', '/api/returns', { sale_id: cashSale.id, items: [{ product_id: water, qty: 2 }], refund_method: 'cash', branch_id: branch1 });
    assert.equal(r.status, 400);
    // cannot void a sale that has a return
    r = await authed.call('POST', `/api/sales/${cashSale.id}/void`, {});
    assert.equal(r.status, 409);
    // second partial refund of remaining one
    r = await authed.call('POST', '/api/returns', { sale_id: cashSale.id, items: [{ product_id: water, qty: 1 }], refund_method: 'cash', branch_id: branch1 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.return.total, 1100);
    // credit return lowers customer balance
    r = await authed.call('POST', '/api/returns', { sale_id: creditSale.id, items: [{ product_id: water, qty: 1 }], refund_method: 'cash', reason: 'credit return', branch_id: branch1 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.return.refund_method, 'account');
    assert.equal(r.data.return.total, 1150);
    r = await authed.call('GET', `/api/customers/${customerId}`);
    assert.equal(r.data.customer.balance, -500, 'credit return reduced the debt below the part-paid balance');

    // void a sale with no returns: stock comes back, reports ignore it
    r = await authed.call('POST', '/api/sales', { items: [{ id: chips, qty: 1 }], payment: 'cash', paid: 2200, branch_id: branch1, client_ref: 'audit-void-1' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const voidId = r.data.sale.id;
    r = await authed.call('POST', `/api/sales/${voidId}/void`, {});
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await authed.call('POST', `/api/sales/${voidId}/void`, {});
    assert.equal(r.status, 409);

    // --- stock transfer between branches ---
    r = await authed.call('POST', '/api/stock/transfer', { product_id: water, from_branch: branch1, to_branch: branch2, qty: 5, note: 'Audit transfer' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await authed.call('GET', `/api/products?branch=${branch1}`);
    assert.equal(r.data.products.find((p) => p.id === water).stock, 12);
    r = await authed.call('GET', `/api/products?branch=${branch2}`);
    assert.equal(r.data.products.find((p) => p.id === water).stock, 5);
    r = await authed.call('POST', '/api/stock/transfer', { product_id: water, from_branch: branch2, to_branch: branch1, qty: 99 });
    assert.equal(r.status, 400);

    // --- expenses, suppliers, purchases ---
    r = await authed.call('POST', '/api/expenses', { name: 'Audit electricity', category: 'Utilities', amount: 1500, payment: 'cash', branch_id: branch1 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const expenseId = r.data.expense.id;
    assert.equal(r.data.expense.amount, 1500);
    r = await authed.call('POST', '/api/expenses', { name: 'Bad expense', amount: -5, branch_id: branch1 });
    assert.equal(r.status, 400);

    r = await authed.call('POST', '/api/suppliers', { name: 'Audit Supplier', phone: '0502222222' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const supplierId = r.data.supplier.id;
    r = await authed.call('POST', '/api/purchases', {
      supplier_id: supplierId, payment: 'cash', paid: 2300, branch_id: branch1,
      items: [{ product_id: water, qty: 10, cost: 200 }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const purchase = r.data.purchase;
    assert.equal(purchase.total, 2300, 'purchase adds 15 percent VAT');
    r = await authed.call('GET', `/api/products?branch=${branch1}`);
    assert.equal(r.data.products.find((p) => p.id === water).stock, 22, 'purchase increases stock');

    // --- assets, held carts ---
    r = await authed.call('POST', '/api/assets', { kind: 'movable', name: 'Audit freezer', category: 'Equipment', branch_id: branch1, cost: 500000, current_value: 450000, status: 'in_use' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const assetId = r.data.asset.id;
    r = await authed.call('PUT', `/api/assets/${assetId}`, { current_value: 400000 });
    assert.equal(r.status, 200);
    r = await authed.call('POST', '/api/assets', { kind: 'immovable', name: 'Audit building', branch_id: branch1, cost: 100000000, current_value: 100000000 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    r = await authed.call('GET', `/api/assets?branch=${branch1}`);
    assert.equal(r.data.totals.immovable, 100000000);
    assert.ok(r.data.totals.movable >= 400000);

    r = await authed.call('POST', '/api/held', { label: 'Audit hold', payload: { cart: [{ product_id: water, qty: 1 }] }, branch_id: branch1 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const heldId = r.data.id ?? r.data.held?.id;
    assert.ok(heldId);
    r = await authed.call('DELETE', `/api/held/${heldId}?branch=${branch1}`);
    assert.equal(r.status, 200);

    // --- reports and figures match records ---
    const now = Date.now();
    const from = now - 3600_000;
    const to = now + 3600_000;
    r = await authed.call('GET', `/api/reports?kind=sales_daily&from=${from}&to=${to}&branch=${branch1}`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(Array.isArray(r.data.rows));
    r = await authed.call('GET', `/api/report?from=${from}&to=${to}&branch=${branch1}`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const report = r.data;
    r = await authed.call('GET', `/api/sales?branch=${branch1}&from=${from}&to=${to}&limit=200`);
    const salesList = r.data.sales;
    const completed = salesList.filter((s) => s.status === 'completed');
    assert.equal(report.totals.count, completed.length, 'report counts completed sales only');
    assert.equal(report.totals.total, completed.reduce((sum, s) => sum + s.total, 0), 'report total matches completed sale totals');
    assert.equal(report.totals.returns, 3350, 'report includes all three refunds');
    assert.ok(report.byPayment.cash !== undefined && report.byPayment.mada !== undefined && report.byPayment.transfer !== undefined);
    for (const kind of ['vat', 'inventory', 'profit', 'payments', 'products', 'categories', 'customers', 'suppliers', 'expenses', 'returns', 'cash', 'closing', 'employees', 'branches', 'stock']) {
      r = await authed.call('GET', `/api/reports?kind=${kind}&from=${from}&to=${to}&branch=${branch1}`);
      assert.equal(r.status, 200, `${kind}: ${JSON.stringify(r.data)}`);
      assert.ok(Array.isArray(r.data.rows), `${kind} has rows`);
    }
    r = await authed.call('GET', `/api/dashboard?branch=${branch1}`);
    assert.equal(r.status, 200, JSON.stringify(r.data));

    // --- register close: counted cash matches expected ---
    r = await authed.call('GET', `/api/cash?branch=${branch1}`);
    assert.ok(r.data.session, 'register is open');
    const expected = r.data.session.expectedCash;
    r = await authed.call('POST', '/api/cash/close', { session_id: sessionId, counted: expected, branch_id: branch1 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.session.difference, 0, `expected ${expected} got ${r.data.session.expectedCash}`);
    r = await authed.call('POST', '/api/cash/close', { session_id: sessionId, counted: expected });
    assert.equal(r.status, 409, 'closing twice is refused');
    r = await authed.call('DELETE', `/api/expenses/${expenseId}`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await authed.call('GET', `/api/expenses?from=${from}&to=${to}&branch=${branch1}`);
    assert.equal(r.data.expenses.some((e) => e.id === expenseId), false, 'deleted expense leaves the list');

    // --- branch isolation for cashier ---
    r = await authed.call('POST', '/api/sales', { items: [{ id: water, qty: 1 }], payment: 'cash', paid: 1150, branch_id: branch2, client_ref: 'audit-branch2-1' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const branch2Sale = r.data.sale;
    assert.equal(branch2Sale.branch_id, branch2);
    r = await authed.call('GET', `/api/products?branch=${branch2}`);
    assert.equal(r.data.products.find((p) => p.id === water).stock, 4, 'branch 2 sale uses branch 2 stock');
    r = await cashier.call('GET', `/api/sales?branch=${branch2}&limit=200`);
    assert.equal(r.status, 200);
    assert.equal(r.data.sales.some((s) => s.id === branch2Sale.id), false, 'cashier in branch 1 cannot list branch 2 sales');
    assert.ok(r.data.sales.length > 0, 'cashier still sees their own branch sales');
    r = await cashier.call('GET', `/api/sales/${branch2Sale.id}`);
    assert.equal(r.status, 404, 'cashier cannot open a branch 2 sale by id');
    r = await authed.call('GET', `/api/sales/${branch2Sale.id}`);
    assert.equal(r.status, 200, 'owner can open the branch 2 sale');

    // --- printers, print jobs, duplicate job guard, kitchen ticket type, failure alert ---
    r = await authed.call('POST', '/api/printers', {
      name: 'Audit 80mm', transport: 'agent', host: '127.0.0.1', port: 9100, branch_id: branch1,
      paper_width: '80', copies: 1, enabled: true, is_default: true, autocut: true, arabic: true, drawer: true,
    });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const printerId = r.data.printer.id;
    for (const type of ['receipt', 'kitchen_ticket']) {
      r = await authed.call('POST', '/api/print-jobs', { job_id: `audit-${type.replace('_', '-')}-0001`, type, printer_id: printerId, sale_id: cashSale.id, payload: { kind: type, items: [{ name: 'Water', qty: 1 }] } });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      assert.equal(r.data.job.type, type);
      const jobId = r.data.job.id;
      r = await authed.call('POST', '/api/print-jobs', { job_id: `audit-${type.replace('_', '-')}-0001`, type, printer_id: printerId, sale_id: cashSale.id, payload: {} });
      assert.equal(r.status, 200);
      assert.equal(r.data.duplicate, true, 'the same print job is not queued twice');
      r = await authed.call('PATCH', `/api/print-jobs/${jobId}`, { status: 'completed' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      r = await authed.call('POST', `/api/print-jobs/${jobId}/retry`, {});
      assert.equal(r.status, 409, 'a completed print job cannot print again by retry');
    }
    // a failed job is recorded, raises an alert, and can be retried
    r = await authed.call('POST', '/api/print-jobs', { job_id: 'audit-retry-0001', type: 'receipt', printer_id: printerId, sale_id: cashSale.id, payload: { kind: 'receipt' } });
    const failedJobId = r.data.job.id;
    r = await authed.call('PATCH', `/api/print-jobs/${failedJobId}`, { status: 'failed', error: 'Paper out' });
    assert.equal(r.status, 200);
    assert.equal(r.data.job.status, 'failed');
    r = await authed.call('GET', '/api/alerts');
    assert.equal(r.status, 200);
    assert.ok(JSON.stringify(r.data).includes('printer_failed') || JSON.stringify(r.data).includes('Audit 80mm'), 'printer failure alert exists');
    r = await authed.call('POST', `/api/print-jobs/${failedJobId}/retry`, {});
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.job.status, 'pending');
    r = await authed.call('DELETE', `/api/printers/${printerId}`);
    assert.equal(r.status, 200);
    assert.equal((await authed.call('POST', '/api/print-jobs', { job_id: 'audit-none-0001', type: 'receipt', printer_id: printerId })).status, 404);

    // --- backup and restore ---
    r = await authed.call('GET', '/api/backup');
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const backup = r.data;
    assert.ok(backup.products?.length >= 8100, 'backup has the catalogue');
    assert.ok(backup.sales?.length >= 1, 'backup has sales');
    assert.ok(backup.assets?.length >= 2, 'backup has assets');
    r = await authed.call('POST', '/api/backup', backup);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await authed.call('GET', `/api/products?branch=${branch1}`);
    assert.ok(r.data.total >= 8102, 'restore keeps the catalogue');
    r = await authed.call('GET', `/api/sales?branch=${branch1}&limit=200`);
    assert.ok(r.data.sales.length >= 1, 'restore keeps sales');

    // --- offline local login still works after restore ---
    const ownerAfter = client(base);
    assert.equal((await ownerAfter.login('owner@store.local', 'ownerpass123')).status, 200);

    // --- errors are plain messages ---
    r = await authed.call('POST', '/api/returns', { sale_id: 999999, items: [{ product_id: water, qty: 1 }] });
    assert.equal(r.status, 404);
    assert.ok(r.data.error.message.length > 3);
  } finally {
    await srv.close();
  }
});
