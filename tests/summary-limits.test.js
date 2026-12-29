import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedLocalAccount } from './helpers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { startLocalServer } = await import('../desktop/local/server.js');
const { openSqlite } = await import('../desktop/local/sqlite.js');
const { Pos } = await import('../desktop/local/worker-local.js');
const { createAndroidRuntime, patchResponse } = await import('../public/js/android-runtime.js');

const todayKey = () => new Date(Date.now() + 10800000).toISOString().slice(0, 10);

test('desktop summary uses the UTC+3 day, sends evening sales on the right day, and allows only one manual send per day', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-summary-limit-'));
  await seedLocalAccount(dataDir, { email: 'limit@store.local', password: 'secret123' });
  const calls = [];
  const fakeNet = async (url, init = {}) => {
    const body = typeof init.body === 'string' ? init.body : '';
    calls.push({ url: String(url), method: init.method || 'GET', body });
    if (String(url).endsWith('/login')) {
      return new Response(JSON.stringify({ ok: true, csrf: 'online-csrf' }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'pos_sid=online-token; Path=/; HttpOnly' },
      });
    }
    if (String(url).endsWith('/settings')) return new Response(JSON.stringify({ settings: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (String(url).endsWith('/onboarding')) return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (String(url).endsWith('/sync/summary')) return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  };
  let srv;
  try {
    srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public'), netFetch: fakeNet });
    const base = `http://127.0.0.1:${srv.port}`;
    let cookie = '';
    let csrf = '';
    async function call(method, url, body) {
      const res = await fetch(base + url, {
        method,
        headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(csrf ? { 'x-csrf-token': csrf } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const set = res.headers.getSetCookie?.() || [];
      if (set[0]) cookie = set[0].split(';')[0];
      let data = {};
      try { data = await res.json(); } catch { /* empty */ }
      return { status: res.status, data };
    }
    const login = await call('POST', '/api/login', { identifier: 'limit@store.local', secret: 'secret123' });
    csrf = login.data.csrf;
    let r = await call('PUT', '/api/settings', { seller: { name: 'Limit Market', vat: '300000000000003' }, store: { currency: 'SAR' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await call('POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 100, stock: 5 });
    const productId = r.data.product.id;
    r = await call('POST', '/api/sales', { items: [{ id: productId, qty: 1 }], payments: [{ method: 'cash', amount: 100 }], client_ref: 'limit-sale-1' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await call('POST', '/local-cloud/connect', { url: 'https://sns-pos.obiz.workers.dev/s/limit-store', email: 'limit@store.local', secret: 'secret123' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await new Promise((resolve) => setTimeout(resolve, 80));

    // 21:30 UTC is 00:30 next day in Saudi time. It belongs to the new day and hour 0.
    const dbFile = path.join(dataDir, 'database', 'pos.sqlite');
    const sqlite = await openSqlite(dbFile);
    const lateEvening = Date.parse('2026-01-15T21:30:00Z');
    sqlite.exec('UPDATE sales SET ts=?', lateEvening);
    sqlite.close();

    r = await call('POST', '/local-cloud/sync', { day: '2026-01-16' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.summary.day, '2026-01-16');
    assert.equal(r.data.summary.sales_count, 1);
    assert.equal(r.data.summary.total, 100);
    assert.equal(r.data.summary.hours[0], 100, 'evening sale counted in the Saudi day hour 0');
    assert.equal(r.data.summary.hours[21], 0, 'evening sale is not left on the UTC day hour 21');

    // Move the sale back to now, then send today's summary manually.
    const sqlite2 = await openSqlite(dbFile);
    sqlite2.exec('UPDATE sales SET ts=?', Date.now());
    sqlite2.close();
    const today = todayKey();
    calls.length = 0;
    r = await call('POST', '/local-cloud/sync', {});
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.summary.day, today);
    const todayCalls = () => calls.filter((c) => c.method === 'POST' && c.url.endsWith('/sync/summary'));
    assert.equal(todayCalls().length, 1);
    const first = JSON.parse(todayCalls()[0].body);
    assert.equal(first.kind, 'manual');
    assert.equal(first.day, today);

    // The second manual send on the same day is refused and sends nothing.
    r = await call('POST', '/local-cloud/sync', {});
    assert.equal(r.status, 429);
    assert.equal(r.data.error.code, 'summary_limit');
    assert.match(r.data.error.message, /already sent manually/);
    assert.equal(todayCalls().length, 1, 'no second manual summary sent');
    const cloud = JSON.parse(fs.readFileSync(path.join(dataDir, 'config', 'cloud.json'), 'utf8'));
    assert.ok(cloud.summarySends && cloud.summarySends[today] && cloud.summarySends[today].manual, 'manual send is recorded for today');
    assert.equal(cloud.summarySends[today].auto, undefined, 'the automatic send slot stays free');
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Android app also limits the manual summary to one send per day', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-android-summary-limit-'));
  const sqlite = await openSqlite(path.join(dataDir, 'pos.sqlite'));
  const files = new Map();
  const store = new Map();
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  const bridge = {
    sqlExec(sql, paramsJson) {
      try { return JSON.stringify(sqlite.exec(sql, ...JSON.parse(paramsJson || '[]')).toArray()); }
      catch (error) { return JSON.stringify({ __sqlError: String(error?.message || error) }); }
    },
    deviceInfo() { return JSON.stringify({ platform: 'android', brand: 'Test', model: 'POS', name: 'Test POS', sdk: 23 }); },
    readDataFile(rel) { return files.has(rel) ? files.get(rel) : null; },
    writeDataFile(rel, content) { files.set(rel, content); return true; },
    backupDatabase() { return true; },
    sqlIntegrity() { return 'ok'; },
  };
  const summaryCalls = [];
  const requestNative = async (kind, payload) => {
    if (kind !== 'httpRequest') return { failed: true, error: 'unsupported' };
    const url = String(payload.url || '');
    if (url.endsWith('/sync/summary')) {
      summaryCalls.push(JSON.parse(payload.body || '{}'));
      return { ok: true, status: 200, body: JSON.stringify({ ok: true }), headers: { 'content-type': 'application/json' }, setCookies: [] };
    }
    if (url.endsWith('/sync/data')) return { ok: true, status: 200, body: JSON.stringify({ data: null, updatedAt: 0 }), headers: {}, setCookies: [] };
    return { ok: true, status: 200, body: '{}', headers: {}, setCookies: [] };
  };
  const RealResponse = globalThis.Response;
  patchResponse(globalThis);
  let runtime;
  try {
    runtime = await createAndroidRuntime({
      bridge, PosClass: Pos, origin: 'https://pos.local', storage, requestNative,
      startTimers: false, onlineLock: false,
    });
    runtime.store.pos.setSetting('account', {
      pass: await runtime.store.pos.hashPassword('secret123'), email: 'android@store.local',
    });
    const call = async (method, url, body, csrf) => {
      const res = await runtime.fetch(url, {
        method,
        headers: { 'content-type': 'application/json', ...(csrf ? { 'x-csrf-token': csrf } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };
    let r = await call('POST', '/api/login', { identifier: 'android@store.local', secret: 'secret123' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const csrf = r.data.csrf;
    r = await call('PUT', '/api/settings', { seller: { name: 'Android Market', vat: '300000000000003' }, store: { currency: 'SAR' } }, csrf);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await call('POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 100, stock: 5 }, csrf);
    const productId = r.data.product.id;
    r = await call('POST', '/api/sales', { items: [{ id: productId, qty: 1 }], payments: [{ method: 'cash', amount: 100 }], client_ref: 'android-limit-1' }, csrf);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    files.set('config/cloud.json', JSON.stringify({
      base: 'https://sns-pos.obiz.workers.dev/api/s/android-store',
      storeUrl: 'https://sns-pos.obiz.workers.dev/s/android-store',
      email: 'android@store.local', cookie: 'pos_sid=test', csrf: 'online-csrf',
      setupSynced: true, settingsPush: false,
    }));

    const today = todayKey();
    r = await call('POST', '/local-cloud/sync', {});
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.summary.day, today);
    assert.equal(r.data.summary.total, 100);
    assert.equal(summaryCalls.length, 1);
    assert.equal(summaryCalls[0].day, today);
    assert.equal(summaryCalls[0].kind, 'manual');

    r = await call('POST', '/local-cloud/sync', {});
    assert.equal(r.status, 429);
    assert.equal(r.data.error.code, 'summary_limit');
    assert.match(r.data.error.message, /already sent manually/);
    assert.equal(summaryCalls.length, 1, 'Android sends no second manual summary on the same day');
    const cloud = JSON.parse(files.get('config/cloud.json'));
    assert.ok(cloud.summarySends && cloud.summarySends[today] && cloud.summarySends[today].manual);
    assert.equal(cloud.summarySends[today].auto, undefined, 'the automatic send slot stays free on Android');
  } finally {
    globalThis.Response = RealResponse;
    try { await runtime?.close(); } catch { /* ignore */ }
    try { sqlite.close(); } catch { /* ignore */ }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('cloud store allows one automatic and one manual summary a day, and keeps earlier days open for catch-up', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-summary-worker-limit-'));
  let sqlite;
  try {
    sqlite = await openSqlite(path.join(dir, 'cloud.sqlite'));
    const ctx = {
      storage: { sql: sqlite, transactionSync: (fn) => sqlite.transactionSync(fn), deleteAll: async () => {} },
      blockConcurrencyWhile(fn) { return fn(); },
    };
    const pos = new Pos(ctx, {});
    await pos.adminInit({ password: 'secret123', email: 'owner@store.local', name: 'Limit Market', category: 'supermarket' });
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
    const login = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    assert.equal(login.status, 200, JSON.stringify(login.data));
    const today = todayKey();
    const base = { day: today, currency: 'SAR', sales_count: 1, gross: 100, discount: 0, net: 87, vat: 13, total: 100, cash: 100 };

    // The first manual send works. A second manual send is refused.
    let r = await call('POST', '/api/sync/summary', base);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await call('POST', '/api/sync/summary', { ...base, kind: 'manual' });
    assert.equal(r.status, 429);
    assert.equal(r.data.error.code, 'summary_limit');
    assert.match(r.data.error.message, /already sent manually/);

    // The automatic send (11:30) is still allowed and adds the later sales.
    r = await call('POST', '/api/sync/summary', { ...base, kind: 'auto', sales_count: 2, gross: 250, net: 217, vat: 33, total: 250, cash: 250 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await call('POST', '/api/sync/summary', { ...base, kind: 'auto' });
    assert.equal(r.status, 429);
    assert.equal(r.data.error.code, 'summary_limit');

    r = await call('GET', '/api/sync/summary');
    assert.equal(r.status, 200);
    const todayRows = r.data.summaries.filter((s) => s.day === today);
    assert.equal(todayRows.length, 1, 'one summary row per day');
    assert.equal(todayRows[0].total, 250, 'automatic send contains the full day total so far');
    assert.equal(todayRows[0].sales_count, 2);

    // A missed earlier day can still be sent again by catch-up.
    r = await call('POST', '/api/sync/summary', { ...base, day: '2026-01-02', kind: 'manual' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await call('POST', '/api/sync/summary', { ...base, day: '2026-01-02', kind: 'manual' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
