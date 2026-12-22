// Section K integration tests: schema v4 migration on an existing v2 database
// and on a fresh database, plus cold-start gating and legacy duplicate safety.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, TestDOState } from './helpers/sqlite.mjs';
import { LEGACY_SCHEMA, LEGACY_INDEXES } from './helpers/legacy-v2.mjs';
import { Pos } from '../worker.js';

const LEGACY_ALTERS = [
  'ALTER TABLE sales ADD COLUMN zatca_icv INTEGER', 'ALTER TABLE sales ADD COLUMN zatca_pih TEXT',
  'ALTER TABLE sales ADD COLUMN zatca_hash TEXT', 'ALTER TABLE sales ADD COLUMN zatca_xml TEXT',
  'ALTER TABLE sales ADD COLUMN zatca_status TEXT', 'ALTER TABLE sales ADD COLUMN zatca_reported_at INTEGER',
  'ALTER TABLE sales ADD COLUMN zatca_report TEXT', 'ALTER TABLE sales ADD COLUMN client_ref TEXT',
  'ALTER TABLE sales ADD COLUMN kind TEXT NOT NULL DEFAULT \'sale\'', 'ALTER TABLE sales ADD COLUMN customer_id INTEGER',
  'ALTER TABLE sales ADD COLUMN branch_id INTEGER NOT NULL DEFAULT 1', 'ALTER TABLE sales ADD COLUMN session_id INTEGER',
  'ALTER TABLE sales ADD COLUMN employee TEXT NOT NULL DEFAULT \'\'', 'ALTER TABLE sales ADD COLUMN paid INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE sales ADD COLUMN change_due INTEGER NOT NULL DEFAULT 0', 'ALTER TABLE sales ADD COLUMN note TEXT NOT NULL DEFAULT \'\'',
  'ALTER TABLE products ADD COLUMN cafe_id INTEGER', 'ALTER TABLE products ADD COLUMN image TEXT NOT NULL DEFAULT \'\'',
  'ALTER TABLE products ADD COLUMN barcode TEXT NOT NULL DEFAULT \'\'', 'ALTER TABLE products ADD COLUMN unit TEXT NOT NULL DEFAULT \'\'',
  'ALTER TABLE products ADD COLUMN cost INTEGER NOT NULL DEFAULT 0', 'ALTER TABLE products ADD COLUMN expiry TEXT NOT NULL DEFAULT \'\'',
  'ALTER TABLE products ADD COLUMN stop_sale INTEGER NOT NULL DEFAULT 0', 'ALTER TABLE products ADD COLUMN note TEXT NOT NULL DEFAULT \'\'',
  'ALTER TABLE products ADD COLUMN discount INTEGER NOT NULL DEFAULT 0', 'ALTER TABLE products ADD COLUMN tax INTEGER NOT NULL DEFAULT 15',
  'ALTER TABLE products ADD COLUMN wholesale INTEGER NOT NULL DEFAULT 0', 'ALTER TABLE products ADD COLUMN description TEXT NOT NULL DEFAULT \'\'',
  'ALTER TABLE products ADD COLUMN supplier_id INTEGER', 'ALTER TABLE products ADD COLUMN parent_id INTEGER',
  'ALTER TABLE products ADD COLUMN variant_label TEXT NOT NULL DEFAULT \'\'', 'ALTER TABLE products ADD COLUMN sku TEXT NOT NULL DEFAULT \'\'',
  'ALTER TABLE sale_items ADD COLUMN cost INTEGER NOT NULL DEFAULT 0', 'ALTER TABLE sale_items ADD COLUMN note TEXT NOT NULL DEFAULT \'\'',
  'ALTER TABLE sessions ADD COLUMN employee_id INTEGER', 'ALTER TABLE sessions ADD COLUMN role TEXT NOT NULL DEFAULT \'owner\'',
];
const OLD_FTS = `
CREATE VIRTUAL TABLE products_fts USING fts5(name_ar, name_en, barcode, sku, variant_label,
  content='products', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER products_fts_ai AFTER INSERT ON products BEGIN
  INSERT INTO products_fts(rowid,name_ar,name_en,barcode,sku,variant_label)
  VALUES(new.id,new.name_ar,new.name_en,new.barcode,new.sku,new.variant_label); END;
CREATE TRIGGER products_fts_ad AFTER DELETE ON products BEGIN
  INSERT INTO products_fts(products_fts,rowid,name_ar,name_en,barcode,sku,variant_label)
  VALUES('delete',old.id,old.name_ar,old.name_en,old.barcode,old.sku,old.variant_label); END;
CREATE TRIGGER products_fts_au AFTER UPDATE OF name_ar,name_en,barcode,sku,variant_label ON products BEGIN
  INSERT INTO products_fts(products_fts,rowid,name_ar,name_en,barcode,sku,variant_label)
  VALUES('delete',old.id,old.name_ar,old.name_en,old.barcode,old.sku,old.variant_label);
  INSERT INTO products_fts(rowid,name_ar,name_en,barcode,sku,variant_label)
  VALUES(new.id,new.name_ar,new.name_en,new.barcode,new.sku,new.variant_label); END;
`;

function buildLegacy({ duplicateRefs = false } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(LEGACY_SCHEMA);
  for (const sql of LEGACY_ALTERS) { try { db.exec(sql); } catch { /* column already exists in this table version */ } }
  db.exec(`CREATE TABLE low_stock_index(branch_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
    name_ar TEXT NOT NULL DEFAULT '', name_en TEXT NOT NULL DEFAULT '',
    low_stock INTEGER NOT NULL DEFAULT 0, stock REAL NOT NULL DEFAULT 0, PRIMARY KEY(branch_id, product_id))`);
  for (const sql of LEGACY_INDEXES) db.exec(sql);
  if (!duplicateRefs) db.exec("CREATE UNIQUE INDEX idx_sales_client_ref ON sales(client_ref) WHERE client_ref IS NOT NULL AND client_ref <> ''");
  db.exec(OLD_FTS);
  const set = db.prepare('INSERT INTO settings(key,value) VALUES(?,?)');
  set.run('schema_version', '2');
  set.run('tenant_slug', '"store1"');
  set.run('fts_built', 'true');
  set.run('low_stock_built', 'true');
  set.run('receipt_barcode_defaulted', 'true');
  set.run('sequence', '1');
  set.run('seller', JSON.stringify({ name: 'Legacy Market', vat: '300000000000003', address: 'Riyadh', logo: '' }));
  set.run('store', JSON.stringify({ allow_negative: false, vat_enabled: true }));
  set.run('prefix', '"LEG"');
  db.exec("INSERT INTO branches(id,name,phone,address,active,created_at) VALUES(1,'Main branch','','',1,1000)");
  const insP = db.prepare(`INSERT INTO products(name_ar,name_en,category,barcode,sku,unit,price,cost,stock,low_stock,active,sort)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
  insP.run('حليب قديم', 'Legacy Milk', 'Dairy', 'LEG-1', 'SKU-LEG', 'piece', 115, 60, 10, 3, 1, 0);
  insP.run('خبز قديم', 'Legacy Bread', 'Bakery', 'LEG-2', '', 'piece', 50, 20, 2, 3, 1, 0);
  db.prepare('INSERT INTO stock_levels(product_id,branch_id,qty) VALUES(?,1,?)').run(1, 10);
  db.prepare('INSERT INTO stock_levels(product_id,branch_id,qty) VALUES(?,1,?)').run(2, 2);
  db.prepare(`INSERT INTO stock_moves(ts,product_id,branch_id,qty,kind,ref,note,employee,balance) VALUES(?,?,?,?,?,?,?,?,?)`)
    .run(1000, 1, 1, 10, 'opening', '', '', 'owner', 10);
  db.prepare(`INSERT INTO stock_moves(ts,product_id,branch_id,qty,kind,ref,note,employee,balance) VALUES(?,?,?,?,?,?,?,?,?)`)
    .run(1000, 2, 1, 2, 'opening', '', '', 'owner', 2);
  db.prepare(`INSERT INTO low_stock_index(branch_id,product_id,name_ar,name_en,low_stock,stock) VALUES(1,2,?,?,3,2)`)
    .run('خبز قديم', 'Legacy Bread');
  const insS = db.prepare(`INSERT INTO sales(number,uuid,ts,iso,hijri,cashier,payment,gross,discount,total,net,vat,prev_hash,hash,qr,status,branch_id,client_ref)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  insS.run('LEG-000001', 'uuid-1', 2000, 'iso', 'hijri', 'owner', 'cash', 115, 0, 115, 100, 15, '', 'hash-1', 'qr', 'completed', 1, 'legacy-ref');
  if (duplicateRefs) insS.run('LEG-000002', 'uuid-2', 2100, 'iso', 'hijri', 'owner', 'cash', 115, 0, 115, 100, 15, 'hash-1', 'hash-2', 'qr', 'completed', 1, 'dup-ref');
  db.prepare('INSERT INTO sale_items(sale_id,product_id,name_ar,name_en,qty,price,line_total,line_vat,line_net) VALUES(1,1,?,?,1,115,115,15,100)').run('حليب قديم', 'Legacy Milk');
  db.prepare('INSERT INTO payments(sale_id,method,amount,ref) VALUES(1,?,?,?)').run('cash', 115, '');
  db.prepare('INSERT INTO customers(name,phone,email,address,tax_no,note,balance,credit_limit,active,created_at) VALUES(?,?,?,?,?,?,?,?,1,?)')
    .run('Legacy Customer', '0500000000', '', '', '', '', 0, 0, 1000);
  db.prepare('INSERT INTO audit_log(ts,actor,action,entity,entity_id,detail,branch_id) VALUES(?,?,?,?,?,?,?)')
    .run(1000, 'owner', 'product.create', 'product', '1', 'Legacy Milk', 1);
  return db;
}

const indexNames = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%'").all().map((r) => r.name);

test('T15: v2 database with data migrates to v4 without losing records', () => {
  const db = buildLegacy();
  const state = new TestDOState(db);
  const pos = new Pos(state, {});
  const version = JSON.parse(db.prepare("SELECT value FROM settings WHERE key='schema_version'").get().value);
  assert.equal(version, 4);
  // Records preserved.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM products').get().n, 2);
  assert.equal(db.prepare('SELECT stock FROM products WHERE id=1').get().stock, 10);
  assert.equal(db.prepare('SELECT client_ref FROM sales WHERE id=1').get().client_ref, 'legacy-ref');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 1);
  assert.equal(JSON.parse(db.prepare("SELECT value FROM settings WHERE key='seller'").get().value).name, 'Legacy Market');
  assert.equal(db.prepare('SELECT qty FROM stock_levels WHERE product_id=1 AND branch_id=1').get().qty, 10);
  assert.equal(db.prepare('SELECT balance FROM stock_moves WHERE product_id=1').get().balance, 10);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stock_moves').get().n, 2, 'all existing stock moves kept');
  assert.equal(db.prepare("SELECT stock FROM low_stock_index WHERE branch_id=1 AND product_id=2").get().stock, 2);

  // Schema v4: lean tables and server-lookup indexes only.
  const tableSql = (name) => db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(name).sql;
  assert.doesNotMatch(tableSql('products'), /AUTOINCREMENT/i);
  assert.match(tableSql('stock_levels'), /WITHOUT ROWID/i);
  assert.match(tableSql('low_stock_index'), /WITHOUT ROWID/i);
  assert.doesNotMatch(tableSql('stock_moves'), /AUTOINCREMENT/i);
  // Index review applied.
  const names = indexNames(db);
  for (const dropped of ['idx_products_active_cat_name_en', 'idx_products_active_cat_name_ar', 'idx_products_active_price',
    'idx_products_active_supplier', 'idx_products_active_unit', 'idx_stock_levels_branch', 'idx_sale_items_product',
    'idx_return_items_product', 'idx_purchase_items_product', 'idx_customers_customer', 'idx_suppliers_supplier',
    'idx_products_active_cat', 'idx_products_active_name_en', 'idx_products_active_name_ar', 'idx_products_active_expiry',
    'idx_stock_moves_branch_ts', 'idx_low_stock_branch_stock']) {
    assert.ok(!names.includes(dropped), `${dropped} removed by migration`);
  }
  for (const kept of ['idx_products_barcode', 'idx_products_sku', 'idx_sale_items_sale', 'idx_stock_moves_product']) {
    assert.ok(names.includes(kept), `${kept} exists after migration`);
  }
  const refIdx = db.prepare("SELECT \"unique\" AS u FROM pragma_index_list('sales') WHERE name='idx_sales_client_ref'").get();
  assert.equal(refIdx.u, 1, 'unique client_ref index on a database without duplicates');
  // FTS trigger upgraded with the WHEN guard; existing rows remain searchable.
  const trigger = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='products_fts_au'").get().sql;
  assert.match(trigger, /WHEN old\.name_ar IS NOT new\.name_ar/);
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM products_fts WHERE products_fts MATCH 'Legacy'").get().n >= 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger' AND name LIKE 'products_fts_%'").get().n, 3);

  // New code works on the migrated data: stock arithmetic and FTS update.
  const before = pos.stockAt(1, 1);
  const after = pos.adjustStock(1, 1, -2, { kind: 'sale', ref: 'T15' });
  assert.equal(before, 10);
  assert.equal(after, 8);
  assert.equal(pos.one('SELECT stock FROM products WHERE id=1').stock, 8);
  assert.equal(pos.one('SELECT stock FROM low_stock_index WHERE branch_id=1 AND product_id=1'), undefined);
  pos.sql.exec('UPDATE products SET price=? WHERE id=1', 120);
  assert.equal(pos.one("SELECT COUNT(*) AS n FROM products_fts WHERE products_fts MATCH 'Legacy'").n >= 2, true, 'FTS still consistent after a non-name update');
  // Existing client reference is found for idempotent replay.
  assert.equal(pos.one('SELECT id FROM sales WHERE client_ref=?', 'legacy-ref').id, 1);
});

test('v2 duplicate client_ref database still boots and keeps both historical sales', () => {
  const db = buildLegacy({ duplicateRefs: true });
  db.prepare("UPDATE sales SET client_ref='dup-ref' WHERE id=1").run();
  const state = new TestDOState(db);
  const pos = new Pos(state, {});
  assert.equal(pos.one('SELECT COUNT(*) AS n FROM sales').n, 2, 'historical duplicates are never deleted');
  const names = indexNames(db);
  assert.ok(!names.includes('idx_sales_client_ref'), 'unique index is not created while duplicates exist');
  assert.ok(names.includes('idx_sales_client_ref_lookup'), 'non-unique lookup index is created instead');
  // The lookup still protects retries of an existing reference.
  assert.equal(pos.all('SELECT id FROM sales WHERE client_ref=?', 'dup-ref').length, 2);
  // Stock operations still work.
  pos.adjustStock(1, 1, -1, { kind: 'sale' });
  assert.equal(pos.stockAt(1, 1), 9);
});

test('fresh database is created at v4 and later cold starts run no DDL', () => {
  const db = new DatabaseSync(':memory:');
  const state = new TestDOState(db);
  const pos = new Pos(state, {});
  assert.equal(JSON.parse(db.prepare("SELECT value FROM settings WHERE key='schema_version'").get().value), 4);
  const names = indexNames(db);
  assert.ok(names.includes('idx_products_barcode'));
  assert.ok(names.includes('idx_products_sku'));
  assert.ok(!names.includes('idx_products_active_name_ar'));
  assert.ok(!names.includes('idx_products_active_price'));
  const freshTableSql = (name) => db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(name).sql;
  assert.doesNotMatch(freshTableSql('products'), /AUTOINCREMENT/i);
  assert.match(freshTableSql('stock_levels'), /WITHOUT ROWID/i);
  assert.match(freshTableSql('low_stock_index'), /WITHOUT ROWID/i);
  assert.doesNotMatch(freshTableSql('stock_moves'), /AUTOINCREMENT/i);
  assert.ok(names.includes('idx_sales_client_ref'));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger' AND name LIKE 'products_fts_%'").get().n, 3);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM branches').get().n, 1);
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM sqlite_master WHERE type=\'table\' AND name=\'low_stock_index\'').get().n === 1);
  assert.equal(pos.one('SELECT COUNT(*) AS n FROM products').n, 0);

  // Second wake on the same database (cold start): one settings read, no DDL/PRAGMA/backfill.
  const state2 = new TestDOState(db);
  const pos2 = new Pos(state2, {});
  assert.ok(state2.sqlExec.stats.statements <= 2, `expected at most 2 statements on warm schema, got ${state2.sqlExec.stats.statements}`);
  const log = state2.sqlExec.stats.log.map((l) => l.sql);
  assert.ok(log.every((sql) => !/^(CREATE|ALTER|DROP|PRAGMA|INSERT)/i.test(sql)), `no DDL or backfill on cold start: ${log.join(' | ')}`);
  assert.equal(pos2.one('SELECT COUNT(*) AS n FROM products').n, 0);
});
