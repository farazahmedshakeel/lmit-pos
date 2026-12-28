import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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
    status: res.status, data: await res.json().catch(() => ({})),
    cookie: set[0] ? set[0].split(';')[0] : '',
  };
}

test('Smart Center answers the Arabic best-seller sample and alerts on refund-only staff', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-insights-'));
  let sqlite;
  try {
    const made = await makePos(dir);
    const { pos } = made; sqlite = made.sqlite;
    const login = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: login.cookie, csrf: login.data.csrf };
    assert.ok(owner.cookie, 'owner signed in');

    let r = await callPos(pos, 'PUT', '/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' }, store: { vat_enabled: true } }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await callPos(pos, 'POST', '/api/products', { name_ar: 'قهوة عربية', name_en: 'Arabic Coffee', price: 1150, stock: 10, tax: 15 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const productId = r.data.product.id;
    let saleId = 0;
    for (let i = 0; i < 3; i++) {
      r = await callPos(pos, 'POST', '/api/sales', {
        items: [{ id: productId, qty: 1 }], payments: [{ method: 'cash', amount: 1150 }], client_ref: `insights-sale-${i}`,
      }, owner);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      saleId = r.data.sale.id;
    }

    // Three refunds by an employee who made no sales in the last 7 days.
    for (let i = 0; i < 3; i++) {
      sqlite.exec(
        'INSERT INTO returns(number,sale_id,ts,total,vat,net,refund_method,employee,branch_id) VALUES(?,?,?,?,?,?,?,?,?)',
        `R-${i + 1}`, saleId, Date.now(), 100, 15, 85, 'cash', 'Mona', 1,
      );
    }

    r = await callPos(pos, 'GET', '/api/insights', undefined, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const refundAlert = (r.data.alerts || []).find((a) => a.type === 'refunds' && a.who === 'Mona');
    assert.ok(refundAlert, 'refund alert exists for an employee with no sales');
    assert.equal(r.data.daily.top[0].name_ar, 'قهوة عربية');

    r = await callPos(pos, 'POST', '/api/assistant', { question: 'ما أكثر المنتجات مبيعاً هذا الشهر؟', lang: 'ar' }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok((r.data.rows || []).some((row) => String(row[0]).includes('قهوة عربية')), JSON.stringify(r.data));
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Smart Center profit uses returned cost once when a product is on several sale lines', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-insights-dup-'));
  let sqlite;
  try {
    const made = await makePos(dir);
    const { pos } = made; sqlite = made.sqlite;
    const login = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: login.cookie, csrf: login.data.csrf };
    let r = await callPos(pos, 'PUT', '/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' }, store: { vat_enabled: true } }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await callPos(pos, 'POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 100, cost: 40, stock: 10 }, owner);
    const pid = r.data.product.id;
    r = await callPos(pos, 'POST', '/api/sales', { items: [{ id: pid, qty: 1 }, { id: pid, qty: 1 }], payments: [{ method: 'cash', amount: 200 }], client_ref: 'dup-insight-1' }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const saleId = r.data.sale.id;
    r = await callPos(pos, 'POST', '/api/returns', { sale_id: saleId, items: [{ product_id: pid, qty: 1 }], refund_method: 'cash' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.return.total, 100);
    r = await callPos(pos, 'GET', '/api/insights', undefined, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    // One of two units returned: net kept 174 - 87 = 87, cost kept 80 - 40 = 40, profit 47.
    assert.equal(r.data.daily.today.profit, 47);
    r = await callPos(pos, 'POST', '/api/assistant', { question: 'today summary', lang: 'en' }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const profitRow = (r.data.rows || []).find((row) => row[0] === 'Estimated profit');
    assert.ok(profitRow, JSON.stringify(r.data));
    assert.equal(profitRow[1], '0.47 SAR');
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
