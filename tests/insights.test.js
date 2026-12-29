import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { openSqlite } = await import('../desktop/local/sqlite.js');
const { Pos } = await import('../desktop/local/worker-local.js');

async function makePos(dir) {
  const sqlite = await openSqlite(path.join(dir, 'store.sqlite'));
  const ctx = {
    storage: { sql: sqlite, transactionSync: (fn) => sqlite.transactionSync(fn), deleteAll: async () => {} },
    blockConcurrencyWhile(fn) { return fn(); },
  };
  const pos = new Pos(ctx, {});
  await pos.adminInit({ password: 'secret123', email: 'owner@store.local', name: 'Test Market', category: 'cafe' });
  return { pos, sqlite };
}

async function callPos(pos, method, urlPath, body, auth = {}) {
  const headers = { ...(auth.cookie ? { cookie: auth.cookie } : {}), ...(auth.csrf ? { 'x-csrf-token': auth.csrf } : {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await pos.fetch(new Request(`https://store.test${urlPath}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  const set = res.headers.getSetCookie?.() || [];
  return {
    status: res.status, data: await res.json().catch(() => ({})),
    cookie: set[0] ? set[0].split(';')[0] : '',
  };
}

test('Smart Center answers the Arabic best-seller sample and alerts on refund-only staff', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-insights-'));
  let sqlite;
  try {
    const made = await makePos(dir);
    const { pos } = made; sqlite = made.sqlite;
    const login = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: login.cookie, csrf: login.data.csrf };
    assert.ok(owner.cookie, 'owner signed in');

    let r = await callPos(pos, 'PUT', '/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' }, store: { vat_enabled: true } }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await callPos(pos, 'POST', '/api/products', { name_ar: 'قهوة عربية', name_en: 'Arabic Coffee', price: 1150, stock: 10, tax: 15 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const productId = r.data.product.id;
    let saleId = 0;
    for (let i = 0; i < 3; i++) {
      r = await callPos(pos, 'POST', '/api/sales', {
        items: [{ id: productId, qty: 1 }], payments: [{ method: 'cash', amount: 1150 }], client_ref: `insights-sale-${i}`,
      }, owner);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      saleId = r.data.sale.id;
    }

    // Three refunds by an employee who made no sales in the last 7 days.
    for (let i = 0; i < 3; i++) {
      sqlite.exec(
        'INSERT INTO returns(number,sale_id,ts,total,vat,net,refund_method,employee,branch_id) VALUES(?,?,?,?,?,?,?,?,?)',
        `R-${i + 1}`, saleId, Date.now(), 100, 15, 85, 'cash', 'Mona', 1,
      );
    }

    r = await callPos(pos, 'GET', '/api/insights', undefined, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const refundAlert = (r.data.alerts || []).find((a) => a.type === 'refunds' && a.who === 'Mona');
    assert.ok(refundAlert, 'refund alert exists for an employee with no sales');
    assert.equal(r.data.daily.top[0].name_ar, 'قهوة عربية');

    r = await callPos(pos, 'POST', '/api/assistant', { question: 'ما أكثر المنتجات مبيعاً هذا الشهر؟', lang: 'ar' }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok((r.data.rows || []).some((row) => String(row[0]).includes('قهوة عربية')), JSON.stringify(r.data));
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Smart Center profit uses returned cost once when a product is on several sale lines', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-insights-dup-'));
  let sqlite;
  try {
    const made = await makePos(dir);
    const { pos } = made; sqlite = made.sqlite;
    const login = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: login.cookie, csrf: login.data.csrf };
    let r = await callPos(pos, 'PUT', '/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' }, store: { vat_enabled: true } }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await callPos(pos, 'POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 100, cost: 40, stock: 10 }, owner);
    const pid = r.data.product.id;
    r = await callPos(pos, 'POST', '/api/sales', { items: [{ id: pid, qty: 1 }, { id: pid, qty: 1 }], payments: [{ method: 'cash', amount: 200 }], client_ref: 'dup-insight-1' }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const saleId = r.data.sale.id;
    r = await callPos(pos, 'POST', '/api/returns', { sale_id: saleId, items: [{ product_id: pid, qty: 1 }], refund_method: 'cash' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.return.total, 100);
    r = await callPos(pos, 'GET', '/api/insights', undefined, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    // One of two units returned: net kept 174 - 87 = 87, cost kept 80 - 40 = 40, profit 47.
    assert.equal(r.data.daily.today.profit, 47);
    r = await callPos(pos, 'POST', '/api/assistant', { question: 'today summary', lang: 'en' }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const profitRow = (r.data.rows || []).find((row) => row[0] === 'Estimated profit');
    assert.ok(profitRow, JSON.stringify(r.data));
    assert.equal(profitRow[1], '0.47 SAR');
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Smart Center employee sales lists employees and shows day totals, branches and payment methods', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sns-employee-sales-'));
  let sqlite;
  try {
    const made = await makePos(dir);
    const { pos } = made; sqlite = made.sqlite;
    const login = await callPos(pos, 'POST', '/api/login', { identifier: 'owner@store.local', secret: 'secret123' });
    const owner = { cookie: login.cookie, csrf: login.data.csrf };
    let r = await callPos(pos, 'PUT', '/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' }, store: { vat_enabled: false } }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    r = await callPos(pos, 'POST', '/api/branches', { name: 'Branch Two' }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const branchTwo = r.data.branch.id;
    r = await callPos(pos, 'POST', '/api/employees', { name: 'Ahmed', role: 'cashier', pin: '1234', branch_id: 1 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    r = await callPos(pos, 'POST', '/api/employees', { name: 'Sara', role: 'cashier', pin: '1234', branch_id: branchTwo }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    r = await callPos(pos, 'POST', '/api/products', { name_ar: 'ماء', name_en: 'Water', price: 100, stock: 50 }, owner);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const pid = r.data.product.id;
    r = await callPos(pos, 'POST', '/api/stock/transfer', { product_id: pid, from_branch: 1, to_branch: branchTwo, qty: 20 }, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));

    const ahmedLogin = await callPos(pos, 'POST', '/api/login', { identifier: 'Ahmed', secret: '1234' });
    const ahmed = { cookie: ahmedLogin.cookie, csrf: ahmedLogin.data.csrf };
    const saraLogin = await callPos(pos, 'POST', '/api/login', { identifier: 'Sara', secret: '1234' });
    const sara = { cookie: saraLogin.cookie, csrf: saraLogin.data.csrf };

    // Ahmed: one cash sale yesterday, one split cash + card sale today.
    r = await callPos(pos, 'POST', '/api/sales', { items: [{ id: pid, qty: 1 }], payments: [{ method: 'cash', amount: 100 }], client_ref: 'emp-a1' }, ahmed);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const saleA1 = r.data.sale.id;
    r = await callPos(pos, 'POST', '/api/sales', { items: [{ id: pid, qty: 2 }], payments: [{ method: 'cash', amount: 50 }, { method: 'card', amount: 150 }], client_ref: 'emp-a2' }, ahmed);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const saleA2 = r.data.sale.id;
    // Sara: one mada sale in branch two.
    r = await callPos(pos, 'POST', '/api/sales', { items: [{ id: pid, qty: 1 }], payments: [{ method: 'mada', amount: 100 }], client_ref: 'emp-s1' }, sara);
    assert.equal(r.status, 200, JSON.stringify(r.data));

    const now = Date.now();
    const yesterday = now - 86400000;
    const todayKey = new Date(now + 10800000).toISOString().slice(0, 10);
    sqlite.exec('UPDATE sales SET ts=? WHERE id=?', yesterday, saleA1);
    sqlite.exec('INSERT INTO returns(number,sale_id,ts,total,vat,net,refund_method,employee,branch_id) VALUES(?,?,?,?,?,?,?,?,?)',
      'R-E1', saleA2, yesterday, 50, 0, 50, 'cash', 'Ahmed', 1);

    // Employees list: names, totals and branches.
    r = await callPos(pos, 'GET', '/api/employee-sales', undefined, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const empA = r.data.employees.find((e) => e.name === 'Ahmed');
    const empS = r.data.employees.find((e) => e.name === 'Sara');
    assert.ok(empA && empS, JSON.stringify(r.data.employees));
    assert.equal(empA.sales_count, 2);
    assert.equal(empA.total, 300);
    assert.equal(empA.branch_id, 1);
    assert.equal(empS.total, 100);
    assert.equal(empS.branch_id, branchTwo);
    assert.ok(r.data.branches.some((b) => Number(b.id) === branchTwo && b.name === 'Branch Two'));
    const employeesList = r.data.employees;
    const branchesList = r.data.branches;

    // One employee: totals, payment methods, refunds and days sorted newest first.
    r = await callPos(pos, 'GET', '/api/employee-sales?employee=Ahmed', undefined, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const smy = r.data.summary;
    assert.equal(smy.count, 2);
    assert.equal(smy.total, 300);
    assert.equal(smy.cash, 150);
    assert.equal(smy.card, 150);
    assert.equal(smy.credit, 0);
    assert.equal(smy.refunds, 50);
    assert.equal(smy.refund_count, 1);
    assert.equal(smy.avg_basket, 150);
    assert.equal(r.data.days.length, 2);
    assert.ok(r.data.days[0].day >= r.data.days[1].day, 'days are sorted newest first');
    const todayRow = r.data.days.find((d) => d.day === todayKey);
    assert.ok(todayRow, JSON.stringify(r.data.days));
    assert.equal(todayRow.count, 1);
    assert.equal(todayRow.total, 200);
    assert.equal(todayRow.cash, 50);
    assert.equal(todayRow.card, 150);
    const oldRow = r.data.days.find((d) => d.day !== todayKey);
    assert.equal(oldRow.total, 100);
    assert.equal(oldRow.refunds, 50);
    const ahmedData = r.data;

    // Full day view shows each invoice and its payment methods.
    r = await callPos(pos, 'GET', `/api/employee-sales?employee=Ahmed&day=${todayKey}`, undefined, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.sales.length, 1);
    assert.equal(r.data.sales[0].total, 200);
    const methods = Object.fromEntries(r.data.sales[0].methods.map((m) => [m.method, m.amount]));
    assert.equal(methods.cash, 50);
    assert.equal(methods.card, 150);
    assert.equal(r.data.summary.total, 200);

    // Branch filter: Ahmed has no sales in Branch Two; Sara's mada sale counts as card.
    r = await callPos(pos, 'GET', `/api/employee-sales?employee=Ahmed&branch=${branchTwo}`, undefined, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.summary.count, 0);
    assert.equal(r.data.days.length, 0);
    r = await callPos(pos, 'GET', '/api/employee-sales?employee=Sara', undefined, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.summary.total, 100);
    assert.equal(r.data.summary.card, 100);
    assert.equal(r.data.summary.by_branch[0].branch_id, branchTwo);

    // Date range narrows the day list; empty range keeps all days.
    r = await callPos(pos, 'GET', `/api/employee-sales?employee=Ahmed&from=${todayKey}&to=${todayKey}`, undefined, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.summary.count, 1);
    assert.equal(r.data.summary.total, 200);
    assert.equal(r.data.summary.refunds, 0);
    assert.equal(r.data.days.length, 1);
    assert.equal(r.data.days[0].day, todayKey);
    r = await callPos(pos, 'GET', `/api/employee-sales?employee=Ahmed&to=2000-01-01`, undefined, owner);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.summary.count, 0);
    assert.equal(r.data.days.length, 0);

    // A branch user cannot open employee sales.
    r = await callPos(pos, 'GET', '/api/employee-sales', undefined, sara);
    assert.equal(r.status, 403);
    r = await callPos(pos, 'GET', '/api/employee-sales?employee=Ahmed', undefined, sara);
    assert.equal(r.status, 403);

    // Smart Center Employees tab renders the picker, day table and day invoices.
    const { initSmart } = await import('../public/js/smart.js');
    const state = {
      lang: 'en', settings: {},
      smart: {
        tab: 'team', loading: false, chat: [],
        data: { low_stock: [], expiring: [], alerts: [], daily: {}, weekly: {}, suggestions: [], notifications: [] },
        team: {
          loaded: true, loading: false,
          employees: employeesList,
          branches: branchesList,
          selected: 'Ahmed', branch: '', dataLoading: false, data: ahmedData,
          day: todayKey, dayBranch: 1, dayLoading: false,
          dayData: { employee: 'Ahmed', day: todayKey, branch_id: 1, summary: { total: 200, count: 1, cash: 50, card: 150, transfer: 0, credit: 0, refunds: 0, refund_count: 0 }, sales: [{ ts: now, number: 'SNS-1', branch_name: 'Main', methods: [{ method: 'cash', amount: 50 }, { method: 'card', amount: 150 }], total: 200, payment: 'split' }] },
        },
      },
    };
    const svc = initSmart({ state, esc: (x) => String(x), api: async () => ({}), sar: (x) => String(x), toast() {}, render() {} });
    const html = svc.viewSmart();
    assert.ok(html.includes('data-sm-emp="Ahmed"'), 'employee button rendered');
    assert.ok(html.includes('data-sm-emp="Sara"'), 'second employee button rendered');
    assert.ok(html.includes(todayKey), 'day row rendered');
    assert.ok(html.includes('SNS-1'), 'day invoice rendered');
    assert.ok(html.includes('Card / Mada'), 'payment method name rendered');
    assert.ok(html.includes('id="sm-emp-from"') && html.includes('id="sm-emp-to"'), 'date range inputs rendered');
    assert.ok(html.includes('id="sm-emp-today"'), 'Today shortcut rendered');
  } finally {
    if (sqlite) sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
