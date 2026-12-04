// How the admin panel reaches the home PC, in this order:
//
//   1. the app's own connection, when it's to the home PC (WebSocket, or
//      HTTPS requests on networks that break WebSockets)
//   2. sealed requests straight to the home PC's address over plain HTTPS
//   3. the same sealed requests through a backup relay that passes them on
//      (the built-in one first, then any added in Settings). Strict networks
//      often block the home PC's tunnel address but not the backup relay.
//
// Sealed requests (see fwd-crypto.js and fwdOp in server/server.js) are opened
// with a signature from this account's key and are end-to-end encrypted with
// the home PC, so a relay in the middle can only pass them on or drop them.
//
// It also keeps the admin session alive: after a reconnect the home PC sees a
// new connection, so an approved browser signs the new connection's nonce
// with its device key again by itself and the request is tried once more.
// Requests that change something and might already have happened (an
// announcement, an invite) are never sent twice.
//
// Everything it needs is passed in, so tests can drive it without a browser.

import * as FC from "./fwd-crypto.js";

const NO_RETRY = new Set(["invite", "announce", "restart-relay", "recovery-make", "backup", "unlock", "grant-admin"]);
const SLOW = new Set(["messages", "recent", "search", "file", "proxy-log", "overview", "security"]);
const NO_UNLOCK = new Set(["device-unlock", "request", "request-status", "unlock"]);
const TRANSIENT = /^(offline|timeout|session|network|relay \d+)$/i;
const WRONG_RELAY = /only while the home server is on/i;
const BAD_FOR_MS = 60e3;

export class AdminError extends Error {
  constructor(message, extra) {
    super(message);
    Object.assign(this, extra);
  }
}

const secs = (ms) => (ms / 1000).toFixed(1) + " s";

// What each failure means, for the person and for the diagnostics line.
const REASONS = {
  "not-connected": "not connected",
  unreachable: "blocked or not answering on this network",
  "no-primary": "says the home server is off",
  "via-unreachable": "can't reach the home server either",
  "old-relay": "needs an update before it can pass admin requests on",
  "old-primary": "says the home server needs an update",
  identity: "answered, but not with your home server's key",
  session: "session ended",
  dropped: "connection dropped mid-request",
  slow: "asked us to slow down",
  auth: "didn't accept this account's key",
  banned: "says this account is banned",
  user: "doesn't know this account",
  bad: "didn't understand the request",
};

export function createAdminLink(d) {
  const now = d.now || (() => Date.now());
  const sleep = d.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const waitDirectMs = d.waitDirectMs === undefined ? 4000 : d.waitDirectMs;
  const fc = d.crypto || FC;
  const sessions = new Map(); // target url -> sealed session
  const opening = new Map();  // target url -> promise of a session being opened
  const badUntil = new Map(); // target url -> time to skip it until
  let preferred = null;       // the sealed target that worked last
  let trusted = null;         // { deviceId, sign } once this browser is approved
  let direct = { conn: null, nonce: null };   // where device-unlock last worked on the app's connection
  let lastPath = null;
  let lastTries = [];

  // ---------- the app's own connection ----------

  const directConn = () => {
    const c = d.conn();
    return c && c.ready && d.isPrimaryConn(c) ? c : null;
  };

  // Waits for the app's connection to the home PC, but not long once a sealed way is ready.
  async function waitDirect(ms, list) {
    const start = now();
    for (const end = start + ms; ; ) {
      const c = directConn();
      if (c || now() >= end || (list && anyReady(list) && now() - start >= Math.min(ms, 1000))) return c;
      await sleep(100);
    }
  }

  function directChannel(c) {
    return {
      label: "direct connection",
      key: "direct",
      async send(msg, timeout) {
        const r = await c.op("admin", msg, { timeout });
        if (r && r.error && (TRANSIENT.test(r.error) || WRONG_RELAY.test(r.error))) {
          throw new AdminError(r.error, { kind: WRONG_RELAY.test(r.error) ? "not-connected" : r.error === "session" ? "session" : "dropped", sent: r.error !== "session" });
        }
        return r || {};
      },
      nonce: () => c.nonce,
      get unlocked() { return direct.conn === c && direct.nonce === c.nonce && !!c.nonce; },
      set unlocked(on) { direct = on ? { conn: c, nonce: c.nonce } : { conn: null, nonce: null }; },
    };
  }

  // ---------- sealed requests ----------

  function targets() {
    const list = [];
    const seen = new Set();
    const add = (url, label) => {
      if (!url || seen.has(url)) return;
      seen.add(url);
      list.push({ url: String(url).replace(/\/+$/, ""), label });
    };
    const backups = d.backups();
    const p = d.primaryUrl();
    if (p && !backups.includes(p)) add(p, "home server over HTTPS");
    backups.forEach((b, i) => add(b, i === 0 ? "backup relay" : `extra relay ${i}`));
    // The one that worked last goes first; ones that just failed go last.
    const t = now();
    return list.sort((a, b) => ((badUntil.get(a.url) || 0) > t) - ((badUntil.get(b.url) || 0) > t) || (b.url === preferred) - (a.url === preferred));
  }

  const endpoint = (t) => `${t.url}/api/fwd/${d.username()}`;

  function failure(r) {
    const f = (r && r.data && r.data.fwd) || "";
    if (f === "no-primary") return "no-primary";
    if (f === "unreachable") return "via-unreachable";
    if (f === "old-primary") return "old-primary";
    if (f === "session" || f === "replay") return "session";
    if (["auth", "banned", "user", "slow", "bad"].includes(f)) return f;
    if (r && r.status === 404) return "old-relay"; // a relay without /api/fwd
    if (r && r.status === 429) return "slow";
    return "unreachable";
  }

  async function post(t, body, timeout) {
    let r;
    try {
      r = await d.request(endpoint(t), body, timeout);
    } catch {
      throw new AdminError("network", { kind: "unreachable", sent: body.op === "call" });
    }
    if (!r.ok) throw new AdminError((r.data && r.data.error) || "relay " + r.status, { kind: failure(r), sent: false, status: r.status });
    return r.data || {};
  }

  async function open(t) {
    const hello = await post(t, { op: "hello" }, t.label.startsWith("home") ? 5000 : 8000);
    const pk = hello.pk;
    if (!hello.challenge || !pk || typeof pk.x !== "string") throw new AdminError("bad hello", { kind: "identity", sent: false });
    if (d.pinnedKey && !(hello.pksig && (await fc.verify(d.pinnedKey, hello.pksig, fc.keyText(hello.challenge, pk))))) {
      throw new AdminError("identity", { kind: "identity", sent: false });
    }
    const mine = await fc.keyPair();
    const sig = await d.signAccount(fc.openText(hello.challenge, mine.pub, pk));
    const o = await post(t, { op: "open", challenge: hello.challenge, cpub: mine.pub, sig }, 10000);
    let key;
    try { key = await fc.derive(mine.privateKey, pk, hello.challenge); } catch { throw new AdminError("identity", { kind: "identity", sent: false }); }
    const info = o.fid && (await fc.unseal(key, `s2c:${o.fid}:0`, o.box));
    if (!info || !info.nonce) throw new AdminError("identity", { kind: "identity", sent: false });
    return { url: t.url, fid: o.fid, key, seq: 0, nonce: info.nonce, unlocked: false, flags: info };
  }

  // A failed open is remembered for a moment, so an early try (warm-up) isn't
  // repeated straight away, with the same wait, by the request itself.
  const failedOpen = new Map(); // target url -> { e, at }
  async function session(t) {
    if (sessions.has(t.url)) return sessions.get(t.url);
    const f = failedOpen.get(t.url);
    if (f && now() - f.at < 3000) throw f.e;
    if (!opening.has(t.url)) {
      opening.set(t.url, open(t)
        .then((s) => { sessions.set(t.url, s); failedOpen.delete(t.url); return s; })
        .catch((e) => { failedOpen.set(t.url, { e, at: now() }); throw e; })
        .finally(() => opening.delete(t.url)));
    }
    return opening.get(t.url);
  }

  // Opens sealed sessions on the first few ways at once, so a blocked address
  // that never answers costs nothing when another way is ready.
  function warm(list) {
    for (const t of list.slice(0, 3)) if (!sessions.has(t.url)) session(t).catch(() => {});
  }
  const anyReady = (list) => list.some((t) => sessions.has(t.url));

  function sealedChannel(t) {
    return {
      label: t.label,
      key: t.url,
      target: t,
      async send(msg, timeout) {
        const s = await session(t);
        const seq = ++s.seq;
        const box = await fc.seal(s.key, `c2s:${s.fid}:${seq}`, Object.assign({ op: "admin" }, msg));
        let data;
        try {
          data = await post(t, { op: "call", fid: s.fid, seq, box }, timeout);
        } catch (e) {
          if (e.kind === "session") sessions.delete(t.url);
          throw e;
        }
        const out = await fc.unseal(s.key, `s2c:${s.fid}:${seq}`, data.box);
        if (!out) throw new AdminError("identity", { kind: "identity", sent: true });
        if (d.onEvent) for (const ev of out.events || []) try { d.onEvent(ev); } catch {}
        return out.r || {};
      },
      nonce: () => (sessions.get(t.url) || {}).nonce,
      get unlocked() { const s = sessions.get(t.url); return !!(s && s.unlocked); },
      set unlocked(on) { const s = sessions.get(t.url); if (s) s.unlocked = on; },
    };
  }

  // ---------- one request on one channel, with the device unlock ----------

  async function unlockOn(ch, timeout) {
    if (!ch.nonce() && ch.target) await session(ch.target);
    const nonce = ch.nonce();
    if (!nonce) throw new AdminError("session", { kind: "session", sent: false });
    const sig = await trusted.sign("fm-admin-device:" + nonce);
    const r = await ch.send({ action: "device-unlock", deviceId: trusted.deviceId, sig }, timeout);
    if (r.ok) { ch.unlocked = true; return r; }
    // The device was removed or banned meanwhile: back to asking for approval.
    if (r.needApproval || r.banned) trusted = null;
    return r;
  }

  async function runOn(ch, msg, timeout) {
    if (trusted && !NO_UNLOCK.has(msg.action) && !ch.unlocked) {
      const u = await unlockOn(ch, 20000);
      if (!u.ok) return u;
    }
    let r = await ch.send(msg, timeout);
    if (r.needApproval && trusted && !NO_UNLOCK.has(msg.action)) {
      // The home PC forgot this session (it restarted, or the session timed out): unlock again once.
      ch.unlocked = false;
      const u = await unlockOn(ch, 20000);
      if (!u.ok) return u;
      r = await ch.send(msg, timeout);
    }
    if (msg.action === "unlock" && r.ok) ch.unlocked = true;
    if (msg.action === "device-unlock") ch.unlocked = !!r.ok;
    return r;
  }

  // ---------- the request ----------

  async function call(action, extra, opts) {
    const msg = Object.assign({ action }, extra);
    const timeout = (opts && opts.timeout) || (SLOW.has(action) ? 60000 : 20000);
    const tries = [];
    const started = now();
    const note = (label, kind, ms) => tries.push({ label, kind, ms });
    const done = (ch, r) => {
      lastPath = ch.label;
      lastTries = tries;
      if (ch.target) { preferred = ch.target.url; badUntil.delete(ch.target.url); }
      return r;
    };
    const once = !NO_RETRY.has(action);

    // 1. The app's own connection to the home PC. If it's reconnecting, give it a moment.
    const app = d.conn();
    const reconnecting = !app || (!app.ready && d.isPrimaryConn(app));
    const sealedWays = fc.supported() ? targets() : [];
    let c = directConn();
    if (!c && reconnecting) { warm(sealedWays); c = await waitDirect(waitDirectMs, sealedWays); }
    for (let attempt = 0; c && attempt < 2; attempt++) {
      const t0 = now();
      try {
        return done(directChannel(c), await runOn(directChannel(c), msg, timeout));
      } catch (e) {
        if (!(e instanceof AdminError)) throw e;
        note("direct connection", e.kind, now() - t0);
        if (e.sent && !once) throw fail(tries, started, { dropped: true });
        if (e.kind === "not-connected") break;
        warm(sealedWays);
        c = await waitDirect(waitDirectMs, sealedWays);
      }
    }
    if (!c) note("direct connection", "not-connected", 0);

    // 2 and 3. Sealed requests: straight to the home PC, then through each backup.
    if (!fc.supported()) throw fail(tries, started, {});
    const list = targets();
    warm(list);
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      const ch = sealedChannel(t);
      // Still opening (an address that doesn't answer)? Don't wait for it when a later way is ready.
      if (!sessions.has(t.url) && opening.has(t.url)) {
        const t0 = now();
        const later = list.slice(i + 1);
        while (opening.has(t.url) && !anyReady(later)) await sleep(50);
        if (!sessions.has(t.url) && opening.has(t.url)) { note(t.label, "unreachable", now() - t0); continue; }
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        const t0 = now();
        try {
          return done(ch, await runOn(ch, msg, timeout));
        } catch (e) {
          if (!(e instanceof AdminError)) throw e;
          note(t.label, e.kind, now() - t0);
          if (e.sent && !once) throw fail(tries, started, { dropped: true });
          if (e.kind === "auth" || e.kind === "banned") throw fail(tries, started, {});
          // A session the home PC no longer has: open a new one and try again.
          if (e.kind === "session" && attempt === 0) continue;
          if (e.kind === "slow" && attempt === 0) { await sleep(2000); continue; }
          badUntil.set(t.url, now() + BAD_FOR_MS);
          break;
        }
      }
    }
    throw fail(tries, started, {});
  }

  function fail(tries, started, { dropped }) {
    lastTries = tries;
    lastPath = null;
    const kinds = new Set(tries.map((t) => t.kind));
    let message;
    if (dropped) message = "The connection dropped while doing that, so it may or may not have happened. Check, then try again if needed.";
    else if (kinds.has("banned")) message = "This account is banned on the home server.";
    else if (kinds.has("auth")) message = "The home server didn't accept this account's key. Restore your backup file on this browser.";
    else if (!fc.supported()) message = "This browser can't send sealed admin requests, and it isn't connected straight to your home server.";
    else if (kinds.has("no-primary")) message = "Your home server is off or hasn't checked in for a few minutes. The panel opens by itself when it's back.";
    else if (kinds.has("via-unreachable") || kinds.has("old-primary")) message = "The backup relay is reachable but can't get through to your home server right now. The panel keeps trying.";
    else if (kinds.has("old-relay")) message = "This network blocks your home server, and the backup relay needs an update before it can pass admin requests on.";
    else if (kinds.has("identity")) message = "A relay answered, but not with your home server's key, so nothing was sent through it.";
    else message = "Can't reach your home server or a backup relay from this network. The panel keeps trying.";
    const diag = tries.map((t) => `${t.label}: ${REASONS[t.kind] || t.kind} (${secs(t.ms)})`).join(" · ") + ` · ${secs(now() - started)} in all`;
    return new AdminError(message, { offline: !dropped, dropped: !!dropped, diag, tries });
  }

  return {
    call,
    // This browser's device key, once it's approved: used to unlock each new connection.
    trust(deviceId, sign) { trusted = deviceId && sign ? { deviceId, sign } : null; },
    get trusted() { return !!trusted; },
    // Which way the last request went ("direct connection", "backup relay", ...).
    get path() { return lastPath; },
    get tries() { return lastTries; },
    get sealed() { return !!lastPath && lastPath !== "direct connection"; },
    reset() { sessions.clear(); badUntil.clear(); preferred = null; direct = { conn: null, nonce: null }; },
  };
}
