import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedLocalAccount } from './helpers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { openSqlite } = await import('../desktop/local/sqlite.js');
const { Pos } = await import('../desktop/local/worker-local.js');
const { startLocalServer } = await import('../desktop/local/server.js');

function localCall(base) {
  let cookie = '';
  let csrf = '';
  return async function call(method, urlPath, body) {
    const res = await fetch(base + urlPath, {
      method,
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(csrf ? { 'x-csrf-token': csrf } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.getSetCookie?.() || [];
    if (set[0]) cookie = set[0].split(';')[0];
    let data = {};
    try { data = await res.json(); } catch { /* empty */ }
    if (data.csrf) csrf = data.csrf;
    return { status: res.status, data, headers: res.headers };
  };
}

test('two computers keep all sales while syncing at the same time, retries do not duplicate, and a failed connection catches up', async () => {
  const cloudDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-sync-cloud-'));
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-sync-a-'));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-sync-b-'));
  let cloudSqlite;
  let srvA, srvB;
  try {
    // Shared online store (the real worker class and SQL logic).
    cloudSqlite = await openSqlite(path.join(cloudDir, 'cloud.sqlite'));
    const ctx = {
      storage: { sql: cloudSqlite, transactionSync: (fn) => cloudSqlite.transactionSync(fn), deleteAll: async () => {} },
      blockConcurrencyWhile(fn) { return fn(); },
    };
    const cloud = new Pos(ctx, {});
    await cloud.adminInit({ password: 'secret123', email: 'owner@store.local', name: 'Shared Market', category: 'cafe' });
    const cloudLoginRes = await cloud.fetch(new Request('https://cloud.test/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'owner@store.local', secret: 'secret123' }),
    }));
    const cloudLogin = await cloudLoginRes.json();
    const cloudCookie = (cloudLoginRes.headers.getSetCookie?.() || [])[0].split(';')[0];
    const cloudAuth = { cookie: cloudCookie, csrf: cloudLogin.csrf };
    assert.ok(cloudCookie && cloudAuth.csrf, 'shared store owner signed in');

    let failBasic = false;
    const fakeNet = async (url, init = {}) => {
      const u = new URL(String(url));
      const target = u.pathname.replace(/^\/api\/s\/shared-store/, '/api');
      if (target === '/api/login') {
        return new Response(JSON.stringify({ ok: true, csrf: 'local-cloud-csrf' }), {
          status: 200, headers: { 'content-type': 'application/json', 'set-cookie': 'pos_sid=local-cloud-token; Path=/; HttpOnly' },
        });
      }
      const method = String(init.method || 'GET').toUpperCase();
      if (target === '/api/sync/data' && method === 'POST' && failBasic) throw new Error('offline');
      const headers = { 'content-type': 'application/json', cookie: cloudAuth.cookie, 'x-csrf-token': cloudAuth.csrf };
      const res = await cloud.fetch(new Request('https://cloud.test' + target + u.search, {
        method, headers, body: init.body === undefined ? undefined : init.body,
      }));
      return new Response(await res.text(), { status: res.status, headers: { 'content-type': 'application/json' } });
    };

    await seedLocalAccount(dirA, { email: 'owner@store.local', password: 'secret123' });
    await seedLocalAccount(dirB, { email: 'owner@store.local', password: 'secret123' });
    srvA = await startLocalServer({ dataDir: dirA, publicDir: path.join(root, 'public'), netFetch: fakeNet });
    srvB = await startLocalServer({ dataDir: dirB, publicDir: path.join(root, 'public'), netFetch: fakeNet });
    const A = localCall(`http://127.0.0.1:${srvA.port}`);
    const B = localCall(`http://127.0.0.1:${srvB.port}`);

    async function prepare(call, label) {
      let r = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      r = await call('PUT', '/api/settings', { seller: { name: 'Shared Market', vat: '300000000000003' }, store: { vat_enabled: true } });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      r = await call('POST', '/api/products', { name_ar: `ماء ${label}`, name_en: `Water ${label}`, barcode: `62810070000${label === 'A' ? '11' : '28'}`, price: 100, stock: 5 });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      const productId = r.data.product.id;
      r = await call('POST', '/local-cloud/connect', { url: 'https://sns-pos.obiz.workers.dev/s/shared-store', email: 'owner@store.local', secret: 'secret123' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      return productId;
    }
    const prodA = await prepare(A, 'A');
    const prodB = await prepare(B, 'B');

    async function sell(call, productId, ref) {
      const r = await call('POST', '/api/sales', { items: [{ id: productId, qty: 1 }], payments: [{ method: 'cash', amount: 100 }], client_ref: ref });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      return r.data.sale;
    }
    const saleA1 = await sell(A, prodA, 'pcA-1');
    const saleB1 = await sell(B, prodB, 'pcB-1');

    // Both computers sync at the same moment.
    const [syncA, syncB] = await Promise.all([A('POST', '/local-cloud/sync', { day: '2026-01-01' }), B('POST', '/local-cloud/sync', { day: '2026-01-01' })]);
    assert.equal(syncA.status, 200, JSON.stringify(syncA.data));
    assert.equal(syncB.status, 200, JSON.stringify(syncB.data));
    // One more sync round lets each computer pull what the other pushed.
    assert.equal((await A('POST', '/local-cloud/sync', { day: '2026-01-01' })).status, 200);
    assert.equal((await B('POST', '/local-cloud/sync', { day: '2026-01-01' })).status, 200);

    async function salesOf(call) {
      const r = await call('GET', '/api/sales?limit=200');
      assert.equal(r.status, 200);
      return r.data.sales;
    }
    let salesA = await salesOf(A);
    let salesB = await salesOf(B);
    assert.equal(salesA.length, 2, 'computer A has both sales');
    assert.equal(salesB.length, 2, 'computer B has both sales');
    assert.deepEqual(new Set(salesA.map((s) => s.number)).size, 2, 'invoice numbers are unique on A');
    assert.deepEqual(new Set(salesB.map((s) => s.number)).size, 2, 'invoice numbers are unique on B');
    assert.ok(salesA.some((s) => s.number === saleA1.number));
    assert.ok(salesB.some((s) => s.number === saleB1.number));

    // The imported sale keeps its items, payment and cashier on the other computer.
    const imported = salesA.find((s) => s.total === 100 && s.id !== salesA.find((x) => x.number === saleA1.number)?.id);
    assert.ok(imported, 'A sees B sale');
    const detail = await A('GET', `/api/sales/${imported.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.data.items.length, 1);
    assert.equal(detail.data.payments.length, 1);
    assert.equal(detail.data.payments[0].amount, 100);
    assert.equal(detail.data.sale.cashier, 'owner');

    // Foreign items never touch this computer's stock.
    let productsA = (await A('GET', '/api/products?branch=1')).data.products;
    let productsB = (await B('GET', '/api/products?branch=1')).data.products;
    assert.equal(productsA.find((p) => p.id === prodA).stock, 4, 'A stock only moved for A own sale');
    assert.equal(productsB.find((p) => p.id === prodB).stock, 4, 'B stock only moved for B own sale');

    // Sending the same data again never makes a duplicate sale.
    assert.equal((await A('POST', '/local-cloud/sync', { day: '2026-01-01' })).status, 200);
    assert.equal((await B('POST', '/local-cloud/sync', { day: '2026-01-01' })).status, 200);
    assert.equal((await salesOf(A)).length, 2);
    assert.equal((await salesOf(B)).length, 2);
    const cloudData = await cloud.fetch(new Request('https://cloud.test/api/sync/data', {
      headers: { cookie: cloudAuth.cookie, 'x-csrf-token': cloudAuth.csrf },
    })).then((r) => r.json());
    assert.equal(cloudData.data.sales.length, 2, 'shared copy has one row per invoice');
    assert.equal(cloudData.data.sale_items.length, 2);
    assert.equal(cloudData.data.payments.length, 2);

    // Failed connection: the sale stays on A and reaches B on the next successful sync.
    failBasic = true;
    const saleA2 = await sell(A, prodA, 'pcA-2');
    const failedSync = await A('POST', '/local-cloud/sync', { day: '2026-01-01' });
    assert.equal(failedSync.status, 200);
    assert.equal(failedSync.data.basicSynced, false, 'failed shared copy push is reported');
    assert.equal((await salesOf(A)).length, 3, 'the new sale is safe on A');
    assert.equal((await salesOf(B)).length, 2, 'B does not have the failed sale yet');

    failBasic = false;
    assert.equal((await A('POST', '/local-cloud/sync', { day: '2026-01-01' })).status, 200);
    assert.equal((await B('POST', '/local-cloud/sync', { day: '2026-01-01' })).status, 200);
    const finalA = await salesOf(A);
    const finalB = await salesOf(B);
    assert.equal(finalA.length, 3);
    assert.equal(finalB.length, 3);
    assert.ok(finalB.some((s) => s.number === saleA2.number));
    assert.equal(new Set(finalB.map((s) => s.number)).size, 3);
    // Retry again: still three invoices everywhere.
    assert.equal((await A('POST', '/local-cloud/sync', { day: '2026-01-01' })).status, 200);
    assert.equal((await salesOf(A)).length, 3);
    assert.equal((await salesOf(B)).length, 3);
  } finally {
    if (srvA) await srvA.close();
    if (srvB) await srvB.close();
    if (cloudSqlite) cloudSqlite.close();
    for (const dir of [cloudDir, dirA, dirB]) fs.rmSync(dir, { recursive: true, force: true });
  }
});
