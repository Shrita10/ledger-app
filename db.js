let conn;
function open() {
  return conn ??= new Promise((ok, no) => {
    const r = indexedDB.open('ledger-2027', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('records', { keyPath: 'id' }); r.result.createObjectStore('meta'); r.result.createObjectStore('photos'); };
    r.onsuccess = () => { r.result.onclose = () => { conn = null; }; ok(r.result); };
    r.onerror = () => { conn = null; no(r.error); };
  });
}
const get = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const done = t => new Promise((ok, no) => { t.oncomplete = () => ok(); t.onerror = t.onabort = () => no(t.error); });
const read = async (store, f) => get(f((await open()).transaction(store).objectStore(store)));
const safe = { durability: 'strict' };

export const load = () => read('records', s => s.getAll());
export const getMeta = key => read('meta', s => s.get(key));
export const getPhoto = id => read('photos', s => s.get(id));
export async function photos() { const [keys, vals] = [await read('photos', s => s.getAllKeys()), await read('photos', s => s.getAll())]; return Object.fromEntries(keys.map((k, i) => [k, vals[i]])); }
// All of the change is stored, or none of it.
export async function save(records) {
  const t = (await open()).transaction('records', 'readwrite', safe);
  for (const r of records) t.objectStore('records').put(r);
  return done(t);
}
export async function setMeta(values) {
  const t = (await open()).transaction('meta', 'readwrite');
  for (const [k, v] of Object.entries(values)) v === null ? t.objectStore('meta').delete(k) : t.objectStore('meta').put(v, k);
  return done(t);
}
export async function setPhotos(map) {
  const t = (await open()).transaction('photos', 'readwrite', safe);
  for (const [k, v] of Object.entries(map)) v === null ? t.objectStore('photos').delete(k) : t.objectStore('photos').put(v, k);
  return done(t);
}
// Compares and writes in one transaction, so an edit made at the same moment is never overwritten by an older one.
export async function merge(records) {
  const t = (await open()).transaction('records', 'readwrite', safe), s = t.objectStore('records'); let changed = 0;
  for (const r of records) s.get(r.id).onsuccess = ev => { if (!(ev.target.result?.updatedAt >= r.updatedAt)) { changed++; s.put(r); } };
  await done(t); return changed;
}
