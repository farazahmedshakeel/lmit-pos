// Android bootstrap: activates only inside the SnS PoS Android app.
// The Android shell injects window.snsAndroid before the page loads. This file
// runs the same worker logic locally (see android-runtime.js), exposes the
// desktop printer bridge (window.snsDesktop) backed by native device printing,
// and routes internet requests through the native HTTP client.
import { patchResponse, createAndroidRuntime } from './android-runtime.js';
import { buildReceiptBytes } from './escpos.js';

// Older Android WebView builds have no crypto.randomUUID. Same format as the browser.
if (typeof window !== 'undefined' && window.crypto && typeof window.crypto.randomUUID !== 'function') {
  window.crypto.randomUUID = () => {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };
}
// Older Android WebView builds (Chrome 80-84) lack replaceAll and flatMap.
if (typeof String.prototype.replaceAll !== 'function') {
  String.prototype.replaceAll = function (search, replacement) {
    if (search instanceof RegExp) {
      if (!search.global) throw new TypeError('replaceAll needs a global RegExp.');
      return this.replace(search, replacement);
    }
    const src = String(this);
    const text = String(search);
    const replace = (match, at) => (typeof replacement === 'function' ? replacement(match, at, src) : String(replacement));
    let out = '';
    let pos = 0;
    for (;;) {
      const at = text === '' ? pos : src.indexOf(text, pos);
      if (at < 0 || (text === '' && at > src.length)) break;
      out += src.slice(pos, at) + replace(text, at);
      if (text === '') { if (at < src.length) out += src[at]; pos = at + 1; }
      else pos = at + text.length;
    }
    return out + (text === '' ? '' : src.slice(pos));
  };
}
if (typeof Array.prototype.flatMap !== 'function') {
  Array.prototype.flatMap = function (fn, thisArg) {
    const out = [];
    for (let i = 0; i < this.length; i++) {
      const value = fn.call(thisArg, this[i], i, this);
      if (Array.isArray(value)) for (let j = 0; j < value.length; j++) out.push(value[j]);
      else out.push(value);
    }
    return out;
  };
}

(function startAndroidLocal() {
  const bridge = typeof window !== 'undefined' ? window.snsAndroid : null;
  if (!bridge) return;
  patchResponse(window);
  const webFetch = window.fetch.bind(window);
  const origin = location.origin;

  const pending = new Map();
  let seq = 0;
  window.__snsNativeDone = (id, payload) => {
    const done = pending.get(String(id));
    if (!done) return;
    pending.delete(String(id));
    let data = null;
    try { data = typeof payload === 'string' ? JSON.parse(payload) : payload; } catch { data = null; }
    done(data || { ok: false, error: 'The device did not answer.' });
  };
  function requestNative(kind, payload) {
    return new Promise((resolve) => {
      const id = `n${++seq}`;
      pending.set(id, resolve);
      try {
        const fn = bridge[kind];
        if (typeof fn !== 'function') { pending.delete(id); resolve({ ok: false, error: `${kind} is not available on this device.` }); return; }
        fn.call(bridge, id, JSON.stringify(payload || {}));
      } catch (error) {
        pending.delete(id);
        resolve({ ok: false, error: error && error.message ? error.message : String(error) });
      }
    });
  }
  // Cross-origin web requests (LAN printers, ePOS, WebPRNT, agents) use native HTTP.
  async function nativeWebFetch(input, init = {}) {
    const raw = typeof input === 'string' ? input : (input && input.url ? input.url : String(input));
    const method = String(init.method || (input && input.method) || 'GET').toUpperCase();
    const headers = {};
    const srcHeaders = init.headers || (input && input.headers);
    if (srcHeaders) { try { new Headers(srcHeaders).forEach((value, key) => { headers[key] = value; }); } catch { /* ignore */ } }
    const body = init.body === undefined || init.body === null ? null : (typeof init.body === 'string' ? init.body : String(init.body));
    const signal = init.signal;
    if (signal && signal.aborted) { const aborted = new Error('Aborted'); aborted.name = 'AbortError'; throw aborted; }
    const nativePromise = requestNative('httpRequest', { method, url: raw, headers, body, timeoutMs: 15000 });
    let abortHandler = null;
    const result = await new Promise((resolve, reject) => {
      if (signal && typeof signal.addEventListener === 'function') {
        abortHandler = () => { const aborted = new Error('Aborted'); aborted.name = 'AbortError'; reject(aborted); };
        signal.addEventListener('abort', abortHandler, { once: true });
      }
      nativePromise.then((value) => {
        if (signal && abortHandler) { try { signal.removeEventListener('abort', abortHandler); } catch { /* ignore */ } }
        resolve(value);
      }, (error) => reject(error));
    });
    if (!result || result.failed) throw new TypeError(result?.error || 'Network request failed');
    const text = result.body == null ? '' : String(result.body);
    const headerMap = result.headers && typeof result.headers === 'object' ? result.headers : {};
    const setCookies = Array.isArray(result.setCookies) ? result.setCookies : [];
    const getHeader = (name) => {
      const want = String(name).toLowerCase();
      for (const key of Object.keys(headerMap)) if (key.toLowerCase() === want) return headerMap[key];
      return null;
    };
    const response = {
      ok: !!result.ok, status: Number(result.status) || 0, statusText: result.statusText || '', redirected: false, url: raw, type: 'basic',
      headers: { get: getHeader, getSetCookie: () => setCookies },
      getSetCookie: () => setCookies,
      async text() { return text; },
      async json() { return JSON.parse(text || '{}'); },
      async arrayBuffer() { return new TextEncoder().encode(text).buffer; },
      clone() { return response; },
    };
    return response;
  }

  let runtime = null;
  const ready = (async () => {
    let worker = null;
    try { worker = await import('/worker-local.js'); }
    catch (error) { console.error('Android worker failed to load', error); throw error; }
    runtime = await createAndroidRuntime({
      bridge, PosClass: worker.Pos, origin,
      storage: (() => { try { return window.localStorage; } catch { return null; } })(),
      webFetch, requestNative, buildReceiptBytes, startTimers: true, onlineLock: true,
    });
    try { localStorage.removeItem('pos_android_boot_error'); } catch { /* ignore */ }
    // Refine the device class now that the native device info is available.
    try {
      var dinfo = {};
      try { dinfo = JSON.parse(bridge.deviceInfo() || '{}'); } catch (e) { dinfo = {}; }
      var brand = String(dinfo.brand || dinfo.manufacturer || '').toLowerCase();
      var model = String(dinfo.model || '').toLowerCase();
      var terminalBrands = ['sunmi', 'imin', 'pax', 'topwise', 'hala', 'ipos', 'newland', 'verifone', 'morefun'];
      var isTerminal = terminalBrands.some(function (b) { return brand.indexOf(b) >= 0 || model.indexOf(b) >= 0; });
      var w = window.innerWidth || screen.width || 0;
      var h = window.innerHeight || screen.height || 0;
      var small = Math.min(w, h) < 768;
      var cls = isTerminal ? 'device-terminal' : (small ? 'device-phone' : 'device-tablet');
      document.documentElement.classList.remove('device-phone', 'device-tablet', 'device-terminal');
      document.documentElement.classList.add(cls);
      try { localStorage.setItem('pos_device_class', cls); } catch (e) { /* ignore */ }
    } catch (e) { /* ignore */ }
    window.__snsRuntime = runtime;
    return runtime;
  })();
  // Keep the real reason for the owner diagnostics screen (Settings > Advanced).
  ready.catch((error) => {
    const detail = String(error && error.message ? error.message : error);
    console.error('Android local store failed to start', error);
    try { localStorage.setItem('pos_android_boot_error', detail); } catch { /* ignore */ }
    try { bridge.writeDataFile('logs/boot-error.txt', `${new Date().toISOString()} ${detail}\n${error && error.stack ? error.stack : ''}`); } catch { /* ignore */ }
  });

  window.fetch = async (input, init = {}) => {
    const raw = typeof input === 'string' ? input : (input && input.url ? input.url : String(input));
    let url;
    try { url = new URL(raw, origin); } catch { return webFetch(input, init); }
    if (url.origin !== origin) {
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        try { return await nativeWebFetch(input, init); } catch (error) { throw error; }
      }
      return webFetch(input, init);
    }
    const p = url.pathname;
    const isLocal = p === '/api' || p.startsWith('/api/') || p.startsWith('/local-licence/') || p.startsWith('/local-cloud/')
      || p === '/local-print' || p === '/local-print/' || p.startsWith('/local-connector/');
    if (!isLocal) return webFetch(input, init);
    try { await ready; } catch { return new Response(JSON.stringify({ error: { code: 'local_store_failed', message: 'The local store could not start on this device.' } }), { status: 500, headers: { 'content-type': 'application/json' } }); }
    const res = await runtime.fetch(url.pathname + url.search, init);
    if (res) return res;
    return webFetch(input, init);
  };

  // Same bridge the Windows app exposes. Only printer listing and printing differ.
  window.snsDesktop = {
    isDesktop: true,
    platform: 'android',
    async listPrinters() {
      const res = await requestNative('listPrinters', {});
      return {
        ok: res.ok !== false,
        printers: Array.isArray(res.printers) ? res.printers : [],
        bluetoothPermission: res.bluetoothPermission !== false,
        adapters: Array.isArray(res.adapters) ? res.adapters : [],
        device: res.device || '',
        error: res.error || '',
      };
    },
    async printHtml(payload = {}) {
      await ready.catch(() => {});
      const req = {
        html: String(payload.html || ''),
        deviceName: String(payload.deviceName || ''),
        widthMm: Number(payload.widthMm) || 80,
        heightMm: Number(payload.heightMm) || 0,
        pageSize: payload.pageSize || null,
        jobKind: String(payload.jobKind || ''),
      };
      if (payload.target && typeof payload.target === 'object') req.target = payload.target;
      // Temporary USB permission and Bluetooth prompts need the UI thread, so
      // printHtml posts to it natively; nothing else is needed here.
      return requestNative('printHtml', req);
    },
    nativeCall(kind, payload = {}) { return requestNative(kind, payload); },
    async saveFile(name, base64, mime) {
      await ready.catch(() => {});
      return requestNative('saveBase64File', { name: String(name || 'file'), base64: String(base64 || ''), mime: String(mime || 'application/octet-stream') });
    },
    probeTarget(target) { return requestNative('probeTarget', { target: target || null }); },
    pairedBluetooth() { return requestNative('pairedBluetooth', {}); },
    ensureBluetoothPermission() { return requestNative('ensureBluetoothPermission', {}); },
  };
  window.snsAndroidReady = ready;
})();
