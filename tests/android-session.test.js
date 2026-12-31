import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { createAndroidRuntime, patchResponse } = await import('../public/js/android-runtime.js');
const { openSqlite } = await import('../desktop/local/sqlite.js');
const { Pos } = await import('../desktop/local/worker-local.js');

// Android WebView: boot -> login -> sale -> logout with no network.
// Chrome removes the Cookie header from a Request made in the page, so this
// test uses a Request wrapper that does the same. The session must still work.
test('Android local runtime keeps the session after the browser drops the Cookie header', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-android-session-'));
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
      try {
        const params = JSON.parse(paramsJson || '[]');
        return JSON.stringify(sqlite.exec(sql, ...params).toArray());
      } catch (error) {
        return JSON.stringify({ __sqlError: String(error?.message || error) });
      }
    },
    deviceInfo() { return JSON.stringify({ platform: 'android', brand: 'Test', model: 'POS', name: 'Test POS', sdk: 23 }); },
    readDataFile(rel) { return files.has(rel) ? files.get(rel) : null; },
    writeDataFile(rel, content) { files.set(rel, content); return true; },
    backupDatabase() { return true; },
    sqlIntegrity() { return 'ok'; },
  };
  const RealResponse = globalThis.Response;
  patchResponse(globalThis);
  const RealRequest = globalThis.Request;
  globalThis.Request = class BrowserRequest extends RealRequest {
    constructor(input, init = {}) {
      if (init && init.headers) {
        const clean = {};
        new Headers(init.headers).forEach((value, key) => { if (key.toLowerCase() !== 'cookie') clean[key] = value; });
        init = { ...init, headers: clean };
      }
      super(input, init);
    }
  };
  let runtime;
  let online = true;
  try {
    runtime = await createAndroidRuntime({
      bridge, PosClass: Pos, origin: 'https://pos.local', storage,
      requestNative: async (kind, payload) => {
        const url = String(payload?.url || '');
        if (online && /google\.com\/generate_204|cloudflare\.com\/cdn-cgi\/trace|msftconnecttest/.test(url)) {
          return { ok: true, status: 204, statusText: 'No Content', headers: {}, setCookies: [], body: '' };
        }
        return { failed: true, error: 'offline' };
      },
      startTimers: false, onlineLock: true,
    });
    runtime.store.pos.setSetting('account', {
      pass: await runtime.store.pos.hashPassword('secret123'), email: 'a@b.com',
    });
    runtime._setLastOnlineAtForTest(Date.now());
    const call = async (method, url, body, csrf) => {
      const res = await runtime.fetch(url, {
        method,
        headers: { 'content-type': 'application/json', ...(csrf ? { 'x-csrf-token': csrf } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };

    let r = await call('GET', '/api/state');
    assert.equal(r.status, 200);
    assert.equal(r.data.authed, false);

    r = await call('POST', '/api/login', { password: 'secret123' });
    assert.equal(r.status, 400, 'the APK rejects password-only login');

    runtime.store.sqlite.exec('INSERT INTO employees(name,role,pin_hash,active,created_at) VALUES(?,?,?,1,?)',
      'Mona', 'cashier', await runtime.store.pos.hashPassword('1234'), Date.now());
    r = await call('POST', '/api/login', { identifier: 'Mona', secret: '1234' });
    assert.equal(r.status, 200, 'an employee signs in with name and PIN');
    await call('POST', '/api/logout', {}, r.data.csrf);

    r = await call('POST', '/api/login', { identifier: 'a@b.com', secret: 'secret123' });
    assert.equal(r.status, 200);
    assert.equal(r.data.ok, true);
    const csrf = r.data.csrf;
    assert.ok(csrf);
    assert.equal(runtime._sessionCookie().length, 64, 'the Android session is stored');
    const sessionEnd = Number(runtime.store.sqlite.exec('SELECT MAX(expires_at) AS e FROM sessions').toArray()[0]?.e || 0);
    assert.ok(sessionEnd > Date.now() + 2.5 * 86400_000, 'the Android session stays valid for the offline period');

    r = await call('GET', '/api/state');
    assert.equal(r.data.authed, true, 'the device stays signed in after login');

    r = await call('PUT', '/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' }, store: { vat_enabled: true } }, csrf);
    assert.equal(r.status, 200);

    r = await call('POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 200, stock: 10 }, csrf);
    assert.equal(r.status, 201);
    const productId = r.data.product.id;

    r = await call('POST', '/api/sales', { items: [{ id: productId, qty: 2 }], payments: [{ method: 'cash', amount: 500 }] }, csrf);
    assert.equal(r.status, 200);
    assert.equal(r.data.sale.total, 400);

    r = await call('POST', '/api/logout', {}, csrf);
    assert.equal(r.status, 200);
    assert.equal(runtime._sessionCookie(), '', 'logout clears the Android session');
    r = await call('GET', '/api/state');
    assert.equal(r.data.authed, false);
    r = await call('GET', '/api/products', undefined, csrf);
    assert.equal(r.status, 401);
    assert.equal(r.data.error.code, 'unauthorized');

    // The APK rejects every sign-in while offline.
    online = false;
    r = await call('POST', '/api/login', { identifier: 'a@b.com', secret: 'secret123' });
    assert.equal(r.status, 503);
    assert.equal(r.data.error.code, 'offline');
    online = true;

    // Signing in while online starts a new 3-day period.
    r = await call('POST', '/api/login', { identifier: 'a@b.com', secret: 'secret123' });
    assert.equal(r.status, 200);
    assert.ok(Date.now() - runtime.licenceInfo().lastOnlineAt < 60_000, 'online login resets the 3-day timer');

    // After 3 days the app locks and needs an online sign-in again.
    runtime._setLastOnlineAtForTest(Date.now() - 4 * 86400_000);
    r = await call('GET', '/api/state');
    assert.equal(r.status, 423);
    assert.equal(r.data.error.code, 'licence_locked');
    online = false;
    let unlock = await runtime.fetch('/local-licence/unlock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: 'a@b.com', password: 'secret123' }) });
    assert.equal(unlock.status, 503, 'the lock cannot be cleared offline');
    online = true;
    unlock = await runtime.fetch('/local-licence/unlock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: 'a@b.com', password: 'secret123' }) });
    assert.equal(unlock.status, 200);
    assert.equal(runtime.licenceLocked(), false);
  } finally {
    globalThis.Request = RealRequest;
    globalThis.Response = RealResponse;
    try { await runtime?.close(); } catch { /* ignore */ }
    try { sqlite.close(); } catch { /* ignore */ }
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
