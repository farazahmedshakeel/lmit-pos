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

test('Windows app sends a missed day total when it starts again after the night', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-catchup-'));
  await seedLocalAccount(dataDir, { email: 'cloud@store.local', password: 'secret123' });
  const calls = [];
  const fakeNet = async (url, init = {}) => {
    const body = typeof init.body === 'string' ? init.body : '';
    calls.push({ url: String(url), method: init.method || 'GET', body });
    if (String(url).endsWith('/activate')) return new Response(JSON.stringify({ ok: true, bound: true, hasData: true }), { status: 200, headers: { 'content-type': 'application/json' } });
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
    const login = await call('POST', '/api/login', { identifier: 'cloud@store.local', secret: 'secret123' });
    csrf = login.data.csrf;
    const saved = await call('PUT', '/api/settings', { seller: { name: 'Cloud Market', vat: '300000000000003' }, store: { currency: 'SAR' } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    const product = await call('POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 100, stock: 5 });
    assert.equal(product.status, 201, JSON.stringify(product.data));
    const sale = await call('POST', '/api/sales', { items: [{ id: product.data.product.id, qty: 1 }], payments: [{ method: 'cash', amount: 100 }], client_ref: 'catchup-sale-1' });
    assert.equal(sale.status, 200, JSON.stringify(sale.data));
    const connect = await call('POST', '/local-cloud/connect', { url: 'https://sns-pos.obiz.workers.dev/s/cloud-store', email: 'cloud@store.local', secret: 'secret123' });
    assert.equal(connect.status, 200);
    await srv.close();
    srv = null;

    // Move that sale to yesterday, as if the shop closed before the nightly sync.
    const dbFile = path.join(dataDir, 'database', 'pos.sqlite');
    const sqlite = await openSqlite(dbFile);
    const yesterday = new Date(Date.now() - 86400_000);
    const p2 = (n) => String(n).padStart(2, '0');
    const yesterdayKey = `${yesterday.getFullYear()}-${p2(yesterday.getMonth() + 1)}-${p2(yesterday.getDate())}`;
    const saleTs = sqlite.exec('SELECT ts FROM sales LIMIT 1').toArray()[0].ts;
    sqlite.exec('UPDATE sales SET ts=?', saleTs - 86400_000);
    sqlite.close();

    calls.length = 0;
    srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public'), netFetch: fakeNet, cloudCatchUpDelayMs: 10 });
    await new Promise((resolve) => setTimeout(resolve, 150));

    const summaryCall = calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/s/cloud-store/sync/summary'));
    assert.ok(summaryCall, 'missed day summary sent on start');
    const summary = JSON.parse(summaryCall.body);
    assert.equal(summary.day, yesterdayKey);
    assert.equal(summary.sales_count, 1);
    assert.equal(summary.total, 100);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Windows app rejects employee online login and asks to reconnect after the owner session ends', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-cloud-auth-'));
  let loginEmployee = true;
  let summaryUnauthorized = false;
  const fakeNet = async (url, init = {}) => {
    const target = String(url);
    if (target.endsWith('/activate')) return new Response(JSON.stringify({ ok: true, bound: true, hasData: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (target.endsWith('/login')) {
      const body = JSON.parse(init.body || '{}');
      assert.equal(body.desktop, true, 'desktop connection flag is sent');
      return new Response(JSON.stringify({
        ok: true, csrf: 'online-csrf',
        employee: loginEmployee ? { id: 1, name: 'Cashier', role: 'cashier' } : null,
      }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'pos_sid=online-token; Path=/; HttpOnly' },
      });
    }
    if (target.endsWith('/settings')) return new Response(JSON.stringify({ settings: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (target.endsWith('/onboarding')) return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (target.endsWith('/sync/summary')) {
      if (summaryUnauthorized) return new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Sign in first.' } }), { status: 401, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  };
  let srv;
  try {
    srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public'), netFetch: fakeNet });
    const base = `http://127.0.0.1:${srv.port}`;
    const post = async (url, body) => {
      const res = await fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, data: await res.json().catch(() => ({})) };
    };
    let r = await post('/local-cloud/connect', { url: 'https://sns-pos.obiz.workers.dev/s/auth-store', email: 'owner@store.local', secret: 'secret123' });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'owner_only');

    loginEmployee = false;
    summaryUnauthorized = true;
    r = await post('/local-cloud/connect', { url: 'https://sns-pos.obiz.workers.dev/s/auth-store', email: 'owner@store.local', secret: 'secret123' });
    assert.equal(r.status, 200);
    assert.equal(r.data.connected, true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    r = await post('/local-cloud/sync', {});
    assert.equal(r.status, 401);
    assert.match(r.data.error.message, /Connect the store again/);
    const status = await (await fetch(base + '/local-cloud/status')).json();
    assert.equal(status.connected, false);
    assert.equal(status.error, 'session_expired');
    assert.equal(status.url, 'https://sns-pos.obiz.workers.dev/s/auth-store');
    assert.equal(status.email, 'owner@store.local');
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Windows app sends a failed day again after the internet comes back', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-retry-'));
  await seedLocalAccount(dataDir, { email: 'retry@store.local', password: 'secret123' });
  const calls = [];
  let failSummary = false;
  const fakeNet = async (url, init = {}) => {
    const body = typeof init.body === 'string' ? init.body : '';
    const target = String(url);
    calls.push({ url: target, method: init.method || 'GET', body });
    if (target.endsWith('/activate')) return new Response(JSON.stringify({ ok: true, bound: true, hasData: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (target.endsWith('/login')) {
      return new Response(JSON.stringify({ ok: true, csrf: 'online-csrf' }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'pos_sid=online-token; Path=/; HttpOnly' },
      });
    }
    if (target.endsWith('/settings')) return new Response(JSON.stringify({ settings: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (target.endsWith('/onboarding')) return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (target.endsWith('/sync/summary')) {
      if (failSummary) return new Response(JSON.stringify({ error: { code: 'offline', message: 'No internet.' } }), { status: 503, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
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
    const login = await call('POST', '/api/login', { identifier: 'retry@store.local', secret: 'secret123' });
    csrf = login.data.csrf;
    const saved = await call('PUT', '/api/settings', { seller: { name: 'Retry Market', vat: '300000000000003' }, store: { currency: 'SAR' } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    const product = await call('POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 100, stock: 5 });
    assert.equal(product.status, 201, JSON.stringify(product.data));
    const sale = await call('POST', '/api/sales', { items: [{ id: product.data.product.id, qty: 1 }], payments: [{ method: 'cash', amount: 100 }], client_ref: 'retry-sale-1' });
    assert.equal(sale.status, 200, JSON.stringify(sale.data));
    const connect = await call('POST', '/local-cloud/connect', { url: 'https://sns-pos.obiz.workers.dev/s/retry-store', email: 'retry@store.local', secret: 'secret123' });
    assert.equal(connect.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 30));
    await srv.close();
    srv = null;

    const dbFile = path.join(dataDir, 'database', 'pos.sqlite');
    const sqlite = await openSqlite(dbFile);
    const yesterday = new Date(Date.now() - 86400_000);
    const p2 = (n) => String(n).padStart(2, '0');
    const yesterdayKey = `${yesterday.getFullYear()}-${p2(yesterday.getMonth() + 1)}-${p2(yesterday.getDate())}`;
    const saleTs = sqlite.exec('SELECT ts FROM sales LIMIT 1').toArray()[0].ts;
    sqlite.exec('UPDATE sales SET ts=?', saleTs - 86400_000);
    sqlite.close();

    calls.length = 0;
    failSummary = true;
    srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public'), netFetch: fakeNet, cloudCatchUpDelayMs: 5, cloudRetryMs: 40 });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/sync/summary')).length, 1, 'first try failed');
    failSummary = false;
    await new Promise((resolve) => setTimeout(resolve, 150));

    const attempts = calls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/s/retry-store/sync/summary'));
    assert.ok(attempts.length >= 2, 'the failed day is sent again');
    const dayAttempt = attempts.map((c) => JSON.parse(c.body)).find((s) => s.day === yesterdayKey);
    assert.ok(dayAttempt, 'the failed day is sent again');
    assert.equal(dayAttempt.sales_count, 1);
    assert.equal(dayAttempt.total, 100);
    const cloud = JSON.parse(fs.readFileSync(path.join(dataDir, 'config', 'cloud.json'), 'utf8'));
    assert.ok(cloud.sentDays && cloud.sentDays[yesterdayKey], 'the day is marked as sent after the retry');
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
