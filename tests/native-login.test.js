import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
const { startLocalServer } = await import('../desktop/local/server.js');
const { openSqlite } = await import('../desktop/local/sqlite.js');
const { Pos } = await import('../desktop/local/worker-local.js');

test('a fresh Windows computer waits for platform admin approval before the first sign-in', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-approval-'));
  let deviceStatus = 'pending';
  const calls = [];
  const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
    status, headers: { 'content-type': 'application/json', ...headers },
  });
  const fakeNet = async (url, init = {}) => {
    const target = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    calls.push({ url: target, method });
    if (target.endsWith('/login')) {
      return json({ ok: true, csrf: 'cloud-csrf' }, 200, { 'set-cookie': 'pos_sid=cloud-token; Path=/; HttpOnly' });
    }
    if (target.endsWith('/devices/request')) return json({ ok: true, status: deviceStatus });
    if (target.endsWith('/activate')) return json({ ok: true, bound: true });
    if (target.endsWith('/sync/data')) return json({ data: null });
    if (target.endsWith('/settings')) return json({ settings: {}, branches: [] });
    if (target.endsWith('/onboarding')) return json({ ok: true });
    if (target.endsWith('/sync/summary')) return json({ ok: true });
    return json({}, 404);
  };
  const srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public'), netFetch: fakeNet });
  const base = `http://127.0.0.1:${srv.port}`;
  const post = async (urlPath, body) => {
    const res = await fetch(base + urlPath, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const set = res.headers.getSetCookie?.() || [];
    return { status: res.status, data: await res.json().catch(() => ({})), cookie: set[0] ? set[0].split(';')[0] : '' };
  };
  try {
    const state = await (await fetch(base + '/api/state')).json();
    assert.equal(state.needsSetup, false);
    assert.equal(state.needsEnrolment, true, 'fresh computer reports that it needs enrolment');
    assert.equal(state.authed, false);

    const creds = { url: 'https://sns-pos.obiz.workers.dev/s/test-store', email: 'owner@store.local', secret: 'secret123' };
    let r = await post('/local-cloud/enrol', creds);
    assert.equal(r.status, 202, JSON.stringify(r.data));
    assert.equal(r.data.pending, true);
    assert.equal(r.data.code, 'device_pending');
    r = await post('/api/login', { identifier: creds.email, secret: creds.secret });
    assert.equal(r.status, 401, 'a pending computer gets no local account');

    deviceStatus = 'approved';
    r = await post('/local-cloud/enrol', creds);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.connected, true);
    assert.ok(calls.some((c) => c.url.endsWith('/devices/request')), 'asks the platform admin first');
    assert.ok(calls.some((c) => c.url.endsWith('/activate')), 'binds the machine after approval');
    const reqIndex = calls.findIndex((c) => c.url.endsWith('/devices/request'));
    const actIndex = calls.findIndex((c) => c.url.endsWith('/activate'));
    assert.ok(reqIndex < actIndex, 'approval comes before machine binding');

    r = await post('/api/login', { identifier: creds.email, secret: creds.secret });
    assert.equal(r.status, 200, 'the owner can sign in on the approved computer');
  } finally {
    await srv.close();
  }
});

test('worker limits computer requests, store data updates and row counts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-limiter-'));
  const sqlite = await openSqlite(path.join(dir, 'limit.sqlite'));
  const ctx = {
    storage: { sql: sqlite, transactionSync: (fn) => sqlite.transactionSync(fn), deleteAll: async () => {} },
    blockConcurrencyWhile(fn) { return fn(); },
  };
  const pos = new Pos(ctx, {});
  await pos.adminInit({ password: 'secret123', email: 'owner@store.local', name: 'Limit Market', category: 'supermarket' });
  let cookie = '';
  let csrf = '';
  const call = async (method, url, body) => {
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
  };
  const login = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
  assert.equal(login.status, 200, JSON.stringify(login.data));

  // Many different computer ids still share one limit for the owner.
  for (let i = 0; i < 12; i++) {
    const r = await call('POST', '/api/devices/request', { device_id: `pc-limit-test-${String(i).padStart(4, '0')}`, name: `PC ${i}` });
    assert.equal(r.status, 200, `request ${i + 1}: ${JSON.stringify(r.data)}`);
  }
  let r = await call('POST', '/api/devices/request', { device_id: 'pc-limit-test-9999', name: 'PC extra' });
  assert.equal(r.status, 429);
  assert.equal(r.data.error.code, 'slow_down');
  const deviceRows = sqlite.exec("SELECT COUNT(*) AS n FROM devices WHERE device_id LIKE 'pc-limit-test-%'").toArray()[0].n;
  assert.ok(deviceRows <= 12, 'extra requests do not add rows');

  // Too many rows are refused before they are written.
  const many = { sales: Array.from({ length: 12001 }, (_, i) => ({ id: i + 1 })) };
  r = await call('POST', '/api/sync/data', { data: many });
  assert.equal(r.status, 413);
  assert.equal(r.data.error.code, 'too_many_rows');

  // Small data updates are throttled so the account is not written all day.
  let okCount = 0;
  let limited = null;
  for (let i = 0; i < 20; i++) {
    r = await call('POST', '/api/sync/data', { data: { sales: [{ id: i + 1 }] } });
    if (r.status === 200) okCount++;
    else { limited = r; break; }
  }
  assert.equal(okCount, 19, '19 small updates fit in the 20 per 15 minute window');
  assert.ok(limited && limited.status === 429, `later updates are limited: ${JSON.stringify(limited)}`);
});
