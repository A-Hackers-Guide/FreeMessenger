// The admin panel's way to the home PC (admin-link.js): the order it tries
// things in, retries after a reconnect with a fresh nonce, sealed requests
// through a backup relay, and the clear failures. Mock relays only, no network.
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as S from "../../relay/src/shared.js";
import * as FC from "../fwd-crypto.js";
import { createAdminLink } from "../admin-link.js";

const b64 = (buf) => Buffer.from(new Uint8Array(buf)).toString("base64");
async function signer() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return {
    pub: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y },
    privateJwk: await crypto.subtle.exportKey("jwk", pair.privateKey),
    sign: async (text) => b64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(text))),
  };
}

// A stand-in home PC: the same sealed protocol as fwdOp in server.js and the
// same admin unlock rules (a device signs its session's nonce).
// once: a home PC that knows request ids (says "reqIds", does a change once
// per id and answers a repeat with the stored answer), like server.js now.
async function makePrimary({ syncKey, once = false } = {}) {
  const account = await signer();
  const device = await signer();
  const flag = once ? { reqIds: 1 } : {};
  const p = {
    account, device, syncKey,
    hellos: new Map(), sessions: new Map(), log: [], msgs: [], applied: [], done: new Map(), forgetSessions() { this.sessions.clear(); },
    async admin(sess, msg) {
      p.log.push(msg.action);
      p.msgs.push(msg);
      if (msg.action === "device-unlock") {
        if (msg.deviceId !== "dev1" || !(await S.verify(device.pub, msg.sig, "fm-admin-device:" + sess.nonce))) return { error: "This browser isn't approved.", needApproval: true, ...flag };
        sess.unlocked = true;
        return { ok: true, super: true, ...flag };
      }
      if (msg.action === "request-status") return { status: "pending", left: 1000 };
      if (!sess.unlocked) return { error: "This browser needs approval.", needApproval: true, ...flag };
      if (msg.action === "whoami") return { super: true, user: "boss", ...flag };
      if (msg.action === "wait-events") return { error: "unknown admin action" };
      if (once && msg.reqId && p.done.has(msg.reqId)) return { ...p.done.get(msg.reqId), repeated: true };
      p.applied.push(msg.action);
      const r = { ok: true, did: msg.action, big: msg.big ? "x".repeat(msg.big) : undefined, code: msg.action === "invite" ? S.randomHex(4) : undefined };
      if (once && msg.reqId) p.done.set(msg.reqId, r);
      return r;
    },
    async fwd(body) {
      if (body.op === "hello") {
        const keys = await S.fwdKeyPair();
        const challenge = S.randomHex(16);
        p.hellos.set(challenge, keys);
        return [200, { challenge, pk: keys.pub, pksig: syncKey ? await S.signText(syncKey.privateJwk, S.fwdKeyText(challenge, keys.pub)) : null }];
      }
      if (body.op === "open") {
        const keys = p.hellos.get(body.challenge);
        p.hellos.delete(body.challenge);
        if (!keys) return [401, { error: "challenge expired", fwd: "session" }];
        if (!(await S.verify(account.pub, body.sig, S.fwdOpenText(body.challenge, body.cpub, keys.pub)))) return [403, { error: "auth failed", fwd: "auth" }];
        const key = await S.fwdDerive(keys.privateKey, body.cpub, body.challenge);
        const fid = S.randomHex(16);
        const sess = { nonce: S.randomHex(16), unlocked: false };
        p.sessions.set(fid, { key, seen: new Set(), sess });
        return [200, { fid, box: await S.fwdSeal(key, `s2c:${fid}:0`, { nonce: sess.nonce, admin: true }) }];
      }
      if (body.op === "call") {
        const s = p.sessions.get(body.fid);
        if (!s) return [401, { error: "session expired", fwd: "session" }];
        if (s.seen.has(body.seq)) return [409, { error: "replayed request", fwd: "replay" }];
        const msg = await S.fwdUnseal(s.key, `c2s:${body.fid}:${body.seq}`, body.box);
        if (!msg) return [400, { error: "bad request", fwd: "bad" }];
        s.seen.add(body.seq);
        // Held "anything new?" request (owner on a backup relay): only a home PC that knows it.
        const r = once && msg.action === "wait-events"
          ? (await new Promise((res) => setTimeout(res, (p.pendingEvents || []).length ? 0 : Math.min(msg.ms, 40))), { waited: true })
          : await p.admin(s.sess, msg);
        const events = p.pendingEvents || [];
        p.pendingEvents = [];
        return [200, { box: await S.fwdSeal(s.key, `s2c:${body.fid}:${body.seq}`, { r, events }) }];
      }
      return [400, { error: "unknown op" }];
    },
  };
  return p;
}

// The app's own connection, to the home PC or a backup.
function makeConn(primary, relay, { mode = "ws" } = {}) {
  const c = {
    relay, mode, ready: true, nonce: S.randomHex(8), sess: null, ops: 0, dropNext: 0, loseAction: null,
    async op(type, msg) {
      c.ops++;
      if (!c.ready) return { error: "offline" };
      if (c.dropNext) { c.dropNext--; c.ready = false; return { error: "offline" }; }
      if (relay !== "https://home.example") return { error: "That works only while the home server is on." };
      if (!c.sess || c.sess.nonce !== c.nonce) c.sess = { nonce: c.nonce, unlocked: false };
      const r = await primary.admin(c.sess, msg);
      // Done at home, then the connection drops before the answer gets back.
      if (c.loseAction && msg.action === c.loseAction) { c.loseAction = null; c.ready = false; return { error: "offline" }; }
      return r;
    },
    reconnect() { c.ready = true; c.nonce = S.randomHex(8); },
  };
  return c;
}

// Requests to relays: which hosts this "network" lets through, and what each relay is.
function makeNet(primary, { blocked = [], oldRelay = [], primaryOff = [] } = {}) {
  const net = { calls: [] };
  net.request = async (url, body, timeout) => {
    const u = new URL(url);
    net.calls.push({ host: u.host, op: body && body.op, timeout });
    if (blocked.includes(u.host)) throw new Error("network");
    if (oldRelay.includes(u.host)) return { status: 404, ok: false, data: { error: "not found" } };
    if (primaryOff.includes(u.host)) return { status: 503, ok: false, data: { error: "The home server is off right now.", fwd: "no-primary" } };
    const [status, data] = await primary.fwd(JSON.parse(JSON.stringify(body)));
    return { status, ok: status >= 200 && status < 300, data: JSON.parse(JSON.stringify(data)) };
  };
  return net;
}

function makeLink(primary, net, conn, extra = {}) {
  const link = createAdminLink(Object.assign({
    conn: () => conn,
    isPrimaryConn: (c) => c.relay === "https://home.example",
    primaryUrl: () => "https://home.example",
    backups: () => ["https://backup.example", "https://extra.example"],
    username: () => "boss",
    signAccount: primary.account.sign,
    request: net.request,
    pinnedKey: null,
    waitDirectMs: 300,
    rideOutMs: 0,
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))),
  }, extra));
  link.trust("dev1", primary.device.sign);
  return link;
}

test("the browser's sealing matches the home PC's, both ways", async () => {
  const a = await S.fwdKeyPair();
  const b = await FC.keyPair();
  const k1 = await S.fwdDerive(a.privateKey, b.pub, "c1");
  const k2 = await FC.derive(b.privateKey, a.pub, "c1");
  const big = { text: "é😀".repeat(50000) };
  assert.deepEqual(await FC.unseal(k2, "s2c:f:1", await S.fwdSeal(k1, "s2c:f:1", big)), big);
  assert.deepEqual(await S.fwdUnseal(k1, "c2s:f:1", await FC.seal(k2, "c2s:f:1", { a: 1 })), { a: 1 });
  // An answer can't be passed off as the answer to another request.
  assert.equal(await FC.unseal(k2, "s2c:f:2", await S.fwdSeal(k1, "s2c:f:1", { a: 1 })), null);
  assert.equal(S.fwdOpenText("c", { x: "1", y: "2" }, { x: "3", y: "4" }), FC.openText("c", { x: "1", y: "2" }, { x: "3", y: "4" }));
  const sk = await signer();
  assert.ok(await FC.verify(sk.pub, await S.signText(sk.privateJwk, "hi"), "hi"));
  assert.ok(!(await FC.verify(sk.pub, await S.signText(sk.privateJwk, "hi"), "ho")));
});

test("the pinned home server key is the one the backup relay trusts", async () => {
  const toml = readFileSync(new URL("../../relay/wrangler.toml", import.meta.url), "utf8");
  const k = JSON.parse(toml.match(/PRIMARY_KEY\s*=\s*'([^']+)'/)[1]);
  const { PRIMARY_KEY } = await import("../primary-key.js");
  assert.equal(PRIMARY_KEY.x, k.x);
  assert.equal(PRIMARY_KEY.y, k.y);
});

test("uses the app's own connection to the home PC first, and unlocks it with the device key", async () => {
  const primary = await makePrimary();
  const net = makeNet(primary);
  const conn = makeConn(primary, "https://home.example");
  const link = makeLink(primary, net, conn);
  const r = await link.call("overview");
  assert.equal(r.did, "overview");
  assert.deepEqual(primary.log, ["device-unlock", "overview"]);
  assert.equal(link.path, "direct connection");
  assert.equal(net.calls.length, 0);
  await link.call("reports");
  assert.deepEqual(primary.log.slice(2), ["reports"], "no second unlock on the same connection");
});

test("on a strict network: home server blocked, so sealed requests go through the backup relay", async () => {
  const primary = await makePrimary();
  const net = makeNet(primary, { blocked: ["home.example"] });
  const conn = makeConn(primary, "https://backup.example");
  const link = makeLink(primary, net, conn);
  const r = await link.call("overview");
  assert.equal(r.did, "overview");
  assert.equal(link.path, "backup relay");
  assert.ok(link.sealed);
  assert.equal(conn.ops, 0, "the backup connection is never asked admin questions");
  const calls = net.calls.map((c) => c.host + ":" + c.op);
  assert.ok(calls.includes("home.example:hello"), "the home server is tried");
  assert.deepEqual(calls.filter((c) => c.endsWith(":call")), ["backup.example:call", "backup.example:call"], "unlock + overview, through the backup");
  assert.equal(net.calls.find((c) => c.host === "home.example").timeout, 5000, "the home server gets a few seconds, not the full wait");
  // Next time it goes straight to what worked.
  net.calls.length = 0;
  await link.call("reports");
  assert.deepEqual(net.calls.map((c) => c.host + ":" + c.op), ["backup.example:call"]);
});

test("the home server answering sealed HTTPS (WebSockets broken, app on the backup)", async () => {
  const primary = await makePrimary();
  const net = makeNet(primary);
  const link = makeLink(primary, net, makeConn(primary, "https://backup.example"));
  assert.equal((await link.call("overview")).did, "overview");
  assert.equal(link.path, "home server over HTTPS");
});

test("an added relay is used when the built-in backup is blocked too", async () => {
  const primary = await makePrimary();
  const net = makeNet(primary, { blocked: ["home.example", "backup.example"] });
  const link = makeLink(primary, net, null, { waitDirectMs: 50 });
  assert.equal((await link.call("overview")).did, "overview");
  assert.equal(link.path, "extra relay 1");
  assert.match(link.tries.map((t) => t.label + "=" + t.kind).join(","), /direct connection=not-connected,home server over HTTPS=unreachable,backup relay=unreachable/);
});

test("a reconnect mid-request: retried on the new connection, unlocked again with its new nonce", async () => {
  const primary = await makePrimary();
  const conn = makeConn(primary, "https://home.example");
  const link = makeLink(primary, makeNet(primary), conn);
  await link.call("overview");
  const oldNonce = conn.nonce;
  conn.dropNext = 1;
  setTimeout(() => conn.reconnect(), 60);
  const r = await link.call("freeze", { user: "x", on: true });
  assert.equal(r.did, "freeze");
  assert.notEqual(conn.nonce, oldNonce);
  assert.deepEqual(primary.log, ["device-unlock", "overview", "device-unlock", "freeze"]);
  assert.equal(link.path, "direct connection");
});

test("the home PC forgot the session (restart): unlocks again by itself and retries once", async () => {
  const primary = await makePrimary();
  const conn = makeConn(primary, "https://home.example");
  const link = makeLink(primary, makeNet(primary), conn);
  await link.call("overview");
  conn.sess.unlocked = false; // same connection, the server dropped the unlock
  assert.equal((await link.call("settings")).did, "settings");
  assert.deepEqual(primary.log, ["device-unlock", "overview", "settings", "device-unlock", "settings"]);
});

test("HTTP polling mode: the session token is the nonce; a new token after re-sign-in unlocks again", async () => {
  const primary = await makePrimary();
  const conn = makeConn(primary, "https://home.example", { mode: "http" });
  const link = makeLink(primary, makeNet(primary), conn);
  await link.call("overview");
  conn.nonce = S.randomHex(8); // signed in again: new token
  assert.equal((await link.call("reports")).did, "reports");
  assert.deepEqual(primary.log, ["device-unlock", "overview", "device-unlock", "reports"]);
});

test("something that may already have happened is never sent twice", async () => {
  const primary = await makePrimary();
  const conn = makeConn(primary, "https://home.example");
  const link = makeLink(primary, makeNet(primary), conn);
  await link.call("overview");
  conn.dropNext = 1;
  setTimeout(() => conn.reconnect(), 30);
  await assert.rejects(link.call("announce", { text: "hi" }), (e) => e.dropped && /may or may not have happened/.test(e.message));
  assert.ok(!primary.log.includes("announce"));
});

test("a sealed session the home PC no longer has (it restarted) is opened again", async () => {
  const primary = await makePrimary();
  const net = makeNet(primary, { blocked: ["home.example"] });
  const link = makeLink(primary, net, makeConn(primary, "https://backup.example"));
  await link.call("overview");
  primary.forgetSessions();
  net.calls.length = 0;
  assert.equal((await link.call("reports")).did, "reports");
  assert.deepEqual(net.calls.map((c) => c.op), ["call", "hello", "open", "call", "call"]);
  assert.deepEqual(primary.log.slice(-2), ["device-unlock", "reports"]);
});

test("the home server's address changed (tunnel restarted): the new one is used", async () => {
  const primary = await makePrimary();
  let addr = "https://old.example";
  const net = makeNet(primary, { blocked: ["old.example", "backup.example", "extra.example"] });
  const link = makeLink(primary, net, null, { primaryUrl: () => addr, waitDirectMs: 20 });
  await assert.rejects(link.call("overview"), (e) => e.offline);
  addr = "https://new.example";
  assert.equal((await link.call("overview")).did, "overview");
  assert.equal(link.path, "home server over HTTPS");
});

test("a relay pretending to be the home server is refused when the key is pinned", async () => {
  const real = await signer();
  const fake = await makePrimary({ syncKey: await signer() });
  const net = makeNet(fake, { blocked: ["home.example"] });
  const link = makeLink(fake, net, null, { pinnedKey: real.pub, waitDirectMs: 20 });
  await assert.rejects(link.call("overview"), (e) => /not with your home server's key/.test(e.message) && /backup relay: answered, but not with your home server's key/.test(e.diag));
  assert.ok(!fake.log.length, "nothing was sent to it");
  // And the right key is accepted.
  const ok = await makePrimary({ syncKey: real });
  const link2 = makeLink(ok, makeNet(ok, { blocked: ["home.example"] }), null, { pinnedKey: real.pub, waitDirectMs: 20 });
  assert.equal((await link2.call("overview")).did, "overview");
});

test("clear reasons: old backup relay, home server off", async () => {
  const primary = await makePrimary();
  let link = makeLink(primary, makeNet(primary, { blocked: ["home.example", "extra.example"], oldRelay: ["backup.example"] }), null, { waitDirectMs: 20 });
  await assert.rejects(link.call("overview"), (e) => /backup relay needs an update/.test(e.message) && /Tried|backup relay: needs an update/.test(e.diag) && e.offline);
  link = makeLink(primary, makeNet(primary, { blocked: ["home.example"], primaryOff: ["backup.example", "extra.example"] }), null, { waitDirectMs: 20 });
  await assert.rejects(link.call("overview"), (e) => /home server is off/.test(e.message) && /in all/.test(e.diag));
});

test("a browser that isn't approved gets needApproval back (and the link stops using its key)", async () => {
  const primary = await makePrimary();
  const conn = makeConn(primary, "https://home.example");
  const link = makeLink(primary, makeNet(primary), conn);
  link.trust("other-device", primary.device.sign);
  const r = await link.call("overview");
  assert.ok(r.needApproval);
  assert.equal(link.trusted, false);
  // Asking about a request works without unlocking.
  assert.equal((await link.call("request-status", { rid: "r" })).status, "pending");
});

test("approval requests that come back with sealed answers reach the app", async () => {
  const primary = await makePrimary();
  const seen = [];
  const link = makeLink(primary, makeNet(primary, { blocked: ["home.example"] }), null, { onEvent: (ev) => seen.push(ev), waitDirectMs: 20 });
  primary.pendingEvents = [{ type: "admin-request", rid: "r1", user: "boss" }];
  await link.call("whoami");
  assert.deepEqual(seen.map((e) => e.rid), ["r1"]);
});

test("big answers get a longer timeout", async () => {
  const primary = await makePrimary();
  const net = makeNet(primary, { blocked: ["home.example"] });
  const link = makeLink(primary, net, null, { waitDirectMs: 20 });
  await link.call("messages", { user: "x", big: 3 * 1024 * 1024 });
  assert.equal(net.calls.at(-1).timeout, 60000);
  await link.call("freeze", { user: "x" });
  assert.equal(net.calls.at(-1).timeout, 20000);
});

test("a home server address that never answers doesn't hold the panel up", async () => {
  const primary = await makePrimary();
  const net = makeNet(primary);
  const inner = net.request;
  net.request = (url, body, timeout) => (new URL(url).host === "home.example" ? new Promise(() => {}) : inner(url, body, timeout));
  // The app is still finding its way (no connection yet).
  const link = makeLink(primary, net, null, { waitDirectMs: 4000, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });
  const t0 = Date.now();
  assert.equal((await link.call("overview")).did, "overview");
  assert.equal(link.path, "backup relay");
  assert.ok(Date.now() - t0 < 2500, "took " + (Date.now() - t0) + " ms");
  assert.match(link.tries.map((t) => t.label + "=" + t.kind).join(","), /home server over HTTPS=unreachable/);
});

// ---------- restricted networks: dead connections, sign-in pages, offline ----------

// The app's connection is "up" but nothing comes back (a network that drops
// long-held connections without saying so). Honors the timeout like transport.js.
function deadConn(relay = "https://home.example") {
  const c = { relay, ready: true, nonce: "n1", ops: 0, woke: 0,
    op(type, msg, opts) { c.ops++; return new Promise((r) => setTimeout(() => r({ error: "timeout" }), (opts && opts.timeout) || 15000)); },
    wake() { c.woke++; },
  };
  return c;
}

test("a read the app's dead connection doesn't answer is answered the sealed way within a few seconds", async () => {
  const primary = await makePrimary();
  const net = makeNet(primary, { blocked: ["home.example"] });
  const conn = deadConn();
  const link = makeLink(primary, net, conn, { hedgeMs: 150 });
  const t0 = Date.now();
  const r = await link.call("overview");
  assert.equal(r.did, "overview");
  assert.equal(link.path, "backup relay");
  assert.ok(Date.now() - t0 < 3000, "took " + (Date.now() - t0) + " ms, not the 60 s timeout");
});

test("a change the dead connection didn't answer: tried once there, then sealed; the next one goes sealed first", async () => {
  const primary = await makePrimary();
  const net = makeNet(primary, { blocked: ["home.example"] });
  const conn = deadConn();
  const link = makeLink(primary, net, conn);
  const r = await link.call("freeze", { user: "x", on: true }, { timeout: 200 });
  assert.equal(r.did, "freeze");
  assert.equal(link.path, "backup relay");
  assert.equal(conn.ops, 1, "the dead connection isn't asked twice");
  assert.equal(conn.woke, 1, "it's told to check itself");
  assert.deepEqual(primary.log.filter((a) => a === "freeze"), ["freeze"]);
  const t0 = Date.now();
  assert.equal((await link.call("note", { user: "x", note: "n" })).did, "note");
  assert.equal(conn.ops, 1, "while it's in doubt, changes go the sealed way first");
  assert.ok(Date.now() - t0 < 1500);
});

test("something that can't be repeated: no answer to the request itself is reported as maybe-done, never re-sent", async () => {
  const primary = await makePrimary();
  const conn = deadConn();
  const link = makeLink(primary, makeNet(primary), conn);
  // Only the unlock went out on the dead connection, so the announcement itself goes the sealed way, once.
  assert.equal((await link.call("announce", { text: "hi" }, { timeout: 150 })).did, "announce");
  assert.deepEqual(primary.log.filter((a) => a === "announce"), ["announce"]);
  // Already unlocked, the announcement itself is what gets no answer: maybe done, so not sent again.
  const conn2 = makeConn(primary, "https://home.example");
  const link2 = makeLink(primary, makeNet(primary), conn2);
  await link2.call("overview");
  conn2.op = (type, msg, opts) => new Promise((r) => setTimeout(() => r({ error: "timeout" }), opts.timeout));
  await assert.rejects(link2.call("announce", { text: "again" }, { timeout: 100 }), (e) => e.dropped && /may or may not have happened/.test(e.message));
  assert.equal(primary.log.filter((a) => a === "announce").length, 1);
});

test("a drop while unlocking isn't reported as 'may have happened': the request itself goes another way", async () => {
  const primary = await makePrimary();
  const conn = makeConn(primary, "https://home.example");
  const link = makeLink(primary, makeNet(primary, { blocked: ["home.example"] }), conn, { waitDirectMs: 20 });
  conn.dropNext = 1; // the device-unlock on the app's connection is cut
  const r = await link.call("invite", { uses: 1 });
  assert.equal(r.did, "invite");
  assert.equal(link.path, "backup relay");
  assert.deepEqual(primary.log.filter((a) => a === "invite"), ["invite"], "sent exactly once");
});

test("a Wi-Fi sign-in page answering instead: says to sign in to the network", async () => {
  const primary = await makePrimary();
  const net = { request: async () => { throw Object.assign(new Error("network"), { captive: true }); } };
  const link = makeLink(primary, net, null, { waitDirectMs: 20 });
  await assert.rejects(link.call("overview"), (e) => e.offline && /sign-in page/.test(e.message) && /Wi-Fi sign-in page answered instead/.test(e.diag) && !/home server is on/.test(e.message));
});

test("offline: says the device is offline, not that the home server is off", async () => {
  const primary = await makePrimary();
  const net = { request: async () => { throw new Error("network"); } };
  const link = makeLink(primary, net, null, { waitDirectMs: 20, offline: () => true });
  await assert.rejects(link.call("overview"), (e) => e.offline && /This device is offline/.test(e.message));
});

test("everything blocked, the app's connection dead too: one clear failure listing every way, in bounded time", async () => {
  const primary = await makePrimary();
  const net = makeNet(primary, { blocked: ["home.example", "backup.example", "extra.example"] });
  const conn = deadConn();
  const link = makeLink(primary, net, conn, { hedgeMs: 50 });
  const t0 = Date.now();
  await assert.rejects(link.call("security", {}, { timeout: 300 }), (e) => e.offline && /Can't reach your home server or a backup relay/.test(e.message)
    && /direct connection/.test(e.diag) && /backup relay: blocked/.test(e.diag) && /extra relay 1: blocked/.test(e.diag));
  assert.ok(Date.now() - t0 < 3000);
});

test("the same request while one is on its way has the same key; different details don't", async () => {
  const { inflightKey } = await import("../admin-link.js");
  assert.equal(inflightKey("freeze", { user: "a", on: true }), inflightKey("freeze", { on: true, user: "a" }));
  assert.notEqual(inflightKey("freeze", { user: "a", on: true }), inflightKey("freeze", { user: "a", on: false }));
  assert.notEqual(inflightKey("invite", { uses: 1 }), inflightKey("announce", { uses: 1 }));
  assert.equal(inflightKey("overview"), inflightKey("overview", {}));
});

test("an account list older than a minute (or never fetched) isn't shown as current", async () => {
  const { freshEnough, FRESH_MS } = await import("../admin-link.js");
  assert.ok(freshEnough(1000, 1000 + FRESH_MS - 1));
  assert.ok(!freshEnough(1000, 1000 + FRESH_MS));
  assert.ok(!freshEnough(0, 5));
  assert.ok(!freshEnough(5000, 1000), "a clock that went back counts as old");
});

test("after a read was answered the sealed way while the app's connection stayed silent, the next change doesn't wait on it", async () => {
  const primary = await makePrimary();
  const net = makeNet(primary, { blocked: ["home.example"] });
  const conn = deadConn();
  const link = makeLink(primary, net, conn, { hedgeMs: 100 });
  assert.equal((await link.call("overview")).did, "overview");
  assert.equal(conn.woke, 1, "the silent connection is told to check itself");
  const ops = conn.ops;
  const t0 = Date.now();
  assert.equal((await link.call("freeze", { user: "x", on: true })).did, "freeze");
  assert.equal(conn.ops, ops, "the change didn't go to the silent connection");
  assert.ok(Date.now() - t0 < 1500, "took " + (Date.now() - t0) + " ms");
});

test("a read the app's connection answers quickly never goes the sealed way too", async () => {
  const primary = await makePrimary();
  const net = makeNet(primary);
  const conn = makeConn(primary, "https://home.example");
  const link = makeLink(primary, net, conn, { hedgeMs: 100 });
  await link.call("overview");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(net.calls.length, 0, "no sealed request was sent");
  assert.equal(link.path, "direct connection");
});

test("a sign-in page that only shows as plain network errors is found through the app's own site", async () => {
  const primary = await makePrimary();
  const net = makeNet(primary, { blocked: ["home.example", "backup.example", "extra.example"] });
  let asked = 0;
  const link = makeLink(primary, net, null, { waitDirectMs: 20, captive: async () => { asked++; return true; } });
  await assert.rejects(link.call("overview"), (e) => /sign-in page/.test(e.message) && /this network: a Wi-Fi sign-in page answered instead/.test(e.diag));
  assert.equal(asked, 1);
  // A plain block (no sign-in page) keeps the plain message.
  const link2 = makeLink(primary, net, null, { waitDirectMs: 20, captive: async () => false });
  await assert.rejects(link2.call("overview"), (e) => /Can't reach your home server or a backup relay/.test(e.message));
});

test("every sealed way failed and the app's connection is silent: a read gives up in bounded time, not after its 60 s timeout", async () => {
  const primary = await makePrimary();
  const net = makeNet(primary, { blocked: ["home.example", "backup.example", "extra.example"] });
  const conn = deadConn();
  const link = makeLink(primary, net, conn, { hedgeMs: 50, readGiveUpMs: 400 });
  const t0 = Date.now();
  await assert.rejects(link.call("overview"), (e) => e.offline && /direct connection: connected, but not answering/.test(e.diag));
  assert.ok(Date.now() - t0 < 2000, "took " + (Date.now() - t0) + " ms");
  assert.equal(conn.woke, 1);
});

test("a few seconds without any network: a change waits it out and goes through, once", async () => {
  const primary = await makePrimary();
  const inner = makeNet(primary);
  let down = true;
  setTimeout(() => (down = false), 400);
  const net = { calls: [], request: (url, body, timeout) => (down ? Promise.reject(new Error("network")) : inner.request(url, body, timeout)) };
  const link = makeLink(primary, net, null, { waitDirectMs: 20, rideOutMs: 5000, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 100))) });
  assert.equal((await link.call("revoke-admin", { user: "bob" })).did, "revoke-admin");
  assert.deepEqual(primary.log.filter((a) => a === "revoke-admin"), ["revoke-admin"]);
});

test("a dropout that lasts: the failure comes after the short wait, not never", async () => {
  const primary = await makePrimary();
  const net = { request: () => Promise.reject(new Error("network")) };
  const link = makeLink(primary, net, null, { waitDirectMs: 20, rideOutMs: 300, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 100))) });
  const t0 = Date.now();
  await assert.rejects(link.call("revoke-admin", { user: "bob" }), (e) => e.offline && /right now.$/.test(e.message));
  assert.ok(Date.now() - t0 < 2000);
});

// ---------- request ids: a change whose answer was lost is sent again, done once ----------

test("every change carries a fresh random request id; reads and the unlock steps don't", async () => {
  const { newRequestId } = await import("../admin-link.js");
  const ids = new Set(Array.from({ length: 200 }, () => newRequestId()));
  assert.equal(ids.size, 200);
  for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]{22}$/);
  const primary = await makePrimary({ once: true });
  const link = makeLink(primary, makeNet(primary), makeConn(primary, "https://home.example"));
  await link.call("overview");
  await link.call("freeze", { user: "x", on: true });
  await link.call("announce", { text: "a" });
  const by = (a) => primary.msgs.filter((m) => m.action === a);
  assert.equal(by("overview")[0].reqId, undefined);
  assert.equal(by("device-unlock")[0].reqId, undefined);
  assert.match(by("freeze")[0].reqId, /^[A-Za-z0-9_-]{22}$/);
  assert.notEqual(by("freeze")[0].reqId, by("announce")[0].reqId);
  assert.ok(link.repeatSafe, "the home PC said it knows request ids");
});

test("an announcement's answer lost on the app's connection: sent again sealed with the same id, done once", async () => {
  const primary = await makePrimary({ once: true });
  const conn = makeConn(primary, "https://home.example");
  const link = makeLink(primary, makeNet(primary), conn, { waitDirectMs: 50 });
  await link.call("overview");
  conn.loseAction = "announce";
  const r = await link.call("announce", { text: "hi" });
  assert.equal(r.did, "announce");
  assert.equal(r.repeated, true, "the stored answer");
  assert.equal(link.path, "home server over HTTPS");
  assert.deepEqual(primary.applied.filter((a) => a === "announce"), ["announce"], "done exactly once");
  const sent = primary.msgs.filter((m) => m.action === "announce");
  assert.equal(sent.length, 2);
  assert.equal(sent[0].reqId, sent[1].reqId, "the same request id both times");
});

test("answers lost on every way for a while: the invite is retried with its id until one gets back, one invite, its code", async () => {
  const primary = await makePrimary({ once: true });
  const inner = makeNet(primary);
  let lose = true;
  const net = { calls: [], request: async (url, body, timeout) => {
    const r = await inner.request(url, body, timeout);
    if (lose && body.op === "call") throw new Error("network"); // done at home, answer lost
    return r;
  } };
  const link = makeLink(primary, net, null, { waitDirectMs: 20, oneShotMs: 5000, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 100))) });
  // The first answers (unlock, account list) say request ids are known here.
  lose = false;
  await link.call("overview");
  lose = true;
  setTimeout(() => (lose = false), 400);
  const r = await link.call("invite", { uses: 1, note: "" });
  assert.equal(r.did, "invite");
  assert.equal(primary.applied.filter((a) => a === "invite").length, 1, "one invite");
  const sent = primary.msgs.filter((m) => m.action === "invite");
  assert.ok(sent.length >= 2, "sent again: " + sent.length);
  assert.equal(new Set(sent.map((m) => m.reqId)).size, 1);
  assert.equal(r.code, primary.done.get(sent[0].reqId).code, "the code of the one invite that was made");
});

test("no answer within the bound: a clear result, and doing it again reuses the id (the stored answer, no second effect)", async () => {
  const primary = await makePrimary({ once: true });
  const inner = makeNet(primary);
  let lose = false;
  const net = { calls: [], request: async (url, body, timeout) => {
    const r = await inner.request(url, body, timeout);
    if (lose && body.op === "call") throw new Error("network");
    return r;
  } };
  const link = makeLink(primary, net, null, { waitDirectMs: 20, oneShotMs: 300, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 50))) });
  await link.call("overview");
  lose = true;
  const t0 = Date.now();
  await assert.rejects(link.call("announce", { text: "hello" }), (e) => e.dropped && e.again && /won't do it twice/.test(e.message) && /within 10 minutes/.test(e.message));
  assert.ok(Date.now() - t0 < 3000, "bounded: " + (Date.now() - t0) + " ms");
  assert.equal(primary.applied.filter((a) => a === "announce").length, 1, "it did happen, once");
  lose = false;
  const r = await link.call("announce", { text: "hello" });
  assert.equal(r.repeated, true, "pressed again: the stored answer says it happened");
  assert.equal(primary.applied.filter((a) => a === "announce").length, 1, "still once");
  // Confirmed now, so the same text again is a new announcement.
  await link.call("announce", { text: "hello" });
  assert.equal(primary.applied.filter((a) => a === "announce").length, 2);
  // A different one never borrows the unconfirmed id.
  const ids = primary.msgs.filter((m) => m.action === "announce").map((m) => m.reqId);
  assert.notEqual(ids.at(-1), ids[0]);
});

test("an older home server (no request ids): a change that may have happened is still never sent twice", async () => {
  const primary = await makePrimary();
  const conn = makeConn(primary, "https://home.example");
  const link = makeLink(primary, makeNet(primary), conn, { waitDirectMs: 50 });
  await link.call("overview");
  assert.equal(link.repeatSafe, false);
  conn.loseAction = "invite";
  await assert.rejects(link.call("invite", { uses: 1 }), (e) => e.dropped && !e.again && /may or may not have happened/.test(e.message));
  assert.equal(primary.msgs.filter((m) => m.action === "invite").length, 1, "sent once, not again");
  assert.ok(primary.msgs.find((m) => m.action === "invite").reqId, "the id is sent anyway; an old home server ignores it");
});

test("owner on a backup relay: a held request brings approval requests at once; an older home server says so", async () => {
  const seen = [];
  const primary = await makePrimary({ once: true });
  const link = makeLink(primary, makeNet(primary, { blocked: ["home.example"] }), null, { onEvent: (ev) => seen.push(ev), waitDirectMs: 20 });
  assert.equal(await link.waitEvents(1000), "failed", "no sealed session yet");
  await link.call("overview");
  primary.pendingEvents = [{ type: "admin-request", rid: "r9", user: "boss" }];
  assert.equal(await link.waitEvents(1000), "ok");
  assert.deepEqual(seen.map((e) => e.rid), ["r9"]);
  const old = await makePrimary();
  const link2 = makeLink(old, makeNet(old, { blocked: ["home.example"] }), null, { waitDirectMs: 20 });
  await link2.call("overview");
  assert.equal(await link2.waitEvents(1000), "old");
});

test("the browser sent a sealed request again by itself after its answer was lost ('already seen'): counted as maybe done", async () => {
  // Chromium re-sends a request whose kept-alive connection closed before the answer:
  // the home PC refuses the copy as a replay, but the first one was done.
  const run = async (once) => {
    const primary = await makePrimary({ once });
    const inner = makeNet(primary, { blocked: ["home.example"] });
    let armed = false;
    const net = { calls: [], request: async (url, body, timeout) => {
      if (armed && body.op === "call") {
        armed = false;
        await inner.request(url, body, timeout);    // done at home, answer lost
        return inner.request(url, body, timeout);   // the browser's own copy: "replayed request"
      }
      return inner.request(url, body, timeout);
    } };
    const link = makeLink(primary, net, null, { waitDirectMs: 20, oneShotMs: 3000, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 50))) });
    await link.call("overview");
    armed = true;
    return { primary, result: await link.call("announce", { text: "hi" }).then((r) => r, (e) => e) };
  };
  const old = await run(false);
  assert.ok(old.result.dropped && /may or may not have happened/.test(old.result.message), "an older home server: not sent again");
  assert.equal(old.primary.applied.filter((a) => a === "announce").length, 1);
  const now = await run(true);
  assert.equal(now.result.did, "announce");
  assert.equal(now.result.repeated, true);
  assert.equal(now.primary.applied.filter((a) => a === "announce").length, 1, "done once");
});
