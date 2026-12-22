// Section K integration tests: IndexedDB catalogue sync resume, immediate stock
// write-through after sales, and local/server query parity.
import test from 'node:test';
import assert from 'node:assert/strict';
import { installFakeIndexedDB } from './helpers/fake-indexeddb.mjs';
import { bootStore, addProduct, makeSale } from './helpers/flows.mjs';

installFakeIndexedDB();
const catalog = await import('../public/js/catalog.js');

const jsonRes = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const record = (id, over = {}) => ({
  id, name_ar: `منتج ${id}`, name_en: `Product ${id}`, category: 'Cat', barcode: `BC-${id}`, sku: '',
  unit: 'piece', price: 100, cost: 50, wholesale: 0, low_stock: 5, expiry: '', stop_sale: 0, discount: 0, tax: 15,
  active: 1, sort: 0, supplier_id: null, parent_id: null, variant_label: '', description: '', note: '', stock: 10,
  stock_levels: { '1': 10 }, ...over,
});

test('T11: interrupted IndexedDB sync resumes from the saved cursor without duplicates', async () => {
  const slug = 'sync-resume-test';
  await catalog.init({ slug });
  catalog.saveDevice(slug, { id: 'dev-a', token: 'a'.repeat(32), name: 'Test Device' });

  const firstCalls = [];
  const firstFetch = async (url) => {
    firstCalls.push(url);
    if (firstCalls.length === 1) {
      return jsonRes({ version: 2, since: 1, has_more: true, products: [record(1), record(2, { stock: 4, stock_levels: { '1': 4 } })], deleted: [] });
    }
    throw new Error('network down');
  };
  await assert.rejects(() => catalog.sync({ fetchImpl: firstFetch }), /network down/);
  // The first batch was committed together with its cursor before the failure.
  assert.equal(catalog.localCount(), 2);
  assert.equal(catalog.currentVersion(), 2);
  assert.equal(catalog.get(2, 1).stock, 4);

  // Simulate a page reload: reopen from IndexedDB (switch away and back).
  await catalog.init({ slug: 'unrelated-temp-db' });
  await catalog.init({ slug });
  assert.equal(catalog.localCount(), 2, 'committed batch survived the reload');
  assert.equal(catalog.get(1, 1).stock, 10);

  const resumedCalls = [];
  const resumeFetch = async (url) => {
    resumedCalls.push(url);
    return jsonRes({ version: 3, since: 2, has_more: false, products: [record(3, { stock: 8, stock_levels: { '1': 8 } })], deleted: [] });
  };
  const res = await catalog.sync({ fetchImpl: resumeFetch });
  assert.equal(res.changed, 1);
  assert.equal(resumedCalls.length, 1);
  assert.match(resumedCalls[0], /since=1&/, 'second attempt continues from the saved cursor, not from zero');
  assert.equal(catalog.localCount(), 3, 'no duplicate or lost products');
  assert.equal(catalog.currentVersion(), 3);
  assert.equal(catalog.get(3, 1).stock, 8);

  // A batch with a deletion and a later page applies both cleanly.
  const pagingCalls = [];
  const pagingFetch = async (url) => {
    pagingCalls.push(url);
    if (pagingCalls.length === 1) return jsonRes({ version: 5, since: 4, has_more: true, products: [record(4)], deleted: [2] });
    return jsonRes({ version: 5, since: 5, has_more: false, products: [], deleted: [] });
  };
  await catalog.sync({ fetchImpl: pagingFetch });
  const ids = catalog.query({ limit: 80, active: '1', lang: 'en' }, 1).products.map((p) => p.id).sort((a, b) => a - b);
  assert.deepEqual(ids, [1, 3, 4]);
});

test('local catalogue stock updates immediately after a sale and persists to IndexedDB', async () => {
  const slug = 'stock-write-test';
  await catalog.init({ slug });
  catalog.saveDevice(slug, { id: 'dev-b', token: 'b'.repeat(32), name: 'Test Device' });
  await catalog.sync({
    fetchImpl: async () => jsonRes({
      version: 1, since: 1, has_more: false, deleted: [],
      products: [record(1, { id: 10, barcode: 'LIVE-1', stock: 10, stock_levels: { '1': 10 } }), record(2, { id: 11, barcode: 'LIVE-2', stock: 3, stock_levels: { '1': 3 } })],
    }),
  });
  assert.equal(catalog.lookup('LIVE-1').stock, 10);
  catalog.adjustLocalStock(10, -3, 1);
  assert.equal(catalog.get(10, 1).stock, 7);
  assert.equal(catalog.get(10, 1).stock_total, 7);
  assert.equal(catalog.lookup('LIVE-1').stock, 7, 'barcode map points at the updated record');
  const filtered = catalog.query({ limit: 80, active: '1', stock: 'low', lang: 'en' }, 1).products;
  assert.deepEqual(filtered.map((p) => p.id), [11], 'low-stock filter sees the new quantity immediately');
  catalog.adjustLocalStock(10, 4, 1);
  assert.equal(catalog.get(10, 1).stock, 11);

  // Reload from IndexedDB: the write-through was persisted, not only in memory.
  await catalog.init({ slug: 'other-db-again' });
  await catalog.init({ slug });
  assert.equal(catalog.get(10, 1).stock, 11, 'updated stock survives reload while offline');
});

test('T17: local catalogue results match server productList for the POS filters and sorts', async () => {
  const slug = 'parity-test';
  const { world, store, client } = await bootStore({ store: { slug } });
  const seed = [
    { name_en: 'Alpha Milk', name_ar: 'حليب ألفا', category: 'Dairy', unit: 'piece', supplier_id: 2, barcode: '6281001', price: 150, stock: 10, low_stock: 4, expiry: '2027-01-10' },
    { name_en: 'Beta Bread', name_ar: 'خبز بيتا', category: 'Bakery', unit: 'piece', supplier_id: 3, barcode: '6281002', price: 50, stock: 2, low_stock: 5, expiry: '2026-12-30' },
    { name_en: 'Gamma Milk', name_ar: 'حليب غاما', category: 'Dairy', unit: 'box', supplier_id: 2, barcode: '6281003', price: 250, stock: 0, low_stock: 2, expiry: '' },
    { name_en: 'Delta Water', name_ar: 'ماء دلتا', category: 'Drinks', unit: 'box', supplier_id: 4, barcode: '7770001', price: 25, stock: 40, low_stock: 10, expiry: '2027-03-01' },
    { name_en: 'Epsilon Tea', name_ar: 'شاي إبسيلون', category: 'Drinks', unit: 'piece', supplier_id: 3, barcode: '7770002', price: 90, stock: 1, low_stock: 3, expiry: '' },
    { name_en: 'Zeta Dates', name_ar: 'تمر زيتا', category: 'Dairy', unit: 'kg', supplier_id: 2, barcode: '6281004', price: 300, stock: 7, low_stock: 2, expiry: '2027-02-01' },
  ];
  const products = [];
  for (const s of seed) products.push(await addProduct(client, s));
  // Archive one product so active=all inventory sorting is covered too.
  await client.put(`/api/products/${products[5].id}`, { active: false });
  await world.settle();

  const dev = await client.post('/api/devices', { name: 'Parity device' });
  assert.equal(dev.status, 201, JSON.stringify(dev.data));
  await catalog.init({ slug });
  catalog.saveDevice(slug, { id: dev.data.device.id, token: dev.data.token, name: 'Parity device' });
  const syncRes = await catalog.sync({
    fetchImpl: (url, opts) => world.fetch(new Request(`http://localhost${url}`, { headers: opts.headers })),
  });
  assert.equal(syncRes.changed, seed.length);
  assert.equal(catalog.localCount(), seed.length);

  const cases = [
    { active: '1', lang: 'en', sort: 'name' },
    { active: '1', lang: 'ar', sort: 'name' },
    { active: '1', lang: 'en', sort: 'price' },
    { active: '1', lang: 'en', sort: 'stock' },
    { active: '1', lang: 'en', sort: 'expiry' },
    { active: '1', lang: 'en', sort: 'category' },
    { active: '1', lang: 'en', sort: 'default' },
    { active: '1', lang: 'en', sort: 'name', category: 'Dairy' },
    { active: '1', lang: 'en', sort: 'name', supplier: '2' },
    { active: '1', lang: 'en', sort: 'name', unit: 'box' },
    { active: '1', lang: 'en', sort: 'name', stock: 'in' },
    { active: '1', lang: 'en', sort: 'name', stock: 'low' },
    { active: '1', lang: 'en', sort: 'name', stock: 'out' },
    { active: '1', lang: 'en', sort: 'name', q: 'Milk' },
    { active: '1', lang: 'en', sort: 'name', q: 'حليب' },
    { active: '1', lang: 'en', sort: 'name', q: '6281', by: 'barcode' },
    { active: 'all', lang: 'en', sort: 'name' },
    { active: 'all', lang: 'en', sort: 'name', summary: '1' },
  ];
  for (const params of cases) {
    const qs = new URLSearchParams({ branch: '1', limit: '80', offset: '0', ...params }).toString();
    const server = await client.get(`/api/products?${qs}`);
    assert.equal(server.status, 200, qs);
    const local = catalog.query({ limit: '80', offset: '0', ...params }, 1);
    const label = JSON.stringify(params);
    const serverRows = server.data.products;
    const localRows = local.products;
    assert.deepEqual(localRows.map((p) => p.id).sort((a, b) => a - b), serverRows.map((p) => p.id).sort((a, b) => a - b), `same products for ${label}`);
    assert.equal(local.has_more, server.data.has_more, `has_more matches for ${label}`);
    const stockById = new Map(serverRows.map((p) => [p.id, Number(p.stock)]));
    for (const p of localRows) {
      assert.equal(Number(p.stock), stockById.get(p.id), `stock matches for product ${p.id} in ${label}`);
      assert.equal(Number(p.stock_total), Number(serverRows.find((r) => r.id === p.id).stock_total), `total stock matches for ${p.id} in ${label}`);
    }
    if (params.sort && ['name', 'price', 'stock', 'expiry'].includes(params.sort) && params.lang !== 'ar') {
      const expectedOrder = serverRows.map((p) => p.id);
      const localOrder = localRows.map((p) => p.id);
      if (params.sort !== 'stock') assert.deepEqual(localOrder, expectedOrder, `order matches for ${label}`);
      else {
        const stocks = localRows.map((p) => Number(p.stock));
        assert.deepEqual(stocks, stocks.slice().sort((a, b) => b - a), 'stock sort is descending');
      }
    }
    if (params.summary === '1') {
      assert.equal(Number(local.summary.total), Number(server.data.summary.total));
      assert.equal(Number(local.summary.total_stock), Number(server.data.summary.total_stock));
      assert.equal(Number(local.summary.low_count), Number(server.data.summary.low_count));
    }
  }

  // End-to-end: a sale made through the API updates the local catalogue right away
  // (what app.js does with adjustLocalStock) and clears the low-stock filter.
  const betaId = products[1].id;
  const sale = await makeSale(client, [{ id: betaId, qty: 1, _total: 50 }]);
  assert.equal(sale.status, 200);
  catalog.adjustLocalStock(betaId, -1, 1);
  assert.equal(catalog.get(betaId, 1).stock, 1);
  const localLow = catalog.query({ limit: '80', active: '1', stock: 'low', lang: 'en' }, 1).products.map((p) => p.id);
  assert.ok(localLow.includes(betaId), 'still low at 1');
  // Force a catalogue change server-side and verify the client picks it up on next sync.
  await client.put(`/api/products/${betaId}`, { price: 60 });
  await world.settle();
  const refreshed = await catalog.sync({
    fetchImpl: (url, opts) => world.fetch(new Request(`http://localhost${url}`, { headers: opts.headers })),
  });
  assert.ok(refreshed.changed >= 1);
  assert.equal(catalog.get(betaId, 1).price, 60, 'authoritative catalogue copy replaces the optimistic one');
  assert.equal(catalog.get(betaId, 1).stock, 1, 'authoritative stock matches the server');
  assert.equal(store.slug, slug);
});
