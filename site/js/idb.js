/* تخزين محلي في المتصفح (IndexedDB): يبقى العمل ممكناً بدون إنترنت. */
let memory = false;
/** The demonstration (?demo): nothing of it stays on the device. */
export function inMemory() { memory = true; }

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export function openDb(name, stores) {
  if (memory) return Promise.resolve({ close() {}, stores: Object.fromEntries(Object.entries(stores).map(([store, keyPath]) => [store, { keyPath, rows: new Map() }])) });
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => {
      for (const [store, keyPath] of Object.entries(stores)) {
        if (!r.result.objectStoreNames.contains(store)) r.result.createObjectStore(store, { keyPath });
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('blocked'));
  });
}

export async function getAll(db, store) {
  if (memory) return [...db.stores[store].rows.values()];
  return req(db.transaction(store).objectStore(store).getAll());
}

export async function get(db, store, key) {
  if (memory) return db.stores[store].rows.get(key);
  return req(db.transaction(store).objectStore(store).get(key));
}

export function putMany(db, store, values) {
  if (memory) for (const v of values) db.stores[store].rows.set(v[db.stores[store].keyPath], v);
  if (!values.length || memory) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const os = tx.objectStore(store);
    for (const v of values) os.put(v);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export function delMany(db, store, keys) {
  if (memory) for (const k of keys) db.stores[store].rows.delete(k);
  if (!keys.length || memory) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    for (const k of keys) tx.objectStore(store).delete(k);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function deleteDb(name) {
  if (memory) return Promise.resolve();
  return new Promise((resolve) => {
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = r.onerror = r.onblocked = () => resolve();
  });
}
