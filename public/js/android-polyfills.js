// Classic script loaded before the app modules. Older Android POS devices
// (for example Sunmi with WebView 62) miss some modern browser functions.
// Syntax (optional chaining, nullish, catch without a name) is lowered by the
// Android build; this file adds the missing runtime functions.
(function () {
  if (typeof window === 'undefined' || !window.snsAndroid) return;
  if (typeof window.globalThis === 'undefined') {
    try { window.globalThis = window; } catch (error) { /* ignore */ }
  }
  if (typeof String.prototype.replaceAll !== 'function') {
    String.prototype.replaceAll = function (search, replacement) {
      if (search instanceof RegExp) {
        if (!search.global) throw new TypeError('replaceAll needs a global RegExp.');
        return this.replace(search, replacement);
      }
      var src = String(this);
      var text = String(search);
      var replace = function (match, at) {
        return typeof replacement === 'function' ? replacement(match, at, src) : String(replacement);
      };
      var out = '';
      var pos = 0;
      for (;;) {
        var at = text === '' ? pos : src.indexOf(text, pos);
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
      var out = [];
      for (var i = 0; i < this.length; i++) {
        var value = fn.call(thisArg, this[i], i, this);
        if (Array.isArray(value)) for (var j = 0; j < value.length; j++) out.push(value[j]);
        else out.push(value);
      }
      return out;
    };
  }
  if (typeof Array.prototype.flat !== 'function') {
    Array.prototype.flat = function (depth) {
      var level = depth === undefined ? 1 : Number(depth);
      if (!(level > 0)) return Array.prototype.slice.call(this);
      var out = [];
      for (var i = 0; i < this.length; i++) {
        var value = this[i];
        if (Array.isArray(value)) {
          var nested = value.flat(level - 1);
          for (var j = 0; j < nested.length; j++) out.push(nested[j]);
        } else out.push(value);
      }
      return out;
    };
  }
  if (typeof Array.prototype.at !== 'function') {
    Array.prototype.at = function (index) {
      var i = Math.trunc(Number(index)) || 0;
      if (i < 0) i += this.length;
      return i < 0 || i >= this.length ? undefined : this[i];
    };
  }
  if (typeof String.prototype.at !== 'function') {
    String.prototype.at = function (index) {
      var i = Math.trunc(Number(index)) || 0;
      if (i < 0) i += this.length;
      return i < 0 || i >= this.length ? undefined : this.charAt(i);
    };
  }
  if (typeof Object.fromEntries !== 'function') {
    Object.fromEntries = function (entries) {
      var out = {};
      if (!entries) return out;
      var list = typeof entries[Symbol.iterator] === 'function' ? entries : Array.from(entries);
      for (var i = 0; i < list.length; i++) {
        var pair = list[i];
        if (pair) out[pair[0]] = pair[1];
      }
      return out;
    };
  }
  if (typeof Object.hasOwn !== 'function') {
    Object.hasOwn = function (object, key) { return Object.prototype.hasOwnProperty.call(object, key); };
  }
  if (typeof Promise.prototype.finally !== 'function') {
    Promise.prototype.finally = function (callback) {
      var PromiseCtor = this.constructor || Promise;
      return this.then(
        function (value) { return PromiseCtor.resolve(callback()).then(function () { return value; }); },
        function (error) { return PromiseCtor.resolve(callback()).then(function () { throw error; }); },
      );
    };
  }
  if (typeof Promise.allSettled !== 'function') {
    Promise.allSettled = function (items) {
      return Promise.all(Array.from(items).map(function (item) {
        return Promise.resolve(item).then(
          function (value) { return { status: 'fulfilled', value: value }; },
          function (reason) { return { status: 'rejected', reason: reason }; },
        );
      }));
    };
  }
  if (typeof window.AbortController === 'undefined') {
    window.AbortController = function AbortController() {
      var listeners = [];
      this.signal = {
        aborted: false,
        addEventListener: function (name, fn) { if (name === 'abort') listeners.push(fn); },
        removeEventListener: function (name, fn) { listeners = listeners.filter(function (x) { return x !== fn; }); },
      };
      this.abort = function () {
        if (this.signal.aborted) return;
        this.signal.aborted = true;
        for (var i = 0; i < listeners.length; i++) { try { listeners[i](); } catch (error) { /* ignore */ } }
      };
    };
  }
  try {
    if (window.crypto && typeof window.crypto.randomUUID !== 'function') {
      window.crypto.randomUUID = function () {
        var b = new Uint8Array(16);
        window.crypto.getRandomValues(b);
        b[6] = (b[6] & 0x0f) | 0x40;
        b[8] = (b[8] & 0x3f) | 0x80;
        var h = Array.prototype.map.call(b, function (x) { return x.toString(16).padStart(2, '0'); }).join('');
        return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
      };
    }
  } catch (error) { /* ignore */ }
  // Blob/File .text() and .arrayBuffer() arrived in Chrome 76. Android saves
  // backups, reports and CSV files through these, so add them for old WebView.
  if (window.Blob && typeof Blob.prototype.arrayBuffer !== 'function') {
    Blob.prototype.arrayBuffer = function () {
      var blob = this;
      return new Promise(function (resolve, reject) {
        try {
          var reader = new FileReader();
          reader.onload = function () { resolve(reader.result); };
          reader.onerror = function () { reject(reader.error || new Error('Could not read the file.')); };
          reader.readAsArrayBuffer(blob);
        } catch (error) { reject(error); }
      });
    };
  }
  if (window.Blob && typeof Blob.prototype.text !== 'function') {
    Blob.prototype.text = function () {
      var blob = this;
      return new Promise(function (resolve, reject) {
        try {
          var reader = new FileReader();
          reader.onload = function () { resolve(String(reader.result == null ? '' : reader.result)); };
          reader.onerror = function () { reject(reader.error || new Error('Could not read the file.')); };
          reader.readAsText(blob);
        } catch (error) { reject(error); }
      });
    };
  }
  // Detect missing flex gap (Chrome < 84) so CSS can fall back to margins.
  // Measure real item positions: some Chromium builds know the gap property
  // for grids but ignore it on flex containers.
  try {
    var host = document.body || document.documentElement;
    var probe = document.createElement('div');
    probe.style.cssText = 'display:flex;flex-direction:row;gap:10px;column-gap:10px;position:absolute;left:-9999px;top:0;visibility:hidden;width:100px;height:2px;margin:0;padding:0;border:0;';
    var first = document.createElement('span');
    first.style.cssText = 'display:block;flex:0 0 10px;width:10px;height:2px;margin:0;padding:0;border:0;';
    var second = document.createElement('span');
    second.style.cssText = first.style.cssText;
    probe.appendChild(first);
    probe.appendChild(second);
    host.appendChild(probe);
    var distance = second.getBoundingClientRect().left - first.getBoundingClientRect().left;
    host.removeChild(probe);
    if (!(distance >= 19)) document.documentElement.classList.add('no-flex-gap');
  } catch (error) { /* ignore */ }
  // Early device-class hint for CSS, refined later by the Android bootstrap.
  try {
    var cached = '';
    try { cached = localStorage.getItem('pos_device_class') || ''; } catch (e) { cached = ''; }
    var w = window.innerWidth || (screen && screen.width) || 0;
    var h = window.innerHeight || (screen && screen.height) || 0;
    var cls = cached;
    if (!cls) {
      if (Math.min(w, h) >= 768) cls = 'device-tablet';
      else cls = 'device-phone';
    }
    if (cls) document.documentElement.classList.add(cls);
  } catch (error) { /* ignore */ }
})();
