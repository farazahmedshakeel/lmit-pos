import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const { openSqlite } = await import('../desktop/local/sqlite.js');
const { Pos } = await import('../desktop/local/worker-local.js');

test('deleting a store account removes SQLite tables, KV storage, products, sales, settings and backups', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-delete-'));
  const sqlite = await openSqlite(path.join(dir, 'store.sqlite'));
  let kvDeleted = false;
  const ctx = {
    storage: {
      sql: sqlite,
      transactionSync: (fn) => sqlite.transactionSync(fn),
      deleteAll: async () => { kvDeleted = true; },
    },
    blockConcurrencyWhile(fn) { return fn(); },
  };
  const pos = new Pos(ctx, {});
  let cookie = '';
  let csrf = '';
  async function call(method, url, body) {
    const headers = { ...(cookie ? { cookie } : {}), ...(csrf ? { 'x-csrf-token': csrf } : {}) };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await pos.fetch(new Request(`https://store.test${url}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }));
    const set = res.headers.getSetCookie?.() || [];
    if (set[0]) cookie = set[0].split(';')[0];
    const data = await res.json().catch(() => ({}));
    if (data.csrf) csrf = data.csrf;
    return { status: res.status, data };
  }

  try {
    await pos.adminInit({ password: 'secret123', email: 'owner@store.local' });
    const login = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    assert.equal(login.status, 200);
    assert.equal((await call('PUT', '/api/settings', {
      seller: { name: 'Delete Market', vat: '300000000000003' }, store: { vat_enabled: true },
    })).status, 200);
    const product = await call('POST', '/api/products', { name_ar: 'سلعة', name_en: 'Item', price: 300, stock: 9, barcode: '123' });
    assert.equal(product.status, 201);
    const sale = await call('POST', '/api/sales', {
      items: [{ id: product.data.product.id, qty: 1 }], payments: [{ method: 'cash', amount: 300 }], client_ref: 'delete-test-1',
    });
    assert.equal(sale.status, 200);

    // Sanity check: the store has data and a restorable backup before deletion.
    assert.ok(sqlite.exec('SELECT COUNT(*) AS n FROM products').toArray()[0].n > 0);
    assert.ok(sqlite.exec('SELECT COUNT(*) AS n FROM sales').toArray()[0].n > 0);
    assert.ok((await pos.adminBackup()).products.length > 0);
    assert.ok((await pos.adminBackup()).sales.length > 0);

    const result = await pos.adminDeleteAccount();
    assert.equal(result.ok, true);
    assert.equal(kvDeleted, true, 'Durable Object KV storage is cleared');

    const appTables = sqlite.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").toArray();
    assert.deepEqual(appTables, [], 'no store tables remain in SQLite');
    for (const table of ['products', 'sales', 'settings', 'pending_restores', 'cloud_summaries']) {
      assert.throws(() => sqlite.exec(`SELECT COUNT(*) AS n FROM ${table}`), 'table is gone: ' + table);
    }
    await assert.rejects(() => pos.adminBackup(), 'no backup can be produced from a deleted store');
  } finally {
    sqlite.close();
  }
});

test('admin reset data removes sales and products but keeps the login and store settings', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-reset-'));
  const sqlite = await openSqlite(path.join(dir, 'store.sqlite'));
  const ctx = {
    storage: {
      sql: sqlite,
      transactionSync: (fn) => sqlite.transactionSync(fn),
      deleteAll: async () => {},
    },
    blockConcurrencyWhile(fn) { return fn(); },
  };
  const pos = new Pos(ctx, {});
  let cookie = '';
  let csrf = '';
  async function call(method, url, body) {
    const headers = { ...(cookie ? { cookie } : {}), ...(csrf ? { 'x-csrf-token': csrf } : {}) };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await pos.fetch(new Request(`https://store.test${url}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }));
    const set = res.headers.getSetCookie?.() || [];
    if (set[0]) cookie = set[0].split(';')[0];
    const data = await res.json().catch(() => ({}));
    if (data.csrf) csrf = data.csrf;
    return { status: res.status, data };
  }
  try {
    await pos.adminInit({ password: 'secret123', email: 'owner@store.local', name: 'Reset Market' });
    assert.equal((await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' })).status, 200);
    assert.equal((await call('PUT', '/api/settings', {
      seller: { name: 'Reset Market', vat: '300000000000003' }, store: { vat_enabled: true },
    })).status, 200);
    const product = await call('POST', '/api/products', { name_ar: 'سلعة', name_en: 'Item', price: 300, stock: 9, barcode: '123' });
    assert.equal(product.status, 201);
    assert.equal((await call('POST', '/api/customers', { name: 'Customer One', phone: '0500000000' })).status, 201);
    const sale = await call('POST', '/api/sales', {
      items: [{ id: product.data.product.id, qty: 1 }], payments: [{ method: 'cash', amount: 300 }], client_ref: 'reset-test-1',
    });
    assert.equal(sale.status, 200);

    const result = await pos.adminResetAccount();
    assert.equal(result.ok, true);
    assert.ok(result.removed.sales >= 1 && result.removed.products >= 1 && result.removed.customers >= 1);
    for (const table of ['sales', 'sale_items', 'payments', 'products', 'customers', 'stock_levels', 'stock_moves', 'held_carts', 'alerts']) {
      assert.equal(sqlite.exec(`SELECT COUNT(*) AS n FROM ${table}`).toArray()[0].n, 0, 'cleared: ' + table);
    }
    assert.equal(Number(pos.getSetting('sequence')) || 0, 0, 'invoice counter restarts');
    const seller = pos.getSetting('seller');
    assert.equal(seller.name, 'Reset Market', 'store settings stay');
    assert.equal(seller.vat, '300000000000003');
    // The same owner login still works after the reset.
    cookie = ''; csrf = '';
    const login = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    assert.equal(login.status, 200, JSON.stringify(login.data));
  } finally {
    sqlite.close();
  }
});
