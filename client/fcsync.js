// Live "watch together" (FreeVideo), "listen along" (FreeMusic), live
// location (FreeMaps, app "maps") and play together (FreeGames, app "games"):
// the messenger's half of FreeCore's fc-sync sessions. See INTEGRATION.md,
// "Ephemeral sync: watch together / listen along", "Live location over
// fc-sync" and "Play together over fc-sync".
//
// A Free app tab on this site talks to us on BroadcastChannel("fc-sync"). Once
// the user has bound a session to a chat (sent the live card there, or tapped
// Join on one they received and confirmed), its messages go to that chat as
// ephemeral { kind: "fc-sync", app, sid, m } payloads (the VR Loft's path:
// never stored, never in history, backups or on the server), and the chat's
// come back to the app tab. Only while that chat is the open one.
//
// This is the messenger's OWN copy of FreeCore's validateSync, validateLoc and
// validateGame rules (core/messenger.js); tests/fcsync.test.mjs runs both on
// the same vectors.
// No DOM and no network: the channel, the sender, the clock and storage are
// passed in.
import { validateCard, cleanRoute } from "./fccard.js";

export const SYNC_CHANNEL = "fc-sync";
export const SYNC_VERSION = 1;
export const SYNC_APPS = Object.freeze(["video", "music"]);
export const SYNC_TYPES = Object.freeze(["hello", "join", "state", "leave"]);
export const RELAY_STATUSES = Object.freeze(["ready", "waiting", "ended"]);
export const SYNC_LIMITS = Object.freeze({
  raw: 1024,            // characters of JSON, refused before parsing
  item: 200,
  tMax: 1e7,
  rateMin: 0.25, rateMax: 4,
  trackMax: 9999,
  seqMax: Number.MAX_SAFE_INTEGER,
  skewMs: 10 * 60e3,    // `at` further than this from our clock: dropped
});
export const SYNC_ID_RE = /^[A-Za-z0-9_-]{16,32}$/;
// Live location (FreeMaps): its own validator; validateSync never takes "maps".
export const LOC_APP = "maps";
export const LOC_TYPES = Object.freeze(["hello", "join", "loc", "leave"]);
export const LOC_LIMITS = Object.freeze({
  raw: 512,              // characters of JSON, refused before parsing
  accMin: 5,             // m: an accuracy is never finer than this
  accMax: 5000,          // m: a worse fix is refused
  maxMs: 8 * 3600e3,     // a share lasts at most this long
  untilSlackMs: 60e3,    // `until` may be this much later than at + maxMs
});
// Play together (FreeGames): its own validator too (validateGame).
export const GAME_APP = "games";
export const GAME_IDS = Object.freeze(["fourup", "flipside", "checkers", "mancala"]);
export const GAME_NAMES = Object.freeze({ fourup: "Four Up", flipside: "Flipside", checkers: "Checkers", mancala: "Mancala" });
export const GAME_TYPES = Object.freeze(["hello", "join", "move", "state", "sync", "ctl", "leave"]);
export const GAME_ACTS = Object.freeze(["resign", "rematch", "accept", "decline"]);
export const GAME_SIDES = Object.freeze(["host", "guest"]);
export const GAME_LIMITS = Object.freeze({
  raw: 1024,     // characters of JSON, refused before parsing
  round: 999,    // r: rematch number
  moveNo: 9999,  // n: moves played so far in this round
  mv: 48,        // a move: [0-9a-z] parts joined by "." (a column, a square, a jump path)
  st: 640,       // a position: [0-9a-z] with "," "." ":" separators
});
// Every app whose sessions the relay carries (payloads, relay answers, stored bindings).
export const RELAY_APPS = Object.freeze([...SYNC_APPS, LOC_APP, GAME_APP]);
const FROM_RE = /^[A-Za-z0-9_-]{8,32}$/;
const ITEM_RE = /^[A-Za-z0-9\-._~!$&'()*+,;=:@%/]{1,200}$/;
const COMMON_KEYS = ["v", "type", "sid", "app", "from", "seq", "at", "host"];
const TYPE_KEYS = { hello: ["item", "route"], join: [], leave: [], state: ["t", "playing", "rate", "track"] };
const LOC_TYPE_KEYS = { hello: ["until"], join: [], leave: [], loc: ["lat", "lon", "acc", "until"] };
const GAME_MV_RE = /^[0-9a-z]{1,3}(?:\.[0-9a-z]{1,3}){0,15}$/;
const GAME_ST_RE = /^[0-9a-z,.:]+$/;
const GAME_HASH_RE = /^[0-9a-f]{8}$/;
const GAME_TYPE_KEYS = {
  hello: ["game", "first", "r", "n", "h"], join: ["game"], leave: [],
  move: ["game", "r", "n", "mv", "h"], state: ["game", "r", "n", "st", "h", "first", "resigned"],
  sync: ["game", "r", "n", "h"], ctl: ["game", "r", "act"],
};
const GAME_REQUIRED = { move: ["game", "r", "n", "mv"], state: ["game", "r", "n", "st", "h", "first"], sync: ["game", "r", "n"], ctl: ["game", "r", "act"] };
const intIn = (v, max) => Number.isSafeInteger(v) && v >= 0 && v <= max;
const own = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);
const isPlain = (v) => v != null && typeof v === "object" && !Array.isArray(v);
const finite = (n) => typeof n === "number" && Number.isFinite(n);
const round5 = (v) => { const r = Math.round(v * 1e5) / 1e5; return r === 0 ? 0 : r; }; // no -0

// What the relay itself allows (INTEGRATION.md steps 2, 5, 6, 7).
export const RELAY_LIMITS = Object.freeze({
  payload: 1536,          // a chat payload, as JSON
  outPerSec: 10,          // app -> chat, per session (the newest state waits for room)
  inPerSender: 30,        // chat -> app, per sender per chat
  inPerChat: 60,          // chat -> app, per chat
  silenceMs: 30e3,        // the app tab quiet this long (it says hello every 5 s): ended
  // Games and live location run in tabs that are often in the background, where
  // Chrome slows timers to about once a minute after 5 minutes: allow longer.
  silenceBgMs: 150e3,
  firstContactMs: 10 * 60e3, // a binding the app tab has never spoken to yet (the
                          // guest still has to tap Join in the app): ended after this
  maxAgeMs: 12 * 3600e3,  // bindings are forgotten after 12 h
  staleOtherMs: 12e3,     // another messenger tab said "ready" this recently: it relays, we keep quiet
});
const STORE_KEY = "fc-sync.bindings"; // sessionStorage: this tab only, never fm.*

/* ------------------------------------------------------------ validation */

function syncInput(x) {
  let raw = x;
  if (typeof x !== "string") { try { raw = JSON.stringify(x); } catch (e) { return null; } }
  if (typeof raw !== "string" || raw.length > SYNC_LIMITS.raw) return null;
  let o;
  try { o = JSON.parse(raw); } catch (e) { return null; }
  return isPlain(o) ? o : null;
}

// validateSync(anything, { now }) -> a fresh, clean message or null. Never throws.
// Strict: unknown keys (so "__proto__", "constructor"...) reject the whole message.
export function validateSync(x, { now } = {}) {
  const o = syncInput(x);
  if (!o) return null;
  const type = own(o, "type") ? o.type : null;
  if (typeof type !== "string" || !SYNC_TYPES.includes(type)) return null;
  const allowed = new Set([...COMMON_KEYS, ...TYPE_KEYS[type]]);
  for (const k of Object.keys(o)) if (!allowed.has(k)) return null;
  if (o.v !== SYNC_VERSION) return null;
  if (typeof o.sid !== "string" || !SYNC_ID_RE.test(o.sid)) return null;
  if (typeof o.app !== "string" || !SYNC_APPS.includes(o.app)) return null;
  if (typeof o.from !== "string" || !FROM_RE.test(o.from)) return null;
  if (!Number.isSafeInteger(o.seq) || o.seq < 0 || o.seq > SYNC_LIMITS.seqMax) return null;
  if (!finite(o.at) || o.at < 1e12 || o.at > 1e14) return null;
  if (finite(now) && Math.abs(o.at - now) > SYNC_LIMITS.skewMs) return null;
  if (own(o, "host") && typeof o.host !== "boolean") return null;
  const m = { v: SYNC_VERSION, type, sid: o.sid, app: o.app, from: o.from, seq: o.seq, at: o.at, host: o.host === true };
  if (type === "state") {
    if (!finite(o.t) || o.t < 0 || o.t > SYNC_LIMITS.tMax) return null;
    if (typeof o.playing !== "boolean") return null;
    if (!finite(o.rate) || o.rate < SYNC_LIMITS.rateMin || o.rate > SYNC_LIMITS.rateMax) return null;
    m.t = o.t; m.playing = o.playing; m.rate = o.rate;
    if (own(o, "track")) {
      if (!Number.isInteger(o.track) || o.track < 0 || o.track > SYNC_LIMITS.trackMax) return null;
      m.track = o.track;
    }
  } else if (type === "hello") {
    if (own(o, "item")) { if (typeof o.item !== "string" || !ITEM_RE.test(o.item)) return null; m.item = o.item; }
    if (own(o, "route")) { const r = cleanRoute(o.route); if (!r) return null; m.route = r; }
  }
  return m;
}

// validateLoc(anything, { now }) -> a fresh, clean live location message or
// null. Never throws. Strict like validateSync: any other key refuses it.
export function validateLoc(x, { now } = {}) {
  let raw = x;
  if (typeof x !== "string") { try { raw = JSON.stringify(x); } catch (e) { return null; } }
  if (typeof raw !== "string" || raw.length > LOC_LIMITS.raw) return null;
  let o;
  try { o = JSON.parse(raw); } catch (e) { return null; }
  if (!isPlain(o)) return null;
  const type = own(o, "type") ? o.type : null;
  if (typeof type !== "string" || !LOC_TYPES.includes(type)) return null;
  const allowed = new Set([...COMMON_KEYS, ...LOC_TYPE_KEYS[type]]);
  for (const k of Object.keys(o)) if (!allowed.has(k)) return null;
  if (o.v !== SYNC_VERSION || o.app !== LOC_APP) return null;
  if (typeof o.sid !== "string" || !SYNC_ID_RE.test(o.sid)) return null;
  if (typeof o.from !== "string" || !FROM_RE.test(o.from)) return null;
  if (!Number.isSafeInteger(o.seq) || o.seq < 0 || o.seq > SYNC_LIMITS.seqMax) return null;
  if (!finite(o.at) || o.at < 1e12 || o.at > 1e14) return null;
  if (finite(now) && Math.abs(o.at - now) > SYNC_LIMITS.skewMs) return null;
  if (own(o, "host") && typeof o.host !== "boolean") return null;
  const m = { v: SYNC_VERSION, type, sid: o.sid, app: LOC_APP, from: o.from, seq: o.seq, at: o.at, host: o.host === true };
  if (own(o, "until") || type === "loc") {
    if (!Number.isSafeInteger(o.until) || o.until <= o.at || o.until > o.at + LOC_LIMITS.maxMs + LOC_LIMITS.untilSlackMs) return null;
    m.until = o.until;
  }
  if (type === "loc") {
    if (!m.host) return null; // only the sharer sends a position
    if (!finite(o.lat) || o.lat < -90 || o.lat > 90) return null;
    if (!finite(o.lon) || o.lon < -180 || o.lon > 180) return null;
    if (!finite(o.acc) || o.acc < 0 || o.acc > LOC_LIMITS.accMax) return null;
    m.lat = round5(o.lat); m.lon = round5(o.lon); m.acc = Math.max(LOC_LIMITS.accMin, Math.ceil(o.acc));
  }
  return m;
}

// validateGame(anything, { now }) -> a fresh, clean game message or null.
// Never throws. Strict like validateSync: any other key, or a missing required
// one, refuses it. Only the host sends "state", only a guest sends "sync".
export function validateGame(x, { now } = {}) {
  let raw = x;
  if (typeof x !== "string") { try { raw = JSON.stringify(x); } catch (e) { return null; } }
  if (typeof raw !== "string" || raw.length > GAME_LIMITS.raw) return null;
  let o;
  try { o = JSON.parse(raw); } catch (e) { return null; }
  if (!isPlain(o)) return null;
  const type = own(o, "type") ? o.type : null;
  if (typeof type !== "string" || !GAME_TYPES.includes(type)) return null;
  const allowed = new Set([...COMMON_KEYS, ...GAME_TYPE_KEYS[type]]);
  for (const k of Object.keys(o)) if (!allowed.has(k)) return null;
  for (const k of GAME_REQUIRED[type] || []) if (!own(o, k)) return null;
  if (o.v !== SYNC_VERSION || o.app !== GAME_APP) return null;
  if (typeof o.sid !== "string" || !SYNC_ID_RE.test(o.sid)) return null;
  if (typeof o.from !== "string" || !FROM_RE.test(o.from)) return null;
  if (!Number.isSafeInteger(o.seq) || o.seq < 0 || o.seq > SYNC_LIMITS.seqMax) return null;
  if (!finite(o.at) || o.at < 1e12 || o.at > 1e14) return null;
  if (finite(now) && Math.abs(o.at - now) > SYNC_LIMITS.skewMs) return null;
  if (own(o, "host") && typeof o.host !== "boolean") return null;
  const m = { v: SYNC_VERSION, type, sid: o.sid, app: GAME_APP, from: o.from, seq: o.seq, at: o.at, host: o.host === true };
  if (type === "state" && !m.host) return null; // only the host sends a full position
  if (type === "sync" && m.host) return null;   // ...and only the guest asks for one
  if (own(o, "game")) { if (typeof o.game !== "string" || !GAME_IDS.includes(o.game)) return null; m.game = o.game; }
  if (own(o, "r")) { if (!intIn(o.r, GAME_LIMITS.round)) return null; m.r = o.r; }
  if (own(o, "n")) { if (!intIn(o.n, GAME_LIMITS.moveNo)) return null; m.n = o.n; }
  if (own(o, "h")) { if (typeof o.h !== "string" || !GAME_HASH_RE.test(o.h)) return null; m.h = o.h; }
  if (own(o, "first")) { if (typeof o.first !== "string" || !GAME_SIDES.includes(o.first)) return null; m.first = o.first; }
  if (own(o, "mv")) { if (typeof o.mv !== "string" || o.mv.length > GAME_LIMITS.mv || !GAME_MV_RE.test(o.mv)) return null; m.mv = o.mv; }
  if (own(o, "st")) { if (typeof o.st !== "string" || o.st.length > GAME_LIMITS.st || !GAME_ST_RE.test(o.st)) return null; m.st = o.st; }
  if (own(o, "resigned")) { if (typeof o.resigned !== "string" || !GAME_SIDES.includes(o.resigned)) return null; m.resigned = o.resigned; }
  if (own(o, "act")) { if (typeof o.act !== "string" || !GAME_ACTS.includes(o.act)) return null; m.act = o.act; }
  return m;
}

// Everything the relay carries: a watch / listen message, a live location one
// or a game one.
export function validateRelayed(x, opts) { return validateSync(x, opts) || validateLoc(x, opts) || validateGame(x, opts); }

// Our own local-only answer, { v: 1, type: "relay", sid, app, status } (also
// how we read another messenger tab's).
export function validateRelay(x) {
  const o = syncInput(x);
  if (!o || o.type !== "relay") return null;
  for (const k of Object.keys(o)) if (!["v", "type", "sid", "app", "status"].includes(k)) return null;
  if (o.v !== SYNC_VERSION || typeof o.sid !== "string" || !SYNC_ID_RE.test(o.sid)) return null;
  if (typeof o.app !== "string" || !RELAY_APPS.includes(o.app) || typeof o.status !== "string" || !RELAY_STATUSES.includes(o.status)) return null;
  return { v: SYNC_VERSION, type: "relay", sid: o.sid, app: o.app, status: o.status };
}

// A live card (step 1): a valid card from FreeVideo or FreeMusic whose
// data.sync is a session id -> { sid, app, card }; or FreeMaps' "Live
// location" card (kind "location", data.until in the next 8 h 10 min)
// -> { sid, app: "maps", card, until }; or FreeGames' "Play <game> with me"
// card (kind "play", data.game one of GAME_IDS, data.first "host" | "guest")
// -> { sid, app: "games", card }. Anything else -> null.
export function liveCard(x, { now = Date.now() } = {}) {
  const c = isPlain(x) ? validateCard(x) : null;
  if (!c || !RELAY_APPS.includes(c.app) || !c.data || typeof c.data.sync !== "string" || !SYNC_ID_RE.test(c.data.sync)) return null;
  if (c.app === GAME_APP) {
    if (c.kind !== "play" || !GAME_IDS.includes(c.data.game) || !GAME_SIDES.includes(c.data.first)) return null;
    return { sid: c.data.sync, app: GAME_APP, card: c };
  }
  if (c.app !== LOC_APP) return { sid: c.data.sync, app: c.app, card: c };
  const until = c.data.until;
  if (c.kind !== "location" || !finite(until) || !finite(now) || until <= now || until > now + LOC_LIMITS.maxMs + SYNC_LIMITS.skewMs) return null;
  return { sid: c.data.sync, app: LOC_APP, card: c, until };
}
export const joinLabel = (app) => (app === GAME_APP ? "Play" : app === LOC_APP ? "See live location" : app === "music" ? "Listen along" : "Watch together");
// The game's display name ("Four Up"), or "" for anything else.
export const gameName = (game) => (typeof game === "string" && GAME_IDS.includes(game) ? GAME_NAMES[game] : "");
// barLabel(app, role, game): game only for app "games".
export function barLabel(app, role, game) {
  if (app === GAME_APP) { const g = gameName(game); return g ? "Playing " + g + (role === "host" ? " (host)" : "") : "Playing"; }
  return app === LOC_APP ? (role === "guest" ? "Seeing live location" : "Sharing live location")
    : app === "music" ? "Listening along" : "Watching together";
}
export const syncIcon = (app) => (app === GAME_APP ? "🎲 " : app === LOC_APP ? "📍 " : app === "music" ? "🎧 " : "🍿 ");
// The question Play asks before a game binds (INTEGRATION.md, play together).
export function gameJoinText(game, name) {
  return "Play " + (gameName(game) || "a game") + " with " + name + "? While this chat is open, FreeMessenger passes your moves between your FreeGames and theirs.";
}
// ‹until, local time›: "14:30", or "Sat 01:15" when it isn't today.
export function untilClock(until, now = Date.now()) {
  const d = new Date(until);
  if (!finite(until) || Number.isNaN(d.getTime())) return "";
  const time = { hour: "2-digit", minute: "2-digit" };
  try {
    return new Date(now).toDateString() === d.toDateString() ? d.toLocaleTimeString([], time) : d.toLocaleString([], { weekday: "short", ...time });
  } catch (e) { return d.toISOString().slice(11, 16) + " UTC"; }
}
// The question Join asks before a live location binds (INTEGRATION.md step 5).
export function locJoinText(name, until, now = Date.now()) {
  return "See " + name + "'s live location? While this chat is open, FreeMessenger passes their position from their FreeMaps to yours until " +
    untilClock(until, now) + ". Your own location isn't shared.";
}

// A payload from the chat (step 6): exactly { kind, app, sid, m } (plus the
// group id the transport adds), at most RELAY_LIMITS.payload of JSON.
// -> { app, sid, m } with m NOT yet validated, or null.
export function cleanSyncPayload(p) {
  if (!isPlain(p)) return null;
  let raw;
  try { raw = JSON.stringify(p); } catch (e) { return null; }
  if (typeof raw !== "string" || raw.length > RELAY_LIMITS.payload) return null;
  for (const k of Object.keys(p)) if (!["kind", "app", "sid", "m", "gid"].includes(k)) return null;
  if (p.kind !== "fc-sync" || typeof p.app !== "string" || !RELAY_APPS.includes(p.app)) return null;
  if (typeof p.sid !== "string" || !SYNC_ID_RE.test(p.sid) || !isPlain(p.m)) return null;
  return { app: p.app, sid: p.sid, m: p.m };
}

export function windowLimiter(n, ms, now) {
  const times = [];
  const prune = () => { const t = now(); while (times.length && t - times[0] >= ms) times.shift(); return t; };
  return {
    take() { const t = prune(); if (times.length >= n) return false; times.push(t); return true; },
    wait() { prune(); return times.length < n ? 0 : Math.max(1, ms - (now() - times[0])); },
  };
}

/* ----------------------------------------------------------------- relay */

// syncRelay({ channel, send, openChat, chatOk, now, timers, storage, onChange })
//   channel   a BroadcastChannel("fc-sync") (or a stand-in with postMessage /
//             onmessage); null = no relaying at all
//   send(chat, payload)   sends an EPHEMERAL payload to the chat (Loft path)
//   openChat()            the chat open in this tab now, or null
//   chatOk(chat)          false once the chat is gone (left, deleted, blocked)
//   storage   sessionStorage (optional): bindings survive a reload of this tab
//   pack      { chat(id), unchat(s), member(chat, name), unmember(chat, s) }:
//             how a chat and the host member are written to storage (app.js
//             uses the opaque chat tokens, so no username is ever written
//             there); each may return null (then that binding isn't kept)
//   onChange()            bindings changed (redraw the strip)
const SAME = Object.freeze({ chat: (x) => x, unchat: (x) => x, member: (c, x) => x, unmember: (c, x) => x });
export function syncRelay({ channel = null, send, openChat, chatOk = () => true, now = () => Date.now(),
  setTimeout: setT = (f, ms) => setTimeout(f, ms), clearTimeout: clearT = (id) => clearTimeout(id),
  storage = null, pack = SAME, onChange = () => {} } = {}) {
  const bindings = new Map();       // sid -> binding
  const otherReady = new Map();     // sid -> when another messenger tab last said "ready"
  const inLimits = new Map();       // "chat\nsender" or "chat" -> limiter
  const open = () => { try { return openChat() || null; } catch (e) { return null; } };
  const ok = (chat) => { try { return !!chatOk(chat); } catch (e) { return false; } };
  const post = (msg) => { try { if (channel) channel.postMessage(msg); } catch (e) {} };
  const changed = () => { try { onChange(); } catch (e) {} };
  const statusOf = (b) => (b.chat === open() ? "ready" : "waiting");
  const tell = (b, status) => { b.posted = status; post({ v: SYNC_VERSION, type: "relay", sid: b.sid, app: b.app, status }); };

  function save() {
    if (!storage) return;
    try {
      const list = [];
      for (const b of bindings.values()) {
        const chat = pack.chat(b.chat);
        const hostMember = b.role === "guest" ? pack.member(b.chat, b.hostMember) : undefined;
        if (typeof chat !== "string" || !chat || (b.role === "guest" && (typeof hostMember !== "string" || !hostMember))) continue;
        // A game's locked opponent, packed like hostMember (no username).
        const guestMember = b.guestMember ? pack.member(b.chat, b.guestMember) : undefined;
        if (b.guestMember && (typeof guestMember !== "string" || !guestMember)) continue;
        list.push({ sid: b.sid, app: b.app, chat, role: b.role, hostMember, guestMember, game: b.game || undefined, since: b.since, until: b.until || undefined });
      }
      if (list.length) storage.setItem(STORE_KEY, JSON.stringify(list)); else storage.removeItem(STORE_KEY);
    } catch (e) {}
  }
  function restore() {
    if (!storage) return;
    let list = null;
    try { list = JSON.parse(storage.getItem(STORE_KEY) || "null"); } catch (e) { list = null; }
    if (!Array.isArray(list)) return;
    const t = now();
    for (const x of list.slice(0, 32)) {
      if (!isPlain(x) || typeof x.sid !== "string" || !SYNC_ID_RE.test(x.sid) || !RELAY_APPS.includes(x.app)) continue;
      if (typeof x.chat !== "string" || !x.chat || x.chat.length > 80 || (x.role !== "host" && x.role !== "guest")) continue;
      if (x.role === "guest" && (typeof x.hostMember !== "string" || !x.hostMember || x.hostMember.length > 80)) continue;
      if (!finite(x.since) || x.since > t + 60e3 || t - x.since > RELAY_LIMITS.maxAgeMs) continue;
      // A live location ends at its `until`: one that has passed isn't restored.
      if (x.app === LOC_APP && (!finite(x.until) || x.until <= t || x.until > t + LOC_LIMITS.maxMs + SYNC_LIMITS.skewMs)) continue;
      // A game names its game; only the host's side can have a locked opponent.
      if (x.app === GAME_APP && !GAME_IDS.includes(x.game)) continue;
      const locked = x.app === GAME_APP && x.role === "host" && x.guestMember !== undefined;
      if (locked && (typeof x.guestMember !== "string" || !x.guestMember || x.guestMember.length > 80)) continue;
      let chat = null, host = "", guest = "";
      try {
        chat = pack.unchat(x.chat);
        if (x.role === "guest") host = pack.unmember(chat, x.hostMember);
        if (locked) guest = pack.unmember(chat, x.guestMember);
      } catch (e) { chat = null; }
      if (typeof chat !== "string" || !chat || (x.role === "guest" && (typeof host !== "string" || !host)) || !ok(chat)) continue;
      if (locked && (typeof guest !== "string" || !guest)) continue;
      const b = newBinding(x.sid, x.app, chat, x.role, host, x.since, x.app === LOC_APP ? x.until : 0, x.app === GAME_APP ? x.game : "");
      b.guestMember = guest;
      bindings.set(x.sid, b);
    }
    save();
  }
  function newBinding(sid, app, chat, role, hostMember, since = now(), until = 0, game = "") {
    const t = now();
    // guestMember (games, host's side): the one chat member whose game messages go through.
    return { sid, app, chat, role, hostMember: role === "guest" ? hostMember : "", guestMember: "", game, since, until, heard: false, quietSince: t, lastApp: 0,
      appFrom: "", appSeq: -1, posted: "", out: windowLimiter(RELAY_LIMITS.outPerSec, 1000, now), queued: null, flush: 0 };
  }

  function bind(card, chat, role, hostMember) {
    const lc = liveCard(card, { now: now() });
    if (!lc || typeof chat !== "string" || !chat) return null;
    if (role === "guest" && (typeof hostMember !== "string" || !hostMember)) return null;
    const old = bindings.get(lc.sid);
    if (old) drop(old);
    const b = newBinding(lc.sid, lc.app, chat, role, hostMember, now(), lc.app === LOC_APP ? lc.until : 0, lc.app === GAME_APP ? lc.card.data.game : "");
    bindings.set(b.sid, b);
    save();
    tell(b, statusOf(b));
    changed();
    return { sid: b.sid, app: b.app, chat: b.chat, role: b.role, ...(b.until ? { until: b.until } : {}), ...(b.game ? { game: b.game } : {}) };
  }
  function drop(b) {
    if (b.flush) { clearT(b.flush); b.flush = 0; }
    bindings.delete(b.sid);
    for (const k of [...inLimits.keys()]) if (k === b.chat || k.indexOf(b.chat + "\n") === 0) inLimits.delete(k);
  }
  // Ends a session here: forget it and tell the app tab. tellChat: on the
  // user's End (or sign-out) the people in the chat hear a leave from this
  // side's app id, so a host's End ends it for the guests too.
  function end(sid, { tellChat = false } = {}) {
    const b = bindings.get(sid);
    if (!b) return false;
    if (tellChat && b.appFrom && b.chat === open() && ok(b.chat)) {
      const leave = validateRelayed({ v: SYNC_VERSION, type: "leave", sid: b.sid, app: b.app, from: b.appFrom, seq: b.appSeq + 1, at: now(), host: b.role === "host" });
      if (leave) toChat(b, leave);
    }
    drop(b);
    save();
    tell(b, "ended");
    changed();
    return true;
  }

  function toChat(b, m) {
    try { send(b.chat, { kind: "fc-sync", app: b.app, sid: b.sid, m }); } catch (e) {}
  }
  function outgoing(b, m) {
    if (m.type !== "state" && m.type !== "loc") {
      // hello / join / leave (and a game's move / sync / ctl: each one an
      // event, none replaces another) are needed: counted, never refused.
      b.out.take();
      toChat(b, m);
      return;
    }
    if (b.out.take()) { b.queued = null; toChat(b, m); return; }
    // Over the limit: only the newest state (or position) waits for room.
    b.queued = m;
    if (!b.flush) {
      b.flush = setT(() => {
        b.flush = 0;
        const q = b.queued;
        b.queued = null;
        if (q && bindings.get(b.sid) === b && b.chat === open() && b.out.take()) toChat(b, q);
      }, b.out.wait() || 100);
    }
  }

  // Step 3-5: a message from an app tab on this device.
  function fromApp(data) {
    if (!isPlain(data)) return;
    if (data.type === "relay") { // another messenger tab answering
      const r = validateRelay(data);
      if (r && r.status === "ready") otherReady.set(r.sid, now());
      else if (r) otherReady.delete(r.sid);
      if (otherReady.size > 256) otherReady.clear();
      return;
    }
    const m = validateRelayed(data, { now: now() });
    if (!m) return;
    const b = bindings.get(m.sid);
    if (!b || b.app !== m.app) {
      if (m.type === "hello" || m.type === "join") {
        const t = otherReady.get(m.sid);
        // Another messenger tab relays this session: don't contradict it.
        if (!(t && now() - t < RELAY_LIMITS.staleOtherMs)) post({ v: SYNC_VERSION, type: "relay", sid: m.sid, app: m.app, status: "waiting" });
      }
      return;
    }
    // On a guest's device the app tab is never the host.
    if (b.role === "guest" && m.host) return;
    b.heard = true;
    b.lastApp = now();
    if (!b.appFrom || b.appFrom === m.from) { b.appFrom = m.from; b.appSeq = Math.max(b.appSeq, m.seq); }
    const status = statusOf(b);
    if (m.type === "hello" || m.type === "join" || status !== b.posted) tell(b, status);
    if (status === "ready") outgoing(b, m);
    if (m.type === "leave" && (!b.appFrom || m.from === b.appFrom)) end(b.sid);
  }

  function limited(key, n) {
    let l = inLimits.get(key);
    if (!l) {
      if (inLimits.size > 512) inLimits.clear();
      l = windowLimiter(n, 1000, now);
      inLimits.set(key, l);
    }
    return !l.take();
  }

  // Step 6: a payload that arrived in chat `chat` from member `sender`.
  // -> true when it went to the app tab.
  function fromChat(chat, sender, payload) {
    const p = cleanSyncPayload(payload);
    if (!p || typeof chat !== "string" || typeof sender !== "string" || !sender) return false;
    const b = bindings.get(p.sid);
    if (!b || b.chat !== chat || b.app !== p.app || chat !== open()) return false;
    if (limited(chat + "\n" + sender, RELAY_LIMITS.inPerSender) || limited(chat, RELAY_LIMITS.inPerChat)) return false;
    const m = validateRelayed(p.m, { now: now() });
    if (!m || m.sid !== p.sid || m.app !== p.app) return false;
    if (m.host && (b.role !== "guest" || sender !== b.hostMember)) return false;
    if (m.app === GAME_APP && !m.host) {
      // Two players: a guest hears only the host; the host only the first
      // member who spoke in this game (a leave doesn't count) from then on.
      if (b.role !== "host") return false;
      if (!b.guestMember && m.type !== "leave") { b.guestMember = sender; save(); }
      if (sender !== b.guestMember) return false;
    }
    post(m);
    // The host's leave ends a guest's session; in a game the opponent's leave
    // (their End) ends the host's too: there is nobody else to play.
    if (m.type === "leave" && (b.role === "guest" ? m.host : m.app === GAME_APP)) end(b.sid);
    return true;
  }

  // The open chat changed (or closed): ready / waiting for every session.
  function chatChanged() {
    for (const b of [...bindings.values()]) {
      if (!ok(b.chat)) { end(b.sid); continue; }
      const s = statusOf(b);
      if (s !== b.posted) tell(b, s);
      if (s !== "ready" && b.queued) b.queued = null;
    }
    changed();
  }
  // Once a second or so: silence, age, a live location's end time and chats
  // that are gone.
  function tick() {
    const t = now();
    for (const b of [...bindings.values()]) {
      if (!ok(b.chat)) end(b.sid);
      else if (t - b.since > RELAY_LIMITS.maxAgeMs) end(b.sid);
      else if (b.app === LOC_APP && !(t < b.until)) end(b.sid);
      else if (b.heard ? t - b.lastApp > (b.app === GAME_APP || b.app === LOC_APP ? RELAY_LIMITS.silenceBgMs : RELAY_LIMITS.silenceMs) : t - b.quietSince > RELAY_LIMITS.firstContactMs) end(b.sid);
    }
  }

  if (channel) {
    try {
      if (typeof channel.addEventListener === "function") channel.addEventListener("message", (e) => fromApp(e && e.data));
      else channel.onmessage = (e) => fromApp(e && e.data);
    } catch (e) {}
  }
  restore();

  return {
    bindHost: (card, chat) => bind(card, chat, "host"),
    bindGuest: (card, chat, hostMember) => bind(card, chat, "guest", hostMember),
    fromApp, fromChat, chatChanged, tick, end,
    endChat(chat) { let n = 0; for (const b of [...bindings.values()]) if (b.chat === chat && end(b.sid)) n++; return n; },
    endAll(opts) { for (const b of [...bindings.values()]) end(b.sid, opts); try { storage && storage.removeItem(STORE_KEY); } catch (e) {} },
    bound: (sid) => {
      const b = bindings.get(sid);
      return b ? { sid: b.sid, app: b.app, chat: b.chat, role: b.role, hostMember: b.hostMember, ...(b.until ? { until: b.until } : {}),
        ...(b.game ? { game: b.game } : {}), ...(b.guestMember ? { guestMember: b.guestMember } : {}) } : null;
    },
    forChat: (chat) => [...bindings.values()].filter((b) => b.chat === chat).map((b) => ({ sid: b.sid, app: b.app, role: b.role, ...(b.game ? { game: b.game } : {}) })),
    get size() { return bindings.size; },
  };
}
