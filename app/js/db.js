/* ============================================================
   db.js — IndexedDB 薄封装
   store: records(keyPath:id, index:date) / fund(keyPath:date) / kv
   ============================================================ */
const DB = (() => {
  const NAME = 'ledger';
  const VER = 3;
  let _db = null;

  function open() {
    if (_db) return Promise.resolve(_db);
    return new Promise((res, rej) => {
      const req = indexedDB.open(NAME, VER);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('records')) {
          const s = db.createObjectStore('records', { keyPath: 'id' });
          s.createIndex('date', 'date');
        }
        if (!db.objectStoreNames.contains('fund')) {
          db.createObjectStore('fund', { keyPath: 'date' });
        }
        if (!db.objectStoreNames.contains('kv')) {
          db.createObjectStore('kv');
        }
        if (!db.objectStoreNames.contains('debts')) {
          db.createObjectStore('debts', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('debtContacts')) {
          db.createObjectStore('debtContacts', { keyPath: 'id' });
        }
      };
      req.onsuccess = () => { _db = req.result; res(_db); };
      req.onerror = () => rej(req.error);
      req.onblocked = () => rej(new Error('数据库被其他标签页占用，请关掉重开'));
    });
  }

  function run(storeNames, mode, fn) {
    return open().then((db) => new Promise((res, rej) => {
      const t = db.transaction(storeNames, mode);
      let out;
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new Error('事务中断'));
      const stores = Array.isArray(storeNames)
        ? storeNames.map((n) => t.objectStore(n))
        : [t.objectStore(storeNames)];
      out = fn(...stores);
    }));
  }

  return {
    open,
    all(name) {
      return run(name, 'readonly', (s) => {
        const o = { v: [] };
        s.getAll().onsuccess = (e) => { o.v = e.target.result || []; };
        return o;
      }).then((o) => o.v);
    },
    get(name, key) {
      return run(name, 'readonly', (s) => {
        const o = { v: undefined };
        s.get(key).onsuccess = (e) => { o.v = e.target.result; };
        return o;
      }).then((o) => o.v);
    },
    put(name, val) {
      return run(name, 'readwrite', (s) => { s.put(val); });
    },
    bulkPut(name, arr) {
      return run(name, 'readwrite', (s) => { arr.forEach((v) => s.put(v)); });
    },
    del(name, key) {
      return run(name, 'readwrite', (s) => { s.delete(key); });
    },
    clear(name) {
      return run(name, 'readwrite', (s) => { s.clear(); });
    },
    kvGet(key) {
      return run('kv', 'readonly', (s) => {
        const o = { v: undefined };
        s.get(key).onsuccess = (e) => { o.v = e.target.result; };
        return o;
      }).then((o) => o.v);
    },
    kvSet(key, val) {
      return run('kv', 'readwrite', (s) => { s.put(val, key); });
    },
    async wipe() {
      await run(['records', 'fund', 'kv'], 'readwrite', (a, b, c) => {
        a.clear(); b.clear(); c.clear();
      });
    }
  };
})();
