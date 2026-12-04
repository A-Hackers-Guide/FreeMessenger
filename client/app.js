import "./compat.js";
import * as Adapt from "./adapt.js";
import * as E2E from "./crypto.js";
import * as Vault from "./keyvault.js";
import { uuid, clear, readFileText, openDialog, closeDialog, copyText, AudioCtx, canCall } from "./compat.js";
import { request, createConnection, backoff } from "./transport.js";
import { store, files } from "./store.js";
import * as F from "./files.js";
import * as Push from "./push.js";
import * as Relays from "./relays.js";
import * as Ice from "./ice.js";
import * as CallHeal from "./callheal.js";
import * as Look from "./look.js";
import * as Admin from "./admin.js";
import * as Browser from "./browser.js";
import { EMOJI, STICKERS } from "./emoji.js";
import * as GroupCall from "./groupcall.js";
import * as Stories from "./stories.js";
import * as Games from "./games.js";
import * as Extras from "./extras.js";
import * as BigFile from "./bigfile.js";
import * as VR from "./vr.js";
import * as Services from "./services.js";
import * as Powerups from "./powerups.js";
import * as Folders from "./folders.js";
import { openPicker, pickerOpen } from "./palette.js";
import * as Polish from "./polish.js";
import * as Tools from "./chattools.js";
import * as Stickers from "./stickers.js";
import * as Quality from "./quality.js";
import * as Everyday from "./everyday.js";
import * as Logic from "./logic.js";
import * as Fc from "./fccard.js";
import * as FcSync from "./fcsync.js";

window.FM_LOADED = true;

const $ = (id) => document.getElementById(id);
const USERNAME = /^[a-z0-9_]{3,20}$/;
const MAX_HISTORY = 2000;
const MAX_GROUP = 256;
const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const TTL_CHOICES = [[0, "Off"], [3600, "1 hour"], [86400, "1 day"], [604800, "1 week"], [2592000, "30 days"]];
// Invite links always point at the real site, even when FreeMessenger was
// opened through a proxy or a translation page.
const SITE_URL = "https://a-hackers-guide.github.io/FreeMessenger/";

// ---------- what this browser remembers ----------
//
// chats:  id -> { type: "dm" | "group", last, unread, preview, nickname, muted,
//                 blocked, ttl, name, members, left }
//         A direct chat's id is the other person's username; a group's is "g:<id>".
// peers:  username -> their public encryption key

let me = store.get("identity", null);
// localStorage only ever gets the public half once the keys are in the vault.
const saveIdentity = () => store.set("identity", Vault.forStorage(me, store.get("identity", null)));
let chats = store.get("chats", null);
let peers = store.get("peers", {});
let outbox = store.get("outbox", []);
const settings = Object.assign(
  { theme: "system", size: "normal", enterSends: true, readReceipts: true, typing: true, look: {}, hideSeen: false, dnd: null, lockAfter: 60 },
  store.get("settings", {}),
);

if (!chats) {
  // Chats saved by FreeMessenger 0.2 and earlier.
  chats = {};
  const old = store.get("contacts", {});
  for (const name of Object.keys(old)) {
    if (old[name].ecdhPub) peers[name] = old[name].ecdhPub;
    chats[name] = { type: "dm", last: old[name].last || 0, unread: old[name].unread || 0, preview: old[name].preview || "" };
  }
  store.set("chats", chats);
  store.set("peers", peers);
}

// Public profiles (display name, picture, status…), refreshed every 10 minutes.
let profiles = store.get("profiles", {});
const PROFILE_TTL = 10 * 60e3;
// Pictures (up to 300 KB for animated ones) live in IndexedDB and memory,
// not localStorage, which only holds ~5 MB for everything.
const avatarMem = new Map();
function profileOf(name) {
  const e = profiles[name];
  if (!e || !e.p) return {};
  const a = !e.p.avatar && e.p.av && avatarMem.get(name);
  return a ? Object.assign({}, e.p, { avatar: a }) : e.p;
}
function rememberProfile(name, p) {
  // Checked here too (logic.js), not only by the relay: a picture must be an
  // inline photo (never a web address that would be fetched from someone
  // else's server), and names lose hidden direction marks.
  p = Logic.cleanProfile(p);
  delete p.av;
  if (p.avatar) {
    if (avatarMem.get(name) !== p.avatar) { avatarMem.set(name, p.avatar); files.put("avatar:" + name, p.avatar); }
    delete p.avatar;
    p.av = 1;
  } else if (avatarMem.has(name)) {
    avatarMem.delete(name);
    files.remove("avatar:" + name);
  }
  profiles[name] = { p, at: Date.now() };
  store.set("profiles", profiles);
}
// Loads saved pictures once at start; moves any old in-localStorage ones over.
(async () => {
  // Wait for the rest of this file to run: with nothing to load from
  // IndexedDB there'd be no await before renderChats(), which needs the
  // later top-level bindings.
  await null;
  let shown = 0;
  for (const [name, e] of Object.entries(profiles)) {
    if (!e || !e.p) continue;
    if (e.p.avatar) { rememberProfile(name, e.p); profiles[name].at = e.at; shown++; continue; }
    if (!e.p.av || avatarMem.has(name)) continue;
    const a = await files.get("avatar:" + name);
    if (typeof a === "string") { avatarMem.set(name, a); shown++; } else e.at = 0;
  }
  store.set("profiles", profiles);
  if (shown && me) try { renderChats(); if (active) renderHeader(); } catch {}
})();
const setFx = (el, fx) => {
  for (const c of [...el.classList]) if (c.slice(0, 3) === "fx-") el.classList.remove(c);
  if (fx) el.classList.add("fx-" + fx);
};
// What the relay says this account may do (admin panel, web viewer).
let flags = store.get("flags", { admin: false, proxy: false, primary: false });

let active = null;
const isGroup = (id) => id.slice(0, 2) === "g:";
// Broadcast lists ("b:<id>") send each message to every person separately.
const isBroadcast = (id) => id.slice(0, 2) === "b:";
const saveChats = () => store.set("chats", chats);
const savePeers = () => store.set("peers", peers);
const saveOutbox = () => store.set("outbox", outbox.slice(-2000));
const loadChat = (id) => store.get("chat." + id, []);
let warnedFull = false;
function saveChat(id, list) {
  if (!store.set("chat." + id, list.slice(-MAX_HISTORY)) && !warnedFull) {
    warnedFull = true;
    toast("This browser's storage is full. Older messages may not be saved.");
  }
}
const findMessage = (id, mid) => loadChat(id).find((m) => m.mid === mid);

function chatTitle(id) {
  if (me && id === me.username) return "⭐ Saved messages";
  const c = chats[id] || {};
  if (isBroadcast(id)) return "📢 " + (c.name || "Broadcast");
  if (isGroup(id)) return Logic.cleanName(c.name, 60) || "Group";
  const shown = c.nickname || Logic.cleanName(profileOf(id).display, 40);
  return shown ? `${shown} (@${id})` : "@" + id;
}
const shortName = (name) => (chats[name] && chats[name].nickname) || Logic.cleanName(profileOf(name).display, 40) || "@" + name;

// ---------- relay ----------

async function api(path, body) {
  let r;
  try { r = await request(Relays.get() + path, body); } catch (e) {
    throw Object.assign(new Error(e && e.captive ? "This network is showing its own sign-in page. Sign in to the network first." : "Can't reach the relay. Check your connection."), { network: true });
  }
  if (!r.ok) throw Object.assign(new Error(r.data.error || `Relay error ${r.status}`), { status: r.status, network: r.status >= 500 || r.status === 429 });
  return r.data;
}

async function getKey(name) {
  if (peers[name]) return peers[name];
  const p = await api(`/api/user/${name}`);
  peers[name] = p.ecdhPub;
  savePeers();
  rememberProfile(name, p.profile);
  return peers[name];
}

// Fetches someone's profile again if it's old; redraws what shows it.
const loadingProfiles = new Set();
function refreshProfile(name, force) {
  if (!USERNAME.test(name) || loadingProfiles.has(name)) return;
  const known = profiles[name];
  if (!force && known && Date.now() - known.at < PROFILE_TTL) return;
  loadingProfiles.add(name);
  api(`/api/user/${name}`).then((p) => {
    rememberProfile(name, p.profile);
    renderChats();
    if (active === name) renderHeader();
  }).catch(() => {}).finally(() => loadingProfiles.delete(name));
}

let conn = null;
let adminKey = store.get("adminKey", null);
let offlineSince = 0;

async function connect() {
  if (conn) conn.close();
  conn = null;
  if (!offlineSince) offlineSince = Date.now();
  const relay = await Relays.pick();
  iceServers = null;
  try {
    const k = await api("/api/admin-key");
    adminKey = k && k.ecdhPub ? k : null;
    store.set("adminKey", adminKey);
  } catch {}
  const c = createConnection({
    relay,
    username: me.username,
    sign: (challenge) => E2E.signChallenge(me, challenge).catch((e) => {
      if (e && e.keysMissing && !keysMissingShown) { keysMissingShown = true; toast(e.message); }
      throw e;
    }),
    store,
    onMessage: handleIncoming,
    onState: (on, mode) => {
      if (conn !== c) return;
      setConnected(on, mode);
      offlineSince = on ? 0 : offlineSince || Date.now();
      if (on) {
        callSignalUp();
        flushOutbox();
        Push.refresh(conn);
        if (flags.primary && !Relays.isBackup(c.relay)) {
          loadAnnouncements();
          syncDevice();
          setTimeout(fetchPendingBig, 3000);
          if (settings.hideSeen) conn.op("privacy", { hideSeen: true });
          refreshPresence();
        }
      }
    },
    onFlags: (f) => {
      flags = f;
      store.set("flags", flags);
      applyFlags();

    },
    onEvent: (ev) => {
      if (ev.type === "announce") showAnnouncements([ev]);
      if (ev.type === "mirror") handleMirror(ev);
      if (ev.type === "admin-request") showAdminRequest(ev);
    },
    onFatal: (message) => toast(message || "This browser's keys don't match your account. Restore your backup file."),
  });
  conn = c;
  // Never connected yet (no state change to report): the banner still says
  // what's wrong after a few seconds instead of nothing at all.
  showNetProblem();
}
// Keeps the banner's reason current while down (a sign-in page is only
// noticed once the first request comes back).
setInterval(() => { if (me && conn && !conn.ready) showNetProblem(); }, 5000);

let keysMissingShown = false;

// Moves to the home server when it comes back, and to the backup relay when
// the home server stops answering.
// While the browser says it's offline nothing would answer: the "online"
// event reconnects (reconnectNow) instead.
let switching = false;
setInterval(async () => {
  if (!me || !conn || switching || navigator.onLine === false) return;
  const stuck = offlineSince && Date.now() - offlineSince > 15e3;
  if (!stuck && Relays.onPrimary()) return;
  switching = true;
  try {
    const before = conn.relay;
    const now = await Relays.pick();
    // Stuck on the same relay with nothing else answering either: let the
    // connection keep retrying by itself rather than starting it over.
    if (now !== before || (stuck && !conn.ready && Relays.lastProblem === null)) await connect();
    else if (stuck) { conn.wake(); showNetProblem(); }
  } finally {
    switching = false;
  }
}, 20e3);

// ---------- announcements from the admin ----------

async function loadAnnouncements() {
  if (!conn) return;
  const r = await conn.op("announcements", { after: store.get("annSeen", 0) });
  if (r && r.announcements && r.announcements.length) showAnnouncements(r.announcements);
}

function showAnnouncements(list) {
  const box = $("announce");
  for (const a of list) {
    if (a.n <= store.get("annSeen", 0) || box.querySelector(`[data-n="${a.n}"]`)) continue;
    const item = document.createElement("div");
    item.className = "announce-item";
    item.dataset.n = a.n;
    const title = document.createElement("strong");
    title.textContent = "📢 From the FreeMessenger admin";
    const text = document.createElement("p");
    linkify(text, a.text);
    const ok = document.createElement("button");
    ok.className = "ghost small";
    ok.textContent = "OK";
    ok.onclick = () => {
      store.set("annSeen", Math.max(store.get("annSeen", 0), a.n));
      item.remove();
      box.hidden = !box.children.length;
    };
    item.append(title, text, ok);
    box.appendChild(item);
  }
  box.hidden = !box.children.length;
}

// ---------- reporting a message ----------

async function reportMessage(id, m) {
  const reason = prompt(`Report this message from ${shortName(m.from)} to the admin? Say what's wrong (optional):`, "");
  if (reason === null) return;
  const context = loadChat(id).filter((x) => !x.system && !x.deleted).slice(-15).map((x) => ({
    from: x.mine ? me.username : x.from || id, ts: x.ts, text: x.text || "", file: x.file ? x.file.name : undefined,
  }));
  const r = conn && conn.ready ? await conn.op("report", {
    reported: m.from, reason,
    message: { from: m.from, ts: m.ts, text: m.text || "", file: m.file ? m.file.name : undefined, chat: isGroup(id) ? chatTitle(id) : null },
    context,
  }) : { error: "You're offline." };
  toast(r && r.error ? r.error : "Reported. Thanks — the admin will look at it.");
}

function applyFlags() {
  $("admin-btn").hidden = !flags.admin;
  $("browser-btn").hidden = !flags.proxy;
}

const online = () => !!(conn && conn.ready);
const sendRaw = (to, body, ephemeral, hint, extra) => conn ? conn.send(to, body, ephemeral, hint, extra) : Promise.resolve({ error: "offline" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastBlockedToast = 0;

// Messages people should hear about wake the other person's device; edits,
// receipts, file pieces and typing don't.
const CHAT_KINDS = ["text", "file", "poll", "sticker", "game"];
const pushHint = (p) => (p.silent ? undefined : CHAT_KINDS.indexOf(p.kind) !== -1 || (p.kind === "group" && p.op === "create") ? "msg" : p.kind === "call-offer" || p.kind === "gcall-ring" ? "call" : undefined);

// Every saved message also carries an "admin copy", encrypted for the site
// admin, who can read it in the admin panel (people are told this when they
// sign up). Typing and call setup aren't saved, so they don't get one.
async function sendPayload(to, payload, ephemeral = false, opts = {}) {
  try {
    const body = await E2E.encrypt(me, await getKey(to), payload);
    const extra = {};
    if (opts.at) extra.at = opts.at;
    if (!ephemeral) {
      if (adminKey) extra.escrow = await E2E.encrypt(me, adminKey.ecdhPub, payload);
      const k = payload.kind === "chunk" ? "chunk" : CHAT_KINDS.indexOf(payload.kind) !== -1 ? "msg" : "control";
      extra.meta = { k, fid: payload.fid, i: payload.i, n: payload.n, mid: payload.mid };
    }
    for (let tries = 0; ; tries++) {
      const r = await sendRaw(to, body, ephemeral, pushHint(payload), extra);
      if (r.slow && tries < 20) { await sleep(1100); continue; }
      if (r.blocked && Date.now() - lastBlockedToast > 10e3) { lastBlockedToast = Date.now(); toast(r.error); }
      return r;
    }
  } catch (e) {
    return { error: e.message };
  }
}

// Who a chat's messages go to.
function recipients(id) {
  if (isBroadcast(id)) return ((chats[id] && chats[id].members) || []).filter((n) => n !== me.username);
  if (!isGroup(id)) return [id];
  const c = chats[id];
  return c && !c.left ? (c.members || []).filter((n) => n !== me.username) : [];
}
const withGroup = (id, payload) => (isGroup(id) ? Object.assign({ gid: id.slice(2) }, payload) : payload);

// Small updates (edits, reactions, receipts, group changes) wait in an
// outbox when they can't be sent, and go out on the next connection.
async function sendControl(to, payload) {
  const r = await sendPayload(to, payload);
  if (r.error) {
    outbox.push({ to, payload });
    saveOutbox();
    if (TRANSIENT_SEND.test(r.error)) retrySoon();
  }
}
const sendControlToChat = (id, payload) => recipients(id).forEach((to) => sendControl(to, withGroup(id, payload)));

const sendEphemeral = (id, payload) => recipients(id).forEach((to) => sendPayload(to, withGroup(id, payload), true));

// ---------- incoming ----------

async function handleIncoming(env) {
  let p;
  try {
    p = await E2E.decrypt(me, await getKey(env.from), env.body);
  } catch (first) {
    // Maybe they got back in on a new device (new keys). Refresh their key from
    // the server once and retry before giving up.
    const known = peers[env.from];
    try {
      if (first && first.network) throw first;
      delete peers[env.from]; savePeers();
      p = await E2E.decrypt(me, await getKey(env.from), env.body);
    } catch (e) {
      if (e && e.network) {
        // Their key couldn't be fetched (a bad moment on a bad network): not
        // a reason to throw the message away. Try again in a bit; it also
        // stays on the relay until it's read.
        if (known && !peers[env.from]) { peers[env.from] = known; savePeers(); }
        const tries = (env.keyTries || 0) + 1;
        if (tries <= 6) setTimeout(() => handleIncoming(Object.assign({}, env, { keyTries: tries })), backoff(tries, { base: 3000, max: 30000 }));
        return;
      }
      if (!env.ephemeral) conn.ack([{ id: env.id, ts: env.ts }]);
      return; // not really from them, or corrupted — drop it
    }
  }
  // Blocked, or a group id this app never makes (it becomes a chat id and a
  // storage key): dropped.
  if ((chats[env.from] && chats[env.from].blocked) || (p.gid !== undefined && !Logic.cleanGid(p.gid))) {
    if (!env.ephemeral) conn.ack([{ id: env.id, ts: env.ts }]);
    return;
  }
  // File pieces are acknowledged only once the whole file is here, so a
  // reload halfway through picks up where it left off.
  if (p.kind === "chunk") return handleChunk(env, p);
  if (!env.ephemeral) conn.ack([{ id: env.id, ts: env.ts }]);

  if (p.kind === "story" || p.kind === "story-view" || p.kind === "story-delete") return Stories.receive(env.from, p, env.ts);
  if (p.kind === "group") return handleGroupEvent(env.from, p, env.ts);
  // Your own message coming back: notes to yourself, or sent from another device.
  if (env.from === me.username) {
    if (CHAT_KINDS.indexOf(p.kind) !== -1) await importHistory([Object.assign({ to: p.gid ? me.username : me.username }, env)], false);
    return;
  }
  const id = p.gid ? "g:" + p.gid : env.from;
  // Watch together / listen along (fcsync.js): ephemeral only, only from a
  // member of a chat we already have, never stored, shown or notified.
  if (p.kind === "fc-sync") {
    const c = chats[id];
    if (!env.ephemeral || !c || c.left || c.blocked || c.pending || (p.gid && (c.members || []).indexOf(env.from) === -1)) return;
    return syncFromChat(id, env.from, p);
  }
  if (p.gid && !acceptFromGroup(id, env.from)) return;
  // Announcement-only groups: only admins' messages count.
  if (p.gid && chats[id] && chats[id].adminsOnly && CHAT_KINDS.indexOf(p.kind) !== -1 && !isGroupAdmin(chats[id], env.from)) return;

  switch (p.kind) {
    case "text":
    case "file":
    case "poll":
    case "sticker":
    case "game":
      return receiveMessage(id, env, p);
    case "vote": {
      const m = findMessage(id, p.mid);
      if (!m || !m.poll) return;
      const votes = Object.assign({}, m.poll.votes);
      const picks = (Array.isArray(p.choices) ? p.choices : []).map(Number).filter((n) => n >= 0 && n < m.poll.options.length);
      if (picks.length) votes[env.from] = m.poll.multi ? picks.slice(0, 10) : picks.slice(0, 1); else delete votes[env.from];
      return patchMessage(id, p.mid, { poll: Object.assign({}, m.poll, { votes }) });
    }
    case "game-move": {
      const m = findMessage(id, p.mid);
      if (!m || !m.game) return;
      const next = Games.move(m.game, env.from, p.cell);
      if (next) patchMessage(id, p.mid, { game: next });
      return;
    }
    case "pin": {
      const c = chats[id];
      if (!c) return;
      if (p.on && !Logic.cleanId(p.mid)) return;
      c.pinned = p.on ? p.mid : null;
      saveChats();
      if (active === id) renderHeader();
      return systemMessage(id, `${shortName(env.from)} ${p.on ? "pinned" : "unpinned"} a message`, env.ts);
    }
    case "edit": {
      const m = findMessage(id, p.mid);
      if (m && m.from === env.from && !m.deleted) patchMessage(id, p.mid, Polish.editPatch(m, String(p.text).slice(0, 8000), env.ts));
      return;
    }
    case "delete": {
      const m = findMessage(id, p.mid);
      if (m && m.from === env.from) deleteMessage(id, p.mid, true);
      return;
    }
    case "react": {
      const m = findMessage(id, p.mid);
      if (!m) return;
      const reactions = Object.assign({}, m.reactions);
      const emoji = p.emoji ? Logic.cleanReaction(p.emoji) : null;
      if (p.emoji && !emoji) return; // not an emoji: ignored
      if (emoji) reactions[env.from] = emoji; else delete reactions[env.from];
      return patchMessage(id, p.mid, { reactions });
    }
    case "receipt":
      return applyReceipt(id, p, env.from);
    case "typing":
      return showTyping(id, env.from, !!p.rec);
    case "loft":
      return VR.onPeer(env.from, p);
    case "ttl":
      return setTtl(id, Number(p.ttl) || 0, env.from);
    case "renamed":
      return handleRenamed(env.from, p);
    default:
      if (typeof p.kind === "string" && p.kind.indexOf("gcall-") === 0 && p.gid) return GroupCall.handle(env.from, p, env.ts);
      if (!p.gid) handleCall(env.from, p, env.ts);
  }
}

// A received file's details, checked (logic.js): an id that's safe to use
// as a key, a name without hidden direction marks, and a type that can't
// run anything when opened (a web page or SVG becomes a plain download).
function cleanFileInfo(p) {
  const fid = Logic.cleanId(p.fid);
  if (!fid) return null;
  const type = Logic.safeMime(p.type);
  const dims = Logic.cleanDims(p.w, p.h);
  const duration = Number(p.duration);
  return {
    fid, name: Logic.cleanName(p.name, 200) || "file", type,
    size: Math.max(0, Number(p.size) || 0), n: Math.max(1, Math.min(Logic.MAX_FILE_PIECES, Number(p.n) || 1)),
    w: dims ? dims.w : undefined, h: dims ? dims.h : undefined, voice: !!p.voice && /^audio\//.test(type),
    duration: Number.isFinite(duration) && duration > 0 ? Math.min(duration, 86400) : undefined,
    sticker: !!p.sticker && /^image\//.test(type),
    once: !!p.once && /^image\//.test(type),
    vnote: !!p.vnote && /^video\//.test(type),
  };
}

function receiveMessage(id, env, p) {
  const mid = Logic.cleanId(p.mid);
  if (!mid || findMessage(id, mid)) return;
  const fileInfo = p.kind === "file" ? cleanFileInfo(p) : null;
  if (p.kind === "file" && !fileInfo) return;
  ensureChat(id);
  const m = {
    mid,
    from: env.from,
    mine: false,
    text: String(p.text || "").slice(0, 8000),
    ts: env.ts,
  };
  if (p.reply && Logic.cleanId(p.reply.mid)) m.reply = { mid: p.reply.mid, from: USERNAME.test(String(p.reply.from || "")) ? String(p.reply.from) : "", text: String(p.reply.text || "").slice(0, 200) };
  if (p.exp && Number.isFinite(Number(p.exp))) m.exp = Math.min(Number(p.exp), env.ts + 31 * 86400e3);
  Object.assign(m, cleanExtras(p));
  if (p.kind === "file") {
    m.file = fileInfo;
    const big = BigFile.cleanBig(p.big);
    if (big) {
      m.file.big = big;
      if (m.file.size <= BigFile.INLINE_MAX) setTimeout(() => fetchBig(id, m.mid, false), 300);
    }
    // The pieces got here first: the saved file's checked type wins (a
    // picture too big to draw safely was kept as a plain download).
    files.get(m.file.fid).then((blob) => { if (blob) patchMessage(id, m.mid, { file: fileReady(m.file, blob) }); });
  }
  if (m.game) m.game.players = [env.from];
  clearTyping(id, env.from);
  // @you in a group, or one of your alert words anywhere (everyday.js):
  // notifies even when the chat is muted.
  const mentioned = (isGroup(id) && Logic.mentions(m.text, me.username)) || Everyday.alertHit(m.text);
  const c = ensureChat(id);
  if (c.archived && !c.muted) c.archived = false;
  if (mentioned) c.mentioned = true;
  addMessage(id, m);
  if (!isBroadcast(id)) queueReceipt(id, m.mid, env.from);
  if (m.effect) playEffect(m.effect);
  else if (active === id && !document.hidden) { const fx = Tools.wordEffect(m.text); if (fx) playEffect(fx); }
  if (!p.silent) notify(id, isGroup(id) ? `${shortName(env.from)} in ${chatTitle(id)}` : chatTitle(id), previewText(m), mentioned);
}

async function handleChunk(env, p) {
  const id = p.gid ? "g:" + p.gid : env.from;
  const fid = Logic.cleanId(p.fid);
  if (!fid) { if (!env.ephemeral) conn.ack([{ id: env.id, ts: env.ts }]); return; }
  const done = F.addChunk(fid, Number(p.i), Number(p.n), String(p.data), String(p.type || ""), { id: env.id, ts: env.ts });
  if (!done) {
    if (active === id) updateProgress(id, fid);
    return;
  }
  const blob = await checkedPicture(done.blob);
  await files.put(fid, blob);
  conn.ack(done.envs);
  const m = loadChat(id).find((x) => x.file && x.file.fid === fid);
  if (m) patchMessage(id, m.mid, { file: fileReady(m.file, blob) });
}

// A received picture is measured before it's ever drawn: one that claims to
// be huge (a few KB that would take gigabytes to show) is kept as a plain
// download instead (logic.js imageOk).
async function checkedPicture(blob) {
  if (!/^image\//.test(blob.type)) return blob;
  let ok = false;
  try { ok = Logic.imageOk(await F.readBytes(blob.slice(0, 1048576))); } catch {}
  return ok ? blob : new Blob([blob], { type: "application/octet-stream" });
}
const fileReady = (f, blob) => Object.assign({}, f, { ready: true }, blob.type === "application/octet-stream" ? { type: blob.type, sticker: false, once: false, vnote: false, voice: false } : {});

// Polls, stickers, link previews and "forwarded", as received. Never trusted
// beyond what's needed to show them.
function cleanExtras(p) {
  const out = {};
  if (p.kind === "poll" && p.poll && typeof p.poll.q === "string" && Array.isArray(p.poll.options)) {
    const options = p.poll.options.map((o) => String(o).slice(0, 100)).filter(Boolean).slice(0, 10);
    if (options.length >= 2) out.poll = { q: p.poll.q.slice(0, 300), options, multi: !!p.poll.multi, votes: {} };
  }
  if (p.kind === "poll" && out.poll && Number.isInteger(p.poll.quiz) && p.poll.quiz >= 0 && p.poll.quiz < out.poll.options.length) {
    out.poll.quiz = p.poll.quiz;
    out.poll.multi = false;
  }
  if (p.kind === "game") {
    const g = Games.clean(p.game);
    if (g) out.game = g;
  }
  if (p.card && typeof p.card.u === "string" && USERNAME.test(p.card.u)) out.card = { u: p.card.u };
  // A Free app card (INTEGRATION.md): checked again here, every time, since a
  // peer can send anything. Only the clean copy is kept.
  if (p.kind === "text" && p.fc) {
    const fc = Fc.messageCard(p.fc);
    if (fc) out.fc = fc;
  }
  if (p.kind === "sticker" && p.sticker && typeof p.sticker.e === "string") {
    const known = STICKERS.find((x) => x[0] === p.sticker.e);
    if (known) out.sticker = { e: known[0], anim: known[1] };
  }
  const pv = p.preview;
  if (pv && typeof pv.url === "string" && /^https?:\/\//.test(pv.url) && typeof pv.title === "string") {
    out.preview = { url: pv.url.slice(0, 2000), title: Logic.cleanName(pv.title, 200), desc: Logic.cleanName(pv.desc, 300), site: Logic.cleanName(pv.site, 100) };
    if (/^data:image\/(jpeg|png|webp);/.test(String(pv.image)) && Logic.dataImageOk(pv.image, 90000)) out.preview.image = pv.image;
  }
  if (p.fwd) out.fwd = true;
  if (p.once) out.once = true;
  if (p.silent) out.silent = true;
  if (typeof p.effect === "string" && EFFECTS.some((e) => e[0] === p.effect)) out.effect = p.effect;
  if (p.loc && Number.isFinite(p.loc.lat) && Number.isFinite(p.loc.lon) && Math.abs(p.loc.lat) <= 90 && Math.abs(p.loc.lon) <= 180) {
    out.loc = { lat: Math.round(p.loc.lat * 1e5) / 1e5, lon: Math.round(p.loc.lon * 1e5) / 1e5, acc: Math.min(100000, Math.round(Number(p.loc.acc) || 0)) };
  }
  return out;
}

// ---------- groups ----------

function acceptFromGroup(id, from) {
  const c = chats[id];
  if (!c) {
    // A message that beat the group's invite here: start the group, and the
    // invite fills in the name and members when it arrives.
    chats[id] = { type: "group", name: "Group", members: [me.username, from], last: 0, unread: 0, preview: "", pending: true };
    saveChats();
    return true;
  }
  if (c.left) return false;
  if (c.pending && c.members.indexOf(from) === -1) c.members.push(from);
  return c.members.indexOf(from) !== -1;
}

function cleanMembers(list) {
  const out = [];
  for (const n of Array.isArray(list) ? list : []) {
    const name = String(n).toLowerCase();
    if (USERNAME.test(name) && out.indexOf(name) === -1) out.push(name);
  }
  return out.slice(0, MAX_GROUP);
}

// Groups made before group admins existed treat every member as an admin.
const groupAdmins = (c) => (c && Array.isArray(c.admins) && c.admins.length ? c.admins : (c && c.members) || []);
const isGroupAdmin = (c, name) => groupAdmins(c).indexOf(name) !== -1;

function handleGroupEvent(from, p, ts) {
  const id = "g:" + String(p.gid);
  if (!/^g:[0-9a-f-]{36}$/.test(id)) return;
  const c = chats[id];
  // Someone opened this group's invite link and asks to be added.
  if (p.op === "join-request") {
    if (!c || c.left || !isGroupAdmin(c, me.username) || !c.invite || p.token !== c.invite) return;
    if (c.members.indexOf(from) !== -1) return;
    if (c.members.length >= MAX_GROUP) return;
    updateGroup(id, { members: c.members.concat(from) });
    return systemMessage(id, `${shortName(from)} joined with the invite link`, ts);
  }
  const members = cleanMembers(p.members);
  const name = Logic.cleanName(p.name, 60) || "Group";
  const admins = cleanMembers(p.admins).filter((n) => members.indexOf(n) !== -1);
  if (p.op === "leave") {
    if (!c || c.members.indexOf(from) === -1) return;
    c.members = c.members.filter((n) => n !== from);
    saveChats();
    if (active === id) renderHeader();
    return systemMessage(id, `${shortName(from)} left the group`, ts);
  }
  // Only group admins can change the group.
  if (c && !c.pending && !c.left && !isGroupAdmin(c, from)) return;
  if (members.indexOf(me.username) === -1) {
    if (c && !c.left && c.members.indexOf(me.username) !== -1 && p.op === "update") {
      c.left = true;
      c.members = members;
      saveChats();
      if (active === id) renderHeader();
      systemMessage(id, `${shortName(from)} removed you from the group`, ts);
    }
    return;
  }
  if (c && !c.pending && c.members.indexOf(from) === -1) return;
  const before = c ? c.members : [];
  const wasPending = !c || c.pending;
  const added = members.filter((n) => before.indexOf(n) === -1 && n !== from && n !== me.username);
  const renamed = c && !c.pending && c.name !== name;
  const removed = c && !c.pending ? c.members.filter((n) => members.indexOf(n) === -1 && n !== from) : [];
  chats[id] = Object.assign(c || { last: 0, unread: 0, preview: "" }, { type: "group", name, members, pending: false, left: false });
  if (admins.length) chats[id].admins = admins;
  if (typeof p.desc === "string") chats[id].desc = Logic.cleanName(p.desc, 500, true);
  if (p.photo === null || (/^data:image\/(jpeg|png|webp);/.test(String(p.photo)) && Logic.dataImageOk(p.photo, 90000))) chats[id].photo = p.photo || undefined;
  const wasAdminsOnly = !!(c && c.adminsOnly);
  chats[id].adminsOnly = !!p.adminsOnly;
  if (c && !c.pending && wasAdminsOnly !== !!p.adminsOnly) systemMessage(id, p.adminsOnly ? `${shortName(from)} made this an announcement group: only admins can send messages` : `${shortName(from)} let everyone send messages again`, ts);
  if (removed.length) systemMessage(id, `${shortName(from)} removed ${removed.map(shortName).join(", ")}`, ts);
  saveChats();
  if (wasPending) systemMessage(id, `${shortName(from)} added you to "${name}"`, ts);
  else {
    if (renamed) systemMessage(id, `${shortName(from)} renamed the group to "${name}"`, ts);
    if (added.length) systemMessage(id, `${shortName(from)} added ${added.map(shortName).join(", ")}`, ts);
  }
  if (active === id) renderHeader();
}

async function createGroup(name, names) {
  const gid = uuid();
  const id = "g:" + gid;
  const members = cleanMembers([me.username].concat(names));
  chats[id] = { type: "group", name, members, admins: [me.username], last: Date.now(), unread: 0, preview: "" };
  saveChats();
  systemMessage(id, `You created "${name}"`);
  sendControlToChat(id, { kind: "group", op: "create", name, members, admins: [me.username] });
  openChat(id);
}

async function updateGroup(id, changes) {
  const c = chats[id];
  const oldMembers = c.members.slice();
  Object.assign(c, changes);
  saveChats();
  const everyone = cleanMembers(oldMembers.concat(c.members)).filter((n) => n !== me.username);
  if (c.admins) c.admins = c.admins.filter((n) => c.members.indexOf(n) !== -1);
  everyone.forEach((to) => sendControl(to, { kind: "group", op: "update", gid: id.slice(2), name: c.name, members: c.members, admins: c.admins, adminsOnly: !!c.adminsOnly, desc: c.desc || "", photo: c.photo || null }));
  renderHeader();
  renderChats();
}

function leaveGroup(id) {
  const c = chats[id];
  sendControlToChat(id, { kind: "group", op: "leave" });
  c.left = true;
  c.members = c.members.filter((n) => n !== me.username);
  saveChats();
  systemMessage(id, "You left the group");
  renderHeader();
}

// ---------- messages ----------

function ensureChat(id) {
  if (!chats[id]) {
    chats[id] = { type: isGroup(id) ? "group" : "dm", last: 0, unread: 0, preview: "" };
    saveChats();
  }
  return chats[id];
}

function previewText(m) {
  if (m.deleted) return "Message deleted";
  if (m.fc) return Fc.cardLabel(m.fc) || m.text;
  if (m.poll) return (m.poll.quiz !== undefined ? "🧠 Quiz: " : "📊 ") + m.poll.q;
  if (m.game) return m.game.type === "ttt" ? "❌⭕ Tic-tac-toe" : "🔴🟡 Connect Four";
  if (m.card) return "👤 Contact: @" + m.card.u;
  if (m.file && m.file.vnote) return "🎥 Video message";
  if (m.loc) return "📍 Location";
  if (m.file && m.file.once) return "📷 View-once photo";
  if (m.sticker) return m.sticker.e + " Sticker";
  if (m.file && m.file.sticker) return "🖼 Sticker";
  if (m.file) {
    const kind = m.file.voice ? "🎤 Voice message" : /^image\//.test(m.file.type) ? "📷 Photo" : /^video\//.test(m.file.type) ? "🎬 Video" : "📎 " + m.file.name;
    return m.text ? kind + ": " + m.text : kind;
  }
  return m.text;
}

function addMessage(id, m) {
  const list = loadChat(id);
  // Received ones go in time order: one that came late (through the other
  // relay, or held up on the way) goes before newer ones.
  const at = m.mine || m.system ? list.length : Logic.insertAt(list, m.ts);
  list.splice(at, 0, m);
  saveChat(id, list);
  const late = at < list.length - 1;
  const c = ensureChat(id);
  if (!late) {
    c.last = m.ts;
    const who = m.mine ? "You: " : isGroup(id) && m.from ? shortName(m.from) + ": " : "";
    c.preview = m.system ? m.text : who + previewText(m);
  }
  if (!m.mine && !m.system && !(active === id && !document.hidden)) c.unread = (c.unread || 0) + 1;
  saveChats();
  renderChats();
  if (active === id && late) {
    openChat(id, { keepScroll: true });
  } else if (active === id) {
    // Reading further up: stay there and count it on the jump-to-latest button.
    const stay = !m.mine && !m.system && (!win.atEnd || !Polish.nearBottom());
    if (win.atEnd) {
      const list = $("messages");
      const empty = list.querySelector(".empty-chat");
      if (empty) empty.remove();
      appendMessage(id, m, !stay);
      if (!stay) trimRows("start");
    } else if (m.mine) showLatest(false); // you sent something: go to the end to see it
    if (stay) Polish.noteIncoming();
    // Not read out while the app is locked (the lock screen hides messages).
    if (!m.mine && !m.system && !document.hidden && shownUnlocked()) Quality.announce(`${isGroup(id) && m.from ? shortName(m.from) : chatTitle(id)}: ${previewText(m) || ""}`);
  } else if (!m.mine && !m.system && !document.hidden && shownUnlocked() && !(c.muted || c.locked)) {
    Quality.announce(`New message from ${isGroup(id) && m.from ? shortName(m.from) + " in " + chatTitle(id) : chatTitle(id)}`);
  }
  updateTitle();
}

// A function, not the appVisible arrow further down: messages can arrive
// while this file is still starting.
function shownUnlocked() { return !$("app").hidden && $("lock").hidden; }

const systemMessage = (id, text, ts) => addMessage(id, { mid: uuid(), system: true, mine: false, text, ts: ts || Date.now() });

function patchMessage(id, mid, patch) {
  const list = loadChat(id);
  const m = list.find((x) => x.mid === mid);
  if (!m) return null;
  Object.assign(m, patch);
  saveChat(id, list);
  if (list[list.length - 1] === m && chats[id]) {
    chats[id].preview = (m.mine ? "You: " : "") + previewText(m);
    saveChats();
    renderChats();
  }
  if (active === id) rerenderMessage(id, m);
  return m;
}

function deleteMessage(id, mid, forEveryone) {
  const list = loadChat(id);
  const i = list.findIndex((x) => x.mid === mid);
  if (i === -1) return;
  const m = list[i];
  if (m.file) { files.remove(m.file.fid); releaseUrls([m.file.fid]); }
  if (forEveryone) {
    list[i] = { mid: m.mid, from: m.from, mine: m.mine, ts: m.ts, deleted: true, text: "", status: m.status };
  } else {
    list.splice(i, 1);
  }
  saveChat(id, list);
  // The chat list showed this message (an undone send, a deleted last
  // message): show what's last now instead.
  const c = chats[id];
  if (c && !forEveryone && i === list.length) {
    const last = list[list.length - 1];
    const who = !last || last.system ? "" : last.mine ? "You: " : isGroup(id) && last.from ? shortName(last.from) + ": " : "";
    c.preview = last ? (last.system ? last.text : who + previewText(last)) : "";
    saveChats();
    renderChats();
  }
  if (active === id) {
    const el = document.querySelector(`#messages [data-mid="${mid}"]`);
    if (el && forEveryone) swapRow(el, renderMessage(id, list[i]));
    else if (el) swapRow(el, null);
  }
}

const STATUS_RANK = { sending: 0, waiting: 1, sent: 2, delivered: 3, read: 4 };

function setStatus(id, mid, status) {
  const m = findMessage(id, mid);
  if (m && m.mine && (STATUS_RANK[status] || 0) > (STATUS_RANK[m.status] || 0)) patchMessage(id, mid, { status });
}

// opts.noReply: forwarded messages never pick up the reply you're writing
// in the open chat.
function newOutgoing(id, fields, opts) {
  const now = Date.now();
  const m = Object.assign({ mid: uuid(), from: me.username, mine: true, text: "", ts: now, status: "sending" }, fields);
  const c = chats[id];
  if (c && c.ttl) m.exp = now + c.ttl * 1000;
  if (draft.mode === "reply" && id === active && !(opts && opts.noReply)) {
    m.reply = { mid: draft.mid, from: draft.from, text: Quality.clip(draft.text, 200) };
  }
  return m;
}

let pendingSend = null; // { silent } or { effect } from the send button's menu

function sendText(id, text, extra) {
  const m = newOutgoing(id, Object.assign({ text }, extra));
  if (m.effect) playEffect(m.effect);
  else { const fx = Tools.wordEffect(text); if (fx) playEffect(fx); }
  clearDraft();
  // Undo send (everyday.js): saved here as "held" and released after a few
  // seconds, unless you take it back first. Nothing leaves this device meanwhile.
  const wait = Everyday.undoSeconds();
  if (wait && !m.at) {
    m.status = "held";
    m.holdUntil = Date.now() + wait * 1000;
    addMessage(id, m);
    Everyday.hold(id, m);
    return;
  }
  sendNow(id, m, true);
}

// Sends a saved outgoing text message (fresh, or released from a hold).
function sendNow(id, m, fresh) {
  // A Free app card is its own preview (and the home server never fetches a Free app page).
  const link = m.fc ? null : Logic.firstLink(m.text);
  // A preview is fetched by the home server, once, and sent inside the
  // message, so the people receiving it never contact the site.
  if (link && Relays.onPrimary() && conn && conn.ready) {
    m.status = "sending";
    if (fresh) addMessage(id, m);
    // Fetched in this message's turn, so a message sent right after it
    // still arrives after it.
    deliver(id, m, () => Promise.race([conn.op("preview", { url: link }), sleep(5000).then(() => ({}))]).then((r) => {
      if (r && r.preview) {
        m.preview = cleanExtras({ preview: r.preview }).preview;
        patchMessage(id, m.mid, { preview: m.preview });
      }
    }));
    return;
  }
  if (fresh) addMessage(id, m);
  deliver(id, m);
}

// A held message (undo send, or scheduled on this device) goes now. It's
// re-read and marked "sending" first, so a second open tab won't send it too.
function releaseMessage(id, mid) {
  const cur = findMessage(id, mid);
  if (!cur || cur.status !== "held") return;
  const patch = { status: "sending", holdUntil: undefined, localAt: undefined, missed: undefined };
  if (cur.localAt || cur.missed) patch.ts = Math.max(cur.ts, Date.now() - 1000);
  const m = patchMessage(id, mid, patch);
  if (!m) return;
  if (m.file || m.poll || m.sticker || m.loc || m.card || m.fc) deliver(id, m);
  else sendNow(id, m, false);
}

function sendSpecial(id, fields, opts) {
  const m = newOutgoing(id, fields, opts);
  if (!(opts && opts.keepDraft)) clearDraft();
  addMessage(id, m);
  deliver(id, m);
}

async function sendFile(id, file, extra = {}) {
  if (file.size > F.MAX_FILE_BYTES) return sendBigFile(id, file, extra);
  let blob = file;
  let type = file.type || "application/octet-stream";
  let dims = {};
  if (/^image\//.test(type) && !extra.voice && !extra.sticker) {
    // View-once photos are made smaller like any photo.
    const p = await F.preparePhoto(file);
    blob = p.blob;
    type = p.type || type;
    dims = { w: p.w, h: p.h };
  }
  const fid = uuid();
  await files.put(fid, blob);
  const n = Math.max(1, Math.ceil(blob.size / F.CHUNK_BYTES));
  const m = newOutgoing(id, {
    text: extra.caption || "",
    file: Object.assign({ fid, name: file.name || extra.name || "file", type, size: blob.size, n, ready: true }, dims,
      extra.voice ? { voice: true, duration: extra.duration } : {}, extra.sticker ? { sticker: true } : {}, extra.once ? { once: true } : {},
      extra.vnote ? { vnote: true, duration: extra.duration } : {}),
  });
  if (extra.fwd) { m.fwd = true; delete m.reply; }
  if (!extra.fwd) clearDraft();
  addMessage(id, m);
  deliver(id, m);
}

const delivering = new Set();
const chatTurns = new Map(); // chat id -> promise of the message ahead finishing its turn

// Sends a message to everyone in its chat who hasn't got it yet.
//
// One chat's messages go out one after another, in the order they were
// written (also after being offline, and when the relay says to slow down),
// so they arrive in that order. A file's pieces don't hold up what comes
// after it: only its message does. prep runs in this message's turn first.
function deliver(id, m, prep) {
  if (delivering.has(m.mid)) return Promise.resolve();
  delivering.add(m.mid);
  const ahead = chatTurns.get(id) || Promise.resolve();
  let release;
  const turn = new Promise((r) => { release = r; });
  const mine = ahead.then(() => turn);
  chatTurns.set(id, mine);
  mine.then(() => { if (chatTurns.get(id) === mine) chatTurns.delete(id); });
  const done = () => { release(); delivering.delete(m.mid); };
  return ahead
    .then(() => (prep ? prep() : null)).then(null, () => null)
    .then(() => deliverNow(id, findMessage(id, m.mid) || m, release))
    .then(done, (e) => { done(); if (window.console) console.warn("send failed", e); });
}

// Errors worth trying again by themselves: the connection, not the message.
const TRANSIENT_SEND = /^(offline|timeout|session|network|relay \d+)$|slow down/i;

async function deliverNow(id, m, release) {
  // Taken back, still held, or already out (a second call that waited its turn).
  if (m.deleted || m.status === "held" || m.status === "scheduled" || (!m.pendingTo && (m.status === "sent" || m.status === "delivered" || m.status === "read"))) return;
  const to = m.pendingTo || recipients(id);
  const base = { mid: m.mid, text: m.text, reply: m.reply, exp: m.exp, preview: m.preview, fwd: m.fwd || undefined,
    silent: m.silent || undefined, effect: m.effect || undefined, loc: m.loc || undefined, card: m.card || undefined,
    fc: m.fc ? Fc.messageCard(m.fc) || undefined : undefined };
  const payload = withGroup(id, m.file
    ? Object.assign(base, { kind: "file", fid: m.file.fid, name: m.file.name, type: m.file.type, size: m.file.size, n: m.file.n,
        w: m.file.w, h: m.file.h, voice: m.file.voice, duration: m.file.duration, sticker: m.file.sticker || undefined, once: m.file.once || undefined, vnote: m.file.vnote || undefined,
        big: m.file.big || undefined })
    : m.poll ? Object.assign(base, { kind: "poll", poll: { q: m.poll.q, options: m.poll.options, multi: m.poll.multi, quiz: m.poll.quiz } })
    : m.game ? Object.assign(base, { kind: "game", game: { type: m.game.type, players: [me.username] } })
    : m.sticker ? Object.assign(base, { kind: "sticker", sticker: { e: m.sticker.e } })
    : Object.assign(base, { kind: "text" }));
  const scheduled = m.at && m.at > Date.now() + 5000 && !m.file;
  let chunks = null;
  if (m.file && !m.file.big) {
    const blob = await files.get(m.file.fid);
    if (!blob) return patchMessage(id, m.mid, { status: "sent", pendingTo: null, failed: true });
    chunks = await F.toChunks(blob);
  }
  const failed = [];
  const sids = [];
  let retry = false;
  // pieces: name -> how many of the file's pieces that person already has
  // (their copy of the message went first), so a file picks up where it
  // stopped after a drop instead of starting over.
  const pieces = Object.assign({}, m.pieces);
  const needPieces = [];
  for (const name of to) {
    if (chunks && pieces[name] !== undefined) { needPieces.push(name); continue; }
    const r = await sendPayload(name, payload, false, scheduled ? { at: m.at } : {});
    if (r.scheduled) sids.push(r.sid);
    if (r.error) { failed.push(name); if (TRANSIENT_SEND.test(r.error)) retry = true; }
    else if (chunks) { pieces[name] = 0; needPieces.push(name); }
  }
  if (chunks) savePieces(id, m.mid, pieces);
  // The next message in this chat can go now.
  release();
  for (const name of needPieces) {
    const r = await sendPieces(id, m, name, chunks, pieces[name]);
    pieces[name] = r.done;
    savePieces(id, m.mid, pieces);
    if (r.error) { failed.push(name); if (TRANSIENT_SEND.test(r.error)) retry = true; }
  }
  if (scheduled && !failed.length) return patchMessage(id, m.mid, { status: "scheduled", sids: (m.sids || []).concat(sids), pendingTo: null });
  const cur = findMessage(id, m.mid);
  if (!cur || cur.deleted) return;
  patchMessage(id, m.mid, failed.length
    ? { status: "waiting", pendingTo: failed }
    : { status: cur.status === "delivered" || cur.status === "read" ? cur.status : "sent", pendingTo: null, pieces: undefined });
  if (failed.length) {
    Quality.refreshNet();
    if (retry) retrySoon();
  }
}

// Up to 4 pieces on the way at once (much faster on slow, far-away
// networks), starting after the ones that person already has. Returns how
// many pieces, counted from the first, are now with the relay.
const PIECES_AT_ONCE = 4;
async function sendPieces(id, m, name, chunks, from) {
  let next = from || 0;
  let done = next;
  let error = null;
  let saved = done;
  const finished = new Set();
  const worker = async () => {
    while (next < chunks.length && !error) {
      const i = next++;
      const r = await sendPayload(name, withGroup(id, { kind: "chunk", fid: m.file.fid, i, n: chunks.length, type: m.file.type, data: chunks[i] }));
      if (r.error) { error = error || r.error; return; }
      finished.add(i);
      while (finished.has(done)) { finished.delete(done); done++; }
      if (active === id && done % 4 === 0) showSendProgress(m.mid, done / chunks.length);
      if (done - saved >= 8) { saved = done; const p = Object.assign({}, (findMessage(id, m.mid) || {}).pieces); p[name] = done; savePieces(id, m.mid, p); }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(PIECES_AT_ONCE, chunks.length - next)) }, worker));
  return { done, error: done >= chunks.length ? null : error || "offline" };
}

// Saves a file's progress without redrawing the message.
function savePieces(id, mid, pieces) {
  const list = loadChat(id);
  const m = list.find((x) => x.mid === mid);
  if (!m) return;
  m.pieces = pieces;
  saveChat(id, list);
}

// Something failed to send while the connection still looks up (a request
// lost on a bad network, a relay that answered "slow down" too often): try
// again by itself a little later instead of waiting for the next reconnect.
let retryTimer = null;
let retryRound = 0;
function retrySoon() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (!online()) return; // the next connection flushes everything anyway
    retryRound++;
    flushOutbox(true);
  }, backoff(retryRound + 1, { base: 2000, max: 30000 }));
}

function flushOutbox(again) {
  if (!again) retryRound = 0;
  const queued = outbox;
  outbox = [];
  saveOutbox();
  queued.forEach((item) => sendControl(item.to, item.payload));
  // Oldest first in every chat (deliver keeps each chat in order).
  for (const id of Object.keys(chats)) {
    for (const m of loadChat(id)) if (m.mine && m.status && (m.status === "sending" || m.status === "waiting")) deliver(id, m);
  }
}

const statusLabel = (m) => {
  if (!m.mine || !m.status || m.deleted) return "";
  if (m.status === "held") return Everyday.heldLabel(m);
  if (m.status === "scheduled") return m.at > Date.now() ? "⏰ Scheduled for " + new Date(m.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "Sent";
  return { sending: "Sending…", waiting: "Will send when you're back online", sent: "Sent", delivered: "Delivered", read: "Read" }[m.status] || "";
};

// ---------- receipts and typing ----------

const pendingReceipts = new Map(); // chat id -> Set of mids
let receiptTimer = null;

function queueReceipt(id, mid, from) {
  const key = isGroup(id) ? id + "|" + from : id;
  if (!pendingReceipts.has(key)) pendingReceipts.set(key, new Set());
  pendingReceipts.get(key).add(mid);
  clearTimeout(receiptTimer);
  receiptTimer = setTimeout(flushReceipts, 800);
}

function flushReceipts() {
  for (const [key, mids] of pendingReceipts) {
    const [id, from] = key.split("|");
    const read = active === id && !document.hidden && settings.readReceipts;
    if (from) sendControl(from, { kind: "receipt", gid: id.slice(2), state: read ? "read" : "delivered", mids: Array.from(mids) });
    else sendControl(id, { kind: "receipt", state: read ? "read" : "delivered", mids: Array.from(mids) });
    if (read) markReadSent(id, mids);
  }
  pendingReceipts.clear();
}

function markReadSent(id, mids) {
  const list = loadChat(id);
  let changed = false;
  for (const m of list) if (mids.has(m.mid) && !m.readSent) { m.readSent = true; changed = true; }
  if (changed) saveChat(id, list);
}

// Tells the other person their messages were read, when this chat is on screen.
function sendReadReceipts(id) {
  if (!settings.readReceipts || document.hidden || isBroadcast(id) || id === me.username) return;
  const unread = loadChat(id).filter((m) => !m.mine && !m.system && !m.readSent && !m.deleted);
  if (!unread.length) return;
  if (isGroup(id)) {
    const bySender = new Map();
    for (const m of unread) if (m.from) bySender.set(m.from, (bySender.get(m.from) || []).concat(m.mid));
    for (const [from, mids] of bySender) sendControl(from, { kind: "receipt", gid: id.slice(2), state: "read", mids: mids.slice(-200) });
  } else {
    sendControl(id, { kind: "receipt", state: "read", mids: unread.map((m) => m.mid).slice(-200) });
  }
  markReadSent(id, new Set(unread.map((m) => m.mid)));
}

function applyReceipt(id, p, from) {
  if (!Array.isArray(p.mids)) return;
  const status = p.state === "read" ? "read" : "delivered";
  const set = new Set(p.mids.slice(0, 500).map(String));
  const list = loadChat(id);
  let changed = false;
  for (const m of list) {
    if (!m.mine || !set.has(m.mid)) continue;
    if (isGroup(id)) {
      // Who has it: "read" or "delivered", per member; the tick shows read once everyone has.
      const by = Object.assign({}, m.readBy);
      if (STATUS_RANK[status] > (STATUS_RANK[by[from]] || 0)) by[from] = status;
      m.readBy = by;
      const others = recipients(id);
      const all = others.length && others.every((n) => by[n] === "read");
      const next = all ? "read" : "delivered";
      if (STATUS_RANK[next] >= (STATUS_RANK[m.status] || 0)) m.status = next;
      changed = true;
    } else if (STATUS_RANK[status] > (STATUS_RANK[m.status] || 0)) { m.status = status; changed = true; }
  }
  if (!changed) return;
  saveChat(id, list);
  if (active === id) for (const m of list) if (set.has(m.mid)) rerenderMessage(id, m);
}

const typing = new Map(); // chat id -> Map(name -> until)
let lastTypingSent = 0;

const recordingVoice = new Set();
function showTyping(id, from, rec) {
  if (!typing.has(id)) typing.set(id, new Map());
  typing.get(id).set(from, Date.now() + 5000);
  if (rec) recordingVoice.add(id + ":" + from); else recordingVoice.delete(id + ":" + from);
  renderTyping();
  setTimeout(renderTyping, 5100);
}

function clearTyping(id, from) {
  if (typing.has(id)) typing.get(id).delete(from);
  renderTyping();
}

function renderTyping() {
  const el = $("peer-typing");
  const now = Date.now();
  const names = [];
  const t = active && typing.get(active);
  if (t) for (const [name, until] of t) if (until > now) names.push(name);
  el.hidden = !names.length;
  const rec = names.some((n) => recordingVoice.has(active + ":" + n));
  const verb = rec ? "recording a voice message…" : "typing…";
  el.textContent = !names.length ? "" : isGroup(active)
    ? `${names.map(shortName).join(", ")} ${names.length > 1 ? "are" : "is"} ${verb}`
    : verb;
  $("safety-btn").hidden = !!names.length || isGroup(active || "");
}

function sendTyping() {
  if (!settings.typing || !active || Date.now() - lastTypingSent < 3000) return;
  lastTypingSent = Date.now();
  sendEphemeral(active, { kind: "typing" });
}

// ---------- disappearing messages ----------

function setTtl(id, ttl, by) {
  const c = ensureChat(id);
  if ((c.ttl || 0) === ttl) return;
  c.ttl = ttl;
  saveChats();
  const label = (TTL_CHOICES.find((x) => x[0] === ttl) || [0, ttl + " seconds"])[1];
  const who = by === me.username ? "You" : shortName(by);
  systemMessage(id, ttl ? `${who} turned on disappearing messages: ${label}` : `${who} turned off disappearing messages`);
  if (by === me.username) sendControlToChat(id, { kind: "ttl", ttl });
}

function sweepExpired() {
  const now = Date.now();
  for (const id of Object.keys(chats)) {
    const list = loadChat(id);
    const keep = list.filter((m) => !m.exp || m.exp > now);
    if (keep.length === list.length) continue;
    list.filter((m) => m.exp && m.exp <= now && m.file).forEach((m) => files.remove(m.file.fid));
    saveChat(id, keep);
    if (active === id) openChat(id, { keepScroll: true });
  }
}
setInterval(sweepExpired, 30000);

// Timed mutes turn notifications back on by themselves.
function sweepMutes() {
  let changed = false;
  for (const c of Object.values(chats || {})) if (c.muteUntil && c.muteUntil <= Date.now()) { c.muted = false; delete c.muteUntil; changed = true; }
  if (changed) { saveChats(); renderChats(); updateTitle(); }
}
setInterval(sweepMutes, 30000);

// ---------- rendering ----------

const time = Logic.timeLabel;
const dayKey = Logic.dayKey;
// "Yesterday" is the calendar day before (it was "24 hours ago", which named
// the wrong day just after the clocks changed).
const dayLabel = (ts) => Logic.dayLabel(ts);

let showArchived = false;
let showLocked = false;
let chatFilter = "all";

function renderChats() {
  const ul = $("contacts");
  clear(ul);
  bridgeSoon(); // the Free apps' recent chats (if that's turned on)
  // Chats without messages yet are listed too, after the ones with messages
  // (as in "Send to"), except a group only known from a stray message whose
  // invite hasn't come.
  const all = Object.keys(chats).filter((id) => (chats[id].last || id === active || chats[id].draft || !chats[id].pending) && !!chats[id].locked === showLocked)
    .filter(matchesFilter);
  const archived = all.filter((id) => chats[id].archived);
  const ids = all.filter((id) => !!chats[id].archived === showArchived).sort(Logic.chatOrder(chats, chatTitle));
  if (archived.length || showArchived) {
    const li = document.createElement("li");
    li.className = "archive-row";
    const unread = archived.reduce((n, id) => n + (chats[id].unread || 0), 0);
    li.textContent = showArchived ? "← Back to chats" : `🗄 Archived (${archived.length})${unread ? ` · ${unread} unread` : ""}`;
    li.tabIndex = 0;
    li.setAttribute("role", "button");
    li.onclick = (e) => { e.stopPropagation(); showArchived = !showArchived; renderChats(); };
    ul.appendChild(li);
  }
  if (showLocked) {
    const li = document.createElement("li");
    li.className = "archive-row";
    li.textContent = "🔒 Locked chats · tap to hide them again";
    li.tabIndex = 0;
    li.setAttribute("role", "button");
    li.onclick = (e) => { e.stopPropagation(); showLocked = false; renderChats(); };
    ul.insertBefore(li, ul.firstChild);
  }
  for (const id of ids) ul.appendChild(chatRow(id));
  // Empty: say why, and what to do about it (quality.js).
  $("contacts-empty").hidden = ids.length > 0 || showLocked;
  if (!ids.length && !showLocked) {
    const folder = chatFilter.slice(0, 2) === "f:" && Folders.get(chatFilter.slice(2));
    Quality.emptyList($("contacts-empty"), { filter: chatFilter, folder: folder && folder.name, archived: showArchived });
  }
  renderFolderChips();
  Stories.render();
}

function matchesFilter(id) {
  const c = chats[id];
  if (chatFilter === "unread") return !!(c.unread || c.markedUnread);
  if (chatFilter === "groups") return isGroup(id) || isBroadcast(id);
  if (chatFilter === "people") return !isGroup(id) && !isBroadcast(id);
  if (chatFilter.slice(0, 2) === "f:") return Folders.has(chatFilter.slice(2), id);
  return true;
}

// The user's own folders sit after All / Unread / Groups / People, then "＋".
function renderFolderChips() {
  const bar = $("chat-filters");
  if (!bar) return;
  const folders = Folders.list();
  if (chatFilter.slice(0, 2) === "f:" && !Folders.get(chatFilter.slice(2))) chatFilter = "all";
  Array.prototype.slice.call(bar.querySelectorAll("[data-folder], .folder-add")).forEach((b) => bar.removeChild(b));
  for (const f of folders) {
    const b = document.createElement("button");
    b.dataset.f = "f:" + f.id;
    b.dataset.folder = f.id;
    b.textContent = f.name;
    b.title = "Folder · tap again to edit";
    bar.appendChild(b);
  }
  const add = document.createElement("button");
  add.className = "folder-add";
  add.textContent = "＋";
  add.title = "New folder";
  add.setAttribute("aria-label", "New folder");
  bar.appendChild(add);
  bar.querySelectorAll("button[data-f]").forEach((b) => b.classList.toggle("on", b.dataset.f === chatFilter));
}

function chatChoices() {
  return Object.keys(chats).filter((id) => (chats[id].last || chats[id].draft) && !chats[id].locked)
    .sort((a, b) => (chats[b].last || 0) - (chats[a].last || 0))
    .map((id) => ({ id, title: chatTitle(id) }));
}

function editFolder(folder) {
  Folders.edit(folder, chatChoices(), (f, err) => {
    if (err) return toast(err);
    chatFilter = f ? "f:" + f.id : chatFilter;
    renderChats();
  });
}

function chatRow(id, snippet) {
  const c = chats[id] || {};
  const li = document.createElement("li");
  li.className = id === active ? "active" : "";
  li.dataset.id = id;
  li.tabIndex = 0; // keyboard / TV remote can reach it; Enter opens it (adapt.js)
  li.innerHTML = `<span class="avatar" aria-hidden="true"></span><span class="meta"><strong></strong><small></small></span><span class="badge" aria-hidden="true"></span>`;
  if (id === active && !snippet) li.setAttribute("aria-current", "true");
  const title = chatTitle(id);
  const avatar = li.querySelector(".avatar");
  fillAvatar(avatar, id);
  if (!isGroup(id)) refreshProfile(id);
  li.querySelector("strong").textContent = (c.pinnedChat && !snippet ? "📌 " : "") + title + (c.muted ? " 🔕" : "") + (c.blocked ? " (blocked)" : "");
  const small = li.querySelector("small");
  small.dir = li.querySelector("strong").dir = "auto";
  if (!snippet && c.draft && id !== active) {
    small.textContent = "Draft: " + c.draft;
    small.classList.add("draft-preview");
  } else {
    small.textContent = snippet || c.preview || "";
  }
  const badge = li.querySelector(".badge");
  if ((c.unread || c.markedUnread) && !snippet) {
    badge.textContent = (c.mentioned ? "@ " : "") + (c.unread || "");
    badge.setAttribute("aria-label", c.unread ? `${c.unread} unread${c.mentioned ? ", you were mentioned" : ""}` : "Marked unread");
  } else badge.remove();
  // One clear sentence for screen readers instead of avatar letter + badge digits.
  const said = [title];
  if (!snippet) {
    if (c.unread) said.push(`${c.unread} unread${c.mentioned ? ", you were mentioned" : ""}`);
    else if (c.markedUnread) said.push("marked unread");
    if (c.pinnedChat) said.push("pinned");
    if (c.muted) said.push("muted");
  }
  said.push(small.textContent);
  li.setAttribute("aria-label", said.filter(Boolean).join(". "));
  return li;
}

$("contacts").onclick = $("results").onclick = (e) => {
  const li = e.target.closest("li");
  if (li && li.dataset.id) openChat(li.dataset.id, { highlight: li.dataset.mid });
};

function fillAvatar(el, id) {
  clear(el);
  setFx(el, "");
  const c = chats[id] || {};
  if (isBroadcast(id)) {
    el.classList.add("group");
    el.textContent = "📢";
    return;
  }
  if (isGroup(id)) {
    el.classList.add("group");
    if (c.photo) {
      const img = document.createElement("img");
      img.src = c.photo;
      img.alt = "";
      el.appendChild(img);
    } else el.textContent = (chatTitle(id)[0] || "G").toUpperCase();
    return;
  }
  const p = profileOf(id);
  setFx(el, p.fx);
  if (p.avatar) {
    const img = document.createElement("img");
    img.src = p.avatar;
    img.alt = "";
    el.appendChild(img);
  } else {
    el.textContent = (c.nickname || p.display || id)[0].toUpperCase();
  }
}

// Links in messages open in a new tab; everything else is plain text.
// People with the web viewer also get a button to open them there.
function linkify(el, text) {
  let last = 0;
  for (const { start, end, url } of Logic.findLinks(text)) {
    if (start > last) el.appendChild(document.createTextNode(text.slice(last, start)));
    const a = document.createElement("a");
    a.href = url;
    a.textContent = url;
    a.dir = "ltr"; // kept apart from direction marks in the text around it
    a.target = "_blank";
    a.rel = "noopener noreferrer nofollow";
    if (isOwnMessageLink(url)) {
      a.onclick = (e) => { e.preventDefault(); e.stopPropagation(); openMessageLink(url.slice(url.indexOf("#"))); };
    }
    el.appendChild(a);
    if (flags.proxy) {
      const v = document.createElement("button");
      v.className = "view-link";
      v.textContent = "View";
      v.title = "Open in the web viewer";
      v.onclick = (e) => { e.stopPropagation(); Browser.open(url); };
      el.appendChild(v);
    }
    last = end;
  }
  if (last < text.length) el.appendChild(document.createTextNode(text.slice(last)));
}

// Up to 8 emoji, counted as you see them (👨‍👩‍👧‍👦 is one, not eleven). Flags
// (🇯🇵) and keycaps (1️⃣) count now; digits next to an emoji ("2 🍕") don't.
const emojiOnly = Logic.emojiOnly;

const blobUrls = new Map();
async function blobUrl(fid) {
  if (blobUrls.has(fid)) return blobUrls.get(fid);
  let blob = await files.get(fid);
  if (!blob) return null;
  // An address for a saved file opens as part of this app (same origin), so
  // only types that can't run scripts keep theirs: a web page or SVG saved
  // before files were checked opens as a plain download (logic.js safeMime).
  const type = Logic.safeMime(blob.type);
  if (type !== blob.type) blob = new Blob([blob], { type });
  const url = URL.createObjectURL(blob);
  blobUrls.set(fid, url);
  return url;
}

function renderFile(id, m, bubble) {
  const f = m.file;
  const box = document.createElement("div");
  box.className = "file";
  bubble.appendChild(box);
  if (f.once) {
    box.classList.add("loading", "once");
    if (m.mine) { box.textContent = "📷 View-once photo"; return; }
    if (m.viewed) { box.textContent = "📷 Opened"; return; }
    if (!f.ready) { box.textContent = "📷 View-once photo — arriving…"; return; }
    box.textContent = "📷 View-once photo — tap to open";
    box.onclick = async (e) => {
      e.stopPropagation();
      const url = await blobUrl(f.fid);
      if (!url) return;
      openViewer(url, f.name, true);
      // Gone after this one look.
      setTimeout(() => {
        files.remove(f.fid);
        blobUrls.delete(f.fid);
        // Its address was dropped but never let go, so the photo stayed in
        // memory. A drawn picture doesn't need it any more once it's loaded.
        const img = $("viewer-img");
        const revoke = () => { try { URL.revokeObjectURL(url); } catch {} };
        if (img.src !== url || img.complete) revoke();
        else { img.addEventListener("load", revoke, { once: true }); img.addEventListener("error", revoke, { once: true }); }
        patchMessage(id, m.mid, { viewed: true });
      }, 500);
    };
    return;
  }
  if (f.big && !f.ready) {
    box.classList.add("loading", "big-file");
    const label = document.createElement("span");
    const icon = /^image\//.test(f.type) ? "🖼" : /^video\//.test(f.type) ? "🎬" : /^audio\//.test(f.type) ? "🎵" : "📦";
    const state = bigState.get(f.big.bid);
    label.textContent = f.expired ? `${icon} ${f.name} (${F.humanSize(f.size)}) — expired on the server`
      : state ? `${icon} ${f.name} — ${state}`
      : `${icon} ${f.name} (${F.humanSize(f.size)})`;
    box.appendChild(label);
    box.dataset.big = f.big.bid;
    if (!f.expired && !state) {
      const b = document.createElement("button");
      b.className = "ghost small";
      b.textContent = f.size <= BigFile.INLINE_MAX ? "Download" : "Save to device";
      b.onclick = (e) => { e.stopPropagation(); fetchBig(id, m.mid, true); };
      box.appendChild(b);
    }
    return;
  }
  if (f.missing) {
    box.classList.add("loading");
    box.textContent = `${f.voice ? "Voice message" : f.name} — not saved in this browser`;
    return;
  }
  if (!f.ready) {
    const p = m.mine ? null : F.progress(f.fid);
    box.classList.add("loading");
    box.textContent = m.mine ? "Sending…" : `Receiving ${f.voice ? "voice message" : f.name}… ${p ? Math.round(p * 100) + "%" : ""}`;
    box.dataset.progress = f.fid;
    return;
  }
  // Drawn by the type it's opened with (blobUrl): an SVG is a download card.
  const shownType = Logic.safeMime(f.type);
  const isImage = /^image\//.test(shownType);
  const isVideo = /^video\//.test(shownType);
  const isAudio = (f.voice && !isImage && !isVideo) || /^audio\//.test(shownType);
  const fileName = Logic.cleanName(f.name, 200) || "file";
  // Pictures get their place (and size) right away, so the list doesn't jump
  // when they load; the file itself is only read from storage when the
  // message scrolls near the screen.
  let img = null;
  if (isImage) {
    img = document.createElement("img");
    img.alt = fileName;
    img.className = "lazy";
    if (f.w && f.h) { img.width = f.w; img.height = f.h; }
    box.appendChild(img);
  }
  Quality.whenVisible(box, () => blobUrl(f.fid).then((url) => {
    if (!url) { box.textContent = "This file is no longer saved in this browser."; return; }
    shownFids.add(f.fid);
    if (isImage) {
      img.src = url;
      img.dataset.fid = f.fid;
      img.classList.remove("lazy");
      img.onclick = (e) => { e.stopPropagation(); openViewer(url, fileName); };
    } else if (isVideo && f.vnote) {
      // Round video message: plays silently on a loop while it's on screen; tap for sound.
      const v = document.createElement("video");
      v.src = url;
      v.dataset.fid = f.fid;
      v.className = "vnote";
      v.muted = true;
      v.loop = true;
      v.autoplay = true;
      v.setAttribute("playsinline", "");
      v.onclick = (e) => { e.stopPropagation(); v.muted = !v.muted; if (!v.muted) { v.currentTime = 0; v.play(); } };
      box.appendChild(v);
      box.classList.add("vnote-box");
      Quality.pauseOffscreen(v);
    } else if (isVideo) {
      const v = document.createElement("video");
      v.src = url;
      v.dataset.fid = f.fid;
      v.controls = true;
      v.preload = "metadata";
      v.setAttribute("playsinline", "");
      v.onclick = (e) => e.stopPropagation();
      box.appendChild(v);
    } else if (isAudio) {
      const a = document.createElement("audio");
      a.src = url;
      a.dataset.fid = f.fid;
      a.controls = true;
      a.preload = "metadata";
      a.onclick = (e) => e.stopPropagation();
      box.appendChild(a);
      if (f.voice) {
        box.classList.add("voice");
        Polish.waveform(box, url, a, f.fid);
        const speed = document.createElement("button");
        speed.className = "speed";
        speed.textContent = "1×";
        speed.setAttribute("aria-label", "Playback speed 1×");
        speed.onclick = (e) => {
          e.stopPropagation();
          const next = { 1: 1.5, 1.5: 2, 2: 1 }[a.playbackRate] || 1;
          a.playbackRate = next;
          speed.textContent = next + "×";
          speed.setAttribute("aria-label", "Playback speed " + next + "×");
        };
        box.appendChild(speed);
      }
    } else {
      const a = document.createElement("a");
      a.href = url;
      a.dataset.fid = f.fid;
      a.download = fileName;
      a.className = "file-card";
      a.innerHTML = `<span class="file-icon">📎</span><span class="file-meta"><strong></strong><small></small></span>`;
      a.querySelector("strong").textContent = fileName;
      a.querySelector("small").textContent = F.humanSize(f.size) + " · Save";
      a.onclick = (e) => e.stopPropagation();
      box.appendChild(a);
    }
  }));
}

// Object URLs keep the whole file in memory until they're let go: the ones a
// chat made are released when you leave it, and when its rows scroll out of
// the drawn window (trimRows). Not while the photo viewer still shows one.
const shownFids = new Set();
function releaseUrls(fids) {
  if (!$("viewer").hidden) return;
  fids.forEach((fid) => {
    const u = blobUrls.get(fid);
    if (u) { blobUrls.delete(fid); try { URL.revokeObjectURL(u); } catch {} }
    shownFids.delete(fid);
  });
}
function forgetMedia() { releaseUrls(Array.from(shownFids)); }

function renderMessage(id, m) {
  const li = document.createElement("li");
  li.className = m.system ? "system" : m.mine ? "mine" : "theirs";
  li.dataset.mid = m.mid;
  li.dataset.ts = m.ts;
  if (m.system) {
    const b = document.createElement("div");
    b.className = "bubble";
    b.textContent = m.text;
    li.appendChild(b);
    return li;
  }
  if (isGroup(id) && !m.mine && m.from) {
    const who = document.createElement("div");
    who.className = "sender";
    who.textContent = shortName(m.from);
    li.appendChild(who);
  }
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  // Screen readers hear who said it, even in direct chats where no name shows.
  const who = document.createElement("span");
  who.className = "sr-only";
  who.textContent = (m.mine ? "You" : shortName(m.from || id)) + ", " + time(m.ts) + ": ";
  bubble.appendChild(who);
  // The same test the notifications use (everyday.js): an email address like
  // "x@bob.com" no longer lights up for @bob, and your alert words count too.
  if (Everyday.mentionsMe(m)) li.classList.add("mentions-me");
  if (Everyday.isPicked(id, m.mid)) li.classList.add("picked");
  if (m.fwd && !m.deleted) {
    const f = document.createElement("div");
    f.className = "fwd";
    f.textContent = "↪ Forwarded";
    bubble.appendChild(f);
  }
  if (m.deleted) {
    bubble.classList.add("deleted");
    bubble.appendChild(document.createTextNode(m.mine ? "You deleted this message" : "This message was deleted"));
  } else {
    if (m.reply) {
      const q = document.createElement("div");
      q.className = "quote";
      q.dir = "auto";
      const who = document.createElement("strong");
      who.textContent = m.reply.from === me.username ? "You" : shortName(m.reply.from);
      q.appendChild(who);
      q.appendChild(document.createTextNode(m.reply.text || "Attachment"));
      // Reachable by keyboard and named for screen readers (Enter clicks it, adapt.js).
      q.tabIndex = 0;
      q.setAttribute("role", "button");
      q.setAttribute("aria-label", `Reply to ${who.textContent}: ${m.reply.text || "Attachment"}. Go to that message`);
      q.onclick = (e) => { e.stopPropagation(); jumpTo(m.reply.mid); };
      bubble.appendChild(q);
    }
    if (m.sticker) {
      bubble.classList.add("sticker");
      const e = document.createElement("span");
      e.className = "sticker-emoji anim-" + m.sticker.anim;
      e.textContent = m.sticker.e;
      bubble.appendChild(e);
    }
    if (m.file && m.file.sticker) bubble.classList.add("sticker-img");
    if (m.poll) renderPoll(id, m, bubble);
    if (m.loc) bubble.appendChild(locationCard(m.loc));
    if (m.game) bubble.appendChild(Games.render(m.game, me.username, (n) => (n === me.username ? "You" : shortName(n)), (cell) => playMove(id, m.mid, cell)));
    if (m.card) bubble.appendChild(contactCard(m.card.u));
    if (m.fc) bubble.appendChild(fcCardEl(m.fc, id, m));
    if (m.file) renderFile(id, m, bubble);
    // A card's own text ("Title", then "Open in FreeX: link") is what the card shows;
    // any other text that came with it is shown as well.
    if (m.text && !(m.fc && Fc.isCardText(m.text, m.fc))) {
      const t = document.createElement("div");
      t.className = "text";
      t.dir = "auto"; // Arabic, Hebrew… lines start on the right
      if (!m.file && !m.reply && emojiOnly(m.text)) bubble.classList.add("jumbo");
      formatText(t, m.text);
      bubble.appendChild(t);
    }
    if (m.fc) {}
    else if (m.preview) bubble.appendChild(previewCard(m.preview));
    else { const cards = Tools.linkCards(m); if (cards) bubble.appendChild(cards); }
  }
  li.appendChild(bubble);
  // Grouped in a Map (logic.js): a reaction like "constructor" saved before
  // reactions were checked can't break drawing the chat.
  const grouped = Logic.groupReactions(m.reactions);
  if (grouped.length && !m.deleted) {
    const row = document.createElement("div");
    row.className = "reaction-row";
    for (const [emoji, who] of grouped) {
      const chip = document.createElement("button");
      chip.className = "chip" + (who.indexOf(me.username) !== -1 ? " mine" : "");
      chip.textContent = who.length > 1 ? `${emoji} ${who.length}` : emoji;
      chip.title = who.map((n) => (n === me.username ? "You" : shortName(n))).join(", ");
      chip.setAttribute("aria-label", `${Polish.emojiName(emoji) || emoji} reaction from ${chip.title}${who.indexOf(me.username) !== -1 ? ". Tap to remove yours" : ". Tap to add yours"}`);
      chip.onclick = (e) => { e.stopPropagation(); react(id, m.mid, emoji); };
      row.appendChild(chip);
    }
    li.appendChild(row);
  }
  const meta = document.createElement("div");
  meta.className = "meta";
  meta.textContent = (m.starred ? "⭐ " : "") + (m.effect ? "✨ " : "") + (m.silent ? "🔕 " : "") + time(m.ts) + (m.edited && !m.deleted ? " · edited" : "") + (m.exp ? " · ⏱" : "");
  const status = document.createElement("span");
  status.className = "status";
  status.textContent = statusLabel(m) ? " · " + statusLabel(m) : "";
  meta.appendChild(status);
  if (m.edited && !m.deleted && m.history && m.history.length) {
    const h = document.createElement("button");
    h.type = "button";
    h.className = "link edit-history";
    h.textContent = "history";
    h.title = "See earlier versions";
    h.setAttribute("aria-label", "Edit history");
    h.onclick = (e) => { e.stopPropagation(); Polish.showHistory(m); };
    meta.appendChild(document.createTextNode(" · "));
    meta.appendChild(h);
  }
  li.appendChild(meta);
  if (!m.deleted) {
    bubble.tabIndex = 0; // keyboard and TV remotes reach messages; Enter opens the menu (adapt.js)
    if (Everyday.isPicking()) bubble.setAttribute("aria-pressed", Everyday.isPicked(id, m.mid) ? "true" : "false");
    bubble.onclick = (e) => {
      if (e.target.closest("a, audio, video, canvas, button, .spoiler:not(.shown)")) return;
      if (m.status !== "held" && Tools.bubbleTap(id, m, e)) return;
      openMessageMenu(id, m.mid, e);
    };
  }
  if (chatSearchQ && id === active && chatHits.indexOf(m.mid) !== -1) markHit(li);
  return li;
}

function previewCard(pv) {
  const a = document.createElement("a");
  a.className = "link-preview";
  a.href = pv.url;
  a.target = "_blank";
  a.rel = "noopener noreferrer nofollow";
  a.onclick = (e) => e.stopPropagation();
  if (pv.image) {
    const img = document.createElement("img");
    img.src = pv.image;
    img.alt = "";
    a.appendChild(img);
  }
  const box = document.createElement("span");
  const site = document.createElement("small");
  site.textContent = pv.site;
  const title = document.createElement("strong");
  title.textContent = pv.title;
  box.append(site, title);
  if (pv.desc) {
    const d = document.createElement("span");
    d.textContent = pv.desc;
    box.appendChild(d);
  }
  a.appendChild(box);
  return a;
}

function renderPoll(id, m, bubble) {
  const p = m.poll;
  const box = document.createElement("div");
  box.className = "poll";
  const q = document.createElement("strong");
  q.textContent = (p.quiz !== undefined ? "🧠 " : "📊 ") + p.q;
  box.appendChild(q);
  const votes = p.votes || {};
  const voters = Object.keys(votes);
  const mine = votes[me.username] || [];
  const quiz = p.quiz !== undefined;
  const answered = quiz && mine.length > 0;
  const counts = p.options.map((_, i) => voters.filter((v) => votes[v].indexOf(i) !== -1).length);
  const total = voters.length;
  p.options.forEach((opt, i) => {
    const b = document.createElement("button");
    b.className = "poll-option" + (mine.indexOf(i) !== -1 ? " picked" : "") + (answered && i === p.quiz ? " right" : answered && mine.indexOf(i) !== -1 ? " wrong" : "");
    if (answered) b.disabled = true;
    const pct = total ? Math.round((counts[i] / total) * 100) : 0;
    b.style.setProperty("--pct", pct + "%");
    const label = document.createElement("span");
    label.textContent = (mine.indexOf(i) !== -1 ? "✓ " : "") + opt;
    const n = document.createElement("small");
    n.textContent = total ? `${counts[i]} · ${pct}%` : `${counts[i]}`;
    b.setAttribute("aria-label", `${opt}: ${counts[i]} ${counts[i] === 1 ? "vote" : "votes"}, ${pct} percent${mine.indexOf(i) !== -1 ? ", your choice" : ""}`);
    b.title = voters.filter((v) => votes[v].indexOf(i) !== -1).map((v) => (v === me.username ? "You" : shortName(v))).join(", ");
    b.append(label, n);
    b.onclick = (e) => { e.stopPropagation(); vote(id, m, i); };
    box.appendChild(b);
  });
  const foot = document.createElement("small");
  foot.textContent = `${total} ${total === 1 ? "vote" : "votes"}${p.multi ? " · pick any" : ""}${quiz ? (answered ? (mine[0] === p.quiz ? " · ✅ You got it right!" : " · ❌ Not quite") : " · Quiz: one right answer") : ""}`;
  box.appendChild(foot);
  if (total) {
    const see = document.createElement("button");
    see.type = "button";
    see.className = "link poll-voters";
    see.textContent = "See votes";
    see.onclick = (e) => { e.stopPropagation(); Tools.pollVoters(p); };
    box.appendChild(see);
  }
  bubble.appendChild(box);
}

function vote(id, m, i) {
  const c = chats[id];
  if (c && (c.left || c.blocked)) return;
  const fresh = findMessage(id, m.mid);
  if (fresh.poll.quiz !== undefined && (fresh.poll.votes || {})[me.username]) return;
  const votes = Object.assign({}, fresh.poll.votes);
  let mine = (votes[me.username] || []).slice();
  if (fresh.poll.multi) mine = mine.indexOf(i) !== -1 ? mine.filter((x) => x !== i) : mine.concat(i);
  else mine = mine[0] === i ? [] : [i];
  if (mine.length) votes[me.username] = mine; else delete votes[me.username];
  patchMessage(id, m.mid, { poll: Object.assign({}, fresh.poll, { votes }) });
  sendControlToChat(id, { kind: "vote", mid: m.mid, choices: mine });
}

function daySeparator(ts) {
  const sep = document.createElement("li");
  sep.className = "day";
  sep.textContent = dayLabel(ts);
  return sep;
}

function appendMessage(id, m, scroll) {
  const list = $("messages");
  const key = dayKey(m.ts);
  if (list.dataset.day !== key) {
    list.dataset.day = key;
    list.appendChild(daySeparator(m.ts));
  }
  const li = renderMessage(id, m);
  list.appendChild(li);
  if (scroll) li.scrollIntoView(false);
}

// ---------- the message list draws a window of the chat ----------
//
// A chat can hold thousands of messages. Drawing them all at once took
// seconds and kept ~10 page elements per message alive, so the list shows a
// window instead: the latest WINDOW messages when a chat opens, older ones as
// you scroll up, newer ones as you scroll back down (after a jump back in
// time). At most MAX_ROWS messages stay in the page; the far end is dropped.
// Which messages are drawn is read from the page itself (first and last
// data-mid), so edits, deletions and history trimming can't make it drift.
const WINDOW = 100;
const PAGE = 80;
const MAX_ROWS = 320;
const win = { atStart: true, atEnd: true, busy: false };

function rowAt(list, fromEnd) {
  for (let el = fromEnd ? list.lastElementChild : list.firstElementChild; el; el = fromEnd ? el.previousElementSibling : el.nextElementSibling) {
    if (el.dataset && el.dataset.mid) return el;
  }
  return null;
}

// Draws history[from..to) in place of whatever was there.
function renderWindow(id, history, from, to) {
  const list = $("messages");
  list.setAttribute("aria-busy", "true");
  Quality.resetLazy();
  clear(list);
  delete list.dataset.day;
  for (let i = from; i < to; i++) appendMessage(id, history[i], false);
  win.atStart = from <= 0;
  win.atEnd = to >= history.length;
  list.removeAttribute("aria-busy");
  if (!history.length) Quality.emptyChat(list, { saved: id === me.username, group: isGroup(id), broadcast: isBroadcast(id), name: chatTitle(id) });
}

// Keeps the element the reader is looking at in the same place on screen
// while rows are added or removed above it.
function keepInPlace(anchor, change) {
  const list = $("messages");
  const before = anchor ? anchor.getBoundingClientRect().top : 0;
  change();
  if (anchor && anchor.isConnected) list.scrollTop += anchor.getBoundingClientRect().top - before;
}

function loadOlder() {
  const list = $("messages");
  if (!active || win.atStart || win.busy) return false;
  const first = rowAt(list, false);
  if (!first) return false;
  const history = loadChat(active);
  const idx = history.findIndex((m) => m.mid === first.dataset.mid);
  if (idx <= 0) { win.atStart = true; return false; }
  win.busy = true;
  const from = Math.max(0, idx - PAGE);
  const frag = document.createDocumentFragment();
  let day = null;
  for (let i = from; i < idx; i++) {
    const m = history[i];
    if (dayKey(m.ts) !== day) { day = dayKey(m.ts); frag.appendChild(daySeparator(m.ts)); }
    frag.appendChild(renderMessage(active, m));
  }
  keepInPlace(first, () => {
    // The old top separator was for history[idx]'s day; the new rows already have one if they end on it.
    const top = list.firstElementChild;
    if (top && top.classList.contains("day") && !top.classList.contains("unread-line") && day === dayKey(history[idx].ts)) top.remove();
    list.insertBefore(frag, list.firstElementChild);
    trimRows("end");
  });
  win.atStart = from === 0;
  win.busy = false;
  return true;
}

function loadNewer() {
  const list = $("messages");
  if (!active || win.atEnd || win.busy) return false;
  const last = rowAt(list, true);
  if (!last) return false;
  const history = loadChat(active);
  const idx = history.findIndex((m) => m.mid === last.dataset.mid);
  if (idx === -1 || idx >= history.length - 1) { win.atEnd = true; return false; }
  win.busy = true;
  const to = Math.min(history.length, idx + 1 + PAGE);
  keepInPlace(last, () => {
    for (let i = idx + 1; i < to; i++) appendMessage(active, history[i], false);
    trimRows("start");
  });
  win.atEnd = to >= history.length;
  win.busy = false;
  return true;
}

// Drops rows from one end once more than MAX_ROWS are drawn.
function trimRows(side) {
  const list = $("messages");
  let extra = list.querySelectorAll("li[data-mid]").length - MAX_ROWS;
  if (extra <= 0) return;
  const fromEnd = side === "end";
  const gone = [];
  while (extra > 0) {
    const el = fromEnd ? list.lastElementChild : list.firstElementChild;
    if (!el) break;
    if (el.dataset.mid) extra--;
    Array.prototype.forEach.call(el.querySelectorAll("[data-fid]"), (x) => gone.push(x.dataset.fid));
    Quality.dropLazy(el);
    el.remove();
  }
  if (gone.length) releaseUrls(gone);
  // No separator left dangling at the cut, and the top always says which day it is.
  while (list.lastElementChild && !list.lastElementChild.dataset.mid) list.lastElementChild.remove();
  if (fromEnd) {
    win.atEnd = false;
    const last = rowAt(list, true);
    if (last) list.dataset.day = dayKey(Number(last.dataset.ts));
  } else {
    win.atStart = false;
    while (list.firstElementChild && !list.firstElementChild.dataset.mid) list.firstElementChild.remove();
    const first = rowAt(list, false);
    if (first) list.insertBefore(daySeparator(Number(first.dataset.ts)), first);
  }
}

// The latest message, drawing the end of the chat first if needed.
function showLatest(smooth) {
  const list = $("messages");
  if (!active) return;
  if (!win.atEnd) {
    const history = loadChat(active);
    renderWindow(active, history, Math.max(0, history.length - WINDOW), history.length);
    smooth = false;
  }
  if (smooth && list.scrollTo && !Quality.reducedMotion()) list.scrollTo({ top: list.scrollHeight, behavior: "smooth" });
  else list.scrollTop = list.scrollHeight;
}

let windowScrollQueued = false;
$("messages").addEventListener("scroll", () => {
  if (windowScrollQueued) return;
  windowScrollQueued = true;
  (window.requestAnimationFrame || setTimeout)(() => {
    windowScrollQueued = false;
    const list = $("messages");
    if (!active || $("convo").hidden) return;
    const margin = Math.max(600, list.clientHeight);
    if (list.scrollTop < margin && !win.atStart) loadOlder();
    else if (list.scrollHeight - list.scrollTop - list.clientHeight < margin && !win.atEnd) loadNewer();
  });
}, { passive: true });

function rerenderMessage(id, m) {
  const el = document.querySelector(`#messages [data-mid="${m.mid}"]`);
  if (el) swapRow(el, renderMessage(id, m));
}

// Replaces (or removes, with next null) a drawn message. The old row's lazy
// media jobs are let go (the observer kept detached rows alive until the
// chat was left), and keyboard focus stays on the message, or moves to a
// neighbour, instead of falling back to the page when a receipt or a
// reaction redraws the message you're on.
function swapRow(el, next) {
  const a = document.activeElement;
  const hadFocus = a && a !== document.body && el.contains(a);
  const onBubble = hadFocus && a.classList.contains("bubble");
  const near = !next && hadFocus && (el.nextElementSibling || el.previousElementSibling);
  Quality.dropLazy(el);
  if (next) el.replaceWith(next); else el.remove();
  if (!hadFocus) return;
  let to = next && onBubble ? next.querySelector(".bubble[tabindex]") : null;
  if (!to && near) {
    for (let r = near; r && !to; r = r.nextElementSibling) to = r.querySelector && r.querySelector(".bubble[tabindex]");
    for (let r = near; r && !to; r = r.previousElementSibling) to = r.querySelector && r.querySelector(".bubble[tabindex]");
  }
  if (!to && next) to = next.querySelector(".bubble[tabindex]");
  if (to) try { to.focus({ preventScroll: true }); } catch {}
}

function updateProgress(id, fid) {
  const box = document.querySelector(`[data-progress="${fid}"]`);
  const p = F.progress(fid);
  if (box && p !== null) box.textContent = box.textContent.replace(/… .*$/, "… " + Math.round(p * 100) + "%");
}

function showSendProgress(mid, p) {
  const el = document.querySelector(`#messages [data-mid="${mid}"] .status`);
  if (el) el.textContent = ` · Sending ${Math.round(p * 100)}%`;
}

function jumpTo(mid, focus) {
  let el = document.querySelector(`#messages [data-mid="${mid}"]`);
  if (!el && active) {
    // Not drawn right now: draw the part of the chat around it.
    const history = loadChat(active);
    const i = history.findIndex((m) => m.mid === mid);
    if (i !== -1) {
      renderWindow(active, history, Math.max(0, i - PAGE / 2), Math.min(history.length, i + PAGE / 2));
      el = document.querySelector(`#messages [data-mid="${mid}"]`);
    }
  }
  if (!el) return toast("That message isn't saved here anymore.");
  el.scrollIntoView({ block: "center" });
  const b = focus && el.querySelector(".bubble[tabindex]");
  if (b) try { b.focus({ preventScroll: true }); } catch {}
  el.classList.add("flash");
  setTimeout(() => el.classList.remove("flash"), 1600);
}

function renderHeader() {
  if (!active) return;
  const c = chats[active] || {};
  const group = isGroup(active);
  $("peer-name").textContent = chatTitle(active);
  fillAvatar($("peer-avatar"), active);
  const pinned = c.pinned && findMessage(active, c.pinned);
  $("pinned-bar").hidden = !pinned;
  if (pinned) $("pinned-text").textContent = (pinned.mine ? "You: " : shortName(pinned.from) + ": ") + (previewText(pinned) || "");
  const status = isBroadcast(active) ? `Sends to ${(c.members || []).length} people separately` : group ? (c.desc || "") : active === me.username ? "" : [presenceText(active), profileOf(active).status].filter(Boolean).join(" · ");
  $("peer-status").textContent = status;
  $("peer-status").hidden = !status;
  $("voice-btn").hidden = $("video-btn").hidden = !!c.blocked || (group && !!c.left);
  $("safety-btn").hidden = group;
  $("members-btn").hidden = !group;
  if (group) $("members-btn").textContent = c.left ? "You left this group" : `${(c.members || []).length} members`;
  const readOnly = group && c.adminsOnly && !isGroupAdmin(c, me.username);
  const disabled = (group && c.left) || c.blocked || readOnly;
  $("send-form").classList.toggle("disabled", !!disabled);
  $("send-text").disabled = !!disabled;
  $("send-text").placeholder = c.blocked ? "You blocked this person" : group && c.left ? "You left this group" : readOnly ? "Only admins can send messages" : "Message";
  $("voice-btn").hidden = $("video-btn").hidden ||= active === me.username || isBroadcast(active);
  $("safety-btn").hidden ||= active === me.username || isBroadcast(active);
  renderTyping();
}

// The unsent text (and what it replies to) stays with each chat, also across
// reloads: it's saved as you type, not only when you switch chats.
function saveComposerDraft() {
  if (!active || !chats[active] || draft.mode === "edit") return;
  const c = chats[active];
  const text = $("send-text").value;
  const reply = draft.mode === "reply" && text.trim() ? { mid: draft.mid, from: draft.from, text: draft.text } : undefined;
  if ((c.draft || "") === text && JSON.stringify(c.draftReply) === JSON.stringify(reply)) return;
  c.draft = text || undefined;
  c.draftReply = reply;
  saveChats();
}
let draftTimer = null;
function saveDraftSoon() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveComposerDraft, 500);
}
function restoreReply(id, r) {
  if (!r || !r.mid || !findMessage(id, r.mid)) return;
  Object.assign(draft, { mode: "reply", mid: r.mid, from: r.from, text: String(r.text || "") });
  $("draft-title").textContent = "Replying to " + (draft.from === me.username ? "yourself" : shortName(draft.from));
  $("draft-text").textContent = draft.text;
  $("draft-bar").hidden = false;
}

// ---------- where you stopped reading ----------
//
// Leaving a chat while scrolled up remembers the first message on screen
// ("fm.readPos", this device only); opening it again with nothing new goes
// back there. Reaching the latest message forgets it.
function rememberReadPos(id) {
  if (!id || $("convo").hidden) return;
  const pos = store.get("readPos", {}) || {};
  const list = $("messages");
  let mid = null;
  if (settings.resumePos !== false && !(win.atEnd && Polish.nearBottom())) {
    const top = list.getBoundingClientRect().top;
    const rows = list.querySelectorAll("li[data-mid]");
    for (let i = 0; i < rows.length; i++) if (rows[i].getBoundingClientRect().bottom > top + 8) { mid = rows[i].dataset.mid; break; }
  }
  if (mid) pos[id] = mid; else if (pos[id]) delete pos[id]; else return;
  store.set("readPos", pos);
}

function openChat(id, opts = {}) {
  const scrollTop = $("messages").scrollTop;
  const unreadBefore = active === id ? 0 : (chats[id] && chats[id].unread) || 0;
  const resumeMid = active !== id && !opts.keepScroll && !opts.highlight && !unreadBefore && settings.resumePos !== false
    ? (store.get("readPos", {}) || {})[id] : null;
  if (active && active !== id) rememberReadPos(active);
  Everyday.chatChanged(id);
  // Redrawing the same chat in place: keep the same stretch of it on screen.
  const sameChat = active === id && opts.keepScroll;
  const keepFirst = sameChat && rowAt($("messages"), false);
  const keepLast = sameChat && !win.atEnd && rowAt($("messages"), true);
  if (active !== id) {
    saveComposerDraft();
    clearDraft();
    forgetMedia();
    if (chatSearchQ || !$("chat-search-bar").hidden) { $("chat-search").value = ""; chatSearchQ = ""; chatHits = []; $("chat-search-count").textContent = ""; $("chat-search-bar").hidden = true; }
    $("send-text").value = (chats[id] && chats[id].draft) || "";
    composerChanged();
    if (chats[id] && chats[id].draftReply && !(chats[id].left || chats[id].blocked)) restoreReply(id, chats[id].draftReply);
  }
  active = id;
  ensureChat(id);
  chats[id].unread = 0;
  chats[id].markedUnread = false;
  chats[id].mentioned = false;
  saveChats();
  $("empty").hidden = true;
  $("convo").hidden = false;
  // On phones the chat pane only shows with this class: set it before drawing
  // and scrolling, or the list (still hidden) can't scroll to the latest
  // message and the chat opens at the top of what's drawn.
  document.body.classList.add("in-convo");
  renderHeader();
  showComposerCard();
  syncChatChanged();
  applyChatLook(id);
  if (!isGroup(id) && !isBroadcast(id) && id !== me.username) { refreshProfile(id); refreshPresence(); }
  const list = $("messages");
  const history = loadChat(id);
  // The first unread message from someone else gets an "N unread" line above it.
  let firstUnread = null;
  let firstUnreadAt = -1;
  for (let i = history.length - 1, n = 0; i >= 0 && n < unreadBefore; i--) {
    if (!history[i].mine && !history[i].system) { n++; firstUnread = history[i].mid; firstUnreadAt = i; }
  }
  // Which stretch of the chat to draw (see renderWindow).
  // Lots unread: start a little above the first one; newer ones load as you
  // read down (logic.js chooseWindow, tested in tests/window.test.mjs).
  const at = (mid) => (mid ? history.findIndex((m) => m.mid === mid) : -1);
  let keep = null;
  if (keepFirst) {
    let a = at(keepFirst.dataset.mid);
    if (a === -1) { const ts = Number(keepFirst.dataset.ts); a = history.findIndex((m) => m.ts >= ts); }
    keep = [a, keepLast ? at(keepLast.dataset.mid) : -1];
  }
  const [from, to] = Logic.chooseWindow(history.length, {
    keep,
    highlight: keep ? -1 : at(opts.highlight),
    firstUnread: firstUnread ? firstUnreadAt : -1,
    unread: unreadBefore,
    resume: at(resumeMid),
  }, WINDOW, PAGE);
  renderWindow(id, history, from, to);
  const resumeEl = resumeMid && list.querySelector(`li[data-mid="${resumeMid}"]`);
  Polish.resetUnseen();
  if (opts.keepScroll) list.scrollTop = scrollTop;
  else if (opts.highlight) jumpTo(opts.highlight);
  else if (firstUnread && unreadBefore > 2 && Polish.markUnread(list, firstUnread, unreadBefore)) {}
  else if (resumeEl && resumeEl !== rowAt(list, true)) { list.scrollTop = 0; resumeEl.scrollIntoView(true); }
  else if (list.lastElementChild) list.lastElementChild.scrollIntoView(false);
  closeSearch();
  renderChats();
  updateTitle();
  sendReadReceipts(id);
  if (!opts.keepScroll && !opts.highlight && window.matchMedia && !window.matchMedia("(pointer: coarse)").matches) $("send-text").focus();
}

function closeChat() {
  rememberReadPos(active);
  Everyday.chatChanged(null);
  saveComposerDraft();
  $("send-text").value = "";
  active = null;
  clearDraft();
  showComposerCard();
  syncChatChanged();
  document.body.classList.remove("in-convo");
  $("convo").hidden = true;
  $("empty").hidden = false;
  renderChats();
}

function setConnected(on, mode) {
  $("conn").className = "dot " + (on ? "on" : "off");
  const via = on && conn && !Relays.onPrimary() ? " through the backup relay" : "";
  $("conn").title = !on ? "Reconnecting…" : (mode === "http" ? "Connected (compatibility mode for this network)" : "Connected") + via;
  $("conn").setAttribute("aria-label", $("conn").title);
  $("conn").setAttribute("role", "img");
  Quality.net(on, netProblem());
}

// Why the app isn't connected, for the banner (quality.js): "captive" when a
// Wi-Fi sign-in page answers instead of the relays, "offline", or null.
function netProblem() {
  if (navigator.onLine === false) return "offline";
  // Either one noticing a sign-in page is enough (the connection only sees
  // the relay, which a sign-in page can hide as a plain network error).
  return (conn && conn.problem === "captive") || Relays.lastProblem === "captive" ? "captive" : null;
}
function showNetProblem() {
  if (!online()) Quality.net(false, netProblem());
}

// Messages of yours still waiting to go out (shown on the offline banner).
function waitingCount() {
  let n = 0;
  for (const id of Object.keys(chats)) for (const m of loadChat(id)) if (m.mine && (m.status === "sending" || m.status === "waiting")) n++;
  return n;
}
// "Try now" on the banner, and the browser saying the network is back.
function reconnectNow() {
  // Looks connected: make sure (after a network change an open connection
  // can be dead without saying so).
  if (me && online()) return conn.wake();
  if (!me || switching) return;
  // The connection retries by itself; this only skips its wait. A fresh
  // start (which also looks for a better relay) once it's been a while.
  if (conn && offlineSince && Date.now() - offlineSince < 15e3) return conn.wake();
  switching = true;
  connect().catch(() => {}).then(() => { switching = false; });
}

function updateTitle() {
  const n = Object.keys(chats).reduce((s, id) => s + (chats[id].muted ? 0 : chats[id].unread || 0), 0);
  document.title = n ? `(${n}) FreeMessenger` : "FreeMessenger";
  Push.setBadge(n);
  bridgeSoon(); // the Free apps' unread badge
}

let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 4000);
}

function inDnd() {
  const d = settings.dnd;
  if (!d || !d.on) return false;
  const now = new Date();
  const mins = now.getHours() * 60 + now.getMinutes();
  const [a, b] = [d.from, d.to].map((t) => { const [h, m] = String(t || "0:0").split(":").map(Number); return h * 60 + m; });
  return a <= b ? mins >= a && mins < b : mins >= a || mins < b;
}

function notify(id, title, body, mentioned) {
  if (chats[id] && chats[id].muted && !mentioned) return;
  if (inDnd()) return;
  if (document.hidden || active !== id) playTone((chats[id] && chats[id].tone) || settings.tone || "pop");
  if (!document.hidden) return;
  const mode = Polish.notifyMode();
  if ((chats[id] && chats[id].locked) || mode === "none") return Push.showLocal("FreeMessenger", "New message", id);
  Push.showLocal((mentioned ? "@ " : "") + title, mode === "name" ? "New message" : Quality.clip(String(body), 120), id);
}

// ---------- notification sounds (made with WebAudio, no sound files) ----------

const TONES = [["pop", "Pop"], ["chime", "Chime"], ["bloop", "Bloop"], ["bell", "Bell"], ["ping", "Ping"], ["drop", "Water drop"],
  ["marimba", "Marimba"], ["knock", "Knock knock"], ["rise", "Rising"], ["twinkle", "Twinkle"], ["none", "No sound"]];
// [frequency, start, length] per note; a second frequency slides to it.
const TONE_NOTES = {
  pop: [[880, 0, 0.08]], chime: [[660, 0, 0.18], [990, 0.12, 0.25]], bloop: [[300, 0, 0.12], [520, 0.08, 0.14]], bell: [[1320, 0, 0.6], [1980, 0, 0.4]],
  ping: [[1760, 0, 0.22]], drop: [[1200, 0, 0.12, 420]], marimba: [[523, 0, 0.16], [784, 0.09, 0.2]], knock: [[180, 0, 0.06], [180, 0.14, 0.06]],
  rise: [[440, 0, 0.1], [554, 0.08, 0.1], [659, 0.16, 0.18]], twinkle: [[1568, 0, 0.1], [2093, 0.07, 0.1], [2637, 0.14, 0.16]],
};
const TONE_WAVE = { bell: "sine", ping: "sine", drop: "sine", marimba: "sine", knock: "square" };
const toneLabel = (k) => (TONES.find((t) => t[0] === k) || TONES[0])[1];
let toneCtx = null;
let lastTone = 0;
// preview: played on purpose (a sound picker), so not held back by the 1.5 s gap.
function playTone(name, preview) {
  if (name === "none" || (!preview && Date.now() - lastTone < 1500)) return;
  lastTone = Date.now();
  try {
    toneCtx ||= new AudioCtx();
    const c = toneCtx;
    if (c.state === "suspended" && c.resume) c.resume();
    const notes = TONE_NOTES[name] || TONE_NOTES.pop;
    for (const [f, start, len, to] of notes) {
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = TONE_WAVE[name] || "triangle";
      if (to) { o.frequency.setValueAtTime(f, c.currentTime + start); o.frequency.exponentialRampToValueAtTime(to, c.currentTime + start + len); }
      else o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, c.currentTime + start);
      g.gain.exponentialRampToValueAtTime(0.18, c.currentTime + start + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + start + len);
      o.connect(g).connect(c.destination);
      o.start(c.currentTime + start);
      o.stop(c.currentTime + start + len + 0.05);
    }
  } catch {}
}

// ---------- message menu: react, reply, copy, edit, delete ----------

let menuFor = null;

function openMessageMenu(id, mid, e) {
  const m = findMessage(id, mid);
  if (!m || m.system) return;
  e.stopPropagation();
  menuFor = { id, mid };
  const menu = $("msg-menu");
  const reacts = $("msg-reactions");
  clear(reacts);
  const mine = m.reactions && m.reactions[me.username];
  for (const emoji of Polish.quickReactions(QUICK_REACTIONS)) {
    const b = document.createElement("button");
    b.textContent = emoji;
    b.setAttribute("aria-label", "React " + (Polish.emojiName(emoji) || emoji));
    b.className = emoji === mine ? "picked" : "";
    b.onclick = () => { react(id, mid, emoji); hideMessageMenu(); };
    reacts.appendChild(b);
  }
  const more = document.createElement("button");
  more.textContent = "＋";
  more.title = "Another emoji";
  more.onclick = (ev) => {
    ev.stopPropagation();
    hideMessageMenu();
    toggleEmoji("react", { id, mid });
  };
  reacts.appendChild(more);
  reacts.hidden = m.status === "held"; // not sent yet: nothing to react to
  const actions = $("msg-actions");
  clear(actions);
  const add = (label, fn, cls) => {
    const b = document.createElement("button");
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = () => { hideMessageMenu(); fn(); };
    actions.appendChild(b);
  };
  const canSend = !(chats[id] && (chats[id].left || chats[id].blocked));
  // Waiting to go (undo send, or scheduled on this device): only what makes
  // sense for a message nobody has yet.
  if (m.status === "held") {
    for (const [label, fn, cls] of Everyday.heldMenu(id, m)) add(label, fn, cls);
    if (m.text) add("Copy text", () => copyText(m.text).then(() => toast("Copied.")));
  } else {
  if (canSend) add("Reply", () => startReply(id, m));
  if (isGroup(id) && !m.mine && m.from) add("Reply privately", () => {
    openChat(m.from);
    ensureChat(m.from);
    startReply(m.from, m);
  });
  if (m.text) add("Copy text", () => copyText(m.text).then(() => toast("Copied.")));
  if (!m.deleted && m.status !== "scheduled") add("🔗 Copy link", () => copyText(messageLink(id, mid)).then(() => toast("Link copied. It opens this message on devices that have this chat.")));
  if (m.text && Powerups.canSpeak()) add("🔊 Read aloud", () => Powerups.speak(m.text));
  if (!m.deleted && m.status !== "scheduled" && !m.game && !(m.file && m.file.once)) add("Forward", () => openForward(id, m));
  const replies = m.deleted ? 0 : Everyday.repliesTo(id, mid).length;
  if (replies) add(`💬 Replies (${replies})`, () => Everyday.showReplies(id, mid));
  add("☑️ Select", () => Everyday.startPicking(id, mid));
  if (m.mine) add("ℹ️ Message info", () => messageInfo(id, m));
  add("⏰ Remind me", () => remindMenu(id, m));
  add(Tools.isLater(id, mid) ? "🔖 Remove from Read later" : "🔖 Read later", () => Tools.toggleLater(id, m));
  add(m.starred ? "Unstar" : "⭐ Star", () => { patchMessage(id, mid, { starred: !m.starred }); toast(m.starred ? "Unstarred." : "Starred. Find it in ⋯ → Starred messages."); });
  if (canSend && m.status !== "scheduled") {
    const pinnedHere = chats[id] && chats[id].pinned === mid;
    add(pinnedHere ? "Unpin" : "📌 Pin for everyone", () => {
      chats[id].pinned = pinnedHere ? null : mid;
      saveChats();
      renderHeader();
      sendControlToChat(id, { kind: "pin", mid, on: !pinnedHere });
    });
  }
  if (m.mine && m.status === "scheduled" && m.at > Date.now()) add("Cancel scheduled message", async () => {
    const r = conn && conn.ready ? await conn.op("unschedule", { sids: m.sids || [] }) : { error: "You're offline." };
    if (r.error) return toast(r.error);
    deleteMessage(id, mid, false);
    toast("Scheduled message cancelled.");
  }, "danger-text");
  if (m.file && m.file.ready) add("Save file", () => saveFile(m.file));
  if (m.mine && !m.file && !m.fc && canSend) add("Edit", () => startEdit(id, m));
  if (m.history && m.history.length && !m.deleted) add("🕓 Edit history", () => Polish.showHistory(m));
  if (m.mine && canSend) add("Delete for everyone", () => {
    if (!confirm("Delete this message for everyone in the chat?")) return;
    deleteMessage(id, mid, true);
    sendControlToChat(id, { kind: "delete", mid });
  }, "danger-text");
  if (!m.mine && m.from) add("Report to admin", () => reportMessage(id, m), "danger-text");
  add("Delete for me", () => deleteMessage(id, mid, false), "danger-text");
  }
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  // Opened from the keyboard (no pointer position): under the message instead.
  let cx = e.clientX, cy = e.clientY;
  if (!cx && !cy && e.target && e.target.getBoundingClientRect) { const b = e.target.getBoundingClientRect(); cx = b.left + b.width / 2; cy = b.bottom; }
  const x = Math.min(Math.max(8, cx - r.width / 2), window.innerWidth - r.width - 8);
  const y = cy + r.height + 12 > window.innerHeight ? Math.max(8, cy - r.height - 8) : cy + 8;
  menu.style.left = x + "px";
  menu.style.top = y + "px";
  if (!e.clientX && !e.clientY) { const first = reacts.querySelector("button"); if (first) try { first.focus(); } catch {} }
}

function hideMessageMenu() {
  $("msg-menu").hidden = true;
  menuFor = null;
}

function react(id, mid, emoji) {
  const m = findMessage(id, mid);
  if (!m) return;
  const reactions = Object.assign({}, m.reactions);
  const next = reactions[me.username] === emoji ? "" : emoji;
  if (next) { reactions[me.username] = next; Polish.noteEmoji(next); } else delete reactions[me.username];
  patchMessage(id, mid, { reactions });
  sendControlToChat(id, { kind: "react", mid, emoji: next });
}

async function saveFile(f) {
  const url = await blobUrl(f.fid);
  if (!url) return toast("This file is no longer saved in this browser.");
  const a = document.createElement("a");
  a.href = url;
  a.download = Logic.cleanName(f.name, 200) || "file";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// ---------- composer: replies, edits, files, voice ----------

const draft = { mode: null, mid: null, from: null, text: "" };

function startReply(id, m) {
  Object.assign(draft, { mode: "reply", mid: m.mid, from: m.from || (m.mine ? me.username : id), text: previewText(m) });
  $("draft-title").textContent = "Replying to " + (draft.from === me.username ? "yourself" : shortName(draft.from));
  $("draft-text").textContent = draft.text;
  $("draft-bar").hidden = false;
  $("send-text").focus();
}

function startEdit(id, m) {
  Object.assign(draft, { mode: "edit", mid: m.mid, from: null, text: m.text });
  $("draft-title").textContent = "Editing message";
  $("draft-text").textContent = "";
  $("draft-bar").hidden = false;
  $("send-text").value = m.text;
  composerChanged();
  $("send-text").focus();
}

function clearDraft() {
  if (draft.mode === "edit") $("send-text").value = "";
  Object.assign(draft, { mode: null, mid: null, from: null, text: "" });
  $("draft-bar").hidden = true;
  composerChanged();
}

function submitMessage() {
  const text = $("send-text").value.trim();
  if (!active) return;
  if (draft.mode === "edit") {
    const m = findMessage(active, draft.mid);
    if (m && text && text !== m.text) {
      patchMessage(active, draft.mid, Polish.editPatch(m, Quality.clip(text, 8000), Date.now()));
      sendControlToChat(active, { kind: "edit", mid: draft.mid, text: Quality.clip(text, 8000) });
    }
    $("send-text").value = "";
    clearDraft();
    return;
  }
  // A Free app card waiting in the composer goes with whatever you typed.
  if (composerCard(active)) { if (!$("send-text").disabled) sendComposerCard(text); return; }
  if (!text) return;
  const cmd = text[0] === "/" ? Polish.runSlash(text) : null;
  if (cmd && cmd.handled) {
    if (!cmd.keep) { $("send-text").value = ""; if (chats[active]) chats[active].draft = chats[active].draftReply = undefined; }
    $("mention-list").hidden = true;
    composerChanged();
    return;
  }
  const out = cmd && cmd.text ? cmd.text : text;
  $("send-text").value = "";
  if (chats[active]) chats[active].draft = chats[active].draftReply = undefined;
  sendText(active, Quality.clip(out, 8000), pendingSend);
  pendingSend = null;
  composerChanged();
}

function composerChanged() {
  const ta = $("send-text");
  ta.style.height = "";
  // Measured only when it's on screen; a hidden box measures zero.
  if (ta.value && ta.scrollHeight) ta.style.height = Math.min(ta.scrollHeight, 160) + "px";
  const empty = !ta.value.trim() && !(draft.mode !== "edit" && chats && composerCard(active));
  $("mic-btn").hidden = !empty || draft.mode === "edit" || !F.canRecord();
  $("send-btn").hidden = empty && !$("mic-btn").hidden;
  $("send-btn").textContent = draft.mode === "edit" ? "Save" : "Send";
}

let recording = null;
let recordTimer = null;

async function startVoice() {
  if (!active || recording) return;
  try {
    recording = await F.startRecording();
  } catch {
    return toast(window.isSecureContext === false
      ? "Voice messages only work when the address starts with https://."
      : "Microphone unavailable. Check your browser's permissions.");
  }
  $("record-bar").hidden = false;
  $("send-form").hidden = true;
  const tick = () => {
    const s = Math.floor((Date.now() - recording.started) / 1000);
    $("record-time").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    if (s >= 300) stopVoice(true);
  };
  tick();
  recordTimer = setInterval(() => {
    tick();
    if (settings.typing && active && Date.now() - lastTypingSent > 3000) { lastTypingSent = Date.now(); sendEphemeral(active, { kind: "typing", rec: true }); }
  }, 500);
}

async function stopVoice(send) {
  if (!recording) return;
  const rec = recording;
  recording = null;
  clearInterval(recordTimer);
  $("record-bar").hidden = true;
  $("send-form").hidden = false;
  const result = await rec.stop();
  if (!send || !result || !result.blob.size || !active) return;
  const ext = /mp4/.test(result.type) ? "m4a" : /ogg/.test(result.type) ? "ogg" : "webm";
  const file = new Blob([result.blob], { type: result.type });
  sendFile(active, file, { voice: true, duration: result.duration, name: `voice-message.${ext}` });
}

function sendFiles(list) {
  if (!active || !list || !list.length) return;
  const c = chats[active];
  if (c && (c.left || c.blocked)) return;
  const id = active;
  if (list.length > 10) toast(`Sending the first 10 of ${list.length} files.`);
  // One after another, so they arrive in the order they were picked.
  Array.prototype.slice.call(list, 0, 10).reduce((done, f) => done.then(() => sendFile(id, f)), Promise.resolve());
}

// ---------- search ----------

// Search filters, typed or from the chips under the search box:
// has:photo|video|file|voice|link  from:me|from:<username>  before:/after:YYYY-MM-DD
// (logic.js reads them; tests/search.test.mjs checks them).
const parseSearch = Logic.parseSearch;
const fileLabel = (m) => !m.file ? "" : m.file.voice ? "🎤 Voice message" : /^image\//.test(m.file.type || "") ? "📷 Photo" : /^video\//.test(m.file.type || "") ? "🎥 Video" : "📎 " + (m.file.name || "File");

function runSearch() {
  const raw = $("search").value.trim().toLowerCase();
  const results = $("results");
  if (!raw) return closeSearch();
  const f = parseSearch(raw);
  const q = f.text;
  $("contacts").hidden = true;
  results.hidden = false;
  clear(results);
  let count = 0;
  for (const id of Object.keys(chats)) {
    if (f.filtered || !q) break;
    if (chatTitle(id).toLowerCase().indexOf(q) !== -1 || id.indexOf(q) !== -1) {
      const li = chatRow(id);
      li.dataset.id = id;
      Quality.markText(li.querySelector("strong"), q);
      results.appendChild(li);
      count++;
    }
  }
  // Stops reading chats once 60 results are shown (it used to read every
  // saved chat on each key press, however many results there already were).
  for (const id of Object.keys(chats)) {
    if (count >= 60) break;
    const list = loadChat(id);
    for (let i = list.length - 1; i >= 0 && count < 60; i--) {
      const m = list[i];
      if (!Logic.matchesSearch(m, f, id, me && me.username)) continue;
      const li = chatRow(id, (m.mine ? "You: " : "") + (m.text ? Quality.snippet(m.text, q) : fileLabel(m)));
      li.dataset.id = id;
      li.dataset.mid = m.mid;
      li.tabIndex = 0;
      if (q) Quality.markText(li.querySelector("small"), q);
      results.appendChild(li);
      count++;
    }
  }
  if (!count) {
    const li = document.createElement("li");
    li.className = "none";
    li.textContent = f.filtered || !q ? "No matches." : "No matches. Try fewer words, or filters like has:photo, from:me or before:2026-01-31.";
    results.appendChild(li);
  }
}

function closeSearch() {
  $("results").hidden = true;
  $("contacts").hidden = false;
  if (document.activeElement !== $("search")) $("search").value = "";
}

// Search in this chat looks through the whole saved chat, not just the part
// that's drawn; matches are marked as they're drawn (renderMessage).
let chatHits = []; // mids, oldest first
let chatHit = -1;
let chatSearchQ = "";

function paintChatHits() {
  document.querySelectorAll("#messages li.hit").forEach((li) => { li.classList.remove("hit", "hit-current"); Quality.unmark(li); });
  if (!chatSearchQ) return;
  const want = new Set(chatHits);
  document.querySelectorAll("#messages li[data-mid]").forEach((li) => { if (want.has(li.dataset.mid)) markHit(li); });
}
function markHit(li) {
  li.classList.add("hit");
  li.classList.toggle("hit-current", chatHits[chatHit] === li.dataset.mid);
  const t = li.querySelector(".text");
  if (t && !t.querySelector("mark.fm-hl")) Quality.markText(t, chatSearchQ);
}

function runChatSearch() {
  const q = $("chat-search").value.trim().toLowerCase();
  chatSearchQ = q;
  chatHits = q && active ? Logic.chatHits(loadChat(active), q) : [];
  chatHit = chatHits.length - 1;
  paintChatHits();
  showChatHit();
}

function showChatHit() {
  const count = $("chat-search-count");
  if (!chatSearchQ) { count.textContent = ""; return; }
  if (!chatHits.length) { count.textContent = "No matches"; return; }
  count.textContent = `${chatHit + 1} of ${chatHits.length}`;
  const mid = chatHits[chatHit];
  if (!document.querySelector(`#messages [data-mid="${mid}"]`)) jumpTo(mid);
  document.querySelectorAll("#messages li.hit-current").forEach((li) => li.classList.remove("hit-current"));
  const el = document.querySelector(`#messages [data-mid="${mid}"]`);
  if (el) { markHit(el); el.scrollIntoView({ block: "center" }); }
}

// Enter: the next match up (older); Shift+Enter: back down (newer).
function nextChatHit(newer) {
  if (!chatHits.length) return;
  chatHit = (chatHit + (newer ? 1 : -1) + chatHits.length) % chatHits.length;
  showChatHit();
}

// ---------- chat menu ----------

function openChatMenu(e) {
  e.stopPropagation();
  const menu = $("chat-menu");
  if (!menu.hidden) { menu.hidden = true; return; }
  showChatMenu(mainChatMenu());
}

function showChatMenu(items) {
  const menu = $("chat-menu");
  clear(menu);
  for (const [label, fn, cls] of items) {
    const b = document.createElement("button");
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = (ev) => {
      ev.stopPropagation();
      const next = fn();
      if (Array.isArray(next)) showChatMenu(next); else menu.hidden = true;
    };
    menu.appendChild(b);
  }
  menu.hidden = false;
}

function mainChatMenu() {
  const id = active;
  const c = chats[id];
  const group = isGroup(id);
  const items = [];
  if (!group && !isBroadcast(id) && id !== me.username) items.push(["View profile", () => openProfile(id)]);
  if (isBroadcast(id)) items.push(["Edit recipients", () => openGroupDialog(id, "broadcast")]);
  items.push(["Photos, files and links", () => openMedia(id)]);
  items.push(["📅 Jump to a date", () => jumpToDate(id)]);
  items.push(["☑️ Select messages", () => Everyday.startPicking(id)]);
  items.push(["@ Mentions of you", () => Everyday.showMentions(id)]);
  items.push(["📊 Chat stats", () => Everyday.showStats(id)]);
  items.push([`🔔 Notification sound: ${toneLabel(c.tone || settings.tone || "pop")}`, () => {
    Quality.pickSound({ title: "🔔 Sound for " + chatTitle(id), tones: TONES, current: c.tone || null, allowDefault: true, defaultLabel: toneLabel(settings.tone || "pop"), defaultKey: settings.tone || "pop",
      play: (k) => playTone(k, true), done: (k) => { if (k) c.tone = k; else delete c.tone; saveChats(); toast("Sound for this chat: " + toneLabel(c.tone || settings.tone || "pop") + "."); } });
  }]);
  items.push([c.locked ? "🔓 Unlock this chat" : "🔒 Lock this chat", () => {
    if (!c.locked && !store.get("lock", null)) return toast("Set an app lock PIN first (Settings → App lock).");
    c.locked = !c.locked;
    saveChats();
    if (c.locked) { closeChat(); toast("Locked. Find it in ⋯ → Locked chats."); } else renderChats();
  }]);
  items.push(["📤 Export this chat", () => Tools.exportChat(id)]);
  items.push([c.pinnedChat ? "Unpin chat" : "📌 Pin chat to the top", () => { c.pinnedChat = !c.pinnedChat; saveChats(); renderChats(); }]);
  items.push([c.archived ? "Unarchive chat" : "🗄 Archive chat", () => {
    c.archived = !c.archived;
    saveChats();
    if (c.archived) { closeChat(); toast("Archived. It comes back when someone writes (unless it's muted)."); } else renderChats();
  }]);
  items.push(["Mark as unread", () => { c.markedUnread = true; saveChats(); closeChat(); }]);
  items.push(["📁 Add to folder", () => Folders.list().map((f) => [(Folders.has(f.id, id) ? "✓ " : "") + f.name, () => {
    toast((Folders.toggle(f.id, id) ? "Added to " : "Removed from ") + f.name + ".");
    renderChats();
  }]).concat([["＋ New folder…", () => editFolder({ id: "", name: "", chats: [id] })]])]);
  items.push(["Background and animation", () => editChatLook(id)]);
  items.push(["🎨 Chat colour and pattern", () => Polish.editChatStyle(id, c.style, (style) => { c.style = style || undefined; saveChats(); applyChatLook(id); })]);
  items.push(["Search in this chat", () => {
    $("chat-search-bar").hidden = false;
    $("chat-search").focus();
  }]);
  if (!(group && c.left) && !c.blocked) {
    const current = (TTL_CHOICES.find((x) => x[0] === (c.ttl || 0)) || [0, "Off"])[1];
    items.push([`Disappearing messages: ${current}`, () => TTL_CHOICES.map(([ttl, label]) =>
      [(ttl === (c.ttl || 0) ? "✓ " : "") + label, () => setTtl(id, ttl, me.username)])]);
  }
  const setMute = (on, ms) => {
    c.muted = on;
    if (on && ms) c.muteUntil = Date.now() + ms; else delete c.muteUntil;
    saveChats();
    renderChats();
    updateTitle();
    toast(!on ? "Notifications on for this chat." : ms ? `Muted until ${new Date(c.muteUntil).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}.` : "Muted.");
  };
  if (c.muted) items.push([c.muteUntil ? `Unmute (muted until ${new Date(c.muteUntil).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })})` : "Unmute notifications", () => setMute(false)]);
  else items.push(["Mute notifications", () => [["For 1 hour", () => setMute(true, 3600e3)], ["For 8 hours", () => setMute(true, 8 * 3600e3)], ["For 1 week", () => setMute(true, 7 * 86400e3)], ["Until a time I pick…", () => Polish.pickTime("🔕 Mute until…", Date.now() + 86400e3, (at) => setMute(true, at - Date.now()))], ["Always", () => setMute(true, 0)]]]);
  if (group) {
    if (!c.left) items.push([`Members (${c.members.length})`, () => memberMenu(id)]);
    if (!c.left && isGroupAdmin(c, me.username)) {
      items.push(["🖼 Group photo and description", () => editGroupInfo(id)]);
      items.push([c.adminsOnly ? "Let everyone send messages" : "Only admins can send messages", () => {
        updateGroup(id, { adminsOnly: !c.adminsOnly });
        systemMessage(id, c.adminsOnly ? "You made this an announcement group: only admins can send messages" : "Everyone can send messages again");
      }]);
      items.push([c.invite ? "Invite link (copy)" : "Make an invite link", () => groupInviteLink(id, false)]);
      if (c.invite) items.push(["Turn off the invite link", () => { c.invite = null; saveChats(); toast("The old link no longer works."); }]);
    }
    if (!c.left && isGroupAdmin(c, me.username)) {
      items.push(["Rename group", () => {
        const name = prompt("Group name:", c.name);
        if (name && name.trim()) {
          updateGroup(id, { name: name.trim().slice(0, 60) });
          systemMessage(id, `You renamed the group to "${name.trim().slice(0, 60)}"`);
        }
      }]);
      items.push(["Add people", () => openGroupDialog(id)]);
    }
    if (!c.left) items.push(["Leave group", () => { if (confirm(`Leave "${c.name}"?`)) leaveGroup(id); }, "danger-text"]);
  } else {
    items.push(["Rename this chat (only you see it)", () => {
      const nick = prompt(`Nickname for @${id} (only you see it):`, c.nickname || "");
      if (nick === null) return;
      c.nickname = nick.trim().slice(0, 40) || undefined;
      saveChats();
      renderHeader();
      renderChats();
    }]);
    items.push([c.blocked ? "Unblock" : "Block", () => {
      if (!c.blocked && !confirm(`Block @${id}? You won't get their messages or calls.`)) return;
      c.blocked = !c.blocked;
      saveChats();
      renderHeader();
      renderChats();
    }, c.blocked ? "" : "danger-text"]);
  }
  items.push(["Clear chat history", () => {
    if (!confirm("Remove all messages in this chat from this browser?")) return;
    loadChat(id).forEach((m) => m.file && files.remove(m.file.fid));
    saveChat(id, []);
    c.preview = "";
    saveChats();
    openChat(id);
  }, "danger-text"]);
  if (!group || c.left) {
    items.push(["Delete chat", () => {
      if (!confirm("Delete this chat from this browser?")) return;
      loadChat(id).forEach((m) => m.file && files.remove(m.file.fid));
      store.remove("chat." + id);
      delete chats[id];
      saveChats();
      Folders.forget(id); // folders kept listing (and counting) deleted chats
      closeChat();
    }, "danger-text"]);
  }
  return items;
}

function memberMenu(id) {
  const c = chats[id];
  const amAdmin = isGroupAdmin(c, me.username);
  return c.members.map((n) => {
    const label = (n === me.username ? "You" : shortName(n)) + (isGroupAdmin(c, n) && c.admins ? " · admin" : "");
    if (!amAdmin || n === me.username) return [label, () => (n === me.username ? null : openContact(n))];
    return [label, () => [
      ["Message " + shortName(n), () => openContact(n)],
      [isGroupAdmin(c, n) && c.admins ? "Remove as admin" : "Make admin", () => {
        const admins = (c.admins || [me.username]).slice();
        const next = admins.indexOf(n) !== -1 ? admins.filter((x) => x !== n) : admins.concat(n);
        updateGroup(id, { admins: next.length ? next : [me.username] });
        systemMessage(id, admins.indexOf(n) !== -1 ? `You removed ${shortName(n)} as admin` : `You made ${shortName(n)} an admin`);
      }],
      ["Remove from group", () => {
        if (!confirm(`Remove ${shortName(n)} from "${c.name}"?`)) return;
        updateGroup(id, { members: c.members.filter((x) => x !== n) });
        systemMessage(id, `You removed ${shortName(n)}`);
      }, "danger-text"],
    ]];
  });
}

async function groupInviteLink(id) {
  const c = chats[id];
  if (!c.invite) {
    c.invite = uuid().replace(/-/g, "").slice(0, 16);
    if (!c.admins) c.admins = [me.username];
    saveChats();
  }
  const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  const link = (local ? location.origin + location.pathname : SITE_URL) + `#join=${id.slice(2)}.${c.invite}.${me.username}`;
  await copyText(link);
  toast("Invite link copied. Anyone who opens it joins when your app is online.");
}

function handleJoinLink(hash) {
  const m = hash.match(/^join=([0-9a-f-]{36})\.([0-9a-f]{16})\.([a-z0-9_]{3,20})$/);
  if (!m) return false;
  const [, gid, token, admin] = m;
  history.replaceState(null, "", location.pathname + location.search);
  const c = chats["g:" + gid];
  if (c && !c.left && c.members.indexOf(me.username) !== -1) { openChat("g:" + gid); return true; }
  if (admin === me.username) return true;
  sendControl(admin, { kind: "group", op: "join-request", gid, token });
  toast(`Asked ${shortName(admin)} to add you. You'll join as soon as their app is online.`);
  return true;
}

// ---------- group dialog ----------

let groupDialogFor = null;

let groupDialogMode = "group";
function openGroupDialog(id, mode) {
  groupDialogMode = mode || (id && isBroadcast(id) ? "broadcast" : "group");
  groupDialogFor = id || null;
  const c = id && chats[id];
  if (groupDialogMode === "broadcast") {
    $("group-dialog-title").textContent = c ? `Recipients of "${c.name}"` : "New broadcast list";
    $("group-name").hidden = $("group-name-label").hidden = !!c;
    $("group-name").value = "";
    $("group-name").placeholder = "Family news";
    $("group-members").value = c ? c.members.map((n) => "@" + n).join(" ") : "";
    $("group-members").placeholder = "@sam @alex";
    $("group-submit").textContent = c ? "Save" : "Create list";
    $("group-error").textContent = "";
    openDialog($("group-dialog"));
    return;
  }
  $("group-name").placeholder = "Weekend plans";
  $("group-dialog-title").textContent = c ? `Add people to "${c.name}"` : "New group";
  $("group-name").hidden = $("group-name-label").hidden = !!c;
  $("group-name").value = "";
  $("group-members").value = "";
  $("group-members").placeholder = c ? "Already in it: " + c.members.map((n) => "@" + n).join(" ") : "@sam @alex";
  $("group-submit").textContent = c ? "Add" : "Create group";
  $("group-error").textContent = "";
  openDialog($("group-dialog"));
  (c ? $("group-members") : $("group-name")).focus();
}

$("group-form").onsubmit = async (e) => {
  e.preventDefault();
  const names = $("group-members").value.toLowerCase().split(/[\s,;]+/).map((n) => n.replace(/^@/, "")).filter(Boolean);
  const err = $("group-error");
  err.textContent = "";
  const bad = names.filter((n) => !USERNAME.test(n));
  if (bad.length) return (err.textContent = `"${bad[0]}" isn't a valid username.`);
  if (groupDialogMode === "broadcast") {
    const list = cleanMembers(names).filter((n) => n !== me.username);
    if (!list.length) return (err.textContent = "Type at least one username.");
    for (const n of list) {
      try { await getKey(n); } catch (ex) { return (err.textContent = ex.status === 404 ? `Nobody is called @${n}.` : ex.message); }
    }
    closeDialog($("group-dialog"));
    const id = groupDialogFor || "b:" + uuid();
    chats[id] = Object.assign(chats[id] || { type: "broadcast", last: Date.now(), unread: 0, preview: "" }, {
      members: list, name: groupDialogFor ? chats[id].name : $("group-name").value.trim().slice(0, 60) || "Broadcast list",
    });
    saveChats();
    if (!groupDialogFor) systemMessage(id, `Messages here go to ${list.length} people separately. They reply to you privately.`);
    return openChat(id);
  }
  const c = groupDialogFor && chats[groupDialogFor];
  const fresh = names.filter((n) => n !== me.username && (!c || c.members.indexOf(n) === -1));
  if (!fresh.length) return (err.textContent = c ? "Type at least one new username." : "Type at least one friend's username.");
  if ((c ? c.members.length : 1) + fresh.length > MAX_GROUP) return (err.textContent = `Groups can have up to ${MAX_GROUP} people.`);
  for (const n of fresh) {
    try { await getKey(n); } catch (ex) { return (err.textContent = ex.status === 404 ? `Nobody is called @${n}.` : ex.message); }
  }
  closeDialog($("group-dialog"));
  if (c) {
    updateGroup(groupDialogFor, { members: c.members.concat(fresh) });
    systemMessage(groupDialogFor, `You added ${fresh.map(shortName).join(", ")}`);
  } else {
    const name = $("group-name").value.trim().slice(0, 60) || fresh.map((n) => "@" + n).join(", ").slice(0, 60);
    createGroup(name, fresh);
  }
};
$("group-cancel").onclick = () => closeDialog($("group-dialog"));
$("members-btn").onclick = () => {
  const c = chats[active];
  if (c && !c.left) openGroupDialog(active);
};

// ---------- calls (WebRTC, browser to browser) ----------

const call = { state: "idle", peer: null, id: null, video: false, pc: null, local: null, offer: null, pendingIce: [], started: 0, timer: null, facing: "user", screen: null, heal: null, neg: CallHeal.newState() };
const earlyIce = new Map();
let iceServers = null;

// Call relay logins expire, so they're fetched again after a while, and a
// failed fetch isn't kept (the next call asks again). On the home server the
// backup relay is asked too: its call relay may work over port 443 on
// networks that block the home one (ice.js).
// fresh: reconnecting a dropped call, so fetch new logins now (the old ones
// may have run out), but keep the old list if the network can't answer yet.
// Several group members reconnecting at once share one fetch.
const ICE_FOR_MS = 30 * 60e3;
let iceFetch = null;
async function getIceServers(fresh = false) {
  if (!fresh && iceServers && Date.now() - iceServers.at < ICE_FOR_MS) return iceServers.list;
  if (iceFetch && Date.now() - iceFetch.at < 5000) return iceFetch.promise;
  const ask = (base) => request(`${base}/api/ice?u=${me.username}`, undefined, fresh ? 4000 : 8000)
    .then((r) => (r.ok && r.data && Array.isArray(r.data.iceServers) ? r.data.iceServers : null), () => null);
  const bases = [Relays.get()];
  if (Relays.onPrimary() && Relays.BACKUP && Relays.BACKUP !== Relays.get()) bases.push(Relays.BACKUP);
  const before = iceServers;
  const promise = Promise.all(bases.map(ask)).then((lists) => {
    const list = Ice.merge(lists);
    if (lists.some(Boolean) && list.length) iceServers = { list, at: Date.now() };
    return list.length ? list : before ? before.list : Ice.FALLBACK;
  });
  iceFetch = { at: Date.now(), promise };
  return promise;
}

async function getMedia(video) {
  if (!canCall()) {
    throw new Error(window.isSecureContext === false
      ? "Calls only work when the address starts with https://. Texting still works here."
      : "This browser can't make calls. Texting still works.");
  }
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: video ? { facingMode: call.facing, width: { ideal: 1280 }, height: { ideal: 720 } } : false });
  } catch {
    if (video) {
      toast("Camera unavailable — using voice only.");
      return navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    }
    throw new Error("Microphone unavailable. Check your browser's permissions.");
  }
}

const CALL_CONNECT_MS = 30000;
async function makePeerConnection() {
  const iceList = await getIceServers();
  const pc = new RTCPeerConnection({ iceServers: iceList });
  pc.onicecandidate = (e) => {
    if (!e.candidate) return;
    const c = e.candidate.toJSON ? e.candidate.toJSON()
      : { candidate: e.candidate.candidate, sdpMid: e.candidate.sdpMid, sdpMLineIndex: e.candidate.sdpMLineIndex };
    sendPayload(call.peer, { kind: "ice", callId: call.id, candidate: c }, true);
  };
  const remote = new MediaStream();
  pc.ontrack = (e) => {
    if (e.streams && e.streams[0]) $("remote-video").srcObject = e.streams[0];
    else { remote.addTrack(e.track); $("remote-video").srcObject = remote; }
  };
  // Older Firefox and Safari only report iceConnectionState.
  const state = () => CallHeal.normState(pc.connectionState, pc.iceConnectionState);
  // Connected and then dropped (network change, a short outage): reconnect
  // with an ICE restart, saying "Reconnecting…", and end the call only if
  // it hasn't come back in 20 s (callheal.js).
  const heal = CallHeal.createHealer({
    restart: (fresh) => { if (pc === call.pc) restartCall(fresh); },
    show: (on) => { if (pc === call.pc) setCallStatus(on ? "Reconnecting…" : duration()); },
    isUp: () => state() === "connected",
    fail: () => {
      if (pc !== call.pc) return;
      setCallStatus("Call dropped");
      toast("The call dropped and couldn't reconnect.");
      setTimeout(() => { if (pc === call.pc) endCall(true, "Call dropped"); }, 1500);
    },
  });
  pc.onconnectionstatechange = pc.oniceconnectionstatechange = () => {
    if (pc !== call.pc) return;
    const s = state();
    heal.state(s);
    if (s === "connected") {
      if (call.state === "live") return;
      call.state = "live";
      call.started ||= Date.now();
      clearInterval(call.timer);
      call.timer = setInterval(() => setCallStatus(call.heal && call.heal.healing ? "Reconnecting…" : duration()), 1000);
      setCallStatus(duration());
      showCallControls();
    } else if (s === "disconnected" && !heal.wasUp) {
      setCallStatus("Reconnecting…");
    } else if (s === "failed") giveUp();
  };
  // Say why (a network that blocks calls, a call relay out of reach), not just that it failed.
  let gaveUp = false;
  const giveUp = () => {
    if (gaveUp || pc !== call.pc || call.state === "live") return;
    gaveUp = true;
    setCallStatus("Couldn't connect");
    Ice.explain(pc, iceList).then((why) => {
      if (pc !== call.pc) return;
      setCallStatus(why);
      toast(why);
      setTimeout(() => { if (pc === call.pc) endCall(true); }, 4000);
    });
  };
  // A network that drops every call packet (UDP blocked, nothing else to
  // try) can leave the browser "checking" forever instead of failing: give
  // it a fair while once both sides have answered, then say why.
  let watch = null;
  pc.onsignalingstatechange = () => {
    if (watch || pc.signalingState !== "stable" || !pc.remoteDescription) return;
    watch = setTimeout(() => { if (pc === call.pc && call.state !== "live" && state() !== "connected") giveUp(); }, CALL_CONNECT_MS);
  };
  call.pc = pc;
  call.heal = heal;
  call.neg = CallHeal.newState();
  call.local.getTracks().forEach((t) => pc.addTrack(t, call.local));
  $("local-video").srcObject = call.local;
  return pc;
}

async function addIce(candidate) {
  await CallHeal.addCandidate(call.pc, call.neg, candidate);
}

// Reconnecting a dropped call: a new offer (fresh relays) or the unanswered
// one again; the other side answers with call-reanswer. Old versions of the
// app ignore both, and the call ends after 20 s as it would have anyway.
async function restartCall(fresh) {
  const pc = call.pc;
  const peer = call.peer;
  const id = call.id;
  if (!pc || !peer) return;
  await CallHeal.restartIce(pc, call.neg, {
    fresh,
    iceServers: () => getIceServers(true),
    send: (sdp) => { if (pc === call.pc && online()) sendPayload(peer, { kind: "call-reoffer", callId: id, sdp }, true); },
  });
}

// The messaging connection or the device's network changed: a call that's
// reconnecting can send now, and one that looked fine may need to move to
// the new network before the browser notices the old one is gone.
let netChangeTimer = null;
function callNetChanged() {
  clearTimeout(netChangeTimer);
  netChangeTimer = setTimeout(() => {
    if (call.heal) call.heal.netChange();
    GroupCall.netChanged();
  }, 400);
}
function callSignalUp() {
  if (call.heal) call.heal.signalUp();
  GroupCall.signalUp();
}
window.addEventListener("online", callNetChanged);
window.addEventListener("offline", callNetChanged);
if (navigator.connection && navigator.connection.addEventListener) navigator.connection.addEventListener("change", callNetChanged);

async function drainIce() {
  const list = [...call.pendingIce, ...(earlyIce.get(call.id) || [])];
  call.pendingIce = [];
  earlyIce.delete(call.id);
  for (const c of list) await addIce(c);
}

async function startCall(peer, video) {
  if (call.state !== "idle") return;
  if (!online()) return toast("You're offline right now.");
  if (!canCall()) return toast(window.isSecureContext === false
    ? "Calls only work when the address starts with https://. Texting still works here."
    : "This browser can't make calls. Texting still works.");
  conn.boost(60000);
  Object.assign(call, { state: "calling", peer, id: uuid(), video, started: 0, pendingIce: [], dir: "out" });
  showCallScreen(`Calling…`);
  try {
    call.local = await getMedia(video);
    const pc = await makePeerConnection();
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const r = await sendPayload(peer, { kind: "call-offer", callId: call.id, video, sdp: offer.sdp }, true);
    if (r.error || !r.delivered) {
      setCallStatus(`${shortName(peer)} isn't online right now`);
      return setTimeout(() => endCall(false, "Call not answered"), 2000);
    }
    startRinging(false);
    setTimeout(() => { if (call.state === "calling" && call.peer === peer) endCall(true, "No answer"); }, 45000);
  } catch (e) {
    toast(e.message);
    endCall(false, "Call failed");
  }
}

async function acceptCall() {
  if (call.state !== "ringing") return;
  call.state = "connecting";
  conn.boost(60000);
  stopRinging();
  setCallStatus("Connecting…");
  $("accept-btn").hidden = true;
  try {
    call.local = await getMedia(call.video);
    const pc = await makePeerConnection();
    await pc.setRemoteDescription({ type: "offer", sdp: call.offer });
    await drainIce();
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await sendPayload(call.peer, { kind: "call-answer", callId: call.id, sdp: answer.sdp }, true);
  } catch (e) {
    toast(e.message);
    endCall(true);
  }
}

async function handleCall(from, p, ts) {
  if (p.kind === "call-offer") {
    if (Date.now() - ts > 60000) return;
    if (call.state !== "idle") return sendPayload(from, { kind: "call-busy", callId: p.callId }, true);
    Object.assign(call, { state: "ringing", peer: from, id: p.callId, video: !!p.video, offer: p.sdp, started: 0, pendingIce: [], dir: "in" });
    conn.boost(60000);
    showCallScreen(p.video ? "Incoming video call" : "Incoming voice call", true);
    startRinging(true);
    if (!(chats[from] && chats[from].muted)) {
      // Settings → Notifications "Nothing", or a locked chat: don't say who.
      const n = Logic.callNotice(Polish.notifyMode(), chats[from] && chats[from].locked, shortName(from), !!p.video);
      Push.showLocal(n.title, n.body, from, true);
    }
    setTimeout(() => { if (call.state === "ringing" && call.id === p.callId) endCall(false, "Missed call"); }, 45000);
    return;
  }
  if (p.callId !== call.id || from !== call.peer) {
    if (p.kind === "ice") {
      if (!earlyIce.has(p.callId)) setTimeout(() => earlyIce.delete(p.callId), 30000);
      earlyIce.set(p.callId, [...(earlyIce.get(p.callId) || []), p.candidate]);
    }
    return;
  }
  if (p.kind === "ice") {
    if (call.pc?.remoteDescription) addIce(p.candidate); else call.pendingIce.push(p.candidate);
  } else if (p.kind === "call-answer" && call.state === "calling") {
    stopRinging();
    call.state = "connecting";
    setCallStatus("Connecting…");
    await call.pc.setRemoteDescription({ type: "answer", sdp: p.sdp });
    await drainIce();
  } else if (p.kind === "call-reoffer" && call.pc && call.state !== "ringing") {
    const pc = call.pc;
    const r = await CallHeal.takeReoffer(pc, call.neg, {
      polite: CallHeal.polite(me.username, from),
      sdp: p.sdp,
      send: (sdp) => sendPayload(from, { kind: "call-reanswer", callId: p.callId, sdp }, true),
    });
    if (pc === call.pc && call.heal && (r === "accept" || r === "rollback" || r === "reanswer")) call.heal.answered();
  } else if (p.kind === "call-reanswer" && call.pc) {
    const pc = call.pc;
    if (await CallHeal.takeReanswer(pc, call.neg, p.sdp) && pc === call.pc && call.heal) call.heal.answered();
  } else if (p.kind === "call-end") {
    endCall(false, call.state === "ringing" ? "Missed call" : undefined);
  } else if (p.kind === "call-decline") {
    setCallStatus("Declined");
    setTimeout(() => endCall(false, "Call declined"), 1200);
  } else if (p.kind === "call-busy") {
    setCallStatus(`${shortName(from)} is on another call`);
    setTimeout(() => endCall(false, "Call not answered"), 2000);
  }
}

function endCall(tellPeer, note) {
  if (call.state === "idle") return;
  if (tellPeer && call.peer) {
    sendPayload(call.peer, { kind: call.state === "ringing" ? "call-decline" : "call-end", callId: call.id }, true);
  }
  const peer = call.peer;
  if (peer) logCall({
    peer, video: call.video, dir: call.dir, ts: call.started || Date.now(),
    dur: call.started ? Math.round((Date.now() - call.started) / 1000) : 0,
    missed: call.dir === "in" && !call.started && call.state === "ringing" && !tellPeer,
    result: note || (call.started ? "" : call.state === "ringing" && tellPeer ? "Declined" : "Not answered"),
  });
  const label = call.started
    ? `${call.video ? "Video" : "Voice"} call · ${duration()}`
    : note || (call.state === "ringing" ? "Declined call" : "Call ended");
  stopRinging();
  clearInterval(call.timer);
  call.heal?.stop();
  call.local?.getTracks().forEach((t) => t.stop());
  call.screen?.getTracks().forEach((t) => t.stop());
  call.pc?.close();
  Object.assign(call, { state: "idle", peer: null, id: null, pc: null, local: null, offer: null, pendingIce: [], started: 0, screen: null, heal: null, neg: CallHeal.newState() });
  $("remote-video").srcObject = null;
  $("local-video").srcObject = null;
  $("call").hidden = true;
  Push.closeCallNotice();
  if (peer) systemMessage(peer, "📞 " + label);
}

function duration() {
  const s = Math.floor((Date.now() - call.started) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function showCallScreen(status, incoming = false) {
  $("call").hidden = false;
  $("call").classList.toggle("audio", !call.video);
  $("call-peer").textContent = shortName(call.peer);
  $("call-avatar").textContent = ((chats[call.peer] && chats[call.peer].nickname) || call.peer)[0].toUpperCase();
  $("accept-btn").hidden = !incoming;
  $("hangup-btn").textContent = incoming ? "Decline" : "End";
  $("mute-btn").hidden = $("cam-btn").hidden = incoming;
  $("mute-btn").textContent = "Mute";
  $("cam-btn").textContent = "Camera off";
  $("cam-btn").hidden ||= !call.video;
  $("flip-btn").hidden = $("screen-btn").hidden = true;
  setCallStatus(status);
}

async function showCallControls() {
  $("hangup-btn").textContent = "End";
  $("mute-btn").hidden = false;
  $("cam-btn").hidden = !call.video;
  if (!call.video) return;
  $("screen-btn").hidden = !(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
  $("screen-btn").textContent = "Share screen";
  try {
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
    $("flip-btn").hidden = cams.length < 2;
  } catch {}
}

const setCallStatus = (text) => ($("call-status").textContent = text);

function videoSender() {
  return call.pc && call.pc.getSenders().find((s) => s.track && s.track.kind === "video");
}

async function swapVideo(track) {
  const sender = videoSender();
  if (sender) await sender.replaceTrack(track);
  const shown = new MediaStream([track].concat(call.local.getAudioTracks()));
  $("local-video").srcObject = shown;
}

async function flipCamera() {
  if (!call.local || call.screen) return;
  call.facing = call.facing === "user" ? "environment" : "user";
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: call.facing } });
    const track = s.getVideoTracks()[0];
    call.local.getVideoTracks().forEach((t) => { call.local.removeTrack(t); t.stop(); });
    call.local.addTrack(track);
    await swapVideo(track);
  } catch {
    toast("Couldn't switch cameras.");
  }
}

async function toggleScreen() {
  if (call.screen) {
    call.screen.getTracks().forEach((t) => t.stop());
    call.screen = null;
    const cam = call.local.getVideoTracks()[0];
    if (cam) await swapVideo(cam);
    $("screen-btn").textContent = "Share screen";
    return;
  }
  try {
    call.screen = await navigator.mediaDevices.getDisplayMedia({ video: true });
    const track = call.screen.getVideoTracks()[0];
    track.onended = () => { if (call.screen) toggleScreen(); };
    await swapVideo(track);
    $("screen-btn").textContent = "Stop sharing";
  } catch {
    call.screen = null;
  }
}

// A soft two-tone ring made with WebAudio, so there's no sound file to host.
let ring = null;
function startRinging(incoming) {
  stopRinging();
  try {
    const ctx = new AudioCtx();
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(ctx.destination);
    const osc = ctx.createOscillator();
    osc.frequency.value = incoming ? 660 : 440;
    osc.connect(gain);
    osc.start();
    let on = false;
    const id = setInterval(() => {
      on = !on;
      gain.gain.setTargetAtTime(on ? (incoming ? 0.12 : 0.05) : 0, ctx.currentTime, 0.02);
    }, incoming ? 700 : 1500);
    ring = { ctx, id };
  } catch {}
}
function stopRinging() {
  if (!ring) return;
  clearInterval(ring.id);
  ring.ctx.close();
  ring = null;
}

// ---------- photo viewer ----------

function openViewer(url, name, once) {
  $("viewer-img").src = url;
  $("viewer-save").href = url;
  $("viewer-save").download = name || "photo";
  $("viewer-save").hidden = !!once;
  $("viewer").hidden = false;
}
$("viewer-close").onclick = () => ($("viewer").hidden = true);
$("viewer").onclick = (e) => { if (e.target === $("viewer")) $("viewer").hidden = true; };

// ---------- settings ----------

function applySettings() {
  const root = document.documentElement;
  if (settings.theme === "system") root.removeAttribute("data-theme"); else root.setAttribute("data-theme", settings.theme);
  root.setAttribute("data-size", settings.size);
  root.setAttribute("data-density", settings.density === "compact" ? "compact" : "cozy");
  Look.applyLook(settings.look || {}).then(updateLookPreview);
  if (active) applyChatLook(active);
}

// The little preview in Settings → Look copies the real bars and chat, so a
// change shows up right there even while Settings covers the app.
async function updateLookPreview() {
  const box = $("look-live");
  if (!box) return;
  const copy = (from, to) => {
    if (!from || !to) return;
    const cs = getComputedStyle(from);
    to.style.background = cs.backgroundImage !== "none" ? cs.backgroundImage : cs.backgroundColor;
    to.style.color = cs.color;
  };
  copy(document.querySelector("#sidebar > .bar"), box.querySelector(".ll-bar"));
  copy($("send-form"), box.querySelector(".ll-composer"));
  const look = settings.look || {};
  box.querySelector(".ll-chat").style.background = (await Look.background(look.chat, "ui:chat")) || "var(--bg)";
}

let lookToastTimer = null;
function lookChanged(what) {
  clearTimeout(lookToastTimer);
  lookToastTimer = setTimeout(() => toast(`${what} applied ✓`), 120);
}
applySettings();

// ---------- look: bars, chat backgrounds, animations ----------

function applyChatLook(id) {
  const c = chats[id] || {};
  Look.applyChat(c.look ? Object.assign({ key: id }, c.look) : null, settings.look || {});
  Polish.applyChatStyle(c.style);
}

function editChatLook(id) {
  const c = chats[id];
  const own = c.look || {};
  Look.editStyle({
    title: `Background for ${chatTitle(id)}`,
    style: own.bg,
    key: "ui:chat:" + id,
    withAnim: true,
    anim: own.anim,
    onChange: (bg, anim) => {
      c.look = { bg, anim };
      saveChats();
      Look.forgetPicture("ui:chat:" + id);
      applyChatLook(id);
    },
  });
}

function editBar(slot, label) {
  const look = settings.look || (settings.look = {});
  look.bars = look.bars || {};
  Look.editStyle({
    title: label,
    style: look.bars[slot],
    key: "ui:" + slot,
    withText: true,
    onChange: (style) => {
      look.bars[slot] = style;
      look.preset = "custom";
      Look.forgetPicture("ui:" + slot);
      store.set("settings", settings);
      applySettings();
    },
  });
}

function editDefaultChat() {
  const look = settings.look || (settings.look = {});
  Look.editStyle({
    title: "Background for all chats",
    style: look.chat,
    key: "ui:chat",
    withAnim: "global",
    anim: look.anim || "none",
    onChange: (style, anim) => {
      look.chat = style;
      look.anim = anim === "default" ? "none" : anim;
      look.preset = "custom";
      Look.forgetPicture("ui:chat");
      store.set("settings", settings);
      applySettings();
    },
  });
}

function usePreset(name) {
  const preset = Look.PRESETS[name];
  if (!preset) return;
  lookChanged(`"${preset[0]}" theme`);
  const keep = settings.look || {};
  settings.look = Object.assign(JSON.parse(JSON.stringify(preset[1])), { font: keep.font, bubble: keep.bubble });
  settings.look.preset = name;
  store.set("settings", settings);
  applySettings();
  fillLookControls();
}

function fillLookControls() {
  const sel = $("set-preset");
  if (!sel.options.length) {
    for (const [k, [label]] of Object.entries(Look.PRESETS)) sel.appendChild(new Option(label, k));
    sel.appendChild(new Option("Custom", "custom"));
    const bars = $("set-bars");
    for (const [slot, label] of Look.BARS) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ghost small";
      b.textContent = label;
      b.onclick = () => editBar(slot, label);
      bars.appendChild(b);
    }
    const all = document.createElement("button");
    all.type = "button";
    all.className = "ghost small";
    all.textContent = "Background for all chats";
    all.onclick = editDefaultChat;
    bars.appendChild(all);
  }
  if (!$("set-font").options.length) {
    for (const [k, label] of Look.FONTS) $("set-font").appendChild(new Option(label, k));
    for (const [k, label] of Look.BUBBLES) $("set-bubble").appendChild(new Option(label, k));
  }
  const look = settings.look || {};
  $("set-font").value = look.font || "system";
  $("set-bubble").value = look.bubble || "round";
  $("set-mine").value = look.mine || look.accent || "#2f6fed";
  $("set-theirs").value = look.theirs || "#eceef2";
  sel.value = (settings.look && settings.look.preset) || "default";
  $("set-accent").value = (settings.look && settings.look.accent) || "#2f6fed";
}

function setLook(key, value) {
  settings.look = settings.look || {};
  if (value === undefined) delete settings.look[key]; else settings.look[key] = value;
  store.set("settings", settings);
  applySettings();
}
$("set-font").onchange = () => { setLook("font", $("set-font").value); lookChanged("Font"); };
$("set-bubble").onchange = () => { setLook("bubble", $("set-bubble").value); lookChanged("Bubble shape"); };
$("set-mine").oninput = () => setLook("mine", $("set-mine").value);
$("set-theirs").oninput = () => setLook("theirs", $("set-theirs").value);
$("set-colors-reset").onclick = () => { setLook("mine"); setLook("theirs"); fillLookControls(); };
$("set-preset").onchange = () => { if ($("set-preset").value !== "custom") usePreset($("set-preset").value); };
$("set-accent").oninput = () => {
  settings.look = settings.look || {};
  settings.look.accent = $("set-accent").value;
  settings.look.preset = "custom";
  $("set-preset").value = "custom";
  store.set("settings", settings);
  applySettings();
};

// ---------- profiles ----------

let profileFor = null;
let pendingAvatar = undefined;

function openProfile(name) {
  profileFor = name;
  const mine = name === me.username;
  const p = mine ? Object.assign({}, store.get("myProfile", {}), profileOf(name)) : profileOf(name);
  if (!mine) refreshProfile(name, true);
  pendingAvatar = undefined;
  $("profile-title").textContent = mine ? "Your profile" : chatTitle(name);
  $("profile-user").textContent = "@" + name;
  const pic = $("profile-pic");
  clear(pic);
  if (p.avatar) { const img = document.createElement("img"); img.src = p.avatar; img.alt = ""; pic.appendChild(img); }
  else pic.textContent = (p.display || name)[0].toUpperCase();
  setFx(pic, p.fx);
  $("profile-fx").value = p.fx || "";
  $("profile-fx").closest("label").hidden = !mine;
  for (const k of ["display", "real", "status", "bio"]) {
    const input = $("profile-" + k);
    input.value = p[k] || "";
    input.readOnly = !mine;
    input.closest("label").hidden = !mine && !p[k];
  }
  $("profile-pic-btn").hidden = $("profile-pic-remove").hidden = $("profile-save").hidden = !mine;
  $("profile-note").hidden = !mine;
  $("profile-error").textContent = "";
  Tools.profileExtras(name);
  openDialog($("profile-dialog"));
}

$("profile-pic-btn").onclick = () => $("profile-pic-file").click();
$("profile-pic-file").onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    const animated = /^image\/(gif|webp)$/.test(file.type);
    if (animated && file.size <= 220 * 1024) {
      // Kept exactly as it is so it still moves.
      pendingAvatar = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(new Error("Couldn't read that file."));
        r.readAsDataURL(file);
      });
    } else if (file.type === "image/gif") {
      throw new Error(`Moving pictures can be up to 220 KB (that one is ${Math.round(file.size / 1024)} KB). Try a shorter or smaller GIF.`);
    } else pendingAvatar = await Look.squareDataUrl(file, 256, 80000);
    const pic = $("profile-pic");
    clear(pic);
    const img = document.createElement("img");
    img.src = pendingAvatar;
    img.alt = "";
    pic.appendChild(img);
  } catch (err) {
    $("profile-error").textContent = err.message;
  }
};
$("profile-fx").onchange = () => setFx($("profile-pic"), $("profile-fx").value);
$("profile-pic-remove").onclick = () => {
  pendingAvatar = null;
  const pic = $("profile-pic");
  clear(pic);
  pic.textContent = me.username[0].toUpperCase();
};
$("profile-close").onclick = () => closeDialog($("profile-dialog"));
$("profile-save").onclick = async () => {
  const old = Object.assign({}, store.get("myProfile", {}), profileOf(me.username));
  const p = {};
  for (const k of ["display", "real", "status", "bio"]) p[k] = $("profile-" + k).value.trim();
  p.fx = $("profile-fx").value || undefined;
  p.avatar = pendingAvatar === undefined ? old.avatar : pendingAvatar || undefined;
  const r = conn && conn.ready ? await conn.op("profile", { profile: p }) : { error: "You're offline. Try again when you're connected." };
  if (r.error) return ($("profile-error").textContent = r.error);
  store.set("myProfile", Object.assign({}, p, { avatar: undefined }));
  rememberProfile(me.username, p);
  if (active) renderHeader();
  renderChats();
  $("me-name").textContent = p.display ? `${p.display}` : "@" + me.username;
  closeDialog($("profile-dialog"));
  toast("Profile saved. Everyone sees it now.");
};

// ---------- your message history from the server ----------

// Puts messages from the server's history into this browser: ones you sent
// from another device, and ones another device received for you.
async function importHistory(all, quiet) {
  let added = 0;
  const touched = new Set();
  // Each chat is read and parsed once and saved once at the end, instead of
  // two full reads and a sort + save for every message (minutes for a long
  // history before).
  // New messages wait here and are merged into what's saved by then (live
  // messages can arrive while this runs).
  const lists = new Map(); // id -> { mids: Set, added: [] }
  const listFor = (id) => {
    if (!lists.has(id)) lists.set(id, { mids: new Set(loadChat(id).map((m) => m.mid)), added: [] });
    return lists.get(id);
  };
  const flush = () => {
    for (const [id, l] of lists) {
      if (!l.added.length) continue;
      const list = loadChat(id);
      const have = new Set(list.map((m) => m.mid));
      for (const m of l.added) if (!have.has(m.mid)) list.push(m);
      list.sort((a, b) => a.ts - b.ts);
      saveChat(id, list);
    }
    lists.clear();
  };
  for (const env of all) {
    const mine = env.from === me.username;
    let p;
    try { p = await E2E.decrypt(me, await getKey(mine ? env.to : env.from), env.body); } catch { continue; }
    if (p.gid !== undefined && !Logic.cleanGid(p.gid)) continue;
    if (p.kind === "group") {
      if (!mine) handleGroupEvent(env.from, p, env.ts);
      else if (p.op !== "leave" && p.op !== "join-request" && p.gid && !chats["g:" + p.gid]) {
        chats["g:" + p.gid] = { type: "group", name: Logic.cleanName(p.name, 60) || "Group", members: cleanMembers(p.members), admins: cleanMembers(p.admins), last: env.ts, unread: 0, preview: "" };
        saveChats();
      }
      continue;
    }
    if (mine && (p.kind === "edit" || p.kind === "delete")) {
      const id = p.gid ? "g:" + p.gid : env.to;
      flush(); // the edit/delete below works on what's saved
      const m = findMessage(id, p.mid);
      if (m && m.mine) p.kind === "edit" ? patchMessage(id, p.mid, Polish.editPatch(m, String(p.text).slice(0, 8000), env.ts)) : deleteMessage(id, p.mid, true);
      continue;
    }
    if (CHAT_KINDS.indexOf(p.kind) === -1) continue;
    const id = p.gid ? "g:" + p.gid : mine ? env.to : env.from;
    const mid = Logic.cleanId(p.mid);
    const fileInfo = p.kind === "file" ? cleanFileInfo(p) : null;
    if (!mid || (p.kind === "file" && !fileInfo)) continue;
    const l = listFor(id);
    if (l.mids.has(mid)) continue;
    ensureChat(id);
    const m = Object.assign({ mid, from: env.from, mine, text: String(p.text || "").slice(0, 8000), ts: env.ts }, cleanExtras(p));
    if (mine) m.status = "sent";
    if (p.kind === "file") {
      const big = BigFile.cleanBig(p.big);
      m.file = { fid: fileInfo.fid, name: fileInfo.name, type: fileInfo.type, size: fileInfo.size, n: fileInfo.n, voice: fileInfo.voice, missing: !big };
      if (big) m.file.big = big;
    }
    l.added.push(m);
    l.mids.add(m.mid);
    const c = chats[id];
    if (env.ts >= (c.last || 0)) { c.last = env.ts; c.preview = (mine ? "You: " : "") + previewText(m); }
    if (quiet && !mine && active !== id) c.unread = (c.unread || 0) + 1;
    touched.add(id);
    added++;
  }
  flush();
  saveChats();
  renderChats();
  updateTitle();
  if (active && touched.has(active)) openChat(active, { keepScroll: true });
  return added;
}

// Pulls your whole message history from the home server, oldest first. Used by
// the manual "Download" button and by the automatic first-time device sync.
async function fetchAllHistory(onProgress) {
  const all = [];
  let before;
  for (;;) {
    if (onProgress) onProgress(all.length);
    const r = await conn.op("history", { before });
    if (!r || r.error) { if (r && r.error) throw new Error(r.error); break; }
    all.push(...(r.messages || []));
    if (r.done || !r.messages || !r.messages.length) break;
    before = r.messages[r.messages.length - 1].ts;
  }
  all.sort((a, b) => a.ts - b.ts);
  return all;
}

async function downloadHistory() {
  if (!conn || !conn.ready) return toast("You're offline. Try again when you're connected.");
  if (!Relays.onPrimary()) return toast("History is kept on the home server, which isn't on right now.");
  const btn = $("history-btn");
  btn.disabled = true;
  try {
    const all = await fetchAllHistory((n) => { btn.textContent = `Downloading… ${n}`; });
    const added = await importHistory(all, false);
    toast(added ? `Added ${added} messages from the server.` : "Everything was already here.");
  } catch (e) {
    toast(e.message || "Couldn't download your history.");
  } finally {
    btn.disabled = false;
    btn.textContent = "Download";
  }
}

// Keeps this device in step with your others: each time it connects to the
// home server it fetches what happened since it last looked.
let syncingDevice = false;
async function syncDevice() {
  if (syncingDevice || !conn || !conn.ready || !Relays.onPrimary()) return;
  syncingDevice = true;
  try {
    let after = store.get("syncedTo", 0);
    if (!after) {
      // First time on this device (e.g. you just switched devices or restored):
      // pull the whole history so every chat shows up right away, then switch
      // to light incremental sync.
      try { const all = await fetchAllHistory(); if (all.length) await importHistory(all, true); } catch {}
      store.set("syncedTo", Date.now());
      return;
    }
    for (let i = 0; i < 20; i++) {
      const r = await conn.op("history", { after });
      if (!r || r.error || !r.messages) break;
      if (r.messages.length) {
        await importHistory(r.messages, true);
        after = r.messages[r.messages.length - 1].ts;
        store.set("syncedTo", after);
      }
      if (r.done) break;
    }
  } finally {
    syncingDevice = false;
  }
}

// Something you just sent from another device.
async function handleMirror(env) {
  if (!env || env.from !== me.username) return;
  store.set("syncedTo", Math.max(store.get("syncedTo", 0), env.ts));
  await importHistory([env], false);
}

// ---------- changing your username ----------

async function changeUsername() {
  if (!conn || !conn.ready || !Relays.onPrimary()) return toast("Changing your username needs the home server, which isn't reachable right now.");
  const name = (prompt("New username (3-20 characters: a-z, 0-9 and _). You can change it once a month, and your old name keeps working as a link to you.", "") || "").trim().toLowerCase().replace(/^@/, "");
  if (!name) return;
  const r = await conn.op("rename", { name });
  if (r.error) return toast(r.error);
  const old = me.username;
  me.username = r.username;
  saveIdentity();
  // A new backup only helps if one can still be made here; the old file keeps
  // working either way (the relay knows your old name).
  const canBackup = (await Vault.backupState(me)) !== "none";
  if (canBackup) store.set("backedUp", false);
  // Tell everyone you talk to, so their chats move to the new name.
  const people = new Set();
  for (const id of Object.keys(chats)) recipients(id).forEach((n) => people.add(n));
  people.forEach((to) => sendControl(to, { kind: "renamed", old, name: r.username }));
  for (const id of Object.keys(chats)) {
    if (isGroup(id) && chats[id].members) chats[id].members = chats[id].members.map((n) => (n === old ? r.username : n));
    if (isGroup(id) && chats[id].admins) chats[id].admins = chats[id].admins.map((n) => (n === old ? r.username : n));
  }
  saveChats();
  $("me-name").textContent = profileOf(old).display || "@" + r.username;
  $("backup-banner").hidden = !canBackup;
  toast(canBackup ? `You're @${r.username} now. Download a new backup file.` : `You're @${r.username} now. Your backup file still works.`);
  closeDialog($("settings-dialog"));
  connect();
}

// Someone you talk to changed their username: move their chat over, once the
// server confirms the old name now points at the new one.
async function handleRenamed(from, p) {
  const old = String(p.old || "").toLowerCase();
  if (!USERNAME.test(old) || old === from) return;
  try {
    const r = await api(`/api/user/${old}`);
    if (r.username !== from) return;
  } catch { return; }
  if (chats[old] && !chats[from]) {
    chats[from] = chats[old];
    delete chats[old];
    saveChat(from, loadChat(old).map((m) => (m.from === old ? Object.assign(m, { from }) : m)));
    store.remove("chat." + old);
    if (active === old) active = from;
    // Folders, messages waiting to send and the reading place followed the
    // chat's old name, so they lost it (a held message then never went).
    Folders.rename(old, from);
    Everyday.renameChat(old, from);
    const pos = store.get("readPos", {}) || {};
    if (pos[old]) { pos[from] = pos[old]; delete pos[old]; store.set("readPos", pos); }
  }
  if (peers[old]) { peers[from] = peers[old]; delete peers[old]; savePeers(); }
  for (const id of Object.keys(chats)) {
    const c = chats[id];
    if (!isGroup(id)) continue;
    if (c.members) c.members = c.members.map((n) => (n === old ? from : n));
    if (c.admins) c.admins = c.admins.map((n) => (n === old ? from : n));
  }
  saveChats();
  renderChats();
  if (chats[from]) systemMessage(from, `@${old} is now @${from}`);
  if (active === from) openChat(from);
}

// ---------- call history ----------

function logCall(entry) {
  const list = store.get("callLog", []);
  list.push(entry);
  store.set("callLog", list.slice(-300));
}

function showCalls() {
  const results = $("results");
  $("contacts").hidden = true;
  results.hidden = false;
  clear(results);
  const back = document.createElement("li");
  back.className = "none";
  const b = document.createElement("button");
  b.className = "link";
  b.textContent = "Back to chats";
  b.onclick = (e) => { e.stopPropagation(); closeSearch(); };
  back.appendChild(b);
  results.appendChild(back);
  const list = store.get("callLog", []).slice().reverse();
  if (!list.length) {
    const li = document.createElement("li");
    li.className = "none";
    li.textContent = "No calls yet.";
    results.appendChild(li);
  }
  for (const c of list) {
    const id = c.group || c.peer;
    if (!id) continue;
    const icon = c.missed ? "↙️ Missed" : c.dir === "in" ? "↙️" : "↗️";
    const what = `${icon} ${c.video ? "Video" : "Voice"}${c.group ? " group" : ""} call · ${new Date(c.ts).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}${c.dur ? ` · ${Math.floor(c.dur / 60)}:${String(c.dur % 60).padStart(2, "0")}` : c.result && !c.missed ? " · " + c.result : ""}`;
    const li = chatRow(id, what);
    li.dataset.id = id;
    if (c.missed) li.classList.add("missed");
    const again = document.createElement("button");
    again.className = "icon";
    again.title = "Call back";
    again.textContent = c.video ? "🎥" : "📞";
    again.onclick = (e) => {
      e.stopPropagation();
      if (c.group) GroupCall.start(c.group, !!c.video); else startCall(c.peer, !!c.video);
    };
    li.appendChild(again);
    results.appendChild(li);
  }
}

function openSettings() {
  const relaysField = $("set-relays");
  if (relaysField) relaysField.value = (store.get("relays.extra", []) || []).join("\n");
  $("set-theme").value = settings.theme;
  $("set-size").value = settings.size;
  $("set-enter").checked = settings.enterSends;
  $("set-receipts").checked = settings.readReceipts;
  $("set-typing").checked = settings.typing;
  $("set-density").checked = settings.density === "compact";
  $("notify-btn").textContent = Push.status();
  $("tone-btn").textContent = toneLabel(settings.tone || "pop");
  fillLookControls();
  fillPrivacyControls();
  Polish.fillSettings();
  Tools.fillSettings();
  Everyday.fillSettings();
  fillFreeAppsSettings();
  openDialog($("settings-dialog"));
  updateLookPreview();
}

function saveSettings() {
  settings.theme = $("set-theme").value;
  settings.size = $("set-size").value;
  settings.enterSends = $("set-enter").checked;
  settings.readReceipts = $("set-receipts").checked;
  settings.typing = $("set-typing").checked;
  settings.density = $("set-density").checked ? "compact" : "cozy";
  store.set("settings", settings);
  applySettings();
}
["set-theme", "set-size", "set-enter", "set-receipts", "set-typing", "set-density"].forEach((id) => ($(id).onchange = saveSettings));
$("settings-close").onclick = () => closeDialog($("settings-dialog"));

function exportChats() {
  const out = { freemessengerChats: 1, username: me.username, exported: new Date().toISOString(), chats: {} };
  for (const id of Object.keys(chats)) {
    out.chats[id] = {
      title: chatTitle(id),
      members: chats[id].members,
      messages: loadChat(id).filter((m) => !m.deleted).map((m) => ({
        from: m.system ? "system" : m.mine ? me.username : m.from || id,
        time: new Date(m.ts).toISOString(),
        text: m.text,
        file: m.file ? m.file.name : undefined,
      })),
    };
  }
  download(new Blob([JSON.stringify(out, null, 2)], { type: "application/json" }), `freemessenger-${me.username}-chats.json`);
}

function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- account ----------

// The backup file holds your private keys, so it's only written after you
// say yes. Keys that are locked into this browser (keyvault.js) can't be
// written out at all; a wrapped copy is kept only until the first backup.
async function downloadBackup() {
  let state = "none";
  try { state = await Vault.backupState(me); } catch {}
  if (state === "none") {
    alert("Your private keys are locked inside this browser: no page or script, this one included, can copy them out. So a new backup file can't be made here.\n\nThe backup file you saved before still works, even after a username change. If you've lost it, the admin can give you a login code.");
    store.set("backedUp", true);
    $("backup-banner").hidden = true;
    return;
  }
  if (!confirm("Download your backup file?\n\nIt contains your private keys. Anyone who gets it can read your messages and sign in as you, so keep it somewhere only you can reach, not in email or a chat." +
    (state === "copy" ? "\n\nOnce you confirm it saved, this browser deletes its exportable copy and your keys can't be exported again." : ""))) return;
  let data = null;
  try { data = await Vault.exportable(me); } catch {}
  if (!data) return toast("Couldn't read the keys for a backup in this browser.");
  download(new Blob([JSON.stringify(Object.assign({ freemessenger: 1 }, data), null, 2)], { type: "application/json" }),
    `freemessenger-${me.username}-backup.json`);
  data = null;
  store.set("backedUp", true);
  $("backup-banner").hidden = true;
  if (state === "copy" && confirm("Did the backup file save?\n\nOK: delete this browser's exportable copy of your keys (recommended).\nCancel: keep it so you can download the file again.")) {
    await Vault.dropBackupCopy();
    toast("Backup saved. Your keys are now locked into this browser.");
  }
}

async function importBackup(file) {
  try {
    const data = JSON.parse(await readFileText(file));
    if (!data.freemessenger || !USERNAME.test(data.username) || !data.sigPriv || !data.ecdhPriv) throw new Error();
    const profile = await api(`/api/user/${data.username}`);
    if (profile.sigPub.x !== data.sigPub.x || profile.sigPub.y !== data.sigPub.y) throw new Error();
    const { freemessenger, vault, ...identity } = data;
    identity.username = profile.username || identity.username;
    // You already have the file, so no exportable copy is kept.
    me = (await Vault.protect(identity, { backupCopy: false })) || identity;
    saveIdentity();
    store.set("backedUp", true);
    start();
  } catch {
    $("signup-error").textContent = "That doesn't look like a valid FreeMessenger backup.";
  }
}

// ---------- wiring ----------

function start() {
  $("welcome").hidden = true;
  $("app").hidden = false;
  const mine = Object.assign({}, store.get("myProfile", {}), profileOf(me.username));
  $("me-name").textContent = mine.display || "@" + me.username;
  applyFlags();
  refreshProfile(me.username, true);
  Admin.init({ conn: () => conn, me: () => me, toast, adminRequest: (ev) => showAdminRequest(ev) });
  Stories.init({
    me: () => me.username,
    contacts: () => Object.keys(chats).filter((id) => USERNAME.test(id) && id !== me.username && !chats[id].blocked),
    send: (to, payload) => sendControl(to, payload),
    reply: (to, text) => { ensureChat(to); sendText(to, text); },
    name: shortName,
    avatar: (el, u) => fillAvatar(el, u),
    toast,
    shrink: (f) => Look.squareDataUrl(f, 720, 150000).catch(() => { throw new Error("That photo is too big. Try another."); }),
  });
  Stories.render();
  GroupCall.init({
    me: () => me.username,
    send: (to, payload) => sendPayload(to, payload, true),
    members: (gid) => recipients("g:" + gid),
    title: (gid) => chatTitle("g:" + gid),
    name: shortName,
    ice: getIceServers,
    media: getMedia,
    toast,
    log: logCall,
    ring: (on) => (on ? startRinging(true) : stopRinging()),
  });
  Browser.init({ conn: () => conn, toast });
  if (!store.get("privacyNotice4", false)) openDialog($("privacy-dialog"));
  lockNow();
  $("backup-banner").hidden = store.get("backedUp", false);
  renderChats();
  updateTitle();
  sweepExpired();
  composerChanged();
  connect();
  Push.init({ username: me.username, onOpenChat: (id) => chats[id] && openChat(id) });
  const hash = location.hash.slice(1).toLowerCase();
  const params = new URLSearchParams(location.search);
  const action = params.get("action");
  const shared = takeShare(params);
  const to = params.get("to");
  if (action || shared != null || to != null) history.replaceState(null, "", location.pathname + location.hash);
  if (action) runAction(action);
  if (shared) whenUnlocked(() => shareToChat(shared.text, shared.card, to));
  else if (to) whenUnlocked(() => openChatToken(to));
  publishBridge();
  Quality.maybeTour();
  if (openMessageLink(location.hash)) return;
  if (handleJoinLink(hash)) return;
  if (USERNAME.test(hash) && hash !== me.username) openContact(hash);
}

// ---------- links to one message (message menu → Copy link) ----------
//
// SITE_URL#msg=<chat>/<message id>. Nothing new is sent anywhere: the link
// only names the chat and message, and opens it on devices that have it.
const appBase = () => (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? location.origin + location.pathname : SITE_URL);
const messageLink = (id, mid) => Quality.messageLink(appBase(), id, mid);
function openMessageLink(hash) {
  const l = Quality.parseMessageLink(hash);
  if (!l) return false;
  history.replaceState(null, "", location.pathname + location.search);
  whenUnlocked(() => {
    if (!chats[l.chat] || (chats[l.chat].locked && !showLocked)) return toast("That message isn't on this device.");
    if (!findMessage(l.chat, l.mid)) { openChat(l.chat); return toast("That message isn't saved on this device anymore."); }
    if (active === l.chat) jumpTo(l.mid); else openChat(l.chat, { highlight: l.mid });
  });
  return true;
}
// A message link inside a message opens here instead of in a new tab.
function isOwnMessageLink(url) {
  return (url.indexOf(SITE_URL) === 0 || url.indexOf(location.origin + location.pathname) === 0) && !!Quality.parseMessageLink(url.slice(url.indexOf("#")));
}

// ---------- the Free apps: cards, presence bridge, Apps drawer ----------
//
// INTEGRATION.md has the whole protocol. Cards are checked again wherever
// they're used (fccard.js); the page a card opens is always the registered
// app's folder + its checked route, never an address from the message.

function fcCardEl(card, chatId, m) {
  const box = document.createElement("div");
  box.className = "fc-card";
  const c = Fc.messageCard(card);
  if (!c) return box;
  const app = Fc.appInfo(c.app);
  box.style.setProperty("--fc", app.color);
  const icon = document.createElement("span");
  icon.className = "fc-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = c.kind === "event" ? "📅" : app.emoji;
  const info = document.createElement("span");
  info.className = "fc-info";
  const appName = document.createElement("small");
  appName.className = "fc-app";
  appName.textContent = app.name;
  const title = document.createElement("strong");
  title.dir = "auto";
  title.textContent = c.title;
  info.append(appName, title);
  // An event's subtitle is its own "when · where", which the lines below show
  // in full (with its time zone): don't say it twice.
  const ev = c.kind === "event" ? Fc.eventLine(c) : null;
  if (c.subtitle && !(ev && ev.when)) {
    const s = document.createElement("span");
    s.dir = "auto";
    s.textContent = c.subtitle;
    info.appendChild(s);
  }
  if (ev) {
    if (ev.when) { const w = document.createElement("span"); w.className = "fc-when"; w.textContent = "🕒 " + ev.when; info.appendChild(w); }
    if (ev.where) { const w = document.createElement("span"); w.className = "fc-when"; w.dir = "auto"; w.textContent = "📍 " + ev.where; info.appendChild(w); }
  }
  if (c.app === "games" && c.data && typeof c.data.score === "number" && c.data.score > 0) {
    const s = document.createElement("span");
    s.className = "fc-when";
    s.textContent = "🏆 Beat " + Math.round(c.data.score).toLocaleString();
    info.appendChild(s);
  }
  const open = document.createElement("a");
  open.className = "fc-open";
  open.href = Fc.cardUrl(c);
  open.target = "_blank";
  open.rel = "noopener noreferrer";
  // An event from FreeNotes: its route shows the event there, and FreeNotes
  // asks before saving it.
  open.textContent = c.kind === "event" && c.app === "notes" ? "📅 Add to my calendar" : "Open in " + app.name;
  open.onclick = (e) => e.stopPropagation();
  box.append(icon, info, open);
  // A live watch together / listen along card someone sent here (not
  // forwarded: the forwarder isn't the host): Join, after asking.
  const live = FcSync.liveCard(c);
  if (live && m && !m.mine && !m.fwd && typeof m.from === "string" && m.from && m.from !== (me && me.username) && chatId && chats[chatId] && !chats[chatId].left && !chats[chatId].blocked) {
    const join = document.createElement("button");
    join.type = "button";
    join.className = "fc-join";
    join.textContent = FcSync.syncIcon(live.app) + FcSync.joinLabel(live.app);
    join.onclick = (e) => { e.stopPropagation(); askJoinSync(chatId, c, m.from); };
    box.appendChild(join);
  }
  return box;
}

// The card waiting in the composer of a chat (chats[id].draftCard), shown as
// a chip with a remove button. Nothing is sent until you tap Send.
const composerCard = (id) => (id && chats[id] ? Fc.messageCard(chats[id].draftCard) : null);
function setComposerCard(id, card) {
  if (!chats[id]) return;
  const c = card ? Fc.messageCard(card) : null;
  chats[id].draftCard = c || undefined;
  saveChats();
  if (id === active) showComposerCard();
}
function showComposerCard() {
  const chip = $("fc-chip");
  const c = composerCard(active);
  chip.hidden = !c;
  clear(chip);
  if (c) {
    const app = Fc.appInfo(c.app);
    chip.style.setProperty("--fc", app.color);
    const icon = document.createElement("span");
    icon.className = "fc-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = c.kind === "event" ? "📅" : app.emoji;
    const t = document.createElement("div");
    const what = document.createElement("strong");
    what.textContent = app.name;
    const title = document.createElement("span");
    title.dir = "auto";
    title.textContent = c.title + (c.subtitle ? " · " + c.subtitle : "");
    t.append(what, title);
    const x = document.createElement("button");
    x.type = "button";
    x.className = "icon small-icon";
    x.setAttribute("aria-label", "Remove " + c.title);
    x.title = "Don't send this";
    x.textContent = "✕";
    x.onclick = (e) => { e.stopPropagation(); setComposerCard(active, null); };
    chip.append(icon, t, x);
  }
  composerChanged();
}
// Send: whatever you typed goes first, then the card (its text is made from
// the card, so the two can't disagree; older apps show that text).
function sendComposerCard(text) {
  const id = active;
  const card = composerCard(id);
  if (!card) return false;
  chats[id].draftCard = undefined;
  $("send-text").value = "";
  chats[id].draft = chats[id].draftReply = undefined;
  const opts = pendingSend;
  pendingSend = null;
  if (text) sendText(id, Quality.clip(text, 8000), opts);
  sendText(id, Fc.cardToText(card), Object.assign({ fc: card }, opts && opts.silent ? { silent: true } : {}));
  // A live watch together / listen along card: you sent it, so this chat is
  // where the session is relayed (fcsync.js). Not for notes to yourself or
  // broadcast lists.
  if (FcSync.liveCard(card) && id !== me.username && !isBroadcast(id)) fcSync.bindHost(card, id);
  showComposerCard();
  return true;
}

// Chat tokens: random per-device names for chats, used by the bridge and by
// ?to= links. Kept in fm.fcTokens, so signing out forgets them.
const fcTokens = Fc.chatTokens(() => store.get("fcTokens", {}), (t) => store.set("fcTokens", t));
function chatForToken(token) {
  const id = fcTokens.chatFor(token);
  const c = id && chats && chats[id];
  return c && !c.left && !c.blocked && !(c.locked && !showLocked) ? id : null;
}

// The presence bridge: signed in or not, the unread total, and (only if you
// turn it on) names and small pictures of up to 8 recent chats. Never
// usernames, message text, keys or contacts.
let fcBridgeChannel = null;
try { if (typeof BroadcastChannel === "function") fcBridgeChannel = new BroadcastChannel(Fc.BRIDGE_CHANNEL); } catch { fcBridgeChannel = null; }
const fcBridge = Fc.bridgePublisher({ storage: window.localStorage, channel: fcBridgeChannel });
const bridgeOpts = () => ({ share: settings.fcBridge !== false, chats: settings.fcBridge !== false && settings.fcChats === true });
const unreadTotal = () => Object.keys(chats || {}).reduce((s, id) => s + (chats[id].muted ? 0 : chats[id].unread || 0), 0);
function bridgeChats() {
  const out = [];
  for (const { id } of chatChoices()) {
    if (out.length >= 8) break;
    const c = chats[id];
    if (!c || c.left || c.blocked || c.locked || c.archived || id === me.username || isBroadcast(id)) continue;
    // A name people chose (nickname, display name or group name); a chat
    // that only has a username is left out.
    const name = isGroup(id) ? Logic.cleanName(c.name, 40) : c.nickname || Logic.cleanName(profileOf(id).display, 40);
    if (!name) continue;
    out.push({ token: fcTokens.tokenFor(id), name, avatar: Fc.bridgeAvatar(isGroup(id) ? c.photo : profileOf(id).avatar) });
  }
  return out;
}
function publishBridge() {
  clearTimeout(bridgeTimer);
  if (!me) return;
  fcTokens.prune((id) => !!chats[id]);
  const opts = bridgeOpts();
  fcBridge.publish({ signedIn: true, unread: unreadTotal(), chats: opts.chats ? bridgeChats() : undefined }, opts);
}
var bridgeTimer = null; // var: renderChats may run before this line does
function bridgeSoon() {
  clearTimeout(bridgeTimer);
  bridgeTimer = setTimeout(publishBridge, 1000);
}
// Keeps `at` fresh while the app is open (FreeCore treats old data as absent).
setInterval(() => { if (me) publishBridge(); }, 60e3);
function fillFreeAppsSettings() {
  $("set-fc-bridge").checked = settings.fcBridge !== false;
  $("set-fc-chats").checked = settings.fcChats === true;
  $("set-fc-chats").disabled = settings.fcBridge === false;
}
$("set-fc-bridge").onchange = $("set-fc-chats").onchange = () => {
  settings.fcBridge = $("set-fc-bridge").checked;
  settings.fcChats = $("set-fc-chats").checked;
  store.set("settings", settings);
  fillFreeAppsSettings();
  publishBridge();
};

// The Apps drawer: open a Free app in pick mode; the card it hands back lands
// in this chat's composer. Only from this site, only the window we opened
// (or the fc-pick channel), only the id we made, once, within 10 minutes.
const fcPicks = Fc.pickReceiver({ origin: location.origin });
let fcPickPoll = 0;
function stopPickWatch() { clearInterval(fcPickPoll); fcPickPoll = 0; }
function onPickResult(r) {
  if (!r) return;
  stopPickWatch();
  if (r.cancel) return;
  if (!chats[r.chat] || !me) return;
  try { window.focus(); } catch {}
  whenUnlocked(() => putInComposer(r.chat, Fc.cardToText(r.card), r.card));
}
try {
  if (typeof BroadcastChannel === "function") new BroadcastChannel(Fc.PICK_CHANNEL).onmessage = (e) => onPickResult(fcPicks.handle(e && e.data));
} catch {}
window.addEventListener("message", (e) => { if (fcPicks.pending()) onPickResult(fcPicks.handle(e.data, { origin: e.origin, source: e.source })); });
function startPick(appId) {
  const chat = active;
  if (!chat) return;
  const p = fcPicks.start(appId, chat);
  if (!p) return;
  let w = null;
  try { w = window.open(p.url, "_blank"); } catch { w = null; }
  if (!w) { fcPicks.end(); return toast("The app couldn't open. Allow new windows for this site, then try again."); }
  fcPicks.setWindow(w);
  stopPickWatch();
  let closedAt = 0;
  fcPickPoll = setInterval(() => {
    const cur = fcPicks.pending();
    if (fcPicks.expired() || !cur || cur.id !== p.id) return stopPickWatch();
    let closed = false;
    try { closed = w.closed; } catch {}
    // Closed without an answer: a late channel message still counts for a moment.
    if (closed && !closedAt) closedAt = Date.now();
    if (closedAt && Date.now() - closedAt > 1500) { fcPicks.end(); stopPickWatch(); }
  }, 500);
}
function openAppsDrawer() {
  if (!active) return;
  const d = document.createElement("dialog");
  d.className = "fc-apps-dialog";
  d.setAttribute("aria-label", "From a Free app");
  const h = document.createElement("h2");
  h.textContent = "From a Free app";
  const p = document.createElement("p");
  p.className = "fine";
  p.textContent = "Pick something in the app. It comes back here for you to check before you send it.";
  const grid = document.createElement("div");
  grid.className = "fc-apps";
  const close = () => { try { closeDialog(d); } catch {} if (d.parentNode) d.parentNode.removeChild(d); };
  for (const a of Fc.PICK_APPS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "fc-app-btn";
    b.style.setProperty("--fc", a.color);
    const i = document.createElement("span");
    i.className = "fc-icon";
    i.setAttribute("aria-hidden", "true");
    i.textContent = a.emoji;
    const n = document.createElement("span");
    n.textContent = a.name;
    b.append(i, n);
    b.onclick = (e) => { e.stopPropagation(); close(); startPick(a.id); };
    grid.appendChild(b);
  }
  const row = document.createElement("div");
  row.className = "row";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "ghost";
  cancel.textContent = "Cancel";
  cancel.onclick = (e) => { e.stopPropagation(); close(); };
  row.appendChild(cancel);
  d.append(h, p, grid, row);
  d.addEventListener("click", (e) => e.stopPropagation());
  d.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
  document.body.appendChild(d);
  openDialog(d);
}
$("attach-fc-btn").onclick = () => { $("attach-menu").hidden = true; openAppsDrawer(); };

// Watch together (FreeVideo) / listen along (FreeMusic), live over a chat.
// fcsync.js has the rules: a session is relayed only after you sent its card
// in a chat or joined it from one (and confirmed), only while that chat is
// open here, as ephemeral messages (the VR Loft's path: never stored, never
// in history, backups, notifications or the chat list).
let fcSyncChannel = null;
try { if (typeof BroadcastChannel === "function") fcSyncChannel = new BroadcastChannel(FcSync.SYNC_CHANNEL); } catch { fcSyncChannel = null; }
let fcSyncStore = null;
try { fcSyncStore = window.sessionStorage; } catch { fcSyncStore = null; }
var fcSync = FcSync.syncRelay({ // var: openChat may run before this line does
  channel: fcSyncChannel,
  storage: fcSyncStore,
  // To the chat: one person, or everyone in a group (as the Loft does).
  send: (chat, payload) => sendEphemeral(chat, payload),
  openChat: () => (me && active && chats[active] ? active : null),
  chatOk: (chat) => !!(me && chats[chat] && !chats[chat].left && !chats[chat].blocked),
  // This tab's sessionStorage keeps bindings across a reload, written with
  // the opaque chat tokens and a member's place in the group: no usernames.
  pack: {
    chat: (id) => fcTokens.tokenFor(id),
    unchat: (t) => chatForToken(t),
    member: (chat, n) => (n === chat ? "=" : isGroup(chat) && chats[chat] && (chats[chat].members || []).indexOf(n) !== -1 ? String(chats[chat].members.indexOf(n)) : null),
    unmember: (chat, x) => (x === "=" ? chat : isGroup(chat) && chats[chat] && /^\d{1,3}$/.test(x) ? (chats[chat].members || [])[Number(x)] || null : null),
  },
  onChange: () => renderSyncBar(),
});
setInterval(() => fcSync.tick(), 1000);
function syncChatChanged() { if (fcSync) fcSync.chatChanged(); }
function syncFromChat(id, from, p) { if (fcSync) fcSync.fromChat(id, from, p); }
// "Watching together · End" while a session is bound to the open chat.
function renderSyncBar() {
  const bar = $("fc-sync-bar");
  if (!bar) return;
  const list = fcSync && active ? fcSync.forChat(active) : [];
  clear(bar);
  bar.hidden = !list.length;
  for (const s of list) {
    const row = document.createElement("div");
    row.className = "fc-sync-row";
    const t = document.createElement("span");
    t.className = "grow";
    t.textContent = FcSync.syncIcon(s.app) + FcSync.barLabel(s.app, s.role, s.game);
    const end = document.createElement("button");
    end.type = "button";
    end.className = "link";
    end.textContent = "End";
    end.setAttribute("aria-label", "End " + FcSync.barLabel(s.app, s.role, s.game).toLowerCase());
    end.onclick = (e) => { e.stopPropagation(); fcSync.end(s.sid, { tellChat: true }); };
    row.append(t, end);
    bar.appendChild(row);
  }
}
// Join asks first; nothing is bound until you tap Join here, and nothing is
// joined until you tap Join in the app too.
function askJoinSync(chatId, card, hostMember) {
  const live = FcSync.liveCard(card);
  const url = live && Fc.cardUrl(live.card);
  if (!live || !url || !chats[chatId]) return;
  const go = () => { try { window.open(url, "_blank", "noopener,noreferrer"); } catch {} };
  const b = fcSync.bound(live.sid);
  if (b && b.chat === chatId && b.role === "guest") return go();
  const music = live.app === "music";
  const appName = (Fc.appInfo(live.app) || { name: "the app" }).name;
  const d = document.createElement("dialog");
  d.className = "fc-apps-dialog";
  d.setAttribute("aria-label", FcSync.joinLabel(live.app));
  const h = document.createElement("h2");
  h.textContent = FcSync.joinLabel(live.app);
  const p = document.createElement("p");
  p.dir = "auto";
  p.textContent = live.app === FcSync.LOC_APP ? FcSync.locJoinText(chatTitle(chatId), live.until)
    : live.app === FcSync.GAME_APP ? FcSync.gameJoinText(live.card.data.game, chatTitle(chatId))
    : (music ? "Listen along with " : "Watch together with ") + chatTitle(chatId) + "? While this chat is open, FreeMessenger passes play, pause, seeking and speed between your " + appName + " and theirs. Nothing else is shared.";
  const row = document.createElement("div");
  row.className = "row";
  const close = () => { try { closeDialog(d); } catch {} if (d.parentNode) d.parentNode.removeChild(d); };
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "ghost";
  cancel.textContent = "Cancel";
  cancel.onclick = (e) => { e.stopPropagation(); close(); };
  const join = document.createElement("button");
  join.type = "button";
  join.className = "fc-join-confirm";
  join.textContent = "Join";
  join.onclick = (e) => {
    e.stopPropagation();
    close();
    if (!chats[chatId] || chats[chatId].left || chats[chatId].blocked) return;
    if (fcSync.bindGuest(live.card, chatId, hostMember)) go();
  };
  row.append(cancel, join);
  d.append(h, p, row);
  d.addEventListener("click", (e) => e.stopPropagation());
  d.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
  document.body.appendChild(d);
  openDialog(d);
}

// ---------- links from other apps and the home screen ----------
//
// ?action=new|saved|group|calls  home-screen / Dock shortcuts (manifest.webmanifest)
// ?share=<text>                  "Send to FreeMessenger" from the other Free apps
//   &card=<base64url JSON>       ... with a Free app card (fccard.js); a valid
//                                card wins over the text, which is made from it
//   &to=<chat token>             ... with that chat suggested in "Send to…"
// ?to=<chat token>               open that chat (links from the Free apps' hub)
// ?title=&text=&url=             the phone's share sheet (manifest share_target)
// Signed out, a share waits in this tab until you sign in. Installed apps
// that are already open get these through launchQueue instead of a reload.

const LAUNCH_HREF = location.href;
const SHARE_KEY = "fm.pendingShare";
const SHARE_CARD_KEY = "fm.pendingShareCard";
const sharedCardFrom = (params) => (params.get("card") != null ? Fc.decodeCardParam(params.get("card")) : null);

function sharedTextFrom(params) {
  if (params.get("share") != null) return params.get("share");
  const title = (params.get("title") || "").trim(), text = (params.get("text") || "").trim(), url = (params.get("url") || "").trim();
  const parts = [];
  if (title && text.indexOf(title) === -1 && url.indexOf(title) === -1) parts.push(title);
  if (text) parts.push(text);
  if (url && text.indexOf(url) === -1) parts.push(url);
  return parts.length ? parts.join("\n") : null;
}

// What this launch shares (or what's still waiting from before sign-in):
// { text, card } or null. With a valid card the text is the card's own.
function takeShare(params) {
  let text = sharedTextFrom(params);
  let card = sharedCardFrom(params);
  try {
    if (text == null && !card) {
      text = sessionStorage.getItem(SHARE_KEY);
      card = Fc.validateCard(sessionStorage.getItem(SHARE_CARD_KEY) || "");
    }
    sessionStorage.removeItem(SHARE_KEY);
    sessionStorage.removeItem(SHARE_CARD_KEY);
  } catch {}
  if (card) return { text: Fc.cardToText(card), card };
  return text ? { text: String(text).slice(0, 8000), card: null } : null;
}

function rememberShare(params) {
  const text = sharedTextFrom(params);
  const card = sharedCardFrom(params);
  if (!text && !card) return false;
  try {
    if (text) sessionStorage.setItem(SHARE_KEY, text.slice(0, 8000));
    if (card) sessionStorage.setItem(SHARE_CARD_KEY, JSON.stringify(card));
  } catch {}
  return true;
}

// ?to=<token> on its own: open that chat (an unknown or old token does nothing).
function openChatToken(to) {
  const id = chatForToken(to);
  if (id) openChat(id);
}

function runAction(action) {
  if (action === "saved") { ensureChat(me.username); openChat(me.username); }
  else if (action === "group") openGroupDialog(null);
  else if (action === "calls") showCalls();
  else if (action === "new") newChat();
}

function newChat() {
  if (document.body.classList.contains("in-convo")) closeChat();
  $("search").value = "";
  closeSearch();
  $("add-name").focus();
}

function whenUnlocked(fn) {
  if ($("lock").hidden) return fn();
  const t = setInterval(() => { if ($("lock").hidden) { clearInterval(t); fn(); } }, 400);
}

// "Send to…": pick a chat (recent first, searchable) and the text lands in
// its message box, ready to check and send. Never sends by itself.
// card: a checked Free app card (it lands as a chip, the text isn't used);
// to: a chat token from the Free apps, that chat is offered first.
function shareToChat(text, card, to) {
  const short = card ? Fc.cardLabel(card) : text.length > 140 ? text.slice(0, 137) + "…" : text;
  const suggested = to ? chatForToken(to) : null;
  openPicker({
    title: "Send to…",
    intro: "“" + short + "”",
    placeholder: "Search chats, or type a username",
    cancelLabel: "Not now",
    emptyText: "No chats yet. Type a friend's username above.",
    items: (q) => {
      const ids = sendTargets();
      if (ids.indexOf(me.username) === -1) ids.push(me.username);
      if (suggested && !q.trim()) { const i = ids.indexOf(suggested); if (i !== -1) ids.splice(i, 1); ids.unshift(suggested); }
      const name = q.trim().toLowerCase().replace(/^@/, "");
      // Typing someone's exact username puts them first (and selected).
      const list = ids.map((id) => ({ label: chatTitle(id), hint: id === suggested && !q.trim() ? "Suggested" : chats[id] ? chats[id].preview || "" : "", keywords: [id, "@" + id], first: id === name, avatar: (el) => fillAvatar(el, id), run: () => putInComposer(id, text, card) }));
      if (USERNAME.test(name) && name !== me.username && !chats[name] && ids.indexOf(name) === -1)
        list.push({ label: "New chat with @" + name, icon: "＋", always: true, run: () => openContact(name).then(() => { if (active === name) putInComposer(name, text, card); }) });
      return list;
    },
  });
}

// Who "Send to…" offers: chats with messages (newest first), then chats
// with none yet, then contacts (people whose key this browser already has)
// without a chat. Never left, blocked or locked chats.
function sendTargets() {
  const ok = (id) => !chats[id].left && !chats[id].blocked && !chats[id].locked;
  const recent = chatChoices().map((c) => c.id).filter(ok);
  const byTitle = (a, b) => chatTitle(a).localeCompare(chatTitle(b));
  const quiet = Object.keys(chats).filter((id) => ok(id) && recent.indexOf(id) === -1).sort(byTitle);
  const contacts = Object.keys(peers).filter((n) => USERNAME.test(n) && n !== me.username && !chats[n]).sort(byTitle);
  return recent.concat(quiet, contacts);
}

function putInComposer(id, text, card) {
  if (!chats[id]) ensureChat(id);
  openChat(id);
  const ta = $("send-text");
  if (ta.disabled) return toast("You can't send messages in this chat.");
  if (card && Fc.messageCard(card)) {
    setComposerCard(id, card);
    try { ta.focus(); } catch {}
    return toast("Ready to send: check it, add a message if you like, then tap Send.");
  }
  ta.value = ta.value.trim() ? ta.value.replace(/\s+$/, "") + "\n" + text : text;
  composerChanged();
  saveComposerDraft();
  try { ta.focus(); ta.selectionStart = ta.selectionEnd = ta.value.length; } catch {}
  toast("Ready to send: check the message, then tap Send.");
}

async function openContact(name) {
  $("add-error").textContent = "";
  if (!USERNAME.test(name)) return ($("add-error").textContent = "Usernames are 3-20 characters: a-z, 0-9 and _");
  if (name === me.username) return ($("add-error").textContent = "That's you!");
  try {
    await getKey(name);
    ensureChat(name);
    openChat(name);
    $("add-name").value = "";
  } catch (e) {
    $("add-error").textContent = e.status === 404 ? `Nobody is called @${name} yet.` : e.message;
  }
}

$("signup-form").onsubmit = async (e) => {
  e.preventDefault();
  const name = $("signup-name").value.trim().toLowerCase().replace(/^@/, "");
  $("signup-error").textContent = "";
  if (!USERNAME.test(name)) return ($("signup-error").textContent = "Usernames are 3-20 characters: a-z, 0-9 and _");
  const btn = e.submitter || $("signup-form").querySelector("button");
  btn.disabled = true;
  try {
    const identity = await E2E.createIdentity(name);
    await Relays.pick();
    await api("/api/register", { username: name, sigPub: identity.sigPub, ecdhPub: identity.ecdhPub, invite: $("signup-invite").value.trim() });
    me = (await Vault.protect(identity, { backupCopy: true })) || identity;
    saveIdentity();
    store.set("privacyNotice4", true);
    start();
  } catch (err) {
    $("signup-error").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
};

$("import-btn").onclick = () => $("import-file").click();
$("import-file").onchange = (e) => e.target.files[0] && importBackup(e.target.files[0]);

// Getting back in with a one-time code the admin made (lost device / no backup).
$("recover-btn").onclick = () => {
  const f = $("recover-form");
  f.hidden = !f.hidden;
  if (!f.hidden) $("recover-name").focus();
};
$("recover-form").onsubmit = async (e) => {
  e.preventDefault();
  const name = $("recover-name").value.trim().toLowerCase().replace(/^@/, "");
  const code = $("recover-code").value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  $("recover-error").textContent = "";
  if (!USERNAME.test(name)) return ($("recover-error").textContent = "Enter your username.");
  if (code.length < 6) return ($("recover-error").textContent = "Enter the login code the admin gave you.");
  const btn = $("recover-form").querySelector("button[type=submit]");
  btn.disabled = true;
  try {
    const identity = await E2E.createIdentity(name);
    await Relays.pick();
    await api("/api/recover", { username: name, code, sigPub: identity.sigPub, ecdhPub: identity.ecdhPub });
    me = (await Vault.protect(identity, { backupCopy: true })) || identity;
    saveIdentity();
    store.set("privacyNotice4", true);
    store.remove("syncedTo"); // pull the whole history fresh on this device
    start();
  } catch (err) {
    $("recover-error").textContent = err.message || "That login code didn't work. Check the name and code, or ask for a new one.";
  } finally {
    btn.disabled = false;
  }
};

$("add-form").onsubmit = (e) => {
  e.preventDefault();
  openContact($("add-name").value.trim().toLowerCase().replace(/^@/, ""));
};

$("send-form").onsubmit = (e) => {
  e.preventDefault();
  submitMessage();
};
$("send-text").onkeydown = (e) => {
  if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) {
    const send = settings.enterSends ? !e.shiftKey : e.ctrlKey || e.metaKey;
    if (send) {
      e.preventDefault();
      submitMessage();
    }
  } else if (e.key === "Escape" && draft.mode && !e.isComposing) {
    clearDraft();
    saveDraftSoon();
  } else if (e.key === "ArrowUp" && !$("send-text").value && active) {
    const last = loadChat(active).slice().reverse().find((m) => m.mine && !m.file && !m.fc && !m.deleted && !m.system);
    if (last) { e.preventDefault(); startEdit(active, last); }
  }
};
$("send-text").oninput = (e) => {
  composerChanged();
  saveDraftSoon();
  // Not while an input method (Chinese, Japanese, Korean…) is still composing a word.
  if ($("send-text").value.trim() && draft.mode !== "edit" && !(e && e.isComposing)) sendTyping();
};
// Closing the tab or switching apps keeps what you were typing.
window.addEventListener("pagehide", saveComposerDraft);
document.addEventListener("visibilitychange", () => { if (document.hidden) saveComposerDraft(); });
$("send-text").addEventListener("paste", (e) => {
  const cd = e.clipboardData;
  const list = cd && cd.files;
  if (!list || !list.length || !active) return;
  // Word, Excel, LibreOffice and some PDF readers also put a picture of the
  // copied text on the clipboard: paste the text, not the picture. (A copied
  // image comes with at most its address as text.)
  let text = "";
  try { text = cd.getData("text/plain") || ""; } catch {}
  const onlyImages = Array.prototype.every.call(list, (f) => /^image\//.test(f.type));
  if (onlyImages && text.trim() && !/^\s*\S+:\/\/\S+\s*$/.test(text)) return;
  e.preventDefault();
  // Show what's about to be sent first: a stray paste shouldn't send a screenshot.
  const id = active;
  Quality.confirmFiles(list, chatTitle(id)).then((picked) => { if (picked && active === id) sendFiles(picked); });
});
$("chat").addEventListener("dragover", (e) => { if (active) { e.preventDefault(); $("chat").classList.add("dropping"); } });
$("chat").addEventListener("dragleave", () => $("chat").classList.remove("dropping"));
$("chat").addEventListener("drop", (e) => {
  $("chat").classList.remove("dropping");
  if (!active || !e.dataTransfer || !e.dataTransfer.files.length) return;
  e.preventDefault();
  sendFiles(e.dataTransfer.files);
});

$("attach-btn").onclick = (e) => { e.stopPropagation(); $("attach-menu").hidden = !$("attach-menu").hidden; };
$("attach-file-btn").onclick = () => $("attach-file").click();
$("attach-poll-btn").onclick = () => openPollDialog();
$("attach-schedule-btn").onclick = () => openSchedule();
$("emoji-btn").onclick = (e) => { e.stopPropagation(); toggleEmoji(); };
$("pinned-bar").onclick = () => active && chats[active].pinned && jumpTo(chats[active].pinned);
$("starred-btn").onclick = showStarred;
$("attach-file").onchange = (e) => { sendFiles(e.target.files); e.target.value = ""; };
$("mic-btn").onclick = startVoice;
$("record-cancel").onclick = () => stopVoice(false);
$("record-send").onclick = () => stopVoice(true);
$("draft-cancel").onclick = () => { clearDraft(); saveDraftSoon(); };

$("search").oninput = () => { runSearch(); searchChips(); };
$("search").onkeydown = (e) => { if (e.key === "Escape") { $("search").value = ""; closeSearch(); searchChips(); } };
// Filter chips (Photos, Links, From me…) under the search box while searching.
function searchChips() {
  const v = $("search").value;
  $("search-filters").hidden = !(v.trim() || document.activeElement === $("search"));
  $("search-filters").querySelectorAll("button").forEach((b) => b.classList.toggle("on", (" " + v.toLowerCase() + " ").indexOf(" " + b.dataset.q + " ") !== -1));
}
$("search").addEventListener("focus", searchChips);
$("search").addEventListener("blur", () => setTimeout(searchChips, 200));
$("search-filters").onmousedown = (e) => e.preventDefault(); // keep the search box focused
$("search-filters").onclick = (e) => {
  const b = e.target.closest && e.target.closest("button");
  if (!b) return;
  e.stopPropagation();
  const kind = b.dataset.q.split(":")[0];
  let v = (" " + $("search").value + " ").replace(new RegExp("\\s" + kind + ":\\S+", "gi"), " ");
  if (!b.classList.contains("on")) v += " " + b.dataset.q;
  $("search").value = v.replace(/\s+/g, " ").trim() + " ";
  runSearch();
  searchChips();
  $("search").focus();
};
$("chat-search").oninput = runChatSearch;
$("chat-search").onkeydown = (e) => {
  if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); nextChatHit(e.shiftKey); }
  if (e.key === "Escape") $("chat-search-close").click();
};
$("chat-search-prev").onclick = () => nextChatHit(false);
$("chat-search-next").onclick = () => nextChatHit(true);
$("chat-search-close").onclick = () => {
  $("chat-search").value = "";
  runChatSearch();
  $("chat-search-bar").hidden = true;
  if (active && !$("send-text").disabled) $("send-text").focus();
};

$("back-btn").onclick = closeChat;
$("voice-btn").onclick = () => active && (isGroup(active) ? GroupCall.start(active.slice(2), false) : startCall(active, false));
$("video-btn").onclick = () => active && (isGroup(active) ? GroupCall.start(active.slice(2), true) : startCall(active, true));
$("calls-btn").onclick = showCalls;
$("rename-btn").onclick = changeUsername;
$("accept-btn").onclick = acceptCall;
$("hangup-btn").onclick = () => endCall(true);
$("mute-btn").onclick = () => {
  const tracks = call.local?.getAudioTracks() || [];
  const muted = tracks.some((t) => t.enabled);
  tracks.forEach((t) => (t.enabled = !muted));
  $("mute-btn").textContent = muted ? "Unmute" : "Mute";
};
$("cam-btn").onclick = () => {
  const tracks = call.local?.getVideoTracks() || [];
  const off = tracks.some((t) => t.enabled);
  tracks.forEach((t) => (t.enabled = !off));
  $("cam-btn").textContent = off ? "Camera on" : "Camera off";
};
$("flip-btn").onclick = flipCamera;
$("screen-btn").onclick = toggleScreen;

$("safety-btn").onclick = async () => {
  if (!active || isGroup(active)) return;
  // Only the @username, which can't be faked: a display name can say
  // anything, including someone else's name and handle.
  $("safety-peer").textContent = "@" + active;
  $("safety-code").textContent = await E2E.safetyCode(me.ecdhPub, await getKey(active));
  openDialog($("safety-dialog"));
};
$("safety-close").onclick = () => closeDialog($("safety-dialog"));

$("menu-btn").onclick = (e) => { e.stopPropagation(); $("menu").hidden = !$("menu").hidden; };
$("chat-menu-btn").onclick = openChatMenu;
// FreeCore suite switcher (launcher.js, loaded from index.html). Falls back to
// the FreeCore hub if the launcher couldn't load (offline, blocked).
// The remote-access banner's close button (no inline handlers: see the CSP).
$("remote-banner-close").onclick = () => { $("remote-banner").style.display = "none"; };
$("freeapps-btn").onclick = (e) => {
  e.stopPropagation();
  $("menu").hidden = true;
  if (window.FreeCoreLauncher) window.FreeCoreLauncher.open();
  else location.href = "https://a-hackers-guide.github.io/FreeCore/";
};
document.addEventListener("click", (e) => {
  $("menu").hidden = true;
  $("chat-menu").hidden = true;
  $("attach-menu").hidden = true;
  if (!e.target.closest("#emoji-panel, #emoji-btn, #msg-menu")) $("emoji-panel").hidden = true;
  if (!e.target.closest("#msg-menu")) hideMessageMenu();
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  hideMessageMenu();
  $("menu").hidden = $("chat-menu").hidden = $("viewer").hidden = true;
  if (!$("browser").hidden) $("browser-close").click();
});
window.addEventListener("resize", hideMessageMenu);
$("messages").addEventListener("scroll", hideMessageMenu);
$("share-btn").onclick = async () => {
  const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  const link = (local ? location.origin + location.pathname : SITE_URL) + "#" + me.username;
  try {
    if (navigator.share) return await navigator.share({ title: "Message me on FreeMessenger", url: link });
  } catch (e) {
    if (e && e.name === "AbortError") return;
  }
  await copyText(link);
  toast("Link copied: " + link);
};
$("new-group-btn").onclick = () => openGroupDialog(null);
$("profile-btn").onclick = () => openProfile(me.username);
$("admin-btn").onclick = () => Admin.open();
$("browser-btn").onclick = () => Browser.open();
$("history-btn").onclick = downloadHistory;
$("privacy-ok").onclick = () => { store.set("privacyNotice4", true); closeDialog($("privacy-dialog")); };
$("peer-avatar").onclick = $("peer-name").onclick = () => active && (isGroup(active) ? openGroupDialog(active) : openProfile(active));
$("settings-btn").onclick = openSettings;
$("vr-btn").onclick = () => { $("menu").hidden = true; VR.open(null, true); };
VR.init({
  toast, peer: () => active, me: () => me && me.username,
  send: (to, p) => sendPayload(to, Object.assign({ kind: "loft" }, p), true),
  invite: (text, to) => { const id = to || active; if (id) sendText(id, text); },
  contacts: () => Object.keys(chats).filter((id) => !isGroup(id) && (chats[id].last || id === active)).map((id) => ({ id, name: chats[id].nickname || id })),
  avatarOf: (n) => { try { return profileOf(n).avatar || null; } catch { return null; } },
});
VR.autoEnhance();
$("services-btn").onclick = () => { $("menu").hidden = true; Services.open(); };
Services.init({ conn: () => conn, toast });
// Esc closes the top-most open thing (menu, panel or dialog).
function closeTop() {
  const m = $("msg-menu"); if (m && !m.hidden) { hideMessageMenu(); return true; }
  const mn = $("menu"); if (mn && !mn.hidden) { mn.hidden = true; return true; }
  const em = $("emoji-panel"); if (em && !em.hidden) { em.hidden = true; return true; }
  const sv = $("svc-viewer"); if (sv && !sv.hidden) { const c = $("svc-viewer-close"); if (c) c.click(); return true; }
  const d = document.querySelector("dialog[open]"); if (d) { try { d.close(); } catch {} return true; }
  return false;
}
Powerups.initShortcuts({ closeTop, palette: () => openPalette() });
// TV remotes, game controllers and headsets (adapt.js): arrows move focus,
// Enter/A chooses, Back/B closes the top thing or leaves the chat.
Adapt.initSpatial({ back: () => { if (active && me && $("lock").hidden) closeChat(); } });
Adapt.gamepadMap[2] = () => { if (active && !$("send-text").disabled) $("send-text").focus(); }; // X: message box
Adapt.gamepadMap[3] = () => openPalette();                                                         // Y: go to…
Adapt.gamepadMap[9] = () => { if (me && $("menu").hidden) { $("menu").hidden = false; const b = $("menu").querySelector("button:not([hidden])"); if (b) b.focus(); } }; // Menu
Powerups.initScrollButton();
// Edit history, recent emoji, unread line, formatting bar, slash commands,
// chat colours, swipes, more shortcuts and privacy options (polish.js).
Polish.init({
  settings,
  files,
  me: () => me,
  myName: () => (me ? (Object.assign({}, store.get("myProfile", {}), profileOf(me.username)).display || "@" + me.username) : ""),
  active: () => active,
  chat: (id) => chats[id],
  appVisible: () => appVisible(),
  isUnread: (id) => !!(chats[id] && (chats[id].unread || chats[id].markedUnread)),
  openChat: (id) => openChat(id),
  chatTitle: (id) => chatTitle(id),
  toast: (t) => toast(t),
  composerChanged: () => composerChanged(),
  wrapSelection: (mark) => wrapSelection(mark),
  unlock: () => unlockApp(),
  openPoll: (q) => { openPollDialog(); if (q) $("poll-q").value = q.slice(0, 300); },
  openSchedule: (text) => { if (text) $("send-text").value = text; openSchedule(); },
  searchChat: (q) => { $("chat-search-bar").hidden = false; $("chat-search").value = q || ""; runChatSearch(); $("chat-search").focus(); },
  jumpToDate: () => active && jumpToDate(active),
  showLatest: () => showLatest(false),
  globalSearch: () => { if (document.body.classList.contains("in-convo") && window.innerWidth < 760) closeChat(); $("search").focus(); $("search").select(); },
  jumpPinned: () => { const c = active && chats[active]; if (c && c.pinned) jumpTo(c.pinned); else toast("Nothing is pinned in this chat."); },
  replyTo: (mid) => { const m = active && findMessage(active, mid); if (m && !m.deleted && !m.system) startReply(active, m); },
  replyLast: () => {
    const c = active && chats[active];
    if (!c || c.left || c.blocked) return;
    const m = loadChat(active).filter((x) => !x.mine && !x.system && !x.deleted).pop();
    if (m) startReply(active, m); else toast("Nothing to reply to yet.");
  },
  toggleArchive: (id) => {
    const c = chats[id];
    if (!c) return;
    c.archived = !c.archived;
    saveChats();
    if (c.archived && active === id) closeChat(); else renderChats();
    toast(c.archived ? "Archived." : "Moved back to your chats.");
  },
  toggleUnread: (id) => {
    const c = chats[id];
    if (!c) return;
    if (c.unread || c.markedUnread) { c.unread = 0; c.markedUnread = false; c.mentioned = false; if (active === id) sendReadReceipts(id); }
    else { c.markedUnread = true; if (active === id) { saveChats(); closeChat(); updateTitle(); return toast("Marked as unread."); } }
    saveChats();
    renderChats();
    updateTitle();
  },
});
// Gallery, export, storage, read later, emoji autocomplete, double-tap,
// link cards, word effects and more shortcuts (chattools.js).
Tools.init({
  settings,
  files,
  gamepadMap: Adapt.gamepadMap,
  me: () => me,
  active: () => active,
  chat: (id) => chats[id] || {},
  chatIds: () => Object.keys(chats),
  loadChat: (id) => loadChat(id),
  saveChat: (id, list) => saveChat(id, list),
  chatTitle: (id) => chatTitle(id),
  shortName: (n) => shortName(n),
  previewText: (m) => previewText(m),
  blobUrl: (fid) => blobUrl(fid),
  forget: (fids) => fids.forEach((fid) => { const u = blobUrls.get(fid); if (u) { blobUrls.delete(fid); try { URL.revokeObjectURL(u); } catch {} } }),
  // Pictures a dialog (gallery, profile) drew: let go of the ones the open
  // chat isn't showing (they used to stay in memory for the whole visit).
  unshow: (fids) => releaseUrls(fids.filter((fid) => !shownFids.has(fid))),
  saveFile: (f) => saveFile(f),
  download: (blob, name) => download(blob, name),
  toast: (t) => toast(t),
  appVisible: () => appVisible(),
  openChat: (id) => openChat(id),
  reopen: (id) => openChat(id),
  openAt: (id, mid) => {
    if (active !== id) { ensureChat(id); openChat(id); }
    setTimeout(() => jumpTo(mid, true), 80); // from a dialog: focus goes to the message
  },
  openMenu: (id, mid, e) => { if (active === id) openMessageMenu(id, mid, e); },
  react: (id, mid, emoji) => react(id, mid, emoji),
  noteEmoji: (e) => Polish.noteEmoji(e),
  composerChanged: () => composerChanged(),
  editLast: () => {
    const c = chats[active];
    if (!c || c.left || c.blocked) return;
    const last = loadChat(active).slice().reverse().find((m) => m.mine && !m.file && !m.fc && !m.deleted && !m.system && m.status !== "scheduled");
    if (last) startEdit(active, last); else toast("Nothing of yours to edit here.");
  },
  toggleMute: (id) => {
    const c = chats[id];
    if (!c) return;
    c.muted = !c.muted;
    delete c.muteUntil;
    saveChats();
    renderChats();
    renderHeader();
    updateTitle();
    toast(c.muted ? "Muted. Ctrl+Shift+M again to unmute." : "Notifications on for this chat.");
  },
  toggleArchive: (id) => {
    const c = chats[id];
    if (!c) return;
    c.archived = !c.archived;
    saveChats();
    if (c.archived && active === id) closeChat(); else renderChats();
    toast(c.archived ? "Archived." : "Moved back to your chats.");
  },
  starLast: () => {
    const m = loadChat(active).filter((x) => !x.mine && !x.system && !x.deleted).pop() || loadChat(active).filter((x) => !x.system && !x.deleted).pop();
    if (!m) return toast("Nothing to star yet.");
    patchMessage(active, m.mid, { starred: !m.starred });
    toast(m.starred ? "Unstarred." : "Starred. Find it in ⋯ → Starred messages.");
  },
  remindNow: (id, text) => {
    toast("⏰ Reminder: " + text.slice(0, 140));
    playTone((chats[id] && chats[id].tone) || settings.tone || "chime");
    if (!document.hidden) return;
    const mode = Polish.notifyMode();
    const locked = chats[id] && chats[id].locked;
    Push.showLocal("⏰ Reminder", mode === "none" || locked ? "You asked to be reminded about a message" : mode === "name" ? chatTitle(id) : text.slice(0, 120), id);
  },
});
// Offline banner, paste preview, tour, empty states, focus and keyboard help,
// lazy media (quality.js).
Quality.init({
  appVisible: () => appVisible(),
  waiting: () => waitingCount(),
  reconnect: () => reconnectNow(),
  spatial: () => Adapt.spatialActive(),
  canSend: () => !!active && !$("send-text").disabled,
  putText: (t) => { const ta = $("send-text"); if (!active || ta.disabled) return; ta.value = t; composerChanged(); saveDraftSoon(); try { ta.focus(); ta.selectionStart = ta.selectionEnd = t.length; } catch {} },
  hasChats: () => Object.keys(chats).some((id) => chats[id].last && id !== me.username),
  showAll: () => { showArchived = false; chatFilter = "all"; renderChats(); },
  newGroup: () => openGroupDialog(null),
  shareLink: () => $("share-btn").click(),
  openSaved: () => $("saved-btn").click(),
  showLatest: () => showLatest(false),
  loadOlder: () => loadOlder(),
  loadNewer: () => loadNewer(),
  enableNotifications: async () => { const said = await Push.enable(conn); toast(said); $("notify-btn").textContent = Push.status(); return Push.status(); },
  permissionChanged: () => { $("notify-btn").textContent = Push.status(); },
});
$("scroll-bottom").onclick = () => showLatest(true);
$("tour-btn").onclick = () => { closeDialog($("settings-dialog")); setTimeout(() => Quality.tour(true), 50); };
$("tone-btn").onclick = () => Quality.pickSound({ tones: TONES, current: settings.tone || "pop", play: (k) => playTone(k, true),
  done: (k) => { settings.tone = k || "pop"; store.set("settings", settings); $("tone-btn").textContent = toneLabel(settings.tone); } });
// Select several messages, undo send, scheduling on this device, replies and
// mentions lists, alert words, chat stats, blurred media (everyday.js).
Everyday.init({
  settings,
  me: () => me,
  active: () => active,
  appVisible: () => appVisible(),
  chatIds: () => Object.keys(chats),
  loadChat: (id) => loadChat(id),
  findMessage: (id, mid) => findMessage(id, mid),
  patchMessage: (id, mid, patch) => patchMessage(id, mid, patch),
  deleteForMe: (id, mid) => deleteMessage(id, mid, false),
  release: (id, mid) => releaseMessage(id, mid),
  // Undo send: the text goes back into the box (and its reply with it).
  putBack: (id, m) => {
    if (active !== id || $("send-text").disabled || !m.text || draft.mode === "edit") return false;
    const ta = $("send-text");
    ta.value = ta.value.trim() ? ta.value.replace(/\s+$/, "") + "\n" + m.text : m.text;
    if (m.reply && draft.mode !== "edit") restoreReply(id, m.reply);
    composerChanged();
    saveDraftSoon();
    try { ta.focus(); ta.selectionStart = ta.selectionEnd = ta.value.length; } catch {}
    return true;
  },
  forward: (id, list) => openForward(id, list),
  chatTitle: (id) => chatTitle(id),
  shortName: (n) => shortName(n),
  previewText: (m) => previewText(m),
  download: (blob, name) => download(blob, name),
  openAt: (id, mid) => {
    if (active !== id) { ensureChat(id); openChat(id); }
    setTimeout(() => jumpTo(mid, true), 80); // from a dialog: focus goes to the message
  },
  announce: (t) => Quality.announce(t),
  toast: (t) => toast(t),
});
// Shortcut help (?) lists the new keys too, before the last few general ones.
Powerups.SHORTCUTS.splice(Math.max(0, Powerups.SHORTCUTS.length - 3), 0, ...Tools.SHORTCUTS, ...Quality.SHORTCUTS, ...Everyday.SHORTCUTS);
$("backup-btn").onclick = downloadBackup;
$("banner-backup-btn").onclick = downloadBackup;
$("export-btn").onclick = exportChats;
$("notify-btn").onclick = async () => {
  toast(await Push.enable(conn));
  $("notify-btn").textContent = Push.status();
};
$("install-btn").onclick = () => Push.install();
Push.initInstall();
$("welcome-install-btn").onclick = () => Push.install();
if (/source=(android|app)/.test(location.search) || (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches)) $("welcome-install-btn").hidden = true;
$("logout-btn").onclick = async () => {
  if (!confirm("Sign out of this browser? Your account only comes back with your backup file. Messages saved here will be removed.")) return;
  await Push.disable(conn);
  fcSync.endAll({ tellChat: true }); // watch together / listen along ends
  fcBridge.clear(); // the Free apps forget this account too
  store.clearAll();
  await files.clearAll();
  await Vault.clear();
  location.hash = "";
  location.reload();
};

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && active) {
    if (chats[active] && chats[active].unread) {
      chats[active].unread = 0;
      saveChats();
      renderChats();
      updateTitle();
    }
    sendReadReceipts(active);
  }
});
window.addEventListener("hashchange", () => {
  if (me && openMessageLink(location.hash)) return;
  const hash = location.hash.slice(1).toLowerCase();
  if (me && handleJoinLink(hash)) return;
  if (me && USERNAME.test(hash) && hash !== me.username) openContact(hash);
});

Push.registerWorker();

// An installed app that's already open is focused instead of reloaded
// (launch_handler: focus-existing); the shortcut or share arrives here.
let launchSeen = false;
if (window.launchQueue && window.launchQueue.setConsumer) {
  window.launchQueue.setConsumer((p) => {
    const first = !launchSeen;
    launchSeen = true;
    if (!p || !p.targetURL || (first && p.targetURL === LAUNCH_HREF)) return; // this page load already handled it
    let params;
    try { params = new URL(p.targetURL).searchParams; } catch { return; }
    if (!me) { if (rememberShare(params)) $("invite-note").textContent = "Sign in or create an account, then pick who to send your shared text to."; return; }
    const shared = sharedTextFrom(params);
    const card = sharedCardFrom(params);
    const to = params.get("to");
    if (params.get("action")) runAction(params.get("action"));
    if (params.get("open") && chats[params.get("open")]) openChat(params.get("open"));
    if (card) whenUnlocked(() => shareToChat(Fc.cardToText(card), card, to));
    else if (shared) whenUnlocked(() => shareToChat(shared.slice(0, 8000), null, to));
    else if (to) whenUnlocked(() => openChatToken(to));
  });
}

// Installs from before the key vault kept the private keys in localStorage.
// Move them once; until that has been verified, the old copy keeps working.
if (me && Vault.hasRawKeys(me)) {
  Vault.migrate(store).then((pub) => {
    if (pub && me && Vault.hasRawKeys(me) && me.sigPub.x === pub.sigPub.x && me.ecdhPub.x === pub.ecdhPub.x) me = Object.assign(pub, { username: me.username });
  });
}

// ---------- emoji picker and stickers ----------

let emojiTab = null; // -1 = recently used, EMOJI.length = stickers
let emojiMode = "insert"; // or "react"
let emojiReact = null;

function toggleEmoji(mode, reactTo) {
  const panel = $("emoji-panel");
  emojiMode = mode || "insert";
  emojiReact = reactTo || null;
  if (!panel.hidden && !mode) { panel.hidden = true; return; }
  if (emojiTab === null) emojiTab = Polish.recentEmoji(1).length ? -1 : 0;
  const search = $("emoji-search");
  if (search) search.value = "";
  drawEmoji();
  panel.hidden = false;
}

function emojiButton(grid, e) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = e;
  const name = Polish.emojiName(e);
  if (name) { b.title = name; b.setAttribute("aria-label", name); }
  b.onclick = (ev) => { ev.stopPropagation(); pickEmoji(e); };
  grid.appendChild(b);
}

function drawEmoji() {
  const tabs = $("emoji-tabs");
  const grid = $("emoji-grid");
  clear(tabs);
  const all = [["🕘", "Recently used", -1]].concat(EMOJI.map((c, i) => [c[0], c[1], i]), emojiMode === "insert" ? [["🎟️", "Stickers", EMOJI.length]] : []);
  if (emojiTab === null || emojiTab > (emojiMode === "insert" ? EMOJI.length : EMOJI.length - 1)) emojiTab = 0;
  all.forEach(([icon, name, i]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = icon;
    b.title = name;
    b.setAttribute("aria-label", name);
    b.className = i === emojiTab ? "on" : "";
    b.onclick = (e) => { e.stopPropagation(); emojiTab = i; if ($("emoji-search")) $("emoji-search").value = ""; drawEmoji(); };
    tabs.appendChild(b);
  });
  clear(grid);
  const q = $("emoji-search") ? $("emoji-search").value.trim() : "";
  grid.className = !q && emojiTab === EMOJI.length ? "sticker-grid" : "";
  if (q) {
    const found = Polish.searchEmoji(q, EMOJI);
    found.forEach((e) => emojiButton(grid, e));
    if (!found.length) { const p = document.createElement("p"); p.className = "hint emoji-none"; p.textContent = "No emoji found."; grid.appendChild(p); }
    return;
  }
  if (emojiTab === EMOJI.length) return drawStickers(grid);
  if (emojiTab === -1) {
    const recent = Polish.recentEmoji(40);
    recent.forEach((e) => emojiButton(grid, e));
    if (!recent.length) { const p = document.createElement("p"); p.className = "hint emoji-none"; p.textContent = "Emoji you use show up here."; grid.appendChild(p); }
    return;
  }
  for (const e of EMOJI[emojiTab][2]) emojiButton(grid, e);
}
if ($("emoji-search")) {
  $("emoji-search").addEventListener("input", drawEmoji);
  $("emoji-search").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); const first = $("emoji-grid").querySelector("button"); if (first) first.click(); }
    if (e.key === "Escape") { e.preventDefault(); $("emoji-panel").hidden = true; $("send-text").focus(); }
  });
}

function pickEmoji(e) {
  if (emojiMode !== "react") Polish.noteEmoji(e);
  if (emojiMode === "react" && emojiReact) {
    react(emojiReact.id, emojiReact.mid, e);
    $("emoji-panel").hidden = true;
    return;
  }
  const ta = $("send-text");
  const start = ta.selectionStart == null ? ta.value.length : ta.selectionStart;
  const end = ta.selectionEnd == null ? ta.value.length : ta.selectionEnd;
  ta.value = ta.value.slice(0, start) + e + ta.value.slice(end);
  ta.selectionStart = ta.selectionEnd = start + e.length;
  composerChanged();
}

function drawStickers(grid) {
  for (const [e, anim] of STICKERS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "sticker-pick anim-" + anim;
    b.textContent = e;
    b.onclick = (ev) => {
      ev.stopPropagation();
      if (!active) return;
      $("emoji-panel").hidden = true;
      sendSpecial(active, { sticker: { e, anim } });
    };
    grid.appendChild(b);
  }
  // The Bean pack and text stickers, drawn on this device (stickers.js).
  Stickers.drawPack(grid, (file) => {
    if (!active) return;
    $("emoji-panel").hidden = true;
    sendFile(active, file, { sticker: true });
  }, drawEmoji, toast);
  // Your own stickers, made from pictures.
  const mine = store.get("myStickers", []);
  for (const sid of mine) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "sticker-pick own";
    files.get("sticker:" + sid).then((blob) => {
      if (!blob) return;
      const img = document.createElement("img");
      img.src = URL.createObjectURL(blob);
      img.alt = "Sticker";
      b.appendChild(img);
    });
    b.onclick = async (ev) => {
      ev.stopPropagation();
      if (!active) return;
      const blob = await files.get("sticker:" + sid);
      if (!blob) return;
      $("emoji-panel").hidden = true;
      const type = blob.type || "image/webp";
      sendFile(active, new File([blob], "sticker." + (type.split("/")[1] || "webp").replace("jpeg", "jpg"), { type }), { sticker: true });
    };
    b.title = "Your sticker (right-click or long-press to delete)";
    b.setAttribute("aria-label", "Your sticker");
    b.oncontextmenu = (ev) => {
      ev.preventDefault();
      if (!confirm("Delete this sticker?")) return;
      store.set("myStickers", store.get("myStickers", []).filter((x) => x !== sid));
      files.remove("sticker:" + sid);
      drawEmoji();
    };
    grid.appendChild(b);
  }
  const add = document.createElement("button");
  add.type = "button";
  add.className = "sticker-pick add";
  add.textContent = "＋";
  add.title = "Make a sticker from a picture";
  add.onclick = (ev) => { ev.stopPropagation(); $("sticker-file").click(); };
  grid.appendChild(add);
}

$("sticker-file").onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file || !/^image\//.test(file.type)) return;
  // A small GIF is kept as it is, so it still moves.
  const blob = file.type === "image/gif" && file.size <= 512 * 1024 ? file : await Look.shrink(file, 320, "image/webp", 0.85);
  const sid = uuid();
  await files.put("sticker:" + sid, blob);
  store.set("myStickers", store.get("myStickers", []).concat(sid).slice(-60));
  drawEmoji();
  toast("Sticker saved. Right-click or long-press it to delete.");
};

// ---------- polls ----------

function openPollDialog() {
  if (!active) return;
  $("poll-q").value = "";
  $("poll-options").value = "";
  $("poll-multi").checked = false;
  $("poll-error").textContent = "";
  openDialog($("poll-dialog"));
  $("poll-q").focus();
}
$("poll-cancel").onclick = () => closeDialog($("poll-dialog"));
$("poll-form").onsubmit = (e) => {
  e.preventDefault();
  const q = $("poll-q").value.trim();
  let options = $("poll-options").value.split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 10);
  const quiz = $("poll-quiz").checked;
  const right = options.findIndex((o) => o.startsWith("*"));
  options = options.map((o) => o.replace(/^\*\s*/, ""));
  if (quiz && right === -1) return ($("poll-error").textContent = "For a quiz, put * in front of the right answer.");
  if (!q) return ($("poll-error").textContent = "Write a question.");
  if (options.length < 2) return ($("poll-error").textContent = "Write at least two answers, one per line.");
  closeDialog($("poll-dialog"));
  sendSpecial(active, { poll: Object.assign({ q: q.slice(0, 300), options: options.map((o) => o.slice(0, 100)), multi: quiz ? false : $("poll-multi").checked, votes: {} }, quiz ? { quiz: right } : {}) });
};

// ---------- scheduled messages ----------

// The home server sends scheduled messages even when this device is off.
// When it isn't reachable (or you'd rather), this device can hold the message
// and send it itself (everyday.js), as long as FreeMessenger stays open here.
function paintScheduleNote() {
  $("schedule-note").textContent = $("schedule-local").checked
    ? "This browser sends it at that time, only if FreeMessenger is still open here. If it's closed then, the message waits under ⋯ → Waiting on this device for you to send or cancel."
    : "The home server sends it at that time, even if your device is off.";
}
$("schedule-local").onchange = paintScheduleNote;

function openSchedule() {
  if (!active) return;
  const primary = Relays.onPrimary();
  $("schedule-local").checked = !primary;
  $("schedule-local").disabled = !primary;
  paintScheduleNote();
  if (!primary) $("schedule-note").textContent = "The home server isn't on right now, so " + $("schedule-note").textContent.charAt(0).toLowerCase() + $("schedule-note").textContent.slice(1);
  const t = new Date(Date.now() + 3600e3);
  t.setSeconds(0, 0);
  const pad = (n) => String(n).padStart(2, "0");
  $("schedule-when").value = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}`;
  $("schedule-text").value = $("send-text").value;
  $("schedule-error").textContent = "";
  openDialog($("schedule-dialog"));
}
$("schedule-cancel").onclick = () => closeDialog($("schedule-dialog"));
$("schedule-form").onsubmit = (e) => {
  e.preventDefault();
  const text = $("schedule-text").value.trim();
  const at = new Date($("schedule-when").value).getTime();
  if (!text) return ($("schedule-error").textContent = "Write the message first.");
  if (!(at > Date.now() + 60e3)) return ($("schedule-error").textContent = "Pick a time at least a minute from now.");
  closeDialog($("schedule-dialog"));
  $("send-text").value = "";
  composerChanged();
  if ($("schedule-local").checked) {
    const m = newOutgoing(active, { text: text.slice(0, 8000), ts: at, status: "held", localAt: at });
    clearDraft();
    addMessage(active, m);
    Everyday.hold(active, m);
    return toast("Scheduled on this device for " + new Date(at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) + ". Keep FreeMessenger open in this tab until then.");
  }
  sendSpecial(active, { text: text.slice(0, 8000), at, ts: at });
  toast("Scheduled. It's sent at that time even if your device is off.");
};

// ---------- forwarding ----------

let forwarding = null;

// m: one message, or several (picked with ☑️ Select, everyday.js).
function openForward(id, m) {
  forwarding = { id, list: Array.isArray(m) ? m : [m] };
  const list = $("forward-list");
  clear(list);
  const ids = Object.keys(chats).filter((x) => !(chats[x].left || chats[x].blocked))
    .sort((a, b) => (chats[b].last || 0) - (chats[a].last || 0));
  for (const x of ids) {
    const label = document.createElement("label");
    label.className = "forward-row";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.value = x;
    const name = document.createElement("span");
    name.textContent = chatTitle(x);
    label.append(box, name);
    list.appendChild(label);
  }
  openDialog($("forward-dialog"));
}
$("forward-cancel").onclick = () => closeDialog($("forward-dialog"));
$("forward-send").onclick = async () => {
  const targets = Array.from($("forward-list").querySelectorAll("input:checked")).map((b) => b.value);
  closeDialog($("forward-dialog"));
  if (!forwarding || !targets.length) return;
  // Forwarded copies never carry the reply you're writing in the open chat,
  // and forwarding leaves that reply (and your typed text) in place.
  const keep = { noReply: true, keepDraft: true };
  for (const to of targets) for (const m of forwarding.list) {
    if (m.file && m.file.big && !(await files.get(m.file.fid))) {
      const fm = newOutgoing(to, { text: m.text, fwd: true, file: Object.assign({}, m.file, { fid: uuid(), ready: false }) }, keep);
      addMessage(to, fm);
      deliver(to, fm);
    } else if (m.file) {
      const blob = await files.get(m.file.fid);
      if (!blob) { toast("That file isn't saved in this browser, so it can't be forwarded."); continue; }
      const f = new File([blob], m.file.name, { type: m.file.type });
      await sendFile(to, f, { caption: m.text, fwd: true, voice: m.file.voice, duration: m.file.duration, sticker: m.file.sticker });
    } else if (m.poll) {
      sendSpecial(to, { poll: { q: m.poll.q, options: m.poll.options, multi: m.poll.multi, votes: {} }, fwd: true }, keep);
    } else if (m.sticker) {
      sendSpecial(to, { sticker: m.sticker, fwd: true }, keep);
    } else if (m.game) {
      continue; // a game belongs to its chat's players
    } else {
      // Locations and contact cards used to arrive as empty messages.
      const fc = m.fc ? Fc.messageCard(m.fc) : null;
      if (fc) sendSpecial(to, { text: Fc.cardToText(fc), fc, fwd: true }, keep);
      else sendSpecial(to, { text: m.text, preview: m.preview, loc: m.loc ? Object.assign({}, m.loc) : undefined, card: m.card ? { u: m.card.u } : undefined, fwd: true }, keep);
    }
  }
  const n = forwarding.list.length;
  toast((n > 1 ? `Forwarded ${n} messages` : "Forwarded") + (targets.length === 1 ? "." : ` to ${targets.length} chats.`));
};

// ---------- starred messages ----------

function showStarred() {
  const results = $("results");
  $("contacts").hidden = true;
  results.hidden = false;
  clear(results);
  let count = 0;
  for (const id of Object.keys(chats)) {
    for (const m of loadChat(id)) {
      if (!m.starred || m.deleted) continue;
      const li = chatRow(id, "⭐ " + (m.mine ? "You: " : "") + previewText(m));
      li.dataset.id = id;
      li.dataset.mid = m.mid;
      results.appendChild(li);
      count++;
    }
  }
  if (!count) {
    const li = document.createElement("li");
    li.className = "none";
    li.textContent = "No starred messages. Tap a message → Star to save it here.";
    results.appendChild(li);
  }
  const close = document.createElement("li");
  close.className = "none";
  const b = document.createElement("button");
  b.className = "link";
  b.textContent = "Back to chats";
  b.onclick = (e) => { e.stopPropagation(); closeSearch(); };
  close.appendChild(b);
  results.insertBefore(close, results.firstChild);
}

// ---------- text formatting: **bold** _italic_ ~strike~ `code` ```block``` ||spoiler|| @mention ----------

// The marks are read by logic.js (parseFormatted, tested in tests/); this
// draws what it found. Lines starting with "> " become a quote block.
function formatText(el, text) {
  drawFormatted(el, Logic.parseFormatted(text));
}

function drawFormatted(el, nodes) {
  for (const n of nodes) {
    let node;
    if (n.t === "text") node = document.createTextNode(n.v);
    else if (n.t === "link") { linkify(el, n.v); continue; }
    else if (n.t === "quote") { node = document.createElement("blockquote"); drawFormatted(node, n.kids); }
    else if (n.t === "strong") { node = document.createElement("strong"); drawFormatted(node, n.kids); }
    else if (n.t === "pre" || n.t === "code" || n.t === "em" || n.t === "s") { node = document.createElement(n.t); node.textContent = n.v; }
    else if (n.t === "spoiler") {
      const sp = document.createElement("span");
      sp.className = "spoiler";
      sp.textContent = n.v;
      sp.title = "Tap to show";
      sp.onclick = (e) => { e.stopPropagation(); sp.classList.add("shown"); };
      node = sp;
    } else if (n.t === "mention") {
      node = document.createElement("span");
      node.className = "mention" + (n.name === me.username ? " me" : "");
      node.textContent = n.v;
    } else continue;
    el.appendChild(node);
  }
}

// ---------- send effects ----------

const EFFECTS = [["confetti", "🎊 Confetti"], ["fireworks", "🎆 Fireworks"], ["hearts", "💖 Hearts"], ["balloons", "🎈 Balloons"], ["lasers", "🔦 Lasers"], ["snow", "❄️ Snow"], ["shake", "📳 Shake"]];

function playEffect(name) {
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const layer = document.createElement("div");
  layer.className = "effect effect-" + name;
  const pieces = { confetti: 70, fireworks: 60, hearts: 30, balloons: 18, snow: 60, lasers: 8 }[name] || 0;
  const emoji = { hearts: ["💖", "💕", "❤️", "💗"], balloons: ["🎈", "🎈", "🎈", "🎉"], snow: ["❄️", "❅", "❆"] }[name];
  for (let i = 0; i < pieces; i++) {
    const p = document.createElement("span");
    if (emoji) p.textContent = emoji[i % emoji.length];
    p.style.left = Math.random() * 100 + "%";
    p.style.animationDelay = (Math.random() * 0.8).toFixed(2) + "s";
    p.style.setProperty("--hue", Math.floor(Math.random() * 360));
    p.style.setProperty("--dx", (Math.random() * 2 - 1).toFixed(2));
    p.style.setProperty("--dy", (Math.random() * 2 - 1).toFixed(2));
    if (name === "fireworks") { p.style.left = (20 + (i % 3) * 30) + "%"; p.style.top = (25 + (i % 2) * 20) + "%"; }
    if (name === "lasers") p.style.top = (10 + i * 11) + "%";
    layer.appendChild(p);
  }
  if (name === "shake") document.body.classList.add("shake");
  document.body.appendChild(layer);
  setTimeout(() => { layer.remove(); document.body.classList.remove("shake"); }, 3500);
}

// ---------- location ----------

function locationCard(loc) {
  const box = document.createElement("div");
  box.className = "loc-card";
  const title = document.createElement("strong");
  title.textContent = "📍 Location" + (loc.acc ? ` (within ${loc.acc} m)` : "");
  const coords = document.createElement("small");
  coords.textContent = `${loc.lat}, ${loc.lon}`;
  box.append(title, coords);
  const links = document.createElement("div");
  for (const [label, url] of [
    ["OpenStreetMap", `https://www.openstreetmap.org/?mlat=${loc.lat}&mlon=${loc.lon}#map=17/${loc.lat}/${loc.lon}`],
    ["Google Maps", `https://www.google.com/maps?q=${loc.lat},${loc.lon}`],
    ["Apple Maps", `https://maps.apple.com/?ll=${loc.lat},${loc.lon}&q=Location`],
  ]) {
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = label;
    a.onclick = (e) => e.stopPropagation();
    links.appendChild(a);
  }
  box.appendChild(links);
  return box;
}

function shareLocation() {
  if (!active) return;
  if (!navigator.geolocation) return toast("This browser can't share a location.");
  if (!confirm(`Send your current location to ${chatTitle(active)}? (Once, not live.)`)) return;
  toast("Finding your location…");
  navigator.geolocation.getCurrentPosition(
    (pos) => sendSpecial(active, { loc: { lat: Math.round(pos.coords.latitude * 1e5) / 1e5, lon: Math.round(pos.coords.longitude * 1e5) / 1e5, acc: Math.round(pos.coords.accuracy || 0) } }),
    () => toast("Couldn't get your location. Check the browser's location permission."),
    { enableHighAccuracy: true, timeout: 15000 },
  );
}

// ---------- shared media in a chat ----------

function openMedia(id) {
  // The gallery with filters (chattools.js).
  return Tools.openGallery(id);
}

// ---------- online / last seen ----------

const presence = new Map(); // name -> { online, seen }

function presenceText(name) {
  const p = presence.get(name);
  if (!p) return "";
  if (p.online) return "online";
  if (!p.seen) return "";
  const mins = Math.floor((Date.now() - p.seen) / 60000);
  if (mins < 1) return "last seen just now";
  if (mins < 60) return `last seen ${mins} min ago`;
  const d = new Date(p.seen);
  return d.toDateString() === new Date().toDateString()
    ? "last seen today at " + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : "last seen " + d.toLocaleDateString([], { month: "short", day: "numeric" });
}

async function refreshPresence() {
  if (!conn || !conn.ready || !flags.primary || document.hidden || !active || isGroup(active) || active === me.username) return;
  const r = await conn.op("presence", { users: [active] });
  if (r && r.presence) {
    presence.clear();
    for (const [n, v] of Object.entries(r.presence)) presence.set(n, v);
    renderHeader();
  }
}
setInterval(refreshPresence, 30e3);

// ---------- app lock ----------

const LOCK_ITER = 150000;
async function pinHash(pin, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: LOCK_ITER }, key, 256);
  return Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, "0")).join("");
}

let lockedOut = 0;
let hiddenAt = 0;
// After the right PIN, or a fingerprint / face (polish.js).
function unlockApp() {
  const lock = store.get("lock", null);
  $("lock").hidden = true;
  if (afterUnlock) { const f = afterUnlock; afterUnlock = null; f(); }
  if (lock) { lock.fails = 0; store.set("lock", lock); }
}
function lockNow() {
  if (!store.get("lock", null)) return;
  Polish.lockShown();
  $("lock").hidden = false;
  $("lock-pin").value = "";
  $("lock-error").textContent = "";
  setTimeout(() => $("lock-pin").focus(), 50);
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (store.get("lock", null) && hiddenAt && Date.now() - hiddenAt >= (settings.lockAfter || 0) * 1000) lockNow();
});
$("lock-form").onsubmit = async (e) => {
  e.preventDefault();
  const lock = store.get("lock", null);
  if (!lock) return ($("lock").hidden = true);
  if (Date.now() < lockedOut) return ($("lock-error").textContent = "Too many tries. Wait a moment.");
  if ((await pinHash($("lock-pin").value, lock.salt)) === lock.hash) {
    unlockApp();
    return;
  }
  lock.fails = (lock.fails || 0) + 1;
  store.set("lock", lock);
  if (lock.fails % 5 === 0) lockedOut = Date.now() + 30e3 * (lock.fails / 5);
  $("lock-error").textContent = "Wrong PIN.";
  $("lock-pin").select();
};
$("lock-btn").onclick = async () => {
  if (store.get("lock", null)) {
    if (!confirm("Turn off the app lock?")) return;
    store.remove("lock");
    Polish.lockChanged();
    $("lock-btn").textContent = "Set a PIN";
    return toast("App lock is off.");
  }
  const pin = prompt("Choose a PIN (4 to 12 digits). You'll need it to open FreeMessenger on this device:");
  if (!pin) return;
  if (!/^\d{4,12}$/.test(pin)) return toast("Use 4 to 12 digits.");
  if (prompt("Type the PIN again:") !== pin) return toast("The PINs didn't match.");
  const salt = uuid();
  store.set("lock", { salt, hash: await pinHash(pin, salt) });
  $("lock-btn").textContent = "Turn off";
  Polish.lockChanged();
  toast("App lock is on.");
};
$("set-lock-after").onchange = () => { settings.lockAfter = Number($("set-lock-after").value); store.set("settings", settings); };

// ---------- privacy and Do Not Disturb ----------

if ($("set-relays")) $("set-relays").onchange = () => {
  const list = $("set-relays").value.split(/\s+/).map((s) => s.trim()).filter((u) => /^https?:\/\//i.test(u)).slice(0, 10);
  store.set("relays.extra", list);
  toast(list.length ? "Backup relays saved. They're used if the main one is blocked." : "Backup relays cleared.");
  Relays.pick();
};
$("set-seen").onchange = async () => {
  settings.hideSeen = !$("set-seen").checked;
  store.set("settings", settings);
  if (conn && conn.ready && flags.primary) await conn.op("privacy", { hideSeen: settings.hideSeen });
  presence.clear();
  renderHeader();
};
function saveDnd() {
  settings.dnd = { on: $("set-dnd").checked, from: $("set-dnd-from").value || "22:00", to: $("set-dnd-to").value || "07:00" };
  store.set("settings", settings);
  // The service worker reads this too, so closed-app notifications are silent then.
  files.put("dnd", settings.dnd);
}
["set-dnd", "set-dnd-from", "set-dnd-to"].forEach((id) => ($(id).onchange = saveDnd));

function fillPrivacyControls() {
  $("set-seen").checked = !settings.hideSeen;
  const d = settings.dnd || { on: false, from: "22:00", to: "07:00" };
  $("set-dnd").checked = !!d.on;
  $("set-dnd-from").value = d.from;
  $("set-dnd-to").value = d.to;
  $("lock-btn").textContent = store.get("lock", null) ? "Turn off" : "Set a PIN";
  $("set-lock-after").value = String(settings.lockAfter);
}

// ---------- send options: silent, effects ----------

function openSendOptions(e) {
  e.preventDefault();
  if (!active || !$("send-text").value.trim()) return toast("Type a message first, then pick how to send it.");
  const items = [["🔕 Send without sound", () => { pendingSend = { silent: true }; submitMessage(); }]];
  for (const [k, label] of EFFECTS) items.push([`Send with ${label}`, () => { pendingSend = { effect: k }; submitMessage(); }]);
  showChatMenu(items);
}
$("send-btn").addEventListener("contextmenu", openSendOptions);
let pressTimer = null;
$("send-btn").addEventListener("touchstart", (e) => { pressTimer = setTimeout(() => openSendOptions(e), 550); }, { passive: false });
$("send-btn").addEventListener("touchend", () => clearTimeout(pressTimer));
$("send-options-btn").onclick = (e) => { e.stopPropagation(); openSendOptions(e); };

// ---------- view-once photos ----------

$("attach-once-btn").onclick = () => $("once-file").click();
$("once-file").onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f || !active) return;
  if (!/^image\//.test(f.type)) return toast("View-once works with photos.");
  sendFile(active, f, { once: true });
  toast("Sent. They can open it once. (The admin copy still applies.)");
};
$("attach-loc-btn").onclick = shareLocation;
$("saved-btn").onclick = () => { ensureChat(me.username); openChat(me.username); };

// ---------- @mention suggestions in groups ----------

function mentionSuggest() {
  const box = $("mention-list");
  const ta = $("send-text");
  const before = ta.value.slice(0, ta.selectionStart || 0);
  const m = before.match(/(^|\s)@([a-z0-9_]{0,20})$/i);
  if (!active || !isGroup(active) || !m) { box.hidden = true; return; }
  const q = m[2].toLowerCase();
  const names = (chats[active].members || []).filter((n) => n !== me.username && (n.indexOf(q) === 0 || shortName(n).toLowerCase().indexOf(q) !== -1)).slice(0, 8);
  clear(box);
  if (!names.length) { box.hidden = true; return; }
  for (const n of names) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = shortName(n) + (shortName(n) !== "@" + n ? ` (@${n})` : "");
    b.onmousedown = (e) => {
      e.preventDefault();
      const start = before.length - q.length;
      ta.value = ta.value.slice(0, start) + n + " " + ta.value.slice(ta.selectionStart);
      ta.selectionStart = ta.selectionEnd = start + n.length + 1;
      box.hidden = true;
      composerChanged();
    };
    box.appendChild(b);
  }
  box.hidden = false;
}
$("send-text").addEventListener("input", mentionSuggest);
$("send-text").addEventListener("blur", () => setTimeout(() => ($("mention-list").hidden = true), 150));

// ---------- quick replies: type / in a chat ----------

const QUICK_DEFAULT = ["On my way!", "Can't talk right now. I'll call you later.", "Sounds good 👍", "Thank you!", "Running a few minutes late, sorry!"];
const quickReplies = () => store.get("quickReplies", QUICK_DEFAULT);

function quickMatches() {
  const ta = $("send-text");
  const m = ta.value.slice(0, ta.selectionStart || 0).match(/^\/([^\n]{0,40})$/);
  if (!active || !m) return null;
  const q = m[1].toLowerCase();
  return quickReplies().filter((r) => r.toLowerCase().indexOf(q) !== -1).slice(0, 8);
}

function useQuick(text) {
  const ta = $("send-text");
  ta.value = text;
  ta.selectionStart = ta.selectionEnd = text.length;
  $("mention-list").hidden = true;
  ta.focus();
  composerChanged();
}

// Slash commands (/shrug, /me…, polish.js) first, then your quick replies.
function quickItems() {
  const list = quickMatches();
  if (!list) return null;
  const ta = $("send-text");
  const cmds = Polish.commandMatches(ta.value.slice(0, ta.selectionStart || 0));
  return cmds.map((c) => ({ label: c.label, hint: c.hint, run: () => {
    if (c.instant) { ta.value = c.insert; submitMessage(); return; }
    useQuick(c.insert);
  } })).concat(list.map((r) => ({ label: "⚡ " + r, run: () => useQuick(r) })));
}
function quickSuggest() {
  const items = quickItems();
  if (!items) return;
  const box = $("mention-list");
  clear(box);
  if (!items.length) { box.hidden = true; return; }
  for (const it of items) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = it.label;
    if (it.hint) { const h = document.createElement("small"); h.textContent = " " + it.hint; b.appendChild(h); }
    b.onmousedown = (e) => { e.preventDefault(); it.run(); };
    b.onclick = (e) => { if (e.detail === 0) it.run(); }; // Enter / remote OK
    box.appendChild(b);
  }
  box.hidden = false;
}
$("send-text").addEventListener("input", quickSuggest);
$("send-text").addEventListener("keydown", (e) => {
  if (e.key !== "Tab" || $("mention-list").hidden) return;
  const items = quickItems();
  if (!items || !items.length) return;
  e.preventDefault();
  items[0].run();
});
$("quick-btn").onclick = () => {
  $("quick-text").value = quickReplies().join("\n");
  openDialog($("quick-dialog"));
};
$("quick-cancel").onclick = () => closeDialog($("quick-dialog"));
$("quick-form").onsubmit = (e) => {
  e.preventDefault();
  const list = $("quick-text").value.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 50);
  store.set("quickReplies", list);
  closeDialog($("quick-dialog"));
  toast(list.length ? `Saved ${list.length} quick ${list.length === 1 ? "reply" : "replies"}. Type / in a chat to use them.` : "Quick replies cleared.");
};

// ---------- keyboard shortcuts ----------

function visibleChatIds() {
  return Array.from(document.querySelectorAll("#contacts li[data-id]")).map((li) => li.dataset.id);
}
const typingIn = (t) => !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
const appVisible = () => !!me && !$("app").hidden && $("lock").hidden;

// Esc with nothing open leaves the chat. Runs before the other Esc handlers
// so it can tell "nothing was open" from "Esc just closed something".
window.addEventListener("keydown", (e) => {
  if ((e.key !== "Escape" && e.key !== "Esc") || !active || !appVisible() || pickerOpen() || Adapt.openLayer() || typingIn(e.target)) return;
  if (!$("viewer").hidden || !$("chat-search-bar").hidden) return;
  closeChat();
}, true);

// Wrap the selection in the composer with formatting marks (formatText).
function wrapSelection(mark) {
  const ta = $("send-text");
  const a = ta.selectionStart, b = ta.selectionEnd;
  if (a == null) return;
  const v = ta.value, sel = v.slice(a, b);
  if (sel && sel.slice(0, mark.length) === mark && sel.slice(-mark.length) === mark && sel.length >= mark.length * 2) {
    ta.value = v.slice(0, a) + sel.slice(mark.length, sel.length - mark.length) + v.slice(b);
    ta.selectionStart = a; ta.selectionEnd = b - mark.length * 2;
  } else {
    ta.value = v.slice(0, a) + mark + sel + mark + v.slice(b);
    ta.selectionStart = a + mark.length; ta.selectionEnd = b + mark.length;
  }
  composerChanged();
}

document.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const k = (e.key || "").toLowerCase();
  if (!appVisible()) return;
  // Ctrl/⌘+K (command palette) is handled in powerups.js via openPalette.
  if (mod && k === "e" && active && !e.shiftKey && !e.altKey) {
    // First press puts the cursor in the message box, the next opens emoji.
    e.preventDefault();
    if (document.activeElement === $("send-text") || $("send-text").disabled) toggleEmoji(); else $("send-text").focus();
    return;
  }
  // Ctrl+N works in the installed app; browser tabs keep Ctrl+N for a new window, so Alt+N too.
  if (((mod && !e.altKey) || (e.altKey && !mod)) && k === "n" && !e.shiftKey) { e.preventDefault(); newChat(); return; }
  if (mod && k === "f" && !e.shiftKey && !e.altKey && active && !$("convo").hidden) {
    e.preventDefault();
    $("chat-search-bar").hidden = false;
    $("chat-search").focus();
    $("chat-search").select();
    return;
  }
  if (mod && e.target === $("send-text") && !e.altKey) {
    const mark = !e.shiftKey && k === "b" ? "**" : !e.shiftKey && k === "i" ? "_" : e.shiftKey && k === "x" ? "~" : null;
    if (mark) { e.preventDefault(); wrapSelection(mark); return; }
  }
  if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    if (e.defaultPrevented) return; // powerups.js already moved
    const ids = visibleChatIds();
    if (!ids.length) return;
    e.preventDefault();
    const i = ids.indexOf(active);
    const next = e.key === "ArrowDown" ? ids[Math.min(ids.length - 1, i + 1)] : ids[Math.max(0, i === -1 ? 0 : i - 1)];
    if (next) openChat(next);
  }
});

// ---------- command palette (Ctrl/⌘+K) ----------

function markAllRead() {
  for (const id of Object.keys(chats)) { chats[id].unread = 0; chats[id].markedUnread = false; chats[id].mentioned = false; }
  saveChats();
  renderChats();
  updateTitle();
  toast("All chats marked as read.");
}

function openPalette() {
  if (!appVisible()) return false;
  if (pickerOpen()) return true;
  const shown = (id) => $(id) && !$(id).hidden;
  const click = (id) => () => $(id).click();
  const dark = settings.theme === "dark" || (settings.theme === "system" && !!window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches);
  const setFilter = (f) => () => { chatFilter = f; showArchived = false; if (document.body.classList.contains("in-convo")) closeChat(); renderChats(); };
  const actions = [
    { label: "New chat", icon: "✏️", key: "Alt+N", keywords: ["message", "username", "start", "contact"], run: newChat },
    { label: "New group", icon: "👥", keywords: ["create"], run: () => openGroupDialog(null) },
    { label: "New broadcast list", icon: "📢", run: () => openGroupDialog(null, "broadcast") },
    { label: "Saved messages", icon: "⭐", keywords: ["notes", "self"], run: () => { ensureChat(me.username); openChat(me.username); } },
    { label: "Starred messages", icon: "🌟", run: showStarred },
    { label: "Read later", icon: "🔖", key: "Alt+L", keywords: ["bookmarks", "reminders", "saved for later"], run: () => Tools.openLater() },
    { label: "Storage and downloaded files", icon: "💾", keywords: ["space", "cache", "free up", "disk", "media"], run: () => Tools.openStorage() },
    { label: "Call history", icon: "📞", keywords: ["calls", "missed"], run: showCalls },
    { label: "Settings", icon: "⚙️", keywords: ["preferences", "options", "privacy", "notifications"], run: openSettings },
    { label: dark ? "Switch to light theme" : "Switch to dark theme", icon: dark ? "☀️" : "🌙", keywords: ["theme", "dark mode", "light mode"], run: () => {
      settings.theme = dark ? "light" : "dark"; store.set("settings", settings); applySettings();
    } },
    { label: "My profile", icon: "🙂", keywords: ["picture", "status", "name"], run: () => openProfile(me.username) },
    { label: "Share my link", icon: "🔗", keywords: ["invite"], run: click("share-btn") },
    { label: "My QR code / scan", icon: "🔳", run: click("qr-btn") },
    { label: "Post a story", icon: "📸", run: () => Stories.compose() },
    { label: "Locked chats", icon: "🔒", run: click("locked-btn") },
    { label: "VR & Loft", icon: "🥽", run: click("vr-btn") },
    { label: "My services", icon: "🖥️", run: click("services-btn") },
    shown("admin-btn") && { label: "Admin panel", icon: "🛡️", run: click("admin-btn") },
    shown("browser-btn") && { label: "Web viewer", icon: "🌐", run: click("browser-btn") },
    { label: "Install FreeMessenger", icon: "📲", keywords: ["get the app", "download", "android", "iphone", "desktop", "home screen"], run: () => Push.install() },
    { label: "Download backup", icon: "💾", keywords: ["export", "account", "save"], run: downloadBackup },
    window.FreeCoreLauncher && { label: "Free apps", icon: "🧩", hint: "Switch to FreeMusic, FreeMaps, FreeVideo…", keywords: ["switcher", "suite", "freecore"], run: () => window.FreeCoreLauncher.open() },
    { label: "Mark all chats as read", icon: "✔️", run: markAllRead },
    { label: "Waiting on this device" + (Everyday.heldCount() ? ` (${Everyday.heldCount()})` : ""), icon: "⏰", keywords: ["scheduled", "undo send", "later", "outbox"], run: () => Everyday.showHeld() },
    { label: "New folder", icon: "📁", keywords: ["filter", "tab", "category"], run: () => editFolder(null) },
    { label: "Show all chats", icon: "💬", keywords: ["filter"], run: setFilter("all") },
    { label: "Show unread chats", icon: "🔵", keywords: ["filter"], run: setFilter("unread") },
    { label: "Show groups", icon: "👥", keywords: ["filter"], run: setFilter("groups") },
    { label: "Show people", icon: "👤", keywords: ["filter", "direct"], run: setFilter("people") },
    { label: "Keyboard shortcuts", icon: "⌨️", key: "?", keywords: ["help", "keys"], run: () => Powerups.showShortcuts() },
  ].concat(Folders.list().map((f) => ({ label: "Folder: " + f.name, icon: "📁", keywords: ["filter"], run: setFilter("f:" + f.id) })));
  if (active && !$("convo").hidden) {
    actions.unshift(
      { label: "Search in this chat", icon: "🔍", key: "Ctrl+F", run: () => { $("chat-search-bar").hidden = false; $("chat-search").focus(); } },
      { label: "Photos, files and links in this chat", icon: "🖼️", key: "Alt+G", keywords: ["media", "gallery", "shared", "voice", "videos"], run: () => openMedia(active) },
      { label: "Export this chat", icon: "📤", key: "Alt+E", keywords: ["save", "download", "html", "text", "backup"], run: () => Tools.exportChat(active) },
      { label: "Jump to a date in this chat", icon: "📅", run: () => jumpToDate(active) },
      { label: "Select messages", icon: "☑️", key: "Alt+X", keywords: ["pick", "several", "multiple", "copy", "forward", "delete"], run: () => Everyday.startPicking(active) },
      { label: "Mentions of you in this chat", icon: "@", key: "Alt+M", keywords: ["mention", "alert words", "tagged"], run: () => Everyday.showMentions(active) },
      { label: "Chat stats", icon: "📊", key: "Alt+I", keywords: ["statistics", "count", "who"], run: () => Everyday.showStats(active) });
  }
  openPicker({
    title: "Go to…",
    placeholder: "Search chats and actions",
    items: (q) => {
      const ids = Object.keys(chats).filter((id) => (chats[id].last || chats[id].draft || id === active) && !!chats[id].locked === showLocked)
        .sort((a, b) => (chats[b].last || 0) - (chats[a].last || 0));
      const chatItems = ids.map((id) => ({ label: chatTitle(id), hint: chats[id].preview || "", keywords: [id, chats[id].nickname || ""], avatar: (el) => fillAvatar(el, id), run: () => openChat(id) }));
      // No query: a few recent chats first, then every action, then the rest of the chats.
      const list = q ? chatItems.concat(actions.filter(Boolean)) : chatItems.slice(0, 6).concat(actions.filter(Boolean), chatItems.slice(6));
      if (q) {
        const name = q.trim().toLowerCase().replace(/^@/, "");
        if (USERNAME.test(name) && name !== me.username && !chats[name]) list.push({ label: "Message @" + name, icon: "＋", always: true, run: () => openContact(name) });
        list.push({ label: "Search all messages for “" + q + "”", icon: "🔍", always: true, run: (text) => { if (document.body.classList.contains("in-convo")) closeChat(); $("search").value = text; runSearch(); $("search").focus(); } });
      }
      return list;
    },
  });
  return true;
}

// ---------- games ----------

function playMove(id, mid, cell) {
  const m = findMessage(id, mid);
  if (!m || !m.game) return;
  const next = Games.move(m.game, me.username, cell);
  if (!next) return;
  patchMessage(id, mid, { game: next });
  sendControlToChat(id, { kind: "game-move", mid, cell });
}

function startGame() {
  if (!active) return;
  setTimeout(() => showChatMenu(Games.GAMES.map(([type, label]) => [label, () => sendSpecial(active, { game: Games.newGame(type, me.username) })])), 0);
}

// ---------- contact cards ----------

function contactCard(u) {
  const box = document.createElement("div");
  box.className = "contact-card";
  const av = document.createElement("span");
  av.className = "avatar";
  fillAvatar(av, u);
  const info = document.createElement("span");
  const name = document.createElement("strong");
  name.textContent = shortName(u);
  const handle = document.createElement("small");
  handle.textContent = "@" + u;
  info.append(name, handle);
  const b = document.createElement("button");
  b.className = "ghost small";
  b.textContent = u === me.username ? "That's you" : "Message";
  b.onclick = (e) => { e.stopPropagation(); if (u !== me.username) openContact(u); };
  box.append(av, info, b);
  return box;
}

async function shareContact() {
  if (!active) return;
  const u = (prompt("Share which username? (Type it, e.g. @sam)") || "").trim().toLowerCase().replace(/^@/, "");
  if (!u) return;
  if (!USERNAME.test(u)) return toast("That isn't a valid username.");
  try { await getKey(u); } catch { return toast(`Nobody is called @${u}.`); }
  sendSpecial(active, { card: { u } });
}

// ---------- reminders, message info, dates, export ----------

function remindMenu(id, m) {
  const at = (h, mins, tomorrow) => { const d = new Date(); if (tomorrow) d.setDate(d.getDate() + 1); d.setHours(h, mins, 0, 0); return d.getTime(); };
  const choices = [
    ["In 20 minutes", Date.now() + 20 * 60e3],
    ["In 1 hour", Date.now() + 3600e3],
    ["In 3 hours", Date.now() + 3 * 3600e3],
    ["Tonight at 8 PM", at(20, 0, Date.now() > at(19, 50))],
    ["Tomorrow at 9 AM", at(9, 0, true)],
    ["Pick a time…", 0],
  ];
  const go = (when) => {
    // Without the home server, remind on this device instead (while the app is open).
    if (!Relays.onPrimary()) return Tools.remindHere(id, m, when);
    const what = m.text ? m.text.slice(0, 300) : previewText(m);
    ensureChat(me.username);
    sendSpecial(me.username, { text: `⏰ Reminder from ${chatTitle(id)}${m.from && !m.mine ? ` (${shortName(m.from)})` : ""}:\n${what}`, at: when, ts: when });
    toast(`I'll remind you ${new Date(when).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })} in Saved messages.`);
  };
  const menuItems = choices.map(([label, when]) => [label, () => {
    if (when) return go(when);
    const raw = prompt("When? (for example 2026-12-24 18:30)", new Date(Date.now() + 86400e3).toISOString().slice(0, 16).replace("T", " "));
    const t = raw && new Date(raw.replace(" ", "T")).getTime();
    if (!t || t < Date.now() + 60e3) return toast("Pick a time at least a minute from now.");
    go(t);
  }]);
  // The message menu is gone by now, so show the choices in the chat menu
  // (after this click finishes, or the click would close it again).
  setTimeout(() => showChatMenu(menuItems), 0);
}

function messageInfo(id, m) {
  const list = $("info-list");
  clear(list);
  const add = (label, value) => {
    const row = document.createElement("div");
    row.className = "info-row";
    const a = document.createElement("span");
    a.textContent = label;
    const b = document.createElement("strong");
    b.textContent = value;
    row.append(a, b);
    list.appendChild(row);
  };
  add("Sent", new Date(m.ts).toLocaleString());
  if (isGroup(id)) {
    const by = m.readBy || {};
    for (const n of recipients(id)) add(shortName(n), by[n] === "read" ? "✓✓ Read" : by[n] === "delivered" ? "✓ Delivered" : "Not yet");
  } else {
    add("Status", statusLabel(m) || "—");
  }
  openDialog($("info-dialog"));
}
$("info-close").onclick = () => closeDialog($("info-dialog"));

// A date picker (it was a typed YYYY-MM-DD prompt, hard on phones and TVs).
function jumpToDate(id) {
  const list = loadChat(id);
  const first = list.find((x) => !x.system);
  Quality.pickDate(first && first.ts, (t) => {
    const m = loadChat(id).find((x) => x.ts >= t);
    if (!m) return toast("No messages from then or later.");
    if (active !== id) openChat(id, { highlight: m.mid }); else jumpTo(m.mid);
  });
}

// ---------- group photo and description ----------

function editGroupInfo(id) {
  const c = chats[id];
  return [
    ["Change the photo", () => $("group-photo-file").click()],
    ["Remove the photo", () => { updateGroup(id, { photo: undefined }); systemMessage(id, "You removed the group photo"); }],
    ["Edit the description", () => {
      const d = prompt("Group description (everyone sees it):", c.desc || "");
      if (d === null) return;
      updateGroup(id, { desc: d.trim().slice(0, 500) });
      systemMessage(id, "You changed the group description");
    }],
  ];
}
$("group-photo-file").onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f || !active || !isGroup(active)) return;
  try {
    const photo = await Look.squareDataUrl(f, 256, 60000);
    updateGroup(active, { photo });
    systemMessage(active, "You changed the group photo");
  } catch (err) {
    toast(err.message);
  }
};

// ---------- locked chats ----------

let afterUnlock = null;
$("locked-btn").onclick = () => {
  if (!store.get("lock", null)) return toast("Set an app lock PIN first (Settings → App lock), then lock chats from their ⋮ menu.");
  afterUnlock = () => { showLocked = true; showArchived = false; renderChats(); };
  lockNow();
};

// ---------- chat filters ----------

// Built-in filters plus the user's folders (folders.js); tap the selected
// folder again to edit it, "＋" makes a new one.
$("chat-filters").onclick = (e) => {
  const b = e.target.closest && e.target.closest("button");
  if (!b) return;
  if (b.classList.contains("folder-add")) return editFolder(null);
  if (b.dataset.folder && chatFilter === b.dataset.f) return editFolder(Folders.get(b.dataset.folder));
  if (b.dataset.f) { chatFilter = b.dataset.f; renderChats(); }
};

// ---------- QR code ----------

$("qr-btn").onclick = () => {
  const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  const link = (local ? location.origin + location.pathname : SITE_URL) + "#" + me.username;
  Extras.drawQr($("qr-code"), link);
  $("qr-link").textContent = link;
  openDialog($("qr-dialog"));
};
$("qr-close").onclick = () => { Extras.stopScan(); closeDialog($("qr-dialog")); };
$("qr-scan").onclick = () => Extras.scanQr((text) => {
  closeDialog($("qr-dialog"));
  const m = String(text).match(/#([a-z0-9_]{3,20})$/i) || String(text).match(/^@?([a-z0-9_]{3,20})$/i);
  if (m) openContact(m[1].toLowerCase()); else toast("That code isn't a FreeMessenger link.");
}, toast);

// ---------- doodles and video messages ----------

Extras.initDoodle();
Extras.initVideoNote();
$("attach-doodle-btn").onclick = () => { if (active) Extras.openDoodle((file) => sendFile(active, file)); };
$("attach-vnote-btn").onclick = () => { if (active) Extras.startVideoNote((file, duration) => sendFile(active, file, { vnote: true, duration }), toast); };
$("attach-game-btn").onclick = startGame;
$("attach-contact-btn").onclick = shareContact;
$("story-btn").onclick = () => Stories.compose();
$("broadcast-btn").onclick = () => openGroupDialog(null, "broadcast");

// ---------- big files (over 10 MB, up to 10 GB) ----------

const bigState = new Map(); // file id on the server -> "Uploading 40%" / "Downloading 12%"

function showBigState(id, mid, bid, text) {
  if (text) bigState.set(bid, text); else bigState.delete(bid);
  const m = findMessage(id, mid);
  if (m && active === id) rerenderMessage(id, m);
}

async function sendBigFile(id, file, extra = {}) {
  if (file.size > BigFile.MAX_BIG) return toast("Files can be up to 10 GB.");
  if (!BigFile.supported()) return toast("Files over 10 MB need a newer browser.");
  if (!conn || !conn.ready || !Relays.onPrimary()) return toast("Files over 10 MB go through the home server, which isn't reachable right now. Smaller files still work.");
  let prep;
  try {
    prep = await BigFile.prepare(conn, file.size);
  } catch (e) {
    return toast(e.message);
  }
  const fid = uuid();
  const inline = file.size <= BigFile.INLINE_MAX;
  if (inline) await files.put(fid, file);
  const m = newOutgoing(id, {
    text: extra.caption || "",
    file: { fid, name: file.name || "file", type: file.type || "application/octet-stream", size: file.size, n: prep.big.chunks, big: prep.big, ready: inline },
  });
  if (extra.fwd) { m.fwd = true; delete m.reply; }
  if (!extra.fwd) clearDraft();
  addMessage(id, m);
  // The message goes out right away; people can download while this uploads.
  deliver(id, m);
  const bid = prep.big.bid;
  let last = 0;
  try {
    await BigFile.upload({
      conn, base: Relays.get(), file, prep,
      onProgress: (p) => {
        if (Date.now() - last < 500 && p < 1) return;
        last = Date.now();
        if (inline) showSendProgress(m.mid, p);
        else showBigState(id, m.mid, bid, `Uploading ${Math.round(p * 100)}%`);
      },
    });
    showBigState(id, m.mid, bid, null);
    toast(`"${m.file.name}" is uploaded. The server keeps it for ${bigKeepText()}.`);
  } catch (e) {
    showBigState(id, m.mid, bid, null);
    patchMessage(id, m.mid, { failed: true });
    toast(`"${m.file.name}" didn't finish uploading: ${e.message}`);
  }
}

const bigKeepText = () => "a few minutes unless people download it";

const bigBusy = new Set();
async function fetchBig(id, mid, userAsked) {
  const m = findMessage(id, mid);
  if (!m || !m.file || !m.file.big || m.file.ready || bigBusy.has(m.file.big.bid)) return;
  if (!conn || !conn.ready || !Relays.onPrimary()) {
    if (userAsked) toast("Big files come from the home server, which isn't reachable right now.");
    return;
  }
  const f = m.file;
  bigBusy.add(f.big.bid);
  let last = 0;
  const progress = (p) => {
    if (Date.now() - last < 500 && p < 1) return;
    last = Date.now();
    showBigState(id, mid, f.big.bid, `Downloading ${Math.round(p * 100)}%`);
  };
  try {
    if (f.size <= BigFile.INLINE_MAX) {
      const blob = await checkedPicture(await BigFile.fetchAll({ conn, base: Relays.get(), big: f.big, type: f.type, onProgress: progress }));
      await files.put(f.fid, blob);
      bigState.delete(f.big.bid);
      patchMessage(id, mid, { file: fileReady(f, blob) });
    } else {
      const how = await BigFile.save({ conn, base: Relays.get(), big: f.big, name: f.name, type: f.type, onProgress: progress });
      bigState.delete(f.big.bid);
      if (how === "streaming") toast("Downloading — your browser shows the progress.");
      else if (how === "saved") toast(`Saved "${f.name}".`);
      rerenderMessage(id, findMessage(id, mid));
    }
  } catch (e) {
    bigState.delete(f.big.bid);
    if (/expired/.test(e.message)) patchMessage(id, mid, { file: Object.assign({}, f, { expired: true }) });
    else rerenderMessage(id, findMessage(id, mid));
    if (userAsked || !/expired/.test(e.message)) toast(e.message);
  } finally {
    bigBusy.delete(f.big.bid);
  }
}

// Files that arrived while the home server wasn't reachable: try again once it is.
function fetchPendingBig() {
  for (const id of Object.keys(chats)) {
    for (const m of loadChat(id).slice(-50)) {
      if (m.file && m.file.big && !m.file.ready && !m.file.expired && !m.mine && m.file.size <= BigFile.INLINE_MAX) fetchBig(id, m.mid, false);
    }
  }
}

// ---------- someone wants the admin panel (shown to the owner) ----------

function showAdminRequest(ev) {
  const box = $("announce");
  // The same request can arrive twice (the app's connection and the admin panel's sealed answers).
  if (!ev || typeof ev.rid !== "string" || [...box.querySelectorAll(".admin-request")].some((x) => x.dataset.rid === ev.rid)) return;
  const item = document.createElement("div");
  item.className = "announce-item admin-request";
  item.dataset.rid = ev.rid;
  const title = document.createElement("strong");
  title.textContent = "🔐 Admin access request";
  const text = document.createElement("p");
  text.textContent = `@${ev.user} · ${ev.device} · IP ${ev.ip || "?"}. If you don't approve it within 10 minutes, that browser is banned.`;
  const row = document.createElement("div");
  row.className = "row";
  const yes = document.createElement("button");
  yes.className = "primary small";
  yes.textContent = "Approve";
  const no = document.createElement("button");
  no.className = "ghost small danger-text";
  no.textContent = "Ban";
  const done = () => { item.remove(); box.hidden = !box.children.length; };
  // Stays up until the answer gets through (a strict network can drop it), and one tap at a time.
  const answer = async (approve) => {
    if (yes.disabled) return;
    yes.disabled = no.disabled = true;
    try {
      if (await Admin.decide(ev.rid, approve)) done();
    } finally {
      yes.disabled = no.disabled = false;
    }
  };
  yes.onclick = () => answer(true);
  no.onclick = () => answer(false);
  row.append(no, yes);
  item.append(title, text, row);
  box.appendChild(item);
  box.hidden = false;
  playTone("bell");
  if (document.hidden) Push.showLocal("Admin access request", `@${ev.user} · ${ev.device}`, null, true);
}

// ---------- start ----------
//
// Last in the file on purpose: start() and everything it calls may use any
// top-level let/const above, which only exist once their line has run
// (tests/startup-order.test.mjs checks this).
if (me) {
  start();
} else {
  $("welcome").hidden = false;
  const hash = location.hash.slice(1).toLowerCase();
  if (USERNAME.test(hash)) $("invite-note").textContent = `@${hash} invited you. Pick a username to message them.`;
  // Nobody is signed in here: the Free apps shouldn't show an old unread count.
  try { if (localStorage.getItem(Fc.BRIDGE_KEY) != null) fcBridge.clear(); } catch {}
  fcSync.endAll();
  // Shared from another app before signing in: keep it for after.
  if (rememberShare(new URLSearchParams(location.search))) {
    $("invite-note").textContent = "Sign in or create an account, then pick who to send your shared text to.";
    const keep = location.search.slice(1).split("&").filter((kv) => kv && !/^(share|card|to|title|text|url)=/.test(kv)).join("&");
    history.replaceState(null, "", location.pathname + (keep ? "?" + keep : "") + location.hash);
  }
  // Sign-ups may need an invite code or the admin's approval.
  Relays.pick().then(() => api("/api/signup")).then((r) => {
    const code = new URLSearchParams(location.search).get("invite");
    $("signup-invite-row").hidden = r.mode !== "invite";
    if (code) $("signup-invite").value = code;
    $("signup-mode-note").textContent = r.mode === "approval" ? "New accounts are checked by the admin before they can send messages."
      : r.mode === "closed" ? "Sign-ups are closed right now." : r.mode === "invite" ? "You need an invite code to sign up." : "";
  }).catch(() => {});
}
