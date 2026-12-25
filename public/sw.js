// Service worker for SnS PoS. Keeps the POS usable through internet interruptions:
// the app shell, the printing modules and the last loaded catalogue are served
// from cache when the network is unreachable.
const SHELL = 'sns-shell-v8';
const API = 'sns-api-v2';
const API_READS = /\/api\/(s\/[a-z0-9-]+\/)?(state|products|settings|customers|suppliers|permissions|printers|dashboard|report|reports)(\?.*)?$|\/api\/(s\/[a-z0-9-]+\/)?sync\/summary(\?.*)?$/;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => Promise.all(
    ['/', '/index.html', '/css/app.css', '/js/app.js', '/js/smart.js', '/js/labels.js', '/js/code128.js', '/js/qr.js', '/js/offline.js', '/js/paper.js',
      '/js/import.js', '/js/escpos.js', '/js/printing.js', '/js/printers-ui.js', '/js/alerts.js', '/js/recovery.js', '/js/friendly.js', '/site.webmanifest']
      .map((u) => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => ![SHELL, API].includes(k)).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('message', (e) => {
  if (e.data === 'clear-api') caches.delete(API);
});

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}
async function networkFirst(request, cacheName, ms, fallbackUrl) {
  const cache = await caches.open(cacheName);
  try {
    const res = await withTimeout(fetch(request), ms);
    if (res.ok) cache.put(request, res.clone());
    return res;
  } catch {
    const hit = await cache.match(request) || (fallbackUrl && await cache.match(fallbackUrl));
    if (hit) return hit;
    return new Response(JSON.stringify({ error: { code: 'offline', message: "You're currently offline. Your supermarket can continue selling." } }),
      { status: 503, headers: { 'content-type': 'application/json' } });
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (API_READS.test(url.pathname + url.search)) { e.respondWith(networkFirst(req, API, 4000)); return; }
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin')) return;
  if (req.mode === 'navigate') { e.respondWith(networkFirst(req, SHELL, 3000, '/index.html')); return; }
  e.respondWith(networkFirst(req, SHELL, 3000));
});
