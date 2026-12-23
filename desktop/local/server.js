// Local SnS PoS server for the Windows desktop edition.
// All POS logic runs here, in this process, against a local SQLite database.
// No Cloudflare Worker, Cloudflare Durable Object, or internet connection is used.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openSqlite } from './sqlite.js';
import * as worker from './worker-local.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKUP_KEEP = 30;
const AUTO_BACKUP_HOURS = 24;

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
  let rel = decodeURIComponent(pathname.split('?')[0]);
  if (rel === '/' || /^\/s\/[a-z0-9-]+\/?$/.test(rel)) rel = '/index.html';
  else if (rel === '/admin' || rel === '/admin/') rel = '/admin.html';
  else if (rel === '/download' || rel === '/download/') rel = '/download.html';
  const target = path.resolve(publicDir, '.' + rel);
  if (!target.startsWith(path.resolve(publicDir) + path.sep)) {
    return new Response('Not found', { status: 404 });
  }
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
  }
  const data = fs.readFileSync(target);
  return new Response(data, {
    status: 200,
    headers: {
      'content-type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'cache-control': pathname.startsWith('/api/') ? 'no-store' : 'no-cache',
    },
  });
}

export async function startLocalServer({ dataDir, publicDir, adminOnly = false, noLogin = false, port = 0 }) {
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
    const localEnv = {};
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

  store = await buildStore();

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
    const name = `pos-${stamp()}-${String(reason).replace(/[^a-z0-9-]/gi, '') || 'manual'}.sqlite`;
    const file = path.join(dirs.backups, name);
    store.sqlite.backupTo(file);
    pruneBackups();
    return { name, size: fs.statSync(file).size, createdAt: Date.now() };
  }

  // First backup on launch when none exists in the last 12 hours.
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

  async function handleLocalAdmin(req, res, url) {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const file = path.join(__dirname, 'admin', 'local-admin.html');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(fs.readFileSync(file));
      return true;
    }
    if (url.pathname === '/local-admin/api/status' && req.method === 'GET') {
      const summary = dbSummary();
      const backups = listBackups();
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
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
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, backup, backups: listBackups() }));
      } catch (error) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, message: 'We could not create the backup. Check free disk space and try again.' }));
      }
      return true;
    }
    if (url.pathname === '/local-admin/api/restore' && req.method === 'POST') {
      const body = await readBody(req).then((b) => { try { return JSON.parse(b || '{}'); } catch { return {}; } });
      const name = String(body.file || '');
      const source = path.join(dirs.backups, path.basename(name));
      if (!name || path.basename(name) !== name || !fs.existsSync(source)) {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, message: 'Choose a backup file from the list.' }));
        return true;
      }
      const header = fs.readFileSync(source).subarray(0, 16).toString('binary');
      if (header !== 'SQLite format 3\0') {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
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
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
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
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, message: 'We could not restore that backup. Your current data was kept safe.' }));
      }
      return true;
    }
    return false;
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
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
      const response = await worker.default.fetch(request, store.env);
      const outHeaders = {};
      for (const [key, value] of response.headers.entries()) {
        if (key.toLowerCase() === 'set-cookie') continue;
        outHeaders[key] = value;
      }
      const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
      if (cookies.length) outHeaders['set-cookie'] = cookies;
      res.writeHead(response.status, outHeaders);
      const buffer = Buffer.from(await response.arrayBuffer());
      res.end(buffer);
    } catch (error) {
      try { console.error('Local POS request failed:', error?.message || error); } catch { /* ignore */ }
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: { code: 'server_error', message: 'Something went wrong. Please try again.' } }));
      } else {
        res.end();
      }
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const actualPort = server.address().port;
  console.log(`SnS PoS local server: http://127.0.0.1:${actualPort} (SQLite driver: ${store.sqlite.driver})`);

  return {
    port: actualPort,
    dataDir: dirs.root,
    databaseFile: dbFile,
    createBackup,
    close: () => new Promise((resolve) => {
      clearInterval(backupTimer);
      // Keep one fresh backup when the machine is shut down during the day.
      try {
        const last = listBackups()[0];
        if (!last || Date.now() - last.createdAt > 3600_000) createBackup('shutdown');
      } catch { /* never block shutdown */ }
      try { store.sqlite.close(); } catch { /* ignore */ }
      server.close(() => resolve());
      setTimeout(resolve, 800);
    }),
  };
}
