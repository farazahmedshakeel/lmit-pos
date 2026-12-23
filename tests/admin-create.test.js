import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
execFileSync(process.execPath, [path.join(root, 'desktop', 'sync-assets.mjs')], { cwd: root, stdio: 'ignore' });
const { openSqlite } = await import('../desktop/local/sqlite.js');
const { Pos, Platform } = await import('../desktop/local/worker-local.js');

test('platform admin creates a store account and the owner can sign in', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-admin-create-'));
  const platformSqlite = await openSqlite(path.join(dir, 'platform.sqlite'));
  const stores = new Map();
  const ctxOf = (sqlite) => ({
    storage: { sql: sqlite, transactionSync: (fn) => sqlite.transactionSync(fn), deleteAll: async () => {} },
    blockConcurrencyWhile(fn) { return fn(); },
  });
  const env = {
    POS: {
      idFromName: (name) => name,
      get: (name) => ({
        adminInit: async (args) => {
          let store = stores.get(name);
          if (!store) {
            const sqlite = await openSqlite(path.join(dir, `${name}.sqlite`));
            store = { sqlite, pos: new Pos(ctxOf(sqlite), {}) };
            stores.set(name, store);
          }
          return store.pos.adminInit(args);
        },
      }),
    },
  };
  const platform = new Platform(ctxOf(platformSqlite), env);
  let cookie = '';
  let csrf = '';
  async function call(method, url, body) {
    const headers = { ...(cookie ? { cookie } : {}), ...(csrf ? { 'x-csrf-token': csrf } : {}) };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await platform.fetch(new Request(`https://platform.test${url}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }));
    const set = res.headers.getSetCookie?.() || [];
    if (set[0]) cookie = set[0].split(';')[0];
    const data = await res.json().catch(() => ({}));
    if (data.csrf) csrf = data.csrf;
    return { status: res.status, data };
  }

  try {
    assert.equal((await call('POST', '/api/admin/setup', { username: 'admin', password: 'secret123' })).status, 200);
    assert.equal((await call('POST', '/api/admin/login', { username: 'admin', password: 'secret123' })).status, 200);

    const created = await call('POST', '/api/admin/tenants', {
      name: 'Test Store', slug: 'test-store', owner: 'Owner', email: 'owner@store.local', phone: '',
      amount: 25000, plan: 'Standard', category: 'supermarket', subscription_ends_at: '2027-01-30',
      features: ['dashboard', 'pos'], password: 'secret123',
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.tenant.slug, 'test-store');
    assert.equal(created.data.tenant.amount, 25000);
    assert.equal(created.data.tenant.category, 'supermarket');
    assert.equal(created.data.password, 'secret123');

    const list = await call('GET', '/api/admin/tenants');
    assert.equal(list.status, 200);
    assert.ok(list.data.tenants.some((t) => t.slug === 'test-store'));

    // Updating the subscription also uses the numeric amount check.
    const updated = await call('POST', `/api/admin/tenants/${created.data.tenant.id}/subscription`, {
      plan: 'Pro', amount: 50000, subscription_ends_at: '2027-06-30',
    });
    assert.equal(updated.status, 200, JSON.stringify(updated.data));
    assert.equal(updated.data.tenant.plan, 'Pro');
    assert.equal(updated.data.tenant.amount, 50000);

    // The new store owner signs in with the email and password the admin set.
    const store = [...stores.values()][0];
    const login = await store.pos.fetch(new Request('https://store.test/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'owner@store.local', secret: 'secret123' }),
    }));
    assert.equal(login.status, 200, await login.text());
  } finally {
    platformSqlite.close();
    for (const store of stores.values()) store.sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
