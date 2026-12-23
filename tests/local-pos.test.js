import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
execFileSync(process.execPath, [path.join(root, 'desktop', 'sync-assets.mjs')], { cwd: root, stdio: 'ignore' });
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
    const exported = r.data;

    // A restore always needs admin approval, even when the store has data.
    r = await call('POST', '/api/backup', { backup: exported });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'approval_required');

    // Change the product, then ask the administrator to restore the backup.
    r = await call('PUT', `/api/products/${productId}`, { price: 999 });
    assert.equal(r.status, 200);
    r = await call('POST', '/api/requests', { kind: 'restore', label: 'Restore test backup', backup: exported });
    assert.equal(r.status, 201);
    const restoreRequestId = r.data.id;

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

      // The admin console shows the pending restore and approves it.
      const pending = await (await fetch(adminBase + '/local-admin/api/requests')).json();
      assert.ok(pending.requests.some((q) => q.id === restoreRequestId && q.kind === 'restore'));
      const approved = await (await fetch(adminBase + `/local-admin/api/requests/${restoreRequestId}/approve`, { method: 'POST' })).json();
      assert.equal(approved.ok, true);
      assert.equal(approved.status, 'approved');
      const restoredDb = await openSqlite(path.join(dataDir, 'database', 'pos.sqlite'));
      assert.equal(restoredDb.exec(`SELECT price FROM products WHERE id=${Number(productId)}`).toArray()[0].price, 200);
      restoredDb.close();
      const afterApprove = await (await fetch(adminBase + '/local-admin/api/requests')).json();
      assert.equal(afterApprove.requests.length, 0);

      const made = await (await fetch(adminBase + '/local-admin/api/backup', { method: 'POST' })).json();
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

test('Restore needs admin approval even when the store is empty', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-restore-empty-'));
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

    let r = await call('POST', '/api/setup', { email: 'owner@store.local', password: 'secret123' });
    assert.equal(r.status, 200);
    r = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    assert.equal(r.status, 200);
    csrf = r.data.csrf;

    r = await call('GET', '/api/backup');
    assert.equal(r.status, 200);
    assert.equal(r.data.products.length, 0);
    r = await call('POST', '/api/backup', { backup: r.data });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'approval_required');
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Windows online lock logs out after three days and needs an online sign-in', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-lock-'));
  const net = http.createServer((req, res) => { res.writeHead(204); res.end(); });
  await new Promise((resolve) => net.listen(0, '127.0.0.1', resolve));
  const netUrl = `http://127.0.0.1:${net.address().port}/online`;
  const licenceFile = path.join(dataDir, 'licence', 'online.json');
  let srv;
  const boot = () => startLocalServer({ dataDir, publicDir: path.join(root, 'public'), onlineLock: true });
  const post = (base, url, body) => fetch(base + url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
  });
  try {
    process.env.SNS_ONLINE_CHECK_URL = netUrl;
    srv = await boot();
    let base = `http://127.0.0.1:${srv.port}`;

    // Setup is never blocked and counts as the first online sign-in.
    let r = await fetch(base + '/api/state');
    assert.equal(r.status, 200);
    r = await post(base, '/api/setup', { email: 'owner@store.local', password: 'secret123' });
    assert.equal(r.status, 200);
    assert.ok(JSON.parse(fs.readFileSync(licenceFile, 'utf8')).lastOnlineAt > Date.now() - 60_000);
    await srv.close();
    srv = null;

    // Three days pass with no sign-in. A restart with internet on must not clear the lock.
    fs.writeFileSync(licenceFile, JSON.stringify({ lastOnlineAt: Date.now() - (3 * 24 * 3600_000 + 60_000) }));
    srv = await boot();
    base = `http://127.0.0.1:${srv.port}`;
    await new Promise((resolve) => setTimeout(resolve, 150));
    r = await fetch(base + '/api/state');
    assert.equal(r.status, 423);
    assert.equal((await r.json()).error.code, 'licence_locked');

    // Signing in on the lock screen needs the internet.
    process.env.SNS_ONLINE_CHECK_URL = 'http://127.0.0.1:9/offline';
    r = await post(base, '/local-licence/unlock', { identifier: 'owner@store.local', password: 'secret123' });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).error.code, 'offline');
    process.env.SNS_ONLINE_CHECK_URL = netUrl;

    // A wrong password does not unlock.
    r = await post(base, '/local-licence/unlock', { identifier: 'owner@store.local', password: 'wrong-password' });
    assert.equal(r.status, 401);

    // The right password with internet unlocks and starts a new three-day period.
    r = await post(base, '/local-licence/unlock', { identifier: 'owner@store.local', password: 'secret123' });
    assert.equal(r.status, 200);
    assert.ok(JSON.parse(fs.readFileSync(licenceFile, 'utf8')).lastOnlineAt > Date.now() - 60_000);

    // After that sign-in the app keeps working without internet.
    process.env.SNS_ONLINE_CHECK_URL = 'http://127.0.0.1:9/offline';
    r = await fetch(base + '/api/state');
    assert.equal(r.status, 200);
  } finally {
    delete process.env.SNS_ONLINE_CHECK_URL;
    if (srv) await srv.close();
    await new Promise((resolve) => net.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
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
