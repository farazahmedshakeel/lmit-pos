import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const { openSqlite } = await import('../desktop/local/sqlite.js');
const { Pos } = await import('../desktop/local/worker-local.js');

async function makeStore(dir, name, category) {
  const sqlite = await openSqlite(path.join(dir, `${name}.sqlite`));
  const ctx = {
    storage: { sql: sqlite, transactionSync: (fn) => sqlite.transactionSync(fn), deleteAll: async () => {} },
    blockConcurrencyWhile(fn) { return fn(); },
  };
  const pos = new Pos(ctx, {});
  await pos.adminInit({ password: 'secret123', email: 'owner@store.local', name: 'Test Market', category });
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
  return { sqlite, pos, call, getCookie: () => cookie };
}

const DAY = '2026-12-23';
const FROM = Date.parse('2026-12-22T21:00:00Z');
const TO = Date.parse('2026-12-23T20:59:59Z');

test('supermarket store online view is read-only and shows the daily synced totals', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-online-readonly-'));
  let store;
  try {
    store = await makeStore(dir, 'market', 'supermarket');
    const { call } = store;

    // The Windows app signs in as the owner and needs a long session for nightly sync.
    const normalExpiry = store.sqlite.exec('SELECT expires_at FROM sessions ORDER BY expires_at DESC LIMIT 1').toArray()[0].expires_at;
    assert.ok(normalExpiry < Date.now() + 2 * 24 * 3600_000, 'normal owner login stays short');
    const desktopLogin = await store.pos.fetch(new Request('https://store.test/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'owner@store.local', secret: 'secret123', desktop: true }),
    }));
    assert.equal(desktopLogin.status, 200, await desktopLogin.clone().text());
    const desktopCookie = desktopLogin.headers.getSetCookie()[0].split(';')[0];
    assert.match(desktopLogin.headers.getSetCookie()[0], /Max-Age=31536000/);
    const desktopExpiry = store.sqlite.exec('SELECT expires_at FROM sessions ORDER BY expires_at DESC LIMIT 1').toArray()[0].expires_at;
    assert.ok(desktopExpiry > Date.now() + 300 * 24 * 3600_000, 'desktop owner session lasts long enough for nightly sync');
    // Keep the desktop owner session for the rest of this test.
    const desktopState = await store.pos.fetch(new Request('https://store.test/api/state', { headers: { cookie: desktopCookie } }));
    assert.equal(desktopState.status, 200);

    let r = await call('GET', '/api/state');
    assert.equal(r.status, 200);
    assert.equal(r.data.onlineReadOnly, true);
    assert.equal(r.data.needsOnboarding, false);
    assert.equal(r.data.needsDesktop, true);

    // Selling and heavy data pages are closed to the online page.
    r = await call('GET', '/api/products');
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'online_readonly');
    r = await call('POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 100, stock: 5 });
    assert.equal(r.status, 403);
    r = await call('POST', '/api/sales', { items: [{ id: 1, qty: 1 }] });
    assert.equal(r.status, 403);
    r = await call('POST', '/api/cash/open', { opening: 0 });
    assert.equal(r.status, 403);
    r = await call('GET', '/api/customers');
    assert.equal(r.status, 403);
    r = await call('GET', '/api/pos/stats');
    assert.equal(r.status, 403);

    // Read pages stay open, and the Windows setup push can still save settings.
    r = await call('GET', '/api/dashboard');
    assert.equal(r.status, 200);
    r = await call('GET', '/api/sales');
    assert.equal(r.status, 200);
    r = await call('PUT', '/api/settings', { seller: { name: 'Test Market' } });
    assert.equal(r.status, 200);

    // The Windows app sends one small daily summary row.
    r = await call('POST', '/api/sync/summary', {
      day: DAY, currency: 'SAR', sales_count: 3, gross: 3000, discount: 0, net: 2609, vat: 391,
      total: 3000, cash: 2000, card: 1000, other: 0, refunds: 0,
    });
    assert.equal(r.status, 200);
    r = await call('GET', '/api/sync/summary');
    assert.equal(r.status, 200);
    assert.equal(r.data.summaries.length, 1);
    assert.equal(r.data.summaries[0].day, DAY);
    assert.equal(r.data.summaries[0].total, 3000);

    r = await call('GET', `/api/dashboard?from=${FROM}&to=${TO}`);
    assert.equal(r.status, 200);
    assert.equal(r.data.cloud, true);
    assert.equal(r.data.totals.count, 3);
    assert.equal(r.data.totals.total, 3000);
    assert.equal(r.data.totals.netSales, 3000);
    assert.equal(r.data.totals.cash, 2000);
    assert.equal(r.data.totals.card, 1000);
    assert.equal(r.data.days.length, 7);

    r = await call('GET', `/api/reports?kind=sales_daily&from=${FROM}&to=${TO}`);
    assert.equal(r.status, 200);
    assert.equal(r.data.rows.length, 1);
    assert.equal(r.data.rows[0].day, DAY);
    assert.equal(r.data.rows[0].count, 3);
    assert.equal(r.data.rows[0].total, 3000);
    assert.equal(r.data.total, 3000);

    r = await call('GET', `/api/reports?kind=payments&from=${FROM}&to=${TO}`);
    assert.equal(r.status, 200);
    assert.equal(r.data.rows.find((x) => x.method === 'cash').total, 2000);
    assert.equal(r.data.rows.find((x) => x.method === 'card').total, 1000);

    // Employee logins cannot read sales or reports on the online page.
    store.sqlite.exec('INSERT INTO employees(name,role,pin_hash,permissions,branch_id,active,created_at) VALUES(?,?,?,?,?,1,?)',
      'Manager One', 'manager', await store.pos.hashPassword('1234'), '', 1, Date.now());
    const empLogin = await store.pos.fetch(new Request('https://store.test/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: 'Manager One', secret: '1234' }),
    }));
    assert.equal(empLogin.status, 200, await empLogin.text());
    const empCookie = empLogin.headers.getSetCookie()[0].split(';')[0];
    const empGet = async (url) => {
      const res = await store.pos.fetch(new Request(`https://store.test${url}`, { headers: { cookie: empCookie } }));
      return { status: res.status, data: await res.json().catch(() => ({})) };
    };
    for (const url of ['/api/dashboard', '/api/sales', '/api/reports?kind=sales_daily', '/api/report', '/api/sync/summary']) {
      const res = await empGet(url);
      assert.equal(res.status, 403, url);
      assert.equal(res.data.error.code, 'owner_only', url);
    }
    r = await empGet('/api/state');
    assert.equal(r.status, 200);
    assert.equal(r.data.onlineReadOnly, true);
  } finally {
    if (store) store.sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cloud store never creates accounts from the public page; the platform admin creates them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-no-signup-'));
  let sqlite;
  try {
    sqlite = await openSqlite(path.join(dir, 'no-signup.sqlite'));
    const ctx = {
      storage: { sql: sqlite, transactionSync: (fn) => sqlite.transactionSync(fn), deleteAll: async () => {} },
      blockConcurrencyWhile(fn) { return fn(); },
    };
    const pos = new Pos(ctx, {});
    let cookie = '';
    const call = async (method, url, body) => {
      const headers = { ...(cookie ? { cookie } : {}) };
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await pos.fetch(new Request(`https://store.test${url}`, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      }));
      const set = res.headers.getSetCookie?.() || [];
      if (set[0]) cookie = set[0].split(';')[0];
      return { status: res.status, data: await res.json().catch(() => ({})) };
    };

    // A fresh store with no account shows sign-in, not account creation.
    let r = await call('GET', '/api/state');
    assert.equal(r.status, 200);
    assert.equal(r.data.needsSetup, false);
    assert.equal(r.data.invitedEmail, '');
    r = await call('POST', '/api/setup', { email: 'owner@store.local', password: 'secret123' });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'setup_disabled');
    r = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    assert.equal(r.status, 401, 'no account exists without the platform admin');

    // The internal platform call also requires a password.
    await assert.rejects(() => pos.adminInit({ email: 'owner@store.local', name: 'Test Market', category: 'supermarket' }));

    // Only the platform admin creates the account, with an owner password.
    await pos.adminInit({ password: 'secret123', email: 'Owner@Store.local', name: 'Test Market', category: 'supermarket' });
    r = await call('POST', '/api/setup', { email: 'owner@store.local', password: 'secret123' });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'setup_disabled');
    r = await call('GET', '/api/state');
    assert.equal(r.data.needsSetup, false);
    assert.equal(r.data.invitedEmail, '');
    r = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.employee, null);
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('daily summaries carry employees, sync incrementally and follow the admin online switches', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-online-emp-'));
  let store;
  try {
    store = await makeStore(dir, 'market', 'supermarket');
    const { call } = store;
    const day1 = '2026-12-22', day2 = '2026-12-23';
    const empA = { name: 'Ahmad', count: 2, total: 2000, last_ts: Date.parse('2026-12-22T10:15:00Z') };
    const empB = { name: 'Sara', count: 1, total: 500, last_ts: Date.parse('2026-12-22T11:00:00Z') };
    let r = await call('POST', '/api/sync/summary', {
      day: day1, sales_count: 3, gross: 3000, net: 2609, vat: 391, total: 2500, cash: 2500, employees: [empA, empB],
    });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.summary.employees.length, 2);
    r = await call('POST', '/api/sync/summary', {
      day: day2, sales_count: 1, gross: 1000, net: 870, vat: 130, total: 1000, cash: 1000, hours: Array.from({ length: 24 }, (_, i) => (i === 9 ? 1000 : 0)),
      employees: [{ name: 'Ahmad', count: 1, total: 1000, last_ts: Date.parse('2026-12-23T09:00:00Z') }, { name: '', count: 999, total: 999 }],
    });
    assert.equal(r.status, 200);
    assert.equal(r.data.summary.employees.length, 2, 'bad employee rows are kept inside the same small list');
    assert.equal(r.data.summary.employees[1].name, 'owner', 'a missing name falls back to owner');

    const full = await call('GET', '/api/sync/summary');
    assert.equal(full.status, 200);
    assert.equal(full.data.summaries.length, 2);
    assert.equal(full.data.summaries.find((x) => x.day === day1).employees.length, 2);
    assert.ok(full.data.serverTime > 0);

    // Incremental sync sends only the day that changed after the marker.
    await new Promise((resolve) => setTimeout(resolve, 8));
    r = await call('POST', '/api/sync/summary', {
      day: day2, sales_count: 2, gross: 2000, net: 1740, vat: 260, total: 2000, cash: 2000, hours: Array.from({ length: 24 }, (_, i) => (i === 9 ? 2000 : 0)),
      employees: [{ name: 'Ahmad', count: 2, total: 2000, last_ts: Date.parse('2026-12-23T12:00:00Z') }],
    });
    assert.equal(r.status, 200);
    const inc = await call('GET', `/api/sync/summary?since=${full.data.serverTime}`);
    assert.equal(inc.status, 200);
    assert.equal(inc.data.summaries.length, 1, 'only the changed day is sent');
    assert.equal(inc.data.summaries[0].day, day2);
    assert.equal(inc.data.summaries[0].total, 2000);

    // The dashboard aggregates employee days from the same summary rows.
    r = await call('GET', `/api/dashboard?from=${FROM - 86400000}&to=${TO}`);
    assert.equal(r.status, 200);
    const ahmad = r.data.employees.find((e) => e.name === 'Ahmad');
    assert.ok(ahmad, 'Ahmad is listed');
    assert.equal(ahmad.count, 4);
    assert.equal(ahmad.total, 4000);
    assert.equal(ahmad.days.length, 2);
    assert.equal(ahmad.days[0].day, day2, 'latest day comes first');
    assert.equal(ahmad.last_ts, Date.parse('2026-12-23T12:00:00Z'));

    // Admin online switches are enforced by the server per store.
    const rawFetch = (url, online) => store.pos.fetch(new Request(`https://store.test${url}`, {
      headers: { cookie: store.getCookie(), 'x-tenant-online': JSON.stringify(online) },
    }));
    let res = await rawFetch('/api/state', { totals: false, sales_table: true, reports: false, employees: false, smart: true, offline_cache: true });
    let stateData = await res.json();
    assert.equal(stateData.onlineOptions.totals, false);
    assert.equal(stateData.onlineOptions.reports, false);
    assert.equal(stateData.onlineOptions.employees, false);
    assert.equal(stateData.onlineOptions.smart, true);
    assert.equal(stateData.onlineOptions.offline_cache, true);
    assert.equal(stateData.onlineOptions.sales_table, true);

    res = await rawFetch(`/api/dashboard?from=${FROM}&to=${TO}`, { totals: false, sales_table: true, reports: false, employees: false, smart: true, offline_cache: true });
    const dash = await res.json();
    assert.deepEqual(dash.totals, {}, 'totals are hidden when the admin turns them off');
    assert.deepEqual(dash.employees, [], 'employee names are hidden when the admin turns them off');

    res = await rawFetch(`/api/reports?kind=sales_daily&from=${FROM}&to=${TO}`, { reports: false });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error.code, 'feature_disabled');

    res = await rawFetch('/api/sync/summary', { employees: false });
    const hidden = await res.json();
    assert.ok(hidden.summaries.length > 0);
    assert.ok(hidden.summaries.every((x) => x.employees === undefined), 'employee rows are removed from the summary when off');
    res = await rawFetch('/api/sync/summary', { employees: true });
    const shown = await res.json();
    assert.ok(shown.summaries.some((x) => Array.isArray(x.employees) && x.employees.length), 'employee rows stay when on');

    // Switched-off sections get no figures in the summary either. The day and
    // sync marker stay, so incremental sync and saved copies still line up.
    res = await rawFetch('/api/sync/summary', { totals: false, sales_table: false, reports: false, smart: false, employees: true, offline_cache: true });
    const onlyEmployees = await res.json();
    assert.ok(onlyEmployees.summaries.length > 0);
    assert.ok(onlyEmployees.summaries.every((x) => x.day && x.updatedAt > 0), 'day and sync marker stay');
    assert.ok(onlyEmployees.summaries.every((x) => x.total === undefined && x.gross === undefined && x.hours === undefined), 'sales figures are removed when their sections are off');
    assert.ok(onlyEmployees.summaries.some((x) => Array.isArray(x.employees) && x.employees.length), 'employee rows stay when only employees is on');
    res = await rawFetch('/api/sync/summary', { totals: false, sales_table: false, reports: false, smart: true, employees: false });
    const smartOnly = await res.json();
    assert.ok(smartOnly.summaries.some((x) => x.total !== undefined && Array.isArray(x.hours)), 'Smart Center keeps its fields when on');
    assert.ok(smartOnly.summaries.every((x) => x.vat === undefined && x.employees === undefined), 'fields of off sections are removed');
  } finally {
    if (store) store.sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a cafe store keeps the normal online selling screens', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-online-cafe-'));
  let store;
  try {
    store = await makeStore(dir, 'cafe', 'cafe');
    const { call } = store;
    let r = await call('GET', '/api/state');
    assert.equal(r.status, 200);
    assert.equal(r.data.onlineReadOnly, false);
    assert.equal(r.data.needsDesktop, false);

    r = await call('POST', '/api/products', { name_ar: 'قهوة', name_en: 'Coffee', price: 1000, stock: 5 });
    assert.equal(r.status, 201);
    r = await call('GET', '/api/products');
    assert.equal(r.status, 200);
    assert.equal(r.data.products.length, 1);
  } finally {
    if (store) store.sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
