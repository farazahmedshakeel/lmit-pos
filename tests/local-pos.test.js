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

test('Windows local POS completes sign-in, sale, stock, report, backup and restore without any network service', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-local-'));
  let srv;
  try {
    await seedLocalAccount(dataDir, { email: 'owner@store.local', password: 'secret123' });
    srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public') });
    const base = `http://127.0.0.1:${srv.port}`;
    let cookie = '';
    let csrf = '';
    async function call(method, url, body) {
      const res = await fetch(base + url, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(cookie ? { cookie } : {}),
          ...(csrf ? { 'x-csrf-token': csrf } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const set = res.headers.getSetCookie?.() || [];
      if (set[0]) cookie = set[0].split(';')[0];
      let data = {};
      try { data = await res.json(); } catch { /* empty */ }
      return { status: res.status, data };
    }

    let r = await call('GET', '/api/state');
    assert.equal(r.status, 200);
    assert.equal(r.data.needsSetup, false);
    assert.equal(r.data.needsEnrolment, false, 'the device already has the owner account');

    r = await call('POST', '/api/setup', { email: 'attacker@store.local', password: 'secret123' });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'setup_disabled');

    r = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    assert.equal(r.status, 200);
    csrf = r.data.csrf;
    assert.ok(csrf);

    r = await call('PUT', '/api/settings', {
      seller: { name: 'Test Market', vat: '300000000000003' },
      store: { vat_enabled: true },
    });
    assert.equal(r.status, 200);

    r = await call('POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 200, stock: 10, barcode: '12345' });
    assert.equal(r.status, 201);
    const productId = r.data.product.id;
    assert.equal(r.data.product.stock, 10);

    r = await call('POST', '/api/sales', {
      items: [{ id: productId, qty: 2 }],
      payments: [{ method: 'cash', amount: 500 }],
      client_ref: 'local-sale-1',
    });
    assert.equal(r.status, 200);
    assert.equal(r.data.sale.total, 400);
    assert.equal(r.data.change, 100);
    const saleId = r.data.sale.id;

    r = await call('GET', '/api/products');
    assert.equal(r.data.products[0].stock, 8);

    // A retried checkout with the same reference never makes a second invoice.
    r = await call('POST', '/api/sales', {
      items: [{ id: productId, qty: 2 }],
      payments: [{ method: 'cash', amount: 500 }],
      client_ref: 'local-sale-1',
    });
    assert.equal(r.status, 200);
    assert.equal(r.data.sale.id, saleId);
    assert.equal(r.data.duplicate, true);

    r = await call('GET', '/api/report');
    assert.equal(r.status, 200);
    assert.equal(r.data.totals.total, 400);

    r = await call('GET', '/api/backup');
    assert.equal(r.status, 200);
    assert.equal(r.data.sales.length, 1);
    assert.equal(r.data.products.length, 1);
    const savedBackup = r.data;

    // Restoring a JSON backup over existing data works in the offline app.
    r = await call('POST', '/api/products', { name_ar: 'خبز', name_en: 'Bread', price: 300, stock: 5 });
    assert.equal(r.status, 201);
    r = await call('GET', '/api/products');
    assert.equal(r.data.products.length, 2);
    r = await call('POST', '/api/backup', { backup: savedBackup });
    assert.equal(r.status, 200);
    assert.equal(r.data.restored.products, 1);
    assert.equal(r.data.restored.sales, 1);
    r = await call('GET', '/api/products');
    assert.equal(r.data.products.length, 1);
    assert.equal(r.data.products[0].name_en, 'Water');
    r = await call('GET', '/api/sales');
    assert.equal(r.data.sales.length, 1);

    const page = await fetch(base + '/');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<html/i);

    // Verified SQLite backup is a complete, healthy database file.
    const backup = srv.createBackup('test');
    const backupFile = path.join(dataDir, 'backups', backup.name);
    assert.equal(fs.readFileSync(backupFile).subarray(0, 16).toString('binary'), 'SQLite format 3\0');
    const check = await openSqlite(backupFile);
    assert.equal(check.integrityCheck(), true);
    assert.equal(check.exec('SELECT COUNT(*) AS n FROM sales').toArray()[0].n, 1);
    assert.equal(check.exec('SELECT COUNT(*) AS n FROM products').toArray()[0].n, 1);
    assert.equal(check.exec("SELECT COUNT(*) AS n FROM settings WHERE key='account'").toArray()[0].n, 1);
    check.close();
    await srv.close();
    srv = null;

    // Admin local console lists the same data and restores the backup.
    const admin = await startLocalServer({ dataDir, publicDir: path.join(root, 'public'), adminOnly: true });
    try {
      const adminBase = `http://127.0.0.1:${admin.port}`;
      let status = await (await fetch(adminBase + '/local-admin/api/status')).json();
      assert.equal(status.products, 1);
      assert.equal(status.sales, 1);
      assert.equal(status.databaseHealthy, true);
      assert.ok(status.backups.length >= 1);

      const made = await (await fetch(adminBase + '/local-admin/api/backup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
      assert.equal(made.ok, true);

      // Simulate data loss, then restore from the backup.
      const db = await openSqlite(path.join(dataDir, 'database', 'pos.sqlite'));
      db.exec('DELETE FROM sale_items; DELETE FROM payments; DELETE FROM sales; DELETE FROM products;');
      db.close();
      status = await (await fetch(adminBase + '/local-admin/api/status')).json();
      assert.equal(status.sales, 0);
      assert.equal(status.products, 0);

      const restore = await (await fetch(adminBase + '/local-admin/api/restore', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ file: backup.name }),
      })).json();
      assert.equal(restore.ok, true);
      status = await (await fetch(adminBase + '/local-admin/api/status')).json();
      assert.equal(status.sales, 1);
      assert.equal(status.products, 1);
      assert.equal(status.databaseHealthy, true);
    } finally {
      await admin.close();
    }
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('local server keeps a fixed port when free and still starts when that port is busy', async () => {
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-port-a-'));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-port-b-'));
  let first;
  let second;
  try {
    first = await startLocalServer({ dataDir: dirA, publicDir: path.join(root, 'public'), port: 0 });
    const busyPort = first.port;
    second = await startLocalServer({ dataDir: dirB, publicDir: path.join(root, 'public'), port: busyPort });
    assert.notEqual(second.port, busyPort, 'falls back to another free port when the fixed port is in use');
    const page = await fetch(`http://127.0.0.1:${second.port}/`);
    assert.equal(page.status, 200);
  } finally {
    if (second) await second.close();
    if (first) await first.close();
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test('Windows app never sends a cloud summary after each sale', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  for (const file of ['public/js/app.js', 'desktop/public/js/app.js']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.equal(/syncCloudSilently/.test(source), false, `${file} has no per-sale cloud sync`);
    assert.equal((source.match(/\/local-cloud\/sync/g) || []).length, 1, `${file} only calls the sync endpoint from the manual button`);
  }
});

test('No-login test edition opens the real POS without a sign-in screen and keeps working after sign out', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-nologin-'));
  let srv;
  try {
    srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public'), noLogin: true });
    const base = `http://127.0.0.1:${srv.port}`;
    async function call(method, url, body) {
      const res = await fetch(base + url, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let data = {};
      try { data = await res.json(); } catch { /* empty */ }
      return { status: res.status, data };
    }

    let r = await call('GET', '/api/state');
    assert.equal(r.status, 200);
    assert.equal(r.data.authed, true);
    assert.equal(r.data.needsSetup, false);

    r = await call('PUT', '/api/settings', {
      seller: { name: 'Test Market', vat: '300000000000003' },
      store: { vat_enabled: true },
    });
    assert.equal(r.status, 200);

    r = await call('POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 200, stock: 10 });
    assert.equal(r.status, 201);
    const productId = r.data.product.id;

    r = await call('POST', '/api/sales', {
      items: [{ id: productId, qty: 1 }],
      payments: [{ method: 'cash', amount: 200 }],
      client_ref: 'nologin-sale-1',
    });
    assert.equal(r.status, 200);
    assert.equal(r.data.sale.total, 200);

    // The sign-out button must not lock the test edition out.
    await call('POST', '/api/logout');
    r = await call('GET', '/api/state');
    assert.equal(r.data.authed, true);

    r = await call('GET', '/api/products');
    assert.equal(r.status, 200);
    assert.equal(r.data.products[0].stock, 9);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('Windows cloud connect pushes the store setup to the online store and sends the daily summary', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-cloud-'));
  await seedLocalAccount(dataDir, { email: 'cloud@store.local', password: 'secret123' });
  let srv;
  const calls = [];
  const fakeNet = async (url, init = {}) => {
    const body = typeof init.body === 'string' ? init.body : '';
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body });
    if (String(url).endsWith('/login')) {
      return new Response(JSON.stringify({ ok: true, csrf: 'online-csrf' }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'pos_sid=online-token; Path=/; HttpOnly' },
      });
    }
    if (String(url).endsWith('/onboarding')) return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (String(url).endsWith('/sync/summary')) return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (String(url).endsWith('/settings')) return new Response(JSON.stringify({ settings: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  };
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
    let r = await call('POST', '/api/setup', { email: 'cloud@store.local', password: 'secret123' });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'setup_disabled');
    r = await call('POST', '/api/login', { identifier: 'cloud@store.local', secret: 'secret123' });
    csrf = r.data.csrf;
    r = await call('PUT', '/api/settings', { seller: { name: 'Cloud Store', vat: '300000000000003' }, store: { currency: 'USD' } });
    assert.equal(r.status, 200);
    r = await call('POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 100, stock: 5 });
    const productId = r.data.product.id;
    r = await call('POST', '/api/sales', { items: [{ id: productId, qty: 1 }], payments: [{ method: 'cash', amount: 100 }], client_ref: 'cloud-sale-1' });
    assert.equal(r.status, 200);

    r = await call('POST', '/local-cloud/connect', { url: 'https://sns-pos.obiz.workers.dev/s/cloud-store', email: 'cloud@store.local', secret: 'secret123' });
    assert.equal(r.status, 200);
    assert.equal(r.data.connected, true);

    const settingsCall = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/api/s/cloud-store/settings'));
    assert.ok(settingsCall, 'store settings sent to online store');
    assert.equal(JSON.parse(settingsCall.body).seller.name, 'Cloud Store');
    assert.equal(settingsCall.headers.cookie, 'pos_sid=online-token');
    assert.equal(settingsCall.headers['x-csrf-token'], 'online-csrf');
    const onboardingCall = calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/s/cloud-store/onboarding'));
    assert.ok(onboardingCall, 'online onboarding marked done');

    // Connecting does not send the summary of a day that is still running.
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(calls.filter((c) => c.url.endsWith('/sync/summary')).length, 0, 'no summary sent on connect');

    r = await call('POST', '/local-cloud/sync', {});
    assert.equal(r.status, 200);
    let summaryCalls = calls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/s/cloud-store/sync/summary'));
    assert.equal(summaryCalls.length, 1, 'manual sync sends the summary once');
    const summaryCall = summaryCalls[0];
    assert.ok(summaryCall, 'daily summary sent to online store');
    const summary = JSON.parse(summaryCall.body);
    assert.match(summary.day, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(summary.sales_count, 1);
    assert.equal(summary.total, 100);
    assert.equal(summary.currency, 'USD', 'summary uses the store currency');
    assert.ok(Array.isArray(summary.employees) && summary.employees.length === 1, 'summary carries a small employee list');
    assert.equal(summary.employees[0].count, 1);
    assert.equal(summary.employees[0].total, 100);
    assert.ok(summary.employees[0].last_ts > 0, 'employee row has the last sale time');

    // A sale never sends today's summary. Totals go out only at night, on
    // startup catch-up, on retry or by the manual button above.
    const beforeSale = calls.length;
    r = await call('POST', '/api/sales', { items: [{ id: productId, qty: 1 }], payments: [{ method: 'cash', amount: 100 }], client_ref: 'cloud-sale-2' });
    assert.equal(r.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 120));
    summaryCalls = calls.filter((c) => c.method === 'POST' && c.url.endsWith('/sync/summary'));
    assert.equal(summaryCalls.length, 1, 'a sale does not send the summary');
    assert.equal(calls.slice(beforeSale).filter((c) => c.url.includes('/local-cloud/sync')).length, 0);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Windows cloud connect accepts an uppercase store link and uses the lowercase store route', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-cloud-case-'));
  const urls = [];
  const fakeNet = async (url, init = {}) => {
    urls.push(String(url));
    if (String(url).endsWith('/login')) {
      return new Response(JSON.stringify({ ok: true, csrf: 'online-csrf' }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'pos_sid=online-token; Path=/; HttpOnly' },
      });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  let srv;
  try {
    srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public'), netFetch: fakeNet });
    const base = `http://127.0.0.1:${srv.port}`;
    const res = await fetch(base + '/local-cloud/connect', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://sns-pos.obiz.workers.dev/s/Cloud-Store', email: 'owner@store.local', secret: 'secret123' }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.url, 'https://sns-pos.obiz.workers.dev/s/cloud-store');
    assert.ok(urls.some((u) => u === 'https://sns-pos.obiz.workers.dev/api/s/cloud-store/login'), 'login uses the lowercase store API');
    // A plain http store link is refused so the owner password is never sent unencrypted.
    const insecure = await fetch(base + '/local-cloud/connect', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'http://sns-pos.obiz.workers.dev/s/cloud-store', email: 'owner@store.local', secret: 'secret123' }),
    });
    assert.equal(insecure.status, 400);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('offline 3-day lock needs an online owner sign-in and never clears by internet checks', async () => {
  const http = await import('node:http');
  const netServer = http.createServer((req, res) => { res.writeHead(204); res.end(); });
  await new Promise((resolve) => netServer.listen(0, '127.0.0.1', resolve));
  const onlineUrl = `http://127.0.0.1:${netServer.address().port}/online`;
  const offlineUrl = 'http://127.0.0.1:1/offline';
  const previousUrl = process.env.SNS_ONLINE_CHECK_URL;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-lock-'));
  const licenceFile = path.join(dataDir, 'licence', 'online.json');
  const oldTime = Date.now() - 4 * 86400_000;
  const start = () => startLocalServer({ dataDir, publicDir: path.join(root, 'public'), onlineLock: true });
  let srv;
  try {
    const post = async (base, urlPath, body) => {
      const res = await fetch(base + urlPath, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json().catch(() => ({})) };
    };

    // A fresh install without an account is not stuck on the lock screen. It asks
    // for an existing online account; account creation is closed.
    fs.mkdirSync(path.dirname(licenceFile), { recursive: true });
    fs.writeFileSync(licenceFile, JSON.stringify({ lastOnlineAt: oldTime }));
    process.env.SNS_ONLINE_CHECK_URL = offlineUrl;
    srv = await start();
    let base = `http://127.0.0.1:${srv.port}`;
    let res = await fetch(base + '/api/state');
    assert.equal(res.status, 200);
    const freshState = await res.json();
    assert.equal(freshState.needsSetup, false);
    assert.equal(freshState.needsEnrolment, true);
    const info = await (await fetch(base + '/local-licence/status')).json();
    assert.equal(info.online, false);
    assert.equal(info.locked, false);
    let r = await post(base, '/api/setup', { email: 'lock@store.local', password: 'secret123' });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'setup_disabled');
    await srv.close();
    srv = null;

    // The platform admin created the owner account online. This computer only
    // receives it, then works offline with the same credentials.
    await seedLocalAccount(dataDir, { email: 'lock@store.local', password: 'secret123' });

    // Four days later the computer is online again: the lock is shown and needs a sign-in.
    fs.writeFileSync(licenceFile, JSON.stringify({ lastOnlineAt: oldTime }));
    process.env.SNS_ONLINE_CHECK_URL = onlineUrl;
    srv = await start();
    base = `http://127.0.0.1:${srv.port}`;
    const status = await (await fetch(base + '/local-licence/status')).json();
    assert.equal(status.online, true);
    assert.equal(status.locked, true);
    res = await fetch(base + '/api/state');
    assert.equal(res.status, 423);

    // Being online does not clear the lock or extend the 3-day timer.
    await new Promise((resolve) => setTimeout(resolve, 80));
    res = await fetch(base + '/api/state');
    assert.equal(res.status, 423, 'internet checks do not reset the lock timer');
    const stillLocked = await (await fetch(base + '/local-licence/status')).json();
    assert.equal(stillLocked.locked, true);
    assert.equal(stillLocked.lastOnlineAt, status.lastOnlineAt, 'online checks do not extend the 3-day online sign-in timer');

    // A wrong password keeps the lock even while online.
    r = await post(base, '/local-licence/unlock', { identifier: 'lock@store.local', password: 'wrong-password' });
    assert.equal(r.status, 401);
    res = await fetch(base + '/api/state');
    assert.equal(res.status, 423, 'a wrong password must not unlock');

    // The owner signs in while online, so the lock clears and the owner is signed in.
    const unlockRes = await fetch(base + '/local-licence/unlock', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'lock@store.local', password: 'secret123' }),
    });
    r = { status: unlockRes.status, data: await unlockRes.json().catch(() => ({})) };
    assert.equal(r.status, 200);
    assert.equal(r.data.ok, true);
    assert.ok(r.data.csrf, 'unlock returns the session check token');
    const unlockedCookie = (unlockRes.headers.getSetCookie?.() || [])[0]?.split(';')[0] || '';
    assert.match(unlockedCookie, /^pos_sid=[a-f0-9]{64}$/, 'unlock returns an owner session');
    res = await fetch(base + '/api/state', { headers: { cookie: unlockedCookie } });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).authed, true, 'the owner is signed in after unlock');
    res = await fetch(base + '/api/settings', {
      method: 'PUT', headers: { cookie: unlockedCookie, 'x-csrf-token': r.data.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ store: { phone: '0500000000' } }),
    });
    assert.equal(res.status, 200, 'the unlocked owner can save without a session check error');
    res = await fetch(base + '/api/state');
    res = await fetch(base + '/api/state');
    assert.equal(res.status, 200);
    await srv.close();
    srv = null;

    // Without internet the unlocked app keeps working right after the sign-in.
    process.env.SNS_ONLINE_CHECK_URL = offlineUrl;
    srv = await start();
    base = `http://127.0.0.1:${srv.port}`;
    const offlineInfo = await (await fetch(base + '/local-licence/status')).json();
    assert.equal(offlineInfo.online, false);
    assert.equal(offlineInfo.locked, false);
    res = await fetch(base + '/api/state');
    assert.equal(res.status, 200);

    // When offline for more than three days again, unlocking needs the internet.
    await srv.close();
    srv = null;
    fs.writeFileSync(licenceFile, JSON.stringify({ lastOnlineAt: oldTime }));
    srv = await start();
    base = `http://127.0.0.1:${srv.port}`;
    r = await post(base, '/local-licence/unlock', { identifier: 'lock@store.local', password: 'secret123' });
    assert.equal(r.status, 503);
    assert.equal(r.data.error.code, 'offline');
    res = await fetch(base + '/api/state');
    assert.equal(res.status, 423, 'the lock stays while there is no internet');
  } finally {
    if (previousUrl === undefined) delete process.env.SNS_ONLINE_CHECK_URL;
    else process.env.SNS_ONLINE_CHECK_URL = previousUrl;
    if (srv) await srv.close();
    await new Promise((resolve) => netServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('fresh Windows install signs in with an existing online store account and never creates a new account', async () => {
  const http = await import('node:http');
  const netServer = http.createServer((req, res) => { res.writeHead(204); res.end(); });
  await new Promise((resolve) => netServer.listen(0, '127.0.0.1', resolve));
  const onlineUrl = `http://127.0.0.1:${netServer.address().port}/online`;
  const offlineUrl = 'http://127.0.0.1:1/offline';
  const previousUrl = process.env.SNS_ONLINE_CHECK_URL;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-first-run-'));
  const licenceFile = path.join(dataDir, 'licence', 'online.json');
  const cloudCalls = [];
  const fakeNet = async (url, init = {}) => {
    const target = String(url);
    if (target === onlineUrl) return new Response(null, { status: 204 });
    const method = String(init.method || 'GET').toUpperCase();
    const body = typeof init.body === 'string' ? init.body : '';
    const data = JSON.parse(body || '{}');
    if (target.endsWith('/login')) {
      cloudCalls.push({ url: target, method, data });
      if (data.identifier === 'employee' && data.secret === '1234') {
        return new Response(JSON.stringify({ ok: true, csrf: 'cloud-csrf', employee: { id: 1, name: 'Cashier', role: 'cashier' } }), {
          status: 200, headers: { 'content-type': 'application/json', 'set-cookie': 'pos_sid=cloud-token; Path=/; HttpOnly' },
        });
      }
      if (data.identifier !== 'first@store.local' || data.secret !== 'secret123') {
        return new Response(JSON.stringify({ error: { code: 'bad_credentials', message: 'Email or password is not correct.' } }), {
          status: 401, headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true, csrf: 'cloud-csrf' }), {
        status: 200, headers: { 'content-type': 'application/json', 'set-cookie': 'pos_sid=cloud-token; Path=/; HttpOnly' },
      });
    }
    if (target.endsWith('/settings')) {
      cloudCalls.push({ url: target, method, data });
      if (method === 'GET') {
        return new Response(JSON.stringify({
          settings: {
            seller: { name: 'First Store', vat: '300000000000003' },
            store: { currency: 'SAR' },
            receipt: { width: '80' },
            prefix: 'FS',
          },
          branches: [{ id: 1, name: 'First Store', active: 1 }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ settings: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (target.endsWith('/onboarding')) {
      cloudCalls.push({ url: target, method, data });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (target.endsWith('/sync/summary')) return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  };
  const offlineNet = async () => { throw new Error('offline'); };
  const start = (netFetch) => startLocalServer({ dataDir, publicDir: path.join(root, 'public'), onlineLock: true, netFetch });
  let srv;
  try {
    const post = async (base, urlPath, body, cookie = '') => {
      const res = await fetch(base + urlPath, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
        body: JSON.stringify(body),
      });
      const set = res.headers.getSetCookie?.() || [];
      return { status: res.status, data: await res.json().catch(() => ({})), cookie: set[0] ? set[0].split(';')[0] : '' };
    };

    // Fresh install with no account and no internet: the app asks to sign in to
    // the store. It does not show an account creation screen.
    fs.mkdirSync(path.dirname(licenceFile), { recursive: true });
    fs.writeFileSync(licenceFile, JSON.stringify({ lastOnlineAt: Date.now() - 4 * 86400_000 }));
    process.env.SNS_ONLINE_CHECK_URL = offlineUrl;
    srv = await start(offlineNet);
    let base = `http://127.0.0.1:${srv.port}`;
    let res = await fetch(base + '/api/state');
    assert.equal(res.status, 200, 'a fresh install shows sign-in, not the lock screen');
    let data = await res.json();
    assert.equal(data.needsSetup, false);
    assert.equal(data.needsEnrolment, true);
    assert.equal(data.authed, false);
    let r = await post(base, '/api/setup', { email: 'first@store.local', password: 'secret123' });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'setup_disabled');
    r = await post(base, '/local-cloud/enrol', { url: 'https://sns-pos.obiz.workers.dev/s/first-store', email: 'first@store.local', secret: 'secret123' });
    assert.equal(r.status, 503, 'the first sign-in needs the online store');
    assert.equal(r.data.error.code, 'offline');
    r = await post(base, '/api/login', { identifier: 'first@store.local', secret: 'secret123' });
    assert.equal(r.status, 401, 'no account exists after a refused sign-in');
    await srv.close();
    srv = null;

    // With the internet, only an existing store owner account is accepted.
    process.env.SNS_ONLINE_CHECK_URL = onlineUrl;
    srv = await start(fakeNet);
    base = `http://127.0.0.1:${srv.port}`;
    r = await post(base, '/local-cloud/enrol', { url: 'https://sns-pos.obiz.workers.dev/s/first-store', email: 'first@store.local', secret: 'wrong-password' });
    assert.equal(r.status, 401);
    r = await post(base, '/local-cloud/enrol', { url: 'https://sns-pos.obiz.workers.dev/s/first-store', email: 'employee', secret: '1234' });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'owner_only');
    r = await post(base, '/local-cloud/enrol', { url: 'https://sns-pos.obiz.workers.dev/s/first-store', email: 'first@store.local', secret: 'secret123' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.connected, true);
    assert.ok(r.data.csrf, 'enrol returns the session check token');
    assert.match(r.cookie, /^pos_sid=/);
    assert.ok(cloudCalls.some((c) => c.url.endsWith('/api/s/first-store/login') && c.data.desktop === true), 'first sign-in uses the online owner login');
    assert.ok(cloudCalls.some((c) => c.url.endsWith('/api/s/first-store/settings') && c.method === 'GET'), 'the fresh app reads the online store settings');
    assert.equal(cloudCalls.some((c) => c.url.endsWith('/api/s/first-store/settings') && c.method === 'PUT'), false, 'the fresh app must not overwrite online store settings with local defaults');
    assert.ok(cloudCalls.some((c) => c.url.endsWith('/api/s/first-store/onboarding') && c.method === 'POST'), 'the online dashboard is marked as set up');
    const localSettingsRes = await fetch(base + '/api/settings', { headers: { cookie: r.cookie } });
    const localSettings = await localSettingsRes.json();
    assert.equal(localSettings.settings.seller.name, 'First Store', 'the signed-in computer gets the online store name');
    assert.equal(localSettings.settings.prefix, 'FS');
    assert.equal(localSettings.branches[0].name, 'First Store', 'the default branch uses the store name');
    res = await fetch(base + '/api/state', { headers: { cookie: r.cookie } });
    data = await res.json();
    assert.equal(data.authed, true, 'the first sign-in opens the app');
    assert.equal(data.needsSetup, false);
    assert.equal(data.needsEnrolment, false);
    assert.equal(data.needsOnboarding, false, 'a store that already exists online does not start setup again');
    const savedSettings = await fetch(base + '/api/settings', {
      method: 'PUT', headers: { cookie: r.cookie, 'x-csrf-token': r.data.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ seller: { name: 'First Store', city: 'Riyadh' } }),
    });
    assert.equal(savedSettings.status, 200, 'the enrolled owner can save settings without a permission error');
    const info = await (await fetch(base + '/local-licence/status')).json();
    assert.equal(info.online, true);
    assert.equal(info.locked, false, 'the first sign-in starts a new online window');
    r = await post(base, '/local-cloud/enrol', { url: 'https://sns-pos.obiz.workers.dev/s/first-store', email: 'first@store.local', secret: 'secret123' });
    assert.equal(r.status, 409, 'a second sign-in cannot replace the account');
    await srv.close();
    srv = null;

    // The copied owner account works offline inside the 3-day window.
    process.env.SNS_ONLINE_CHECK_URL = offlineUrl;
    srv = await start(fakeNet);
    base = `http://127.0.0.1:${srv.port}`;
    const offlineInfo = await (await fetch(base + '/local-licence/status')).json();
    assert.equal(offlineInfo.online, false);
    assert.equal(offlineInfo.locked, false);
    r = await post(base, '/api/login', { identifier: 'first@store.local', secret: 'secret123' });
    assert.equal(r.status, 200, 'login works offline inside the 3-day window');
  } finally {
    if (previousUrl === undefined) delete process.env.SNS_ONLINE_CHECK_URL;
    else process.env.SNS_ONLINE_CHECK_URL = previousUrl;
    if (srv) await srv.close();
    await new Promise((resolve) => netServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('desktop accepts a password reset from the online store on login and on the 3-day lock', async () => {
  const http = await import('node:http');
  const netServer = http.createServer((req, res) => { res.writeHead(204); res.end(); });
  await new Promise((resolve) => netServer.listen(0, '127.0.0.1', resolve));
  const onlineUrl = `http://127.0.0.1:${netServer.address().port}/online`;
  const offlineUrl = 'http://127.0.0.1:1/offline';
  const previousUrl = process.env.SNS_ONLINE_CHECK_URL;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-password-reset-'));
  const licenceFile = path.join(dataDir, 'licence', 'online.json');
  let onlineSecret = 'newpass123';
  const fakeNet = async (url, init = {}) => {
    const target = String(url);
    if (target === onlineUrl) return new Response(null, { status: 204 });
    if (target.endsWith('/login')) {
      const data = JSON.parse(init.body || '{}');
      if (data.identifier === 'reset@store.local' && data.secret === onlineSecret) {
        return new Response(JSON.stringify({ ok: true, csrf: 'reset-csrf' }), {
          status: 200, headers: { 'content-type': 'application/json', 'set-cookie': 'pos_sid=cloud-reset; Path=/; HttpOnly' },
        });
      }
      return new Response(JSON.stringify({ error: { code: 'bad_credentials', message: 'Email or password is not correct.' } }), {
        status: 401, headers: { 'content-type': 'application/json' },
      });
    }
    if (target.endsWith('/settings')) return new Response(JSON.stringify({ settings: { seller: { name: 'Reset Store' } } }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (target.endsWith('/onboarding')) return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (target.endsWith('/sync/summary')) return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  };
  const offlineNet = async () => { throw new Error('offline'); };
  const start = (netFetch = fakeNet) => startLocalServer({ dataDir, publicDir: path.join(root, 'public'), onlineLock: true, netFetch });
  let srv;
  try {
    await seedLocalAccount(dataDir, { email: 'reset@store.local', password: 'oldpass123' });
    process.env.SNS_ONLINE_CHECK_URL = onlineUrl;
    srv = await start();
    let base = `http://127.0.0.1:${srv.port}`;
    const post = async (urlPath, body) => {
      const res = await fetch(base + urlPath, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const set = res.headers.getSetCookie?.() || [];
      return { status: res.status, data: await res.json().catch(() => ({})), cookie: set[0] ? set[0].split(';')[0] : '' };
    };

    // Link the online store while the platform admin holds a newer password.
    let r = await post('/local-cloud/connect', { url: 'https://sns-pos.obiz.workers.dev/s/reset-store', email: 'reset@store.local', secret: 'newpass123' });
    assert.equal(r.status, 200, JSON.stringify(r.data));

    // The sign-in screen accepts the new online password and updates this computer.
    onlineSecret = 'loginpass1';
    r = await post('/api/login', { identifier: 'reset@store.local', secret: 'loginpass1' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.match(r.cookie, /^pos_sid=/);
    await srv.close();
    srv = null;

    // After the 3-day lock, the new online password unlocks the app too.
    fs.mkdirSync(path.dirname(licenceFile), { recursive: true });
    fs.writeFileSync(licenceFile, JSON.stringify({ lastOnlineAt: Date.now() - 4 * 86400_000 }));
    onlineSecret = 'unlockpass1';
    srv = await start();
    base = `http://127.0.0.1:${srv.port}`;
    r = await post('/local-licence/unlock', { identifier: 'reset@store.local', password: 'unlockpass1' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.match(r.cookie, /^pos_sid=/);
    await srv.close();
    srv = null;

    // The new password was saved locally, so it works after the internet stops.
    process.env.SNS_ONLINE_CHECK_URL = offlineUrl;
    srv = await start(offlineNet);
    base = `http://127.0.0.1:${srv.port}`;
    r = await post('/api/login', { identifier: 'reset@store.local', secret: 'unlockpass1' });
    assert.equal(r.status, 200, 'new online password works offline after update');
    r = await post('/api/login', { identifier: 'reset@store.local', secret: 'oldpass123' });
    assert.equal(r.status, 401, 'the old local password is no longer accepted');
  } finally {
    if (previousUrl === undefined) delete process.env.SNS_ONLINE_CHECK_URL;
    else process.env.SNS_ONLINE_CHECK_URL = previousUrl;
    if (srv) await srv.close();
    await new Promise((resolve) => netServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('checkout counts repeated lines, keeps only the paid amount, and the register counts cash change and refunds once', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-cash-'));
  let srv;
  try {
    srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public'), noLogin: true });
    const base = `http://127.0.0.1:${srv.port}`;
    async function call(method, url, body) {
      const res = await fetch(base + url, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let data = {};
      try { data = await res.json(); } catch { /* empty */ }
      return { status: res.status, data };
    }

    await call('PUT', '/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' }, store: { vat_enabled: false } });
    const product = await call('POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 100, stock: 5 });
    const productId = product.data.product.id;
    const free = await call('POST', '/api/products', { name_ar: 'مجاني', name_en: 'Free', price: 0, stock: 5 });
    let r = await call('POST', '/api/cash/open', { opening: 1000, register: 'main' });
    assert.equal(r.status, 201, JSON.stringify(r.data));

    // Two lines for the same product cannot take more than the stock on hand.
    r = await call('POST', '/api/sales', { items: [{ id: productId, qty: 3 }, { id: productId, qty: 3 }], payments: [{ method: 'cash', amount: 600 }] });
    assert.equal(r.status, 400);
    assert.equal(r.data.error.code, 'out_of_stock');
    r = await call('GET', '/api/products');
    assert.equal(r.data.products.find((p) => p.id === productId).stock, 5);

    // Paid 500 for a 200 sale: only 200 is kept, 300 is change.
    r = await call('POST', '/api/sales', { items: [{ id: productId, qty: 2 }], payments: [{ method: 'cash', amount: 500 }], client_ref: 'cash-sale-1' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.change, 300);
    assert.equal(r.data.payments[0].amount, 200);
    const saleId = r.data.sale.id;

    r = await call('GET', '/api/cash');
    assert.equal(r.data.session.expectedCash, 1200);

    // A cash refund leaves the drawer once, not twice.
    r = await call('POST', '/api/returns', { sale_id: saleId, items: [{ product_id: productId, qty: 1 }], refund_method: 'cash' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    r = await call('GET', '/api/cash');
    assert.equal(r.data.session.expectedCash, 1100);

    // A cash expense lowers the drawer, and deleting the expense puts the drawer back.
    r = await call('POST', '/api/expenses', { name: 'Rent', amount: 100, payment: 'cash' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const expenseId = r.data.expense.id;
    r = await call('GET', '/api/cash');
    assert.equal(r.data.session.expectedCash, 1000);
    r = await call('DELETE', `/api/expenses/${expenseId}`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await call('GET', '/api/cash');
    assert.equal(r.data.session.expectedCash, 1100);

    // A free cart with a discount stays free instead of gaining a halala.
    r = await call('POST', '/api/sales', { items: [{ id: free.data.product.id, qty: 1 }], discount: 100, payments: [{ method: 'cash', amount: 1 }], client_ref: 'free-sale-1' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.sale.total, 0);
    assert.equal(r.data.sale.discount, 0);
    assert.equal(r.data.change, 1);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('void, credit returns and restore keep stock, cash, debt and old payments correct', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-returns-'));
  let srv;
  try {
    srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public'), noLogin: true });
    const base = `http://127.0.0.1:${srv.port}`;
    const call = async (method, url, body) => {
      const res = await fetch(base + url, {
        method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
      });
      let data = {};
      try { data = await res.json(); } catch { /* empty */ }
      return { status: res.status, data };
    };
    let r = await call('PUT', '/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' }, store: { vat_enabled: false } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const product = await call('POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 100, stock: 10 });
    const productId = product.data.product.id;
    const customer = await call('POST', '/api/customers', { name: 'Ali' });
    const customerId = customer.data.customer.id;
    r = await call('POST', '/api/cash/open', { opening: 1000, register: 'main' });
    assert.equal(r.status, 201, JSON.stringify(r.data));

    // A credit sale adds to the customer debt and does not touch the cash drawer.
    r = await call('POST', '/api/sales', { items: [{ id: productId, qty: 2 }], payment: 'credit', customer_id: customerId, client_ref: 'credit-sale-1' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const saleId = r.data.sale.id;
    let info = await call('GET', `/api/customers/${customerId}`);
    assert.equal(info.data.customer.balance, 200);

    // Returning part of a credit sale reduces the debt, never pays cash as well.
    r = await call('POST', '/api/returns', { sale_id: saleId, items: [{ product_id: productId, qty: 1 }], refund_method: 'cash' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.return.refund_method, 'account');
    assert.equal(r.data.return.total, 100);
    info = await call('GET', `/api/customers/${customerId}`);
    assert.equal(info.data.customer.balance, 100);
    const cash = await call('GET', '/api/cash');
    assert.equal(cash.data.session.expectedCash, 1000, 'a credit return takes no cash out');
    const stock = await call('GET', '/api/products');
    assert.equal(stock.data.products.find((p) => p.id === productId).stock, 9);

    // The same product twice in one return request cannot exceed what is left.
    r = await call('POST', '/api/returns', { sale_id: saleId, items: [{ product_id: productId, qty: 1 }, { product_id: productId, qty: 1 }] });
    assert.equal(r.status, 400);
    assert.equal(r.data.error.code, 'too_many');

    // A sale with a refund cannot be voided, so stock and debt are never returned twice.
    r = await call('POST', `/api/sales/${saleId}/void`);
    assert.equal(r.status, 409);
    assert.equal(r.data.error.code, 'has_returns');
    info = await call('GET', `/api/customers/${customerId}`);
    assert.equal(info.data.customer.balance, 100);

    // A cash sale then a void leaves the drawer at its opening amount and restores stock.
    r = await call('POST', '/api/sales', { items: [{ id: productId, qty: 1 }], payments: [{ method: 'cash', amount: 100 }], client_ref: 'void-sale-1' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const voidId = r.data.sale.id;
    r = await call('POST', `/api/sales/${voidId}/void`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const cashAfterVoid = await call('GET', '/api/cash');
    assert.equal(cashAfterVoid.data.session.expectedCash, 1000, 'a voided sale is not removed from the drawer twice');
    const stockAfterVoid = await call('GET', '/api/products');
    assert.equal(stockAfterVoid.data.products.find((p) => p.id === productId).stock, 9);

    // A stock purchase paid in cash takes its money out of the open drawer.
    r = await call('POST', '/api/purchases', { items: [{ product_id: productId, qty: 1, cost: 100 }], payment: 'cash', paid: 115 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const purchaseId = r.data.purchase.id;
    const cashAfterPurchase = await call('GET', '/api/cash');
    assert.equal(cashAfterPurchase.data.session.expectedCash, 885, 'a cash purchase lowers expected cash');
    // A purchase already paid in full cannot be paid again.
    r = await call('POST', `/api/purchases/${purchaseId}/payments`, { amount: 1 });
    assert.equal(r.status, 400);
    assert.equal(r.data.error.code, 'overpaid');

    // Restoring a backup that has a credit sale but no payments clears old payment rows.
    const backup = {
      products: [{ id: 1, name_ar: 'سلعة', name_en: 'Item', price: 100, cost: 0, stock: 5, low_stock: 5, active: 1, tax: 15 }],
      sales: [{ id: 1, number: 'SNS-000001', uuid: 'u-1', ts: Date.now(), iso: new Date().toISOString(), hijri: '',
        total: 100, gross: 100, net: 87, vat: 13, discount: 0, prev_hash: '', hash: 'h1', qr: '',
        payment: 'credit', status: 'completed', kind: 'sale', branch_id: 1, cashier: 'owner' }],
      sale_items: [{ sale_id: 1, product_id: 1, name_ar: 'سلعة', name_en: 'Item', qty: 1, price: 100, line_total: 100, line_vat: 13, line_net: 87, cost: 0 }],
      payments: [], returns: [], return_items: [],
      settings: { seller: { name: 'Restored Market', vat: '300000000000003' }, store: { vat_enabled: false } },
    };
    r = await call('POST', '/api/backup', { backup });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const restoredSale = await call('GET', '/api/sales/1');
    assert.equal(restoredSale.data.payments.length, 0, 'old payments do not stay on the restored sale');
    const products = await call('GET', '/api/products');
    assert.equal(products.data.products.length, 1);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('cloud summary counts split payments under the methods that were paid', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-cloud-split-'));
  const calls = [];
  const fakeNet = async (url, init = {}) => {
    const target = String(url);
    calls.push({ url: target, method: init.method || 'GET', body: typeof init.body === 'string' ? init.body : '' });
    if (target.endsWith('/login')) {
      return new Response(JSON.stringify({ ok: true, csrf: 'online-csrf' }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'pos_sid=online-token; Path=/; HttpOnly' },
      });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  let srv;
  try {
    srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public'), netFetch: fakeNet, noLogin: true });
    const base = `http://127.0.0.1:${srv.port}`;
    const call = async (method, url, body) => {
      const res = await fetch(base + url, {
        method, headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let data = {};
      try { data = await res.json(); } catch { /* empty */ }
      return { status: res.status, data };
    };
    let r = await call('PUT', '/api/settings', { seller: { name: 'Split Market', vat: '300000000000003' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await call('POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 150, stock: 5 });
    const productId = r.data.product.id;
    r = await call('POST', '/api/sales', {
      items: [{ id: productId, qty: 1 }],
      payments: [{ method: 'cash', amount: 60 }, { method: 'card', amount: 90 }],
      client_ref: 'split-sale-1',
    });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.sale.payment, 'split');
    r = await call('POST', '/local-cloud/connect', { url: 'https://sns-pos.obiz.workers.dev/s/split-store', email: 'split@store.local', secret: 'secret123' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await call('POST', '/local-cloud/sync', {});
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const summaryCall = calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/s/split-store/sync/summary'));
    assert.ok(summaryCall, 'summary sent');
    const summary = JSON.parse(summaryCall.body);
    assert.equal(summary.total, 150);
    assert.equal(summary.cash, 60);
    assert.equal(summary.card, 90);
    assert.equal(summary.other, 0);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
