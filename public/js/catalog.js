// Local product catalogue (IndexedDB) and incremental sync from the cloud
// catalogue in D1. Product browsing, searching, barcode lookup, category
// filters and product details are answered here, so they never wake a Durable
// Object. The cloud stays authoritative for price, VAT and stock at checkout.

const DB_PREFIX = 'sns-catalog-';
const DEVICE_KEY = 'sns_device_';
const PAGE_LIMIT = 500;

const S = {
  slug: '', db: null, ready: false,
  products: [], byId: new Map(), byBarcode: new Map(), bySku: new Map(),
  cursor: 0, version: 0, count: 0, lastSyncAt: 0, device: null,
  syncing: null,
};

// ---------- small helpers ----------
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const done = (t) => new Promise((res, rej) => { t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
const lower = (v) => String(v || '').toLowerCase();
const AR_DIACRITICS = /[\u064B-\u0652\u0670\u0640]/g;

// Normalize a product name for duplicate comparison only. It never rewrites
// stored data. Numbers, sizes and units stay part of the key, so "Milk 1L"
// and "Milk 2L" never match each other.
export function normalizeName(value) {
  let s = String(value || '').normalize('NFKC').toLowerCase();
  s = s.replace(AR_DIACRITICS, '').replace(/[\u0623\u0625\u0622]/g, '\u0627').replace(/\u0649/g, '\u064a').replace(/\u0629/g, '\u0647');
  s = s.replace(/[.,،؛;:!?'"`~_\-/\\()[\]{}|+*&%#@^=<>]+/g, ' ');
  s = s.replace(/(\d)\s*(ml|m|l|g|kg|mg|oz|lb|pcs?|pc|pack|pk|ct|count|x)\b/g, '$1$2');
  return s.replace(/\s+/g, ' ').trim();
}

const comparable = (a, b) => normalizeName(a) && normalizeName(a) === normalizeName(b);

// ---------- IndexedDB ----------
function openDb(name) {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB is not available.')); return; }
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('products')) {
        const s = db.createObjectStore('products', { keyPath: 'id' });
        s.createIndex('barcode', 'barcode', { unique: false });
        s.createIndex('sku', 'sku', { unique: false });
        s.createIndex('category', 'category', { unique: false });
      }
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'k' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function indexProduct(p) {
  S.byId.set(p.id, p);
  if (p.barcode) S.byBarcode.set(lower(p.barcode), p);
  if (p.sku) S.bySku.set(lower(p.sku), p);
}
function rebuildMaps() {
  S.byId = new Map(); S.byBarcode = new Map(); S.bySku = new Map();
  for (const p of S.products) indexProduct(p);
}

export function device(slug) {
  try { return JSON.parse(localStorage.getItem(DEVICE_KEY + (slug || '')) || 'null'); } catch { return null; }
}
export function saveDevice(slug, info) {
  try { localStorage.setItem(DEVICE_KEY + slug, JSON.stringify(info)); } catch { /* private mode */ }
  if (S.slug === slug) S.device = info;
}
export function isReady() { return S.ready; }
export function syncedAt() { return S.lastSyncAt; }
export function currentVersion() { return S.version; }
export function localCount() { return S.products.length; }

// Open the business-scoped database and load the in-memory working copy.
export async function init({ slug }) {
  const dbName = DB_PREFIX + slug;
  if (!S.db || S.slug !== slug || S.db.name !== dbName) {
    try { S.db?.close(); } catch { /* ignore */ }
    S.db = await openDb(dbName);
    S.slug = slug;
    const t = S.db.transaction(['products', 'kv'], 'readonly');
    const rows = await req(t.objectStore('products').getAll());
    const kv = await req(t.objectStore('kv').get('sync'));
    S.products = Array.isArray(rows) ? rows : [];
    S.cursor = Number(kv?.cursor || 0);
    S.version = Number(kv?.version || 0);
    S.lastSyncAt = Number(kv?.lastSyncAt || 0);
    rebuildMaps();
  }
  S.device = device(slug);
  S.ready = true;
  return { count: S.products.length, cursor: S.cursor, version: S.version };
}

function applyChanges(products, deleted, cursor, version) {
  return new Promise((resolve, reject) => {
    const t = S.db.transaction(['products', 'kv'], 'readwrite');
    const store = t.objectStore('products');
    for (const p of products) store.put(p);
    for (const id of deleted) store.delete(Number(id));
    t.objectStore('kv').put({ k: 'sync', cursor, version, lastSyncAt: Date.now() });
    t.oncomplete = () => {
      const gone = new Set(deleted.map(Number));
      if (gone.size) S.products = S.products.filter((p) => !gone.has(p.id));
      const at = new Map(S.products.map((p, i) => [p.id, i]));
      for (const p of products) {
        if (at.has(p.id)) S.products[at.get(p.id)] = p; else { at.set(p.id, S.products.length); S.products.push(p); }
      }
      for (const p of products) indexProduct(p);
      for (const id of gone) { const old = S.byId.get(id); if (old) { if (old.barcode) S.byBarcode.delete(lower(old.barcode)); if (old.sku) S.bySku.delete(lower(old.sku)); S.byId.delete(id); } }
      S.cursor = cursor; S.version = version; S.lastSyncAt = Date.now();
      resolve();
    };
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

// Download only changes after the saved cursor. Each batch is applied to
// IndexedDB and the cursor is saved in the same transaction, so an interrupted
// sync resumes from the last saved batch and never applies a product twice.
export async function sync({ onChange, fetchImpl } = {}) {
  if (!S.ready || !S.slug || !S.device) return { changed: 0, skipped: true };
  if (S.syncing) return S.syncing;
  const doFetch = fetchImpl || ((url, opts) => fetch(url, opts));
  S.syncing = (async () => {
    let changed = 0; let batches = 0; let latest = S.version;
    for (;;) {
      const url = `/api/s/${S.slug}/catalog/sync?since=${S.cursor}&limit=${PAGE_LIMIT}`;
      const res = await doFetch(url, { headers: { 'x-device-id': S.device.id, 'x-device-token': S.device.token } });
      if (res.status === 401) { const e = new Error('device_revoked'); e.code = 'device_revoked'; throw e; }
      if (!res.ok) throw new Error(`Catalog sync HTTP ${res.status}`);
      const data = await res.json();
      latest = Math.max(latest, Number(data.version) || 0);
      const products = Array.isArray(data.products) ? data.products : [];
      const deleted = Array.isArray(data.deleted) ? data.deleted : [];
      const next = Math.max(S.cursor, Number(data.since) || S.cursor);
      await applyChanges(products, deleted, next, latest);
      changed += products.length + deleted.length; batches += 1;
      onChange?.({ changed, batches, version: latest, hasMore: !!data.has_more });
      if (!data.has_more) break;
      if (batches > 200) break;
    }
    S.count = S.products.length;
    return { changed, batches, version: latest };
  })();
  try { return await S.syncing; } finally { S.syncing = null; }
}

// ---------- pure query helpers (also used by tests) ----------
export function present(p, branchId) {
  const levels = p.stock_levels || {};
  const stock = levels[branchId] !== undefined ? Number(levels[branchId]) : Number(p.stock || 0);
  return { ...p, stock_total: Number(p.stock || 0), stock };
}

function categoryMatches(productCategory, cat) {
  const c = String(productCategory || '');
  return c === cat || c.startsWith(`${cat} /`) || c.startsWith(`${cat}>`) || c.startsWith(`${cat}/`) || c.startsWith(`${cat} >`);
}

function textHas(p, needle) {
  return lower(p.name_ar).includes(needle) || lower(p.name_en).includes(needle)
    || lower(p.barcode).includes(needle) || lower(p.sku).includes(needle) || lower(p.variant_label).includes(needle);
}

export function filterRecords(records, params, branchId) {
  const all = params.all === '1' || params.all === true;
  const active = params.active;
  const cat = String(params.category || '').trim();
  const q = String(params.q || '').trim().toLowerCase();
  const by = String(params.by || '').trim();
  const code = String(params.code || '').trim().toLowerCase();
  const supplier = params.supplier ? Number(params.supplier) : 0;
  const unit = String(params.unit || '').trim();
  const stock = String(params.stock || '');
  const ids = String(params.ids || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const tokens = q ? q.split(/\s+/).filter(Boolean).slice(0, 6) : [];
  return records.filter((p) => {
    if (active === '0') { if (Number(p.active) !== 0) return false; }
    else if (active !== 'all' && !all) { if (Number(p.active) !== 1) return false; }
    if (cat && !categoryMatches(p.category, cat)) return false;
    if (q) {
      if (by === 'barcode' || by === 'code') {
        if (!(lower(p.barcode).startsWith(q) || lower(p.sku).startsWith(q) || String(p.id).startsWith(q))) return false;
      } else if (!tokens.every((t) => textHas(p, t))) return false;
    }
    if (code && !(lower(p.barcode).startsWith(code) || lower(p.sku).startsWith(code) || lower(p.variant_label).startsWith(code) || String(p.id).startsWith(code))) return false;
    if (supplier && Number(p.supplier_id || 0) !== supplier) return false;
    if (unit && String(p.unit || '') !== unit) return false;
    if (stock === 'in' || stock === 'low' || stock === 'out') {
      const s = present(p, branchId).stock;
      if (stock === 'in' && !(s > 0)) return false;
      if (stock === 'low' && !(s > 0 && s <= Number(p.low_stock || 0))) return false;
      if (stock === 'out' && !(s <= 0)) return false;
    }
    if (params.ids !== undefined && params.ids !== null && params.ids !== '') {
      if (!ids.length) return false;
      if (!ids.includes(Number(p.id))) return false;
    }
    return true;
  });
}

export function sortRecords(rows, sort, lang, all) {
  const byNameEn = (a, b) => lower(a.name_en).localeCompare(lower(b.name_en)) || a.id - b.id;
  const byNameAr = (a, b) => String(a.name_ar || '').localeCompare(String(b.name_ar || '')) || a.id - b.id;
  const list = rows.slice();
  if (all) list.sort((a, b) => Number(b.active) - Number(a.active) || Number(a.sort || 0) - Number(b.sort || 0) || a.id - b.id);
  else if (sort === 'price') list.sort((a, b) => a.price - b.price || a.id - b.id);
  else if (sort === 'stock') list.sort((a, b) => b.__stock - a.__stock || a.id - b.id);
  else if (sort === 'expiry') list.sort((a, b) => ((a.expiry || '9999').localeCompare(b.expiry || '9999')) || a.id - b.id);
  else if (sort === 'category') list.sort((a, b) => String(a.category || '').localeCompare(String(b.category || '')) || byNameEn(a, b));
  else if (sort === 'default') list.sort((a, b) => Number(a.sort || 0) - Number(b.sort || 0) || a.id - b.id);
  else list.sort(lang === 'ar' ? byNameAr : byNameEn);
  return list;
}

export function queryRecords(records, params, branchId) {
  const all = params.all === '1' || params.all === true;
  const limit = Math.min(200, Math.max(1, Math.floor(Number(params.limit) || 80)));
  const offset = Math.max(0, Math.floor(Number(params.offset) || 0));
  const lang = params.lang === 'en' ? 'en' : 'ar';
  const matched = filterRecords(records, params, branchId).map((p) => {
    const out = present(p, branchId);
    return { p: out, __stock: out.stock };
  });
  const rows = sortRecords(matched.map((x) => ({ ...x.p, __stock: x.__stock })), String(params.sort || 'name'), lang, all);
  let summary;
  if (params.summary === '1' || params.summary === true) {
    let total = 0, totalStock = 0, retail = 0, cost = 0, low = 0;
    for (const p of rows) {
      total += 1; const s = Number(p.stock || 0); totalStock += s; retail += Number(p.price || 0) * s; cost += Number(p.cost || 0) * s;
      if (s <= Number(p.low_stock || 0)) low += 1;
    }
    summary = { total, total_stock: totalStock, retail_value: retail, cost_value: cost, low_count: low };
  }
  const page = (all ? rows : rows.slice(offset, offset + limit)).map(({ __stock, ...rest }) => rest);
  return { branch: { id: branchId }, products: page, has_more: all ? false : rows.length > offset + limit, next_offset: offset + page.length, ...(summary ? { summary } : {}), ...(all ? { summary } : {}) };
}

export function metaRecords(records) {
  const active = records.filter((p) => Number(p.active) === 1);
  const cats = new Map();
  const units = new Set();
  const suppliers = new Set();
  for (const p of active) {
    const c = String(p.category || '');
    cats.set(c, (cats.get(c) || 0) + 1);
    if (p.unit) units.add(p.unit);
    if (p.supplier_id) suppliers.add(Number(p.supplier_id));
  }
  return {
    total: active.length,
    categories: [...cats].map(([category, n]) => ({ category, n })),
    units: [...units].sort(),
    suppliers: [...suppliers],
  };
}

// ---------- local API used by the screens ----------
export function query(params, branchId) { return queryRecords(S.products, params, branchId); }
export function meta(branchId) { return { ...metaRecords(S.products), branch: { id: branchId } }; }
export function all(branchId) { return sortRecords(S.products.map((p) => present(p, branchId)), 'name', 'en', true); }
export function get(id, branchId) {
  const hit = S.byId.get(Number(id));
  return hit ? present(hit, branchId) : null;
}
// Write a stock change straight into the local catalogue after a sale, void,
// return or offline sale, so IndexedDB and the in-memory maps show the new
// quantity immediately (including after a reload while offline). The next
// catalogue sync replaces the record with the authoritative copy from D1.
export function adjustLocalStock(id, qtyDelta, branchId) {
  const p = S.byId.get(Number(id));
  const delta = Number(qtyDelta) || 0;
  if (!p || !delta) return;
  const levels = { ...(p.stock_levels || {}) };
  const levelKeys = Object.keys(levels);
  const bid = Number(branchId) || (levelKeys.length ? Number(levelKeys[0]) : 1);
  const base = levels[bid] !== undefined ? Number(levels[bid]) : Number(p.stock || 0);
  levels[bid] = Math.round((base + delta) * 1000) / 1000;
  p.stock_levels = levels;
  p.stock = Math.round((Number(p.stock || 0) + delta) * 1000) / 1000;
  indexProduct(p);
  if (S.db) {
    try {
      const t = S.db.transaction('products', 'readwrite');
      const request = t.objectStore('products').put(p);
      request.onerror = () => {};
      t.onerror = () => {};
    } catch { /* the in-memory copy is already updated */ }
  }
}

export function lookup(code) {
  const q = lower(String(code || '').trim());
  if (!q) return null;
  const direct = S.byBarcode.get(q) || S.bySku.get(q);
  if (direct && Number(direct.active) === 1 && !Number(direct.stop_sale)) return direct;
  for (const p of S.products) {
    if (Number(p.active) !== 1 || Number(p.stop_sale)) continue;
    if (lower(p.barcode) === q || lower(p.sku) === q) return p;
  }
  return null;
}

// ---------- duplicate detection ----------
// Compare imported rows with the local catalogue and with each other.
// Returns a summary and the first matches for review. It never merges or
// changes data; the caller decides what to import.
export function findMatches(imported, existingRecords) {
  const byBarcode = new Map(); const bySku = new Map(); const byName = new Map();
  for (const p of existingRecords) {
    if (p.barcode) byBarcode.set(lower(p.barcode), p);
    if (p.sku) bySku.set(lower(p.sku), p);
    for (const name of [p.name_en, p.name_ar]) { const k = normalizeName(name); if (k && !byName.has(k)) byName.set(k, p); }
  }
  const out = { newRows: [], existing: [], possible: [], fileDuplicates: [] };
  const seenBarcodes = new Map(); const seenNames = new Map();
  for (const row of imported) {
    const barcode = lower(row.barcode); const sku = lower(row.sku);
    const nameKey = normalizeName(row.name_en || row.name_ar);
    let hit = null; let kind = '';
    if (barcode && byBarcode.has(barcode)) { hit = byBarcode.get(barcode); kind = 'existing'; }
    else if (sku && bySku.has(sku)) { hit = bySku.get(sku); kind = 'existing'; }
    else if (nameKey && byName.has(nameKey)) { hit = byName.get(nameKey); kind = 'possible'; }
    if (hit) {
      const entry = { row, match: { id: hit.id, name_en: hit.name_en, name_ar: hit.name_ar, barcode: hit.barcode, sku: hit.sku }, reason: kind === 'existing' ? (barcode ? 'barcode' : 'sku') : 'name' };
      (kind === 'existing' ? out.existing : out.possible).push(entry);
      continue;
    }
    if (barcode && seenBarcodes.has(barcode)) { out.fileDuplicates.push({ row, reason: 'barcode', first: seenBarcodes.get(barcode) }); continue; }
    if (nameKey && seenNames.has(nameKey)) { out.fileDuplicates.push({ row, reason: 'name', first: seenNames.get(nameKey) }); continue; }
    out.newRows.push(row);
    if (barcode) seenBarcodes.set(barcode, row.name_en || row.name_ar);
    if (nameKey) seenNames.set(nameKey, row.name_en || row.name_ar);
  }
  return { ...out, counts: { total: imported.length, newRows: out.newRows.length, existing: out.existing.length, possible: out.possible.length, fileDuplicates: out.fileDuplicates.length } };
}
