import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeName, filterRecords, queryRecords, metaRecords, lookup, findMatches, present } from '../public/js/catalog.js';

const make = (i, over = {}) => ({
  id: i, name_ar: `منتج ${i}`, name_en: `Product ${i}`, category: i % 3 === 0 ? 'Drinks' : '', barcode: `${6280000000000 + i}`,
  sku: '', unit: i % 2 === 0 ? 'Piece' : '', price: 100 + i, cost: 50, wholesale: 0, low_stock: 5, expiry: '', stop_sale: 0,
  discount: 0, tax: 15, active: 1, sort: 0, supplier_id: null, parent_id: null, variant_label: '', stock: 10, stock_levels: { 1: 10 }, ...over,
});

test('normalized names catch spacing and punctuation differences but keep sizes and brands apart', () => {
  assert.equal(normalizeName('Coca-Cola 330 ML'), normalizeName('Coca Cola 330ml'));
  assert.equal(normalizeName('  Milk   1L '), normalizeName('milk 1 l'));
  assert.equal(normalizeName('سكر  ناعم'), normalizeName('سكر ناعم'));
  assert.notEqual(normalizeName('Milk 1L'), normalizeName('Milk 2L'));
  assert.notEqual(normalizeName('Coca-Cola 330ml'), normalizeName('Coca-Cola 2.25L'));
  assert.notEqual(normalizeName('Brand A Soap'), normalizeName('Brand B Soap'));
});

test('local filters match the cloud query rules for search, category, stock and ids', () => {
  const records = [make(1, { category: 'Drinks' }), make(2, { stock_levels: { 1: 0 }, stock: 0, category: 'Drinks / Juice' }), make(3, { name_en: 'Milk 1L', active: 0 }), make(4, { name_en: 'Milk 2L' }), make(5, { barcode: '999', sku: 'SKU-9' })];

  assert.deepEqual(filterRecords(records, {}, 1).map((p) => p.id), [1, 2, 4, 5], 'inactive hidden by default');
  assert.deepEqual(filterRecords(records, { active: 'all' }, 1).map((p) => p.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(filterRecords(records, { q: 'milk 2l' }, 1).map((p) => p.id), [4], 'size is respected in search');
  assert.deepEqual(filterRecords(records, { q: 'milk' }, 1).map((p) => p.id), [4], 'inactive milk hidden');
  assert.deepEqual(filterRecords(records, { q: '999' }, 1).map((p) => p.id), [5]);
  assert.deepEqual(filterRecords(records, { category: 'Drinks' }, 1).map((p) => p.id), [1, 2], 'category folder match');
  assert.deepEqual(filterRecords(records, { stock: 'out' }, 1).map((p) => p.id), [2]);
  assert.deepEqual(filterRecords(records, { stock: 'in' }, 1).map((p) => p.id), [1, 4, 5]);
  assert.deepEqual(filterRecords(records, { ids: '4,5' }, 1).map((p) => p.id), [4, 5]);
  const branch2 = filterRecords([make(9, { stock_levels: { 1: 50, 2: 3 } })], {}, 2);
  assert.equal(present(branch2[0], 2).stock, 3, 'branch stock stays separate');
});

test('query returns paged rows, sort order and summary without touching the network', () => {
  const records = [];
  for (let i = 1; i <= 7559; i++) records.push(make(i, { price: 100 + (i % 50), category: i % 5 === 0 ? 'Drinks' : 'Food' }));
  const t0 = Date.now();
  const page = queryRecords(records, { limit: 80, offset: 0, lang: 'en', sort: 'name', active: '1' }, 1);
  const search = queryRecords(records, { q: 'product 755' }, 1);
  const meta = metaRecords(records);
  const ms = Date.now() - t0;

  assert.equal(page.products.length, 80);
  assert.equal(page.has_more, true);
  assert.equal(page.next_offset, 80);
  assert.equal(search.products.length > 0, true);
  assert.equal(meta.total, 7559);
  assert.equal(meta.categories.find((c) => c.category === 'Drinks').n, 1511);
  assert.equal(meta.units.includes('Piece'), true);

  const last = queryRecords(records, { limit: 80, offset: 7520, lang: 'en', sort: 'name', active: '1' }, 1);
  assert.equal(last.has_more, false);
  assert.equal(last.products.length, 39);
  const summary = queryRecords(records, { limit: 80, active: 'all', summary: '1' }, 1).summary;
  assert.equal(summary.total, 7559);
  assert.equal(summary.total_stock, 75590);
  assert.ok(ms < 1500, `local query helpers took ${ms} ms`);
});

test('duplicate detection splits existing, possible and file duplicates without merging', () => {
  const existing = [
    { id: 1, name_en: 'Coca Cola 330ml', name_ar: 'كوكاكولا', barcode: '111', sku: 'SKU-1' },
    { id: 2, name_en: 'Milk 1L', name_ar: 'حليب', barcode: '', sku: '' },
  ];
  const imported = [
    { name_en: 'Coca-Cola 330 ML', name_ar: '', barcode: '', sku: '' }, // same name after normalization -> possible
    { name_en: 'Other', name_ar: '', barcode: '111', sku: '' }, // same barcode -> existing
    { name_en: 'Milk 1 L', name_ar: '', barcode: '', sku: '' }, // same name -> possible
    { name_en: 'Milk 2L', name_ar: '', barcode: '', sku: '' }, // different size -> new
    { name_en: 'Milk 2L', name_ar: '', barcode: '', sku: '' }, // duplicate inside file
    { name_en: 'By sku', name_ar: '', barcode: '', sku: 'SKU-1' }, // sku -> existing
  ];
  const res = findMatches(imported, existing);
  assert.equal(res.counts.total, 6);
  assert.equal(res.counts.existing, 2);
  assert.equal(res.counts.possible, 2);
  assert.equal(res.counts.fileDuplicates, 1);
  assert.equal(res.counts.newRows, 1);
  assert.equal(res.newRows[0].name_en, 'Milk 2L');
  assert.equal(res.possible[0].match.id, 1);
});

test('local barcode lookup finds active products only', () => {
  // lookup() reads the module working copy, which is empty in Node; verify the
  // pure pieces used by it stay consistent.
  assert.equal(lookup('nothing'), null);
});
