import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { openSqlite } = await import('../desktop/local/sqlite.js');
const { Pos } = await import('../desktop/local/worker-local.js');

async function makePos(dir) {
  const sqlite = await openSqlite(path.join(dir, 'store.sqlite'));
  const ctx = {
    storage: { sql: sqlite, transactionSync: (fn) => sqlite.transactionSync(fn), deleteAll: async () => {} },
    blockConcurrencyWhile(fn) { return fn(); },
  };
  const pos = new Pos(ctx, {});
  await pos.adminInit({ password: 'secret123', email: 'owner@store.local', name: 'Test Market', category: 'cafe' });
  const call = async (method, urlPath, body, auth = {}) => {
    const headers = { ...(auth.cookie ? { cookie: auth.cookie } : {}), ...(auth.csrf ? { 'x-csrf-token': auth.csrf } : {}) };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await pos.fetch(new Request('https://store.test' + urlPath, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
    const set = res.headers.getSetCookie?.() || [];
    return { status: res.status, data: await res.json().catch(() => ({})), cookie: set[0] ? set[0].split(';')[0] : '' };
  };
  const login = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
  const auth = { cookie: login.cookie, csrf: login.data.csrf };
  await call('PUT', '/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' }, store: { vat_enabled: true } }, auth);
  return { pos, sqlite, call, auth };
}

test('a synced sale can be refunded after its product id is lost', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-refund-sync-'));
  try {
    const pos = await makePos(dir);
    const product = await pos.call('POST', '/api/products', { name_ar: 'خبز', name_en: 'Bread', price: 100, stock: 10 }, pos.auth);
    const sale = await pos.call('POST', '/api/sales', { items: [{ id: product.data.product.id, qty: 2 }], payments: [{ method: 'cash', amount: 200 }], client_ref: 'refund-null-1' }, pos.auth);
    const saleId = sale.data.sale.id;
    // A device that pulls this sale from the shared copy has no local product id.
    pos.sqlite.exec('UPDATE sale_items SET product_id=NULL WHERE sale_id=?', saleId);
    let r = await pos.call('POST', '/api/returns', { sale_id: saleId, items: [{ index: 0, qty: 1 }], refund_method: 'cash' }, pos.auth);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.return.total, 100);
    assert.equal(r.data.items[0].product_id, null);
    r = await pos.call('POST', '/api/returns', { sale_id: saleId, items: [{ index: 0, qty: 1 }], refund_method: 'cash' }, pos.auth);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    r = await pos.call('POST', '/api/returns', { sale_id: saleId, items: [{ index: 0, qty: 1 }], refund_method: 'cash' }, pos.auth);
    assert.equal(r.status, 400);
    assert.equal(r.data.error.code, 'too_many');
    const moves = pos.sqlite.exec("SELECT COUNT(*) AS n FROM stock_moves WHERE kind='return'").toArray()[0].n;
    assert.equal(moves, 0, 'a line without a local product id moves no stock');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
