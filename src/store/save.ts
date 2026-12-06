/**
 * The world, remembered on this device (IndexedDB). Every call is guarded:
 * storage may be unavailable (private modes, embedded viewers), and then the
 * survey simply isn't remembered.
 */
const DB = 'genius-loci';
const STORE = 'worlds';
const KEY = 'current';

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    } catch (e) {
      rej(e);
    }
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((res, rej) => {
    const t = db.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => {
      db.close();
      res(r.result);
    };
    t.onerror = () => {
      db.close();
      rej(t.error);
    };
    t.onabort = () => {
      db.close();
      rej(t.error);
    };
  });
}

export async function saveState(state: unknown): Promise<boolean> {
  try {
    await tx('readwrite', (s) => s.put(state, KEY));
    return true;
  } catch (e) {
    console.warn('save failed', e);
    return false;
  }
}

export async function loadState<T>(): Promise<T | null> {
  try {
    const v = await tx<T | undefined>('readonly', (s) => s.get(KEY));
    return v ?? null;
  } catch {
    return null;
  }
}

export async function hasState(): Promise<boolean> {
  try {
    const n = await tx<number>('readonly', (s) => s.count(KEY));
    return n > 0;
  } catch {
    return false;
  }
}

export async function clearState(): Promise<void> {
  try {
    await tx('readwrite', (s) => s.delete(KEY));
  } catch {
    /* nothing to forget */
  }
}
