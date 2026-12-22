// Shared flows for the integration tests: create a store, add products, sell.
import { createWorld, createStore, storeClient } from './harness.mjs';

export async function bootStore(opts = {}) {
  const world = createWorld(opts.world || {});
  const store = await createStore(world, opts.store || {});
  const client = storeClient(world, store);
  const settings = await client.put('/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' } });
  if (settings.status !== 200) throw new Error(`settings failed: ${settings.status} ${JSON.stringify(settings.data)}`);
  return { world, store, client };
}

export async function addProduct(client, data = {}) {
  const res = await client.post('/api/products', {
    name_ar: data.name_ar || data.name_en || 'منتج',
    name_en: data.name_en || data.name_ar || 'Product',
    price: 100,
    ...data,
  });
  if (res.status !== 201) throw new Error(`product create failed: ${res.status} ${JSON.stringify(res.data)}`);
  return res.data.product;
}

export function saleBody(items, { paid, ...rest } = {}) {
  const total = items.reduce((sum, it) => sum + Number(it._total ?? it.total ?? 0), 0);
  const body = {
    items: items.map(({ _total, total, ...line }) => line),
    payment: 'cash',
    paid: paid ?? (total || undefined),
    ...rest,
  };
  if (body.paid === undefined || body.paid === null) delete body.paid;
  return body;
}

export async function makeSale(client, items, opts = {}) {
  return client.post('/api/sales', saleBody(items, opts));
}

// Read a table straight from the Durable Object's SQLite database.
export function rows(store, query, ...params) {
  return store.posEntry.db.prepare(query).all(...params).map((r) => ({ ...r }));
}
export function scalar(store, query, ...params) {
  const row = store.posEntry.db.prepare(query).get(...params);
  return row ? Object.values(row)[0] : undefined;
}

export async function totals(world, label) {
  const entries = [];
  for (const ns of [world.pos, world.platform]) for (const o of ns.objects.values()) entries.push({ ns, o });
  return entries.map(({ o }) => ({
    label,
    id: o.id,
    statements: o.state.sqlExec.stats.statements,
    rows_written: o.state.sqlExec.stats.rows_written,
    d1_queries: world.d1.stats.queries,
    d1_batches: world.d1.stats.batches,
    d1_rows_written: world.d1.stats.rows_written,
  }));
}

// Sum of successful DML changes for the DO database (SQLite total_changes).
export function doChanges(store) {
  return Number(store.posEntry.db.prepare('SELECT total_changes() AS n').get().n);
}
