// SnS POS worker. A point-of-sale with ZATCA phase 2 simplified tax invoices,
// inventory, sales history, reports and an editable receipt.
// With an onboarded EGS unit (Settings > ZATCA) every checkout produces a
// signed UBL 2.1 document, a 9-tag QR, and is reported to Fatoora.
// Local Windows edition: Durable Object base class is provided by the local server.
class DurableObject {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
}
import { buildInsights, askAssistant, mergeAutomation, buildEmployeeSales } from '../lib/insights.js';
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
  id INTEGER PRIMARY KEY AUTOINCREMENT, name_ar TEXT NOT NULL, name_en TEXT NOT NULL,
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
  status TEXT NOT NULL DEFAULT 'completed', voided_at INTEGER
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
  address TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS stock_levels(
  product_id INTEGER NOT NULL, branch_id INTEGER NOT NULL, qty INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(product_id, branch_id)
);
CREATE TABLE IF NOT EXISTS stock_moves(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, product_id INTEGER NOT NULL,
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
  active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0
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
CREATE TABLE IF NOT EXISTS summary_sends(
  day TEXT NOT NULL, kind TEXT NOT NULL, sent_at INTEGER NOT NULL,
  PRIMARY KEY(day, kind)
);
CREATE TABLE IF NOT EXISTS cloud_summary_devices(
  day TEXT NOT NULL, device_id TEXT NOT NULL, updated_at INTEGER NOT NULL, payload TEXT NOT NULL,
  PRIMARY KEY(day, device_id)
);
CREATE TABLE IF NOT EXISTS summary_device_sends(
  day TEXT NOT NULL, kind TEXT NOT NULL, device_id TEXT NOT NULL, sent_at INTEGER NOT NULL,
  PRIMARY KEY(day, kind, device_id)
);
CREATE INDEX IF NOT EXISTS idx_cloud_summaries_updated ON cloud_summaries(updated_at);
CREATE TABLE IF NOT EXISTS devices(
  id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending', requested_at INTEGER NOT NULL, approved_at INTEGER,
  last_seen INTEGER, note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS cloud_data(
  key TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, payload TEXT NOT NULL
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
    layout: 'classic', logo_pos: 'center', align: 'center', cashier_pos: 'center', spacing: 'normal', show_cashier: true,
    show_customer: false, show_branch: true, show_vat_no: true, show_crn: false, show_address: true,
    show_thank_you: true, thank_you_pos: 'center',
    show_phone: true, show_email: false, show_item_sku: false, show_payment: true, show_barcode: false,
    phone: '', thank_you_ar: '', thank_you_en: '',
    margin_top: 0, margin_right: 0, margin_bottom: 0, margin_left: 0,
  },
  ui: { font_size: 'normal' },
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
// Platform admin switches for what the owner sees on the read-only online
// dashboard for Windows-app stores. Each store keeps its own list.
const ONLINE_OPTION_DEFS = [
  { key: 'totals', label: 'Dashboard totals and 7-day chart' },
  { key: 'sales_table', label: 'Daily sales table and sales page' },
  { key: 'reports', label: 'Reports page' },
  { key: 'employees', label: 'Employees, names and employee sales' },
  { key: 'smart', label: 'Smart Center', defaultOff: true },
  { key: 'offline_cache', label: 'Offline copy on the device and incremental sync', defaultOff: true },
];
const ONLINE_OPTION_KEYS = ONLINE_OPTION_DEFS.map((o) => o.key);
function cleanOnlineOptions(value) {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const out = {};
  // Keep option keys this release does not know yet, so a new release does not
  // delete switches that were saved by an older or newer release.
  for (const key of Object.keys(raw)) if (!ONLINE_OPTION_KEYS.includes(key)) out[key] = raw[key];
  for (const def of ONLINE_OPTION_DEFS) out[def.key] = typeof raw[def.key] === 'boolean' ? raw[def.key] : !def.defaultOff;
  return out;
}
function tenantOnline(raw) {
  if (raw === null || raw === undefined || raw === '') return cleanOnlineOptions({});
  try { return cleanOnlineOptions(JSON.parse(raw)); } catch { return cleanOnlineOptions({}); }
}
// Online summary fields follow the admin switches, so a section that is off
// gets no figures from the server and nothing new is saved on the device.
const SUMMARY_FIELDS = {
  totals: ['currency', 'sales_count', 'gross', 'discount', 'net', 'vat', 'total', 'cash', 'card', 'other', 'refunds', 'returns_count', 'expenses', 'items_sold'],
  sales_table: ['currency', 'sales_count', 'gross', 'discount', 'net', 'vat', 'total', 'cash', 'card', 'other', 'refunds', 'returns_count', 'expenses', 'items_sold', 'avg_sale'],
  reports: ['currency', 'sales_count', 'gross', 'discount', 'net', 'vat', 'total', 'cash', 'card', 'other', 'refunds', 'returns_count', 'expenses', 'items_sold', 'avg_sale'],
  smart: ['currency', 'sales_count', 'total', 'refunds'],
};
function onlineSummaryRow(day, updatedAt, data, opts) {
  if (!opts) return { day, updatedAt, ...data };
  const keep = new Set();
  for (const key of Object.keys(SUMMARY_FIELDS)) if (opts[key] === true) for (const f of SUMMARY_FIELDS[key]) keep.add(f);
  const out = { day, updatedAt };
  for (const f of keep) if (data[f] !== undefined) out[f] = data[f];
  if (opts.smart === true && Array.isArray(data.hours)) out.hours = data.hours;
  if (opts.employees === true && Array.isArray(data.employees)) out.employees = data.employees;
  return out;
}
// Two terminals can trade on the same day. Each device sends its own day totals,
// and the online copy adds them together instead of replacing one device's sales.
const SUMMARY_SUM_FIELDS = ['sales_count', 'gross', 'discount', 'net', 'vat', 'total', 'cash', 'card', 'other',
  'refunds', 'returns_count', 'expenses', 'items_sold', 'cash_count', 'card_count'];
function mergeSummaryPayloads(payloads) {
  const list = (Array.isArray(payloads) ? payloads : []).filter((p) => p && typeof p === 'object' && !Array.isArray(p));
  const out = {};
  let currency = 'SAR';
  let hasHours = false;
  let cashierSum = 0;
  let hasEmployees = false;
  const hours = Array.from({ length: 24 }, () => 0);
  const empMap = new Map();
  for (const p of list) {
    if (p.currency) currency = String(p.currency).slice(0, 12);
    for (const f of SUMMARY_SUM_FIELDS) if (p[f] !== undefined) out[f] = (Number(out[f]) || 0) + (Number(p[f]) || 0);
    if (Array.isArray(p.hours) && p.hours.length === 24) {
      hasHours = true;
      for (let i = 0; i < 24; i++) hours[i] += Number(p.hours[i]) || 0;
    }
    if (Array.isArray(p.employees)) {
      hasEmployees = true;
      for (const e of p.employees) {
        if (!e || typeof e !== 'object') continue;
        const name = String(e.name || 'owner').trim().slice(0, 80) || 'owner';
        const row = empMap.get(name) || { name, count: 0, total: 0, last_ts: 0 };
        row.count += Number(e.count) || 0;
        row.total += Number(e.total) || 0;
        row.last_ts = Math.max(row.last_ts, Number(e.last_ts) || 0);
        empMap.set(name, row);
      }
    }
    cashierSum += Number(p.cashiers) || 0;
  }
  for (const f of ['sales_count', 'gross', 'discount', 'net', 'vat', 'total', 'cash', 'card', 'other', 'refunds', 'returns_count', 'expenses', 'items_sold']) {
    if (out[f] === undefined) out[f] = 0;
  }
  const employees = [...empMap.values()];
  out.currency = currency;
  out.avg_sale = out.sales_count ? Math.round((Number(out.total) || 0) / (Number(out.sales_count) || 1)) : 0;
  out.cashiers = hasEmployees && employees.length ? employees.length : cashierSum;
  if (hasHours) out.hours = hours;
  if (employees.length) out.employees = employees;
  return out;
}
// Same record created on two devices at the same time: the smaller key keeps the
// original invoice number, the other gets a stable suffix. Every device applies
// the same rule, so both devices show the same numbers after sync.
function syncedRecordKey(row) {
  return String(row?.uuid || row?.client_ref || `${row?.number || ''}|${row?.ts || ''}`);
}
function uniqueSyncedNumber(base, key, taken) {
  const root = String(base || '').trim() || 'SNS';
  if (!taken || !taken.has(root)) return root;
  const suffix = String(key || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 6) || 'sync';
  let number = `${root}-${suffix}`;
  let n = 1;
  while (taken.has(number)) number = `${root}-${suffix}-${++n}`;
  return number;
}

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
    // Keep unknown feature keys from other releases. They stay stored until a
    // release that supports them is deployed again.
    return list.filter((key) => typeof key === 'string' && key.trim());
  } catch { return null; }
}

function cleanFeatureList(value) {
  if (value === undefined) return DEFAULT_FEATURE_KEYS.slice();
  const list = Array.isArray(value) ? value : [];
  return [...new Set(list.filter((key) => FEATURE_KEYS.includes(key)))];
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === '/healthz') return new Response('ok', { headers: { 'content-type': 'text/plain' } });

    if (path === '/admin' || path === '/admin/') {
      const asset = new URL('/admin.html', url);
      return secureResponse(await env.ASSETS.fetch(new Request(asset.toString(), request)));
    }
    // Public installer download page. Files come from GitHub Releases, not Cloudflare storage.
    if (path === '/download' || path === '/download/') {
      const asset = new URL('/download.html', url);
      return secureResponse(await env.ASSETS.fetch(new Request(asset.toString(), request)));
    }
    if (path.startsWith('/api/admin/')) {
      const stub = env.PLATFORM.get(env.PLATFORM.idFromName('platform'));
      return secureResponse(await stub.fetch(request));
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
      const platform = env.PLATFORM.get(env.PLATFORM.idFromName('platform'));
      const tenant = await platform.resolveTenant(tenantPage[1]);
      if (!tenant) return friendlyPage("We couldn't find this store", 'Check the store link your provider gave you, or contact support.');
      if (!tenant.active || subscriptionExpired(tenant))
        return friendlyPage("We couldn't verify your subscription", 'Check your internet connection or contact support. Your existing sales stay saved on this computer.');
      // Fetch the site root asset: Cloudflare Assets redirects /index.html to /,
      // so fetching /index.html here would drop the /s/<slug>/ store path.
      const asset = new URL('/', url);
      return secureResponse(await env.ASSETS.fetch(new Request(asset.toString(), request)));
    }
    return secureResponse(await env.ASSETS.fetch(request));
  },
};

function friendlyPage(title, message) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>SnS POS</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#F7F7F3;color:#0E2B2D;font:16px/1.6 system-ui,Segoe UI,Arial,sans-serif}.card{max-width:440px;margin:20px;padding:34px 30px;background:#fff;border:1px solid #e4e0d5;border-radius:18px;text-align:center;box-shadow:0 10px 30px rgba(14,43,45,.08)}img{width:120px;height:auto;margin-bottom:14px}h1{font-size:22px;margin:0 0 8px}p{margin:0 0 20px;color:#4b5b5c}button{font:inherit;font-weight:700;padding:12px 22px;border:0;border-radius:10px;background:#0E2B2D;color:#fff;cursor:pointer}</style></head><body><div class="card"><img src="/brand/social/sns-pos-stacked-800x470.png" alt="SnS POS"><h1>${title}</h1><p>${message}</p><a href="" style="display:inline-block;font-weight:700;padding:12px 22px;border-radius:10px;background:#0E2B2D;color:#fff;text-decoration:none">Try Again</a></div></body></html>`, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'strict-origin-when-cross-origin', 'content-security-policy': CSP } });
}

function apiFeature(method, path) {
  if (path === '/api/state' || path === '/api/login' || path === '/api/logout' || path === '/api/setup' || path === '/api/reset') return null;
  if (path.startsWith('/api/products')) {
    if (method === 'GET') return null;
    return 'inventory';
  }
  if (path === '/api/sales' && method === 'POST') return 'pos';
  if (path.startsWith('/api/sales')) return 'sales';
  if (path === '/api/report' || path === '/api/dashboard' || path === '/api/reports') return 'dashboard';
  if (path.startsWith('/api/settings')) return method === 'GET' ? null : 'settings';
  if (path === '/api/password' || path === '/api/backup') return 'settings';
  if (path.startsWith('/api/zatca')) return 'zatca';
  return null;
}

// Stores that run on the Windows app only get a read-only online view.
// The online page reads the daily totals sent at the end of each day.
const READONLY_GET = [/^\/api\/state$/, /^\/api\/dashboard$/, /^\/api\/report$/, /^\/api\/reports$/,
  /^\/api\/sales$/, /^\/api\/sales\/\d+$/, /^\/api\/sync\/summary$/, /^\/api\/settings$/, /^\/api\/permissions$/,
  /^\/api\/devices\/status$/, /^\/api\/sync\/data$/];
function onlineReadOnlyAllowed(method, path) {
  if (method === 'GET') return READONLY_GET.some((re) => re.test(path));
  if (method === 'POST') return ['/api/login', '/api/logout', '/api/setup', '/api/reset', '/api/onboarding', '/api/sync/summary', '/api/devices/request', '/api/sync/data'].includes(path);
  if (method === 'PUT') return path === '/api/settings';
  return false;
}
// On the online page only the store owner account may read sales and reports.
const READONLY_OWNER = [/^\/api\/dashboard$/, /^\/api\/report$/, /^\/api\/reports$/,
  /^\/api\/sales$/, /^\/api\/sales\/\d+$/, /^\/api\/sync\/summary$/, /^\/api\/sync\/data$/];

async function tenantRequest(env, request, url, slug, apiPath) {
  const platform = env.PLATFORM.get(env.PLATFORM.idFromName('platform'));
  const tenant = await platform.resolveTenant(slug);
  if (!tenant) return json({ error: { code: 'not_found', message: 'Store not found.' } }, 404);
  if (!tenant.active) return json({ error: { code: 'store_inactive', message: 'This store is not active. Contact the platform owner.' } }, 403);
  if (subscriptionExpired(tenant)) return json({ error: { code: 'subscription_expired', message: 'This store subscription has ended. Contact the platform owner.' } }, 403);
  const features = tenantFeatures(tenant.features) ?? DEFAULT_FEATURE_KEYS.slice();
  const need = apiFeature(request.method, apiPath);
  if (need && !features.includes(need))
    return json({ error: { code: 'feature_disabled', message: 'This feature is not enabled for this store.' } }, 403);
  const target = new URL(request.url);
  target.pathname = apiPath;
  const headers = new Headers(request.headers);
  headers.set('x-tenant-features', features.join(','));
  headers.set('x-tenant-sub', tenant.sub_number || '');
  headers.set('x-tenant-plan', encodeURIComponent(tenant.plan || ''));
  headers.set('x-tenant-expires', tenant.subscription_ends_at ? String(tenant.subscription_ends_at) : '');
  headers.set('x-tenant-category', encodeURIComponent(tenant.category || ''));
  headers.set('x-tenant-online', JSON.stringify(tenantOnline(tenant.online_opts)));
  headers.set('x-tenant-name', encodeURIComponent(tenant.name || ''));
  const stub = env.POS.get(env.POS.idFromName(tenant.do_name));
  return secureResponse(await stub.fetch(new Request(target.toString(), { method: request.method, headers, body: request.body, duplex: 'half' })));
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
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
// A browser request that comes from another site must never change state.
function assertSameOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin) return;
  let host = '';
  try { host = new URL(origin).host; } catch { host = ''; }
  if (!host || host !== new URL(request.url).host)
    throw { status: 403, code: 'forbidden', message: 'Bad origin.' };
}
// Content Security Policy for every page and API response. The app uses inline
// style attributes, local fonts, LAN printers and the local print agent, so
// those sources are allowed. Scripts stay self-hosted only.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' http: https: ws: wss:; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
// Add basic browser security headers to every page and API response.
function secureResponse(res) {
  const headers = new Headers(res.headers);
  if (!headers.has('x-content-type-options')) headers.set('x-content-type-options', 'nosniff');
  if (!headers.has('x-frame-options')) headers.set('x-frame-options', 'DENY');
  if (!headers.has('referrer-policy')) headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  if (!headers.has('permissions-policy')) headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  if (!headers.has('content-security-policy')) headers.set('content-security-policy', CSP);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export class Pos extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.ctx = ctx;
    ctx.blockConcurrencyWhile(() => {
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
      const rcols = this.sql.exec('PRAGMA table_info(returns)').toArray().map((c) => c.name);
      if (!rcols.includes('uuid')) this.sql.exec("ALTER TABLE returns ADD COLUMN uuid TEXT NOT NULL DEFAULT ''");
      const secols = this.sql.exec('PRAGMA table_info(sessions)').toArray().map((c) => c.name);
      for (const [col, type] of [['employee_id', 'INTEGER'], ['role', "TEXT NOT NULL DEFAULT 'owner'"]])
        if (!secols.includes(col)) this.sql.exec(`ALTER TABLE sessions ADD COLUMN ${col} ${type}`);
      const ecols = this.sql.exec('PRAGMA table_info(employees)').toArray().map((c) => c.name);
      if (!ecols.includes('updated_at')) this.sql.exec('ALTER TABLE employees ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0');
      const bcols = this.sql.exec('PRAGMA table_info(branches)').toArray().map((c) => c.name);
      if (!bcols.includes('updated_at')) this.sql.exec('ALTER TABLE branches ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0');
      try { this.sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_client_ref ON sales(client_ref) WHERE client_ref IS NOT NULL AND client_ref <> ''"); } catch { /* older duplicate references: lookup still protects */ }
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
        const now = Date.now();
        this.sql.exec('INSERT INTO branches(name,phone,address,active,created_at,updated_at) VALUES(?,?,?,1,?,?)',
          seller.branch_name || seller.name || 'Main branch', seller.phone || '', seller.address || '', now, now);
      }
      const branchId = this.one('SELECT id FROM branches ORDER BY id LIMIT 1').id;
      this.sql.exec('INSERT OR IGNORE INTO stock_levels(product_id,branch_id,qty) SELECT id,?,stock FROM products', branchId);
      this.scrubLegacyBranding();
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
  one(query, ...params) { return this.sql.exec(query, ...params).toArray()[0]; }
  all(query, ...params) { return this.sql.exec(query, ...params).toArray(); }
  run(query, ...params) {
    this.sql.exec(query, ...params).toArray();
    return this.one('SELECT last_insert_rowid() AS id').id;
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
  tenantName(request) {
    try { return decodeURIComponent(request.headers.get('x-tenant-name') || '').trim().slice(0, 120); } catch { return ''; }
  }
  // The platform admin owns the store name. Existing stores that still hold the
  // default seller name get the current admin name without a manual edit.
  applyTenantName(request) {
    const name = this.tenantName(request);
    if (!name) return;
    const current = { ...DEFAULT_SETTINGS.seller, ...this.getSetting('seller') };
    const saved = String(current.name || '').trim();
    if (saved !== name && (!saved || saved === DEFAULT_SETTINGS.seller.name)) {
      this.setSetting('seller', { ...current, name });
      const only = this.all('SELECT id,name FROM branches');
      if (only.length === 1 && [saved, 'SnS POS', 'Main branch'].includes(String(only[0].name || '').trim()))
        this.sql.exec('UPDATE branches SET name=?, updated_at=? WHERE id=?', name, Date.now(), only[0].id);
    }
  }
  getSetting(key) {
    const row = this.one('SELECT value FROM settings WHERE key=?', key);
    try { return row ? JSON.parse(row.value) : null; } catch { return null; }
  }
  setSetting(key, value) {
    // INSERT OR REPLACE works on every SQLite version, including the older
    // SQLite inside Android POS terminals (UPSERT needs SQLite 3.24+).
    this.sql.exec('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)', key, JSON.stringify(value));
  }
  receiptSettings() {
    const receipt = { ...DEFAULT_SETTINGS.receipt, ...this.getSetting('receipt') };
    if (!['80', '58', 'a4'].includes(receipt.width)) receipt.width = '80';
    if (!['auto', 'ar', 'en'].includes(receipt.lang)) receipt.lang = 'auto';
    if (!['center', 'left', 'right'].includes(receipt.cashier_pos)) receipt.cashier_pos = 'center';
    for (const key of ['margin_top', 'margin_right', 'margin_bottom', 'margin_left']) {
      const n = Number(receipt[key]);
      receipt[key] = Number.isFinite(n) ? Math.max(0, Math.min(20, Math.round(n * 10) / 10)) : 0;
    }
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
    // A branch employee always stays in their own branch; owners may pick a branch.
    const id = Number(user?.branchId) || Number(requested) || 0;
    if (id) {
      const branch = this.one('SELECT * FROM branches WHERE id=?', id);
      if (branch) return branch;
    }
    return this.defaultBranch();
  }
  stockAt(productId, branchId) {
    const row = this.one('SELECT qty FROM stock_levels WHERE product_id=? AND branch_id=?', productId, branchId);
    // A branch with no stock row has zero stock. Never lend another branch's stock.
    return row ? Number(row.qty) : 0;
  }
  syncStock(productId) {
    const total = Number(this.one('SELECT COALESCE(SUM(qty),0) AS n FROM stock_levels WHERE product_id=?', productId)?.n || 0);
    this.sql.exec('UPDATE products SET stock=? WHERE id=?', total, productId);
    return total;
  }
  setStock(productId, branchId, qty, { kind = 'adjust', ref = '', note = '', employee = '' } = {}) {
    const before = this.stockAt(productId, branchId);
    const next = Math.round(qty * 1000) / 1000;
    this.sql.exec('INSERT OR REPLACE INTO stock_levels(product_id,branch_id,qty) VALUES(?,?,?)', productId, branchId, next);
    // Saving a product without a stock change must not add an empty stock move.
    if (next !== before) {
      this.sql.exec('INSERT INTO stock_moves(ts,product_id,branch_id,qty,kind,ref,note,employee,balance) VALUES(?,?,?,?,?,?,?,?,?)',
        Date.now(), productId, branchId, next - before, kind, ref, note, employee, next);
    }
    this.syncStock(productId);
    return next;
  }
  adjustStock(productId, branchId, delta, meta = {}) {
    return this.setStock(productId, branchId, this.stockAt(productId, branchId) + Number(delta || 0), meta);
  }
  audit(user, action, entity, entityId, detail, branchId = 1) {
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
    const transport = ['agent', 'epson_epos', 'star_webprnt', 'browser'].includes(body.transport) ? body.transport
      : (existing?.transport && ['agent', 'epson_epos', 'star_webprnt', 'browser'].includes(existing.transport) ? existing.transport : 'agent');
    const name = pickStr('name', 60, true);
    let host = '', port = 0;
    if (transport !== 'browser') {
      host = (body.host !== undefined ? String(body.host) : String(existing?.host || '')).trim();
      if (!host) throw { status: 400, code: 'invalid', message: 'Enter the printer IP address or hostname.' };
      // Only a bare IP address or hostname is valid: no http://, no path, no spaces.
      if (/[:\/\\\s]/.test(host.replace(/^\[[0-9a-fA-F:]+\]$/, '')) || !/^[A-Za-z0-9.\-:[\]]+$/.test(host) || host.length > 100)
        throw { status: 400, code: 'invalid', message: 'Enter a valid printer IP address or hostname without http or a path.' };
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
    // The platform admin creates every store account with an owner password.
    // There is no public account setup and no self-chosen password.
    const ownerEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (typeof password !== 'string' || password.length < 8) throw new Error('Password too short.');
    this.setSetting('account', ownerEmail
      ? { pass: await this.hashPassword(password), email: ownerEmail }
      : { pass: await this.hashPassword(password) });
    this.sql.exec('DELETE FROM settings WHERE key=?', 'invited_email');
    if (name) {
      const seller = { ...DEFAULT_SETTINGS.seller, ...this.getSetting('seller') };
      const storeName = String(name).slice(0, 120);
      this.setSetting('seller', { ...seller, name: storeName });
      const only = this.all('SELECT id,name FROM branches');
      if (only.length === 1 && ['SnS POS', 'Main branch'].includes(only[0].name))
        this.sql.exec('UPDATE branches SET name=?, updated_at=? WHERE id=?', storeName, Date.now(), only[0].id);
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
    this.sql.exec('DELETE FROM settings WHERE key=?', 'invited_email');
    this.sql.exec('DELETE FROM sessions');
    return { ok: true };
  }
  async adminSetAccount({ name, email } = {}) {
    const current = this.getSetting('account') || {};
    const nextEmail = email === undefined ? (current.email || '') : this.cleanEmail(email);
    if (nextEmail && !nextEmail.includes('@')) throw { status: 400, code: 'invalid', message: 'Enter a valid owner email.' };
    if (nextEmail !== (current.email || '')) this.setSetting('account', { ...current, email: nextEmail });
    if (name !== undefined) {
      const seller = { ...DEFAULT_SETTINGS.seller, ...this.getSetting('seller') };
      const oldName = seller.name;
      const storeName = this.vStr(name, 'Store name', { max: 120, req: true });
      this.setSetting('seller', { ...seller, name: storeName });
      const only = this.all('SELECT id,name FROM branches');
      if (only.length === 1 && [oldName, 'SnS POS', 'Main branch'].includes(only[0].name))
        this.sql.exec('UPDATE branches SET name=?, updated_at=? WHERE id=?', storeName, Date.now(), only[0].id);
    }
    return { ok: true };
  }
  // A new Windows computer asks the platform admin for access. Only an approved
  // computer can finish enrolment, and the admin can see every pending request.
  requestDevice({ device_id, name } = {}) {
    const deviceId = String(device_id || '').trim();
    if (!/^[A-Za-z0-9-]{8,64}$/.test(deviceId)) throw { status: 400, code: 'invalid', message: 'Invalid device id.' };
    const label = this.vStr(name || 'Windows PC', 'Computer name', { max: 80 }) || 'Windows PC';
    let row = this.one('SELECT * FROM devices WHERE device_id=?', deviceId);
    if (row) {
      const now = Date.now();
      if (row.status === 'rejected') {
        // A refused computer may ask again after the owner talks to the admin.
        this.sql.exec("UPDATE devices SET status='pending', name=?, requested_at=?, last_seen=? WHERE id=?", label, now, now, row.id);
        row = this.one('SELECT * FROM devices WHERE id=?', row.id);
      } else {
        this.sql.exec('UPDATE devices SET last_seen=? WHERE id=?', now, row.id);
      }
      if (row.status === 'pending') {
        const pending = this.one("SELECT id FROM change_requests WHERE kind='device_add' AND target_id=? AND status='pending'", row.id);
        if (!pending) {
          this.sql.exec("INSERT INTO change_requests(ts,kind,target_id,label,requested_by,status) VALUES(?,?,?,?,?,'pending')",
            now, 'device_add', row.id, label, deviceId);
        }
      }
      return { ok: true, status: row.status, device: row };
    }
    const now = Date.now();
    const id = this.run('INSERT INTO devices(device_id,name,status,requested_at,last_seen) VALUES(?,?,?,?,?)',
      deviceId, label, 'pending', now, now);
    this.sql.exec("INSERT INTO change_requests(ts,kind,target_id,label,requested_by,status) VALUES(?,?,?,?,?,'pending')",
      now, 'device_add', id, label, deviceId);
    row = this.one('SELECT * FROM devices WHERE id=?', id);
    return { ok: true, status: 'pending', device: row };
  }
  deviceStatus(deviceId) {
    const id = String(deviceId || '').trim();
    if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) throw { status: 400, code: 'invalid', message: 'Invalid device id.' };
    const row = this.one('SELECT * FROM devices WHERE device_id=?', id);
    if (!row) throw { status: 404, code: 'not_found', message: 'This computer has not asked for access yet.' };
    return { ok: true, status: row.status, device: row };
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
    // A backup made by the app has a key for every table. Replace each table the
    // file carries, even when its list is empty, so old rows never stay mixed with restored data.
    const has = (key) => Object.prototype.hasOwnProperty.call(data, key) && Array.isArray(data[key]);
    const counts = this.ctx.storage.transactionSync(() => {
      let restored = { products: 0, sales: 0, sale_items: 0 };
      // Register state, held carts and alerts belong to the old sales, so they
      // never survive a restore. A restored backup starts with no open register.
      for (const table of ['cash_moves', 'cash_sessions', 'cash_handovers', 'held_carts', 'alerts', 'settlements'])
        this.sql.exec(`DELETE FROM ${table}`);
      if (has('products') || products.length) {
        this.sql.exec('DELETE FROM products');
        restored.products = this.restoreRows('products', products);
      }
      if (has('stock_levels') || stockLevels.length) {
        this.sql.exec('DELETE FROM stock_levels');
        restored.stock_levels = this.restoreRows('stock_levels', stockLevels);
      } else if (products.length) {
        // Older backups only carried products.stock: seed the branch stock so quantities survive.
        const branch = this.one('SELECT id FROM branches ORDER BY id LIMIT 1');
        const branchId = branch ? branch.id : 1;
        let seeded = 0;
        for (const p of products) {
          if (p?.id == null || p.stock == null) continue;
          this.sql.exec('INSERT OR REPLACE INTO stock_levels(product_id,branch_id,qty) VALUES(?,?,?)',
            p.id, branchId, Number(p.stock) || 0);
          seeded++;
        }
        if (seeded) restored.stock_levels = seeded;
      }
      if (has('stock_moves') || stockMoves.length) {
        this.sql.exec('DELETE FROM stock_moves');
        restored.stock_moves = this.restoreRows('stock_moves', stockMoves);
      }
      if (has('customers') || customers.length) {
        this.sql.exec('DELETE FROM customers');
        restored.customers = this.restoreRows('customers', customers);
      }
      if (has('suppliers') || suppliers.length) {
        this.sql.exec('DELETE FROM suppliers');
        restored.suppliers = this.restoreRows('suppliers', suppliers);
      }
      if (has('purchases') || has('purchase_items') || has('purchase_payments') || purchases.length || purchaseItems.length || purchasePayments.length) {
        this.sql.exec('DELETE FROM purchase_items');
        this.sql.exec('DELETE FROM purchase_payments');
        this.sql.exec('DELETE FROM purchases');
        restored.purchases = this.restoreRows('purchases', purchases);
        restored.purchase_items = this.restoreRows('purchase_items', purchaseItems);
        restored.purchase_payments = this.restoreRows('purchase_payments', purchasePayments);
      }
      if (has('expenses') || expenses.length) {
        this.sql.exec('DELETE FROM expenses');
        restored.expenses = this.restoreRows('expenses', expenses);
      }
      if (has('employees') || list('employees').length) {
        this.sql.exec('DELETE FROM employees');
        this.sql.exec('DELETE FROM sessions WHERE employee_id IS NOT NULL');
        restored.employees = this.restoreRows('employees', list('employees'));
      }
      if (has('branches') || list('branches').length) {
        const branches = list('branches');
        for (const b of branches) {
          if (!b || b.id == null) continue;
          this.sql.exec('INSERT OR REPLACE INTO branches(id,name,phone,address,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
            b.id, String(b.name || 'Branch'), String(b.phone || ''), String(b.address || ''), b.active === 0 ? 0 : 1, Number(b.created_at) || Date.now(), Number(b.updated_at) || 0);
        }
        restored.branches = branches.length;
      }
      if (has('sales') || has('sale_items') || has('payments') || has('returns') || has('return_items')
        || sales.length || saleItems.length || payments.length || returns.length || returnItems.length) {
        // Sales, their items, payments and returns always move together so an old
        // payment or refund can never attach itself to a restored invoice.
        this.sql.exec('DELETE FROM sale_items');
        this.sql.exec('DELETE FROM payments');
        this.sql.exec('DELETE FROM return_items');
        this.sql.exec('DELETE FROM returns');
        this.sql.exec('DELETE FROM sales');
        restored.sales = this.restoreRows('sales', sales);
        restored.sale_items = this.restoreRows('sale_items', saleItems);
        restored.payments = this.restoreRows('payments', payments);
        restored.returns = this.restoreRows('returns', returns);
        restored.return_items = this.restoreRows('return_items', returnItems);
        const maxSeq = sales.reduce((max, s) => {
          const digits = /(\d+)\s*$/.exec(String(s?.number || ''));
          return digits ? Math.max(max, Number(digits[1])) : max;
        }, 0);
        if (maxSeq) this.setSetting('sequence', maxSeq);
      }
      if (settings) {
        for (const key of ['seller', 'store', 'receipt', 'alerts']) {
          if (settings[key] && typeof settings[key] === 'object')
            this.setSetting(key, { ...(DEFAULT_SETTINGS[key] || {}), ...settings[key] });
        }
        if (typeof settings.prefix === 'string' && settings.prefix.trim())
          this.setSetting('prefix', this.vStr(settings.prefix, 'prefix', { max: 12 }) || 'SNS');
        if (Number.isFinite(Number(settings.sequence)) && Number(settings.sequence) > 0)
          this.setSetting('sequence', Number(settings.sequence));
      }
      return restored;
    });
  this.audit(user, 'settings.restore', 'backup', null, counts);
  return counts;
}
  // Merge one computer's basic store data into the shared online copy. Sales are
  // matched by their unique invoice UUID (and offline client_ref), never by the
  // local row id, so two computers can add sales at the same time. Products and
  // stock are not part of this data and are never merged here.
  mergeBasicPayload(current, incoming) {
    const arr = (value) => (Array.isArray(value) ? value.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : []);
    const base = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
    const out = {
      version: 3, basic: true,
      customers: arr(base.customers), suppliers: arr(base.suppliers),
      employees: arr(base.employees), branches: arr(base.branches), products: arr(base.products),
      sales: arr(base.sales), sale_items: arr(base.sale_items), payments: arr(base.payments),
      returns: arr(base.returns), return_items: arr(base.return_items),
      purchases: arr(base.purchases), purchase_items: arr(base.purchase_items), purchase_payments: arr(base.purchase_payments),
      expenses: arr(base.expenses),
      settings: base.settings && typeof base.settings === 'object' && !Array.isArray(base.settings) ? { ...base.settings } : {},
    };
    const maxId = (list) => list.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0);
    const stripId = (row, extra = {}) => { const copy = { ...row, ...extra }; delete copy.id; return copy; };
    const counts = { sales: 0, returns: 0, customers: 0, suppliers: 0, employees: 0, products: 0, purchases: 0, expenses: 0 };

    // Customers and suppliers: add missing records, keep existing balances.
    const customerMap = new Map();
    let nextCustomer = maxId(out.customers);
    const custKey = (c) => `${String(c.name || '').trim().toLowerCase()}|${String(c.phone || '').trim()}`;
    const customerByKey = new Map(out.customers.map((c) => [custKey(c), c.id]));
    for (const c of arr(incoming.customers)) {
      const key = custKey(c);
      if (!String(c.name || '').trim()) continue;
      if (customerByKey.has(key)) { customerMap.set(c.id, customerByKey.get(key)); continue; }
      const id = ++nextCustomer;
      out.customers.push({ ...c, id });
      customerByKey.set(key, id); customerMap.set(c.id, id); counts.customers++;
    }
    const supplierMap = new Map();
    let nextSupplier = maxId(out.suppliers);
    const supKey = (s) => `${String(s.name || '').trim().toLowerCase()}|${String(s.phone || '').trim()}`;
    const supplierByKey = new Map(out.suppliers.map((s) => [supKey(s), s.id]));
    for (const s of arr(incoming.suppliers)) {
      const key = supKey(s);
      if (!String(s.name || '').trim()) continue;
      if (supplierByKey.has(key)) { supplierMap.set(s.id, supplierByKey.get(key)); continue; }
      const id = ++nextSupplier;
      out.suppliers.push({ ...s, id });
      supplierByKey.set(key, id); supplierMap.set(s.id, id); counts.suppliers++;
    }

    // Employees are matched by name. The newest edit (updated_at) wins, so a
    // stale copy on a second device can never roll back a newer PIN or role.
    const stampOf = (row) => Number(row?.updated_at) || 0;
    let nextEmployee = maxId(out.employees);
    const employeeByName = new Map(out.employees.map((e) => [String(e.name || '').trim().toLowerCase(), e]));
    for (const e of arr(incoming.employees)) {
      const key = String(e.name || '').trim().toLowerCase();
      if (!key) continue;
      const currentEmployee = employeeByName.get(key);
      if (currentEmployee) {
        const incomingAt = stampOf(e), currentAt = stampOf(currentEmployee);
        // Two old records with no timestamp keep the old last-write behavior.
        if (incomingAt > currentAt || (incomingAt === currentAt && incomingAt === 0)) {
          for (const field of ['role', 'pin_hash', 'permissions', 'branch_id', 'active', 'updated_at']) {
            if (e[field] !== undefined && e[field] !== null && !(field === 'pin_hash' && !e[field])) currentEmployee[field] = e[field];
          }
        }
        continue;
      }
      const row = { ...e, id: ++nextEmployee, updated_at: stampOf(e) };
      out.employees.push(row); employeeByName.set(key, row); counts.employees++;
    }

    // Products travel for the small-business online stores so a product added on
    // the Android app is also visible in the online store. Match by barcode, then
    // by the two names. Desktop categories strip this list before the merge.
    const productKey = (p) => {
      const bc = String(p.barcode || '').trim();
      if (bc) return `b:${bc}`;
      return `n:${String(p.name_ar || '').trim().toLowerCase()}|${String(p.name_en || '').trim().toLowerCase()}`;
    };
    const productByKey = new Map(out.products.map((p) => [productKey(p), p]));
    let nextProduct = maxId(out.products);
    for (const p of arr(incoming.products)) {
      if (!String(p.name_ar || p.name_en || '').trim()) continue;
      const key = productKey(p);
      const currentProduct = productByKey.get(key);
      if (currentProduct) {
        for (const field of ['name_ar', 'name_en', 'category', 'barcode', 'sku', 'unit', 'price', 'cost', 'wholesale', 'stock', 'low_stock', 'expiry', 'stop_sale', 'note', 'description', 'discount', 'tax', 'active', 'sort']) {
          if (p[field] !== undefined && p[field] !== null) currentProduct[field] = p[field];
        }
        continue;
      }
      const row = { ...p, id: ++nextProduct };
      out.products.push(row); productByKey.set(key, row); counts.products++;
    }

    // Branches keep their ids because branches are shared by every computer.
    const branchById = new Map(out.branches.map((b) => [Number(b.id), b]));
    for (const b of arr(incoming.branches)) {
      if (b.id == null) continue;
      const id = Number(b.id);
      const currentBranch = branchById.get(id);
      if (currentBranch) {
        const incomingAt = stampOf(b), currentAt = stampOf(currentBranch);
        if (incomingAt >= currentAt) Object.assign(currentBranch, { ...b, id, updated_at: incomingAt });
      } else {
        const row = { ...b, id, updated_at: stampOf(b) };
        out.branches.push(row); branchById.set(id, row);
      }
    }

    // Sales: match by invoice UUID, then by offline client_ref. The same invoice
    // sent twice (or retried after a failed connection) is stored only once.
    // If two devices made an invoice with the same number, the same winner rule
    // runs here and on the devices, so both devices agree on the numbers.
    const saleKey = (s) => (s.uuid ? `u:${s.uuid}` : (s.client_ref ? `r:${s.client_ref}` : `n:${s.number}|${s.ts}`));
    const existingSales = new Map(out.sales.map((s) => [saleKey(s), s]));
    const existingRefs = new Map();
    for (const s of out.sales) if (s.client_ref) existingRefs.set(s.client_ref, s);
    const saleNumbers = new Set(out.sales.map((s) => String(s.number || '')).filter(Boolean));
    const saleNumberOwner = new Map();
    for (const s of out.sales) if (s.number) saleNumberOwner.set(String(s.number), s);
    let nextSale = maxId(out.sales);
    const saleMap = new Map();
    const newSaleIds = new Set();
    for (const s of arr(incoming.sales)) {
      const key = saleKey(s);
      const existing = existingSales.get(key) || (s.client_ref ? existingRefs.get(s.client_ref) : null);
      if (existing) { saleMap.set(s.id, existing.id); continue; }
      const id = ++nextSale;
      let number = String(s.number || '').trim() || `SYNC-${Date.now()}`;
      const owner = saleNumberOwner.get(number);
      if (owner) {
        const ownerKey = syncedRecordKey(owner), incomingKey = syncedRecordKey(s);
        if (incomingKey < ownerKey) {
          const otherTaken = new Set(saleNumbers);
          const moved = uniqueSyncedNumber(number, ownerKey, otherTaken);
          owner.number = moved;
          saleNumberOwner.delete(number); saleNumberOwner.set(moved, owner);
          saleNumbers.add(moved);
        } else {
          number = uniqueSyncedNumber(number, incomingKey, saleNumbers);
        }
      }
      const row = { ...s, id, number, session_id: null };
      if (row.customer_id != null) row.customer_id = customerMap.get(row.customer_id) ?? null;
      if (!row.branch_id) row.branch_id = 1;
      out.sales.push(row);
      saleNumberOwner.set(number, row); saleNumbers.add(number);
      existingSales.set(key, row); if (row.client_ref) existingRefs.set(row.client_ref, row);
      saleMap.set(s.id, id); newSaleIds.add(id); counts.sales++;
    }
    for (const si of arr(incoming.sale_items)) {
      const saleId = saleMap.get(si.sale_id);
      if (!saleId || !newSaleIds.has(saleId)) continue;
      out.sale_items.push(stripId(si, { sale_id: saleId }));
    }
    for (const p of arr(incoming.payments)) {
      const saleId = saleMap.get(p.sale_id);
      if (!saleId || !newSaleIds.has(saleId)) continue;
      out.payments.push(stripId(p, { sale_id: saleId }));
    }

    // Returns: match by their own ids (number, sale uuid, time and total).
    const cloudSaleUuid = new Map(out.sales.map((s) => [s.id, s.uuid || '']));
    const incomingSaleUuid = new Map(arr(incoming.sales).map((s) => [s.id, s.uuid || '']));
    const returnKey = (r, saleUuid) => (r.uuid ? `u:${r.uuid}` : `s:${saleUuid || ''}|${r.number}|${r.ts}|${r.total}|${r.refund_method}`);
    const returnByKey = new Map(out.returns.map((r) => [returnKey(r, cloudSaleUuid.get(r.sale_id)), r.id]));
    const returnNumbers = new Set(out.returns.map((r) => String(r.number || '')).filter(Boolean));
    const returnNumberOwner = new Map();
    for (const r of out.returns) if (r.number) returnNumberOwner.set(String(r.number), r);
    let nextReturn = maxId(out.returns);
    const returnMap = new Map();
    const newReturnIds = new Set();
    for (const r of arr(incoming.returns)) {
      const key = returnKey(r, incomingSaleUuid.get(r.sale_id));
      if (returnByKey.has(key)) { returnMap.set(r.id, returnByKey.get(key)); continue; }
      const id = ++nextReturn;
      const saleId = r.sale_id != null ? saleMap.get(r.sale_id) : null;
      let number = String(r.number || '').trim() || `RET-${String(id).padStart(6, '0')}`;
      const owner = returnNumberOwner.get(number);
      if (owner) {
        const ownerKey = syncedRecordKey(owner), incomingKey = syncedRecordKey(r);
        if (incomingKey < ownerKey) {
          const otherTaken = new Set(returnNumbers);
          const moved = uniqueSyncedNumber(number, ownerKey, otherTaken);
          owner.number = moved;
          returnNumberOwner.delete(number); returnNumberOwner.set(moved, owner);
          returnNumbers.add(moved);
        } else {
          number = uniqueSyncedNumber(number, incomingKey, returnNumbers);
        }
      }
      // Keep the merged id so return_items can point at the return and later syncs
      // match it again.
      const row = { ...r, id, number, sale_id: saleId ?? null, session_id: null };
      if (row.customer_id != null) row.customer_id = customerMap.get(row.customer_id) ?? null;
      out.returns.push(row); returnNumberOwner.set(number, row); returnNumbers.add(number);
      returnByKey.set(key, id); returnMap.set(r.id, id); newReturnIds.add(id); counts.returns++;
    }
    for (const ri of arr(incoming.return_items)) {
      const returnId = returnMap.get(ri.return_id);
      if (!returnId || !newReturnIds.has(returnId)) continue;
      out.return_items.push(stripId(ri, { return_id: returnId }));
    }

    // Purchases and their rows.
    const purchaseKey = (p) => `p:${String(p.number || '')}|${p.ts}|${p.total}|${p.supplier_id || ''}`;
    const purchaseByKey = new Map(out.purchases.map((p) => [purchaseKey(p), p.id]));
    let nextPurchase = maxId(out.purchases);
    const purchaseMap = new Map();
    const newPurchaseIds = new Set();
    for (const p of arr(incoming.purchases)) {
      const key = purchaseKey(p);
      if (purchaseByKey.has(key)) { purchaseMap.set(p.id, purchaseByKey.get(key)); continue; }
      const id = ++nextPurchase;
      const row = stripId(p, { id, session_id: null });
      if (row.supplier_id != null) row.supplier_id = supplierMap.get(row.supplier_id) ?? null;
      out.purchases.push(row);
      purchaseByKey.set(key, id); purchaseMap.set(p.id, id); newPurchaseIds.add(id); counts.purchases++;
    }
    for (const pi of arr(incoming.purchase_items)) {
      const purchaseId = purchaseMap.get(pi.purchase_id);
      if (!purchaseId || !newPurchaseIds.has(purchaseId)) continue;
      out.purchase_items.push(stripId(pi, { purchase_id: purchaseId }));
    }
    for (const pp of arr(incoming.purchase_payments)) {
      const purchaseId = purchaseMap.get(pp.purchase_id);
      if (!purchaseId || !newPurchaseIds.has(purchaseId)) continue;
      out.purchase_payments.push(stripId(pp, { purchase_id: purchaseId }));
    }

    // Keep purchase and return sequences moving forward across computers.
    const maxPurchaseSeq = arr(incoming.purchases).reduce((max, p) => {
      const digits = /(\d+)\s*$/.exec(String(p?.number || ''));
      return digits ? Math.max(max, Number(digits[1])) : max;
    }, Number(out.settings?.purchase_sequence) || 0);
    const maxReturnSeq = arr(incoming.returns).reduce((max, r) => {
      const digits = /(\d+)\s*$/.exec(String(r?.number || ''));
      return digits ? Math.max(max, Number(digits[1])) : max;
    }, Number(out.settings?.return_sequence) || 0);
    if (!out.settings || typeof out.settings !== 'object' || Array.isArray(out.settings)) out.settings = {};
    if (maxPurchaseSeq > 0) out.settings.purchase_sequence = Math.max(Number(out.settings.purchase_sequence) || 0, maxPurchaseSeq);
    if (maxReturnSeq > 0) out.settings.return_sequence = Math.max(Number(out.settings.return_sequence) || 0, maxReturnSeq);

    // Expenses: match by time, name, amount and employee.
    const expenseKey = (e) => `${e.ts}|${String(e.name || '')}|${e.amount}|${String(e.employee || '')}|${e.branch_id || 1}`;
    const expenseKeys = new Set(out.expenses.map(expenseKey));
    let nextExpense = maxId(out.expenses);
    for (const e of arr(incoming.expenses)) {
      const key = expenseKey(e);
      if (expenseKeys.has(key)) continue;
      out.expenses.push(stripId(e, { id: ++nextExpense, session_id: null }));
      expenseKeys.add(key); counts.expenses++;
    }

    // Store settings: merge known keys only. Existing shared values win, so a
    // device pushing an old copy never rolls back settings changed elsewhere.
    const settings = incoming.settings && typeof incoming.settings === 'object' && !Array.isArray(incoming.settings) ? incoming.settings : null;
    if (settings) {
      for (const key of ['seller', 'store', 'receipt', 'alerts']) {
        if (settings[key] && typeof settings[key] === 'object' && !Array.isArray(settings[key])) {
          const currentValue = out.settings[key] && typeof out.settings[key] === 'object' && !Array.isArray(out.settings[key]) ? out.settings[key] : {};
          const merged = { ...settings[key], ...currentValue };
          for (const field of Object.keys(settings[key])) {
            const saved = currentValue[field];
            if ((saved === undefined || saved === null || saved === '') && settings[key][field] !== undefined) merged[field] = settings[key][field];
          }
          out.settings[key] = merged;
        }
      }
      if (!out.settings.prefix && typeof settings.prefix === 'string' && settings.prefix.trim()) out.settings.prefix = settings.prefix.trim().slice(0, 12);
      const seq = Number(settings.sequence);
      if (Number.isFinite(seq) && seq > 0) out.settings.sequence = Math.max(Number(out.settings.sequence) || 0, seq);
      const pseq = Number(settings.purchase_sequence);
      if (Number.isFinite(pseq) && pseq > 0) out.settings.purchase_sequence = Math.max(Number(out.settings.purchase_sequence) || 0, pseq);
      const rseq = Number(settings.return_sequence);
      if (Number.isFinite(rseq) && rseq > 0) out.settings.return_sequence = Math.max(Number(out.settings.return_sequence) || 0, rseq);
    }
    return { data: out, counts };
  }

  // Merge the shared online copy into this computer without deleting local rows.
  // Sales already stored here are skipped, so a retry never duplicates an invoice.
  // Foreign sale lines keep the local product id only when the same product
  // exists here; otherwise the line has no product id and is refunded by index.
  mergeBasicLocal(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
    const arr = (key) => (Array.isArray(data[key]) ? data[key].filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : []);
    const cols = (table) => this.all(`PRAGMA table_info(${table})`).map((c) => c.name);
    const counts = { sales: 0, sale_items: 0, payments: 0, returns: 0, customers: 0, suppliers: 0, employees: 0, products: 0, purchases: 0, expenses: 0 };
    this.ctx.storage.transactionSync(() => {
      const pick = (row, allowed, extra = {}) => {
        const out = {};
        for (const c of allowed) {
          if (Object.prototype.hasOwnProperty.call(extra, c)) { out[c] = extra[c]; continue; }
          if (row[c] !== undefined && row[c] !== null) out[c] = row[c];
        }
        return out;
      };
      const insert = (table, row, allowed) => {
        const keys = Object.keys(row).filter((k) => allowed.includes(k) && row[k] !== undefined);
        if (!keys.length) return 0;
        return this.run(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`, ...keys.map((k) => row[k]));
      };

      // Customers and suppliers: add missing records only.
      const customerCols = cols('customers');
      const custKey = (c) => `${String(c.name || '').trim().toLowerCase()}|${String(c.phone || '').trim()}`;
      const customerByKey = new Map(this.all('SELECT * FROM customers').map((c) => [custKey(c), c.id]));
      const customerMap = new Map();
      for (const c of arr('customers')) {
        const key = custKey(c);
        if (!String(c.name || '').trim()) continue;
        if (customerByKey.has(key)) { customerMap.set(c.id, customerByKey.get(key)); continue; }
        const row = pick(c, customerCols); delete row.id;
        const id = insert('customers', row, customerCols);
        if (id) { customerByKey.set(key, id); customerMap.set(c.id, id); counts.customers++; }
      }
      const supplierCols = cols('suppliers');
      const supKey = (s) => `${String(s.name || '').trim().toLowerCase()}|${String(s.phone || '').trim()}`;
      const supplierByKey = new Map(this.all('SELECT * FROM suppliers').map((s) => [supKey(s), s.id]));
      const supplierMap = new Map();
      for (const s of arr('suppliers')) {
        const key = supKey(s);
        if (!String(s.name || '').trim()) continue;
        if (supplierByKey.has(key)) { supplierMap.set(s.id, supplierByKey.get(key)); continue; }
        const row = pick(s, supplierCols); delete row.id;
        const id = insert('suppliers', row, supplierCols);
        if (id) { supplierByKey.set(key, id); supplierMap.set(s.id, id); counts.suppliers++; }
      }

      // Employees: add missing names so shared sales show the right cashier,
      // and apply a newer shared edit (PIN, role, permissions) from another device.
      const employeeCols = cols('employees');
      const employeeByName = new Map(this.all('SELECT id,name,updated_at FROM employees')
        .map((e) => [String(e.name || '').trim().toLowerCase(), { id: e.id, updated_at: Number(e.updated_at) || 0 }]));
      for (const e of arr('employees')) {
        const key = String(e.name || '').trim().toLowerCase();
        if (!key) continue;
        const local = employeeByName.get(key);
        const incomingAt = Number(e.updated_at) || 0;
        if (!local) {
          const row = pick(e, employeeCols); delete row.id;
          if (row.updated_at === undefined) row.updated_at = incomingAt;
          const id = insert('employees', row, employeeCols);
          if (id) { employeeByName.set(key, { id, updated_at: incomingAt }); counts.employees++; }
          continue;
        }
        // Only a newer timestamp may change an existing employee, so a stale
        // copy on another device cannot roll back a newer PIN or role.
        if (incomingAt > local.updated_at) {
          const sets = []; const params = [];
          for (const field of ['role', 'pin_hash', 'permissions', 'branch_id', 'active', 'updated_at']) {
            if (e[field] !== undefined && e[field] !== null && !(field === 'pin_hash' && !e[field])) { sets.push(`${field}=?`); params.push(e[field]); }
          }
          if (sets.length) {
            this.sql.exec(`UPDATE employees SET ${sets.join(',')} WHERE id=?`, ...params, local.id);
            local.updated_at = incomingAt;
          }
        }
      }

      // Products: small-business online stores share their catalogue. Match by
      // barcode, then by names. A product added in the online store reaches this
      // device, and a product added here reaches the online store.
      const productCols = cols('products');
      const productKey = (p) => {
        const bc = String(p.barcode || '').trim();
        return bc ? `b:${bc}` : `n:${String(p.name_ar || '').trim().toLowerCase()}|${String(p.name_en || '').trim().toLowerCase()}`;
      };
      const productByKey = new Map(this.all('SELECT * FROM products').map((p) => [productKey(p), p]));
      const productMap = new Map();
      const defaultBranchId = Number(this.defaultBranch()?.id) || 1;
      for (const p of arr('products')) {
        if (!String(p.name_ar || p.name_en || '').trim()) continue;
        const key = productKey(p);
        const local = productByKey.get(key);
        const row = pick(p, productCols, { stock: p.stock === undefined ? undefined : Number(p.stock) || 0 });
        delete row.id;
        let id = local?.id || 0;
        if (local) {
          const sets = []; const params = [];
          for (const field of Object.keys(row)) {
            if (field === 'id' || row[field] === undefined) continue;
            sets.push(`${field}=?`); params.push(row[field]);
          }
          if (sets.length) {
            this.sql.exec(`UPDATE products SET ${sets.join(',')} WHERE id=?`, ...params, id);
            counts.products++;
          }
        } else {
          id = insert('products', row, productCols);
          if (id) { productByKey.set(key, this.one('SELECT * FROM products WHERE id=?', id)); counts.products++; }
        }
        if (id) productMap.set(Number(p.id), id);
        if (id && p.stock !== undefined && p.stock !== null) {
          const qty = Math.round((Number(p.stock) || 0) * 1000) / 1000;
          this.sql.exec('INSERT OR REPLACE INTO stock_levels(product_id,branch_id,qty) VALUES(?,?,?)', id, defaultBranchId, qty);
          this.syncStock(id);
        }
      }

      // Branches keep the shared ids; newer edits win and stale copies do not.
      for (const b of arr('branches')) {
        if (b.id == null) continue;
        const id = Number(b.id);
        const existing = this.one('SELECT * FROM branches WHERE id=?', id);
        const incomingAt = Number(b.updated_at) || 0;
        if (existing && incomingAt < (Number(existing.updated_at) || 0)) continue;
        const createdAt = Number(b.created_at) || Number(existing?.created_at) || Date.now();
        if (existing) {
          this.sql.exec('UPDATE branches SET name=?,phone=?,address=?,active=?,created_at=?,updated_at=? WHERE id=?',
            String(b.name || existing.name || 'Branch'), String(b.phone || ''), String(b.address || ''), b.active === 0 ? 0 : 1, createdAt, incomingAt, id);
        } else {
          this.sql.exec('INSERT INTO branches(id,name,phone,address,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
            id, String(b.name || 'Branch'), String(b.phone || ''), String(b.address || ''), b.active === 0 ? 0 : 1, createdAt, incomingAt);
        }
      }

      // Sales: skip invoices already here (by uuid or offline reference).
      // If two devices made the same invoice number offline, both use the same
      // winner rule as the shared copy, so both end up with the same numbers.
      const saleCols = cols('sales');
      const incomingSales = arr('sales');
      const saleKey = (s) => (s.uuid ? `u:${s.uuid}` : (s.client_ref ? `r:${s.client_ref}` : `n:${s.number}|${s.ts}`));
      const localSales = this.all('SELECT id,uuid,client_ref,number,ts FROM sales');
      const localById = new Map(localSales.map((s) => [s.id, s]));
      const localByKey = new Map();
      const saleNumberOwner = new Map();
      for (const s of localSales) {
        if (s.uuid) localByKey.set(`u:${s.uuid}`, s.id);
        if (s.client_ref) localByKey.set(`r:${s.client_ref}`, s.id);
        if (s.number) saleNumberOwner.set(String(s.number), { id: s.id, key: syncedRecordKey(s) });
      }
      let maxSeq = Number(this.getSetting('sequence')) || 0;
      let maxPurchaseSeq = Number(this.getSetting('purchase_sequence')) || 0;
      let maxReturnSeq = Number(this.getSetting('return_sequence')) || 0;
      const saleMap = new Map();
      const newSaleIds = new Set();
      for (const s of incomingSales) {
        const key = saleKey(s);
        const existingId = localByKey.get(key) || (s.client_ref ? localByKey.get(`r:${s.client_ref}`) : null);
        if (existingId) {
          saleMap.set(s.id, existingId);
          // Adopt the shared number when it changed after a clash on another device.
          const own = localById.get(existingId);
          const incomingNumber = String(s.number || '').trim();
          if (own && incomingNumber && incomingNumber !== own.number) {
            const holder = saleNumberOwner.get(incomingNumber);
            if (!holder || holder.id === existingId) {
              if (own.number) saleNumberOwner.delete(String(own.number));
              this.sql.exec('UPDATE sales SET number=? WHERE id=?', incomingNumber, existingId);
              own.number = incomingNumber;
              saleNumberOwner.set(incomingNumber, { id: existingId, key: syncedRecordKey(own) });
            }
          }
          continue;
        }
        if (!s.uuid && !s.number) continue;
        let number = String(s.number || '').trim() || `SYNC-${Date.now()}`;
        const holder = saleNumberOwner.get(number);
        if (holder) {
          const incomingKey = syncedRecordKey(s);
          if (incomingKey < holder.key) {
            const otherTaken = new Set(saleNumberOwner.keys());
            const moved = uniqueSyncedNumber(number, holder.key, otherTaken);
            const ownerRow = localById.get(holder.id);
            this.sql.exec('UPDATE sales SET number=? WHERE id=?', moved, holder.id);
            if (ownerRow) ownerRow.number = moved;
            saleNumberOwner.delete(number); saleNumberOwner.set(moved, holder);
          } else {
            number = uniqueSyncedNumber(number, incomingKey, new Set(saleNumberOwner.keys()));
          }
        }
        const row = pick(s, saleCols);
        delete row.id;
        row.number = number;
        row.uuid = String(s.uuid || row.uuid || uuid());
        row.ts = Number(row.ts) || Date.now();
        row.status = row.status || 'completed';
        row.kind = row.kind || 'sale';
        row.branch_id = Number(row.branch_id) || 1;
        row.session_id = null;
        row.customer_id = s.customer_id != null ? (customerMap.get(s.customer_id) ?? null) : null;
        for (const [field, fallback] of [['cashier', ''], ['employee', ''], ['payment', 'cash'], ['gross', 0], ['discount', 0], ['total', 0], ['net', 0], ['vat', 0], ['prev_hash', ''], ['hash', ''], ['qr', ''], ['iso', ''], ['hijri', ''], ['paid', 0], ['change_due', 0], ['note', '']]) {
          if (row[field] === undefined) row[field] = fallback;
        }
        let id = 0;
        try { id = insert('sales', row, saleCols); } catch { id = 0; }
        if (!id) continue;
        localByKey.set(`u:${row.uuid}`, id);
        if (row.client_ref) localByKey.set(`r:${row.client_ref}`, id);
        localById.set(id, { id, uuid: row.uuid, client_ref: row.client_ref || '', number, ts: row.ts });
        saleNumberOwner.set(number, { id, key: syncedRecordKey(row) });
        saleMap.set(s.id, id); newSaleIds.add(id); counts.sales++;
        const digits = /(\d+)\s*$/.exec(number);
        if (digits) maxSeq = Math.max(maxSeq, Number(digits[1]));
      }
      // Foreign sale lines keep the local product id only when the same product
      // exists here (matched by barcode or name), so refunds move the right stock.
      // Otherwise the line has no product id and is refunded by its row index.
      const localProductId = (raw) => {
        const id = productMap.get(Number(raw));
        return Number.isInteger(id) && id > 0 ? id : null;
      };
      const itemCols = cols('sale_items');
      for (const si of arr('sale_items')) {
        const saleId = saleMap.get(si.sale_id);
        if (!saleId || !newSaleIds.has(saleId)) continue;
        const row = pick(si, itemCols, { sale_id: saleId, product_id: localProductId(si.product_id) });
        delete row.id;
        if (insert('sale_items', row, itemCols)) counts.sale_items++;
      }
      const paymentCols = cols('payments');
      for (const p of arr('payments')) {
        const saleId = saleMap.get(p.sale_id);
        if (!saleId || !newSaleIds.has(saleId)) continue;
        const row = pick(p, paymentCols, { sale_id: saleId });
        delete row.id;
        if (insert('payments', row, paymentCols)) counts.payments++;
      }

      // Returns and their items.
      const returnCols = cols('returns');
      const returnItemCols = cols('return_items');
      const cloudSaleUuid = new Map(incomingSales.map((s) => [s.id, s.uuid || '']));
      const localSaleUuid = new Map(this.all('SELECT id,uuid FROM sales').map((x) => [x.id, x.uuid || '']));
      const returnKey = (r, saleUuid) => (r.uuid ? `u:${r.uuid}` : `s:${saleUuid || ''}|${r.number}|${r.ts}|${r.total}|${r.refund_method}`);
      const localReturns = this.all('SELECT * FROM returns');
      const localReturnById = new Map(localReturns.map((r) => [r.id, r]));
      const localReturnByKey = new Map(localReturns.map((r) => [returnKey(r, localSaleUuid.get(r.sale_id)), r.id]));
      const returnNumberOwner = new Map();
      for (const r of localReturns) if (r.number) returnNumberOwner.set(String(r.number), { id: r.id, key: syncedRecordKey(r) });
      const returnMap = new Map();
      const newReturnIds = new Set();
      for (const r of arr('returns')) {
        const key = returnKey(r, cloudSaleUuid.get(r.sale_id));
        const existingReturn = localReturnByKey.get(key);
        if (existingReturn) {
          returnMap.set(r.id, existingReturn);
          const own = localReturnById.get(existingReturn);
          const incomingNumber = String(r.number || '').trim();
          if (own && incomingNumber && incomingNumber !== own.number) {
            const holder = returnNumberOwner.get(incomingNumber);
            if (!holder || holder.id === existingReturn) {
              if (own.number) returnNumberOwner.delete(String(own.number));
              this.sql.exec('UPDATE returns SET number=? WHERE id=?', incomingNumber, existingReturn);
              own.number = incomingNumber;
              returnNumberOwner.set(incomingNumber, { id: existingReturn, key: syncedRecordKey(own) });
            }
          }
          continue;
        }
        const saleId = r.sale_id != null ? saleMap.get(r.sale_id) : null;
        let number = String(r.number || '').trim() || `RET-${Date.now()}`;
        const holder = returnNumberOwner.get(number);
        if (holder) {
          const incomingKey = syncedRecordKey(r);
          if (incomingKey < holder.key) {
            const otherTaken = new Set(returnNumberOwner.keys());
            const moved = uniqueSyncedNumber(number, holder.key, otherTaken);
            const ownerRow = localReturnById.get(holder.id);
            this.sql.exec('UPDATE returns SET number=? WHERE id=?', moved, holder.id);
            if (ownerRow) ownerRow.number = moved;
            returnNumberOwner.delete(number); returnNumberOwner.set(moved, holder);
          } else {
            number = uniqueSyncedNumber(number, incomingKey, new Set(returnNumberOwner.keys()));
          }
        }
        const row = pick(r, returnCols, { number, sale_id: saleId ?? null, session_id: null, customer_id: r.customer_id != null ? (customerMap.get(r.customer_id) ?? null) : null });
        delete row.id;
        const id = insert('returns', row, returnCols);
        if (!id) continue;
        localReturnById.set(id, { id, ...row });
        returnNumberOwner.set(number, { id, key: syncedRecordKey(row) });
        localReturnByKey.set(key, id); returnMap.set(r.id, id); newReturnIds.add(id); counts.returns++;
        const returnDigits = /(\d+)\s*$/.exec(String(r?.number || ''));
        if (returnDigits) maxReturnSeq = Math.max(maxReturnSeq, Number(returnDigits[1]));
      }
      for (const ri of arr('return_items')) {
        const returnId = returnMap.get(ri.return_id);
        if (!returnId || !newReturnIds.has(returnId)) continue;
        const row = pick(ri, returnItemCols, { return_id: returnId, product_id: localProductId(ri.product_id) });
        delete row.id;
        insert('return_items', row, returnItemCols);
      }

      // Purchases and their rows.
      const purchaseCols = cols('purchases');
      const purchaseItemCols = cols('purchase_items');
      const purchasePaymentCols = cols('purchase_payments');
      const purchaseKey = (p) => `p:${String(p.number || '')}|${p.ts}|${p.total}|${p.supplier_id || ''}`;
      const localPurchaseByKey = new Map(this.all('SELECT * FROM purchases').map((p) => [purchaseKey(p), p.id]));
      const purchaseMap = new Map();
      const newPurchaseIds = new Set();
      for (const p of arr('purchases')) {
        const key = purchaseKey(p);
        if (localPurchaseByKey.has(key)) { purchaseMap.set(p.id, localPurchaseByKey.get(key)); continue; }
        const row = pick(p, purchaseCols, { supplier_id: p.supplier_id != null ? (supplierMap.get(p.supplier_id) ?? null) : null });
        delete row.id;
        const id = insert('purchases', row, purchaseCols);
        if (!id) continue;
        localPurchaseByKey.set(key, id); purchaseMap.set(p.id, id); newPurchaseIds.add(id); counts.purchases++;
        const purchaseDigits = /(\d+)\s*$/.exec(String(p?.number || ''));
        if (purchaseDigits) maxPurchaseSeq = Math.max(maxPurchaseSeq, Number(purchaseDigits[1]));
      }
      for (const pi of arr('purchase_items')) {
        const purchaseId = purchaseMap.get(pi.purchase_id);
        if (!purchaseId || !newPurchaseIds.has(purchaseId)) continue;
        const row = pick(pi, purchaseItemCols, { purchase_id: purchaseId, product_id: null });
        delete row.id;
        insert('purchase_items', row, purchaseItemCols);
      }
      for (const pp of arr('purchase_payments')) {
        const purchaseId = purchaseMap.get(pp.purchase_id);
        if (!purchaseId || !newPurchaseIds.has(purchaseId)) continue;
        const row = pick(pp, purchasePaymentCols, { purchase_id: purchaseId });
        delete row.id;
        insert('purchase_payments', row, purchasePaymentCols);
      }

      // Expenses: add missing rows only.
      const expenseCols = cols('expenses');
      const expenseKey = (e) => `${e.ts}|${String(e.name || '')}|${e.amount}|${String(e.employee || '')}|${e.branch_id || 1}`;
      const expenseKeys = new Set(this.all('SELECT * FROM expenses').map(expenseKey));
      for (const e of arr('expenses')) {
        const key = expenseKey(e);
        if (expenseKeys.has(key)) continue;
        const row = pick(e, expenseCols, { session_id: null });
        delete row.id;
        if (insert('expenses', row, expenseCols)) { expenseKeys.add(key); counts.expenses++; }
      }

      // Store settings: keep this device's own values when it has them, and
      // fill missing keys from the shared copy. The live store settings are
      // pulled separately, so an old shared copy cannot roll back a new change.
      const settings = data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings) ? data.settings : null;
      if (settings) {
        for (const key of ['seller', 'store', 'receipt', 'alerts']) {
          if (settings[key] && typeof settings[key] === 'object' && !Array.isArray(settings[key])) {
            const current = this.getSetting(key) || {};
            const merged = { ...(DEFAULT_SETTINGS[key] || {}), ...settings[key], ...current };
            for (const field of Object.keys(settings[key])) {
              const saved = current[field];
              if ((saved === undefined || saved === null || saved === '') && settings[key][field] !== undefined) merged[field] = settings[key][field];
            }
            this.setSetting(key, merged);
          }
        }
        if (!this.getSetting('prefix') && typeof settings.prefix === 'string' && settings.prefix.trim()) this.setSetting('prefix', settings.prefix.trim().slice(0, 12));
        const seq = Number(settings.sequence) || 0;
        if (seq > maxSeq) maxSeq = seq;
        const pseq = Number(settings.purchase_sequence) || 0;
        if (pseq > maxPurchaseSeq) maxPurchaseSeq = pseq;
        const rseq = Number(settings.return_sequence) || 0;
        if (rseq > maxReturnSeq) maxReturnSeq = rseq;
      }
      if (maxSeq > (Number(this.getSetting('sequence')) || 0)) this.setSetting('sequence', maxSeq);
      if (maxPurchaseSeq > (Number(this.getSetting('purchase_sequence')) || 0)) this.setSetting('purchase_sequence', maxPurchaseSeq);
      if (maxReturnSeq > (Number(this.getSetting('return_sequence')) || 0)) this.setSetting('return_sequence', maxReturnSeq);
    });
    return counts;
  }
  adminDecide(id, approve) {
    const req = this.one("SELECT * FROM change_requests WHERE id=? AND status='pending'", Number(id));
    if (!req) throw { status: 404, code: 'not_found', message: 'Request not found or already decided.' };
    if (!approve) {
      if (req.kind === 'restore') this.sql.exec('DELETE FROM pending_restores WHERE request_id=?', req.id);
      if (req.kind === 'device_add') this.sql.exec("UPDATE devices SET status='rejected', note=? WHERE id=?", 'rejected by platform admin', req.target_id);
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
        const used = this.one('SELECT COUNT(*) AS n FROM sale_items WHERE product_id=?', target).n;
        if (used) this.sql.exec('UPDATE products SET active=0 WHERE id=?', target);
        else {
          this.sql.exec('DELETE FROM products WHERE id=?', target);
          this.sql.exec('DELETE FROM stock_levels WHERE product_id=?', target);
        }
      } else if (req.kind === 'delete_customer') {
        this.sql.exec('UPDATE customers SET active=0 WHERE id=?', target);
      } else if (req.kind === 'delete_employee') {
        this.sql.exec('UPDATE employees SET active=0 WHERE id=?', target);
        this.sql.exec('DELETE FROM sessions WHERE employee_id=?', target);
      } else if (req.kind === 'delete_expense') {
        const expense = this.one('SELECT * FROM expenses WHERE id=?', target);
        this.sql.exec('DELETE FROM expenses WHERE id=?', target);
        // Removing a cash expense takes its cash move out too, so the register stays correct.
        if (expense?.payment === 'cash') this.sql.exec('DELETE FROM cash_moves WHERE ref=?', `expense:${expense.id}`);
      } else if (req.kind === 'reset_account') {
        for (const table of ['sale_items', 'payments', 'sales', 'return_items', 'returns', 'purchase_items', 'purchase_payments',
          'purchases', 'expenses', 'stock_moves', 'stock_levels', 'products', 'customers', 'suppliers', 'cash_moves',
          'cash_sessions', 'cash_handovers', 'settlements', 'alerts', 'held_carts', 'cloud_summaries', 'cloud_summary_devices', 'summary_sends', 'summary_device_sends', 'devices', 'cloud_data'])
          this.sql.exec(`DELETE FROM ${table}`);
      } else if (req.kind === 'device_add') {
        this.sql.exec("UPDATE devices SET status='approved', approved_at=?, note=? WHERE id=?", Date.now(), 'approved by platform admin', target);
      }
      this.sql.exec("UPDATE change_requests SET status='approved', decided_at=? WHERE id=?", Date.now(), req.id);
    });
    return { ok: true, status: 'approved' };
  }
  async adminDeleteAccount() {
    // deleteAll clears the Durable Object KV store. SQLite tables must be dropped
    // separately, or products, sales, settings and backups stay on disk.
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
    return { ok: true, dropped: tables.length };
  }
  async adminClearProducts() {
    const before = this.one('SELECT COUNT(*) AS n FROM products').n || 0;
    this.ctx.storage.transactionSync(() => {
      for (const table of ['sale_items', 'purchase_items', 'held_carts', 'stock_moves', 'stock_levels', 'products']) {
        try { this.sql.exec(`DELETE FROM ${table}`); } catch { /* table may not exist yet */ }
      }
      this.setSetting('starter_catalog_seed', null);
    });
    this.audit({ name: 'platform-admin' }, 'products.clear', 'product', 0, { removed: before });
    return { ok: true, removed: before };
  }
  async adminResetAccount() {
    const tables = ['sale_items', 'payments', 'sales', 'return_items', 'returns', 'purchase_items', 'purchase_payments',
      'purchases', 'expenses', 'stock_moves', 'stock_levels', 'products', 'customers', 'suppliers', 'cash_moves',
      'cash_sessions', 'cash_handovers', 'settlements', 'alerts', 'held_carts', 'print_jobs', 'cloud_summaries',
      'cloud_summary_devices', 'summary_sends', 'summary_device_sends', 'devices', 'cloud_data'];
    const removed = {};
    this.ctx.storage.transactionSync(() => {
      for (const table of tables) {
        let n = 0;
        try {
          n = this.one(`SELECT COUNT(*) AS n FROM ${table}`).n || 0;
          this.sql.exec(`DELETE FROM ${table}`);
        } catch { n = 0; }
        if (n) removed[table] = n;
      }
      for (const key of ['sequence', 'purchase_sequence', 'return_sequence']) this.setSetting(key, 0);
      this.setSetting('starter_catalog_seed', null);
    });
    this.audit({ name: 'platform-admin' }, 'account.reset', 'store', 0, removed);
    return { ok: true, removed };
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
      this.sql.exec('INSERT OR REPLACE INTO rate_limits(key,n,reset) VALUES(?,1,?)', key, now + windowMs);
    }
    return true;
  }
  clientIp(request) { return request.headers.get('cf-connecting-ip') || 'local'; }

  sessionToken(request) {
    const cookie = request.headers.get('cookie') || '';
    const fromCookie = /pos_sid=([a-f0-9]{64})/.exec(cookie)?.[1];
    if (fromCookie) return fromCookie;
    // The Android app runs this worker inside its WebView. Browsers drop the
    // Cookie header from a Request made in the page, so the app sends its
    // local session in x-pos-session. Online stores never accept this header.
    if (this.env.LOCAL_POS === '1') {
      const local = request.headers.get('x-pos-session') || '';
      if (/^[a-f0-9]{64}$/.test(local)) return local;
    }
    return '';
  }
  async sessionUser(request) {
    const token = this.sessionToken(request);
    if (!token) return null;
    const row = this.one('SELECT * FROM sessions WHERE token_hash=? AND expires_at>?', await sha(token), Date.now());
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
    try {
      if (!this.withinApiLimit(request)) {
        const body = { error: { code: 'busy', message: 'The server has a lot of requests now. Wait a minute and try again.' } };
        return json(body, 429, { 'retry-after': '60' });
      }
      return secureResponse(await this.route(request, url, path));
    } catch (error) {
      if (error && typeof error.status === 'number') return secureResponse(bad(error.status, error.code, error.message));
      console.error('Request failed', request.method, path, error);
      return secureResponse(bad(500, 'server_error', 'Something went wrong. Try again.'));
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

  async route(request, url, path) {
    const method = request.method;
    const readOnlyOnline = this.isReadOnlyOnline(request);
    if (readOnlyOnline && !onlineReadOnlyAllowed(method, path))
      throw { status: 403, code: 'online_readonly', message: 'This store runs on the SnS PoS Windows app. The online page is for viewing sales only.' };
    if (readOnlyOnline && READONLY_OWNER.some((re) => re.test(path))) {
      const user = await this.requireUser(request, 'reports.view');
      if (user.employeeId)
        throw { status: 403, code: 'owner_only', message: 'Only the store owner can see sales on the online page.' };
    }
    // Accounts are created only by the platform admin. Public setup is closed.
    if (method === 'POST' && path === '/api/setup') {
      throw { status: 403, code: 'setup_disabled', message: 'Account creation is disabled. Sign in with the account the platform admin created.' };
    }
    // Break-glass password reset. Only exists while a RESET_KEY secret is set on the Worker.
    if (method === 'POST' && path === '/api/reset') {
      assertSameOrigin(request);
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
      assertSameOrigin(request);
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
          else if (looksLikeEmail && !accountEmail && this.env.ANDROID !== '1' && (await ownerPasswordOk())) {
            // Old accounts created before emails existed: accept the password once,
            // so the owner can still get in and set an email in Settings.
            ok = true;
          }
        }
      } else {
        // PIN only: an employee can sign in with only their PIN on a shared
        // computer. Owner password-only login still works when no email is set.
        const staff = this.all("SELECT * FROM employees WHERE active=1 AND pin_hash<>'' ORDER BY id");
        for (const row of staff) {
          if (await this.verifyPassword(secret, row.pin_hash)) { employee = row; ok = true; break; }
        }
        if (!ok) {
          if (text(account?.email)) {
            // Once an email is on file it is part of the owner sign-in.
            throw { status: 401, code: 'bad_credentials', message: 'PIN or password is not correct.' };
          }
          if (this.env.ANDROID !== '1') ok = await ownerPasswordOk();
        }
      }
      if (!ok) throw {
        status: 401, code: 'bad_credentials',
        message: employee ? 'PIN is not correct.' : 'Email or password is not correct.',
      };
      const token = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
      const csrf = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
      // The Windows app connects as the owner of a read-only store and sends the
      // end-of-day totals without a person at the keyboard. Give that connection
      // a long session so the nightly sync does not stop after 12 hours.
      const desktopSync = body.desktop === true && !employee;
      const sessionMs = desktopSync ? 365 * 24 * 3600_000 : 12 * 3600_000;
      this.sql.exec('INSERT INTO sessions(token_hash,csrf,expires_at,employee_id,role) VALUES(?,?,?,?,?)',
        await sha(token), csrf, Date.now() + sessionMs, employee?.id || null, employee?.role || 'owner');
      this.sql.exec('DELETE FROM sessions WHERE expires_at<?', Date.now());
      const secure = url.protocol === 'https:' ? ' Secure;' : '';
      return json({ ok: true, csrf, employee: employee ? { id: employee.id, name: employee.name, role: employee.role } : null },
        200, { 'set-cookie': `pos_sid=${token}; Path=/; HttpOnly;${secure} SameSite=Lax; Max-Age=${Math.floor(sessionMs / 1000)}` });
    }
    if (method === 'POST' && path === '/api/devices/request') {
      const user = await this.requireUser(request);
      if (user.employeeId) throw { status: 403, code: 'owner_only', message: 'Only the store owner can add a computer.' };
      const body = await this.readBody(request);
      return json(this.requestDevice({ device_id: body.device_id, name: body.name }));
    }
    if (method === 'GET' && path === '/api/devices/status') {
      const user = await this.requireUser(request);
      if (user.employeeId) throw { status: 403, code: 'owner_only', message: 'Only the store owner can view computers.' };
      return json(this.deviceStatus(url.searchParams.get('device_id')));
    }
    if (method === 'POST' && path === '/api/logout') {
      assertSameOrigin(request);
      const token = this.sessionToken(request);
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
      const productCount = this.one('SELECT COUNT(*) AS n FROM products').n || 0;
      const fresh = !readOnlyOnline && !!user && !this.getSetting('onboarding_done')
        && !productCount
        && !this.one('SELECT COUNT(*) AS n FROM sales').n
        && !this.one('SELECT COUNT(*) AS n FROM cloud_summaries').n;
      let businessCategory = '';
      try { businessCategory = decodeURIComponent(request.headers.get('x-tenant-category') || ''); } catch { businessCategory = ''; }
      if (!businessCategory) businessCategory = (this.getSetting('tenant_meta') || {}).category || '';
      return json({
        needsSetup: false,
        needsEnrolment: this.env.LOCAL_POS === '1' && (!this.hasAccount() || (this.env.ANDROID === '1' && !String((this.getSetting('account') || {}).email || '').trim())),
        invitedEmail: '',
        needsOnboarding: fresh,
        authed: !!user,
        businessCategory,
        needsDesktop: needsDesktopApp(businessCategory, productCount),
        onlineReadOnly: readOnlyOnline,
        onlineOptions: this.onlineOptions(request),
        features: raw === null ? null : raw.split(',').filter(Boolean),
        subscription,
        csrf: user?.csrf || '',
        user: user ? {
          name: user.name, role: user.role, permissions: user.permissions,
          employeeId: user.employeeId, branchId: user.branchId,
        } : null,
        branches: user ? (user.branchId
          ? this.all('SELECT id,name,active FROM branches WHERE id=? ORDER BY id', user.branchId)
          : this.all('SELECT id,name,active FROM branches ORDER BY id')) : [],
        employees: user ? (user.branchId
          ? this.all('SELECT id,name,role,branch_id FROM employees WHERE active=1 AND branch_id=? ORDER BY name', user.branchId)
          : this.all('SELECT id,name,role,branch_id FROM employees WHERE active=1 ORDER BY name')) : [],
      });
    }

    if (path === '/api/products/import' && method === 'POST') {
      const importer = await this.requireUser(request, 'products.manage');
      const body = await this.readBody(request);
      const maxImport = this.env.LOCAL_POS === '1' ? 25000 : 3000;
      if (!Array.isArray(body.products) || !body.products.length || body.products.length > maxImport)
        throw { status: this.env.LOCAL_POS === '1' ? 400 : 413, code: this.env.LOCAL_POS === '1' ? 'invalid' : 'busy', message: this.env.LOCAL_POS === '1' ? 'Send between 1 and 25000 products.' : 'This catalogue is large for the online version. Use the SnS PoS Windows app for large imports.' };
      const branch = this.branchFor(importer, body.branch_id);
      // Stock numbers in the file apply to new products only. Existing products
      // keep the stock already counted unless the caller confirms replacement.
      const replaceStock = body.replace_stock === true;
      const result = this.ctx.storage.transactionSync(() => {
        let inserted = 0, updated = 0, stockKept = 0, stockReplaced = 0;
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
          const existing = barcode ? this.one('SELECT * FROM products WHERE barcode=?', barcode) : null;
          if (existing) {
            const stock = replaceStock ? product.stock : existing.stock;
            this.sql.exec(`UPDATE products SET name_ar=?,name_en=?,category=?,sku=?,barcode=?,unit=?,price=?,cost=?,stock=?,low_stock=?,
              expiry=?,stop_sale=?,note=?,description=?,discount=?,tax=?,active=?,sort=? WHERE id=?`,
              product.name_ar, product.name_en, product.category, product.sku || existing.sku || '', product.barcode, product.unit, product.price, product.cost, stock, product.low_stock,
              product.expiry, product.stop_sale, product.note, product.description || existing.description || '', product.discount, product.tax, product.active, product.sort, existing.id);
            if (replaceStock) {
              this.setStock(existing.id, branch.id, product.stock, { kind: 'import', employee: importer.name, note: 'import stock replace' });
              stockReplaced++;
            } else {
              stockKept++;
            }
            updated++;
          } else {
            const newId = this.run(`INSERT INTO products(name_ar,name_en,category,sku,barcode,unit,price,cost,stock,low_stock,expiry,stop_sale,note,description,discount,tax,active,sort)
              VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
              product.name_ar, product.name_en, product.category, product.sku, product.barcode, product.unit, product.price, product.cost, product.stock, product.low_stock,
              product.expiry, product.stop_sale, product.note, product.description, product.discount, product.tax, product.active, product.sort);
            this.setStock(newId, branch.id, product.stock, { kind: 'import', employee: importer.name });
            inserted++;
          }
        }
        this.audit(importer, 'products.import', 'product', 0, { inserted, updated, stock_kept: stockKept, stock_replaced: stockReplaced, branch: branch.id }, branch.id);
        return { inserted, updated, stock_kept: stockKept, stock_replaced: stockReplaced };
      });
      return json({ ok: true, ...result });
    }

    if (path === '/api/products') {
      const user = await this.requireUser(request);
      if (method === 'GET') {
        const branch = this.branchFor(user, url.searchParams.get('branch'));
        const total = this.one('SELECT COUNT(*) AS n FROM products').n || 0;
        const cap = this.env.LOCAL_POS === '1' ? 100000 : 2000;
        const rows = this.all(`SELECT p.*, COALESCE(sl.qty, 0) AS branch_stock
          FROM products p LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=?
          ORDER BY p.active DESC, p.sort, p.id LIMIT ?`, branch.id, cap);
        return json({
          branch, total, truncated: total > rows.length, products: rows.map((p) => {
            const { branch_stock, ...product } = p;
            return { ...product, stock_total: p.stock, stock: branch_stock };
          }),
        });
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
        if (product.barcode && this.one('SELECT id FROM products WHERE barcode=?', product.barcode))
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
        this.audit(user, 'product.create', 'product', id, product.name_en, branch.id);
        return json({ product: this.one('SELECT * FROM products WHERE id=?', id) }, 201);
      }
    }
    const productMatch = /^\/api\/products\/(\d+)$/.exec(path);
    if (productMatch) {
      const id = Number(productMatch[1]);
      const existing = this.one('SELECT * FROM products WHERE id=?', id);
      if (!existing) throw { status: 404, code: 'not_found', message: 'Product not found.' };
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
        if (next.barcode && this.one('SELECT id FROM products WHERE barcode=? AND id<>?', next.barcode, id))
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
        this.audit(user, 'product.update', 'product', id, next.name_en, branch.id);
        return json({ product: this.one('SELECT * FROM products WHERE id=?', id) });
      }
      if (method === 'DELETE') {
        const user = await this.requireUser(request, 'products.manage');
        const used = this.one('SELECT COUNT(*) AS n FROM sale_items WHERE product_id=?', id).n;
        if (used) {
          this.sql.exec('UPDATE products SET active=0 WHERE id=?', id);
          this.audit(user, 'product.archive', 'product', id, existing.name_en);
          return json({ ok: true, archived: true });
        }
        this.sql.exec('DELETE FROM products WHERE id=?', id);
        this.sql.exec('DELETE FROM stock_levels WHERE product_id=?', id);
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
      const next = body.absolute ? Math.max(0, delta) : Math.max(0, current + delta);
      this.setStock(id, branch.id, next, {
        kind: body.reason === 'damaged' ? 'damaged' : 'adjust',
        note: this.vStr(body.note ?? '', 'note', { max: 200 }), employee: user.name,
      });
      this.audit(user, 'stock.adjust', 'product', id, { delta: next - current, reason: body.reason || 'adjust' }, branch.id);
      return json({ product: this.one('SELECT * FROM products WHERE id=?', id), stock: next });
    }
    if (path === '/api/settings') {
      const user = await this.requireUser(request);
      if (method === 'GET') {
        this.applyTenantName(request);
        const seller = { ...DEFAULT_SETTINGS.seller, ...this.getSetting('seller') };
        const store = { ...DEFAULT_SETTINGS.store, ...this.getSetting('store') };
        const receipt = this.receiptSettings();
        return json({
          settings: { seller, store, receipt, prefix: this.getSetting('prefix') || 'SNS', alerts: this.alertSettings() },
          branches: user.branchId
            ? this.all('SELECT id,name,phone,address,active FROM branches WHERE id=? ORDER BY id', user.branchId)
            : this.all('SELECT id,name,phone,address,active FROM branches ORDER BY id'),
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
          // The store name is managed by the platform administrator. It can be set
          // once during the first setup; later changes from the app are ignored.
          const requestedName = this.vStr(body.seller.name ?? current.name, 'seller.name', { max: 120, req: true });
          const sellerName = ['', 'SnS POS'].includes(String(current.name || '').trim()) ? requestedName : current.name;
          this.setSetting('seller', {
            name: sellerName,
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
            ...current,
            header_ar: this.vStr(r.header_ar ?? current.header_ar, 'header_ar', { max: 120 }),
            header_en: this.vStr(r.header_en ?? current.header_en, 'header_en', { max: 120 }),
            footer_ar: this.vStr(r.footer_ar ?? current.footer_ar, 'footer_ar', { max: 160 }),
            footer_en: this.vStr(r.footer_en ?? current.footer_en, 'footer_en', { max: 160 }),
            thank_you_ar: this.vStr(r.thank_you_ar ?? current.thank_you_ar ?? '', 'thank_you_ar', { max: 160 }),
            thank_you_en: this.vStr(r.thank_you_en ?? current.thank_you_en ?? '', 'thank_you_en', { max: 160 }),
            show_logo: r.show_logo ?? current.show_logo,
            width: ['80', '58', 'a4'].includes(r.width) ? r.width : current.width,
            font: ['s', 'm', 'l', 'xl', 'xxl'].includes(r.font) ? r.font : current.font,
            lang: ['auto', 'ar', 'en'].includes(r.lang) ? r.lang : current.lang,
            layout: ['classic', 'compact', 'modern'].includes(r.layout) ? r.layout : current.layout,
            logo_pos: ['center', 'start', 'end'].includes(r.logo_pos) ? r.logo_pos : current.logo_pos,
            align: ['center', 'start', 'end'].includes(r.align) ? r.align : current.align,
            cashier_pos: ['center', 'left', 'right'].includes(r.cashier_pos) ? r.cashier_pos : current.cashier_pos,
            spacing: ['tight', 'normal', 'wide'].includes(r.spacing) ? r.spacing : current.spacing,
            show_hijri: r.show_hijri ?? current.show_hijri,
            show_vat_lines: r.show_vat_lines ?? current.show_vat_lines,
            auto_print: r.auto_print ?? current.auto_print,
            show_cashier: r.show_cashier ?? current.show_cashier,
            show_customer: r.show_customer ?? current.show_customer,
            show_thank_you: r.show_thank_you ?? current.show_thank_you ?? true,
            thank_you_pos: ['left', 'center', 'right'].includes(r.thank_you_pos) ? r.thank_you_pos : (current.thank_you_pos || 'center'),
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
            ...Object.fromEntries(['margin_top', 'margin_right', 'margin_bottom', 'margin_left'].map((key) => {
              const n = Number(r[key] ?? current[key] ?? 0);
              return [key, Number.isFinite(n) ? Math.max(0, Math.min(20, Math.round(n * 10) / 10)) : 0];
            })),
          });
        }
        if (body.seller?.name) {
          // The first branch is created before the store has a name; keep it in step until the store is named.
          const savedName = String((this.getSetting('seller') || {}).name || '').slice(0, 120);
          const only = this.all('SELECT id,name FROM branches');
          if (savedName && only.length === 1 && ['SnS POS', 'Main branch'].includes(only[0].name))
            this.sql.exec('UPDATE branches SET name=?, updated_at=? WHERE id=?', savedName, Date.now(), only[0].id);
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
      // The sign-in email and password are managed by the platform administrator only.
      throw { status: 403, code: 'contact_admin', message: 'Contact the administrator to change the sign-in email or password.' };
    }

    if (path === '/api/sales') {
      await this.requireUser(request);
      if (method === 'GET') {
        const user = await this.requireUser(request, 'reports.view');
        const branch = this.branchFor(user, url.searchParams.get('branch'));
        const limit = Math.max(1, Math.min(Math.floor(Number(url.searchParams.get('limit')) || 50), 200));
        const from = Number(url.searchParams.get('from')) || 0;
        const to = Number(url.searchParams.get('to')) || 0;
        const conds = ['s.branch_id=?'];
        const params = [branch.id];
        if (from && to) { conds.push('s.ts BETWEEN ? AND ?'); params.push(from, to); }
        const sales = this.all(`SELECT s.id, s.number, s.ts, s.total, s.payment, s.cashier, s.status,
          (SELECT COALESCE(SUM(r.total),0) FROM returns r WHERE r.sale_id=s.id) AS refunded
          FROM sales s WHERE ${conds.join(' AND ')} ORDER BY s.id DESC LIMIT ?`, ...params, limit);
        return json({ sales });
      }
      if (method === 'POST') {
        const user = await this.requireUser(request, 'pos.use');
        return await this.checkout(request, user);
      }
    }
    const saleMatch = /^\/api\/sales\/(\d+)$/.exec(path);
    if (saleMatch && method === 'GET') {
      const user = await this.requireUser(request, 'reports.view');
      const sale = this.one('SELECT * FROM sales WHERE id=?', Number(saleMatch[1]));
      if (!sale) throw { status: 404, code: 'not_found', message: 'Sale not found.' };
      // A branch employee can only open a sale from their own branch.
      if (user.branchId) {
        const saleSession = sale.session_id ? this.one('SELECT branch_id FROM cash_sessions WHERE id=?', sale.session_id) : null;
        const saleBranch = saleSession?.branch_id || sale.branch_id || 1;
        if (Number(saleBranch) !== Number(user.branchId)) throw { status: 404, code: 'not_found', message: 'Sale not found.' };
      }
      return json({
        sale, items: this.all('SELECT * FROM sale_items WHERE sale_id=?', sale.id),
        payments: this.all('SELECT * FROM payments WHERE sale_id=?', sale.id),
        customer: sale.customer_id ? this.one('SELECT id,name,phone,tax_no FROM customers WHERE id=?', sale.customer_id) : null,
        refunds: this.all('SELECT * FROM returns WHERE sale_id=? ORDER BY id DESC', sale.id),
        return_items: this.all('SELECT * FROM return_items WHERE return_id IN (SELECT id FROM returns WHERE sale_id=?) ORDER BY id', sale.id),
        refunded: Number(this.one('SELECT COALESCE(SUM(total),0) AS n FROM returns WHERE sale_id=?', sale.id)?.n || 0),
      });
    }
    const voidMatch = /^\/api\/sales\/(\d+)\/void$/.exec(path);
    if (voidMatch && method === 'POST') {
      const user = await this.requireUser(request, 'sales.void');
      const sale = this.one('SELECT * FROM sales WHERE id=?', Number(voidMatch[1]));
      if (!sale) throw { status: 404, code: 'not_found', message: 'Sale not found.' };
      // A branch user can only void sales whose register session is in that branch.
      if (user.branchId) {
        const saleSession = sale.session_id ? this.one('SELECT branch_id FROM cash_sessions WHERE id=?', sale.session_id) : null;
        const saleBranch = saleSession?.branch_id || sale.branch_id || 1;
        if (Number(saleBranch) !== Number(user.branchId)) throw { status: 403, code: 'permission', message: 'You cannot void a sale from another branch.' };
      }
      if (sale.status === 'voided') throw { status: 409, code: 'already_void', message: 'Sale is already voided.' };
      // A refunded sale must not be voided too: stock, cash and credit would go back twice.
      if (this.one('SELECT COUNT(*) AS n FROM returns WHERE sale_id=?', sale.id).n > 0)
        throw { status: 409, code: 'has_returns', message: 'This sale has refunds and cannot be voided.' };
      this.ctx.storage.transactionSync(() => {
        this.sql.exec("UPDATE sales SET status='voided', voided_at=? WHERE id=?", Date.now(), sale.id);
        for (const item of this.all('SELECT * FROM sale_items WHERE sale_id=?', sale.id))
          if (item.product_id) this.adjustStock(item.product_id, sale.branch_id || 1, item.qty,
            { kind: 'void', ref: sale.number, employee: user.name });
        // A voided sale leaves the register summary by itself (only completed sales
        // count), so no extra cash move is added: that would take the item out twice.
        if (sale.customer_id && sale.payment === 'credit') this.sql.exec('UPDATE customers SET balance=balance-? WHERE id=?', sale.total, sale.customer_id);
      });
      this.audit(user, 'sale.void', 'sale', sale.id, { number: sale.number, total: sale.total }, sale.branch_id || 1);
      return json({ sale: this.one('SELECT * FROM sales WHERE id=?', sale.id) });
    }

    if (path === '/api/report' && method === 'GET') {
      const user = await this.requireUser(request, 'reports.view');
      const branch = this.branchFor(user, url.searchParams.get('branch'));
      const to = Number(url.searchParams.get('to')) || Date.now() + 1;
      const from = Number(url.searchParams.get('from')) || to - 24 * 3600_000;
      const sales = this.all("SELECT * FROM sales WHERE ts BETWEEN ? AND ? AND status='completed' AND branch_id=?", from, to, branch.id);
      const items = this.all(`SELECT si.* FROM sale_items si JOIN sales s ON s.id=si.sale_id
        WHERE s.ts BETWEEN ? AND ? AND s.status='completed' AND s.branch_id=? ORDER BY si.qty DESC`, from, to, branch.id);
      const totals = sales.reduce((acc, s) => ({
        count: acc.count + 1, gross: acc.gross + s.gross, discount: acc.discount + s.discount,
        total: acc.total + s.total, net: acc.net + s.net, vat: acc.vat + s.vat,
      }), { count: 0, gross: 0, discount: 0, total: 0, net: 0, vat: 0 });
      const returns = this.all('SELECT * FROM returns WHERE ts BETWEEN ? AND ? AND branch_id=?', from, to, branch.id);
      const returnsTotal = returns.reduce((sum, r) => sum + r.total, 0);
      const byPayment = {};
      for (const s of sales) byPayment[s.payment] = (byPayment[s.payment] || 0) + s.total;
      // Refunded money leaves the method it was paid back through.
      for (const r of returns) {
        const method = ['card', 'mada'].includes(r.refund_method) ? r.refund_method
          : (r.refund_method === 'account' ? 'credit' : (r.refund_method === 'cash' ? 'cash' : null));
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
      return json({ from, to, totals: { ...totals, returns: returnsTotal, netAfterReturns: totals.total - returnsTotal }, byPayment, top });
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
      // A restore request is only a duplicate when it carries the same backup file.
      const dup = kind === 'restore'
        ? this.one("SELECT r.id FROM change_requests r JOIN pending_restores p ON p.request_id=r.id WHERE r.status='pending' AND r.kind='restore' AND p.payload=? ORDER BY r.id LIMIT 1", restorePayload)
        : this.one("SELECT id FROM change_requests WHERE status='pending' AND kind=? AND COALESCE(target_id,0)=?", kind, targetId || 0);
      if (dup) return json({ ok: true, id: dup.id, duplicate: true });
      const id = this.run('INSERT INTO change_requests(ts,kind,target_id,label,requested_by) VALUES(?,?,?,?,?)',
        Date.now(), kind, targetId, label, user.name || 'owner');
      if (kind === 'restore') {
        this.sql.exec('INSERT OR REPLACE INTO pending_restores(request_id,payload,created_at) VALUES(?,?,?)',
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
      // The Windows desktop app has no platform admin to approve, so restore directly.
      if (this.env.LOCAL_POS !== '1' && (hasProducts || hasSales)) throw APPROVAL_REQUIRED;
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
          keyHex: bytesToHex(new Uint8Array(32).map((_, i) => Number((key.d >> BigInt((31 - i) * 8)) & BigInt(255)))),
          csrPem: csr.csrPem, csrB64: csr.csrB64,
          step: 'prepared', ccsid: null, compliance: null, pcsid: null,
          samples: null, icv: 0, pih: PIH_SEED,
        };
        this.setSetting('zatca', next);
        return json({ zatca: this.zatcaStatus(), csrPem: csr.csrPem });
      }
    }
    if (method === 'POST' && path === '/api/zatca/onboard') {
      await this.requireUser(request, 'settings.manage');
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
      await this.requireUser(request, 'settings.manage');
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
      await this.requireUser(request, 'settings.manage');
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
      const user = await this.requireUser(request, 'settings.manage');
      const sale = this.one('SELECT * FROM sales WHERE id=?', Number(xmlMatch[1]));
      if (sale && user.branchId && Number(sale.branch_id || 1) !== Number(user.branchId)) throw { status: 404, code: 'not_found', message: 'No ZATCA XML for this sale.' };
      if (!sale?.zatca_xml) throw { status: 404, code: 'not_found', message: 'No ZATCA XML for this sale.' };
      return new Response(sale.zatca_xml, { headers: { 'content-type': 'application/xml; charset=utf-8' } });
    }
    // ---------- dashboard ----------
    if (path === '/api/dashboard' && method === 'GET') {
      const user = await this.requireUser(request, 'reports.view');
      return json(this.dashboard(user, url, this.onlineOptions(request)));
    }

    if (path === '/api/insights' && method === 'GET') {
      const user = await this.requireUser(request, 'reports.view');
      if (user.branchId) throw { status: 403, code: 'permission', message: 'Smart Center is available to the store owner only.' };
      return json(buildInsights({ all: (q, ...a) => this.all(q, ...a), one: (q, ...a) => this.one(q, ...a) }, this.getSetting('automation') || {}));
    }
    if (path === '/api/employee-sales' && method === 'GET') {
      const user = await this.requireUser(request, 'reports.view');
      if (user.branchId) throw { status: 403, code: 'permission', message: 'Employee sales are available to the store owner only.' };
      const employee = String(url.searchParams.get('employee') || '').trim().slice(0, 100);
      const branchRaw = String(url.searchParams.get('branch') || '').trim();
      const branchId = /^\d+$/.test(branchRaw) ? Number(branchRaw) : 0;
      const dayRaw = String(url.searchParams.get('day') || '').trim();
      const day = /^\d{4}-\d{2}-\d{2}$/.test(dayRaw) ? dayRaw : '';
      const fromRaw = String(url.searchParams.get('from') || '').trim();
      const from = /^\d{4}-\d{2}-\d{2}$/.test(fromRaw) ? fromRaw : '';
      const toRaw = String(url.searchParams.get('to') || '').trim();
      const to = /^\d{4}-\d{2}-\d{2}$/.test(toRaw) ? toRaw : '';
      return json(buildEmployeeSales({ all: (q, ...a) => this.all(q, ...a), one: (q, ...a) => this.one(q, ...a) }, { employee, branchId, day, from, to }));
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
      const user = await this.requireUser(request, 'reports.view');
      if (user.branchId) throw { status: 403, code: 'permission', message: 'Smart Center is available to the store owner only.' };
      const body = await this.readBody(request);
      const q = this.vStr(body.question ?? '', 'question', { max: 200, req: true });
      return json(askAssistant({ all: (qq, ...a) => this.all(qq, ...a), one: (qq, ...a) => this.one(qq, ...a) }, q, body.lang === 'en' ? 'en' : 'ar'));
    }
    if (path === '/api/settlements' && method === 'PUT') {
      const user = await this.requireUser(request, 'register.close');
      if (user.branchId) throw { status: 403, code: 'permission', message: 'Card settlement is available to the store owner only.' };
      const body = await this.readBody(request);
      const day = String(body.day || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw { status: 400, code: 'invalid', message: 'Choose a valid day.' };
      const amount = this.vInt(body.amount, 'amount', { min: 0, max: 1_000_000_000 });
      // Keep the note of an existing day; only the amount changes.
      this.sql.exec("INSERT OR IGNORE INTO settlements(day,method,amount) VALUES(?, 'card', ?)", day, amount);
      this.sql.exec("UPDATE settlements SET amount=? WHERE day=? AND method='card'", amount, day);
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
        // A cashier can add a customer at the till, but cannot set a credit limit.
        if (!user.permissions.includes('customers.balance') && !user.permissions.includes('products.manage')) body.credit_limit = 0;
        const c = this.customerFields(body, {});
        const id = this.run('INSERT INTO customers(name,phone,email,address,tax_no,note,balance,credit_limit,active,created_at) VALUES(?,?,?,?,?,?,?,?,1,?)',
          c.name, c.phone, c.email, c.address, c.tax_no, c.note, 0, c.credit_limit, Date.now());
        this.audit(user, 'customer.create', 'customer', id, c.name, this.branchFor(user).id);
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
        const branchId = Number(user.branchId) || 0;
        const sales = branchId
          ? this.all('SELECT id,number,ts,total,payment,status FROM sales WHERE customer_id=? AND branch_id=? ORDER BY id DESC LIMIT 50', id, branchId)
          : this.all('SELECT id,number,ts,total,payment,status FROM sales WHERE customer_id=? ORDER BY id DESC LIMIT 50', id);
        const returns = branchId
          ? this.all('SELECT id,number,ts,total,refund_method FROM returns WHERE customer_id=? AND branch_id=? ORDER BY id DESC LIMIT 50', id, branchId)
          : this.all('SELECT id,number,ts,total,refund_method FROM returns WHERE customer_id=? ORDER BY id DESC LIMIT 50', id);
        return json({ customer: existing, sales, returns });
      }
      if (method === 'PUT') {
        if (!user.permissions.includes('customers.balance') && !user.permissions.includes('products.manage'))
          throw { status: 403, code: 'permission', message: 'You do not have permission to edit customers.' };
        const body = await this.readBody(request);
        const c = this.customerFields(body, existing);
        this.sql.exec('UPDATE customers SET name=?,phone=?,email=?,address=?,tax_no=?,note=?,credit_limit=?,active=? WHERE id=?',
          c.name, c.phone, c.email, c.address, c.tax_no, c.note, c.credit_limit, c.active, id);
        this.audit(user, 'customer.update', 'customer', id, c.name, this.branchFor(user).id);
        return json({ customer: this.one('SELECT * FROM customers WHERE id=?', id) });
      }
      if (method === 'DELETE') {
        if (!user.permissions.includes('customers.balance') && !user.permissions.includes('products.manage'))
          throw { status: 403, code: 'permission', message: 'You do not have permission to archive customers.' };
        this.sql.exec('UPDATE customers SET active=0 WHERE id=?', id);
        this.audit(user, 'customer.archive', 'customer', id, existing.name, this.branchFor(user).id);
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
      const due = Math.max(0, Number(customer.balance) || 0);
      if (amount > due) throw { status: 400, code: 'overpaid', message: `The payment is more than the ${money(due)} still due.` };
      const method2 = ['cash', 'card', 'mada', 'transfer'].includes(body.method) ? body.method : 'cash';
      const branch = this.branchFor(user, body.branch_id);
      this.sql.exec('UPDATE customers SET balance=balance-? WHERE id=?', amount, id);
      if (method2 === 'cash') this.cashMove(null, 'customer_payment', amount, `Customer payment ${customer.name}`, user, branch.id);
      this.audit(user, 'customer.payment', 'customer', id, { amount, method: method2 }, branch.id);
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
        this.audit(user, 'supplier.create', 'supplier', id, c.name, this.branchFor(user).id);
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
        const branchId = Number(user.branchId) || 0;
        const purchases = branchId
          ? this.all('SELECT id,number,ts,total,paid,status FROM purchases WHERE supplier_id=? AND branch_id=? ORDER BY id DESC LIMIT 50', id, branchId)
          : this.all('SELECT id,number,ts,total,paid,status FROM purchases WHERE supplier_id=? ORDER BY id DESC LIMIT 50', id);
        return json({ supplier: existing, purchases });
      }
      if (method === 'PUT') {
        if (!user.permissions.includes('purchases.manage')) throw { status: 403, code: 'permission', message: 'No permission.' };
        const body = await this.readBody(request);
        const c = this.customerFields(body, existing);
        this.sql.exec('UPDATE suppliers SET name=?,phone=?,email=?,address=?,tax_no=?,note=?,active=? WHERE id=?',
          c.name, c.phone, c.email, c.address, c.tax_no, c.note, c.active, id);
        this.audit(user, 'supplier.update', 'supplier', id, c.name, this.branchFor(user).id);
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
      const due = Math.max(0, Number(supplier.balance) || 0);
      if (amount > due) throw { status: 400, code: 'overpaid', message: `The payment is more than the ${money(due)} still due.` };
      const payMethod = ['cash', 'card', 'mada', 'transfer'].includes(body.method) ? body.method : 'cash';
      const branch = this.branchFor(user, body.branch_id);
      this.sql.exec('UPDATE suppliers SET balance=balance-? WHERE id=?', amount, id);
      if (payMethod === 'cash') this.cashMove(null, 'supplier_payment', -amount, `Supplier payment ${supplier.name}`, user, branch.id);
      this.audit(user, 'supplier.payment', 'supplier', id, { amount, method: payMethod }, branch.id);
      return json({ supplier: this.one('SELECT * FROM suppliers WHERE id=?', id) });
    }

    // ---------- purchases ----------
    if (path === '/api/purchases') {
      const user = await this.requireUser(request, 'purchases.manage');
      if (method === 'GET') {
        const branch = this.branchFor(user, url.searchParams.get('branch'));
        const limit = Math.max(1, Math.min(Math.floor(Number(url.searchParams.get('limit')) || 50), 200));
        return json({ purchases: this.all('SELECT * FROM purchases WHERE branch_id=? ORDER BY id DESC LIMIT ?', branch.id, limit) });
      }
      if (method === 'POST') return await this.createPurchase(request, user);
    }
    const purchaseMatch = /^\/api\/purchases\/(\d+)$/.exec(path);
    if (purchaseMatch && method === 'GET') {
      const user = await this.requireUser(request, 'purchases.manage');
      const purchase = this.one('SELECT * FROM purchases WHERE id=?', Number(purchaseMatch[1]));
      if (!purchase) throw { status: 404, code: 'not_found', message: 'Purchase not found.' };
      if (user.branchId && Number(purchase.branch_id || 1) !== Number(user.branchId))
        throw { status: 404, code: 'not_found', message: 'Purchase not found.' };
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
      if (user.branchId && Number(purchase.branch_id || 1) !== Number(user.branchId))
        throw { status: 404, code: 'not_found', message: 'Purchase not found.' };
      const body = await this.readBody(request);
      const amount = this.vInt(body.amount, 'amount', { min: 1, max: 100_000_000 });
      const payMethod = ['cash', 'card', 'mada', 'transfer'].includes(body.method) ? body.method : 'cash';
      const remaining = Math.max(0, Number(purchase.total) - Number(purchase.paid));
      // Direct supplier payments lower the supplier balance without touching each
      // purchase. Never let a purchase payment take the supplier balance below zero.
      const supplierRow = purchase.supplier_id ? this.one('SELECT balance FROM suppliers WHERE id=?', purchase.supplier_id) : null;
      const due = supplierRow ? Math.min(remaining, Math.max(0, Number(supplierRow.balance) || 0)) : remaining;
      if (amount > due) throw { status: 400, code: 'overpaid', message: `The payment is more than the ${money(due)} still due.` };
      this.ctx.storage.transactionSync(() => {
        this.sql.exec('UPDATE purchases SET paid=paid+? WHERE id=?', amount, purchase.id);
        this.sql.exec('INSERT INTO purchase_payments(purchase_id,ts,amount,method,note) VALUES(?,?,?,?,?)',
          purchase.id, Date.now(), amount, payMethod, String(body.note || '').slice(0, 200));
        if (purchase.supplier_id) this.sql.exec('UPDATE suppliers SET balance=balance-? WHERE id=?', amount, purchase.supplier_id);
        if (payMethod === 'cash') this.cashMove(null, 'purchase_payment', -amount, `Purchase payment ${purchase.number}`, user, purchase.branch_id || 1);
      });
      this.audit(user, 'purchase.payment', 'purchase', purchase.id, { amount, method: payMethod });
      return json({ purchase: this.one('SELECT * FROM purchases WHERE id=?', purchase.id) });
    }

    // ---------- expenses ----------
    if (path === '/api/expenses') {
      const user = await this.requireUser(request, 'expenses.manage');
      if (method === 'GET') {
        const branch = this.branchFor(user, url.searchParams.get('branch'));
        const from = Number(url.searchParams.get('from')) || 0;
        const to = Number(url.searchParams.get('to')) || Date.now() + 1;
        return json({ expenses: this.all('SELECT * FROM expenses WHERE ts BETWEEN ? AND ? AND branch_id=? ORDER BY id DESC', from, to, branch.id) });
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
        if (expense.payment === 'cash') {
          const moveId = this.cashMove(session?.id ?? null, 'expense', -expense.amount, expense.name, user, branch.id);
          this.sql.exec('UPDATE cash_moves SET ref=? WHERE id=?', `expense:${id}`, moveId);
        }
        this.audit(user, 'expense.create', 'expense', id, { amount: expense.amount, name: expense.name }, branch.id);
        return json({ expense: this.one('SELECT * FROM expenses WHERE id=?', id) }, 201);
      }
    }
    const expenseMatch = /^\/api\/expenses\/(\d+)$/.exec(path);
    if (expenseMatch && method === 'DELETE') {
      const user = await this.requireUser(request, 'expenses.manage');
      const expense = this.one('SELECT * FROM expenses WHERE id=?', Number(expenseMatch[1]));
      if (!expense) throw { status: 404, code: 'not_found', message: 'Expense not found.' };
      if (user.branchId && Number(expense.branch_id || 1) !== Number(user.branchId))
        throw { status: 404, code: 'not_found', message: 'Expense not found.' };
      this.ctx.storage.transactionSync(() => {
        this.sql.exec('DELETE FROM expenses WHERE id=?', expense.id);
        // Removing a cash expense takes its cash move out too, so the register stays correct.
        if (expense.payment === 'cash') this.sql.exec('DELETE FROM cash_moves WHERE ref=?', `expense:${expense.id}`);
      });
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
        recent: this.all('SELECT * FROM cash_sessions WHERE branch_id=? ORDER BY id DESC LIMIT 20', branch.id),
        registers: this.all('SELECT DISTINCT register FROM cash_sessions WHERE branch_id=?', branch.id),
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
      if (user.branchId && Number(session.branch_id) !== Number(user.branchId)) throw { status: 404, code: 'not_found', message: 'No open register.' };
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
      if (user.branchId && Number(session.branch_id) !== Number(user.branchId)) throw { status: 404, code: 'not_found', message: 'Register not found.' };
      if (session.status === 'open') throw { status: 409, code: 'already_open', message: 'Register is open.' };
      // Do not leave two open sessions for the same register in one branch.
      if (this.one("SELECT id FROM cash_sessions WHERE status='open' AND branch_id=? AND register=? AND id<>?", session.branch_id, session.register, session.id))
        throw { status: 409, code: 'another_open', message: 'Close the open register session first.' };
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
      // A handover can only touch a register from the same branch. A branch
      // employee cannot use a branch query to reach another branch's register.
      if (Number(session.branch_id) !== Number(branch.id)
        || (user.branchId && Number(session.branch_id) !== Number(user.branchId)))
        throw { status: 404, code: 'not_found', message: 'No open register.' };
      if (session.status !== 'open') throw { status: 409, code: 'already_closed', message: 'Register already closed.' };
      const toRaw = body.to_employee ?? body.to_employee_id ?? '';
      const target = this.one('SELECT * FROM employees WHERE active=1 AND (id=? OR name=?)', Number(toRaw) || -1, String(toRaw).trim());
      if (!target) throw { status: 400, code: 'invalid', message: 'Choose an active employee for the handover.' };
      if (Number(target.branch_id) !== Number(session.branch_id))
        throw { status: 400, code: 'invalid', message: 'Choose an employee from the same branch.' };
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
      const user = await this.requireUser(request, 'reports.view');
      const session = this.one('SELECT * FROM cash_sessions WHERE id=?', Number(cashReportMatch[1]));
      if (!session) throw { status: 404, code: 'not_found', message: 'Register not found.' };
      if (user.branchId && Number(session.branch_id) !== Number(user.branchId)) throw { status: 404, code: 'not_found', message: 'Register not found.' };
      return json({ session: this.sessionSummary(session), moves: this.all('SELECT * FROM cash_moves WHERE session_id=? ORDER BY id', session.id) });
    }

    // ---------- returns ----------
    if (path === '/api/returns') {
      const user = await this.requireUser(request, 'sales.return');
      if (method === 'GET') {
        const branch = this.branchFor(user, url.searchParams.get('branch'));
        const limit = Math.max(1, Math.min(Math.floor(Number(url.searchParams.get('limit')) || 50), 200));
        return json({ returns: this.all('SELECT * FROM returns WHERE branch_id=? ORDER BY id DESC LIMIT ?', branch.id, limit) });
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
      if (method === 'GET') {
        const cols = 'id,name,role,permissions,branch_id,active,created_at';
        return json({
          employees: user.branchId
            ? this.all(`SELECT ${cols} FROM employees WHERE branch_id=? ORDER BY active DESC, name`, user.branchId)
            : this.all(`SELECT ${cols} FROM employees ORDER BY active DESC, name`),
          roles: ROLE_DEFS,
        });
      }
      if (method === 'POST') {
        const body = await this.readBody(request);
        const name = this.vStr(body.name, 'name', { max: 80, req: true });
        const role = Object.keys(ROLE_DEFS).includes(body.role) ? body.role : 'cashier';
        const pin = String(body.pin ?? '');
        if (!/^\d{4,8}$/.test(pin)) throw { status: 400, code: 'invalid', message: 'PIN must be 4 to 8 digits.' };
        const perms = cleanPermissions(role, body.permissions);
        if (perms.some((p) => !user.permissions.includes(p)))
          throw { status: 403, code: 'permission', message: 'You cannot grant a permission you do not have.' };
        const branch = this.branchFor(user, body.branch_id);
        const now = Date.now();
        const id = this.run('INSERT INTO employees(name,role,pin_hash,permissions,branch_id,active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)',
          name, role, pin ? await this.hashPassword(pin) : '', JSON.stringify(perms), branch.id, now, now);
        this.audit(user, 'employee.create', 'employee', id, { name, role }, branch.id);
        return json({ employee: this.one('SELECT id,name,role,permissions,branch_id,active FROM employees WHERE id=?', id) }, 201);
      }
    }
    const employeeMatch = /^\/api\/employees\/(\d+)$/.exec(path);
    if (employeeMatch) {
      const user = await this.requireUser(request, 'employees.manage');
      const id = Number(employeeMatch[1]);
      const existing = this.one('SELECT * FROM employees WHERE id=?', id);
      if (!existing) throw { status: 404, code: 'not_found', message: 'Employee not found.' };
      if (user.branchId && Number(existing.branch_id || 1) !== Number(user.branchId))
        throw { status: 404, code: 'not_found', message: 'Employee not found.' };
      if (existing.role === 'owner' && user.role !== 'owner')
        throw { status: 403, code: 'permission', message: 'Only the owner can change the owner account.' };
      if (method === 'PUT') {
        const body = await this.readBody(request);
        const name = this.vStr(body.name ?? existing.name, 'name', { max: 80, req: true });
        const role = Object.keys(ROLE_DEFS).includes(body.role) ? body.role : existing.role;
        const pin = body.pin === undefined || body.pin === '' ? null : String(body.pin);
        if (pin !== null && !/^\d{4,8}$/.test(pin)) throw { status: 400, code: 'invalid', message: 'PIN must be 4 to 8 digits.' };
        const permsList = cleanPermissions(role, body.permissions ?? this.parseJson(existing.permissions, null));
        if (permsList.some((p) => !user.permissions.includes(p)))
          throw { status: 403, code: 'permission', message: 'You cannot grant a permission you do not have.' };
        const perms = JSON.stringify(permsList);
        const nextBranch = Number(user.branchId) || Number(body.branch_id) || existing.branch_id;
        this.sql.exec('UPDATE employees SET name=?,role=?,permissions=?,branch_id=?,active=?,pin_hash=?,updated_at=? WHERE id=?',
          name, role, perms, nextBranch, body.active === false ? 0 : 1,
          pin === null ? existing.pin_hash : await this.hashPassword(pin), Date.now(), id);
        this.audit(user, 'employee.update', 'employee', id, { name, role }, nextBranch);
        return json({ employee: this.one('SELECT id,name,role,permissions,branch_id,active FROM employees WHERE id=?', id) });
      }
      if (method === 'DELETE') {
        this.sql.exec('UPDATE employees SET active=0, updated_at=? WHERE id=?', Date.now(), id);
        this.sql.exec('DELETE FROM sessions WHERE employee_id=?', id);
        this.audit(user, 'employee.archive', 'employee', id, existing.name, existing.branch_id || 1);
        return json({ ok: true, archived: true });
      }
    }

    // ---------- branches ----------
    if (path === '/api/branches') {
      const user = await this.requireUser(request);
      if (method === 'GET') return json({ branches: user.branchId
        ? this.all('SELECT * FROM branches WHERE id=? ORDER BY id', user.branchId)
        : this.all('SELECT * FROM branches ORDER BY id') });
      if (method === 'POST') {
        await this.requireUser(request, 'settings.manage');
        const body = await this.readBody(request);
        const name = this.vStr(body.name, 'name', { max: 80, req: true });
        const now = Date.now();
        const id = this.run('INSERT INTO branches(name,phone,address,active,created_at,updated_at) VALUES(?,?,?,1,?,?)',
          name, this.vStr(body.phone ?? '', 'phone', { max: 30 }), this.vStr(body.address ?? '', 'address', { max: 200 }), now, now);
        // Start the new branch with zero stock; stock moves there only by transfer or purchase.
        this.sql.exec('INSERT OR IGNORE INTO stock_levels(product_id,branch_id,qty) SELECT id,?,0 FROM products', id);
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
      this.sql.exec('UPDATE branches SET name=?,phone=?,address=?,active=?,updated_at=? WHERE id=?', name,
        this.vStr(body.phone ?? existing.phone, 'phone', { max: 30 }),
        this.vStr(body.address ?? existing.address, 'address', { max: 200 }),
        body.active === false ? 0 : 1, Date.now(), id);
      this.audit(user, 'branch.update', 'branch', id, name);
      return json({ branch: this.one('SELECT * FROM branches WHERE id=?', id) });
    }

    // ---------- stock transfers and movements ----------
    if (path === '/api/stock/transfer' && method === 'POST') {
      const user = await this.requireUser(request, 'inventory.transfer');
      const body = await this.readBody(request);
      const from = Number(body.from_branch), to = Number(body.to_branch);
      if (!Number.isInteger(from) || !Number.isInteger(to) || !from || !to || from === to) throw { status: 400, code: 'invalid', message: 'Choose two different branches.' };
      // A branch employee cannot move stock in or out of another branch.
      if (user.branchId && (from !== Number(user.branchId) || to !== Number(user.branchId)))
        throw { status: 403, code: 'permission', message: 'Only the store owner can transfer stock between branches.' };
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
      const user = await this.requireUser(request, 'inventory.adjust');
      const productId = Number(url.searchParams.get('product'));
      const limit = Math.max(1, Math.min(Math.floor(Number(url.searchParams.get('limit')) || 100), 500));
      const branchId = Number(user.branchId) || Number(url.searchParams.get('branch')) || 0;
      const where = []; const params = [];
      if (productId) { where.push('product_id=?'); params.push(productId); }
      if (branchId) { where.push('branch_id=?'); params.push(branchId); }
      const rows = this.all(`SELECT * FROM stock_moves ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`, ...params, limit);
      return json({ moves: rows });
    }

    // ---------- audit log ----------
    if (path === '/api/audit' && method === 'GET') {
      const user = await this.requireUser(request, 'audit.view');
      const limit = Math.max(1, Math.min(Math.floor(Number(url.searchParams.get('limit')) || 100), 500));
      const branchId = Number(user.branchId) || Number(url.searchParams.get('branch')) || 0;
      const log = branchId
        ? this.all('SELECT * FROM audit_log WHERE branch_id=? ORDER BY id DESC LIMIT ?', branchId, limit)
        : this.all('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?', limit);
      return json({ log });
    }

    // ---------- held transactions ----------
    if (path === '/api/held') {
      const user = await this.requireUser(request, 'pos.use');
      if (method === 'GET') {
        const branch = this.branchFor(user, url.searchParams.get('branch'));
        return json({ held: this.all('SELECT * FROM held_carts WHERE branch_id=? ORDER BY id DESC LIMIT 50', branch.id) });
      }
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
      if (Number(held.branch_id || 1) !== Number(this.branchFor(user, url.searchParams.get('branch')).id))
        throw { status: 404, code: 'not_found', message: 'Held invoice not found.' };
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
      const alerts = this.all('SELECT * FROM alerts WHERE branch_id=? ORDER BY id DESC LIMIT 100', branch.id);
      const lowStock = this.all(`SELECT p.id,p.name_ar,p.name_en,p.low_stock,COALESCE(sl.qty,0) AS stock FROM products p
        LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=?
        WHERE p.active=1 AND COALESCE(sl.qty,0)<=p.low_stock ORDER BY stock ASC LIMIT 50`, branch.id);
      return json({
        alerts, low_stock: lowStock, settings: this.alertSettings(),
        unread: alerts.filter((a) => a.status !== 'read').length + lowStock.length,
      });
    }
    const alertReadMatch = /^\/api\/alerts\/(\d+)\/read$/.exec(path);
    if (alertReadMatch && method === 'POST') {
      const user = await this.requireUser(request, 'reports.view');
      // A branch employee always stays in their own branch, even with a branch query.
      const branchId = Number(user.branchId) || this.branchFor(user, url.searchParams.get('branch')).id;
      const alert = this.one('SELECT id FROM alerts WHERE id=? AND branch_id=?', Number(alertReadMatch[1]), branchId);
      if (!alert) throw { status: 404, code: 'not_found', message: 'Alert not found.' };
      this.sql.exec("UPDATE alerts SET status='read', read_at=? WHERE id=? AND branch_id=?", Date.now(), alert.id, branchId);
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
      const user = await this.requireUser(request, 'pos.use');
      const printer = this.one('SELECT * FROM printers WHERE id=?', Number(printerStatusMatch[1]));
      if (!printer) throw { status: 404, code: 'not_found', message: 'Printer not found.' };
      if (user.branchId && Number(printer.branch_id) !== Number(user.branchId))
        throw { status: 404, code: 'not_found', message: 'Printer not found.' };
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
      const limit = Math.max(1, Math.min(Math.floor(Number(url.searchParams.get('limit')) || 30), 100));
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
      const user = await this.requireUser(request, 'pos.use');
      const job = this.one('SELECT * FROM print_jobs WHERE id=?', Number(jobMatch[1]));
      if (!job) throw { status: 404, code: 'not_found', message: 'Print job not found.' };
      if (user.branchId && Number(job.branch_id || 1) !== Number(user.branchId)) throw { status: 404, code: 'not_found', message: 'Print job not found.' };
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
      const user = await this.requireUser(request, 'pos.use');
      const job = this.one('SELECT * FROM print_jobs WHERE id=?', Number(jobRetryMatch[1]));
      if (!job) throw { status: 404, code: 'not_found', message: 'Print job not found.' };
      if (user.branchId && Number(job.branch_id || 1) !== Number(user.branchId)) throw { status: 404, code: 'not_found', message: 'Print job not found.' };
      if (job.status === 'completed') throw { status: 409, code: 'already_printed', message: 'This job is already completed.' };
      this.sql.exec("UPDATE print_jobs SET status='pending', error='', attempts=attempts+1, updated_at=? WHERE id=?", Date.now(), job.id);
      return json({ job: { ...job, status: 'pending', error: '', attempts: job.attempts + 1, payload: this.parseJson(job.payload, {}) } });
    }

    // Basic store data sync for the Windows app: sales, returns, customers,
    // suppliers, employees and settings. Products and stock are never included.
    // Only the store owner (settings.manage) may read or write the shared copy.
    if (path === '/api/sync/data') {
      const user = await this.requireUser(request, 'settings.manage');
      let category = '';
      try { category = decodeURIComponent(request.headers.get('x-tenant-category') || ''); } catch { category = ''; }
      if (!category) category = (this.getSetting('tenant_meta') || {}).category || '';
      const allowProducts = !isDesktopCategory(category);
      if (method === 'GET') {
        const row = this.one("SELECT updated_at,payload FROM cloud_data WHERE key='basic'");
        let data = null;
        try { data = row ? JSON.parse(row.payload) : null; } catch { data = null; }
        const tenantName = this.tenantName(request);
        if (tenantName && data && data.settings && data.settings.seller && typeof data.settings.seller === 'object') {
          const savedName = String(data.settings.seller.name || '').trim();
          if (!savedName || savedName === DEFAULT_SETTINGS.seller.name)
            data.settings.seller.name = tenantName;
        }
        // Employees created in the online store live in the SQL table. Add them
        // so every computer and Android device receives the same employee list.
        const empRows = this.all('SELECT id,name,role,pin_hash,permissions,branch_id,active,created_at,updated_at FROM employees');
        if (empRows.length) {
          if (!data || typeof data !== 'object' || Array.isArray(data)) data = { version: 3, basic: true };
          const list = Array.isArray(data.employees) ? data.employees.slice() : [];
          const byName = new Map(list.map((e) => [String(e.name || '').trim().toLowerCase(), e]));
          for (const e of empRows) {
            const key = String(e.name || '').trim().toLowerCase();
            if (!key) continue;
            const current = byName.get(key);
            if (!current) { list.push(e); byName.set(key, e); }
            else if ((Number(e.updated_at) || 0) >= (Number(current.updated_at) || 0)) Object.assign(current, e);
          }
          data.employees = list;
        }
        // Small-business stores keep their products online. Desktop categories
        // stay Windows-only, so their products are never sent to the cloud.
        if (allowProducts) {
          const branch = this.defaultBranch();
          const rows = this.all(`SELECT p.*, COALESCE(sl.qty, 0) AS branch_stock
            FROM products p LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=?
            ORDER BY p.active DESC, p.sort, p.id LIMIT 5000`, branch?.id || 1);
          if (rows.length) {
            if (!data || typeof data !== 'object' || Array.isArray(data)) data = { version: 3, basic: true };
            const list = Array.isArray(data.products) ? data.products.slice() : [];
            const keyOf = (p) => {
              const bc = String(p.barcode || '').trim();
              return bc ? `b:${bc}` : `n:${String(p.name_ar || '').trim().toLowerCase()}|${String(p.name_en || '').trim().toLowerCase()}`;
            };
            const byKey = new Map(list.map((p) => [keyOf(p), p]));
            for (const p of rows) {
              const { branch_stock, ...product } = p;
              const row = { ...product, stock: branch_stock, stock_total: product.stock };
              const key = keyOf(row);
              const current = byKey.get(key);
              if (current) Object.assign(current, row);
              else { list.push(row); byKey.set(key, row); }
            }
            data.products = list;
          }
        }
        return json({ data, updatedAt: row?.updated_at || 0 });
      }
      if (method === 'POST') {
        const body = await this.readBody(request);
        const incoming = body?.data ?? body ?? {};
        if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming))
          throw { status: 400, code: 'invalid', message: 'Send the store data to sync.' };
        if (!allowProducts) delete incoming.products;
        // Merge inside one transaction so two computers that sync at the same
        // moment never replace each other's sales.
        const merged = this.ctx.storage.transactionSync(() => {
          const row = this.one("SELECT payload FROM cloud_data WHERE key='basic'");
          let current = null;
          try { current = row ? JSON.parse(row.payload) : null; } catch { current = null; }
          const result = this.mergeBasicPayload(current, incoming);
          if (!allowProducts) delete result.data.products;
          const now = Date.now();
          const arr = (value) => (Array.isArray(value) ? value.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : []);
          // Keep the live employees table in step with the shared copy so online
          // sign-in works for employees created on a local computer or Android.
          for (const e of arr(result.data.employees)) {
            const empName = String(e.name || '').trim().slice(0, 80);
            if (!empName) continue;
            const existing = this.one('SELECT id,updated_at,pin_hash,permissions FROM employees WHERE lower(name)=lower(?)', empName);
            const incomingAt = Number(e.updated_at) || 0;
            const perms = typeof e.permissions === 'string' ? e.permissions : JSON.stringify(Array.isArray(e.permissions) ? e.permissions : []);
            const active = e.active === 0 || e.active === false ? 0 : 1;
            if (!existing) {
              this.run('INSERT INTO employees(name,role,pin_hash,permissions,branch_id,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
                empName, String(e.role || 'cashier'), String(e.pin_hash || ''), perms, Number(e.branch_id) || 1, active, Number(e.created_at) || incomingAt || now, incomingAt || now);
            } else if (incomingAt > (Number(existing.updated_at) || 0)) {
              this.sql.exec('UPDATE employees SET role=?, pin_hash=?, permissions=?, branch_id=?, active=?, updated_at=? WHERE id=?',
                String(e.role || 'cashier'), e.pin_hash ? String(e.pin_hash) : existing.pin_hash, perms || existing.permissions,
                Number(e.branch_id) || 1, active, incomingAt, existing.id);
            }
          }
          // Shared sales and refunds from every device become live cloud sales,
          // so the owner Smart Center and reports see each employee across devices.
          const saleCols = this.all("PRAGMA table_info(sales)").map((c) => c.name);
          const saleIdMap = new Map();
          const takenNumbers = new Set(this.all('SELECT number FROM sales').map((r) => String(r.number || '')).filter(Boolean));
          const findLiveSale = (s) => {
            const uuid = String(s.uuid || '').trim();
            const clientRef = String(s.client_ref || '').trim();
            let existing = null;
            if (uuid) existing = this.one('SELECT id,number FROM sales WHERE uuid=?', uuid);
            if (!existing && clientRef) existing = this.one('SELECT id,number FROM sales WHERE client_ref=?', clientRef);
            if (!existing) {
              const number = String(s.number || '').trim();
              const ts = Number(s.ts) || 0;
              if (number && ts) existing = this.one('SELECT id,number FROM sales WHERE number=? AND ts=?', number, ts);
            }
            return existing;
          };
          // First pass: apply invoice number changes made by mergeBasicPayload to
          // sales that already live here, so a number clash never hits UNIQUE.
          for (const s of arr(result.data.sales)) {
            const existing = findLiveSale(s);
            if (!existing) continue;
            saleIdMap.set(s.id, existing.id);
            const number = String(s.number || '').trim();
            if (number && number !== existing.number) {
              try {
                this.sql.exec('UPDATE sales SET number=? WHERE id=?', number, existing.id);
                takenNumbers.delete(String(existing.number || ''));
                takenNumbers.add(number);
              } catch { /* keep the old number if another row already uses it */ }
            }
          }
          // Second pass: add sales that are new to the live table.
          for (const s of arr(result.data.sales)) {
            if (saleIdMap.has(s.id)) continue;
            const uuid = String(s.uuid || '').trim();
            const clientRef = String(s.client_ref || '').trim();
            // Skip rows that cannot be matched later; syncing them again would
            // create duplicates.
            if (!uuid && !clientRef) continue;
            const row = {};
            for (const c of saleCols) {
              if (c === 'id') continue;
              if (Object.prototype.hasOwnProperty.call(s, c)) row[c] = s[c];
            }
            if (row.uuid === undefined) row.uuid = uuid || `sync-${Date.now()}`;
            if (row.number === undefined) row.number = String(s.number || '').trim() || `SYNC-${Date.now()}`;
            if (row.ts === undefined) row.ts = Number(s.ts) || Date.now();
            if (row.status === undefined) row.status = String(s.status || 'completed');
            if (row.kind === undefined) row.kind = String(s.kind || 'sale');
            if (row.branch_id === undefined) row.branch_id = Number(s.branch_id) || 1;
            if (row.session_id === undefined) row.session_id = null;
            if (row.cashier === undefined) row.cashier = String(s.cashier || '');
            if (row.employee === undefined) row.employee = String(s.employee || '');
            if (row.payment === undefined) row.payment = String(s.payment || 'cash');
            // A sale made directly in the online store may already hold this
            // number. Give the synced sale a stable suffix instead of failing.
            if (takenNumbers.has(row.number)) row.number = uniqueSyncedNumber(row.number, syncedRecordKey(s), takenNumbers);
            const keys = Object.keys(row).filter((k) => saleCols.includes(k) && row[k] !== undefined);
            if (!keys.length) continue;
            const id = this.run(`INSERT INTO sales(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`, ...keys.map((k) => row[k]));
            if (id) saleIdMap.set(s.id, id);
            takenNumbers.add(String(row.number || ''));
          }
          // Keep the live invoice counter ahead of every synced sale so the next
          // online sale can never reuse a number that a device already used.
          let nextSeq = Math.max(Number(this.getSetting('sequence')) || 0, Number(result.data.settings?.sequence) || 0);
          for (const s of arr(result.data.sales)) {
            const m = /^[^-]+-(\d+)$/.exec(String(s.number || '').trim());
            if (m) nextSeq = Math.max(nextSeq, Number(m[1]) || 0);
          }
          if (nextSeq > (Number(this.getSetting('sequence')) || 0)) this.setSetting('sequence', nextSeq);
          // Payments for the newly added sales.
          for (const p of arr(result.data.payments)) {
            const saleId = saleIdMap.get(p.sale_id);
            if (!saleId) continue;
            const exists = this.one('SELECT id FROM payments WHERE sale_id=? AND method=? AND amount=? AND ref=?', saleId, p.method, p.amount, String(p.ref || ''));
            if (exists) continue;
            const payCols = this.all('PRAGMA table_info(payments)').map((c) => c.name);
            const row = {};
            for (const c of payCols) {
              if (c === 'id') continue;
              if (Object.prototype.hasOwnProperty.call(p, c)) row[c] = p[c];
            }
            row.sale_id = saleId;
            const keys = Object.keys(row).filter((k) => payCols.includes(k) && row[k] !== undefined);
            if (keys.length) this.run(`INSERT INTO payments(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`, ...keys.map((k) => row[k]));
          }
          // Returns and refunds.
          const returnCols = this.all('PRAGMA table_info(returns)').map((c) => c.name);
          const returnIdMap = new Map();
          for (const r of arr(result.data.returns)) {
            const uuid = String(r.uuid || '').trim();
            const number = String(r.number || '').trim();
            const ts = Number(r.ts) || 0;
            const total = Number(r.total) || 0;
            if (!uuid && !(number && ts)) continue;
            let existing = null;
            if (uuid) existing = this.one('SELECT id FROM returns WHERE uuid=?', uuid);
            if (!existing && number && ts) existing = this.one('SELECT id FROM returns WHERE number=? AND ts=? AND total=?', number, ts, total);
            if (existing) { returnIdMap.set(r.id ?? existing.id, existing.id); continue; }
            const row = {};
            for (const c of returnCols) {
              if (c === 'id') continue;
              if (Object.prototype.hasOwnProperty.call(r, c)) row[c] = r[c];
            }
            if (row.uuid === undefined) row.uuid = uuid || `ret-${Date.now()}`;
            if (row.ts === undefined) row.ts = Number(r.ts) || Date.now();
            if (row.status === undefined) row.status = String(r.status || 'completed');
            if (row.branch_id === undefined) row.branch_id = Number(r.branch_id) || 1;
            if (row.sale_id !== undefined && r.sale_id != null) row.sale_id = saleIdMap.get(r.sale_id) ?? r.sale_id;
            if (row.employee === undefined) row.employee = String(r.employee || '');
            const keys = Object.keys(row).filter((k) => returnCols.includes(k) && row[k] !== undefined);
            if (keys.length) {
              const id = this.run(`INSERT INTO returns(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`, ...keys.map((k) => row[k]));
              if (id) returnIdMap.set(r.id ?? id, id);
            }
          }

          // Products from an Android/Windows small-business device become live cloud
          // products, so the online store shows the same catalogue and stock.
          const productIdMap = new Map();
          if (allowProducts) {
            const branch = this.branchFor(user);
            const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : d; };
            for (const p of arr(incoming.products)) {
              const nameAr = String(p.name_ar || p.name_en || '').trim().slice(0, 120);
              const nameEn = String(p.name_en || p.name_ar || '').trim().slice(0, 120);
              if (!nameAr && !nameEn) continue;
              const barcode = String(p.barcode || '').trim().slice(0, 64);
              let existing = barcode ? this.one('SELECT * FROM products WHERE barcode=?', barcode) : null;
              if (!existing) existing = this.one('SELECT * FROM products WHERE lower(name_ar)=lower(?) AND lower(name_en)=lower(?) LIMIT 1', nameAr, nameEn);
              const stock = Math.max(-1_000_000, Math.min(1_000_000, num(p.stock, 0)));
              const active = p.active === 0 || p.active === false ? 0 : 1;
              if (existing) {
                this.sql.exec(`UPDATE products SET name_ar=?,name_en=?,category=?,barcode=?,unit=?,price=?,cost=?,stock=?,low_stock=?,
                  expiry=?,stop_sale=?,note=?,discount=?,tax=?,active=?,sort=? WHERE id=?`,
                  nameAr, nameEn, String(p.category || ''), barcode, String(p.unit || ''), num(p.price), num(p.cost), stock,
                  Math.max(0, num(p.low_stock, 5)), String(p.expiry || ''), p.stop_sale ? 1 : 0, String(p.note || ''),
                  Math.max(0, Math.min(100, num(p.discount))), Math.max(0, Math.min(100, num(p.tax, 15))), active, num(p.sort), existing.id);
                this.sql.exec('INSERT OR REPLACE INTO stock_levels(product_id,branch_id,qty) VALUES(?,?,?)', existing.id, branch.id, stock);
                productIdMap.set(Number(p.id), existing.id);
              } else {
                const id = this.run(`INSERT INTO products(name_ar,name_en,category,barcode,unit,price,cost,stock,low_stock,expiry,stop_sale,note,discount,tax,active,sort)
                  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
                  nameAr, nameEn, String(p.category || ''), barcode, String(p.unit || ''), num(p.price), num(p.cost), stock,
                  Math.max(0, num(p.low_stock, 5)), String(p.expiry || ''), p.stop_sale ? 1 : 0, String(p.note || ''),
                  Math.max(0, Math.min(100, num(p.discount))), Math.max(0, Math.min(100, num(p.tax, 15))), active, num(p.sort));
                this.sql.exec('INSERT OR REPLACE INTO stock_levels(product_id,branch_id,qty) VALUES(?,?,?)', id, branch.id, stock);
                productIdMap.set(Number(p.id), id);
              }
            }
          }

          // Product lines for the shared sales and refunds become live cloud rows
          // too, so online reports and the Smart Center show items, cost and profit
          // from every device. Each sale or return is filled once, so a repeat
          // sync never doubles the rows.
          const productIdFor = (rawId, nameAr, nameEn) => {
            const devId = Number(rawId);
            if (Number.isInteger(devId) && productIdMap.has(devId)) return productIdMap.get(devId);
            const ar = String(nameAr || '').trim(), en = String(nameEn || '').trim();
            if (!ar && !en) return null;
            const found = ar && en
              ? this.one('SELECT id FROM products WHERE lower(name_ar)=lower(?) AND lower(name_en)=lower(?) LIMIT 1', ar, en)
              : this.one('SELECT id FROM products WHERE lower(name_ar)=lower(?) OR lower(name_en)=lower(?) LIMIT 1', ar || en, ar || en);
            return found?.id ?? null;
          };
          const addItemRows = (table, parentCol, idMap, rows, defaults) => {
            const cols = this.all(`PRAGMA table_info(${table})`).map((c) => c.name).filter((c) => c !== 'id');
            const filled = new Set(this.all(`SELECT DISTINCT ${parentCol} AS id FROM ${table}`).map((r) => Number(r.id)));
            for (const item of rows) {
              const parentId = idMap.get(item[parentCol]);
              if (!parentId || filled.has(Number(parentId))) continue;
              const row = { ...defaults };
              for (const c of cols) if (item[c] !== undefined && item[c] !== null) row[c] = item[c];
              row[parentCol] = parentId;
              row.product_id = productIdFor(item.product_id, item.name_ar, item.name_en);
              const keys = cols.filter((k) => row[k] !== undefined);
              this.run(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`, ...keys.map((k) => row[k]));
            }
          };
          addItemRows('sale_items', 'sale_id', saleIdMap, arr(result.data.sale_items),
            { name_ar: '', name_en: '', qty: 0, price: 0, line_total: 0, line_vat: 0, line_net: 0, cost: 0, note: '' });
          addItemRows('return_items', 'return_id', returnIdMap, arr(result.data.return_items),
            { name_ar: '', name_en: '', qty: 0, price: 0, line_total: 0 });
          const payload = JSON.stringify(result.data);
          if (payload.length > 24_000_000) throw { status: 413, code: 'too_large', message: 'The store data is too large for the online copy.' };
          this.sql.exec("INSERT OR REPLACE INTO cloud_data(key,updated_at,payload) VALUES('basic',?,?)",
            now, payload);
          return { counts: result.counts, sales: result.data.sales.length, bytes: payload.length, updatedAt: now };
        });
        this.audit(user, 'sync.data', 'sync', 0, { added: merged.counts, sales: merged.sales }, this.branchFor(user).id);
        return json({ ok: true, updatedAt: merged.updatedAt, bytes: merged.bytes, counts: merged.counts, sales: merged.sales });
      }
    }
    // Cloud summary sync. Only daily totals travel here, never product rows.
    if (path === '/api/sync/summary') {
      const user = await this.requireUser(request, 'reports.view');
      if (method === 'GET') {
        const opts = this.onlineOptions(request);
        const since = Math.max(0, Number(url.searchParams.get('since')) || 0);
        // Incremental sync: with ?since=<updatedAt> only the days changed after
        // the device copy are sent, so the online page does not read every row.
        const rows = since
          ? this.all('SELECT day,updated_at,payload FROM cloud_summaries WHERE updated_at>? ORDER BY updated_at, day LIMIT 400', since)
          : this.all('SELECT day,updated_at,payload FROM cloud_summaries ORDER BY day DESC LIMIT 400');
        return json({
          since, serverTime: Date.now(),
          summaries: rows.map((r) => {
            let data = {};
            try { data = JSON.parse(r.payload); } catch { data = {}; }
            return onlineSummaryRow(r.day, r.updated_at, data, opts);
          }),
        });
      }
      if (method === 'POST') {
        const body = await this.readBody(request);
        const day = String(body.day || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw { status: 400, code: 'invalid', message: 'Choose a valid day.' };
        const kind = body.kind === 'auto' ? 'auto' : 'manual';
        // Two terminals can work on the same day. Each device has its own send
        // slot and its own totals, which are added together for the day.
        const rawDevice = String(body.device_id || '').trim().slice(0, 64).replace(/[^A-Za-z0-9._:-]/g, '');
        const deviceId = rawDevice.length >= 3 ? rawDevice : '';
        // Today's summary: one automatic send and one manual send at most
        // for each device. The day follows Saudi time (UTC+3).
        const today = new Date(Date.now() + 10800000).toISOString().slice(0, 10);
        if (day === today) {
          const sent = deviceId
            ? this.one('SELECT sent_at FROM summary_device_sends WHERE day=? AND kind=? AND device_id=?', day, kind, deviceId)
            : this.one('SELECT sent_at FROM summary_sends WHERE day=? AND kind=?', day, kind);
          if (sent)
            throw { status: 429, code: 'summary_limit', message: kind === 'auto'
              ? "Today's automatic summary was already sent."
              : "Today's summary was already sent manually. You can send it manually once per day." };
        }
        const num = (v) => { const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 1e12) throw { status: 400, code: 'invalid', message: 'Summary value is out of range.' }; return Math.round(n); };
        const hours = Array.isArray(body.hours) ? body.hours.slice(0, 24).map(num) : [];
        const stamp = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n < 4e12 ? Math.round(n) : 0; };
        const employees = Array.isArray(body.employees) ? body.employees.slice(0, 60).map((e) => ({
          name: String(e?.name || 'owner').trim().slice(0, 80) || 'owner',
          count: num(e?.count ?? 0), total: num(e?.total ?? 0), last_ts: stamp(e?.last_ts),
        })) : [];
        const payload = {
          currency: String(body.currency || 'SAR').slice(0, 12),
          sales_count: num(body.sales_count), gross: num(body.gross), discount: num(body.discount ?? 0),
          net: num(body.net), vat: num(body.vat), total: num(body.total),
          cash: num(body.cash ?? 0), card: num(body.card ?? 0), other: num(body.other ?? 0),
          refunds: num(body.refunds ?? 0), returns_count: num(body.returns_count ?? 0),
          expenses: num(body.expenses ?? 0), items_sold: num(body.items_sold ?? 0),
          avg_sale: num(body.avg_sale ?? 0), cashiers: num(body.cashiers ?? 0),
          ...(body.cash_count !== undefined ? { cash_count: num(body.cash_count) } : {}),
          ...(body.card_count !== undefined ? { card_count: num(body.card_count) } : {}),
          ...(hours.length === 24 ? { hours } : {}),
          ...(employees.length ? { employees } : {}),
        };
        const now = Date.now();
        let responseSummary = payload;
        if (deviceId) {
          this.ctx.storage.transactionSync(() => {
            this.sql.exec('INSERT OR REPLACE INTO cloud_summary_devices(day,device_id,updated_at,payload) VALUES(?,?,?,?)',
              day, deviceId, now, JSON.stringify(payload));
            const rows = this.all('SELECT payload FROM cloud_summary_devices WHERE day=?', day);
            const parts = rows.map((row) => { try { return JSON.parse(row.payload); } catch { return {}; } });
            const mergedPayload = mergeSummaryPayloads(parts);
            responseSummary = mergedPayload;
            this.sql.exec('INSERT OR REPLACE INTO cloud_summaries(day,updated_at,payload) VALUES(?,?,?)',
              day, now, JSON.stringify(mergedPayload));
          });
        } else {
          this.sql.exec('INSERT OR REPLACE INTO cloud_summaries(day,updated_at,payload) VALUES(?,?,?)',
            day, now, JSON.stringify(payload));
        }
        if (day === today) {
          if (deviceId) this.sql.exec('INSERT OR REPLACE INTO summary_device_sends(day,kind,device_id,sent_at) VALUES(?,?,?,?)', day, kind, deviceId, Date.now());
          else this.sql.exec('INSERT OR REPLACE INTO summary_sends(day,kind,sent_at) VALUES(?,?,?)', day, kind, Date.now());
          const cutoff = new Date(Date.now() - 60 * 86400_000 + 10800000).toISOString().slice(0, 10);
          this.sql.exec('DELETE FROM summary_sends WHERE day<?', cutoff);
          this.sql.exec('DELETE FROM summary_device_sends WHERE day<?', cutoff);
        }
        // A store that receives a Windows app summary is already set up; do not ask onboarding again.
        if (!this.getSetting('onboarding_done')) this.setSetting('onboarding_done', true);
        this.audit(user, 'sync.summary', 'summary', 0, { day, kind }, this.branchFor(user).id);
        return json({ ok: true, day, kind, summary: responseSummary });
      }
    }
    // ---------- reports ----------
    if (path === '/api/pos/stats' && method === 'GET') {
      const user = await this.requireUser(request, 'pos.use');
      const branch = this.branchFor(user, url.searchParams.get('branch'));
      const since = Date.now() - 60 * 24 * 3600_000;
      const frequent = this.all(`SELECT si.product_id AS id, SUM(si.qty) AS qty, COUNT(DISTINCT s.id) AS sales, MAX(s.ts) AS last_ts
        FROM sale_items si JOIN sales s ON s.id = si.sale_id
        WHERE s.status='completed' AND s.branch_id=? AND s.ts>=? AND si.product_id IS NOT NULL
        GROUP BY si.product_id ORDER BY qty DESC, last_ts DESC LIMIT 60`, branch.id, since);
      const recent = this.all(`SELECT si.product_id AS id, MAX(s.ts) AS last_ts
        FROM sale_items si JOIN sales s ON s.id = si.sale_id
        WHERE s.status='completed' AND s.branch_id=? AND si.product_id IS NOT NULL
        GROUP BY si.product_id ORDER BY last_ts DESC LIMIT 30`, branch.id);
      return json({ frequent, recent });
    }
    if (path === '/api/reports' && method === 'GET') {
      const user = await this.requireUser(request, 'reports.view');
      return json(this.reportData(user, url, this.onlineOptions(request)));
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
    return this.one("SELECT * FROM cash_sessions WHERE status='open' AND branch_id=? ORDER BY id DESC LIMIT 1", branchId);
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
    for (const sale of sales) {
      const rows = this.all('SELECT method, amount FROM payments WHERE sale_id=? ORDER BY id', sale.id);
      if (rows.length) {
        // Only the money kept for the sale counts. Overpaid cash is change handed back.
        let left = Math.max(0, Number(sale.total) || 0);
        for (const p of rows) {
          const amount = Math.min(Math.max(0, Number(p.amount) || 0), left);
          left -= amount;
          if (!amount) continue;
          byMethod[p.method] = (byMethod[p.method] || 0) + amount;
          if (p.method === 'cash') cashFromPayments += amount;
          else if (['card', 'mada'].includes(p.method)) cardFromPayments += amount;
          else otherFromPayments += amount;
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
    // Cash refunds are counted from the returns table below, so skip their matching cash moves.
    const moveTotal = moves.filter((m) => m.kind !== 'refund').reduce((sum, m) => sum + m.amount, 0);
    const withdrawals = moves.filter((m) => m.kind === 'withdraw').reduce((sum, m) => sum + Math.abs(m.amount), 0);
    const deposits = moves.filter((m) => m.kind === 'deposit').reduce((sum, m) => sum + m.amount, 0);
    const expenses = this.all('SELECT * FROM expenses WHERE session_id=?', session.id);
    const expenseTotal = expenses.reduce((sum, e) => sum + e.amount, 0);
    const expectedCash = session.opening + cashFromPayments - cashRefunds + moveTotal;
    return {
      ...session, salesCount: sales.length, ...totals, returnsTotal: refunds, cashRefunds,
      cashSales: cashFromPayments, cardSales: cardFromPayments, otherSales: otherFromPayments,
      byMethod, expenses: expenseTotal, withdrawals, deposits, moves, expectedCash,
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
      const payMethod = ['cash', 'card', 'mada', 'transfer'].includes(body.payment) ? body.payment : 'cash';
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
          purchaseId, Date.now(), paid, payMethod, '');
        if (paid > 0 && payMethod === 'cash') this.cashMove(null, 'purchase', -paid, `Purchase ${number}`, user, branch.id);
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
      // A return for another branch's sale is not possible from this branch.
      if (sale && Number(sale.branch_id || 1) !== Number(branch.id)) throw { status: 404, code: 'not_found', message: 'Sale not found.' };
      if (sale && sale.status !== 'completed') throw { status: 409, code: 'invalid_sale', message: 'That sale is not completed.' };
      const session = this.openSession(branch.id);
      const lines = [];
      const rawItems = Array.isArray(body.items) ? body.items : [];
      if (sale) {
        // Combine repeated lines for the same product so one request cannot return more than was sold.
        const parseQty = (raw) => {
          const v = Number(raw);
          if (!Number.isFinite(v) || v <= 0 || v > 999 || Math.abs(v * 1000 - Math.round(v * 1000)) > 1e-6)
            throw { status: 400, code: 'invalid', message: 'Quantity is out of range.' };
          return Math.round(v * 1000) / 1000;
        };
        // A synced sale line can have no product id on this device. It is then
        // picked by its row index in the sale, and no stock moves for it.
        const saleItems = this.all('SELECT rowid AS __rid, * FROM sale_items WHERE sale_id=? ORDER BY rowid', sale.id);
        const wanted = new Map();
        const wantedLines = new Map();
        for (const raw of rawItems) {
          const pid = Number(raw.product_id);
          if (Number.isInteger(pid) && pid > 0) {
            const qty = parseQty(raw.qty);
            wanted.set(pid, Math.round(((wanted.get(pid) || 0) + qty) * 1000) / 1000);
            continue;
          }
          const idx = Number(raw.index);
          if (!Number.isInteger(idx) || idx < 0 || idx >= saleItems.length || Number(saleItems[idx].product_id) > 0)
            throw { status: 400, code: 'invalid', message: 'Choose a product from the sale.' };
          const qty = parseQty(raw.qty);
          wantedLines.set(idx, Math.round(((wantedLines.get(idx) || 0) + qty) * 1000) / 1000);
        }
        // Split the sale total and VAT across its lines so the parts add up to
        // the exact sale amount. Each foreign line (no product id) is its own
        // group; product lines are grouped by product as before.
        const productGroups = new Map();
        const lineGroups = [];
        saleItems.forEach((item, idx) => {
          const pid = Number(item.product_id);
          const qty = Number(item.qty) || 0;
          const value = Number(item.line_total) || 0;
          const vat = Number(item.line_vat) || 0;
          if (Number.isInteger(pid) && pid > 0) {
            const g = productGroups.get(pid) || { id: pid, pid, qty: 0, value: 0, vat: 0, name_ar: '', name_en: '' };
            g.qty = Math.round((g.qty + qty) * 1000) / 1000;
            g.value += value; g.vat += vat;
            if (!g.name_ar) g.name_ar = item.name_ar || '';
            if (!g.name_en) g.name_en = item.name_en || '';
            productGroups.set(pid, g);
          } else {
            lineGroups.push({ id: 1e9 + idx, idx, pid: null, qty, value, vat, name_ar: item.name_ar || '', name_en: item.name_en || '' });
          }
        });
        const groups = [...productGroups.values()].sort((a, b) => a.id - b.id).concat(lineGroups);
        const allocate = (amount, weights) => {
          const out = new Map();
          if (!weights.length) return out;
          const totalWeight = weights.reduce((sum, g) => sum + g.weight, 0);
          const target = Math.round(Number(amount) || 0);
          if (totalWeight <= 0) {
            for (const g of weights) out.set(g.id, 0);
            out.set(weights[0].id, target);
            return out;
          }
          const parts = weights.map((g) => {
            const exact = (target * g.weight) / totalWeight;
            const base = Math.floor(exact);
            return { id: g.id, base, frac: exact - base };
          });
          let left = target - parts.reduce((sum, part) => sum + part.base, 0);
          parts.sort((a, b) => b.frac - a.frac || a.id - b.id);
          for (let i = 0; i < parts.length && left > 0; i++, left--) parts[i].base += 1;
          for (const part of parts) out.set(part.id, part.base);
          return out;
        };
        const paidValues = allocate(sale.total, groups.map((g) => ({ id: g.id, weight: Number(g.value) || 0 })));
        const paidVats = allocate(sale.vat, groups.map((g) => ({ id: g.id, weight: Number(g.vat) || 0 })));
        // A sale-level discount lowers what the customer actually paid, so a
        // refund has to come back at that same paid rate, never at list price.
        // Cumulative totals make partial returns add up to the exact paid amount.
        const makeLine = (g, qty, prev) => {
          const soldQty = Number(g.qty) || 0;
          const alreadyQty = Number(prev?.qty) || 0;
          const alreadyValue = Number(prev?.value) || 0;
          const left = Math.round((soldQty - alreadyQty) * 1000) / 1000;
          if (qty + alreadyQty > soldQty + 1e-9) throw { status: 400, code: 'too_many', message: `Only ${left} left to return for ${g.name_en || g.name_ar}.` };
          const paidValue = paidValues.get(g.id) ?? 0;
          const paidVat = paidVats.get(g.id) ?? 0;
          const doneQty = Math.min(soldQty, alreadyQty + qty);
          const lineTotal = Math.max(0, Math.round((paidValue * doneQty) / soldQty) - alreadyValue);
          // Refund the VAT charged on these items, so tax-free items and stores
          // with VAT turned off never take VAT back in the tax report.
          const priorVat = Math.round((paidVat * alreadyQty) / soldQty);
          const lineVat = Math.max(0, Math.min(lineTotal, Math.round((paidVat * doneQty) / soldQty) - priorVat));
          const unit = qty > 0 ? Math.round(lineTotal / qty) : 0;
          lines.push({ product_id: g.pid ?? null, name_ar: g.name_ar, name_en: g.name_en, qty, price: unit, line_total: lineTotal, vat: lineVat });
        };
        for (const [pid, qty] of wanted) {
          const g = productGroups.get(pid);
          if (!g) throw { status: 400, code: 'invalid', message: 'That product is not on this sale.' };
          const prev = this.one(`SELECT COALESCE(SUM(ri.qty),0) AS qty, COALESCE(SUM(ri.line_total),0) AS value
            FROM return_items ri JOIN returns r ON r.id=ri.return_id WHERE r.sale_id=? AND ri.product_id=?`, sale.id, pid);
          makeLine(g, qty, prev);
        }
        for (const [idx, qty] of wantedLines) {
          const g = lineGroups.find((x) => x.idx === idx);
          if (!g) throw { status: 400, code: 'invalid', message: 'Choose a product from the sale.' };
          const prev = this.one(`SELECT COALESCE(SUM(ri.qty),0) AS qty, COALESCE(SUM(ri.line_total),0) AS value
            FROM return_items ri JOIN returns r ON r.id=ri.return_id
            WHERE r.sale_id=? AND ri.product_id IS NULL AND COALESCE(ri.name_ar,'')=? AND COALESCE(ri.name_en,'')=?`, sale.id, g.name_ar, g.name_en);
          makeLine(g, qty, prev);
        }
      } else {
        for (const raw of rawItems) {
          const product = this.one('SELECT * FROM products WHERE id=?', Number(raw.product_id));
          if (!product) throw { status: 400, code: 'invalid', message: 'Product not found.' };
          const v = Number(raw.qty);
          if (!Number.isFinite(v) || v <= 0 || v > 999 || Math.abs(v * 1000 - Math.round(v * 1000)) > 1e-6)
            throw { status: 400, code: 'invalid', message: 'Quantity is out of range.' };
          const qty = Math.round(v * 1000) / 1000;
          const price = this.vInt(raw.price ?? product.price, 'price', { max: 100_000_000 });
          lines.push({ product_id: product.id, name_ar: product.name_ar, name_en: product.name_en, qty, price, line_total: Math.round(price * qty) });
        }
      }
      if (!lines.length) throw { status: 400, code: 'invalid', message: 'Choose at least one item to return.' };
      const total = lines.reduce((sum, l) => sum + l.line_total, 0);
      const vatEnabled = ({ ...DEFAULT_SETTINGS.store, ...this.getSetting('store') }).vat_enabled !== false;
      const vat = Math.max(0, Math.min(total, sale ? lines.reduce((sum, l) => sum + (Number(l.vat) || 0), 0) : (vatEnabled ? vatOf(total) : 0)));
      const customerId = sale?.customer_id || Number(body.customer_id) || null;
      // A credit sale is still owed by the customer: the return lowers their
      // balance instead of paying cash out on top of clearing the debt.
      const creditReturn = sale?.payment === 'credit' && !!customerId;
      const refundMethod = creditReturn ? 'account'
        : (['cash', 'card', 'mada', 'account'].includes(body.refund_method) ? body.refund_method : 'cash');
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

  // Stores that run on the Windows app in the cloud Worker: the online page
  // reads only the small daily summary rows sent from the local app.
  isReadOnlyOnline(request) {
    if (this.env.LOCAL_POS === '1') return false;
    let category = '';
    try { category = decodeURIComponent(request.headers.get('x-tenant-category') || ''); } catch { category = ''; }
    if (!category) category = (this.getSetting('tenant_meta') || {}).category || '';
    return isDesktopCategory(category);
  }
  cloudSalesOnly() {
    if (this.env.LOCAL_POS === '1') return false;
    return isDesktopCategory((this.getSetting('tenant_meta') || {}).category || '');
  }
  onlineOptions(request) {
    let raw = null;
    try { raw = JSON.parse(request.headers.get('x-tenant-online') || 'null'); } catch { raw = null; }
    if (!raw || typeof raw !== 'object') return null;
    return cleanOnlineOptions(raw);
  }
  cloudSummaries() {
    return this.all('SELECT day,updated_at,payload FROM cloud_summaries ORDER BY day').map((r) => {
      let data = {};
      try { data = JSON.parse(r.payload); } catch { data = {}; }
      return { day: r.day, updatedAt: r.updated_at, ...data };
    });
  }
  cloudDashboard(url, opts = null) {
    const showTotals = !opts || opts.totals !== false;
    const showEmployees = !opts || opts.employees !== false;
    const TZ = 3 * 3600_000, DAY = 86_400_000;
    const to = Number(url.searchParams.get('to')) || Date.now() + 1;
    const from = Number(url.searchParams.get('from')) || (to - DAY);
    const dayOf = (ts) => new Date(Number(ts) + TZ).toISOString().slice(0, 10);
    const fromDay = dayOf(from), toDay = dayOf(to);
    const list = this.cloudSummaries();
    const byDay = new Map(list.map((r) => [r.day, r]));
    const rangeRows = list.filter((r) => r.day >= fromDay && r.day <= toDay);
    const totals = { count: 0, gross: 0, discount: 0, total: 0, net: 0, vat: 0, cash: 0, card: 0, other: 0,
      returns: 0, returnCount: 0, expenses: 0, itemsSold: 0, profit: 0, refundsCash: 0, refundsCard: 0, refundsAccount: 0 };
    for (const r of rangeRows) {
      totals.count += Number(r.sales_count) || 0;
      totals.gross += Number(r.gross) || 0;
      totals.discount += Number(r.discount) || 0;
      totals.total += Number(r.total) || 0;
      totals.net += Number(r.net) || 0;
      totals.vat += Number(r.vat) || 0;
      totals.cash += Number(r.cash) || 0;
      totals.card += Number(r.card) || 0;
      totals.other += Number(r.other) || 0;
      totals.returns += Number(r.refunds) || 0;
      totals.returnCount += Number(r.returns_count) || 0;
      totals.expenses += Number(r.expenses) || 0;
      totals.itemsSold += Number(r.items_sold) || 0;
    }
    totals.netSales = totals.total - totals.returns;
    totals.grossNet = totals.gross;
    const todayStart = Math.floor((Date.now() + TZ) / DAY) * DAY;
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const key = new Date(todayStart - i * DAY).toISOString().slice(0, 10);
      const row = byDay.get(key);
      days.push({ date: key, count: Number(row?.sales_count) || 0, total: (Number(row?.total) || 0) - (Number(row?.refunds) || 0),
        items: Number(row?.items_sold) || 0, expenses: Number(row?.expenses) || 0 });
    }
    const empMap = new Map();
    for (const r of rangeRows) {
      for (const e of Array.isArray(r.employees) ? r.employees : []) {
        const name = String(e?.name || '').trim().slice(0, 80) || 'owner';
        const count = Number(e.count) || 0, total = Number(e.total) || 0, last = Number(e.last_ts) || 0;
        const row = empMap.get(name) || { name, count: 0, total: 0, last_ts: 0, days: [] };
        row.count += count; row.total += total; if (last > row.last_ts) row.last_ts = last;
        row.days.push({ day: r.day, count, total, last_ts: last });
        empMap.set(name, row);
      }
    }
    const employees = showEmployees ? [...empMap.values()].map((e) => ({
      ...e, avg_sale: e.count ? Math.round(e.total / e.count) : 0,
      days: e.days.sort((a, b) => (a.day < b.day ? 1 : -1)),
    })).sort((a, b) => b.total - a.total) : [];
    const visibleTotals = showTotals ? totals : {};
    const branch = this.defaultBranch() || { id: 1, name: '' };
    return {
      from, to, branch: { id: branch.id, name: branch.name || '' }, totals: visibleTotals, cloud: true,
      byPayment: showTotals ? [['cash', totals.cash], ['card', totals.card], ['other', totals.other]]
        .filter(([, total]) => total > 0).map(([method, total]) => ({ method, count: 0, total })) : [],
      top: [], recent: [], lowStock: [], expiring: [], customerBalance: 0, supplierBalance: 0,
      days: showTotals ? days : [], employees, session: null, branches: this.all('SELECT id,name FROM branches WHERE active=1 ORDER BY id'),
    };
  }
  cloudReport(kind, from, to, opts = null) {
    if (opts && opts.reports === false)
      throw { status: 403, code: 'feature_disabled', message: 'Reports are not enabled for this store.' };
    const TZ = 3 * 3600_000;
    const dayOf = (ts) => new Date(Number(ts) + TZ).toISOString().slice(0, 10);
    const fromDay = dayOf(from), toDay = dayOf(to);
    const rows = this.cloudSummaries().filter((r) => r.day >= fromDay && r.day <= toDay);
    const currency = String((this.getSetting('store') || {}).currency || 'SAR').slice(0, 12);
    const base = { kind, from, to, branch: '', currency };
    if (kind === 'sales_daily') {
      const out = rows.map((r) => ({
        day: r.day, count: Number(r.sales_count) || 0, sales: Number(r.total) || 0, refunds: Number(r.refunds) || 0,
        total: (Number(r.total) || 0) - (Number(r.refunds) || 0), net: Number(r.net) || 0,
        vat: Number(r.vat) || 0, discount: Number(r.discount) || 0, returns_count: Number(r.returns_count) || 0,
        expenses: Number(r.expenses) || 0, items_sold: Number(r.items_sold) || 0, avg_sale: Number(r.avg_sale) || 0,
      }));
      return { ...base, rows: out, total: out.reduce((sum, r) => sum + r.total, 0) };
    }
    if (kind === 'vat') {
      const out = rows.map((r) => ({
        day: r.day, sales: Number(r.total) || 0, refunds: Number(r.refunds) || 0,
        net: Number(r.net) || 0, vat: Number(r.vat) || 0, total: (Number(r.total) || 0) - (Number(r.refunds) || 0),
      }));
      return { ...base, rows: out, total: out.reduce((sum, r) => sum + r.total, 0) };
    }
    if (kind === 'payments') {
      const sum = (key) => rows.reduce((acc, r) => acc + (Number(r[key]) || 0), 0);
      const out = [['cash', sum('cash')], ['card', sum('card')], ['other', sum('other')]]
        .filter(([, total]) => total > 0).map(([method, total]) => ({ method, count: 0, sales: total, refunds: 0, total }));
      return { ...base, rows: out, total: out.reduce((sum, r) => sum + r.total, 0) };
    }
    return { ...base, rows: [], total: 0 };
  }

  dashboard(user, url, opts = null) {
    if (this.cloudSalesOnly()) return this.cloudDashboard(url, opts);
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
          LEFT JOIN (SELECT sale_id, product_id, SUM(COALESCE(cost,0) * qty) / SUM(qty) AS cost,
              SUM(price * qty) / SUM(qty) AS price FROM sale_items WHERE product_id IS NOT NULL GROUP BY sale_id, product_id) si
            ON si.sale_id=r2.sale_id AND si.product_id=ri.product_id
          LEFT JOIN products p ON p.id=ri.product_id
          WHERE r2.ts BETWEEN ? AND ? AND r2.branch_id=?) AS cost,
        (SELECT COALESCE(SUM(COALESCE(si2.price, ri.price) * ri.qty),0)
          FROM return_items ri
          JOIN returns r3 ON r3.id=ri.return_id
          LEFT JOIN (SELECT sale_id, product_id, SUM(COALESCE(cost,0) * qty) / SUM(qty) AS cost,
              SUM(price * qty) / SUM(qty) AS price FROM sale_items WHERE product_id IS NOT NULL GROUP BY sale_id, product_id) si2
            ON si2.sale_id=r3.sale_id AND si2.product_id=ri.product_id
          WHERE r3.ts BETWEEN ? AND ? AND r3.branch_id=?) AS gross`,
      from, to, branch.id, from, to, branch.id, from, to, branch.id);
    // Profit uses the sale net after any cart-level discount, not the listed item nets.
    const itemsCost = items.reduce((sum, i) => sum + (i.cost || 0) * i.qty, 0);
    totals.profit = totals.net - itemsCost - Number(returned.net || 0) + Number(returned.cost || 0);
    // Gross sales is what was sold at list price, so returned lines come back out
    // of it the same way they come out of sales, profit and cash.
    totals.returnedGross = Number(returned.gross || 0);
    totals.grossNet = totals.gross - totals.returnedGross;
    totals.refundsCash = refundsCash;
    totals.refundsCard = refundsCard;
    totals.refundsAccount = refundsAccount;
    totals.returnedCost = Number(returned.cost || 0);
    for (const s of sales) {
      if (s.payment !== 'split') continue;
      const rows = this.all('SELECT method, SUM(amount) AS amount FROM payments WHERE sale_id=? GROUP BY method', s.id);
      for (const p of rows) {
        if (p.method === 'cash') totals.cash += p.amount;
        else if (['card', 'mada'].includes(p.method)) totals.card += p.amount;
      }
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
      lowStock: this.all(`SELECT p.id,p.name_ar,p.name_en,p.low_stock,COALESCE(sl.qty,0) AS stock FROM products p
        LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=?
        WHERE p.active=1 AND COALESCE(sl.qty,0)<=p.low_stock ORDER BY stock ASC LIMIT 10`, branch.id),
      expiring: this.all(`SELECT id,name_ar,name_en,expiry FROM products WHERE active=1 AND expiry<>'' ORDER BY expiry LIMIT 10`),
      customerBalance: this.one('SELECT COALESCE(SUM(balance),0) AS n FROM customers WHERE active=1').n,
      supplierBalance: this.one('SELECT COALESCE(SUM(balance),0) AS n FROM suppliers WHERE active=1').n,
      days,
      session: session ? this.sessionSummary(session) : null,
      branches: this.all('SELECT id,name FROM branches WHERE active=1 ORDER BY id'),
    };
  }

  reportData(user, url, opts = null) {
    const kind = url.searchParams.get('kind') || 'sales_daily';
    const branch = this.branchFor(user, url.searchParams.get('branch'));
    const to = Number(url.searchParams.get('to')) || Date.now() + 1;
    const from = Number(url.searchParams.get('from')) || (to - 30 * 24 * 3600_000);
    if (this.cloudSalesOnly()) return this.cloudReport(kind, from, to, opts);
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
        case 'branches': {
          // A branch employee sees only their own branch in the branch comparison.
          const branchFilter = user.branchId ? ' AND s.branch_id=?' : '';
          return this.all(`SELECT b.name, COUNT(s.id) AS count, COALESCE(SUM(s.total),0) AS total FROM sales s
            JOIN branches b ON b.id=s.branch_id WHERE s.ts BETWEEN ? AND ? AND s.status='completed' AND s.kind='sale'${branchFilter}
            GROUP BY b.id ORDER BY total DESC`, from, to, ...(user.branchId ? [branch.id] : []));
        }
        case 'payments':
          return this.all(`SELECT s.payment AS method, COUNT(*) AS count, SUM(s.total) AS total FROM sales s WHERE ${scope}
            GROUP BY s.payment ORDER BY total DESC`, from, to, branch.id);
        case 'profit':
          return this.all(`SELECT date((s.ts+10800000)/1000,'unixepoch') AS day,
            SUM(si.line_net * (s.net * 1.0 / t.net)) AS net,
            SUM(COALESCE(si.cost,0)*si.qty) AS cost,
            SUM(si.line_net * (s.net * 1.0 / t.net)) - SUM(COALESCE(si.cost,0)*si.qty) AS profit
            FROM sale_items si JOIN sales s ON s.id=si.sale_id
            JOIN (SELECT sale_id, SUM(line_net) AS net FROM sale_items GROUP BY sale_id) t ON t.sale_id=s.id
            WHERE ${scope} AND t.net > 0 GROUP BY day ORDER BY day`, from, to, branch.id);
        case 'expenses':
          return this.all(`SELECT date((ts+10800000)/1000,'unixepoch') AS day, category, SUM(amount) AS total FROM expenses
            WHERE ts BETWEEN ? AND ? AND branch_id=? GROUP BY day, category ORDER BY day DESC`, from, to, branch.id);
        case 'vat':
          return this.all(`SELECT date((s.ts+10800000)/1000,'unixepoch') AS day, SUM(s.net) AS net, SUM(s.vat) AS vat, SUM(s.total) AS total
            FROM sales s WHERE ${scope} GROUP BY day ORDER BY day`, from, to, branch.id);
        case 'inventory':
          return this.all(`SELECT p.id, p.name_ar, p.name_en, p.category, p.barcode, COALESCE(sl.qty,0) AS stock,
            p.cost, p.price, COALESCE(sl.qty,0)*p.cost AS cost_value, COALESCE(sl.qty,0)*p.price AS retail_value,
            p.low_stock, p.expiry FROM products p LEFT JOIN stock_levels sl ON sl.product_id=p.id AND sl.branch_id=?
            WHERE p.active=1 ORDER BY p.name_en`, branch.id);
        case 'stock':
          return this.all(`SELECT m.ts, m.qty, m.kind, m.ref, m.note, m.employee, m.balance, p.name_en AS product
            FROM stock_moves m LEFT JOIN products p ON p.id=m.product_id WHERE m.ts BETWEEN ? AND ? AND m.branch_id=?
            ORDER BY m.id DESC LIMIT 500`, from, to, branch.id);
        case 'customers': {
          const branchFilter = user.branchId ? ' AND s.branch_id=?' : '';
          return this.all(`SELECT c.name, c.phone, COUNT(s.id) AS count, COALESCE(SUM(s.total),0) AS total, c.balance
            FROM customers c LEFT JOIN sales s ON s.customer_id=c.id AND s.status='completed' AND s.ts BETWEEN ? AND ?${branchFilter}
            GROUP BY c.id ORDER BY total DESC`, from, to, ...(user.branchId ? [branch.id] : []));
        }
        case 'suppliers': {
          const branchFilter = user.branchId ? ' AND pu.branch_id=?' : '';
          return this.all(`SELECT p.name, p.balance, COUNT(pu.id) AS count, COALESCE(SUM(pu.total),0) AS total
            FROM suppliers p LEFT JOIN purchases pu ON pu.supplier_id=p.id AND pu.ts BETWEEN ? AND ?${branchFilter}
            GROUP BY p.id ORDER BY total DESC`, from, to, ...(user.branchId ? [branch.id] : []));
        }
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
    return { ...base, rows: out, total: totalKey, currency: String((this.getSetting('store') || {}).currency || 'SAR').slice(0, 12) };
  }

  // Sales reports show sales, the refunds paid back in the same range, and the net kept.
  // Every figure that is a money total comes out after refunds so the columns add up.
  netOfReturns(kind, rows, from, to, branchId) {
    const range = 'r.ts BETWEEN ? AND ? AND r.branch_id=?';
    if (kind === 'profit') {
      // Profit comes after returns: refunded net leaves profit and the returned cost comes back.
      const refunds = this.all(`SELECT date((r.ts+10800000)/1000,'unixepoch') AS day, SUM(r.net) AS net
        FROM returns r WHERE ${range} GROUP BY day`, from, to, branchId);
      const costs = this.all(`SELECT date((r2.ts+10800000)/1000,'unixepoch') AS day, SUM(COALESCE(si.cost, p.cost, 0) * ri.qty) AS cost
        FROM return_items ri JOIN returns r2 ON r2.id=ri.return_id
        LEFT JOIN (SELECT sale_id, product_id, SUM(COALESCE(cost,0) * qty) / SUM(qty) AS cost
            FROM sale_items WHERE product_id IS NOT NULL GROUP BY sale_id, product_id) si
          ON si.sale_id=r2.sale_id AND si.product_id=ri.product_id
        LEFT JOIN products p ON p.id=ri.product_id
        WHERE r2.ts BETWEEN ? AND ? AND r2.branch_id=? GROUP BY day`, from, to, branchId);
      const map = new Map(rows.map((r) => [r.day, { day: r.day, net: Number(r.net || 0), cost: Number(r.cost || 0), profit: Number(r.profit || 0) }]));
      const rowFor = (day) => {
        if (!map.has(day)) map.set(day, { day, net: 0, cost: 0, profit: 0 });
        return map.get(day);
      };
      for (const f of refunds) rowFor(f.day).net -= Number(f.net || 0);
      for (const c of costs) rowFor(c.day).cost -= Number(c.cost || 0);
      return [...map.values()].map((r) => ({ ...r, profit: r.net - r.cost }))
        .sort((a, b) => String(a.day).localeCompare(String(b.day)));
    }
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
    if (clientRef) {
      // A sale queued while offline may be retried; the same reference never creates a second invoice.
      const dup = this.one('SELECT * FROM sales WHERE client_ref=?', clientRef);
      if (dup) return json({ sale: dup, items: this.all('SELECT * FROM sale_items WHERE sale_id=?', dup.id),
        payments: this.all('SELECT * FROM payments WHERE sale_id=?', dup.id), change: dup.change_due || 0,
        customer: dup.customer_id ? this.one('SELECT * FROM customers WHERE id=?', dup.customer_id) : null, duplicate: true });
    }
    const branch = this.branchFor(user, body.branch_id);
    const items = [];
    const priceOverrides = [];
    const neededByProduct = new Map();
    for (const line of body.items) {
      const product = this.one('SELECT * FROM products WHERE id=? AND active=1 AND stop_sale=0', Number(line.id));
      if (!product) throw { status: 400, code: 'invalid', message: 'A product in the cart is unavailable.' };
      const rawQty = Number(line.qty);
      if (!Number.isFinite(rawQty) || rawQty <= 0 || rawQty > 999 || Math.abs(rawQty * 1000 - Math.round(rawQty * 1000)) > 1e-6)
        throw { status: 400, code: 'invalid', message: 'Quantity is out of range.' };
      const qty = Math.round(rawQty * 1000) / 1000;
      // Count every line for the same product together, so two lines cannot oversell the stock.
      const needed = (neededByProduct.get(product.id) || 0) + qty;
      const available = this.stockAt(product.id, branch.id);
      if (!store.allow_negative && available < needed)
        throw { status: 400, code: 'out_of_stock', message: `${product.name_en || product.name_ar} has only ${available} left.` };
      neededByProduct.set(product.id, needed);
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
      const pctRaw = Number(line.discount ?? product.discount ?? 0);
      const pct = Number.isFinite(pctRaw) ? Math.max(0, Math.min(100, pctRaw)) : 0;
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
    if (gross > 0 && gross - discount <= 0) discount = gross - 1;
    if (discount > 0 && !user.permissions.includes('sales.discount'))
      throw { status: 403, code: 'permission', message: 'You cannot apply discounts.' };
    const appliedDiscount = Math.min(discount, gross);
    let total = Math.max(0, gross - appliedDiscount);
    // The cashier is always the signed-in employee. A client can never submit
    // another person's name to hide who made the sale.
    const cashier = String(user?.name || 'owner').slice(0, 60);
    const customerId = body.customer_id ? Number(body.customer_id) : null;
    const customer = customerId ? this.one('SELECT * FROM customers WHERE id=? AND active=1', customerId) : null;
    if (customerId && !customer) throw { status: 400, code: 'invalid', message: 'Customer not found.' };
    const rawPayments = Array.isArray(body.payments) ? body.payments
      : [{ method: body.payment, amount: body.paid ?? total }];
    const creditSale = body.payment === 'credit' || body.credit === true;
    const payments = [];
    for (const p of rawPayments) {
      const method = ['cash', 'card', 'mada', 'transfer', 'other'].includes(p.method) ? p.method : 'cash';
      // A free sale has a zero total, so a zero payment is valid here. A short
      // payment for a positive total is still rejected below.
      const amount = this.vInt(p.amount, 'payment amount', { min: 0, max: 100_000_000 });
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
    // Store only the money kept for the sale. Extra cash handed over is change.
    let unpaid = total;
    const appliedPayments = creditSale ? [] : payments.map((p) => {
      const amount = Math.min(p.amount, Math.max(0, unpaid));
      unpaid -= amount;
      return { ...p, amount };
    }).filter((p) => p.amount > 0);
    const paymentLabel = creditSale ? 'credit'
      : appliedPayments.length > 1 ? 'split'
        : (appliedPayments[0]?.method || payments[0]?.method || 'cash');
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
    const created = this.ctx.storage.transactionSync(() => {
      // Stock is checked again in the write transaction, so two bills saved at the
      // same moment can never sell the same last item twice.
      for (const [productId, needed] of neededByProduct) {
        const left = this.stockAt(productId, branch.id);
        if (!store.allow_negative && left < needed) {
          const name = items.find((it) => it.product.id === productId)?.product;
          throw { status: 400, code: 'out_of_stock', message: `${name?.name_en || name?.name_ar || 'Item'} has only ${left} left.` };
        }
      }
      // Check again inside the write transaction: two retries with the same
      // reference, or a crash before the reference was saved, can never make a second invoice.
      if (clientRef) {
        const dup = this.one('SELECT id FROM sales WHERE client_ref=?', clientRef);
        if (dup) return { duplicateId: dup.id };
      }
      let sequence = Number(this.getSetting('sequence')) || 0;
      let number;
      do {
        sequence += 1;
        number = invoiceNumber(sequence, this.getSetting('prefix') || 'SNS');
      } while (this.one('SELECT 1 AS x FROM sales WHERE number=?', number));
      this.setSetting('sequence', sequence);
      const saleId = this.run(`INSERT INTO sales(number,uuid,ts,iso,hijri,cashier,payment,gross,discount,total,net,vat,prev_hash,hash,qr,status,
        kind,customer_id,branch_id,session_id,employee,paid,change_due,note,client_ref${signed ? ',zatca_icv,zatca_pih,zatca_hash,zatca_xml,zatca_status' : ''})
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'completed','sale',?,?,?,?,?,?,?,?${signed ? ',?,?,?,?,?' : ''})`,
        number, saleUuid, Date.now(), iso, hijriNow(), cashier, paymentLabel, gross, appliedDiscount,
        total, net, vat, prevHash, hash, qr, customerId, branch.id, session?.id ?? null, user.name || 'owner',
        paidTotal, change, String(body.note ?? '').slice(0, 300), clientRef,
        ...(signed ? [signed.icv, signed.pihUsed, signed.invoiceHashB64, signed.signedXml, 'pending'] : []));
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
        for (const p of appliedPayments) this.sql.exec('INSERT INTO payments(sale_id,method,amount,ref) VALUES(?,?,?,?)',
          saleId, p.method, p.amount, p.ref);
      }
      if (customer && creditSale) this.sql.exec('UPDATE customers SET balance=balance+? WHERE id=?', total, customer.id);
      if (signed) {
        const z = this.getSetting('zatca');
        this.setSetting('zatca', { ...z, icv: signed.icv, pih: signed.pihNext });
      }
      return { id: saleId };
    });
    if (created.duplicateId) {
      const dup = this.one('SELECT * FROM sales WHERE id=?', created.duplicateId);
      return json({ sale: dup, items: this.all('SELECT * FROM sale_items WHERE sale_id=?', dup.id),
        payments: this.all('SELECT * FROM payments WHERE sale_id=?', dup.id), change: dup.change_due || 0,
        customer: dup.customer_id ? this.one('SELECT * FROM customers WHERE id=?', dup.customer_id) : null, duplicate: true });
    }
    const id = created.id;
    const saleCfg = this.alertSettings();
    const saleNumber = this.one('SELECT number FROM sales WHERE id=?', id)?.number || '';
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
    return json({ sale, items: itemsOut, payments: appliedPayments, change, customer });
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
function isDesktopCategory(category) {
  return DESKTOP_CATEGORIES.includes(String(category || '').toLowerCase());
}
function needsDesktopApp(category, productCount) {
  return isDesktopCategory(category) || Number(productCount) >= 8000;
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
    features,
    online: tenantOnline(tenant.online_opts),
    expired: subscriptionExpired(tenant),
    days_left: daysLeft,
  };
}

export class Platform extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.ctx = ctx;
    ctx.blockConcurrencyWhile(() => {
      this.sql.exec(PLATFORM_SCHEMA);
      const cols = this.sql.exec('PRAGMA table_info(tenants)').toArray().map((c) => c.name);
      if (!cols.includes('features')) this.sql.exec('ALTER TABLE tenants ADD COLUMN features TEXT');
      if (!cols.includes('email')) this.sql.exec("ALTER TABLE tenants ADD COLUMN email TEXT NOT NULL DEFAULT ''");
      if (!cols.includes('plan')) this.sql.exec("ALTER TABLE tenants ADD COLUMN plan TEXT NOT NULL DEFAULT ''");
      if (!cols.includes('subscription_ends_at')) this.sql.exec('ALTER TABLE tenants ADD COLUMN subscription_ends_at INTEGER');
      if (!cols.includes('sub_number')) this.sql.exec("ALTER TABLE tenants ADD COLUMN sub_number TEXT NOT NULL DEFAULT ''");
      if (!cols.includes('phone')) this.sql.exec("ALTER TABLE tenants ADD COLUMN phone TEXT NOT NULL DEFAULT ''");
      if (!cols.includes('amount')) this.sql.exec('ALTER TABLE tenants ADD COLUMN amount INTEGER NOT NULL DEFAULT 0');
      if (!cols.includes('category')) this.sql.exec("ALTER TABLE tenants ADD COLUMN category TEXT NOT NULL DEFAULT ''");
      if (!cols.includes('online_opts')) this.sql.exec('ALTER TABLE tenants ADD COLUMN online_opts TEXT');
      this.sql.exec("UPDATE tenants SET sub_number = 'SUB-' || printf('%06d', id) WHERE sub_number IS NULL OR sub_number = ''");
      this.sql.exec(
        `INSERT OR IGNORE INTO tenants(slug,name,owner,do_name,active,created_at)
         VALUES('sns','SnS POS','OBiz','pos-primary',1,?)`, Date.now());
    });
  }
  one(query, ...params) { return this.sql.exec(query, ...params).toArray()[0]; }
  all(query, ...params) { return this.sql.exec(query, ...params).toArray(); }
  run(query, ...params) {
    this.sql.exec(query, ...params).toArray();
    return this.one('SELECT last_insert_rowid() AS id').id;
  }
  getSetting(key) {
    const row = this.one('SELECT value FROM platform_settings WHERE key=?', key);
    try { return row ? JSON.parse(row.value) : null; } catch { return null; }
  }
  setSetting(key, value) {
    this.sql.exec('INSERT OR REPLACE INTO platform_settings(key,value) VALUES(?,?)', key, JSON.stringify(value));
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
    const row = this.one('SELECT * FROM admin_rate WHERE key=?', key);
    if (row && row.reset > now) {
      if (row.n >= max) return false;
      this.sql.exec('UPDATE admin_rate SET n=n+1 WHERE key=?', key);
    } else {
      this.sql.exec('INSERT OR REPLACE INTO admin_rate(key,n,reset) VALUES(?,1,?)', key, now + windowMs);
    }
    return true;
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
    const row = this.one('SELECT * FROM admin_sessions WHERE token_hash=? AND expires_at>?', tokenHash, Date.now());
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
    const row = this.one('SELECT slug,name,owner,email,plan,subscription_ends_at,do_name,active,features,sub_number,category,online_opts FROM tenants WHERE slug=?', String(slug));
    return row || null;
  }
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      return secureResponse(await this.route(request, url, path));
    } catch (error) {
      if (error && typeof error.status === 'number') return secureResponse(bad(error.status, error.code, error.message));
      console.error('Platform request failed', request.method, path, error);
      return secureResponse(bad(500, 'server_error', 'Something went wrong. Try again.'));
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
  vInt(value, field, { min = 0, max = 10_000_000 } = {}) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) throw { status: 400, code: 'invalid', message: `${field} is out of range.` };
    return n;
  }
  async route(request, url, path) {
    const method = request.method;
    assertSameOrigin(request);
    if (method === 'GET' && path === '/api/admin/state') {
      const account = this.getSetting('account');
      const user = await this.sessionUser(request);
      return json({
        needsSetup: false,
        authed: !!user,
        username: user ? String(account?.username || '') : '',
        featureDefs: FEATURE_DEFS,
        onlineOptionDefs: ONLINE_OPTION_DEFS,
      });
    }

    // The first platform admin is not created from the public cloud worker.
    if (method === 'POST' && path === '/api/admin/setup') {
      throw { status: 403, code: 'setup_disabled', message: 'Admin setup is disabled.' };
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
      const tenants = this.all('SELECT id,slug,name,owner,email,phone,plan,amount,subscription_ends_at,active,features,sub_number,created_at,category,online_opts FROM tenants ORDER BY id')
        .map(tenantSummary);
      return json({ tenants, featureDefs: FEATURE_DEFS, onlineOptionDefs: ONLINE_OPTION_DEFS });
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
      const online = cleanOnlineOptions(body.online);
      let password = body.password ? this.vStr(body.password, 'Password', { max: 200 }) : '';
      if (password && password.length < 8) throw { status: 400, code: 'weak_password', message: 'Use at least 8 characters.' };
      if (!password) password = newPassword();
      const doName = `tenant-${crypto.randomUUID()}`;
      const stub = this.env.POS.get(this.env.POS.idFromName(doName));
      await stub.adminInit({ password, name, email, category });
      const id = this.run('INSERT INTO tenants(slug,name,owner,email,phone,plan,amount,subscription_ends_at,do_name,active,features,sub_number,created_at,category,online_opts) VALUES(?,?,?,?,?,?,?,?,?,1,?,?,?,?,?)',
        slug, name, owner, email, phone, plan, amount, endsAt, doName, JSON.stringify(features), subscriptionNumber(0), Date.now(), category, JSON.stringify(online));
      this.sql.exec('UPDATE tenants SET sub_number=? WHERE id=?', subscriptionNumber(id), id);
      const tenant = this.one('SELECT id,slug,name,owner,email,phone,plan,amount,subscription_ends_at,active,features,sub_number,created_at,category,online_opts FROM tenants WHERE id=?', id);
      return json({ tenant: tenantSummary({ ...tenant, features }), password }, 201);
    }

    if (method === 'GET' && path === '/api/admin/requests') {
      const out = [];
      for (const tenant of this.all('SELECT * FROM tenants ORDER BY id')) {
        const stub = this.env.POS.get(this.env.POS.idFromName(tenant.do_name));
        try {
          for (const r of await stub.adminRequests()) out.push({ ...r, tenant_id: tenant.id, tenant_name: tenant.name, tenant_slug: tenant.slug });
        } catch { /* a store that cannot answer is skipped */ }
      }
      return json({ requests: out.sort((a, b) => b.ts - a.ts) });
    }
    const decideMatch = /^\/api\/admin\/tenants\/(\d+)\/requests\/(\d+)\/(approve|reject)$/.exec(path);
    if (method === 'POST' && decideMatch) {
      const tenant = this.one('SELECT * FROM tenants WHERE id=?', Number(decideMatch[1]));
      if (!tenant) throw { status: 404, code: 'not_found', message: 'Store not found.' };
      const stub = this.env.POS.get(this.env.POS.idFromName(tenant.do_name));
      return json(await stub.adminDecide(Number(decideMatch[2]), decideMatch[3] === 'approve'));
    }
    if (method === 'GET' && path === '/api/admin/backup-all') {
      const stores = [];
      for (const tenant of this.all('SELECT * FROM tenants ORDER BY id')) {
        const stub = this.env.POS.get(this.env.POS.idFromName(tenant.do_name));
        try { stores.push({ slug: tenant.slug, name: tenant.name, email: tenant.email, backup: await stub.adminBackup() }); }
        catch { stores.push({ slug: tenant.slug, name: tenant.name, error: 'backup failed' }); }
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
    const resetDataMatch = /^\/api\/admin\/tenants\/(\d+)\/reset-data$/.exec(path);
    if (resetDataMatch && method === 'POST') {
      const tenant = this.one('SELECT * FROM tenants WHERE id=?', Number(resetDataMatch[1]));
      if (!tenant) throw { status: 404, code: 'not_found', message: 'Store not found.' };
      const stub = this.env.POS.get(this.env.POS.idFromName(tenant.do_name));
      const result = await stub.adminResetAccount();
      return json({ ok: true, ...result });
    }
    const tenantAction = /^\/api\/admin\/tenants\/(\d+)\/(password|active|backup|features|subscription|account|online)$/.exec(path);
    if (tenantAction) {
      const tenant = this.one('SELECT * FROM tenants WHERE id=?', Number(tenantAction[1]));
      if (!tenant) throw { status: 404, code: 'not_found', message: 'Store not found.' };
      const stub = this.env.POS.get(this.env.POS.idFromName(tenant.do_name));
      if (tenantAction[2] === 'account' && method === 'POST') {
        const body = await this.readBody(request);
        const name = body.name === undefined ? tenant.name : this.vStr(body.name, 'Store name', { max: 120, req: true });
        const owner = body.owner === undefined ? (tenant.owner || '') : this.vStr(body.owner, 'Owner', { max: 120 });
        const email = body.email === undefined ? (tenant.email || '') : this.vStr(body.email, 'Owner email', { max: 120, req: true }).toLowerCase();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
          throw { status: 400, code: 'invalid_email', message: 'Enter a valid owner email.' };
        const phone = body.phone === undefined ? (tenant.phone || '') : this.vStr(body.phone, 'Phone', { max: 30 });
        await stub.adminSetAccount({ name, email });
        this.sql.exec('UPDATE tenants SET name=?, owner=?, email=?, phone=? WHERE id=?', name, owner, email, phone, tenant.id);
        const updated = this.one('SELECT id,slug,name,owner,email,phone,plan,amount,subscription_ends_at,active,features,sub_number,created_at,category,online_opts FROM tenants WHERE id=?', tenant.id);
        return json({ tenant: tenantSummary(updated) });
      }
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
        const updated = this.one('SELECT id,slug,name,owner,email,phone,plan,amount,subscription_ends_at,active,features,sub_number,created_at,category,online_opts FROM tenants WHERE id=?', tenant.id);
        return json({ tenant: tenantSummary(updated) });
      }
      if (tenantAction[2] === 'active' && method === 'POST') {
        const body = await this.readBody(request);
        const active = body.active ? 1 : 0;
        this.sql.exec('UPDATE tenants SET active=? WHERE id=?', active, tenant.id);
        const updated = this.one('SELECT id,slug,name,owner,email,phone,plan,amount,subscription_ends_at,active,features,sub_number,created_at,category,online_opts FROM tenants WHERE id=?', tenant.id);
        return json({ tenant: tenantSummary(updated) });
      }
      if (tenantAction[2] === 'features' && method === 'POST') {
        const body = await this.readBody(request);
        if (!Array.isArray(body.features)) throw { status: 400, code: 'invalid', message: 'Send a feature list.' };
        const existingFeatures = tenantFeatures(tenant.features) || [];
        const keepFeatures = existingFeatures.filter((key) => !FEATURE_KEYS.includes(key));
        const features = [...new Set([...cleanFeatureList(body.features), ...keepFeatures])];
        this.sql.exec('UPDATE tenants SET features=? WHERE id=?', JSON.stringify(features), tenant.id);
        const updated = this.one('SELECT id,slug,name,owner,email,phone,plan,amount,subscription_ends_at,active,features,sub_number,created_at,category,online_opts FROM tenants WHERE id=?', tenant.id);
        return json({ tenant: tenantSummary({ ...updated, features }) });
      }
      if (tenantAction[2] === 'online' && method === 'POST') {
        const body = await this.readBody(request);
        const existingOnline = tenantOnline(tenant.online_opts);
        const online = { ...existingOnline, ...cleanOnlineOptions(body.online ?? body) };
        this.sql.exec('UPDATE tenants SET online_opts=? WHERE id=?', JSON.stringify(online), tenant.id);
        const updated = this.one('SELECT id,slug,name,owner,email,phone,plan,amount,subscription_ends_at,active,features,sub_number,created_at,category,online_opts FROM tenants WHERE id=?', tenant.id);
        return json({ tenant: tenantSummary(updated) });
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
