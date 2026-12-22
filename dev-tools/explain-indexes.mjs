// Index review with EXPLAIN QUERY PLAN.
//
// Run: node dev-tools/explain-indexes.mjs
// Builds an in-memory catalogue with 3,000 products and prints the query plan
// for every access path that touches the reviewed indexes, once with all old
// indexes and once with the reduced set. Used to justify every dropped index.
import { DatabaseSync } from 'node:sqlite';

const OLD_INDEXES = [
  "CREATE INDEX idx_products_barcode ON products(barcode) WHERE barcode <> ''",
  'CREATE INDEX idx_products_sku ON products(sku) WHERE sku <> \'\'',
  'CREATE INDEX idx_products_active_cat ON products(active, category)',
  'CREATE INDEX idx_products_active_name_en ON products(active, name_en COLLATE NOCASE, id)',
  'CREATE INDEX idx_products_active_name_ar ON products(active, name_ar, id)',
  'CREATE INDEX idx_products_active_cat_name_en ON products(active, category, name_en COLLATE NOCASE, id)',
  'CREATE INDEX idx_products_active_cat_name_ar ON products(active, category, name_ar, id)',
  'CREATE INDEX idx_products_active_price ON products(active, price, id)',
  'CREATE INDEX idx_products_active_supplier ON products(active, supplier_id)',
  'CREATE INDEX idx_products_active_unit ON products(active, unit)',
  "CREATE INDEX idx_products_active_expiry ON products(active, expiry)",
  'CREATE INDEX idx_stock_levels_branch ON stock_levels(branch_id, product_id)',
  'CREATE INDEX idx_sale_items_sale ON sale_items(sale_id)',
  'CREATE INDEX idx_sale_items_product ON sale_items(product_id)',
  'CREATE INDEX idx_return_items_return ON return_items(return_id)',
  'CREATE INDEX idx_return_items_product ON return_items(product_id)',
  'CREATE INDEX idx_purchase_items_purchase ON purchase_items(purchase_id)',
  'CREATE INDEX idx_purchase_items_product ON purchase_items(product_id)',
  'CREATE INDEX idx_customers_customer ON customers(id)',
  'CREATE INDEX idx_suppliers_supplier ON suppliers(id)',
];
const DROPPED = [
  'idx_products_active_cat_name_en', 'idx_products_active_cat_name_ar', 'idx_products_active_price',
  'idx_products_active_supplier', 'idx_products_active_unit', 'idx_stock_levels_branch',
  'idx_sale_items_product', 'idx_return_items_product', 'idx_purchase_items_product',
  'idx_customers_customer', 'idx_suppliers_supplier',
  // schema v4: POS browses/sorts its IndexedDB copy; server keeps lookup indexes only
  'idx_products_active_cat', 'idx_products_active_name_en', 'idx_products_active_name_ar',
  'idx_products_active_expiry',
];
const KEPT = OLD_INDEXES.filter((sql) => !DROPPED.some((name) => sql.includes(` ${name} `)));

const BASE = `
CREATE TABLE products(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name_ar TEXT NOT NULL, name_en TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '', barcode TEXT NOT NULL DEFAULT '', unit TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL, cost INTEGER NOT NULL DEFAULT 0, stock INTEGER NOT NULL DEFAULT 0,
  low_stock INTEGER NOT NULL DEFAULT 5, expiry TEXT NOT NULL DEFAULT '', stop_sale INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '', discount INTEGER NOT NULL DEFAULT 0, tax INTEGER NOT NULL DEFAULT 15,
  active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0, supplier_id INTEGER, sku TEXT NOT NULL DEFAULT '');
CREATE TABLE stock_levels(product_id INTEGER NOT NULL, branch_id INTEGER NOT NULL, qty INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(product_id, branch_id));
CREATE TABLE sale_items(sale_id INTEGER NOT NULL, product_id INTEGER, name_ar TEXT, name_en TEXT, qty INTEGER NOT NULL, price INTEGER NOT NULL, line_total INTEGER NOT NULL, line_vat INTEGER NOT NULL, line_net INTEGER NOT NULL, cost INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '');
CREATE TABLE returns(id INTEGER PRIMARY KEY AUTOINCREMENT, sale_id INTEGER, ts INTEGER, branch_id INTEGER NOT NULL, total INTEGER, refund_method TEXT);
CREATE TABLE return_items(id INTEGER PRIMARY KEY AUTOINCREMENT, return_id INTEGER NOT NULL, product_id INTEGER, name_ar TEXT, name_en TEXT, qty INTEGER NOT NULL, price INTEGER NOT NULL, line_total INTEGER NOT NULL);
CREATE TABLE purchases(id INTEGER PRIMARY KEY AUTOINCREMENT, supplier_id INTEGER, ts INTEGER, total INTEGER);
CREATE TABLE purchase_items(id INTEGER PRIMARY KEY AUTOINCREMENT, purchase_id INTEGER NOT NULL, product_id INTEGER, qty INTEGER, cost INTEGER);
CREATE TABLE customers(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, balance INTEGER DEFAULT 0, active INTEGER DEFAULT 1);
CREATE TABLE suppliers(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, balance INTEGER DEFAULT 0, active INTEGER DEFAULT 1);
CREATE TABLE branches(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, active INTEGER DEFAULT 1);
CREATE TABLE sales(id INTEGER PRIMARY KEY AUTOINCREMENT, branch_id INTEGER, client_ref TEXT, ts INTEGER, status TEXT DEFAULT 'completed', kind TEXT DEFAULT 'sale');
`;

function seed(db) {
  db.exec(BASE);
  const units = ['piece', 'kg', 'box', 'liter'];
  const ins = db.prepare(`INSERT INTO products(name_ar,name_en,category,barcode,sku,unit,price,cost,stock,low_stock,expiry,active,supplier_id,stop_sale)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  db.exec('BEGIN');
  for (let i = 1; i <= 3000; i++) {
    const cat = `Category ${String(i % 25).padStart(2, '0')}`;
    const nameAr = `منتج رقم ${i}`;
    const nameEn = `Product ${String(1000 + i)} ${['Milk', 'Bread', 'Water', 'Tea', 'Rice'][i % 5]}`;
    ins.run(nameAr, nameEn, cat, i % 7 === 0 ? `62800000${String(i).padStart(5, '0')}` : '', i % 5 === 0 ? `SKU-${i}` : '',
      units[i % units.length], 100 + (i % 50) * 25, 60 + (i % 30) * 10, i % 40, 5,
      i % 5 === 0 ? `2027-${String((i % 12) + 1).padStart(2, '0')}-15` : '', i % 17 === 0 ? 0 : 1, i % 11 === 0 ? (i % 30) + 1 : null,
      i % 29 === 0 ? 1 : 0);
    db.prepare('INSERT INTO stock_levels(product_id,branch_id,qty) VALUES(?,1,?)').run(i, i % 40);
    db.prepare('INSERT INTO stock_levels(product_id,branch_id,qty) VALUES(?,2,?)').run(i, i % 10);
  }
  for (let s = 1; s <= 200; s++) {
    db.prepare('INSERT INTO sale_items(sale_id,product_id,name_ar,name_en,qty,price,line_total,line_vat,line_net) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(s, (s % 3000) + 1, 'x', 'x', 1, 100, 100, 13, 87);
    for (let l = 0; l < 2; l++) db.prepare('INSERT INTO sale_items(sale_id,product_id,name_ar,name_en,qty,price,line_total,line_vat,line_net) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(s, ((s * 7 + l) % 3000) + 1, 'x', 'x', 1, 100, 100, 13, 87);
  }
  for (let r = 1; r <= 80; r++) {
    db.prepare('INSERT INTO returns(id,sale_id,ts,branch_id,total,refund_method) VALUES(?,?,?,?,?,?)').run(r, r, 1000 + r, 1, 100, 'cash');
    db.prepare('INSERT INTO return_items(return_id,product_id,name_ar,name_en,qty,price,line_total) VALUES(?,?,?,?,?,?,?)').run(r, r, 'x', 'x', 1, 100, 100);
  }
  for (let p = 1; p <= 50; p++) {
    db.prepare('INSERT INTO purchases(id,supplier_id,ts,total) VALUES(?,?,?,?)').run(p, (p % 10) + 1, 1000 + p, 500);
    for (let l = 0; l < 3; l++) db.prepare('INSERT INTO purchase_items(purchase_id,product_id,qty,cost) VALUES(?,?,?,?)').run(p, l + 1, 5, 60);
  }
  for (let c = 1; c <= 50; c++) {
    db.prepare('INSERT INTO customers(id,name,balance) VALUES(?,?,?)').run(c, `Customer ${c}`, 0);
    db.prepare('INSERT INTO suppliers(id,name,balance) VALUES(?,?,?)').run(c, `Supplier ${c}`, 0);
  }
  db.exec('COMMIT');
  db.exec("INSERT INTO branches(id,name,active) VALUES(1,'Main',1),(2,'Second',1)");
  for (let s = 1; s <= 400; s++) {
    db.prepare('INSERT INTO sales(id,branch_id,client_ref,ts,status,kind) VALUES(?,?,?,?,?,?)')
      .run(s, 1, s % 2 === 0 ? `ref-${s}` : '', 5000 + s, s % 23 === 0 ? 'void' : 'completed', 'sale');
  }
}

const CAT = "p.category>=? AND p.category<? AND (p.category=? OR p.category LIKE ? ESCAPE '\\' OR p.category LIKE ? ESCAPE '\\' OR p.category LIKE ? ESCAPE '\\' OR p.category LIKE ? ESCAPE '\\')";
const CAT_PARAMS = ['Category 03', 'Category 03\uffff', 'Category 03', 'Category 03 /%', 'Category 03>%', 'Category 03/%', 'Category 03 >%'];

const QUERIES = [
  ['list active, sort name_ar', `SELECT p.id FROM products p LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=1 WHERE p.active=1 ORDER BY p.name_ar, p.id LIMIT 81`, []],
  ['list active, sort name_en', `SELECT p.id FROM products p LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=1 WHERE p.active=1 ORDER BY p.name_en COLLATE NOCASE, p.id LIMIT 81`, []],
  ['list active, sort price', `SELECT p.id FROM products p LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=1 WHERE p.active=1 ORDER BY p.price ASC, p.id LIMIT 81`, []],
  ['list active, sort stock', `SELECT p.id FROM products p LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=1 WHERE p.active=1 ORDER BY COALESCE(sl.qty,p.stock) DESC, p.id LIMIT 81`, []],
  ['list active, sort expiry', `SELECT p.id FROM products p LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=1 WHERE p.active=1 ORDER BY (CASE WHEN p.expiry='' THEN '9999' ELSE p.expiry END) ASC, p.id LIMIT 81`, []],
  ['list active, sort category', `SELECT p.id FROM products p LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=1 WHERE p.active=1 ORDER BY p.category, p.name_en COLLATE NOCASE, p.id LIMIT 81`, []],
  ['category + name_ar', `SELECT p.id FROM products p LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=1 WHERE p.active=1 AND ${CAT} ORDER BY p.name_ar, p.id LIMIT 81`, CAT_PARAMS],
  ['category + name_en', `SELECT p.id FROM products p LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=1 WHERE p.active=1 AND ${CAT} ORDER BY p.name_en COLLATE NOCASE, p.id LIMIT 81`, CAT_PARAMS],
  ['category + price', `SELECT p.id FROM products p LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=1 WHERE p.active=1 AND ${CAT} ORDER BY p.price ASC, p.id LIMIT 81`, CAT_PARAMS],
  ['supplier filter', `SELECT p.id FROM products p WHERE p.active=1 AND p.supplier_id=? ORDER BY p.name_ar LIMIT 81`, [4]],
  ['unit filter', `SELECT p.id FROM products p WHERE p.active=1 AND p.unit=? ORDER BY p.name_ar LIMIT 81`, ['box']],
  ['meta categories', `SELECT category, COUNT(*) AS n FROM products WHERE active=1 GROUP BY category`, []],
  ["meta units", `SELECT DISTINCT unit FROM products WHERE active=1 AND unit<>'' ORDER BY unit`, []],
  ['meta suppliers', `SELECT DISTINCT supplier_id FROM products WHERE active=1 AND supplier_id IS NOT NULL`, []],
  ['meta total', `SELECT COUNT(*) AS n FROM products WHERE active=1`, []],
  ['dashboard expiring', `SELECT id,name_ar,name_en,expiry FROM products WHERE active=1 AND expiry<>'' ORDER BY expiry LIMIT 10`, []],
  ['lookup barcode', `SELECT p.*, sl.qty FROM products p INDEXED BY idx_products_barcode LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=1 WHERE p.active=1 AND p.stop_sale=0 AND p.barcode=? AND p.barcode<>'' LIMIT 1`, ['62800000007']],
  ['lookup sku', `SELECT p.*, sl.qty FROM products p INDEXED BY idx_products_sku LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=1 WHERE p.active=1 AND p.stop_sale=0 AND p.sku=? AND p.sku<>'' LIMIT 1`, ['SKU-10']],
  ['duplicate barcode check (create)', `SELECT id FROM products WHERE barcode=? AND barcode<>''`, ['628000001']],
  ['duplicate barcode check (update)', `SELECT id FROM products WHERE barcode=? AND barcode<>'' AND id<>?`, ['628000001', 5]],
  ['checkout client_ref lookup', `SELECT * FROM sales WHERE client_ref=? AND client_ref<>''`, ['ref-10']],
  ['import existing scan', `SELECT p.id, COALESCE(sl.qty,p.stock) FROM products p LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=1`, []],
  ['low stock rebuild', `SELECT b.id,p.id FROM products p CROSS JOIN branches b LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=b.id WHERE p.active=1 AND b.active=1 AND COALESCE(sl.qty,p.stock)<=p.low_stock`, []],
  ['product delete: stock levels', `SELECT 1 FROM stock_levels WHERE product_id=?`, [5]],
  ['product used: stock moves', `SELECT 1 FROM stock_moves WHERE product_id=? LIMIT 1`, [5]],
  ['product used: sale items (no product index)', `SELECT 1 FROM sale_items WHERE product_id=? LIMIT 1`, [5]],
  ['sale items by sale', `SELECT * FROM sale_items WHERE sale_id=?`, [3]],
  ['returns by ts', `SELECT * FROM returns WHERE ts BETWEEN ? AND ?`, [1000, 2000]],
  ['return items by return', `SELECT * FROM return_items WHERE return_id=?`, [3]],
  ['return items report join', `SELECT ri.name_en, SUM(ri.qty) FROM return_items ri JOIN returns r ON r.id=ri.return_id WHERE r.ts BETWEEN ? AND ? GROUP BY ri.name_en`, [1000, 2000]],
  ['purchase items by purchase', `SELECT * FROM purchase_items WHERE purchase_id=?`, [3]],
  ['customer by id', `SELECT * FROM customers WHERE id=?`, [7]],
  ['customer balance', `SELECT COALESCE(SUM(balance),0) FROM customers WHERE active=1`, []],
  ['supplier by id', `SELECT * FROM suppliers WHERE id=?`, [7]],
  ['supplier balance', `SELECT COALESCE(SUM(balance),0) FROM suppliers WHERE active=1`, []],
  ['stock levels by branch (no query in app)', `SELECT * FROM stock_levels WHERE branch_id=?`, [1]],
];

function plan(db, sql, params) {
  const stmt = db.prepare(`EXPLAIN QUERY PLAN ${sql}`);
  // node:sqlite accepts bound params for EXPLAIN too.
  return stmt.all(...params).map((r) => String(r.detail).replace(/\s+/g, ' '));
}

function build(indexes) {
  const db = new DatabaseSync(':memory:');
  seed(db);
  db.exec('CREATE TABLE stock_moves(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, product_id INTEGER NOT NULL, branch_id INTEGER, qty INTEGER, kind TEXT, ref TEXT, note TEXT, employee TEXT, balance INTEGER)');
  db.exec('CREATE INDEX idx_stock_moves_product ON stock_moves(product_id, branch_id)');
  db.exec("CREATE UNIQUE INDEX idx_sales_client_ref ON sales(client_ref) WHERE client_ref IS NOT NULL AND client_ref <> ''");
  for (const sql of indexes) db.exec(sql);
  return db;
}

const before = build(OLD_INDEXES);
const after = build(KEPT);
let regressions = 0;
for (const [name, sql, params] of QUERIES) {
  const b = plan(before, sql, params);
  const a = plan(after, sql, params);
  const same = JSON.stringify(b) === JSON.stringify(a);
  const afterScans = a.filter((l) => /\bSCAN\b/.test(l) && !/USING (COVERING )?INDEX/.test(l)).length;
  if (!same) regressions += afterScans > 0 ? 1 : 0;
  console.log(`\n## ${name}${same ? '  (plan unchanged)' : ''}`);
  if (!same) console.log(`  BEFORE: ${b.join(' | ')}`);
  console.log(`  AFTER:  ${a.join(' | ')}`);
}
console.log(`\nKept indexes (${KEPT.length}):`);
for (const sql of KEPT) console.log(`  - ${/idx_[a-z_]+/.exec(sql)[0]}`);
console.log(`Dropped indexes (${DROPPED.length}):`);
for (const name of DROPPED) console.log(`  - ${name}`);
console.log(`\nQueries whose plan changed: ${QUERIES.filter(([n, s, p]) => JSON.stringify(plan(before, s, p)) !== JSON.stringify(plan(after, s, p))).length}`);
void regressions;
