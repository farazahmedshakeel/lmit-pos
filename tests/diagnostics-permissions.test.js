// Section K integration tests: measured diagnostics (read-only, owner only),
// employee permission boundaries and the grouped register summary query.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootStore, addProduct, makeSale, scalar, doChanges } from './helpers/flows.mjs';
import { call, cookieValue, storeClient } from './helpers/harness.mjs';

test('diagnostics reports measured cursor counters, never writes, and leaks no data', async () => {
  const { world, store, client } = await bootStore();
  const p = await addProduct(client, { name_en: 'Diagnostic Product', price: 100, stock: 5, barcode: 'DG-1' });
  await makeSale(client, [{ id: p.id, qty: 2, _total: 200 }]);
  await world.settle();

  const first = await client.get('/api/diagnostics');
  assert.equal(first.status, 200);
  assert.equal(first.data.source, 'sqlite_cursor_counters');
  assert.ok(first.data.since > 0);
  assert.ok(first.data.totals.queries > 0);
  assert.ok(first.data.totals.rows_read > 0);
  assert.ok(first.data.totals.rows_written > 0);
  const saleOp = first.data.operations.find((o) => o.operation === 'POST /api/sales');
  assert.ok(saleOp, 'sale operation is listed');
  assert.ok(saleOp.rows_read > 0);
  assert.ok(saleOp.rows_written > 0);
  assert.ok(saleOp.max_rows_read > 0);
  assert.ok(saleOp.avg_rows_written > 0);
  assert.equal(saleOp.estimated_rows, undefined, 'old estimated field is gone');
  assert.ok(saleOp.largest_query.length > 0, 'largest query fingerprint is shown');
  assert.ok(Array.isArray(first.data.operations));
  assert.ok('cache' in first.data);
  const bodyText = JSON.stringify(first.data);
  assert.ok(!bodyText.includes('Diagnostic Product'), 'product names are not exposed');
  assert.ok(!bodyText.includes('DG-1'), 'decision data / barcodes are not exposed');

  // Two more diagnostics calls must not write to the Durable Object, D1 or the audit log.
  const before = {
    changes: doChanges(store),
    d1Queries: world.d1.stats.queries,
    d1Writes: world.d1.stats.rows_written,
    audit: scalar(store, 'SELECT COUNT(*) FROM audit_log'),
    sessions: scalar(store, 'SELECT COUNT(*) FROM sessions'),
  };
  const second = await client.get('/api/diagnostics');
  const third = await client.get('/api/diagnostics');
  assert.equal(second.status, 200);
  assert.equal(third.status, 200);
  assert.equal(doChanges(store), before.changes, 'no DO rows written by diagnostics');
  assert.equal(world.d1.stats.queries, before.d1Queries, 'no D1 queries made by diagnostics');
  assert.equal(world.d1.stats.rows_written, before.d1Writes, 'no D1 writes made by diagnostics');
  assert.equal(scalar(store, 'SELECT COUNT(*) FROM audit_log'), before.audit, 'diagnostics is not audited');
  assert.equal(scalar(store, 'SELECT COUNT(*) FROM sessions'), before.sessions, 'session row is not touched');
  assert.ok(third.data.totals.requests > first.data.totals.requests, 'in-memory totals grow with requests');
  assert.ok(third.data.totals.rows_read >= first.data.totals.rows_read);
});

test('T16: cashier permissions stay enforced across sales, stock, products, returns, settings and diagnostics', async () => {
  const { world, store, client } = await bootStore();
  const p = await addProduct(client, { name_en: 'Permission Product', price: 100, stock: 10, barcode: 'PM-1' });
  const emp = await client.post('/api/employees', { name: 'Cashier One', role: 'cashier', pin: '1234' });
  assert.equal(emp.status, 201, JSON.stringify(emp.data));
  const login = await call(world, 'POST', `/api/s/${store.slug}/login`, { body: { identifier: 'Cashier One', secret: '1234' } });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  assert.equal(login.data.employee.role, 'cashier');
  const cashier = storeClient(world, { slug: store.slug, cookie: cookieValue(login.res, 'pos_sid'), csrf: login.data.csrf });

  // Allowed: selling at the list price and reading products.
  assert.equal((await cashier.get('/api/products?limit=5')).status, 200);
  const sale = await cashier.post('/api/sales', { items: [{ id: p.id, qty: 1 }], payment: 'cash', paid: 100 });
  assert.equal(sale.status, 200, JSON.stringify(sale.data));

  // Refused: discount, price override, catalogue writes, stock, void, returns, settings, diagnostics, audit.
  const discounted = await cashier.post('/api/sales', { items: [{ id: p.id, qty: 1 }], payment: 'cash', paid: 90, discount: 10 });
  assert.equal(discounted.status, 403);
  assert.equal(discounted.data.error.code, 'permission');
  const override = await cashier.post('/api/sales', { items: [{ id: p.id, qty: 1, price: 50 }], payment: 'cash', paid: 50 });
  assert.equal(override.status, 403);
  assert.equal((await cashier.post('/api/products', { name_en: 'Intruder', price: 10 })).status, 403);
  assert.equal((await cashier.put(`/api/products/${p.id}`, { price: 1 })).status, 403);
  assert.equal((await cashier.del(`/api/products/${p.id}`)).status, 403);
  assert.equal((await cashier.post(`/api/products/${p.id}/stock`, { delta: 5 })).status, 403);
  assert.equal((await cashier.post('/api/products/import', { products: [{ name_en: 'Bulk Intruder', price: 1 }] })).status, 403);
  assert.equal((await cashier.post(`/api/sales/${sale.data.sale.id}/void`)).status, 403);
  assert.equal((await cashier.post('/api/returns', { sale_id: sale.data.sale.id, items: [{ product_id: p.id, qty: 1 }] })).status, 403);
  assert.equal((await cashier.put('/api/settings', { seller: { name: 'Hacked' } })).status, 403);
  assert.equal((await cashier.get('/api/diagnostics')).status, 403);
  assert.equal((await cashier.get('/api/audit')).status, 403);
  assert.equal((await cashier.get('/api/employees')).status, 403);
  assert.equal((await cashier.put(`/api/employees/${emp.data.employee.id}`, { role: 'owner' })).status, 403);
  // Any signed-in register may create its own device token (it only grants
  // catalogue sync, the same products a cashier can already read). Listing,
  // renaming and revoking devices requires settings.manage.
  const ownDevice = await cashier.post('/api/devices', { name: 'Register 2' });
  assert.equal(ownDevice.status, 201);
  assert.equal((await cashier.get('/api/devices')).status, 403);
  assert.equal((await cashier.put(`/api/devices/${ownDevice.data.device.id}`, { name: 'Renamed' })).status, 403);
  assert.equal((await cashier.del(`/api/devices/${ownDevice.data.device.id}`)).status, 403);

  // Owner still has full access.
  assert.equal((await client.get('/api/diagnostics')).status, 200);
  assert.equal((await client.post(`/api/products/${p.id}/stock`, { delta: 5 })).status, 200);
  assert.equal((await client.get('/api/audit')).status, 200);

  // Nothing the cashier was denied changed stock, price or the audit trail entries of those routes.
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 14);
  assert.equal(scalar(store, 'SELECT price FROM products WHERE id=?', p.id), 100);
  assert.equal(scalar(store, 'SELECT COUNT(*) FROM products'), 1);
  assert.equal(scalar(store, "SELECT COUNT(*) FROM audit_log WHERE action IN ('sale.void','sale.return','product.update','product.create')"), 1);
});

test('register summary groups payments in one query and totals match per sale', async () => {
  const { world, store, client } = await bootStore();
  const a = await addProduct(client, { name_en: 'Sum A', price: 100, stock: 20, barcode: 'SUM-A' });
  const b = await addProduct(client, { name_en: 'Sum B', price: 100, stock: 20, barcode: 'SUM-B' });
  const open = await client.post('/api/cash/open', { register: 'main', opening: 500 });
  assert.equal(open.status, 201);
  const sessionId = open.data.session.id;
  await client.post('/api/sales', { items: [{ id: a.id, qty: 1 }, { id: b.id, qty: 1 }], payment: 'cash', paid: 200, client_ref: 'SUM-1' });
  await client.post('/api/sales', { items: [{ id: a.id, qty: 1 }], payments: [{ method: 'cash', amount: 40 }, { method: 'card', amount: 60 }], client_ref: 'SUM-2' });
  await client.post('/api/sales', { items: [{ id: b.id, qty: 1 }], payment: 'card', paid: 100, client_ref: 'SUM-3' });

  const logStart = store.state.sqlExec.stats.log.length;
  const report = await client.get(`/api/cash/${sessionId}`);
  assert.equal(report.status, 200);
  const s = report.data.session;
  assert.equal(s.salesCount, 3);
  assert.equal(s.total, 400);
  assert.equal(s.cashSales, 240, '200 cash + 40 split cash');
  assert.equal(s.cardSales, 160, '60 split card + 100 card');
  assert.deepEqual(s.byMethod, { cash: 240, card: 160 });
  assert.equal(s.expectedCash, 500 + 240);
  const paymentQueries = store.state.sqlExec.stats.log.slice(logStart).filter((l) => /FROM payments/.test(l.sql));
  assert.equal(paymentQueries.length, 1, 'payments are grouped in one query, not per sale');
  assert.match(paymentQueries[0].sql, /sale_id IN \(/);
});
