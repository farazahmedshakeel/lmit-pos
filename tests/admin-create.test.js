import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const { openSqlite } = await import('../desktop/local/sqlite.js');
const { Pos, Platform } = await import('../desktop/local/worker-local.js');

const ctxOf = (sqlite) => ({
  storage: { sql: sqlite, transactionSync: (fn) => sqlite.transactionSync(fn), deleteAll: async () => {} },
  blockConcurrencyWhile(fn) { return fn(); },
});

test('cloud worker refuses to create the first platform admin', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-admin-setup-closed-'));
  const platformSqlite = await openSqlite(path.join(dir, 'platform.sqlite'));
  const platform = new Platform(ctxOf(platformSqlite), { POS: {} });
  const call = async (method, url, body) => {
    const headers = { 'content-type': 'application/json' };
    const res = await platform.fetch(new Request(`https://platform.test${url}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }));
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  try {
    let r = await call('GET', '/api/admin/state');
    assert.equal(r.status, 200);
    assert.equal(r.data.needsSetup, false, 'the admin console shows sign-in on a fresh worker');
    assert.equal(r.data.authed, false);

    r = await call('POST', '/api/admin/setup', { username: 'admin', password: 'secret123' });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'setup_disabled');
    assert.equal(platform.getSetting('account'), null, 'no platform admin account was created');

    r = await call('POST', '/api/admin/login', { username: 'admin', password: 'secret123' });
    assert.equal(r.status, 401);
    assert.equal(platform.getSetting('account'), null);
  } finally {
    platformSqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('platform admin creates a store account and the owner can sign in', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-admin-create-'));
  const platformSqlite = await openSqlite(path.join(dir, 'platform.sqlite'));
  const stores = new Map();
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
    // Existing platform admin accounts still sign in. There is no public setup route.
    platform.setSetting('account', { username: 'admin', pass: await platform.hashPassword('secret123') });
    assert.equal((await call('POST', '/api/admin/login', { username: 'admin', password: 'secret123' })).status, 200);

    const created = await call('POST', '/api/admin/tenants', {
      name: 'Test Store', slug: 'test-store', owner: 'Owner', email: 'owner@store.local', phone: '',
      amount: 25000, plan: 'Standard', category: 'supermarket', subscription_ends_at: '2027-01-30',
      features: ['dashboard', 'pos'], password: 'secret123',
      online: { smart: true, offline_cache: true, employees: false },
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.tenant.slug, 'test-store');
    assert.equal(created.data.tenant.amount, 25000);
    assert.equal(created.data.tenant.category, 'supermarket');
    assert.equal(created.data.password, 'secret123');
    assert.equal(created.data.tenant.online.smart, true);
    assert.equal(created.data.tenant.online.offline_cache, true);
    assert.equal(created.data.tenant.online.employees, false);
    assert.equal(created.data.tenant.online.totals, true, 'online switches not set keep their default');

    const list = await call('GET', '/api/admin/tenants');
    assert.equal(list.status, 200);
    assert.ok(list.data.tenants.some((t) => t.slug === 'test-store'));
    assert.ok(list.data.onlineOptionDefs.some((o) => o.key === 'offline_cache'), 'the admin gets the online switch list');

    // The platform admin can turn each online dashboard part on or off per store.
    const toggled = await call('POST', `/api/admin/tenants/${created.data.tenant.id}/online`, {
      online: { totals: false, sales_table: true, reports: false, employees: true, smart: false, offline_cache: true },
    });
    assert.equal(toggled.status, 200, JSON.stringify(toggled.data));
    assert.equal(toggled.data.tenant.online.totals, false);
    assert.equal(toggled.data.tenant.online.reports, false);
    assert.equal(toggled.data.tenant.online.employees, true);
    assert.equal(toggled.data.tenant.online.offline_cache, true);

    // A release that does not know a feature or online switch yet must keep it
    // in the saved tenant settings instead of deleting it.
    platformSqlite.exec('UPDATE tenants SET features=?, online_opts=? WHERE id=?',
      JSON.stringify(['dashboard', 'pos', 'future_feature']),
      JSON.stringify({ totals: true, future_section: true }), created.data.tenant.id);
    const keptFeatures = await call('POST', `/api/admin/tenants/${created.data.tenant.id}/features`, { features: ['dashboard', 'pos'] });
    assert.equal(keptFeatures.status, 200, JSON.stringify(keptFeatures.data));
    assert.ok(keptFeatures.data.tenant.features.includes('future_feature'), 'unknown feature keys stay saved');
    const keptOnline = await call('POST', `/api/admin/tenants/${created.data.tenant.id}/online`, {
      online: { totals: true, sales_table: true, reports: false, employees: true, smart: false, offline_cache: true },
    });
    assert.equal(keptOnline.status, 200, JSON.stringify(keptOnline.data));
    assert.equal(keptOnline.data.tenant.online.future_section, true, 'unknown online switches stay saved');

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
    const branch = store.sqlite.exec('SELECT name FROM branches ORDER BY id LIMIT 1').toArray()[0];
    assert.equal(branch.name, 'Test Store', 'the default branch uses the store name');

    // A blank password is generated and returned, so every store account is
    // created by the platform admin and nobody has to sign up on the store page.
    const generated = await call('POST', '/api/admin/tenants', {
      name: 'Generated Store', slug: 'generated-store', owner: 'Owner 2', email: 'gen@store.local', phone: '',
      amount: 25000, plan: 'Standard', category: 'cafe', subscription_ends_at: '2027-01-30',
      features: ['dashboard'],
    });
    assert.equal(generated.status, 201, JSON.stringify(generated.data));
    assert.ok(generated.data.password && generated.data.password.length >= 8, 'admin creation sets an owner password');
    assert.equal(generated.data.invited, undefined, 'there is no invite flow');
    const generatedStore = [...stores.values()][1];
    const generatedLogin = await generatedStore.pos.fetch(new Request('https://store.test/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'gen@store.local', secret: generated.data.password }),
    }));
    assert.equal(generatedLogin.status, 200, await generatedLogin.text());
  } finally {
    platformSqlite.close();
    for (const store of stores.values()) store.sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
