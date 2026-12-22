// Integration test harness: runs the real worker.js (Pos, Platform and the
// default worker fetch) on node:sqlite stand-ins for Durable Object storage
// and D1. No mocks of business logic.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import worker, { Pos, Platform } from '../../worker.js';
import { DatabaseSync, TestDOState, createD1 } from './sqlite.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// Node's fetch implementation requires `duplex: 'half'` when a Request is built
// from a stream body. The worker forwards stream bodies between Requests, so
// add it automatically in tests (workerd does not need it).
const NativeRequest = globalThis.Request;
class TestRequest extends NativeRequest {
  constructor(input, init) {
    if (init && init.body && init.duplex === undefined) init = { ...init, duplex: 'half' };
    super(input, init);
  }
}
globalThis.Request = TestRequest;

export function migrationSql() {
  const dir = join(ROOT, 'migrations');
  return readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
    .map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
}

export function makeFreshD1Db() {
  const db = new DatabaseSync(':memory:');
  db.exec(migrationSql());
  return db;
}

function makeNamespace(Class, getEnv, openDb) {
  const objects = new Map();
  return {
    objects,
    idFromName(name) { return String(name); },
    get(id) {
      const key = String(id);
      if (!objects.has(key)) {
        const db = openDb ? openDb(key) : new DatabaseSync(':memory:');
        const state = new TestDOState(db);
        const inst = new Class(state, getEnv());
        objects.set(key, { id: key, inst, state, db });
      }
      return objects.get(key).inst;
    },
  };
}

// Builds a complete worker environment. Options:
//   d1Db         existing D1 DatabaseSync (optional)
//   openPosDb    (id) => DatabaseSync, for restart tests using a file
//   openPlatformDb (id) => DatabaseSync
export function createWorld(options = {}) {
  const d1Db = options.d1Db || makeFreshD1Db();
  const d1 = options.d1 || createD1(d1Db);
  const env = { CATALOG: d1, ASSETS: { fetch: async () => new Response('asset', { status: 200 }) } };
  env.POS = makeNamespace(Pos, () => env, options.openPosDb);
  env.PLATFORM = makeNamespace(Platform, () => env, options.openPlatformDb);
  const workerPending = [];
  const world = {
    env,
    d1,
    d1Db,
    pos: env.POS,
    platform: env.PLATFORM,
    workerPending,
    async fetch(request) {
      return worker.fetch(request, env, {
        waitUntil(p) { workerPending.push(Promise.resolve(p).catch(() => {})); },
        passThroughOnException() {},
      });
    },
    async settle() {
      for (let i = 0; i < 50; i++) {
        const tasks = [...workerPending.splice(0)];
        for (const ns of [env.POS, env.PLATFORM]) for (const o of ns.objects.values()) tasks.push(o.state.settle());
        if (!tasks.length) break;
        for (const task of tasks) await task;
      }
      for (const ns of [env.POS, env.PLATFORM]) for (const o of ns.objects.values()) await o.state.settle();
    },
    posEntries() { return [...env.POS.objects.values()]; },
    platformEntries() { return [...env.PLATFORM.objects.values()]; },
  };
  return world;
}

export function cookieValue(response, name) {
  const raw = response.headers.get('set-cookie') || '';
  const match = new RegExp(`${name}=([^;]+)`).exec(raw);
  return match ? `${name}=${match[1]}` : '';
}

export async function call(world, method, path, { body, headers = {}, cookie, csrf } = {}) {
  const h = new Headers(headers);
  if (body !== undefined) h.set('content-type', 'application/json');
  if (cookie) h.set('cookie', cookie);
  if (csrf && method !== 'GET' && method !== 'HEAD') h.set('x-csrf-token', csrf);
  if (!h.has('cf-connecting-ip')) h.set('cf-connecting-ip', '127.0.0.1');
  const request = new Request(`http://localhost${path}`, {
    method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const res = await world.fetch(request);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, headers: res.headers, res };
}

export async function createAdmin(world, { username = 'admin', password = 'AdminPass123' } = {}) {
  const setup = await call(world, 'POST', '/api/admin/setup', { body: { username, password } });
  if (setup.status !== 200) throw new Error(`admin setup failed: ${setup.status} ${JSON.stringify(setup.data)}`);
  const login = await call(world, 'POST', '/api/admin/login', { body: { username, password } });
  if (login.status !== 200) throw new Error(`admin login failed: ${login.status} ${JSON.stringify(login.data)}`);
  const cookie = cookieValue(login.res, 'sns_admin');
  return { cookie, csrf: login.data.csrf };
}

export async function createStore(world, {
  slug = 'store1', name = 'Test Store', ownerEmail = 'owner@example.com',
  password = 'StorePass123', features, admin,
} = {}) {
  const adm = admin || await createAdmin(world);
  const res = await call(world, 'POST', '/api/admin/tenants', {
    cookie: adm.cookie, csrf: adm.csrf,
    body: {
      name, slug, owner: 'Owner', email: ownerEmail, plan: 'Standard',
      subscription_ends_at: '2099-12-31', password,
      ...(features ? { features } : {}),
    },
  });
  if (res.status !== 201) throw new Error(`tenant create failed: ${res.status} ${JSON.stringify(res.data)}`);
  const login = await call(world, 'POST', `/api/s/${slug}/login`, { body: { identifier: ownerEmail, password } });
  if (login.status !== 200) throw new Error(`store login failed: ${login.status} ${JSON.stringify(login.data)}`);
  const posEntry = world.posEntries().find((o) => o.inst._tenantSlug === slug) || world.posEntries()[world.posEntries().length - 1];
  return {
    slug, admin: adm, password, ownerEmail,
    cookie: cookieValue(login.res, 'pos_sid'), csrf: login.data.csrf,
    posEntry, pos: posEntry.inst, state: posEntry.state,
  };
}

// Convenience wrapper bound to one store session.
export function storeClient(world, store) {
  const base = `/api/s/${store.slug}`;
  return {
    store,
    call(method, path, opts = {}) {
      const full = path.startsWith('/api/') && !path.startsWith('/api/s/') ? `${base}${path.slice(4)}` : path;
      return call(world, method, full, { cookie: store.cookie, csrf: store.csrf, ...opts });
    },
    get(path, opts) { return this.call('GET', path, opts); },
    post(path, body, opts) { return this.call('POST', path, { body, ...opts }); },
    put(path, body, opts) { return this.call('PUT', path, { body, ...opts }); },
    del(path, opts) { return this.call('DELETE', path, opts); },
  };
}
