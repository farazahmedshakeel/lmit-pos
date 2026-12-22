// Tiny in-memory IndexedDB implementation covering what public/js/catalog.js
// uses: open/upgrade, object stores with keyPath and indexes, get/getAll/put/
// delete, and transaction completion events. Values are cloned on the way in
// and out so tests see the same persistence boundary as a real browser.
const databases = new Map();

function clone(value) {
  if (value === undefined || value === null) return value;
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

class FakeRequest {
  constructor() {
    this.result = undefined;
    this.error = null;
    this.onsuccess = null;
    this.onerror = null;
  }
}

function fire(fn) { if (typeof fn === 'function') fn({ target: this }); }

class FakeStore {
  constructor(data, keyPath) {
    this.data = data;
    this.keyPath = keyPath;
    this.indexes = new Map();
  }
  createIndex(name, keyPath, options) {
    this.indexes.set(name, { keyPath, options });
    return { name, keyPath };
  }
  _request(result, run) {
    const req = new FakeRequest();
    queueMicrotask(() => {
      try { req.result = run(); } catch (error) { req.error = error; }
      if (req.error) { if (req.onerror) req.onerror({ target: req }); }
      else if (req.onsuccess) req.onsuccess({ target: req });
    });
    return req;
  }
  put(value) {
    const key = value[this.keyPath];
    return this._request(undefined, () => { this.data.set(key, clone(value)); return key; });
  }
  delete(key) {
    return this._request(undefined, () => { this.data.delete(key); });
  }
  get(key) {
    return this._request(undefined, () => clone(this.data.get(key)));
  }
  getAll() {
    return this._request(undefined, () => [...this.data.values()].map(clone));
  }
  count() {
    return this._request(undefined, () => this.data.size);
  }
}

class FakeTransaction {
  constructor(db, names) {
    this.db = db;
    this.names = Array.isArray(names) ? names : [names];
    this.oncomplete = null;
    this.onerror = null;
    this.onabort = null;
    this._stores = new Map();
    setTimeout(() => { if (this.oncomplete) this.oncomplete({ target: this }); }, 0);
  }
  objectStore(name) {
    if (!this.names.includes(name)) throw new Error(`Store ${name} is not in this transaction`);
    if (!this._stores.has(name)) this._stores.set(name, this.db._store(name));
    return this._stores.get(name);
  }
}

class FakeDB {
  constructor(name) {
    this.name = name;
    this.stores = new Map();
    this.objectStoreNames = { contains: (name) => this.stores.has(name) };
  }
  createObjectStore(name, options = {}) {
    const store = new FakeStore(new Map(), options.keyPath || 'id');
    this.stores.set(name, store);
    return store;
  }
  _store(name) {
    const store = this.stores.get(name);
    if (!store) throw new Error(`Store ${name} does not exist`);
    return store;
  }
  transaction(names) { return new FakeTransaction(this, names); }
  close() { }
}

export function installFakeIndexedDB() {
  // catalog.js stores the device token in localStorage.
  if (typeof globalThis.localStorage === 'undefined') {
    const data = new Map();
    globalThis.localStorage = {
      getItem: (key) => (data.has(key) ? data.get(key) : null),
      setItem: (key, value) => { data.set(key, String(value)); },
      removeItem: (key) => { data.delete(key); },
      clear: () => { data.clear(); },
    };
  }
  globalThis.indexedDB = {
    open(name) {
      const req = new FakeRequest();
      req.onupgradeneeded = null;
      req.onsuccess = null;
      req.onerror = null;
      setTimeout(() => {
        let db = databases.get(name);
        const isNew = !db;
        if (!db) { db = new FakeDB(name); databases.set(name, db); }
        req.result = db;
        try {
          if (isNew && req.onupgradeneeded) req.onupgradeneeded({ target: req });
          if (req.onsuccess) req.onsuccess({ target: req });
        } catch (error) {
          req.error = error;
          if (req.onerror) req.onerror({ target: req });
        }
      }, 0);
      return req;
    },
  };
  return databases;
}

export { databases };
