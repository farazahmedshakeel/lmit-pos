import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { startLocalServer } = await import('../desktop/local/server.js');
const { openSqlite } = await import('../desktop/local/sqlite.js');
const { Pos } = await import('../desktop/local/worker-local.js');

// Raw HTTP helper so a test can send a Host or Origin a browser could send.
function raw(port, { method = 'GET', path: urlPath = '/', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('Windows local server refuses cross-site calls, bad hosts, non-JSON control posts and hidden admin pages', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-sec-'));
  let srv;
  try {
    srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public') });
    const port = srv.port;

    let r = await raw(port, { path: '/local-cloud/status', headers: { host: `evil.example:${port}` } });
    assert.equal(r.status, 403);

    r = await raw(port, {
      method: 'POST', path: '/local-cloud/connect',
      headers: { host: `127.0.0.1:${port}`, origin: 'https://evil.example', 'content-type': 'application/json' },
      body: '{"url":"https://evil.example/s/x","email":"a@b.c","secret":"secret123"}',
    });
    assert.equal(r.status, 403);

    // A form-style post cannot reach the cloud or backup controls.
    r = await raw(port, {
      method: 'POST', path: '/local-cloud/connect',
      headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'content-type': 'text/plain' },
      body: '{"url":"https://evil.example/s/x"}',
    });
    assert.equal(r.status, 415);

    // Encoded path cannot expose the platform admin page from the local app.
    r = await raw(port, { path: '/%61dmin.html', headers: { host: `127.0.0.1:${port}` } });
    assert.equal(r.status, 404);
    r = await raw(port, { path: '/%64ownload.html', headers: { host: `127.0.0.1:${port}` } });
    assert.equal(r.status, 404);

    // Pages carry basic browser protection headers.
    r = await raw(port, { path: '/', headers: { host: `127.0.0.1:${port}` } });
    assert.equal(r.status, 200);
    assert.equal(r.headers['x-frame-options'], 'DENY');
    assert.equal(r.headers['x-content-type-options'], 'nosniff');

    // A too large request is refused before it is buffered.
    r = await raw(port, {
      method: 'POST', path: '/local-cloud/connect',
      headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', 'content-length': String(64 * 1024 * 1024) },
    });
    assert.equal(r.status, 413);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('store login rejects other origins and employees cannot change the owner password', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-sec-worker-'));
  let sqlite;
  try {
    sqlite = await openSqlite(path.join(dir, 'store.sqlite'));
    const ctx = {
      storage: { sql: sqlite, transactionSync: (fn) => sqlite.transactionSync(fn), deleteAll: async () => {} },
      blockConcurrencyWhile(fn) { return fn(); },
    };
    const pos = new Pos(ctx, {});
    await pos.adminInit({ password: 'secret123', email: 'owner@store.local', name: 'Test Market', category: 'cafe' });
    let csrf = '';
    const call = async (method, urlPath, body, extra = {}) => {
      const headers = { ...(extra.cookie ? { cookie: extra.cookie } : {}), ...(extra.csrf ? { 'x-csrf-token': extra.csrf } : {}), ...(extra.headers || {}) };
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await pos.fetch(new Request(`https://store.test${urlPath}`, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      }));
      const set = res.headers.getSetCookie?.() || [];
      const data = await res.json().catch(() => ({}));
      return { status: res.status, data, headers: res.headers, cookie: set[0] ? set[0].split(';')[0] : '' };
    };

    // Login from another website is blocked.
    let r = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' }, { headers: { origin: 'https://evil.example' } });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'forbidden');

    r = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' }, { headers: { origin: 'https://store.test' } });
    assert.equal(r.status, 200);
    const ownerCookie = r.cookie;
    csrf = r.data.csrf;
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(ownerCookie);

    // An employee session cannot change the owner sign-in password.
    sqlite.exec('INSERT INTO employees(name,role,pin_hash,permissions,branch_id,active,created_at) VALUES(?,?,?,?,?,1,?)',
      'Manager One', 'manager', await pos.hashPassword('1234'), '', 1, Date.now());
    r = await call('POST', '/api/login', { identifier: 'Manager One', secret: '1234' });
    assert.equal(r.status, 200);
    const empCookie = r.cookie;
    const empCsrf = r.data.csrf;
    r = await call('POST', '/api/password', { current: 'secret123', next: 'hacked123', email: 'evil@store.local' }, { cookie: empCookie, csrf: empCsrf });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'owner_only');

    // The owner can still change the password from the same site.
    r = await call('POST', '/api/password', { current: 'secret123', next: 'newsecret1', email: 'owner@store.local' }, { cookie: ownerCookie, csrf });
    assert.equal(r.status, 200);
    r = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'newsecret1' });
    assert.equal(r.status, 200);
    r = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    assert.equal(r.status, 401);
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
