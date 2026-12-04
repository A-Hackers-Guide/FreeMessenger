// Where your private keys live.
//
// Until now both private keys sat in localStorage as plain JSON, so any script
// running on this origin (and every app on the same site shares the origin)
// could read and copy them. Now, wherever the browser has WebCrypto, they are
// imported as NON-EXTRACTABLE CryptoKey objects and kept in IndexedDB.
// IndexedDB stores CryptoKeys by structured clone, which keeps them
// non-extractable: scripts on this page can still ask the browser to sign or
// decrypt with them, but no script can ever read the key bytes again.
// localStorage keeps only the public half: { username, sigPub, ecdhPub, vault: 1 }.
//
// Three kinds of stored record ("kind"):
//   "webcrypto" — the normal case: two non-extractable CryptoKeys.
//   "wrapped"   — the browser has WebCrypto AES-GCM but not the P-256 curves,
//                 so the @noble fallback must have the raw key bytes. They are
//                 encrypted with a non-extractable AES-GCM key that lives next
//                 to them in IndexedDB and decrypted into memory on load. This
//                 keeps them out of localStorage and out of simple storage
//                 dumps, but a script on the page could still decrypt them.
//   (none)      — no WebCrypto at all (plain-http pages) or no IndexedDB
//                 (some private windows): nothing can be protected, so the
//                 keys stay in localStorage exactly as before.
//
// Backups. A backup file has to contain the private keys, which a
// non-extractable key can't give. So a separate, AES-GCM-wrapped copy of the
// keys (record "backup") is kept ONLY while you haven't saved a backup file
// yet. Downloading a backup asks first, and once you confirm the file saved,
// that copy is deleted. After that no script — including this app — can
// export the keys, and your existing backup file stays the way to move to a
// new browser. (Trade-off: until that first backup, a script on the page
// could decrypt the copy. Keeping no copy at all would leave people who never
// saved a backup with no way to make one.)
//
// Migration from the old format happens once per browser: import, store,
// read back, prove the stored keys sign/agree exactly like the old ones, and
// only then remove the private keys from localStorage. Any failure leaves the
// old localStorage copy in place, so nobody is locked out.

// Old browsers (this is built for 2017 ones) have no globalThis.
const G = typeof window !== "undefined" ? window : globalThis;
const DB_NAME = "freemessenger-keys";
const STORE = "keys";
const SIG = { name: "ECDSA", namedCurve: "P-256" };
const ECDH = { name: "ECDH", namedCurve: "P-256" };

const subtle = () => {
  try {
    if (G.isSecureContext === false) return null;
    return (G.crypto && G.crypto.subtle) || null;
  } catch {
    return null;
  }
};
const random = (n) => G.crypto.getRandomValues(new Uint8Array(n));
const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);
const same = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y;
const pubOnly = (jwk) => ({ kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y });
const privOnly = (jwk) => ({ kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d });

export const hasRawKeys = (id) => !!(id && id.sigPriv && id.ecdhPriv && id.sigPriv.d && id.ecdhPriv.d);
export const inVault = (id) => !!(id && id.vault && !hasRawKeys(id));

// The part of an identity that is safe to keep in localStorage.
export const publicPart = (id) => ({ username: id.username, sigPub: pubOnly(id.sigPub), ecdhPub: pubOnly(id.ecdhPub), vault: 1 });

// What app.js writes to localStorage for an identity: never private keys once
// they are in the vault — even from a tab that loaded before another tab
// migrated them (current = what localStorage holds right now).
export const forStorage = (id, current) => {
  if (inVault(id)) return publicPart(id);
  if (hasRawKeys(id) && inVault(current) && same(current.sigPub, id.sigPub) && same(current.ecdhPub, id.ecdhPub)) return publicPart(id);
  return id;
};

// ---------- IndexedDB ----------

let dbPromise = null;
function db() {
  dbPromise ||= new Promise((resolve) => {
    try {
      const req = G.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  }).then((d) => { if (!d) dbPromise = null; return d; });
  return dbPromise;
}

// Resolves with the request's result once the transaction has COMMITTED;
// rejects on any failure.
function run(mode, fn) {
  return db().then((d) => new Promise((resolve, reject) => {
    if (!d) return reject(new Error("IndexedDB unavailable"));
    try {
      const t = d.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = t.onabort = () => reject(t.error || new Error("IndexedDB failed"));
    } catch (e) {
      reject(e);
    }
  }));
}
const put = (k, v) => run("readwrite", (s) => s.put(v, k));
const get = (k) => run("readonly", (s) => s.get(k));
const del = (k) => run("readwrite", (s) => s.delete(k));

// ---------- checks ----------

async function canUseCurves(s) {
  try {
    const k = await s.generateKey(SIG, false, ["sign", "verify"]);
    await s.sign({ name: "ECDSA", hash: "SHA-256" }, k.privateKey, random(8));
    const e = await s.generateKey(ECDH, false, ["deriveKey"]);
    await s.deriveKey({ name: "ECDH", public: e.publicKey }, e.privateKey, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
    return true;
  } catch {
    return false;
  }
}
async function canUseAes(s) {
  try {
    const k = await s.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const iv = random(12);
    const ct = await s.encrypt({ name: "AES-GCM", iv }, k, enc("t"));
    return dec(await s.decrypt({ name: "AES-GCM", iv }, k, ct)) === "t";
  } catch {
    return false;
  }
}

// Proves that stored, read-back keys are the identity's keys:
//   sig  — signs a fresh random value that verifies with the PUBLIC sigPub;
//   ecdh — agrees on the same AES key with a fresh throwaway key pair as the
//          PUBLIC ecdhPub does (so it really is the matching private key).
async function provesKeys(s, rec, sigPub, ecdhPub) {
  if (!rec || rec.kind !== "webcrypto" || !rec.sig || !rec.ecdh) return false;
  if (rec.sig.extractable !== false || rec.ecdh.extractable !== false) return false;
  if (rec.sig.type !== "private" || rec.ecdh.type !== "private") return false;
  const msg = random(32);
  const signature = await s.sign({ name: "ECDSA", hash: "SHA-256" }, rec.sig, msg);
  const verifyKey = await s.importKey("jwk", pubOnly(sigPub), SIG, false, ["verify"]);
  if (!(await s.verify({ name: "ECDSA", hash: "SHA-256" }, verifyKey, signature, msg))) return false;
  const eph = await s.generateKey(ECDH, false, ["deriveKey"]);
  const theirs = await s.importKey("jwk", pubOnly(ecdhPub), ECDH, false, []);
  const aes = { name: "AES-GCM", length: 256 };
  const k1 = await s.deriveKey({ name: "ECDH", public: eph.publicKey }, rec.ecdh, aes, false, ["encrypt"]);
  const k2 = await s.deriveKey({ name: "ECDH", public: theirs }, eph.privateKey, aes, false, ["decrypt"]);
  const iv = random(12);
  const probe = random(16);
  const back = new Uint8Array(await s.decrypt({ name: "AES-GCM", iv }, k2, await s.encrypt({ name: "AES-GCM", iv }, k1, probe)));
  return back.length === probe.length && back.every((b, i) => b === probe[i]);
}

async function wrap(s, value) {
  const key = await s.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const iv = random(12);
  const ct = new Uint8Array(await s.encrypt({ name: "AES-GCM", iv }, key, enc(JSON.stringify(value))));
  return { key, iv, ct };
}
async function unwrap(s, w) {
  return JSON.parse(dec(await s.decrypt({ name: "AES-GCM", iv: w.iv }, w.key, w.ct)));
}

// ---------- in memory ----------

let loaded = null; // { pubX, keys } for the identity in use

const remember = (id, keys) => { loaded = { pubX: id.ecdhPub.x + id.sigPub.x, keys }; return keys; };

// The private keys for an identity, in whatever form the crypto code needs:
//   { kind: "webcrypto", sig: CryptoKey, ecdh: CryptoKey }
//   { kind: "raw", sigPriv: jwk, ecdhPriv: jwk }
export async function keysFor(id) {
  if (!id) throw new Error("not signed in");
  if (hasRawKeys(id)) return { kind: "raw", sigPriv: id.sigPriv, ecdhPriv: id.ecdhPriv };
  if (loaded && loaded.pubX === id.ecdhPub.x + id.sigPub.x) return loaded.keys;
  let rec = null;
  try { rec = await get("identity"); } catch {}
  if (!rec || !same(rec.sigPub, id.sigPub) || !same(rec.ecdhPub, id.ecdhPub)) {
    const e = new Error("This browser no longer has your keys. Restore your backup file, or ask the admin for a login code.");
    e.keysMissing = true;
    throw e;
  }
  if (rec.kind === "webcrypto") return remember(id, { kind: "webcrypto", sig: rec.sig, ecdh: rec.ecdh });
  const raw = await unwrap(subtle(), rec.wrapped);
  return remember(id, { kind: "raw", sigPriv: raw.sigPriv, ecdhPriv: raw.ecdhPriv });
}

// Moves an identity's private keys into the vault. Returns the public-only
// identity to use from now on, or null if this browser can't (then keep using
// the identity as it is). Never throws.
//   backupCopy: keep a wrapped copy for one later backup download.
export async function protect(id, { backupCopy = false } = {}) {
  try {
    if (!hasRawKeys(id)) return null;
    const s = subtle();
    if (!s || !G.indexedDB) return null;
    const curves = await canUseCurves(s);
    if (!curves && !(await canUseAes(s))) return null;
    const sigPub = pubOnly(id.sigPub), ecdhPub = pubOnly(id.ecdhPub);
    if (sigPub.x !== id.sigPriv.x || ecdhPub.x !== id.ecdhPriv.x) return null; // inconsistent identity: leave it alone
    let rec;
    if (curves) {
      const sig = await s.importKey("jwk", privOnly(id.sigPriv), SIG, false, ["sign"]);
      const ecdh = await s.importKey("jwk", privOnly(id.ecdhPriv), ECDH, false, ["deriveKey"]);
      rec = { v: 1, kind: "webcrypto", sigPub, ecdhPub, sig, ecdh };
    } else {
      rec = { v: 1, kind: "wrapped", sigPub, ecdhPub, wrapped: await wrap(s, { sigPriv: privOnly(id.sigPriv), ecdhPriv: privOnly(id.ecdhPriv) }) };
    }
    await put("identity", rec);
    loaded = null;
    const back = await get("identity"); // what a later page load will see
    if (curves) {
      if (!(await provesKeys(s, back, sigPub, ecdhPub))) throw new Error("stored keys didn't verify");
    } else {
      const raw = back && back.kind === "wrapped" ? await unwrap(s, back.wrapped) : null;
      if (!raw || raw.sigPriv.d !== id.sigPriv.d || raw.ecdhPriv.d !== id.ecdhPriv.d) throw new Error("stored keys didn't verify");
    }
    if (backupCopy) {
      const copy = { username: id.username, sigPub, ecdhPub, sigPriv: privOnly(id.sigPriv), ecdhPriv: privOnly(id.ecdhPriv) };
      await put("backup", { v: 1, ecdhPub, wrapped: await wrap(s, copy) });
      const b = await get("backup");
      const check = b && (await unwrap(s, b.wrapped));
      if (!check || check.sigPriv.d !== copy.sigPriv.d || check.ecdhPriv.d !== copy.ecdhPriv.d) throw new Error("backup copy didn't verify");
    } else {
      await del("backup").catch(() => {});
    }
    const pub = publicPart(id);
    remember(pub, back.kind === "webcrypto" ? { kind: "webcrypto", sig: back.sig, ecdh: back.ecdh } : { kind: "raw", sigPriv: privOnly(id.sigPriv), ecdhPriv: privOnly(id.ecdhPriv) });
    return pub;
  } catch (e) {
    try { console.warn("Keys stay in localStorage for now:", e && e.message); } catch {}
    return null;
  }
}

// One-time upgrade of an old-format identity in localStorage (private JWKs).
// Returns the public-only identity when the keys moved, otherwise null and
// localStorage is untouched.
export async function migrate(store) {
  const old = store.get("identity", null);
  if (!hasRawKeys(old)) return null;
  const pub = await protect(old, { backupCopy: !store.get("backedUp", false) });
  if (!pub) return null;
  // Another tab may have changed the identity meanwhile; only replace it if
  // it's still the very same keys.
  const now = store.get("identity", null);
  if (!now || !same(now.sigPub, old.sigPub) || !same(now.ecdhPub, old.ecdhPub)) return null;
  pub.username = now.username;
  if (!store.set("identity", pub)) return null;
  const check = store.get("identity", null);
  if (!check || hasRawKeys(check) || !check.vault) return null;
  return pub;
}

// ---------- backups ----------

// "raw": the identity itself holds the keys (old storage / no WebCrypto);
// "copy": a wrapped copy is waiting for the first backup;
// "none": the keys can't leave this browser any more.
export async function backupState(id) {
  if (hasRawKeys(id)) return "raw";
  try {
    const b = await get("backup");
    if (b && same(b.ecdhPub, id.ecdhPub) && subtle()) return "copy";
  } catch {}
  return "none";
}

// The identity with private keys, for writing a backup file. Only call this
// after the person has said yes.
export async function exportable(id) {
  if (hasRawKeys(id)) return { username: id.username, sigPub: id.sigPub, ecdhPub: id.ecdhPub, sigPriv: id.sigPriv, ecdhPriv: id.ecdhPriv };
  const b = await get("backup");
  if (!b || !same(b.ecdhPub, id.ecdhPub)) return null;
  const copy = await unwrap(subtle(), b.wrapped);
  if (!same(copy.ecdhPub, id.ecdhPub) || !same(copy.sigPub, id.sigPub)) return null;
  copy.username = id.username;
  return copy;
}

export async function dropBackupCopy() {
  try { await del("backup"); return true; } catch { return false; }
}

// Sign out: forget the keys in this browser.
export async function clear() {
  loaded = null;
  try { await run("readwrite", (s) => s.clear()); } catch {}
}
