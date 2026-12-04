// Round five: everyday messaging tools, all on this device:
//
//   - pick several messages at once (copy, forward, star, save as text,
//     delete for me)
//   - undo send: your message waits a few seconds before it leaves, with an
//     Undo button (off unless you turn it on)
//   - schedule a message from this device when the home server can't do it
//     (clearly marked: FreeMessenger has to stay open in this tab)
//   - see every reply to a message, and every message that mentions you
//   - alert words: get notified when someone writes them, even in muted chats
//   - chat stats: who wrote how much, busiest day, favourite emoji
//   - blur photos and videos in chats until you tap them
//
// Nothing here talks to the relay or any other server, and nothing new is
// sent: a held or device-scheduled message leaves exactly like any other
// message once it's released. State lives in the app's own "fm."
// localStorage keys. The app hands in what it needs through init(ctx), so
// this file never reaches into app.js's variables.

import { store } from "./store.js";
import { clear, openDialog, closeDialog, copyText } from "./compat.js";
import * as L from "./logic.js";

const $ = (id) => document.getElementById(id);
let ctx = null;
const S = () => ctx.settings;
const saveSettings = () => store.set("settings", ctx.settings);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}

function makeDialog(cls, title) {
  const d = document.createElement("dialog");
  d.className = "polish-dialog " + (cls || "");
  d.setAttribute("aria-label", title);
  d.appendChild(el("h2", "", title));
  const body = el("div", "polish-body");
  d.appendChild(body);
  const row = el("div", "row");
  d.appendChild(row);
  let finished = false;
  const close = () => {
    if (finished) return;
    finished = true;
    try { closeDialog(d); } catch (e) {}
    if (d.parentNode) d.parentNode.removeChild(d);
  };
  d.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
  d.addEventListener("close", close);
  d.addEventListener("click", (e) => e.stopPropagation());
  const button = (label, cls2, fn) => {
    const b = el("button", cls2 || "ghost", label);
    b.type = "button";
    b.onclick = () => (fn ? fn() : close());
    row.appendChild(b);
    return b;
  };
  const show = () => {
    document.body.appendChild(d);
    openDialog(d);
    setTimeout(() => { const f = d.querySelector(".msg-list-row, button.primary, button"); if (f) try { f.focus(); } catch (e) {} }, 30);
  };
  return { d, body, button, close, show };
}

const when = (ts) => new Date(ts).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const whoSaid = (id, m) => (m.mine ? "You" : ctx.shortName(m.from || id));

// A list of messages in a dialog; picking one opens the chat there.
function messageListDialog(title, id, msgs, emptyText) {
  const dlg = makeDialog("msg-list-dialog", title);
  const box = el("div", "msg-list");
  box.setAttribute("role", "list");
  dlg.body.appendChild(box);
  if (!msgs.length) box.appendChild(el("p", "hint", emptyText));
  msgs.forEach((m) => {
    const row = el("button", "msg-list-row");
    row.type = "button";
    row.setAttribute("role", "listitem");
    const head = el("span", "msg-list-head");
    head.appendChild(el("strong", "", whoSaid(id, m)));
    head.appendChild(el("small", "", " · " + when(m.ts)));
    row.appendChild(head);
    const t = el("span", "msg-list-text", (ctx.previewText(m) || "").slice(0, 240));
    t.dir = "auto";
    row.appendChild(t);
    row.setAttribute("aria-label", `${whoSaid(id, m)}, ${when(m.ts)}: ${(ctx.previewText(m) || "").slice(0, 240)}. Go to this message`);
    row.onclick = () => { dlg.close(); ctx.openAt(id, m.mid); };
    box.appendChild(row);
  });
  if (msgs.length > 1) dlg.body.insertBefore(el("p", "fine tight", msgs.length + " messages, newest first. Pick one to go to it."), box);
  dlg.button("Close", "primary");
  dlg.show();
}

// ---------- replies and mentions ----------

export function repliesTo(id, mid) {
  return ctx.loadChat(id).filter((m) => m.reply && m.reply.mid === mid && !m.deleted && !m.system);
}

export function showReplies(id, mid) {
  const list = repliesTo(id, mid).reverse();
  messageListDialog("💬 Replies", id, list, "No replies to this message yet.");
}

const alertWords = () => L.parseAlertWords(S().alertWords);
let alertRe = null, alertSrc = null;
// True when the text holds one of your alert words (whole words, any case).
export function alertHit(text) {
  if (!text || !ctx) return false;
  const src = S().alertWords || "";
  if (src !== alertSrc) { alertSrc = src; alertRe = L.alertRegex(src); }
  return !!alertRe && alertRe.test(text);
}

// The same rule as the highlighted @name in a message (logic.js): not inside
// an email address, not the start of a longer name.
let meRe = null, meFor = null;
export function mentionsMe(m) {
  const me = ctx.me();
  if (!me || m.mine || m.system || m.deleted || !m.text) return false;
  if (meFor !== me.username) { meFor = me.username; meRe = L.mentionRegex(me.username); }
  return meRe.test(m.text) || alertHit(m.text);
}

export function showMentions(id) {
  const list = ctx.loadChat(id).filter(mentionsMe).reverse().slice(0, 300);
  const words = alertWords();
  messageListDialog("@ Mentions of you", id, list,
    "Nobody has mentioned you here yet." + (words.length ? "" : " Tip: add alert words in Settings to find those too."));
}

// ---------- chat stats ----------

// Emoji are counted as people see them (logic.js emojiList), flags and
// keycaps too. Browsers without Unicode property escapes skip the counts.

export function showStats(id) {
  const msgs = ctx.loadChat(id).filter((m) => !m.system && !m.deleted);
  const dlg = makeDialog("stats-dialog", "📊 Chat stats");
  if (!msgs.length) {
    dlg.body.appendChild(el("p", "hint", "Nothing to count yet."));
    dlg.button("Close", "primary");
    return dlg.show();
  }
  // No built-in keys: a name or reaction like "constructor" counts like any other.
  const by = Object.create(null), days = Object.create(null), emo = Object.create(null);
  let photos = 0, videos = 0, voice = 0, filesN = 0, links = 0, words = 0;
  msgs.forEach((m) => {
    const who = whoSaid(id, m);
    by[who] = (by[who] || 0) + 1;
    const d = new Date(m.ts).toDateString();
    days[d] = (days[d] || 0) + 1;
    if (m.file) {
      if (m.file.voice) voice++;
      else if (/^image\//.test(m.file.type || "") && !m.file.sticker) photos++;
      else if (/^video\//.test(m.file.type || "")) videos++;
      else if (!m.file.sticker) filesN++;
    }
    if (m.text) {
      links += L.countLinks(m.text);
      words += m.text.split(/\s+/).filter(Boolean).length;
      L.emojiList(m.text).forEach((e) => { emo[e] = (emo[e] || 0) + 1; });
    }
    if (m.reactions) Object.keys(m.reactions).forEach((u) => { const e = m.reactions[u]; if (e) emo[e] = (emo[e] || 0) + 1; });
  });
  // Saved order isn't always time order (imported history, scheduled sends).
  let first = msgs[0].ts, last = first;
  msgs.forEach((m) => { if (m.ts < first) first = m.ts; if (m.ts > last) last = m.ts; });
  const spanDays = L.daySpan(first, last);
  const busiest = Object.keys(days).sort((a, b) => days[b] - days[a])[0];
  const facts = el("dl", "stats-facts");
  const fact = (k, v) => { facts.appendChild(el("dt", "", k)); facts.appendChild(el("dd", "", v)); };
  fact("Messages saved here", msgs.length.toLocaleString());
  fact("Since", new Date(first).toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" }));
  fact("Per day, on average", (msgs.length / spanDays).toFixed(1));
  fact("Busiest day", new Date(busiest).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" }) + " (" + days[busiest] + ")");
  fact("Words", words.toLocaleString());
  const media = [[photos, "photo"], [videos, "video"], [voice, "voice message"], [filesN, "file"], [links, "link"]].filter((x) => x[0]).map((x) => x[0] + " " + x[1] + (x[0] === 1 ? "" : "s"));
  if (media.length) fact("Shared", media.join(", "));
  dlg.body.appendChild(facts);
  const people = Object.keys(by).sort((a, b) => by[b] - by[a]).slice(0, 12);
  {
    dlg.body.appendChild(el("h3", "settings-head", "Who wrote most"));
    const bars = el("div", "stats-bars");
    const top = by[people[0]];
    people.forEach((p) => {
      const row = el("div", "stats-bar");
      row.appendChild(el("span", "stats-name", p));
      const track = el("span", "stats-track");
      track.setAttribute("aria-hidden", "true");
      const fill = el("span", "stats-fill");
      fill.style.width = Math.max(3, Math.round((by[p] / top) * 100)) + "%";
      track.appendChild(fill);
      row.appendChild(track);
      row.appendChild(el("span", "stats-num", by[p] + " (" + Math.round((by[p] / msgs.length) * 100) + "%)"));
      bars.appendChild(row);
    });
    dlg.body.appendChild(bars);
  }
  const topEmoji = Object.keys(emo).sort((a, b) => emo[b] - emo[a]).slice(0, 8);
  if (topEmoji.length) {
    dlg.body.appendChild(el("h3", "settings-head", "Favourite emoji and reactions"));
    dlg.body.appendChild(el("p", "stats-emoji", topEmoji.map((e) => e + " " + emo[e]).join("   ")));
  }
  dlg.body.appendChild(el("p", "fine", "Counted on this device from the messages saved in this browser."));
  dlg.button("Close", "primary");
  dlg.show();
}

// ---------- holding messages: undo send and scheduling on this device ----------
//
// A held message is saved in the chat with status "held" and isn't sent until
// it's released. "fm.held" lists them, so nothing has to scan every chat:
//   { id, mid, at, local }   local: scheduled on this device (else undo send)
// Releasing re-reads the message and flips it to "sending" first. Two open
// tabs used to be able to read "held" at the same moment and both send it:
// now the release (and Undo) runs under a lock shared by the tabs (Web Locks,
// where the browser has them; logic.js exclusive), held a moment longer so
// the other tab sees the new state. The rules for when a message goes are in
// logic.js heldAction (tests/held.test.mjs).

const HELD = "held";
const HOLD_LOCK_MS = 2000;
const held = () => L.cleanHeld(store.get(HELD, []));
const saveHeld = (l) => store.set(HELD, l.slice(-500));
const locks = () => (typeof navigator !== "undefined" && navigator.locks) || null;
const lockName = (mid) => "fm-held-" + mid;

// Holds made in this tab. Only these go early when this tab closes (another
// open tab's Undo time is left alone), and one that another tab's save of the
// list dropped (both saved it at once) is put back instead of being stuck.
const ownHolds = new Map(); // mid -> entry

function dropHeld(id, mid) {
  ownHolds.delete(mid);
  saveHeld(L.withoutHeld(store.get(HELD, []), id, mid));
}

export const undoSeconds = () => L.undoSeconds(S());

// Called by the app after it saved a held message.
export function hold(id, m) {
  const l = L.withHeld(store.get(HELD, []), id, m);
  saveHeld(l);
  ownHolds.set(m.mid, l[l.length - 1]);
  if (!m.localAt) {
    paintUndo();
    // The chip's countdown isn't read out every second; this is said once.
    const secs = Math.max(1, Math.round((m.holdUntil - Date.now()) / 1000));
    const keyName = /Mac|iPhone|iPad/.test(navigator.platform || "") ? "Command Z" : "Control Z";
    ctx.announce("Sending in " + secs + " seconds. To take it back, use Undo, or " + keyName + " in the empty message box.");
  }
  tick();
}

function release(x) {
  dropHeld(x.id, x.mid);
  L.exclusive(locks(), lockName(x.mid), () => ctx.release(x.id, x.mid), HOLD_LOCK_MS);
  paintUndo();
}

export function sendNow(id, mid) { release({ id, mid }); }

// Takes a held message back: it was never sent, so it's just removed here.
export function undo(id, mid) {
  return L.exclusive(locks(), lockName(mid), () => undoNow(id, mid), 0).then((ran) => {
    if (!ran) ctx.toast("Too late: it's already on its way.");
    return ran;
  });
}

function undoNow(id, mid) {
  const m = ctx.findMessage(id, mid);
  dropHeld(id, mid);
  paintUndo();
  if (!m || m.status !== "held") return ctx.toast("Too late: it's already on its way.");
  ctx.deleteForMe(id, mid);
  if (ctx.putBack(id, m)) return ctx.toast("Not sent. Your message is back in the box.");
  if (!m.text) return ctx.toast("Not sent.");
  copyText(m.text).then(() => ctx.toast("Not sent. Its text is copied, so you can paste it."), () => ctx.toast("Not sent."));
}

function cancelHeld(id, mid) {
  return L.exclusive(locks(), lockName(mid), () => {
    const m = ctx.findMessage(id, mid);
    dropHeld(id, mid);
    if (!m || m.status !== "held") return ctx.toast("Too late: it's already on its way.");
    ctx.deleteForMe(id, mid);
    ctx.toast("Scheduled message cancelled. Nothing was sent.");
  }, 0).then((ran) => { if (!ran) ctx.toast("Too late: it's already on its way."); });
}

// A chat changed its id (the other person renamed their account).
export function renameChat(from, to) {
  saveHeld(L.renameHeld(store.get(HELD, []), from, to));
  ownHolds.forEach((x) => { if (x.id === from) x.id = to; });
}

export function heldLabel(m) {
  if (m.localAt) {
    if (m.missed) return "⚠️ Not sent: FreeMessenger was closed at " + when(m.localAt) + ". Tap for Send now";
    return "⏰ Sends at " + when(m.localAt) + " from this device (keep FreeMessenger open)";
  }
  return "Sending in a moment… (Undo)";
}

// Extra message-menu items for a held message.
export function heldMenu(id, m) {
  if (m.status !== "held" || !m.mine) return [];
  if (m.localAt) return [
    ["📤 Send now", () => sendNow(id, m.mid)],
    ["🗑 Cancel this scheduled message", () => cancelHeld(id, m.mid), "danger-text"],
  ];
  return [["↩️ Undo send", () => undo(id, m.mid)], ["📤 Send now", () => sendNow(id, m.mid)]];
}

let warnedMissed = {};
function tick() {
  if (!ctx || !ctx.me()) return;
  const now = Date.now();
  let list = held();
  const lost = [];
  ownHolds.forEach((x, mid) => { if (!list.some((y) => y.mid === mid)) lost.push(x); });
  if (lost.length) { list = list.concat(lost); saveHeld(list); }
  let missed = 0;
  list.forEach((x) => {
    const m = ctx.findMessage(x.id, x.mid);
    const act = L.heldAction(x, m, now);
    if (act === "drop") dropHeld(x.id, x.mid);
    else if (act === "release") release(x);
    else if (act === "missed") {
      if (!m.missed) ctx.patchMessage(x.id, x.mid, { missed: true });
      if (!warnedMissed[x.mid]) { warnedMissed[x.mid] = true; missed++; }
    }
  });
  if (missed) ctx.toast(missed === 1
    ? "A message scheduled on this device wasn't sent because FreeMessenger was closed. Open ⋯ → Waiting on this device to send or cancel it."
    : missed + " messages scheduled on this device weren't sent because FreeMessenger was closed. See ⋯ → Waiting on this device.");
  paintUndo();
}

// Held messages saved in a chat but missing from the list (two tabs saved it
// at once, or the page closed between saving the message and the list) went
// nowhere and showed "Sending in a moment…" for ever. Once at start.
function reconcile() {
  if (!ctx || !ctx.me() || !ctx.chatIds) return;
  const list = held();
  let add = [];
  ctx.chatIds().forEach((id) => { add = add.concat(L.missingHeld(list, id, ctx.loadChat(id))); });
  if (add.length) saveHeld(list.concat(add));
}

// Leaving the page: this tab's messages waiting for their Undo time go now
// (they're saved as "sending", so if the page closes first they go on the
// next visit). No lock here: the page may be gone before a lock is granted.
function flushShortHolds() {
  held().filter((x) => !x.local && ownHolds.has(x.mid)).forEach((x) => { dropHeld(x.id, x.mid); ctx.release(x.id, x.mid); });
}

// "Send now" on the chip: every undo-send message waiting, from any tab.
function sendShortNow() {
  held().filter((x) => !x.local).forEach(release);
}

let undoTimer = null;
function paintUndo() {
  const chip = $("undo-send");
  if (!chip) return;
  const now = Date.now();
  const short = L.shortHolds(held());
  clearTimeout(undoTimer);
  if (!short.length) {
    if (!chip.hidden && chip.contains(document.activeElement)) focusComposer();
    chip.hidden = true;
    return;
  }
  chip.querySelector(".undo-text").textContent = L.undoText(short.length, short[0].at - now);
  chip.hidden = false;
  // Counts down every second; the saved chats are only read again when one
  // of the messages is due (that read was every second for the whole wait).
  const due = Math.min.apply(null, short.map((x) => x.at));
  undoTimer = setTimeout(() => { if (Date.now() >= due - 50) tick(); else paintUndo(); }, Math.min(1000, Math.max(100, due - now)));
}

function focusComposer() {
  const t = $("send-text");
  if (t && !t.disabled && t.getClientRects().length) try { t.focus({ preventScroll: true }); } catch (e) {}
}

function makeUndoChip() {
  if ($("undo-send")) return;
  const chip = el("div", "undo-send");
  chip.id = "undo-send";
  // A group, not a live region: a status role read the countdown out every
  // second. hold() announces it once instead.
  chip.setAttribute("role", "group");
  chip.setAttribute("aria-label", "Message waiting to send");
  chip.hidden = true;
  const text = el("span", "undo-text", "Sending");
  text.setAttribute("aria-live", "off");
  chip.appendChild(text);
  const b = el("button", "undo-btn", "Undo");
  b.type = "button";
  b.title = "Undo send (Ctrl+Z in an empty message box)";
  b.onclick = (e) => { e.stopPropagation(); undoNewest(); };
  chip.appendChild(b);
  const now = el("button", "undo-now", "Send now");
  now.type = "button";
  now.onclick = (e) => { e.stopPropagation(); sendShortNow(); };
  chip.appendChild(now);
  const convo = $("convo");
  (convo || document.body).appendChild(chip);
}

function undoNewest() {
  const short = L.shortHolds(held());
  if (!short.length) return false;
  undo(short[0].id, short[0].mid);
  return true;
}

// Every message waiting on this device (device-scheduled and undo-send).
export function showHeld() {
  const dlg = makeDialog("held-dialog", "⏰ Waiting on this device");
  const box = el("div", "later-list");
  dlg.body.appendChild(box);
  const paint = () => {
    clear(box);
    const l = held().map((x) => ({ x, m: ctx.findMessage(x.id, x.mid) })).filter((r) => r.m && r.m.status === "held").sort((a, b) => a.x.at - b.x.at);
    if (!l.length) { box.appendChild(el("p", "hint", "Nothing is waiting. To schedule from this device: + → ⏰ Schedule a message → \"Send it from this device\".")); return; }
    l.forEach(({ x, m }) => {
      const row = el("div", "later-row");
      const open = el("button", "media-row", ctx.chatTitle(x.id));
      open.type = "button";
      open.appendChild(document.createElement("br"));
      const preview = el("small", "", (ctx.previewText(m) || "").slice(0, 200));
      preview.dir = "auto";
      open.appendChild(preview);
      open.appendChild(el("small", "later-when", heldLabel(m)));
      open.onclick = () => { dlg.close(); ctx.openAt(x.id, x.mid); };
      const go = el("button", "ghost small", "Send now");
      go.type = "button";
      go.onclick = () => { sendNow(x.id, x.mid); paint(); };
      const del = el("button", "ghost small danger-text", "Cancel");
      del.type = "button";
      del.setAttribute("aria-label", "Cancel this message; it won't be sent");
      del.onclick = () => { cancelHeld(x.id, x.mid).then(paint); };
      row.appendChild(open);
      const btns = el("span", "held-btns");
      btns.appendChild(go);
      btns.appendChild(del);
      row.appendChild(btns);
      box.appendChild(row);
    });
    // The row whose button was used is gone: keep focus inside the dialog.
    if (dlg.d.open && !dlg.d.contains(document.activeElement)) {
      const f = box.querySelector("button") || dlg.d.querySelector("button.primary");
      if (f) try { f.focus(); } catch (e) {}
    }
  };
  paint();
  dlg.body.appendChild(el("p", "fine", "Messages scheduled on this device are sent only while FreeMessenger is open in this browser. If it's closed at that time, they wait here for you to send or cancel."));
  dlg.button("Close", "primary");
  dlg.show();
}

export const heldCount = () => held().length;

// ---------- picking several messages ----------

let picking = null; // { id, mids: Set }

export const isPicking = () => !!picking;
export const isPicked = (id, mid) => !!picking && picking.id === id && picking.mids.has(mid);

function pickedMessages() {
  if (!picking) return [];
  return ctx.loadChat(picking.id).filter((m) => picking.mids.has(m.mid));
}

function paintPick() {
  const bar = $("select-bar");
  if (!bar) return;
  bar.hidden = !picking;
  document.body.classList.toggle("picking", !!picking);
  if (!picking) return;
  const n = picking.mids.size;
  bar.querySelector(".pick-count").textContent = n === 1 ? "1 selected" : n + " selected";
  bar.querySelectorAll("button[data-need]").forEach((b) => { b.disabled = !n; });
  const all = pickedMessages();
  const star = bar.querySelector('[data-act="star"]');
  if (star) star.textContent = all.length && all.every((m) => m.starred) ? "Unstar" : "⭐ Star";
  const fwd = bar.querySelector('[data-act="forward"]');
  if (fwd) fwd.disabled = !all.length || all.some((m) => m.status === "held" || m.status === "scheduled");
}

function paintRow(mid) {
  const li = document.querySelector(`#messages li[data-mid="${mid}"]`);
  if (!li) return;
  const on = isPicked(picking && picking.id, mid);
  li.classList.toggle("picked", on);
  const b = li.querySelector(".bubble");
  if (b) b.setAttribute("aria-pressed", on ? "true" : "false");
}

export function startPicking(id, mid) {
  if (!id) return;
  if (picking && picking.id !== id) stopPicking();
  if (!picking) picking = { id, mids: new Set() };
  if (mid) { picking.mids.add(mid); picking.last = mid; }
  document.querySelectorAll("#messages li[data-mid]:not(.system)").forEach((li) => {
    const b = li.querySelector(".bubble");
    if (b) b.setAttribute("aria-pressed", picking.mids.has(li.dataset.mid) ? "true" : "false");
    li.classList.toggle("picked", picking.mids.has(li.dataset.mid));
  });
  paintPick();
  const first = $("select-bar") && $("select-bar").querySelector(".pick-count");
  ctx.announce("Selecting messages. Tap messages to add or remove them. Escape to stop.");
  if (first && !mid) try { first.focus(); } catch (e) {}
}

export function stopPicking() {
  if (!picking) return;
  // Focus was on the bar that's about to hide (✕, Esc, an action): it went
  // back to the page. Keep it on the last message picked, or the message box.
  const bar = $("select-bar");
  const inBar = bar && bar.contains(document.activeElement);
  const lastMid = picking.last;
  picking = null;
  if (inBar) setTimeout(() => {
    const a = document.activeElement;
    if (a && a !== document.body && !(bar.contains(a) && bar.hidden)) return; // something else took focus
    const b = lastMid && document.querySelector(`#messages li[data-mid="${lastMid}"] .bubble[tabindex]`);
    if (b) try { b.focus({ preventScroll: true }); } catch (e) {}
    else focusComposer();
  }, 0);
  document.querySelectorAll("#messages li.picked").forEach((li) => li.classList.remove("picked"));
  document.querySelectorAll("#messages .bubble[aria-pressed]").forEach((b) => b.removeAttribute("aria-pressed"));
  paintPick();
}

function togglePick(mid) {
  if (!picking) return;
  if (picking.mids.has(mid)) picking.mids.delete(mid); else picking.mids.add(mid);
  picking.last = mid;
  paintRow(mid);
  paintPick();
}

// The app calls this when a chat opens or closes.
export function chatChanged(id) { if (picking && picking.id !== id) stopPicking(); }

function asText(id, list) {
  return list.map((m) => `[${new Date(m.ts).toLocaleString()}] ${whoSaid(id, m)}: ${ctx.previewText(m) || ""}`).join("\n");
}

function pickAction(act) {
  if (!picking) return;
  const id = picking.id;
  const list = pickedMessages();
  if (!list.length && act !== "cancel") return ctx.toast("Pick some messages first.");
  if (act === "copy") {
    copyText(asText(id, list)).then(() => ctx.toast(list.length === 1 ? "Copied." : `Copied ${list.length} messages.`));
  } else if (act === "forward") {
    const ok = list.filter((m) => !m.deleted && m.status !== "held" && m.status !== "scheduled" && !(m.file && m.file.once));
    if (!ok.length) return ctx.toast("Those messages can't be forwarded.");
    stopPicking();
    ctx.forward(id, ok);
    return;
  } else if (act === "star") {
    const on = !list.every((m) => m.starred);
    list.forEach((m) => ctx.patchMessage(id, m.mid, { starred: on }));
    ctx.toast(on ? `Starred ${list.length}.` : `Unstarred ${list.length}.`);
  } else if (act === "save") {
    const name = ("FreeMessenger " + ctx.chatTitle(id) + " selected").replace(/[\\/:*?"<>|@]+/g, " ").replace(/\s+/g, " ").trim() + ".txt";
    ctx.download(new Blob([`${ctx.chatTitle(id)}: ${list.length} selected messages\n\n${asText(id, list)}\n`], { type: "text/plain;charset=utf-8" }), name);
  } else if (act === "delete") {
    if (!confirm(list.length === 1 ? "Delete this message from this browser? Others still have it." : `Delete these ${list.length} messages from this browser? Others still have them.`)) return;
    list.forEach((m) => { if (m.status === "held") dropHeld(id, m.mid); ctx.deleteForMe(id, m.mid); });
    ctx.toast(list.length === 1 ? "Deleted here." : `Deleted ${list.length} messages here.`);
  }
  stopPicking();
}

function makePickBar() {
  if ($("select-bar")) return;
  const bar = el("div", "subbar select-bar");
  bar.id = "select-bar";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Selected messages");
  bar.hidden = true;
  const count = el("span", "pick-count", "0 selected");
  count.setAttribute("role", "status");
  count.setAttribute("aria-live", "polite");
  count.tabIndex = -1;
  bar.appendChild(count);
  const x = el("button", "icon small-icon pick-close", "✕");
  x.type = "button";
  x.setAttribute("aria-label", "Stop selecting");
  x.title = "Stop selecting (Esc)";
  x.onclick = (e) => { e.stopPropagation(); stopPicking(); };
  const add = (act, label, aria, need) => {
    const b = el("button", "ghost small", label);
    b.type = "button";
    b.dataset.act = act;
    if (need) b.dataset.need = "1";
    if (aria) b.setAttribute("aria-label", aria);
    b.onclick = (e) => { e.stopPropagation(); pickAction(act); };
    bar.appendChild(b);
  };
  add("copy", "Copy", "Copy selected messages", true);
  add("forward", "Forward", "Forward selected messages", true);
  add("star", "⭐ Star", "Star or unstar selected messages", true);
  add("save", "Save .txt", "Save selected messages as a text file", true);
  add("delete", "Delete", "Delete selected messages from this browser", true);
  bar.appendChild(x); // last in tab order; drawn first on phones (CSS order)
  const anchor = $("chat-search-bar") || $("pinned-bar");
  if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(bar, anchor.nextSibling);
  else if ($("convo")) $("convo").appendChild(bar);
  bar.querySelectorAll('[data-act="delete"]').forEach((b) => b.classList.add("danger-text"));
}

function watchPicking() {
  const msgs = $("messages");
  if (!msgs) return;
  // While picking, a tap (or Enter / Space) on a message selects it instead
  // of opening its menu. Capture phase, so it runs before the bubble's own handler.
  msgs.addEventListener("click", (e) => {
    if (!picking) return;
    const li = e.target.closest && e.target.closest("li[data-mid]");
    if (!li || li.classList.contains("system")) return;
    if (e.target.closest("a, audio, video, .reaction-row button, .edit-history")) return;
    e.preventDefault();
    e.stopPropagation();
    togglePick(li.dataset.mid);
  }, true);
  msgs.addEventListener("keydown", (e) => {
    // Enter is already turned into a click by adapt.js (which prevents its default).
    if (!picking || e.defaultPrevented || (e.key !== "Enter" && e.key !== " ")) return;
    const li = e.target.closest && e.target.closest("li[data-mid]");
    if (!li || !e.target.classList.contains("bubble")) return;
    e.preventDefault();
    e.stopPropagation();
    togglePick(li.dataset.mid);
  }, true);
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && picking && !document.querySelector("dialog[open]") && ($("msg-menu") || {}).hidden !== false) {
      e.preventDefault();
      e.stopImmediatePropagation();
      stopPicking();
    }
  }, true);
}

// ---------- blur photos and videos until tapped ----------

function applyBlur() {
  const root = document.documentElement;
  if (S().blurMedia) root.setAttribute("data-blurmedia", ""); else root.removeAttribute("data-blurmedia");
}

function watchBlur() {
  const msgs = $("messages");
  if (!msgs) return;
  const reveal = (e) => {
    if (!S().blurMedia || picking) return;
    const media = e.target.closest && e.target.closest(".file img, .file video, .file .vnote");
    if (!media) return;
    const bubble = media.closest(".bubble");
    if (!bubble || bubble.classList.contains("sticker-img") || bubble.classList.contains("media-shown")) return;
    e.preventDefault();
    e.stopPropagation();
    bubble.classList.add("media-shown");
  };
  msgs.addEventListener("click", reveal, true);
}

// ---------- settings ----------

function addSettings() {
  const dlg = $("settings-dialog");
  const after = $("set-linkcards") && $("set-linkcards").closest("label");
  if (!dlg || !after || $("set-undo")) return;
  const frag = document.createDocumentFragment();
  const row = (html) => { const l = document.createElement("label"); l.className = "setting"; l.innerHTML = html; frag.appendChild(l); return l; };
  row('<span>Undo send: wait a moment before a message leaves, with an Undo button</span><select id="set-undo"><option value="0">Off</option><option value="5">5 seconds</option><option value="10">10 seconds</option><option value="20">20 seconds</option></select>');
  row('<span>Reopen each chat where I stopped reading</span><input type="checkbox" id="set-resume">');
  row('<span>Blur photos and videos in chats until I tap them</span><input type="checkbox" id="set-blurmedia">');
  const words = row('<span>Alert words: notify me when someone writes one of these, even in muted chats (comma between words)</span>');
  const input = document.createElement("input");
  input.id = "set-alertwords";
  input.type = "text";
  input.maxLength = 400;
  input.autocomplete = "off";
  input.placeholder = "e.g. lunch, my name";
  input.className = "set-text";
  words.appendChild(input);
  after.parentNode.insertBefore(frag, after.nextSibling);
  $("set-undo").addEventListener("change", (e) => { S().undoSend = Number(e.target.value) || 0; saveSettings(); });
  $("set-resume").addEventListener("change", (e) => { S().resumePos = e.target.checked; saveSettings(); });
  $("set-blurmedia").addEventListener("change", (e) => { S().blurMedia = e.target.checked; saveSettings(); applyBlur(); });
  input.addEventListener("change", () => { S().alertWords = input.value.slice(0, 400); saveSettings(); });
}

export function fillSettings() {
  if (!$("set-undo")) return;
  $("set-undo").value = String(undoSeconds() || 0);
  if (!$("set-undo").value) $("set-undo").value = "0";
  $("set-resume").checked = S().resumePos !== false;
  $("set-blurmedia").checked = !!S().blurMedia;
  $("set-alertwords").value = S().alertWords || "";
}

// ---------- keyboard ----------

const typingIn = (t) => t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);

function initKeys() {
  window.addEventListener("keydown", (e) => {
    if (!ctx.appVisible() || e.defaultPrevented) return;
    const k = (e.key || "").toLowerCase();
    const mod = e.ctrlKey || e.metaKey;
    const id = ctx.active();
    const inChat = id && $("convo") && !$("convo").hidden;
    // Ctrl/⌘+Z in an empty message box: undo the message that's waiting to go.
    if (mod && !e.shiftKey && !e.altKey && k === "z" && e.target === $("send-text") && !$("send-text").value && held().some((x) => !x.local)) {
      e.preventDefault();
      undoNewest();
      return;
    }
    if (e.altKey && !mod && !e.shiftKey && inChat) {
      if (k === "x") { e.preventDefault(); if (picking) stopPicking(); else startPicking(id); return; }
      if (k === "m") { e.preventDefault(); showMentions(id); return; }
      if (k === "i" && !typingIn(e.target)) { e.preventDefault(); showStats(id); return; }
    }
  }, true);
}

export const SHORTCUTS = [
  ["Alt + X", "Select messages (copy, forward, star or delete several)"],
  ["Alt + M", "Messages that mention you in this chat"],
  ["Alt + I", "Chat stats"],
  ["Ctrl / ⌘ + Z in an empty message box", "Undo send (when Undo send is on in Settings)"],
];

export function init(c) {
  ctx = c;
  makeUndoChip();
  makePickBar();
  addSettings();
  applyBlur();
  watchPicking();
  watchBlur();
  initKeys();
  setInterval(tick, 5000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) tick(); });
  window.addEventListener("pagehide", flushShortHolds);
  // Another tab changed the waiting list: redraw the Undo chip now rather
  // than at the next tick.
  window.addEventListener("storage", (e) => { if (e.key === "fm." + HELD) paintUndo(); });
  setTimeout(() => { reconcile(); tick(); }, 1500);
}
