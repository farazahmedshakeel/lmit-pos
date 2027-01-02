// SnS POS Android local runtime.
// Runs the same worker business logic (worker-local.js) inside the Android
// WebView. SQLite is native on the device through the SnsAndroid bridge.
// Cloud summary sync, basic data sync, the 3-day online sign-in lock, local
// backups and the local print endpoint match the Windows desktop server.

// Patch Response so Set-Cookie headers (dropped by browsers) are captured.
export function patchResponse(scope = globalThis) {
  const Real = scope.Response;
  if (!Real || Real.__snsPatched) return Real;
  class SnsResponse extends Real {
    constructor(body, init) {
      const cookies = [];
      const h = init && init.headers;
      if (h) {
        try {
          if (typeof h.forEach === 'function' && !Array.isArray(h)) {
            h.forEach((value, key) => {
              if (String(key).toLowerCase() === 'set-cookie') cookies.push(...(Array.isArray(value) ? value : [value]));
            });
          } else if (Array.isArray(h)) {
            for (const pair of h) if (pair && String(pair[0]).toLowerCase() === 'set-cookie') cookies.push(...(Array.isArray(pair[1]) ? pair[1] : [pair[1]]));
          } else {
            for (const key of Object.keys(h)) if (String(key).toLowerCase() === 'set-cookie') cookies.push(...(Array.isArray(h[key]) ? h[key] : [h[key]]));
          }
        } catch { /* ignore */ }
      }
      super(body, init);
      this._snsCookies = cookies;
    }
  }
  SnsResponse.__snsPatched = true;
  scope.Response = SnsResponse;
  return SnsResponse;
}

export function splitSql(text) {
  const out = [];
  let cur = '';
  let quote = '';
  let lineComment = false;
  let blockComment = false;
  const source = String(text ?? '');
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const nx = source[i + 1];
    if (lineComment) { cur += ch; if (ch === '\n') lineComment = false; continue; }
    if (blockComment) { cur += ch; if (ch === '*' && nx === '/') { cur += nx; i++; blockComment = false; } continue; }
    if (quote) {
      cur += ch;
      if (ch === quote) { if (nx === quote) { cur += nx; i++; } else quote = ''; }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; cur += ch; continue; }
    if (ch === '-' && nx === '-') { lineComment = true; cur += ch; continue; }
    if (ch === '/' && nx === '*') { blockComment = true; cur += ch; i++; cur += nx; continue; }
    if (ch === ';') { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
function randomHex(n) {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return hex(bytes);
}
async function sha256Hex(text) {
  const data = new TextEncoder().encode(String(text));
  const bits = await crypto.subtle.digest('SHA-256', data);
  return hex(new Uint8Array(bits));
}

const jsonRes = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
});

const DAY_TZ = 10800000; // Saudi time, UTC+3. Every day in the app uses this.
function localDay(ts = Date.now()) {
  return new Date(Number(ts) + DAY_TZ).toISOString().slice(0, 10);
}
function dayBounds(day) {
  const start = Date.parse(`${day}T00:00:00+03:00`);
  return { start, end: start + 86400_000 };
}

function cloudEndpoints(input) {
  const u = new URL(String(input || '').trim());
  if (!/^https?:$/.test(u.protocol)) throw new Error('bad');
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

export async function createAndroidRuntime({
  bridge, PosClass, origin = 'https://pos.local', storage = null, webFetch = null, requestNative = null,
  buildReceiptBytes = null, startTimers = true, onlineLock = true,
}) {
  if (!bridge || typeof bridge.sqlExec !== 'function') throw new Error('The Android bridge is not ready.');
  if (typeof PosClass !== 'function') throw new Error('The POS worker is not ready.');
  const device = (() => { try { return JSON.parse(bridge.deviceInfo() || '{}'); } catch { return {}; } })();
  const lock = !!onlineLock;
  const LOCK_MS = 3 * 24 * 3600_000;
  const timers = [];
  const rememberTimer = (t) => { timers.push(t); return t; };
  const clearTimers = () => { for (const t of timers.splice(0)) { try { clearTimeout(t); clearInterval(t); } catch { /* ignore */ } } };

  // ---------- native files ----------
  function readJsonFile(rel) {
    try { const text = bridge.readDataFile(rel); return text ? JSON.parse(text) : null; } catch { return null; }
  }
  function writeJsonFile(rel, data) {
    try { bridge.writeDataFile(rel, JSON.stringify(data)); return true; } catch { return false; }
  }

  // ---------- SQLite adapter (same surface as desktop/local/sqlite.js) ----------
  let inTransaction = false;
  const norm = (value) => (value === undefined ? null : typeof value === 'boolean' ? (value ? 1 : 0) : value);
  function runOne(statement, params) {
    const raw = bridge.sqlExec(statement, JSON.stringify((params || []).map(norm))) || '[]';
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch { throw new Error('The local database returned an invalid reply.'); }
    if (parsed && parsed.__sqlError) throw new Error(String(parsed.__sqlError));
    if (!Array.isArray(parsed)) parsed = [];
    return { toArray: () => parsed };
  }
  const sqlite = {
    driver: 'android-sqlite',
    exec(query, ...params) {
      const text = String(query ?? '');
      if (!text.trim()) return { toArray: () => [] };
      const statements = splitSql(text);
      if (statements.length <= 1) return runOne(statements[0] || text.trim(), params);
      let last = { toArray: () => [] };
      for (const stmt of statements) last = runOne(stmt, []);
      return last;
    },
    transactionSync(fn) {
      if (inTransaction) return fn();
      sqlite.exec('BEGIN IMMEDIATE');
      inTransaction = true;
      try {
        const result = fn();
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        try { sqlite.exec('ROLLBACK'); } catch { /* best effort */ }
        throw error;
      } finally {
        inTransaction = false;
      }
    },
    close() { /* the native database stays open while the app runs */ },
    backupTo(name) { try { return !!bridge.backupDatabase(String(name || '')); } catch { return false; } },
    integrityCheck() { try { return bridge.sqlIntegrity() === 'ok'; } catch { return true; } },
  };

  const ctx = {
    storage: { sql: sqlite, transactionSync: (fn) => sqlite.transactionSync(fn), deleteAll: async () => {} },
    blockConcurrencyWhile(fn) { return fn(); },
  };
  const env = { LOCAL_POS: '1', ANDROID: '1' };
  const pos = new PosClass(ctx, env);
  const store = { sqlite, pos, env };
  try { if (localStorage.getItem('pos_last_synced_sales') === null) localStorage.setItem('pos_last_synced_sales', String(localSalesCount())); } catch { /* ignore */ }

  // ---------- internet via the native HTTP client (no CORS limits) ----------
  async function internetFetch(url, init = {}) {
    if (typeof requestNative !== 'function') throw new Error('offline');
    const headers = {};
    if (init.headers) {
      try {
        const h = new Headers(init.headers);
        h.forEach((value, key) => { headers[key] = value; });
      } catch { /* keep */ }
    }
    const method = String(init.method || 'GET').toUpperCase();
    const body = init.body === undefined || init.body === null ? null : (typeof init.body === 'string' ? init.body : String(init.body));
    const result = await requestNative('httpRequest', {
      method, url: String(url), headers, body, timeoutMs: Number(init.__timeout) || 15000,
    });
    if (!result || result.failed) throw new Error(result?.error || 'offline');
    const text = result.body == null ? '' : String(result.body);
    const headerMap = result.headers && typeof result.headers === 'object' ? result.headers : {};
    const setCookies = Array.isArray(result.setCookies) ? result.setCookies : [];
    const getHeader = (name) => {
      const want = String(name).toLowerCase();
      for (const key of Object.keys(headerMap)) if (key.toLowerCase() === want) return headerMap[key];
      return null;
    };
    const res = {
      ok: !!result.ok, status: Number(result.status) || 0, statusText: result.statusText || '',
      headers: { get: getHeader, getSetCookie: () => setCookies },
      getSetCookie: () => setCookies,
      async json() { return JSON.parse(text || '{}'); },
      async text() { return text; },
      async arrayBuffer() { return new TextEncoder().encode(text).buffer; },
      clone() { return res; },
    };
    return res;
  }
  async function fetchCloud(url, init = {}, ms = 15000) {
    return internetFetch(url, { ...init, __timeout: ms + 1000 });
  }
  async function pingInternet() {
    const urls = ['https://www.google.com/generate_204', 'https://cloudflare.com/cdn-cgi/trace'];
    for (const url of urls) {
      try {
        const res = await internetFetch(url, { method: 'GET', __timeout: 4000 });
        if (res.status >= 200 && res.status < 400) return true;
      } catch { /* try the next one */ }
    }
    return false;
  }

  // ---------- 3-day online sign-in lock (same rules as the Windows app) ----------
  const onlineFile = 'licence/online.json';
  // No saved online sign-in yet: a restored account must sign in online first.
  let lastOnlineAt = 0;
  { const saved = readJsonFile(onlineFile); if (Number(saved?.lastOnlineAt) > 0) lastOnlineAt = Number(saved.lastOnlineAt); }
  let lastOnlineCheck = 0;
  let onlineNow = true;
  function saveOnline() { writeJsonFile(onlineFile, { lastOnlineAt }); }
  saveOnline();
  let onlineCheck = null;
  async function checkInternet(force = false) {
    if (!force && Date.now() - lastOnlineCheck < 5 * 60_000) return { online: onlineNow, checked: false };
    if (onlineCheck) return onlineCheck;
    onlineCheck = (async () => {
      lastOnlineCheck = Date.now();
      onlineNow = await pingInternet();
      return { online: onlineNow, checked: true };
    })().finally(() => { onlineCheck = null; });
    return onlineCheck;
  }
  function licenceLocked() { return !!lock && store.pos.hasAccount() && Date.now() - lastOnlineAt > LOCK_MS; }
  function licenceInfo() {
    return {
      locked: licenceLocked(), online: onlineNow, lastOnlineAt,
      hoursLeft: Math.max(0, Math.ceil((lastOnlineAt + LOCK_MS - Date.now()) / 3600_000)),
    };
  }
  if (lock && startTimers) {
    checkInternet(true).catch(() => {});
    rememberTimer(setInterval(() => { if (!licenceLocked()) checkInternet(true).catch(() => {}); }, 10 * 60_000));
  }

  // ---------- cloud state ----------
  const cloudFile = 'config/cloud.json';
  function readCloud() { return readJsonFile(cloudFile) || {}; }
  function writeCloud(data) { writeJsonFile(cloudFile, data); }
  function deviceId() {
    const saved = readJsonFile('config/device.json');
    if (/^[A-Za-z0-9-]{8,64}$/.test(saved?.id || '')) return saved.id;
    const id = `android-${crypto.randomUUID ? crypto.randomUUID() : randomHex(16)}`;
    writeJsonFile('config/device.json', { id });
    return id;
  }
  async function requestCloudDevice(base, cookie, csrf) {
    const id = deviceId();
    const name = device.name || device.model || 'Android POS';
    const res = await fetchCloud(`${base}/devices/request`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf || '' },
      body: JSON.stringify({ device_id: id, name }),
    }, 8000);
    const data = await res.json().catch(() => ({}));
    if (res.status === 404 || res.status === 405) return { status: 'approved', legacy: true };
    if (!res.ok) throw new Error(data?.error?.message || 'Could not send the device request to the platform admin.');
    const status = data.status || data.device?.status || (data.ok === true ? 'approved' : 'pending');
    return { status, deviceId: id };
  }
  async function markCloudOnboardingDone(c) {
    if (!c.base || !c.cookie) return false;
    const links = cloudEndpoints(c.base);
    try {
      const done = await fetchCloud(`${links.apiBase}/onboarding`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: c.cookie, 'x-csrf-token': c.csrf || '' }, body: '{}',
      });
      try { await done.arrayBuffer(); } catch { /* ignore */ }
      return done.ok;
    } catch { return false; }
  }
  function buildBasicData() {
    const all = (table) => { try { return store.sqlite.exec(`SELECT * FROM ${table}`).toArray(); } catch { return []; } };
    const get = (key) => { try { return store.pos.getSetting(key); } catch { return null; } };
    return {
      version: 3, basic: true, exported_at: new Date().toISOString(),
      customers: all('customers'), suppliers: all('suppliers'), employees: all('employees'), branches: all('branches'),
      products: all('products'),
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
    if (!c.base || !c.cookie) return false;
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
    if (!c.base || !c.cookie) return false;
    const links = cloudEndpoints(c.base);
    try {
      const res = await fetchCloud(`${links.apiBase}/sync/data`, { headers: { cookie: c.cookie } }, 20000);
      if (!res.ok) { try { await res.arrayBuffer(); } catch { /* ignore */ } return false; }
      const body = await res.json().catch(() => ({}));
      const data = body?.data;
      if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
      if (!Array.isArray(data.sales) && !Array.isArray(data.customers) && !Array.isArray(data.products) && !data.settings) return false;
      store.pos.mergeBasicLocal(data);
      // Remember how many sales are now in sync, so the Advanced page can show
      // how many local sales are still waiting to be sent.
      try { localStorage.setItem('pos_last_synced_sales', String(localSalesCount())); } catch { /* ignore */ }
      // The basic sync copy can hold the default seller name. The live online
      // settings always win, so the app shows the real store name.
      await pullSettingsFromCloud(c);
      // Tell the open screen that products and customers changed, so it redraws
      // at once instead of waiting for a manual refresh.
      try { if (typeof window !== 'undefined' && window.dispatchEvent) window.dispatchEvent(new Event('sns-basic-synced')); } catch { /* ignore */ }
      return true;
    } catch { return false; }
  }
  let lastBasicSyncAt = 0;
  async function syncBasicData(c) {
    if (!c.base || !c.cookie) return false;
    const pushed = await pushBasicDataToCloud(c);
    const pulled = await pullBasicDataFromCloud(c);
    if (pulled) lastBasicSyncAt = Date.now();
    return pushed && pulled;
  }
  let basicSyncSoon = null;
  function scheduleBasicSync(delay = 20000) {
    if (basicSyncSoon) clearTimeout(basicSyncSoon);
    basicSyncSoon = setTimeout(() => {
      basicSyncSoon = null;
      const c = readCloud();
      if (c.base && c.cookie) syncBasicData(c).catch(() => {});
    }, delay);
  }
  async function pullSettingsFromCloud(c) {
    if (!c.base || !c.cookie) return false;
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
  async function pushSettingsToCloud(c) {
    if (!c.base || !c.cookie) return false;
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
  async function pushSetupToCloud(c) {
    if (!(await pushSettingsToCloud(c))) return false;
    return await markCloudOnboardingDone(c);
  }

  // ---------- daily cloud summary (same as the Windows app) ----------
  // The automatic summary runs every day at 11:30 Saudi time (UTC+3), and the
  // owner can send one manual summary more each day. Each send includes the
  // whole day up to that moment, so later sales are added once.
  const AUTO_SYNC_HOUR = 11;
  const AUTO_SYNC_MINUTE = 30;
  const SYNC_LOOKBACK_DAYS = 30;
  let cloudRetryTimer = null;
  function sentDays(c) { return c && c.sentDays && typeof c.sentDays === 'object' ? c.sentDays : null; }
  function dayAlreadySent(c, day) {
    const days = sentDays(c);
    if (days) return !!days[day];
    return !!(c.lastDay && day <= c.lastDay);
  }
  function markDaySent(c, day) {
    if (day >= localDay(Date.now())) return;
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
    // Small per-employee list for the online owner page (same as the desktop app).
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
      day, currency, sales_count: salesCount, gross: Number(row.gross) || 0, discount: Number(row.discount) || 0,
      net: Number(row.net) || 0, vat: Number(row.vat) || 0, total, cash, card, other, cash_count: cashCount, card_count: cardCount,
      refunds, returns_count: Number(refundRows.n) || 0, expenses, items_sold: Math.round(itemsSold), cashiers,
      avg_sale: salesCount ? Math.round(total / salesCount) : 0, hours, employees,
    };
  }
  async function sendDayToCloud(c, day, kind = 'manual') {
    if (!c.base || !c.cookie) return { ok: false, offline: true };
    const today = localDay(Date.now());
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
      if (resp.status === 401 || code === 'owner_only') {
        const latest = readCloud();
        latest.cookie = ''; latest.csrf = '';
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
  async function syncCloudDays({ includeToday = true, todayKind = 'manual' } = {}) {
    const c = readCloud();
    if (!c.base || !c.cookie) return false;
    try {
      if (!c.setupSynced) {
        if (await pushSetupToCloud(c)) { c.setupSynced = true; c.settingsPush = true; writeCloud(c); }
      } else if (c.settingsPush) await pushSettingsToCloud(c);
      const today = localDay(Date.now());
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
            // Another device sent the automatic summary today. Count it as done.
            if (todayKind === 'auto' && limited) {
              const latest = readCloud(); markSummarySent(latest, today, 'auto'); writeCloud(latest);
            } else return false;
          }
        }
      }
      return await syncBasicData(readCloud());
    } catch { return false; }
  }
  function clearCloudRetry() { if (cloudRetryTimer) { clearTimeout(cloudRetryTimer); cloudRetryTimer = null; } }
  function scheduleCloudRetry(kind = '', ms = 10 * 60_000) {
    clearCloudRetry();
    cloudRetryTimer = setTimeout(async () => {
      cloudRetryTimer = null;
      const c = readCloud();
      if (!c.base || !c.cookie) return;
      const ok = await syncCloudDays(kind ? { includeToday: true, todayKind: kind } : { includeToday: false });
      if (!ok && readCloud().cookie) scheduleCloudRetry(kind, ms);
    }, ms);
  }
  async function catchUpSync() {
    const c = readCloud();
    if (!c.base || !c.cookie) return;
    const ok = await syncCloudDays({ includeToday: false });
    if (!ok && readCloud().cookie) scheduleCloudRetry();
  }
  async function runAutomaticSummary() {
    const c = readCloud();
    if (!c.base || !c.cookie) return;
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
    rememberTimer(setTimeout(async () => { await runAutomaticSummary(); scheduleDailySync(); }, Math.max(1000, nextAutoSyncAt() - Date.now())));
  }
  if (startTimers) {
    scheduleDailySync();
    rememberTimer(setTimeout(() => { catchUpSync(); }, 15000));
    rememberTimer(setInterval(() => {
      const c = readCloud();
      if (c.base && c.cookie) syncBasicData(c).catch(() => {});
    }, 10 * 60_000));
  }
  // When the device wakes up or the app comes back to the screen, pull fresh
  // products sooner than the 10-minute timer. One pull per minute at most.
  if (startTimers && typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      const c = readCloud();
      if (!c.base || !c.cookie) return;
      if (Date.now() - lastBasicSyncAt < 60_000) return;
      scheduleBasicSync(2000);
    });
  }
  try {
    const linked = readCloud();
    if (linked.base && linked.cookie && store.pos.hasAccount() && !store.pos.getSetting('onboarding_done'))
      store.pos.setSetting('onboarding_done', true);
  } catch { /* keep */ }

  async function onlineOwnerLogin(identifier, secret) {
    const email = String(identifier || '').trim().toLowerCase();
    const password = String(secret || '');
    const c = readCloud();
    if (!email || !email.includes('@') || !password || !c.base) return false;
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
      try { store.sqlite.exec('DELETE FROM sessions'); } catch { /* keep */ }
      lastOnlineAt = Date.now();
      saveOnline();
      const linked = readCloud();
      await pullSettingsFromCloud(linked);
      if (localSalesCount() === 0) await pullBasicDataFromCloud(linked);
      return true;
    } catch { return false; }
  }

  // Verify an employee on the online store when this device or computer does not
  // have that employee yet. The employee then signs in locally with their own
  // name and PIN, so their sales keep their own cashier name.
  async function onlineEmployeeLogin(identifier, secret) {
    const name = String(identifier || '').trim();
    const pin = String(secret || '');
    const c = readCloud();
    if (!name || name.includes('@') || !pin || !c.base) return false;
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
        if (permJson !== null) {
          store.sqlite.exec('UPDATE employees SET role=?, pin_hash=?, permissions=?, branch_id=?, active=1, updated_at=? WHERE id=?',
            role, pinHash, permJson, branch, now, existing.id);
        } else {
          store.sqlite.exec('UPDATE employees SET role=?, pin_hash=?, branch_id=?, active=1, updated_at=? WHERE id=?',
            role, pinHash, branch, now, existing.id);
        }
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
    const c = {
      ...prev, base, storeUrl, email: String(email || '').trim().toLowerCase(), cookie, csrf: csrf || '',
      setupSynced: !!setupSynced, settingsPush: false, lastSyncError: '',
      ...(sameStore ? {} : { sentDays: {}, lastDay: '', lastSyncAt: 0 }),
    };
    writeCloud(c);
    if (pushSetup && await pushSetupToCloud(c)) { c.setupSynced = true; c.settingsPush = true; writeCloud(c); }
    try {
      if (localSalesCount() > 0) await syncBasicData(c);
      else await pullBasicDataFromCloud(c);
    } catch { /* keep connect working */ }
    catchUpSync().catch(() => {});
    return c;
  }

  // ---------- session cookie ----------
  const SID_KEY = 'sns_android_sid';
  let sessionCookie = '';
  try { sessionCookie = storage?.getItem(SID_KEY) || ''; } catch { /* ignore */ }
  function applyCookieHeader(cookieLine) {
    const match = /pos_sid=([^;]*)/.exec(String(cookieLine || ''));
    if (!match) return;
    const value = match[1].trim();
    const maxAge = /Max-Age=0/i.test(cookieLine);
    if (!value || maxAge) { sessionCookie = ''; try { storage?.removeItem(SID_KEY); } catch { /* ignore */ } return; }
    sessionCookie = value;
    try { storage?.setItem(SID_KEY, value); } catch { /* ignore */ }
  }
  async function issueOwnerSession() {
    const token = randomHex(32);
    const csrf = randomHex(24);
    const tokenHash = await sha256Hex(token);
    store.sqlite.exec("DELETE FROM sessions WHERE expires_at<?", Date.now());
    store.sqlite.exec("INSERT INTO sessions(token_hash, csrf, expires_at, employee_id, role) VALUES(?,?,?,NULL,'owner')",
      tokenHash, csrf, Date.now() + LOCK_MS);
    sessionCookie = token;
    try { storage?.setItem(SID_KEY, token); } catch { /* ignore */ }
    return csrf;
  }
  async function ownerSession() {
    if (!sessionCookie) return null;
    try {
      const hash = await sha256Hex(sessionCookie);
      const row = store.sqlite.exec('SELECT csrf, expires_at, employee_id, role FROM sessions WHERE token_hash=?', hash).toArray()[0];
      if (!row || Number(row.expires_at) < Date.now()) return null;
      return row;
    } catch { return null; }
  }

  // ---------- /api/* ----------
  async function handleApi(url, init) {
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (lock && licenceLocked()) {
      return jsonRes({ error: { code: 'licence_locked', message: 'Connect to the internet and sign in to continue.' } }, 423);
    }
    const method = String(init.method || 'GET').toUpperCase();
    const headers = new Headers(init.headers || {});
    // Browsers drop the Cookie header from a Request made in the page. The local
    // worker reads the Android session from x-pos-session instead.
    if (sessionCookie) headers.set('x-pos-session', sessionCookie);
    if (init.body !== undefined && init.body !== null && !headers.has('content-type')) headers.set('content-type', 'application/json');
    const body = init.body === undefined || init.body === null ? undefined : (typeof init.body === 'string' ? init.body : JSON.stringify(init.body));
    // The APK requires sign-in credentials: an email (owner) or employee name
    // with a password or PIN. Password-only and PIN-only login are not allowed.
    if (method === 'POST' && path === '/api/login' && typeof body === 'string') {
      let login = {};
      try { login = JSON.parse(body || '{}'); } catch { login = {}; }
      const identifier = String(login.identifier ?? login.email ?? login.username ?? login.employee ?? '').trim();
      const secret = String(login.secret ?? login.pin ?? (typeof login.password === 'string' ? login.password : ''));
      if (!identifier || !secret) {
        return jsonRes({ error: { code: 'invalid', message: 'Enter your email (or employee name) and your password or PIN.' } }, 400);
      }
    }
    // Nobody can sign in on the APK without internet. After sign-in the app
    // works offline for three days, then it asks for an online sign-in again.
    if (lock && method === 'POST' && path === '/api/login') {
      const online = (await checkInternet(true)).online;
      if (!online) {
        return jsonRes({ error: { code: 'offline', message: 'No internet connection. Connect to the internet to sign in.' } }, 503);
      }
    }
    const request = new Request(origin + url.pathname + url.search, { method, headers, body });
    const runRoute = async (req) => {
      try { return await store.pos.route(req, new URL(req.url), path); }
      catch (error) {
        if (error && typeof error.status === 'number') {
          return jsonRes({ error: { code: error.code || 'invalid', message: error.message || 'Request failed.' } }, error.status);
        }
        console.error('Android POS request failed', method, path, error);
        return jsonRes({ error: { code: 'server_error', message: 'Something went wrong. Please try again.' } }, 500);
      }
    };
    let response = await runRoute(request);
    const cookies = (response && response._snsCookies) || [];
    for (const line of cookies) applyCookieHeader(line);
    // Owner password changed online, or an employee was created on another
    // device: check with the online store, then retry local sign-in.
    if (method === 'POST' && path === '/api/login' && response.status === 401 && typeof body === 'string') {
      let login = {};
      try { login = JSON.parse(body || '{}'); } catch { login = {}; }
      const identifier = String(login.identifier ?? login.email ?? login.username ?? login.employee ?? '').trim();
      const secret = String(login.secret ?? login.pin ?? login.password ?? '');
      if (identifier && secret) {
        const err = await response.clone().json().catch(() => null);
        const code = err?.error?.code || '';
        if ([ 'bad_credentials', 'email_required', 'invalid' ].includes(code)) {
          const ok = identifier.includes('@')
            ? await onlineOwnerLogin(identifier, secret)
            : await onlineEmployeeLogin(identifier, secret);
          if (ok) {
            const retryHeaders = new Headers(init.headers || {});
            if (sessionCookie) retryHeaders.set('x-pos-session', sessionCookie);
            const retry = new Request(origin + url.pathname + url.search, { method, headers: retryHeaders, body });
            response = await runRoute(retry);
            for (const line of (response && response._snsCookies) || []) applyCookieHeader(line);
          }
        }
      }
    }
    // A successful sign-in happened while online, so it starts a new 3-day period.
    // Keep the local session valid for the same period so an offline restart
    // during those 3 days does not ask for a sign-in that needs the internet.
    if (method === 'POST' && path === '/api/login' && response.ok) {
      lastOnlineAt = Date.now();
      saveOnline();
      if (sessionCookie) {
        try {
          store.sqlite.exec('UPDATE sessions SET expires_at=? WHERE token_hash=?',
            lastOnlineAt + LOCK_MS, await sha256Hex(sessionCookie));
        } catch { /* keep the worker session */ }
      }
      // Signing in with an existing account pulls the online store name and
      // settings, even when this device already has a local owner account.
      const cloud = readCloud();
      if (cloud.base && cloud.cookie) {
        await pullSettingsFromCloud(cloud);
        if (localSalesCount() === 0) await pullBasicDataFromCloud(cloud);
      }
    }
    if (method !== 'GET' && response.ok && /^\/api\/(sales|returns|products|employees)(\/|$)/.test(path)) {
      const cloud = readCloud();
      if (cloud.base && cloud.cookie) scheduleBasicSync();
    }
    if (method === 'PUT' && path === '/api/settings' && response.ok) {
      const cloud = readCloud();
      if (cloud.base && cloud.cookie) {
        pushSettingsToCloud(cloud).then((ok) => {
          if (!ok) return;
          const latest = readCloud();
          if (!latest.settingsPush) { latest.settingsPush = true; writeCloud(latest); }
        }).catch(() => {});
      }
    }
    return response;
  }

  // ---------- /local-licence/* ----------
  let unlockFails = 0;
  let unlockReset = 0;
  async function handleLicence(url, init) {
    const method = String(init.method || 'GET').toUpperCase();
    if (url.pathname === '/local-licence/status' && method === 'GET') {
      await checkInternet(false).catch(() => {});
      return jsonRes(licenceInfo());
    }
    if (url.pathname === '/local-licence/unlock' && method === 'POST') {
      const body = (() => { try { return JSON.parse(String(init.body || '{}')); } catch { return {}; } })();
      if (!lock) return jsonRes({ ok: true });
      const online = (await checkInternet(true)).online;
      if (!online) return jsonRes({ error: { code: 'offline', message: 'No internet connection. Connect to the internet and try again.' } }, 503);
      const now = Date.now();
      if (now > unlockReset) { unlockFails = 0; unlockReset = now + 15 * 60_000; }
      if (unlockFails >= 8) return jsonRes({ error: { code: 'slow_down', message: 'Too many tries. Wait a few minutes and try again.' } }, 429);
      const account = store.pos.getSetting('account');
      const identifier = String(body.identifier || '').trim().toLowerCase();
      const password = String(body.password || '');
      // On Android an account without an email is a stale/default local account.
      // It cannot unlock with the old local password; cloud sign-in must replace it.
      const hasEmail = !!String(account?.email || '').trim();
      const emailOk = !hasEmail || identifier === String(account.email).toLowerCase();
      let ok = hasEmail && !!account?.pass && emailOk && !!password && await store.pos.verifyPassword(password, account.pass);
      if (!ok && identifier.includes('@') && password) ok = await onlineOwnerLogin(identifier, password);
      if (!ok) {
        unlockFails++;
        return jsonRes({ error: { code: 'bad_credentials', message: 'Email or password is not correct.' } }, 401);
      }
      unlockFails = 0;
      lastOnlineAt = Date.now();
      saveOnline();
      const csrf = await issueOwnerSession();
      return jsonRes({ ok: true, csrf, ...licenceInfo() });
    }
    return null;
  }

  // ---------- /local-cloud/* ----------
  async function handleCloud(url, init) {
    const method = String(init.method || 'GET').toUpperCase();
    const readBody = () => { try { return JSON.parse(String(init.body || '{}')); } catch { return {}; } };
    if (url.pathname === '/local-cloud/status' && method === 'GET') {
      const c = readCloud();
      return jsonRes({ connected: !!(c.base && c.cookie), url: c.storeUrl || c.base || '', email: c.email || '', lastSyncAt: c.lastSyncAt || 0, lastDay: c.lastDay || '', error: c.lastSyncError || '' });
    }
    if (url.pathname === '/local-cloud/enrol' && method === 'POST') {
      const existing = store.pos.getSetting('account') || {};
      if (store.pos.hasAccount() && String(existing.email || '').trim()) return jsonRes({ error: { code: 'already_setup', message: 'This device already has an account. Sign in.' } }, 409);
      const body = readBody();
      let base = '', storeUrl = '';
      try { const links = cloudEndpoints(body.url); base = links.apiBase; storeUrl = links.storeUrl; }
      catch { return jsonRes({ error: { code: 'invalid', message: 'Enter the store link.' } }, 400); }
      const email = String(body.email || '').trim();
      const secret = String(body.secret || '');
      if (!email || !secret) return jsonRes({ error: { code: 'invalid', message: 'Enter the owner email and password.' } }, 400);
      try {
        const login = await fetchCloud(`${base}/login`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identifier: email, secret, desktop: true }),
        });
        const data = await login.json().catch(() => ({}));
        if (!login.ok) return jsonRes({ error: { code: data.error?.code || 'invalid', message: data.error?.message || 'Could not sign in to the online store.' } }, login.status === 401 ? 401 : 400);
        if (data.employee) return jsonRes({ error: { code: 'owner_only', message: 'Sign in with the store owner account.' } }, 403);
        const rawCookie = typeof login.headers.getSetCookie === 'function' ? login.headers.getSetCookie()[0] : login.headers.get('set-cookie');
        const cookie = String(rawCookie || '').split(';')[0];
        if (!cookie) return jsonRes({ error: { code: 'invalid', message: 'The online store did not return a session.' } }, 400);
        const dev = await requestCloudDevice(base, cookie, data.csrf || '');
        if (dev.status !== 'approved') {
          return jsonRes({ pending: true, code: 'device_pending', deviceId: dev.deviceId || deviceId(),
            message: 'This new device was sent to the platform admin for approval. After the admin accepts it, sign in again.' }, 202);
        }
        store.pos.setSetting('account', { pass: await store.pos.hashPassword(secret), email: email.toLowerCase() });
        store.sqlite.exec('DELETE FROM settings WHERE key=?', 'invited_email');
        store.sqlite.exec('DELETE FROM sessions');
        const c = await saveCloudConnection({ base, storeUrl, email, cookie, csrf: data.csrf || '', pushSetup: false, setupSynced: true });
        await pullSettingsFromCloud(c);
        if (localSalesCount() === 0) await pullBasicDataFromCloud(c);
        await markCloudOnboardingDone(c);
        store.pos.setSetting('onboarding_done', true);
        lastOnlineAt = Date.now();
        saveOnline();
        const csrf = await issueOwnerSession();
        return jsonRes({ ok: true, connected: true, csrf, url: storeUrl, email: c.email, lastSyncAt: c.lastSyncAt || 0, lastDay: c.lastDay || '' });
      } catch {
        return jsonRes({ error: { code: 'offline', message: 'Could not reach the online store. Check the internet connection and the store link.' } }, 503);
      }
    }
    if (url.pathname === '/local-cloud/relink' && method === 'POST') {
      const body = readBody();
      let base = '', storeUrl = '';
      try { const links = cloudEndpoints(body.url); base = links.apiBase; storeUrl = links.storeUrl; }
      catch { return jsonRes({ error: { code: 'invalid', message: 'Enter the store link.' } }, 400); }
      const email = String(body.email || '').trim().toLowerCase();
      const secret = String(body.secret || '');
      if (!email || !email.includes('@') || !secret) return jsonRes({ error: { code: 'invalid', message: 'Enter the owner email and password.' } }, 400);
      try {
        const login = await fetchCloud(`${base}/login`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identifier: email, secret, desktop: true }),
        });
        const data = await login.json().catch(() => ({}));
        if (!login.ok) return jsonRes({ error: { code: data.error?.code || 'invalid', message: data.error?.message || 'Could not sign in to the online store.' } }, login.status === 401 ? 401 : 400);
        if (data.employee) return jsonRes({ error: { code: 'owner_only', message: 'Sign in with the store owner account.' } }, 403);
        const rawCookie = typeof login.headers.getSetCookie === 'function' ? login.headers.getSetCookie()[0] : login.headers.get('set-cookie');
        const cookie = String(rawCookie || '').split(';')[0];
        if (!cookie) return jsonRes({ error: { code: 'invalid', message: 'The online store did not return a session.' } }, 400);
        const dev = await requestCloudDevice(base, cookie, data.csrf || '');
        if (dev.status !== 'approved') {
          return jsonRes({ pending: true, code: 'device_pending', deviceId: dev.deviceId || deviceId(),
            message: 'This new device was sent to the platform admin for approval. After the admin accepts it, sign in again.' }, 202);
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
        const csrf = await issueOwnerSession();
        return jsonRes({ ok: true, connected: true, csrf, url: storeUrl, email: c.email });
      } catch {
        return jsonRes({ error: { code: 'offline', message: 'Could not reach the online store. Check the internet connection and the store link.' } }, 503);
      }
    }
    if (url.pathname === '/local-cloud/connect' && method === 'POST') {
      const body = readBody();
      let base = '', storeUrl = '';
      try { const links = cloudEndpoints(body.url); base = links.apiBase; storeUrl = links.storeUrl; }
      catch { return jsonRes({ error: { code: 'invalid', message: 'Enter the store link.' } }, 400); }
      try {
        const login = await fetchCloud(`${base}/login`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identifier: String(body.email || '').trim(), secret: String(body.secret || ''), desktop: true }),
        });
        const data = await login.json().catch(() => ({}));
        if (!login.ok) return jsonRes({ error: { code: data.error?.code || 'invalid', message: data.error?.message || 'Could not sign in to the online store.' } }, login.status === 401 ? 401 : 400);
        if (data.employee) return jsonRes({ error: { code: 'owner_only', message: 'Sign in with the store owner account.' } }, 403);
        const rawCookie = typeof login.headers.getSetCookie === 'function' ? login.headers.getSetCookie()[0] : login.headers.get('set-cookie');
        const cookie = String(rawCookie || '').split(';')[0];
        if (!cookie) return jsonRes({ error: { code: 'invalid', message: 'The online store did not return a session.' } }, 400);
        const c = await saveCloudConnection({ base, storeUrl, email: body.email, cookie, csrf: data.csrf || '' });
        await pullSettingsFromCloud(c);
        return jsonRes({ ok: true, connected: true, url: storeUrl, email: c.email, lastSyncAt: c.lastSyncAt || 0, lastDay: c.lastDay || '' });
      } catch {
        return jsonRes({ error: { code: 'offline', message: 'Could not reach the online store. Check the internet connection and the store link.' } }, 503);
      }
    }
    if (url.pathname === '/local-cloud/sync' && method === 'POST') {
      const c = readCloud();
      if (!c.base || !c.cookie) return jsonRes({ error: { code: 'invalid', message: 'Connect the online store first.' } }, 400);
      const body = readBody();
      const day = /^\d{4}-\d{2}-\d{2}$/.test(String(body.day || '')) ? String(body.day) : localDay(Date.now());
      try {
        if (!c.setupSynced) {
          if (await pushSetupToCloud(c)) { c.setupSynced = true; c.settingsPush = true; writeCloud(c); }
        } else if (c.settingsPush) await pushSettingsToCloud(c);
        const result = await sendDayToCloud(c, day, 'manual');
        if (!result.ok) {
          const code = result.data?.error?.code || 'invalid';
          const expired = code === 'unauthorized' || code === 'owner_only';
          return jsonRes({ error: { code, message: expired ? 'The online store session ended. Connect the store again with the owner account.' : (result.data?.error?.message || 'Could not send the summary.') } }, result.status || 400);
        }
        const basicSynced = await syncBasicData(readCloud()).catch(() => false);
        return jsonRes({ ok: true, summary: result.summary, lastSyncAt: result.lastSyncAt, lastDay: result.lastDay, basicSynced });
      } catch {
        return jsonRes({ error: { code: 'offline', message: 'Could not reach the online store. Your sales are safe on this device.' } }, 503);
      }
    }
    return null;
  }

  // ---------- automatic local backups ----------
  const AUTO_BACKUP_HOURS = 24;
  function recordBackup(name) { if (name) writeJsonFile('licence/backup.json', { lastBackupAt: Date.now(), name }); }
  if (startTimers) {
    rememberTimer(setInterval(() => {
      try { if (sqlite.integrityCheck()) { const name = backupNow('daily'); if (name) recordBackup(name); } }
      catch { /* keep running */ }
    }, AUTO_BACKUP_HOURS * 3600_000));
  }

  // ---------- /local-print (ESC/POS bytes for saved network printers) ----------
  async function handleLocalPrint(url, init) {
    const method = String(init.method || 'GET').toUpperCase();
    if (method !== 'POST') return jsonRes({ error: 'method not allowed' }, 405);
    const body = (() => { try { return JSON.parse(String(init.body || '{}')); } catch { return null; } })();
    if (!body) return jsonRes({ error: 'bad json' }, 400);
    const printer = body.printer || {};
    const doc = body.doc || {};
    if (typeof buildReceiptBytes !== 'function') return jsonRes({ ok: false, error: 'Printing is not ready.' }, 500);
    let bytes;
    try {
      bytes = buildReceiptBytes(doc, {
        encoding: printer.encoding || 'cp1256',
        paperWidth: printer.paper_width || '80',
        arabic: printer.arabic !== 0 && printer.arabic !== false,
        autocut: printer.autocut !== 0 && printer.autocut !== false,
        copies: printer.copies || 1,
      });
    } catch (error) { return jsonRes({ ok: false, error: String(error?.message || error) }, 500); }
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const base64 = btoa(binary);
    const jobKind = doc.kind === 'label' ? 'label' : (['receipt', 'refund', 'duplicate', 'test'].includes(doc.kind) ? 'receipt' : 'report');
    const result = await requestNative('printRaw', {
      base64,
      paperWidth: String(printer.paper_width || '80'),
      autocut: printer.autocut !== 0 && printer.autocut !== false,
      jobKind,
      printer: { name: String(printer.name || ''), host: String(printer.host || ''), port: Number(printer.port) || 9100 },
    });
    if (!result || !result.ok) return jsonRes({ ok: false, error: result?.error || 'The printer did not accept the job.' }, 502);
    return jsonRes({ ok: true, printed: true });
  }

  // ---------- /local-connector/* (kept for the settings screen) ----------
  function readConnectorCfg() {
    const saved = readJsonFile('config/connector.json');
    if (saved && typeof saved === 'object') {
      if (!('secret' in saved)) saved.secret = '';
      return saved;
    }
    return { enabled: false, role: 'off', peers: [], autoDiscover: true, secret: '' };
  }
  async function handleConnector(url, init) {
    const method = String(init.method || 'GET').toUpperCase();
    if (url.pathname === '/local-connector/status' && method === 'GET') {
      const cfg = readConnectorCfg();
      return jsonRes({ enabled: !!cfg.enabled, role: cfg.role || 'off', peers: Array.isArray(cfg.peers) ? cfg.peers : [], lastSyncAt: 0, secret: cfg.secret || '' });
    }
    if (url.pathname === '/local-connector/config' && method === 'POST') {
      const body = (() => { try { return JSON.parse(String(init.body || '{}')); } catch { return {}; } })();
      const cfg = readConnectorCfg();
      if (typeof body.enabled === 'boolean') cfg.enabled = body.enabled;
      if (typeof body.role === 'string') cfg.role = body.role;
      if (Array.isArray(body.peers)) cfg.peers = body.peers;
      if (typeof body.autoDiscover === 'boolean') cfg.autoDiscover = body.autoDiscover;
      if (typeof body.secret === 'string') cfg.secret = body.secret;
      if (cfg.enabled && !cfg.secret) cfg.secret = randomHex(16);
      writeJsonFile('config/connector.json', cfg);
      return jsonRes({ ok: true, config: cfg });
    }
    return null;
  }

  async function fetchLocal(input, init = {}) {
    const raw = typeof input === 'string' ? input : (input && input.url ? input.url : String(input));
    let url;
    try { url = new URL(raw, origin); } catch { return null; }
    if (url.origin !== new URL(origin).origin) return null;
    const p = url.pathname;
    const method = String(init.method || (input && input.method) || 'GET').toUpperCase();
    if (p === '/api' || p.startsWith('/api/')) return handleApi(url, { ...init, method });
    if (p.startsWith('/local-licence/')) return handleLicence(url, { ...init, method });
    if (p.startsWith('/local-cloud/')) return handleCloud(url, { ...init, method });
    if (p === '/local-print' || p === '/local-print/') return handleLocalPrint(url, { ...init, method });
    if (p.startsWith('/local-connector/')) return handleConnector(url, { ...init, method });
    return null;
  }

  function backupNow(reason = 'manual') {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    const name = `pos-${stamp}-${String(reason).replace(/[^a-z0-9-]/gi, '') || 'manual'}.sqlite`;
    return sqlite.backupTo(name) ? name : '';
  }

  return {
    fetch: fetchLocal,
    handleApi, handleLicence, handleCloud, handleLocalPrint,
    store, device, sqlite, backupNow, licenceInfo, licenceLocked,
    async close() { clearTimers(); try { const name = backupNow('close'); if (name) recordBackup(name); } catch { /* ignore */ } try { sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ } },
    // Test helpers
    _setLastOnlineAtForTest(v) { lastOnlineAt = Number(v); saveOnline(); },
    _sessionCookie: () => sessionCookie,
  };
}
