// Section K integration tests: bulk import (chunked, idempotent, FTS, low stock)
// and the product index review results.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootStore, addProduct, makeSale, rows, scalar, doChanges } from './helpers/flows.mjs';

function importChunks(client, products, chunk = 1500) {
  return (async () => {
    let inserted = 0, updated = 0, unchanged = 0;
    for (let i = 0; i < products.length; i += chunk) {
      const res = await client.post('/api/products/import', { products: products.slice(i, i + chunk) });
      if (res.status !== 200) return { error: res };
      inserted += res.data.inserted; updated += res.data.updated; unchanged += res.data.unchanged;
    }
    return { inserted, updated, unchanged };
  })();
}

const catalogue = (count) => Array.from({ length: count }, (_, i) => ({
  name_ar: `منتج رقم ${i + 1}`,
  name_en: `${['Milk', 'Bread', 'Water', 'Tea', 'Rice', 'Dates'][i % 6]} Pack ${i + 1}`,
  barcode: i % 10 === 0 ? '' : `6281${String(i).padStart(7, '0')}`,
  sku: i % 4 === 0 ? `SKU-${i}` : '',
  category: `Cat ${i % 30}`,
  unit: ['piece', 'kg', 'box'][i % 3],
  price: 100 + (i % 50) * 25,
  cost: 50 + (i % 20) * 10,
  stock: i % 3 === 0 ? 0 : (i % 25),
  low_stock: 5,
  expiry: i % 7 === 0 ? '2027-06-30' : '',
  active: i % 41 === 0 ? 0 : 1,
}));

test('T12: 4,833-row chunked import is idempotent, keeps FTS and low stock exact', async () => {
  const { world, store, client } = await bootStore();
  const COUNT = 4833;
  const products = catalogue(COUNT);
  const first = await importChunks(client, products);
  assert.equal(first.error, undefined, JSON.stringify(first.error?.data));
  assert.deepEqual({ inserted: first.inserted, updated: first.updated, unchanged: first.unchanged }, { inserted: COUNT, updated: 0, unchanged: 0 });
  await world.settle();

  assert.equal(scalar(store, 'SELECT COUNT(*) FROM products'), COUNT);
  const withStock = products.filter((p) => p.stock > 0).length;
  assert.equal(scalar(store, 'SELECT COUNT(*) FROM stock_levels WHERE branch_id=1'), withStock);
  // New bulk-imported products seed their level directly; no per-row opening move.
  assert.equal(scalar(store, "SELECT COUNT(*) FROM stock_moves WHERE kind='import'"), 0);
  // products.stock equals the branch level everywhere.
  assert.equal(scalar(store, `SELECT COUNT(*) FROM products p
    WHERE p.stock <> COALESCE((SELECT qty FROM stock_levels sl WHERE sl.product_id=p.id AND sl.branch_id=1), 0)`), 0);

  // Full-text search still works after the deferred rebuild.
  const search = await client.get('/api/products?q=Pack+4000&active=1&limit=20');
  assert.equal(search.status, 200);
  assert.ok(search.data.products.some((p) => p.name_en.includes('Pack 4000')), 'FTS finds the imported product');
  const barcodeSearch = await client.get('/api/products?q=62810004001&active=1&limit=20');
  assert.ok(barcodeSearch.data.products.length >= 1, 'FTS finds by barcode prefix');

  // Low-stock index matches the direct calculation from products + stock_levels.
  const expectedLow = scalar(store, `SELECT COUNT(*) FROM products p
    LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=1
    WHERE p.active=1 AND COALESCE(sl.qty,p.stock) <= p.low_stock`);
  assert.ok(expectedLow > 0);
  assert.equal(scalar(store, 'SELECT COUNT(*) FROM low_stock_index WHERE branch_id=1'), expectedLow);
  // FTS triggers are all back in place.
  assert.equal(scalar(store, "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name LIKE 'products_fts_%'"), 3);

  // Second identical import: only the audit row is written; no product, stock,
  // low-stock or FTS write statements run.
  const changesBefore = doChanges(store);
  const movesBefore = scalar(store, 'SELECT COUNT(*) FROM stock_moves');
  const logStart = store.state.sqlExec.stats.log.length;
  const second = await importChunks(client, products);
  await world.settle();
  assert.deepEqual({ inserted: second.inserted, updated: second.updated, unchanged: second.unchanged }, { inserted: 0, updated: 0, unchanged: COUNT });
  const chunks = Math.ceil(COUNT / 1500);
  assert.equal(doChanges(store) - changesBefore, chunks, 'each chunk writes only its audit row on an unchanged import');
  assert.equal(scalar(store, 'SELECT COUNT(*) FROM stock_moves'), movesBefore);
  const writes = store.state.sqlExec.stats.log.slice(logStart)
    .map((l) => l.sql).filter((sql) => /^(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql));
  const nonAudit = writes.filter((sql) => !/^INSERT INTO audit_log/i.test(sql) && !/^DELETE FROM settings WHERE key LIKE 'pcache:/i.test(sql));
  assert.deepEqual(nonAudit, [], 'unchanged import performs no product/stock/FTS writes');
  assert.equal(scalar(store, "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name LIKE 'products_fts_%'"), 3, 'triggers recreated');
  const searchAfter = await client.get('/api/products?q=Pack+4000&active=1&limit=20');
  assert.ok(searchAfter.data.products.some((p) => p.name_en.includes('Pack 4000')), 'FTS still works after the unchanged import');
});

test('T13: import writes only the rows and stock moves that actually changed', async () => {
  const { world, store, client } = await bootStore();
  const base = [
    { name_en: 'Alpha', barcode: 'A-1', price: 100, cost: 50, stock: 10 },
    { name_en: 'Beta', barcode: 'B-1', price: 200, cost: 100, stock: 5 },
    { name_en: 'Gamma', barcode: 'G-1', price: 300, cost: 150, stock: 0 },
  ];
  const first = await importChunks(client, base);
  assert.deepEqual({ inserted: first.inserted, updated: first.updated, unchanged: first.unchanged }, { inserted: 3, updated: 0, unchanged: 0 });
  await world.settle();
  const idOf = (barcode) => scalar(store, 'SELECT id FROM products WHERE barcode=?', barcode);

  const logStart = store.state.sqlExec.stats.log.length;
  const second = await importChunks(client, [
    { ...base[0], price: 120 }, // price only
    { ...base[1], stock: 8 }, // stock only (+3)
    { ...base[2] }, // identical
  ]);
  assert.deepEqual({ inserted: second.inserted, updated: second.updated, unchanged: second.unchanged }, { inserted: 0, updated: 2, unchanged: 1 });
  const w = store.state.sqlExec.stats.log.slice(logStart).filter((l) => /^(INSERT|UPDATE)\b/i.test(l.sql));
  assert.equal(w.filter((l) => /UPDATE products/.test(l.sql)).length, 2, 'only the two changed products are updated');
  assert.equal(w.filter((l) => /INSERT INTO stock_levels/.test(l.sql)).length, 1, 'only Beta stock level written');
  assert.equal(w.filter((l) => /INSERT INTO stock_moves/.test(l.sql)).length, 1, 'only Beta stock move written');
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', idOf('A-1')), 10);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', idOf('B-1')), 8);
  assert.equal(scalar(store, 'SELECT stock FROM products WHERE id=?', idOf('G-1')), 0);
  // Opening stock from the first import is in stock_levels only. The second
  // import changed B-1 from 5 to 8, so that real adjustment writes one move.
  assert.deepEqual(rows(store, 'SELECT qty FROM stock_moves WHERE product_id=? ORDER BY id', idOf('B-1')).map((r) => r.qty), [3]);
  assert.equal(scalar(store, 'SELECT COUNT(*) FROM stock_moves'), 1);
  assert.equal(scalar(store, 'SELECT price FROM products WHERE id=?', idOf('A-1')), 120);

  // Third import adds one new product; catalogue membership count is refreshed.
  const third = await importChunks(client, [{ ...base[2] }, { name_en: 'Delta', barcode: 'D-1', price: 400, stock: 2 }]);
  await world.settle();
  assert.deepEqual({ inserted: third.inserted, updated: third.updated, unchanged: third.unchanged }, { inserted: 1, updated: 0, unchanged: 1 });
  const state = world.d1Db.prepare('SELECT product_count FROM catalog_state WHERE tenant_slug=?').get(store.slug);
  assert.equal(state.product_count, 4);
});

test('import validation: request cap, rollback on bad row, and FTS triggers survive failure', async () => {
  const { world, store, client } = await bootStore();
  const tooMany = await client.post('/api/products/import', {
    products: Array.from({ length: 2001 }, (_, i) => ({ name_en: `Bulk ${i}`, price: 10 })),
  });
  assert.equal(tooMany.status, 400);
  assert.match(tooMany.data.error.message, /2000/);

  const before = scalar(store, 'SELECT COUNT(*) FROM products');
  const failed = await client.post('/api/products/import', {
    products: [
      { name_en: 'Should Roll Back', barcode: 'RB-1', price: 100, stock: 4 },
      { name_en: 'Invalid Row', barcode: 'RB-2', price: -5 },
    ],
  });
  assert.equal(failed.status, 400);
  assert.equal(scalar(store, 'SELECT COUNT(*) FROM products'), before, 'failed import rolled back');
  assert.equal(scalar(store, "SELECT COUNT(*) FROM products WHERE barcode='RB-1'"), 0);
  assert.equal(scalar(store, "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name LIKE 'products_fts_%'"), 3, 'rollback restored the FTS triggers');
  // A normal product create still updates FTS after the failed batch.
  await addProduct(client, { name_en: 'After Failure', barcode: 'AF-1', price: 50, stock: 1 });
  const search = await client.get('/api/products?q=After+Failure&active=1&limit=10');
  assert.ok(search.data.products.some((p) => p.name_en === 'After Failure'), 'FTS trigger works after rollback');
  await world.settle();
});

test('index review: kept indexes exist, write-amplifying indexes are gone', async () => {
  const { store, client } = await bootStore();
  const indexes = rows(store, "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%' ORDER BY name").map((r) => r.name);
  for (const kept of ['idx_products_barcode', 'idx_products_sku',
    'idx_sale_items_sale', 'idx_stock_moves_product', 'idx_payments_sale']) {
    assert.ok(indexes.includes(kept), `${kept} exists`);
  }
  for (const dropped of ['idx_products_active_cat', 'idx_products_active_name_en', 'idx_products_active_name_ar',
    'idx_products_active_expiry', 'idx_stock_moves_branch_ts', 'idx_low_stock_branch_stock',
    'idx_products_active_cat_name_en', 'idx_products_active_cat_name_ar', 'idx_products_active_price',
    'idx_products_active_supplier', 'idx_products_active_unit', 'idx_stock_levels_branch', 'idx_sale_items_product',
    'idx_return_items_product', 'idx_purchase_items_product', 'idx_customers_customer', 'idx_suppliers_supplier']) {
    assert.ok(!indexes.includes(dropped), `${dropped} was dropped`);
  }
  const tableSql = (name) => store.state.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(name)?.sql || '';
  assert.doesNotMatch(tableSql('products'), /AUTOINCREMENT/i);
  assert.match(tableSql('stock_levels'), /WITHOUT ROWID/i);
  assert.match(tableSql('low_stock_index'), /WITHOUT ROWID/i);
  assert.doesNotMatch(tableSql('stock_moves'), /AUTOINCREMENT/i);
  // FTS query plan uses the virtual table, not a scan of products.
  const plan = rows(store, "EXPLAIN QUERY PLAN SELECT rowid FROM products_fts WHERE products_fts MATCH 'milk'").map((r) => r.detail).join(' | ');
  assert.match(plan, /products_fts/);
  // A sale writes no stock_levels branch-index entry and no sale_items product index.
  const planSale = rows(store, 'EXPLAIN QUERY PLAN SELECT * FROM sale_items WHERE sale_id=?', 1).map((r) => r.detail).join(' | ');
  assert.match(planSale, /idx_sale_items_sale/);
  // The server browse list scans products (the browser uses its local catalogue);
  // no per-product name index write is paid on import.
  const planList = rows(store, "EXPLAIN QUERY PLAN SELECT id FROM products WHERE active=1 ORDER BY name_ar LIMIT 80").map((r) => r.detail).join(' | ');
  assert.ok(!planList.includes('idx_products_active_name_ar'), 'server list does not depend on a dropped index');
});

test('T14: product price update writes only the product row and audit; zero-change stock edit writes nothing', async () => {
  const { world, store, client } = await bootStore();
  const p = await addProduct(client, { name_en: 'Price T14', price: 100, stock: 5, low_stock: 2, barcode: 'T14-BAR' });
  await world.settle();
  // Price-only edit: product UPDATE + audit INSERT (no stock move, no low-index write, no FTS write).
  const logStart = store.state.sqlExec.stats.log.length;
  const changesBefore = doChanges(store);
  const up = await client.put(`/api/products/${p.id}`, { price: 120 });
  assert.equal(up.status, 200);
  await world.settle();
  assert.equal(doChanges(store) - changesBefore, 2, 'product update + audit row only');
  const writes = store.state.sqlExec.stats.log.slice(logStart).filter((l) => /^(INSERT|UPDATE|DELETE)\b/i.test(l.sql));
  assert.equal(writes.filter((l) => /UPDATE products/.test(l.sql)).length, 1);
  assert.equal(writes.filter((l) => /INSERT INTO audit_log/.test(l.sql)).length, 1);
  assert.equal(writes.filter((l) => /low_stock_index|stock_moves|stock_levels|products_fts/.test(l.sql)).length, 0);
  assert.equal(scalar(store, 'SELECT price FROM products WHERE id=?', p.id), 120);

  // Changing low_stock refreshes only the index, using the current branch level.
  const low = await client.put(`/api/products/${p.id}`, { low_stock: 6 });
  assert.equal(low.status, 200);
  assert.equal(scalar(store, 'SELECT stock FROM low_stock_index WHERE branch_id=1 AND product_id=?', p.id), 5);
  assert.equal(scalar(store, 'SELECT low_stock FROM low_stock_index WHERE branch_id=1 AND product_id=?', p.id), 6);

  // Setting the same stock value through the edit form does not write a stock move.
  const moves = scalar(store, 'SELECT COUNT(*) FROM stock_moves WHERE product_id=?', p.id);
  const same = await client.put(`/api/products/${p.id}`, { stock: 5 });
  assert.equal(same.status, 200);
  assert.equal(scalar(store, 'SELECT COUNT(*) FROM stock_moves WHERE product_id=?', p.id), moves, 'no stock move for an unchanged quantity');

  // Archiving an item removes it from the low-stock index immediately.
  const archived = await client.del(`/api/products/${p.id}`);
  assert.equal(archived.status, 200);
  assert.equal(archived.data.archived, true);
  assert.equal(scalar(store, 'SELECT active FROM products WHERE id=?', p.id), 0);
  assert.equal(scalar(store, 'SELECT COUNT(*) FROM low_stock_index WHERE product_id=?', p.id), 0);

  // A sale against an archived product is refused.
  const badSale = await makeSale(client, [{ id: p.id, qty: 1, _total: 120 }]);
  assert.equal(badSale.status, 400);
});
