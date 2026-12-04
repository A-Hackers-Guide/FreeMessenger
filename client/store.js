// Everything stays in this browser: small things (keys, chat lists, messages)
// in localStorage, photos and files in IndexedDB. Both can be missing or
// refuse to save (private windows, full disks), so every call is guarded and
// files fall back to memory for the session.

export const store = {
  get(k, fallback) {
    try { const v = localStorage.getItem("fm." + k); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
  },
  set(k, v) {
    try { localStorage.setItem("fm." + k, JSON.stringify(v)); return true; } catch { return false; }
  },
  remove(k) { try { localStorage.removeItem("fm." + k); } catch {} },
  keys(prefix) {
    try { return Object.keys(localStorage).filter((k) => k.startsWith("fm." + prefix)).map((k) => k.slice(3)); } catch { return []; }
  },
  clearAll() {
    try { Object.keys(localStorage).filter((k) => k.startsWith("fm.")).forEach((k) => localStorage.removeItem(k)); } catch {}
  },
};

// ---------- files (IndexedDB) ----------

// Files also stay in memory: as a fallback when IndexedDB can't save them
// ("pinned" until it does), and as a small cache of recent reads. The cache
// used to keep every file ever opened for the whole session.
const memory = new Map();
const pinned = new Set();
const CACHE_MAX = 24;
function remember(id, value) {
  memory.delete(id);
  memory.set(id, value);
  for (const k of memory.keys()) {
    if (memory.size <= CACHE_MAX + pinned.size) break;
    if (!pinned.has(k)) memory.delete(k);
  }
}
let dbPromise = null;

function db() {
  dbPromise ||= new Promise((resolve) => {
    try {
      const req = indexedDB.open("freemessenger", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("files");
      req.onsuccess = () => resolve(req.result);
      req.onerror = req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function tx(mode, run) {
  return db().then((d) => new Promise((resolve) => {
    if (!d) return resolve(undefined);
    try {
      const t = d.transaction("files", mode);
      const req = run(t.objectStore("files"));
      t.oncomplete = () => resolve(req && req.result);
      t.onerror = t.onabort = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  }));
}

export const files = {
  async put(id, blob) {
    pinned.add(id);
    remember(id, blob);
    const saved = await tx("readwrite", (s) => s.put(blob, id));
    if (saved !== undefined) pinned.delete(id); // safely in IndexedDB now
  },
  async get(id) {
    if (memory.has(id)) { const v = memory.get(id); remember(id, v); return v; }
    const blob = await tx("readonly", (s) => s.get(id));
    if (blob) remember(id, blob);
    return blob || null;
  },
  async remove(id) {
    memory.delete(id);
    pinned.delete(id);
    await tx("readwrite", (s) => s.delete(id));
  },
  async clearAll() {
    memory.clear();
    pinned.clear();
    await tx("readwrite", (s) => s.clear());
  },
};
