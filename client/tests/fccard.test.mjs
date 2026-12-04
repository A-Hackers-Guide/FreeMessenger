// The Free apps integration (fccard.js + its wiring in app.js): cards, the
// presence bridge and the Apps drawer's pick protocol. Cards and bridge data
// cross trust boundaries (a URL, a chat message, another tab), so these tests
// throw FreeCore's hostile vectors at them, and check that this copy of the
// card rules agrees with FreeCore's own (core/messenger.js) on the same input.
//   node --test tests/fccard.test.mjs
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import * as Fc from "../fccard.js";
import * as Logic from "../logic.js";

const C = (...cps) => String.fromCharCode(...cps);
const ORIGIN = "https://a-hackers-guide.github.io";

// FreeCore sits next to this repo in the dev layout (E:\FreeCore). Where it
// doesn't, the parity tests are skipped; everything else still runs.
const coreUrl = new URL("../../../FreeCore/core/messenger.js", import.meta.url);
const haveCore = existsSync(fileURLToPath(coreUrl));
const M = haveCore ? await import(coreUrl.href) : null;
const coreApps = haveCore ? await import(new URL("../../../FreeCore/core/apps.js", import.meta.url).href) : null;
const parity = haveCore ? test : test.skip;

const good = { v: 1, app: "maps", kind: "place", title: "Big Ben", subtitle: "Westminster, London", route: "#/@51.50073,-0.12463,17?q=Big%20Ben", data: { lat: 51.50073, lon: -0.12463 } };

const hostileRoutes = ["javascript:alert(1)", "#javascript:alert(1)", "#/x\" onmouseover=\"alert(1)", "#//evil.example/x", "https://evil.example/#/x", "/#/x", "#x", "",
  "#/%0ajavascript:alert(1)", "#/%E0%A4%A", "#/a\\b", "#/a%5Cb", "#/ok?u=javascript:alert(1)", "#/ok?u=javascript%3Aalert(1)", "#/ok?u=JaVa%09ScRiPt:alert(1)",
  "#/ok?u=data:text/html,<script>", "#/ok?u=data%3Atext%2Fhtml%2Cx", "#/go?to=https://evil.example", "#/go?to=https%3A%2F%2Fevil.example", " #/ok", "#/ok ", "#/<script>",
  "#/" + "a".repeat(Fc.CARD_LIMITS.route), "#/a#b", "#/x?y=" + C(0x202e) + "abc", "#/x%E2%80%AEabc", "#/x%00", "#/blob:https://x", "#/vbscript:x",
  null, 42, ["#/"], { toString: () => "#/" }];
const goodRoutes = ["#/", "#/radio/station/abc-123", "#/play/snake?seed=123&beat=4200", "#/@1,2,3z", "#/shared?d=AbC-_9", "#/x?q=caf%C3%A9"];

// Every vector both validators see, for the parity check.
function vectors() {
  const out = [good, JSON.stringify(good), { ...good, extra: "x", html: "<b>" }];
  for (const route of hostileRoutes.concat(goodRoutes)) out.push({ ...good, route });
  for (const app of ["messenger", "evil", "__proto__", "constructor", "toString", "", 7, null, "MAPS", "hub", ...Fc.CARD_APPS]) out.push({ ...good, app });
  for (const kind of ["", "Place", "a b", "<x>", "x".repeat(30), 1, null, "event", "a-b-c", "x".repeat(24), "x".repeat(25)]) out.push({ ...good, kind });
  for (const title of ["", "   ", C(0x200b, 0x202e), 5, { html: "<img onerror=alert(1)>" }, ["x"], "Line1\nLine2" + C(0x202e) + "evil" + C(0, 7, 0x2066), "😀".repeat(400), "x".repeat(10000), "é".repeat(121)]) out.push({ ...good, title });
  for (const v of [0, 2, "1", null, 1.0]) out.push({ ...good, v });
  for (const x of [null, undefined, 1, "x", "{", [], [good], () => good, "x".repeat(Fc.CARD_LIMITS.raw + 1)]) out.push(x);
  out.push({ ...good, subtitle: "x".repeat(500) });
  out.push({ ...good, data: Object.fromEntries(Array.from({ length: 40 }, (_, i) => ["k" + i, i])) });
  out.push({ ...good, data: { ok: "yes", n: 1e400, nan: NaN, obj: { a: 1 }, arr: [1], f: true, z: null, big: 1e30, "bad key": 1, _x: 1 } });
  out.push({ ...good, subtitle: "é".repeat(160), data: Object.fromEntries(Array.from({ length: 16 }, (_, i) => ["k" + i, "€".repeat(200)])) });
  out.push(`{"v":1,"app":"maps","kind":"place","title":"T","route":"#/","__proto__":{"polluted":1},"constructor":{"prototype":{"p2":1}},
    "data":{"__proto__":{"polluted":2},"constructor":"x","toString":"y","hasOwnProperty":"z","valueOf":1,"ok":1}}`);
  return out;
}

// The same generator as FreeCore's fuzz test.
function fuzz(n, seed0, each) {
  let seed = seed0;
  const rnd = (k) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % k; };
  const alphabet = ["#", "/", "?", "&", "=", "%", "2", "F", "0", "A", ":", "j", "a", "v", "s", "c", "r", "i", "p", "t", "\\", " ", "\n", "<", ">", "\"", "'", ".", "@", ",",
    "data", "javascript", "http", "//", C(0x202e), C(0), "é", "😀", "__proto__", "%3A", "%2F", "%0A", C(0xad), C(0x2028), "%E2%80%AE", "{", "}", "\u00a0"];
  const str = (max) => Array.from({ length: rnd(max) }, () => alphabet[rnd(alphabet.length)]).join("");
  const apps = [...Fc.CARD_APPS, "messenger", "x", "__proto__"];
  for (let i = 0; i < n; i++) {
    const card = { v: rnd(10) ? 1 : rnd(3), app: apps[rnd(apps.length)], kind: rnd(5) ? (rnd(2) ? "place" : "event") : str(6), title: str(30), route: (rnd(3) ? "#/" : "") + str(40), subtitle: str(20),
      data: rnd(2) ? { a: str(10), [str(4)]: str(4), n: rnd(3) ? rnd(1e6) / 7 : NaN } : str(5) };
    each(rnd(4) ? card : JSON.stringify(card), i);
  }
}

/* ----------------------------------------------- parity with FreeCore */

parity("registry copy matches FreeCore's apps.js (ids, names, paths, colours, icons)", () => {
  const theirs = coreApps.ALL_APPS.filter((a) => a.id !== "messenger").map(({ id, name, path, color, icon }) => ({ id, name, path, color, icon }));
  const ours = Fc.FC_APPS.map(({ id, name, path, color, icon }) => ({ id, name, path, color, icon }));
  assert.deepEqual(ours, theirs);
  assert.deepEqual([...Fc.CARD_APPS], [...M.CARD_APPS]);
  assert.deepEqual({ ...Fc.CARD_LIMITS }, { ...M.CARD_LIMITS });
  assert.equal(Fc.CARD_VERSION, M.CARD_VERSION);
  assert.equal(Fc.ORIGIN, coreApps.ORIGIN);
  assert.equal(Fc.PICK_CHANNEL, M.PICK_CHANNEL);
  assert.equal(Fc.PICK_TIMEOUT_MS, M.PICK_TIMEOUT_MS);
  assert.equal(Fc.BRIDGE_KEY, M.BRIDGE_KEY);
  assert.equal(Fc.BRIDGE_CHANNEL, M.BRIDGE_CHANNEL);
  const src = readFileSync(coreUrl, "utf8");
  const stale = /BRIDGE_STALE_MS\s*=\s*([\d.]+)\s*\*\s*([\d.e]+)/.exec(src);
  assert.ok(stale, "BRIDGE_STALE_MS in core/messenger.js");
  assert.equal(Fc.BRIDGE_STALE_MS, Number(stale[1]) * Number(stale[2]));
  assert.ok(Fc.BRIDGE_REFRESH_MS * 10 < Fc.BRIDGE_STALE_MS, "refreshed well before FreeCore calls it stale");
});

parity("validateCard, cardToText, cardUrl and decodeCardParam agree with FreeCore on every vector", () => {
  for (const x of vectors()) {
    const a = Fc.validateCard(x), b = M.validateCard(x);
    assert.deepEqual(a, b, "disagree on " + String(typeof x === "string" ? x : JSON.stringify(x)).slice(0, 80));
    assert.equal(Fc.cardToText(x), M.cardToText(x));
    assert.equal(Fc.cardUrl(x), M.cardUrl(x));
    assert.equal(Fc.cardUrl(x, { absolute: false }), M.cardUrl(x, { absolute: false }));
    if (b) {
      const p = M.encodeCardParam(b);
      assert.equal(Fc.encodeCardParam(b), p);
      assert.deepEqual(Fc.decodeCardParam(p), M.decodeCardParam(p));
    }
  }
  for (const s of ["", "not base64!", "x".repeat(9000), "e30", Buffer.from("\xff\xfe").toString("base64url"), Buffer.from(JSON.stringify({ ...good, route: "javascript:x" })).toString("base64url")])
    assert.deepEqual(Fc.decodeCardParam(s), M.decodeCardParam(s), s.slice(0, 40));
});

parity("fuzz: 4000 generated cards, both validators accept and reject the same ones", () => {
  let kept = 0, refused = 0;
  fuzz(4000, 12345, (card) => {
    const a = Fc.validateCard(card), b = M.validateCard(card);
    assert.deepEqual(a, b, "disagree on " + (typeof card === "string" ? card : JSON.stringify(card)).slice(0, 120));
    if (a) { kept++; assert.equal(Fc.cardToText(a), M.cardToText(b)); } else refused++;
  });
  assert.ok(kept > 100 && refused > 100, `fuzz covers both sides (kept ${kept}, refused ${refused})`);
});

/* ------------------------------------------------- hostile vectors */

test("a good card validates to a fresh copy with only known fields", () => {
  const c = Fc.validateCard({ ...good, extra: "x", html: "<b>" });
  assert.deepEqual(c, good);
  assert.notEqual(c, good);
});

test("hostile routes, apps, kinds and titles are refused", () => {
  for (const route of hostileRoutes) assert.equal(Fc.validateCard({ ...good, route }), null, "route accepted: " + JSON.stringify(route));
  for (const route of goodRoutes) assert.ok(Fc.validateCard({ ...good, route }), "route refused: " + route);
  for (const app of ["messenger", "evil", "__proto__", "constructor", "toString", "", 7, null, "MAPS"]) assert.equal(Fc.validateCard({ ...good, app }), null, "app " + app);
  for (const kind of ["", "Place", "a b", "<x>", "x".repeat(30), 1, null]) assert.equal(Fc.validateCard({ ...good, kind }), null, "kind " + kind);
  for (const title of ["", "   ", C(0x200b, 0x202e), 5, { html: "<img onerror=alert(1)>" }, ["x"]]) assert.equal(Fc.validateCard({ ...good, title }), null);
  for (const x of [null, undefined, 1, "x", "{", [], [good], () => good]) assert.equal(Fc.validateCard(x), null);
});

test("text is plain, trimmed by code point; data is flat and capped; prototypes stay clean", () => {
  const c = Fc.validateCard({ ...good, title: "Line1\nLine2" + C(0x202e) + "evil" + C(0, 7, 0x2066), subtitle: "x".repeat(500) });
  assert.equal(c.title, "Line1 Line2evil");
  assert.equal(Array.from(c.subtitle).length, Fc.CARD_LIMITS.subtitle);
  const t = Fc.validateCard({ ...good, title: "😀".repeat(400) }).title;
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(t));
  const d = Fc.validateCard({ ...good, data: { ok: "yes", n: 1e400, nan: NaN, obj: { a: 1 }, f: true, big: 1e30, "bad key": 1 } }).data;
  assert.deepEqual(d, { ok: "yes", n: null, nan: null, f: true, big: 1e15 });
  const raw = `{"v":1,"app":"maps","kind":"place","title":"T","route":"#/","__proto__":{"polluted":1},"data":{"__proto__":{"polluted":2},"constructor":"x","ok":1}}`;
  const p = Fc.validateCard(raw);
  assert.deepEqual(p.data, { ok: 1 });
  assert.equal(({}).polluted, undefined);
  Object.prototype.title = "inherited";
  try { assert.equal(Fc.validateCard({ v: 1, app: "maps", kind: "place", route: "#/" }), null); } finally { delete Object.prototype.title; }
});

test("fuzz: whatever comes out obeys the rules and opens only a Free app page", () => {
  const RE = /^#\/[A-Za-z0-9\-._~!$&'()*+,;=:@%/?]*$/;
  let kept = 0;
  fuzz(4000, 777, (card) => {
    const c = Fc.validateCard(card);
    if (!c) return;
    kept++;
    assert.ok(RE.test(c.route) && !c.route.startsWith("#//") && c.route.length <= Fc.CARD_LIMITS.route);
    assert.ok(!/javascript:|data:|:\/\//.test(decodeURIComponent(c.route).toLowerCase().replace(/[\x00-\x20]/g, "")));
    const u = new URL(Fc.cardUrl(c));
    assert.equal(u.origin, ORIGIN);
    assert.equal(u.pathname, Fc.appInfo(c.app).path);
    assert.deepEqual(Fc.validateCard(c), c, "idempotent");
  });
  assert.ok(kept > 100);
});

test("a card inside a message must be an object (JSON text is not re-parsed there)", () => {
  assert.deepEqual(Fc.messageCard(good), good);
  assert.equal(Fc.messageCard(JSON.stringify(good)), null);
  assert.equal(Fc.messageCard([good]), null);
});

/* ------------------------------------------------- receiving (app.js) */

const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const fn = (name) => {
  const i = app.search(new RegExp("\\n(async )?function " + name + "\\("));
  assert.ok(i !== -1, name + " not found");
  return app.slice(i, app.indexOf("\n}\n", i) + 2);
};
// The real cleanExtras from app.js, with what it needs around it.
const EFFECTS = [["confetti", ""]];
const cleanExtras = new Function("Logic", "Games", "STICKERS", "USERNAME", "EFFECTS", "Fc", fn("cleanExtras") + "\nreturn cleanExtras;")(
  Logic, { clean: () => null }, [["🙂", "bounce"]], /^[a-z0-9_]{3,20}$/, EFFECTS, Fc);

test("cleanExtras keeps fc only when it validates, and only a fresh clean copy", () => {
  const p = { kind: "text", text: Fc.cardToText(good), fc: { ...good, extra: "<img src=x onerror=alert(1)>" } };
  const out = cleanExtras(p);
  assert.deepEqual(out.fc, good);
  assert.notEqual(out.fc, p.fc);
  const hostile = [
    { ...good, route: "javascript:alert(1)" }, { ...good, route: "#//evil.example" }, { ...good, route: "#/go?to=https%3A%2F%2Fevil.example" },
    { ...good, app: "messenger" }, { ...good, app: "__proto__" }, { ...good, title: "" }, { ...good, v: 2 }, { ...good, kind: "<b>" },
    { ...good, title: "x".repeat(5000) }, JSON.stringify(good), [good], "javascript:alert(1)", 42, true,
  ];
  for (const fc of hostile) assert.equal(cleanExtras({ kind: "text", text: "hi", fc }).fc, undefined, JSON.stringify(fc).slice(0, 80));
  assert.equal(cleanExtras({ kind: "file", fc: good }).fc, undefined, "only text messages carry a card");
  assert.equal(cleanExtras({ kind: "text", text: "plain" }).fc, undefined);
  const odd = JSON.parse(`{"kind":"text","fc":{"v":1,"app":"maps","kind":"place","title":"T","route":"#/","__proto__":{"polluted":1}}}`);
  assert.deepEqual(Object.keys(cleanExtras(odd).fc), ["v", "app", "kind", "title", "route"]);
  assert.equal(({}).polluted, undefined);
  // The other extras still work next to it.
  assert.deepEqual(cleanExtras({ kind: "text", fc: good, loc: { lat: 1, lon: 2 } }).loc, { lat: 1, lon: 2, acc: 0 });
});

test("app.js: a card is checked again wherever it's used, and drawn as text with a registry URL", () => {
  assert.match(fn("cleanExtras"), /Fc\.messageCard\(p\.fc\)/);
  assert.match(fn("deliverNow"), /fc: m\.fc \? Fc\.messageCard\(m\.fc\)/);
  assert.match(fn("sendNow"), /const link = m\.fc \? null : Logic\.firstLink/, "no server link preview for a card");
  assert.match(fn("releaseMessage"), /m\.fc\) deliver/);
  assert.match(fn("previewText"), /if \(m\.fc\) return Fc\.cardLabel\(m\.fc\)/);
  const r = fn("renderMessage");
  assert.match(r, /if \(m\.fc\) bubble\.appendChild\(fcCardEl\(m\.fc, id, m\)\)/);
  assert.match(r, /if \(m\.fc\) \{\}\s*else if \(m\.preview\)/, "no link preview or link cards under a card");
  const el = fn("fcCardEl");
  assert.match(el, /const c = Fc\.messageCard\(card\)/);
  assert.match(el, /open\.href = Fc\.cardUrl\(c\)/);
  assert.doesNotMatch(el, /innerHTML|insertAdjacentHTML|outerHTML|\.src\s*=|c\.url|data\.url|setAttribute\("href"/);
  assert.doesNotMatch(fn("showComposerCard"), /innerHTML/);
  // Forwarding re-makes the text from the checked card.
  assert.match(app, /const fc = m\.fc \? Fc\.messageCard\(m\.fc\) : null;\s*if \(fc\) sendSpecial\(to, \{ text: Fc\.cardToText\(fc\), fc, fwd: true \}/);
  // A share with a valid card ignores ?share= text.
  assert.match(fn("takeShare"), /if \(card\) return \{ text: Fc\.cardToText\(card\), card \}/);
});

test("old clients: what they get from the share link and from a card message is readable text", () => {
  // An old build reads only ?share=, a new one sends that same text next to fc.
  const text = Fc.cardToText(good);
  assert.equal(text, "Big Ben · Westminster, London\nOpen in FreeMaps: " + ORIGIN + "/FreeCore/FreeMaps/#/@51.50073,-0.12463,17?q=Big%20Ben");
  assert.doesNotMatch(text, /[<>]/);
  assert.equal((text.match(/https?:\/\//g) || []).length, 1, "one link");
  if (haveCore) {
    const url = M.cardShareUrl(good, { to: "tok_ABCDEFGHIJKL" });
    const q = new URLSearchParams(url.split("?")[1]);
    assert.equal(q.get("share"), text, "the old build's text is exactly the text this build sends");
    assert.deepEqual(Fc.decodeCardParam(q.get("card")), good);
    assert.ok(Fc.TOKEN_RE.test(q.get("to")));
  }
  // An old receiver's cleanExtras is a whitelist without fc: it keeps the text.
  const old = new Function("Logic", "Games", "STICKERS", "USERNAME", "EFFECTS", fn("cleanExtras").replace(/\n  \/\/ A Free app card[\s\S]*?\n  \}\n/, "\n") + "\nreturn cleanExtras;")(
    Logic, { clean: () => null }, [], /^[a-z0-9_]{3,20}$/, EFFECTS);
  assert.equal(old({ kind: "text", text, fc: good }).fc, undefined);
  // And this build shows the card alone when the text is the card's own.
  assert.equal(Fc.isCardText(text, good), true);
  assert.equal(Fc.isCardText(text + " extra", good), false);
  assert.equal(Fc.isCardText("Big Ben\nOpen in FreeMaps: https://evil.example/", good), false);
  assert.equal(Fc.cardLabel(good), "🗺 Big Ben");
  assert.equal(Fc.cardLabel({ ...good, app: "notes", kind: "event", title: "Dinner" }), "📅 Dinner");
});

/* ----------------------------------------------------- event cards */

test("event cards: a date and time line from start/end/allDay/tz, nothing from junk", () => {
  const ev = (data) => Fc.eventLine({ v: 1, app: "notes", kind: "event", title: "Dinner", route: "#/calendar/event?d=abc", data }, "en-US");
  const a = ev({ start: "2026-12-06T19:00:00Z", end: "2026-12-06T21:00:00Z", tz: "UTC", where: "Luigi's" });
  assert.match(a.when, /Dec 6 · 7:00\s?PM – 9:00\s?PM \(UTC\)/);
  assert.equal(a.where, "Luigi's");
  assert.match(ev({ start: "2026-12-24", end: "2026-12-26", allDay: true }).when, /Dec 24 – .*Dec 25 · All day/);
  assert.match(ev({ start: Date.UTC(2026, 11, 6, 19), tz: "Europe/London" }).when, /7:00\s?PM \(Europe\/London\)/);
  assert.doesNotMatch(ev({ start: "2026-12-06T19:00:00Z", tz: "Not/A_Zone" }).when, /Not/);
  for (const start of ["tomorrow", "2026-13-99T99:99", "<b>", {}, [], NaN, Infinity, null]) assert.equal(ev({ start }).when, "", String(start));
  assert.equal(Fc.eventLine(good).when, "", "only event cards");
});

/* ----------------------------------------------------- chat tokens */

test("chat tokens are random, stable per chat, never the username, and only known ones open a chat", () => {
  let saved = {};
  const t = Fc.chatTokens(() => saved, (x) => { saved = JSON.parse(JSON.stringify(x)); });
  const a = t.tokenFor("alice");
  assert.match(a, Fc.TOKEN_RE);
  assert.ok(!a.includes("alice"));
  assert.equal(t.tokenFor("alice"), a);
  assert.notEqual(t.tokenFor("g:1234"), a);
  assert.equal(t.chatFor(a), "alice");
  for (const x of ["alice", "", "x", "__proto__", "constructor", "a".repeat(100), null, 5, a + "!"]) assert.equal(t.chatFor(x), null, String(x));
  const t2 = Fc.chatTokens(() => saved, () => {});
  assert.equal(t2.chatFor(a), "alice", "kept with the messenger's own data");
  t.prune((id) => id !== "alice");
  assert.equal(t.chatFor(a), null);
  const junk = Fc.chatTokens(() => ({ "bad token": "x", __proto__: { evil: "y" }, ok_token_123456: 7 }), () => {});
  assert.equal(junk.chatFor("ok_token_123456"), null);
});

/* ------------------------------------------------- presence bridge */

const now = Date.now();
const state = {
  signedIn: true, unread: 12,
  chats: [
    { token: "tok_AAAAAAAAAAAA", name: "Ann", avatar: "data:image/png;base64,iVBORw0KGgo=" },
    { token: "tok_BBBBBBBBBBBB", name: "Book club", avatar: "https://evil.example/t.png" },
    { token: "tok_CCCCCCCCCCCC", name: "Bob" + C(0x202e) + "\n", avatar: "data:image/svg+xml;base64,PHN2Zz4=" },
    { token: "bad", name: "Short token" },
    { token: "tok_DDDDDDDDDDDD", name: "" },
    { token: "tok_EEEEEEEEEEEE", name: "Big", avatar: "data:image/jpeg;base64," + "A".repeat(30000) },
    ...Array.from({ length: 12 }, (_, i) => ({ token: "tok_more" + String(i).padStart(8, "0"), name: "Extra " + i })),
  ],
};

parity("the bridge status is exactly what FreeCore's cleanStatus accepts", () => {
  const st = Fc.bridgeStatus(state, { share: true, chats: true }, now);
  assert.deepEqual(Object.keys(st), ["v", "at", "signedIn", "unread", "chats"]);
  const seen = M.cleanStatus(JSON.stringify(st), now);
  assert.equal(seen.available, true);
  assert.equal(seen.signedIn, true);
  assert.equal(seen.unread, 12);
  assert.equal(seen.chats.length, 8);
  assert.deepEqual(seen.chats.map((c) => c.token), st.chats.map((c) => c.t), "FreeCore keeps every chat we send");
  assert.deepEqual(seen.chats.map((c) => c.name), st.chats.map((c) => c.name));
  assert.equal(seen.chats[0].avatar, "data:image/png;base64,iVBORw0KGgo=");
  assert.ok(st.chats.every((c) => !c.avatar || /^data:image\/(png|jpeg|webp);base64,/.test(c.avatar)));
  assert.equal(st.chats[2].name, "Bob");
  // Without "recent chats": only signed in + unread.
  const plain = Fc.bridgeStatus(state, { share: true, chats: false }, now);
  assert.deepEqual(Object.keys(plain), ["v", "at", "signedIn", "unread"]);
  assert.deepEqual(M.cleanStatus(plain, now).chats, []);
  // Off: FreeCore sees nothing.
  assert.deepEqual(Fc.bridgeStatus(state, { share: false, chats: true }, now), { v: 1, off: true });
  assert.equal(M.cleanStatus({ v: 1, off: true }, now).available, false);
  // Signed out: no unread, no chats.
  const out = M.cleanStatus(Fc.bridgeStatus({ signedIn: false, unread: 5, chats: state.chats }, { share: true, chats: true }, now), now);
  assert.equal(out.signedIn, false);
  assert.equal(out.unread, 0);
  assert.deepEqual(out.chats, []);
  for (const unread of [-1, NaN, Infinity, "7", 1e9, 2.7]) assert.ok(Number.isInteger(M.cleanStatus(Fc.bridgeStatus({ signedIn: true, unread }, { share: true }, now), now).unread));
});

test("the bridge never carries usernames, message text or anything beyond the spec", () => {
  const st = Fc.bridgeStatus({ ...state, username: "alice", text: "secret", preview: "hi", keys: { x: 1 }, chats: state.chats.map((c) => ({ ...c, id: "alice", username: "alice", preview: "secret", unread: 3 })) }, { share: true, chats: true }, now);
  const json = JSON.stringify(st);
  assert.doesNotMatch(json, /alice|secret|preview|username|keys/);
  for (const c of st.chats) assert.deepEqual(Object.keys(c).filter((k) => !["t", "name", "avatar"].includes(k)), []);
  // In app.js, the recent chats come from names people chose, with a random token.
  const bc = fn("bridgeChats");
  assert.match(bc, /token: fcTokens\.tokenFor\(id\)/);
  assert.match(bc, /c\.nickname \|\| Logic\.cleanName\(profileOf\(id\)\.display, 40\)/);
  assert.match(bc, /if \(!name\) continue;/, "a chat known only by its username is left out");
  assert.doesNotMatch(bc, /"@"|chatTitle|preview|\.text|members/);
  assert.match(fn("publishBridge"), /fcBridge\.publish\(\{ signedIn: true, unread: unreadTotal\(\), chats: opts\.chats \? bridgeChats\(\) : undefined \}, opts\)/);
  // Signing out clears it before the account's data goes.
  assert.match(app, /fcBridge\.clear\(\); \/\/ the Free apps forget this account too\n  store\.clearAll\(\);/);
  assert.match(app, /settings\.fcBridge !== false/, "unread count on by default");
  assert.match(app, /settings\.fcChats === true/, "recent chats off by default");
});

test("bridge publisher: writes the key and the channel, skips repeats, refreshes `at`, clears on sign-out", () => {
  const mem = new Map();
  const storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const posts = [];
  let t = 1_000_000;
  const pub = Fc.bridgePublisher({ storage, channel: { postMessage: (m) => posts.push(structuredClone(m)) }, now: () => t });
  pub.publish({ signedIn: true, unread: 3 }, { share: true });
  assert.deepEqual(JSON.parse(mem.get(Fc.BRIDGE_KEY)), { v: 1, at: t, signedIn: true, unread: 3 });
  assert.deepEqual(posts.at(-1), { type: "status", status: { v: 1, at: t, signedIn: true, unread: 3 } });
  t += 1000;
  pub.publish({ signedIn: true, unread: 3 }, { share: true });
  assert.equal(posts.length, 1, "nothing changed: nothing written");
  t += Fc.BRIDGE_REFRESH_MS;
  pub.publish({ signedIn: true, unread: 3 }, { share: true });
  assert.equal(posts.length, 2, "refreshed");
  assert.equal(JSON.parse(mem.get(Fc.BRIDGE_KEY)).at, t);
  pub.publish({ signedIn: true, unread: 4 }, { share: true });
  assert.equal(JSON.parse(mem.get(Fc.BRIDGE_KEY)).unread, 4);
  pub.publish({ signedIn: true, unread: 4 }, { share: false });
  assert.equal(mem.has(Fc.BRIDGE_KEY), false, "turned off: the key is removed");
  assert.deepEqual(posts.at(-1), { type: "status", status: { v: 1, off: true } });
  pub.publish({ signedIn: true, unread: 4 }, { share: true });
  pub.clear();
  assert.equal(mem.has(Fc.BRIDGE_KEY), false);
  assert.deepEqual(posts.at(-1).status, { v: 1, at: t, signedIn: false, unread: 0 });
  if (haveCore) assert.equal(M.cleanStatus(posts.at(-1).status, t).signedIn, false);
  // A storage that throws (private mode, full disk) doesn't break anything.
  const bad = Fc.bridgePublisher({ storage: { setItem() { throw new Error("full"); }, removeItem() { throw new Error("no"); } }, channel: null });
  bad.publish({ signedIn: true, unread: 1 }, { share: true });
  bad.clear();
});

/* --------------------------------------------------------- pick mode */

test("pick: the address matches FreeCore's pick mode", () => {
  const r = Fc.pickReceiver({ origin: ORIGIN });
  const p = r.start("maps", "alice");
  assert.match(p.id, /^[A-Za-z0-9_-]{16,64}$/);
  const u = new URL(p.url, ORIGIN);
  assert.equal(u.pathname, "/FreeCore/FreeMaps/");
  assert.equal(u.searchParams.get("pick"), "1");
  assert.equal(u.searchParams.get("return"), "messenger");
  assert.equal(u.searchParams.get("pid"), p.id);
  assert.equal(u.hash, "#/");
  assert.equal(r.start("messenger", "alice"), null);
  assert.equal(r.start("hub", "alice"), null);
  assert.equal(r.start("__proto__", "alice"), null);
  assert.equal(Fc.pickUrl("maps", "short"), null);
});

test("pick listener: wrong id, origin, window, version, expired and replayed returns are refused", () => {
  let t = 5_000_000;
  const r = Fc.pickReceiver({ origin: ORIGIN, now: () => t });
  const win = { closed: false }, other = { closed: false };
  const card = { v: 1, app: "maps", kind: "place", title: "Meet here", route: "#/@1,2,15" };
  const { id } = r.start("maps", "alice");
  r.setWindow(win);
  const msg = (o = {}) => ({ type: "fc-pick", v: 1, id, card, ...o });
  assert.equal(r.handle(msg({ id: "x".repeat(24) })), null, "wrong id");
  assert.equal(r.handle(msg(), { origin: "https://evil.example", source: win }), null, "wrong origin");
  assert.equal(r.handle(msg(), { origin: "null", source: win }), null, "opaque origin");
  assert.equal(r.handle(msg(), { origin: ORIGIN, source: other }), null, "another window");
  assert.equal(r.handle(msg(), { origin: ORIGIN, source: null }), null, "no window");
  assert.equal(r.handle(msg({ v: 2 })), null);
  assert.equal(r.handle(msg({ type: "fc-pick-ok" })), null);
  for (const junk of [null, "junk", 5, [], { type: "fc-pick" }]) assert.equal(r.handle(junk), null);
  assert.equal(r.handle(msg({ card: { ...card, route: "javascript:alert(1)" } })), null, "invalid card ignored");
  assert.equal(r.handle(msg({ card: { ...card, app: "messenger" } })), null);
  assert.ok(r.pending(), "still waiting after junk");
  const ok = r.handle(msg({ card: { ...card, extra: "<b>" } }), { origin: ORIGIN, source: win });
  assert.deepEqual(ok, { card, chat: "alice" });
  assert.equal(r.handle(msg()), null, "single use (the channel copy of the same answer)");
  assert.equal(r.handle(msg(), { origin: ORIGIN, source: win }), null, "replayed");
  assert.equal(r.pending(), null);

  // Over the channel (no event): accepted too, once.
  const p2 = r.start("music", "g:abc");
  assert.deepEqual(r.handle({ type: "fc-pick", v: 1, id: p2.id, card: { ...card, app: "music" } }).chat, "g:abc");
  // A new pick replaces the old one: the old id no longer counts.
  const p3 = r.start("maps", "bob");
  const p4 = r.start("maps", "bob");
  assert.equal(r.handle({ type: "fc-pick", v: 1, id: p3.id, card }), null);
  // Expired after 10 minutes.
  t += Fc.PICK_TIMEOUT_MS + 1;
  assert.equal(r.handle({ type: "fc-pick", v: 1, id: p4.id, card }), null, "expired");
  assert.equal(r.pending(), null);
  // Cancel ends it quietly.
  const p5 = r.start("notes", "bob");
  assert.deepEqual(r.handle({ type: "fc-pick-cancel", v: 1, id: p5.id }), { cancel: true, chat: "bob" });
  assert.equal(r.handle({ type: "fc-pick", v: 1, id: p5.id, card }), null);
  // expired() drops a stale pick for the window watcher.
  r.start("maps", "bob");
  t += Fc.PICK_TIMEOUT_MS + 1;
  assert.equal(r.expired(), true);
});

parity("pick: a card in the exact message FreeCore's returnCard posts is accepted", async () => {
  // core/messenger.js posts { type: "fc-pick", v: 1, id, card: validateCard(card) }.
  const src = readFileSync(coreUrl, "utf8");
  assert.match(src, /post\(\{ type: "fc-pick", v: 1, id: p\.id, card: c \}\)/);
  assert.match(src, /post\(\{ type: "fc-pick-cancel", v: 1, id: p\.id \}\)/);
  const r = Fc.pickReceiver({ origin: ORIGIN });
  const { id } = r.start("games", "alice");
  const card = M.makeCard({ app: "games", kind: "challenge", title: "Beat my Snake score", subtitle: "4,200 points", route: "#/play/snake?seed=77&beat=4200", data: { score: 4200 } });
  assert.deepEqual(r.handle({ type: "fc-pick", v: 1, id, card }).card, card);
});

test("app.js: the Apps drawer opens the pick address and the answer only fills the composer", () => {
  assert.match(fn("startPick"), /fcPicks\.start\(appId, chat\)/);
  assert.match(fn("startPick"), /window\.open\(p\.url, "_blank"\)/);
  assert.match(app, /fcPicks\.handle\(e\.data, \{ origin: e\.origin, source: e\.source \}\)/);
  assert.match(app, /fcPicks = Fc\.pickReceiver\(\{ origin: location\.origin \}\)/);
  const res = fn("onPickResult");
  assert.match(res, /putInComposer\(r\.chat, Fc\.cardToText\(r\.card\), r\.card\)/);
  assert.doesNotMatch(res, /sendText|deliver|sendSpecial|sendPayload/, "never sends by itself");
  assert.doesNotMatch(fn("putInComposer"), /sendText|deliver|sendSpecial|sendPayload/);
});
