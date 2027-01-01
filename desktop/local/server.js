// Local SnS PoS server for the Windows desktop edition.
// All POS logic runs here, in this process, against a local SQLite database.
// No Cloudflare Worker, Cloudflare Durable Object, or internet connection is used.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { openSqlite } from './sqlite.js';
import * as worker from './worker-local.js';
import dgram from 'node:dgram';
import net from 'node:net';
let buildReceiptBytes;
try { ({ buildReceiptBytes } = await import('../public/js/escpos.js')); }
catch { ({ buildReceiptBytes } = await import('../../public/js/escpos.js')); }

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKUP_KEEP = 30;
const AUTO_BACKUP_HOURS = 24;

const MAX_BODY_BYTES = 32 * 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const stamp = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

function serveStatic(publicDir, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname.split('?')[0]); } catch { return new Response('Not found', { status: 404 }); }
  if (rel.includes('\0')) return new Response('Not found', { status: 404 });
  if (rel === '/' || /^\/s\/[a-z0-9-]+\/?$/.test(rel)) rel = '/index.html';
  else if (rel === '/admin' || rel === '/admin/') rel = '/admin.html';
  else if (rel === '/download' || rel === '/download/') rel = '/download.html';
  // Platform admin and public download pages do not belong to the local POS.
  const baseName = path.basename(rel).toLowerCase();
  if (baseName === 'admin.html' || baseName === 'download.html') return new Response('Not found', { status: 404 });
  const target = path.resolve(publicDir, '.' + rel);
  if (!target.startsWith(path.resolve(publicDir) + path.sep)) {
    return new Response('Not found', { status: 404 });
  }
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
  }
  const data = fs.readFileSync(target);
  const headers = {
    'content-type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
    'cache-control': pathname.startsWith('/api/') ? 'no-store' : 'no-cache',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'strict-origin-when-cross-origin',
  };
  // The hidden desktop print window loads a temp file (file://), so its font
  // requests come from an opaque origin. Allow local fonts there; otherwise the
  // printout uses fallback fonts and can wrap or measure differently from the UI.
  if (rel.startsWith('/fonts/')) headers['access-control-allow-origin'] = '*';
  return new Response(data, { status: 200, headers });
}

export async function startLocalServer({ dataDir, publicDir, adminOnly = false, noLogin = false, onlineLock = false, port = 0, netFetch = null, cloudCatchUpDelayMs = 15000, cloudRetryMs = 10 * 60_000 }) {
  // The Electron main process passes Chromium's network fetch so internet checks
  // and cloud sync use the same proxy, DNS and certificates as Chrome.
  const internetFetch = typeof netFetch === 'function' ? netFetch : (typeof fetch === 'function' ? fetch : null);
  const dirs = {
    root: dataDir,
    database: path.join(dataDir, 'database'),
    backups: path.join(dataDir, 'backups'),
    logs: path.join(dataDir, 'logs'),
    config: path.join(dataDir, 'config'),
    licence: path.join(dataDir, 'licence'),
  };
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true });
  const dbFile = path.join(dirs.database, 'pos.sqlite');

  let store = null;

  async function buildStore() {
    const sqlite = await openSqlite(dbFile);
    const ctx = {
      storage: {
        sql: sqlite,
        transactionSync: (fn) => sqlite.transactionSync(fn),
      },
      blockConcurrencyWhile(fn) { return fn(); },
    };
    const localEnv = { LOCAL_POS: '1' };
    const pos = new worker.Pos(ctx, localEnv);
    const posStub = { fetch: (request) => pos.fetch(request) };
    const tenant = {
      slug: 'sns',
      name: 'SnS POS',
      do_name: 'pos-primary',
      active: 1,
      features: null,
      sub_number: '',
      plan: '',
      subscription_ends_at: null,
    };
    const platform = {
      async resolveTenant(slug) { return slug === 'sns' ? tenant : null; },
      async fetch() { return new Response(JSON.stringify({ error: { code: 'not_found', message: 'Not found.' } }), { status: 404, headers: { 'content-type': 'application/json' } }); },
    };
    const env = {
      LOCAL_POS: '1',
      POS: { idFromName: () => 'pos-primary', get: () => posStub },
      PLATFORM: { idFromName: () => 'platform', get: () => platform },
      ASSETS: {
        fetch: (request) => {
          const url = new URL(request.url);
          return Promise.resolve(serveStatic(publicDir, url.pathname));
        },
      },
    };
    return { sqlite, pos, env };
  }

  async function openWithRepair() {
    let firstError = null;
    try {
      const first = await buildStore();
      if (first.sqlite.integrityCheck()) return first;
      try { first.sqlite.close(); } catch { /* ignore */ }
    } catch (error) { firstError = error; }
    // Automatic repair: try the newest local backups before giving up.
    for (const b of listBackups()) {
      try {
        try { if (fs.existsSync(dbFile)) fs.copyFileSync(dbFile, dbFile + '.broken'); } catch { /* ignore */ }
        fs.copyFileSync(path.join(dirs.backups, b.name), dbFile);
        for (const suffix of ['-wal', '-shm']) { try { fs.rmSync(dbFile + suffix, { force: true }); } catch { /* ignore */ } }
        const repaired = await buildStore();
        if (repaired.sqlite.integrityCheck()) {
          console.log('SnS PoS recovered the database from backup', b.name);
          return repaired;
        }
        try { repaired.sqlite.close(); } catch { /* ignore */ }
      } catch { /* try the next backup */ }
    }
    throw firstError || new Error('The local database could not be opened.');
  }
  store = await openWithRepair();

  // Test edition only: keep one local owner session so the POS opens without
  // a sign-in screen. The store data and business rules stay exactly the same.
  const autoLogin = noLogin ? {
    token: crypto.randomBytes(32).toString('hex'),
    csrf: crypto.randomBytes(24).toString('hex'),
  } : null;
  if (autoLogin) autoLogin.tokenHash = crypto.createHash('sha256').update(autoLogin.token).digest('hex');

  async function ensureAutoLogin() {
    if (!autoLogin) return;
    if (!store.pos.hasAccount()) {
      const randomPass = crypto.randomBytes(32).toString('hex');
      store.pos.setSetting('account', { pass: await store.pos.hashPassword(randomPass), email: '' });
    }
    store.sqlite.exec(
      "INSERT INTO sessions(token_hash, csrf, expires_at, employee_id, role) VALUES(?,?,?,NULL,'owner') " +
      'ON CONFLICT(token_hash) DO UPDATE SET csrf=excluded.csrf, expires_at=excluded.expires_at',
      autoLogin.tokenHash, autoLogin.csrf, Date.now() + 3650 * 24 * 3600_000,
    );
  }
  if (autoLogin) await ensureAutoLogin();

  async function reopenStore() {
    try { store.sqlite.close(); } catch { /* ignore */ }
    for (const suffix of ['-wal', '-shm']) {
      try { fs.rmSync(dbFile + suffix, { force: true }); } catch { /* ignore */ }
    }
    store = await buildStore();
  }

  function listBackups() {
    return fs.readdirSync(dirs.backups)
      .filter((f) => f.endsWith('.sqlite'))
      .map((f) => {
        const st = fs.statSync(path.join(dirs.backups, f));
        return { name: f, size: st.size, createdAt: st.mtimeMs };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  function pruneBackups() {
    const list = listBackups();
    for (const old of list.slice(BACKUP_KEEP)) {
      try { fs.rmSync(path.join(dirs.backups, old.name), { force: true }); } catch { /* ignore */ }
    }
  }

  function createBackup(reason = 'manual') {
    const label = String(reason).replace(/[^a-z0-9-]/gi, '') || 'manual';
    let name = `pos-${stamp()}-${label}.sqlite`;
    let file = path.join(dirs.backups, name);
    for (let n = 2; fs.existsSync(file); n++) {
      name = `pos-${stamp()}-${label}-${n}.sqlite`;
      file = path.join(dirs.backups, name);
    }
    store.sqlite.backupTo(file);
    pruneBackups();
    return { name, size: fs.statSync(file).size, createdAt: Date.now() };
  }

  // First backup on launch when none exists in the last 24 hours.
  const recent = listBackups()[0];
  if (!recent || Date.now() - recent.createdAt > AUTO_BACKUP_HOURS * 3600_000) {
    try { createBackup('auto'); } catch { /* does not block startup */ }
  }
  const backupTimer = setInterval(() => {
    try {
      if (store.sqlite.integrityCheck()) createBackup('daily');
    } catch { /* keep running */ }
  }, AUTO_BACKUP_HOURS * 3600_000);
  if (typeof backupTimer.unref === 'function') backupTimer.unref();

  function jsonResponse(data, status = 200) {
    return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
  }

  function dbSummary() {
    try {
      const products = store.sqlite.exec('SELECT COUNT(*) AS n FROM products').toArray()[0]?.n || 0;
      const sales = store.sqlite.exec('SELECT COUNT(*) AS n FROM sales').toArray()[0]?.n || 0;
      const sellerRow = store.sqlite.exec("SELECT value FROM settings WHERE key='seller'").toArray()[0];
      let seller = {};
      try { seller = sellerRow ? JSON.parse(sellerRow.value) : {}; } catch { seller = {}; }
      return { storeName: seller.name || '', products, sales };
    } catch {
      return { storeName: '', products: 0, sales: 0 };
    }
  }

  const ADMIN_SECURITY = {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'strict-origin-when-cross-origin',
  };
  async function handleLocalAdmin(req, res, url) {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const file = path.join(__dirname, 'admin', 'local-admin.html');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...ADMIN_SECURITY });
      res.end(fs.readFileSync(file));
      return true;
    }
    if (url.pathname === '/local-admin/api/status' && req.method === 'GET') {
      const summary = dbSummary();
      const backups = listBackups();
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...ADMIN_SECURITY });
      res.end(JSON.stringify({
        ...summary,
        edition: 'admin',
        dataDir: dirs.root,
        databaseFile: dbFile,
        databaseDriver: store.sqlite.driver,
        databaseHealthy: store.sqlite.integrityCheck(),
        backups,
        lastBackup: backups[0] ? new Date(backups[0].createdAt).toISOString() : '',
        version: '1.0.0',
      }));
      return true;
    }
    if (url.pathname === '/local-admin/api/backup' && req.method === 'POST') {
      try {
        const backup = createBackup('manual');
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...ADMIN_SECURITY });
        res.end(JSON.stringify({ ok: true, backup, backups: listBackups() }));
      } catch (error) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...ADMIN_SECURITY });
        res.end(JSON.stringify({ ok: false, message: 'We could not create the backup. Check free disk space and try again.' }));
      }
      return true;
    }
    if (url.pathname === '/local-admin/api/restore' && req.method === 'POST') {
      const body = await readBody(req).then((b) => { try { return JSON.parse(b || '{}'); } catch { return {}; } });
      const name = String(body.file || '');
      const source = path.join(dirs.backups, path.basename(name));
      if (!name || path.basename(name) !== name || !fs.existsSync(source)) {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...ADMIN_SECURITY });
        res.end(JSON.stringify({ ok: false, message: 'Choose a backup file from the list.' }));
        return true;
      }
      const header = fs.readFileSync(source).subarray(0, 16).toString('binary');
      if (header !== 'SQLite format 3\0') {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...ADMIN_SECURITY });
        res.end(JSON.stringify({ ok: false, message: 'That file is not a valid SnS backup.' }));
        return true;
      }
      let safety = null;
      try {
        safety = createBackup('before-restore');
        store.sqlite.close();
        fs.copyFileSync(source, dbFile);
        await reopenStore();
        if (!store.sqlite.integrityCheck()) throw new Error('integrity');
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...ADMIN_SECURITY });
        res.end(JSON.stringify({ ok: true, backups: listBackups() }));
      } catch {
        // Put the prior data back so a failed restore never leaves the store broken.
        if (safety) {
          try {
            try { store.sqlite.close(); } catch { /* already closed */ }
            fs.copyFileSync(path.join(dirs.backups, safety.name), dbFile);
            await reopenStore();
          } catch { /* keep the original error */ }
        }
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...ADMIN_SECURITY });
        res.end(JSON.stringify({ ok: false, message: 'We could not restore that backup. Your current data was kept safe.' }));
      }
      return true;
    }
    return false;
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const declared = Number(req.headers['content-length'] || 0);
      if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
        const error = new Error('The request is too large.'); error.status = 413; reject(error); return;
      }
      const chunks = [];
      let total = 0;
      let done = false;
      req.on('data', (c) => {
        if (done) return;
        total += c.length;
        if (total > MAX_BODY_BYTES) {
          done = true;
          const error = new Error('The request is too large.'); error.status = 413; reject(error);
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => { if (done) return; done = true; resolve(Buffer.concat(chunks).toString('utf8')); });
      req.on('error', (error) => { if (done) return; done = true; reject(error); });
    });
  }

  // ---------- local connector (products sync between computers) ----------
  const CONNECTOR_FILE = path.join(dirs.config, 'connector.json');
  function readConnector() {
    try { const c = JSON.parse(fs.readFileSync(CONNECTOR_FILE, 'utf8')); if (!c || typeof c !== 'object') throw new Error('bad'); if (!('secret' in c)) c.secret = ''; return c; } catch { return { enabled: false, role: 'off', peers: [], autoDiscover: true, secret: '' }; }
  }
  function writeConnector(cfg) {
    try { fs.writeFileSync(CONNECTOR_FILE, JSON.stringify(cfg)); } catch { /* keep */ }
  }
  let actualPort = port;
  const connectorSelfId = crypto.randomUUID();
  let connectorPeers = []; // urls
  let connectorLastPushHash = '';
  let connectorLastPullHash = '';
  let connectorLastSyncAt = 0;
  let connectorDiscovery = null;
  // UDP discovery
  try {
    const discoveredPeers = new Map(); // peer id -> last known url
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('error', () => {});
    sock.on('message', (msg, rinfo) => {
      let d; try { d = JSON.parse(msg.toString('utf8')); } catch { return; }
      if (!d || d.type !== 'connector-presence' || d.id === connectorSelfId) return;
      const cfg = readConnector();
      if (!cfg.enabled || cfg.autoDiscover === false) return;
      // Inventory peers announce as inventory; cashiers collect them.
      const url = `http://${rinfo.address}:${d.port}`;
      const wanted = (d.role === 'inventory' && cfg.role === 'cashier')
        || (d.role === 'cashier' && cfg.role === 'inventory');
      if (!wanted) return;
      // The same computer can get a new address from DHCP. Drop its old address
      // so syncing does not keep trying a dead peer.
      const previous = discoveredPeers.get(d.id);
      if (previous && previous !== url) connectorPeers = connectorPeers.filter((p) => p !== previous);
      discoveredPeers.set(d.id, url);
      if (!connectorPeers.includes(url)) { connectorPeers.push(url); console.log(`Connector found ${d.role} at`, url); }
    });
    sock.bind(9877, () => { try { sock.setBroadcast(true); } catch {} });
    const bTimer = setInterval(() => {
      const cfg = readConnector();
      if (!cfg.enabled || cfg.role === 'off') return;
      const payload = Buffer.from(JSON.stringify({ type: 'connector-presence', id: connectorSelfId, role: cfg.role, port: actualPort }));
      try { sock.send(payload, 0, payload.length, 9877, '255.255.255.255'); } catch {}
    }, 3000);
    if (typeof bTimer.unref === 'function') bTimer.unref();
    connectorDiscovery = { sock, bTimer };
  } catch { /* discovery optional */ }

  function connectorCatalog() {
    try {
      const rows = store.sqlite.exec(`SELECT id,name_ar,name_en,category,barcode,unit,price,cost,low_stock,expiry,stop_sale,note,discount,tax,active,sort FROM products`).toArray();
      return rows.map((r) => ({
        id: r.id, name_ar: r.name_ar, name_en: r.name_en, category: r.category, barcode: r.barcode,
        unit: r.unit, price: r.price, cost: r.cost, low_stock: r.low_stock, expiry: r.expiry,
        stop_sale: r.stop_sale, note: r.note, discount: r.discount, tax: r.tax, active: r.active, sort: r.sort,
      }));
    } catch { return []; }
  }
  function catalogHash(list) { try { return crypto.createHash('sha1').update(JSON.stringify(list)).digest('hex'); } catch { return ''; } }

  async function connectorFetch(url, init = {}, ms = 8000) {
    if (typeof internetFetch !== 'function') {
      // fall back to node http/https for local network
    }
    // Use node http for local addresses (works without internetFetch).
    return new Promise((resolve) => {
      try {
        const u = new URL(url);
        const lib = u.protocol === 'https:' ? https : http;
        const req = lib.request(u, { method: init.method || 'GET', headers: init.headers || {}, timeout: ms }, (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let data = null; try { data = JSON.parse(text); } catch { data = text; }
            resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data });
          });
        });
        req.on('timeout', () => { req.destroy(); resolve({ ok: false, status: 0, data: null }); });
        req.on('error', () => resolve({ ok: false, status: 0, data: null }));
        if (init.body) req.write(init.body);
        req.end();
      } catch { resolve({ ok: false, status: 0, data: null }); }
    });
  }

  async function handleLocalPrint(req, res) {
    const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(data)); };
    if (req.method !== 'POST') { send(405, { error: 'method not allowed' }); return true; }
    let body = '';
    try { body = await readBody(req); } catch (error) { send(error?.status || 400, { error: error?.status === 413 ? 'request too large' : 'bad request' }); return true; }
    let parsed;
    try { parsed = JSON.parse(body || '{}'); } catch { send(400, { error: 'bad json' }); return true; }
    const printer = parsed.printer || {};
    const doc = parsed.doc || {};
    const host = String(printer.host || '').trim();
    const port = Number(printer.port) || 9100;
    if (!host) { send(400, { error: 'missing printer host' }); return true; }
    const bytes = buildReceiptBytes(doc, {
      encoding: printer.encoding || 'cp1256',
      paperWidth: printer.paper_width || '80',
      arabic: printer.arabic !== 0 && printer.arabic !== false,
      autocut: printer.autocut !== 0 && printer.autocut !== false,
      copies: printer.copies || 1,
    });
    try {
      await new Promise((resolve, reject) => {
        const sock = net.createConnection({ host, port, timeout: 8000 }, () => {
          sock.write(Buffer.from(bytes));
          sock.end();
        });
        sock.on('close', () => resolve());
        sock.on('error', reject);
        sock.on('timeout', () => { sock.destroy(); reject(new Error('timeout')); });
      });
      send(200, { ok: true, printed: true });
    } catch (e) {
      send(502, { ok: false, error: String(e?.message || e) });
    }
    return true;
  }

  async function handleConnector(req, res, url) {
    const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(data)); };
    // The shared secret protects product data between computers. The local
    // settings screen also calls /status and /config from the same origin, so
    // those two routes must stay usable after a secret is saved; otherwise the
    // owner cannot read the status or turn the connector off again.
    const cfgAuth = readConnector();
    const needsSecret = url.pathname === '/local-connector/products';
    if (needsSecret && cfgAuth.secret) {
      const supplied = String(req.headers['x-connector-secret'] || '');
      if (supplied !== cfgAuth.secret) { send(401, { error: 'bad or missing connector secret' }); return true; }
    }
    if (url.pathname === '/local-connector/status' && req.method === 'GET') {
      const cfg = readConnector();
      send(200, { enabled: !!cfg.enabled, role: cfg.role || 'off', peers: connectorPeers, lastSyncAt: connectorLastSyncAt, secret: cfg.secret || '' });
      return true;
    }
    if (url.pathname === '/local-connector/config' && req.method === 'POST') {
      const body = await readBody(req).then((b) => { try { return JSON.parse(b || '{}'); } catch { return {}; } });
      const cfg = readConnector();
      if (typeof body.enabled === 'boolean') cfg.enabled = body.enabled;
      if (typeof body.role === 'string') cfg.role = body.role;
      if (Array.isArray(body.peers)) cfg.peers = body.peers;
      if (typeof body.autoDiscover === 'boolean') cfg.autoDiscover = body.autoDiscover;
      if (typeof body.secret === 'string') cfg.secret = body.secret;
      if (cfg.enabled && !cfg.secret) cfg.secret = crypto.randomBytes(16).toString('hex');
      if (Array.isArray(cfg.peers)) for (const p of cfg.peers) if (!connectorPeers.includes(p)) connectorPeers.push(p);
      writeConnector(cfg);
      send(200, { ok: true, config: cfg });
      return true;
    }
    if (url.pathname === '/local-connector/products' && req.method === 'GET') {
      send(200, { products: connectorCatalog() });
      return true;
    }
    if (url.pathname === '/local-connector/products' && req.method === 'POST') {
      const body = await readBody(req).then((b) => { try { return JSON.parse(b || '{}'); } catch { return {}; } });
      const incoming = Array.isArray(body.products) ? body.products : [];
      let applied = 0;
      for (const p of incoming) {
        if (!p || !p.id) continue;
        try {
          const existing = store.sqlite.exec('SELECT id FROM products WHERE id=?', p.id).toArray();
          const cols = ['name_ar','name_en','category','barcode','unit','price','cost','low_stock','expiry','stop_sale','note','discount','tax','active','sort'];
          const vals = [p.name_ar,p.name_en,p.category,p.barcode,p.unit,p.price,p.cost,p.low_stock,p.expiry,p.stop_sale,p.note,p.discount,p.tax,p.active,p.sort];
          if (existing.length) {
            const set = cols.map((c) => `${c}=?`).join(',');
            store.sqlite.exec(`UPDATE products SET ${set} WHERE id=?`, ...vals, p.id);
          } else {
            store.sqlite.exec(`INSERT INTO products(id,${cols.join(',')},stock) VALUES(?,${cols.map(()=>'?').join(',')},0)`, p.id, ...vals);
          }
          applied++;
        } catch { /* skip bad row */ }
      }
      send(200, { ok: true, applied });
      return true;
    }
    return false;
  }

  // Sync loop
  const connectorTimer = setInterval(async () => {
    const cfg = readConnector();
    if (!cfg.enabled || cfg.role === 'off') return;
    const manual = Array.isArray(cfg.peers) ? cfg.peers : [];
    for (const p of manual) if (!connectorPeers.includes(p)) connectorPeers.push(p);
    if (cfg.role === 'inventory') {
      const list = connectorCatalog();
      const hash = catalogHash(list);
      if (hash === connectorLastPushHash) return;
      let allSent = connectorPeers.length > 0;
      for (const peerUrl of connectorPeers) {
        try {
          const headers = { 'content-type': 'application/json' };
          const scfg = readConnector();
          if (scfg.secret) headers['x-connector-secret'] = scfg.secret;
          const r = await connectorFetch(peerUrl.replace(/\/$/, '') + '/local-connector/products', { method: 'POST', headers, body: JSON.stringify({ products: list }) });
          if (r.ok) connectorLastSyncAt = Date.now();
          else allSent = false;
        } catch { allSent = false; }
      }
      // Remember the hash only after every peer took the list. A failed push
      // tries again on the next tick instead of waiting for a catalogue change.
      if (allSent) connectorLastPushHash = hash;
    } else if (cfg.role === 'cashier') {
      // Try every known inventory peer. A dead first peer must not stop the
      // cashier from taking the catalogue from a working one.
      const headers = {};
      const scfg = readConnector();
      if (scfg.secret) headers['x-connector-secret'] = scfg.secret;
      for (const peerUrl of connectorPeers.slice()) {
        try {
          const r = await connectorFetch(peerUrl.replace(/\/$/, '') + '/local-connector/products', { method: 'GET', headers });
          if (!r.ok || !Array.isArray(r.data?.products)) continue;
          const incoming = r.data.products;
          const hash = catalogHash(incoming);
          if (hash !== connectorLastPullHash) {
            // apply
            let applied = 0;
            for (const p of incoming) {
              if (!p || !p.id) continue;
              try {
                const existing = store.sqlite.exec('SELECT id FROM products WHERE id=?', p.id).toArray();
                const cols = ['name_ar','name_en','category','barcode','unit','price','cost','low_stock','expiry','stop_sale','note','discount','tax','active','sort'];
                const vals = [p.name_ar,p.name_en,p.category,p.barcode,p.unit,p.price,p.cost,p.low_stock,p.expiry,p.stop_sale,p.note,p.discount,p.tax,p.active,p.sort];
                if (existing.length) {
                  const set = cols.map((c) => `${c}=?`).join(',');
                  store.sqlite.exec(`UPDATE products SET ${set} WHERE id=?`, ...vals, p.id);
                } else {
                  store.sqlite.exec(`INSERT INTO products(id,${cols.join(',')},stock) VALUES(?,${cols.map(()=>'?').join(',')},0)`, p.id, ...vals);
                }
                applied++;
              } catch { /* skip */ }
            }
            connectorLastPullHash = hash;
            if (applied > 0) connectorLastSyncAt = Date.now();
          }
          break; // one working inventory peer is enough
        } catch { /* try the next peer */ }
      }
    }
  }, 5000);
  if (typeof connectorTimer.unref === 'function') connectorTimer.unref();

  // ---------- 3-day online sign-in lock ----------
  // The desktop app records each successful online owner sign-in. After 72 hours,
  // online or offline, it locks and asks for the owner sign-in while online.
  const LOCK_MS = 3 * 24 * 3600_000;
  const onlineFile = path.join(dirs.licence, 'online.json');
  let lastOnlineAt = Date.now();
  try {
    const saved = JSON.parse(fs.readFileSync(onlineFile, 'utf8'));
    if (Number(saved?.lastOnlineAt) > 0) lastOnlineAt = Number(saved.lastOnlineAt);
  } catch { /* first run */ }
  let lastOnlineCheck = 0;
  let onlineNow = true;
  function saveOnline() {
    try { fs.writeFileSync(onlineFile, JSON.stringify({ lastOnlineAt })); } catch { /* keep in memory */ }
  }
  saveOnline();
  function pingOne(url, timeoutMs = 4000) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => { if (!done) { done = true; resolve(ok); } };
      try {
        const lib = url.startsWith('https:') ? https : http;
        const req = lib.get(url, { timeout: timeoutMs }, (res) => {
          res.resume();
          finish(res.statusCode >= 200 && res.statusCode < 400);
        });
        req.on('timeout', () => { req.destroy(); finish(false); });
        req.on('error', () => finish(false));
      } catch { finish(false); }
    });
  }
  async function pingWithChromeFetch(url, timeoutMs = 4000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await netFetch(url, { method: 'GET', cache: 'no-store', signal: controller.signal });
      try { await res.arrayBuffer(); } catch { /* ignore body */ }
      return res.status >= 200 && res.status < 400;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
  async function pingInternet() {
    const urls = process.env.SNS_ONLINE_CHECK_URL
      ? [process.env.SNS_ONLINE_CHECK_URL]
      : ['https://www.google.com/generate_204', 'https://cloudflare.com/cdn-cgi/trace'];
    for (const url of urls) {
      const ok = typeof netFetch === 'function' ? await pingWithChromeFetch(url) : await pingOne(url);
      if (ok) return true;
    }
    return false;
  }
  let onlineCheck = null;
  async function checkInternet(force = false) {
    if (!force && Date.now() - lastOnlineCheck < 5 * 60_000) return { online: onlineNow, checked: false };
    if (onlineCheck) return onlineCheck;
    onlineCheck = (async () => {
      lastOnlineCheck = Date.now();
      onlineNow = await pingInternet();
      // Internet checks never extend the 3-day timer. Only enrolment or a
      // successful online owner unlock resets the last sign-in time.
      return { online: onlineNow, checked: true };
    })().finally(() => { onlineCheck = null; });
    return onlineCheck;
  }
  // The lock screen is for an existing store whose last online owner sign-in was
  // over three days ago, even if the computer stayed online. A fresh install
  // without an account sees the first-run sign-in screen instead.
  function licenceLocked() { return !!onlineLock && store.pos.hasAccount() && Date.now() - lastOnlineAt > LOCK_MS; }
  function licenceInfo() {
    return {
      locked: licenceLocked(),
      online: onlineNow,
      lastOnlineAt,
      hoursLeft: Math.max(0, Math.ceil((lastOnlineAt + LOCK_MS - Date.now()) / 3600_000)),
    };
  }
  if (onlineLock) checkInternet(true).catch(() => {});
  // Keep the internet status current while the app runs. This check never
  // extends the 3-day online sign-in timer.
  const lockTimer = onlineLock ? setInterval(() => {
    if (!licenceLocked()) checkInternet(true).catch(() => {});
  }, 10 * 60_000) : null;
  if (lockTimer && typeof lockTimer.unref === 'function') lockTimer.unref();

  let unlockFails = 0;
  let unlockReset = 0;
  async function handleLicence(req, res, url) {
    if (url.pathname === '/local-licence/status' && req.method === 'GET') {
      await checkInternet(false).catch(() => {});
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(licenceInfo()));
      return true;
    }
    if (url.pathname === '/local-licence/unlock' && req.method === 'POST') {
      const body = await readBody(req).then((b) => { try { return JSON.parse(b || '{}'); } catch { return {}; } });
      if (!onlineLock) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true }));
        return true;
      }
      const online = (await checkInternet(true)).online;
      if (!online) {
        res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: { code: 'offline', message: 'No internet connection. Connect to the internet and try again.' } }));
        return true;
      }
      const now = Date.now();
      if (now > unlockReset) { unlockFails = 0; unlockReset = now + 15 * 60_000; }
      if (unlockFails >= 8) {
        res.writeHead(429, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: { code: 'slow_down', message: 'Too many tries. Wait a few minutes and try again.' } }));
        return true;
      }
      const account = store.pos.getSetting('account');
      const identifier = String(body.identifier || '').trim().toLowerCase();
      const password = String(body.password || '');
      const emailOk = !account?.email || identifier === String(account.email).toLowerCase();
      let ok = !!account?.pass && emailOk && password && await store.pos.verifyPassword(password, account.pass);
      // The platform admin can reset the online owner password. If the local
      // password is stale, accept the new online password and update this computer.
      if (!ok && identifier.includes('@') && password) ok = await onlineOwnerLogin(identifier, password);
      if (!ok) {
        unlockFails++;
        res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: { code: 'bad_credentials', message: 'Email or password is not correct.' } }));
        return true;
      }
      unlockFails = 0;
      lastOnlineAt = Date.now();
      saveOnline();
      // Sign the owner in on this computer as well, so the app opens without a
      // second sign-in after the lock screen.
      const token = crypto.randomBytes(32).toString('hex');
      const csrf = crypto.randomBytes(24).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      store.sqlite.exec('DELETE FROM sessions WHERE expires_at<?', Date.now());
      store.sqlite.exec(
        "INSERT INTO sessions(token_hash, csrf, expires_at, employee_id, role) VALUES(?,?,?,NULL,'owner')",
        tokenHash, csrf, Date.now() + 12 * 3600_000,
      );
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'set-cookie': `pos_sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200`,
      });
      res.end(JSON.stringify({ ok: true, csrf, ...licenceInfo() }));
      return true;
    }
    return false;
  }

  // ---------- cloud summary ----------
  // Only daily totals move between this computer and the online store. No product
  // or sale rows are uploaded, and the online side stores one small row per day.
  const cloudFile = path.join(dirs.config, 'cloud.json');
  function readCloud() { try { return JSON.parse(fs.readFileSync(cloudFile, 'utf8')); } catch { return {}; } }
  function writeCloud(data) { try { fs.writeFileSync(cloudFile, JSON.stringify(data)); } catch { /* keep */ } }
  async function fetchCloud(url, init = {}, ms = 15000) {
    if (typeof internetFetch !== 'function') throw new Error('offline');
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), ms);
    let timeoutTimer;
    try {
      return await Promise.race([
        Promise.resolve(internetFetch(url, { ...init, signal: controller.signal })),
        new Promise((_, reject) => { timeoutTimer = setTimeout(() => reject(new Error('timeout')), ms + 1000); }),
      ]);
    } finally {
      clearTimeout(abortTimer);
      clearTimeout(timeoutTimer);
    }
  }
  // Stable id for this Windows computer. The platform admin sees it when this
  // computer asks for access to a store.
  function deviceId() {
    const file = path.join(dirs.config, 'device.json');
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (/^[A-Za-z0-9-]{8,64}$/.test(saved?.id || '')) return saved.id;
    } catch { /* first run */ }
    const id = `pc-${crypto.randomUUID()}`;
    try { fs.writeFileSync(file, JSON.stringify({ id })); } catch { /* keep in memory */ }
    return id;
  }
  // Ask the online store to register this computer. The store owner login must
  // already be valid. An older cloud that has no computer list returns 404 and
  // the computer is allowed, so an app update never locks a store out.
  async function requestCloudDevice(base, cookie, csrf) {
    const id = deviceId();
    let name = 'Windows PC';
    try { name = os.hostname() || name; } catch { /* keep */ }
    const res = await fetchCloud(`${base}/devices/request`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf || '' },
      body: JSON.stringify({ device_id: id, name }),
    }, 8000);
    const data = await res.json().catch(() => ({}));
    if (res.status === 404 || res.status === 405) return { status: 'approved', legacy: true };
    if (!res.ok) throw new Error(data?.error?.message || 'Could not send the computer request to the platform admin.');
    const status = data.status || data.device?.status || (data.ok === true ? 'approved' : 'pending');
    return { status, deviceId: id };
  }
  function cloudEndpoints(input) {
    const u = new URL(String(input || '').trim());
    if (!/^https?:$/.test(u.protocol)) throw new Error('bad');
    // The owner password and session travel with cloud calls, so never send them
    // to a plain http address (localhost is only used by local tests and tools).
    const localHost = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname.toLowerCase());
    if ((u.protocol !== 'https:' && !localHost) || u.username || u.password) throw new Error('bad');
    const cleanPath = u.pathname.replace(/\/+$/, '');
    const storeMatch = /^\/s\/([a-z0-9][a-z0-9-]{1,40})$/i.exec(cleanPath);
    if (storeMatch) { const slug = storeMatch[1].toLowerCase(); return { storeUrl: `${u.origin}/s/${slug}`, apiBase: `${u.origin}/api/s/${slug}` }; }
    const apiStoreMatch = /^\/api\/s\/([a-z0-9][a-z0-9-]{1,40})$/i.exec(cleanPath);
    if (apiStoreMatch) { const slug = apiStoreMatch[1].toLowerCase(); return { storeUrl: `${u.origin}/s/${slug}`, apiBase: `${u.origin}/api/s/${slug}` }; }
    if (/\/api$/i.test(cleanPath)) return { storeUrl: `${u.origin}${cleanPath.replace(/\/api$/i, '')}`, apiBase: `${u.origin}${cleanPath}` };
    const root = `${u.origin}${cleanPath === '/' ? '' : cleanPath}`;
    return { storeUrl: root, apiBase: `${root}/api` };
  }
  // Tell the online dashboard the store is already set up, without changing
  // any of the store settings on the online side.
  async function markCloudOnboardingDone(c) {
    if (!c.base || !c.cookie || typeof internetFetch !== 'function') return false;
    const links = cloudEndpoints(c.base);
    try {
      const done = await fetchCloud(`${links.apiBase}/onboarding`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: c.cookie, 'x-csrf-token': c.csrf || '' },
        body: '{}',
      });
      try { await done.arrayBuffer(); } catch { /* ignore */ }
      return done.ok;
    } catch { return false; }
  }
  // ---------- basic store data sync ----------
  // Sales, returns, customers, suppliers, employees, branches and settings move
  // between computers through the owner's online account. Products and stock
  // are never included so each computer keeps its own catalogue.
  function buildBasicData() {
    const all = (table) => { try { return store.sqlite.exec(`SELECT * FROM ${table}`).toArray(); } catch { return []; } };
    const get = (key) => { try { return store.pos.getSetting(key); } catch { return null; } };
    return {
      version: 2, basic: true, exported_at: new Date().toISOString(),
      customers: all('customers'), suppliers: all('suppliers'), employees: all('employees'), branches: all('branches'),
      sales: all('sales'), sale_items: all('sale_items'), payments: all('payments'),
      returns: all('returns'), return_items: all('return_items'),
      purchases: all('purchases'), purchase_items: all('purchase_items'), purchase_payments: all('purchase_payments'),
      expenses: all('expenses'),
      settings: { seller: get('seller'), store: get('store'), receipt: get('receipt'), alerts: get('alerts'),
        prefix: get('prefix') || 'SNS', sequence: Number(get('sequence')) || 0,
        purchase_sequence: Number(get('purchase_sequence')) || 0, return_sequence: Number(get('return_sequence')) || 0 },
    };
  }
  function localSalesCount() {
    try { return Number(store.sqlite.exec('SELECT COUNT(*) AS n FROM sales').toArray()[0]?.n) || 0; } catch { return 0; }
  }
  async function pushBasicDataToCloud(c) {
    if (!c.base || !c.cookie || typeof internetFetch !== 'function') return false;
    const links = cloudEndpoints(c.base);
    try {
      const res = await fetchCloud(`${links.apiBase}/sync/data`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: c.cookie, 'x-csrf-token': c.csrf || '' },
        body: JSON.stringify({ data: buildBasicData() }),
      }, 20000);
      try { await res.arrayBuffer(); } catch { /* ignore */ }
      return res.ok;
    } catch { return false; }
  }
  async function pullBasicDataFromCloud(c) {
    if (!c.base || !c.cookie || typeof internetFetch !== 'function') return false;
    const links = cloudEndpoints(c.base);
    try {
      const res = await fetchCloud(`${links.apiBase}/sync/data`, { headers: { cookie: c.cookie } }, 20000);
      if (!res.ok) { try { await res.arrayBuffer(); } catch { /* ignore */ } return false; }
      const body = await res.json().catch(() => ({}));
      const data = body?.data;
      if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
      if (!Array.isArray(data.sales) && !Array.isArray(data.customers) && !data.settings) return false;
      // Merge the shared copy into this computer. Existing local sales are kept
      // and sales from other computers are added once, by invoice UUID.
      store.pos.mergeBasicLocal(data);
      // The live online settings are authoritative, so a stale shared copy
      // cannot keep an old store name or receipt setup on this computer.
      await pullSettingsFromCloud(c);
      return true;
    } catch { return false; }
  }
  // Push this computer's records, then merge the shared copy back. The server
  // merges by unique invoice UUID, so pushing never replaces another computer's
  // sales. A failed connection simply leaves local data unchanged for the next try.
  async function syncBasicData(c) {
    if (!c.base || !c.cookie || typeof internetFetch !== 'function') return false;
    const pushed = await pushBasicDataToCloud(c);
    const pulled = await pullBasicDataFromCloud(c);
    return pushed && pulled;
  }
  let basicSyncSoon = null;
  let basicSyncTimer = null;
  function scheduleBasicSync(delay = 20000) {
    if (basicSyncSoon) clearTimeout(basicSyncSoon);
    basicSyncSoon = setTimeout(() => {
      basicSyncSoon = null;
      const c = readCloud();
      if (c.base && c.cookie && typeof internetFetch === 'function') syncBasicData(c).catch(() => {});
    }, delay);
    if (typeof basicSyncSoon.unref === 'function') basicSyncSoon.unref();
  }
  // Copy the online store details onto a fresh desktop install after enrolment.
  // This avoids showing the default "SnS POS" name and never overwrites the online store.
  async function pullSettingsFromCloud(c) {
    if (!c.base || !c.cookie || typeof internetFetch !== 'function') return false;
    const links = cloudEndpoints(c.base);
    try {
      const res = await fetchCloud(`${links.apiBase}/settings`, { headers: { cookie: c.cookie } });
      if (!res.ok) { try { await res.arrayBuffer(); } catch { /* ignore */ } return false; }
      const data = await res.json().catch(() => ({}));
      const settings = data?.settings;
      if (!settings || typeof settings !== 'object') return false;
      for (const key of ['seller', 'store', 'receipt', 'alerts']) {
        const value = settings[key];
        if (value && typeof value === 'object' && !Array.isArray(value)) store.pos.setSetting(key, value);
      }
      if (typeof settings.prefix === 'string' && settings.prefix) store.pos.setSetting('prefix', settings.prefix);
      const firstBranch = Array.isArray(data.branches) ? data.branches[0] : null;
      if (firstBranch?.name) {
        const only = store.sqlite.exec('SELECT id,name FROM branches').toArray();
        if (only.length === 1 && ['SnS POS', 'Main branch'].includes(only[0].name))
          store.sqlite.exec('UPDATE branches SET name=? WHERE id=?', String(firstBranch.name).slice(0, 120), only[0].id);
      }
      return true;
    } catch { return false; }
  }
  // Send the store setup from this computer to the online store so the online
  // dashboard knows the store is already set up and does not ask onboarding again.
  async function pushSetupToCloud(c) {
    if (!(await pushSettingsToCloud(c))) return false;
    return await markCloudOnboardingDone(c);
  }
  // Copies the current app settings to the online store. While an internet
  // connection is present this runs after a settings change and on every sync,
  // so the worker dashboard and a new computer get the same values.
  async function pushSettingsToCloud(c) {
    if (!c.base || !c.cookie || typeof internetFetch !== 'function') return false;
    const links = cloudEndpoints(c.base);
    const get = (key) => { try { return store.pos.getSetting(key); } catch { return null; } };
    const seller = get('seller') || {};
    const storeSettings = get('store') || {};
    const receipt = get('receipt') || {};
    const alerts = get('alerts');
    const body = { prefix: get('prefix') || 'SNS' };
    if (alerts && typeof alerts === 'object' && !Array.isArray(alerts)) body.alerts = alerts;
    if (seller.name) {
      const out = {};
      for (const key of ['name', 'vat', 'crn', 'branch_name', 'website', 'address', 'street', 'building', 'district', 'city', 'postal'])
        if (typeof seller[key] === 'string' && seller[key] !== '') out[key] = seller[key];
      if (typeof seller.logo === 'string' && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(seller.logo) && seller.logo.length <= 160_000)
        out.logo = seller.logo;
      body.seller = out;
    }
    if (Object.keys(storeSettings).length) body.store = storeSettings;
    if (Object.keys(receipt).length) body.receipt = receipt;
    const headers = { 'content-type': 'application/json', cookie: c.cookie, 'x-csrf-token': c.csrf || '' };
    try {
      const saved = await fetchCloud(`${links.apiBase}/settings`, { method: 'PUT', headers, body: JSON.stringify(body) });
      try { await saved.arrayBuffer(); } catch { /* ignore */ }
      return saved.ok;
    } catch { return false; }
  }
  // ---------- daily cloud summary ----------
  // The app sends one small daily summary to the online store. Sales are never
  // uploaded one by one. The automatic summary runs every day at 11:30 Saudi
  // time (UTC+3), and the owner can send one manual summary more each day.
  // A send includes the whole day up to that moment, so a later send adds the
  // sales made after the earlier one without counting them twice. A missed
  // earlier day is sent by catch-up, retry and when the app starts again.
  const DAY_TZ = 10800000; // Saudi time, UTC+3. Every day in the app uses this.
  const AUTO_SYNC_HOUR = 11;
  const AUTO_SYNC_MINUTE = 30;
  const SYNC_LOOKBACK_DAYS = 30;
  let cloudSyncTimer = null;
  let cloudRetryTimer = null;
  function localDay(ts = Date.now()) {
    return new Date(Number(ts) + DAY_TZ).toISOString().slice(0, 10);
  }
  function dayBounds(day) {
    const start = Date.parse(`${day}T00:00:00+03:00`);
    return { start, end: start + 86400_000 };
  }
  function sentDays(c) {
    return c && c.sentDays && typeof c.sentDays === 'object' ? c.sentDays : null;
  }
  function dayAlreadySent(c, day) {
    const days = sentDays(c);
    if (days) return !!days[day];
    return !!(c.lastDay && day <= c.lastDay);
  }
  function markDaySent(c, day) {
    if (day >= localDay()) return;
    const map = { ...(sentDays(c) || {}) };
    map[day] = Date.now();
    const cutoff = localDay(Date.now() - 60 * 86400_000);
    for (const key of Object.keys(map)) if (key < cutoff) delete map[key];
    c.sentDays = map;
  }
  function summarySends(c) {
    return c && c.summarySends && typeof c.summarySends === 'object' ? c.summarySends : {};
  }
  function summaryAlreadySent(c, day, kind) {
    const map = summarySends(c);
    return !!(map[day] && map[day][kind]);
  }
  function markSummarySent(c, day, kind) {
    const map = { ...summarySends(c) };
    map[day] = { ...(map[day] || {}), [kind]: Date.now() };
    const cutoff = localDay(Date.now() - 60 * 86400_000);
    for (const key of Object.keys(map)) if (key < cutoff) delete map[key];
    c.summarySends = map;
  }
  function summaryLimitMessage(kind) {
    return kind === 'auto'
      ? "Today's automatic summary was already sent."
      : "Today's summary was already sent manually. You can send it manually once per day.";
  }
  function summarizeDay(day) {
    const { start, end } = dayBounds(day);
    const row = store.sqlite.exec(`SELECT COUNT(*) AS n, COALESCE(SUM(gross),0) AS gross, COALESCE(SUM(discount),0) AS discount,
      COALESCE(SUM(net),0) AS net, COALESCE(SUM(vat),0) AS vat, COALESCE(SUM(total),0) AS total
      FROM sales WHERE status='completed' AND kind='sale' AND ts>=? AND ts<?`, start, end).toArray()[0] || {};
    // A split sale counts in each payment method that was really paid, not in "other".
    const saleRows = store.sqlite.exec("SELECT id,payment,total FROM sales WHERE status='completed' AND kind='sale' AND ts>=? AND ts<?", start, end).toArray();
    const payRows = store.sqlite.exec(`SELECT p.sale_id AS sale_id, p.method AS method, p.amount AS amount
      FROM payments p JOIN sales s ON s.id=p.sale_id
      WHERE s.status='completed' AND s.kind='sale' AND s.ts>=? AND s.ts<? ORDER BY p.id`, start, end).toArray();
    const paysBySale = new Map();
    for (const p of payRows) {
      const list = paysBySale.get(p.sale_id) || [];
      list.push(p);
      paysBySale.set(p.sale_id, list);
    }
    let cash = 0, card = 0, other = 0, cashCount = 0, cardCount = 0;
    for (const s of saleRows) {
      const amount = Number(s.total) || 0;
      const list = paysBySale.get(s.id);
      if (s.payment === 'split' && list?.length) {
        // A split sale counts once in cash and once in card when both were used.
        let usedCash = false, usedCard = false;
        for (const p of list) {
          const paid = Number(p.amount) || 0;
          if (p.method === 'cash') { cash += paid; if (paid > 0) usedCash = true; }
          else if (p.method === 'card' || p.method === 'mada') { card += paid; if (paid > 0) usedCard = true; }
          else other += paid;
        }
        if (usedCash) cashCount++;
        if (usedCard) cardCount++;
      } else if (s.payment === 'cash') { cash += amount; cashCount++; }
      else if (s.payment === 'card' || s.payment === 'mada') { card += amount; cardCount++; }
      else other += amount;
    }
    const refundRows = store.sqlite.exec('SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS total FROM returns WHERE ts>=? AND ts<?', start, end).toArray()[0] || {};
    const refunds = Number(refundRows.total) || 0;
    const expenses = Number(store.sqlite.exec('SELECT COALESCE(SUM(amount),0) AS n FROM expenses WHERE ts>=? AND ts<?', start, end).toArray()[0]?.n) || 0;
    const itemsSold = Number(store.sqlite.exec(`SELECT COALESCE(SUM(si.qty),0) AS n FROM sale_items si JOIN sales s ON s.id=si.sale_id
      WHERE s.status='completed' AND s.kind='sale' AND s.ts>=? AND s.ts<?`, start, end).toArray()[0]?.n) || 0;
    const cashiers = Number(store.sqlite.exec(`SELECT COUNT(DISTINCT COALESCE(NULLIF(cashier,''), employee)) AS n FROM sales
      WHERE status='completed' AND kind='sale' AND ts>=? AND ts<?`, start, end).toArray()[0]?.n) || 0;
    // Small per-employee list for the online owner page. It travels inside the
    // same daily summary row, so it adds no extra cloud rows.
    const employees = store.sqlite.exec(`SELECT COALESCE(NULLIF(cashier,''), NULLIF(employee,''), 'owner') AS name,
      COUNT(*) AS n, COALESCE(SUM(total),0) AS total, MAX(ts) AS last_ts
      FROM sales WHERE status='completed' AND kind='sale' AND ts>=? AND ts<?
      GROUP BY name ORDER BY total DESC LIMIT 60`, start, end).toArray()
      .map((e) => ({
        name: String(e.name || 'owner').slice(0, 80), count: Number(e.n) || 0,
        total: Number(e.total) || 0, last_ts: Number(e.last_ts) || 0,
      }));
    const hours = Array.from({ length: 24 }, () => 0);
    for (const h of store.sqlite.exec(`SELECT CAST(strftime('%H', (ts+10800000)/1000, 'unixepoch') AS INTEGER) AS hr,
      COALESCE(SUM(total),0) AS total FROM sales WHERE status='completed' AND kind='sale' AND ts>=? AND ts<? GROUP BY hr`, start, end).toArray()) {
      if (Number(h.hr) >= 0 && Number(h.hr) < 24) hours[Number(h.hr)] = Math.round(Number(h.total) || 0);
    }
    let currency = 'SAR';
    try { currency = String(store.pos.getSetting('store')?.currency || 'SAR').slice(0, 12); } catch { /* keep SAR */ }
    const salesCount = Number(row.n) || 0;
    const total = Number(row.total) || 0;
    return {
      day, currency,
      sales_count: salesCount, gross: Number(row.gross) || 0, discount: Number(row.discount) || 0,
      net: Number(row.net) || 0, vat: Number(row.vat) || 0, total,
      cash, card, other, cash_count: cashCount, card_count: cardCount,
      refunds, returns_count: Number(refundRows.n) || 0,
      expenses, items_sold: Math.round(itemsSold), cashiers,
      avg_sale: salesCount ? Math.round(total / salesCount) : 0,
      hours, employees,
    };
  }
  async function sendDayToCloud(c, day, kind = 'manual') {
    if (!c.base || !c.cookie || typeof internetFetch !== 'function') return { ok: false, offline: true };
    const today = localDay();
    if (day === today && summaryAlreadySent(c, day, kind))
      return { ok: false, status: 429, data: { error: { code: 'summary_limit', message: summaryLimitMessage(kind) } } };
    const links = cloudEndpoints(c.base);
    const summary = summarizeDay(day);
    const resp = await fetchCloud(`${links.apiBase}/sync/summary`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: c.cookie, 'x-csrf-token': c.csrf || '' },
      body: JSON.stringify({ ...summary, kind, device_id: deviceId() }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const code = data?.error?.code || '';
      // An expired or removed session must not retry forever. Keep the store link
      // so the owner can connect again with the password.
      if (resp.status === 401 || code === 'owner_only') {
        const latest = readCloud();
        latest.cookie = '';
        latest.csrf = '';
        latest.lastSyncError = code === 'owner_only' ? 'owner_only' : 'session_expired';
        writeCloud(latest);
      }
      return { ok: false, status: resp.status, data };
    }
    c.lastSyncAt = Date.now();
    c.lastSyncError = '';
    if (!c.lastDay || day > c.lastDay) c.lastDay = day;
    markDaySent(c, day);
    if (day === today) markSummarySent(c, day, kind);
    writeCloud(c);
    return { ok: true, summary, lastSyncAt: c.lastSyncAt, lastDay: c.lastDay };
  }
  function saleDaysWithCounts(sinceMs) {
    return store.sqlite.exec(`SELECT strftime('%Y-%m-%d', (ts+10800000)/1000, 'unixepoch') AS day, COUNT(*) AS n
      FROM sales WHERE status='completed' AND kind='sale' AND ts>=? GROUP BY day ORDER BY day`, sinceMs).toArray()
      .map((row) => ({ day: String(row.day || ''), n: Number(row.n) || 0 }))
      .filter((row) => /^\d{4}-\d{2}-\d{2}$/.test(row.day) && row.n > 0);
  }
  // Sends every earlier day that has no summary on the online store yet, then
  // today's totals when includeToday is true. Returns false if any send failed.
  async function syncCloudDays({ includeToday = true, todayKind = 'manual' } = {}) {
    const c = readCloud();
    if (!c.base || !c.cookie || typeof internetFetch !== 'function') return false;
    try {
      if (!c.setupSynced) {
        if (await pushSetupToCloud(c)) { c.setupSynced = true; c.settingsPush = true; writeCloud(c); }
      } else if (c.settingsPush) await pushSettingsToCloud(c);
      const today = localDay();
      const oldest = localDay(Date.now() - SYNC_LOOKBACK_DAYS * 86400_000);
      const rows = saleDaysWithCounts(Date.now() - (SYNC_LOOKBACK_DAYS + 1) * 86400_000);
      for (const row of rows) {
        if (row.day >= today || row.day < oldest) continue;
        const current = readCloud();
        if (dayAlreadySent(current, row.day)) continue;
        const sent = await sendDayToCloud(current, row.day);
        if (!sent.ok) return false;
      }
      if (includeToday) {
        const current = readCloud();
        if (todayKind === 'auto' && summaryAlreadySent(current, today, 'auto')) {
          // The automatic summary already went out today.
        } else {
          const sent = await sendDayToCloud(current, today, todayKind);
          if (!sent.ok) {
            const limited = sent.status === 429 && sent.data?.error?.code === 'summary_limit';
            // Another computer sent the automatic summary today. Count it as done.
            if (todayKind === 'auto' && limited) {
              const latest = readCloud(); markSummarySent(latest, today, 'auto'); writeCloud(latest);
            } else return false;
          }
        }
      }
      const synced = await syncBasicData(readCloud());
      return synced;
    } catch { return false; }
  }
  function clearCloudRetry() {
    if (cloudRetryTimer) { clearTimeout(cloudRetryTimer); cloudRetryTimer = null; }
  }
  function scheduleCloudRetry(kind = '') {
    clearCloudRetry();
    cloudRetryTimer = setTimeout(async () => {
      cloudRetryTimer = null;
      const c = readCloud();
      if (!c.base || !c.cookie || typeof internetFetch !== 'function') return;
      const ok = await syncCloudDays(kind ? { includeToday: true, todayKind: kind } : { includeToday: false });
      if (!ok && readCloud().cookie) scheduleCloudRetry(kind);
    }, cloudRetryMs);
    if (typeof cloudRetryTimer.unref === 'function') cloudRetryTimer.unref();
  }
  async function catchUpSync() {
    const c = readCloud();
    if (!c.base || !c.cookie || typeof internetFetch !== 'function') return;
    const ok = await syncCloudDays({ includeToday: false });
    if (!ok && readCloud().cookie) scheduleCloudRetry();
  }
  async function runAutomaticSummary() {
    const c = readCloud();
    if (!c.base || !c.cookie || typeof internetFetch !== 'function') return;
    const ok = await syncCloudDays({ includeToday: true, todayKind: 'auto' });
    if (ok || !readCloud().cookie) clearCloudRetry();
    else scheduleCloudRetry('auto');
  }
  function nextAutoSyncAt(now = Date.now()) {
    const dayStart = Math.floor((now + DAY_TZ) / 86400_000) * 86400_000 - DAY_TZ;
    let next = dayStart + (AUTO_SYNC_HOUR * 60 + AUTO_SYNC_MINUTE) * 60_000;
    if (next <= now) next += 86400_000;
    return next;
  }
  function scheduleDailySync() {
    const delay = Math.max(1000, nextAutoSyncAt() - Date.now());
    cloudSyncTimer = setTimeout(async () => {
      await runAutomaticSummary();
      scheduleDailySync();
    }, delay);
    if (typeof cloudSyncTimer.unref === 'function') cloudSyncTimer.unref();
  }
  scheduleDailySync();
  const catchUpTimer = setTimeout(() => { catchUpSync(); }, cloudCatchUpDelayMs);
  if (typeof catchUpTimer.unref === 'function') catchUpTimer.unref();
  // Keep computers close to each other during the day without sending day totals.
  if (typeof internetFetch === 'function') {
    basicSyncTimer = setInterval(() => {
      const c = readCloud();
      if (c.base && c.cookie) syncBasicData(c).catch(() => {});
    }, 10 * 60_000);
    if (typeof basicSyncTimer.unref === 'function') basicSyncTimer.unref();
  }
  // An earlier build enrolled computers without marking local onboarding done,
  // so they opened the setup wizard for a store that already exists online.
  try {
    const linked = readCloud();
    if (linked.base && linked.cookie && store.pos.hasAccount() && !store.pos.getSetting('onboarding_done'))
      store.pos.setSetting('onboarding_done', true);
  } catch { /* keep */ }

  // Verify the owner against the linked online store and copy the new password
  // and session onto this computer. Returns false when offline or not linked.
  async function onlineOwnerLogin(identifier, secret) {
    const email = String(identifier || '').trim().toLowerCase();
    const password = String(secret || '');
    const c = readCloud();
    if (!email || !email.includes('@') || !password || !c.base || typeof internetFetch !== 'function') return false;
    try {
      const res = await fetchCloud(`${c.base}/login`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ identifier: email, secret: password, desktop: true }),
      }, 8000);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.employee) return false;
      const rawCookie = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie()[0] : res.headers.get('set-cookie');
      const cookie = String(rawCookie || '').split(';')[0];
      if (!cookie) return false;
      const latest = readCloud();
      writeCloud({ ...latest, cookie, csrf: data.csrf || latest.csrf || '', lastSyncError: '', email });
      const current = store.pos.getSetting('account') || {};
      store.pos.setSetting('account', { ...current, pass: await store.pos.hashPassword(password), email });
      // The password changed online, so every existing session on this computer
      // is no longer valid. Sign everyone out, like the online store does.
      try { store.sqlite.exec('DELETE FROM sessions'); } catch { /* keep */ }
      // A successful online owner sign-in resets the 3-day lock timer, even when
      // it happened because the platform admin changed the password.
      lastOnlineAt = Date.now();
      saveOnline();
      return true;
    } catch { return false; }
  }

  // Verify an employee against the online store when this computer does not have
  // that employee yet (for example, created on another device or the web).
  async function onlineEmployeeLogin(identifier, secret) {
    const name = String(identifier || '').trim();
    const pin = String(secret || '');
    const c = readCloud();
    if (!name || name.includes('@') || !pin || !c.base || typeof internetFetch !== 'function') return false;
    try {
      const res = await fetchCloud(`${c.base}/login`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ identifier: name, secret: pin }),
      }, 8000);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.employee) return false;
      const rawCookie = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie()[0] : res.headers.get('set-cookie');
      const cookie = String(rawCookie || '').split(';')[0];
      if (!cookie) return false;
      let permissions = null;
      let branchId = 0;
      try {
        const st = await fetchCloud(`${c.base}/state`, { headers: { cookie } }, 8000);
        const state = await st.json().catch(() => ({}));
        if (state?.user) {
          permissions = Array.isArray(state.user.permissions) ? state.user.permissions : null;
          branchId = Number(state.user.branchId) || 0;
        }
      } catch { /* keep the employee fields from the login reply */ }
      const empName = String(data.employee.name || name).trim().slice(0, 80);
      const role = String(data.employee.role || 'cashier');
      const now = Date.now();
      const pinHash = await store.pos.hashPassword(pin);
      const existing = store.sqlite.exec('SELECT id FROM employees WHERE lower(name)=lower(?)', empName).toArray()[0];
      const permJson = permissions ? JSON.stringify(permissions) : null;
      if (existing) {
        const branch = branchId || Number(store.sqlite.exec('SELECT branch_id FROM employees WHERE id=?', existing.id).toArray()[0]?.branch_id) || 1;
        if (permJson !== null) store.sqlite.exec('UPDATE employees SET role=?, pin_hash=?, permissions=?, branch_id=?, active=1, updated_at=? WHERE id=?', role, pinHash, permJson, branch, now, existing.id);
        else store.sqlite.exec('UPDATE employees SET role=?, pin_hash=?, branch_id=?, active=1, updated_at=? WHERE id=?', role, pinHash, branch, now, existing.id);
      } else {
        store.sqlite.exec('INSERT INTO employees(name,role,pin_hash,permissions,branch_id,active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)',
          empName, role, pinHash, permJson || '', branchId || 1, now, now);
      }
      return true;
    } catch { return false; }
  }

  async function saveCloudConnection({ base, storeUrl, email, cookie, csrf, pushSetup = true, setupSynced = false }) {
    const prev = readCloud();
    const sameStore = prev.base === base;
    // A different store link starts with a fresh sync history so its days are sent.
    // A fresh computer that signs in to an existing online store first reads the
    // online settings; it only starts sending settings after the owner saves a
    // settings change on this computer.
    const c = {
      ...prev, base, storeUrl, email: String(email || '').trim().toLowerCase(), cookie, csrf: csrf || '',
      setupSynced: !!setupSynced, settingsPush: false, lastSyncError: '',
      ...(sameStore ? {} : { sentDays: {}, lastDay: '', lastSyncAt: 0 }),
    };
    writeCloud(c);
    if (pushSetup && await pushSetupToCloud(c)) { c.setupSynced = true; c.settingsPush = true; writeCloud(c); }
    try {
      // A fresh computer reads the shared copy first so default local settings
      // never overwrite the online store. A computer with sales pushes and merges.
      if (localSalesCount() > 0) await syncBasicData(c);
      else await pullBasicDataFromCloud(c);
    } catch { /* keep connect working */ }
    catchUpSync().catch(() => {});
    return c;
  }

  async function handleCloud(req, res, url) {
    const send = (status, data, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }); res.end(JSON.stringify(data)); };
    if (url.pathname === '/local-cloud/status' && req.method === 'GET') {
      const c = readCloud();
      send(200, { connected: !!(c.base && c.cookie), url: c.storeUrl || c.base || '', email: c.email || '', lastSyncAt: c.lastSyncAt || 0, lastDay: c.lastDay || '', error: c.lastSyncError || '' });
      return true;
    }
    // First use of the Windows app: sign in with an account the platform admin
    // already created online. The app copies that owner account to this computer
    // so it can work offline. The app never creates a new account.
    if (url.pathname === '/local-cloud/enrol' && req.method === 'POST') {
      if (store.pos.hasAccount()) { send(409, { error: { code: 'already_setup', message: 'This computer already has an account. Sign in.' } }); return true; }
      const body = await readBody(req).then((b) => { try { return JSON.parse(b || '{}'); } catch { return {}; } });
      let base = '';
      let storeUrl = '';
      try {
        const links = cloudEndpoints(body.url);
        base = links.apiBase;
        storeUrl = links.storeUrl;
      } catch { send(400, { error: { code: 'invalid', message: 'Enter the store link.' } }); return true; }
      const email = String(body.email || '').trim();
      const secret = String(body.secret || '');
      if (!email || !secret) { send(400, { error: { code: 'invalid', message: 'Enter the owner email and password.' } }); return true; }
      if (!internetFetch) { send(503, { error: { code: 'offline', message: 'Connect to the internet to sign in to your store the first time.' } }); return true; }
      try {
        const login = await fetchCloud(`${base}/login`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identifier: email, secret, desktop: true }),
        });
        const data = await login.json().catch(() => ({}));
        if (!login.ok) {
          send(login.status === 401 ? 401 : 400, { error: { code: data.error?.code || 'invalid', message: data.error?.message || 'Could not sign in to the online store.' } });
          return true;
        }
        if (data.employee) { send(403, { error: { code: 'owner_only', message: 'Sign in with the store owner account.' } }); return true; }
        const rawCookie = typeof login.headers.getSetCookie === 'function' ? login.headers.getSetCookie()[0] : login.headers.get('set-cookie');
        const cookie = String(rawCookie || '').split(';')[0];
        if (!cookie) { send(400, { error: { code: 'invalid', message: 'The online store did not return a session.' } }); return true; }
        const device = await requestCloudDevice(base, cookie, data.csrf || '');
        if (device.status !== 'approved') {
          send(202, {
            pending: true, code: 'device_pending', deviceId: device.deviceId || deviceId(),
            message: 'This new computer was sent to the platform admin for approval. After the admin accepts it, sign in again.',
          });
          return true;
        }
        store.pos.setSetting('account', { pass: await store.pos.hashPassword(secret), email: email.toLowerCase() });
        store.sqlite.exec('DELETE FROM settings WHERE key=?', 'invited_email');
        store.sqlite.exec('DELETE FROM sessions');
        // The store already exists online. Copy its settings to this fresh
        // computer and never push default local values back over the cloud store.
        const c = await saveCloudConnection({ base, storeUrl, email, cookie, csrf: data.csrf || '', pushSetup: false, setupSynced: true });
        await pullSettingsFromCloud(c);
        if (localSalesCount() === 0) await pullBasicDataFromCloud(c);
        await markCloudOnboardingDone(c);
        // The store already exists online. Do not show the 6-step setup wizard
        // again on a new computer.
        store.pos.setSetting('onboarding_done', true);
        lastOnlineAt = Date.now();
        saveOnline();
        const token = crypto.randomBytes(32).toString('hex');
        const csrf = crypto.randomBytes(24).toString('hex');
        const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
        store.sqlite.exec(
          "INSERT INTO sessions(token_hash, csrf, expires_at, employee_id, role) VALUES(?,?,?,NULL,'owner')",
          tokenHash, csrf, Date.now() + 12 * 3600_000,
        );
        send(200, { ok: true, connected: true, csrf, url: storeUrl, email: c.email, lastSyncAt: c.lastSyncAt || 0, lastDay: c.lastDay || '' },
          { 'set-cookie': `pos_sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200` });
      } catch {
        send(503, { error: { code: 'offline', message: 'Could not reach the online store. Check the internet connection and the store link.' } });
      }
      return true;
    }
    // An existing computer can have an old local account or a link to an old
    // store. Verify the owner with the store link and copy that account onto
    // this computer, so the email and password set by the platform admin work.
    if (url.pathname === '/local-cloud/relink' && req.method === 'POST') {
      const body = await readBody(req).then((b) => { try { return JSON.parse(b || '{}'); } catch { return {}; } });
      let base = '';
      let storeUrl = '';
      try {
        const links = cloudEndpoints(body.url);
        base = links.apiBase;
        storeUrl = links.storeUrl;
      } catch { send(400, { error: { code: 'invalid', message: 'Enter the store link.' } }); return true; }
      const email = String(body.email || '').trim().toLowerCase();
      const secret = String(body.secret || '');
      if (!email || !email.includes('@') || !secret) { send(400, { error: { code: 'invalid', message: 'Enter the owner email and password.' } }); return true; }
      if (!internetFetch) { send(503, { error: { code: 'offline', message: 'Connect to the internet to sign in to your store.' } }); return true; }
      try {
        const login = await fetchCloud(`${base}/login`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identifier: email, secret, desktop: true }),
        });
        const data = await login.json().catch(() => ({}));
        if (!login.ok) {
          send(login.status === 401 ? 401 : 400, { error: { code: data.error?.code || 'invalid', message: data.error?.message || 'Could not sign in to the online store.' } });
          return true;
        }
        if (data.employee) { send(403, { error: { code: 'owner_only', message: 'Sign in with the store owner account.' } }); return true; }
        const rawCookie = typeof login.headers.getSetCookie === 'function' ? login.headers.getSetCookie()[0] : login.headers.get('set-cookie');
        const cookie = String(rawCookie || '').split(';')[0];
        if (!cookie) { send(400, { error: { code: 'invalid', message: 'The online store did not return a session.' } }); return true; }
        const device = await requestCloudDevice(base, cookie, data.csrf || '');
        if (device.status !== 'approved') {
          send(202, {
            pending: true, code: 'device_pending', deviceId: device.deviceId || deviceId(),
            message: 'This computer was sent to the platform admin for approval. After the admin accepts it, sign in again.',
          });
          return true;
        }
        store.pos.setSetting('account', { pass: await store.pos.hashPassword(secret), email });
        store.sqlite.exec('DELETE FROM settings WHERE key=?', 'invited_email');
        store.sqlite.exec('DELETE FROM sessions');
        const c = await saveCloudConnection({ base, storeUrl, email, cookie, csrf: data.csrf || '', pushSetup: false, setupSynced: true });
        await pullSettingsFromCloud(c);
        if (localSalesCount() === 0) await pullBasicDataFromCloud(c);
        await markCloudOnboardingDone(c);
        store.pos.setSetting('onboarding_done', true);
        lastOnlineAt = Date.now();
        saveOnline();
        const token = crypto.randomBytes(32).toString('hex');
        const csrf = crypto.randomBytes(24).toString('hex');
        const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
        store.sqlite.exec(
          "INSERT INTO sessions(token_hash, csrf, expires_at, employee_id, role) VALUES(?,?,?,NULL,'owner')",
          tokenHash, csrf, Date.now() + 12 * 3600_000,
        );
        send(200, { ok: true, connected: true, csrf, url: storeUrl, email: c.email },
          { 'set-cookie': `pos_sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200` });
      } catch {
        send(503, { error: { code: 'offline', message: 'Could not reach the online store. Check the internet connection and the store link.' } });
      }
      return true;
    }
    if (url.pathname === '/local-cloud/connect' && req.method === 'POST') {
      const body = await readBody(req).then((b) => { try { return JSON.parse(b || '{}'); } catch { return {}; } });
      let base = '';
      let storeUrl = '';
      try {
        const links = cloudEndpoints(body.url);
        base = links.apiBase;
        storeUrl = links.storeUrl;
      } catch { send(400, { error: { code: 'invalid', message: 'Enter the store link.' } }); return true; }
      if (!internetFetch) { send(503, { error: { code: 'offline', message: 'This computer cannot reach the internet.' } }); return true; }
      try {
        const login = await fetchCloud(`${base}/login`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identifier: String(body.email || '').trim(), secret: String(body.secret || ''), desktop: true }),
        });
        const data = await login.json().catch(() => ({}));
        if (!login.ok) { send(login.status === 401 ? 401 : 400, { error: { code: data.error?.code || 'invalid', message: data.error?.message || 'Could not sign in to the online store.' } }); return true; }
        if (data.employee) {
          send(403, { error: { code: 'owner_only', message: 'Sign in with the store owner account.' } });
          return true;
        }
        const rawCookie = typeof login.headers.getSetCookie === 'function' ? login.headers.getSetCookie()[0] : login.headers.get('set-cookie');
        const cookie = String(rawCookie || '').split(';')[0];
        if (!cookie) { send(400, { error: { code: 'invalid', message: 'The online store did not return a session.' } }); return true; }
        const c = await saveCloudConnection({ base, storeUrl, email: body.email, cookie, csrf: data.csrf || '' });
        send(200, { ok: true, connected: true, url: storeUrl, email: c.email, lastSyncAt: c.lastSyncAt || 0, lastDay: c.lastDay || '' });
      } catch (error) {
        send(503, { error: { code: 'offline', message: 'Could not reach the online store. Check the internet connection and the store link.' } });
      }
      return true;
    }
    if (url.pathname === '/local-cloud/sync' && req.method === 'POST') {
      const c = readCloud();
      if (!c.base || !c.cookie) { send(400, { error: { code: 'invalid', message: 'Connect the online store first.' } }); return true; }
      if (!internetFetch) { send(503, { error: { code: 'offline', message: 'This computer cannot reach the internet.' } }); return true; }
      const body = await readBody(req).then((b) => { try { return JSON.parse(b || '{}'); } catch { return {}; } });
      const day = /^\d{4}-\d{2}-\d{2}$/.test(String(body.day || '')) ? String(body.day) : localDay();
      try {
        if (!c.setupSynced) {
          if (await pushSetupToCloud(c)) { c.setupSynced = true; c.settingsPush = true; writeCloud(c); }
        } else if (c.settingsPush) await pushSettingsToCloud(c);
        const result = await sendDayToCloud(c, day, 'manual');
        if (!result.ok) {
          const code = result.data?.error?.code || 'invalid';
          const expired = code === 'unauthorized' || code === 'owner_only';
          send(result.status || 400, { error: { code, message: expired ? 'The online store session ended. Connect the store again with the owner account.' : (result.data?.error?.message || 'Could not send the summary.') } });
          return true;
        }
        // Also merge sales with the other computers right now.
        const basicSynced = await syncBasicData(readCloud()).catch(() => false);
        send(200, { ok: true, summary: result.summary, lastSyncAt: result.lastSyncAt, lastDay: result.lastDay, basicSynced });
      } catch (error) {
        send(503, { error: { code: 'offline', message: 'Could not reach the online store. Your sales are safe on this computer.' } });
      }
      return true;
    }
    return false;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const remoteAddress = String(req.socket.remoteAddress || '');
      const loopbackClient = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteAddress);
      // Other computers on the LAN can reach only the product sync endpoints.
      // Everything else (sales, backups, settings, licence) stays loopback-only.
      if (!loopbackClient) {
        if (url.pathname !== '/local-connector/products') {
          res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: { code: 'forbidden', message: 'Bad host.' } }));
          return;
        }
        const lanCfg = readConnector();
        if (!lanCfg.enabled || !lanCfg.secret) {
          res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: { code: 'forbidden', message: 'Connector is not enabled.' } }));
          return;
        }
        if (await handleConnector(req, res, url)) return;
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('Not found');
        return;
      }
      // Only local pages may call this server. Reject DNS rebinding hosts and
      // cross-site browser calls so no website can reach the POS or its backups.
      const hostHeader = String(req.headers.host || '');
      let hostName = '';
      try { hostName = new URL(`http://${hostHeader}`).hostname.toLowerCase(); } catch { hostName = ''; }
      if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(hostName)) {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: { code: 'forbidden', message: 'Bad host.' } }));
        return;
      }
      const originHeader = req.headers.origin;
      if (originHeader !== undefined) {
        let originHost = '';
        try { originHost = new URL(String(originHeader)).host.toLowerCase(); } catch { originHost = ''; }
        if (!originHost || originHost !== hostHeader.toLowerCase()) {
          res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: { code: 'forbidden', message: 'Bad origin.' } }));
          return;
        }
      }
      const isLocalControl = url.pathname.startsWith('/local-cloud/') || url.pathname.startsWith('/local-licence/') || url.pathname.startsWith('/local-admin/');
      const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(req.method || 'GET');
      if (isLocalControl && isWrite) {
        const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (type !== 'application/json') {
          res.writeHead(415, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: { code: 'invalid', message: 'Send JSON.' } }));
          return;
        }
      }
      if (adminOnly) {
        const hand = await handleLocalAdmin(req, res, url);
        if (!hand && url.pathname.startsWith('/local-admin/api/')) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false }));
          return;
        }
        if (hand) return;
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('Not found');
        return;
      }
      if (url.pathname === '/local-print' || url.pathname === '/local-print/') {
        if (await handleLocalPrint(req, res)) return;
      }
      if (url.pathname.startsWith('/local-connector/')) {
        if (await handleConnector(req, res, url)) return;
      }
      if (url.pathname.startsWith('/local-cloud/')) {
        if (await handleCloud(req, res, url)) return;
      }
      if (url.pathname.startsWith('/local-licence/')) {
        if (await handleLicence(req, res, url)) return;
      }
      if (onlineLock && licenceLocked() && url.pathname.startsWith('/api/')) {
        res.writeHead(423, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: { code: 'licence_locked', message: 'Connect to the internet and sign in to continue.' } }));
        return;
      }
      if (url.pathname === '/admin' || url.pathname === '/admin/' || url.pathname === '/admin.html' || url.pathname === '/download' || url.pathname === '/download/' || url.pathname === '/download.html') {
        res.writeHead(302, { location: '/' });
        res.end();
        return;
      }
      if (autoLogin) await ensureAutoLogin();
      const origin = `http://127.0.0.1:${server.address().port}`;
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) value.forEach((v) => headers.append(key, v));
        else headers.set(key, value);
      }
      if (autoLogin) {
        headers.set('cookie', `pos_sid=${autoLogin.token}`);
        headers.set('x-csrf-token', autoLogin.csrf);
      }
      let body;
      if (!['GET', 'HEAD'].includes(req.method || 'GET')) {
        body = await readBody(req);
      }
      const init = { method: req.method, headers };
      if (body !== undefined) { init.body = body; init.duplex = 'half'; }
      const request = new Request(origin + (req.url || '/'), init);
      let response = await worker.default.fetch(request, store.env);
      // If an enrolled owner signs in with a password that the platform admin
      // changed online, verify it with the online store and retry locally.
      if (onlineLock && req.method === 'POST' && url.pathname === '/api/login' && response.status === 401 && typeof body === 'string') {
        let login = {};
        try { login = JSON.parse(body || '{}'); } catch { login = {}; }
        const identifier = String(login.identifier ?? login.email ?? login.username ?? login.employee ?? '').trim();
        const secret = String(login.secret ?? login.pin ?? login.password ?? '');
        if (identifier && secret) {
          const err = await response.clone().json().catch(() => null);
          const code = err?.error?.code || '';
          if (code === 'bad_credentials' || code === 'email_required' || code === 'invalid') {
            const ok = identifier.includes('@')
              ? await onlineOwnerLogin(identifier, secret)
              : await onlineEmployeeLogin(identifier, secret);
            if (ok) response = await worker.default.fetch(new Request(origin + (req.url || '/'), init), store.env);
          }
        }
      }
      // A completed sale, refund, void or product/employee change is merged with the shared copy shortly
      // after it is saved, so other computers see it without waiting for the night.
      if (req.method !== 'GET' && response.ok && /^\/api\/(sales|returns|products|employees)(\/|$)/.test(url.pathname)) {
        const cloud = readCloud();
        if (cloud.base && cloud.cookie) scheduleBasicSync();
      }
      // A settings change in the Windows app also updates the online store so the
      // worker keeps the same store name, VAT, address, receipt and alerts.
      if (req.method === 'PUT' && url.pathname === '/api/settings' && response.ok) {
        const cloud = readCloud();
        if (cloud.base && cloud.cookie) {
          pushSettingsToCloud(cloud).then((ok) => {
            if (!ok) return;
            const latest = readCloud();
            if (!latest.settingsPush) { latest.settingsPush = true; writeCloud(latest); }
          }).catch(() => {});
        }
      }
      const outHeaders = {};
      for (const [key, value] of response.headers.entries()) {
        if (key.toLowerCase() === 'set-cookie') continue;
        outHeaders[key] = value;
      }
      if (!outHeaders['x-content-type-options']) outHeaders['x-content-type-options'] = 'nosniff';
      if (!outHeaders['x-frame-options']) outHeaders['x-frame-options'] = 'DENY';
      if (!outHeaders['referrer-policy']) outHeaders['referrer-policy'] = 'strict-origin-when-cross-origin';
      if (!outHeaders['content-security-policy']) outHeaders['content-security-policy'] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' http: https: ws: wss:; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
      const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
      if (cookies.length) outHeaders['set-cookie'] = cookies;
      res.writeHead(response.status, outHeaders);
      const buffer = Buffer.from(await response.arrayBuffer());
      res.end(buffer);
    } catch (error) {
      try { console.error('Local POS request failed:', error?.message || error); } catch { /* ignore */ }
      if (!res.headersSent) {
        const tooLarge = error?.status === 413;
        res.writeHead(tooLarge ? 413 : 500, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: { code: tooLarge ? 'too_large' : 'server_error', message: tooLarge ? 'The request is too large.' : 'Something went wrong. Please try again.' } }));
      } else {
        res.end();
      }
    }
  });

  const listen = (p) => new Promise((resolve, reject) => {
    const onError = (error) => { server.off('listening', onListening); reject(error); };
    const onListening = () => { server.off('error', onError); resolve(); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(p, '0.0.0.0');
  });
  try {
    await listen(port);
  } catch (error) {
    // Keep the app usable even if another program already uses the fixed port.
    if (!port || error?.code !== 'EADDRINUSE') throw error;
    await listen(0);
  }
  actualPort = server.address().port;
  console.log(`SnS PoS local server: http://127.0.0.1:${actualPort} (SQLite driver: ${store.sqlite.driver})`);

  return {
    port: actualPort,
    dataDir: dirs.root,
    databaseFile: dbFile,
    createBackup,
    close: () => new Promise((resolve) => {
      clearInterval(backupTimer);
      if (lockTimer) clearInterval(lockTimer);
      if (cloudSyncTimer) clearTimeout(cloudSyncTimer);
      clearCloudRetry();
      clearTimeout(catchUpTimer);
      if (basicSyncSoon) clearTimeout(basicSyncSoon);
      if (basicSyncTimer) clearInterval(basicSyncTimer);
      try { clearInterval(connectorTimer); } catch {}
      try { if (connectorDiscovery?.bTimer) clearInterval(connectorDiscovery.bTimer); } catch {}
      try { if (connectorDiscovery?.sock) connectorDiscovery.sock.close(); } catch {}
      // Always keep a fresh backup when the app closes or the computer shuts down.
      try {
        const last = listBackups()[0];
        if (!last || Date.now() - last.createdAt > 60_000) createBackup('shutdown');
      } catch { /* never block shutdown */ }
      try { store.sqlite.close(); } catch { /* ignore */ }
      server.close(() => resolve());
      setTimeout(resolve, 800);
    }),
  };
}
