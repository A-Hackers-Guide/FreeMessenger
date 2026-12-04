// Pure helpers: no page, no storage, no network. The app and its tests
// (client/tests, run with `node --test`) share them, so the rules for
// formatting, links, emoji, times, search, held messages, the message
// window and folders are written down once and checked.
//
// Patterns that old browsers can't read (look-behind, Unicode properties)
// are built from strings inside try/catch, so a browser without them gets a
// simpler result instead of an app that won't load.

// ---------- links ----------

// Invisible and direction-changing characters (and control characters) end a
// link, so the address people see is always the one it opens. Without this,
// a right-to-left override inside a link could make it read backwards.
const HIDDEN_CHARS = "\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff";
const LINK_SRC = "\\bhttps?:\\/\\/[^\\s<>\"'" + HIDDEN_CHARS + "]+[^\\s<>\"'.,;:!?)\\]" + HIDDEN_CHARS + "]";
export const LINK_PATTERN = LINK_SRC;

// Every web address in the text: [{ start, end, url }].
export function findLinks(text) {
  text = String(text || "");
  const re = new RegExp(LINK_SRC, "gi");
  const out = [];
  let m;
  while ((m = re.exec(text))) out.push({ start: m.index, end: m.index + m[0].length, url: m[0] });
  return out;
}

export function firstLink(text) {
  const m = String(text || "").match(new RegExp(LINK_SRC, "i"));
  return m ? m[0] : null;
}

export const countLinks = (text) => (String(text || "").match(/\bhttps?:\/\/\S+/gi) || []).length;

// ---------- formatting: **bold** _italic_ ~strike~ `code` ```block``` ||spoiler|| @mention ----------
//
// parseFormatted turns a message into a small tree the app draws:
//   { t: "text" | "link" | "pre" | "code" | "em" | "s" | "spoiler", v }
//   { t: "strong" | "quote", kids: [...] }
//   { t: "mention", v: "@name", name: "name" }

let fmtSrc = null;
function fmtRegex() {
  if (fmtSrc === null) {
    const full = "(```[\\s\\S]+?```|`[^`\\n]+`|\\*\\*[^*\\n]+?\\*\\*|(?<![\\w*])\\*[^*\\n]+?\\*(?![\\w*])|(?<![\\w])_[^_\\n]+?_(?![\\w])|~[^~\\n]+?~|\\|\\|[^|\\n]+?\\|\\||@[a-z0-9_]{3,20})";
    try { new RegExp(full, "gi"); fmtSrc = full; } catch (e) {
      // Older browsers: no look-behind, so only the unambiguous marks.
      fmtSrc = "(```[\\s\\S]+?```|`[^`\\n]+`|\\*\\*[^*\\n]+?\\*\\*|~[^~\\n]+?~|\\|\\|[^|\\n]+?\\|\\||@[a-z0-9_]{3,20})";
    }
  }
  return new RegExp(fmtSrc, "gi");
}

// Marks only, no links (the part between links).
export function parsePlain(text) {
  const out = [];
  const re = fmtRegex();
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ t: "text", v: text.slice(last, m.index) });
    const t = m[0];
    if (t.slice(0, 3) === "```") out.push({ t: "pre", v: t.slice(3, -3).replace(/^\n/, "") });
    else if (t[0] === "`") out.push({ t: "code", v: t.slice(1, -1) });
    else if (t.slice(0, 2) === "**") out.push({ t: "strong", kids: parsePlain(t.slice(2, -2)) });
    else if (t[0] === "*" || t[0] === "_") out.push({ t: "em", v: t.slice(1, -1) });
    else if (t[0] === "~") out.push({ t: "s", v: t.slice(1, -1) });
    else if (t.slice(0, 2) === "||") out.push({ t: "spoiler", v: t.slice(2, -2) });
    else if (m.index > 0 && /[\w.+-]/.test(text[m.index - 1])) out.push({ t: "text", v: t }); // "x@bob.com" isn't a mention
    else out.push({ t: "mention", v: t, name: t.slice(1).toLowerCase() });
    last = m.index + t.length;
    re.lastIndex = last;
  }
  if (last < text.length) out.push({ t: "text", v: text.slice(last) });
  return out;
}

// Links first, so formatting marks inside addresses are left alone.
export function parseInline(text) {
  text = String(text || "");
  const out = [];
  let last = 0;
  for (const l of findLinks(text)) {
    if (l.start > last) out.push(...parsePlain(text.slice(last, l.start)));
    out.push({ t: "link", v: l.url });
    last = l.end;
  }
  if (last < text.length) out.push(...parsePlain(text.slice(last)));
  return out;
}

// Lines starting with "> " become a quote block; the rest is formatted inline.
export function parseFormatted(text) {
  text = String(text || "");
  if (!/(^|\n)> \S/.test(text)) return parseInline(text);
  const out = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length;) {
    const quote = /^> /.test(lines[i]);
    let j = i;
    while (j < lines.length && /^> /.test(lines[j]) === quote) j++;
    const chunk = lines.slice(i, j);
    if (quote) out.push({ t: "quote", kids: parseInline(chunk.map((l) => l.slice(2)).join("\n")) });
    else out.push(...parseInline(chunk.join("\n")));
    i = j;
  }
  return out;
}

// The text people see once the marks are drawn (for search and screen readers).
export function plainText(nodes) {
  return nodes.map((n) => (n.kids ? plainText(n.kids) : n.v)).join("");
}

// ---------- mentions and alert words ----------

const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// "@name" as a whole word, not inside an email address or a longer name.
export function mentionRegex(username) {
  return new RegExp("(^|[^a-z0-9_.+-])@" + escRe(username) + "(?![a-z0-9_])", "i");
}
export const mentions = (text, username) => !!text && !!username && mentionRegex(username).test(text);

// Every @name in the text that formatting would show as a mention.
export function mentionedNames(text) {
  const out = [];
  const walk = (nodes) => nodes.forEach((n) => { if (n.t === "mention") out.push(n.name); else if (n.kids) walk(n.kids); });
  walk(parseFormatted(text));
  return out.filter((n, i) => out.indexOf(n) === i);
}

// "lunch, My Name ,x" -> ["lunch", "my name"]: at least two letters, at most 40 words.
export function parseAlertWords(src) {
  return String(src || "").split(",").map((w) => w.trim().toLowerCase()).filter((w) => w.length >= 2).slice(0, 40);
}
export function alertRegex(src) {
  const words = parseAlertWords(src);
  return words.length ? new RegExp("(^|[^\\w])(" + words.map(escRe).join("|") + ")(?![\\w])", "i") : null;
}

// ---------- emoji ----------

let emo;
function emojiPatterns() {
  if (emo === undefined) {
    try {
      const one = "\\p{Extended_Pictographic}(?:\\uFE0F|\\p{Emoji_Modifier})?";
      // keycaps (1️⃣), flags (two regional letters), and pictographs joined
      // into one (👨‍👩‍👧‍👦, 🏃🏽‍♀️), with tag letters for subdivision flags.
      const seq = "(?:[0-9#*]\\uFE0F?\\u20E3|\\p{Regional_Indicator}{2}|" + one + "(?:\\u200D" + one + ")*[\\u{E0020}-\\u{E007F}]*)";
      emo = { all: new RegExp(seq, "gu"), only: new RegExp("^(?:" + seq + "|\\s)+$", "u") };
    } catch (e) {
      emo = null;
    }
  }
  return emo;
}

// Each emoji in the text, as people see them (a family or a flag is one).
export function emojiList(text) {
  const p = emojiPatterns();
  if (!p || !text) return [];
  return String(text).match(p.all) || [];
}

// A short message of only emoji (up to 8) is drawn big.
export function emojiOnly(text) {
  text = String(text || "");
  if (!text.trim() || text.length > 80) return false;
  const p = emojiPatterns();
  if (!p || !p.only.test(text)) return false;
  return emojiList(text).length <= 8;
}

// ---------- times ----------

export const dayKey = (ts) => new Date(ts).toDateString();
export const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

// "Today", "Yesterday", or the date. Yesterday is the calendar day before,
// not 24 hours ago (those differ on the days clocks change).
export function dayLabel(ts, now) {
  const d = new Date(ts);
  const today = new Date(now === undefined ? Date.now() : now);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, 12);
  if (sameDay(d, today)) return "Today";
  if (sameDay(d, yesterday)) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

export const timeLabel = (ts) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

// Whole calendar days a chat covers (first and last day both count).
export function daySpan(first, last) {
  const a = new Date(first), b = new Date(last);
  const da = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate()), db = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.max(1, Math.round((db - da) / 86400e3) + 1);
}

// "2026-01-31" -> local midnight that day (or the next day with end), else 0.
export function dayStart(s, end) {
  const p = String(s || "").split("-").map(Number);
  if (p.length !== 3 || !p[0] || !p[1] || !p[2]) return 0;
  const t = new Date(p[0], p[1] - 1, p[2] + (end ? 1 : 0)).getTime();
  return isNaN(t) ? 0 : t;
}

// ---------- search ----------

// has:photo|video|file|voice|link  from:me|from:<username>  before:/after:/on:YYYY-MM-DD
export const SEARCH_KINDS = {
  photo: (m) => !!m.file && /^image\//.test(m.file.type || "") && !m.file.sticker,
  video: (m) => !!m.file && /^video\//.test(m.file.type || "") && !m.file.voice,
  file: (m) => !!m.file && !m.file.sticker && !m.file.voice && !/^(image|video)\//.test(m.file.type || ""),
  voice: (m) => !!m.file && !!m.file.voice,
  link: (m) => /\bhttps?:\/\//i.test(m.text || ""),
};
const ALIAS = { image: "photo", img: "photo", picture: "photo", pic: "photo", pics: "photo", audio: "voice", doc: "file", document: "file", url: "link" };

export function parseSearch(raw) {
  const f = { text: "", has: null, from: null, before: 0, after: 0, filtered: false };
  f.text = String(raw || "").replace(/(^|\s)(has|from|before|after|on):(\S+)/g, (all, sp, key, val) => {
    const kind = ALIAS[val] || ALIAS[val.replace(/s$/, "")] || val.replace(/s$/, "");
    if (key === "has" && SEARCH_KINDS[kind]) f.has = kind;
    else if (key === "on" && dayStart(val, false)) { f.after = dayStart(val, false); f.before = dayStart(val, true); }
    else if (key === "from") f.from = val.replace(/^@/, "");
    else if (key === "before" && dayStart(val, false)) f.before = dayStart(val, false);
    else if (key === "after" && dayStart(val, true)) f.after = dayStart(val, true);
    else return all;
    f.filtered = true;
    return sp;
  }).replace(/\s+/g, " ").trim(); // "cat has:photo pics" looked for "cat  pics" (two spaces)
  return f;
}

// Does one saved message match a parsed search (all chats search)?
// q is f.text, already lower case; chat is the chat's id; myName is yours.
export function matchesSearch(m, f, chat, myName) {
  const q = f.text;
  if (!m || m.deleted || m.system) return false;
  if (q && (!m.text || m.text.toLowerCase().indexOf(q) === -1)) return false;
  if (!q && !m.text && !m.file) return false;
  if (f.has && !SEARCH_KINDS[f.has](m)) return false;
  if (f.from && (m.mine ? "me" : m.from || chat) !== f.from && !(m.mine && myName && f.from === myName)) return false;
  if ((f.before && m.ts >= f.before) || (f.after && m.ts < f.after)) return false;
  if (m.file && (m.file.once || m.file.sticker) && !q) return false;
  return true;
}

// Search in one chat: the ids of matching messages, oldest first.
export function chatHits(list, q) {
  q = String(q || "").trim().toLowerCase();
  const out = [];
  if (!q) return out;
  for (const m of list || []) if (m && !m.deleted && !m.system && m.text && m.text.toLowerCase().indexOf(q) !== -1) out.push(m.mid);
  return out;
}

// ---------- held messages: undo send and scheduling on this device ----------

export const MISSED_AFTER = 10 * 60e3;
export const undoSeconds = (settings) => Math.max(0, Math.min(30, Number(settings && settings.undoSend) || 0));

// What to do with one entry of the held list ({ id, mid, at, local }) now,
// given the saved message (or null):
//   "drop"    it's gone or no longer held: forget the entry
//   "wait"    not time yet
//   "release" send it now
//   "missed"  scheduled on this device, but the app was closed too long at
//             that time: leave it for you to send or cancel
export function heldAction(x, m, now) {
  if (!m || m.status !== "held") return "drop";
  if (!x.local) return now >= x.at ? "release" : "wait";
  if (now < x.at) return "wait";
  if (now - x.at <= MISSED_AFTER && !m.missed) return "release";
  return "missed";
}

export const cleanHeld = (list) => (Array.isArray(list) ? list : []).filter((x) => x && x.id && x.mid);
export const withoutHeld = (list, id, mid) => cleanHeld(list).filter((x) => !(x.id === id && x.mid === mid));
export function withHeld(list, id, m) {
  const l = withoutHeld(list, id, m.mid);
  l.push({ id, mid: m.mid, at: m.localAt || m.holdUntil, local: !!m.localAt });
  return l.slice(-500);
}
// Undo-send entries, the newest first.
export const shortHolds = (list) => cleanHeld(list).filter((x) => !x.local).sort((a, b) => b.at - a.at);

// Held messages saved in a chat but missing from the list (two tabs saved
// the list at once, or the app closed in between): entries to add back.
export function missingHeld(list, id, messages) {
  const have = {};
  cleanHeld(list).forEach((x) => { have[x.id + "\n" + x.mid] = true; });
  const out = [];
  for (const m of messages || []) {
    if (!m || !m.mine || m.status !== "held" || have[id + "\n" + m.mid]) continue;
    const at = m.localAt || m.holdUntil;
    if (at) out.push({ id, mid: m.mid, at, local: !!m.localAt });
  }
  return out;
}

// A chat changed its id (the other person renamed their account).
export const renameHeld = (list, from, to) => cleanHeld(list).map((x) => (x.id === from ? Object.assign({}, x, { id: to }) : x));

// Runs fn in one tab at a time. With Web Locks (locks = navigator.locks), a
// tab that finds the lock taken skips fn and gets false; the lock is kept
// holdMs after fn, so the other tab reads the new state before it can try.
// Without Web Locks it just runs. Resolves true when fn ran.
export function exclusive(locks, name, fn, holdMs) {
  return new Promise((resolve) => {
    let ran = false;
    const run = () => {
      if (ran) return;
      ran = true;
      try { fn(); } finally { resolve(true); }
    };
    if (!locks || typeof locks.request !== "function") return run();
    try {
      const p = locks.request(name, { ifAvailable: true }, (lock) => {
        if (!lock) { resolve(false); return false; }
        run();
        return holdMs ? new Promise((r) => setTimeout(r, holdMs)) : true;
      });
      if (p && p.catch) p.catch(() => { if (!ran) run(); });
    } catch (e) {
      if (!ran) run();
    }
  });
}

// The countdown on the Undo chip.
export function undoText(count, msLeft) {
  const secs = Math.max(1, Math.ceil(msLeft / 1000));
  return (count > 1 ? count + " messages sending" : "Sending") + " in " + secs + " s";
}

// ---------- which stretch of a chat to draw ----------
//
// n: messages in the chat. Indexes are -1 when unknown.
//   keep: [a, b] to redraw the same stretch (b -1: to the end)
//   highlight: a message to show; firstUnread + unread: the unread line;
//   resume: where you stopped reading.
// Returns [from, to): at most a window of messages, the latest by default.
export function chooseWindow(n, o, WINDOW, PAGE) {
  o = o || {};
  let from = Math.max(0, n - WINDOW);
  let to = n;
  const ok = (i) => typeof i === "number" && i >= 0 && i < n;
  if (o.keep && ok(o.keep[0])) {
    const a = o.keep[0], b = o.keep[1];
    from = a;
    to = ok(b) && b >= a ? b + 1 : n;
  } else if (ok(o.highlight) && o.highlight < from) {
    from = Math.max(0, o.highlight - PAGE / 2);
    to = Math.min(n, o.highlight + PAGE / 2);
  } else if (ok(o.firstUnread) && o.unread > 2 && o.firstUnread < from + 10) {
    from = Math.max(0, o.firstUnread - 20);
    to = Math.min(n, Math.max(from + WINDOW, o.firstUnread + 40));
  } else if (ok(o.resume) && o.resume < from + 5) {
    from = Math.max(0, o.resume - 20);
    to = Math.min(n, Math.max(from + WINDOW, o.resume + PAGE));
  }
  return [from, to];
}

// ---------- folders ----------
//
// A folder is { id, name, chats: [chat ids] }. These return new lists and
// never change the one given.

export const FOLDER_MAX = 20;
const copyFolder = (f) => Object.assign({}, f, { chats: (f.chats || []).slice() });

export function cleanFolders(raw) {
  const seen = {};
  return (Array.isArray(raw) ? raw : []).filter((f) => f && f.id && f.name && !seen[f.id] && (seen[f.id] = true))
    .map((f) => Object.assign({}, f, { chats: (Array.isArray(f.chats) ? f.chats : []).filter((c, i, a) => typeof c === "string" && a.indexOf(c) === i) }))
    .slice(0, FOLDER_MAX);
}

// Adds the chat to the folder, or takes it out: { folders, added, found }.
export function toggleChat(folders, fid, chat) {
  let added = false, found = false;
  const out = cleanFolders(folders).map((f) => {
    if (f.id !== fid) return f;
    found = true;
    const g = copyFolder(f);
    const i = g.chats.indexOf(chat);
    if (i === -1) { g.chats.push(chat); added = true; } else g.chats.splice(i, 1);
    return g;
  });
  return { folders: out, added, found };
}

// Takes a chat out of every folder (a deleted chat): { folders, changed }.
export function forgetChat(folders, chat) {
  let changed = false;
  const out = cleanFolders(folders).map((f) => {
    if (f.chats.indexOf(chat) === -1) return f;
    changed = true;
    return Object.assign({}, f, { chats: f.chats.filter((c) => c !== chat) });
  });
  return { folders: out, changed };
}

// A chat's id changed (a renamed account): { folders, changed }.
export function renameChat(folders, from, to) {
  let changed = false;
  const out = cleanFolders(folders).map((f) => {
    if (f.chats.indexOf(from) === -1) return f;
    changed = true;
    const chats = f.chats.map((c) => (c === from ? to : c));
    return Object.assign({}, f, { chats: chats.filter((c, i) => chats.indexOf(c) === i) });
  });
  return { folders: out, changed };
}

// Saves a new folder (no id) or an edited one: { folders, folder } or { error }.
export function saveFolder(folders, input, makeId) {
  const all = cleanFolders(folders);
  const name = String((input && input.name) || "").trim().slice(0, 30);
  if (!name) return { error: "Give the folder a name." };
  const chats = ((input && input.chats) || []).filter((c, i, a) => typeof c === "string" && a.indexOf(c) === i);
  const i = input && input.id ? all.findIndex((f) => f.id === input.id) : -1;
  if (i === -1 && all.length >= FOLDER_MAX) return { error: "You can have up to " + FOLDER_MAX + " folders." };
  const folder = Object.assign({}, i === -1 ? { id: (input && input.id) || makeId() } : all[i], { name, chats });
  if (i === -1) all.push(folder); else all[i] = folder;
  return { folders: all, folder };
}

export const removeFolder = (folders, fid) => cleanFolders(folders).filter((f) => f.id !== fid);

// ---------- things other people send ----------
//
// Everything below checks data that arrives from someone else (messages,
// profiles, files) before it's saved or drawn.

// Names, file names and group names: no control characters and none of the
// invisible marks that reorder text (a name ending in a right-to-left
// override could make "invoice[RLO]fdp.exe" look like "invoiceexe.pdf", or
// push the real @username out of sight). Joiners used by emoji and by
// scripts like Persian stay.
const NAME_STRIP = /[\u0000-\u001f\u007f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const NAME_BAD = new RegExp(NAME_STRIP.source);
export function cleanName(s, max, keepLines) {
  let out = String(s == null ? "" : s);
  if (keepLines) out = out.split("\n").map((l) => l.replace(NAME_STRIP, "")).join("\n");
  else out = out.replace(NAME_STRIP, "");
  out = out.trim();
  return max ? out.slice(0, max) : out;
}

// Message, file and story ids: what this app makes (UUIDs) and nothing that
// could break out of a CSS selector or bloat storage.
export const cleanId = (v) => (typeof v === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(v) ? v : null);
export const cleanGid = (v) => (typeof v === "string" && /^[0-9a-f-]{36}$/.test(v) ? v : null);

// The type a received file is stored and shown with. Only kinds that can't
// run anything when opened keep their type: photos the app can measure,
// audio and video. Everything else (web pages, SVG drawings, XML, scripts…)
// becomes a plain download, so opening it can never run inside the app.
export function safeMime(type) {
  const t = String(type || "").split(";")[0].trim().toLowerCase();
  if (/^image\/(png|jpeg|gif|webp)$/.test(t)) return t;
  if (/^(audio|video)\/[a-z0-9][a-z0-9.+-]{0,40}$/.test(t)) return t;
  return "application/octet-stream";
}

// Width and height from the first bytes of a PNG, GIF, JPEG or WebP, or null.
export function imageSize(b) {
  if (!b || b.length < 10) return null;
  const u16be = (i) => (b[i] << 8) | b[i + 1];
  const u32be = (i) => ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
  const tag = (i, s) => s.split("").every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b[0] === 0x89 && tag(1, "PNG") && tag(12, "IHDR") && b.length >= 24) return { w: u32be(16), h: u32be(20) };
  if (tag(0, "GIF8")) return { w: b[6] | (b[7] << 8), h: b[8] | (b[9] << 8) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const mk = b[i + 1];
      if (mk === 0xff) { i++; continue; }
      if (mk === 0x01 || (mk >= 0xd0 && mk <= 0xd8)) { i += 2; continue; }
      if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) return { w: u16be(i + 7), h: u16be(i + 5) };
      i += 2 + u16be(i + 2);
    }
    return null;
  }
  if (tag(0, "RIFF") && tag(8, "WEBP") && b.length >= 30) {
    if (tag(12, "VP8 ")) return { w: (b[26] | (b[27] << 8)) & 0x3fff, h: (b[28] | (b[29] << 8)) & 0x3fff };
    if (tag(12, "VP8L")) return { w: 1 + (((b[22] & 0x3f) << 8) | b[21]), h: 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)) };
    if (tag(12, "VP8X")) return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
  }
  return null;
}

// A tiny file can claim a picture of billions of pixels; drawing it would
// use gigabytes and crash the tab every time the chat opens.
export const MAX_IMAGE_PIXELS = 50e6;
export const MAX_IMAGE_SIDE = 20000;
export function imageOk(bytes) {
  const s = imageSize(bytes);
  return !!s && s.w >= 1 && s.h >= 1 && s.w <= MAX_IMAGE_SIDE && s.h <= MAX_IMAGE_SIDE && s.w * s.h <= MAX_IMAGE_PIXELS;
}

// A picture sent inline (profile photo, group photo, story, link preview):
// a base64 data: address of a photo type, of a sane size and dimensions.
export function dataImageOk(url, maxLen) {
  if (typeof url !== "string" || url.length > (maxLen || 400000)) return false;
  const m = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/=]+)$/.exec(url);
  if (!m) return false;
  let bin;
  try { bin = atob(m[2]); } catch (e) { return false; }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return imageOk(bytes);
}

// The size a photo says it is, used to hold its place while it loads.
export function cleanDims(w, h) {
  w = Number(w); h = Number(h);
  if (!(Number.isFinite(w) && Number.isFinite(h) && w >= 1 && h >= 1)) return null;
  const k = Math.min(1, 4096 / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

// A reaction is a short emoji, not words ("constructor", "__proto__") or markup.
export function cleanReaction(e) {
  if (typeof e !== "string") return null;
  const s = e.trim();
  if (!s || s.length > 16 || /[A-Za-z<>&"'`\\/=_$]/.test(s) || NAME_BAD.test(s)) return null;
  return s;
}

// Reactions grouped by emoji: [[emoji, [who, ...]], ...] in first-seen order.
// A Map, so no emoji can collide with a built-in object property.
export function groupReactions(reactions) {
  const out = new Map();
  if (!reactions || typeof reactions !== "object") return [];
  for (const who of Object.keys(reactions)) {
    const e = reactions[who];
    if (typeof e !== "string" || !e) continue;
    if (!out.has(e)) out.set(e, []);
    out.get(e).push(who);
  }
  return Array.from(out.entries());
}

// JSON from someone else: keys that could change how objects behave
// (__proto__, constructor, prototype) are dropped, and very deep nesting is
// refused instead of being walked by the rest of the app.
const BAD_KEYS = ["__proto__", "constructor", "prototype"];
export function safeJson(text, maxDepth) {
  const limit = maxDepth || 32;
  const root = JSON.parse(text);
  const stack = [[root, 0]];
  while (stack.length) {
    const [v, d] = stack.pop();
    if (!v || typeof v !== "object") continue;
    if (d >= limit) throw new Error("too deeply nested");
    for (const k of BAD_KEYS) if (Object.prototype.hasOwnProperty.call(v, k)) delete v[k];
    for (const k of Object.keys(v)) if (v[k] && typeof v[k] === "object") stack.push([v[k], d + 1]);
  }
  return root;
}

// Someone's public profile, as this browser keeps it. The relay checks
// profiles too; this is the same check here, for relays that don't.
const PROFILE_LIMITS = { display: 40, real: 60, status: 80, bio: 300 };
const AVATAR_FX = ["glow", "rainbow", "pulse", "neon", "fire", "orbit", "sparkle", "float"];
export function cleanProfile(p) {
  const out = {};
  if (!p || typeof p !== "object") return out;
  for (const k of Object.keys(PROFILE_LIMITS)) {
    if (typeof p[k] === "string") { const v = cleanName(p[k], PROFILE_LIMITS[k], k === "bio"); if (v) out[k] = v; }
  }
  if (dataImageOk(p.avatar, 300 * 1024)) out.avatar = p.avatar;
  if (typeof p.fx === "string" && AVATAR_FX.indexOf(p.fx) !== -1) out.fx = p.fx;
  if (p.av === 1) out.av = 1;
  return out;
}

// Pieces of a file (32 KB each, base64): is this one plausible?
export const MAX_FILE_PIECES = 4096;
export function chunkOk(index, total, data) {
  return Number.isInteger(total) && total >= 1 && total <= MAX_FILE_PIECES &&
    Number.isInteger(index) && index >= 0 && index < total && typeof data === "string" && data.length <= 200000;
}

// What a notification may say, given Settings → Notifications ("full",
// "name" or "none") and whether the chat is locked.
export function callNotice(mode, locked, name, video) {
  const hide = mode === "none" || !!locked;
  return { title: hide ? "Incoming call" : `${name} is calling`, body: hide ? "Open FreeMessenger to answer." : video ? "Video call" : "Voice call" };
}

// The chat list's order: pinned chats first, then newest message first, then
// chats without messages yet, by name (title(id) gives the shown name).
export function chatOrder(chats, title) {
  return (a, b) => {
    const ca = chats[a] || {}, cb = chats[b] || {};
    const pin = (cb.pinnedChat ? 1 : 0) - (ca.pinnedChat ? 1 : 0);
    if (pin) return pin;
    const la = ca.last || 0, lb = cb.last || 0;
    if (la && lb) return lb - la;
    if (la || lb) return la ? -1 : 1;
    const name = (id) => String(title(id)).replace(/^@/, "");
    return name(a).localeCompare(name(b));
  };
}

// Where an incoming message goes in a chat's saved list so it stays in time
// order: normally at the end; one that comes late (it went through the other
// relay, or was held up on the way) goes before newer received ones. Never
// before your own messages or notices: their times come from this device's
// clock, which may be off from the relay's.
export function insertAt(list, ts) {
  let i = list.length;
  while (i > 0 && !list[i - 1].mine && !list[i - 1].system && (list[i - 1].ts || 0) > ts) i--;
  return i;
}
