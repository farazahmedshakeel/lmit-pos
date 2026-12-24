import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { startLocalServer } = await import('../desktop/local/server.js');
const { openSqlite } = await import('../desktop/local/sqlite.js');

test('Windows local POS completes setup, sale, stock, report, backup and restore without any network service', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-local-'));
  let srv;
  try {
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
    assert.equal(r.data.needsSetup, true);

    r = await call('POST', '/api/setup', { email: 'owner@store.local', password: 'secret123' });
    assert.equal(r.status, 200);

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
    assert.equal(r.status, 200);
    r = await call('POST', '/api/login', { identifier: 'cloud@store.local', secret: 'secret123' });
    csrf = r.data.csrf;
    r = await call('PUT', '/api/settings', { seller: { name: 'Cloud Store', vat: '300000000000003' }, store: { currency: 'SAR' } });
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
