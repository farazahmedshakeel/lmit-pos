import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { openSqlite } = await import('../desktop/local/sqlite.js');
const { Pos } = await import('../desktop/local/worker-local.js');
const { startLocalServer } = await import('../desktop/local/server.js');
const { seedLocalAccount } = await import('./helpers.js');

async function makePos(dir) {
  const sqlite = await openSqlite(path.join(dir, 'store.sqlite'));
  const ctx = {
    storage: { sql: sqlite, transactionSync: (fn) => sqlite.transactionSync(fn), deleteAll: async () => {} },
    blockConcurrencyWhile(fn) { return fn(); },
  };
  const pos = new Pos(ctx, {});
  await pos.adminInit({ password: 'secret123', email: 'owner@store.local', name: 'Test Market', category: 'cafe' });
  return { pos, sqlite };
}

async function callPos(pos, method, urlPath, body, auth = {}) {
  const headers = { ...(auth.cookie ? { cookie: auth.cookie } : {}), ...(auth.csrf ? { 'x-csrf-token': auth.csrf } : {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await pos.fetch(new Request(`https://store.test${urlPath}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  const set = res.headers.getSetCookie?.() || [];
  return {
    status: res.status, headers: res.headers,
    data: await res.json().catch(() => ({})),
    cookie: set[0] ? set[0].split(';')[0] : '',
  };
}

test('cashier identity comes from the signed-in session and overrides need permission', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-fix-identity-'));
  let sqlite;
  try {
    const made = await makePos(dir);
    const { pos } = made; sqlite = made.sqlite;
    const ownerLogin = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: ownerLogin.cookie, csrf: ownerLogin.data.csrf };
    assert.ok(owner.cookie, 'owner signed in');
    let r = await callPos(pos, 'PUT', '/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' }, store: { vat_enabled: true } }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));

    r = await callPos(pos, 'POST', '/api/employees', { name: 'Cashier One', role: 'cashier', pin: '1234' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    r = await callPos(pos, 'POST', '/api/employees', { name: 'Manager One', role: 'manager', pin: '5678' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));

    const cashierLogin = await callPos(pos, 'POST', '/api/login', { identifier: 'Cashier One', secret: '1234' });
    const cashier = { cookie: cashierLogin.cookie, csrf: cashierLogin.data.csrf };
    assert.ok(cashier.cookie, 'cashier signed in');
    const managerLogin = await callPos(pos, 'POST', '/api/login', { identifier: 'Manager One', secret: '5678' });
    const manager = { cookie: managerLogin.cookie, csrf: managerLogin.data.csrf };
    assert.ok(manager.cookie, 'manager signed in');

    r = await callPos(pos, 'POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 100, stock: 20 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const productId = r.data.product.id;

    // The cashier tries to submit the owner name as the cashier.
    r = await callPos(pos, 'POST', '/api/sales', {
      items: [{ id: productId, qty: 1 }], payments: [{ method: 'cash', amount: 100 }],
      client_ref: 'identity-sale-1', cashier: 'owner', employee: 'owner',
    }, cashier);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.sale.cashier, 'Cashier One', 'cashier name is the signed-in employee');
    assert.equal(r.data.sale.employee, 'Cashier One', 'employee column is the signed-in employee');
    const saleId = r.data.sale.id;
    assert.equal(sqlite.exec('SELECT cashier FROM sales WHERE id=?', saleId).toArray()[0].cashier, 'Cashier One');

    // A cashier cannot discount, change a price, void a sale or take a return.
    r = await callPos(pos, 'POST', '/api/sales', {
      items: [{ id: productId, qty: 1, price: 50 }], payments: [{ method: 'cash', amount: 50 }],
      client_ref: 'identity-price-1', cashier: 'owner',
    }, cashier);
    assert.equal(r.status, 403);
    r = await callPos(pos, 'POST', '/api/sales', {
      items: [{ id: productId, qty: 1 }], payments: [{ method: 'cash', amount: 100 }], discount: 50,
      client_ref: 'identity-discount-1',
    }, cashier);
    assert.equal(r.status, 403);
    r = await callPos(pos, 'POST', `/api/sales/${saleId}/void`, {}, cashier);
    assert.equal(r.status, 403);
    r = await callPos(pos, 'POST', '/api/returns', { sale_id: saleId, items: [{ index: 0, qty: 1 }] }, cashier);
    assert.equal(r.status, 403);
    // Only the owner may read or write the shared sync copy.
    r = await callPos(pos, 'POST', '/api/sync/data', { data: { sales: [] } }, cashier);
    assert.equal(r.status, 403);
    r = await callPos(pos, 'GET', '/api/sync/data', undefined, cashier);
    assert.equal(r.status, 403);

    // A manager has the override permissions and is still recorded by session name.
    r = await callPos(pos, 'POST', '/api/sales', {
      items: [{ id: productId, qty: 1, price: 80 }], payments: [{ method: 'cash', amount: 80 }],
      discount: 10, client_ref: 'identity-manager-1', cashier: 'owner',
    }, manager);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.sale.cashier, 'Manager One');
    assert.equal(r.data.sale.total, 70);
    r = await callPos(pos, 'POST', `/api/sales/${saleId}/void`, {}, manager);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.sale.status, 'voided');
    // The stock went back once because of the void.
    r = await callPos(pos, 'GET', '/api/products?branch=1', undefined, owner);
    assert.equal(r.data.products.find((p) => p.id === productId).stock, 19);
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sign-in details and the store name can only be changed by the platform administrator', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-fix-admin-'));
  let sqlite;
  try {
    const made = await makePos(dir);
    const { pos } = made; sqlite = made.sqlite;
    const ownerLogin = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: ownerLogin.cookie, csrf: ownerLogin.data.csrf };
    assert.ok(owner.cookie, 'owner signed in');

    // The store page cannot rename the store or change the sign-in details.
    let r = await callPos(pos, 'PUT', '/api/settings', { seller: { name: 'Hacked Market', vat: '300000000000003' }, store: { currency: 'USD' } }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.settings.seller.name, 'Test Market');
    assert.equal(r.data.settings.store.currency, 'USD');
    r = await callPos(pos, 'POST', '/api/password', { current: 'secret123', next: 'newsecret1', email: 'other@store.local' }, owner);
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'contact_admin');
    r = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    assert.equal(r.status, 200, 'the old sign-in still works');
    r = await callPos(pos, 'POST', '/api/login', { identifier: 'other@store.local', secret: 'newsecret1' });
    assert.equal(r.status, 401, 'the app did not change the sign-in');

    // The platform admin can still change the store name and owner email.
    await pos.adminSetAccount({ name: 'Admin Renamed Market', email: 'new@store.local' });
    r = await callPos(pos, 'GET', '/api/settings', undefined, owner);
    assert.equal(r.data.settings.seller.name, 'Admin Renamed Market');
    r = await callPos(pos, 'POST', '/api/login', { identifier: 'new@store.local', secret: 'secret123' });
    assert.equal(r.status, 200);
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('catalogue import keeps existing stock by default and replaces it only with confirmation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-fix-import-'));
  let sqlite;
  try {
    const made = await makePos(dir);
    const { pos } = made; sqlite = made.sqlite;
    const login = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: login.cookie, csrf: login.data.csrf };
    let r = await callPos(pos, 'POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', barcode: '6281007000011', price: 100, stock: 10 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const productId = r.data.product.id;
    r = await callPos(pos, 'POST', '/api/products', { name_ar: 'شاي', name_en: 'Tea', barcode: '6281007000028', price: 200, stock: 4 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));

    // Import new price and a different stock number, without replace_stock.
    r = await callPos(pos, 'POST', '/api/products/import', {
      products: [
        { name_ar: 'ماء', name_en: 'Water', barcode: '6281007000011', price: 250, stock: 999 },
        { name_ar: 'قهوة', name_en: 'Coffee', barcode: '6281007000035', price: 300, stock: 7 },
      ],
    }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.updated, 1);
    assert.equal(r.data.inserted, 1);
    assert.equal(r.data.stock_kept, 1);
    assert.equal(r.data.stock_replaced, 0);
    let list = await callPos(pos, 'GET', '/api/products?branch=1', undefined, owner);
    const water = list.data.products.find((p) => p.id === productId);
    assert.equal(water.price, 250, 'product information is updated');
    assert.equal(water.stock, 10, 'existing stock is kept');
    const coffee = list.data.products.find((p) => p.barcode === '6281007000035');
    assert.equal(coffee.stock, 7, 'new product gets the stock from the file');
    const level = sqlite.exec('SELECT qty FROM stock_levels WHERE product_id=? AND branch_id=1', productId).toArray()[0];
    assert.equal(level.qty, 10, 'branch stock level is unchanged');
    const moves = sqlite.exec("SELECT COUNT(*) AS n FROM stock_moves WHERE product_id=? AND kind='import'", productId).toArray()[0].n;
    assert.equal(moves, 0, 'no stock movement is written when stock is kept');

    // Explicit confirmation replaces the stock and writes the ledger row.
    r = await callPos(pos, 'POST', '/api/products/import', {
      products: [{ name_ar: 'ماء', name_en: 'Water', barcode: '6281007000011', price: 250, stock: 777 }],
      replace_stock: true,
    }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.stock_replaced, 1);
    assert.equal(r.data.stock_kept, 0);
    list = await callPos(pos, 'GET', '/api/products?branch=1', undefined, owner);
    assert.equal(list.data.products.find((p) => p.id === productId).stock, 777);
    const audit = sqlite.exec("SELECT detail FROM audit_log WHERE action='products.import' ORDER BY id DESC LIMIT 1").toArray()[0];
    assert.match(audit.detail, /stock_replaced/);
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pages and API responses send a strict Content-Security-Policy and keep security headers', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-fix-csp-'));
  let srv;
  try {
    srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public') });
    const base = `http://127.0.0.1:${srv.port}`;
    let res = await fetch(base + '/');
    assert.equal(res.status, 200);
    const csp = res.headers.get('content-security-policy') || '';
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /style-src 'self' 'unsafe-inline'/);
    assert.match(csp, /connect-src 'self' http: https:/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    res = await fetch(base + '/api/state');
    assert.ok((res.headers.get('content-security-policy') || '').includes("script-src 'self'"));
    // The service worker script itself is still reachable and self-hosted.
    res = await fetch(base + '/sw.js');
    assert.equal(res.status, 200);
    assert.match(await res.text(), /sns-shell-v21/);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a fresh local server still returns CSP on login and state', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-fix-csp2-'));
  await seedLocalAccount(dataDir, { email: 'csp@store.local', password: 'secret123' });
  let srv;
  try {
    srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public') });
    const base = `http://127.0.0.1:${srv.port}`;
    const res = await fetch(base + '/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'csp@store.local', secret: 'secret123' }),
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy') || '', /default-src 'self'/);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('58mm receipt width is saved instead of falling back to 80mm', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-fix-width-'));
  let sqlite;
  try {
    const made = await makePos(dir);
    const { pos } = made; sqlite = made.sqlite;
    const login = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: login.cookie, csrf: login.data.csrf };
    let r = await callPos(pos, 'PUT', '/api/settings', { seller: { vat: '300000000000003' }, receipt: { width: '58' } }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.settings.receipt.width, '58');
    r = await callPos(pos, 'GET', '/api/settings', undefined, owner);
    assert.equal(r.data.settings.receipt.width, '58', 'the saved 58mm width is kept');
    r = await callPos(pos, 'PUT', '/api/settings', { receipt: { width: 'a4' } }, owner);
    assert.equal(r.data.settings.receipt.width, 'a4');
    r = await callPos(pos, 'PUT', '/api/settings', { receipt: { width: 'bogus' } }, owner);
    assert.equal(r.data.settings.receipt.width, 'a4', 'an unknown width keeps the current one');
    r = await callPos(pos, 'PUT', '/api/settings', { receipt: { font: 'xxl', show_thank_you: false, thank_you_pos: 'left' } }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.settings.receipt.font, 'xxl');
    assert.equal(r.data.settings.receipt.show_thank_you, false);
    assert.equal(r.data.settings.receipt.thank_you_pos, 'left');
    r = await callPos(pos, 'PUT', '/api/settings', { receipt: { font: 'huge', thank_you_pos: 'up' } }, owner);
    assert.equal(r.data.settings.receipt.font, 'xxl', 'an unknown font keeps the current one');
    assert.equal(r.data.settings.receipt.thank_you_pos, 'left', 'an unknown alignment keeps the current one');
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a branch employee cannot read or refund another branch sale', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-fix-branch-sale-'));
  let sqlite;
  try {
    const made = await makePos(dir);
    const { pos } = made; sqlite = made.sqlite;
    const ownerLogin = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: ownerLogin.cookie, csrf: ownerLogin.data.csrf };
    let r = await callPos(pos, 'PUT', '/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' }, store: { vat_enabled: true } }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await callPos(pos, 'POST', '/api/branches', { name: 'Branch Two' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const branchTwo = r.data.branch.id;
    sqlite.exec("INSERT INTO employees(name,role,pin_hash,permissions,branch_id,active,created_at) VALUES('Mona','manager',?,'',?,1,?)",
      await pos.hashPassword('1234'), branchTwo, Date.now());
    const empLogin = await callPos(pos, 'POST', '/api/login', { identifier: 'Mona', secret: '1234' });
    const emp = { cookie: empLogin.cookie, csrf: empLogin.data.csrf };
    assert.ok(emp.cookie, 'branch manager signed in');

    r = await callPos(pos, 'POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 100, stock: 5, branch_id: 1 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const productId = r.data.product.id;
    r = await callPos(pos, 'POST', '/api/sales', {
      items: [{ id: productId, qty: 1 }], payments: [{ method: 'cash', amount: 100 }], branch_id: 1, client_ref: 'branch-sale-1',
    }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const saleId = r.data.sale.id;

    // The branch manager cannot open a sale from branch 1 by its id.
    r = await callPos(pos, 'GET', `/api/sales/${saleId}`, undefined, emp);
    assert.equal(r.status, 404, 'another branch sale is hidden');
    r = await callPos(pos, 'GET', `/api/sales/${saleId}`, undefined, owner);
    assert.equal(r.status, 200, 'the owner can still open the sale');
    // The branch manager cannot take a return against a sale from branch 1.
    r = await callPos(pos, 'POST', '/api/returns', {
      sale_id: saleId, items: [{ product_id: productId, qty: 1 }], refund_method: 'cash', branch_id: branchTwo,
    }, emp);
    assert.equal(r.status, 404, 'another branch sale cannot be refunded');
    assert.equal(sqlite.exec('SELECT COUNT(*) AS n FROM returns').toArray()[0].n, 0);
    // The returns list only shows the employee's own branch.
    r = await callPos(pos, 'GET', '/api/returns', undefined, owner);
    assert.equal(r.status, 200);
    r = await callPos(pos, 'POST', '/api/returns', {
      sale_id: saleId, items: [{ product_id: productId, qty: 1 }], refund_method: 'cash', branch_id: 1,
    }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    r = await callPos(pos, 'GET', '/api/returns', undefined, emp);
    assert.equal(r.status, 200);
    assert.equal(r.data.returns.length, 0, 'the branch employee does not see branch 1 returns');
    r = await callPos(pos, 'GET', '/api/returns', undefined, owner);
    assert.equal(r.data.returns.length, 1, 'the owner sees the branch 1 return');
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('returns keep the VAT that was charged on the sold items', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-fix-retvat-'));
  let sqlite;
  try {
    const made = await makePos(dir);
    const { pos } = made; sqlite = made.sqlite;
    const login = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: login.cookie, csrf: login.data.csrf };
    let r = await callPos(pos, 'PUT', '/api/settings', { seller: { vat: '300000000000003' }, store: { vat_enabled: true } }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await callPos(pos, 'POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 1150, stock: 5, tax: 15 }, owner);
    const taxable = r.data.product.id;
    r = await callPos(pos, 'POST', '/api/products', { name_ar: 'لبن', name_en: 'Labneh', price: 1000, stock: 5, tax: 0 }, owner);
    const free = r.data.product.id;
    r = await callPos(pos, 'POST', '/api/sales', {
      items: [{ id: taxable, qty: 1 }, { id: free, qty: 1 }],
      payments: [{ method: 'cash', amount: 2150 }], client_ref: 'retvat-sale-1',
    }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.sale.vat, 150, 'only the taxable item carries VAT');
    const saleId = r.data.sale.id;
    r = await callPos(pos, 'POST', '/api/returns', { sale_id: saleId, items: [{ product_id: free, qty: 1 }], refund_method: 'cash' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.return.total, 1000);
    assert.equal(r.data.return.vat, 0, 'a tax-free item refunds no VAT');
    r = await callPos(pos, 'POST', '/api/returns', { sale_id: saleId, items: [{ product_id: taxable, qty: 1 }], refund_method: 'cash' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.return.total, 1150);
    assert.equal(r.data.return.vat, 150, 'a taxable item refunds its charged VAT');
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('branches keep stock, purchases, expenses and the legacy report separate', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-fix-branch-stock-'));
  let sqlite;
  try {
    const made = await makePos(dir);
    const { pos } = made; sqlite = made.sqlite;
    const ownerLogin = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: ownerLogin.cookie, csrf: ownerLogin.data.csrf };
    let r = await callPos(pos, 'PUT', '/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' }, store: { vat_enabled: true } }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await callPos(pos, 'POST', '/api/branches', { name: 'Branch Two' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const branchTwo = r.data.branch.id;
    sqlite.exec("INSERT INTO employees(name,role,pin_hash,permissions,branch_id,active,created_at) VALUES('Mona','manager',?,'',?,1,?)",
      await pos.hashPassword('1234'), branchTwo, Date.now());
    const empLogin = await callPos(pos, 'POST', '/api/login', { identifier: 'Mona', secret: '1234' });
    const emp = { cookie: empLogin.cookie, csrf: empLogin.data.csrf };
    assert.ok(emp.cookie, 'branch manager signed in');

    // Stock created in branch 1 is not visible or sellable in branch 2.
    r = await callPos(pos, 'POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 100, stock: 5, branch_id: 1 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const productId = r.data.product.id;
    r = await callPos(pos, 'GET', '/api/products?branch=1', undefined, owner);
    assert.equal(r.data.products[0].stock, 5);
    r = await callPos(pos, 'GET', `/api/products?branch=${branchTwo}`, undefined, owner);
    assert.equal(r.data.products[0].stock, 0, 'branch 2 starts with zero stock');
    r = await callPos(pos, 'POST', '/api/sales', {
      items: [{ id: productId, qty: 1 }], payments: [{ method: 'cash', amount: 100 }], branch_id: branchTwo, client_ref: 'branch2-sale-1',
    }, owner);
    assert.equal(r.status, 400, 'branch 2 cannot sell branch 1 stock');
    r = await callPos(pos, 'POST', '/api/sales', {
      items: [{ id: productId, qty: 1 }], payments: [{ method: 'cash', amount: 100 }], branch_id: 1, client_ref: 'branch1-sale-1',
    }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));

    // Purchases and the legacy report are scoped by branch.
    r = await callPos(pos, 'POST', '/api/purchases', { branch_id: 1, items: [{ product_id: productId, qty: 2, cost: 50 }], paid: 0 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const purchaseId = r.data.purchase.id;
    r = await callPos(pos, 'GET', `/api/purchases?branch=${branchTwo}`, undefined, owner);
    assert.equal(r.status, 200);
    assert.equal(r.data.purchases.length, 0, 'branch 2 sees no branch 1 purchases');
    r = await callPos(pos, 'GET', '/api/purchases?branch=1', undefined, owner);
    assert.equal(r.data.purchases.length, 1);
    r = await callPos(pos, 'GET', `/api/purchases/${purchaseId}`, undefined, emp);
    assert.equal(r.status, 404, 'another branch purchase is hidden');
    r = await callPos(pos, 'POST', `/api/purchases/${purchaseId}/payments`, { amount: 50, method: 'cash' }, emp);
    assert.equal(r.status, 404, 'another branch purchase cannot be paid');
    r = await callPos(pos, 'GET', `/api/products?branch=${branchTwo}`, undefined, owner);
    assert.equal(r.data.products[0].stock, 0, 'a branch 1 purchase does not add stock to branch 2');
    r = await callPos(pos, 'GET', `/api/report?branch=${branchTwo}`, undefined, owner);
    assert.equal(r.status, 200);
    assert.equal(r.data.totals.total, 0, 'branch 2 report is empty');
    r = await callPos(pos, 'GET', '/api/report?branch=1', undefined, owner);
    assert.equal(r.data.totals.total, 100);
    r = await callPos(pos, 'GET', '/api/report', undefined, emp);
    assert.equal(r.data.totals.total, 0, 'a branch employee report stays in their branch');

    // An expense in branch 1 cannot be deleted from branch 2.
    r = await callPos(pos, 'POST', '/api/expenses', { name: 'Rent', amount: 100, payment: 'card', branch_id: 1 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const expenseId = r.data.expense.id;
    r = await callPos(pos, 'DELETE', `/api/expenses/${expenseId}`, undefined, emp);
    assert.equal(r.status, 404, 'another branch expense cannot be deleted');
    assert.equal(sqlite.exec('SELECT COUNT(*) AS n FROM expenses WHERE id=?', expenseId).toArray()[0].n, 1);
    r = await callPos(pos, 'DELETE', `/api/expenses/${expenseId}`, undefined, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));

    // A branch manager cannot change the status of another branch's printer.
    r = await callPos(pos, 'POST', '/api/printers', { name: 'Branch One', transport: 'browser', branch_id: 1 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const printerId = r.data.printer.id;
    r = await callPos(pos, 'POST', `/api/printers/${printerId}/status`, { ok: false, message: 'offline' }, emp);
    assert.equal(r.status, 404, 'another branch printer status is hidden');
    r = await callPos(pos, 'POST', `/api/printers/${printerId}/status`, { ok: true }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('branch users cannot move stock, read logs, manage other branches or overpay', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-fix-branch-admin-'));
  let sqlite;
  try {
    const made = await makePos(dir);
    const { pos } = made; sqlite = made.sqlite;
    const ownerLogin = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: ownerLogin.cookie, csrf: ownerLogin.data.csrf };
    let r = await callPos(pos, 'PUT', '/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' }, store: { vat_enabled: true } }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await callPos(pos, 'POST', '/api/branches', { name: 'Branch Two' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const branchTwo = r.data.branch.id;
    sqlite.exec("INSERT INTO employees(name,role,pin_hash,permissions,branch_id,active,created_at) VALUES('Mona','manager',?,'',?,1,?)",
      await pos.hashPassword('1234'), branchTwo, Date.now());
    sqlite.exec("INSERT INTO employees(name,role,pin_hash,permissions,branch_id,active,created_at) VALUES('Branch Admin','admin',?,'',?,1,?)",
      await pos.hashPassword('4321'), branchTwo, Date.now());
    const empLogin = await callPos(pos, 'POST', '/api/login', { identifier: 'Mona', secret: '1234' });
    const emp = { cookie: empLogin.cookie, csrf: empLogin.data.csrf };
    const adminLogin = await callPos(pos, 'POST', '/api/login', { identifier: 'Branch Admin', secret: '4321' });
    const branchAdmin = { cookie: adminLogin.cookie, csrf: adminLogin.data.csrf };
    assert.ok(emp.cookie && branchAdmin.cookie, 'branch users signed in');

    // Stock transfer between branches is owner-only.
    r = await callPos(pos, 'POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 100, stock: 5, branch_id: 1 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const productId = r.data.product.id;
    r = await callPos(pos, 'POST', '/api/stock/transfer', { product_id: productId, from_branch: 1, to_branch: branchTwo, qty: 1 }, emp);
    assert.equal(r.status, 403, 'branch user cannot transfer stock between branches');
    r = await callPos(pos, 'POST', '/api/stock/transfer', { product_id: productId, from_branch: 1, to_branch: branchTwo, qty: 1 }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));

    // Stock moves and audit log stay in the branch.
    r = await callPos(pos, 'GET', `/api/stock/moves?branch=1`, undefined, emp);
    assert.equal(r.status, 200);
    assert.ok(r.data.moves.every((m) => Number(m.branch_id) === branchTwo), 'no branch 1 stock moves');
    r = await callPos(pos, 'GET', `/api/audit?branch=1`, undefined, emp);
    assert.equal(r.status, 200);
    assert.ok(r.data.log.every((l) => !l.branch_id || Number(l.branch_id) === branchTwo), 'no branch 1 audit rows');

    // Smart Center and card settlement are owner-only.
    r = await callPos(pos, 'GET', '/api/insights', undefined, emp);
    assert.equal(r.status, 403);
    r = await callPos(pos, 'POST', '/api/assistant', { message: 'hi' }, emp);
    assert.equal(r.status, 403);
    r = await callPos(pos, 'PUT', '/api/settlements', { amount: 100 }, emp);
    assert.equal(r.status, 403);

    // Employee management is limited to the branch and cannot grant owner-only powers.
    r = await callPos(pos, 'POST', '/api/employees', { name: 'Branch Cashier', role: 'cashier', pin: '1111', branch_id: 1 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const branchOneEmp = r.data.employee.id;
    r = await callPos(pos, 'GET', '/api/employees', undefined, branchAdmin);
    assert.equal(r.status, 200);
    assert.ok(r.data.employees.every((e) => Number(e.branch_id) === branchTwo), 'branch admin sees only branch 2 employees');
    r = await callPos(pos, 'PUT', `/api/employees/${branchOneEmp}`, { name: 'Hacked' }, branchAdmin);
    assert.equal(r.status, 404, 'branch admin cannot edit another branch employee');
    r = await callPos(pos, 'DELETE', `/api/employees/${branchOneEmp}`, undefined, branchAdmin);
    assert.equal(r.status, 404, 'branch admin cannot archive another branch employee');
    r = await callPos(pos, 'POST', '/api/employees', { name: 'Super', role: 'admin', pin: '2222', permissions: ['settings.manage'], branch_id: branchTwo }, branchAdmin);
    assert.equal(r.status, 403, 'cannot grant a permission the caller lacks');
    r = await callPos(pos, 'POST', '/api/employees', { name: 'Branch Cashier 2', role: 'cashier', pin: '2222', branch_id: 1 }, branchAdmin);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(Number(r.data.employee.branch_id), branchTwo, 'new employee is forced into the caller branch');

    // Customer detail only shows the caller branch sales.
    r = await callPos(pos, 'POST', '/api/customers', { name: 'Ahmed', phone: '0500000001' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const customerId = r.data.customer.id;
    r = await callPos(pos, 'POST', '/api/sales', {
      items: [{ id: productId, qty: 1 }], payments: [{ method: 'cash', amount: 100 }], branch_id: 1, customer_id: customerId, client_ref: 'cust-sale-1',
    }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await callPos(pos, 'GET', `/api/customers/${customerId}`, undefined, emp);
    assert.equal(r.status, 200);
    assert.equal(r.data.sales.length, 0, 'branch user does not see another branch customer sale');
    r = await callPos(pos, 'GET', `/api/customers/${customerId}`, undefined, owner);
    assert.equal(r.data.sales.length, 1, 'owner sees the customer sale');

    // Payments cannot exceed the remaining balance.
    sqlite.exec('UPDATE customers SET balance=1000 WHERE id=?', customerId);
    r = await callPos(pos, 'POST', `/api/customers/${customerId}/payments`, { amount: 1500, method: 'cash', branch_id: branchTwo }, emp);
    assert.equal(r.status, 400);
    assert.equal(r.data.error.code, 'overpaid');
    r = await callPos(pos, 'POST', `/api/customers/${customerId}/payments`, { amount: 400, method: 'card', branch_id: branchTwo }, emp);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.customer.balance, 600);
    r = await callPos(pos, 'POST', '/api/suppliers', { name: 'Supplier One', phone: '0500000002' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const supplierId = r.data.supplier.id;
    sqlite.exec('UPDATE suppliers SET balance=500 WHERE id=?', supplierId);
    r = await callPos(pos, 'POST', `/api/suppliers/${supplierId}/payments`, { amount: 700, method: 'cash', branch_id: branchTwo }, emp);
    assert.equal(r.status, 400);
    assert.equal(r.data.error.code, 'overpaid');
    r = await callPos(pos, 'POST', `/api/suppliers/${supplierId}/payments`, { amount: 200, method: 'card', branch_id: branchTwo }, emp);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.supplier.balance, 300);
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('free sales, fractional returns, discounted refunds and branch reports stay exact', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-fix-exact-'));
  let sqlite;
  try {
    const made = await makePos(dir);
    const { pos } = made; sqlite = made.sqlite;
    const login = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: login.cookie, csrf: login.data.csrf };
    let r = await callPos(pos, 'PUT', '/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' }, store: { vat_enabled: true } }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));

    // A free item can be sold without a payment amount.
    r = await callPos(pos, 'POST', '/api/products', { name_ar: 'مجاني', name_en: 'Free', price: 0, stock: 5 }, owner);
    const freeId = r.data.product.id;
    r = await callPos(pos, 'POST', '/api/sales', { items: [{ id: freeId, qty: 1 }], payment: 'cash' }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.sale.total, 0);

    // A fraction sold by weight can be returned by the same fraction.
    r = await callPos(pos, 'POST', '/api/products', { name_ar: 'وزن', name_en: 'Weight', price: 500, stock: 10 }, owner);
    const weightId = r.data.product.id;
    r = await callPos(pos, 'POST', '/api/sales', { items: [{ id: weightId, qty: 0.5 }], payments: [{ method: 'cash', amount: 250 }], client_ref: 'frac-1' }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const fracSale = r.data.sale.id;
    r = await callPos(pos, 'POST', '/api/returns', { sale_id: fracSale, items: [{ product_id: weightId, qty: 0.25 }], refund_method: 'cash' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.return.total, 125);
    r = await callPos(pos, 'GET', '/api/products', undefined, owner);
    assert.equal(r.data.products.find((p) => p.id === weightId).stock, 9.75);
    r = await callPos(pos, 'GET', `/api/sales/${fracSale}`, undefined, owner);
    assert.equal(r.data.return_items.length, 1);
    assert.equal(r.data.return_items[0].qty, 0.25);

    // A full return of a discounted sale refunds the exact paid amount, not one halala more.
    r = await callPos(pos, 'POST', '/api/products', { name_ar: 'قطعة', name_en: 'Item', price: 100, stock: 10 }, owner);
    const itemId = r.data.product.id;
    r = await callPos(pos, 'POST', '/api/sales', { items: [{ id: itemId, qty: 3 }], discount: 10, payments: [{ method: 'cash', amount: 290 }], client_ref: 'disc-1' }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.sale.total, 290);
    const discSale = r.data.sale.id;
    r = await callPos(pos, 'POST', '/api/returns', { sale_id: discSale, items: [{ product_id: itemId, qty: 3 }], refund_method: 'cash' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.return.total, 290);
    assert.equal(r.data.return.vat, 38);

    // Branch staff reports show only their own branch totals.
    r = await callPos(pos, 'POST', '/api/branches', { name: 'Branch Two' }, owner);
    const branchTwo = r.data.branch.id;
    r = await callPos(pos, 'POST', '/api/products', { name_ar: 'شاي', name_en: 'Tea', price: 100, stock: 20 }, owner);
    const teaId = r.data.product.id;
    r = await callPos(pos, 'POST', '/api/stock/transfer', { from_branch: 1, to_branch: branchTwo, product_id: teaId, qty: 10 }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await callPos(pos, 'POST', '/api/customers', { name: 'Ali', phone: '0500000001' }, owner);
    const customerId = r.data.customer.id;
    r = await callPos(pos, 'POST', '/api/sales', { items: [{ id: teaId, qty: 2 }], payments: [{ method: 'cash', amount: 200 }], branch_id: 1, customer_id: customerId, client_ref: 'br1-1' }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await callPos(pos, 'POST', '/api/sales', { items: [{ id: teaId, qty: 1 }], payments: [{ method: 'cash', amount: 100 }], branch_id: branchTwo, customer_id: customerId, client_ref: 'br2-1' }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await callPos(pos, 'POST', '/api/suppliers', { name: 'Supplier One' }, owner);
    const supplierId = r.data.supplier.id;
    r = await callPos(pos, 'POST', '/api/purchases', { supplier_id: supplierId, branch_id: 1, items: [{ product_id: teaId, qty: 1, cost: 100 }], paid: 0 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    r = await callPos(pos, 'POST', '/api/purchases', { supplier_id: supplierId, branch_id: branchTwo, items: [{ product_id: teaId, qty: 1, cost: 200 }], paid: 0 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    r = await callPos(pos, 'POST', '/api/employees', { name: 'Branch Viewer', role: 'cashier', pin: '1234', branch_id: branchTwo, permissions: ['pos.use', 'reports.view'] }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const branchLogin = await callPos(pos, 'POST', '/api/login', { identifier: 'Branch Viewer', secret: '1234' });
    const emp = { cookie: branchLogin.cookie, csrf: branchLogin.data.csrf };
    const to = Date.now() + 86400000;
    r = await callPos(pos, 'GET', `/api/reports?kind=branches&from=0&to=${to}`, undefined, emp);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.rows.length, 1);
    assert.equal(r.data.rows[0].name, 'Branch Two');
    assert.equal(r.data.rows[0].total, 100);
    r = await callPos(pos, 'GET', `/api/reports?kind=customers&from=0&to=${to}`, undefined, emp);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const ali = r.data.rows.find((x) => x.name === 'Ali');
    assert.ok(ali, 'customer row exists');
    assert.equal(ali.total, 100);
    r = await callPos(pos, 'GET', `/api/reports?kind=suppliers&from=0&to=${to}`, undefined, emp);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const sup = r.data.rows.find((x) => x.name === 'Supplier One');
    assert.ok(sup, 'supplier row exists');
    assert.equal(sup.total, 230);
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('multi product returns, dashboard profit and customer permissions stay exact', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-fix-alloc-'));
  let sqlite;
  try {
    const made = await makePos(dir);
    const { pos } = made; sqlite = made.sqlite;
    const login = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: login.cookie, csrf: login.data.csrf };
    let r = await callPos(pos, 'PUT', '/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' }, store: { vat_enabled: true } }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));

    // Three products on one discounted sale: a full return refunds the exact 290, never 291.
    const ids = [];
    for (const name of ['One', 'Two', 'Three']) {
      r = await callPos(pos, 'POST', '/api/products', { name_ar: name, name_en: name, price: 100, stock: 5 }, owner);
      ids.push(r.data.product.id);
    }
    r = await callPos(pos, 'POST', '/api/sales', { items: ids.map((id) => ({ id, qty: 1 })), discount: 10, payments: [{ method: 'cash', amount: 290 }], client_ref: 'split-product-1' }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.sale.total, 290);
    const saleId = r.data.sale.id;
    let refunded = 0;
    let vatRefunded = 0;
    for (const id of ids) {
      r = await callPos(pos, 'POST', '/api/returns', { sale_id: saleId, items: [{ product_id: id, qty: 1 }], refund_method: 'cash' }, owner);
      assert.equal(r.status, 201, JSON.stringify(r.data));
      refunded += r.data.return.total;
      vatRefunded += r.data.return.vat;
    }
    assert.equal(refunded, 290);
    assert.equal(vatRefunded, 38);

    // A sale with the same product on two lines must not double its returned cost or gross.
    r = await callPos(pos, 'POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 100, cost: 40, stock: 10 }, owner);
    const water = r.data.product.id;
    r = await callPos(pos, 'POST', '/api/sales', { items: [{ id: water, qty: 1 }, { id: water, qty: 1 }], payments: [{ method: 'cash', amount: 200 }], client_ref: 'dup-line-1' }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const dupSale = r.data.sale.id;
    r = await callPos(pos, 'POST', '/api/returns', { sale_id: dupSale, items: [{ product_id: water, qty: 2 }], refund_method: 'cash' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.return.total, 200);
    r = await callPos(pos, 'GET', '/api/dashboard', undefined, owner);
    assert.equal(r.status, 200);
    assert.equal(r.data.totals.returnedCost, 80);
    assert.equal(r.data.totals.returnedGross, 500);
    assert.equal(r.data.totals.profit, 0);
    const to = Date.now() + 86400000;
    r = await callPos(pos, 'GET', `/api/reports?kind=profit&from=0&to=${to}`, undefined, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.total, 0);

    // A cashier can add a customer at the till but cannot set credit, edit or archive customers.
    r = await callPos(pos, 'POST', '/api/employees', { name: 'Cashier', role: 'cashier', pin: '1234' }, owner);
    const cashierLogin = await callPos(pos, 'POST', '/api/login', { identifier: 'Cashier', secret: '1234' });
    const cashier = { cookie: cashierLogin.cookie, csrf: cashierLogin.data.csrf };
    r = await callPos(pos, 'POST', '/api/customers', { name: 'Walkin', phone: '0501111111', credit_limit: 99999999 }, cashier);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.customer.credit_limit, 0);
    const custId = r.data.customer.id;
    r = await callPos(pos, 'PUT', `/api/customers/${custId}`, { name: 'Changed', credit_limit: 500 }, cashier);
    assert.equal(r.status, 403);
    r = await callPos(pos, 'DELETE', `/api/customers/${custId}`, undefined, cashier);
    assert.equal(r.status, 403);
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('branch staff see only their branch and hand over only to their team', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-fix-branch-'));
  let sqlite;
  try {
    const made = await makePos(dir);
    const { pos } = made; sqlite = made.sqlite;
    const login = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: login.cookie, csrf: login.data.csrf };
    let r = await callPos(pos, 'POST', '/api/branches', { name: 'Branch Two' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const branchTwo = r.data.branch.id;
    r = await callPos(pos, 'POST', '/api/employees', { name: 'Far Team', role: 'cashier', pin: '2222', branch_id: branchTwo }, owner);
    assert.equal(r.status, 201);
    r = await callPos(pos, 'POST', '/api/employees', { name: 'Near Manager', role: 'manager', pin: '1111' }, owner);
    assert.equal(r.status, 201);
    const mgrLogin = await callPos(pos, 'POST', '/api/login', { identifier: 'Near Manager', secret: '1111' });
    const mgr = { cookie: mgrLogin.cookie, csrf: mgrLogin.data.csrf };
    r = await callPos(pos, 'GET', '/api/state', undefined, mgr);
    assert.equal(r.status, 200);
    assert.equal(r.data.branches.length, 1);
    assert.equal(r.data.branches[0].id, 1);
    r = await callPos(pos, 'GET', '/api/branches', undefined, mgr);
    assert.equal(r.data.branches.length, 1);
    r = await callPos(pos, 'GET', '/api/settings', undefined, mgr);
    assert.equal(r.data.branches.length, 1);

    r = await callPos(pos, 'POST', '/api/cash/open', { opening: 1000 }, mgr);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const sessionId = r.data.session.id;
    r = await callPos(pos, 'POST', '/api/cash/handover', { session_id: sessionId, to_employee: 'Far Team', counted: 1000 }, mgr);
    assert.equal(r.status, 400);
    assert.equal(r.data.error.code, 'invalid');
    r = await callPos(pos, 'POST', '/api/cash/handover', { session_id: sessionId, to_employee: 'Near Manager', counted: 1000 }, mgr);
    assert.equal(r.status, 400, 'cannot hand the register to the same employee');
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cash summary keeps withdrawals, deposits and negative differences', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-fix-cash-'));
  let sqlite;
  try {
    const made = await makePos(dir);
    const { pos } = made; sqlite = made.sqlite;
    const login = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: login.cookie, csrf: login.data.csrf };
    let r = await callPos(pos, 'POST', '/api/cash/open', { opening: 10000, register: 'main' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const sessionId = r.data.session.id;
    r = await callPos(pos, 'POST', '/api/cash/move', { kind: 'withdraw', amount: 5000, reason: 'Bank drop' }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.session.withdrawals, 5000);
    assert.equal(r.data.session.deposits, 0);
    assert.equal(r.data.session.expectedCash, 5000);
    r = await callPos(pos, 'POST', '/api/cash/move', { kind: 'deposit', amount: 2000, reason: 'Change float' }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.session.withdrawals, 5000);
    assert.equal(r.data.session.deposits, 2000);
    assert.equal(r.data.session.expectedCash, 7000);
    r = await callPos(pos, 'POST', '/api/cash/close', { session_id: sessionId, counted: 6000 }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.session.difference, -1000);
    // The Cash page lists recent sessions from the raw rows, so they must keep the sign too.
    r = await callPos(pos, 'GET', '/api/cash', undefined, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const closed = r.data.recent.find((x) => x.id === sessionId);
    assert.equal(closed.difference, -1000);
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('shared POS scripts avoid syntax that fails on older Android WebView (Chrome 80-84)', () => {
  // Logical assignment (||=, &&=, ??=) is Chrome 85+. Sunmi and other Android
  // POS devices often ship WebView 80-84, where it is a parse error and the
  // whole app module fails to load.
  const dir = path.join(root, 'public', 'js');
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.js')) continue;
    const source = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.equal(/\|\|=|&&=|\?\?=/.test(source), false, `${name} uses logical assignment`);
  }
});
