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
async function makePrimary({ syncKey } = {}) {
  const account = await signer();
  const device = await signer();
  const p = {
    account, device, syncKey,
    hellos: new Map(), sessions: new Map(), log: [], forgetSessions() { this.sessions.clear(); },
    async admin(sess, msg) {
      p.log.push(msg.action);
      if (msg.action === "device-unlock") {
        if (msg.deviceId !== "dev1" || !(await S.verify(device.pub, msg.sig, "fm-admin-device:" + sess.nonce))) return { error: "This browser isn't approved.", needApproval: true };
        sess.unlocked = true;
        return { ok: true, super: true };
      }
      if (msg.action === "request-status") return { status: "pending", left: 1000 };
      if (!sess.unlocked) return { error: "This browser needs approval.", needApproval: true };
      if (msg.action === "whoami") return { super: true, user: "boss" };
      return { ok: true, did: msg.action, big: msg.big ? "x".repeat(msg.big) : undefined };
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
        const r = await p.admin(s.sess, msg);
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
    relay, mode, ready: true, nonce: S.randomHex(8), sess: null, ops: 0, dropNext: 0,
    async op(type, msg) {
      c.ops++;
      if (!c.ready) return { error: "offline" };
      if (c.dropNext) { c.dropNext--; c.ready = false; return { error: "offline" }; }
      if (relay !== "https://home.example") return { error: "That works only while the home server is on." };
      if (!c.sess || c.sess.nonce !== c.nonce) c.sess = { nonce: c.nonce, unlocked: false };
      return primary.admin(c.sess, msg);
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
