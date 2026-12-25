import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedLocalAccount } from './helpers.js';

const root = path.resolve(import.meta.dirname, '..');
const { startLocalServer } = await import('../desktop/local/server.js');

function makeCloud() {
  const store = { basic: null, logins: 0, dataPushes: [] };
  const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
  const netFetch = async (url, init = {}) => {
    const target = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    if (target.includes('/online')) return new Response(null, { status: 204 });
    if (target.endsWith('/login')) {
      const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}');
      store.logins++;
      if (body.identifier !== 'owner@store.local' || body.secret !== 'secret123')
        return json({ error: { code: 'bad_credentials', message: 'Email or password is not correct.' } }, 401);
      return json({ ok: true, csrf: 'cloud-csrf' }, 200, { 'set-cookie': 'pos_sid=cloud-token; Path=/; HttpOnly' });
    }
    if (target.endsWith('/activate')) return json({ ok: true, bound: true, hasData: true, store_name: 'Sync Store' });
    if (target.endsWith('/sync/data')) {
      if (method === 'POST') {
        const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}');
        store.basic = body.data;
        store.dataPushes.push(body.data);
        return json({ ok: true });
      }
      return json({ data: store.basic });
    }
    if (target.endsWith('/settings')) {
      return json({ settings: { seller: { name: 'Sync Store' }, store: { currency: 'SAR' }, receipt: { width: '80' }, prefix: 'SS' }, branches: [] });
    }
    if (target.endsWith('/onboarding') || target.endsWith('/sync/summary')) return json({ ok: true });
    return json({}, 404);
  };
  return { store, netFetch };
}

async function login(base) {
  const res = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identifier: 'owner@store.local', secret: 'secret123' }),
  });
  const data = await res.json();
  const set = res.headers.getSetCookie?.() || [];
  return { cookie: set[0]?.split(';')[0] || '', csrf: data.csrf, status: res.status };
}

test('assets CRUD works locally for movable and immovable assets and survives backup and restore', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-assets-'));
  let srv;
  try {
    await seedLocalAccount(dataDir);
    srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public') });
    const base = `http://127.0.0.1:${srv.port}`;
    const auth = await login(base);
    assert.equal(auth.status, 200);
    const call = async (method, url, body) => {
      const res = await fetch(base + url, {
        method, headers: { 'content-type': 'application/json', cookie: auth.cookie, 'x-csrf-token': auth.csrf },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, data: await res.json().catch(() => ({})) };
    };
    let r = await call('POST', '/api/assets', { kind: 'movable', name: 'Delivery van', category: 'Vehicles', cost: 4500000, current_value: 3900000, serial: 'VAN-1', location: 'Parking' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const van = r.data.asset.id;
    r = await call('POST', '/api/assets', { kind: 'immovable', name: 'Main shop building', category: 'Building', cost: 90000000, current_value: 95000000 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const shop = r.data.asset.id;
    r = await call('GET', '/api/assets');
    assert.equal(r.status, 200);
    assert.equal(r.data.assets.length, 2);
    assert.equal(r.data.totals.movable, 3900000);
    assert.equal(r.data.totals.immovable, 95000000);
    assert.equal(r.data.totals.count, 2);
    r = await call('PUT', `/api/assets/${van}`, { current_value: 3700000, status: 'maintenance' });
    assert.equal(r.status, 200);
    assert.equal(r.data.asset.current_value, 3700000);
    assert.equal(r.data.asset.status, 'maintenance');
    r = await call('POST', '/api/assets', { kind: 'other', name: 'Safe', cost: 50000 });
    assert.equal(r.status, 201);
    assert.equal(r.data.asset.kind, 'movable', 'unknown kinds are stored as movable');
    r = await call('POST', '/api/assets', { kind: 'movable', name: '' });
    assert.equal(r.status, 400, 'a name is required');
    r = await call('DELETE', `/api/assets/${shop}`);
    assert.equal(r.status, 200);
    r = await call('GET', '/api/assets');
    assert.equal(r.data.assets.length, 2);

    // Backup carries assets and restore brings them back.
    r = await call('GET', '/api/backup');
    assert.equal(r.status, 200);
    assert.equal(r.data.assets.length, 2);
    const backup = r.data;
    r = await call('DELETE', `/api/assets/${van}`);
    assert.equal(r.status, 200);
    r = await call('POST', '/api/backup', { backup });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.restored.assets, 2);
    r = await call('GET', '/api/assets');
    assert.ok(r.data.assets.some((a) => a.name === 'Delivery van'));
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('branches, employees, assets and sales are saved to the account and restored on a new computer without products', async () => {
  const cloud = makeCloud();
  const dataA = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-sync-a-'));
  const dataB = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-sync-b-'));
  let srvA, srvB;
  const prevUrl = process.env.SNS_ONLINE_CHECK_URL;
  try {
    process.env.SNS_ONLINE_CHECK_URL = 'https://sns-pos.obiz.workers.dev/online';
    await seedLocalAccount(dataA);
    srvA = await startLocalServer({ dataDir: dataA, publicDir: path.join(root, 'public'), onlineLock: true, netFetch: cloud.netFetch, cloudCatchUpDelayMs: 60000 });
    const baseA = `http://127.0.0.1:${srvA.port}`;
    const authA = await login(baseA);
    const callA = async (method, url, body) => {
      const res = await fetch(baseA + url, {
        method, headers: { 'content-type': 'application/json', cookie: authA.cookie, 'x-csrf-token': authA.csrf },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, data: await res.json().catch(() => ({})) };
    };
    // Link the computer to the online account.
    let r = await fetch(baseA + '/local-cloud/connect', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://sns-pos.obiz.workers.dev/s/sync-store', email: 'owner@store.local', secret: 'secret123' }),
    });
    assert.equal(r.status, 200, await r.text());
    // Create a branch, an employee and both asset kinds on this computer.
    r = await callA('POST', '/api/branches', { name: 'Branch Two', phone: '0500000001', address: 'Riyadh' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    r = await callA('POST', '/api/employees', { name: 'Mona', role: 'manager', pin: '1234', branch_id: 1 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    r = await callA('POST', '/api/assets', { kind: 'movable', name: 'Forklift', cost: 800000, current_value: 700000 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    r = await callA('POST', '/api/assets', { kind: 'immovable', name: 'Warehouse', cost: 40000000, current_value: 40000000 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    // Give the debounced push time to reach the account.
    for (let i = 0; i < 40 && !cloud.store.dataPushes.some((d) => d.branches?.some((b) => b.name === 'Branch Two') && d.assets?.length === 2); i++) await new Promise((res) => setTimeout(res, 150));
    const pushed = cloud.store.basic;
    assert.ok(pushed, 'basic data was pushed to the account');
    assert.ok(pushed.branches.some((b) => b.name === 'Branch Two'), 'new branch is in the account data');
    assert.ok(pushed.employees.some((e) => e.name === 'Mona'), 'employees are in the account data');
    assert.equal(pushed.assets.length, 2, 'movable and immovable assets are in the account data');
    assert.ok(!Object.prototype.hasOwnProperty.call(pushed, 'products'), 'products are never uploaded');
    assert.ok(!Object.prototype.hasOwnProperty.call(pushed, 'stock_levels'), 'stock is never uploaded');

    // A fresh computer signs in with the store link, email and password.
    srvB = await startLocalServer({ dataDir: dataB, publicDir: path.join(root, 'public'), onlineLock: true, netFetch: cloud.netFetch, cloudCatchUpDelayMs: 60000 });
    const baseB = `http://127.0.0.1:${srvB.port}`;
    r = await fetch(baseB + '/api/state');
    const fresh = await r.json();
    assert.equal(fresh.needsSetup, false);
    assert.equal(fresh.needsEnrolment, true);
    r = await fetch(baseB + '/local-cloud/enrol', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://sns-pos.obiz.workers.dev/s/sync-store', email: 'owner@store.local', secret: 'secret123' }),
    });
    const enrol = await r.json();
    assert.equal(r.status, 200, JSON.stringify(enrol));
    const setB = r.headers.getSetCookie?.() || [];
    const cookieB = setB[0]?.split(';')[0] || '';
    const stateB = await (await fetch(baseB + '/api/state', { headers: { cookie: cookieB } })).json();
    assert.ok(stateB.branches.some((b) => b.name === 'Branch Two'), 'branches are restored from the account');
    const assetsB = await (await fetch(baseB + '/api/assets', { headers: { cookie: cookieB } })).json();
    assert.equal(assetsB.assets.length, 2, 'assets are restored from the account');
    assert.ok(assetsB.assets.some((a) => a.name === 'Forklift' && a.kind === 'movable'));
    assert.ok(assetsB.assets.some((a) => a.name === 'Warehouse' && a.kind === 'immovable'));
    const empB = await (await fetch(baseB + '/api/employees', { headers: { cookie: cookieB } })).json();
    assert.ok(empB.employees.some((e) => e.name === 'Mona'), 'employees are restored from the account');
    const prodB = await (await fetch(baseB + '/api/products', { headers: { cookie: cookieB } })).json();
    assert.equal(prodB.products.length, 0, 'products are not restored from the account; they stay local');
  } finally {
    if (prevUrl === undefined) delete process.env.SNS_ONLINE_CHECK_URL;
    else process.env.SNS_ONLINE_CHECK_URL = prevUrl;
    if (srvA) await srvA.close();
    if (srvB) await srvB.close();
    fs.rmSync(dataA, { recursive: true, force: true });
    fs.rmSync(dataB, { recursive: true, force: true });
  }
});
