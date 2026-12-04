// Watch together / listen along (fcsync.js + its wiring in app.js): the
// messenger's half of FreeCore's fc-sync sessions (INTEGRATION.md,
// "Ephemeral sync"). Messages cross two trust boundaries (another tab on this
// site, and other people in the chat), so:
//   1. validateSync here agrees with FreeCore's (core/messenger.js) on the
//      hostile vectors and a 20,000-case fuzz from FreeCore's own tests;
//   2. the relay only passes messages for a session bound to the open chat,
//      drops a crafted `host`, keeps to its rate limits, answers the app with
//      ready / waiting / ended, ends on silence, leave, End and closed chats;
//   3. FreeCore's real startSync / joinSync / syncMedia on two "devices",
//      each with this relay, joined by a jittery chat: the players stay in step;
//   4. app.js: Join asks first, fc-sync is ephemeral and never stored, shown,
//      notified or listed.
//   node --test tests/fcsync.test.mjs
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import * as S from "../fcsync.js";
import * as Fc from "../fccard.js";

const coreUrl = new URL("../../../FreeCore/core/messenger.js", import.meta.url);
const haveCore = existsSync(fileURLToPath(coreUrl));
const M = haveCore ? await import(coreUrl.href) : null;
const withCore = haveCore ? test : test.skip;

const NOW = 1_765_000_000_000;
const SID = "AbCdEfGhIjKlMnOpQrStUv";
const good = { v: 1, type: "state", sid: SID, app: "video", from: "peer_ABC123", seq: 7, at: NOW, host: true, t: 12.5, playing: true, rate: 1 };
const liveVideo = { v: 1, app: "video", kind: "watch", title: "Night of the Living Dead", subtitle: "Watch together, live", route: "#/watch/archive/night_of_the_living_dead?t=0&sync=" + SID, data: { sync: SID, live: true } };
const liveMusic = { v: 1, app: "music", kind: "listen", title: "Kind of Blue", route: "#/album/abc?sync=" + SID + "&track=2", data: { sync: SID, live: true } };

function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/* ------------------------------------------------------------- 1. schema */

function hostile() {
  return [
    null, undefined, 0, "", "null", "[]", [], "{", true,
    { ...good, v: 2 }, { ...good, v: "1" },
    { ...good, type: "relay" }, { ...good, type: "STATE" }, { ...good, type: "ping" },
    { ...good, sid: "short" }, { ...good, sid: SID + "x".repeat(20) }, { ...good, sid: "AbCdEfGh/jKlMnOpQrStUv" }, { ...good, sid: 12345678901234567 },
    { ...good, app: "messenger" }, { ...good, app: "maps" }, { ...good, app: ["video"] },
    { ...good, from: "a" }, { ...good, from: "has space1" }, { ...good, from: null },
    { ...good, seq: -1 }, { ...good, seq: 1.5 }, { ...good, seq: "7" }, { ...good, seq: 2 ** 53 }, { ...good, seq: NaN },
    { ...good, at: NaN }, { ...good, at: Infinity }, { ...good, at: "1765000000000" }, { ...good, at: 5 }, { ...good, at: 1e15 },
    { ...good, at: NOW - S.SYNC_LIMITS.skewMs - 1 }, { ...good, at: NOW + S.SYNC_LIMITS.skewMs + 1 },
    { ...good, host: "true" }, { ...good, host: 1 },
    { ...good, t: -0.1 }, { ...good, t: 1e8 }, { ...good, t: NaN }, { ...good, t: "1" }, { ...good, t: null },
    { ...good, playing: "yes" }, { ...good, playing: 1 }, { ...good, playing: undefined },
    { ...good, rate: 0.2 }, { ...good, rate: 4.01 }, { ...good, rate: 0 }, { ...good, rate: -1 }, { ...good, rate: Infinity }, { ...good, rate: "1" },
    { ...good, track: -1 }, { ...good, track: 1.5 }, { ...good, track: 10000 }, { ...good, track: "2" },
    { ...good, extra: 1 }, { ...good, constructor: 1 }, { ...good, toString: "x" }, { ...good, prototype: {} }, { ...good, username: "alice" }, { ...good, text: "hi" },
    JSON.parse('{"__proto__":{"polluted":1},"v":1,"type":"state","sid":"' + SID + '","app":"video","from":"peer_ABC123","seq":7,"at":' + NOW + ',"t":1,"playing":true,"rate":1}'),
    '{"__proto__":{"polluted":1},"v":1,"type":"leave","sid":"' + SID + '","app":"video","from":"peer_ABC123","seq":7,"at":' + NOW + "}",
    { v: 1, type: "join", sid: SID, app: "video", from: "abcdefgh", seq: 1, at: NOW, t: 1 },
    { v: 1, type: "hello", sid: SID, app: "video", from: "abcdefgh", seq: 1, at: NOW, route: "javascript:alert(1)" },
    { v: 1, type: "hello", sid: SID, app: "video", from: "abcdefgh", seq: 1, at: NOW, route: "#//evil.example/" },
    { v: 1, type: "hello", sid: SID, app: "video", from: "abcdefgh", seq: 1, at: NOW, item: "<script>" },
    { v: 1, type: "hello", sid: SID, app: "video", from: "abcdefgh", seq: 1, at: NOW, item: "x".repeat(201) },
    { ...good, pad: "x".repeat(2000) }, JSON.stringify({ ...good }) + " ".repeat(S.SYNC_LIMITS.raw),
  ];
}

test("validateSync: valid messages pass and come back as fresh copies", () => {
  const m = S.validateSync(good, { now: NOW });
  assert.deepEqual(m, good);
  assert.notEqual(m, good);
  assert.deepEqual(S.validateSync(JSON.stringify(good), { now: NOW }), good);
  const hello = { v: 1, type: "hello", sid: SID, app: "music", from: "abcdefgh", seq: 0, at: NOW, item: "album/foo_bar", route: "#/album/foo_bar?sync=" + SID };
  assert.deepEqual(S.validateSync(hello), { ...hello, host: false });
  for (const type of ["join", "leave"]) assert.ok(S.validateSync({ v: 1, type, sid: SID, app: "video", from: "abcdefgh", seq: 1, at: NOW }));
  assert.equal(S.validateSync({ ...good, track: 3 }).track, 3);
});

test("validateSync: every hostile variant is refused, never thrown", () => {
  for (const b of hostile()) assert.equal(S.validateSync(b, { now: NOW }), null, JSON.stringify(b)?.slice(0, 160));
  const cyc = { ...good }; cyc.self = cyc;
  assert.equal(S.validateSync(cyc), null);
  assert.equal(S.validateSync({ ...good, t: 10n }), null);
  assert.equal(S.validateSync({ get v() { throw new Error("boom"); } }), null);
  assert.equal({}.polluted, undefined);
});

function fuzzCases(n, seed) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const junk = () => pick([undefined, null, NaN, -Infinity, Infinity, -1, 0, 0.1, 0.25, 4, 4.0001, 1e7, 1e7 + 1, 2 ** 53, -0, "", "x", "1", " 1", true, false, [], [1], {}, { a: 1 },
    "\u0000", "‮", "__proto__", "constructor", "x".repeat(300), SID, "abcdefgh", NOW, NOW + 1e9, "#/album/x", "javascript:x"]);
  const keys = ["v", "type", "sid", "app", "from", "seq", "at", "host", "t", "playing", "rate", "track", "item", "route", "__proto__", "constructor", "x", "toString", "valueOf", "hasOwnProperty"];
  const bases = [good, { ...good, track: 2 }, { v: 1, type: "hello", sid: SID, app: "music", from: "abcdefgh", seq: 1, at: NOW, host: true, item: "album/x", route: "#/album/x" },
    { v: 1, type: "join", sid: SID, app: "video", from: "abcdefgh", seq: 1, at: NOW }, { v: 1, type: "leave", sid: SID, app: "music", from: "abcdefgh", seq: 9, at: NOW }];
  const out = [];
  for (let i = 0; i < n; i++) {
    const o = JSON.parse(JSON.stringify(pick(bases)));
    const k = 1 + Math.floor(r() * 3);
    for (let j = 0; j < k; j++) {
      const key = pick(keys);
      if (r() < 0.2) delete o[key];
      else if (key === "__proto__") Object.defineProperty(o, "__proto__", { value: junk(), enumerable: true, configurable: true, writable: true });
      else o[key] = junk();
    }
    out.push(r() < 0.5 ? o : JSON.stringify(o));
  }
  return out;
}

withCore("validateSync / validateRelay: the same answers as FreeCore's on hostile vectors and 20,000 fuzz cases", () => {
  let passed = 0;
  for (const x of hostile().concat([good, { ...good, track: 4 }], fuzzCases(20000, 1234))) {
    const a = S.validateSync(x, { now: NOW }), b = M.validateSync(x, { now: NOW });
    assert.deepEqual(a, b, typeof x === "string" ? x.slice(0, 160) : JSON.stringify(x)?.slice(0, 160));
    if (a) {
      passed++;
      assert.equal(Object.getPrototypeOf(a), Object.prototype);
      assert.ok(JSON.stringify(a).length <= S.SYNC_LIMITS.raw);
    }
  }
  assert.ok(passed > 200, `some cases stay valid (${passed})`);
  for (const k of ["SYNC_CHANNEL", "SYNC_VERSION"]) assert.equal(S[k], M[k]);
  assert.deepEqual([...S.SYNC_APPS], [...M.SYNC_APPS]);
  assert.deepEqual([...S.SYNC_TYPES], [...M.SYNC_TYPES]);
  assert.deepEqual([...S.RELAY_STATUSES], [...M.RELAY_STATUSES]);
  assert.equal(String(S.SYNC_ID_RE), String(M.SYNC_ID_RE));
  for (const k of ["raw", "tMax", "rateMin", "rateMax", "trackMax", "skewMs"]) assert.equal(S.SYNC_LIMITS[k], M.SYNC_LIMITS[k], k);
  const relays = [{ v: 1, type: "relay", sid: SID, app: "video", status: "ready" }, { v: 1, type: "relay", sid: SID, app: "music", status: "ended" },
    { v: 1, type: "relay", sid: SID, app: "video", status: "live" }, { v: 1, type: "relay", sid: SID, app: "video", status: "ready", x: 1 }, { v: 2, type: "relay", sid: SID, app: "video", status: "ready" }, null, "x"];
  for (const r of relays) assert.deepEqual(S.validateRelay(r), M.validateRelay(r));
});

withCore("live cards: what FreeVideo / FreeMusic make is recognised; nothing else is", () => {
  assert.deepEqual(S.liveCard(liveVideo), { sid: SID, app: "video", card: Fc.validateCard(liveVideo) });
  assert.equal(S.liveCard(liveMusic).app, "music");
  // FreeCore's own card for a live session validates here too.
  assert.ok(S.liveCard(M.validateCard(liveVideo)));
  for (const bad of [
    { ...liveVideo, app: "maps" }, { ...liveVideo, app: "games" },
    { ...liveVideo, data: { sync: "short", live: true } }, { ...liveVideo, data: { sync: SID + "/x" } }, { ...liveVideo, data: { live: true } }, { ...liveVideo, data: undefined },
    { ...liveVideo, data: { sync: 12345678901234567890 } }, { ...liveVideo, route: "javascript:alert(1)" }, { ...liveVideo, title: "" },
    JSON.stringify(liveVideo), null, "x", [liveVideo],
  ]) assert.equal(S.liveCard(bad), null, JSON.stringify(bad)?.slice(0, 120));
  assert.equal(S.joinLabel("video"), "Watch together");
  assert.equal(S.joinLabel("music"), "Listen along");
});

test("chat payloads: exactly { kind, app, sid, m } (plus a group id), at most 1.5 KB", () => {
  const p = { kind: "fc-sync", app: "video", sid: SID, m: good };
  assert.deepEqual(S.cleanSyncPayload(p), { app: "video", sid: SID, m: good });
  assert.ok(S.cleanSyncPayload({ ...p, gid: "0f0e0d0c-0b0a-4908-8706-050403020100" }));
  for (const bad of [{ ...p, kind: "loft" }, { ...p, app: "games" }, { ...p, app: ["maps"] }, { ...p, sid: "x" }, { ...p, m: "{}" }, { ...p, m: [good] }, { ...p, text: "hi" },
    { ...p, from: "alice" }, { ...p, mid: "x" }, { ...p, m: { ...good, pad: "x".repeat(1600) } }, null, [p], "x",
    JSON.parse('{"kind":"fc-sync","app":"video","sid":"' + SID + '","m":{},"__proto__":{"x":1}}')]) assert.equal(S.cleanSyncPayload(bad), null);
});

/* ------------------------------------------------------- 2. the relay */

function clock0(start = NOW) {
  let now = start, id = 0;
  const timers = new Map();
  const add = (f, ms, every) => { const k = ++id; timers.set(k, { f, at: now + Math.max(0, ms | 0), every }); return k; };
  return {
    now: () => now,
    setTimeout: (f, ms) => add(f, ms, 0), clearTimeout: (k) => timers.delete(k),
    setInterval: (f, ms) => add(f, ms, Math.max(1, ms | 0)), clearInterval: (k) => timers.delete(k),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let next = null;
        for (const [k, t] of timers) if (t.at <= end && (!next || t.at < next[1].at || (t.at === next[1].at && k < next[0]))) next = [k, t];
        if (!next) break;
        const [k, t] = next;
        now = t.at;
        if (t.every) t.at += t.every; else timers.delete(k);
        t.f();
      }
      now = end;
    },
  };
}
// BroadcastChannel stand-in: one group per device.
function channelGroup(clock) {
  const chans = new Set();
  class BC {
    constructor(name) { this.name = name; this.onmessage = null; chans.add(this); }
    postMessage(d) {
      const data = structuredClone(d);
      for (const c of chans) if (c !== this && c.name === this.name) clock.setTimeout(() => { if (chans.has(c) && c.onmessage) c.onmessage({ data: structuredClone(data) }); }, 0);
    }
    close() { chans.delete(this); }
  }
  return (name) => new BC(name);
}
function memStorage() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), dump: () => [...m.values()].join("\n") }; }

// One device: a relay plus a "tab" on its channel that records what the relay posts.
function device({ open = "alice", ok = () => true, storage = null, pack } = {}) {
  const clock = clock0();
  const ch = channelGroup(clock);
  const sent = [];
  const st = { open };
  const relay = S.syncRelay({ channel: ch("fc-sync"), send: (chat, p) => sent.push({ chat, p: structuredClone(p) }), openChat: () => st.open,
    chatOk: ok, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, storage, pack });
  const tab = ch("fc-sync");
  const got = [];
  tab.onmessage = (e) => got.push(e.data);
  const app = (m) => { tab.postMessage(m); clock.advance(1); };
  return { clock, relay, tab, got, sent, st, app, relays: () => got.filter((x) => x.type === "relay") };
}
let seqN = 0;
const msg = (type, extra = {}, from = "apptab_1", sid = SID, app = "video") => ({ v: 1, type, sid, app, from, seq: ++seqN, at: NOW, host: false, ...extra });
const state = (extra = {}, from) => msg("state", { t: 10, playing: true, rate: 1, ...extra }, from);

test("relay: an unbound session gets 'waiting' and nothing goes to any chat", () => {
  const d = device();
  d.app(msg("hello"));
  d.app(msg("join"));
  d.app(state());
  assert.deepEqual(d.relays().map((r) => r.status), ["waiting", "waiting"]);
  assert.deepEqual(d.relays()[0], { v: 1, type: "relay", sid: SID, app: "video", status: "waiting" });
  assert.equal(d.sent.length, 0);
  // Invalid messages from the app tab: ignored completely.
  for (const b of hostile()) d.app(b);
  assert.equal(d.relays().length, 2);
});

test("relay: the host binds on Send; only the open chat gets the app's messages, as the validated copy", () => {
  const d = device();
  assert.equal(d.relay.bindHost(liveVideo, "alice") && d.relay.bound(SID).role, "host");
  d.clock.advance(1);
  assert.equal(d.relays().at(-1).status, "ready");
  const h = msg("hello", { host: true, item: "album/abc" });
  d.app(h);
  d.app(state({ host: true }));
  assert.equal(d.relays().at(-1).status, "ready");
  assert.equal(d.sent.length, 2);
  assert.deepEqual(d.sent[0], { chat: "alice", p: { kind: "fc-sync", app: "video", sid: SID, m: h } });
  for (const s of d.sent) {
    assert.deepEqual(Object.keys(s.p).sort(), ["app", "kind", "m", "sid"]);
    assert.equal(s.p.kind, "fc-sync");
    assert.deepEqual(s.p.m, S.validateSync(s.p.m)); // exactly the clean message, nothing added
    assert.ok(!JSON.stringify(s.p).includes("alice"), "no username in the payload");
  }
  // A card that isn't live, or a missing chat, binds nothing.
  assert.equal(d.relay.bindHost({ ...liveVideo, data: {} }, "alice"), null);
  assert.equal(d.relay.bindHost(liveVideo, ""), null);
  assert.equal(d.relay.bindGuest(liveVideo, "alice"), null, "a guest needs the host member");
});

test("relay: switching chats drops both ways and says 'waiting'; switching back says 'ready'", () => {
  const d = device();
  d.relay.bindHost(liveVideo, "alice");
  d.st.open = "bob";
  d.relay.chatChanged();
  d.clock.advance(1);
  assert.equal(d.relays().at(-1).status, "waiting");
  d.app(msg("hello", { host: true }));
  d.app(state({ host: true }));
  assert.equal(d.relays().at(-1).status, "waiting");
  assert.equal(d.sent.length, 0, "nothing sent while another chat is open");
  const before = d.got.length;
  assert.equal(d.relay.fromChat("alice", "alice", { kind: "fc-sync", app: "video", sid: SID, m: state({}, "guesttab1") }), false);
  d.clock.advance(1);
  assert.equal(d.got.length, before, "nothing from the chat either");
  d.st.open = null; // no chat open
  d.relay.chatChanged();
  assert.equal(d.relay.fromChat("alice", "alice", { kind: "fc-sync", app: "video", sid: SID, m: state({}, "guesttab1") }), false);
  d.st.open = "alice";
  d.relay.chatChanged();
  d.clock.advance(1);
  assert.equal(d.relays().at(-1).status, "ready");
  d.app(state({ host: true }));
  assert.equal(d.sent.length, 1);
  assert.equal(d.relay.size, 1, "switching chats is not an end");
});

test("relay: from the chat only for a bound session, in its own chat, matching sid and app", () => {
  const d = device();
  d.relay.bindHost(liveVideo, "alice");
  const p = (m, extra = {}) => ({ kind: "fc-sync", app: "video", sid: SID, m, ...extra });
  assert.equal(d.relay.fromChat("alice", "alice", p(state({}, "guesttab1"))), true);
  assert.equal(d.relay.fromChat("carol", "carol", p(state({}, "guesttab1"))), false, "another chat");
  assert.equal(d.relay.fromChat("alice", "alice", p({ ...state({}, "guesttab1"), sid: "ZZZZZZZZZZZZZZZZZZZZZZ" })), false, "m.sid differs");
  assert.equal(d.relay.fromChat("alice", "alice", p(msg("state", { t: 1, playing: true, rate: 1 }, "guesttab1", SID, "music"))), false, "m.app differs");
  assert.equal(d.relay.fromChat("alice", "alice", { kind: "fc-sync", app: "music", sid: SID, m: msg("join", {}, "guesttab1", SID, "music") }), false, "not the bound app");
  assert.equal(d.relay.fromChat("alice", "alice", p(state({}, "guesttab1"), { text: "hi" })), false, "extra keys");
  assert.equal(d.relay.fromChat("alice", "alice", p({ ...state({}, "guesttab1"), extra: 1 })), false, "bad m");
  assert.equal(d.relay.fromChat("alice", "alice", { kind: "fc-sync", app: "video", sid: "ZZZZZZZZZZZZZZZZZZZZZZ", m: { ...state({}, "guesttab1"), sid: "ZZZZZZZZZZZZZZZZZZZZZZ" } }), false, "unbound sid");
  for (const b of hostile()) assert.equal(d.relay.fromChat("alice", "alice", p(b)), false);
  d.clock.advance(1);
  const fromChat = d.got.filter((x) => x.type !== "relay");
  assert.equal(fromChat.length, 1);
  assert.deepEqual(fromChat[0], S.validateSync(fromChat[0]));
});

test("relay: host:true only from the card's sender on a guest; never from the chat on the host", () => {
  // Guest in a group: bob sent the card.
  const g = device({ open: "g:grp" });
  g.relay.bindGuest(liveVideo, "g:grp", "bob");
  const p = (m) => ({ kind: "fc-sync", app: "video", sid: SID, m, gid: "x" });
  assert.equal(g.relay.fromChat("g:grp", "bob", p(state({ host: true }, "hosttab_1"))), true, "the host");
  assert.equal(g.relay.fromChat("g:grp", "mallory", p(state({ host: true }, "fakehost1"))), false, "a crafted host");
  assert.equal(g.relay.fromChat("g:grp", "carol", p(state({}, "guesttab2"))), true, "another guest's request");
  // The guest's own app tab never speaks as host.
  g.relay.fromApp(msg("hello", { host: true }, "mytab_001"));
  g.relay.fromApp(state({}, "mytab_001"));
  assert.equal(g.sent.length, 1);
  assert.equal(g.sent[0].p.m.host, false);
  // Host side: nobody in the chat is the host.
  const h = device();
  h.relay.bindHost(liveVideo, "alice");
  assert.equal(h.relay.fromChat("alice", "alice", { kind: "fc-sync", app: "video", sid: SID, m: state({ host: true }, "fakehost1") }), false);
  assert.equal(h.relay.fromChat("alice", "alice", { kind: "fc-sync", app: "video", sid: SID, m: msg("join", {}, "guesttab1") }), true);
});

test("relay: rate limits: ≤ 10/s to the chat (the newest state waits), ≤ 30/s per sender and ≤ 60/s per chat from it", () => {
  const d = device();
  d.relay.bindHost(liveVideo, "alice");
  for (let i = 0; i < 25; i++) d.relay.fromApp(state({ host: true, t: i }));
  assert.equal(d.sent.length, 10);
  d.clock.advance(1100);
  assert.equal(d.sent.length, 11, "only the newest of the excess, once there's room");
  assert.equal(d.sent.at(-1).p.m.t, 24);
  // From the chat, a group of three senders.
  const g = device({ open: "g:grp" });
  g.relay.bindGuest(liveVideo, "g:grp", "bob");
  const p = (from) => ({ kind: "fc-sync", app: "video", sid: SID, m: state({}, from) });
  let ok = 0;
  for (let i = 0; i < 50; i++) if (g.relay.fromChat("g:grp", "carol", p("carol_tab"))) ok++;
  assert.equal(ok, 30, "per sender");
  for (let i = 0; i < 50; i++) if (g.relay.fromChat("g:grp", "dave", p("dave_tab1"))) ok++;
  assert.equal(ok, 60, "per chat");
  for (let i = 0; i < 5; i++) if (g.relay.fromChat("g:grp", "erin", p("erin_tab1"))) ok++;
  assert.equal(ok, 60);
  g.clock.advance(1001);
  assert.equal(g.relay.fromChat("g:grp", "erin", p("erin_tab1")), true, "a second later there's room again");
});

test("relay: ends on 30 s of silence, a leave from the app, the host's leave, End, a closed chat and sign-out", () => {
  // Silence: the app tab spoke, then went quiet.
  let d = device();
  d.relay.bindHost(liveVideo, "alice");
  d.app(msg("hello", { host: true }));
  d.clock.advance(29000); d.relay.tick();
  assert.equal(d.relay.size, 1);
  d.app(msg("hello", { host: true }));
  d.clock.advance(30500); d.relay.tick(); d.clock.advance(1);
  assert.equal(d.relay.size, 0);
  assert.equal(d.relays().at(-1).status, "ended");
  // A guest who hasn't tapped Join in the app yet has longer.
  d = device();
  d.relay.bindGuest(liveVideo, "alice", "alice");
  d.clock.advance(5 * 60e3); d.relay.tick();
  assert.equal(d.relay.size, 1);
  d.clock.advance(6 * 60e3); d.relay.tick();
  assert.equal(d.relay.size, 0);
  // A leave from the app tab: relayed, then ended.
  d = device();
  d.relay.bindHost(liveVideo, "alice");
  d.app(msg("hello", { host: true }, "apptab_9"));
  d.app(msg("leave", { host: true }, "apptab_9"));
  assert.equal(d.sent.at(-1).p.m.type, "leave");
  assert.equal(d.relay.size, 0);
  d.clock.advance(1);
  assert.equal(d.relays().at(-1).status, "ended");
  // The host's leave from the chat ends a guest's session; a guest's doesn't end the host's.
  d = device();
  d.relay.bindGuest(liveVideo, "alice", "alice");
  d.relay.fromChat("alice", "alice", { kind: "fc-sync", app: "video", sid: SID, m: msg("leave", { host: true }, "hosttab_1") });
  assert.equal(d.relay.size, 0);
  d = device();
  d.relay.bindHost(liveVideo, "alice");
  d.relay.fromChat("alice", "alice", { kind: "fc-sync", app: "video", sid: SID, m: msg("leave", {}, "guesttab1") });
  assert.equal(d.relay.size, 1);
  // End (the strip): the chat hears a leave from this side's app id, the app hears "ended".
  d.app(msg("hello", { host: true }, "apptab_7"));
  const lastSeq = d.sent.at(-1).p.m.seq;
  d.relay.end(SID, { tellChat: true });
  const leave = d.sent.at(-1).p.m;
  assert.deepEqual({ type: leave.type, from: leave.from, host: leave.host }, { type: "leave", from: "apptab_7", host: true });
  assert.ok(leave.seq > lastSeq);
  d.clock.advance(1);
  assert.equal(d.relays().at(-1).status, "ended");
  // The chat closed for good (left, deleted, blocked).
  let alive = true;
  d = device({ ok: () => alive });
  d.relay.bindHost(liveVideo, "alice");
  alive = false;
  d.relay.tick();
  assert.equal(d.relay.size, 0);
  // Sign-out.
  d = device();
  d.relay.bindHost(liveVideo, "alice");
  d.relay.endAll();
  assert.equal(d.relay.size, 0);
});

test("relay: another messenger tab already relaying this session isn't contradicted", () => {
  const d = device();
  d.tab.postMessage({ v: 1, type: "relay", sid: SID, app: "video", status: "ready" }); // "another messenger tab"
  d.clock.advance(1);
  const n = d.relays().length;
  d.app(msg("hello", { host: true }));
  assert.equal(d.relays().length, n, "no 'waiting' from this (unbound) tab");
  d.clock.advance(13000);
  d.app(msg("hello", { host: true }));
  assert.equal(d.relays().at(-1).status, "waiting", "once the other tab has gone quiet, this one answers again");
});

test("relay: bindings survive a reload of this tab via sessionStorage, written without usernames", () => {
  const storage = memStorage();
  const pack = { chat: (id) => "tok_" + id.length + "_ABCDEFGH", unchat: (t) => (t === "tok_7_ABCDEFGH" ? "g:group" : null), member: (chat, n) => (n === "bob" ? "1" : null), unmember: (chat, x) => (x === "1" ? "bob" : null) };
  let d = device({ open: "g:group", storage, pack });
  d.relay.bindGuest(liveVideo, "g:group", "bob");
  assert.ok(!/bob|group|alice/.test(storage.dump()), storage.dump());
  d = device({ open: "g:group", storage, pack });
  assert.deepEqual(d.relay.bound(SID), { sid: SID, app: "video", chat: "g:group", role: "guest", hostMember: "bob" });
  d.relay.endAll();
  assert.equal(storage.dump(), "");
  // Junk in storage is ignored.
  storage.setItem("fc-sync.bindings", '[{"sid":"x"},{"sid":"' + SID + '","app":"video","chat":"tok_7_ABCDEFGH","role":"host","since":1}, 5, null]');
  d = device({ open: "g:group", storage, pack });
  assert.equal(d.relay.size, 0);
});

/* ---------------------- 3. FreeCore's real sessions through two relays */

function fakeMedia(clock, { clockError = 0, seekLatency = 0.12, duration = 600 } = {}) {
  let base = 0, anchor = clock.now(), playing = false, rate = 1, stallUntil = 0;
  const events = new Set();
  const pos = () => {
    if (!playing) return base;
    const from = Math.max(anchor, stallUntil);
    return Math.min(duration, base + Math.max(0, clock.now() - from) / 1000 * rate * (1 + clockError));
  };
  const rebase = () => { base = pos(); anchor = Math.max(clock.now(), stallUntil); };
  const fire = (k) => clock.setTimeout(() => { for (const f of events) f(k); }, 0);
  return {
    get: () => ({ t: pos(), playing, rate }),
    play() { if (playing) return; rebase(); playing = true; anchor = clock.now(); fire("play"); },
    pause() { if (!playing) return; base = pos(); playing = false; fire("pause"); },
    seek(t) { base = Math.max(0, Math.min(duration, t)); anchor = clock.now(); stallUntil = clock.now() + seekLatency * 1000; fire("seek"); },
    setRate(r) { rebase(); rate = r; fire("rate"); },
    duration: () => duration,
    onEvent(cb) { events.add(cb); return () => events.delete(cb); },
  };
}

withCore("FreeCore's startSync / joinSync / syncMedia through two of these relays and a jittery chat stay within 0.5 s", () => {
  const clock = clock0();
  const r = rng(7);
  const A = channelGroup(clock), B = channelGroup(clock);
  const open = { a: "bob", b: "alice" };
  let relayA = null, relayB = null, chatMsgs = 0;
  const chat = (toRelay, chatId, sender) => (c, p) => { chatMsgs++; const copy = structuredClone(p); clock.setTimeout(() => toRelay().fromChat(chatId, sender, copy), Math.floor(r() * 500)); };
  const opts = (ch, side) => ({ channel: ch("fc-sync"), openChat: () => open[side], now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  relayA = S.syncRelay({ ...opts(A, "a"), send: chat(() => relayB, "alice", "alice") }); // alice's device; her chat with bob is "bob"
  relayB = S.syncRelay({ ...opts(B, "b"), send: chat(() => relayA, "bob", "bob") });     // bob's device; his chat with alice is "alice"
  const tick = clock.setInterval(() => { relayA.tick(); relayB.tick(); }, 1000);

  const hostMedia = fakeMedia(clock, { clockError: +0.002 });
  const guestMedia = fakeMedia(clock, { clockError: -0.004 });
  const host = M.startSync({ app: "video", item: "archive/fc_test", route: "#/watch/archive/fc_test" }, { channel: A, clock });
  const card = { ...liveVideo, route: "#/watch/archive/fc_test?t=0&sync=" + host.id, data: { sync: host.id, live: true } };
  clock.advance(2000);
  assert.equal(host.status, "waiting", "the messenger is there but the card isn't sent yet");
  relayA.bindHost(card, "bob"); // alice taps Send in her chat with bob
  const hb = M.syncMedia(host, hostMedia, { clock });
  clock.advance(6000);
  assert.equal(host.status, "live");
  hostMedia.seek(30); hostMedia.play();
  clock.advance(4000);
  // Bob taps Join (and confirms) on alice's card; FreeVideo opens and he taps Join there.
  relayB.bindGuest(card, "alice", "alice");
  const guest = M.joinSync(M.syncIdFrom(card.route), { app: "video", item: "archive/fc_test" }, { channel: B, clock });
  const gb = M.syncMedia(guest, guestMedia, { clock });
  clock.advance(3000);
  assert.equal(guest.status, "live");

  const actions = [];
  const at = (sec, f) => actions.push({ at: clock.now() + sec * 1000, f });
  at(5, () => hostMedia.pause());
  at(8, () => hostMedia.play());
  at(13, () => hostMedia.seek(120));
  at(20, () => hostMedia.setRate(1.5));
  at(28, () => guestMedia.pause());
  at(33, () => guestMedia.play());
  at(39, () => guestMedia.seek(300));
  at(45, () => hostMedia.setRate(1));
  const start = clock.now(), END = start + 60000;
  let maxSteady = 0, samples = 0, last = start;
  while (clock.now() < END) {
    while (actions.length && actions[0].at <= clock.now()) { actions.shift().f(); last = clock.now(); }
    clock.advance(100);
    const h = hostMedia.get(), g = guestMedia.get();
    if (clock.now() - last >= 3000) { samples++; maxSteady = Math.max(maxSteady, Math.abs(h.t - g.t)); assert.equal(h.playing, g.playing); }
  }
  assert.ok(samples > 200);
  assert.ok(maxSteady <= 0.5, `steady-state drift ${maxSteady}`);
  assert.ok(hostMedia.get().t > 300, "the guest's seek request reached the host");
  assert.ok(chatMsgs / 75 < 5, `chat traffic ${chatMsgs} messages`);

  // Bob switches to another chat: his app hears "waiting"; switching back: "live" again.
  open.b = "carol"; relayB.chatChanged();
  clock.advance(1000);
  assert.equal(guest.status, "waiting");
  open.b = "alice"; relayB.chatChanged();
  clock.advance(6000);
  assert.equal(guest.status, "live");
  // Alice taps End: her FreeVideo ends, and so does Bob's (the host's leave).
  relayA.end(host.id, { tellChat: true });
  clock.advance(2000);
  assert.equal(host.status, "ended");
  assert.equal(guest.status, "ended");
  assert.equal(relayB.size, 0);
  console.log(`  steady-state max drift ${maxSteady.toFixed(3)} s over ${samples} samples; ${chatMsgs} chat messages; jitter ≤ 500 ms`);
  hb.stop(); gb.stop(); clock.clearInterval(tick);
});

/* -------------------------------------------------------- 4. app.js */

const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const fn = (name) => {
  const i = app.search(new RegExp("\\n(async )?function " + name + "\\("));
  assert.ok(i !== -1, name + " not found");
  return app.slice(i, app.indexOf("\n}\n", i) + 2);
};

test("app.js: fc-sync is ephemeral both ways and never stored, shown, notified or listed", () => {
  const inc = fn("handleIncoming");
  const at = inc.indexOf('p.kind === "fc-sync"');
  assert.ok(at !== -1);
  const branch = inc.slice(at, inc.indexOf("\n  }\n", at));
  assert.match(branch, /!env\.ephemeral/, "a stored (non-ephemeral) fc-sync is dropped");
  assert.match(branch, /c\.left \|\| c\.blocked/);
  assert.match(branch, /members \|\| \[\]\)\.indexOf\(env\.from\) === -1/, "only from a group member");
  assert.match(branch, /return syncFromChat\(id, env\.from, p\)/);
  assert.doesNotMatch(branch, /addMessage|receiveMessage|notify|saveChat|store\.|preview|ensureChat|acceptFromGroup/);
  assert.ok(at < inc.indexOf("acceptFromGroup("), "handled before a group could be created for it");
  assert.ok(at < inc.indexOf("receiveMessage("));
  // Sending: the Loft's ephemeral path, never the stored one.
  assert.match(app, /send: \(chat, payload\) => sendEphemeral\(chat, payload\)/);
  assert.match(app, /const sendEphemeral = \(id, payload\) => recipients\(id\)\.forEach\(\(to\) => sendPayload\(to, withGroup\(id, payload\), true\)\)/);
  assert.doesNotMatch(app.match(/const CHAT_KINDS = \[[^\]]*\]/)[0], /fc-sync/, "never a chat message (no push, no admin copy)");
  // Bindings: memory + this tab's sessionStorage (opaque tokens), never fm.* / store.
  assert.match(app, /fcSyncStore = window\.sessionStorage/);
  assert.doesNotMatch(app, /store\.set\("fc-?[sS]ync/);
  assert.match(app, /chat: \(id\) => fcTokens\.tokenFor\(id\)/);
});

test("app.js: binding only on the user's action: Send binds the host; Join asks, then binds the guest", () => {
  // Host: in sendComposerCard, after the user tapped Send, never on arrival or forwarding.
  assert.match(fn("sendComposerCard"), /FcSync\.liveCard\(card\) && id !== me\.username && !isBroadcast\(id\)\) fcSync\.bindHost\(card, id\)/);
  assert.equal((app.match(/bindHost\(/g) || []).length, 1);
  assert.equal((app.match(/bindGuest\(/g) || []).length, 1);
  // Guest: a Join button on received, not forwarded, cards from someone else.
  const el = fn("fcCardEl");
  assert.match(el, /const live = FcSync\.liveCard\(c\)/);
  assert.match(el, /!m\.mine && !m\.fwd && typeof m\.from === "string"/);
  assert.match(el, /askJoinSync\(chatId, c, m\.from\)/);
  assert.doesNotMatch(el, /bindGuest|innerHTML/);
  // askJoinSync binds only inside the dialog's Join button, then opens the app page built here.
  const ask = fn("askJoinSync");
  const joinAt = ask.indexOf("join.onclick");
  assert.ok(joinAt !== -1);
  assert.ok(ask.indexOf("bindGuest(") > joinAt, "bound only after Join in the dialog");
  assert.match(ask, /Watch together with |Listen along with /);
  assert.match(ask, /Nothing else is shared\./);
  assert.match(ask, /const url = live && Fc\.cardUrl\(live\.card\)/);
  assert.doesNotMatch(ask, /innerHTML|insertAdjacentHTML|setAttribute\("on/);
  // The strip and End.
  const bar = fn("renderSyncBar");
  assert.match(bar, /fcSync\.end\(s\.sid, \{ tellChat: true \}\)/);
  assert.doesNotMatch(bar, /innerHTML/);
  // Chat switches tell the relay; sign-out ends everything.
  assert.match(fn("openChat"), /syncChatChanged\(\)/);
  assert.match(fn("closeChat"), /syncChatChanged\(\)/);
  assert.match(app, /fcSync\.endAll\(\{ tellChat: true \}\);[^\n]*\n\s*fcBridge\.clear\(\);[^\n]*\n\s*store\.clearAll\(\)/);
  assert.match(readFileSync(new URL("../index.html", import.meta.url), "utf8"), /<div id="fc-sync-bar" class="subbar fc-sync-bar" role="status" aria-live="polite" hidden><\/div>/);
});

/* ------------------------------- 5. live location (FreeMaps, app "maps") */
// INTEGRATION.md "Live location over fc-sync": validateLoc parity with
// FreeCore (tools/test-liveloc.test.mjs's vectors and fuzz), validateSync still
// refuses maps, a maps card binds with its until and ends there, `loc` only
// from the host member, and FreeCore's real startLocShare / joinLocShare
// through two of these relays.

const H1 = 3600e3;
const locGood = { v: 1, type: "loc", sid: SID, app: "maps", from: "peer_ABC123", seq: 7, at: NOW, host: true, lat: 51.500729, lon: -0.124626, acc: 12, until: NOW + H1 };
// What FreeMaps' liveLocCard (FreeMaps/msgcard.js) makes.
const liveMaps = (sid = SID, until = NOW + H1) => ({ v: 1, app: "maps", kind: "location", title: "Live location", subtitle: "Shared for 1 h · open to see it on the map",
  route: "#/live?sync=" + sid + "&until=" + until, data: { sync: sid, live: true, until } });

function locHostile() {
  const good = locGood;
  const LL = S.LOC_LIMITS;
  return [
    null, undefined, 0, "", "null", "[]", [], "{", true, "x".repeat(10),
    { ...good, v: 2 }, { ...good, v: "1" },
    { ...good, type: "state" }, { ...good, type: "LOC" }, { ...good, type: "relay" }, { ...good, type: "position" },
    { ...good, app: "video" }, { ...good, app: "music" }, { ...good, app: "messenger" }, { ...good, app: ["maps"] }, { ...good, app: undefined },
    { ...good, sid: "short" }, { ...good, sid: SID + "x".repeat(20) }, { ...good, sid: "AbCdEfGh/jKlMnOpQrStUv" },
    { ...good, from: "a" }, { ...good, from: "has space1" }, { ...good, from: null },
    { ...good, seq: -1 }, { ...good, seq: 1.5 }, { ...good, seq: "7" }, { ...good, seq: 2 ** 53 },
    { ...good, at: NaN }, { ...good, at: "1765000000000" }, { ...good, at: 5 }, { ...good, at: 1e15 },
    { ...good, at: NOW - S.SYNC_LIMITS.skewMs - 1 }, { ...good, at: NOW + S.SYNC_LIMITS.skewMs + 1 },
    { ...good, host: "true" }, { ...good, host: 1 }, { ...good, host: false }, { ...good, host: undefined },
    { ...good, lat: 90.0001 }, { ...good, lat: -90.0001 }, { ...good, lat: NaN }, { ...good, lat: Infinity }, { ...good, lat: "51.5" }, { ...good, lat: null }, { ...good, lat: [51] }, { ...good, lat: undefined },
    { ...good, lon: 180.0001 }, { ...good, lon: -181 }, { ...good, lon: -Infinity }, { ...good, lon: "0" }, { ...good, lon: {} },
    { ...good, acc: -1 }, { ...good, acc: LL.accMax + 0.1 }, { ...good, acc: NaN }, { ...good, acc: "5" }, { ...good, acc: null }, { ...good, acc: undefined },
    { ...good, until: undefined }, { ...good, until: NOW }, { ...good, until: NOW - 1 }, { ...good, until: NOW + 0.5 }, { ...good, until: "x" },
    { ...good, until: NOW + LL.maxMs + LL.untilSlackMs + 1 }, { ...good, until: Infinity },
    { v: 1, type: "hello", sid: SID, app: "maps", from: "abcdefgh", seq: 1, at: NOW, until: NOW - 5 },
    { v: 1, type: "hello", sid: SID, app: "maps", from: "abcdefgh", seq: 1, at: NOW, item: "x" },
    { v: 1, type: "hello", sid: SID, app: "maps", from: "abcdefgh", seq: 1, at: NOW, route: "#/live" },
    { v: 1, type: "hello", sid: SID, app: "maps", from: "abcdefgh", seq: 1, at: NOW, lat: 1, lon: 1 },
    { v: 1, type: "join", sid: SID, app: "maps", from: "abcdefgh", seq: 1, at: NOW, lat: 1 },
    { v: 1, type: "leave", sid: SID, app: "maps", from: "abcdefgh", seq: 1, at: NOW, acc: 5 },
    { ...good, extra: 1 }, { ...good, constructor: 1 }, { ...good, toString: "x" }, { ...good, prototype: {} }, { ...good, name: "Ann" }, { ...good, speed: 3 }, { ...good, heading: 90 },
    { ...good, t: 1, playing: true, rate: 1 },
    JSON.parse('{"__proto__":{"polluted":1},"v":1,"type":"loc","sid":"' + SID + '","app":"maps","from":"peer_ABC123","seq":7,"at":' + NOW + ',"host":true,"lat":1,"lon":1,"acc":5,"until":' + (NOW + H1) + "}"),
    '{"__proto__":{"polluted":1},"v":1,"type":"leave","sid":"' + SID + '","app":"maps","from":"peer_ABC123","seq":7,"at":' + NOW + "}",
    { ...good, pad: "x".repeat(600) }, JSON.stringify(good) + " ".repeat(LL.raw),
  ];
}
function locFuzz(n, seed) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const LL = S.LOC_LIMITS;
  const junk = () => pick([undefined, null, NaN, -Infinity, Infinity, -1, 0, -0, 0.1, 5, 89.99999, 90, 90.1, -180, 180.5, 4999, 5000, 5001, 2 ** 53, 1e300, -1e300,
    "", "x", "1", " 1", "51.5", true, false, [], [1], {}, { a: 1 }, "\u0000", "‮", "__proto__", "constructor", "x".repeat(300),
    SID, "abcdefgh", NOW, NOW + 1, NOW + H1, NOW + LL.maxMs, NOW + LL.maxMs * 2, NOW + 1e9, "maps", "video", "loc", "hello"]);
  const keys = ["v", "type", "sid", "app", "from", "seq", "at", "host", "lat", "lon", "acc", "until", "t", "playing", "rate", "item", "route", "__proto__", "constructor", "x", "toString", "valueOf"];
  const bases = [locGood, { ...locGood, lat: -33.86785, lon: 151.20732, acc: 3000 },
    { v: 1, type: "hello", sid: SID, app: "maps", from: "abcdefgh", seq: 1, at: NOW, host: true, until: NOW + 15 * 60e3 },
    { v: 1, type: "join", sid: SID, app: "maps", from: "abcdefgh", seq: 1, at: NOW }, { v: 1, type: "leave", sid: SID, app: "maps", from: "abcdefgh", seq: 9, at: NOW }];
  const out = [];
  for (let i = 0; i < n; i++) {
    const o = JSON.parse(JSON.stringify(pick(bases)));
    const k = 1 + Math.floor(r() * 3);
    for (let j = 0; j < k; j++) {
      const key = pick(keys);
      if (r() < 0.2) delete o[key];
      else if (key === "__proto__") Object.defineProperty(o, "__proto__", { value: junk(), enumerable: true, configurable: true, writable: true });
      else o[key] = junk();
    }
    out.push(r() < 0.5 ? o : JSON.stringify(o));
  }
  return out;
}

test("validateLoc: valid messages pass fresh and rounded; hostile ones are refused, never thrown", () => {
  const m = S.validateLoc(locGood, { now: NOW });
  assert.notEqual(m, locGood);
  assert.deepEqual(m, { ...locGood, lat: 51.50073, lon: -0.12463 });
  assert.equal(S.validateLoc({ ...locGood, acc: 0.4 }).acc, S.LOC_LIMITS.accMin);
  assert.equal(S.validateLoc({ ...locGood, acc: 12.1 }).acc, 13);
  assert.equal(Object.is(S.validateLoc({ ...locGood, lat: -0.000001 }).lat, -0), false, "no -0");
  const hello = { v: 1, type: "hello", sid: SID, app: "maps", from: "abcdefgh", seq: 0, at: NOW, host: true, until: NOW + H1 };
  assert.deepEqual(S.validateLoc(hello), hello);
  for (const b of locHostile()) assert.equal(S.validateLoc(b, { now: NOW }), null, JSON.stringify(b)?.slice(0, 160));
  const cyc = { ...locGood }; cyc.self = cyc;
  assert.equal(S.validateLoc(cyc), null);
  assert.equal(S.validateLoc({ ...locGood, lat: 10n }), null);
  assert.equal(S.validateLoc({ get v() { throw new Error("boom"); } }), null);
  assert.equal({}.polluted, undefined);
  // validateRelayed takes both kinds; a state is never a maps message.
  assert.deepEqual(S.validateRelayed(good, { now: NOW }), S.validateSync(good, { now: NOW }));
  assert.deepEqual(S.validateRelayed(locGood, { now: NOW }), m);
  assert.equal(S.validateRelayed({ ...good, app: "maps" }), null);
});

test("validateSync still refuses every maps message; the watch / listen sets are unchanged", () => {
  assert.deepEqual([...S.SYNC_APPS], ["video", "music"]);
  assert.deepEqual([...S.SYNC_TYPES], ["hello", "join", "state", "leave"]);
  assert.deepEqual([...S.RELAY_APPS], ["video", "music", "maps"]);
  let valid = 0;
  for (const x of [locGood, ...locFuzz(20000, 99)]) {
    const label = typeof x === "string" ? x.slice(0, 160) : JSON.stringify(x)?.slice(0, 160);
    if (S.validateLoc(x, { now: NOW })) { valid++; assert.equal(S.validateSync(x, { now: NOW }), null, label); }
    assert.notEqual(S.validateSync(x, { now: NOW })?.app, "maps", label);
  }
  assert.ok(valid > 200, `some maps messages were valid (${valid}) and still refused by validateSync`);
  // ...and validateLoc never takes a watch / listen one.
  for (const x of fuzzCases(5000, 77)) assert.equal(S.validateLoc(x, { now: NOW }), null);
});

withCore("validateLoc / validateRelayed / validateRelay: the same answers as FreeCore's on its hostile vectors and 20,000 fuzz cases", () => {
  let passed = 0, locs = 0;
  for (const x of locHostile().concat([locGood], locFuzz(20000, 4242))) {
    const a = S.validateLoc(x, { now: NOW }), b = M.validateLoc(x, { now: NOW });
    const label = typeof x === "string" ? x.slice(0, 160) : JSON.stringify(x)?.slice(0, 160);
    assert.deepEqual(a, b, label);
    assert.deepEqual(S.validateRelayed(x, { now: NOW }), M.validateRelayed(x, { now: NOW }), label);
    if (a) {
      passed++;
      if (a.type === "loc") locs++;
      assert.equal(Object.getPrototypeOf(a), Object.prototype);
      assert.ok(JSON.stringify(a).length <= S.LOC_LIMITS.raw);
    }
  }
  assert.ok(passed > 200 && locs > 50, `some cases stay valid (${passed}, ${locs} positions)`);
  assert.equal(S.LOC_APP, M.LOC_APP);
  assert.deepEqual([...S.LOC_TYPES], [...M.LOC_TYPES]);
  for (const k of ["raw", "accMin", "accMax", "maxMs", "untilSlackMs"]) assert.equal(S.LOC_LIMITS[k], M.LOC_LIMITS[k], k);
  // The relay's own answers: maps too, as FreeCore reads them with the relay apps.
  const apps = ["video", "music", "maps"];
  for (const r of [{ v: 1, type: "relay", sid: SID, app: "maps", status: "ready" }, { v: 1, type: "relay", sid: SID, app: "maps", status: "ended" },
    { v: 1, type: "relay", sid: SID, app: "maps", status: "live" }, { v: 1, type: "relay", sid: SID, app: "games", status: "ready" }]) assert.deepEqual(S.validateRelay(r), M.validateRelay(r, { apps }));
  // The hostile sync vectors still agree through validateRelayed.
  for (const x of hostile().concat(fuzzCases(2000, 555))) assert.deepEqual(S.validateRelayed(x, { now: NOW }), M.validateRelayed(x, { now: NOW }));
});

test("maps live card: FreeMaps' card is recognised with its until; expired, too-long or odd ones aren't", () => {
  const lc = S.liveCard(liveMaps(), { now: NOW });
  assert.deepEqual(lc, { sid: SID, app: "maps", card: Fc.validateCard(liveMaps()), until: NOW + H1 });
  assert.ok(!JSON.stringify(lc.card).match(/lat|lon/), "the card carries no position");
  assert.ok(S.liveCard(liveMaps(SID, NOW + 8 * H1 + 10 * 60e3), { now: NOW }), "8 h + 10 min is the limit");
  const base = liveMaps();
  for (const bad of [
    liveMaps(SID, NOW), liveMaps(SID, NOW - 1), liveMaps(SID, NOW + 8 * H1 + 10 * 60e3 + 1),
    { ...base, kind: "place" }, { ...base, kind: "watch" }, { ...base, data: { sync: SID, live: true } }, { ...base, data: { sync: SID, live: true, until: String(NOW + H1) } },
    { ...base, data: { sync: "short", live: true, until: NOW + H1 } }, { ...base, data: { live: true, until: NOW + H1 } }, { ...base, app: "games" },
  ]) assert.equal(S.liveCard(bad, { now: NOW }), null, JSON.stringify(bad).slice(0, 160));
  assert.equal(S.liveCard({ ...liveVideo, app: "maps" }, { now: NOW }), null, "a watch card relabelled maps");
  assert.equal(S.liveCard(liveVideo, { now: NOW }).until, undefined, "video / music cards are as before");
  assert.equal(S.joinLabel("maps"), "See live location");
  assert.equal(S.barLabel("maps", "host"), "Sharing live location");
  assert.equal(S.barLabel("maps", "guest"), "Seeing live location");
  assert.equal(S.barLabel("video", "guest"), "Watching together");
  assert.equal(S.barLabel("music"), "Listening along");
  assert.deepEqual(["maps", "music", "video"].map(S.syncIcon), ["📍 ", "🎧 ", "🍿 "]);
  const at = new Date(2026, 11, 4, 9, 0).getTime();
  const txt = S.locJoinText("Ann", at + 2 * H1, at);
  assert.equal(txt, "See Ann's live location? While this chat is open, FreeMessenger passes their position from their FreeMaps to yours until " +
    new Date(at + 2 * H1).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + ". Your own location isn't shared.");
  assert.match(S.untilClock(at + 20 * H1, at), /\S+ \S*\d/, "another day names it");
  assert.equal(S.untilClock(NaN), "");
});

const lmsg = (type, extra = {}, from = "apptab_1", sid = SID) => ({ v: 1, type, sid, app: "maps", from, seq: ++seqN, at: NOW, host: false, ...extra });
const loc = (extra = {}, from) => lmsg("loc", { host: true, lat: 51.5, lon: -0.12, acc: 8, until: NOW + H1, ...extra }, from);

test("maps: the host binds on Send with the card's until; positions go to the open chat only, ephemeral and clean", () => {
  const d = device();
  const b = d.relay.bindHost(liveMaps(), "alice");
  assert.deepEqual(b, { sid: SID, app: "maps", chat: "alice", role: "host", until: NOW + H1 });
  assert.equal(d.relay.bound(SID).until, NOW + H1);
  d.clock.advance(1);
  assert.deepEqual(d.relays().at(-1), { v: 1, type: "relay", sid: SID, app: "maps", status: "ready" });
  d.app(lmsg("hello", { host: true, until: NOW + H1 }));
  d.app(loc({ lat: 51.500729 }));
  assert.equal(d.sent.length, 2);
  assert.deepEqual(d.sent[1], { chat: "alice", p: { kind: "fc-sync", app: "maps", sid: SID, m: S.validateLoc(d.sent[1].p.m) } });
  assert.equal(d.sent[1].p.m.lat, 51.50073, "the validated (rounded) copy");
  // Another chat open: nothing goes out.
  d.st.open = "bob"; d.relay.chatChanged();
  d.app(loc());
  assert.equal(d.sent.length, 2);
  // An expired card or a mislabelled one binds nothing.
  const e = device();
  assert.equal(e.relay.bindHost(liveMaps(SID, NOW - 1), "alice"), null);
  assert.equal(e.relay.bindHost({ ...liveMaps(), kind: "place" }, "alice"), null);
  assert.equal(e.relay.size, 0);
  // Positions are rate limited like states: the newest waits.
  const f = device();
  f.relay.bindHost(liveMaps(), "alice");
  for (let i = 0; i < 15; i++) f.relay.fromApp(loc({ lat: 10 + i }));
  assert.equal(f.sent.length, 10);
  f.clock.advance(1100);
  assert.equal(f.sent.length, 11);
  assert.equal(f.sent.at(-1).p.m.lat, 24);
});

test("maps: the binding ends at its until (and a stored one past its until isn't restored)", () => {
  const d = device();
  d.relay.bindHost(liveMaps(SID, NOW + 2 * 60e3), "alice");
  for (let t = 0; t < 115; t += 5) { d.app(lmsg("hello", { host: true })); d.clock.advance(4999); d.relay.tick(); }
  assert.equal(d.relay.size, 1, "still on just before until");
  d.clock.advance(NOW + 2 * 60e3 - d.clock.now()); d.relay.tick(); d.clock.advance(1);
  assert.equal(d.relay.size, 0, "ended at until");
  assert.equal(d.relays().at(-1).status, "ended");
  // Stored with until; restored before it, dropped after.
  const storage = memStorage();
  const pack = { chat: (id) => "tok_" + id, unchat: (t) => t.slice(4), member: (c, n) => (n === c ? "=" : null), unmember: (c, x) => (x === "=" ? c : null) };
  let g = device({ storage, pack });
  g.relay.bindGuest(liveMaps(SID, NOW + 10 * 60e3), "alice", "alice");
  assert.match(storage.dump(), new RegExp('"until":' + (NOW + 10 * 60e3)));
  g = device({ storage, pack });
  assert.equal(g.relay.bound(SID).until, NOW + 10 * 60e3);
  const raw = storage.dump();
  storage.setItem("fc-sync.bindings", raw.replace(String(NOW + 10 * 60e3), String(NOW - 1)));
  g = device({ storage, pack });
  assert.equal(g.relay.size, 0, "expired: not restored");
  storage.setItem("fc-sync.bindings", raw.replace(/,"until":\d+/, ""));
  g = device({ storage, pack });
  assert.equal(g.relay.size, 0, "a maps binding without until: not restored");
});

test("maps: loc is relayed only from the host member; a guest's tab and the host's chat can't inject one", () => {
  const g = device({ open: "g:grp" });
  g.relay.bindGuest(liveMaps(), "g:grp", "bob");
  const p = (m) => ({ kind: "fc-sync", app: "maps", sid: SID, m, gid: "x" });
  assert.equal(g.relay.fromChat("g:grp", "bob", p(loc({}, "hosttab_1"))), true, "the sharer");
  assert.equal(g.relay.fromChat("g:grp", "mallory", p(loc({}, "fakehost1"))), false, "another member claiming host");
  assert.equal(g.relay.fromChat("g:grp", "bob", p({ ...loc({}, "hosttab_1"), host: false })), false, "a loc without host: refused");
  assert.equal(g.relay.fromChat("g:grp", "carol", p(lmsg("join", {}, "guesttab2"))), true, "another viewer's join");
  assert.equal(g.relay.fromChat("g:grp", "bob", { kind: "fc-sync", app: "video", sid: SID, m: loc({}, "hosttab_1") }), false, "payload app differs");
  assert.equal(g.relay.fromChat("g:grp", "bob", p(state({ host: true }, "hosttab_1"))), false, "a state in a maps session");
  g.clock.advance(1);
  const toApp = g.got.filter((x) => x.type !== "relay");
  assert.deepEqual(toApp.map((x) => x.type), ["loc", "join"]);
  assert.deepEqual(toApp[0], S.validateLoc(toApp[0]));
  // The viewer's own app tab never sends a position (nor speaks as host).
  g.relay.fromApp(loc({}, "mytab_001"));
  g.relay.fromApp(lmsg("join", {}, "mytab_001"));
  assert.deepEqual(g.sent.map((s) => s.p.m.type), ["join"]);
  // On the sharer's side nobody in the chat is the host.
  const h = device();
  h.relay.bindHost(liveMaps(), "alice");
  assert.equal(h.relay.fromChat("alice", "alice", { kind: "fc-sync", app: "maps", sid: SID, m: loc({}, "fakehost1") }), false);
  // The sharer's leave from the chat ends the viewer; End sends a maps leave.
  g.relay.fromChat("g:grp", "bob", p(lmsg("leave", { host: true }, "hosttab_1")));
  assert.equal(g.relay.size, 0);
  h.app(lmsg("hello", { host: true }, "apptab_7"));
  h.relay.end(SID, { tellChat: true });
  assert.deepEqual((({ type, app, from, host }) => ({ type, app, from, host }))(h.sent.at(-1).p.m), { type: "leave", app: "maps", from: "apptab_7", host: true });
});

withCore("maps: FreeCore's real startLocShare / joinLocShare through two of these relays: the viewer follows; Stop and expiry end both", () => {
  function run({ durationMs, seed }) {
    const clock = clock0();
    const r = rng(seed);
    const A = channelGroup(clock), B = channelGroup(clock);
    const open = { a: "bob", b: "alice" };
    let relayA = null, relayB = null;
    const chatLog = [];
    const chat = (toRelay, chatId, sender) => (c, p) => { chatLog.push({ sender, p: structuredClone(p) }); const copy = structuredClone(p); clock.setTimeout(() => toRelay().fromChat(chatId, sender, copy), Math.floor(r() * 500)); };
    const opts = (ch, side) => ({ channel: ch("fc-sync"), openChat: () => open[side], now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
    relayA = S.syncRelay({ ...opts(A, "a"), send: chat(() => relayB, "alice", "alice") });
    relayB = S.syncRelay({ ...opts(B, "b"), send: chat(() => relayA, "bob", "bob") });
    const tick = clock.setInterval(() => { relayA.tick(); relayB.tick(); }, 1000);
    const host = M.startLocShare({ durationMs }, { channel: A, clock });
    const card = liveMaps(host.id, host.until);
    clock.advance(2000);
    assert.equal(host.status, "waiting", "the card isn't sent yet");
    assert.ok(relayA.bindHost(card, "bob"), "alice taps Send");
    assert.equal(relayA.bound(host.id).until, host.until);
    clock.advance(6000);
    assert.equal(host.status, "live");
    // Bob taps "See live location", confirms; FreeMaps opens and he confirms there.
    assert.ok(relayB.bindGuest(card, "alice", "alice"));
    const guest = M.joinLocShare(host.id, { until: host.until }, { channel: B, clock });
    const seen = [];
    guest.on((m) => { if (m.type === "loc") seen.push(m); });
    clock.advance(6000);
    assert.equal(guest.status, "live");
    return { clock, host, guest, seen, relayA, relayB, chatLog, open, stop: () => clock.clearInterval(tick) };
  }
  // 1. The viewer follows; Stop ends both.
  let w = run({ durationMs: H1, seed: 21 });
  let last = null, sent = 0;
  for (let t = 0; t < 120; t++) {
    const fix = { lat: 51.5 + (t * 2) / 111195, lon: -0.12, accuracy: 6 };
    if (M.locGate(last, fix, w.clock.now())) { w.host.send(fix); last = { ...M.roundLoc(fix), at: w.clock.now() }; sent++; }
    w.clock.advance(1000);
  }
  w.clock.advance(1000);
  assert.ok(sent >= 20, `positions sent (${sent})`);
  assert.ok(w.seen.length >= sent - 1, `the viewer got them (${w.seen.length}/${sent})`);
  assert.ok(Math.abs(w.seen.at(-1).lat - last.lat) < 1e-9, "the viewer ends where the sharer is");
  for (const e of w.chatLog.filter((x) => x.sender === "bob")) { assert.ok(["hello", "join", "leave"].includes(e.p.m.type), e.p.m.type); assert.ok(!("lat" in e.p.m)); }
  for (const e of w.chatLog) assert.deepEqual(Object.keys(e.p).sort(), ["app", "kind", "m", "sid"]);
  // Bob switches chats: no positions while away; back: they come again.
  w.open.b = "carol"; w.relayB.chatChanged();
  const n = w.seen.length;
  w.host.send({ lat: 52, lon: 0, accuracy: 5 }); w.clock.advance(6000);
  assert.equal(w.seen.length, n);
  w.open.b = "alice"; w.relayB.chatChanged();
  w.clock.advance(6000);
  w.host.send({ lat: 52.1, lon: 0, accuracy: 5 }); w.clock.advance(6000);
  assert.equal(w.seen.at(-1).lat, 52.1);
  w.host.end(); // Stop in FreeMaps
  w.clock.advance(2000);
  assert.equal(w.guest.status, "ended", "the sharer's Stop ends the viewer");
  assert.equal(w.relayA.size, 0);
  assert.equal(w.relayB.size, 0);
  w.stop();
  // 2. Expiry: both sessions and both bindings end at until, nobody tapping anything.
  w = run({ durationMs: 15 * 60e3, seed: 5 });
  w.host.send({ lat: 48.85837, lon: 2.29448, accuracy: 15 });
  w.clock.advance(8000);
  assert.equal(w.seen.length, 1);
  w.clock.advance(15 * 60e3);
  assert.equal(w.host.ended, true);
  assert.equal(w.guest.ended, true);
  assert.equal(w.relayA.size, 0);
  assert.equal(w.relayB.size, 0);
  w.stop();
});

test("app.js: maps icon, labels by role and the live location confirm", () => {
  const el = fn("fcCardEl");
  assert.match(el, /join\.textContent = FcSync\.syncIcon\(live\.app\) \+ FcSync\.joinLabel\(live\.app\)/);
  const bar = fn("renderSyncBar");
  assert.match(bar, /FcSync\.syncIcon\(s\.app\) \+ FcSync\.barLabel\(s\.app, s\.role\)/);
  assert.doesNotMatch(app, /"🎧 " : "🍿 "/);
  const ask = fn("askJoinSync");
  assert.match(ask, /live\.app === FcSync\.LOC_APP \? FcSync\.locJoinText\(chatTitle\(chatId\), live\.until\)/);
  assert.ok(ask.indexOf("locJoinText") < ask.indexOf("join.onclick"), "asked before binding");
});
