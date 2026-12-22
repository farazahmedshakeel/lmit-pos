// Section K integration tests: checkout idempotency, concurrency, stock ledger.
// Runs the real Durable Object code on node:sqlite through the HTTP worker routes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootStore, addProduct, makeSale, rows, scalar, doChanges } from './helpers/flows.mjs';

test('T1: the same client_ref twice returns the first sale and moves stock once', async () => {
  const { store, client } = await bootStore();
  const p = await addProduct(client, { name_en: 'Milk T1', price: 100, stock: 10, barcode: 'T1-BAR' });
  const body = { items: [{ id: p.id, qty: 2 }], payment: 'cash', paid: 200, client_ref: 'T1-ref' };
  const first = await client.post('/api/sales', body);
  assert.equal(first.status, 200);
  assert.equal(first.data.duplicate, undefined);
  assert.equal(first.data.sale.client_ref, 'T1-ref');
  const again = await client.post('/api/sales', body);
  assert.equal(again.status, 200);
  assert.equal(again.data.duplicate, true);
  assert.equal(again.data.sale.id, first.data.sale.id);
  assert.equal(again.data.items.length, 1);
  assert.equal(scalar(store, 'SELECT COUNT(*) FROM sales'), 1);
  assert.equal(scalar(store, 'SELECT COUNT(*) FROM sale_items WHERE product_id=?', p.id), 1);
  assert.equal(scalar(store, "SELECT COUNT(*) FROM stock_moves WHERE product_id=? AND kind='sale'", p.id), 1);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 8);
  assert.equal(scalar(store, 'SELECT qty FROM stock_levels WHERE product_id=? AND branch_id=1', p.id), 8);
  const idx = rows(store, "SELECT name, \"unique\" AS u FROM pragma_index_list('sales') WHERE name='idx_sales_client_ref'");
  assert.equal(idx.length, 1);
  assert.equal(idx[0].u, 1, 'client_ref has a unique index');
});

test('T2: concurrent checkouts with the same client_ref create exactly one sale', async () => {
  const { store, client } = await bootStore();
  const p = await addProduct(client, { name_en: 'Bread T2', price: 100, stock: 10, barcode: 'T2-BAR' });
  const body = { items: [{ id: p.id, qty: 2 }], payment: 'cash', paid: 200, client_ref: 'T2-ref' };
  const [a, b] = await Promise.all([client.post('/api/sales', body), client.post('/api/sales', body)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(a.data.sale.id, b.data.sale.id);
  assert.equal([a.data.duplicate, b.data.duplicate].filter(Boolean).length, 1, 'exactly one response is marked duplicate');
  assert.equal(scalar(store, "SELECT COUNT(*) FROM sales WHERE client_ref='T2-ref'"), 1);
  assert.equal(scalar(store, "SELECT COUNT(*) FROM stock_moves WHERE product_id=? AND kind='sale'", p.id), 1);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 8);
  assert.equal(scalar(store, 'SELECT COUNT(*) FROM audit_log WHERE action=\'sale.create\''), 1);
});

test('T3: two registers selling the last unit cannot oversell', async () => {
  const { store, client } = await bootStore();
  const p = await addProduct(client, { name_en: 'Last One T3', price: 100, stock: 1, barcode: 'T3-BAR' });
  const mk = (ref) => client.post('/api/sales', { items: [{ id: p.id, qty: 1 }], payment: 'cash', paid: 100, client_ref: ref });
  const results = await Promise.all([mk('T3-a'), mk('T3-b')]);
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 400]);
  const failed = results.find((r) => r.status === 400);
  assert.equal(failed.data.error.code, 'out_of_stock');
  assert.equal(scalar(store, "SELECT COUNT(*) FROM sales WHERE client_ref IN ('T3-a','T3-b')"), 1);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 0);
  assert.equal(scalar(store, "SELECT COUNT(*) FROM stock_moves WHERE product_id=? AND kind='sale'", p.id), 1);
  // The rejected reference was never stored, so the same sale can be retried once stock exists.
  const failedRef = results[0].status === 400 ? 'T3-a' : 'T3-b';
  await client.post(`/api/products/${p.id}/stock`, { delta: 1 });
  const retried = await client.post('/api/sales', { items: [{ id: p.id, qty: 1 }], payment: 'cash', paid: 100, client_ref: failedRef });
  assert.equal(retried.status, 200);
  assert.equal(retried.data.duplicate, undefined);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 0);
});

test('T4: return after stock changed restores the branch level and refuses over-return', async () => {
  const { store, client } = await bootStore();
  const p = await addProduct(client, { name_en: 'Tea T4', price: 115, stock: 10, barcode: 'T4-BAR', low_stock: 2 });
  const sale = await makeSale(client, [{ id: p.id, qty: 2, _total: 230 }]);
  assert.equal(sale.status, 200);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 8);
  // Stock moves independently before the refund (e.g. damage).
  const adj = await client.post(`/api/products/${p.id}/stock`, { delta: -7, reason: 'damaged' });
  assert.equal(adj.status, 200);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 1);
  const refund = await client.post('/api/returns', {
    sale_id: sale.data.sale.id, items: [{ product_id: p.id, qty: 1 }], refund_method: 'cash', reason: 'damaged',
  });
  assert.equal(refund.status, 201);
  assert.equal(refund.data.return.total, 115);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 2);
  assert.equal(scalar(store, 'SELECT balance FROM stock_moves WHERE product_id=? ORDER BY id DESC LIMIT 1', p.id), 2);
  // Low-stock index follows: 2 <= low_stock 2.
  assert.equal(scalar(store, 'SELECT stock FROM low_stock_index WHERE product_id=? AND branch_id=1', p.id), 2);
  const tooMany = await client.post('/api/returns', {
    sale_id: sale.data.sale.id, items: [{ product_id: p.id, qty: 2 }], refund_method: 'cash',
  });
  assert.equal(tooMany.status, 400);
  assert.equal(tooMany.data.error.code, 'too_many');
  const lastOne = await client.post('/api/returns', {
    sale_id: sale.data.sale.id, items: [{ product_id: p.id, qty: 1 }], refund_method: 'cash',
  });
  assert.equal(lastOne.status, 201);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 3);
  assert.equal(scalar(store, "SELECT stock FROM low_stock_index WHERE product_id=? AND branch_id=1", p.id), undefined);
});

test('T5: void restores only unreturned quantity and cannot run twice', async () => {
  const { store, client } = await bootStore();
  const p = await addProduct(client, { name_en: 'Juice T5', price: 100, stock: 10, barcode: 'T5-BAR' });
  const sale = await makeSale(client, [{ id: p.id, qty: 2, _total: 200 }]);
  const ret = await client.post('/api/returns', {
    sale_id: sale.data.sale.id, items: [{ product_id: p.id, qty: 1 }], refund_method: 'cash',
  });
  assert.equal(ret.status, 201);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 9);
  const voided = await client.post(`/api/sales/${sale.data.sale.id}/void`);
  assert.equal(voided.status, 200);
  assert.equal(voided.data.sale.status, 'voided');
  // 10 - 2 sold + 1 returned + 1 still held by the customer = 10.
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 10);
  const again = await client.post(`/api/sales/${sale.data.sale.id}/void`);
  assert.equal(again.status, 409);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 10);
});

test('T6: stock adjustment keeps levels, totals, moves and low-stock index consistent', async () => {
  const { store, client } = await bootStore();
  const p = await addProduct(client, { name_en: 'Rice T6', price: 100, stock: 5, low_stock: 3, barcode: 'T6-BAR' });
  assert.equal(scalar(store, 'SELECT COUNT(*) FROM low_stock_index WHERE product_id=?', p.id), 0);
  const step = async (delta) => client.post(`/api/products/${p.id}/stock`, { delta });
  assert.equal((await step(-2)).status, 200);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 3);
  assert.equal(scalar(store, 'SELECT stock FROM low_stock_index WHERE product_id=? AND branch_id=1', p.id), 3);
  assert.equal((await step(-1)).status, 200);
  assert.equal(scalar(store, 'SELECT stock FROM low_stock_index WHERE product_id=? AND branch_id=1', p.id), 2);
  // Re-crossing the low level upwards removes the index row.
  assert.equal((await step(5)).status, 200);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 7);
  assert.equal(scalar(store, 'SELECT COUNT(*) FROM low_stock_index WHERE product_id=?', p.id), 0);
  // Absolute set uses the same path.
  const abs = await client.post(`/api/products/${p.id}/stock`, { delta: 4, absolute: true });
  assert.equal(abs.status, 200);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 4);
  assert.equal(scalar(store, 'SELECT stock FROM low_stock_index WHERE product_id=? AND branch_id=1', p.id), undefined);
  const moves = rows(store, 'SELECT qty, balance, kind FROM stock_moves WHERE product_id=? ORDER BY id', p.id);
  // Opening move 5, then adjustments to 3, 2, 7 and 4.
  assert.deepEqual(moves.map((m) => m.balance), [5, 3, 2, 7, 4]);
  // A zero-change adjustment writes nothing at all (no move, no audit row).
  const before = doChanges(store);
  const zero = await client.post(`/api/products/${p.id}/stock`, { delta: 0 });
  assert.equal(zero.status, 200);
  assert.equal(doChanges(store), before, 'zero delta performs no writes');
  assert.equal(scalar(store, 'SELECT COUNT(*) FROM audit_log WHERE action=\'stock.adjust\''), 4);
});

test('T7: stock transfer moves quantity between branches and keeps the total', async () => {
  const { store, client } = await bootStore();
  const p = await addProduct(client, { name_en: 'Sugar T7', price: 100, stock: 10, low_stock: 4, barcode: 'T7-BAR' });
  const b2 = await client.post('/api/branches', { name: 'Branch 2', phone: '', address: '' });
  assert.equal(b2.status, 201);
  const branchId = b2.data.branch.id;
  const transfer = await client.post('/api/stock/transfer', { from_branch: 1, to_branch: branchId, product_id: p.id, qty: 7, note: 'restock' });
  assert.equal(transfer.status, 200);
  assert.equal(scalar(store, 'SELECT qty FROM stock_levels WHERE product_id=? AND branch_id=1', p.id), 3);
  assert.equal(scalar(store, 'SELECT qty FROM stock_levels WHERE product_id=? AND branch_id=?', p.id, branchId), 7);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 10, 'total stock is unchanged by a transfer');
  // Branch 1 is now low (3 <= 4); branch 2 is not.
  assert.equal(scalar(store, 'SELECT stock FROM low_stock_index WHERE product_id=? AND branch_id=1', p.id), 3);
  assert.equal(scalar(store, 'SELECT COUNT(*) FROM low_stock_index WHERE product_id=? AND branch_id=?', p.id, branchId), 0);
  const moves = rows(store, 'SELECT kind, qty FROM stock_moves WHERE product_id=? ORDER BY id DESC LIMIT 2', p.id).reverse();
  assert.deepEqual(moves.map((m) => [m.kind, m.qty]), [['transfer_out', -7], ['transfer_in', 7]]);
  const tooMuch = await client.post('/api/stock/transfer', { from_branch: 1, to_branch: branchId, product_id: p.id, qty: 4 });
  assert.equal(tooMuch.status, 400);
  assert.equal(scalar(store, 'SELECT qty FROM stock_levels WHERE product_id=? AND branch_id=1', p.id), 3);
});

test('T8: replayed offline sale after reconnect is accepted once', async () => {
  const { store, client } = await bootStore();
  const p = await addProduct(client, { name_en: 'Water T8', price: 50, stock: 20, barcode: 'T8-BAR' });
  const queued = { items: [{ id: p.id, qty: 3 }], payment: 'cash', paid: 150, client_ref: 'offline-T8', note: 'offline 10:00 | T8' };
  // First send happens later, after more sales may have arrived from other registers.
  await makeSale(client, [{ id: p.id, qty: 4, _total: 200 }], { client_ref: 'online-T8' });
  const first = await client.post('/api/sales', queued);
  assert.equal(first.status, 200);
  assert.equal(first.data.duplicate, undefined);
  const replay = await client.post('/api/sales', queued);
  assert.equal(replay.status, 200);
  assert.equal(replay.data.duplicate, true);
  assert.equal(replay.data.sale.id, first.data.sale.id);
  assert.equal(scalar(store, "SELECT COUNT(*) FROM sales WHERE client_ref='offline-T8'"), 1);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 13);
});

test('T9: rejected offline replay stores no reference and can be sent again after restock', async () => {
  const { store, client } = await bootStore();
  const p = await addProduct(client, { name_en: 'Cheese T9', price: 100, stock: 1, barcode: 'T9-BAR' });
  const body = { items: [{ id: p.id, qty: 2 }], payment: 'cash', paid: 200, client_ref: 'offline-T9' };
  const rejected = await client.post('/api/sales', body);
  assert.equal(rejected.status, 400);
  assert.equal(rejected.data.error.code, 'out_of_stock');
  assert.equal(scalar(store, "SELECT COUNT(*) FROM sales WHERE client_ref='offline-T9'"), 0);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 1);
  await client.post(`/api/products/${p.id}/stock`, { delta: 5 });
  const retried = await client.post('/api/sales', body);
  assert.equal(retried.status, 200);
  assert.equal(retried.data.duplicate, undefined);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', p.id), 4);
});
