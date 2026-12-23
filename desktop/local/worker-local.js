// SnS POS worker. A point-of-sale with ZATCA phase 2 simplified tax invoices,
// inventory, sales history, reports and an editable receipt.
// With an onboarded EGS unit (Settings > ZATCA) every checkout produces a
// signed UBL 2.1 document, a 9-tag QR, and is reported to Fatoora.
// Local Windows edition: Durable Object base class is provided by the local server.
class DurableObject {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
}
import { buildInsights, askAssistant, mergeAutomation } from '../lib/insights.js';
import { vatOf, money, tlvQr, invoiceNumber, canonicalInvoice, invoiceHash, uuid, riyadhIso } from '../lib/pos-core.js';
import { generateKey } from '../lib/zatca/ec.js';
import { buildCsr, parseCertificate, certBytesFromToken } from '../lib/zatca/csr.js';
import { ENVIRONMENTS } from '../lib/zatca/fatoora.js';
import { bytesToB64, bytesToHex } from '../lib/zatca/util.js';
import { PIH_SEED } from '../lib/zatca/xades.js';
import {
  signSale, buildComplianceSamples, complianceCsid, complianceInvoice,
  productionCsid, reportInvoice, flattenValidation,
} from '../lib/zatca/service.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS products(
  id INTEGER PRIMARY KEY, name_ar TEXT NOT NULL, name_en TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '', barcode TEXT NOT NULL DEFAULT '', unit TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL, cost INTEGER NOT NULL DEFAULT 0, stock INTEGER NOT NULL DEFAULT 0,
  low_stock INTEGER NOT NULL DEFAULT 5, expiry TEXT NOT NULL DEFAULT '', stop_sale INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '', discount INTEGER NOT NULL DEFAULT 0, tax INTEGER NOT NULL DEFAULT 15,
  active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sales(
  id INTEGER PRIMARY KEY AUTOINCREMENT, number TEXT NOT NULL UNIQUE, uuid TEXT NOT NULL,
  ts INTEGER NOT NULL, iso TEXT NOT NULL, hijri TEXT NOT NULL, cashier TEXT NOT NULL DEFAULT '',
  payment TEXT NOT NULL, gross INTEGER NOT NULL, discount INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL, net INTEGER NOT NULL, vat INTEGER NOT NULL,
  prev_hash TEXT NOT NULL, hash TEXT NOT NULL, qr TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed', voided_at INTEGER, client_ref TEXT
);
CREATE TABLE IF NOT EXISTS sale_items(
  sale_id INTEGER NOT NULL, product_id INTEGER, name_ar TEXT, name_en TEXT,
  qty INTEGER NOT NULL, price INTEGER NOT NULL, line_total INTEGER NOT NULL,
  line_vat INTEGER NOT NULL, line_net INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS rate_limits(key TEXT PRIMARY KEY, n INTEGER NOT NULL, reset INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS branches(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS stock_levels(
  product_id INTEGER NOT NULL, branch_id INTEGER NOT NULL, qty INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(product_id, branch_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS stock_moves(
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, product_id INTEGER NOT NULL,
  branch_id INTEGER NOT NULL DEFAULT 1, qty INTEGER NOT NULL, kind TEXT NOT NULL,
  ref TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', employee TEXT NOT NULL DEFAULT '',
  balance INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS customers(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', tax_no TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '', balance INTEGER NOT NULL DEFAULT 0, credit_limit INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS suppliers(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', tax_no TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '', balance INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS purchases(
  id INTEGER PRIMARY KEY AUTOINCREMENT, number TEXT NOT NULL, supplier_id INTEGER, ts INTEGER NOT NULL,
  total INTEGER NOT NULL, vat INTEGER NOT NULL DEFAULT 0, net INTEGER NOT NULL DEFAULT 0,
  paid INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'received', note TEXT NOT NULL DEFAULT '',
  branch_id INTEGER NOT NULL DEFAULT 1, employee TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS purchase_items(
  id INTEGER PRIMARY KEY AUTOINCREMENT, purchase_id INTEGER NOT NULL, product_id INTEGER,
  name TEXT NOT NULL DEFAULT '', qty INTEGER NOT NULL, cost INTEGER NOT NULL, line_total INTEGER NOT NULL,
  line_vat INTEGER NOT NULL DEFAULT 0, line_net INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS purchase_payments(
  id INTEGER PRIMARY KEY AUTOINCREMENT, purchase_id INTEGER NOT NULL, ts INTEGER NOT NULL,
  amount INTEGER NOT NULL, method TEXT NOT NULL DEFAULT 'cash', note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS expenses(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, category TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL, amount INTEGER NOT NULL, vat INTEGER NOT NULL DEFAULT 0,
  payment TEXT NOT NULL DEFAULT 'cash', branch_id INTEGER NOT NULL DEFAULT 1,
  employee TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', attachment TEXT NOT NULL DEFAULT '',
  session_id INTEGER
);
CREATE TABLE IF NOT EXISTS cash_sessions(
  id INTEGER PRIMARY KEY AUTOINCREMENT, register TEXT NOT NULL DEFAULT 'main', branch_id INTEGER NOT NULL DEFAULT 1,
  employee TEXT NOT NULL DEFAULT '', opened_at INTEGER NOT NULL, closed_at INTEGER,
  opening INTEGER NOT NULL DEFAULT 0, counted INTEGER, expected INTEGER, difference INTEGER,
  status TEXT NOT NULL DEFAULT 'open', note TEXT NOT NULL DEFAULT '', closed_by TEXT NOT NULL DEFAULT '',
  reopened_at INTEGER, reopen_reason TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS cash_moves(
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER, ts INTEGER NOT NULL, kind TEXT NOT NULL,
  amount INTEGER NOT NULL, reason TEXT NOT NULL DEFAULT '', employee TEXT NOT NULL DEFAULT '',
  ref TEXT NOT NULL DEFAULT '', branch_id INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS payments(
  id INTEGER PRIMARY KEY AUTOINCREMENT, sale_id INTEGER NOT NULL, method TEXT NOT NULL,
  amount INTEGER NOT NULL, ref TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS returns(
  id INTEGER PRIMARY KEY AUTOINCREMENT, number TEXT NOT NULL, sale_id INTEGER, ts INTEGER NOT NULL,
  customer_id INTEGER, total INTEGER NOT NULL, vat INTEGER NOT NULL DEFAULT 0, net INTEGER NOT NULL DEFAULT 0,
  refund_method TEXT NOT NULL DEFAULT 'cash', reason TEXT NOT NULL DEFAULT '',
  employee TEXT NOT NULL DEFAULT '', branch_id INTEGER NOT NULL DEFAULT 1, session_id INTEGER
);
CREATE TABLE IF NOT EXISTS return_items(
  id INTEGER PRIMARY KEY AUTOINCREMENT, return_id INTEGER NOT NULL, product_id INTEGER,
  name_ar TEXT NOT NULL DEFAULT '', name_en TEXT NOT NULL DEFAULT '', qty INTEGER NOT NULL,
  price INTEGER NOT NULL, line_total INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS employees(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'cashier',
  pin_hash TEXT NOT NULL DEFAULT '', permissions TEXT NOT NULL DEFAULT '', branch_id INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS audit_log(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, actor TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL, entity TEXT NOT NULL DEFAULT '', entity_id TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '', branch_id INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS change_requests(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, kind TEXT NOT NULL, target_id INTEGER,
  label TEXT NOT NULL DEFAULT '', requested_by TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending',
  decided_at INTEGER
);
CREATE TABLE IF NOT EXISTS pending_restores(
  request_id INTEGER PRIMARY KEY, payload TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settlements(
  day TEXT NOT NULL, method TEXT NOT NULL DEFAULT 'card', amount INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(day, method)
);
CREATE TABLE IF NOT EXISTS held_carts(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, employee TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '', payload TEXT NOT NULL, branch_id INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS alerts(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'warn', title TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '',
  branch_id INTEGER NOT NULL DEFAULT 1, ref TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'unread', read_at INTEGER
);
CREATE TABLE IF NOT EXISTS cash_handovers(
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL, ts INTEGER NOT NULL,
  from_employee TEXT NOT NULL DEFAULT '', to_employee TEXT NOT NULL DEFAULT '',
  counted INTEGER NOT NULL DEFAULT 0, expected INTEGER NOT NULL DEFAULT 0, difference INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '', branch_id INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS printers(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, transport TEXT NOT NULL DEFAULT 'agent',
  host TEXT NOT NULL DEFAULT '', port INTEGER NOT NULL DEFAULT 0, manufacturer TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '', branch_id INTEGER NOT NULL DEFAULT 1, terminal TEXT NOT NULL DEFAULT '',
  paper_width TEXT NOT NULL DEFAULT '80', copies INTEGER NOT NULL DEFAULT 1, autocut INTEGER NOT NULL DEFAULT 1,
  encoding TEXT NOT NULL DEFAULT 'cp1256', arabic INTEGER NOT NULL DEFAULT 1, drawer INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1,
  last_status TEXT NOT NULL DEFAULT '', last_ok_at INTEGER, last_error TEXT NOT NULL DEFAULT '', last_error_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS print_jobs(
  id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL, ts INTEGER NOT NULL, type TEXT NOT NULL DEFAULT 'receipt',
  printer_id INTEGER, printer_name TEXT NOT NULL DEFAULT '', sale_id INTEGER, status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL DEFAULT '{}', error TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '', branch_id INTEGER NOT NULL DEFAULT 1, completed_at INTEGER, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS cloud_summaries(
  day TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, payload TEXT NOT NULL
);
`;

const DEFAULT_SETTINGS = {
  seller: {
    name: 'SnS POS', vat: '', address: '', street: '', building: '', district: '', city: '', postal: '', logo: '',
    crn: '', branch_name: '', website: '',
  },
  store: {
    phone: '', email: '', currency: 'SAR', currency_decimals: 2, quantity_decimals: 2,
    allow_negative: false, expiry_alert: true, allow_loss: false, show_profit: false, merge_returns: false,
    vat_included: true, vat_enabled: true, vat_rate: 15, timezone: 'Asia/Riyadh', credit_sales: true, receipts_per_sale: 1,
    offline_enabled: true, offline_cash_only: true,
  },
  alerts: {
    low_stock: true, payment_failed: true, printer_failed: true, unusual_discount: true,
    excessive_refund: true, register_discrepancy: true, discount_pct: 15, refund_amount: 50000,
    refund_count: 3, cash_diff: 2000,
  },
  receipt: {
    header_ar: 'أهلاً بكم', header_en: 'Welcome',
    footer_ar: 'شكراً لزيارتكم', footer_en: 'Thank you for visiting',
    show_logo: true, width: '80', font: 'm', lang: 'auto', show_hijri: true, show_vat_lines: true, auto_print: true,
    layout: 'classic', logo_pos: 'center', align: 'center', spacing: 'normal', show_cashier: true,
    show_customer: false, show_branch: true, show_vat_no: true, show_crn: false, show_address: true,
    show_phone: true, show_email: false, show_item_sku: false, show_payment: true, show_barcode: false,
    phone: '', thank_you_ar: '', thank_you_en: '',
  },
  prefix: 'SNS',
};

const DEFAULT_TENANT = 'sns';
// Stores can never delete or reset their own data. They file a request and the platform admin decides.
const APPROVAL_REQUIRED = { status: 403, code: 'approval_required', message: 'Restoring or resetting account data needs approval. Submit a request to the administrator.' };
const REQUEST_KINDS = ['reset_account', 'restore'];
const FEATURE_DEFS = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'pos', label: 'Point of sale' },
  { key: 'inventory', label: 'Products and inventory' },
  { key: 'sales', label: 'Sales and returns' },
  { key: 'settings', label: 'Settings and receipts' },
  { key: 'zatca', label: 'ZATCA Phase 2 (e-invoicing)', defaultOff: true },
];
const FEATURE_KEYS = FEATURE_DEFS.map((f) => f.key);
const DEFAULT_FEATURE_KEYS = FEATURE_DEFS.filter((f) => !f.defaultOff).map((f) => f.key);

// Permissions are additive per employee. Roles are presets the owner can adjust.
const PERMISSIONS = [
  'pos.use', 'sales.discount', 'sales.return', 'sales.void', 'customers.balance', 'products.manage',
  'inventory.adjust', 'inventory.transfer', 'purchases.manage', 'expenses.manage', 'cash.withdraw',
  'reports.view', 'register.close', 'register.reopen', 'settings.manage', 'employees.manage', 'audit.view',
];
const ROLE_DEFS = {
  owner: PERMISSIONS.slice(),
  admin: PERMISSIONS.filter((p) => p !== 'settings.manage'),
  manager: ['pos.use', 'sales.discount', 'sales.return', 'sales.void', 'customers.balance', 'products.manage',
    'inventory.adjust', 'inventory.transfer', 'purchases.manage', 'expenses.manage', 'cash.withdraw',
    'reports.view', 'register.close', 'register.reopen', 'audit.view'],
  cashier: ['pos.use', 'reports.view'],
  inventory: ['pos.use', 'products.manage', 'inventory.adjust', 'inventory.transfer', 'reports.view'],
  accountant: ['reports.view', 'purchases.manage', 'expenses.manage', 'customers.balance', 'audit.view'],
};

function cleanPermissions(role, raw) {
  if (raw === undefined || raw === null || raw === '') return ROLE_DEFS[role] || ROLE_DEFS.cashier;
  const list = Array.isArray(raw) ? raw : [];
  return [...new Set(list.filter((p) => PERMISSIONS.includes(p)))];
}

function tenantFeatures(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  try {
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return null;
    return list.filter((key) => FEATURE_KEYS.includes(key));
  } catch { return null; }
}

function cleanFeatureList(value) {
  if (value === undefined) return DEFAULT_FEATURE_KEYS.slice();
  const list = Array.isArray(value) ? value : [];
  return [...new Set(list.filter((key) => FEATURE_KEYS.includes(key)))];
}

// Tenant lookup is on the hot path: every store API request and every store
// page needs it. Keep a short-lived copy per Worker isolate so the Platform
// Durable Object is not woken and charged row reads for every request.
// Admin changes clear this cache in the same isolate; other isolates pick the
// change up when the entry expires.
const TENANT_CACHE_TTL = 30_000;
const TENANT_MISS_TTL = 5_000;
const tenantCache = new Map();

// Temporary read diagnostics. Off by default. Enable with the Worker variable
// DIAG_LOG=1 (wrangler dev --var DIAG_LOG:1 or the dashboard), or run locally
// on localhost. Each line is one JSON object starting with {"diag":"rows"}.
function diagEnabled(env, url) {
  if (env?.DIAG_LOG === '1') return true;
  return !!url && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(String(url.host || ''));
}
function diagLog(env, url, entry) {
  if (!diagEnabled(env, url)) return;
  try { console.log(JSON.stringify({ diag: 'rows', ...entry })); } catch { /* logging must never fail a request */ }
}
function clearTenantCache() { tenantCache.clear(); }

async function resolveTenantCached(env, slug) {
  const key = String(slug || '');
  const now = Date.now();
  const hit = tenantCache.get(key);
  if (hit && hit.exp > now) return { tenant: hit.tenant, cache_hit: true, rows: 0, queries: 0 };
  const platform = env.PLATFORM.get(env.PLATFORM.idFromName('platform'));
  let tenant = null;
  let rows = 0;
  let queries = 0;
  try {
    const res = await platform.resolveTenantDiag(key);
    tenant = res?.tenant || null;
    rows = Number(res?.rows) || 0;
    queries = Number(res?.queries) || 0;
  } catch {
    // Plain RPC keeps a mixed rollout working if the Platform class is older.
    tenant = (await platform.resolveTenant(key)) || null;
    rows = 1;
    queries = 1;
  }
  tenantCache.set(key, { tenant, exp: now + (tenant ? TENANT_CACHE_TTL : TENANT_MISS_TTL) });
  if (tenantCache.size > 200) {
    for (const [k, v] of tenantCache) if (v.exp <= now) tenantCache.delete(k);
    if (tenantCache.size > 200) tenantCache.clear();
  }
  return { tenant, cache_hit: false, rows, queries };
}

let defaultResetChecked = false;
// Runs once per Worker isolate. The Platform object stores a marker, so the
// wipe happens exactly once per deployment, not on every cold start.
async function ensureDefaultReset(env) {
  if (defaultResetChecked || !env?.PLATFORM) return;
  defaultResetChecked = true;
  try {
    const stub = env.PLATFORM.get(env.PLATFORM.idFromName('platform'));
    const result = await stub.resetDefaultAccount();
    if (result && result.reset) clearTenantCache();
  } catch (e) {
    // Retry on the next request unless an older Platform class is still live.
    if (!/does not implement/i.test(String(e?.message || e))) defaultResetChecked = false;
    console.error('Default reset check failed', e?.message || e);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === '/healthz') return new Response('ok', { headers: { 'content-type': 'text/plain' } });
    await ensureDefaultReset(env);

    if (path === '/admin' || path === '/admin/') {
      const asset = new URL('/admin.html', url);
      return env.ASSETS.fetch(new Request(asset.toString(), request));
    }
    // Public installer download page. Files come from GitHub Releases, not Cloudflare storage.
    if (path === '/download' || path === '/download/') {
      const asset = new URL('/download.html', url);
      return env.ASSETS.fetch(new Request(asset.toString(), request));
    }
    if (path.startsWith('/api/admin/')) {
      const stub = env.PLATFORM.get(env.PLATFORM.idFromName('platform'));
      const started = Date.now();
      const response = await stub.fetch(request);
      // Platform admin writes can change a store's features, plan, active flag
      // or subscription end date. Drop the local copy right away.
      const mutating = request.method !== 'GET' && request.method !== 'HEAD';
      if (mutating && response.ok && path !== '/api/admin/login' && path !== '/api/admin/logout' && path !== '/api/admin/account' && path !== '/api/admin/setup') clearTenantCache();
      diagLog(env, url, { scope: 'worker.admin', route: `${request.method} ${path.replace(/\/\d+/g, '/:id')}`, ms: Date.now() - started, status: response.status });
      return response;
    }

    // Catalogue sync reads the cloud product database (D1) directly. Durable
    // Objects are not woken for routine product catalogue reads.
    const catalogRoute = /^\/api\/(?:s\/([a-z0-9][a-z0-9-]{1,40})\/)?catalog\/(sync|status)$/.exec(path);
    if (catalogRoute && request.method === 'GET' && env.CATALOG) {
      const slug = catalogRoute[1] || DEFAULT_TENANT;
      const started = Date.now();
      const response = await catalogRead(env, request, url, slug, catalogRoute[2]);
      diagLog(env, url, { scope: 'worker.catalog', route: `GET catalog/${catalogRoute[2]}`, slug, ms: Date.now() - started, status: response.status });
      return response;
    }
    const tenantApi = /^\/api\/s\/([a-z0-9][a-z0-9-]{1,40})(\/.*)?$/.exec(path);
    if (tenantApi) {
      return tenantRequest(env, request, url, tenantApi[1], `/api${tenantApi[2] || ''}`);
    }
    if (path.startsWith('/api/')) {
      return tenantRequest(env, request, url, DEFAULT_TENANT, path);
    }
    const tenantPage = /^\/s\/([a-z0-9][a-z0-9-]{1,40})(\/.*)?$/.exec(path);
    if (tenantPage) {
      const started = Date.now();
      const { tenant, cache_hit: cacheHit, rows, queries } = await resolveTenantCached(env, tenantPage[1]);
      diagLog(env, url, { scope: 'worker.page', route: '/s/:slug', slug: tenantPage[1], tenant_cache: cacheHit ? 'hit' : 'miss', platform_rows: rows, platform_queries: queries, ms: Date.now() - started });
      if (!tenant) return friendlyPage("We couldn't find this store", 'Check the store link your provider gave you, or contact support.');
      if (!tenant.active || subscriptionExpired(tenant))
        return friendlyPage("We couldn't verify your subscription", 'Check your internet connection or contact support. Your existing sales stay saved on this computer.');
      const asset = new URL('/index.html', url);
      return env.ASSETS.fetch(new Request(asset.toString(), request));
    }
    return env.ASSETS.fetch(request);
  },
  async scheduled(event, env, ctx) {
    try { await runScheduledBackups(env); } catch (e) { console.error('Scheduled backup failed', e?.message || e); }
  },
};

async function runScheduledBackups(env) {
  const db = env.CATALOG;
  if (!db) return;
  const tenants = (await db.prepare('SELECT tenant_slug, version, product_count FROM catalog_state').all()).results || [];
  for (const t of tenants) {
    if (!t.tenant_slug || !t.product_count) continue;
    const last = await db.prepare('SELECT product_version FROM catalog_backups WHERE tenant_slug=? ORDER BY created_at DESC LIMIT 1').bind(t.tenant_slug).first();
    if (last && Number(last.product_version) === Number(t.version)) continue;
    const rows = (await db.prepare('SELECT product_id, data FROM catalog_products WHERE tenant_slug=?').bind(t.tenant_slug).all()).results || [];
    const products = rows.map((r) => { let d = {}; try { d = JSON.parse(r.data || '{}'); } catch {} return { id: Number(r.product_id), ...d }; }).sort((a, b) => a.id - b.id);
    const canonical = JSON.stringify(products);
    const hash = await sha(canonical);
    const id = `b${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
    const now = Date.now();
    await db.prepare('INSERT INTO catalog_backups(tenant_slug,id,created_at,product_version,product_count,sha256,data) VALUES(?,?,?,?,?,?,?)')
      .bind(t.tenant_slug, id, now, Number(t.version), products.length, hash, canonical).run();
    const old = (await db.prepare('SELECT id FROM catalog_backups WHERE tenant_slug=? ORDER BY created_at DESC LIMIT 100 OFFSET 10').bind(t.tenant_slug).all()).results || [];
    for (const o of old) await db.prepare('DELETE FROM catalog_backups WHERE tenant_slug=? AND id=?').bind(t.tenant_slug, o.id).run();
  }
}

function friendlyPage(title, message) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>SnS POS</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#F7F7F3;color:#0E2B2D;font:16px/1.6 system-ui,Segoe UI,Arial,sans-serif}.card{max-width:440px;margin:20px;padding:34px 30px;background:#fff;border:1px solid #e4e0d5;border-radius:18px;text-align:center;box-shadow:0 10px 30px rgba(14,43,45,.08)}img{width:120px;height:auto;margin-bottom:14px}h1{font-size:22px;margin:0 0 8px}p{margin:0 0 20px;color:#4b5b5c}button{font:inherit;font-weight:700;padding:12px 22px;border:0;border-radius:10px;background:#0E2B2D;color:#fff;cursor:pointer}</style></head><body><div class="card"><img src="/brand/social/sns-pos-stacked-800x470.png" alt="SnS POS"><h1>${title}</h1><p>${message}</p><button onclick="location.reload()">Try Again</button></div></body></html>`, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function apiFeature(method, path) {
  if (path === '/api/state' || path === '/api/login' || path === '/api/logout' || path === '/api/setup' || path === '/api/reset') return null;
  if (path.startsWith('/api/products')) {
    if (method === 'GET') return null;
    return 'inventory';
  }
  if (path === '/api/sales' && method === 'POST') return 'pos';
  if (path.startsWith('/api/sales')) return 'sales';
  if (path === '/api/report') return 'dashboard';
  if (path.startsWith('/api/settings')) return method === 'GET' ? null : 'settings';
  if (path === '/api/password' || path === '/api/backup') return 'settings';
  if (path.startsWith('/api/zatca')) return 'zatca';
  return null;
}

async function catalogDevice(env, request, slug) {
  const id = String(request.headers.get('x-device-id') || '');
  const token = String(request.headers.get('x-device-token') || '');
  if (!id || token.length < 32) return null;
  try {
    const row = await env.CATALOG.prepare('SELECT id, tenant_slug, revoked_at, last_seen_at, last_sync_version FROM devices WHERE id=? AND token_hash=?')
      .bind(id, await sha(token)).first();
    if (!row || row.tenant_slug !== slug || row.revoked_at) return null;
    return row;
  } catch { return null; }
}

async function catalogRead(env, request, url, slug, action) {
  const device = await catalogDevice(env, request, slug);
  if (!device) return json({ error: { code: 'device_required', message: 'This device is not registered or its access was removed. Sign in again to connect it.' } }, 401);
  const db = env.CATALOG;
  try {
    const state = await db.prepare('SELECT version, product_count FROM catalog_state WHERE tenant_slug=?').bind(slug).first();
    const version = Number(state?.version || 0);
    if (action === 'status') return json({ version, count: Number(state?.product_count || 0), device: device.id });
    const since = Math.max(0, Math.floor(Number(url.searchParams.get('since')) || 0));
    const limit = Math.min(1000, Math.max(1, Math.floor(Number(url.searchParams.get('limit')) || 500)));
    const rows = (await db.prepare('SELECT product_id, data, version, deleted FROM catalog_products WHERE tenant_slug=? AND version>? ORDER BY version ASC, product_id ASC LIMIT ?')
      .bind(slug, since, limit).all()).results || [];
    const products = [];
    const deleted = [];
    let next = since;
    for (const row of rows) {
      next = Math.max(next, Number(row.version) || 0);
      if (row.deleted) deleted.push(Number(row.product_id));
      else {
        try { products.push({ id: Number(row.product_id), ...JSON.parse(row.data) }); } catch { /* skip a damaged row, rebuild fixes it */ }
      }
    }
    const hasMore = rows.length === limit;
    // Device bookkeeping is skipped when nothing changed and the device was
    // seen recently. A quiet register polling with no catalogue changes then
    // costs zero D1 writes.
    const prevVersion = Number(device.last_sync_version || 0);
    const nextCursor = hasMore ? Math.min(next, version) : version;
    const advanced = hasMore || version !== prevVersion || nextCursor !== prevVersion;
    const stale = Date.now() - Number(device.last_seen_at || 0) > 10 * 60_000;
    if (advanced || stale) {
      try {
        await db.prepare('UPDATE devices SET last_seen_at=?, last_sync_version=? WHERE id=?')
          .bind(Date.now(), hasMore ? nextCursor : Math.max(prevVersion, version), device.id).run();
      } catch { /* last seen is optional */ }
    }
    return json({ version, since: next, has_more: hasMore, server_version: version, count: Number(state?.product_count || 0), products, deleted });
  } catch (e) {
    console.error('Catalog read failed', e?.message || e);
    return json({ error: { code: 'catalog_unavailable', message: 'The product catalogue is not available right now.' } }, 503);
  }
}

async function tenantRequest(env, request, url, slug, apiPath) {
  const started = Date.now();
  const { tenant, cache_hit: cacheHit, rows: platformRows, queries: platformQueries } = await resolveTenantCached(env, slug);
  let response;
  if (!tenant) response = json({ error: { code: 'not_found', message: 'Store not found.' } }, 404);
  else if (!tenant.active) response = json({ error: { code: 'store_inactive', message: 'This store is not active. Contact the platform owner.' } }, 403);
  else if (subscriptionExpired(tenant)) response = json({ error: { code: 'subscription_expired', message: 'This store subscription has ended. Contact the platform owner.' } }, 403);
  else {
    const features = tenantFeatures(tenant.features) ?? DEFAULT_FEATURE_KEYS.slice();
    const need = apiFeature(request.method, apiPath);
    if (need && !features.includes(need)) {
      response = json({ error: { code: 'feature_disabled', message: 'This feature is not enabled for this store.' } }, 403);
    } else {
      const target = new URL(request.url);
      target.pathname = apiPath;
      const headers = new Headers(request.headers);
      headers.set('x-tenant-features', features.join(','));
      headers.set('x-tenant-sub', tenant.sub_number || '');
      headers.set('x-tenant-slug', slug);
      headers.set('x-tenant-plan', encodeURIComponent(tenant.plan || ''));
      headers.set('x-tenant-expires', tenant.subscription_ends_at ? String(tenant.subscription_ends_at) : '');
      headers.set('x-tenant-category', encodeURIComponent(tenant.category || ''));
      const stub = env.POS.get(env.POS.idFromName(tenant.do_name));
      response = await stub.fetch(new Request(target.toString(), { method: request.method, headers, body: request.body, duplex: 'half' }));
    }
  }
  diagLog(env, url, {
    scope: 'worker.tenant', route: `${request.method} ${apiPath.replace(/\/\d+/g, '/:id')}`, slug,
    tenant_cache: cacheHit ? 'hit' : 'miss', platform_rows: platformRows, platform_queries: platformQueries,
    ms: Date.now() - started, status: response.status,
  });
  return response;
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } });
const b64ToBytes = (b64) => {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const b64Utf8 = (text) => {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};
const bad = (status, code, message) => json({ error: { code, message } }, status);
const sha = async (text) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
};
const same = (a, b) => {
  const x = new TextEncoder().encode(String(a)), y = new TextEncoder().encode(String(b));
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
};

// Bump this when the store schema or a one-time data fix changes. Cold starts
// must not re-run CREATE / ALTER / index checks or the stock_levels backfill:
// that backfill scans every product row on every wake.
const POS_SCHEMA_VERSION = 4;

export class Pos extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this._rawSql = ctx.storage.sql;
    this.sql = this._meteredSql(this._rawSql);
    this._startedAt = Date.now();
    this.mem = new Map();
    this.metrics = new Map();
    this._metric = null;
    this._totals = { queries: 0, rows_read: 0, rows_written: 0, requests: 0 };
    this.cacheHits = 0;
    this.cacheMisses = 0;
    this._persistedKeys = new Map();
    this._tenantSlug = null;
    // Catalogue changes are tracked per request context (see fetch), so two
    // overlapping requests can never steal or clear each other's dirty ids.
    this._catalogCtx = { ids: new Set(), removed: new Set(), all: false, membership: false };
    Object.defineProperties(this, {
      _catalogIds: { get: () => this._catalogCtx.ids, set: (v) => { this._catalogCtx.ids = v; } },
      _catalogRemoved: { get: () => this._catalogCtx.removed, set: (v) => { this._catalogCtx.removed = v; } },
      _catalogAll: { get: () => this._catalogCtx.all, set: (v) => { this._catalogCtx.all = !!v; } },
      _catalogMembership: { get: () => this._catalogCtx.membership, set: (v) => { this._catalogCtx.membership = !!v; } },
    });
    this._pendingCatalogIds = new Set();
    this._pendingCatalogRemoved = new Set();
    this._pendingCatalogAll = false;
    this._pendingCatalogMembership = false;
    this._catalogDrain = Promise.resolve();
    this._catalogDirtyLoaded = false;
    this._catalogDirtyPersisted = false;
    ctx.blockConcurrencyWhile(() => {
      let version = 0;
      try { version = Number(this.getSetting('schema_version')) || 0; } catch { /* brand-new database: settings does not exist yet */ }
      if (version >= POS_SCHEMA_VERSION) return;
      this.sql.exec(SCHEMA);
      const cols = this.sql.exec('PRAGMA table_info(sales)').toArray().map((c) => c.name);
      for (const [col, type] of [
        ['zatca_icv', 'INTEGER'], ['zatca_pih', 'TEXT'], ['zatca_hash', 'TEXT'],
        ['zatca_xml', 'TEXT'], ['zatca_status', 'TEXT'], ['zatca_reported_at', 'INTEGER'], ['zatca_report', 'TEXT'],
        ['client_ref', 'TEXT'],
      ]) if (!cols.includes(col)) this.sql.exec(`ALTER TABLE sales ADD COLUMN ${col} ${type}`);
      const pcols = this.sql.exec('PRAGMA table_info(products)').toArray().map((c) => c.name);
      if (!pcols.includes('cafe_id')) this.sql.exec('ALTER TABLE products ADD COLUMN cafe_id INTEGER');
      if (!pcols.includes('image')) this.sql.exec("ALTER TABLE products ADD COLUMN image TEXT NOT NULL DEFAULT ''");
      if (!pcols.includes('barcode')) this.sql.exec("ALTER TABLE products ADD COLUMN barcode TEXT NOT NULL DEFAULT ''");
      if (!pcols.includes('unit')) this.sql.exec("ALTER TABLE products ADD COLUMN unit TEXT NOT NULL DEFAULT ''");
      if (!pcols.includes('cost')) this.sql.exec('ALTER TABLE products ADD COLUMN cost INTEGER NOT NULL DEFAULT 0');
      if (!pcols.includes('expiry')) this.sql.exec("ALTER TABLE products ADD COLUMN expiry TEXT NOT NULL DEFAULT ''");
      if (!pcols.includes('stop_sale')) this.sql.exec('ALTER TABLE products ADD COLUMN stop_sale INTEGER NOT NULL DEFAULT 0');
      if (!pcols.includes('note')) this.sql.exec("ALTER TABLE products ADD COLUMN note TEXT NOT NULL DEFAULT ''");
      if (!pcols.includes('discount')) this.sql.exec('ALTER TABLE products ADD COLUMN discount INTEGER NOT NULL DEFAULT 0');
      if (!pcols.includes('tax')) this.sql.exec('ALTER TABLE products ADD COLUMN tax INTEGER NOT NULL DEFAULT 15');
      for (const [col, type] of [
        ['wholesale', 'INTEGER NOT NULL DEFAULT 0'], ['description', "TEXT NOT NULL DEFAULT ''"],
        ['supplier_id', 'INTEGER'], ['parent_id', 'INTEGER'], ['variant_label', "TEXT NOT NULL DEFAULT ''"],
        ['sku', "TEXT NOT NULL DEFAULT ''"],
      ]) if (!pcols.includes(col)) this.sql.exec(`ALTER TABLE products ADD COLUMN ${col} ${type}`);
      const scols = this.sql.exec('PRAGMA table_info(sales)').toArray().map((c) => c.name);
      for (const [col, type] of [
        ['kind', "TEXT NOT NULL DEFAULT 'sale'"], ['customer_id', 'INTEGER'], ['branch_id', 'INTEGER NOT NULL DEFAULT 1'],
        ['session_id', 'INTEGER'], ['employee', "TEXT NOT NULL DEFAULT ''"], ['paid', 'INTEGER NOT NULL DEFAULT 0'],
        ['change_due', 'INTEGER NOT NULL DEFAULT 0'], ['note', "TEXT NOT NULL DEFAULT ''"],
      ]) if (!scols.includes(col)) this.sql.exec(`ALTER TABLE sales ADD COLUMN ${col} ${type}`);
      const sic = this.sql.exec('PRAGMA table_info(sale_items)').toArray().map((c) => c.name);
      if (!sic.includes('cost')) this.sql.exec('ALTER TABLE sale_items ADD COLUMN cost INTEGER NOT NULL DEFAULT 0');
      if (!sic.includes('note')) this.sql.exec("ALTER TABLE sale_items ADD COLUMN note TEXT NOT NULL DEFAULT ''");
      const secols = this.sql.exec('PRAGMA table_info(sessions)').toArray().map((c) => c.name);
      for (const [col, type] of [['employee_id', 'INTEGER'], ['role', "TEXT NOT NULL DEFAULT 'owner'"]])
        if (!secols.includes(col)) this.sql.exec(`ALTER TABLE sessions ADD COLUMN ${col} ${type}`);
      try { this.sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_client_ref ON sales(client_ref) WHERE client_ref IS NOT NULL AND client_ref <> ''"); }
      catch {
        // Older databases can contain duplicate client references from before the
        // reference was stored atomically. Keep a lookup index; duplicates need review.
        try { this.sql.exec("CREATE INDEX IF NOT EXISTS idx_sales_client_ref_lookup ON sales(client_ref) WHERE client_ref IS NOT NULL AND client_ref <> ''"); } catch { /* keep booting */ }
      }
      // Indexes for the real access paths: catalogue lookup/paging, checkout history,
      // reports and dashboards. Each one backs a filter or sort that runs often.
      for (const sql of [
        `CREATE TABLE IF NOT EXISTS low_stock_index(
           branch_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
           name_ar TEXT NOT NULL DEFAULT '', name_en TEXT NOT NULL DEFAULT '',
           low_stock INTEGER NOT NULL DEFAULT 0, stock REAL NOT NULL DEFAULT 0,
           PRIMARY KEY(branch_id, product_id)) WITHOUT ROWID`,
        "CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode) WHERE barcode <> ''",
        "CREATE INDEX IF NOT EXISTS idx_products_sku ON products(sku) WHERE sku <> ''",
        "CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id)",
        "CREATE INDEX IF NOT EXISTS idx_sales_branch_ts ON sales(branch_id, ts)",
        "CREATE INDEX IF NOT EXISTS idx_sales_branch_status_ts ON sales(branch_id, status, kind, ts)",
        "CREATE INDEX IF NOT EXISTS idx_sales_ts ON sales(ts)",
        "CREATE INDEX IF NOT EXISTS idx_returns_branch_ts ON returns(branch_id, ts)",
        "CREATE INDEX IF NOT EXISTS idx_return_items_return ON return_items(return_id)",
        "CREATE INDEX IF NOT EXISTS idx_expenses_branch_ts ON expenses(branch_id, ts)",
        "CREATE INDEX IF NOT EXISTS idx_stock_moves_product ON stock_moves(product_id, branch_id)",
        "CREATE INDEX IF NOT EXISTS idx_purchases_ts ON purchases(ts)",
        "CREATE INDEX IF NOT EXISTS idx_purchases_supplier ON purchases(supplier_id, ts)",
        "CREATE INDEX IF NOT EXISTS idx_purchase_items_purchase ON purchase_items(purchase_id)",
        "CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts)",
        "CREATE INDEX IF NOT EXISTS idx_alerts_branch ON alerts(branch_id, id)",
        "CREATE INDEX IF NOT EXISTS idx_cash_sessions_branch_status ON cash_sessions(branch_id, status, opened_at)",
        "CREATE INDEX IF NOT EXISTS idx_cash_moves_session ON cash_moves(session_id)",
        "CREATE INDEX IF NOT EXISTS idx_payments_sale ON payments(sale_id)",
        "CREATE INDEX IF NOT EXISTS idx_print_jobs_status ON print_jobs(status, id)",
        "CREATE INDEX IF NOT EXISTS idx_change_requests_status ON change_requests(status, id)",
      ]) { try { this.sql.exec(sql); } catch { /* keep booting if an old index name is in use */ } }
      // schema v3: drop indexes that were duplicated, unused, or only added a
      // write to every sale / import line. Evidence: dev-tools/explain-indexes.mjs.
      for (const sql of [
        'DROP INDEX IF EXISTS idx_products_active_cat_name_en',
        'DROP INDEX IF EXISTS idx_products_active_cat_name_ar',
        'DROP INDEX IF EXISTS idx_products_active_price',
        'DROP INDEX IF EXISTS idx_products_active_supplier',
        'DROP INDEX IF EXISTS idx_products_active_unit',
        'DROP INDEX IF EXISTS idx_stock_levels_branch',
        'DROP INDEX IF EXISTS idx_sale_items_product',
        'DROP INDEX IF EXISTS idx_return_items_product',
        'DROP INDEX IF EXISTS idx_purchase_items_product',
        'DROP INDEX IF EXISTS idx_customers_customer',
        'DROP INDEX IF EXISTS idx_suppliers_supplier',
        // schema v4: server browse/sort indexes and the extra low-stock report
        // index are no longer created; remove them from existing databases.
        'DROP INDEX IF EXISTS idx_products_active_cat',
        'DROP INDEX IF EXISTS idx_products_active_name_en',
        'DROP INDEX IF EXISTS idx_products_active_name_ar',
        'DROP INDEX IF EXISTS idx_products_active_expiry',
        'DROP INDEX IF EXISTS idx_stock_moves_branch_ts',
        'DROP INDEX IF EXISTS idx_low_stock_branch_stock',
      ]) { try { this.sql.exec(sql); } catch { /* keep booting */ } }
      // schema v4: lean bulk-load structures. The browser keeps the full product
      // list locally, so the server only indexes real lookups (barcode, SKU).
      // Browse/sort indexes on active/category/name/expiry are dropped: they cost
      // one row write per product on every import and only speed up the server
      // fallback list. The stock level and low-stock tables become WITHOUT ROWID
      // (one write per row instead of table + primary-key index), and stock_moves
      // drops AUTOINCREMENT (no extra sqlite_sequence write per movement).
      const tableSql = (name) => this.one("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", name)?.sql || '';
      if (/\bAUTOINCREMENT\b/i.test(tableSql('products'))) {
        // Products no longer use AUTOINCREMENT: each insert was also updating
        // SQLite's sequence row, one extra row write per imported product.
        // Real sales/history still reference product ids; only an unused
        // highest id can be reused after a hard delete (archives keep ids).
        this.ctx.storage.transactionSync(() => {
          const cols = this.all('PRAGMA table_info(products)').map((c) => `"${c.name}"`).join(',');
          const newSql = tableSql('products')
            .replace(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["']?products["']?/i, 'CREATE TABLE products_v4')
            .replace(/\bAUTOINCREMENT\b/gi, '');
          this.sql.exec('DROP TABLE IF EXISTS products_v4');
          this.sql.exec(newSql);
          this.sql.exec(`INSERT INTO products_v4(${cols}) SELECT ${cols} FROM products`);
          this.sql.exec('DROP TABLE products');
          this.sql.exec('ALTER TABLE products_v4 RENAME TO products');
          this.sql.exec("CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode) WHERE barcode <> ''");
          this.sql.exec("CREATE INDEX IF NOT EXISTS idx_products_sku ON products(sku) WHERE sku <> ''");
        });
      }
      if (!/WITHOUT\s+ROWID/i.test(tableSql('stock_levels'))) {
        this.ctx.storage.transactionSync(() => {
          this.sql.exec('DROP TABLE IF EXISTS stock_levels_v4');
          this.sql.exec(`CREATE TABLE stock_levels_v4(
            product_id INTEGER NOT NULL, branch_id INTEGER NOT NULL, qty INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(product_id, branch_id)) WITHOUT ROWID`);
          this.sql.exec(`INSERT OR REPLACE INTO stock_levels_v4(product_id,branch_id,qty)
            SELECT product_id,branch_id,qty FROM stock_levels`);
          this.sql.exec('DROP TABLE stock_levels');
          this.sql.exec('ALTER TABLE stock_levels_v4 RENAME TO stock_levels');
        });
      }
      if (/\bAUTOINCREMENT\b/i.test(tableSql('stock_moves'))) {
        this.ctx.storage.transactionSync(() => {
          this.sql.exec('DROP TABLE IF EXISTS stock_moves_v4');
          this.sql.exec(`CREATE TABLE stock_moves_v4(
            id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, product_id INTEGER NOT NULL,
            branch_id INTEGER NOT NULL DEFAULT 1, qty INTEGER NOT NULL, kind TEXT NOT NULL,
            ref TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', employee TEXT NOT NULL DEFAULT '',
            balance INTEGER NOT NULL DEFAULT 0)`);
          this.sql.exec(`INSERT INTO stock_moves_v4(id,ts,product_id,branch_id,qty,kind,ref,note,employee,balance)
            SELECT id,ts,product_id,branch_id,qty,kind,ref,note,employee,balance FROM stock_moves`);
          this.sql.exec('DROP TABLE stock_moves');
          this.sql.exec('ALTER TABLE stock_moves_v4 RENAME TO stock_moves');
          this.sql.exec('CREATE INDEX IF NOT EXISTS idx_stock_moves_product ON stock_moves(product_id, branch_id)');
        });
      }
      if (!/WITHOUT\s+ROWID/i.test(tableSql('low_stock_index'))) {
        this.ctx.storage.transactionSync(() => {
          this.sql.exec('DROP TABLE IF EXISTS low_stock_index');
          this.sql.exec(`CREATE TABLE low_stock_index(
            branch_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
            name_ar TEXT NOT NULL DEFAULT '', name_en TEXT NOT NULL DEFAULT '',
            low_stock INTEGER NOT NULL DEFAULT 0, stock REAL NOT NULL DEFAULT 0,
            PRIMARY KEY(branch_id, product_id)) WITHOUT ROWID`);
          this.sql.exec("DELETE FROM settings WHERE key='low_stock_built'");
        });
      }
      // Full-text search for the product catalogue (barcode, SKU, names, variant).
      // External-content table: no duplicate product data is stored.
      try {
        this.sql.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS products_fts USING fts5(
          name_ar, name_en, barcode, sku, variant_label,
          content='products', content_rowid='id', tokenize='unicode61 remove_diacritics 2')`);
        this.createFtsTriggers();
        const hasProduct = !!this.one('SELECT 1 AS n FROM products LIMIT 1');
        if (hasProduct && !this.getSetting('fts_built')) {
          this.sql.exec("INSERT INTO products_fts(products_fts) VALUES('rebuild')");
          this.setSetting('fts_built', true);
        }
      } catch { /* search falls back to LIKE queries */ }
      if (!this.getSetting('low_stock_built')) {
        try { this.rebuildLowStockIndex(); this.setSetting('low_stock_built', true); } catch { /* rebuilt on next boot */ }
      }
      for (const [key, value] of Object.entries(DEFAULT_SETTINGS))
        this.sql.exec('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)', key, JSON.stringify(value));
      // The invoice barcode is opt-in. Existing tenants created by older builds
      // inherited an enabled default, so turn it off once and preserve later choices.
      if (!this.getSetting('receipt_barcode_defaulted')) {
        const savedReceipt = this.getSetting('receipt');
        if (savedReceipt && savedReceipt.show_barcode !== false)
          this.setSetting('receipt', { ...savedReceipt, show_barcode: false });
        this.setSetting('receipt_barcode_defaulted', true);
      }
      if (!this.one('SELECT id FROM branches LIMIT 1')) {
        const seller = { ...DEFAULT_SETTINGS.seller, ...this.getSetting('seller') };
        this.sql.exec('INSERT INTO branches(name,phone,address,active,created_at) VALUES(?,?,?,1,?)',
          seller.branch_name || seller.name || 'Main branch', seller.phone || '', seller.address || '', Date.now());
      }
      const branchId = this.one('SELECT id FROM branches ORDER BY id LIMIT 1').id;
      this.sql.exec('INSERT OR IGNORE INTO stock_levels(product_id,branch_id,qty) SELECT id,?,stock FROM products', branchId);
      this.scrubLegacyBranding();
      this.setSetting('schema_version', POS_SCHEMA_VERSION);
    });
  }
  scrubLegacyBranding() {
    const legacy = /farfalli|lmit/i;
    const seller = this.getSetting('seller');
    if (seller && legacy.test(String(seller.name || ''))) {
      this.setSetting('seller', { ...seller, name: DEFAULT_SETTINGS.seller.name });
    }
    const receipt = this.getSetting('receipt');
    if (receipt) {
      const next = { ...receipt };
      for (const key of ['header_ar', 'header_en', 'footer_ar', 'footer_en']) {
        if (legacy.test(String(next[key] || ''))) next[key] = DEFAULT_SETTINGS.receipt[key];
      }
      if (JSON.stringify(next) !== JSON.stringify(receipt)) this.setSetting('receipt', next);
    }
    // A phone number from an earlier store must never survive in a new account.
    const stale = /055717/;
    const sel = this.getSetting('seller'), sto = this.getSetting('store'), rec = this.getSetting('receipt');
    if (sel && stale.test(String(sel.phone || ''))) this.setSetting('seller', { ...sel, phone: '' });
    if (sto && stale.test(String(sto.phone || ''))) this.setSetting('store', { ...sto, phone: '' });
    if (rec && stale.test(String(rec.phone || ''))) this.setSetting('receipt', { ...rec, phone: '' });
    const prefix = this.getSetting('prefix');
    if (legacy.test(String(prefix || ''))) this.setSetting('prefix', DEFAULT_SETTINGS.prefix);
  }
  one(query, ...params) {
    const rows = this.sql.exec(query, ...params).toArray();
    return rows[0];
  }
  all(query, ...params) {
    return this.sql.exec(query, ...params).toArray();
  }
  // Every statement goes through one thin wrapper so the SQLite cursor
  // counters (rowsRead / rowsWritten) are added to in-memory metrics. The
  // wrapper never writes to the database and never changes query results.
  _meteredSql(raw) {
    return {
      exec: (query, ...params) => {
        const cursor = raw.exec(query, ...params);
        const rows = cursor && typeof cursor.toArray === 'function' ? cursor.toArray() : [];
        const reads = Number(cursor?.rowsRead) || 0;
        const writes = Number(cursor?.rowsWritten) || 0;
        const metric = this._metric;
        if (metric) {
          metric.queries += 1;
          metric.rows_read += reads;
          metric.rows_written += writes;
          if (writes > 0) metric.write_queries += 1;
          if (reads > metric.worst_rows_read) { metric.worst_rows_read = reads; metric.worst_query = this._fingerprint(query); }
        }
        const totals = this._totals;
        if (totals) { totals.queries += 1; totals.rows_read += reads; totals.rows_written += writes; }
        return { toArray: () => rows, rowsRead: reads, rowsWritten: writes };
      },
    };
  }
  _fingerprint(query) {
    return String(query || '').replace(/\s+/g, ' ').replace(/'[^']*'/g, '?').replace(/\b\d+\b/g, '?').slice(0, 180);
  }
  cacheGet(key, ttl, build, persist = false) {
    const now = Date.now();
    const hit = this.mem && this.mem.get(key);
    if (hit && hit.exp > now) { this.cacheHits += 1; return hit.val; }
    // Some cached answers scan the whole catalogue. A Durable Object can sleep
    // after a few idle seconds, which drops this.mem, so for those keep a copy
    // in the settings table too. One row read on wake instead of a full scan.
    if (persist) {
      const saved = this.getSetting(`pcache:${key}`);
      if (saved && saved.exp > now) {
        if (this.mem) {
          if (this.mem.size > 200) this.mem.clear();
          this.mem.set(key, { val: saved.val, exp: saved.exp });
        }
        this._persistedKeys?.set(key, saved.exp);
        this.cacheHits += 1;
        return saved.val;
      }
    }
    this.cacheMisses += 1;
    const val = build();
    if (this.mem) {
      if (this.mem.size > 200) this.mem.clear();
      this.mem.set(key, { val, exp: now + ttl });
    }
    if (persist) {
      this.setSetting(`pcache:${key}`, { val, exp: now + ttl });
      this._persistedKeys?.set(key, now + ttl);
    }
    return val;
  }
  cacheClear() {
    if (this.mem) this.mem.clear();
    this._persistedKeys?.clear();
    try { this.sql.exec("DELETE FROM settings WHERE key LIKE 'pcache:%'"); } catch { /* keep going */ }
  }
  cacheDrop(prefixes) {
    if (this.mem) for (const key of [...this.mem.keys()]) if (prefixes.some((p) => key.startsWith(p))) this.mem.delete(key);
    // Also remove persisted copies this object knows about, so a later wake
    // cannot serve a value that was already invalidated.
    if (this._persistedKeys) {
      for (const key of [...this._persistedKeys.keys()]) {
        if (!prefixes.some((p) => key.startsWith(p))) continue;
        this._persistedKeys.delete(key);
        try { this.sql.exec('DELETE FROM settings WHERE key=?', `pcache:${key}`); } catch { /* keep going */ }
      }
    }
  }
  branchCount() {
    return Number(this.cacheGet('branches:count', 60_000, () => Number(this.one('SELECT COUNT(*) AS n FROM branches')?.n || 0))) || 0;
  }
  createFtsTriggers() {
    // Replace the update trigger so older databases pick up the WHEN guard:
    // an UPDATE that sets the name/barcode columns to their existing values
    // (price edit, stock edit, import update) must not rewrite the FTS index.
    this.sql.exec('DROP TRIGGER IF EXISTS products_fts_au');
    for (const sql of [
      `CREATE TRIGGER IF NOT EXISTS products_fts_ai AFTER INSERT ON products BEGIN
         INSERT INTO products_fts(rowid,name_ar,name_en,barcode,sku,variant_label)
         VALUES(new.id,new.name_ar,new.name_en,new.barcode,new.sku,new.variant_label); END`,
      `CREATE TRIGGER IF NOT EXISTS products_fts_ad AFTER DELETE ON products BEGIN
         INSERT INTO products_fts(products_fts,rowid,name_ar,name_en,barcode,sku,variant_label)
         VALUES('delete',old.id,old.name_ar,old.name_en,old.barcode,old.sku,old.variant_label); END`,
      `CREATE TRIGGER IF NOT EXISTS products_fts_au AFTER UPDATE OF name_ar,name_en,barcode,sku,variant_label ON products
         WHEN old.name_ar IS NOT new.name_ar OR old.name_en IS NOT new.name_en
           OR old.barcode IS NOT new.barcode OR old.sku IS NOT new.sku
           OR old.variant_label IS NOT new.variant_label
         BEGIN
           INSERT INTO products_fts(products_fts,rowid,name_ar,name_en,barcode,sku,variant_label)
           VALUES('delete',old.id,old.name_ar,old.name_en,old.barcode,old.sku,old.variant_label);
           INSERT INTO products_fts(rowid,name_ar,name_en,barcode,sku,variant_label)
           VALUES(new.id,new.name_ar,new.name_en,new.barcode,new.sku,new.variant_label); END`,
    ]) this.sql.exec(sql);
  }
  // Bulk imports drop the FTS triggers, write rows, then rebuild the index once
  // and put the triggers back. If the import fails its transaction rolls back,
  // which also restores the triggers.
  ftsDefer() {
    this._ftsDeferred = false;
    try {
      this.sql.exec('DROP TRIGGER IF EXISTS products_fts_ai');
      this.sql.exec('DROP TRIGGER IF EXISTS products_fts_au');
      this.sql.exec('DROP TRIGGER IF EXISTS products_fts_ad');
      this._ftsDeferred = true;
    } catch { this._ftsDeferred = false; }
  }
  ftsRestore(rebuild = true) {
    if (!this._ftsDeferred) return;
    this._ftsDeferred = false;
    if (rebuild) {
      try { this.sql.exec("INSERT INTO products_fts(products_fts) VALUES('rebuild')"); } catch { /* search falls back to LIKE */ }
    }
    try { this.createFtsTriggers(); } catch { /* next schema bump recreates the triggers */ }
  }
  rebuildLowStockIndex() {
    this.sql.exec('DELETE FROM low_stock_index');
    this.sql.exec(`INSERT OR REPLACE INTO low_stock_index(branch_id,product_id,name_ar,name_en,low_stock,stock)
      SELECT b.id,p.id,p.name_ar,p.name_en,p.low_stock,COALESCE(sl.qty,p.stock)
      FROM products p CROSS JOIN branches b
      LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=b.id
      WHERE p.active=1 AND b.active=1 AND COALESCE(sl.qty,p.stock)<=p.low_stock`);
  }
  // Refresh low-stock rows only for the products touched by a bulk import.
  // A full rebuild after every 1,500-row chunk rewrites every earlier low row
  // again; this touches only the new/changed products.
  refreshLowStockFor(ids) {
    const unique = [...new Set(ids)].map(Number).filter((id) => Number.isInteger(id) && id > 0);
    // Durable Object SQLite allows fewer bound variables per statement, so
    // refresh in small groups (90 ids) instead of one huge IN list.
    for (let i = 0; i < unique.length; i += 90) {
      const chunk = unique.slice(i, i + 90);
      const ph = chunk.map(() => '?').join(',');
      this.sql.exec(`DELETE FROM low_stock_index WHERE product_id IN (${ph})`, ...chunk);
      this.sql.exec(`INSERT OR REPLACE INTO low_stock_index(branch_id,product_id,name_ar,name_en,low_stock,stock)
        SELECT b.id,p.id,p.name_ar,p.name_en,p.low_stock,COALESCE(sl.qty,p.stock)
        FROM products p CROSS JOIN branches b
        LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=b.id
        WHERE p.id IN (${ph}) AND p.active=1 AND b.active=1 AND COALESCE(sl.qty,p.stock)<=p.low_stock`, ...chunk);
    }
  }
  lowStockRefresh(productId) {
    this.sql.exec('DELETE FROM low_stock_index WHERE product_id=?', productId);
    const p = this.one('SELECT id,name_ar,name_en,low_stock,active FROM products WHERE id=?', productId);
    if (!p || !p.active) return;
    for (const b of this.all('SELECT id FROM branches WHERE active=1')) {
      const qty = this.stockAt(productId, b.id);
      if (qty <= p.low_stock) {
        this.sql.exec('INSERT OR REPLACE INTO low_stock_index(branch_id,product_id,name_ar,name_en,low_stock,stock) VALUES(?,?,?,?,?,?)',
          b.id, p.id, p.name_ar, p.name_en, p.low_stock, qty);
      }
    }
  }
  run(query, ...params) {
    // RETURNING id saves the extra SELECT last_insert_rowid() statement.
    const rows = this.sql.exec(`${query} RETURNING id`, ...params).toArray();
    return rows[0]?.id;
  }
  // Insert backup rows into a table, using only the columns the table has.
  restoreRows(table, rows) {
    if (!Array.isArray(rows) || !rows.length) return 0;
    const columns = this.all(`PRAGMA table_info(${table})`).map((c) => c.name);
    let inserted = 0;
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const use = columns.filter((c) => row[c] !== undefined && row[c] !== null);
      if (!use.length) continue;
      this.sql.exec(`INSERT INTO ${table}(${use.join(',')}) VALUES(${use.map(() => '?').join(',')})`,
        ...use.map((c) => row[c]));
      inserted++;
    }
    return inserted;
  }
  getSetting(key) {
    const row = this.one('SELECT value FROM settings WHERE key=?', key);
    try { return row ? JSON.parse(row.value) : null; } catch { return null; }
  }
  setSetting(key, value) {
    this.sql.exec('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value));
  }
  receiptSettings() {
    const receipt = { ...DEFAULT_SETTINGS.receipt, ...this.getSetting('receipt') };
    if (!['80', 'a4'].includes(receipt.width)) receipt.width = '80';
    if (!['auto', 'ar', 'en'].includes(receipt.lang)) receipt.lang = 'auto';
    return receipt;
  }
  parseJson(text, fallback = null) {
    if (text === null || text === undefined || text === '') return fallback;
    try { return JSON.parse(text); } catch { return fallback; }
  }

  // ---------- branches, stock ledger and audit ----------
  defaultBranch() {
    return this.one('SELECT * FROM branches WHERE active=1 ORDER BY id LIMIT 1') || this.one('SELECT * FROM branches ORDER BY id LIMIT 1');
  }
  branchFor(user, requested) {
    const id = Number(requested) || user?.branchId || 0;
    if (id) {
      const branch = this.one('SELECT * FROM branches WHERE id=?', id);
      if (branch) return branch;
    }
    return this.defaultBranch();
  }
  stockAt(productId, branchId) {
    const row = this.one('SELECT qty FROM stock_levels WHERE product_id=? AND branch_id=?', productId, branchId);
    if (row) return Number(row.qty);
    // A branch with no row yet starts at 0 once the product has any branch
    // rows. Only products that predate stock_levels fall back to products.stock.
    if (this.one('SELECT 1 AS n FROM stock_levels WHERE product_id=? LIMIT 1', productId)) return 0;
    const product = this.one('SELECT stock FROM products WHERE id=?', productId);
    return Number(product?.stock || 0);
  }
  // Recompute the total from the branch levels. Maintenance helper; the hot
  // path (setStock) avoids the SUM when the store has a single branch.
  syncStock(productId) {
    const total = Number(this.one('SELECT COALESCE(SUM(qty),0) AS n FROM stock_levels WHERE product_id=?', productId)?.n || 0);
    const current = this.one('SELECT stock FROM products WHERE id=?', productId);
    if (current && Number(current.stock) !== total) this.sql.exec('UPDATE products SET stock=? WHERE id=?', total, productId);
    return total;
  }
  // Change one branch level. Writes only what actually changed:
  //  - identical quantity: nothing is written
  //  - products.stock is updated only when the total differs
  //  - low_stock_index is touched only when this branch crosses the low level
  //    (or when an already-low product gets a new quantity)
  setStock(productId, branchId, qty, { kind = 'adjust', ref = '', note = '', employee = '', knownBefore, knownExists } = {}) {
    const product = this.one('SELECT stock, low_stock, active, name_ar, name_en FROM products WHERE id=?', productId);
    let level;
    if (knownBefore !== undefined) level = knownExists ? { qty: knownBefore } : null;
    else level = this.one('SELECT qty FROM stock_levels WHERE product_id=? AND branch_id=?', productId, branchId);
    let before;
    if (knownBefore !== undefined) before = Number(knownBefore);
    else if (level) before = Number(level.qty);
    else if (this.one('SELECT 1 AS n FROM stock_levels WHERE product_id=? LIMIT 1', productId)) before = 0;
    else before = Number(product?.stock || 0);
    const next = Math.round(qty * 1000) / 1000;
    if (level && before === next) return next;
    if (!product) return before;
    this._catalogIds?.add(Number(productId));
    if (level) this.sql.exec('UPDATE stock_levels SET qty=? WHERE product_id=? AND branch_id=?', next, productId, branchId);
    else this.sql.exec('INSERT INTO stock_levels(product_id,branch_id,qty) VALUES(?,?,?)', productId, branchId, next);
    if (next !== before) {
      this.sql.exec('INSERT INTO stock_moves(ts,product_id,branch_id,qty,kind,ref,note,employee,balance) VALUES(?,?,?,?,?,?,?,?,?)',
        Date.now(), productId, branchId, next - before, kind, ref, note, employee, next);
    }
    // With a single branch the total is this branch's quantity, so no SUM query.
    let total = next;
    if (this.branchCount() > 1) {
      total = Number(this.one('SELECT COALESCE(SUM(qty),0) AS n FROM stock_levels WHERE product_id=?', productId)?.n || 0);
    }
    if (Number(product.stock) !== total) this.sql.exec('UPDATE products SET stock=? WHERE id=?', total, productId);
    const low = Number(product.low_stock) || 0;
    const wasLow = before <= low;
    const isLow = next <= low;
    const active = Number(product.active) !== 0;
    if (!active) {
      if (wasLow) this.sql.exec('DELETE FROM low_stock_index WHERE branch_id=? AND product_id=?', branchId, productId);
    } else if (isLow) {
      if (!wasLow || next !== before) {
        this.sql.exec('INSERT OR REPLACE INTO low_stock_index(branch_id,product_id,name_ar,name_en,low_stock,stock) VALUES(?,?,?,?,?,?)',
          branchId, productId, product.name_ar, product.name_en, product.low_stock, next);
      }
    } else if (wasLow) {
      this.sql.exec('DELETE FROM low_stock_index WHERE branch_id=? AND product_id=?', branchId, productId);
    }
    this.cacheDrop(['alerts:', 'dashboard:', 'legacyreport:', 'insights', 'posstats:', 'products:summary:']);
    return next;
  }
  adjustStock(productId, branchId, delta, meta = {}) {
    const d = Math.round(Number(delta || 0) * 1000) / 1000;
    if (!d) return this.stockAt(productId, branchId);
    const level = this.one('SELECT qty FROM stock_levels WHERE product_id=? AND branch_id=?', productId, branchId);
    let current = level ? Number(level.qty) : 0;
    if (!level) {
      const hasLevels = this.one('SELECT 1 AS n FROM stock_levels WHERE product_id=? LIMIT 1', productId);
      if (!hasLevels) current = Number(this.one('SELECT stock FROM products WHERE id=?', productId)?.stock || 0);
    }
    return this.setStock(productId, branchId, Math.round((current + d) * 1000) / 1000,
      { ...meta, knownBefore: current, knownExists: !!level });
  }
  audit(user, action, entity, entityId, detail, branchId = 1) {
    if (entity === 'product' && Number(entityId) > 0) this._catalogIds?.add(Number(entityId));
    // Product changes can change category/unit/supplier lists and summaries.
    // Sales and stock moves keep those caches and only drop live numbers.
    const full = /^product/.test(action) || action === 'products.import' || action === 'stock.transfer' || action === 'backup.restore';
    if (full) this.cacheClear();
    else this.cacheDrop(['alerts:', 'dashboard:', 'legacyreport:', 'insights', 'posstats:', 'products:summary:']);
    const actor = user?.name || (user ? 'owner' : 'system');
    this.sql.exec('INSERT INTO audit_log(ts,actor,action,entity,entity_id,detail,branch_id) VALUES(?,?,?,?,?,?,?)',
      Date.now(), actor, action, entity, String(entityId ?? ''), typeof detail === 'string' ? detail : JSON.stringify(detail ?? ''), branchId);
  }
  alertSettings() {
    const saved = this.getSetting('alerts') || {};
    const out = { ...DEFAULT_SETTINGS.alerts };
    for (const key of ['low_stock', 'payment_failed', 'printer_failed', 'unusual_discount', 'excessive_refund', 'register_discrepancy'])
      if (saved[key] !== undefined) out[key] = !!saved[key];
    for (const key of ['discount_pct', 'refund_amount', 'refund_count', 'cash_diff']) {
      const n = Math.round(Number(saved[key]));
      if (Number.isFinite(n) && n >= 0) out[key] = n;
    }
    return out;
  }
  raiseAlert({ type, severity = 'warn', title, detail = '', branchId = 1, ref = '', dedupe = true }) {
    try {
      if (dedupe) {
        const existing = this.one("SELECT id FROM alerts WHERE type=? AND ref=? AND status<>'read'", type, String(ref || ''));
        if (existing) return existing.id;
      }
      return this.run('INSERT INTO alerts(ts,type,severity,title,detail,branch_id,ref,status) VALUES(?,?,?,?,?,?,?,?)',
        Date.now(), type, severity, String(title || '').slice(0, 200), String(detail || '').slice(0, 500), branchId || 1, String(ref || ''), 'unread');
    } catch { return 0; }
  }
  printerFields(body, existing) {
    const pickStr = (key, max, req = false) => this.vStr(body[key] !== undefined ? body[key] : (existing ? existing[key] : ''), key, { max, req });
    const bool = (key, fallback) => {
      const value = body[key] !== undefined ? body[key] : (existing ? existing[key] : fallback);
      return value === true || value === 1 || value === '1' || value === 'true' ? 1 : 0;
    };
    const allowedTransports = ['agent', 'epson_epos', 'star_webprnt', 'browser', 'usb', 'bluetooth'];
    const transport = allowedTransports.includes(body.transport) ? body.transport
      : (existing?.transport && allowedTransports.includes(existing.transport) ? existing.transport : 'browser');
    const name = pickStr('name', 60, true);
    let host = '', port = 0;
    if (transport === 'usb' || transport === 'bluetooth') {
      host = pickStr('host', 100, true);
      if (!new RegExp(`^${transport === 'usb' ? 'usb' : 'bt'}:[A-Za-z0-9:._-]+$`).test(host))
        throw { status: 400, code: 'invalid', message: 'Choose a printer on this device first.' };
    } else if (transport !== 'browser') {
      host = (body.host !== undefined ? String(body.host) : String(existing?.host || '')).trim();
      if (!host) throw { status: 400, code: 'invalid', message: 'Enter the printer network address.' };
      // Only a bare IP address or hostname is valid: no http://, no path, no spaces.
      if (/[:\/\\\s]/.test(host.replace(/^\[[0-9a-fA-F:]+\]$/, '')) || !/^[A-Za-z0-9.\-:[\]]+$/.test(host) || host.length > 100)
        throw { status: 400, code: 'invalid', message: 'Enter a valid printer address without http or a path.' };
      port = this.vInt(body.port !== undefined ? body.port : (existing?.port || (transport === 'agent' ? 9100 : 80)), 'port', { min: 1, max: 65535 });
    }
    const branchId = Number(body.branch_id !== undefined ? body.branch_id : (existing?.branch_id || this.defaultBranch().id));
    if (!this.one('SELECT id FROM branches WHERE id=?', branchId)) throw { status: 400, code: 'invalid', message: 'Choose a valid branch.' };
    const paper = String(body.paper_width !== undefined ? body.paper_width : (existing?.paper_width || '80'));
    const encoding = body.encoding !== undefined ? body.encoding : (existing?.encoding || 'cp1256');
    return {
      name, transport, host, port,
      manufacturer: pickStr('manufacturer', 40), model: pickStr('model', 60), branch_id: branchId,
      terminal: pickStr('terminal', 40), paper_width: ['58', '80'].includes(paper) ? paper : '80',
      copies: this.vInt(body.copies !== undefined ? body.copies : (existing?.copies ?? 1), 'copies', { min: 1, max: 5 }),
      autocut: bool('autocut', 1), encoding: ['cp1256', 'cp1252', 'utf8'].includes(encoding) ? encoding : 'cp1256',
      arabic: bool('arabic', 1), drawer: bool('drawer', 0), is_default: bool('is_default', 0), enabled: bool('enabled', 1),
    };
  }
  printerOut(row) {
    if (!row) return null;
    return { ...row, autocut: !!row.autocut, arabic: !!row.arabic, drawer: !!row.drawer, is_default: !!row.is_default, enabled: !!row.enabled };
  }

  // Platform-owned administration calls. These are Durable Object RPC methods,
  // reachable only from inside this Worker, never from a public route.
  async adminInit({ password, name, email, category }) {
    const ownerEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (password === undefined || password === null || password === '') {
      // No password yet: remember the owner email and let them create their own
      // password on first sign in.
      if (!ownerEmail) throw new Error('Email is required.');
      this.setSetting('invited_email', ownerEmail);
    } else {
      if (typeof password !== 'string' || password.length < 8) throw new Error('Password too short.');
      this.setSetting('account', ownerEmail
        ? { pass: await this.hashPassword(password), email: ownerEmail }
        : { pass: await this.hashPassword(password) });
    }
    if (name) {
      const seller = { ...DEFAULT_SETTINGS.seller, ...this.getSetting('seller') };
      this.setSetting('seller', { ...seller, name: String(name).slice(0, 120) });
    }
    if (category !== undefined) {
      const meta = this.getSetting('tenant_meta') || {};
      this.setSetting('tenant_meta', { ...meta, category: String(category || '').slice(0, 40) });
    }
    this.sql.exec('DELETE FROM sessions');
    return { ok: true };
  }
  async adminSetPassword(password) {
    if (typeof password !== 'string' || password.length < 8) throw new Error('Password too short.');
    const email = this.getSetting('account')?.email || this.getSetting('invited_email') || '';
    this.setSetting('account', email
      ? { pass: await this.hashPassword(password), email }
      : { pass: await this.hashPassword(password) });
    this.sql.exec('DELETE FROM sessions');
    return { ok: true };
  }
  adminRequests() {
    return this.all("SELECT * FROM change_requests WHERE status='pending' ORDER BY id");
  }
  restoreBackup(user, data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw { status: 400, code: 'invalid', message: 'That file is not a SnS backup. Choose the backup file you saved earlier.' };
    const products = Array.isArray(data.products) ? data.products : [];
    const list = (key) => (Array.isArray(data[key]) ? data[key] : []);
    const stockLevels = list('stock_levels');
    const stockMoves = list('stock_moves');
    const customers = list('customers');
    const suppliers = list('suppliers');
    const purchases = list('purchases');
    const purchaseItems = list('purchase_items');
    const purchasePayments = list('purchase_payments');
    const expenses = list('expenses');
    const sales = Array.isArray(data.sales) ? data.sales : [];
    const saleItems = Array.isArray(data.sale_items) ? data.sale_items : [];
    const payments = list('payments');
    const returns = list('returns');
    const returnItems = list('return_items');
    const settings = data.settings && typeof data.settings === 'object' ? data.settings : null;
    if (!products.length && !sales.length && !settings)
      throw { status: 400, code: 'empty', message: 'This backup file is empty. Choose a backup that contains your store data.' };
    const counts = this.ctx.storage.transactionSync(() => {
      let restored = { products: 0, sales: 0, sale_items: 0 };
      if (products.length) {
        this.sql.exec('DELETE FROM products');
        restored.products = this.restoreRows('products', products);
      }
      if (stockLevels.length) {
        this.sql.exec('DELETE FROM stock_levels');
        restored.stock_levels = this.restoreRows('stock_levels', stockLevels);
      } else if (products.length) {
        // Older backups only carried products.stock: seed the branch stock so quantities survive.
        const branch = this.one('SELECT id FROM branches ORDER BY id LIMIT 1');
        const branchId = branch ? branch.id : 1;
        let seeded = 0;
        for (const p of products) {
          if (p?.id == null || p.stock == null) continue;
          this.sql.exec('INSERT INTO stock_levels(product_id,branch_id,qty) VALUES(?,?,?) ON CONFLICT(product_id,branch_id) DO UPDATE SET qty=excluded.qty',
            p.id, branchId, Number(p.stock) || 0);
          seeded++;
        }
        if (seeded) restored.stock_levels = seeded;
      }
      if (stockMoves.length) {
        this.sql.exec('DELETE FROM stock_moves');
        restored.stock_moves = this.restoreRows('stock_moves', stockMoves);
      }
      if (customers.length) {
        this.sql.exec('DELETE FROM customers');
        restored.customers = this.restoreRows('customers', customers);
      }
      if (suppliers.length) {
        this.sql.exec('DELETE FROM suppliers');
        restored.suppliers = this.restoreRows('suppliers', suppliers);
      }
      if (purchases.length || purchaseItems.length || purchasePayments.length) {
        this.sql.exec('DELETE FROM purchase_items');
        this.sql.exec('DELETE FROM purchase_payments');
        this.sql.exec('DELETE FROM purchases');
        restored.purchases = this.restoreRows('purchases', purchases);
        restored.purchase_items = this.restoreRows('purchase_items', purchaseItems);
        restored.purchase_payments = this.restoreRows('purchase_payments', purchasePayments);
      }
      if (expenses.length) {
        this.sql.exec('DELETE FROM expenses');
        restored.expenses = this.restoreRows('expenses', expenses);
      }
      if (sales.length || saleItems.length) {
        this.sql.exec('DELETE FROM sale_items');
        this.sql.exec('DELETE FROM sales');
        restored.sales = this.restoreRows('sales', sales);
        restored.sale_items = this.restoreRows('sale_items', saleItems);
        const maxSeq = sales.reduce((max, s) => {
          const digits = /(\d+)\s*$/.exec(String(s?.number || ''));
          return digits ? Math.max(max, Number(digits[1])) : max;
        }, 0);
        if (maxSeq) this.setSetting('sequence', maxSeq);
      }
      if (payments.length) {
        this.sql.exec('DELETE FROM payments');
        restored.payments = this.restoreRows('payments', payments);
      }
      if (returns.length || returnItems.length) {
        this.sql.exec('DELETE FROM return_items');
        this.sql.exec('DELETE FROM returns');
        restored.returns = this.restoreRows('returns', returns);
        restored.return_items = this.restoreRows('return_items', returnItems);
      }
      if (settings) {
        for (const key of ['seller', 'store', 'receipt']) {
          if (settings[key] && typeof settings[key] === 'object')
            this.setSetting(key, { ...(DEFAULT_SETTINGS[key] || {}), ...settings[key] });
        }
        if (typeof settings.prefix === 'string' && settings.prefix.trim())
          this.setSetting('prefix', this.vStr(settings.prefix, 'prefix', { max: 12 }) || 'SNS');
      }
      return restored;
    });
    this.rebuildLowStockIndex();
    this.cacheClear();
    this._catalogAll = true;
    this.audit(user, 'settings.restore', 'backup', null, counts);
    return counts;
  }
  async adminDecide(id, approve) {
    this._catalogIds = new Set();
    this._catalogRemoved = new Set();
    this._catalogAll = false;
    const req = this.one("SELECT * FROM change_requests WHERE id=? AND status='pending'", Number(id));
    if (!req) throw { status: 404, code: 'not_found', message: 'Request not found or already decided.' };
    if (!approve) {
      if (req.kind === 'restore') this.sql.exec('DELETE FROM pending_restores WHERE request_id=?', req.id);
      this.sql.exec("UPDATE change_requests SET status='rejected', decided_at=? WHERE id=?", Date.now(), req.id);
      return { ok: true, status: 'rejected' };
    }
    if (req.kind === 'restore') {
      const pending = this.one('SELECT payload FROM pending_restores WHERE request_id=?', req.id);
      if (!pending) throw { status: 404, code: 'not_found', message: 'The restore file for this request is missing.' };
      let data;
      try { data = JSON.parse(pending.payload); } catch { throw { status: 400, code: 'invalid', message: 'The restore file could not be read.' }; }
      const counts = this.restoreBackup({ name: req.requested_by || 'platform-admin' }, data);
      this.sql.exec('DELETE FROM pending_restores WHERE request_id=?', req.id);
      this.sql.exec("UPDATE change_requests SET status='approved', decided_at=? WHERE id=?", Date.now(), req.id);
      return { ok: true, status: 'approved', restored: counts };
    }
    this.ctx.storage.transactionSync(() => {
      const target = req.target_id;
      if (req.kind === 'delete_product') {
        this._catalogIds?.add(Number(target));
        this._catalogMembership = true;
        const used = this.one('SELECT 1 AS n FROM stock_moves WHERE product_id=? LIMIT 1', target)
          || this.one('SELECT 1 AS n FROM sale_items WHERE product_id=? LIMIT 1', target);
        if (used) {
          this.sql.exec('UPDATE products SET active=0 WHERE id=?', target);
          this.sql.exec('DELETE FROM low_stock_index WHERE product_id=?', target);
        } else {
          this.sql.exec('DELETE FROM products WHERE id=?', target);
          this.sql.exec('DELETE FROM stock_levels WHERE product_id=?', target);
          this.sql.exec('DELETE FROM low_stock_index WHERE product_id=?', target);
        }
      } else if (req.kind === 'delete_customer') {
        this.sql.exec('UPDATE customers SET active=0 WHERE id=?', target);
      } else if (req.kind === 'delete_employee') {
        this.sql.exec('UPDATE employees SET active=0 WHERE id=?', target);
        this.sql.exec('DELETE FROM sessions WHERE employee_id=?', target);
      } else if (req.kind === 'delete_expense') {
        this.sql.exec('DELETE FROM expenses WHERE id=?', target);
      } else if (req.kind === 'reset_account') {
        this._catalogAll = true;
        for (const table of ['sale_items', 'payments', 'sales', 'return_items', 'returns', 'purchase_items', 'purchase_payments',
          'purchases', 'expenses', 'stock_moves', 'stock_levels', 'products', 'customers', 'suppliers', 'cash_moves',
          'cash_sessions', 'held_carts'])
          this.sql.exec(`DELETE FROM ${table}`);
      }
      this.sql.exec("UPDATE change_requests SET status='approved', decided_at=? WHERE id=?", Date.now(), req.id);
    });
    try { await this.flushCatalog(); } catch { /* catalogue stays as it was; a rebuild fixes it */ }
    return { ok: true, status: 'approved' };
  }
  async adminDeleteAccount(recreate = false) {
    // deleteAll clears the Durable Object KV store. SQLite tables must be dropped
    // separately, or products, sales, settings and backups stay on disk.
    // recreate = true is used for the default store fresh start: the tables are
    // dropped and immediately rebuilt empty, so the store boots like a new one.
    let tables = [];
    try {
      tables = this.all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").map((r) => r.name);
    } catch { tables = []; }
    for (const name of tables) {
      try { this.sql.exec(`DROP TABLE IF EXISTS "${String(name).replace(/"/g, '""')}"`); } catch { /* skip locked internal table */ }
    }
    let views = [];
    try {
      views = this.all("SELECT name FROM sqlite_master WHERE type='view' AND name NOT LIKE '_cf_%'").map((r) => r.name);
    } catch { views = []; }
    for (const name of views) {
      try { this.sql.exec(`DROP VIEW IF EXISTS "${String(name).replace(/"/g, '""')}"`); } catch { /* skip locked internal view */ }
    }
    try {
      if (this.ctx.storage && typeof this.ctx.storage.deleteAll === 'function') await this.ctx.storage.deleteAll();
    } catch { /* tables are already dropped */ }
    this._apiBuckets = null;
    this.mem.clear();
    this._catalogDirtyLoaded = false;
    this._pendingCatalogIds = new Set();
    this._pendingCatalogRemoved = new Set();
    this._pendingCatalogAll = false;
    this._pendingCatalogMembership = false;
    if (recreate) this._freshSchema();
    return { ok: true, dropped: tables.length, recreated: !!recreate };
  }
  // Rebuild an empty store database after a full wipe. Runs the same base
  // objects as a brand-new Durable Object boot.
  _freshSchema() {
    this.sql.exec(SCHEMA);
    for (const sql of [
      `CREATE TABLE IF NOT EXISTS low_stock_index(
         branch_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
         name_ar TEXT NOT NULL DEFAULT '', name_en TEXT NOT NULL DEFAULT '',
         low_stock INTEGER NOT NULL DEFAULT 0, stock REAL NOT NULL DEFAULT 0,
         PRIMARY KEY(branch_id, product_id)) WITHOUT ROWID`,
      "CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode) WHERE barcode <> ''",
      "CREATE INDEX IF NOT EXISTS idx_products_sku ON products(sku) WHERE sku <> ''",
      'CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id)',
      'CREATE INDEX IF NOT EXISTS idx_sales_branch_ts ON sales(branch_id, ts)',
      'CREATE INDEX IF NOT EXISTS idx_sales_branch_status_ts ON sales(branch_id, status, kind, ts)',
      'CREATE INDEX IF NOT EXISTS idx_sales_ts ON sales(ts)',
      'CREATE INDEX IF NOT EXISTS idx_returns_branch_ts ON returns(branch_id, ts)',
      'CREATE INDEX IF NOT EXISTS idx_return_items_return ON return_items(return_id)',
      'CREATE INDEX IF NOT EXISTS idx_expenses_branch_ts ON expenses(branch_id, ts)',
      'CREATE INDEX IF NOT EXISTS idx_stock_moves_product ON stock_moves(product_id, branch_id)',
      'CREATE INDEX IF NOT EXISTS idx_purchases_ts ON purchases(ts)',
      'CREATE INDEX IF NOT EXISTS idx_purchases_supplier ON purchases(supplier_id, ts)',
      'CREATE INDEX IF NOT EXISTS idx_purchase_items_purchase ON purchase_items(purchase_id)',
      'CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts)',
      'CREATE INDEX IF NOT EXISTS idx_alerts_branch ON alerts(branch_id, id)',
      'CREATE INDEX IF NOT EXISTS idx_cash_sessions_branch_status ON cash_sessions(branch_id, status, opened_at)',
      'CREATE INDEX IF NOT EXISTS idx_cash_moves_session ON cash_moves(session_id)',
      'CREATE INDEX IF NOT EXISTS idx_payments_sale ON payments(sale_id)',
      'CREATE INDEX IF NOT EXISTS idx_print_jobs_status ON print_jobs(status, id)',
      'CREATE INDEX IF NOT EXISTS idx_change_requests_status ON change_requests(status, id)',
    ]) { try { this.sql.exec(sql); } catch { /* keep booting */ } }
    try {
      this.sql.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS products_fts USING fts5(
        name_ar, name_en, barcode, sku, variant_label,
        content='products', content_rowid='id', tokenize='unicode61 remove_diacritics 2')`);
      this.createFtsTriggers();
    } catch { /* search falls back to LIKE queries */ }
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS))
      this.sql.exec('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)', key, JSON.stringify(value));
    const seller = { ...DEFAULT_SETTINGS.seller, ...this.getSetting('seller') };
    this.sql.exec('INSERT INTO branches(name,phone,address,active,created_at) VALUES(?,?,?,1,?)',
      seller.branch_name || seller.name || 'Main branch', seller.phone || '', seller.address || '', Date.now());
    this.setSetting('fts_built', true);
    this.setSetting('low_stock_built', true);
    this.setSetting('schema_version', POS_SCHEMA_VERSION);
  }
  async adminClearProducts() {
    const before = this.one('SELECT COUNT(*) AS n FROM products').n || 0;
    const slug = this._tenantSlug || this.getSetting('tenant_slug') || DEFAULT_TENANT;
    this.ctx.storage.transactionSync(() => {
      for (const table of ['sale_items', 'purchase_items', 'held_carts', 'stock_moves', 'stock_levels', 'products']) {
        try { this.sql.exec(`DELETE FROM ${table}`); } catch { /* table may not exist yet */ }
      }
      try { this.sql.exec('DELETE FROM low_stock_index'); } catch { /* optional table */ }
      try { this.sql.exec("DELETE FROM products_fts"); } catch { /* optional table */ }
      this.setSetting('starter_catalog_seed', null);
    });
    this._pendingCatalogIds = new Set();
    this._pendingCatalogRemoved = new Set();
    this._pendingCatalogAll = false;
    this._pendingCatalogMembership = false;
    try { this.sql.exec("DELETE FROM settings WHERE key='catalog_dirty'"); } catch { /* optional */ }
    this.cacheClear();
    const db = this.env?.CATALOG;
    if (db && slug) {
      // The cloud copy and its device list must go too, or devices would keep
      // an old catalogue that no longer matches the store.
      try {
        await db.batch([
          db.prepare('DELETE FROM catalog_products WHERE tenant_slug=?').bind(slug),
          db.prepare('DELETE FROM catalog_backups WHERE tenant_slug=?').bind(slug),
          db.prepare('DELETE FROM catalog_state WHERE tenant_slug=?').bind(slug),
          db.prepare('DELETE FROM devices WHERE tenant_slug=?').bind(slug),
        ]);
      } catch { /* the mirror can be rebuilt */ }
    }
    this.audit({ name: 'platform-admin' }, 'products.clear', 'product', 0, { removed: before });
    return { ok: true, removed: before };
  }
  async adminBackup() {
    return {
      version: 2,
      exported_at: new Date().toISOString(),
      products: this.all('SELECT * FROM products ORDER BY id'),
      stock_levels: this.all('SELECT * FROM stock_levels ORDER BY product_id, branch_id'),
      stock_moves: this.all('SELECT * FROM stock_moves ORDER BY id'),
      customers: this.all('SELECT * FROM customers ORDER BY id'),
      suppliers: this.all('SELECT * FROM suppliers ORDER BY id'),
      purchases: this.all('SELECT * FROM purchases ORDER BY id'),
      purchase_items: this.all('SELECT * FROM purchase_items ORDER BY purchase_id, id'),
      purchase_payments: this.all('SELECT * FROM purchase_payments ORDER BY purchase_id, id'),
      expenses: this.all('SELECT * FROM expenses ORDER BY id'),
      employees: this.all('SELECT id,name,role,permissions,branch_id,active FROM employees ORDER BY id'),
      sales: this.all('SELECT * FROM sales ORDER BY id'),
      sale_items: this.all('SELECT * FROM sale_items ORDER BY sale_id, rowid'),
      payments: this.all('SELECT * FROM payments ORDER BY sale_id, id'),
      returns: this.all('SELECT * FROM returns ORDER BY id'),
      return_items: this.all('SELECT * FROM return_items ORDER BY return_id, id'),
      settings: {
        seller: { ...DEFAULT_SETTINGS.seller, ...this.getSetting('seller') },
        store: { ...DEFAULT_SETTINGS.store, ...this.getSetting('store') },
        receipt: this.receiptSettings(),
        prefix: this.getSetting('prefix') || 'SNS',
      },
    };
  }

  async hashPassword(password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, key, 256);
    return `pbkdf2$${btoa(String.fromCharCode(...salt))}$${btoa(String.fromCharCode(...new Uint8Array(bits)))}`;
  }
  async verifyPassword(password, stored) {
    const [kind, salt, hash] = String(stored).split('$');
    if (kind !== 'pbkdf2') return false;
    const saltBytes = Uint8Array.from(atob(salt), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: saltBytes, iterations: 100000, hash: 'SHA-256' }, key, 256);
    return same(btoa(String.fromCharCode(...new Uint8Array(bits))), hash);
  }
  rateLimit(key, max, windowMs) {
    const now = Date.now();
    const row = this.one('SELECT * FROM rate_limits WHERE key=?', key);
    if (row && row.reset > now) {
      if (row.n >= max) return false;
      this.sql.exec('UPDATE rate_limits SET n=n+1 WHERE key=?', key);
    } else {
      this.sql.exec('INSERT INTO rate_limits(key,n,reset) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET n=1,reset=excluded.reset', key, now + windowMs);
    }
    return true;
  }
  clientIp(request) { return request.headers.get('cf-connecting-ip') || 'local'; }

  async sessionUser(request) {
    const cookie = request.headers.get('cookie') || '';
    const token = /pos_sid=([a-f0-9]{64})/.exec(cookie)?.[1];
    if (!token) return null;
    const row = this.one('SELECT csrf, employee_id, role FROM sessions WHERE token_hash=? AND expires_at>?', await sha(token), Date.now());
    if (!row) return null;
    let employee = null;
    if (row.employee_id) {
      employee = this.one('SELECT * FROM employees WHERE id=? AND active=1', row.employee_id) || null;
      if (!employee) return null;
    }
    let perms;
    if (!employee) perms = PERMISSIONS.slice();
    else perms = cleanPermissions(employee.role, this.parseJson(employee.permissions, null));
    return {
      csrf: row.csrf, employeeId: employee?.id || null, role: employee?.role || row.role || 'owner',
      name: employee?.name || '', branchId: employee?.branch_id || null, permissions: perms,
      employee,
    };
  }
  sameOrigin(request) {
    const origin = request.headers.get('origin');
    if (!origin) return true;
    try { return new URL(origin).host === new URL(request.url).host; } catch { return false; }
  }
  async requireUser(request, permission) {
    const user = await this.sessionUser(request);
    if (!user) throw { status: 401, code: 'unauthorized', message: 'Sign in first.' };
    if (!this.sameOrigin(request)) throw { status: 403, code: 'forbidden', message: 'Bad origin.' };
    const csrf = request.headers.get('x-csrf-token') || '';
    if (request.method !== 'GET' && !(await same(csrf, user.csrf)))
      throw { status: 403, code: 'csrf', message: 'Session check failed. Reload.' };
    if (permission && !user.permissions.includes(permission))
      throw { status: 403, code: 'permission', message: 'You do not have permission for this action.' };
    return user;
  }
  hasAccount() { return !!this.one('SELECT key FROM settings WHERE key=?', 'account'); }

  // Per-store request budget kept in memory so limits add no database reads or writes.
  // The desktop app sets LOCAL_POS and never runs this check.
  isCloudDesktopStore() {
    if (this.env.LOCAL_POS === '1') return false;
    const meta = this.getSetting('tenant_meta') || {};
    return DESKTOP_CATEGORIES.includes(String(meta.category || '').toLowerCase());
  }
  withinApiLimit(request) {
    if (this.env.LOCAL_POS === '1' || this.env.API_LIMIT === '0') return true;
    const write = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
    const max = Number(write ? this.env.API_WRITE_PER_MIN : this.env.API_READ_PER_MIN) || (write ? 90 : 300);
    const key = write ? 'w' : 'r';
    const now = Date.now();
    if (!this._apiBuckets) this._apiBuckets = new Map();
    let b = this._apiBuckets.get(key);
    if (!b || b.reset <= now) { b = { n: 0, reset: now + 60000 }; this._apiBuckets.set(key, b); }
    b.n += 1;
    return b.n <= max;
  }
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const op = `${request.method} ${path.replace(/\/\d+/g, '/:id')}`;
    const started = Date.now();
    const isWrite = request.method !== 'GET' && request.method !== 'HEAD';
    const metric = { op, queries: 0, rows_read: 0, rows_written: 0, write_queries: 0, worst_rows_read: 0, worst_query: '', at: started, is_write: isWrite };
    const prevMetric = this._metric;
    const prevCatalogCtx = this._catalogCtx;
    const catalogCtx = { ids: new Set(), removed: new Set(), all: false, membership: false };
    this._metric = metric;
    this._catalogCtx = catalogCtx;
    try {
      if (!this.withinApiLimit(request)) {
        return json({ error: { code: 'busy', message: 'The server has a lot of requests now. Wait a minute and try again.' } }, 429, { 'retry-after': '60' });
      }
      const headerSlug = request.headers.get('x-tenant-slug') || '';
      if (!this._tenantSlug) {
        try { this._tenantSlug = this.getSetting('tenant_slug') || ''; } catch { this._tenantSlug = ''; }
      }
      if (!this._tenantSlug && headerSlug) { this._tenantSlug = headerSlug; this.setSetting('tenant_slug', headerSlug); }
      const response = await this.route(request, url, path);
      this._metric = prevMetric;
      const fullMirror = catalogCtx.all;
      const hasCatalogWork = fullMirror || catalogCtx.ids.size || catalogCtx.removed.size
        || this._pendingCatalogIds.size || this._pendingCatalogRemoved.size || this._pendingCatalogAll || !this._catalogDirtyLoaded;
      if (hasCatalogWork) {
        const pending = this.scheduleCatalogFlush(catalogCtx);
        // Checkout and full rebuilds never wait for the cloud catalogue copy.
        // Other product/stock writes keep the synchronous mirror so a device
        // that syncs right after a product edit sees the change immediately.
        if ((fullMirror || op === 'POST /api/sales') && this.ctx && typeof this.ctx.waitUntil === 'function') this.ctx.waitUntil(pending);
        else await pending;
      }
      return response;
    } catch (error) {
      if (error && typeof error.status === 'number') return bad(error.status, error.code, error.message);
      console.error('Request failed', request.method, path, error);
      return bad(500, 'server_error', 'Something went wrong. Try again.');
    } finally {
      this._metric = prevMetric;
      this._catalogCtx = prevCatalogCtx;
      const elapsed = Date.now() - started;
      const m = this.metrics.get(op) || {
        op, is_write: isWrite, requests: 0, queries: 0, rows_read: 0, rows_written: 0,
        max_rows_read: 0, max_rows_written: 0, worst_rows_read: 0, worst_query: '', ms_total: 0, last_at: 0,
      };
      m.requests += 1;
      m.queries += metric.queries;
      m.rows_read += metric.rows_read;
      m.rows_written += metric.rows_written;
      m.max_rows_read = Math.max(m.max_rows_read, metric.rows_read);
      m.max_rows_written = Math.max(m.max_rows_written, metric.rows_written);
      if (metric.worst_query && metric.worst_rows_read >= (m.worst_rows_read || 0)) {
        m.worst_rows_read = metric.worst_rows_read;
        m.worst_query = metric.worst_query;
      }
      m.ms_total += elapsed;
      m.last_at = metric.at;
      this.metrics.set(op, m);
      if (this._totals) this._totals.requests += 1;
      if (this.metrics.size > 80) { const oldest = [...this.metrics.values()].sort((a, b) => a.last_at - b.last_at)[0]; if (oldest) this.metrics.delete(oldest.op); }
    }
  }

  async readBody(request) {
    try { return await request.json(); } catch { throw { status: 400, code: 'invalid', message: 'Send JSON.' }; }
  }
  vStr(value, field, { max = 200, req = false } = {}) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text && req) throw { status: 400, code: 'invalid', message: `${field} is required.` };
    if (text.length > max) throw { status: 400, code: 'invalid', message: `${field} is too long.` };
    return text;
  }
  cleanEmail(value) {
    const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (!text) return '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(text) || text.length > 160)
      throw { status: 400, code: 'invalid', message: 'Enter a valid email address.' };
    return text;
  }
  vInt(value, field, { min = 0, max = 10_000_000 } = {}) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) throw { status: 400, code: 'invalid', message: `${field} is out of range.` };
    return n;
  }

  // Copy touched products to the cloud catalogue (D1) after the business write
  // has finished. Each flush bumps one version number so devices download only
  // what changed. Failures never fail the product operation.
  //
  // Reliability: ids/removals collect in _pendingCatalog* and are drained one
  // flush at a time. A failed drain puts its work back and saves it in the
  // settings row `catalog_dirty`, so the next request (or a fresh Durable Object
  // after eviction) retries until D1 accepts it. Nothing extra is written when
  // a flush succeeds.
  async flushCatalog() {
    return this.scheduleCatalogFlush();
  }
  scheduleCatalogFlush(ctx = this._catalogCtx) {
    for (const id of ctx.ids || []) this._pendingCatalogIds.add(Number(id));
    for (const id of ctx.removed || []) this._pendingCatalogRemoved.add(Number(id));
    if (ctx.all) this._pendingCatalogAll = true;
    if (ctx.membership) this._pendingCatalogMembership = true;
    ctx.ids = new Set();
    ctx.removed = new Set();
    ctx.all = false;
    ctx.membership = false;
    if (!this._catalogDirtyLoaded) this._loadPersistedCatalogDirty();
    const next = () => this._drainCatalog();
    this._catalogDrain = (this._catalogDrain || Promise.resolve()).then(next, next);
    return this._catalogDrain;
  }
  _loadPersistedCatalogDirty() {
    this._catalogDirtyLoaded = true;
    try {
      const saved = this.getSetting('catalog_dirty');
      if (saved && typeof saved === 'object') {
        for (const id of saved.ids || []) this._pendingCatalogIds.add(Number(id));
        for (const id of saved.removed || []) this._pendingCatalogRemoved.add(Number(id));
        if (saved.all) this._pendingCatalogAll = true;
        if (saved.membership) this._pendingCatalogMembership = true;
        this._catalogDirtyPersisted = true;
      }
    } catch { /* first boot before the settings table exists */ }
  }
  async _drainCatalog() {
    const db = this.env?.CATALOG;
    if (!db) return;
    if (!this._catalogDirtyLoaded) this._loadPersistedCatalogDirty();
    const all = this._pendingCatalogAll;
    const ids = [...this._pendingCatalogIds];
    const removed = [...this._pendingCatalogRemoved];
    const membership = this._pendingCatalogMembership;
    if (!all && !ids.length && !removed.length && !membership) return;
    // Swap the buffers so changes that arrive while this flush is in flight are
    // kept for the next drain, never lost or written twice.
    this._pendingCatalogIds = new Set();
    this._pendingCatalogRemoved = new Set();
    this._pendingCatalogAll = false;
    this._pendingCatalogMembership = false;
    try {
      if (all) {
        await this.mirrorAllCatalog();
      } else {
        const slug = this._tenantSlug || 'sns';
        await db.prepare('INSERT INTO catalog_state(tenant_slug,version,product_count) VALUES(?,1,0) ON CONFLICT(tenant_slug) DO UPDATE SET version=version+1').bind(slug).run();
        const st = await db.prepare('SELECT version FROM catalog_state WHERE tenant_slug=?').bind(slug).first();
        const version = Number(st?.version || 1);
        const now = Date.now();
        for (let i = 0; i < ids.length; i += 100) {
          const chunk = ids.slice(i, i + 100);
          const ph = chunk.map(() => '?').join(',');
          const prods = this.all(`SELECT id,name_ar,name_en,category,barcode,sku,unit,price,cost,wholesale,low_stock,expiry,stop_sale,note,description,discount,tax,active,sort,supplier_id,parent_id,variant_label,stock FROM products WHERE id IN (${ph})`, ...chunk);
          const levels = this.all(`SELECT product_id,branch_id,qty FROM stock_levels WHERE product_id IN (${ph})`, ...chunk);
          const byId = new Map(prods.map((p) => [p.id, p]));
          const levelsBy = new Map();
          for (const l of levels) {
            if (!levelsBy.has(l.product_id)) levelsBy.set(l.product_id, {});
            levelsBy.get(l.product_id)[l.branch_id] = l.qty;
          }
          const stmts = [];
          for (const id of chunk) {
            const p = byId.get(id);
            if (!p) {
              stmts.push(db.prepare('INSERT INTO catalog_products(tenant_slug,product_id,data,version,deleted,updated_at) VALUES(?,?,?,?,1,?) ON CONFLICT(tenant_slug,product_id) DO UPDATE SET data=excluded.data,version=excluded.version,deleted=1,updated_at=excluded.updated_at')
                .bind(slug, id, '{}', version, now));
            } else {
              const data = JSON.stringify({ ...p, stock_levels: levelsBy.get(id) || {} });
              stmts.push(db.prepare('INSERT INTO catalog_products(tenant_slug,product_id,data,version,deleted,updated_at) VALUES(?,?,?,?,0,?) ON CONFLICT(tenant_slug,product_id) DO UPDATE SET data=excluded.data,version=excluded.version,deleted=0,updated_at=excluded.updated_at')
                .bind(slug, id, data, version, now));
            }
          }
          if (stmts.length) await db.batch(stmts);
        }
        const idSet = new Set(ids);
        const gone = removed.filter((id) => !idSet.has(id)).map((id) =>
          db.prepare('INSERT INTO catalog_products(tenant_slug,product_id,data,version,deleted,updated_at) VALUES(?,?,?,?,1,?) ON CONFLICT(tenant_slug,product_id) DO UPDATE SET data=excluded.data,version=excluded.version,deleted=1,updated_at=excluded.updated_at')
            .bind(slug, id, '{}', version, now));
        for (let i = 0; i < gone.length; i += 100) await db.batch(gone.slice(i, i + 100));
        // product_count is a COUNT(*) only when products were added or removed;
        // stock and price mirrors do not need to rescan the catalogue table.
        if (membership) {
          await db.prepare('UPDATE catalog_state SET product_count=(SELECT COUNT(*) FROM catalog_products WHERE tenant_slug=? AND deleted=0) WHERE tenant_slug=?')
            .bind(slug, slug).run();
        }
      }
      // Clear the persisted retry row only when no newer work arrived while
      // this drain ran; otherwise the queued next drain keeps it until done.
      const hasNewWork = this._pendingCatalogIds.size || this._pendingCatalogRemoved.size
        || this._pendingCatalogAll || this._pendingCatalogMembership;
      if (this._catalogDirtyPersisted && !hasNewWork) {
        this._catalogDirtyPersisted = false;
        try { this.sql.exec("DELETE FROM settings WHERE key='catalog_dirty'"); } catch { /* keep going */ }
      }
    } catch (error) {
      // Keep the failed work at the front of the queue and persist it.
      for (const id of ids) this._pendingCatalogIds.add(id);
      for (const id of removed) this._pendingCatalogRemoved.add(id);
      if (all) this._pendingCatalogAll = true;
      if (membership) this._pendingCatalogMembership = true;
      this._catalogDirtyPersisted = true;
      try {
        const pendingIds = [...this._pendingCatalogIds];
        const pendingRemoved = [...this._pendingCatalogRemoved];
        // Never truncate a persisted retry list. If it does not fit, persist a
        // full-mirror marker instead; mirrorAllCatalog copies every product and
        // marks missing ones deleted, so nothing can be silently dropped.
        const overflow = pendingIds.length > 2000 || pendingRemoved.length > 2000;
        if (overflow) this._pendingCatalogAll = true;
        this.setSetting('catalog_dirty', overflow
          ? { all: true, membership: true, at: Date.now() }
          : {
            ids: pendingIds,
            removed: pendingRemoved,
            all: !!this._pendingCatalogAll,
            membership: !!this._pendingCatalogMembership,
            at: Date.now(),
          });
      } catch { /* keep retrying from memory */ }
      console.error('Catalog mirror failed', error?.message || error);
    }
  }

  // Full copy of all products into the cloud catalogue. Used once for the
  // first device on a store and for rebuilds. The original rows are not changed.
  async mirrorAllCatalog() {
    const db = this.env?.CATALOG;
    if (!db) return { ok: false };
    const slug = this._tenantSlug || 'sns';
    const now = Date.now();
    await db.prepare('INSERT INTO catalog_state(tenant_slug,version,product_count,migrated_at) VALUES(?,1,0,?) ON CONFLICT(tenant_slug) DO UPDATE SET version=version+1,migrated_at=excluded.migrated_at').bind(slug, now).run();
    const st = await db.prepare('SELECT version FROM catalog_state WHERE tenant_slug=?').bind(slug).first();
    const version = Number(st?.version || 1);
    const seen = new Set();
    let lastId = 0;
    for (;;) {
      const rows = this.all(`SELECT id,name_ar,name_en,category,barcode,sku,unit,price,cost,wholesale,low_stock,expiry,stop_sale,note,description,discount,tax,active,sort,supplier_id,parent_id,variant_label,stock
        FROM products WHERE id>? ORDER BY id LIMIT 400`, lastId);
      if (!rows.length) break;
      const ids = rows.map((r) => r.id);
      const levels = this.all(`SELECT product_id,branch_id,qty FROM stock_levels WHERE product_id IN (${ids.map(() => '?').join(',')})`, ...ids);
      const levelsBy = new Map();
      for (const l of levels) {
        if (!levelsBy.has(l.product_id)) levelsBy.set(l.product_id, {});
        levelsBy.get(l.product_id)[l.branch_id] = l.qty;
      }
      const stmts = rows.map((p) => db.prepare('INSERT INTO catalog_products(tenant_slug,product_id,data,version,deleted,updated_at) VALUES(?,?,?,?,0,?) ON CONFLICT(tenant_slug,product_id) DO UPDATE SET data=excluded.data,version=excluded.version,deleted=0,updated_at=excluded.updated_at')
        .bind(slug, p.id, JSON.stringify({ ...p, stock_levels: levelsBy.get(p.id) || {} }), version, now));
      await db.batch(stmts);
      for (const id of ids) seen.add(id);
      lastId = ids[ids.length - 1];
    }
    // Products removed from the store are marked deleted in the catalogue.
    const existing = (await db.prepare('SELECT product_id, deleted FROM catalog_products WHERE tenant_slug=?').bind(slug).all()).results || [];
    const missing = existing.filter((r) => !r.deleted && !seen.has(Number(r.product_id))).map((r) => Number(r.product_id));
    for (let i = 0; i < missing.length; i += 200) {
      const stmts = missing.slice(i, i + 200).map((id) => db.prepare('UPDATE catalog_products SET deleted=1, version=?, updated_at=? WHERE tenant_slug=? AND product_id=?').bind(version, now, slug, id));
      await db.batch(stmts);
    }
    await db.prepare('UPDATE catalog_state SET product_count=?, migrated_at=? WHERE tenant_slug=?').bind(seen.size, now, slug).run();
    return { ok: true, version, count: seen.size };
  }

  async route(request, url, path) {
    const method = request.method;
    // Large business types (grocery, supermarket, pharmacy, wholesale) keep
    // products and backups on their Windows computer only. Never accept a
    // product list or a backup upload for them on the cloud.
    if (this.env.LOCAL_POS !== '1' && method !== 'GET' && this.isCloudDesktopStore()
      && (path === '/api/products' || path.startsWith('/api/products/') || (path === '/api/backup' && method === 'POST'))) {
      throw { status: 403, code: 'desktop_app_required', message: 'This business type uses the SnS POS Windows app. Products and backups stay on your computer.' };
    }
    // Device registry: each computer or tablet gets its own token. Removing a
    // device revokes its token; the catalogue and transactions stay untouched.
    if (path === '/api/devices' || /^\/api\/devices\/[a-f0-9-]{8,64}$/.test(path)) {
      const db = this.env.CATALOG;
      if (!db) throw { status: 503, code: 'catalog_unavailable', message: 'The device registry is not available.' };
      const slug = this._tenantSlug || 'sns';
      const idMatch = /^\/api\/devices\/([a-f0-9-]{8,64})$/.exec(path);
      if (path === '/api/devices' && method === 'POST') {
        await this.requireUser(request);
        const body = await this.readBody(request);
        const name = this.vStr(body.name ?? '', 'Device name', { max: 60 }) || 'Device';
        const state = await db.prepare('SELECT version FROM catalog_state WHERE tenant_slug=?').bind(slug).first();
        if (!state) { this._catalogAll = true; await this.flushCatalog(); }
        const randomHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
        const id = randomHex(8);
        const token = randomHex(32);
        const now = Date.now();
        await db.prepare('INSERT INTO devices(id,tenant_slug,name,token_hash,created_at,last_sync_version) VALUES(?,?,?,?,?,?)')
          .bind(id, slug, name, await sha(token), now, 0).run();
        return json({ device: { id, name, created_at: now }, token }, 201);
      }
      await this.requireUser(request, 'settings.manage');
      if (path === '/api/devices' && method === 'GET') {
        const rows = (await db.prepare('SELECT id,name,created_at,last_seen_at,last_sync_version,revoked_at FROM devices WHERE tenant_slug=? ORDER BY created_at').bind(slug).all()).results || [];
        return json({ devices: rows, current: request.headers.get('x-device-id') || '' });
      }
      if (idMatch && method === 'PUT') {
        const body = await this.readBody(request);
        const name = this.vStr(body.name ?? '', 'Device name', { max: 60, req: true });
        await db.prepare('UPDATE devices SET name=? WHERE id=? AND tenant_slug=?').bind(name, idMatch[1], slug).run();
        return json({ ok: true });
      }
      if (idMatch && method === 'DELETE') {
        await db.prepare('UPDATE devices SET revoked_at=? WHERE id=? AND tenant_slug=?').bind(Date.now(), idMatch[1], slug).run();
        return json({ ok: true });
      }
      throw { status: 404, code: 'not_found', message: 'Unknown device route.' };
    }
    // Free (D1) versioned catalogue backups. No paid storage is used.
    if (path === '/api/backups' || /^\/api\/backups\/[A-Za-z0-9-]{1,64}$/.test(path) || /^\/api\/backups\/[A-Za-z0-9-]{1,64}\/restore$/.test(path)) {
      const db = this.env.CATALOG;
      if (!db) throw { status: 503, code: 'catalog_unavailable', message: 'Backups are not available.' };
      const slug = this._tenantSlug || 'sns';
      const backupUser = await this.requireUser(request, 'settings.manage');
      const idMatch = /^\/api\/backups\/([A-Za-z0-9-]{1,64})(?:\/restore)?$/.exec(path);
      const isRestore = path.endsWith('/restore');
      if (path === '/api/backups' && method === 'GET') {
        const rows = (await db.prepare('SELECT id,created_at,product_version,product_count,sha256 FROM catalog_backups WHERE tenant_slug=? ORDER BY created_at DESC').bind(slug).all()).results || [];
        return json({ backups: rows });
      }
      if (path === '/api/backups' && method === 'POST') {
        const rows = (await db.prepare('SELECT product_id, data, version FROM catalog_products WHERE tenant_slug=?').bind(slug).all()).results || [];
        const products = rows.map((r) => { let d = {}; try { d = JSON.parse(r.data || '{}'); } catch {} return { id: Number(r.product_id), ...d }; }).sort((a, b) => a.id - b.id);
        const canonical = JSON.stringify(products);
        const hash = await sha(canonical);
        const state = await db.prepare('SELECT version FROM catalog_state WHERE tenant_slug=?').bind(slug).first();
        const ver = Number(state?.version || 0);
        const id = `b${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
        const now = Date.now();
        await db.prepare('INSERT INTO catalog_backups(tenant_slug,id,created_at,product_version,product_count,sha256,data) VALUES(?,?,?,?,?,?,?)')
          .bind(slug, id, now, ver, products.length, hash, canonical).run();
        const old = (await db.prepare('SELECT id FROM catalog_backups WHERE tenant_slug=? ORDER BY created_at DESC LIMIT 100 OFFSET 10').bind(slug).all()).results || [];
        for (const o of old) await db.prepare('DELETE FROM catalog_backups WHERE tenant_slug=? AND id=?').bind(slug, o.id).run();
        return json({ backup: { id, created_at: now, product_version: ver, product_count: products.length, sha256: hash } }, 201);
      }
      if (idMatch && method === 'GET' && !isRestore) {
        const row = await db.prepare('SELECT id,created_at,product_version,product_count,sha256,data FROM catalog_backups WHERE tenant_slug=? AND id=?').bind(slug, idMatch[1]).first();
        if (!row) throw { status: 404, code: 'not_found', message: 'Backup not found.' };
        return json({ backup: row });
      }
      if (idMatch && isRestore && method === 'POST') {
        const snap = await db.prepare('SELECT data,product_version,sha256 FROM catalog_backups WHERE tenant_slug=? AND id=?').bind(slug, idMatch[1]).first();
        if (!snap) throw { status: 404, code: 'not_found', message: 'Backup not found.' };
        let products = [];
        try { products = JSON.parse(snap.data); } catch { throw { status: 400, code: 'backup_corrupt', message: 'Backup data is damaged.' }; }
        if (!Array.isArray(products)) throw { status: 400, code: 'backup_corrupt', message: 'Backup data is damaged.' };
        const sorted = products.slice().sort((a, b) => Number(a.id) - Number(b.id));
        const canonical = JSON.stringify(sorted);
        if (await sha(canonical) !== snap.sha256) throw { status: 400, code: 'backup_corrupt', message: 'Backup integrity check failed.' };
        const current = await db.prepare('SELECT version FROM catalog_state WHERE tenant_slug=?').bind(slug).first();
        const nv = Math.max(Number(current?.version || 0), Number(snap.product_version || 0)) + 1;
        const now = Date.now();
        await db.prepare('DELETE FROM catalog_products WHERE tenant_slug=?').bind(slug).run();
        const stmts = products.map((p) => {
          const { id: pid, ...data } = p;
          return db.prepare('INSERT INTO catalog_products(tenant_slug,product_id,data,version,deleted,updated_at) VALUES(?,?,?,?,0,?)')
            .bind(slug, Number(pid), JSON.stringify(data), nv, now);
        });
        for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
        await db.prepare('INSERT INTO catalog_state(tenant_slug,version,product_count,migrated_at) VALUES(?,?,?,?) ON CONFLICT(tenant_slug) DO UPDATE SET version=excluded.version, product_count=excluded.product_count, migrated_at=excluded.migrated_at')
          .bind(slug, nv, products.length, now).run();
        // Restore the same product list inside the store database too, so
        // checkout, stock and the restored catalogue always match.
        const productRows = [];
        const levels = [];
        for (const p of products) {
          const { stock_levels: sl, stock_total, branch, ...rest } = p;
          productRows.push(rest);
          for (const [bid, qty] of Object.entries(sl || {})) {
            const n = Number(qty);
            if (Number.isFinite(n)) levels.push({ product_id: p.id, branch_id: Number(bid) || 1, qty: Math.round(n * 1000) / 1000 });
          }
        }
        this.restoreBackup(backupUser, { products: productRows, stock_levels: levels });
        this._catalogAll = true;
        try { await this.flushCatalog(); } catch { /* the mirror retries later */ }
        return json({ ok: true, version: nv, count: products.length });
      }
      if (idMatch && method === 'DELETE' && !isRestore) {
        await db.prepare('DELETE FROM catalog_backups WHERE tenant_slug=? AND id=?').bind(slug, idMatch[1]).run();
        return json({ ok: true });
      }
      throw { status: 404, code: 'not_found', message: 'Unknown backup route.' };
    }
    if (method === 'POST' && path === '/api/setup') {
      if (this.hasAccount()) throw { status: 409, code: 'already_setup', message: 'An account exists. Sign in.' };
      if (!this.rateLimit(`setup:${this.clientIp(request)}`, 5, 15 * 60000)) throw { status: 429, code: 'slow_down', message: 'Too many tries. Wait a bit.' };
      const body = await this.readBody(request);
      const password = this.vStr(body.password, 'password', { max: 200, req: true });
      if (password.length < 6) throw { status: 400, code: 'weak_password', message: 'Use at least 6 characters.' };
      const email = this.cleanEmail(this.vStr(body.email, 'email', { max: 160, req: true }));
      const invited = String(this.getSetting('invited_email') || '').toLowerCase();
      if (invited && email !== invited)
        throw { status: 403, code: 'wrong_email', message: 'Use the email address your provider registered for this store.' };
      this.setSetting('account', { pass: await this.hashPassword(password), email });
      this.sql.exec('DELETE FROM settings WHERE key=?', 'invited_email');
      return json({ ok: true });
    }
    // Break-glass password reset. Only exists while a RESET_KEY secret is set on the Worker.
    if (method === 'POST' && path === '/api/reset') {
      const expected = this.env.RESET_KEY;
      if (!expected || expected.length < 32) throw { status: 404, code: 'not_found', message: 'Not found.' };
      if (!(await same(await sha(request.headers.get('x-reset-key') || ''), await sha(expected))))
        throw { status: 403, code: 'forbidden', message: 'Reset is not authorized.' };
      const body = await this.readBody(request);
      const password = this.vStr(body.password, 'password', { max: 200, req: true });
      if (password.length < 6) throw { status: 400, code: 'weak_password', message: 'Use at least 6 characters.' };
      this.setSetting('account', { pass: await this.hashPassword(password) });
      this.sql.exec('DELETE FROM sessions');
      return json({ ok: true });
    }
    if (method === 'POST' && path === '/api/login') {
      if (!this.rateLimit(`login:${this.clientIp(request)}`, 25, 15 * 60000)) throw { status: 429, code: 'slow_down', message: 'Too many tries. Wait a bit.' };
      const body = await this.readBody(request);
      const account = this.getSetting('account') || null;
      const text = (value) => (typeof value === 'string' ? value.trim() : '');
      // One form accepts three shapes:
      //   { identifier: "email", secret: "password" }  owner by email
      //   { identifier: "Ahmad", secret: "1234" }      employee by name or id + PIN
      //   { password: "..." }                          legacy owner password only
      //   { employee: "Ahmad", pin: "1234" }           legacy employee shape
      const identifier = text(body.identifier ?? body.email ?? body.username ?? body.employee);
      const secret = text(body.secret) || text(body.pin) || (typeof body.password === 'string' ? body.password : '');
      let employee = null;
      let ok = false;
      const ownerPasswordOk = async () => !!account && (await this.verifyPassword(secret, account.pass));
      if (identifier) {
        const looksLikeEmail = identifier.includes('@');
        if (!looksLikeEmail) {
          employee = this.one('SELECT * FROM employees WHERE active=1 AND (id=? OR name=?)',
            Number(identifier) || -1, identifier);
          if (employee) ok = !!employee.pin_hash && (await this.verifyPassword(secret, employee.pin_hash));
        }
        if (!ok) {
          const accountEmail = text(account?.email).toLowerCase();
          const accountUser = text(account?.username).toLowerCase();
          const given = identifier.toLowerCase();
          const identityMatches = !accountEmail && !accountUser
            ? false
            : given === accountEmail || given === accountUser;
          if (identityMatches && (await ownerPasswordOk())) ok = true;
          else if (looksLikeEmail && !accountEmail && (await ownerPasswordOk())) {
            // Old accounts created before emails existed: accept the password once,
            // so the owner can still get in and set an email in Settings.
            ok = true;
          }
        }
      } else if (text(account?.email)) {
        // Once an email is on file it is part of the sign-in, not optional.
        throw { status: 401, code: 'email_required', message: 'Enter the email registered for this store.' };
      } else {
        ok = await ownerPasswordOk();
      }
      if (!ok) throw {
        status: 401, code: 'bad_credentials',
        message: employee ? 'PIN is not correct.' : 'Email or password is not correct.',
      };
      const token = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
      const csrf = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
      this.sql.exec('INSERT INTO sessions(token_hash,csrf,expires_at,employee_id,role) VALUES(?,?,?,?,?)',
        await sha(token), csrf, Date.now() + 12 * 3600_000, employee?.id || null, employee?.role || 'owner');
      this.sql.exec('DELETE FROM sessions WHERE expires_at<?', Date.now());
      const secure = url.protocol === 'https:' ? ' Secure;' : '';
      return json({ ok: true, csrf, employee: employee ? { id: employee.id, name: employee.name, role: employee.role } : null },
        200, { 'set-cookie': `pos_sid=${token}; Path=/; HttpOnly;${secure} SameSite=Lax; Max-Age=43200` });
    }
    if (method === 'POST' && path === '/api/logout') {
      const cookie = request.headers.get('cookie') || '';
      const token = /pos_sid=([a-f0-9]{64})/.exec(cookie)?.[1];
      if (token) this.sql.exec('DELETE FROM sessions WHERE token_hash=?', await sha(token));
      return json({ ok: true }, 200, { 'set-cookie': 'pos_sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' });
    }
    if (method === 'GET' && path === '/api/state') {
      const raw = request.headers.get('x-tenant-features');
      const user = await this.sessionUser(request);
      let plan = '';
      try { plan = decodeURIComponent(request.headers.get('x-tenant-plan') || ''); } catch { plan = ''; }
      const endsAt = Number(request.headers.get('x-tenant-expires')) || 0;
      const subscription = {
        number: request.headers.get('x-tenant-sub') || '',
        plan,
        endsAt: endsAt || null,
        expired: !!endsAt && endsAt < Date.now(),
      };
      // A store that has never recorded a product or a sale is still being set up.
      const hasAccount = this.hasAccount();
      const productCount = this.cacheGet('products:count', 300_000, () => Number(this.one('SELECT COUNT(*) AS n FROM products').n || 0));
      const fresh = !!user && !this.getSetting('onboarding_done') && !productCount
        && !this.one('SELECT 1 AS n FROM sales LIMIT 1');
      let businessCategory = '';
      try { businessCategory = decodeURIComponent(request.headers.get('x-tenant-category') || ''); } catch { businessCategory = ''; }
      if (!businessCategory) businessCategory = (this.getSetting('tenant_meta') || {}).category || '';
      return json({
        needsSetup: !hasAccount,
        invitedEmail: hasAccount ? '' : (this.getSetting('invited_email') || ''),
        needsOnboarding: fresh,
        authed: !!user,
        businessCategory,
        needsDesktop: needsDesktopApp(businessCategory, productCount),
        features: raw === null ? null : raw.split(',').filter(Boolean),
        subscription,
        user: user ? {
          name: user.name, role: user.role, permissions: user.permissions,
          employeeId: user.employeeId, branchId: user.branchId,
        } : null,
        branches: user ? this.all('SELECT id,name,active FROM branches ORDER BY id') : [],
        employees: user ? this.all('SELECT id,name,role,branch_id FROM employees WHERE active=1 ORDER BY name') : [],
      });
    }

    if (path === '/api/products/import' && method === 'POST') {
      const importer = await this.requireUser(request, 'products.manage');
      const body = await this.readBody(request);
      const maxImport = this.env.LOCAL_POS === '1' ? 25000 : 2000;
      if (!Array.isArray(body.products) || !body.products.length || body.products.length > maxImport)
        throw { status: 400, code: 'invalid', message: `Send between 1 and ${maxImport} products per request.` };
      const branch = this.branchFor(importer, body.branch_id);
      this._bulk = true;
      let result;
      try {
      result = this.ctx.storage.transactionSync(() => {
        let inserted = 0, updated = 0, unchanged = 0;
        const lowTouched = new Set();
        let ftsNeedsRebuild = false;
        this.ftsDefer();
        // Load the match keys once per batch. A large catalogue import then
        // costs one read per existing product, not one query per row, and an
        // unchanged row writes nothing at all (safe to run again after a stop).
        const nameKey = (value) => String(value || '').trim().toLowerCase();
        const byBarcode = new Map();
        const byName = new Map();
        for (const row of this.all(`SELECT p.id,p.barcode,p.name_ar,p.name_en,p.sku,p.description,p.category,p.unit,p.price,p.cost,p.stock,
            p.low_stock,p.expiry,p.stop_sale,p.note,p.discount,p.tax,p.active,p.sort,COALESCE(sl.qty,p.stock) AS branch_qty
          FROM products p LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=?`, branch.id)) {
          if (row.barcode) byBarcode.set(row.barcode, row);
          else {
            for (const key of [nameKey(row.name_ar), nameKey(row.name_en)]) if (key) byName.set(key, row);
          }
        }
        const remember = (row) => {
          if (row.barcode) byBarcode.set(row.barcode, row);
          else for (const key of [nameKey(row.name_ar), nameKey(row.name_en)]) if (key) byName.set(key, row);
        };
        for (const [index, raw] of body.products.entries()) {
          const row = index + 1;
          const nameAr = this.vStr(raw.name_ar ?? raw.nameAr ?? '', `row ${row} name_ar`, { max: 120 });
          const nameEn = this.vStr(raw.name_en ?? raw.nameEn ?? '', `row ${row} name_en`, { max: 120 });
          if (!nameAr && !nameEn) throw { status: 400, code: 'invalid', message: `Row ${row} needs a product name.` };
          const barcode = this.vStr(raw.barcode ?? '', `row ${row} barcode`, { max: 64 });
          const product = {
            name_ar: nameAr || nameEn, name_en: nameEn || nameAr,
            category: this.vStr(raw.category ?? '', `row ${row} category`, { max: 60 }),
            sku: this.vStr(raw.sku ?? '', `row ${row} sku`, { max: 60 }),
            barcode,
            unit: this.vStr(raw.unit ?? '', `row ${row} unit`, { max: 30 }),
            price: this.vInt(raw.price ?? 0, `row ${row} price`, { max: 100_000_000 }),
            cost: this.vInt(raw.cost ?? 0, `row ${row} cost`, { max: 100_000_000 }),
            stock: this.vInt(raw.stock ?? 0, `row ${row} stock`, { min: -1_000_000, max: 1_000_000 }),
            low_stock: this.vInt(raw.low_stock ?? 5, `row ${row} low_stock`, { min: 0, max: 1_000_000 }),
            expiry: this.vStr(raw.expiry ?? '', `row ${row} expiry`, { max: 20 }),
            stop_sale: raw.stop_sale === true || raw.stop_sale === 1 || ['1', 'true', 'yes'].includes(String(raw.stop_sale).toLowerCase()) ? 1 : 0,
            note: this.vStr(raw.note ?? '', `row ${row} note`, { max: 200 }),
            description: this.vStr(raw.description ?? '', `row ${row} description`, { max: 400 }),
            discount: this.vInt(raw.discount ?? 0, `row ${row} discount`, { min: 0, max: 100 }),
            tax: this.vInt(raw.tax ?? 15, `row ${row} tax`, { min: 0, max: 100 }),
            active: raw.active === false || raw.active === 0 || ['0', 'false', 'no', 'archived'].includes(String(raw.active).toLowerCase()) ? 0 : 1,
            sort: this.vInt(raw.sort ?? 0, `row ${row} sort`, { min: -100000, max: 100000 }),
          };
          const buyName = [nameKey(product.name_ar), nameKey(product.name_en)];
          const existing = product.barcode ? byBarcode.get(product.barcode) : (byName.get(buyName[0]) || byName.get(buyName[1]) || null);
          if (existing) {
            const description = product.description || existing.description || '';
            const sku = product.sku || existing.sku || '';
            const branchQty = Number(existing.branch_qty ?? existing.stock ?? 0);
            const same = existing.name_ar === product.name_ar && existing.name_en === product.name_en
              && (existing.category || '') === product.category && (existing.sku || '') === sku
              && (existing.barcode || '') === product.barcode && (existing.unit || '') === product.unit
              && existing.price === product.price && (existing.cost || 0) === product.cost
              && (existing.low_stock ?? 5) === product.low_stock && (existing.expiry || '') === product.expiry
              && (existing.stop_sale || 0) === product.stop_sale && (existing.note || '') === product.note
              && (existing.description || '') === description && (existing.discount || 0) === product.discount
              && (existing.tax ?? 15) === product.tax && (existing.active ?? 1) === product.active
              && (existing.sort || 0) === product.sort && branchQty === product.stock;
            if (same) { unchanged++; continue; }
            const totalStock = Math.max(0, Number(existing.stock || 0) - branchQty + product.stock);
            const lowChanged = existing.name_ar !== product.name_ar || existing.name_en !== product.name_en
              || Number(existing.low_stock ?? 5) !== product.low_stock || Number(existing.active ?? 1) !== product.active
              || branchQty !== product.stock;
            const ftsChanged = existing.name_ar !== product.name_ar || existing.name_en !== product.name_en
              || (existing.barcode || '') !== product.barcode || (existing.sku || '') !== sku;
            this.sql.exec(`UPDATE products SET name_ar=?,name_en=?,category=?,sku=?,barcode=?,unit=?,price=?,cost=?,stock=?,low_stock=?,
              expiry=?,stop_sale=?,note=?,description=?,discount=?,tax=?,active=?,sort=? WHERE id=?`,
              product.name_ar, product.name_en, product.category, sku, product.barcode, product.unit, product.price, product.cost, totalStock, product.low_stock,
              product.expiry, product.stop_sale, product.note, description, product.discount, product.tax, product.active, product.sort, existing.id);
            if (branchQty !== product.stock) {
              this.sql.exec(`INSERT INTO stock_levels(product_id,branch_id,qty) VALUES(?,?,?)
                ON CONFLICT(product_id,branch_id) DO UPDATE SET qty=excluded.qty`, existing.id, branch.id, product.stock);
              this.sql.exec('INSERT INTO stock_moves(ts,product_id,branch_id,qty,kind,ref,note,employee,balance) VALUES(?,?,?,?,?,?,?,?,?)',
                Date.now(), existing.id, branch.id, product.stock - branchQty, 'import', '', '', importer.name, product.stock);
            }
            Object.assign(existing, product, { sku, description, stock: totalStock, branch_qty: product.stock });
            this._catalogIds?.add(existing.id);
            if (lowChanged) lowTouched.add(existing.id);
            if (ftsChanged) ftsNeedsRebuild = true;
            updated++;
          } else {
            const newId = this.run(`INSERT INTO products(name_ar,name_en,category,sku,barcode,unit,price,cost,stock,low_stock,expiry,stop_sale,note,description,discount,tax,active,sort)
              VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
              product.name_ar, product.name_en, product.category, product.sku, product.barcode, product.unit, product.price, product.cost, product.stock, product.low_stock,
              product.expiry, product.stop_sale, product.note, product.description, product.discount, product.tax, product.active, product.sort);
            if (product.stock) {
              // Seed the opening level directly. Bulk imports do not write one
              // opening stock move per product: that would cost one table row and
              // one index row for every imported item. The batch is recorded in
              // audit_log, and every later stock change still writes a move.
              this.sql.exec('INSERT INTO stock_levels(product_id,branch_id,qty) VALUES(?,?,?)', newId, branch.id, product.stock);
            }
            remember({ id: newId, ...product, branch_qty: product.stock });
            this._catalogIds?.add(newId);
            lowTouched.add(newId);
            ftsNeedsRebuild = true;
            inserted++;
          }
        }
        this.cacheDrop(['products:summary:', 'alerts:', 'dashboard:', 'legacyreport:', 'insights', 'posstats:']);
        if (lowTouched.size) this.refreshLowStockFor([...lowTouched]);
        // Rebuild FTS only when a name, barcode or SKU changed; a price or
        // category update reuses the existing index. Always put triggers back.
        this.ftsRestore(ftsNeedsRebuild);
        if (inserted) this._catalogMembership = true;
        this.audit(importer, 'products.import', 'product', 0, { inserted, updated, unchanged, branch: branch.id }, branch.id);
        return { inserted, updated, unchanged };
      });
      } finally { this._bulk = false; }
      return json({ ok: true, ...result });
    }

    if (path === '/api/products/meta' && method === 'GET') {
      const user = await this.requireUser(request);
      const branch = this.branchFor(user, url.searchParams.get('branch'));
      const meta = this.cacheGet('products:meta', 300_000, () => {
        const categories = this.all('SELECT category, COUNT(*) AS n FROM products WHERE active=1 GROUP BY category');
        const units = this.all("SELECT DISTINCT unit FROM products WHERE active=1 AND unit<>'' ORDER BY unit").map((r) => r.unit);
        const suppliers = this.all('SELECT DISTINCT supplier_id FROM products WHERE active=1 AND supplier_id IS NOT NULL').map((r) => Number(r.supplier_id));
        const total = this.one('SELECT COUNT(*) AS n FROM products WHERE active=1').n;
        return { total, categories, units, suppliers };
      }, true);
      return json({ ...meta, branch });
    }
    if (path === '/api/products/lookup' && method === 'GET') {
      const user = await this.requireUser(request);
      const branch = this.branchFor(user, url.searchParams.get('branch'));
      const q = String(url.searchParams.get('q') || '').trim();
      const idRaw = String(url.searchParams.get('id') || '').trim();
      const fields = this.productFields();
      let row = null;
      if (q) {
        // INDEXED BY: without it SQLite prefers the (active, expiry) index here
        // and scans every active product for a barcode that has its own index.
        row = this.one(`SELECT ${fields} FROM products p INDEXED BY idx_products_barcode LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=?
          WHERE p.active=1 AND p.stop_sale=0 AND p.barcode=? AND p.barcode<>'' LIMIT 1`, branch.id, q) || null;
        if (!row) row = this.one(`SELECT ${fields} FROM products p INDEXED BY idx_products_sku LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=?
          WHERE p.active=1 AND p.stop_sale=0 AND p.sku=? AND p.sku<>'' LIMIT 1`, branch.id, q) || null;
      }
      const idNum = /^#?(\d+)$/.exec(idRaw || q);
      if (!row && idNum && (idRaw || q.startsWith('#'))) {
        row = this.one(`SELECT ${fields} FROM products p LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=?
          WHERE p.id=? AND p.active=1 AND p.stop_sale=0 LIMIT 1`, branch.id, Number(idNum[1])) || null;
      }
      return json({ branch, product: row });
    }
    if (path === '/api/products') {
      const user = await this.requireUser(request);
      if (method === 'GET') {
        return json(this.productList(url, this.branchFor(user, url.searchParams.get('branch'))));
      }
      if (method === 'POST') {
        await this.requireUser(request, 'products.manage');
        const body = await this.readBody(request);
        const nameArIn = this.vStr(body.name_ar, 'name_ar', { max: 120 });
        const nameEnIn = this.vStr(body.name_en, 'name_en', { max: 120 });
        if (!nameArIn && !nameEnIn)
          throw { status: 400, code: 'name_required', message: 'Enter the product name in Arabic or English.' };
        const product = {
          name_ar: nameArIn || nameEnIn,
          name_en: nameEnIn || nameArIn,
          category: this.vStr(body.category, 'category', { max: 60 }),
          barcode: this.vStr(body.barcode ?? '', 'barcode', { max: 64 }),
          sku: this.vStr(body.sku ?? '', 'sku', { max: 60 }),
          unit: this.vStr(body.unit ?? '', 'unit', { max: 30 }),
          price: this.vInt(body.price, 'price', { max: 100_000_000 }),
          cost: this.vInt(body.cost ?? 0, 'cost', { max: 100_000_000 }),
          wholesale: this.vInt(body.wholesale ?? 0, 'wholesale', { max: 100_000_000 }),
          stock: this.vInt(body.stock ?? 0, 'stock', { min: -1_000_000, max: 1_000_000 }),
          low_stock: this.vInt(body.low_stock ?? 5, 'low_stock', { min: 0, max: 1_000_000 }),
          expiry: this.vStr(body.expiry ?? '', 'expiry', { max: 20 }),
          stop_sale: body.stop_sale ? 1 : 0,
          note: this.vStr(body.note ?? '', 'note', { max: 200 }),
          description: this.vStr(body.description ?? '', 'description', { max: 400 }),
          supplier_id: body.supplier_id ? Number(body.supplier_id) : null,
          parent_id: body.parent_id ? Number(body.parent_id) : null,
          variant_label: this.vStr(body.variant_label ?? '', 'variant', { max: 60 }),
          discount: this.vInt(body.discount ?? 0, 'discount', { min: 0, max: 100 }),
          tax: this.vInt(body.tax ?? 15, 'tax', { min: 0, max: 100 }),
          active: body.active === false ? 0 : 1,
          sort: this.vInt(body.sort ?? 0, 'sort', { max: 100000 }),
        };
        if (product.barcode && this.one("SELECT id FROM products WHERE barcode=? AND barcode<>''", product.barcode))
          throw { status: 409, code: 'duplicate_barcode', message: 'That barcode is already used by another product.' };
        const branch = this.branchFor(user, body.branch_id);
        const id = this.ctx.storage.transactionSync(() => {
          const productId = this.run(`INSERT INTO products(name_ar,name_en,category,barcode,sku,unit,price,cost,wholesale,stock,
            low_stock,expiry,stop_sale,note,description,supplier_id,parent_id,variant_label,discount,tax,active,sort,image)
            VALUES(?,?,?,?,?,?,?,?,?,0,?,?,?,?,?,?,?,?,?,?,?,?,'')`,
            product.name_ar, product.name_en, product.category, product.barcode, product.sku, product.unit,
            product.price, product.cost, product.wholesale, product.low_stock, product.expiry, product.stop_sale,
            product.note, product.description, product.supplier_id, product.parent_id, product.variant_label,
            product.discount, product.tax, product.active, product.sort);
          if (product.stock) this.setStock(productId, branch.id, product.stock, { kind: 'opening', employee: user.name });
          return productId;
        });
        // setStock already maintained the low-stock index for a product with
        // opening stock. Only a zero-stock product needs the refresh here.
        if (!product.stock) this.lowStockRefresh(id);
        this._catalogMembership = true;
        this.audit(user, 'product.create', 'product', id, product.name_en, branch.id);
        return json({ product: this.one('SELECT * FROM products WHERE id=?', id) }, 201);
      }
    }
    const productMatch = /^\/api\/products\/(\d+)$/.exec(path);
    if (productMatch) {
      const id = Number(productMatch[1]);
      const existing = this.one('SELECT * FROM products WHERE id=?', id);
      if (!existing) throw { status: 404, code: 'not_found', message: 'Product not found.' };
      if (method === 'GET') {
        const user = await this.requireUser(request);
        const branch = this.branchFor(user, url.searchParams.get('branch'));
        const stock = this.stockAt(id, branch.id);
        return json({ product: { ...existing, stock_total: existing.stock, stock }, branch });
      }
      if (method === 'PUT') {
        const user = await this.requireUser(request, 'products.manage');
        const body = await this.readBody(request);
        const nameArIn = this.vStr(body.name_ar ?? existing.name_ar, 'name_ar', { max: 120 });
        const nameEnIn = this.vStr(body.name_en ?? existing.name_en, 'name_en', { max: 120 });
        if (!nameArIn && !nameEnIn)
          throw { status: 400, code: 'name_required', message: 'Enter the product name in Arabic or English.' };
        const next = {
          name_ar: nameArIn || nameEnIn,
          name_en: nameEnIn || nameArIn,
          category: this.vStr(body.category ?? existing.category, 'category', { max: 60 }),
          barcode: this.vStr(body.barcode ?? existing.barcode ?? '', 'barcode', { max: 64 }),
          sku: this.vStr(body.sku ?? existing.sku ?? '', 'sku', { max: 60 }),
          unit: this.vStr(body.unit ?? existing.unit ?? '', 'unit', { max: 30 }),
          price: this.vInt(body.price ?? existing.price, 'price', { max: 100_000_000 }),
          cost: this.vInt(body.cost ?? existing.cost ?? 0, 'cost', { max: 100_000_000 }),
          wholesale: this.vInt(body.wholesale ?? existing.wholesale ?? 0, 'wholesale', { max: 100_000_000 }),
          low_stock: this.vInt(body.low_stock ?? existing.low_stock, 'low_stock', { min: 0, max: 1_000_000 }),
          expiry: this.vStr(body.expiry ?? existing.expiry ?? '', 'expiry', { max: 20 }),
          stop_sale: body.stop_sale === undefined ? Number(existing.stop_sale || 0) : body.stop_sale ? 1 : 0,
          note: this.vStr(body.note ?? existing.note ?? '', 'note', { max: 200 }),
          description: this.vStr(body.description ?? existing.description ?? '', 'description', { max: 400 }),
          supplier_id: body.supplier_id === undefined ? existing.supplier_id : (body.supplier_id ? Number(body.supplier_id) : null),
          variant_label: this.vStr(body.variant_label ?? existing.variant_label ?? '', 'variant', { max: 60 }),
          discount: this.vInt(body.discount ?? existing.discount ?? 0, 'discount', { min: 0, max: 100 }),
          tax: this.vInt(body.tax ?? existing.tax ?? 15, 'tax', { min: 0, max: 100 }),
          active: body.active === undefined ? existing.active : body.active ? 1 : 0,
          sort: this.vInt(body.sort ?? existing.sort, 'sort', { max: 100000 }),
        };
        if (next.barcode && this.one("SELECT id FROM products WHERE barcode=? AND barcode<>'' AND id<>?", next.barcode, id))
          throw { status: 409, code: 'duplicate_barcode', message: 'That barcode is already used by another product.' };
        const branch = this.branchFor(user, body.branch_id);
        this.ctx.storage.transactionSync(() => {
          this.sql.exec(`UPDATE products SET name_ar=?,name_en=?,category=?,barcode=?,sku=?,unit=?,price=?,cost=?,wholesale=?,
            low_stock=?,expiry=?,stop_sale=?,note=?,description=?,supplier_id=?,variant_label=?,discount=?,tax=?,active=?,sort=? WHERE id=?`,
            next.name_ar, next.name_en, next.category, next.barcode, next.sku, next.unit, next.price, next.cost, next.wholesale,
            next.low_stock, next.expiry, next.stop_sale, next.note, next.description, next.supplier_id, next.variant_label,
            next.discount, next.tax, next.active, next.sort, id);
          if (body.stock !== undefined) {
            const target = this.vInt(body.stock, 'stock', { min: -1_000_000, max: 1_000_000 });
            this.setStock(id, branch.id, target, { kind: 'adjust', note: 'Product edit', employee: user.name });
          }
        });
        // The index row copies names, low_stock and stock. A plain price edit
        // does not change any of them, so skip the refresh unless they changed.
        const lowChanged = next.name_ar !== existing.name_ar || next.name_en !== existing.name_en
          || Number(next.low_stock) !== Number(existing.low_stock) || Number(next.active) !== Number(existing.active);
        if (lowChanged) this.lowStockRefresh(id);
        this.audit(user, 'product.update', 'product', id, next.name_en, branch.id);
        return json({ product: this.one('SELECT * FROM products WHERE id=?', id) });
      }
      if (method === 'DELETE') {
        const user = await this.requireUser(request, 'products.manage');
        // A stock move is written for every sale, purchase, return and
        // adjustment, and stock_moves(product_id, branch_id) is indexed. The
        // sale_items scan is only a fallback for restored data without moves.
        const used = this.one('SELECT 1 AS n FROM stock_moves WHERE product_id=? LIMIT 1', id)
          || this.one('SELECT 1 AS n FROM sale_items WHERE product_id=? LIMIT 1', id);
        if (used) {
          this.sql.exec('UPDATE products SET active=0 WHERE id=?', id);
          this.sql.exec('DELETE FROM low_stock_index WHERE product_id=?', id);
          this.audit(user, 'product.archive', 'product', id, existing.name_en);
          return json({ ok: true, archived: true });
        }
        this.sql.exec('DELETE FROM products WHERE id=?', id);
        this.sql.exec('DELETE FROM stock_levels WHERE product_id=?', id);
        this.sql.exec('DELETE FROM low_stock_index WHERE product_id=?', id);
        this._catalogMembership = true;
        this.audit(user, 'product.delete', 'product', id, existing.name_en);
        return json({ ok: true });
      }
    }
    const stockMatch = /^\/api\/products\/(\d+)\/stock$/.exec(path);
    if (stockMatch && method === 'POST') {
      const user = await this.requireUser(request, 'inventory.adjust');
      const id = Number(stockMatch[1]);
      const existing = this.one('SELECT * FROM products WHERE id=?', id);
      if (!existing) throw { status: 404, code: 'not_found', message: 'Product not found.' };
      const body = await this.readBody(request);
      const delta = this.vInt(body.delta, 'delta', { min: -1_000_000, max: 1_000_000 });
      const branch = this.branchFor(user, body.branch_id);
      const current = this.stockAt(id, branch.id);
      const next = body.absolute ? delta : Math.max(0, current + delta);
      if (next !== current) {
        this.setStock(id, branch.id, next, {
          kind: body.reason === 'damaged' ? 'damaged' : 'adjust',
          note: this.vStr(body.note ?? '', 'note', { max: 200 }), employee: user.name,
        });
        this.audit(user, 'stock.adjust', 'product', id, { delta: next - current, reason: body.reason || 'adjust' }, branch.id);
      }
      return json({ product: this.one('SELECT * FROM products WHERE id=?', id), stock: next });
    }
    if (path === '/api/settings') {
      const user = await this.requireUser(request);
      if (method === 'GET') {
        const seller = { ...DEFAULT_SETTINGS.seller, ...this.getSetting('seller') };
        const store = { ...DEFAULT_SETTINGS.store, ...this.getSetting('store') };
        const receipt = this.receiptSettings();
        return json({
          settings: { seller, store, receipt, prefix: this.getSetting('prefix') || 'SNS', alerts: this.alertSettings() },
          branches: this.all('SELECT id,name,phone,address,active FROM branches ORDER BY id'),
        });
      }
      if (method === 'PUT') {
        await this.requireUser(request, 'settings.manage');
        const body = await this.readBody(request);
        if (body.seller) {
          const current = { ...DEFAULT_SETTINGS.seller, ...this.getSetting('seller') };
          const logo = this.vStr(body.seller.logo ?? current.logo ?? '', 'seller.logo', { max: 160_000 });
          if (logo && !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(logo))
            throw { status: 400, code: 'invalid', message: 'seller.logo must be a PNG, JPEG or WebP image.' };
          this.setSetting('seller', {
            name: this.vStr(body.seller.name ?? current.name, 'seller.name', { max: 120, req: true }),
            vat: this.vStr(body.seller.vat ?? current.vat, 'seller.vat', { max: 20 }),
            crn: this.vStr(body.seller.crn ?? current.crn ?? '', 'seller.crn', { max: 20 }),
            branch_name: this.vStr(body.seller.branch_name ?? current.branch_name ?? '', 'seller.branch_name', { max: 80 }),
            website: this.vStr(body.seller.website ?? current.website ?? '', 'seller.website', { max: 120 }),
            address: this.vStr(body.seller.address ?? current.address, 'seller.address', { max: 200 }),
            street: this.vStr(body.seller.street ?? current.street, 'seller.street', { max: 120 }),
            building: this.vStr(body.seller.building ?? current.building, 'seller.building', { max: 10 }),
            district: this.vStr(body.seller.district ?? current.district, 'seller.district', { max: 80 }),
            city: this.vStr(body.seller.city ?? current.city, 'seller.city', { max: 80 }),
            postal: this.vStr(body.seller.postal ?? current.postal, 'seller.postal', { max: 10 }),
            logo,
          });
        }
        if (body.store) {
          const current = { ...DEFAULT_SETTINGS.store, ...this.getSetting('store') };
          const st = body.store;
          this.setSetting('store', {
            phone: this.vStr(st.phone ?? current.phone, 'store.phone', { max: 30 }),
            email: this.vStr(st.email ?? current.email, 'store.email', { max: 120 }),
            currency: this.vStr(st.currency ?? current.currency, 'store.currency', { max: 12 }),
            currency_decimals: this.vInt(st.currency_decimals ?? current.currency_decimals, 'store.currency_decimals', { min: 0, max: 3 }),
            quantity_decimals: this.vInt(st.quantity_decimals ?? current.quantity_decimals, 'store.quantity_decimals', { min: 0, max: 3 }),
            vat_rate: this.vInt(st.vat_rate ?? current.vat_rate, 'store.vat_rate', { min: 0, max: 100 }),
            timezone: this.vStr(st.timezone ?? current.timezone, 'store.timezone', { max: 60 }),
            receipts_per_sale: this.vInt(st.receipts_per_sale ?? current.receipts_per_sale, 'store.receipts_per_sale', { min: 1, max: 5 }),
            allow_negative: st.allow_negative ?? current.allow_negative,
            expiry_alert: st.expiry_alert ?? current.expiry_alert,
            allow_loss: st.allow_loss ?? current.allow_loss,
            show_profit: st.show_profit ?? current.show_profit,
            merge_returns: st.merge_returns ?? current.merge_returns,
            credit_sales: st.credit_sales ?? current.credit_sales,
            vat_included: st.vat_included ?? current.vat_included,
            vat_enabled: st.vat_enabled ?? current.vat_enabled,
            offline_enabled: st.offline_enabled ?? current.offline_enabled,
            offline_cash_only: st.offline_cash_only ?? current.offline_cash_only,
          });
        }
        if (body.alerts) {
          const cur = this.alertSettings();
          const a = body.alerts;
          const next = { ...cur };
          for (const key of ['low_stock', 'payment_failed', 'printer_failed', 'unusual_discount', 'excessive_refund', 'register_discrepancy'])
            if (a[key] !== undefined) next[key] = !!a[key];
          const bounds = { discount_pct: 100, refund_amount: 100_000_000, refund_count: 1000, cash_diff: 100_000_000 };
          for (const [key, max] of Object.entries(bounds)) {
            const n = Math.round(Number(a[key]));
            if (a[key] !== undefined && Number.isFinite(n) && n >= 0) next[key] = Math.min(max, n);
          }
          this.setSetting('alerts', next);
        }
        if (body.receipt) {
          const current = this.receiptSettings();
          const r = body.receipt;
          this.setSetting('receipt', {
            header_ar: this.vStr(r.header_ar ?? current.header_ar, 'header_ar', { max: 120 }),
            header_en: this.vStr(r.header_en ?? current.header_en, 'header_en', { max: 120 }),
            footer_ar: this.vStr(r.footer_ar ?? current.footer_ar, 'footer_ar', { max: 160 }),
            footer_en: this.vStr(r.footer_en ?? current.footer_en, 'footer_en', { max: 160 }),
            thank_you_ar: this.vStr(r.thank_you_ar ?? current.thank_you_ar ?? '', 'thank_you_ar', { max: 160 }),
            thank_you_en: this.vStr(r.thank_you_en ?? current.thank_you_en ?? '', 'thank_you_en', { max: 160 }),
            show_logo: r.show_logo ?? current.show_logo,
            width: ['80', 'a4'].includes(r.width) ? r.width : current.width,
            font: ['s', 'm', 'l'].includes(r.font) ? r.font : current.font,
            lang: ['auto', 'ar', 'en'].includes(r.lang) ? r.lang : current.lang,
            layout: ['classic', 'compact', 'modern'].includes(r.layout) ? r.layout : current.layout,
            logo_pos: ['center', 'start', 'end'].includes(r.logo_pos) ? r.logo_pos : current.logo_pos,
            align: ['center', 'start', 'end'].includes(r.align) ? r.align : current.align,
            spacing: ['tight', 'normal', 'wide'].includes(r.spacing) ? r.spacing : current.spacing,
            show_hijri: r.show_hijri ?? current.show_hijri,
            show_vat_lines: r.show_vat_lines ?? current.show_vat_lines,
            auto_print: r.auto_print ?? current.auto_print,
            show_cashier: r.show_cashier ?? current.show_cashier,
            show_customer: r.show_customer ?? current.show_customer,
            show_branch: r.show_branch ?? current.show_branch,
            show_vat_no: r.show_vat_no ?? current.show_vat_no,
            show_crn: r.show_crn ?? current.show_crn,
            show_address: r.show_address ?? current.show_address,
            phone: this.vStr(r.phone ?? current.phone ?? '', 'receipt.phone', { max: 30 }),
            show_phone: r.show_phone ?? current.show_phone,
            show_email: r.show_email ?? current.show_email,
            show_item_sku: r.show_item_sku ?? current.show_item_sku,
            show_payment: r.show_payment ?? current.show_payment,
            show_barcode: r.show_barcode ?? current.show_barcode,
          });
        }
        if (body.seller?.name) {
          // The first branch is created before the store has a name; keep it in step until the owner renames it.
          const only = this.all('SELECT id,name FROM branches');
          if (only.length === 1 && ['SnS POS', 'Main branch'].includes(only[0].name))
            this.sql.exec('UPDATE branches SET name=? WHERE id=?', String(body.seller.name).slice(0, 120), only[0].id);
        }
        if (body.prefix !== undefined) this.setSetting('prefix', this.vStr(body.prefix, 'prefix', { max: 12, req: true }) || 'SNS');
        void user;
        const seller = { ...DEFAULT_SETTINGS.seller, ...this.getSetting('seller') };
        const store = { ...DEFAULT_SETTINGS.store, ...this.getSetting('store') };
        const receipt = this.receiptSettings();
        const account = this.getSetting('account') || {};
        return json({
          settings: { seller, store, receipt, prefix: this.getSetting('prefix') || 'SNS', alerts: this.alertSettings() },
          account: { email: account.email || '' },
        });
      }
    }
    if (method === 'POST' && path === '/api/password') {
      await this.requireUser(request);
      const body = await this.readBody(request);
      const account = this.getSetting('account');
      if (!(await this.verifyPassword(String(body.current ?? ''), account.pass)))
        throw { status: 400, code: 'bad_credentials', message: 'Current password is not correct.' };
      const next = String(body.next ?? '');
      if (next.length < 6) throw { status: 400, code: 'weak_password', message: 'Use at least 6 characters.' };
      const email = this.cleanEmail(this.vStr(body.email, 'email', { max: 160, req: true }));
      this.setSetting('account', { pass: await this.hashPassword(next), email });
      this.sql.exec('DELETE FROM sessions');
      return json({ ok: true });
    }

    if (path === '/api/sales') {
      await this.requireUser(request);
      if (method === 'GET') {
        const limit = Math.min(Number(url.searchParams.get('limit')) || 50, 200);
        const from = Number(url.searchParams.get('from')) || 0;
        const to = Number(url.searchParams.get('to')) || 0;
        const where = from && to ? 'WHERE s.ts BETWEEN ? AND ?' : '';
        const params = from && to ? [from, to] : [];
        const sales = this.all(`SELECT s.id, s.number, s.ts, s.total, s.payment, s.cashier, s.status,
          (SELECT COALESCE(SUM(r.total),0) FROM returns r WHERE r.sale_id=s.id) AS refunded
          FROM sales s ${where} ORDER BY s.id DESC LIMIT ?`, ...params, limit);
        return json({ sales });
      }
      if (method === 'POST') {
        const user = await this.requireUser(request, 'pos.use');
        return await this.checkout(request, user);
      }
    }
    const saleMatch = /^\/api\/sales\/(\d+)$/.exec(path);
    if (saleMatch && method === 'GET') {
      await this.requireUser(request);
      const sale = this.one('SELECT * FROM sales WHERE id=?', Number(saleMatch[1]));
      if (!sale) throw { status: 404, code: 'not_found', message: 'Sale not found.' };
      return json({
        sale, items: this.all('SELECT * FROM sale_items WHERE sale_id=?', sale.id),
        payments: this.all('SELECT * FROM payments WHERE sale_id=?', sale.id),
        customer: sale.customer_id ? this.one('SELECT id,name,phone,tax_no FROM customers WHERE id=?', sale.customer_id) : null,
        refunds: this.all('SELECT * FROM returns WHERE sale_id=? ORDER BY id DESC', sale.id),
        refunded: Number(this.one('SELECT COALESCE(SUM(total),0) AS n FROM returns WHERE sale_id=?', sale.id)?.n || 0),
      });
    }
    const voidMatch = /^\/api\/sales\/(\d+)\/void$/.exec(path);
    if (voidMatch && method === 'POST') {
      const user = await this.requireUser(request, 'sales.void');
      const sale = this.one('SELECT * FROM sales WHERE id=?', Number(voidMatch[1]));
      if (!sale) throw { status: 404, code: 'not_found', message: 'Sale not found.' };
      if (sale.status === 'voided') throw { status: 409, code: 'already_void', message: 'Sale is already voided.' };
      this.ctx.storage.transactionSync(() => {
        this.sql.exec("UPDATE sales SET status='voided', voided_at=? WHERE id=?", Date.now(), sale.id);
        // Returned items were already put back into stock, so a void restores
        // only the quantity the customer still holds.
        const returned = new Map();
        for (const row of this.all(`SELECT ri.product_id AS product_id, COALESCE(SUM(ri.qty),0) AS qty
          FROM return_items ri JOIN returns r ON r.id=ri.return_id WHERE r.sale_id=? GROUP BY ri.product_id`, sale.id)) {
          returned.set(Number(row.product_id), Number(row.qty) || 0);
        }
        for (const item of this.all('SELECT product_id, SUM(qty) AS qty FROM sale_items WHERE sale_id=? AND product_id IS NOT NULL GROUP BY product_id', sale.id)) {
          const back = Number(item.qty) - (returned.get(Number(item.product_id)) || 0);
          if (back > 0) this.adjustStock(item.product_id, sale.branch_id || 1, back,
            { kind: 'void', ref: sale.number, employee: user.name });
        }
        if (sale.payment === 'cash') this.cashMove(sale.session_id, 'void_refund', -sale.total, `Void ${sale.number}`, user, sale.branch_id || 1);
        if (sale.customer_id && sale.payment === 'credit') this.sql.exec('UPDATE customers SET balance=balance-? WHERE id=?', sale.total, sale.customer_id);
      });
      this.audit(user, 'sale.void', 'sale', sale.id, { number: sale.number, total: sale.total }, sale.branch_id || 1);
      return json({ sale: this.one('SELECT * FROM sales WHERE id=?', sale.id) });
    }

    if (path === '/api/report' && method === 'GET') {
      const user = await this.requireUser(request, 'reports.view');
      const to = Number(url.searchParams.get('to')) || Date.now() + 1;
      const from = Number(url.searchParams.get('from')) || to - 24 * 3600_000;
      const branch = this.branchFor(user, url.searchParams.get('branch'));
      const cached = this.cacheGet(`legacyreport:${branch.id}:${from}:${to}`, 30_000, () => {
      const sales = this.all("SELECT id,number,ts,payment,gross,discount,total,net,vat,cashier,status FROM sales WHERE ts BETWEEN ? AND ? AND status='completed' AND branch_id=?", from, to, branch.id);
      const items = this.all(`SELECT si.qty,si.line_total,si.name_ar,si.name_en FROM sale_items si JOIN sales s ON s.id=si.sale_id
        WHERE s.ts BETWEEN ? AND ? AND s.status='completed' AND s.branch_id=? ORDER BY si.qty DESC`, from, to, branch.id);
      const totals = sales.reduce((acc, s) => ({
        count: acc.count + 1, gross: acc.gross + s.gross, discount: acc.discount + s.discount,
        total: acc.total + s.total, net: acc.net + s.net, vat: acc.vat + s.vat,
      }), { count: 0, gross: 0, discount: 0, total: 0, net: 0, vat: 0 });
      const returns = this.all('SELECT ts,total,refund_method FROM returns WHERE ts BETWEEN ? AND ? AND branch_id=?', from, to, branch.id);
      const returnsTotal = returns.reduce((sum, r) => sum + r.total, 0);
      const byPayment = {};
      for (const s of sales) byPayment[s.payment] = (byPayment[s.payment] || 0) + s.total;
      // Refunded money leaves the method it was paid back through.
      for (const r of returns) {
        const method = ['card', 'mada'].includes(r.refund_method) ? r.refund_method
          : (['cash', 'account'].includes(r.refund_method) ? r.refund_method : null);
        if (!method) continue;
        byPayment[method] = (byPayment[method] || 0) - r.total;
      }
      const byProduct = {};
      for (const item of items) {
        const key = item.name_en || item.name_ar;
        byProduct[key] = byProduct[key] || { qty: 0, total: 0 };
        byProduct[key].qty += item.qty;
        byProduct[key].total += item.line_total;
      }
      const top = Object.entries(byProduct).map(([name, v]) => ({ name, ...v }))
        .sort((a, b) => b.qty - a.qty).slice(0, 10);
      return { from, to, totals: { ...totals, returns: returnsTotal, netAfterReturns: totals.total - returnsTotal }, byPayment, top };
      });
      return json(cached);
    }

    if (path === '/api/requests' && method === 'GET') {
      await this.requireUser(request);
      return json({ requests: this.all('SELECT * FROM change_requests ORDER BY id DESC LIMIT 50') });
    }
    if (path === '/api/requests' && method === 'POST') {
      const user = await this.requireUser(request);
      const body = await this.readBody(request);
      const kind = String(body.kind || '');
      if (!REQUEST_KINDS.includes(kind)) throw { status: 400, code: 'invalid', message: 'Unknown request.' };
      const perm = { delete_product: 'products.manage', delete_customer: 'customers.balance', delete_employee: 'employees.manage',
        delete_expense: 'expenses.manage', reset_account: 'settings.manage', restore: 'settings.manage' }[kind];
      if (!user.permissions.includes(perm)) throw { status: 403, code: 'permission', message: 'You do not have permission for this action.' };
      const noTarget = kind === 'reset_account' || kind === 'restore';
      const targetId = noTarget ? null : Number(body.target_id);
      if (!noTarget && !Number.isInteger(targetId)) throw { status: 400, code: 'invalid', message: 'Choose what to delete.' };
      let restorePayload = '';
      let label = this.vStr(body.label ?? '', 'label', { max: 200 });
      if (kind === 'restore') {
        const data = body.backup && typeof body.backup === 'object' && !Array.isArray(body.backup) ? body.backup : null;
        if (!data) throw { status: 400, code: 'invalid', message: 'That file is not a SnS backup. Choose the backup file you saved earlier.' };
        const products = Array.isArray(data.products) ? data.products : [];
        const sales = Array.isArray(data.sales) ? data.sales : [];
        const settings = data.settings && typeof data.settings === 'object' ? data.settings : null;
        if (!products.length && !sales.length && !settings)
          throw { status: 400, code: 'empty', message: 'This backup file is empty. Choose a backup that contains your store data.' };
        restorePayload = JSON.stringify(data);
        if (restorePayload.length > 1_500_000)
          throw { status: 413, code: 'busy', message: 'This backup is too large to send online. Use the Windows app to restore large backups.' };
        if (!label) label = `Restore backup (${products.length} products, ${sales.length} sales)`.slice(0, 200);
      }
      const dup = this.one("SELECT id FROM change_requests WHERE status='pending' AND kind=? AND COALESCE(target_id,0)=?", kind, targetId || 0);
      if (dup) return json({ ok: true, id: dup.id, duplicate: true });
      const id = this.run('INSERT INTO change_requests(ts,kind,target_id,label,requested_by) VALUES(?,?,?,?,?)',
        Date.now(), kind, targetId, label, user.name || 'owner');
      if (kind === 'restore') {
        this.sql.exec('INSERT INTO pending_restores(request_id,payload,created_at) VALUES(?,?,?) ON CONFLICT(request_id) DO UPDATE SET payload=excluded.payload,created_at=excluded.created_at',
          id, restorePayload, Date.now());
      }
      this.audit(user, 'request.submit', 'request', id, { kind, label });
      return json({ ok: true, id }, 201);
    }

    if (path === '/api/backup' && method === 'GET') {
      await this.requireUser(request, 'settings.manage');
      return json({
        version: 2,
        exported_at: new Date().toISOString(),
        products: this.all('SELECT * FROM products ORDER BY id'),
        stock_levels: this.all('SELECT * FROM stock_levels ORDER BY product_id, branch_id'),
        stock_moves: this.all('SELECT * FROM stock_moves ORDER BY id'),
        customers: this.all('SELECT * FROM customers ORDER BY id'),
        suppliers: this.all('SELECT * FROM suppliers ORDER BY id'),
        purchases: this.all('SELECT * FROM purchases ORDER BY id'),
        purchase_items: this.all('SELECT * FROM purchase_items ORDER BY purchase_id, id'),
        purchase_payments: this.all('SELECT * FROM purchase_payments ORDER BY purchase_id, id'),
        expenses: this.all('SELECT * FROM expenses ORDER BY id'),
        sales: this.all('SELECT * FROM sales ORDER BY id'),
        sale_items: this.all('SELECT * FROM sale_items ORDER BY sale_id, rowid'),
        payments: this.all('SELECT * FROM payments ORDER BY sale_id, id'),
        returns: this.all('SELECT * FROM returns ORDER BY id'),
        return_items: this.all('SELECT * FROM return_items ORDER BY return_id, id'),
        settings: {
          seller: { ...DEFAULT_SETTINGS.seller, ...this.getSetting('seller') },
          store: { ...DEFAULT_SETTINGS.store, ...this.getSetting('store') },
          receipt: this.receiptSettings(),
          prefix: this.getSetting('prefix') || 'SNS',
        },
      });
    }

    if (path === '/api/backup' && method === 'POST') {
      const user = await this.requireUser(request, 'settings.manage');
      // Recovering onto a replacement computer is allowed while the store is empty.
      // Restoring over existing sales still needs provider approval so nothing is lost by mistake.
      const hasProducts = this.one('SELECT COUNT(*) AS n FROM products').n > 0;
      const hasSales = this.one('SELECT COUNT(*) AS n FROM sales').n > 0;
      if (hasProducts || hasSales) throw APPROVAL_REQUIRED;
      const body = await this.readBody(request);
      const data = body?.backup && typeof body.backup === 'object' ? body.backup : body;
      const counts = this.restoreBackup(user, data);
      return json({ restored: counts });
    }

    if (path === '/api/zatca') {
      await this.requireUser(request, 'settings.manage');
      if (method === 'GET') return json({ zatca: this.zatcaStatus() });
      if (method === 'PUT') {
        const body = await this.readBody(request);
        const zatca = this.getSetting('zatca') || this.freshZatca();
        if (zatca.step === 'active')
          throw { status: 409, code: 'locked', message: 'Unit is already onboarded. Renewal comes later.' };
        const egs = body.egs || {};
        const env = ['sandbox', 'simulation', 'production'].includes(body.env) ? body.env : 'sandbox';
        const seller = { ...DEFAULT_SETTINGS.seller, ...this.getSetting('seller') };
        const vat = this.vStr(egs.vat ?? seller.vat, 'VAT number', { max: 20, req: true });
        if (!/^3\d{13}3$/.test(vat))
          throw { status: 400, code: 'invalid', message: 'VAT number must be 15 digits starting and ending with 3.' };
        if (env === 'sandbox' && vat !== ENVIRONMENTS.sandbox.testVat)
          throw {
            status: 400, code: 'test_vat',
            message: `The sandbox only validates VAT ${ENVIRONMENTS.sandbox.testVat}. Set that VAT number first (Settings > Store, or the field below), then prepare.`,
          };
        const serial = this.vStr(egs.serial ?? '', 'EGS serial', { max: 100, req: true });
        if (!/^1-\s*\S[^|]*\|2-\s*\S[^|]*\|3-\s*\S[^|]*$/.test(serial))
          throw { status: 400, code: 'invalid', message: 'Serial must look like 1-Solution|2-Model|3-Serial.' };
        const key = generateKey();
        const csr = buildCsr({
          countryName: 'SA',
          organizationUnitName: this.vStr(egs.orgUnit ?? seller.name, 'Branch', { max: 100, req: true }),
          organizationName: seller.name,
          commonName: this.vStr(egs.commonName ?? 'SNS-POS', 'Unit name', { max: 100, req: true }),
          serialNumber: serial,
          organizationIdentifier: vat,
          invoiceType: '0100',
          locationAddress: this.vStr(egs.location ?? seller.address, 'Location', { max: 100, req: true }),
          industryBusinessCategory: this.vStr(egs.industry ?? 'Coffee shop', 'Industry', { max: 100, req: true }),
        }, key, env);
        const next = {
          ...zatca, env,
          egs: { serial, commonName: egs.commonName || 'SNS-POS', orgUnit: egs.orgUnit || seller.name, location: egs.location || seller.address, industry: egs.industry || 'Retail', invoiceType: '0100' },
          keyHex: bytesToHex(new Uint8Array(32).map((_, i) => Number((key.d >> BigInt((31 - i) * 8)) & 0xffn))),
          csrPem: csr.csrPem, csrB64: csr.csrB64,
          step: 'prepared', ccsid: null, compliance: null, pcsid: null,
          samples: null, icv: 0, pih: PIH_SEED,
        };
        this.setSetting('zatca', next);
        return json({ zatca: this.zatcaStatus(), csrPem: csr.csrPem });
      }
    }
    if (method === 'POST' && path === '/api/zatca/onboard') {
      await this.requireUser(request);
      const zatca = this.getSetting('zatca');
      if (!zatca || zatca.step !== 'prepared' || !zatca.csrB64)
        throw { status: 400, code: 'no_csr', message: 'Prepare the unit first (step 1).' };
      const body = await this.readBody(request);
      const otp = this.vStr(body.otp, 'OTP', { max: 20, req: true });
      const env = ENVIRONMENTS[zatca.env] || ENVIRONMENTS.sandbox;
      const res = await complianceCsid(env.base, zatca.csrB64, otp);
      if (!res.ok) {
        const msg = res.network ? res.message
          : `${res.status}: ${(flattenValidation(res.data).join(' | ') || res.text || 'Rejected').slice(0, 500)}`;
        return json({ ok: false, error: msg }, 200);
      }
      const d = res.data || {};
      const token = d.binarySecurityToken, secret = d.secret, requestId = d.requestID || d.requestId;
      if (!token || !secret)
        return json({ ok: false, error: `Unexpected response: ${JSON.stringify(d).slice(0, 400)}` }, 200);
      const certInfo = parseCertificate(certBytesFromToken(token));
      const next = {
        ...zatca, step: 'ccsid',
        // certB64: base64 of the actual cert DER (sandbox tokens are double-encoded)
        ccsid: { token, secret, requestId, certB64: bytesToB64(certBytesFromToken(token)), notAfter: certInfo?.notAfter || null, issued: Date.now() },
      };
      this.setSetting('zatca', next);
      return json({ zatca: this.zatcaStatus(), disposition: d.dispositionMessage || 'ISSUED' });
    }
    if (method === 'POST' && path === '/api/zatca/compliance-checks') {
      await this.requireUser(request);
      const zatca = this.getSetting('zatca');
      if (!zatca || zatca.step !== 'ccsid')
        throw { status: 400, code: 'no_ccsid', message: 'Onboard with the OTP first (step 2).' };
      const seller = { ...DEFAULT_SETTINGS.seller, ...this.getSetting('seller') };
      const env = ENVIRONMENTS[zatca.env] || ENVIRONMENTS.sandbox;
      const { samples, next: samplesNext } = buildComplianceSamples({
        zatca: { ...zatca, samples: zatca.samples || { icv: 0, pih: PIH_SEED } },
        seller, numberPrefix: this.getSetting('prefix') || 'SNS',
      });
      const results = [];
      let allOk = true;
      for (const s of samples) {
        const res = await complianceInvoice(env.base, {
          csid: zatca.ccsid.token, secret: zatca.ccsid.secret,
          invoiceHashB64: s.invoiceHashB64,
          invoiceB64: b64Utf8(s.signedXml), uuid: s.uuid,
        });
        const msgs = res.ok ? flattenValidation(res.data) : [`HTTP ${res.status}: ${(res.text || '').slice(0, 300)}`];
        const ok = res.ok && !/error/i.test(msgs.join(' '));
        if (!res.ok) allOk = false;
        results.push({ kind: s.kind, label: s.label, ok, status: res.data?.statusInfo?.status || (res.ok ? 'PASS' : 'FAIL'), messages: msgs.slice(0, 8) });
      }
      const next = { ...zatca, samples: samplesNext, compliance: results };
      if (allOk) next.step = 'checked';
      this.setSetting('zatca', next);
      return json({ zatca: this.zatcaStatus(), results });
    }
    if (method === 'POST' && path === '/api/zatca/production') {
      await this.requireUser(request);
      const zatca = this.getSetting('zatca');
      if (!zatca || zatca.step !== 'checked' || !zatca.ccsid?.requestId)
        throw { status: 400, code: 'not_checked', message: 'Pass the compliance checks first (step 3).' };
      const env = ENVIRONMENTS[zatca.env] || ENVIRONMENTS.sandbox;
      const res = await productionCsid(env.base, {
        csid: zatca.ccsid.token, secret: zatca.ccsid.secret, requestId: zatca.ccsid.requestId,
      });
      if (!res.ok) {
        const msg = res.network ? res.message
          : `${res.status}: ${(flattenValidation(res.data).join(' | ') || res.text || 'Rejected').slice(0, 500)}`;
        return json({ ok: false, error: msg }, 200);
      }
      const d = res.data || {};
      const token = d.binarySecurityToken, secret = d.secret;
      if (!token || !secret)
        return json({ ok: false, error: `Unexpected response: ${JSON.stringify(d).slice(0, 400)}` }, 200);
      const certInfo = parseCertificate(certBytesFromToken(token));
      const next = {
        ...zatca, step: 'active',
        pcsid: { token, secret, certB64: bytesToB64(certBytesFromToken(token)), notAfter: certInfo?.notAfter || null, issued: Date.now() },
        icv: 0, pih: PIH_SEED,
      };
      this.setSetting('zatca', next);
      return json({ zatca: this.zatcaStatus() });
    }

    if (path === '/api/zatca/queue') {
      await this.requireUser(request, 'settings.manage');
      if (method === 'GET') {
        const pending = this.all("SELECT id, number, ts, zatca_status, zatca_report FROM sales WHERE zatca_status='pending' ORDER BY id");
        const counts = this.one("SELECT COUNT(*) AS reported FROM sales WHERE zatca_status='reported'") || { reported: 0 };
        return json({ pending, reported: counts.reported });
      }
      if (method === 'POST') return json(await this.retryZatcaQueue());
    }
    const xmlMatch = /^\/api\/zatca\/xml\/(\d+)$/.exec(path);
    if (xmlMatch && method === 'GET') {
      await this.requireUser(request, 'settings.manage');
      const sale = this.one('SELECT * FROM sales WHERE id=?', Number(xmlMatch[1]));
      if (!sale?.zatca_xml) throw { status: 404, code: 'not_found', message: 'No ZATCA XML for this sale.' };
      return new Response(sale.zatca_xml, { headers: { 'content-type': 'application/xml; charset=utf-8' } });
    }
    // ---------- dashboard ----------
    if (path === '/api/dashboard' && method === 'GET') {
      const user = await this.requireUser(request, 'reports.view');
      const branch = this.branchFor(user, url.searchParams.get('branch'));
      const key = `dashboard:${branch.id}:${url.searchParams.get('from') || ''}:${url.searchParams.get('to') || ''}`;
      return json(this.cacheGet(key, 30_000, () => this.dashboard(user, url)));
    }

    if (path === '/api/insights' && method === 'GET') {
      await this.requireUser(request, 'reports.view');
      const autoRaw = this.getSetting('automation') || {};
      return json(this.cacheGet('insights', 300_000, () => buildInsights({ all: (q, ...a) => this.all(q, ...a), one: (q, ...a) => this.one(q, ...a) }, autoRaw)));
    }
    if (path === '/api/automation') {
      if (method === 'GET') {
        await this.requireUser(request, 'reports.view');
        return json({ automation: mergeAutomation(this.getSetting('automation') || {}) });
      }
      if (method === 'PUT') {
        const user = await this.requireUser(request, 'settings.manage');
        const body = await this.readBody(request);
        const merged = mergeAutomation({ ...(this.getSetting('automation') || {}), ...(body.automation || {}) });
        this.setSetting('automation', merged);
        this.audit(user, 'settings.automation', 'settings', 'automation', '');
        return json({ automation: merged });
      }
    }
    if (path === '/api/assistant' && method === 'POST') {
      await this.requireUser(request, 'reports.view');
      const body = await this.readBody(request);
      const q = this.vStr(body.question ?? '', 'question', { max: 200, req: true });
      return json(askAssistant({ all: (qq, ...a) => this.all(qq, ...a), one: (qq, ...a) => this.one(qq, ...a) }, q, body.lang === 'en' ? 'en' : 'ar'));
    }
    if (path === '/api/settlements' && method === 'PUT') {
      const user = await this.requireUser(request, 'register.close');
      const body = await this.readBody(request);
      const day = String(body.day || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw { status: 400, code: 'invalid', message: 'Choose a valid day.' };
      const amount = this.vInt(body.amount, 'amount', { min: 0, max: 1_000_000_000 });
      this.sql.exec("INSERT INTO settlements(day,method,amount) VALUES(?, 'card', ?) ON CONFLICT(day,method) DO UPDATE SET amount=excluded.amount", day, amount);
      this.audit(user, 'settlement.record', 'settlement', day, String(amount));
      return json({ ok: true });
    }

    // ---------- customers ----------
    if (path === '/api/customers') {
      const user = await this.requireUser(request);
      if (method === 'GET') {
        const q = (url.searchParams.get('q') || '').trim();
        const like = `%${q}%`;
        const rows = q
          ? this.all('SELECT * FROM customers WHERE active=1 AND (name LIKE ? OR phone LIKE ? OR email LIKE ?) ORDER BY name LIMIT 100', like, like, like)
          : this.all('SELECT * FROM customers WHERE active=1 ORDER BY name LIMIT 500');
        return json({ customers: rows });
      }
      if (method === 'POST') {
        const body = await this.readBody(request);
        const c = this.customerFields(body, {});
        const id = this.run('INSERT INTO customers(name,phone,email,address,tax_no,note,balance,credit_limit,active,created_at) VALUES(?,?,?,?,?,?,?,?,1,?)',
          c.name, c.phone, c.email, c.address, c.tax_no, c.note, 0, c.credit_limit, Date.now());
        this.audit(user, 'customer.create', 'customer', id, c.name);
        return json({ customer: this.one('SELECT * FROM customers WHERE id=?', id) }, 201);
      }
    }
    const customerMatch = /^\/api\/customers\/(\d+)$/.exec(path);
    if (customerMatch) {
      const user = await this.requireUser(request);
      const id = Number(customerMatch[1]);
      const existing = this.one('SELECT * FROM customers WHERE id=?', id);
      if (!existing) throw { status: 404, code: 'not_found', message: 'Customer not found.' };
      if (method === 'GET') {
        return json({
          customer: existing,
          sales: this.all('SELECT id,number,ts,total,payment,status FROM sales WHERE customer_id=? ORDER BY id DESC LIMIT 50', id),
          returns: this.all('SELECT id,number,ts,total,refund_method FROM returns WHERE customer_id=? ORDER BY id DESC LIMIT 50', id),
        });
      }
      if (method === 'PUT') {
        const body = await this.readBody(request);
        const c = this.customerFields(body, existing);
        this.sql.exec('UPDATE customers SET name=?,phone=?,email=?,address=?,tax_no=?,note=?,credit_limit=?,active=? WHERE id=?',
          c.name, c.phone, c.email, c.address, c.tax_no, c.note, c.credit_limit, c.active, id);
        this.audit(user, 'customer.update', 'customer', id, c.name);
        return json({ customer: this.one('SELECT * FROM customers WHERE id=?', id) });
      }
      if (method === 'DELETE') {
        this.sql.exec('UPDATE customers SET active=0 WHERE id=?', id);
        this.audit(user, 'customer.archive', 'customer', id, existing.name);
        return json({ ok: true, archived: true });
      }
    }
    const custPayMatch = /^\/api\/customers\/(\d+)\/payments$/.exec(path);
    if (custPayMatch && method === 'POST') {
      const user = await this.requireUser(request, 'customers.balance');
      const id = Number(custPayMatch[1]);
      const customer = this.one('SELECT * FROM customers WHERE id=?', id);
      if (!customer) throw { status: 404, code: 'not_found', message: 'Customer not found.' };
      const body = await this.readBody(request);
      const amount = this.vInt(body.amount, 'amount', { min: 1, max: 100_000_000 });
      const method2 = ['cash', 'card', 'mada', 'transfer'].includes(body.method) ? body.method : 'cash';
      this.sql.exec('UPDATE customers SET balance=balance-? WHERE id=?', amount, id);
      if (method2 === 'cash') this.cashMove(null, 'customer_payment', amount, `Customer payment ${customer.name}`, user);
      this.audit(user, 'customer.payment', 'customer', id, { amount, method: method2 });
      return json({ customer: this.one('SELECT * FROM customers WHERE id=?', id) });
    }

    // ---------- suppliers ----------
    if (path === '/api/suppliers') {
      const user = await this.requireUser(request);
      if (method === 'GET') return json({ suppliers: this.all('SELECT * FROM suppliers ORDER BY active DESC, name') });
      if (method === 'POST') {
        if (!user.permissions.includes('purchases.manage')) throw { status: 403, code: 'permission', message: 'No permission.' };
        const body = await this.readBody(request);
        const c = this.customerFields(body, {});
        const id = this.run('INSERT INTO suppliers(name,phone,email,address,tax_no,note,balance,active,created_at) VALUES(?,?,?,?,?,?,0,1,?)',
          c.name, c.phone, c.email, c.address, c.tax_no, c.note, Date.now());
        this.audit(user, 'supplier.create', 'supplier', id, c.name);
        return json({ supplier: this.one('SELECT * FROM suppliers WHERE id=?', id) }, 201);
      }
    }
    const supplierMatch = /^\/api\/suppliers\/(\d+)$/.exec(path);
    if (supplierMatch) {
      const user = await this.requireUser(request);
      const id = Number(supplierMatch[1]);
      const existing = this.one('SELECT * FROM suppliers WHERE id=?', id);
      if (!existing) throw { status: 404, code: 'not_found', message: 'Supplier not found.' };
      if (method === 'GET') {
        return json({
          supplier: existing,
          purchases: this.all('SELECT id,number,ts,total,paid,status FROM purchases WHERE supplier_id=? ORDER BY id DESC LIMIT 50', id),
        });
      }
      if (method === 'PUT') {
        if (!user.permissions.includes('purchases.manage')) throw { status: 403, code: 'permission', message: 'No permission.' };
        const body = await this.readBody(request);
        const c = this.customerFields(body, existing);
        this.sql.exec('UPDATE suppliers SET name=?,phone=?,email=?,address=?,tax_no=?,note=?,active=? WHERE id=?',
          c.name, c.phone, c.email, c.address, c.tax_no, c.note, c.active, id);
        this.audit(user, 'supplier.update', 'supplier', id, c.name);
        return json({ supplier: this.one('SELECT * FROM suppliers WHERE id=?', id) });
      }
    }
    const supPayMatch = /^\/api\/suppliers\/(\d+)\/payments$/.exec(path);
    if (supPayMatch && method === 'POST') {
      const user = await this.requireUser(request, 'purchases.manage');
      const id = Number(supPayMatch[1]);
      const supplier = this.one('SELECT * FROM suppliers WHERE id=?', id);
      if (!supplier) throw { status: 404, code: 'not_found', message: 'Supplier not found.' };
      const body = await this.readBody(request);
      const amount = this.vInt(body.amount, 'amount', { min: 1, max: 100_000_000 });
      this.sql.exec('UPDATE suppliers SET balance=balance-? WHERE id=?', amount, id);
      this.audit(user, 'supplier.payment', 'supplier', id, { amount });
      return json({ supplier: this.one('SELECT * FROM suppliers WHERE id=?', id) });
    }

    // ---------- purchases ----------
    if (path === '/api/purchases') {
      const user = await this.requireUser(request, 'purchases.manage');
      if (method === 'GET') {
        const limit = Math.min(Number(url.searchParams.get('limit')) || 50, 200);
        return json({ purchases: this.all('SELECT * FROM purchases ORDER BY id DESC LIMIT ?', limit) });
      }
      if (method === 'POST') return await this.createPurchase(request, user);
    }
    const purchaseMatch = /^\/api\/purchases\/(\d+)$/.exec(path);
    if (purchaseMatch && method === 'GET') {
      await this.requireUser(request, 'purchases.manage');
      const purchase = this.one('SELECT * FROM purchases WHERE id=?', Number(purchaseMatch[1]));
      if (!purchase) throw { status: 404, code: 'not_found', message: 'Purchase not found.' };
      return json({
        purchase,
        items: this.all('SELECT * FROM purchase_items WHERE purchase_id=?', purchase.id),
        payments: this.all('SELECT * FROM purchase_payments WHERE purchase_id=? ORDER BY id', purchase.id),
      });
    }
    const purchasePayMatch = /^\/api\/purchases\/(\d+)\/payments$/.exec(path);
    if (purchasePayMatch && method === 'POST') {
      const user = await this.requireUser(request, 'purchases.manage');
      const purchase = this.one('SELECT * FROM purchases WHERE id=?', Number(purchasePayMatch[1]));
      if (!purchase) throw { status: 404, code: 'not_found', message: 'Purchase not found.' };
      const body = await this.readBody(request);
      const amount = this.vInt(body.amount, 'amount', { min: 1, max: 100_000_000 });
      this.ctx.storage.transactionSync(() => {
        this.sql.exec('UPDATE purchases SET paid=paid+? WHERE id=?', amount, purchase.id);
        this.sql.exec('INSERT INTO purchase_payments(purchase_id,ts,amount,method,note) VALUES(?,?,?,?,?)',
          purchase.id, Date.now(), amount, String(body.method || 'cash').slice(0, 20), String(body.note || '').slice(0, 200));
        if (purchase.supplier_id) this.sql.exec('UPDATE suppliers SET balance=balance-? WHERE id=?', amount, purchase.supplier_id);
      });
      this.audit(user, 'purchase.payment', 'purchase', purchase.id, { amount });
      return json({ purchase: this.one('SELECT * FROM purchases WHERE id=?', purchase.id) });
    }

    // ---------- expenses ----------
    if (path === '/api/expenses') {
      const user = await this.requireUser(request, 'expenses.manage');
      if (method === 'GET') {
        const from = Number(url.searchParams.get('from')) || 0;
        const to = Number(url.searchParams.get('to')) || Date.now() + 1;
        return json({ expenses: this.all('SELECT * FROM expenses WHERE ts BETWEEN ? AND ? ORDER BY id DESC', from, to) });
      }
      if (method === 'POST') {
        const body = await this.readBody(request);
        const branch = this.branchFor(user, body.branch_id);
        const expense = {
          name: this.vStr(body.name, 'name', { max: 120, req: true }),
          category: this.vStr(body.category ?? '', 'category', { max: 60 }),
          amount: this.vInt(body.amount, 'amount', { min: 1, max: 100_000_000 }),
          payment: ['cash', 'card', 'transfer'].includes(body.payment) ? body.payment : 'cash',
          note: this.vStr(body.note ?? '', 'note', { max: 300 }),
        };
        const ts = Number(body.ts) || Date.now();
        const session = this.openSession(branch.id);
        const id = this.run(`INSERT INTO expenses(ts,category,name,amount,vat,payment,branch_id,employee,note,attachment,session_id)
          VALUES(?,?,?,?,0,?,?,?,?,'',?)`, ts, expense.category, expense.name, expense.amount, expense.payment,
          branch.id, user.name || 'owner', expense.note, session?.id ?? null);
        if (expense.payment === 'cash') this.cashMove(session?.id ?? null, 'expense', -expense.amount, expense.name, user, branch.id);
        this.audit(user, 'expense.create', 'expense', id, { amount: expense.amount, name: expense.name }, branch.id);
        return json({ expense: this.one('SELECT * FROM expenses WHERE id=?', id) }, 201);
      }
    }
    const expenseMatch = /^\/api\/expenses\/(\d+)$/.exec(path);
    if (expenseMatch && method === 'DELETE') {
      const user = await this.requireUser(request, 'expenses.manage');
      const expense = this.one('SELECT * FROM expenses WHERE id=?', Number(expenseMatch[1]));
      if (!expense) throw { status: 404, code: 'not_found', message: 'Expense not found.' };
      this.sql.exec('DELETE FROM expenses WHERE id=?', expense.id);
      this.audit(user, 'expense.delete', 'expense', expense.id, { amount: expense.amount, name: expense.name }, expense.branch_id);
      return json({ ok: true });
    }

    // ---------- cash register ----------
    if (path === '/api/cash' && method === 'GET') {
      const user = await this.requireUser(request, 'reports.view');
      const branch = this.branchFor(user, url.searchParams.get('branch'));
      const session = this.openSession(branch.id);
      return json({
        session: session ? this.sessionSummary(session) : null,
        recent: this.all('SELECT * FROM cash_sessions ORDER BY id DESC LIMIT 20'),
        registers: this.all('SELECT DISTINCT register FROM cash_sessions'),
        handovers: this.all('SELECT * FROM cash_handovers WHERE branch_id=? ORDER BY id DESC LIMIT 20', branch.id),
      });
    }
    if (path === '/api/cash/open' && method === 'POST') {
      const user = await this.requireUser(request, 'pos.use');
      const body = await this.readBody(request);
      const branch = this.branchFor(user, body.branch_id);
      const register = this.vStr(body.register ?? 'main', 'register', { max: 40 }) || 'main';
      if (this.one("SELECT id FROM cash_sessions WHERE status='open' AND branch_id=? AND register=?", branch.id, register))
        throw { status: 409, code: 'already_open', message: 'This register is already open.' };
      const opening = this.vInt(body.opening ?? 0, 'opening', { max: 100_000_000 });
      const id = this.run(`INSERT INTO cash_sessions(register,branch_id,employee,opened_at,opening,status)
        VALUES(?,?,?,?,?,'open')`, register, branch.id, user.name || 'owner', Date.now(), opening);
      this.audit(user, 'register.open', 'cash_session', id, { opening, register }, branch.id);
      return json({ session: this.sessionSummary(this.one('SELECT * FROM cash_sessions WHERE id=?', id)) }, 201);
    }
    if (path === '/api/cash/move' && method === 'POST') {
      const user = await this.requireUser(request, 'pos.use');
      const body = await this.readBody(request);
      const kind = ['withdraw', 'deposit'].includes(body.kind) ? body.kind : null;
      if (!kind) throw { status: 400, code: 'invalid', message: 'Choose withdraw or deposit.' };
      if (kind === 'withdraw' && !user.permissions.includes('cash.withdraw'))
        throw { status: 403, code: 'permission', message: 'You cannot withdraw cash.' };
      const branch = this.branchFor(user, body.branch_id);
      const session = this.openSession(branch.id);
      if (!session) throw { status: 409, code: 'no_session', message: 'Open the register first.' };
      const amount = this.vInt(body.amount, 'amount', { min: 1, max: 100_000_000 });
      const reason = this.vStr(body.reason ?? '', 'reason', { max: 200, req: true });
      const id = this.cashMove(session.id, kind, kind === 'withdraw' ? -amount : amount, reason, user, branch.id);
      this.audit(user, `cash.${kind}`, 'cash_session', session.id, { amount, reason }, branch.id);
      return json({ ok: true, id, session: this.sessionSummary(this.one('SELECT * FROM cash_sessions WHERE id=?', session.id)) });
    }
    if (path === '/api/cash/close' && method === 'POST') {
      const user = await this.requireUser(request, 'register.close');
      const body = await this.readBody(request);
      const session = this.one('SELECT * FROM cash_sessions WHERE id=?', Number(body.session_id || 0))
        || this.openSession(this.branchFor(user, body.branch_id).id);
      if (!session) throw { status: 404, code: 'not_found', message: 'No open register.' };
      if (session.status !== 'open') throw { status: 409, code: 'already_closed', message: 'Register already closed.' };
      const counted = this.vInt(body.counted, 'counted', { max: 100_000_000 });
      const summary = this.sessionSummary(session);
      const expected = summary.expectedCash;
      const difference = counted - expected;
      this.sql.exec(`UPDATE cash_sessions SET status='closed', closed_at=?, counted=?, expected=?, difference=?, note=?, closed_by=? WHERE id=?`,
        Date.now(), counted, expected, difference, this.vStr(body.note ?? '', 'note', { max: 300 }), user.name || 'owner', session.id);
      this.audit(user, 'register.close', 'cash_session', session.id, { counted, expected, difference }, session.branch_id);
      const closeCfg = this.alertSettings();
      const allowedDiff = Number(closeCfg.cash_diff ?? 2000);
      if (closeCfg.register_discrepancy && allowedDiff >= 0 && Math.abs(difference) >= allowedDiff && difference !== 0) {
        this.raiseAlert({
          type: 'register_discrepancy', severity: Math.abs(difference) >= allowedDiff * 3 ? 'critical' : 'warn',
          title: `Register closing difference ${money(difference)}`, detail: `${session.register} · counted ${money(counted)} vs expected ${money(expected)}`,
          branchId: session.branch_id, ref: `close-${session.id}`,
        });
      }
      return json({ session: this.sessionSummary(this.one('SELECT * FROM cash_sessions WHERE id=?', session.id)) });
    }
    if (path === '/api/cash/reopen' && method === 'POST') {
      const user = await this.requireUser(request, 'register.reopen');
      const body = await this.readBody(request);
      const session = this.one('SELECT * FROM cash_sessions WHERE id=?', Number(body.session_id || 0));
      if (!session) throw { status: 404, code: 'not_found', message: 'Register not found.' };
      if (session.status === 'open') throw { status: 409, code: 'already_open', message: 'Register is open.' };
      const reason = this.vStr(body.reason ?? '', 'reason', { max: 300, req: true });
      this.sql.exec(`UPDATE cash_sessions SET status='open', closed_at=NULL, counted=NULL, expected=NULL, difference=NULL,
        reopened_at=?, reopen_reason=? WHERE id=?`, Date.now(), reason, session.id);
      this.audit(user, 'register.reopen', 'cash_session', session.id, { reason }, session.branch_id);
      return json({ session: this.sessionSummary(this.one('SELECT * FROM cash_sessions WHERE id=?', session.id)) });
    }
    if (path === '/api/cash/handover' && method === 'POST') {
      // Cashier handover: the open register moves to another employee with a documented cash count.
      const user = await this.requireUser(request, 'pos.use');
      const body = await this.readBody(request);
      const branch = this.branchFor(user, body.branch_id);
      const session = body.session_id
        ? this.one('SELECT * FROM cash_sessions WHERE id=?', Number(body.session_id))
        : (body.register
          ? this.one("SELECT * FROM cash_sessions WHERE status='open' AND branch_id=? AND register=?", branch.id, this.vStr(body.register, 'register', { max: 40 }) || 'main')
          : this.openSession(branch.id));
      if (!session) throw { status: 404, code: 'not_found', message: 'No open register.' };
      if (session.status !== 'open') throw { status: 409, code: 'already_closed', message: 'Register already closed.' };
      const toRaw = body.to_employee ?? body.to_employee_id ?? '';
      const target = this.one('SELECT * FROM employees WHERE active=1 AND (id=? OR name=?)', Number(toRaw) || -1, String(toRaw).trim());
      if (!target) throw { status: 400, code: 'invalid', message: 'Choose an active employee for the handover.' };
      if ((target.name || '') === (session.employee || '')) throw { status: 400, code: 'invalid', message: 'The register is already with this employee.' };
      const counted = this.vInt(body.counted, 'counted', { max: 100_000_000 });
      const expected = this.sessionSummary(session).expectedCash;
      const difference = counted - expected;
      const note = this.vStr(body.note ?? '', 'note', { max: 300 });
      const handoverId = this.ctx.storage.transactionSync(() => {
        this.sql.exec('UPDATE cash_sessions SET employee=? WHERE id=?', target.name, session.id);
        return this.run(`INSERT INTO cash_handovers(session_id,ts,from_employee,to_employee,counted,expected,difference,note,branch_id,created_by)
          VALUES(?,?,?,?,?,?,?,?,?,?)`, session.id, Date.now(), session.employee || '', target.name, counted, expected, difference, note, session.branch_id, user.name || 'owner');
      });
      this.audit(user, 'register.handover', 'cash_session', session.id, { from: session.employee || '', to: target.name, counted, expected, difference }, session.branch_id);
      const hoCfg = this.alertSettings();
      const hoAllowed = Number(hoCfg.cash_diff ?? 2000);
      if (hoCfg.register_discrepancy && hoAllowed >= 0 && Math.abs(difference) >= hoAllowed && difference !== 0) {
        this.raiseAlert({
          type: 'register_discrepancy', severity: Math.abs(difference) >= hoAllowed * 3 ? 'critical' : 'warn',
          title: `Register handover difference ${money(difference)}`,
          detail: `${session.employee || '-'} → ${target.name} · counted ${money(counted)} vs expected ${money(expected)}`,
          branchId: session.branch_id, ref: `handover-${handoverId}`, dedupe: false,
        });
      }
      return json({
        ok: true, handover: this.one('SELECT * FROM cash_handovers WHERE id=?', handoverId),
        session: this.sessionSummary(this.one('SELECT * FROM cash_sessions WHERE id=?', session.id)),
      }, 201);
    }
    if (path === '/api/cash/handovers' && method === 'GET') {
      const user = await this.requireUser(request, 'reports.view');
      const branch = this.branchFor(user, url.searchParams.get('branch'));
      return json({ handovers: this.all('SELECT * FROM cash_handovers WHERE branch_id=? ORDER BY id DESC LIMIT 50', branch.id) });
    }
    const cashReportMatch = /^\/api\/cash\/(\d+)$/.exec(path);
    if (cashReportMatch && method === 'GET') {
      await this.requireUser(request, 'reports.view');
      const session = this.one('SELECT * FROM cash_sessions WHERE id=?', Number(cashReportMatch[1]));
      if (!session) throw { status: 404, code: 'not_found', message: 'Register not found.' };
      return json({ session: this.sessionSummary(session), moves: this.all('SELECT * FROM cash_moves WHERE session_id=? ORDER BY id', session.id) });
    }

    // ---------- returns ----------
    if (path === '/api/returns') {
      const user = await this.requireUser(request, 'sales.return');
      if (method === 'GET') {
        const limit = Math.min(Number(url.searchParams.get('limit')) || 50, 200);
        return json({ returns: this.all('SELECT * FROM returns ORDER BY id DESC LIMIT ?', limit) });
      }
      if (method === 'POST') return await this.createReturn(request, user);
    }

    // ---------- employees and permissions ----------
    if (path === '/api/onboarding' && method === 'POST') {
      const user = await this.requireUser(request, 'settings.manage');
      this.setSetting('onboarding_done', true);
      this.audit(user, 'onboarding.complete', 'settings', 0, {});
      return json({ ok: true });
    }
    if (path === '/api/permissions' && method === 'GET') {
      await this.requireUser(request);
      return json({ permissions: PERMISSIONS, roles: ROLE_DEFS });
    }
    if (path === '/api/employees') {
      const user = await this.requireUser(request, 'employees.manage');
      if (method === 'GET') return json({
        employees: this.all('SELECT id,name,role,permissions,branch_id,active,created_at FROM employees ORDER BY active DESC, name'),
        roles: ROLE_DEFS,
      });
      if (method === 'POST') {
        const body = await this.readBody(request);
        const name = this.vStr(body.name, 'name', { max: 80, req: true });
        const role = Object.keys(ROLE_DEFS).includes(body.role) ? body.role : 'cashier';
        const pin = String(body.pin ?? '');
        if (pin && !/^\d{4,8}$/.test(pin)) throw { status: 400, code: 'invalid', message: 'PIN must be 4 to 8 digits.' };
        const branch = this.branchFor(user, body.branch_id);
        const id = this.run('INSERT INTO employees(name,role,pin_hash,permissions,branch_id,active,created_at) VALUES(?,?,?,?,?,1,?)',
          name, role, pin ? await this.hashPassword(pin) : '', JSON.stringify(cleanPermissions(role, body.permissions)), branch.id, Date.now());
        this.audit(user, 'employee.create', 'employee', id, { name, role });
        return json({ employee: this.one('SELECT id,name,role,permissions,branch_id,active FROM employees WHERE id=?', id) }, 201);
      }
    }
    const employeeMatch = /^\/api\/employees\/(\d+)$/.exec(path);
    if (employeeMatch) {
      const user = await this.requireUser(request, 'employees.manage');
      const id = Number(employeeMatch[1]);
      const existing = this.one('SELECT * FROM employees WHERE id=?', id);
      if (!existing) throw { status: 404, code: 'not_found', message: 'Employee not found.' };
      if (method === 'PUT') {
        const body = await this.readBody(request);
        const name = this.vStr(body.name ?? existing.name, 'name', { max: 80, req: true });
        const role = Object.keys(ROLE_DEFS).includes(body.role) ? body.role : existing.role;
        const pin = body.pin === undefined || body.pin === '' ? null : String(body.pin);
        if (pin !== null && !/^\d{4,8}$/.test(pin)) throw { status: 400, code: 'invalid', message: 'PIN must be 4 to 8 digits.' };
        const perms = JSON.stringify(cleanPermissions(role, body.permissions ?? this.parseJson(existing.permissions, null)));
        this.sql.exec('UPDATE employees SET name=?,role=?,permissions=?,branch_id=?,active=?,pin_hash=? WHERE id=?',
          name, role, perms, Number(body.branch_id) || existing.branch_id, body.active === false ? 0 : 1,
          pin === null ? existing.pin_hash : await this.hashPassword(pin), id);
        this.audit(user, 'employee.update', 'employee', id, { name, role });
        return json({ employee: this.one('SELECT id,name,role,permissions,branch_id,active FROM employees WHERE id=?', id) });
      }
      if (method === 'DELETE') {
        this.sql.exec('UPDATE employees SET active=0 WHERE id=?', id);
        this.sql.exec('DELETE FROM sessions WHERE employee_id=?', id);
        this.audit(user, 'employee.archive', 'employee', id, existing.name);
        return json({ ok: true, archived: true });
      }
    }

    // ---------- branches ----------
    if (path === '/api/branches') {
      const user = await this.requireUser(request);
      if (method === 'GET') return json({ branches: this.all('SELECT * FROM branches ORDER BY id') });
      if (method === 'POST') {
        await this.requireUser(request, 'settings.manage');
        const body = await this.readBody(request);
        const name = this.vStr(body.name, 'name', { max: 80, req: true });
        const id = this.run('INSERT INTO branches(name,phone,address,active,created_at) VALUES(?,?,?,1,?)',
          name, this.vStr(body.phone ?? '', 'phone', { max: 30 }), this.vStr(body.address ?? '', 'address', { max: 200 }), Date.now());
        this.cacheDrop(['branches:']);
        this.audit(user, 'branch.create', 'branch', id, name);
        return json({ branch: this.one('SELECT * FROM branches WHERE id=?', id) }, 201);
      }
    }
    const branchMatch = /^\/api\/branches\/(\d+)$/.exec(path);
    if (branchMatch && method === 'PUT') {
      const user = await this.requireUser(request, 'settings.manage');
      const id = Number(branchMatch[1]);
      const existing = this.one('SELECT * FROM branches WHERE id=?', id);
      if (!existing) throw { status: 404, code: 'not_found', message: 'Branch not found.' };
      const body = await this.readBody(request);
      const name = this.vStr(body.name ?? existing.name, 'name', { max: 80, req: true });
      this.sql.exec('UPDATE branches SET name=?,phone=?,address=?,active=? WHERE id=?', name,
        this.vStr(body.phone ?? existing.phone, 'phone', { max: 30 }),
        this.vStr(body.address ?? existing.address, 'address', { max: 200 }),
        body.active === false ? 0 : 1, id);
      this.cacheDrop(['branches:']);
      this.audit(user, 'branch.update', 'branch', id, name);
      return json({ branch: this.one('SELECT * FROM branches WHERE id=?', id) });
    }

    // ---------- stock transfers and movements ----------
    if (path === '/api/stock/transfer' && method === 'POST') {
      const user = await this.requireUser(request, 'inventory.transfer');
      const body = await this.readBody(request);
      const from = Number(body.from_branch), to = Number(body.to_branch);
      if (!from || !to || from === to) throw { status: 400, code: 'invalid', message: 'Choose two different branches.' };
      const product = this.one('SELECT * FROM products WHERE id=?', Number(body.product_id));
      if (!product) throw { status: 404, code: 'not_found', message: 'Product not found.' };
      const qty = this.vInt(body.qty, 'qty', { min: 1, max: 1_000_000 });
      if (this.stockAt(product.id, from) < qty) throw { status: 400, code: 'insufficient', message: 'Not enough stock in the source branch.' };
      this.ctx.storage.transactionSync(() => {
        this.adjustStock(product.id, from, -qty, { kind: 'transfer_out', ref: `b${to}`, note: body.note || '', employee: user.name });
        this.adjustStock(product.id, to, qty, { kind: 'transfer_in', ref: `b${from}`, note: body.note || '', employee: user.name });
      });
      this.audit(user, 'stock.transfer', 'product', product.id, { qty, from, to });
      return json({ ok: true, product: this.one('SELECT * FROM products WHERE id=?', product.id) });
    }
    if (path === '/api/stock/moves' && method === 'GET') {
      await this.requireUser(request, 'inventory.adjust');
      const productId = Number(url.searchParams.get('product'));
      const limit = Math.min(Number(url.searchParams.get('limit')) || 100, 500);
      const rows = productId
        ? this.all('SELECT * FROM stock_moves WHERE product_id=? ORDER BY id DESC LIMIT ?', productId, limit)
        : this.all('SELECT * FROM stock_moves ORDER BY id DESC LIMIT ?', limit);
      return json({ moves: rows });
    }

    // ---------- audit log ----------
    if (path === '/api/audit' && method === 'GET') {
      await this.requireUser(request, 'audit.view');
      const limit = Math.min(Number(url.searchParams.get('limit')) || 100, 500);
      return json({ log: this.all('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?', limit) });
    }

    // ---------- held transactions ----------
    if (path === '/api/held') {
      const user = await this.requireUser(request, 'pos.use');
      if (method === 'GET') return json({ held: this.all('SELECT * FROM held_carts ORDER BY id DESC LIMIT 50') });
      if (method === 'POST') {
        const body = await this.readBody(request);
        const id = this.run('INSERT INTO held_carts(ts,employee,label,payload,branch_id) VALUES(?,?,?,?,?)',
          Date.now(), user.name || 'owner', this.vStr(body.label ?? '', 'label', { max: 80 }), JSON.stringify(body.payload ?? {}),
          this.branchFor(user, body.branch_id).id);
        return json({ id }, 201);
      }
    }
    const heldMatch = /^\/api\/held\/(\d+)$/.exec(path);
    if (heldMatch && method === 'DELETE') {
      const user = await this.requireUser(request, 'pos.use');
      const held = this.one('SELECT * FROM held_carts WHERE id=?', Number(heldMatch[1]));
      if (!held) throw { status: 404, code: 'not_found', message: 'Held invoice not found.' };
      if (held.employee !== (user.name || 'owner') && !user.permissions.includes('sales.void'))
        throw { status: 403, code: 'permission', message: 'You cannot remove this held invoice.' };
      this.sql.exec('DELETE FROM held_carts WHERE id=?', held.id);
      this.audit(user, 'held.delete', 'held_cart', held.id, { employee: held.employee, label: held.label }, held.branch_id || 1);
      return json({ ok: true });
    }

    // ---------- operational alerts ----------
    if (path === '/api/alerts' && method === 'GET') {
      const user = await this.requireUser(request, 'reports.view');
      const branch = this.branchFor(user, url.searchParams.get('branch'));
      const payload = this.cacheGet(`alerts:${branch.id}`, 30_000, () => {
        const alerts = this.all('SELECT id,ts,type,severity,title,detail,branch_id,ref,status,read_at FROM alerts WHERE branch_id=? ORDER BY id DESC LIMIT 100', branch.id);
        const lowStock = this.all(`SELECT product_id AS id,name_ar,name_en,low_stock,stock
          FROM low_stock_index WHERE branch_id=? ORDER BY stock ASC LIMIT 50`, branch.id);
        return {
          alerts, low_stock: lowStock, settings: this.alertSettings(),
          unread: alerts.filter((a) => a.status !== 'read').length + lowStock.length,
        };
      });
      return json(payload);
    }
    const alertReadMatch = /^\/api\/alerts\/(\d+)\/read$/.exec(path);
    if (alertReadMatch && method === 'POST') {
      await this.requireUser(request, 'reports.view');
      this.sql.exec("UPDATE alerts SET status='read', read_at=? WHERE id=?", Date.now(), Number(alertReadMatch[1]));
      return json({ ok: true });
    }
    if (path === '/api/alerts/read-all' && method === 'POST') {
      const user = await this.requireUser(request, 'reports.view');
      const branch = this.branchFor(user, url.searchParams.get('branch'));
      this.sql.exec("UPDATE alerts SET status='read', read_at=? WHERE status<>'read' AND branch_id=?", Date.now(), branch.id);
      return json({ ok: true });
    }

    // ---------- printers ----------
    if (path === '/api/printers' && method === 'GET') {
      const user = await this.requireUser(request);
      const onlyBranch = user.branchId && !user.permissions.includes('settings.manage') ? user.branchId : null;
      const rows = onlyBranch
        ? this.all('SELECT * FROM printers WHERE branch_id=? ORDER BY is_default DESC, id', onlyBranch)
        : this.all('SELECT * FROM printers ORDER BY is_default DESC, id');
      return json({ printers: rows.map((r) => this.printerOut(r)) });
    }
    if (path === '/api/printers' && method === 'POST') {
      const user = await this.requireUser(request, 'settings.manage');
      const body = await this.readBody(request);
      const p = this.printerFields(body, null);
      const now = Date.now();
      const id = this.ctx.storage.transactionSync(() => {
        if (p.is_default) this.sql.exec('UPDATE printers SET is_default=0 WHERE branch_id=?', p.branch_id);
        return this.run(`INSERT INTO printers(name,transport,host,port,manufacturer,model,branch_id,terminal,paper_width,copies,
          autocut,encoding,arabic,drawer,is_default,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          p.name, p.transport, p.host, p.port, p.manufacturer, p.model, p.branch_id, p.terminal, p.paper_width, p.copies,
          p.autocut, p.encoding, p.arabic, p.drawer, p.is_default, p.enabled, now, now);
      });
      this.audit(user, 'printer.create', 'printer', id, { name: p.name, transport: p.transport }, p.branch_id);
      return json({ printer: this.printerOut(this.one('SELECT * FROM printers WHERE id=?', id)) }, 201);
    }
    const printerMatch = /^\/api\/printers\/(\d+)$/.exec(path);
    if (printerMatch) {
      const existing = this.one('SELECT * FROM printers WHERE id=?', Number(printerMatch[1]));
      if (method === 'PUT') {
        const user = await this.requireUser(request, 'settings.manage');
        if (!existing) throw { status: 404, code: 'not_found', message: 'Printer not found.' };
        const body = await this.readBody(request);
        const p = this.printerFields(body, existing);
        this.ctx.storage.transactionSync(() => {
          if (p.is_default) this.sql.exec('UPDATE printers SET is_default=0 WHERE branch_id=? AND id<>?', p.branch_id, existing.id);
          this.sql.exec(`UPDATE printers SET name=?,transport=?,host=?,port=?,manufacturer=?,model=?,branch_id=?,terminal=?,
            paper_width=?,copies=?,autocut=?,encoding=?,arabic=?,drawer=?,is_default=?,enabled=?,updated_at=? WHERE id=?`,
            p.name, p.transport, p.host, p.port, p.manufacturer, p.model, p.branch_id, p.terminal,
            p.paper_width, p.copies, p.autocut, p.encoding, p.arabic, p.drawer, p.is_default, p.enabled, Date.now(), existing.id);
        });
        this.audit(user, 'printer.update', 'printer', existing.id, { name: p.name }, p.branch_id);
        return json({ printer: this.printerOut(this.one('SELECT * FROM printers WHERE id=?', existing.id)) });
      }
      if (method === 'DELETE') {
        const user = await this.requireUser(request, 'settings.manage');
        if (!existing) throw { status: 404, code: 'not_found', message: 'Printer not found.' };
        this.sql.exec('DELETE FROM printers WHERE id=?', existing.id);
        this.audit(user, 'printer.delete', 'printer', existing.id, { name: existing.name }, existing.branch_id);
        return json({ ok: true });
      }
    }
    const printerStatusMatch = /^\/api\/printers\/(\d+)\/status$/.exec(path);
    if (printerStatusMatch && method === 'POST') {
      await this.requireUser(request, 'pos.use');
      const printer = this.one('SELECT * FROM printers WHERE id=?', Number(printerStatusMatch[1]));
      if (!printer) throw { status: 404, code: 'not_found', message: 'Printer not found.' };
      const body = await this.readBody(request);
      const ok = body.ok === true;
      const message = this.vStr(body.message ?? '', 'message', { max: 300 });
      const now = Date.now();
      if (ok) this.sql.exec("UPDATE printers SET last_status='online', last_ok_at=?, last_error='', updated_at=? WHERE id=?", now, now, printer.id);
      else this.sql.exec("UPDATE printers SET last_status='offline', last_error=?, last_error_at=?, updated_at=? WHERE id=?", message || 'Printer did not respond', now, now, printer.id);
      if (!ok) {
        const cfg = this.alertSettings();
        if (cfg.printer_failed) this.raiseAlert({
          type: 'printer_failed', severity: 'warn', title: `Printer failed: ${printer.name}`,
          detail: `${message || 'No response'}${body.kind === 'test' ? ' (connection test)' : ''}`,
          branchId: printer.branch_id, ref: `printer-${printer.id}`,
        });
      }
      return json({ printer: this.printerOut(this.one('SELECT * FROM printers WHERE id=?', printer.id)) });
    }

    // ---------- print jobs ----------
    if (path === '/api/print-jobs' && method === 'GET') {
      const user = await this.requireUser(request);
      const limit = Math.min(Number(url.searchParams.get('limit')) || 30, 100);
      const status = url.searchParams.get('status');
      const branchId = user.branchId && !user.permissions.includes('settings.manage') ? user.branchId : null;
      const cols = 'id,job_id,ts,type,printer_id,printer_name,sale_id,status,attempts,error,created_by,branch_id,completed_at';
      const where = [];
      const params = [];
      if (status) { where.push('status=?'); params.push(status); }
      if (branchId) { where.push('branch_id=?'); params.push(branchId); }
      const rows = this.all(`SELECT ${cols} FROM print_jobs${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`, ...params, limit);
      return json({ jobs: rows });
    }
    if (path === '/api/print-jobs' && method === 'POST') {
      const user = await this.requireUser(request, 'pos.use');
      const body = await this.readBody(request);
      const jobKey = String(body.job_id || '');
      if (!/^[A-Za-z0-9-]{8,64}$/.test(jobKey)) throw { status: 400, code: 'invalid', message: 'Invalid print job id.' };
      const dup = this.one('SELECT id,job_id,ts,type,printer_id,printer_name,sale_id,status,attempts,error,created_by,branch_id,completed_at FROM print_jobs WHERE job_id=?', jobKey);
      if (dup) return json({ job: dup, duplicate: true });
      const printer = this.one('SELECT * FROM printers WHERE id=?', Number(body.printer_id));
      if (!printer) throw { status: 404, code: 'not_found', message: 'Printer not found.' };
      if (!printer.enabled) throw { status: 409, code: 'printer_disabled', message: 'This printer is disabled.' };
      if (user.branchId && Number(printer.branch_id) !== Number(user.branchId))
        throw { status: 403, code: 'permission', message: 'This printer belongs to another branch.' };
      const types = ['receipt', 'duplicate', 'refund', 'register_report', 'label', 'kitchen_ticket', 'test'];
      const type = types.includes(body.type) ? body.type : 'receipt';
      const payload = JSON.stringify(body.payload ?? {}).slice(0, 200_000);
      const now = Date.now();
      const id = this.run(`INSERT INTO print_jobs(job_id,ts,type,printer_id,printer_name,sale_id,status,attempts,payload,created_by,branch_id,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, jobKey, now, type, printer.id, printer.name, body.sale_id ? Number(body.sale_id) : null, 'pending', 0, payload, user.name || 'owner', printer.branch_id, now);
      const row = this.one('SELECT id,job_id,ts,type,printer_id,printer_name,sale_id,status,attempts,error,created_by,branch_id,completed_at FROM print_jobs WHERE id=?', id);
      return json({ job: { ...row, payload: this.parseJson(payload, {}) } }, 201);
    }
    const jobMatch = /^\/api\/print-jobs\/(\d+)$/.exec(path);
    if (jobMatch && method === 'PATCH') {
      await this.requireUser(request, 'pos.use');
      const job = this.one('SELECT * FROM print_jobs WHERE id=?', Number(jobMatch[1]));
      if (!job) throw { status: 404, code: 'not_found', message: 'Print job not found.' };
      const body = await this.readBody(request);
      if (!['pending', 'processing', 'completed', 'failed'].includes(body.status))
        throw { status: 400, code: 'invalid', message: 'Unknown job status.' };
      const error = this.vStr(body.error ?? '', 'error', { max: 300 });
      const now = Date.now();
      this.sql.exec('UPDATE print_jobs SET status=?, error=?, attempts=attempts+?, completed_at=?, updated_at=? WHERE id=?',
        body.status, error, body.status === 'failed' ? 1 : 0, body.status === 'completed' ? now : null, now, job.id);
      if (body.status === 'failed') {
        const cfg = this.alertSettings();
        if (cfg.printer_failed) this.raiseAlert({
          type: 'printer_failed', severity: 'warn', title: `Print failed: ${job.printer_name}`,
          detail: error || 'The printer did not confirm the job.', branchId: job.branch_id, ref: `printer-${job.printer_id}`,
        });
      }
      return json({ job: this.one('SELECT id,job_id,ts,type,printer_id,printer_name,sale_id,status,attempts,error,created_by,branch_id,completed_at FROM print_jobs WHERE id=?', job.id) });
    }
    const jobRetryMatch = /^\/api\/print-jobs\/(\d+)\/retry$/.exec(path);
    if (jobRetryMatch && method === 'POST') {
      await this.requireUser(request, 'pos.use');
      const job = this.one('SELECT * FROM print_jobs WHERE id=?', Number(jobRetryMatch[1]));
      if (!job) throw { status: 404, code: 'not_found', message: 'Print job not found.' };
      if (job.status === 'completed') throw { status: 409, code: 'already_printed', message: 'This job is already completed.' };
      this.sql.exec("UPDATE print_jobs SET status='pending', error='', attempts=attempts+1, updated_at=? WHERE id=?", Date.now(), job.id);
      return json({ job: { ...job, status: 'pending', error: '', attempts: job.attempts + 1, payload: this.parseJson(job.payload, {}) } });
    }

    // Cloud summary sync. Only daily totals travel here, never product or sale rows.
    if (path === '/api/sync/summary') {
      const user = await this.requireUser(request, 'reports.view');
      if (method === 'GET') {
        const rows = this.all('SELECT day,updated_at,payload FROM cloud_summaries ORDER BY day DESC LIMIT 31');
        return json({ summaries: rows.map((r) => { let data = {}; try { data = JSON.parse(r.payload); } catch { data = {}; } return { day: r.day, updatedAt: r.updated_at, ...data }; }) });
      }
      if (method === 'POST') {
        const body = await this.readBody(request);
        const day = String(body.day || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw { status: 400, code: 'invalid', message: 'Choose a valid day.' };
        const num = (v) => { const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 1e12) throw { status: 400, code: 'invalid', message: 'Summary value is out of range.' }; return Math.round(n); };
        const payload = {
          currency: String(body.currency || 'SAR').slice(0, 8),
          sales_count: num(body.sales_count), gross: num(body.gross), discount: num(body.discount ?? 0),
          net: num(body.net), vat: num(body.vat), total: num(body.total),
          cash: num(body.cash ?? 0), card: num(body.card ?? 0), other: num(body.other ?? 0),
          refunds: num(body.refunds ?? 0),
        };
        this.sql.exec('INSERT INTO cloud_summaries(day,updated_at,payload) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET updated_at=excluded.updated_at,payload=excluded.payload',
          day, Date.now(), JSON.stringify(payload));
        this.audit(user, 'sync.summary', 'summary', 0, { day }, this.branchFor(user).id);
        return json({ ok: true, day, summary: payload });
      }
    }
    // ---------- reports ----------
    if (path === '/api/pos/stats' && method === 'GET') {
      const user = await this.requireUser(request, 'pos.use');
      const branch = this.branchFor(user, url.searchParams.get('branch'));
      const payload = this.cacheGet(`posstats:${branch.id}`, 60_000, () => {
        const now = Date.now();
        const since = now - 60 * 24 * 3600_000;
        const recentSince = now - 90 * 24 * 3600_000;
        const frequent = this.all(`SELECT si.product_id AS id, SUM(si.qty) AS qty, COUNT(DISTINCT s.id) AS sales, MAX(s.ts) AS last_ts
          FROM sale_items si JOIN sales s ON s.id = si.sale_id
          WHERE s.status='completed' AND s.branch_id=? AND s.ts>=? AND si.product_id IS NOT NULL
          GROUP BY si.product_id ORDER BY qty DESC, last_ts DESC LIMIT 60`, branch.id, since);
        const recent = this.all(`SELECT si.product_id AS id, MAX(s.ts) AS last_ts
          FROM sale_items si JOIN sales s ON s.id = si.sale_id
          WHERE s.status='completed' AND s.branch_id=? AND s.ts>=? AND si.product_id IS NOT NULL
          GROUP BY si.product_id ORDER BY last_ts DESC LIMIT 30`, branch.id, recentSince);
        return { frequent, recent };
      });
      return json(payload);
    }
    if (path === '/api/reports' && method === 'GET') {
      const user = await this.requireUser(request, 'reports.view');
      return json(this.reportData(user, url));
    }

    if (path === '/api/diagnostics' && method === 'GET') {
      await this.requireUser(request, 'settings.manage');
      // Read-only owner view of real SQLite cursor counters kept in memory.
      // Nothing here writes to the database and no sale or customer data is shown.
      const operations = [...this.metrics.values()]
        .sort((a, b) => (b.rows_written - a.rows_written) || (b.rows_read - a.rows_read))
        .slice(0, 40)
        .map((m) => ({
          operation: m.op, is_write: !!m.is_write, requests: m.requests, queries: m.queries,
          rows_read: m.rows_read, rows_written: m.rows_written,
          avg_rows_read: m.requests ? Math.round(m.rows_read / m.requests) : 0,
          avg_rows_written: m.requests ? Math.round((m.rows_written / m.requests) * 10) / 10 : 0,
          max_rows_read: m.max_rows_read, max_rows_written: m.max_rows_written,
          avg_ms: m.requests ? Math.round((m.ms_total || 0) / m.requests) : 0,
          largest_query: m.worst_query || '', last_at: m.last_at,
        }));
      return json({
        note: 'Measured with SQLite cursor counters (rowsRead / rowsWritten) in this Durable Object since its last start. Read-only; no store or customer data is included.',
        source: 'sqlite_cursor_counters',
        since: this._startedAt || null,
        totals: { ...(this._totals || {}) },
        operations,
        cache: { entries: this.mem ? this.mem.size : 0, hits: this.cacheHits, misses: this.cacheMisses },
      });
    }

    return bad(404, 'not_found', 'Unknown API route.');
  }

  customerFields(body, existing) {
    return {
      name: this.vStr(body.name ?? existing.name, 'name', { max: 120, req: true }),
      phone: this.vStr(body.phone ?? existing.phone ?? '', 'phone', { max: 30 }),
      email: this.vStr(body.email ?? existing.email ?? '', 'email', { max: 120 }),
      address: this.vStr(body.address ?? existing.address ?? '', 'address', { max: 200 }),
      tax_no: this.vStr(body.tax_no ?? existing.tax_no ?? '', 'tax no', { max: 20 }),
      note: this.vStr(body.note ?? existing.note ?? '', 'note', { max: 300 }),
      credit_limit: this.vInt(body.credit_limit ?? existing.credit_limit ?? 0, 'credit limit', { max: 100_000_000 }),
      active: body.active === undefined ? (existing.active === undefined ? 1 : existing.active) : body.active ? 1 : 0,
    };
  }

  openSession(branchId) {
    return this.one("SELECT * FROM cash_sessions WHERE status='open' AND branch_id=? ORDER BY id DESC LIMIT 1", branchId)
      || this.one("SELECT * FROM cash_sessions WHERE status='open' ORDER BY id DESC LIMIT 1");
  }
  cashMove(sessionId, kind, amount, reason, user, branchId = 1) {
    const session = sessionId ? { id: sessionId } : this.openSession(branchId);
    return this.run('INSERT INTO cash_moves(session_id,ts,kind,amount,reason,employee,ref,branch_id) VALUES(?,?,?,?,?,?,?,?)',
      session?.id ?? null, Date.now(), kind, Math.round(amount), reason, user?.name || 'owner', '', branchId);
  }
  sessionSummary(session) {
    const sales = this.all("SELECT * FROM sales WHERE session_id=? AND status='completed' AND kind='sale'", session.id);
    const returns = this.all('SELECT * FROM returns WHERE session_id=?', session.id);
    const ids = sales.map((s) => s.id);
    let cashFromPayments = 0, cardFromPayments = 0, otherFromPayments = 0;
    const byMethod = {};
    // One grouped query per 400 sales instead of one query per sale.
    const paymentsBySale = new Map();
    for (let i = 0; i < ids.length; i += 400) {
      const chunk = ids.slice(i, i + 400);
      const rows = this.all(`SELECT sale_id, method, SUM(amount) AS amount FROM payments
        WHERE sale_id IN (${chunk.map(() => '?').join(',')}) GROUP BY sale_id, method`, ...chunk);
      for (const row of rows) {
        if (!paymentsBySale.has(row.sale_id)) paymentsBySale.set(row.sale_id, []);
        paymentsBySale.get(row.sale_id).push(row);
      }
    }
    for (const sale of sales) {
      const rows = paymentsBySale.get(sale.id) || [];
      if (rows.length) {
        for (const p of rows) {
          byMethod[p.method] = (byMethod[p.method] || 0) + p.amount;
          if (p.method === 'cash') cashFromPayments += p.amount;
          else if (['card', 'mada'].includes(p.method)) cardFromPayments += p.amount;
          else otherFromPayments += p.amount;
        }
      } else {
        byMethod[sale.payment] = (byMethod[sale.payment] || 0) + sale.total;
        if (sale.payment === 'cash') cashFromPayments += sale.total;
        else if (['card', 'mada'].includes(sale.payment)) cardFromPayments += sale.total;
        else otherFromPayments += sale.total;
      }
    }
    const totals = sales.reduce((acc, s) => ({
      gross: acc.gross + s.gross, discount: acc.discount + s.discount, total: acc.total + s.total,
      net: acc.net + s.net, vat: acc.vat + s.vat,
    }), { gross: 0, discount: 0, total: 0, net: 0, vat: 0 });
    const refunds = returns.reduce((sum, r) => sum + r.total, 0);
    const cashRefunds = returns.filter((r) => r.refund_method === 'cash').reduce((sum, r) => sum + r.total, 0);
    const moves = this.all('SELECT * FROM cash_moves WHERE session_id=? ORDER BY id', session.id);
    const moveTotal = moves.reduce((sum, m) => sum + m.amount, 0);
    const expenses = this.all('SELECT * FROM expenses WHERE session_id=?', session.id);
    const expenseTotal = expenses.reduce((sum, e) => sum + e.amount, 0);
    const expectedCash = session.opening + cashFromPayments - cashRefunds + moveTotal;
    return {
      ...session, salesCount: sales.length, ...totals, returnsTotal: refunds, cashRefunds,
      cashSales: cashFromPayments, cardSales: cardFromPayments, otherSales: otherFromPayments,
      byMethod, expenses: expenseTotal, moves, expectedCash,
      difference: session.counted === null || session.counted === undefined ? null : session.counted - expectedCash,
      saleIds: ids,
    };
  }

  createPurchase(request, user) {
    return (async () => {
      const body = await this.readBody(request);
      if (!Array.isArray(body.items) || !body.items.length) throw { status: 400, code: 'invalid', message: 'Add at least one product.' };
      if (body.items.length > 500) throw { status: 400, code: 'invalid', message: 'Too many lines.' };
      const branch = this.branchFor(user, body.branch_id);
      const supplier = body.supplier_id ? this.one('SELECT * FROM suppliers WHERE id=?', Number(body.supplier_id)) : null;
      const lines = [];
      for (const raw of body.items) {
        const product = raw.product_id ? this.one('SELECT * FROM products WHERE id=?', Number(raw.product_id)) : null;
        const name = this.vStr(raw.name ?? product?.name_en ?? '', 'line name', { max: 120 });
        if (!name && !product) throw { status: 400, code: 'invalid', message: 'Every line needs a product or a name.' };
        const qty = this.vInt(raw.qty, 'qty', { min: 1, max: 1_000_000 });
        const cost = this.vInt(raw.cost, 'cost', { max: 100_000_000 });
        const lineTotal = cost * qty;
        lines.push({ product, name, qty, cost, lineTotal });
      }
      const gross = lines.reduce((sum, l) => sum + l.lineTotal, 0);
      const discount = Math.max(0, this.vInt(body.discount ?? 0, 'discount', { max: gross }));
      const net = gross - discount;
      const vat = Math.round(net * 0.15);
      const total = net + vat;
      const paid = Math.min(this.vInt(body.paid ?? 0, 'paid', { max: 100_000_000 }), total);
      const id = this.ctx.storage.transactionSync(() => {
        const seq = (this.getSetting('purchase_sequence') || 0) + 1;
        this.setSetting('purchase_sequence', seq);
        const number = `PUR-${String(seq).padStart(6, '0')}`;
        const purchaseId = this.run(`INSERT INTO purchases(number,supplier_id,ts,total,vat,net,paid,status,note,branch_id,employee,created_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, number, supplier?.id ?? null, Number(body.ts) || Date.now(),
          total, vat, net, paid, paid >= total ? 'paid' : paid > 0 ? 'partial' : 'unpaid',
          this.vStr(body.note ?? '', 'note', { max: 300 }), branch.id, user.name || 'owner', Date.now());
        for (const line of lines) {
          this.sql.exec('INSERT INTO purchase_items(purchase_id,product_id,name,qty,cost,line_total,line_vat,line_net) VALUES(?,?,?,?,?,?,?,?)',
            purchaseId, line.product?.id ?? null, line.name, line.qty, line.cost, line.lineTotal,
            Math.round(line.lineTotal * 0.15), line.lineTotal);
          if (line.product) {
            this.adjustStock(line.product.id, branch.id, line.qty, { kind: 'purchase', ref: number, employee: user.name });
            this.sql.exec('UPDATE products SET cost=? WHERE id=?', line.cost, line.product.id);
          }
        }
        if (paid > 0) this.sql.exec('INSERT INTO purchase_payments(purchase_id,ts,amount,method,note) VALUES(?,?,?,?,?)',
          purchaseId, Date.now(), paid, ['cash', 'card', 'transfer'].includes(body.payment) ? body.payment : 'cash', '');
        if (supplier && total - paid > 0) this.sql.exec('UPDATE suppliers SET balance=balance+? WHERE id=?', total - paid, supplier.id);
        return purchaseId;
      });
      this.audit(user, 'purchase.create', 'purchase', id, { total, paid }, branch.id);
      return json({ purchase: this.one('SELECT * FROM purchases WHERE id=?', id), items: this.all('SELECT * FROM purchase_items WHERE purchase_id=?', id) }, 201);
    })();
  }

  createReturn(request, user) {
    return (async () => {
      const body = await this.readBody(request);
      const branch = this.branchFor(user, body.branch_id);
      const sale = body.sale_id ? this.one('SELECT * FROM sales WHERE id=?', Number(body.sale_id)) : null;
      if (body.sale_id && !sale) throw { status: 404, code: 'not_found', message: 'Sale not found.' };
      if (sale && sale.status !== 'completed') throw { status: 409, code: 'invalid_sale', message: 'That sale is not completed.' };
      const session = this.openSession(branch.id);
      const lines = [];
      if (sale) {
        for (const raw of Array.isArray(body.items) ? body.items : []) {
          const sold = this.one('SELECT * FROM sale_items WHERE sale_id=? AND product_id=?', sale.id, Number(raw.product_id));
          if (!sold) throw { status: 400, code: 'invalid', message: 'That product is not on this sale.' };
          const already = Number(this.one(`SELECT COALESCE(SUM(ri.qty),0) AS n FROM return_items ri JOIN returns r ON r.id=ri.return_id
            WHERE r.sale_id=? AND ri.product_id=?`, sale.id, sold.product_id)?.n || 0);
          const qty = this.vInt(raw.qty, 'qty', { min: 1, max: 999 });
          if (qty + already > sold.qty) throw { status: 400, code: 'too_many', message: `Only ${sold.qty - already} left to return for ${sold.name_en}.` };
          // A sale-level discount lowers what the customer actually paid, so a
          // refund has to come back at that same paid rate, never at list price.
          const paidRatio = sale.gross > 0 ? sale.total / sale.gross : 1;
          const unitRefund = Math.round(sold.price * paidRatio);
          lines.push({ product_id: sold.product_id, name_ar: sold.name_ar, name_en: sold.name_en, qty, price: unitRefund, line_total: unitRefund * qty });
        }
      } else {
        for (const raw of Array.isArray(body.items) ? body.items : []) {
          const product = this.one('SELECT * FROM products WHERE id=?', Number(raw.product_id));
          if (!product) throw { status: 400, code: 'invalid', message: 'Product not found.' };
          const qty = this.vInt(raw.qty, 'qty', { min: 1, max: 999 });
          const price = this.vInt(raw.price ?? product.price, 'price', { max: 100_000_000 });
          lines.push({ product_id: product.id, name_ar: product.name_ar, name_en: product.name_en, qty, price, line_total: price * qty });
        }
      }
      if (!lines.length) throw { status: 400, code: 'invalid', message: 'Choose at least one item to return.' };
      const total = lines.reduce((sum, l) => sum + l.line_total, 0);
      const vat = vatOf(total);
      const refundMethod = ['cash', 'card', 'mada', 'account'].includes(body.refund_method) ? body.refund_method : 'cash';
      const customerId = sale?.customer_id || Number(body.customer_id) || null;
      const id = this.ctx.storage.transactionSync(() => {
        const seq = (this.getSetting('return_sequence') || 0) + 1;
        this.setSetting('return_sequence', seq);
        const returnId = this.run(`INSERT INTO returns(number,sale_id,ts,customer_id,total,vat,net,refund_method,reason,employee,branch_id,session_id)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, `RET-${String(seq).padStart(6, '0')}`, sale?.id ?? null, Date.now(), customerId,
          total, vat, total - vat, refundMethod, this.vStr(body.reason ?? '', 'reason', { max: 300 }), user.name || 'owner', branch.id, session?.id ?? null);
        for (const line of lines) {
          this.sql.exec('INSERT INTO return_items(return_id,product_id,name_ar,name_en,qty,price,line_total) VALUES(?,?,?,?,?,?,?)',
            returnId, line.product_id, line.name_ar, line.name_en, line.qty, line.price, line.line_total);
          if (line.product_id) this.adjustStock(line.product_id, branch.id, line.qty, { kind: 'return', ref: `RET-${seq}`, employee: user.name });
        }
        if (refundMethod === 'cash') this.cashMove(session?.id ?? null, 'refund', -total, `Refund RET-${seq}`, user, branch.id);
        if (refundMethod === 'account' && customerId) this.sql.exec('UPDATE customers SET balance=balance-? WHERE id=?', total, customerId);
        if (sale?.customer_id && refundMethod === 'cash' && sale.payment === 'credit')
          this.sql.exec('UPDATE customers SET balance=balance-? WHERE id=?', total, sale.customer_id);
        return returnId;
      });
      this.audit(user, 'sale.return', 'return', id, { total, sale: sale?.id || null }, branch.id);
      const retCfg = this.alertSettings();
      if (retCfg.excessive_refund) {
        const dayStart = Math.floor((Date.now() + 3 * 3600_000) / 86_400_000) * 86_400_000 - 3 * 3600_000;
        const today = this.one('SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS total FROM returns WHERE branch_id=? AND ts>=?', branch.id, dayStart);
        if (total >= Number(retCfg.refund_amount ?? 50000) || today.n > Number(retCfg.refund_count ?? 3)) {
          this.raiseAlert({
            type: 'excessive_refund', severity: 'warn',
            title: `Refund ${money(total)} by ${user.name || 'owner'}`,
            detail: `Returns today: ${today.n} (${money(today.total)})`,
            branchId: branch.id, ref: `return-${id}`, dedupe: false,
          });
        }
      }
      return json({ return: this.one('SELECT * FROM returns WHERE id=?', id), items: this.all('SELECT * FROM return_items WHERE return_id=?', id) }, 201);
    })();
  }

  productFields() {
    return `p.id,p.name_ar,p.name_en,p.category,p.barcode,p.sku,p.unit,p.price,p.cost,p.wholesale,p.low_stock,p.expiry,
      p.stop_sale,p.discount,p.tax,p.active,p.sort,p.supplier_id,p.parent_id,p.variant_label,p.stock AS stock_total,
      COALESCE(sl.qty,p.stock) AS stock`;
  }
  productQuery(url, branch, { all = false, fts = true } = {}) {
    const p = url.searchParams;
    const where = [];
    const params = [];
    let ftsMatch = '';
    const active = p.get('active');
    if (active === '0') where.push('p.active=0');
    else if (active !== 'all' && !all) where.push('p.active=1');
    const cat = String(p.get('category') || '').trim();
    if (cat) {
      const escCat = cat.replace(/[\\%_]/g, '\\$&');
      where.push("p.category>=? AND p.category<? AND (p.category=? OR p.category LIKE ? ESCAPE '\\' OR p.category LIKE ? ESCAPE '\\' OR p.category LIKE ? ESCAPE '\\' OR p.category LIKE ? ESCAPE '\\')");
      params.push(cat, `${cat}\uffff`, cat, `${escCat} /%`, `${escCat}>%`, `${escCat}/%`, `${escCat} >%`);
    }
    const by = String(p.get('by') || '').trim();
    const q = String(p.get('q') || '').trim();
    if (q) {
      if (by === 'barcode' || by === 'code') {
        where.push("(p.barcode LIKE ? OR p.sku LIKE ? OR CAST(p.id AS TEXT) LIKE ?)");
        const prefix = `${q.replace(/[\\%_]/g, '\\$&')}%`;
        params.push(prefix, prefix, prefix);
      } else if (fts) {
        const tokens = q.split(/\s+/).map((t) => t.replace(/["*():^]/g, '')).filter(Boolean).slice(0, 6);
        if (tokens.length) ftsMatch = tokens.map((t) => `"${t}"*`).join(' AND ');
        else {
          const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
          where.push("(p.name_ar LIKE ? ESCAPE '\\' OR p.name_en LIKE ? ESCAPE '\\' OR p.barcode LIKE ? ESCAPE '\\' OR p.sku LIKE ? ESCAPE '\\' OR p.variant_label LIKE ? ESCAPE '\\')");
          params.push(like, like, like, like, like);
        }
      } else {
        const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
        where.push("(p.name_ar LIKE ? ESCAPE '\\' OR p.name_en LIKE ? ESCAPE '\\' OR p.barcode LIKE ? ESCAPE '\\' OR p.sku LIKE ? ESCAPE '\\' OR p.variant_label LIKE ? ESCAPE '\\')");
        params.push(like, like, like, like, like);
      }
    }
    const codeQ = String(p.get('code') || '').trim();
    if (codeQ) {
      const prefix = `${codeQ.replace(/[\\%_]/g, '\\$&')}%`;
      where.push("(p.barcode LIKE ? ESCAPE '\\' OR p.sku LIKE ? ESCAPE '\\' OR p.variant_label LIKE ? ESCAPE '\\' OR CAST(p.id AS TEXT) LIKE ?)");
      params.push(prefix, prefix, prefix, prefix);
    }
    if (p.has('supplier') && p.get('supplier')) { where.push('p.supplier_id=?'); params.push(Number(p.get('supplier')) || 0); }
    if (p.has('unit') && p.get('unit')) { where.push('p.unit=?'); params.push(p.get('unit')); }
    const stock = p.get('stock');
    if (stock === 'in') where.push('COALESCE(sl.qty,p.stock)>0');
    else if (stock === 'low') where.push('COALESCE(sl.qty,p.stock)>0 AND COALESCE(sl.qty,p.stock)<=p.low_stock');
    else if (stock === 'out') where.push('COALESCE(sl.qty,p.stock)<=0');
    if (['in', 'low', 'out'].includes(stock) && !all) { /* stock filter applies to the selected branch */ }
    if (p.has('ids')) {
      const ids = String(p.get('ids') || '').split(',').map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0).slice(0, 500);
      if (!ids.length) where.push('0');
      else { where.push(`p.id IN (${ids.map(() => '?').join(',')})`); params.push(...ids); }
    }
    return { where: where.length ? `WHERE ${where.join(' AND ')}` : '', params, ftsMatch };
  }
  productList(url, branch) {
    const p = url.searchParams;
    const all = p.get('all') === '1';
    const limit = Math.min(200, Math.max(1, Math.floor(Number(p.get('limit')) || 80)));
    const offset = Math.max(0, Math.floor(Number(p.get('offset')) || 0));
    const lang = p.get('lang') === 'en' ? 'en' : 'ar';
    const sort = String(p.get('sort') || 'name');
    let order;
    if (all) order = 'p.active DESC, p.sort, p.id';
    else if (sort === 'price') order = 'p.price ASC, p.id';
    else if (sort === 'stock') order = 'stock DESC, p.id';
    else if (sort === 'expiry') order = "(CASE WHEN p.expiry='' THEN '9999' ELSE p.expiry END) ASC, p.id";
    else if (sort === 'category') order = 'p.category, p.name_en COLLATE NOCASE, p.id';
    else if (sort === 'default') order = 'p.sort, p.id';
    else order = lang === 'ar' ? 'p.name_ar, p.id' : 'p.name_en COLLATE NOCASE, p.id';
    const source = (q) => q.ftsMatch
      ? `(SELECT rowid AS id FROM products_fts WHERE products_fts MATCH ?) f JOIN products p ON p.id=f.id LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=?`
      : `products p LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=?`;
    const sourceParams = (q) => q.ftsMatch ? [q.ftsMatch, branch.id, ...q.params] : [branch.id, ...q.params];
    const run = (fts) => {
      const q = this.productQuery(url, branch, { all, fts });
      const rows = this.all(`SELECT ${this.productFields()} FROM ${source(q)} ${q.where}
        ORDER BY ${order} LIMIT ? OFFSET ?`, ...sourceParams(q), all ? 100000 : limit + 1, all ? 0 : offset);
      return { q, rows };
    };
    let result;
    try { result = run(!!p.get('q') && !['barcode', 'code'].includes(p.get('by') || '') && String(p.get('q')).trim().length > 0); }
    catch { result = run(false); }
    const { q, rows } = result;
    const products = all ? rows : rows.slice(0, limit);
    const out = { branch, products, has_more: all ? false : rows.length > limit, next_offset: offset + products.length };
    if (p.get('summary') === '1') {
      const key = `products:summary:${branch.id}:${q.where}:${JSON.stringify(q.params)}:${q.ftsMatch}`;
      out.summary = this.cacheGet(key, 30_000, () => this.one(`SELECT COUNT(*) AS total, COALESCE(SUM(stock),0) AS total_stock,
          COALESCE(SUM(price*stock),0) AS retail_value, COALESCE(SUM(cost*stock),0) AS cost_value,
          COALESCE(SUM(CASE WHEN stock<=low_stock THEN 1 ELSE 0 END),0) AS low_count
        FROM (SELECT p.price,p.cost,p.low_stock,COALESCE(sl.qty,p.stock) AS stock FROM ${source(q)} ${q.where})`, ...sourceParams(q)) || {});
    }
    return out;
  }

  dashboard(user, url) {
    const branch = this.branchFor(user, url.searchParams.get('branch'));
    const to = Number(url.searchParams.get('to')) || Date.now() + 1;
    const from = Number(url.searchParams.get('from')) || (to - 24 * 3600_000);
    const sales = this.all("SELECT * FROM sales WHERE ts BETWEEN ? AND ? AND status='completed' AND kind='sale' AND branch_id=? ORDER BY id DESC", from, to, branch.id);
    const returns = this.all('SELECT * FROM returns WHERE ts BETWEEN ? AND ? AND branch_id=?', from, to, branch.id);
    const expenses = this.all('SELECT * FROM expenses WHERE ts BETWEEN ? AND ? AND branch_id=?', from, to, branch.id);
    const items = this.all(`SELECT si.*, s.customer_id FROM sale_items si JOIN sales s ON s.id=si.sale_id
      WHERE s.ts BETWEEN ? AND ? AND s.status='completed' AND s.kind='sale' AND s.branch_id=?`, from, to, branch.id);
    const totals = sales.reduce((acc, s) => ({
      count: acc.count + 1, gross: acc.gross + s.gross, discount: acc.discount + s.discount,
      total: acc.total + s.total, net: acc.net + s.net, vat: acc.vat + s.vat,
      cash: acc.cash + (s.payment === 'cash' ? s.total : 0),
      card: acc.card + (['card', 'mada'].includes(s.payment) ? s.total : 0),
    }), { count: 0, gross: 0, discount: 0, total: 0, net: 0, vat: 0, cash: 0, card: 0 });
    totals.returns = returns.reduce((sum, r) => sum + r.total, 0);
    totals.returnCount = returns.length;
    totals.expenses = expenses.reduce((sum, e) => sum + e.amount, 0);
    totals.netSales = totals.total - totals.returns;
    // Refunds go back out of the money that was actually collected, per method,
    // and out of profit at cost rather than at full selling price.
    const refundsCash = returns.filter((r) => r.refund_method === 'cash').reduce((sum, r) => sum + r.total, 0);
    const refundsCard = returns.filter((r) => ['card', 'mada'].includes(r.refund_method)).reduce((sum, r) => sum + r.total, 0);
    const refundsAccount = returns.filter((r) => r.refund_method === 'account').reduce((sum, r) => sum + r.total, 0);
    // Kept as two scalar queries so a multi-line return cannot multiply its net.
    const returned = this.one(`SELECT
        (SELECT COALESCE(SUM(r.net),0) FROM returns r
          WHERE r.ts BETWEEN ? AND ? AND r.branch_id=?) AS net,
        (SELECT COALESCE(SUM(COALESCE(si.cost, p.cost, 0) * ri.qty),0)
          FROM return_items ri
          JOIN returns r2 ON r2.id=ri.return_id
          LEFT JOIN sale_items si ON si.sale_id=r2.sale_id AND si.product_id=ri.product_id
          LEFT JOIN products p ON p.id=ri.product_id
          WHERE r2.ts BETWEEN ? AND ? AND r2.branch_id=?) AS cost,
        (SELECT COALESCE(SUM(COALESCE(si2.price, ri.price) * ri.qty),0)
          FROM return_items ri
          JOIN returns r3 ON r3.id=ri.return_id
          LEFT JOIN sale_items si2 ON si2.sale_id=r3.sale_id AND si2.product_id=ri.product_id
          WHERE r3.ts BETWEEN ? AND ? AND r3.branch_id=?) AS gross`,
      from, to, branch.id, from, to, branch.id, from, to, branch.id);
    totals.profit = items.reduce((sum, i) => sum + (i.line_net - (i.cost || 0) * i.qty), 0)
      - Number(returned.net || 0) + Number(returned.cost || 0);
    // Gross sales is what was sold at list price, so returned lines come back out
    // of it the same way they come out of sales, profit and cash.
    totals.returnedGross = Number(returned.gross || 0);
    totals.grossNet = totals.gross - totals.returnedGross;
    totals.refundsCash = refundsCash;
    totals.refundsCard = refundsCard;
    totals.refundsAccount = refundsAccount;
    totals.returnedCost = Number(returned.cost || 0);
    for (const p of this.all(`SELECT p.method AS method, SUM(p.amount) AS amount FROM payments p
      JOIN sales s ON s.id=p.sale_id
      WHERE s.ts BETWEEN ? AND ? AND s.status='completed' AND s.kind='sale' AND s.branch_id=? AND s.payment='split'
      GROUP BY p.method`, from, to, branch.id)) {
      if (p.method === 'cash') totals.cash += p.amount;
      else if (['card', 'mada'].includes(p.method)) totals.card += p.amount;
    }
    totals.cash -= refundsCash;
    totals.card -= refundsCard;
    const days = [];
    const dayReturns = {};
    // Store days run on Saudi time (UTC+3), not on the server's UTC clock.
    const TZ = 3 * 3600_000, DAY = 86_400_000;
    const todayStart = Math.floor((Date.now() + TZ) / DAY) * DAY - TZ;
    const weekAgo = todayStart - 6 * DAY;
    for (const r of this.all('SELECT ts, total FROM returns WHERE ts>=? AND branch_id=?', weekAgo, branch.id)) {
      const key = new Date(r.ts + TZ).toISOString().slice(0, 10);
      dayReturns[key] = (dayReturns[key] || 0) + r.total;
    }
    for (let i = 6; i >= 0; i--) {
      const start = todayStart - i * DAY;
      const row = this.one(`SELECT COUNT(*) AS count, COALESCE(SUM(total),0) AS total FROM sales
        WHERE ts>=? AND ts<? AND status='completed' AND kind='sale' AND branch_id=?`, start, start + DAY, branch.id);
      const key = new Date(start + TZ).toISOString().slice(0, 10);
      // A day's bar is money kept that day, so refunds paid out that day come off it.
      days.push({ date: key, count: row.count, total: row.total - (dayReturns[key] || 0) });
    }
    const session = this.openSession(branch.id);
    return {
      from, to, branch, totals,
      byPayment: this.all(`SELECT payment AS method, COUNT(*) AS count, SUM(total) AS total FROM sales
        WHERE ts BETWEEN ? AND ? AND status='completed' AND kind='sale' AND branch_id=? GROUP BY payment`, from, to, branch.id),
      top: this.all(`SELECT si.name_en AS name, SUM(si.qty) AS qty, SUM(si.line_total) AS total FROM sale_items si
        JOIN sales s ON s.id=si.sale_id WHERE s.ts BETWEEN ? AND ? AND s.status='completed' AND s.kind='sale' AND s.branch_id=?
        GROUP BY si.name_en ORDER BY qty DESC LIMIT 8`, from, to, branch.id),
      recent: sales.slice(0, 8),
      lowStock: this.all(`SELECT product_id AS id,name_ar,name_en,low_stock,stock
        FROM low_stock_index WHERE branch_id=? ORDER BY stock ASC LIMIT 10`, branch.id),
      expiring: this.all(`SELECT id,name_ar,name_en,expiry FROM products WHERE active=1 AND expiry<>'' ORDER BY expiry LIMIT 10`),
      customerBalance: this.one('SELECT COALESCE(SUM(balance),0) AS n FROM customers WHERE active=1').n,
      supplierBalance: this.one('SELECT COALESCE(SUM(balance),0) AS n FROM suppliers WHERE active=1').n,
      days,
      session: session ? this.sessionSummary(session) : null,
      branches: this.all('SELECT id,name FROM branches WHERE active=1 ORDER BY id'),
    };
  }

  reportData(user, url) {
    const kind = url.searchParams.get('kind') || 'sales_daily';
    const branch = this.branchFor(user, url.searchParams.get('branch'));
    const to = Number(url.searchParams.get('to')) || Date.now() + 1;
    const from = Number(url.searchParams.get('from')) || (to - 30 * 24 * 3600_000);
    const scope = 's.ts BETWEEN ? AND ? AND s.status=\'completed\' AND s.kind=\'sale\' AND s.branch_id=?';
    const base = { kind, from, to, branch: branch.name };
    const rows = (() => {
      switch (kind) {
        case 'sales_daily':
          return this.all(`SELECT date((s.ts+10800000)/1000,'unixepoch') AS day, COUNT(*) AS count, SUM(s.total) AS total,
            SUM(s.net) AS net, SUM(s.vat) AS vat, SUM(s.discount) AS discount FROM sales s WHERE ${scope}
            GROUP BY day ORDER BY day`, from, to, branch.id);
        case 'products':
          return this.all(`SELECT si.name_en AS name, SUM(si.qty) AS qty, SUM(si.line_total) AS total, SUM(si.line_net) AS net
            FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE ${scope} GROUP BY si.name_en ORDER BY total DESC`, from, to, branch.id);
        case 'categories':
          return this.all(`SELECT COALESCE(p.category,'') AS name, SUM(si.qty) AS qty, SUM(si.line_total) AS total
            FROM sale_items si JOIN sales s ON s.id=si.sale_id LEFT JOIN products p ON p.id=si.product_id
            WHERE ${scope} GROUP BY name ORDER BY total DESC`, from, to, branch.id);
        case 'employees':
          return this.all(`SELECT COALESCE(NULLIF(s.employee,''),NULLIF(s.cashier,''),'owner') AS name, COUNT(*) AS count,
            SUM(s.total) AS total FROM sales s WHERE ${scope} GROUP BY name ORDER BY total DESC`, from, to, branch.id);
        case 'branches':
          return this.all(`SELECT b.name, COUNT(s.id) AS count, COALESCE(SUM(s.total),0) AS total FROM sales s
            JOIN branches b ON b.id=s.branch_id WHERE s.ts BETWEEN ? AND ? AND s.status='completed' AND s.kind='sale'
            GROUP BY b.id ORDER BY total DESC`, from, to);
        case 'payments':
          return this.all(`SELECT s.payment AS method, COUNT(*) AS count, SUM(s.total) AS total FROM sales s WHERE ${scope}
            GROUP BY s.payment ORDER BY total DESC`, from, to, branch.id);
        case 'profit':
          return this.all(`SELECT date((s.ts+10800000)/1000,'unixepoch') AS day, SUM(si.line_net) AS net,
            SUM(COALESCE(si.cost,0)*si.qty) AS cost, SUM(si.line_net)-SUM(COALESCE(si.cost,0)*si.qty) AS profit
            FROM sale_items si JOIN sales s ON s.id=si.sale_id WHERE ${scope} GROUP BY day ORDER BY day`, from, to, branch.id);
        case 'expenses':
          return this.all(`SELECT date((ts+10800000)/1000,'unixepoch') AS day, category, SUM(amount) AS total FROM expenses
            WHERE ts BETWEEN ? AND ? AND branch_id=? GROUP BY day, category ORDER BY day DESC`, from, to, branch.id);
        case 'vat':
          return this.all(`SELECT date((s.ts+10800000)/1000,'unixepoch') AS day, SUM(s.net) AS net, SUM(s.vat) AS vat, SUM(s.total) AS total
            FROM sales s WHERE ${scope} GROUP BY day ORDER BY day`, from, to, branch.id);
        case 'inventory':
          return this.all(`SELECT p.id, p.name_ar, p.name_en, p.category, p.barcode, COALESCE(sl.qty,p.stock) AS stock,
            p.cost, p.price, COALESCE(sl.qty,p.stock)*p.cost AS cost_value, COALESCE(sl.qty,p.stock)*p.price AS retail_value,
            p.low_stock, p.expiry FROM products p LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=?
            WHERE p.active=1 ORDER BY p.name_en`, branch.id);
        case 'stock':
          return this.all(`SELECT m.ts, m.qty, m.kind, m.ref, m.note, m.employee, m.balance, p.name_en AS product
            FROM stock_moves m LEFT JOIN products p ON p.id=m.product_id WHERE m.ts BETWEEN ? AND ? AND m.branch_id=?
            ORDER BY m.id DESC LIMIT 500`, from, to, branch.id);
        case 'customers':
          return this.all(`SELECT c.name, c.phone, COUNT(s.id) AS count, COALESCE(SUM(s.total),0) AS total, c.balance
            FROM customers c LEFT JOIN sales s ON s.customer_id=c.id AND s.status='completed' AND s.ts BETWEEN ? AND ?
            GROUP BY c.id ORDER BY total DESC`, from, to);
        case 'suppliers':
          return this.all(`SELECT p.name, p.balance, COUNT(pu.id) AS count, COALESCE(SUM(pu.total),0) AS total
            FROM suppliers p LEFT JOIN purchases pu ON pu.supplier_id=p.id AND pu.ts BETWEEN ? AND ?
            GROUP BY p.id ORDER BY total DESC`, from, to);
        case 'returns':
          return this.all(`SELECT r.number, r.ts, r.total, r.refund_method, r.reason, r.employee FROM returns r
            WHERE r.ts BETWEEN ? AND ? AND r.branch_id=? ORDER BY r.id DESC`, from, to, branch.id);
        case 'cash':
          return this.all(`SELECT cs.id, cs.register, cs.employee, cs.opened_at, cs.closed_at, cs.opening, cs.counted,
            cs.expected, cs.difference, cs.status, cs.closed_by FROM cash_sessions cs
            WHERE cs.opened_at BETWEEN ? AND ? AND cs.branch_id=? ORDER BY cs.id DESC`, from, to, branch.id);
        case 'closing':
          return this.all(`SELECT cs.*, (SELECT COUNT(*) FROM sales s WHERE s.session_id=cs.id AND s.status='completed') AS sales_count,
            (SELECT COALESCE(SUM(total),0) FROM sales s WHERE s.session_id=cs.id AND s.status='completed') AS sales_total
            FROM cash_sessions cs WHERE cs.opened_at BETWEEN ? AND ? AND cs.branch_id=? ORDER BY cs.id DESC`, from, to, branch.id);
        default:
          throw { status: 400, code: 'bad_kind', message: 'Unknown report.' };
      }
    })();
    const out = this.netOfReturns(kind, rows, from, to, branch.id);
    const primary = { profit: 'profit', inventory: 'retail_value' }[kind] || 'total';
    const totalKey = out.reduce((sum, r) => sum + Number(r[primary] || 0), 0);
    return { ...base, rows: out, total: totalKey, currency: 'SAR' };
  }

  // Sales reports show sales, the refunds paid back in the same range, and the net kept.
  // Every figure that is a money total comes out after refunds so the columns add up.
  netOfReturns(kind, rows, from, to, branchId) {
    const range = 'r.ts BETWEEN ? AND ? AND r.branch_id=?';
    if (kind === 'sales_daily' || kind === 'vat') {
      const refunds = this.all(`SELECT date((r.ts+10800000)/1000,'unixepoch') AS day, SUM(r.total) AS total, SUM(r.vat) AS vat, SUM(r.net) AS net
        FROM returns r WHERE ${range} GROUP BY day`, from, to, branchId);
      const map = new Map(rows.map((r) => [r.day, r]));
      for (const f of refunds) {
        if (!map.has(f.day)) {
          const blank = kind === 'sales_daily'
            ? { day: f.day, count: 0, total: 0, net: 0, vat: 0, discount: 0 } : { day: f.day, net: 0, vat: 0, total: 0 };
          map.set(f.day, blank);
        }
      }
      const refundByDay = new Map(refunds.map((f) => [f.day, f]));
      return [...map.values()].sort((a, b) => String(a.day).localeCompare(String(b.day))).map((r) => {
        const f = refundByDay.get(r.day) || { total: 0, vat: 0, net: 0 };
        const sales = Number(r.total || 0);
        const row = { ...r, sales, refunds: f.total, total: sales - f.total, net: Number(r.net || 0) - f.net, vat: Number(r.vat || 0) - f.vat };
        // keep a stable column order: day, count, sales, refunds, total, net, vat, discount
        const { day, count, discount } = row;
        return kind === 'sales_daily'
          ? { day, count, sales: row.sales, refunds: row.refunds, total: row.total, net: row.net, vat: row.vat, discount }
          : { day, sales: row.sales, refunds: row.refunds, net: row.net, vat: row.vat, total: row.total };
      });
    }
    if (kind === 'payments') {
      const refunds = this.all(`SELECT CASE r.refund_method WHEN 'account' THEN 'credit' ELSE r.refund_method END AS method,
        SUM(r.total) AS total FROM returns r WHERE ${range} GROUP BY method`, from, to, branchId);
      const map = new Map(rows.map((r) => [r.method, { method: r.method, count: r.count, sales: Number(r.total || 0) }]));
      for (const f of refunds) if (!map.has(f.method)) map.set(f.method, { method: f.method, count: 0, sales: 0 });
      const refundBy = new Map(refunds.map((f) => [f.method, f.total]));
      return [...map.values()].map((r) => {
        const refunded = refundBy.get(r.method) || 0;
        return { method: r.method, count: r.count, sales: r.sales, refunds: refunded, total: r.sales - refunded };
      }).sort((a, b) => b.total - a.total);
    }
    if (kind === 'products' || kind === 'categories') {
      const key = kind === 'products' ? 'name_en' : "COALESCE(p.category,'')";
      const refunds = this.all(`SELECT ${key} AS name, SUM(ri.qty) AS qty, SUM(ri.line_total) AS total
        FROM return_items ri JOIN returns r ON r.id=ri.return_id LEFT JOIN products p ON p.id=ri.product_id
        WHERE ${range} GROUP BY name`.replace('name_en', 'ri.name_en'), from, to, branchId);
      const map = new Map(rows.map((r) => [r.name, { name: r.name, sold_qty: Number(r.qty || 0), sales: Number(r.total || 0), net: r.net }]));
      for (const f of refunds) if (!map.has(f.name)) map.set(f.name, { name: f.name, sold_qty: 0, sales: 0, net: 0 });
      const refundBy = new Map(refunds.map((f) => [f.name, f]));
      return [...map.values()].map((r) => {
        const f = refundBy.get(r.name) || { qty: 0, total: 0 };
        const out = { name: r.name, qty: r.sold_qty - f.qty, sales: r.sales, refunds: f.total, total: r.sales - f.total };
        return out;
      }).sort((a, b) => b.total - a.total);
    }
    return rows;
  }

  freshZatca() {
    return { env: 'sandbox', egs: null, keyHex: null, csrPem: null, csrB64: null, step: 'idle', ccsid: null, compliance: null, pcsid: null, samples: null, icv: 0, pih: PIH_SEED };
  }

  zatcaActive() {
    const z = this.getSetting('zatca');
    return z && z.step === 'active' && z.pcsid && z.keyHex ? z : null;
  }

  zatcaStatus() {
    const z = this.getSetting('zatca') || this.freshZatca();
    const redact = (csid) => csid ? { issued: csid.issued, notAfter: csid.notAfter, requestId: csid.requestId } : null;
    return {
      env: z.env, envLabel: (ENVIRONMENTS[z.env] || ENVIRONMENTS.sandbox).label,
      envOtpHint: (ENVIRONMENTS[z.env] || ENVIRONMENTS.sandbox).otpHint,
      step: z.step, egs: z.egs, csrPem: z.csrPem,
      hasKey: !!z.keyHex,
      ccsid: redact(z.ccsid), pcsid: redact(z.pcsid),
      compliance: z.compliance,
      icv: z.icv || 0,
      pending: this.one("SELECT COUNT(*) AS n FROM sales WHERE zatca_status='pending'")?.n || 0,
    };
  }

  async retryZatcaQueue() {
    const zatca = this.zatcaActive();
    if (!zatca) throw { status: 400, code: 'not_active', message: 'ZATCA is not active yet.' };
    const env = ENVIRONMENTS[zatca.env] || ENVIRONMENTS.sandbox;
    const pending = this.all("SELECT id, uuid, zatca_hash, zatca_xml FROM sales WHERE zatca_status='pending' ORDER BY id LIMIT 20");
    let reported = 0;
    const failures = [];
    for (const sale of pending) {
      const res = await reportInvoice(env.base, {
        csid: zatca.pcsid.token, secret: zatca.pcsid.secret,
        invoiceHashB64: sale.zatca_hash, invoiceB64: b64Utf8(sale.zatca_xml), uuid: sale.uuid,
      });
      const msgs = flattenValidation(res.data);
      const reportedOk = res.ok && /REPORTED|PENDING|ACCEPTED/i.test(res.data?.statusInfo?.status || 'REPORTED');
      if (reportedOk) {
        this.sql.exec("UPDATE sales SET zatca_status='reported', zatca_reported_at=?, zatca_report=? WHERE id=?", Date.now(), JSON.stringify(res.data).slice(0, 4000), sale.id);
        reported++;
      } else {
        failures.push({ id: sale.id, error: res.network ? res.message : `HTTP ${res.status}: ${(msgs.join(' | ') || res.text || '').slice(0, 300)}` });
      }
    }
    return { reported, remaining: this.one("SELECT COUNT(*) AS n FROM sales WHERE zatca_status='pending'")?.n || 0, failures };
  }

  async checkout(request, user) {
    const body = await this.readBody(request);
    const seller = { ...DEFAULT_SETTINGS.seller, ...this.getSetting('seller') };
    if (!seller.vat) throw { status: 400, code: 'vat_missing', message: 'Add the VAT registration number in Settings first.' };
    if (!Array.isArray(body.items) || !body.items.length) throw { status: 400, code: 'invalid', message: 'Cart is empty.' };
    const store = { ...DEFAULT_SETTINGS.store, ...this.getSetting('store') };
    const vatEnabled = store.vat_enabled !== false;
    const clientRef = typeof body.client_ref === 'string' ? body.client_ref.slice(0, 64) : '';
    const duplicateSale = (dup) => json({ sale: dup, items: this.all('SELECT * FROM sale_items WHERE sale_id=?', dup.id),
      payments: this.all('SELECT * FROM payments WHERE sale_id=?', dup.id), change: dup.change_due || 0, customer: null, duplicate: true });
    if (clientRef) {
      // A sale queued while offline may be retried; the same reference never creates a second invoice.
      const dup = this.one("SELECT * FROM sales WHERE client_ref=? AND client_ref<>''", clientRef);
      if (dup) return duplicateSale(dup);
    }
    const branch = this.branchFor(user, body.branch_id);
    const items = [];
    const priceOverrides = [];
    for (const line of body.items) {
      const product = this.one('SELECT * FROM products WHERE id=? AND active=1 AND stop_sale=0', Number(line.id));
      if (!product) throw { status: 400, code: 'invalid', message: 'A product in the cart is unavailable.' };
      const rawQty = Number(line.qty);
      if (!Number.isFinite(rawQty) || rawQty <= 0 || rawQty > 999 || Math.abs(rawQty * 1000 - Math.round(rawQty * 1000)) > 1e-6)
        throw { status: 400, code: 'invalid', message: 'Quantity is out of range.' };
      const qty = Math.round(rawQty * 1000) / 1000;
      const available = this.stockAt(product.id, branch.id);
      if (!store.allow_negative && available < qty)
        throw { status: 400, code: 'out_of_stock', message: `${product.name_en} has only ${available} left.` };
      const wholesale = body.price_type === 'wholesale' && product.wholesale > 0;
      const listPrice = wholesale ? product.wholesale : product.price;
      let basePrice = listPrice;
      if (line.price !== undefined && line.price !== null && line.price !== '') {
        const requested = this.vInt(line.price, 'price', { min: 0, max: 100_000_000 });
        if (requested !== listPrice) {
          if (!user.permissions.includes('sales.discount'))
            throw { status: 403, code: 'permission', message: 'You cannot change selling prices.' };
          basePrice = requested;
          priceOverrides.push({ product_id: product.id, name: product.name_en || product.name_ar, from: listPrice, to: requested });
        }
      }
      const pct = Math.max(0, Math.min(100, Number(line.discount ?? product.discount ?? 0)));
      const price = Math.round(basePrice * (100 - pct) / 100);
      const note = this.vStr(line.note ?? '', 'note', { max: 200 });
      items.push({ product, qty, price, cost: product.cost, tax: vatEnabled ? (Number(product.tax) || 0) : 0, note, lineTotal: Math.round(price * qty) });
    }
    let gross = items.reduce((sum, it) => sum + it.lineTotal, 0);
    let discount = Math.max(0, this.vInt(body.discount ?? 0, 'discount', { max: 100_000_000 }));
    if (body.discount_pct !== undefined) {
      const pct = Math.max(0, Math.min(100, Number(body.discount_pct) || 0));
      discount = Math.round(gross * pct / 100);
    }
    if (gross - discount <= 0 && discount > 0) discount = gross - 1;
    if (discount > 0 && !user.permissions.includes('sales.discount'))
      throw { status: 403, code: 'permission', message: 'You cannot apply discounts.' };
    const appliedDiscount = Math.min(discount, gross);
    let total = Math.max(0, gross - appliedDiscount);
    const cashier = this.vStr(body.cashier ?? user.name ?? '', 'cashier', { max: 60 });
    const customerId = body.customer_id ? Number(body.customer_id) : null;
    const customer = customerId ? this.one('SELECT * FROM customers WHERE id=? AND active=1', customerId) : null;
    if (customerId && !customer) throw { status: 400, code: 'invalid', message: 'Customer not found.' };
    const rawPayments = Array.isArray(body.payments) ? body.payments
      : [{ method: body.payment, amount: body.paid ?? total }];
    const creditSale = body.payment === 'credit' || body.credit === true;
    const payments = [];
    for (const p of rawPayments) {
      const method = ['cash', 'card', 'mada', 'transfer', 'other'].includes(p.method) ? p.method : 'cash';
      const amount = this.vInt(p.amount, 'payment amount', { min: 1, max: 100_000_000 });
      payments.push({ method, amount, ref: String(p.ref || '').slice(0, 60) });
    }
    if (creditSale && !customer) throw { status: 400, code: 'customer_required', message: 'Choose a customer for a credit sale.' };
    const paidTotal = creditSale ? 0 : payments.reduce((sum, p) => sum + p.amount, 0);
    if (!creditSale && paidTotal < total) {
      const payCfg = this.alertSettings();
      if (payCfg.payment_failed) this.raiseAlert({
        type: 'payment_failed', severity: 'warn', title: `Payment short by ${money(total - paidTotal)}`,
        detail: `${user.name || 'owner'} · total ${money(total)} · offered ${money(paidTotal)}`,
        branchId: branch.id, ref: '', dedupe: false,
      });
      throw { status: 400, code: 'underpaid', message: `Payment is short by ${money(total - paidTotal)}.` };
    }
    const change = creditSale ? 0 : Math.max(0, paidTotal - total);
    const paymentLabel = creditSale ? 'credit' : payments.length > 1 ? 'split' : (payments[0]?.method || 'cash');
    const iso = riyadhIso();
    const saleUuid = uuid();
    const itemsOut = items.map(({ product, qty, price, cost, tax, note }) => {
      const lineTotal = Math.round(price * qty);
      const lineVat = tax > 0 ? Math.round((lineTotal * 15) / 115) : 0;
      return {
        product_id: product.id, name_ar: product.name_ar, name_en: product.name_en, qty,
        price, cost, tax, note, line_total: lineTotal, line_vat: lineVat, line_net: lineTotal - lineVat,
      };
    });
    const tenantFeatureList = String(request.headers.get('x-tenant-features') || '').split(',').filter(Boolean);
    const zc = tenantFeatureList.includes('zatca') ? this.zatcaActive() : null;
    let signed = null;
    if (zc) {
      signed = signSale({
        sale: { uuid: saleUuid, number: 'pending', iso, items: itemsOut, discount: appliedDiscount, payment: paymentLabel },
        zatca: zc, seller,
      });
      total = signed.totals.total; const vatSigned = signed.totals.vat;
      void vatSigned;
    }
    const taxableGross = items.reduce((sum, it) => sum + (it.tax > 0 ? it.lineTotal : 0), 0);
    const taxableAfter = gross > 0 ? taxableGross - Math.round((appliedDiscount * taxableGross) / gross) : 0;
    const vat = signed ? signed.totals.vat : Math.max(0, Math.min(total, Math.round((taxableAfter * 15) / 115)));
    const net = total - vat;
    const last = this.one("SELECT * FROM sales WHERE status='completed' ORDER BY id DESC LIMIT 1");
    let hash, qr, prevHash;
    if (signed) { hash = signed.invoiceHashB64; qr = signed.qrB64; prevHash = signed.pihUsed; }
    else {
      const invoice = {
        uuid: saleUuid, number: 'pending', iso, seller: { name: seller.name, vat: seller.vat },
        items: itemsOut, total, vat, net,
      };
      hash = await invoiceHash(last?.hash || '', invoice);
      qr = tlvQr({ name: seller.name, vatNumber: seller.vat, timestamp: iso, total, vat });
      prevHash = last?.hash || '';
    }
    if (!creditSale && paidTotal < total) throw { status: 400, code: 'underpaid', message: 'Payment does not cover the total.' };
    const session = this.openSession(branch.id);
    const lowLevels = new Map(items.map((it) => [it.product.id, Number(it.product.low_stock) || 0]));
    const lowHits = [];
    let saleNumber = '';
    let id;
    try {
      id = this.ctx.storage.transactionSync(() => {
        // Re-check stock inside the transaction. Concurrent checkouts are
        // serialised here, so two registers can never oversell the last unit.
        if (!store.allow_negative) {
          const needBy = new Map();
          for (const item of itemsOut) needBy.set(item.product_id, (needBy.get(item.product_id) || 0) + item.qty);
          for (const [pid, qty] of needBy) {
            const available = this.stockAt(pid, branch.id);
            if (available < qty) {
              const item = itemsOut.find((it) => it.product_id === pid);
              throw { status: 400, code: 'out_of_stock', message: `${item?.name_en || item?.name_ar || 'Product'} has only ${available} left.` };
            }
          }
        }
        const sequence = (this.getSetting('sequence') || 0) + 1;
        this.setSetting('sequence', sequence);
        const number = invoiceNumber(sequence, this.getSetting('prefix') || 'SNS');
        // client_ref is stored in the same INSERT as the sale, so the partial
        // unique index rejects a concurrent duplicate before any stock moves.
        const saleId = this.run(`INSERT INTO sales(number,uuid,ts,iso,hijri,cashier,payment,gross,discount,total,net,vat,prev_hash,hash,qr,status,
          kind,customer_id,branch_id,session_id,employee,paid,change_due,note,client_ref${signed ? ',zatca_icv,zatca_pih,zatca_hash,zatca_xml,zatca_status' : ''})
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'completed','sale',?,?,?,?,?,?,?,?${signed ? ',?,?,?,?,?' : ''})`,
          number, saleUuid, Date.now(), iso, hijriNow(), cashier, paymentLabel, gross, appliedDiscount,
          total, net, vat, prevHash, hash, qr, customerId, branch.id, session?.id ?? null, user.name || 'owner',
          paidTotal, change, String(body.note ?? '').slice(0, 300), clientRef || null,
          ...(signed ? [signed.icv, signed.pihUsed, signed.invoiceHashB64, signed.signedXml, 'pending'] : []));
        saleNumber = number;
        for (const item of itemsOut) {
          this.sql.exec(`INSERT INTO sale_items(sale_id,product_id,name_ar,name_en,qty,price,line_total,line_vat,line_net,cost,note)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)`, saleId, item.product_id, item.name_ar, item.name_en, item.qty,
            item.price, item.line_total, item.line_vat, item.line_net, item.cost, item.note || '');
          const after = this.adjustStock(item.product_id, branch.id, -item.qty, { kind: 'sale', ref: number, employee: user.name });
          if (lowLevels.has(item.product_id) && after <= lowLevels.get(item.product_id)) lowHits.push({ product_id: item.product_id, after });
        }
        if (priceOverrides.length)
          this.audit(user, 'sale.price_override', 'sale', saleId, { number, changes: priceOverrides }, branch.id);
        if (!creditSale) {
          for (const p of payments) this.sql.exec('INSERT INTO payments(sale_id,method,amount,ref) VALUES(?,?,?,?)',
            saleId, p.method, p.amount, p.ref);
        }
        if (customer && creditSale) this.sql.exec('UPDATE customers SET balance=balance+? WHERE id=?', total, customer.id);
        if (signed) {
          const z = this.getSetting('zatca');
          this.setSetting('zatca', { ...z, icv: signed.icv, pih: signed.pihNext });
        }
        return saleId;
      });
    } catch (error) {
      if (error && typeof error.status === 'number') throw error;
      // A concurrent request with the same client_ref may have won the unique
      // index. Return that sale instead of failing or creating a second one.
      if (clientRef) {
        const dup = this.one("SELECT * FROM sales WHERE client_ref=? AND client_ref<>''", clientRef);
        if (dup) return duplicateSale(dup);
      }
      throw error;
    }
    const saleCfg = this.alertSettings();
    try {
      if (saleCfg.unusual_discount && appliedDiscount > 0 && gross > 0) {
        const pct = Math.round((appliedDiscount / gross) * 100);
        if (pct >= Number(saleCfg.discount_pct ?? 15)) this.raiseAlert({
          type: 'unusual_discount', severity: pct >= 30 ? 'critical' : 'warn',
          title: `Discount ${pct}% on ${saleNumber}`, detail: `${user.name || 'owner'} · ${money(appliedDiscount)} off ${money(gross)}`,
          branchId: branch.id, ref: `sale-${id}`, dedupe: false,
        });
      }
      if (saleCfg.low_stock) for (const hit of lowHits) {
        const prod = this.one('SELECT name_ar,name_en,low_stock FROM products WHERE id=?', hit.product_id);
        if (prod) this.raiseAlert({
          type: 'low_stock', severity: hit.after <= 0 ? 'critical' : 'warn',
          title: `${prod.name_en || prod.name_ar} stock is ${hit.after}`,
          detail: `Alert level ${prod.low_stock} · sale ${saleNumber}`,
          branchId: branch.id, ref: `product-${hit.product_id}`,
        });
      }
    } catch { /* alerts must never block a sale */ }
    let zatcaStatus = signed ? 'pending' : null;
    if (signed) {
      const env = ENVIRONMENTS[zc.env] || ENVIRONMENTS.sandbox;
      try {
        const res = await reportInvoice(env.base, {
          csid: zc.pcsid.token, secret: zc.pcsid.secret,
          invoiceHashB64: signed.invoiceHashB64, invoiceB64: b64Utf8(signed.signedXml), uuid: saleUuid,
        });
        const msgs = flattenValidation(res.data);
        const reportedOk = res.ok && /REPORTED|PENDING|ACCEPTED/i.test(res.data?.statusInfo?.status || 'REPORTED');
        if (reportedOk) {
          this.sql.exec("UPDATE sales SET zatca_status='reported', zatca_reported_at=?, zatca_report=? WHERE id=?",
            Date.now(), JSON.stringify(res.data).slice(0, 4000), id);
          zatcaStatus = 'reported';
        } else {
          this.sql.exec('UPDATE sales SET zatca_report=? WHERE id=?',
            JSON.stringify({ status: res.status, messages: msgs.slice(0, 10), text: (res.text || '').slice(0, 500) }), id);
        }
      } catch (e) {
        // offline: stays pending, retried from Settings > ZATCA
      }
    }
    const sale = this.one('SELECT * FROM sales WHERE id=?', id);
    if (zatcaStatus) sale.zatca_status = zatcaStatus;
    this.audit(user, 'sale.create', 'sale', id, { total, payment: paymentLabel }, branch.id);
    return json({ sale, items: itemsOut, payments: creditSale ? [] : payments, change, customer });
  }
}

function hijriNow() {
  try {
    return new Intl.DateTimeFormat('ar-SA-u-ca-islamic', { dateStyle: 'medium' }).format(new Date());
  } catch { return ''; }
}

// Platform directory and owner console. It never stores tenant sales data;
// each store stays in its own Durable Object.
const PLATFORM_SCHEMA = `
CREATE TABLE IF NOT EXISTS platform_settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS tenants(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  owner TEXT NOT NULL DEFAULT '',
  do_name TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1,
  features TEXT,
  category TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_sessions(token_hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS admin_rate(key TEXT PRIMARY KEY, n INTEGER NOT NULL, reset INTEGER NOT NULL);
`;

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;
const PASSWORD_ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';

function newPassword(length = 12) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return [...bytes].map((b) => PASSWORD_ALPHABET[b % PASSWORD_ALPHABET.length]).join('');
}

function subscriptionEnd(value) {
  const match = /^\d{4}-\d{2}-\d{2}$/.exec(String(value || ''));
  if (!match) return null;
  const ts = Date.parse(`${value}T23:59:59+03:00`);
  return Number.isFinite(ts) ? ts : null;
}

function subscriptionExpired(tenant) {
  return !!(tenant && tenant.subscription_ends_at && tenant.subscription_ends_at < Date.now());
}

// Large formats use the Windows desktop app. Small formats can stay on the web.
const DESKTOP_CATEGORIES = ['grocery', 'supermarket', 'pharmacy', 'wholesale'];
function needsDesktopApp(category, productCount) {
  return DESKTOP_CATEGORIES.includes(String(category || '').toLowerCase()) || Number(productCount) >= 8000;
}

function subscriptionNumber(id) {
  return `SUB-${String(id).padStart(6, '0')}`;
}

function tenantSummary(tenant) {
  const features = Array.isArray(tenant.features)
    ? tenant.features
    : (tenantFeatures(tenant.features) ?? DEFAULT_FEATURE_KEYS.slice());
  const ends = tenant.subscription_ends_at || null;
  const daysLeft = ends ? Math.ceil((ends - Date.now()) / 86_400_000) : null;
  return {
    ...tenant,
    sub_number: tenant.sub_number || (tenant.id ? subscriptionNumber(tenant.id) : ''),
    category: tenant.category || '',
    features,
    expired: subscriptionExpired(tenant),
    days_left: daysLeft,
  };
}

// Bump this when the Platform schema or one-time data fix changes. Migrations
// must run once per database, not on every Durable Object cold start.
const PLATFORM_SCHEMA_VERSION = 3;

export class Platform extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.ctx = ctx;
    this.env = env;
    this.tenantMem = new Map();
    this.metrics = new Map();
    this._metric = null;
    this.adminRequestsCache = null;
    ctx.blockConcurrencyWhile(() => {
      // The old constructor ran CREATE / ALTER / PRAGMA / UPDATE tenants /
      // INSERT OR IGNORE on every wake. UPDATE and INSERT scan and write rows,
      // so every cold start was billed as reads even when nothing changed.
      let version = 0;
      try {
        version = Number(this.sql.exec("SELECT value FROM platform_settings WHERE key='schema_version'").toArray()[0]?.value) || 0;
      } catch { /* brand-new database: table does not exist yet */ }
      if (version >= PLATFORM_SCHEMA_VERSION) return;
      this.sql.exec(PLATFORM_SCHEMA);
      const cols = this.sql.exec('PRAGMA table_info(tenants)').toArray().map((c) => c.name);
      if (!cols.includes('features')) this.sql.exec('ALTER TABLE tenants ADD COLUMN features TEXT');
      if (!cols.includes('email')) this.sql.exec("ALTER TABLE tenants ADD COLUMN email TEXT NOT NULL DEFAULT ''");
      if (!cols.includes('plan')) this.sql.exec("ALTER TABLE tenants ADD COLUMN plan TEXT NOT NULL DEFAULT ''");
      if (!cols.includes('subscription_ends_at')) this.sql.exec('ALTER TABLE tenants ADD COLUMN subscription_ends_at INTEGER');
      if (!cols.includes('sub_number')) this.sql.exec("ALTER TABLE tenants ADD COLUMN sub_number TEXT NOT NULL DEFAULT ''");
      if (!cols.includes('phone')) this.sql.exec("ALTER TABLE tenants ADD COLUMN phone TEXT NOT NULL DEFAULT ''");
      if (!cols.includes('amount')) this.sql.exec('ALTER TABLE tenants ADD COLUMN amount INTEGER NOT NULL DEFAULT 0');
      this.sql.exec('CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires ON admin_sessions(expires_at)');
      this.sql.exec('CREATE INDEX IF NOT EXISTS idx_tenants_active ON tenants(active)');
      if (!cols.includes('category')) this.sql.exec("ALTER TABLE tenants ADD COLUMN category TEXT NOT NULL DEFAULT ''");
      this.sql.exec("UPDATE tenants SET sub_number = 'SUB-' || printf('%06d', id) WHERE sub_number IS NULL OR sub_number = ''");
      this.sql.exec(
        `INSERT OR IGNORE INTO tenants(slug,name,owner,do_name,active,created_at)
         VALUES('sns','SnS POS','OBiz','pos-primary',1,?)`, Date.now());
      this.sql.exec("INSERT INTO platform_settings(key,value) VALUES('schema_version',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", String(PLATFORM_SCHEMA_VERSION));
    });
  }
  one(query, ...params) {
    const rows = this.sql.exec(query, ...params).toArray();
    this._noteRead(rows.length, query);
    return rows[0];
  }
  all(query, ...params) {
    const rows = this.sql.exec(query, ...params).toArray();
    this._noteRead(rows.length, query);
    return rows;
  }
  run(query, ...params) {
    this.sql.exec(query, ...params).toArray();
    if (this._metric) this._metric.queries += 1;
    return this.one('SELECT last_insert_rowid() AS id').id;
  }
  _noteRead(rows, query) {
    const m = this._metric;
    if (!m) return;
    m.queries += 1;
    m.rows += rows;
    if (rows > m.worst_rows) { m.worst_rows = rows; m.worst_query = this._fingerprint(query); }
  }
  _fingerprint(query) {
    return String(query || '').replace(/\s+/g, ' ').replace(/'[^']*'/g, '?').replace(/\b\d+\b/g, '?').slice(0, 180);
  }
  // Any write to a tenant row must drop both the in-object copy and the
  // Worker-side copy so a suspended store or changed plan applies quickly.
  invalidateTenants() {
    this.tenantMem.clear();
    this.adminRequestsCache = null;
  }
  getSetting(key) {
    const row = this.one('SELECT value FROM platform_settings WHERE key=?', key);
    try { return row ? JSON.parse(row.value) : null; } catch { return null; }
  }
  setSetting(key, value) {
    this.sql.exec('INSERT INTO platform_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value));
  }
  async hashPassword(password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, key, 256);
    return `pbkdf2$${btoa(String.fromCharCode(...salt))}$${btoa(String.fromCharCode(...new Uint8Array(bits)))}`;
  }
  async verifyPassword(password, stored) {
    const [kind, salt, hash] = String(stored).split('$');
    if (kind !== 'pbkdf2') return false;
    const saltBytes = Uint8Array.from(atob(salt), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: saltBytes, iterations: 100000, hash: 'SHA-256' }, key, 256);
    return same(btoa(String.fromCharCode(...new Uint8Array(bits))), hash);
  }
  rateLimit(key, max, windowMs) {
    const now = Date.now();
    const row = this.one('SELECT n, reset FROM admin_rate WHERE key=?', key);
    if (row && row.reset > now) {
      if (row.n >= max) return false;
      this.sql.exec('UPDATE admin_rate SET n=n+1 WHERE key=?', key);
    } else {
      this.sql.exec('INSERT INTO admin_rate(key,n,reset) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET n=1,reset=excluded.reset', key, now + windowMs);
    }
    return true;
  }
  vInt(value, field, { min = 0, max = 10_000_000 } = {}) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) throw { status: 400, code: 'invalid', message: `${field} is out of range.` };
    return n;
  }
  sameOrigin(request) {
    const origin = request.headers.get('origin');
    if (!origin) return true;
    try { return new URL(origin).host === new URL(request.url).host; } catch { return false; }
  }
  async sessionUser(request) {
    const cookie = request.headers.get('cookie') || '';
    const token = /sns_admin=([a-f0-9]{64})/.exec(cookie)?.[1];
    if (!token) return null;
    const tokenHash = await sha(token);
    const row = this.one('SELECT csrf FROM admin_sessions WHERE token_hash=? AND expires_at>?', tokenHash, Date.now());
    return row ? { csrf: row.csrf, tokenHash } : null;
  }
  async requireAdmin(request) {
    const user = await this.sessionUser(request);
    if (!user) throw { status: 401, code: 'unauthorized', message: 'Sign in first.' };
    if (!this.sameOrigin(request)) throw { status: 403, code: 'forbidden', message: 'Bad origin.' };
    const csrf = request.headers.get('x-csrf-token') || '';
    if (request.method !== 'GET' && !(await same(csrf, user.csrf)))
      throw { status: 403, code: 'csrf', message: 'Session check failed. Reload.' };
    return user;
  }
  async resolveTenant(slug) {
    return (await this.resolveTenantDiag(slug)).tenant;
  }
  // Same lookup, with estimated read counts. The in-object cache keeps repeat
  // calls at zero rows while the object is warm; the Worker keeps its own
  // 30-second copy so most requests do not call this object at all.
  async resolveTenantDiag(slug) {
    const key = String(slug || '');
    const now = Date.now();
    const hit = this.tenantMem.get(key);
    if (hit && hit.exp > now) return { tenant: hit.tenant, rows: 0, queries: 0, cache_hit: true };
    const metric = { queries: 0, rows: 0, worst_rows: 0, worst_query: '', at: now };
    const prev = this._metric;
    this._metric = metric;
    let row = null;
    try {
      row = this.one('SELECT slug,name,owner,email,plan,subscription_ends_at,do_name,active,features,sub_number,category FROM tenants WHERE slug=?', key) || null;
    } finally { this._metric = prev; }
    if (this.tenantMem.size > 500) this.tenantMem.clear();
    this.tenantMem.set(key, { tenant: row, exp: now + (row ? 15_000 : 3_000) });
    if (diagEnabled(this.env)) {
      console.log(JSON.stringify({ diag: 'rows', scope: 'platform.rpc', route: 'resolveTenant', slug: key, rows: metric.rows, queries: metric.queries, ms: Date.now() - now }));
    }
    return { tenant: row, rows: metric.rows, queries: metric.queries, cache_hit: false };
  }
  // One-time fresh start for the default store: keeps the store link, but
  // deletes every product, sale, setting, backup, device and cloud summary.
  async resetDefaultAccount() {
    const marker = 'default_reset_v3';
    if (this.getSetting(marker)) return { ok: true, skipped: true };
    const slug = DEFAULT_TENANT;
    const tenant = this.one('SELECT id,do_name FROM tenants WHERE slug=?', slug);
    if (tenant) {
      const stub = this.env.POS.get(this.env.POS.idFromName(tenant.do_name));
      await stub.adminDeleteAccount(true);
      this.sql.exec("UPDATE tenants SET name='SnS POS', owner='', email='', phone='', plan='Standard', amount=0, subscription_ends_at=NULL, active=1, features=NULL, category='' WHERE id=?", tenant.id);
    }
    const db = this.env?.CATALOG;
    if (db) {
      try {
        await db.batch([
          db.prepare('DELETE FROM catalog_products WHERE tenant_slug=?').bind(slug),
          db.prepare('DELETE FROM catalog_backups WHERE tenant_slug=?').bind(slug),
          db.prepare('DELETE FROM catalog_state WHERE tenant_slug=?').bind(slug),
          db.prepare('DELETE FROM devices WHERE tenant_slug=?').bind(slug),
        ]);
      } catch (e) { console.error('Default reset catalogue cleanup failed', e?.message || e); }
    }
    this.invalidateTenants();
    this.setSetting(marker, Date.now());
    return { ok: true, reset: slug };
  }
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const op = `${request.method} ${path.replace(/\/\d+/g, '/:id')}`;
    const started = Date.now();
    const metric = { queries: 0, rows: 0, worst_rows: 0, worst_query: '', at: started };
    this._metric = metric;
    let status = 200;
    try {
      const response = await this.route(request, url, path);
      status = response.status;
      return response;
    } catch (error) {
      if (error && typeof error.status === 'number') { status = error.status; return bad(error.status, error.code, error.message); }
      status = 500;
      console.error('Platform request failed', request.method, path, error);
      return bad(500, 'server_error', 'Something went wrong. Try again.');
    } finally {
      this._metric = null;
      const m = this.metrics.get(op) || { op, requests: 0, queries: 0, rows: 0, max_rows: 0, worst_rows: 0, worst_query: '', last_at: 0 };
      m.requests += 1;
      m.queries += metric.queries;
      m.rows += metric.rows;
      m.max_rows = Math.max(m.max_rows, metric.rows);
      if (metric.worst_rows > (m.worst_rows || 0)) { m.worst_rows = metric.worst_rows; m.worst_query = metric.worst_query; }
      m.last_at = started;
      this.metrics.set(op, m);
      if (this.metrics.size > 80) { const oldest = [...this.metrics.values()].sort((a, b) => a.last_at - b.last_at)[0]; if (oldest) this.metrics.delete(oldest.op); }
      if (diagEnabled(this.env)) {
        console.log(JSON.stringify({ diag: 'rows', scope: 'platform.fetch', route: op, rows: metric.rows, queries: metric.queries, worst_rows: metric.worst_rows, ms: Date.now() - started, status }));
      }
    }
  }
  async readBody(request) {
    try { return await request.json(); } catch { throw { status: 400, code: 'invalid', message: 'Send JSON.' }; }
  }
  vStr(value, field, { max = 200, req = false } = {}) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text && req) throw { status: 400, code: 'invalid', message: `${field} is required.` };
    if (text.length > max) throw { status: 400, code: 'invalid', message: `${field} is too long.` };
    return text;
  }
  async route(request, url, path) {
    const method = request.method;
    if (method === 'GET' && path === '/api/admin/state') {
      const account = this.getSetting('account');
      const user = await this.sessionUser(request);
      return json({
        needsSetup: !account,
        authed: !!user,
        username: user ? String(account?.username || '') : '',
        featureDefs: FEATURE_DEFS,
      });
    }

    if (method === 'POST' && path === '/api/admin/setup') {
      if (this.getSetting('account')) throw { status: 409, code: 'already_setup', message: 'Admin exists. Sign in.' };
      if (!this.rateLimit(`setup:${request.headers.get('cf-connecting-ip') || 'local'}`, 5, 15 * 60000))
        throw { status: 429, code: 'slow_down', message: 'Too many tries. Wait a bit.' };
      const body = await this.readBody(request);
      const username = this.vStr(body.username, 'Username', { max: 40, req: true });
      if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username))
        throw { status: 400, code: 'invalid_username', message: 'Use 3-40 letters, numbers, dots, dashes or underscores.' };
      const password = this.vStr(body.password, 'password', { max: 200, req: true });
      if (password.length < 8) throw { status: 400, code: 'weak_password', message: 'Use at least 8 characters.' };
      this.setSetting('account', { username, pass: await this.hashPassword(password) });
      return json({ ok: true });
    }
    if (method === 'POST' && path === '/api/admin/login') {
      if (!this.rateLimit(`login:${request.headers.get('cf-connecting-ip') || 'local'}`, 10, 15 * 60000))
        throw { status: 429, code: 'slow_down', message: 'Too many tries. Wait a bit.' };
      const body = await this.readBody(request);
      const account = this.getSetting('account');
      const username = this.vStr(body.username ?? '', 'Username', { max: 40 });
      const usernameOk = !account?.username || username.toLowerCase() === String(account.username).toLowerCase();
      if (!account || !usernameOk || !(await this.verifyPassword(String(body.password ?? ''), account.pass)))
        throw { status: 401, code: 'bad_credentials', message: 'Username or password is not correct.' };
      const token = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
      const csrf = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
      this.sql.exec('INSERT INTO admin_sessions(token_hash,csrf,expires_at) VALUES(?,?,?)', await sha(token), csrf, Date.now() + 12 * 3600_000);
      this.sql.exec('DELETE FROM admin_sessions WHERE expires_at<?', Date.now());
      const secure = url.protocol === 'https:' ? ' Secure;' : '';
      return json({ ok: true, csrf }, 200, { 'set-cookie': `sns_admin=${token}; Path=/; HttpOnly;${secure} SameSite=Lax; Max-Age=43200` });
    }
    if (method === 'POST' && path === '/api/admin/logout') {
      const cookie = request.headers.get('cookie') || '';
      const token = /sns_admin=([a-f0-9]{64})/.exec(cookie)?.[1];
      if (token) this.sql.exec('DELETE FROM admin_sessions WHERE token_hash=?', await sha(token));
      return json({ ok: true }, 200, { 'set-cookie': 'sns_admin=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' });
    }

    const session = await this.requireAdmin(request);

    // Admin-only read diagnostics: estimated rows per route since the last
    // cold start. Temporary; remove once the quota problem is confirmed fixed.
    if (method === 'GET' && path === '/api/admin/diagnostics') {
      const operations = [...this.metrics.values()]
        .sort((a, b) => b.rows - a.rows)
        .slice(0, 25)
        .map((m) => ({
          operation: m.op, requests: m.requests, queries: m.queries,
          estimated_rows: m.rows, average_rows: m.requests ? Math.round(m.rows / m.requests) : 0,
          max_rows: m.max_rows, largest_query: m.worst_query || '', last_at: m.last_at,
        }));
      return json({
        note: 'Estimated rows returned by Platform SQL helper calls since the last object restart. No store or payment data is included.',
        estimated_rows_total: operations.reduce((sum, o) => sum + o.estimated_rows, 0),
        tenant_cache_entries: this.tenantMem.size,
        operations,
      });
    }

    if (method === 'POST' && path === '/api/admin/account') {
      const body = await this.readBody(request);
      const current = this.getSetting('account');
      if (!current) throw { status: 404, code: 'not_found', message: 'Admin account not found.' };
      const username = body.username === undefined
        ? String(current.username || '')
        : this.vStr(body.username, 'Username', { max: 40, req: true });
      if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username))
        throw { status: 400, code: 'invalid_username', message: 'Use 3-40 letters, numbers, dots, dashes or underscores.' };
      let pass = current.pass;
      if (body.password !== undefined && String(body.password) !== '') {
        const password = this.vStr(body.password, 'Password', { max: 200, req: true });
        if (password.length < 8) throw { status: 400, code: 'weak_password', message: 'Use at least 8 characters.' };
        pass = await this.hashPassword(password);
        this.sql.exec('DELETE FROM admin_sessions WHERE token_hash<>?', session.tokenHash);
      }
      this.setSetting('account', { ...current, username, pass });
      return json({ ok: true, username });
    }

    if (method === 'GET' && path === '/api/admin/tenants') {
      const tenants = this.all('SELECT id,slug,name,owner,email,phone,plan,amount,subscription_ends_at,active,features,sub_number,created_at,category FROM tenants ORDER BY id')
        .map(tenantSummary);
      return json({ tenants, featureDefs: FEATURE_DEFS });
    }
    if (method === 'POST' && path === '/api/admin/tenants') {
      const body = await this.readBody(request);
      const name = this.vStr(body.name, 'Store name', { max: 120, req: true });
      const slug = this.vStr(body.slug, 'Store link', { max: 41, req: true }).toLowerCase();
      if (!SLUG_RE.test(slug)) throw { status: 400, code: 'invalid_slug', message: 'Use 2-41 lowercase letters, numbers or dashes.' };
      if (this.one('SELECT id FROM tenants WHERE slug=?', slug)) throw { status: 409, code: 'slug_taken', message: 'That store link is already used.' };
      const owner = this.vStr(body.owner ?? '', 'Owner', { max: 120 });
      const email = this.vStr(body.email ?? '', 'Owner email', { max: 120, req: true }).toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
        throw { status: 400, code: 'invalid_email', message: 'Enter a valid owner email.' };
      const plan = this.vStr(body.plan ?? 'Standard', 'Plan', { max: 60, req: true });
      const category = this.vStr(body.category ?? '', 'Business type', { max: 40 });
      const phone = this.vStr(body.phone ?? '', 'Phone', { max: 30 });
      const amount = body.amount === undefined || body.amount === '' ? 0
        : this.vInt(body.amount, 'Subscription amount', { max: 100_000_000 });
      const endsAt = subscriptionEnd(body.subscription_ends_at);
      if (!endsAt) throw { status: 400, code: 'invalid_subscription', message: 'Choose a valid subscription end date.' };
      const features = cleanFeatureList(body.features);
      const password = body.password ? this.vStr(body.password, 'Password', { max: 200 }) : '';
      if (password && password.length < 8) throw { status: 400, code: 'weak_password', message: 'Use at least 8 characters.' };
      const doName = `tenant-${crypto.randomUUID()}`;
      const stub = this.env.POS.get(this.env.POS.idFromName(doName));
      await stub.adminInit({ ...(password ? { password } : {}), name, email, category });
      const id = this.run('INSERT INTO tenants(slug,name,owner,email,phone,plan,amount,subscription_ends_at,do_name,active,features,sub_number,created_at,category) VALUES(?,?,?,?,?,?,?,?,?,1,?,?,?,?)',
        slug, name, owner, email, phone, plan, amount, endsAt, doName, JSON.stringify(features), subscriptionNumber(0), Date.now(), category);
      this.sql.exec('UPDATE tenants SET sub_number=? WHERE id=?', subscriptionNumber(id), id);
      this.invalidateTenants();
      const tenant = this.one('SELECT id,slug,name,owner,email,phone,plan,amount,subscription_ends_at,active,features,sub_number,created_at,category FROM tenants WHERE id=?', id);
      return json({ tenant: tenantSummary({ ...tenant, features }), password: password || null, invited: !password }, 201);
    }

    if (method === 'GET' && path === '/api/admin/requests') {
      // Fan-out to every store is the most expensive admin call. The console
      // loads it after every action, so keep the answer for 20 seconds.
      const now = Date.now();
      if (!this.adminRequestsCache || this.adminRequestsCache.exp <= now) {
        const out = [];
        for (const tenant of this.all('SELECT id,name,slug,do_name FROM tenants ORDER BY id')) {
          const stub = this.env.POS.get(this.env.POS.idFromName(tenant.do_name));
          try {
            for (const r of await stub.adminRequests()) out.push({ ...r, tenant_id: tenant.id, tenant_name: tenant.name, tenant_slug: tenant.slug });
          } catch { /* a store that cannot answer is skipped */ }
        }
        this.adminRequestsCache = { exp: now + 20_000, val: out.sort((a, b) => b.ts - a.ts) };
      }
      return json({ requests: this.adminRequestsCache.val });
    }
    const decideMatch = /^\/api\/admin\/tenants\/(\d+)\/requests\/(\d+)\/(approve|reject)$/.exec(path);
    if (method === 'POST' && decideMatch) {
      const tenant = this.one('SELECT id,do_name FROM tenants WHERE id=?', Number(decideMatch[1]));
      if (!tenant) throw { status: 404, code: 'not_found', message: 'Store not found.' };
      const stub = this.env.POS.get(this.env.POS.idFromName(tenant.do_name));
      const result = await stub.adminDecide(Number(decideMatch[2]), decideMatch[3] === 'approve');
      this.adminRequestsCache = null;
      return json(result);
    }
    if (method === 'GET' && path === '/api/admin/backup-all') {
      const stores = [];
      for (const tenant of this.all('SELECT slug,name,email,do_name FROM tenants ORDER BY id')) {
        const stub = this.env.POS.get(this.env.POS.idFromName(tenant.do_name));
        try { stores.push({ slug: tenant.slug, name: tenant.name, email: tenant.email, backup: await stub.adminBackup() }); }
        catch { stores.push({ slug: tenant.slug, name: tenant.name, email: tenant.email, error: 'backup failed' }); }
      }
      const stamp = new Date().toISOString().slice(0, 10);
      return json({ version: 1, exported_at: new Date().toISOString(), stores },
        200, { 'content-disposition': `attachment; filename="all-stores-backup-${stamp}.json"` });
    }

    const deleteTenantMatch = /^\/api\/admin\/tenants\/(\d+)$/.exec(path);
    if (deleteTenantMatch && method === 'DELETE') {
      const tenant = this.one('SELECT * FROM tenants WHERE id=?', Number(deleteTenantMatch[1]));
      if (!tenant) throw { status: 404, code: 'not_found', message: 'Store not found.' };
      const stub = this.env.POS.get(this.env.POS.idFromName(tenant.do_name));
      await stub.adminDeleteAccount();
      this.sql.exec('DELETE FROM tenants WHERE id=?', tenant.id);
      // Remove the cloud catalogue copy, its backups and the device list too.
      const db = this.env?.CATALOG;
      if (db) {
        try {
          await db.batch([
            db.prepare('DELETE FROM catalog_products WHERE tenant_slug=?').bind(tenant.slug),
            db.prepare('DELETE FROM catalog_backups WHERE tenant_slug=?').bind(tenant.slug),
            db.prepare('DELETE FROM catalog_state WHERE tenant_slug=?').bind(tenant.slug),
            db.prepare('DELETE FROM devices WHERE tenant_slug=?').bind(tenant.slug),
          ]);
        } catch (e) { console.error('Admin delete catalogue cleanup failed', e?.message || e); }
      }
      this.invalidateTenants();
      return json({ ok: true, deleted: tenant.slug });
    }
    const clearProductsMatch = /^\/api\/admin\/tenants\/(\d+)\/clear-products$/.exec(path);
    if (clearProductsMatch && method === 'POST') {
      const tenant = this.one('SELECT * FROM tenants WHERE id=?', Number(clearProductsMatch[1]));
      if (!tenant) throw { status: 404, code: 'not_found', message: 'Store not found.' };
      const stub = this.env.POS.get(this.env.POS.idFromName(tenant.do_name));
      const result = await stub.adminClearProducts();
      return json({ ok: true, ...result });
    }
    const tenantAction = /^\/api\/admin\/tenants\/(\d+)\/(password|active|backup|features|subscription)$/.exec(path);
    if (tenantAction) {
      const tenant = this.one('SELECT id,slug,owner,email,phone,plan,amount,subscription_ends_at,do_name,active,features,sub_number,created_at,category FROM tenants WHERE id=?', Number(tenantAction[1]));
      if (!tenant) throw { status: 404, code: 'not_found', message: 'Store not found.' };
      const stub = this.env.POS.get(this.env.POS.idFromName(tenant.do_name));
      if (tenantAction[2] === 'password' && method === 'POST') {
        const body = await this.readBody(request);
        const password = body.password ? this.vStr(body.password, 'Password', { max: 200 }) : newPassword();
        if (password.length < 8) throw { status: 400, code: 'weak_password', message: 'Use at least 8 characters.' };
        await stub.adminSetPassword(password);
        return json({ ok: true, password });
      }
      if (tenantAction[2] === 'subscription' && method === 'POST') {
        const body = await this.readBody(request);
        const plan = this.vStr(body.plan ?? tenant.plan ?? 'Standard', 'Plan', { max: 60, req: true });
        const endsAt = subscriptionEnd(body.subscription_ends_at);
        if (!endsAt) throw { status: 400, code: 'invalid_subscription', message: 'Choose a valid subscription end date.' };
        const phone = body.phone === undefined ? (tenant.phone || '') : this.vStr(body.phone, 'Phone', { max: 30 });
        const amount = body.amount === undefined || body.amount === ''
          ? (tenant.amount || 0)
          : this.vInt(body.amount, 'Subscription amount', { max: 100_000_000 });
        this.sql.exec('UPDATE tenants SET plan=?, subscription_ends_at=?, phone=?, amount=? WHERE id=?',
          plan, endsAt, phone, amount, tenant.id);
        this.invalidateTenants();
        const updated = this.one('SELECT id,slug,name,owner,email,phone,plan,amount,subscription_ends_at,active,features,sub_number,created_at,category FROM tenants WHERE id=?', tenant.id);
        return json({ tenant: tenantSummary(updated) });
      }
      if (tenantAction[2] === 'active' && method === 'POST') {
        const body = await this.readBody(request);
        const active = body.active ? 1 : 0;
        this.sql.exec('UPDATE tenants SET active=? WHERE id=?', active, tenant.id);
        this.invalidateTenants();
        const updated = this.one('SELECT id,slug,name,owner,email,phone,plan,amount,subscription_ends_at,active,features,sub_number,created_at,category FROM tenants WHERE id=?', tenant.id);
        return json({ tenant: tenantSummary(updated) });
      }
      if (tenantAction[2] === 'features' && method === 'POST') {
        const body = await this.readBody(request);
        if (!Array.isArray(body.features)) throw { status: 400, code: 'invalid', message: 'Send a feature list.' };
        const features = cleanFeatureList(body.features);
        this.sql.exec('UPDATE tenants SET features=? WHERE id=?', JSON.stringify(features), tenant.id);
        this.invalidateTenants();
        const updated = this.one('SELECT id,slug,name,owner,email,phone,plan,amount,subscription_ends_at,active,features,sub_number,created_at,category FROM tenants WHERE id=?', tenant.id);
        return json({ tenant: tenantSummary({ ...updated, features }) });
      }
      if (tenantAction[2] === 'backup' && method === 'GET') {
        const backup = await stub.adminBackup();
        const stamp = new Date().toISOString().slice(0, 10);
        return json(backup, 200, { 'content-disposition': `attachment; filename="${tenant.slug}-backup-${stamp}.json"` });
      }
    }
    return bad(404, 'not_found', 'Unknown admin route.');
  }
}
