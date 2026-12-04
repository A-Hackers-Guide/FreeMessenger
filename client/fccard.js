// The Free apps (FreeCore) side of FreeMessenger: share cards, the presence
// bridge and the Apps drawer's pick protocol. See INTEGRATION.md.
//
// This is the messenger's OWN copy of the card rules in FreeCore's
// core/messenger.js (tests/fccard.test.mjs runs both on the same vectors, so
// they can't drift apart), with its own copy of the app registry: a card can
// only ever name an app id, and where that app lives, its name, colour and
// icon come from here, never from the card.
//
// No DOM and no network at import time; only plain data and pure functions
// plus two small helpers (bridge publisher, pick receiver) that get their
// storage, channels and clock passed in.

export const ORIGIN = "https://a-hackers-guide.github.io";

// Copy of FreeCore core/apps.js (ids, names, paths, colours, icon names) plus
// an emoji for places that show text only (chat list, notifications).
export const FC_APPS = Object.freeze([
  { id: "hub", name: "FreeCore", path: "/FreeCore/", color: "#2f6fed", icon: "apps", emoji: "🧩" },
  { id: "music", name: "FreeMusic", path: "/FreeCore/FreeMusic/", color: "#e0405e", icon: "music", emoji: "🎵" },
  { id: "maps", name: "FreeMaps", path: "/FreeCore/FreeMaps/", color: "#1f9d6b", icon: "navigation", emoji: "🗺" },
  { id: "video", name: "FreeVideo", path: "/FreeCore/FreeVideo/", color: "#7a4dff", icon: "movie", emoji: "🎬" },
  { id: "weather", name: "FreeWeather", path: "/FreeCore/FreeWeather/", color: "#0b8fd6", icon: "cloud", emoji: "⛅" },
  { id: "books", name: "FreeBooks", path: "/FreeCore/FreeBooks/", color: "#a4652a", icon: "book", emoji: "📚" },
  { id: "notes", name: "FreeNotes", path: "/FreeCore/FreeNotes/", color: "#e08a00", icon: "note", emoji: "📝" },
  { id: "photos", name: "FreePhotos", path: "/FreeCore/FreePhotos/", color: "#c026d3", icon: "photo", emoji: "🖼" },
  { id: "games", name: "FreeGames", path: "/FreeCore/FreeGames/", color: "#e5484d", icon: "gamepad", emoji: "🎮" },
  { id: "math", name: "FreeArithmetic", path: "/FreeCore/FreeArithmetic/", color: "#65a30d", icon: "calc", emoji: "🧮" },
  { id: "tools", name: "FreeTools", path: "/FreeCore/FreeTools/", color: "#5b6b7f", icon: "build", emoji: "🧰" },
].map((a) => Object.freeze(a)));
const MESSENGER_PATH = "/FreeMessenger/";
export const appInfo = (id) => FC_APPS.find((a) => a.id === id) || null;
// The apps the Apps drawer offers (the hub has nothing to pick from).
export const PICK_APPS = Object.freeze(FC_APPS.filter((a) => a.id !== "hub"));

export const CARD_VERSION = 1;
export const CARD_LIMITS = Object.freeze({ raw: 4096, json: 2048, title: 120, subtitle: 160, route: 512, kind: 24, dataKeys: 16, dataString: 200 });
export const CARD_APPS = Object.freeze(FC_APPS.map((a) => a.id));

const own = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);
const isPlain = (v) => v != null && typeof v === "object" && !Array.isArray(v);
const loc = () => (typeof location !== "undefined" ? location : null);
const localHost = () => { const l = loc(); return !!l && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(l.hostname || ""); };
const siteBase = () => (localHost() ? loc().origin : ORIGIN);

/* ------------------------------------------------------------------ text */

const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b\u200c\u200e\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0e\ufeff\ufff0-\ufffb]/g;
const HAS_INVISIBLE = new RegExp(INVISIBLE.source);
export function cleanText(v, max) {
  if (typeof v !== "string") return "";
  let s = v.replace(/[\r\n\t\v\f]+/g, " ").replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
  const cps = Array.from(s);
  if (cps.length > max) s = cps.slice(0, Math.max(0, max - 1)).join("").trimEnd() + "…";
  return s;
}

/* ----------------------------------------------------------------- routes */

const ROUTE_RE = /^#\/[A-Za-z0-9\-._~!$&'()*+,;=:@%/?]*$/;
const squash = (s) => s.replace(/[\x00-\x20\x7f-\xa0]/g, "").toLowerCase();
export function cleanRoute(r) {
  if (typeof r !== "string" || r.length > CARD_LIMITS.route || !ROUTE_RE.test(r)) return null;
  if (r.startsWith("#//")) return null;
  let dec;
  try { dec = decodeURIComponent(r); } catch (e) { return null; }
  if (/[\u0000-\u001f\u007f-\u009f\\]/.test(dec) || HAS_INVISIBLE.test(dec)) return null;
  const flat = squash(dec);
  if (/(javascript|vbscript|livescript|mocha|data|blob|file|filesystem):/.test(flat) || flat.includes("://")) return null;
  return r;
}

/* ------------------------------------------------------------------ cards */

const KIND_RE = /^[a-z][a-z0-9-]{0,23}$/;
const DATA_KEY = /^[A-Za-z][A-Za-z0-9_]{0,23}$/;
function cleanData(d) {
  if (!isPlain(d)) return undefined;
  const out = {};
  let n = 0;
  for (const k of Object.keys(d)) {
    if (n >= CARD_LIMITS.dataKeys) break;
    if (!DATA_KEY.test(k) || k in Object.prototype) continue;
    const v = d[k];
    let c;
    if (typeof v === "string") c = cleanText(v, CARD_LIMITS.dataString);
    else if (typeof v === "number") c = Number.isFinite(v) ? Math.max(-1e15, Math.min(1e15, v)) : undefined;
    else if (typeof v === "boolean" || v === null) c = v;
    if (c === undefined) continue;
    out[k] = c;
    n++;
  }
  return n ? out : undefined;
}
function parseInput(x) {
  let raw = x;
  if (typeof x !== "string") { try { raw = JSON.stringify(x); } catch (e) { return null; } }
  if (typeof raw !== "string" || raw.length > CARD_LIMITS.raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

// validateCard(anything) -> a fresh, clean card, or null. Never throws.
export function validateCard(x) {
  const o = parseInput(x);
  if (!isPlain(o)) return null;
  if (!own(o, "v") || o.v !== CARD_VERSION) return null;
  const app = own(o, "app") ? o.app : null;
  if (typeof app !== "string" || !CARD_APPS.includes(app)) return null;
  const kind = own(o, "kind") ? o.kind : null;
  if (typeof kind !== "string" || !KIND_RE.test(kind)) return null;
  const title = cleanText(own(o, "title") ? o.title : "", CARD_LIMITS.title);
  if (!title) return null;
  const route = cleanRoute(own(o, "route") ? o.route : null);
  if (!route) return null;
  const card = { v: CARD_VERSION, app, kind, title, route };
  const subtitle = cleanText(own(o, "subtitle") ? o.subtitle : "", CARD_LIMITS.subtitle);
  if (subtitle) card.subtitle = subtitle;
  const data = cleanData(own(o, "data") ? o.data : null);
  if (data) card.data = data;
  if (JSON.stringify(card).length > CARD_LIMITS.json) return null;
  return card;
}

// A card that arrived inside a chat message: only an object (never JSON text).
export const messageCard = (x) => (isPlain(x) ? validateCard(x) : null);

// The page a card opens: the registered app's folder + the checked route.
export function cardUrl(card, { absolute = true } = {}) {
  const c = validateCard(card);
  if (!c) return null;
  const path = appInfo(c.app).path + c.route;
  return absolute ? siteBase() + path : path;
}

// The text old builds show (and that this build sends next to the card).
export function cardToText(card) {
  const c = validateCard(card);
  if (!c) return "";
  const head = c.subtitle ? `${c.title} · ${c.subtitle}` : c.title;
  return `${head}\nOpen in ${appInfo(c.app).name}: ${cardUrl(c)}`;
}

// Is this message text just the card's own text (made here or on the public
// site)? Then the card bubble alone shows it.
export function isCardText(text, card) {
  const c = validateCard(card);
  if (!c || typeof text !== "string") return false;
  const head = c.subtitle ? `${c.title} · ${c.subtitle}` : c.title;
  const tail = appInfo(c.app).path + c.route;
  const l = loc();
  const bases = [ORIGIN].concat(l && l.origin && /^https?:/.test(l.origin) ? [l.origin] : []);
  return bases.some((b) => text === `${head}\nOpen in ${appInfo(c.app).name}: ${b}${tail}`);
}

// One line of text for the chat list, search hits and notifications.
export function cardLabel(card) {
  const c = validateCard(card);
  if (!c) return "";
  return (c.kind === "event" ? "📅" : appInfo(c.app).emoji) + " " + c.title;
}

// &card= is base64url(UTF-8 JSON).
const b64urlEncode = (s) => {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
export function encodeCardParam(card) { const c = validateCard(card); return c ? b64urlEncode(JSON.stringify(c)) : ""; }
export function decodeCardParam(s) {
  if (typeof s !== "string" || s.length > Math.ceil(CARD_LIMITS.raw * 4 / 3) + 4 || !/^[A-Za-z0-9_-]+$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    const json = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
    return validateCard(json);
  } catch (e) { return null; }
}

/* ------------------------------------------------------------ event cards */

const ISO_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const TZ_RE = /^[A-Za-z][A-Za-z0-9_+\-]*(\/[A-Za-z0-9_+\-]+){0,2}$/;
function eventTime(v) {
  if (typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 8.64e15) return v;
  if (typeof v === "string" && ISO_RE.test(v)) {
    // A plain date is that day where the reader is, not midnight UTC.
    const t = /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(v + "T00:00:00").getTime() : Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}
// "Sat, Dec 6 · 7:00 PM – 9:00 PM" (in the event's time zone when it names a
// real one), plus where. "" when the card has no usable start.
export function eventLine(card, locale) {
  const c = validateCard(card);
  if (!c || c.kind !== "event" || !c.data) return { when: "", where: "" };
  const d = c.data;
  const start = eventTime(d.start);
  const where = typeof d.where === "string" ? d.where : "";
  if (start == null) return { when: "", where };
  const end = eventTime(d.end);
  const allDay = d.allDay === true;
  let timeZone;
  if (typeof d.tz === "string" && TZ_RE.test(d.tz) && d.tz.length <= 64) {
    try { new Intl.DateTimeFormat("en", { timeZone: d.tz }); timeZone = d.tz; } catch (e) { timeZone = undefined; }
  }
  const opt = (o) => (timeZone ? Object.assign({ timeZone }, o) : o);
  let fmtDay, fmtTime;
  try {
    fmtDay = new Intl.DateTimeFormat(locale, opt({ weekday: "short", month: "short", day: "numeric", year: new Date(start).getFullYear() !== new Date().getFullYear() ? "numeric" : undefined }));
    fmtTime = new Intl.DateTimeFormat(locale, opt({ hour: "numeric", minute: "2-digit" }));
  } catch (e) { return { when: "", where }; }
  const day = (t) => fmtDay.format(new Date(t));
  let when = day(start);
  if (allDay) {
    if (end != null && end > start && day(end - 1) !== day(start)) when += " – " + day(end - 1);
    when += " · All day";
  } else {
    when += " · " + fmtTime.format(new Date(start));
    if (end != null && end > start) when += " – " + (day(end) === day(start) ? "" : day(end) + " ") + fmtTime.format(new Date(end));
  }
  if (timeZone) when += " (" + timeZone.replace(/_/g, " ") + ")";
  return { when, where };
}

/* ---------------------------------------------------------- chat tokens */

// Opaque per-device names for chats, for the bridge and ?to= links. Random,
// never the username; the table lives with the messenger's own data (fm.*),
// so signing out forgets it and the next sign-in makes new ones.
export const TOKEN_RE = /^[A-Za-z0-9_-]{12,64}$/;
export function randomId(bytes = 18) {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
// table: { token: chatId }. load()/save() persist it.
export function chatTokens(load, save) {
  let table = null;
  const get = () => {
    if (!table) {
      const t = load();
      table = {};
      if (isPlain(t)) for (const k of Object.keys(t)) if (TOKEN_RE.test(k) && typeof t[k] === "string") table[k] = t[k];
    }
    return table;
  };
  return {
    tokenFor(chatId) {
      const t = get();
      for (const k of Object.keys(t)) if (t[k] === chatId) return k;
      const k = randomId(15);
      t[k] = chatId;
      save(t);
      return k;
    },
    chatFor(token) {
      if (typeof token !== "string" || !TOKEN_RE.test(token)) return null;
      const t = get();
      return own(t, token) ? t[token] : null;
    },
    // Only chats that still exist keep a token.
    prune(keep) {
      const t = get();
      let changed = false;
      for (const k of Object.keys(t)) if (!keep(t[k])) { delete t[k]; changed = true; }
      if (changed) save(t);
    },
    reset() { table = {}; save(table); },
  };
}

/* ------------------------------------------------------- presence bridge */

export const BRIDGE_KEY = "fc-messenger-bridge";
export const BRIDGE_CHANNEL = "fc-messenger-bridge";
// FreeCore ignores data older than this (core/messenger.js BRIDGE_STALE_MS =
// 30 days); we refresh far more often anyway, so a closed tab's last word
// never looks current for long.
export const BRIDGE_STALE_MS = 30 * 86400e3;
export const BRIDGE_REFRESH_MS = 5 * 60e3;
const BRIDGE_MAX_CHATS = 8, BRIDGE_AVATAR_MAX = 24000;

// Only a small inline png/jpeg/webp picture, or nothing.
export function bridgeAvatar(v) {
  return typeof v === "string" && v.length <= BRIDGE_AVATAR_MAX && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(v) ? v : "";
}
// What the bridge says. Nothing else ever goes in: no usernames, keys,
// message text, previews, per-chat counts or contacts.
//   state = { signedIn, unread, chats: [{ token, name, avatar }] }, opts = { share, chats }
export function bridgeStatus(state, opts, now = Date.now()) {
  if (!opts || opts.share === false) return { v: 1, off: true };
  const signedIn = !!(state && state.signedIn === true);
  const n = state && typeof state.unread === "number" && Number.isFinite(state.unread) ? Math.max(0, Math.min(9999, Math.floor(state.unread))) : 0;
  const st = { v: 1, at: now, signedIn, unread: signedIn ? n : 0 };
  if (signedIn && opts.chats === true && state && Array.isArray(state.chats)) {
    const chats = [];
    for (const c of state.chats) {
      if (chats.length >= BRIDGE_MAX_CHATS) break;
      if (!c || typeof c.token !== "string" || !TOKEN_RE.test(c.token)) continue;
      const name = cleanText(c.name, 40);
      if (!name || chats.some((x) => x.t === c.token)) continue;
      const out = { t: c.token, name };
      const a = bridgeAvatar(c.avatar);
      if (a) out.avatar = a;
      chats.push(out);
    }
    st.chats = chats;
  }
  return st;
}

// publisher({ storage, channel, now }) -> { publish(state, opts), clear() }.
// Writes only when something changed, or to refresh `at` when it's getting old.
export function bridgePublisher({ storage, channel, now = () => Date.now() }) {
  let last = "", lastAt = 0;
  const post = (status) => { try { channel && channel.postMessage({ type: "status", status }); } catch (e) {} };
  return {
    publish(state, opts) {
      const st = bridgeStatus(state, opts, now());
      const key = JSON.stringify(Object.assign({}, st, { at: 0 }));
      if (key === last && now() - lastAt < BRIDGE_REFRESH_MS) return st;
      last = key;
      lastAt = now();
      try { if (st.off) storage.removeItem(BRIDGE_KEY); else storage.setItem(BRIDGE_KEY, JSON.stringify(st)); } catch (e) {}
      post(st);
      return st;
    },
    // Signed out: nothing about the account stays behind.
    clear() {
      last = ""; lastAt = 0;
      try { storage.removeItem(BRIDGE_KEY); } catch (e) {}
      post({ v: 1, at: now(), signedIn: false, unread: 0 });
    },
  };
}

/* ------------------------------------------------------------- pick mode */

export const PICK_CHANNEL = "fc-pick";
export const PICK_TIMEOUT_MS = 10 * 60e3;
const PID_RE = /^[A-Za-z0-9_-]{16,64}$/;
export function pickUrl(appId, id) {
  const a = appInfo(appId);
  if (!a || appId === "hub" || !PID_RE.test(id)) return null;
  return a.path + "?pick=1&return=messenger&pid=" + id + "#/";
}

// The opener side of a pick, as a small state machine (no DOM):
//   const r = pickReceiver({ origin, now })
//   const p = r.start(appId, chat)          -> { id, url } (one pick at a time)
//   r.setWindow(win)                        the window.open result
//   r.handle(data, { origin, source })      a window "message" event
//   r.handle(data)                          a BroadcastChannel("fc-pick") message
//       -> { card, chat } | { cancel: true, chat } | null (ignored)
// Accepted once per id, within PICK_TIMEOUT_MS, only a valid card.
export function pickReceiver({ origin, now = () => Date.now(), timeoutMs = PICK_TIMEOUT_MS }) {
  let pending = null;
  return {
    start(appId, chat) {
      const id = randomId(18);
      const url = pickUrl(appId, id);
      if (!url) return null;
      pending = { id, chat, opened: now(), win: null, app: appId };
      return { id, url };
    },
    setWindow(win) { if (pending) pending.win = win || null; },
    pending: () => (pending && now() - pending.opened <= timeoutMs ? { id: pending.id, chat: pending.chat, app: pending.app, win: pending.win } : null),
    expired() { if (pending && now() - pending.opened > timeoutMs) { pending = null; return true; } return false; },
    end() { pending = null; },
    handle(data, ev) {
      if (!pending) return null;
      if (ev) {
        if (ev.origin !== origin) return null;
        if (!pending.win || ev.source !== pending.win) return null;
      }
      if (!isPlain(data) || data.v !== 1 || typeof data.id !== "string" || data.id !== pending.id) return null;
      if (now() - pending.opened > timeoutMs) { pending = null; return null; }
      if (data.type === "fc-pick-cancel") { const chat = pending.chat; pending = null; return { cancel: true, chat }; }
      if (data.type !== "fc-pick") return null;
      const card = validateCard(own(data, "card") ? data.card : null);
      if (!card) return null; // a bad card is ignored; the user can still pick again
      const chat = pending.chat;
      pending = null; // single use
      return { card, chat };
    },
  };
}

export const MESSENGER = MESSENGER_PATH;
