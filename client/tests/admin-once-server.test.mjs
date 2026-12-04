// The real home server (server/server.js) in a sandbox: a change sent again
// with the same request id is done once, whichever way it arrives (sealed
// requests on two sessions, the app's HTTPS requests), even while the first is
// still being done and across a restart-relay; requests without an id work
// as before; the held "anything new?" request brings an access request at once.
// Starts its own server on 127.0.0.1 with a temporary data folder; no other network.
import { localPost } from "./_loopback.mjs";
import "./_no-network.mjs";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as FC from "../fwd-crypto.js";

const SERVER = fileURLToPath(new URL("../../server/server.js", import.meta.url));
const b64 = (buf) => Buffer.from(new Uint8Array(buf)).toString("base64");

async function signer() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return {
    pub: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y },
    sign: async (text) => b64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(text))),
  };
}
async function ecdhPub() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
}

const dir = fs.mkdtempSync(path.join(process.env.FM_TEST_TMP || os.tmpdir(), "fm-once-"));
let port = 0;
let child = null;
after(() => {
  try { child && child.kill(); } catch {}
  setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }, 300);
});

function start() {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [SERVER, dir], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    const timer = setTimeout(() => { p.kill(); reject(new Error("server didn't start: " + out)); }, 20000);
    p.stdout.on("data", (c) => { out += c; if (/FreeMessenger relay on/.test(out)) { clearTimeout(timer); resolve(p); } });
    p.stderr.on("data", (c) => { out += c; });
    p.on("exit", (code) => { clearTimeout(timer); reject(new Error("server exited (" + code + "): " + out)); });
  });
}
const exited = (p) => new Promise((r) => (p.exitCode !== null ? r(p.exitCode) : p.once("exit", r)));

const account = await signer();
const device = await signer();
const deviceInfo = { id: "ab".repeat(16), pub: device.pub, name: "Test browser" };
const fwd = (body) => localPost(port, "/api/fwd/boss", body);

// A sealed session, as admin-link.js opens one (straight to the home PC, or through a relay: same thing).
async function sealed() {
  const hello = (await fwd({ op: "hello" })).data;
  const mine = await FC.keyPair();
  const sig = await account.sign(FC.openText(hello.challenge, mine.pub, hello.pk));
  const o = (await fwd({ op: "open", challenge: hello.challenge, cpub: mine.pub, sig })).data;
  const key = await FC.derive(mine.privateKey, hello.pk, hello.challenge);
  const info = await FC.unseal(key, `s2c:${o.fid}:0`, o.box);
  let seq = 0;
  const s = {
    nonce: info.nonce,
    async call(msg) {
      const n = ++seq;
      const box = await FC.seal(key, `c2s:${o.fid}:${n}`, Object.assign({ op: "admin" }, msg));
      const r = await fwd({ op: "call", fid: o.fid, seq: n, box });
      const out = await FC.unseal(key, `s2c:${o.fid}:${n}`, r.data.box);
      s.events = out.events;
      return out.r;
    },
    async unlock() { return s.call({ action: "device-unlock", deviceId: deviceInfo.id, sig: await device.sign("fm-admin-device:" + s.nonce) }); },
  };
  return s;
}

// The app's own HTTPS requests (networks that break WebSockets); the token is the nonce.
async function httpConn() {
  const p = (body) => localPost(port, "/api/http/boss", body).then((r) => r.data);
  const { challenge } = await p({ op: "challenge" });
  const { token } = await p({ op: "auth", challenge, signature: await account.sign(challenge) });
  const c = {
    call: (msg) => p(Object.assign({ op: "admin", token }, msg)),
    async unlock() { return c.call({ action: "device-unlock", deviceId: deviceInfo.id, sig: await device.sign("fm-admin-device:" + token) }); },
  };
  return c;
}

const rid = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");

test("sandbox home server starts with an owner account", async () => {
  for (let tries = 0; ; tries++) {
    port = 8800 + Math.floor(Math.random() * 1000);
    if (port === 8787 || port === 8420) continue;
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      port, admins: ["boss"], adminPins: { boss: { x: account.pub.x, y: account.pub.y } },
      backup: "", autoUpdate: false, publicUrl: `http://127.0.0.1:${port}`,
    }));
    try { child = await start(); break; } catch (e) { if (tries >= 3) throw e; }
  }
  const r = await localPost(port, "/api/register", { username: "boss", sigPub: account.pub, ecdhPub: await ecdhPub() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
});

test("first setup: the answer to unlock lost, the same unlock again works on another session", async () => {
  const a = await sealed();
  const first = await a.call({ action: "overview" });
  assert.ok(first.needApproval && first.reqIds, "says it knows request ids before anything else");
  assert.ok((await a.call({ action: "request", device: deviceInfo })).needSetup);
  const code = fs.readFileSync(path.join(dir, "device-setup-code.txt"), "utf8").match(/\b[A-Z2-9]{8}\b/)[0];
  const id = rid();
  const r1 = await a.call({ action: "unlock", code, device: deviceInfo, reqId: id });
  assert.equal(r1.ok, true);
  // Pretend that answer never arrived: the panel sends the very same request another way.
  const b = await sealed();
  const r2 = await b.call({ action: "unlock", code, device: deviceInfo, reqId: id });
  assert.equal(r2.ok, true);
  assert.equal(r2.repeated, true);
  assert.equal((await b.call({ action: "whoami" })).user, "boss", "that session is unlocked too");
  // A new id with the used code is just a wrong code, as before.
  assert.equal((await b.call({ action: "unlock", code, device: deviceInfo, reqId: rid() })).error, "Wrong code.");
});

test("an invite repeated with its id on another sealed session and over HTTPS: one invite, the same code", async () => {
  const a = await sealed();
  const b = await sealed();
  const h = await httpConn();
  assert.ok((await a.unlock()).ok);
  assert.ok((await b.unlock()).ok);
  assert.ok((await h.unlock()).ok);
  const before = (await a.call({ action: "settings" })).invites.length;
  const id = rid();
  const r1 = await a.call({ action: "invite", uses: 2, note: "once", reqId: id });
  const r2 = await b.call({ action: "invite", uses: 2, note: "once", reqId: id });
  const r3 = await h.call({ action: "invite", uses: 2, note: "once", reqId: id });
  assert.match(r1.code, /^[A-Z2-9]{8}$/);
  assert.equal(r2.code, r1.code);
  assert.equal(r3.code, r1.code);
  assert.ok(r2.repeated && r3.repeated && !r1.repeated);
  assert.equal((await a.call({ action: "settings" })).invites.length, before + 1, "one invite made");
  // The same id for a different action isn't done.
  assert.match((await a.call({ action: "announce", text: "x", reqId: id })).error, /already used/);
  // Without an id (an older panel): done every time, as before.
  await a.call({ action: "invite", uses: 1 });
  await a.call({ action: "invite", uses: 1 });
  assert.equal((await a.call({ action: "settings" })).invites.length, before + 3);
});

test("an announcement sent twice at once with one id (the first still being done): one announcement", async () => {
  const a = await sealed();
  const b = await sealed();
  await a.unlock();
  await b.unlock();
  const n0 = (await a.call({ action: "announcements" })).announcements.length;
  const id = rid();
  const [x, y] = await Promise.all([a.call({ action: "announce", text: "Hello once", reqId: id }), b.call({ action: "announce", text: "Hello once", reqId: id })]);
  assert.ok(x.ok && y.ok);
  const list = (await a.call({ action: "announcements" })).announcements;
  assert.equal(list.length, n0 + 1);
  assert.equal(list.filter((m) => m.text === "Hello once").length, 1);
});

test("a held request on the owner's sealed session comes back as soon as an access request arrives", async () => {
  const a = await sealed();
  await a.unlock();
  const t0 = Date.now();
  const held = a.call({ action: "wait-events", ms: 8000 });
  await new Promise((r) => setTimeout(r, 300));
  // Another browser asks for the admin panel.
  const other = await sealed();
  const other2 = { id: "cd".repeat(16), pub: (await signer()).pub, name: "Other browser" };
  assert.ok((await other.call({ action: "request", device: other2 })).pending);
  const r = await held;
  const ms = Date.now() - t0;
  assert.equal(r.waited, true);
  assert.ok(ms < 3000, "came back in " + ms + " ms, not after the 8 s hold");
  assert.ok(a.events.some((e) => e.type === "admin-request" && e.device === "Other browser"));
  // Nothing new: held for the time asked, then back.
  const t1 = Date.now();
  assert.equal((await a.call({ action: "wait-events", ms: 600 })).waited, true);
  assert.ok(Date.now() - t1 >= 500);
});

test("restart-relay repeated with its id after the restart: not restarted again", async () => {
  const a = await sealed();
  await a.unlock();
  const id = rid();
  assert.equal((await a.call({ action: "restart-relay", reqId: id })).ok, true);
  assert.equal(await exited(child), 0);
  child = await start();
  const b = await sealed();
  assert.ok((await b.unlock()).ok);
  const r = await b.call({ action: "restart-relay", reqId: id });
  assert.ok(r.ok && r.repeated);
  await new Promise((res) => setTimeout(res, 1500));
  assert.equal(child.exitCode, null, "still running");
});
