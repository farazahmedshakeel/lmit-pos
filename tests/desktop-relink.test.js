import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
const { startLocalServer } = await import('../desktop/local/server.js');
const { seedLocalAccount } = await import('./helpers.js');

test('desktop signs in with the online store link when the local account is stale or not linked', async () => {
  const http = await import('node:http');
  const netServer = http.createServer((req, res) => { res.writeHead(204); res.end(); });
  await new Promise((resolve) => netServer.listen(0, '127.0.0.1', resolve));
  const onlineUrl = `http://127.0.0.1:${netServer.address().port}/online`;
  const previousUrl = process.env.SNS_ONLINE_CHECK_URL;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-pos-relink-'));
  const cloudCalls = [];
  const fakeNet = async (url, init = {}) => {
    const target = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    if (target === onlineUrl) return new Response(null, { status: 204 });
    if (target.endsWith('/login')) {
      const data = JSON.parse(typeof init.body === 'string' ? init.body : '{}');
      cloudCalls.push({ url: target, method, data });
      if (data.identifier === 'owner@new.local' && data.secret === 'newpass123') {
        return new Response(JSON.stringify({ ok: true, csrf: 'cloud-csrf' }), {
          status: 200, headers: { 'content-type': 'application/json', 'set-cookie': 'pos_sid=cloud-token; Path=/; HttpOnly' },
        });
      }
      return new Response(JSON.stringify({ error: { code: 'bad_credentials', message: 'Email or password is not correct.' } }), {
        status: 401, headers: { 'content-type': 'application/json' },
      });
    }
    if (target.endsWith('/devices/request')) {
      cloudCalls.push({ url: target, method });
      return new Response(JSON.stringify({ ok: true, status: 'approved' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (target.endsWith('/settings')) {
      cloudCalls.push({ url: target, method });
      return new Response(JSON.stringify({
        settings: { seller: { name: 'Test Store' }, store: { currency: 'SAR' }, receipt: { width: '80' }, prefix: 'TS' },
        branches: [{ id: 1, name: 'Test Store', active: 1 }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (target.endsWith('/sync/data')) {
      return new Response(JSON.stringify({ data: null }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (target.endsWith('/onboarding')) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (target.endsWith('/sync/summary')) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  };
  let srv;
  try {
    // An old computer account that was never linked to the online store.
    await seedLocalAccount(dataDir, { email: 'old@store.local', password: 'oldpass123' });
    process.env.SNS_ONLINE_CHECK_URL = onlineUrl;
    srv = await startLocalServer({ dataDir, publicDir: path.join(root, 'public'), onlineLock: true, netFetch: fakeNet });
    let base = `http://127.0.0.1:${srv.port}`;
    const post = async (urlPath, body) => {
      const res = await fetch(base + urlPath, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const set = res.headers.getSetCookie?.() || [];
      return { status: res.status, data: await res.json().catch(() => ({})), cookie: set[0] ? set[0].split(';')[0] : '' };
    };
    let r = await post('/api/login', { identifier: 'owner@new.local', secret: 'newpass123' });
    assert.equal(r.status, 401, 'the stale local account cannot sign in');
    r = await post('/local-cloud/relink', {
      url: 'https://sns-pos.obiz.workers.dev/s/test-supermarket', email: 'owner@new.local', secret: 'wrongpass123',
    });
    assert.equal(r.status, 401, 'a wrong password is refused');
    r = await post('/local-cloud/relink', {
      url: 'https://sns-pos.obiz.workers.dev/s/test-supermarket', email: 'owner@new.local', secret: 'newpass123',
    });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.match(r.cookie, /^pos_sid=/);
    assert.ok(r.data.csrf, 'relink returns a session check token');
    assert.ok(cloudCalls.some((c) => c.url === 'https://sns-pos.obiz.workers.dev/api/s/test-supermarket/login' && c.data.desktop === true),
      'the store link is used for the online sign-in');
    const state = await (await fetch(base + '/api/state', { headers: { cookie: r.cookie } })).json();
    assert.equal(state.authed, true, 'the relinked owner is signed in');
    const settings = await (await fetch(base + '/api/settings', { headers: { cookie: r.cookie } })).json();
    assert.equal(settings.settings.seller.name, 'Test Store', 'online store settings are copied to this computer');
    await srv.close();
    srv = null;

    // The new sign-in works offline after the update.
    process.env.SNS_ONLINE_CHECK_URL = 'http://127.0.0.1:1/offline';
    srv = await startLocalServer({
      dataDir, publicDir: path.join(root, 'public'), onlineLock: true,
      netFetch: async () => { throw new Error('offline'); },
    });
    base = `http://127.0.0.1:${srv.port}`;
    r = await post('/api/login', { identifier: 'owner@new.local', secret: 'newpass123' });
    assert.equal(r.status, 200, 'the new online account works offline');
    r = await post('/api/login', { identifier: 'old@store.local', secret: 'oldpass123' });
    assert.equal(r.status, 401, 'the old local account is replaced');
  } finally {
    if (previousUrl === undefined) delete process.env.SNS_ONLINE_CHECK_URL;
    else process.env.SNS_ONLINE_CHECK_URL = previousUrl;
    if (srv) await srv.close();
    await new Promise((resolve) => netServer.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
