/* Conversations, espaces et fichiers : IndexedDB, dans ce navigateur.
   Bien plus de place que localStorage (limité à ~5 Mo), qui saturait avec
   les images. Repli en mémoire si le navigateur bloque IndexedDB. */
import { GUEST } from './api.js';

const NAME = GUEST ? 'cartel-invite' : 'cartel-proprietaire';
const STORES = ['conversations', 'espaces', 'fichiers'];
const memory = Object.fromEntries(STORES.map((s) => [s, new Map()]));
let db = null;
export let persistent = false;

const wrap = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export async function openDb() {
  try {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => {
      for (const store of STORES) request.result.createObjectStore(store, { keyPath: 'id' });
    };
    db = await wrap(request);
    db.onversionchange = () => db.close();
    persistent = true;
    // Demande au navigateur de ne pas effacer ces données sous pression.
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch { db = null; }
}
const store = (name, mode) => db.transaction(name, mode).objectStore(name);

export const all = (name) => (db ? wrap(store(name, 'readonly').getAll()) : Promise.resolve([...memory[name].values()]));
export const get = (name, id) => (db ? wrap(store(name, 'readonly').get(id)) : Promise.resolve(memory[name].get(id)));
export async function put(name, value) {
  if (!db) { memory[name].set(value.id, value); return; }
  await wrap(store(name, 'readwrite').put(value));
}
export async function remove(name, id) {
  if (!db) { memory[name].delete(id); return; }
  await wrap(store(name, 'readwrite').delete(id));
}
export async function clear(name) {
  if (!db) { memory[name].clear(); return; }
  await wrap(store(name, 'readwrite').clear());
}
