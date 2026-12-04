// Security: private keys live in the key vault (keyvault.js) as
// non-extractable CryptoKeys in IndexedDB, and old installs are migrated
// without ever losing the keys. Uses a fixture of the OLD localStorage format
// (tests/fixtures/old-storage.json, test-only keys) and a small in-memory
// IndexedDB that copies values by structured clone like a real one.
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/old-storage.json", import.meta.url), "utf8"));

// ---------- a tiny browser ----------

const mem = new Map();
globalThis.window = globalThis;
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
Object.defineProperty(globalThis.localStorage, "length", { get: () => mem.size });
// store.js lists keys with Object.keys(localStorage); not needed here.

// In-memory IndexedDB: one object store per database, values cloned with
// structuredClone (which keeps CryptoKeys non-extractable, as in browsers).
const idb = {
  data: new Map(),    // "db/store" -> Map
  broken: false,      // open() fails, like a private window without IndexedDB
  tamper: null,       // (key, value) => value: corrupts what get() returns
  open(name) {
    const req = {};
    setTimeout(() => {
      if (idb.broken) { req.error = new Error("no IndexedDB"); return req.onerror && req.onerror(); }
      const db = {
        createObjectStore: (s) => { idb.data.set(name + "/" + s, idb.data.get(name + "/" + s) || new Map()); },
        transaction(s) {
          const t = {};
          const map = () => { if (!idb.data.has(name + "/" + s)) idb.data.set(name + "/" + s, new Map()); return idb.data.get(name + "/" + s); };
          const op = (fn) => { const r = {}; try { r.result = fn(); } catch (e) { setTimeout(() => t.onerror && t.onerror()); } return r; };
          t.objectStore = () => ({
            put: (v, k) => op(() => { map().set(k, structuredClone(v)); return k; }),
            get: (k) => op(() => { const v = map().has(k) ? structuredClone(map().get(k)) : undefined; return idb.tamper ? idb.tamper(k, v) : v; }),
            delete: (k) => op(() => { map().delete(k); }),
            clear: () => op(() => { map().clear(); }),
          });
          setTimeout(() => t.oncomplete && t.oncomplete(), 0);
          return t;
        },
      };
      req.result = db;
      if (!idb.data.has(name + "/keys")) req.onupgradeneeded && req.onupgradeneeded();
      req.onsuccess && req.onsuccess();
    }, 0);
    return req;
  },
};
globalThis.indexedDB = idb;

const { store } = await import("../store.js");
const Vault = await import("../keyvault.js");
const E2E = await import("../crypto.js");
const subtle = globalThis.crypto.subtle;

// Each test gets its own module instance for failure cases, so cached state
// (open database, loaded keys) can't leak between them.
let fresh = 0;
const freshVault = () => import("../keyvault.js?case=" + ++fresh);

function seed(profile) {
  mem.clear();
  idb.data.clear();
  idb.broken = false;
  idb.tamper = null;
  for (const [k, v] of Object.entries(profile)) mem.set(k, v);
}
const oldIdentity = (which = "webcrypto") => JSON.parse(FIXTURE[which]["fm.identity"]);
const verifySig = async (pub, sigB64, text) => {
  const key = await subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: pub.x, y: pub.y }, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  return subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, Buffer.from(sigB64, "base64"), new TextEncoder().encode(text));
};

// ---------- migration ----------

test("an old-format profile is migrated: keys move to IndexedDB, localStorage keeps only the public half", async () => {
  seed(FIXTURE.webcrypto);
  const old = oldIdentity();
  // A message sent to this user BEFORE the upgrade...
  const peer = await E2E.createIdentity("peer");
  const before = await E2E.encrypt(peer, old.ecdhPub, { text: "sent before the upgrade" });

  const pub = await Vault.migrate(store);
  assert.ok(pub, "migration should succeed");
  assert.equal(pub.vault, 1);

  const raw = mem.get("fm.identity");
  assert.doesNotMatch(raw, /"d"\s*:/, "no private key material left in localStorage");
  assert.doesNotMatch(raw, new RegExp(old.sigPriv.d.replace(/[-]/g, "\\-")));
  assert.doesNotMatch(raw, new RegExp(old.ecdhPriv.d.replace(/[-]/g, "\\-")));
  const stored = JSON.parse(raw);
  assert.deepEqual(Object.keys(stored).sort(), ["ecdhPub", "sigPub", "username", "vault"]);
  assert.equal(stored.username, "olduser");
  assert.equal(stored.sigPub.x, old.sigPub.x);
  // The rest of the profile is untouched.
  assert.equal(mem.get("fm.backedUp"), "true");
  assert.equal(mem.get("fm.chats"), "{}");

  // In IndexedDB: CryptoKeys that can't be exported.
  const rec = idb.data.get("freemessenger-keys/keys").get("identity");
  assert.equal(rec.kind, "webcrypto");
  for (const k of [rec.sig, rec.ecdh]) {
    assert.equal(k.extractable, false);
    assert.equal(k.type, "private");
    await assert.rejects(subtle.exportKey("jwk", k));
    await assert.rejects(subtle.exportKey("pkcs8", k));
  }
  // Already backed up, so no exportable copy is kept.
  assert.equal(idb.data.get("freemessenger-keys/keys").has("backup"), false);
  assert.equal(await Vault.backupState(stored), "none");

  // The public-only identity still signs in and reads old and new messages.
  const sig = await E2E.signChallenge(stored, "challenge-123");
  assert.equal(await verifySig(old.sigPub, sig, "challenge-123"), true);
  assert.deepEqual(await E2E.decrypt(stored, peer.ecdhPub, before), { text: "sent before the upgrade" });
  const reply = await E2E.encrypt(stored, peer.ecdhPub, { text: "after" });
  assert.deepEqual(await E2E.decrypt(peer, stored.ecdhPub, reply), { text: "after" });

  // A second load finds nothing to migrate and still works.
  assert.equal(await Vault.migrate(store), null);
  assert.equal(await verifySig(old.sigPub, await E2E.signChallenge(store.get("identity"), "again"), "again"), true);
});

test("a never-backed-up profile keeps one wrapped copy for the first backup, then drops it", async () => {
  const profile = Object.assign({}, FIXTURE.webcrypto);
  delete profile["fm.backedUp"];
  seed(profile);
  const old = oldIdentity();
  const V = await freshVault();
  const pub = await V.migrate(store);
  assert.ok(pub);
  assert.doesNotMatch(mem.get("fm.identity"), /"d"\s*:/);
  const b = idb.data.get("freemessenger-keys/keys").get("backup");
  assert.ok(b.wrapped.key.extractable === false, "the wrapping key can't be exported");
  assert.doesNotMatch(JSON.stringify(Array.from(b.wrapped.ct)), new RegExp(old.sigPriv.d), "the copy is encrypted");
  assert.equal(await V.backupState(pub), "copy");
  const file = await V.exportable(pub);
  assert.equal(file.sigPriv.d, old.sigPriv.d);
  assert.equal(file.ecdhPriv.d, old.ecdhPriv.d);
  assert.equal(file.username, "olduser");
  // The backup file is accepted by the old import check.
  assert.ok(file.sigPriv && file.ecdhPriv && file.sigPub && file.ecdhPub);
  assert.equal(await V.dropBackupCopy(), true);
  assert.equal(await V.backupState(pub), "none");
  assert.equal(await V.exportable(pub), null);
});

test("an old profile from the fallback library (no key_ops) migrates too", async () => {
  seed(FIXTURE.noble);
  const old = oldIdentity("noble");
  const V = await freshVault();
  const pub = await V.migrate(store);
  assert.ok(pub);
  const keys = await V.keysFor(store.get("identity"));
  assert.equal(keys.kind, "webcrypto");
  const sig = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.sig, new TextEncoder().encode("x")));
  assert.equal(await verifySig(old.sigPub, Buffer.from(sig).toString("base64"), "x"), true);
});

// ---------- nobody gets locked out ----------

test("without IndexedDB nothing changes: the old keys stay and keep working", async () => {
  seed(FIXTURE.webcrypto);
  idb.broken = true;
  const V = await freshVault();
  const before = mem.get("fm.identity");
  assert.equal(await V.migrate(store), null);
  assert.equal(mem.get("fm.identity"), before);
  const id = store.get("identity");
  assert.equal(await verifySig(id.sigPub, await E2E.signChallenge(id, "still"), "still"), true);
});

test("if the stored keys don't read back as the same keys, localStorage is left alone", async () => {
  seed(FIXTURE.webcrypto);
  const other = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  idb.tamper = (k, v) => (k === "identity" && v ? Object.assign(v, { sig: other.privateKey }) : v);
  const V = await freshVault();
  const before = mem.get("fm.identity");
  assert.equal(await V.migrate(store), null);
  assert.equal(mem.get("fm.identity"), before);
});

test("a read-back key that is exportable is not accepted", async () => {
  seed(FIXTURE.webcrypto);
  const old = oldIdentity();
  const leaky = await subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: old.sigPriv.x, y: old.sigPriv.y, d: old.sigPriv.d }, { name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  idb.tamper = (k, v) => (k === "identity" && v ? Object.assign(v, { sig: leaky }) : v);
  const V = await freshVault();
  const before = mem.get("fm.identity");
  assert.equal(await V.migrate(store), null);
  assert.equal(mem.get("fm.identity"), before);
});

test("if another tab switched accounts during the migration, its identity is kept", async () => {
  seed(FIXTURE.webcrypto);
  const V = await freshVault();
  const someoneElse = await E2E.createIdentity("newuser");
  const job = V.migrate(store);
  store.set("identity", someoneElse); // the other tab, mid-migration
  assert.equal(await job, null);
  assert.equal(store.get("identity").username, "newuser");
  assert.ok(store.get("identity").sigPriv.d);
});

test("a tab that loaded before the migration can't write the private keys back", () => {
  seed(FIXTURE.webcrypto);
  const old = oldIdentity();
  const migrated = Vault.publicPart(old);
  assert.deepEqual(Vault.forStorage(old, migrated), migrated);
  assert.deepEqual(Vault.forStorage(old, null), old); // not migrated: unchanged
  const other = Vault.publicPart(Object.assign({}, old, { sigPub: { x: "a", y: "b" } }));
  assert.deepEqual(Vault.forStorage(old, other), old);
  assert.doesNotMatch(JSON.stringify(Vault.forStorage(migrated, null)), /"d"/);
});

test("a vault identity whose keys are gone says so instead of failing silently", async () => {
  seed(FIXTURE.webcrypto);
  const V = await freshVault();
  const pub = V.publicPart(oldIdentity());
  await assert.rejects(V.keysFor(pub), (e) => e.keysMissing === true && /backup file/.test(e.message));
});

test("new accounts go straight into the vault and keep a copy for the first backup", async () => {
  seed({});
  const V = await freshVault();
  const id = await E2E.createIdentity("fresh");
  const pub = await V.protect(id, { backupCopy: true });
  assert.ok(pub && pub.vault);
  assert.equal(pub.sigPriv, undefined);
  assert.equal((await V.keysFor(pub)).sig.extractable, false);
  assert.equal(await V.backupState(pub), "copy");
  await V.clear();
  assert.equal(idb.data.get("freemessenger-keys/keys").size, 0, "signing out forgets the keys");
});

test("two in-page identities encrypt and decrypt to each other from the vault", async () => {
  seed({});
  const V = await freshVault();
  const a = await E2E.createIdentity("alice");
  const b = await E2E.createIdentity("bob");
  const pa = await Vault.protect(a);
  assert.ok(pa);
  const body = await E2E.encrypt(pa, b.ecdhPub, { text: "hi bob" });
  assert.deepEqual(await E2E.decrypt(b, pa.ecdhPub, body), { text: "hi bob" });
  const back = await E2E.encrypt(b, pa.ecdhPub, { text: "hi alice" });
  assert.deepEqual(await E2E.decrypt(pa, b.ecdhPub, back), { text: "hi alice" });
  assert.equal(await E2E.safetyCode(pa.ecdhPub, b.ecdhPub), await E2E.safetyCode(b.ecdhPub, a.ecdhPub));
  void V;
});

// ---------- the app uses it ----------

const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");

test("the app never writes an identity to localStorage except through the vault filter", () => {
  assert.doesNotMatch(app, /store\.set\("identity", me\)/);
  assert.match(app, /const saveIdentity = \(\) => store\.set\("identity", Vault\.forStorage\(me, store\.get\("identity", null\)\)\)/);
  assert.match(app, /Vault\.migrate\(store\)/);
  // signing out also forgets the vault
  const out = app.slice(app.indexOf('$("logout-btn").onclick'), app.indexOf("location.reload()", app.indexOf('$("logout-btn").onclick')));
  assert.match(out, /Vault\.clear\(\)/);
});

test("the backup file is only written after asking", () => {
  const i = app.indexOf("async function downloadBackup(");
  const fn = app.slice(i, app.indexOf("\n}\n", i));
  assert.ok(fn.indexOf("confirm(") !== -1 && fn.indexOf("confirm(") < fn.indexOf("Vault.exportable("));
  assert.ok(fn.indexOf("Vault.exportable(") < fn.indexOf("download("));
});
