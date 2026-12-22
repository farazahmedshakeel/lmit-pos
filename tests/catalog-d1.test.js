// Section K integration tests: D1 catalogue mirror reliability, device sync
// write avoidance, pagination, deletions and rebuild retries across restarts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
import { bootStore, addProduct, makeSale, scalar } from './helpers/flows.mjs';
import { createWorld, call } from './helpers/harness.mjs';
import { TestDOState, createD1, DatabaseSync } from './helpers/sqlite.mjs';
import { migrationSql } from './helpers/harness.mjs';
import { Pos } from '../worker.js';

const d1State = (world, slug) => ({ ...world.d1Db.prepare('SELECT version, product_count FROM catalog_state WHERE tenant_slug=?').get(slug) });
const d1Product = (world, slug, id) => {
  const row = world.d1Db.prepare('SELECT data, version, deleted FROM catalog_products WHERE tenant_slug=? AND product_id=?').get(slug, id);
  return row ? { ...JSON.parse(row.data), version: row.version, deleted: row.deleted } : null;
};

test('T10: a failed D1 mirror is persisted and retried on the next request', async () => {
  const { world, store, client } = await bootStore();
  const p = await addProduct(client, { name_en: 'Mirror T10', price: 100, stock: 5, barcode: 'T10-BAR' });
  await world.settle();
  assert.equal(d1Product(world, store.slug, p.id).price, 100);

  world.d1.failNext(1, 'INSERT INTO catalog_products');
  const upd = await client.put(`/api/products/${p.id}`, { price: 150 });
  assert.equal(upd.status, 200, 'the product edit still succeeds when D1 is down');
  await world.settle();
  assert.equal(d1Product(world, store.slug, p.id).price, 100, 'D1 was not updated by the failed flush');
  const dirty = store.posEntry.db.prepare("SELECT value FROM settings WHERE key='catalog_dirty'").get();
  assert.ok(dirty, 'dirty record is stored in the Durable Object');
  const saved = JSON.parse(dirty.value);
  assert.ok(saved.ids.includes(p.id));
  assert.equal(saved.membership, false);

  world.d1.clearFailures();
  const next = await client.get('/api/state');
  assert.equal(next.status, 200);
  await world.settle();
  assert.equal(d1Product(world, store.slug, p.id).price, 150, 'next request retries the mirror');
  assert.equal(scalar(store, "SELECT COUNT(*) FROM settings WHERE key='catalog_dirty'"), 0, 'dirty record is cleared after success');
  // Only one version bump per retried batch (the failed bump rolled nowhere, the retry bumps once).
  const state = world.d1Db.prepare('SELECT version FROM catalog_state WHERE tenant_slug=?').get(store.slug);
  assert.ok(Number(state.version) >= 2);
});

test('T10b: pending mirror changes survive a Durable Object restart (eviction)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pos-mirror-'));
  const d1File = join(dir, 'd1.sqlite');
  const init = new DatabaseSync(d1File);
  init.exec(migrationSql());
  init.close();
  const posFiles = new Map();
  const openPosDb = (id) => { const file = join(dir, `pos-${id}.sqlite`); posFiles.set(id, file); return new DatabaseSync(file); };
  const arena = createWorld({ d1Db: new DatabaseSync(d1File), openPosDb });
  const { store, client } = await (async () => {
    // Use the local store creation but through bootStore-like flow on this world.
    const { createStore, storeClient } = await import('./helpers/harness.mjs');
    const st = await createStore(arena);
    const cl = storeClient(arena, st);
    await cl.put('/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' } });
    return { store: st, client: cl };
  })();
  const p = await addProduct(client, { name_en: 'Evict T10b', price: 100, stock: 5, barcode: 'T10b-BAR' });
  await arena.settle();
  arena.d1.failNext(1, 'INSERT INTO catalog_products');
  const sale = await makeSale(client, [{ id: p.id, qty: 2, _total: 200 }]);
  assert.equal(sale.status, 200);
  await arena.settle();
  assert.equal(d1Product(arena, store.slug, p.id).stock, 5, 'sale mirror failed');
  const dirtyRow = arena.posEntries()[0].db.prepare("SELECT value FROM settings WHERE key='catalog_dirty'").get();
  assert.ok(dirtyRow, 'dirty record is stored in the DO database for the restart test');

  // Fresh Durable Object on the same SQLite file, with the D1 outage over.
  const id = store.posEntry.id;
  const file = posFiles.get(id);
  const state2 = new TestDOState(new DatabaseSync(file));
  const d1b = createD1(new DatabaseSync(d1File));
  const pos2 = new Pos(state2, { CATALOG: d1b });
  const res = await pos2.fetch(new Request('http://localhost/api/state', { headers: { 'x-tenant-slug': store.slug } }));
  assert.equal(res.status, 200);
  await state2.settle();
  const mirrored = { ...JSON.parse(d1b.db.prepare('SELECT data FROM catalog_products WHERE tenant_slug=? AND product_id=?').get(store.slug, p.id).data) };
  assert.equal(mirrored.stock, 3, 'the fresh object retried the persisted dirty ids');
  assert.equal(state2.db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key='catalog_dirty'").get().n, 0);
});

test('T10c: more than 2,000 pending catalogue ids survive a restart through the full-mirror fallback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pos-mirror-overflow-'));
  const d1File = join(dir, 'd1.sqlite');
  const init = new DatabaseSync(d1File);
  init.exec(migrationSql());
  init.close();
  const posFiles = new Map();
  const openPosDb = (id) => { const file = join(dir, `pos-${id}.sqlite`); posFiles.set(id, file); return new DatabaseSync(file); };
  const arena = createWorld({ d1Db: new DatabaseSync(d1File), openPosDb });
  const { createStore, storeClient } = await import('./helpers/harness.mjs');
  const st = await createStore(arena);
  const cl = storeClient(arena, st);
  await cl.put('/api/settings', { seller: { name: 'Test Market', vat: '300000000000003' } });
  await arena.settle();

  // D1 is down while 2,001 distinct products are imported (1,340 + 661).
  arena.d1.failAlways('INSERT INTO catalog_products');
  const rows = (start, count) => Array.from({ length: count }, (_, i) => ({
    name_ar: `منتج ${start + i}`, name_en: `Bulk ${start + i}`, barcode: `OVF-${start + i}`,
    price: 100, stock: 1, low_stock: 0,
  }));
  const first = await cl.post('/api/products/import', { products: rows(1, 1340) });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  const second = await cl.post('/api/products/import', { products: rows(1341, 661) });
  assert.equal(second.status, 200, JSON.stringify(second.data));
  await arena.settle();

  const dirtyRow = arena.posEntries()[0].db.prepare("SELECT value FROM settings WHERE key='catalog_dirty'").get();
  assert.ok(dirtyRow, 'failed mirror persisted a retry row');
  const saved = JSON.parse(dirtyRow.value);
  assert.equal(saved.all, true, 'overflow switches the persisted retry to a full mirror instead of truncating');
  assert.equal(saved.ids, undefined);
  assert.equal(st.slug.length > 0, true);

  // Simulate eviction: a brand-new Durable Object opens the same SQLite file while D1 is healthy again.
  const id = st.posEntry.id;
  const file = posFiles.get(id);
  const state2 = new TestDOState(new DatabaseSync(file));
  const d1b = createD1(new DatabaseSync(d1File));
  const pos2 = new Pos(state2, { CATALOG: d1b });
  const res = await pos2.fetch(new Request('http://localhost/api/state', { headers: { 'x-tenant-slug': st.slug } }));
  assert.equal(res.status, 200);
  await state2.settle();
  // The full-mirror fallback copied all 2,001 products, and the retry row is gone.
  const count = d1b.db.prepare('SELECT COUNT(*) AS n FROM catalog_products WHERE tenant_slug=? AND deleted=0').get(st.slug).n;
  assert.equal(count, 2001, 'every pending product reached D1 after the restart');
  assert.equal(d1b.db.prepare('SELECT product_count FROM catalog_state WHERE tenant_slug=?').get(st.slug).product_count, 2001);
  assert.equal(state2.db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key='catalog_dirty'").get().n, 0);
});

test('device catalogue sync: no write when nothing changed, pagination, deletions, membership count', async () => {
  const { world, store, client } = await bootStore();
  const created = [];
  for (let i = 0; i < 3; i++) created.push(await addProduct(client, { name_en: `Sync ${i}`, price: 100 + i, stock: 4, barcode: `SYNC-${i}` }));
  await world.settle();
  assert.equal(d1State(world, store.slug).product_count, 3);

  const dev = await client.post('/api/devices', { name: 'Register 1' });
  assert.equal(dev.status, 201);
  const headers = { 'x-device-id': dev.data.device.id, 'x-device-token': dev.data.token };
  const sync = (since, limit = 500) => call(world, 'GET', `/api/s/${store.slug}/catalog/sync?since=${since}&limit=${limit}`, { headers });

  const first = await sync(0, 2);
  assert.equal(first.status, 200);
  assert.equal(first.data.products.length, 2);
  assert.equal(first.data.has_more, true);
  assert.ok(first.data.since > 0);
  const page2 = await sync(first.data.since, 500);
  assert.equal(page2.status, 200);
  assert.equal(page2.data.products.length, 1);
  assert.equal(page2.data.has_more, false);
  const deviceRow = () => world.d1Db.prepare('SELECT last_seen_at, last_sync_version FROM devices WHERE id=?').get(dev.data.device.id);
  assert.equal(Number(deviceRow().last_sync_version), page2.data.since);
  const seenBefore = Number(deviceRow().last_seen_at);
  const logMark = world.d1.stats.log.length;
  // Quiet poll with the current cursor: nothing returned, nothing written.
  const quiet = await sync(page2.data.since, 500);
  assert.equal(quiet.status, 200);
  assert.equal(quiet.data.products.length, 0);
  assert.equal(quiet.data.deleted.length, 0);
  assert.equal(quiet.data.has_more, false);
  assert.equal(Number(deviceRow().last_seen_at), seenBefore, 'last_seen_at not touched for a quiet poll');
  const deviceWrites = world.d1.stats.log.slice(logMark).filter((l) => /UPDATE devices/.test(l.sql)).length;
  assert.equal(deviceWrites, 0, 'no device UPDATE for an unchanged sync');

  // Stale last_seen (more than 10 minutes) is refreshed even when nothing changed.
  world.d1Db.prepare('UPDATE devices SET last_seen_at=? WHERE id=?').run(Date.now() - 11 * 60_000, dev.data.device.id);
  const stale = await sync(page2.data.since, 500);
  assert.equal(stale.status, 200);
  assert.ok(Number(deviceRow().last_seen_at) > Date.now() - 60_000, 'stale last_seen_at refreshed');

  // Stock changes mirror to D1 without a COUNT(*) of the catalogue.
  const logMark2 = world.d1.stats.log.length;
  const sale = await makeSale(client, [{ id: created[0].id, qty: 1, _total: 100 }]);
  assert.equal(sale.status, 200);
  await world.settle();
  const saleStatements = world.d1.stats.log.slice(logMark2);
  assert.equal(saleStatements.filter((l) => /SELECT COUNT\(\*\) AS n FROM catalog_products/.test(l.sql)).length, 0, 'no COUNT(*) on stock mirror');
  assert.equal(d1State(world, store.slug).product_count, 3);
  assert.equal(d1Product(world, store.slug, created[0].id).stock, 3);
  const delta = await sync(page2.data.since, 500);
  assert.equal(delta.data.products.length, 1);
  assert.equal(delta.data.products[0].stock, 3);
  assert.equal(delta.data.products[0].stock_levels['1'], 3);
  const cursor = delta.data.since;

  // Hard delete of a product that never had a stock move marks it deleted in D1
  // and updates product_count.
  const disposable = await addProduct(client, { name_en: 'Disposable', price: 50, stock: 0, barcode: 'SYNC-DEL' });
  await world.settle();
  assert.equal(d1State(world, store.slug).product_count, 4);
  const afterCreateCursor = (await sync(cursor, 500)).data.since;
  const del = await client.del(`/api/products/${disposable.id}`);
  assert.equal(del.status, 200);
  await world.settle();
  assert.equal(d1State(world, store.slug).product_count, 3);
  const afterDel = await sync(afterCreateCursor, 500);
  assert.deepEqual(afterDel.data.deleted, [disposable.id]);
  assert.deepEqual(afterDel.data.products, []);

  // Revoked device is rejected.
  const revoke = await client.del(`/api/devices/${dev.data.device.id}`);
  assert.equal(revoke.status, 200);
  const denied = await sync(afterDel.data.since, 500);
  assert.equal(denied.status, 401);
  assert.equal(denied.data.error.code, 'device_required');
});

test('audit does not write to the catalogue version when a GET request runs', async () => {
  const { world, store, client } = await bootStore();
  await addProduct(client, { name_en: 'NoWrite', price: 10, stock: 1, barcode: 'NW-1' });
  await world.settle();
  const before = world.d1Db.prepare('SELECT version FROM catalog_state WHERE tenant_slug=?').get(store.slug).version;
  await client.get('/api/products?limit=10');
  await client.get('/api/dashboard');
  await world.settle();
  const after = world.d1Db.prepare('SELECT version FROM catalog_state WHERE tenant_slug=?').get(store.slug).version;
  assert.equal(after, before, 'read routes never bump the catalogue version');
  assert.equal(store.posEntry.db.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n, 1, 'only the product create was audited');
});
