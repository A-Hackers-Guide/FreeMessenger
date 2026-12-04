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
//
// Every change carries a random request id (reqId). When the answer to one is
// lost on the way back, the very same request (same id) is sent again, any
// way that works, for a while: the home PC does it once and answers a repeat
// with the stored answer. Home PCs from before request ids don't say they
// know them ("reqIds" in their answers), so there a change that may already
// have happened (an announcement, an invite) is never sent twice.
//
// Everything it needs is passed in, so tests can drive it without a browser.

import * as FC from "./fwd-crypto.js";

const NO_RETRY = new Set(["invite", "announce", "restart-relay", "recovery-make", "backup", "unlock", "grant-admin"]);
const SLOW = new Set(["messages", "recent", "search", "file", "proxy-log", "overview", "security"]);
const NO_UNLOCK = new Set(["device-unlock", "request", "request-status", "unlock"]);
// Requests that only read: safe to send two ways at once.
const READ = new Set(["whoami", "overview", "messages", "recent", "search", "file", "proxy-log", "security", "reports", "settings", "announcements", "pc", "request-status"]);
const HEDGE_MS = 5000;     // a read the app's connection hasn't answered by then is sent sealed too
const SUSPECT_MS = 30e3;   // after the app's connection didn't answer at all, it's tried last for this long
const RIDE_OUT_MS = 12e3;  // nothing answered: tried again for this long before saying so
const RIDE_OUT_KINDS = new Set(["unreachable", "not-connected", "dropped", "session", "slow", "silent"]);
const READ_GIVE_UP_MS = 25e3; // a read: once every sealed way failed, the app's connection gets this long in all
const TRANSIENT = /^(offline|timeout|session|network|relay \d+)$/i;
const WRONG_RELAY = /only while the home server is on/i;
const BAD_FOR_MS = 60e3;
// A change whose answer was lost: sent again with its request id for this long.
const ONE_SHOT_MS = 45e3;
// The same change pressed again this soon after an unconfirmed try reuses its id
// (the home PC remembers ids for 10 minutes), so it still can't happen twice.
const UNSURE_KEEP_MS = 9 * 60e3;
// Reads and the unlock steps carry no request id; everything else changes something.
const NO_ID = new Set([...READ, "device-unlock", "request", "wait-events"]);
const WAIT_MS = 25e3;     // a held "anything new?" request (owner on a backup relay)

// 16 random bytes, base64url (22 characters).
export function newRequestId(rand) {
  const b = new Uint8Array(16);
  const fill = rand || (typeof crypto !== "undefined" && crypto.getRandomValues ? (a) => crypto.getRandomValues(a) : null);
  if (fill) fill(b);
  else for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256); // no WebCrypto at all: still unique enough for this
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export class AdminError extends Error {
  constructor(message, extra) {
    super(message);
    Object.assign(this, extra);
  }
}

const secs = (ms) => (ms / 1000).toFixed(1) + " s";

// The same request (same action, same details) while one is still on its
// way: the panel waits for that one instead of sending it again.
export function inflightKey(action, extra) {
  const norm = (v) => (v && typeof v === "object" && !Array.isArray(v)
    ? Object.keys(v).sort().reduce((o, k) => ((o[k] = norm(v[k])), o), {})
    : Array.isArray(v) ? v.map(norm) : v);
  return action + " " + JSON.stringify(norm(extra || {}));
}

// How long a fetched account list is shown without fetching it again.
export const FRESH_MS = 60e3;
export const freshEnough = (at, t) => !!at && t - at >= 0 && t - at < FRESH_MS;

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
  captive: "a Wi-Fi sign-in page answered instead",
  offline: "this device is offline",
  silent: "connected, but not answering",
};

export function createAdminLink(d) {
  const now = d.now || (() => Date.now());
  const sleep = d.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const waitDirectMs = d.waitDirectMs === undefined ? 4000 : d.waitDirectMs;
  const hedgeMs = d.hedgeMs === undefined ? HEDGE_MS : d.hedgeMs;
  const rideOutMs = d.rideOutMs === undefined ? RIDE_OUT_MS : d.rideOutMs;
  const giveUpMs = d.readGiveUpMs === undefined ? READ_GIVE_UP_MS : d.readGiveUpMs;
  const oneShotMs = d.oneShotMs === undefined ? ONE_SHOT_MS : d.oneShotMs;
  const fc = d.crypto || FC;
  const offlineNow = d.offline || (() => typeof navigator !== "undefined" && navigator.onLine === false);
  const sessions = new Map(); // target url -> sealed session
  const opening = new Map();  // target url -> promise of a session being opened
  const badUntil = new Map(); // target url -> time to skip it until
  let preferred = null;       // the sealed target that worked last
  let trusted = null;         // { deviceId, sign } once this browser is approved
  let direct = { conn: null, nonce: null };   // where device-unlock last worked on the app's connection
  let lastPath = null;
  let lastTries = [];
  let suspect = { conn: null, until: 0 };     // the app's connection, when it just failed to answer at all
  let repeatSafe = false;     // the home PC said it knows request ids
  const unsure = new Map();   // inflightKey -> { reqId, at }: changes whose answer never came
  const heard = (r) => { if (r && r.reqIds) repeatSafe = true; return r; };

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
          throw new AdminError(r.error, { kind: WRONG_RELAY.test(r.error) ? "not-connected" : r.error === "session" ? "session" : "dropped", sent: r.error !== "session", timedOut: r.error === "timeout" });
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
    } catch (e) {
      // A sign-in page answering for every site, or no network at all, isn't a block on this one way.
      const kind = e && e.captive ? "captive" : offlineNow() ? "offline" : "unreachable";
      throw new AdminError("network", { kind, sent: body.op === "call" && kind !== "captive" });
    }
    // "Already seen" means this very request got there before (a browser can send a
    // request again by itself when the connection closes before the answer).
    const seenBefore = body.op === "call" && !!r.data && r.data.fwd === "replay";
    if (!r.ok) throw new AdminError((r.data && r.data.error) || "relay " + r.status, { kind: failure(r), sent: seenBefore, status: r.status });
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

  // A failure while unlocking means the request itself was never sent, so
  // it's safe to try it another way even when it can't be repeated.
  async function unlockFirst(ch, timeout) {
    try {
      return await unlockOn(ch, Math.min(timeout, 20000));
    } catch (e) {
      if (e instanceof AdminError) e.sent = false;
      throw e;
    }
  }

  async function runOn(ch, msg, timeout) {
    if (trusted && !NO_UNLOCK.has(msg.action) && !ch.unlocked) {
      const u = heard(await unlockFirst(ch, timeout));
      if (!u.ok) return u;
    }
    let r = heard(await ch.send(msg, timeout));
    if (r.needApproval && trusted && !NO_UNLOCK.has(msg.action)) {
      // The home PC forgot this session (it restarted, or the session timed out): unlock again once.
      ch.unlocked = false;
      const u = heard(await unlockFirst(ch, timeout));
      if (!u.ok) return u;
      r = heard(await ch.send(msg, timeout));
    }
    if (msg.action === "unlock" && r.ok) ch.unlocked = true;
    if (msg.action === "device-unlock") ch.unlocked = !!r.ok;
    return r;
  }

  // ---------- the request ----------

  async function call(action, extra, opts) {
    const msg = Object.assign({ action }, extra);
    // A change gets a request id; pressed again after an unconfirmed try, the same one.
    const ukey = NO_ID.has(action) ? null : inflightKey(action, extra);
    if (ukey) {
      for (const [k, v] of unsure) if (now() - v.at > UNSURE_KEEP_MS) unsure.delete(k);
      msg.reqId = (unsure.get(ukey) || {}).reqId || newRequestId(d.random);
    }
    const timeout = (opts && opts.timeout) || (SLOW.has(action) ? 60000 : 20000);
    const tries = [];
    const started = now();
    const note = (label, kind, ms) => tries.push({ label, kind, ms });
    const done = (ch, r) => {
      lastPath = ch.label;
      lastTries = tries;
      if (ukey) unsure.delete(ukey);
      if (ch.target) { preferred = ch.target.url; badUntil.delete(ch.target.url); }
      return r;
    };
    // Safe to send again after it may have arrived: it changes nothing twice by
    // itself, or it has a request id the home PC knows.
    const canRepeat = () => !NO_RETRY.has(action) || (!!msg.reqId && repeatSafe);
    let lost = false;           // it went out at least once and no answer came back
    const read = READ.has(action);
    const sealedOk = fc.supported();
    let settled = false;        // a hedged read: the first answer wins, the other is ignored
    let waitingOn = null;       // the app's connection, while a request on it has no answer yet
    let gaveUp = null;          // a thrown failure (dropped / auth / banned) ends every way at once
    const stop = (e) => { gaveUp = gaveUp || e; return gaveUp; };

    // 1. The app's own connection to the home PC. If it's reconnecting, give it a moment.
    // Gives undefined when it's time to try the sealed ways instead.
    async function viaApp() {
      const app = d.conn();
      const reconnecting = !app || (!app.ready && d.isPrimaryConn(app));
      const sealedWays = sealedOk ? targets() : [];
      let c = directConn();
      if (!c && reconnecting) { warm(sealedWays); c = await waitDirect(waitDirectMs, sealedWays); }
      for (let attempt = 0; c && attempt < 2 && !settled && !gaveUp; attempt++) {
        const t0 = now();
        waitingOn = c;
        try {
          const r = await runOn(directChannel(c), msg, timeout);
          waitingOn = null;
          return settled ? undefined : done(directChannel(c), r);
        } catch (e) {
          waitingOn = null;
          if (!(e instanceof AdminError)) throw e;
          if (settled) return undefined;
          note("direct connection", e.kind, now() - t0);
          // No answer at all: the connection is probably dead without knowing it
          // yet. Have it check itself, and don't wait on it again for a while.
          const silent = e.timedOut || now() - t0 >= timeout * 0.9;
          if (silent) {
            suspect = { conn: c, until: now() + SUSPECT_MS };
            try { if (c.wake) c.wake(); } catch {}
          }
          if (e.sent) { lost = true; if (!canRepeat()) throw stop(lostFail()); }
          if (e.kind === "not-connected" || silent) break;
          warm(sealedWays);
          c = await waitDirect(waitDirectMs, sealedWays);
        }
      }
      if (!c) note("direct connection", "not-connected", 0);
      return undefined;
    }

    // 2 and 3. Sealed requests: straight to the home PC, then through each backup.
    async function viaSealed() {
      if (!sealedOk) return undefined;
      const list = targets();
      warm(list);
      for (let i = 0; i < list.length && !settled && !gaveUp; i++) {
        const t = list[i];
        const ch = sealedChannel(t);
        // Still opening (an address that doesn't answer)? Don't wait for it when a later way is ready.
        if (!sessions.has(t.url) && opening.has(t.url)) {
          const t0 = now();
          const later = list.slice(i + 1);
          while (opening.has(t.url) && !anyReady(later) && !settled) await sleep(50);
          if (!sessions.has(t.url) && opening.has(t.url)) { note(t.label, "unreachable", now() - t0); continue; }
        }
        for (let attempt = 0; attempt < 2 && !settled && !gaveUp; attempt++) {
          const t0 = now();
          try {
            const r = await runOn(ch, msg, timeout);
            return settled ? undefined : done(ch, r);
          } catch (e) {
            if (!(e instanceof AdminError)) throw e;
            if (settled) return undefined;
            note(t.label, e.kind, now() - t0);
            if (e.sent) { lost = true; if (!canRepeat()) throw stop(lostFail()); }
            if (e.kind === "auth" || e.kind === "banned") throw stop(fail(tries, started, {}));
            // A session the home PC no longer has: open a new one and try again.
            if (e.kind === "session" && attempt === 0) continue;
            if (e.kind === "slow" && attempt === 0) { await sleep(2000); continue; }
            badUntil.set(t.url, now() + BAD_FOR_MS);
            break;
          }
        }
      }
      return undefined;
    }

    // Gone out, no answer: remembered, so pressing it again soon reuses the id.
    function lostFail() {
      if (ukey) {
        unsure.set(ukey, { reqId: msg.reqId, at: now() });
        while (unsure.size > 50) unsure.delete(unsure.keys().next().value);
      }
      return fail(tries, started, { dropped: true, again: !!msg.reqId && repeatSafe });
    }

    // Nothing answered and nothing was sent: a network that drops out for a
    // few seconds (a train, a lift, flaky Wi-Fi) is waited out briefly. A
    // change that went out without an answer, with a request id the home PC
    // knows, is sent again (same id) for longer, whatever the failures.
    let r;
    for (;;) {
      const c0 = directConn();
      const doubtful = !!c0 && suspect.conn === c0 && now() < suspect.until;
      settled = false;
      waitingOn = null;
      if (read && sealedOk) {
        // Reading changes nothing, so a slow answer on the app's connection
        // doesn't hold things up: after a few seconds the sealed ways are tried
        // too, and the first answer is used.
        r = await hedge(viaApp, viaSealed, doubtful ? 0 : hedgeMs, () => { settled = true; }, () => Math.max(0, started + giveUpMs - now()));
        if (r === undefined && waitingOn) {
          // Every sealed way failed and the app's connection still hasn't answered: stop waiting on it.
          settled = true;
          note("direct connection", "silent", now() - started);
          suspect = { conn: waitingOn, until: now() + SUSPECT_MS };
          try { if (waitingOn.wake) waitingOn.wake(); } catch {}
        }
        // Answered another way while the app's connection still hasn't: it's in doubt, so
        // the next changes go the sealed way first instead of waiting on it.
        if (r !== undefined && lastPath !== "direct connection" && waitingOn && waitingOn === directConn()) {
          suspect = { conn: waitingOn, until: now() + SUSPECT_MS };
          try { if (waitingOn.wake) waitingOn.wake(); } catch {}
        }
      } else if (doubtful) {
        // The app's connection just failed to answer: the sealed ways first, it last.
        r = await viaSealed();
        if (r === undefined && !gaveUp) r = await viaApp();
      } else {
        r = await viaApp();
        if (r === undefined && !gaveUp) r = await viaSealed();
      }
      if (gaveUp) throw gaveUp;
      if (r !== undefined) break;
      if (lost) {
        if (now() - started >= oneShotMs) throw lostFail();
      } else {
        if (now() - started >= rideOutMs || offlineNow()) break;
        if (tries.some((t) => !RIDE_OUT_KINDS.has(t.kind))) break;
      }
      await sleep(2500);
    }
    if (r === undefined) {
      // Nothing answered. A Wi-Fi sign-in page in the way looks exactly like that from here.
      if (d.captive && !tries.some((t) => ["captive", "offline", "no-primary", "via-unreachable", "old-primary", "old-relay", "identity"].includes(t.kind))) {
        let cap = false;
        try { cap = await d.captive(); } catch {}
        if (cap) note("this network", "captive", 0);
      }
      throw fail(tries, started, {});
    }
    return r;
  }

  // Runs a, and b once a has failed or after `delay`; the first real answer
  // (not undefined) wins. Errors from either end both at once. Once b has
  // failed, a gets only `left()` ms more before it's given up on (undefined).
  function hedge(a, b, delay, win, rest) {
    return new Promise((resolve, reject) => {
      let left = 2;
      let bStarted = false;
      let timer = null;
      const finish = (r, fromB) => {
        if (r !== undefined) { win(); clearTimeout(timer); resolve(r); return; }
        if (--left === 0) { clearTimeout(timer); resolve(undefined); return; }
        if (fromB) { clearTimeout(timer); timer = setTimeout(() => resolve(undefined), rest()); }
        else startB();
      };
      const startB = () => {
        if (bStarted) return;
        bStarted = true;
        clearTimeout(timer);
        b().then((r) => finish(r, true), (e) => { clearTimeout(timer); reject(e); });
      };
      a().then(finish, (e) => { clearTimeout(timer); reject(e); });
      if (delay <= 0) startB(); else timer = setTimeout(startB, delay);
    });
  }

  function fail(tries, started, { dropped, again }) {
    lastTries = tries;
    lastPath = null;
    const kinds = new Set(tries.map((t) => t.kind));
    let message;
    if (dropped && again) message = `The connection dropped while doing that, and your home server's answer still hadn't come back after ${Math.round((now() - started) / 1000)} s, so it isn't known yet whether it happened. Do the same thing again within 10 minutes to find out: your home server won't do it twice.`;
    else if (dropped) message = "The connection dropped while doing that, so it may or may not have happened. Check, then try again if needed.";
    else if (kinds.has("banned")) message = "This account is banned on the home server.";
    else if (kinds.has("auth")) message = "The home server didn't accept this account's key. Restore your backup file on this browser.";
    else if (!fc.supported()) message = "This browser can't send sealed admin requests, and it isn't connected straight to your home server.";
    else if (kinds.has("offline") || (offlineNow() && !kinds.has("no-primary"))) message = "This device is offline. The panel opens by itself when the network is back.";
    else if (kinds.has("captive")) message = "This network is showing its own sign-in page (hotel, school or public Wi-Fi). Open any website in a new tab and sign in to the network; the panel then continues by itself.";
    else if (kinds.has("no-primary")) message = "Your home server is off or hasn't checked in for a few minutes. The panel opens by itself when it's back.";
    else if (kinds.has("via-unreachable") || kinds.has("old-primary")) message = "The backup relay is reachable but can't get through to your home server right now.";
    else if (kinds.has("old-relay")) message = "This network blocks your home server, and the backup relay needs an update before it can pass admin requests on.";
    else if (kinds.has("identity")) message = "A relay answered, but not with your home server's key, so nothing was sent through it.";
    else message = "Can't reach your home server or a backup relay from this network right now.";
    const diag = tries.map((t) => `${t.label}: ${REASONS[t.kind] || t.kind} (${secs(t.ms)})`).join(" · ") + ` · ${secs(now() - started)} in all`;
    return new AdminError(message, { offline: !dropped, dropped: !!dropped, again: !!(dropped && again), diag, tries });
  }

  // Owner on a backup relay: one held sealed request that comes back as soon as
  // there's a notice for this account (or after `ms`), so an access request shows
  // up in about a second. "ok": waited (notices went to onEvent). "old": this
  // home PC can't hold requests (ask now and then instead). "failed": no way through.
  async function waitEvents(ms) {
    if (!fc.supported()) return "failed";
    const t = targets().find((x) => sessions.has(x.url) && (badUntil.get(x.url) || 0) <= now());
    if (!t) return "failed";
    try {
      const r = await sealedChannel(t).send({ action: "wait-events", ms: ms || WAIT_MS }, (ms || WAIT_MS) + 15000);
      return r && r.waited ? "ok" : "old";
    } catch (e) {
      if (!(e instanceof AdminError)) throw e;
      return "failed";
    }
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
    // The home PC said a change can safely be sent again with its request id.
    get repeatSafe() { return repeatSafe; },
    waitEvents,
    reset() { sessions.clear(); badUntil.clear(); preferred = null; direct = { conn: null, nonce: null }; },
  };
}
