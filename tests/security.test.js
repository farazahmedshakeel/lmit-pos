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
const workerLocal = (await import('../desktop/local/worker-local.js')).default;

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

test('a store link serves the app page at /s/<slug>/ even when Assets redirects index.html', async () => {
  const requested = [];
  const env = {
    PLATFORM: {
      idFromName: () => 'platform',
      get: () => ({
        resolveTenant: async (slug) => (slug === 'shop' ? { slug: 'shop', active: 1, subscription_ends_at: null } : null),
      }),
    },
    ASSETS: {
      fetch: async (req) => {
        const u = new URL(req.url);
        requested.push(u.pathname);
        if (u.pathname === '/index.html') return new Response(null, { status: 307, headers: { location: '/' } });
        if (u.pathname === '/') return new Response('<!doctype html><title>home</title>', { status: 200, headers: { 'content-type': 'text/html' } });
        return new Response('not found', { status: 404 });
      },
    },
  };
  const res = await workerLocal.fetch(new Request('https://pos.test/s/shop/'), env);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<title>home<\/title>/);
  assert.deepEqual(requested, ['/']);
  const missing = await workerLocal.fetch(new Request('https://pos.test/s/nope/'), env);
  assert.equal(missing.status, 404);
});

test('restore requests keep a new backup even when another restore is pending', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-restore-req-'));
  let sqlite;
  try {
    sqlite = await openSqlite(path.join(dir, 'store.sqlite'));
    const ctx = {
      storage: { sql: sqlite, transactionSync: (fn) => sqlite.transactionSync(fn), deleteAll: async () => {} },
      blockConcurrencyWhile(fn) { return fn(); },
    };
    const pos = new Pos(ctx, {});
    await pos.adminInit({ password: 'secret123', email: 'owner@store.local', name: 'Test Market', category: 'cafe' });
    let cookie = '';
    const call = async (method, urlPath, body) => {
      const headers = { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) };
      const res = await pos.fetch(new Request(`https://store.test${urlPath}`, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      }));
      const set = res.headers.getSetCookie?.() || [];
      if (set[0]) cookie = set[0].split(';')[0];
      return { status: res.status, data: await res.json().catch(() => ({})) };
    };
    const login = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const csrf = login.data.csrf;
    const post = (body) => pos.fetch(new Request('https://store.test/api/requests', {
      method: 'POST', headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: JSON.stringify(body),
    })).then(async (res) => ({ status: res.status, data: await res.json().catch(() => ({})) }));

    const backupA = { products: [{ id: 1, name_ar: 'سلعة أ', name_en: 'Item A', price: 100 }] };
    const backupB = { products: [{ id: 1, name_ar: 'سلعة ب', name_en: 'Item B', price: 200 }] };
    const first = await post({ kind: 'restore', backup: backupA });
    assert.equal(first.status, 201);
    const same = await post({ kind: 'restore', backup: backupA });
    assert.equal(same.status, 200);
    assert.equal(same.data.duplicate, true);
    assert.equal(same.data.id, first.data.id);
    const different = await post({ kind: 'restore', backup: backupB });
    assert.equal(different.status, 201);
    assert.notEqual(different.data.id, first.data.id);
    const pending = sqlite.exec("SELECT COUNT(*) AS n FROM change_requests WHERE kind='restore' AND status='pending'").toArray()[0].n;
    assert.equal(pending, 2);
    const saved = sqlite.exec('SELECT payload FROM pending_restores WHERE request_id=?', different.data.id).toArray()[0];
    assert.equal(JSON.parse(saved.payload).products[0].name_en, 'Item B');
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('approving an expense deletion removes its cash move from the register', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-expense-req-'));
  let sqlite;
  try {
    sqlite = await openSqlite(path.join(dir, 'store.sqlite'));
    const ctx = {
      storage: { sql: sqlite, transactionSync: (fn) => sqlite.transactionSync(fn), deleteAll: async () => {} },
      blockConcurrencyWhile(fn) { return fn(); },
    };
    const pos = new Pos(ctx, {});
    await pos.adminInit({ password: 'secret123', email: 'owner@store.local', name: 'Test Market', category: 'cafe' });
    sqlite.exec("INSERT INTO cash_sessions(register,branch_id,employee,opened_at,opening,status) VALUES('main',1,'owner',?,1000,'open')", Date.now());
    const sessionId = sqlite.exec('SELECT last_insert_rowid() AS id').toArray()[0].id;
    sqlite.exec("INSERT INTO expenses(ts,category,name,amount,vat,payment,branch_id,employee,note,attachment,session_id) VALUES(?,'','Rent',100,0,'cash',1,'owner','','',?)", Date.now(), sessionId);
    const expenseId = sqlite.exec('SELECT last_insert_rowid() AS id').toArray()[0].id;
    sqlite.exec("INSERT INTO cash_moves(session_id,ts,kind,amount,reason,employee,ref,branch_id) VALUES(?,?,'expense',-100,'Rent','owner',?,1)", sessionId, Date.now(), `expense:${expenseId}`);
    sqlite.exec("INSERT INTO change_requests(ts,kind,target_id,label,requested_by) VALUES(?,'delete_expense',?,'Delete expense','owner')", Date.now(), expenseId);
    const requestId = sqlite.exec('SELECT last_insert_rowid() AS id').toArray()[0].id;
    const result = pos.adminDecide(requestId, true);
    assert.equal(result.status, 'approved');
    assert.equal(sqlite.exec('SELECT COUNT(*) AS n FROM expenses').toArray()[0].n, 0);
    assert.equal(sqlite.exec('SELECT COUNT(*) AS n FROM cash_moves WHERE ref=?', `expense:${expenseId}`).toArray()[0].n, 0);
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('approving an account reset clears sales, products and cloud summaries', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-reset-req-'));
  let sqlite;
  try {
    sqlite = await openSqlite(path.join(dir, 'store.sqlite'));
    const ctx = {
      storage: { sql: sqlite, transactionSync: (fn) => sqlite.transactionSync(fn), deleteAll: async () => {} },
      blockConcurrencyWhile(fn) { return fn(); },
    };
    const pos = new Pos(ctx, {});
    await pos.adminInit({ password: 'secret123', email: 'owner@store.local', name: 'Test Market', category: 'supermarket' });
    sqlite.exec("INSERT INTO products(name_ar,name_en,price,stock) VALUES('ماء','Water',100,5)");
    sqlite.exec("INSERT INTO cloud_summaries(day,updated_at,payload) VALUES('2026-12-23',?,'{}')", Date.now());
    sqlite.exec("INSERT INTO settlements(day,method,amount) VALUES('2026-12-23','card',500)");
    sqlite.exec("INSERT INTO alerts(ts,type,severity,title,detail,branch_id,ref,status) VALUES(?,'low_stock','warn','Low','x',1,'p1','unread')", Date.now());
    sqlite.exec("INSERT INTO change_requests(ts,kind,label,requested_by) VALUES(?,'reset_account','Reset all data','owner')", Date.now());
    const requestId = sqlite.exec('SELECT last_insert_rowid() AS id').toArray()[0].id;
    const result = pos.adminDecide(requestId, true);
    assert.equal(result.status, 'approved');
    assert.equal(sqlite.exec('SELECT COUNT(*) AS n FROM products').toArray()[0].n, 0);
    assert.equal(sqlite.exec('SELECT COUNT(*) AS n FROM cloud_summaries').toArray()[0].n, 0);
    assert.equal(sqlite.exec('SELECT COUNT(*) AS n FROM settlements').toArray()[0].n, 0);
    assert.equal(sqlite.exec('SELECT COUNT(*) AS n FROM alerts').toArray()[0].n, 0);
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('restore clears the register, alert read and handover stay in branch, and void checks the sale register branch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-branch-scope-'));
  let sqlite;
  try {
    sqlite = await openSqlite(path.join(dir, 'store.sqlite'));
    const ctx = {
      storage: { sql: sqlite, transactionSync: (fn) => sqlite.transactionSync(fn), deleteAll: async () => {} },
      blockConcurrencyWhile(fn) { return fn(); },
    };
    const pos = new Pos(ctx, {});
    await pos.adminInit({ password: 'secret123', email: 'owner@store.local', name: 'Test Market', category: 'cafe' });
    const call = async (method, urlPath, body, auth = {}) => {
      const headers = { ...(auth.cookie ? { cookie: auth.cookie } : {}), ...(auth.csrf ? { 'x-csrf-token': auth.csrf } : {}) };
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await pos.fetch(new Request(`https://store.test${urlPath}`, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      }));
      const set = res.headers.getSetCookie?.() || [];
      return { status: res.status, data: await res.json().catch(() => ({})), cookie: set[0] ? set[0].split(';')[0] : '' };
    };

    const ownerLogin = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: ownerLogin.cookie, csrf: ownerLogin.data.csrf };
    let r = await call('POST', '/api/branches', { name: 'Branch Two' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const branch2 = r.data.branch.id;
    sqlite.exec("INSERT INTO employees(name,role,pin_hash,permissions,branch_id,active,created_at) VALUES('Mona','manager',?,'',?,1,?)",
      await pos.hashPassword('1234'), branch2, Date.now());
    r = await call('POST', '/api/employees', { name: 'Cashier One', role: 'cashier', pin: '5678', branch_id: 1 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const empLogin = await call('POST', '/api/login', { identifier: 'Mona', secret: '1234' });
    const emp = { cookie: empLogin.cookie, csrf: empLogin.data.csrf };

    // A branch 1 sale inside a branch 1 register session.
    sqlite.exec("INSERT INTO cash_sessions(register,branch_id,employee,opened_at,opening,status) VALUES('main',1,'owner',?,1000,'open')", Date.now());
    const sessionId = sqlite.exec('SELECT last_insert_rowid() AS id').toArray()[0].id;
    sqlite.exec("INSERT INTO cash_moves(session_id,ts,kind,amount,reason,employee,ref,branch_id) VALUES(?,?,'deposit',500,'Change','owner','',1)", sessionId, Date.now());
    r = await call('PUT', '/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' }, store: { vat_enabled: true } }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await call('POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 100, stock: 5, branch_id: 1 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const productId = r.data.product.id;
    r = await call('POST', '/api/sales', { items: [{ id: productId, qty: 1 }], payments: [{ method: 'cash', amount: 100 }], client_ref: 'branch-sale-1' }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const saleId = r.data.sale.id;

    // Branch 2 employee sees only branch 2 sales and register history, even with ?branch=1.
    r = await call('GET', '/api/sales?branch=1', undefined, emp);
    assert.equal(r.status, 200);
    assert.equal(r.data.sales.length, 0);
    r = await call('GET', '/api/cash?branch=1', undefined, emp);
    assert.equal(r.status, 200);
    assert.equal(r.data.recent.length, 0);

    // Branch 2 employee cannot void a branch 1 sale.
    r = await call('POST', `/api/sales/${saleId}/void`, {}, emp);
    assert.equal(r.status, 403);
    assert.equal(sqlite.exec('SELECT status FROM sales WHERE id=?', saleId).toArray()[0].status, 'completed');

    // Branch 2 employee cannot hand over a branch 1 register, even with branch_id=1.
    r = await call('POST', '/api/cash/handover', { session_id: sessionId, to_employee: 'Cashier One', counted: 1600, branch_id: 1 }, emp);
    assert.equal(r.status, 404);
    assert.equal(sqlite.exec('SELECT employee FROM cash_sessions WHERE id=?', sessionId).toArray()[0].employee, 'owner');
    // The owner can still hand over the same branch register.
    r = await call('POST', '/api/cash/handover', { session_id: sessionId, to_employee: 'Cashier One', counted: 1600, branch_id: 1 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.handover.to_employee, 'Cashier One');

    // Alert read stays in the employee branch, even with a branch query.
    sqlite.exec("INSERT INTO alerts(ts,type,severity,title,detail,branch_id,ref,status) VALUES(?,'low_stock','warn','Branch 1 alert','x',1,'b1','unread')", Date.now());
    const alert1 = sqlite.exec('SELECT last_insert_rowid() AS id').toArray()[0].id;
    sqlite.exec("INSERT INTO alerts(ts,type,severity,title,detail,branch_id,ref,status) VALUES(?,'low_stock','warn','Branch 2 alert','x',?,'b2','unread')", Date.now(), branch2);
    const alert2 = sqlite.exec('SELECT last_insert_rowid() AS id').toArray()[0].id;
    r = await call('POST', `/api/alerts/${alert1}/read?branch=1`, {}, emp);
    assert.equal(r.status, 404);
    assert.equal(sqlite.exec('SELECT status FROM alerts WHERE id=?', alert1).toArray()[0].status, 'unread');
    r = await call('POST', `/api/alerts/${alert2}/read`, {}, emp);
    assert.equal(r.status, 200);
    assert.equal(sqlite.exec('SELECT status FROM alerts WHERE id=?', alert2).toArray()[0].status, 'read');

    // A restore never keeps the old register sessions or cash moves.
    pos.restoreBackup({ name: 'platform-admin' }, { products: [], sales: [], sale_items: [], payments: [], returns: [], return_items: [], settings: {} });
    assert.equal(sqlite.exec('SELECT COUNT(*) AS n FROM cash_sessions').toArray()[0].n, 0);
    assert.equal(sqlite.exec('SELECT COUNT(*) AS n FROM cash_moves').toArray()[0].n, 0);
    assert.equal(sqlite.exec('SELECT COUNT(*) AS n FROM cash_handovers').toArray()[0].n, 0);
    assert.equal(sqlite.exec('SELECT COUNT(*) AS n FROM alerts').toArray()[0].n, 0);
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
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
    assert.equal(r.data.error.code, 'contact_admin');

    // An employee without settings access cannot start or finish ZATCA onboarding.
    for (const step of ['/api/zatca/onboard', '/api/zatca/compliance-checks', '/api/zatca/production']) {
      r = await call('POST', step, {}, { cookie: empCookie, csrf: empCsrf });
      assert.equal(r.status, 403, step);
      assert.equal(r.data.error.code, 'permission', step);
    }

    // The sign-in email and password are managed by the platform admin only.
    r = await call('POST', '/api/password', { current: 'secret123', next: 'newsecret1', email: 'owner@store.local' }, { cookie: ownerCookie, csrf });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'contact_admin');
    r = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    assert.equal(r.status, 200);
    r = await call('POST', '/api/login', { identifier: 'owner@store.local', secret: 'newsecret1' });
    assert.equal(r.status, 401);
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
