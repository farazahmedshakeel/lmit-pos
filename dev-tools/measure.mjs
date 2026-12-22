// Measures real Durable Object SQLite cursor counters (rowsRead / rowsWritten)
// for representative operations on a running local `wrangler dev` instance.
//
// Usage:
//   node dev-tools/measure.mjs            (server URL from MEASURE_URL, default http://127.0.0.1:8799)
//   MEASURE_OUT=/tmp/measure-after.json MEASURE_URL=http://127.0.0.1:8792 node dev-tools/measure.mjs
//
// The script uses a fresh store slug (default "measure") on a fresh local state
// directory, sets up a store, seeds products, and reads /api/diagnostics
// (owner only, cursor counters kept in memory) before and after each operation.
import { writeFileSync } from 'node:fs';

const BASE = process.env.MEASURE_URL || 'http://127.0.0.1:8799';
const OUT = process.env.MEASURE_OUT || '/tmp/measure.json';
const SLUG = process.env.MEASURE_SLUG || `measure${Date.now().toString(36)}`;
const ROWS = Number(process.env.MEASURE_ROWS || 3000);
const ADMIN = { username: 'admin', password: 'AdminPass123' };
const STORE_PASSWORD = 'MeasurePass123';
const OWNER_EMAIL = 'owner@example.com';

const state = { adminCookie: '', adminCsrf: '', cookie: '', csrf: '' };

function cookieFrom(res, name) {
  const raw = res.headers.get('set-cookie') || '';
  const m = new RegExp(`${name}=([^;]+)`).exec(raw);
  return m ? `${name}=${m[1]}` : '';
}

async function req(method, path, { body, headers = {}, auth = 'store' } = {}) {
  const h = new Headers(headers);
  if (body !== undefined) h.set('content-type', 'application/json');
  if (auth === 'store' && state.cookie) { h.set('cookie', state.cookie); if (state.csrf) h.set('x-csrf-token', state.csrf); }
  if (auth === 'admin' && state.adminCookie) { h.set('cookie', state.adminCookie); if (state.adminCsrf) h.set('x-csrf-token', state.adminCsrf); }
  h.set('cf-connecting-ip', '127.0.0.1');
  const res = await fetch(BASE + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, res };
}

async function setup() {
  const api = `/api/s/${SLUG}`;
  const setupRes = await req('POST', '/api/admin/setup', { body: ADMIN, auth: 'none' });
  if (setupRes.status !== 200 && setupRes.status !== 409) throw new Error(`admin setup: ${setupRes.status} ${JSON.stringify(setupRes.data)}`);
  const login = await req('POST', '/api/admin/login', { body: ADMIN, auth: 'none' });
  if (login.status !== 200) throw new Error(`admin login: ${login.status} ${JSON.stringify(login.data)}`);
  state.adminCookie = cookieFrom(login.res, 'sns_admin'); state.adminCsrf = login.data.csrf;
  const tenant = await req('POST', '/api/admin/tenants', {
    auth: 'admin',
    body: { name: 'Measure Store', slug: SLUG, owner: 'Owner', email: OWNER_EMAIL, plan: 'Standard', subscription_ends_at: '2099-12-31', password: STORE_PASSWORD },
  });
  if (tenant.status !== 201) throw new Error(`tenant create: ${tenant.status} ${JSON.stringify(tenant.data)}`);
  const store = await req('POST', `${api}/login`, { body: { identifier: OWNER_EMAIL, password: STORE_PASSWORD }, auth: 'none' });
  if (store.status !== 200) throw new Error(`store login: ${store.status} ${JSON.stringify(store.data)}`);
  state.cookie = cookieFrom(store.res, 'pos_sid'); state.csrf = store.data.csrf;
  const settings = await req('PUT', `${api}/settings`, { body: { seller: { name: 'Measure Market', vat: '300000000000003' } } });
  if (settings.status !== 200) throw new Error(`settings: ${settings.status} ${JSON.stringify(settings.data)}`);
}

async function readDiag() {
  const res = await req('GET', `/api/s/${SLUG}/diagnostics`);
  if (res.status !== 200) throw new Error(`diagnostics: ${res.status} ${JSON.stringify(res.data)}`);
  return res.data;
}

async function measure(name, run, { expect = 200 } = {}) {
  const before = await readDiag();
  const t0 = Date.now();
  const res = await run();
  const elapsed = Date.now() - t0;
  const after = await readDiag();
  if (Array.isArray(expect) ? !expect.includes(res.status) : (expect !== undefined && res.status !== expect)) {
    throw new Error(`${name} failed: ${res.status} ${JSON.stringify(res.data)}`);
  }
  const beforeMap = new Map((before.operations || []).map((o) => [o.operation, o]));
  const changes = [];
  for (const o of after.operations || []) {
    if (o.operation === 'GET /api/diagnostics') continue;
    const b = beforeMap.get(o.operation) || { requests: 0, queries: 0, rows_read: 0, rows_written: 0 };
    const d = {
      operation: o.operation,
      requests: o.requests - b.requests,
      queries: o.queries - b.queries,
      rows_read: o.rows_read - b.rows_read,
      rows_written: o.rows_written - b.rows_written,
    };
    if (d.requests || d.queries || d.rows_read || d.rows_written) changes.push(d);
  }
  return { name, elapsed_ms: elapsed, operations: changes };
}

async function main() {
  await setup();
  const api = `/api/s/${SLUG}`;
  const product = (i, extra = {}) => ({
    name_ar: `منتج قياس ${i}`, name_en: `Measure Product ${i}`, barcode: `MEAS${i}`, sku: `MSKU-${i}`,
    category: 'Measure', unit: 'piece', price: 100 + i, cost: 50 + i, stock: 50, low_stock: 5, ...extra,
  });
  const ids = [];
  for (let i = 1; i <= 3; i++) {
    const res = await req('POST', `${api}/products`, { body: product(i, { price: 100 * i + 15 }) });
    if (res.status !== 201) throw new Error(`seed product: ${res.status} ${JSON.stringify(res.data)}`);
    ids.push(res.data.product.id);
  }

  const results = [];
  results.push(await measure('server product list (80 rows fallback)', () => req('GET', `${api}/products?limit=80&offset=0&active=1&lang=en&sort=name`)));

  // Large catalogue import (chunked by 1,500 rows, same as the client).
  const bulk = Array.from({ length: ROWS }, (_, i) => ({
    name_ar: `صنف جملة ${i + 1}`, name_en: `Bulk Item ${i + 1}`, barcode: `6290${String(i).padStart(7, '0')}`,
    sku: i % 5 === 0 ? `BSKU-${i}` : '', category: `Cat ${i % 25}`, unit: ['piece', 'kg', 'box'][i % 3],
    price: 100 + (i % 40) * 10, cost: 40 + (i % 20) * 5, stock: i % 15, low_stock: 3,
    expiry: i % 9 === 0 ? '2027-06-30' : '', active: 1,
  }));
  const importResult = await measure(`large import (${ROWS} rows, 1,500-row chunks)`, async () => {
    let last = null;
    for (let i = 0; i < bulk.length; i += 1500) {
      last = await req('POST', `${api}/products/import`, { body: { products: bulk.slice(i, i + 1500) } });
      if (last.status !== 200) return last;
    }
    return last;
  });
  results.push(importResult);

  const saleBody = {
    items: [{ id: ids[0], qty: 1 }, { id: ids[1], qty: 2 }, { id: ids[2], qty: 1 }],
    payment: 'cash', paid: (100 * 1 + 15) + (100 * 2 + 15) * 2 + (100 * 3 + 15), client_ref: `measure-sale-${SLUG}`,
  };
  const saleResult = await measure('3-line sale', () => req('POST', `${api}/sales`, { body: saleBody }));
  results.push(saleResult);
  const saleId = (await req('GET', `${api}/sales?limit=1`)).data.sales[0].id;

  results.push(await measure('refund (1 line, cash)', () => req('POST', `${api}/returns`, {
    body: { sale_id: saleId, items: [{ product_id: ids[1], qty: 1 }], refund_method: 'cash', reason: 'measure' },
  }), { expect: 201 }));

  results.push(await measure('stock adjustment (-1)', () => req('POST', `${api}/products/${ids[0]}/stock`, { body: { delta: -1 } })));

  results.push(await measure('product update (price)', () => req('PUT', `${api}/products/${ids[1]}`, { body: { price: 260 } })));

  results.push(await measure('product create', () => req('POST', `${api}/products`, { body: product(99, { barcode: 'MEAS99' }) }), { expect: 201 }));

  results.push(await measure('barcode lookup', () => req('GET', `${api}/products/lookup?q=MEAS1`)));

  const branch = await req('POST', `${api}/branches`, { body: { name: 'Measure Branch 2', phone: '', address: '' } });
  if (branch.status !== 201) throw new Error(`branch: ${branch.status}`);
  results.push(await measure('stock transfer (2 units to branch 2)', () => req('POST', `${api}/stock/transfer`, {
    body: { from_branch: 1, to_branch: branch.data.branch.id, product_id: ids[0], qty: 2, note: 'measure' },
  })));

  // Refund/void of a second sale for completeness of the write budget picture.
  const sale2 = await req('POST', `${api}/sales`, { body: { ...saleBody, paid: 5000, client_ref: `measure-sale2-${SLUG}` } });
  if (sale2.status !== 200) throw new Error(`second sale: ${sale2.status} ${JSON.stringify(sale2.data)}`);
  results.push(await measure('void (3 lines)', () => req('POST', `${api}/sales/${sale2.data.sale.id}/void`)));

  const diag = await readDiag();
  const out = { base: BASE, slug: SLUG, rows_imported: ROWS, at: new Date().toISOString(), results, totals: diag.totals };
  writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(`\nMeasured ${results.length} operations against ${BASE} (store ${SLUG}). Saved to ${OUT}\n`);
  for (const r of results) {
    const ops = r.operations.length ? r.operations : [{ operation: '(none)', requests: 0, queries: 0, rows_read: 0, rows_written: 0 }];
    for (const o of ops) {
      console.log(`${r.name.padEnd(40)} ${o.operation.padEnd(34)} req=${o.requests} q=${o.queries} rowsRead=${o.rows_read} rowsWritten=${o.rows_written} (${r.elapsed_ms} ms)`);
    }
  }
  console.log(`\nTotals since DO start: ${JSON.stringify(diag.totals)}`);
}

main().catch((error) => { console.error(error.stack || error.message || error); process.exit(1); });
