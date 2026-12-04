// Round four: quality work underneath everything else, all on this device:
//
//   - photos, videos and voice messages in a chat are read from storage only
//     when they scroll near the screen; round video messages pause off screen
//   - a clear banner when you're offline or the server can't be reached,
//     with how many of your messages are waiting and a "Try now" button
//   - pasted pictures and files are shown before they're sent
//   - a short first-run tour (the FreeCore onboarding pattern, kept local so
//     there's nothing extra to download) and empty states that teach
//   - screen readers hear new messages; focus goes back where it was after
//     menus and dialogs; arrow keys move between messages and between chats
//   - text is cut between characters as people see them (👨‍👩‍👧‍👦 stays whole),
//     and search matches are highlighted
//   - a date picker for "jump to a date", a sound picker with previews, and
//     links to a message that open it in the app
//
// Nothing here talks to the relay or any other server. State lives in the
// app's own "fm." localStorage keys. The app hands in what it needs through
// init(ctx), so this file never reaches into app.js's variables.

import { store } from "./store.js";
import { clear, openDialog, closeDialog } from "./compat.js";

const $ = (id) => document.getElementById(id);
let ctx = null;

export const reducedMotion = () => {
  try { return matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.hasAttribute("data-reducemotion"); } catch (e) { return false; }
};

function el(tag, attrs, kids) {
  const e = document.createElement(tag);
  for (const k in attrs || {}) {
    if (k === "text") e.textContent = attrs[k];
    else if (k === "class") e.className = attrs[k];
    else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), attrs[k]);
    else if (attrs[k] !== undefined && attrs[k] !== false) e.setAttribute(k, attrs[k] === true ? "" : attrs[k]);
  }
  (kids || []).forEach((c) => c && e.appendChild(typeof c === "string" ? document.createTextNode(c) : c));
  return e;
}

// A <dialog> that removes itself when closed (Esc, a button or close()).
function dialog(cls, title) {
  const d = el("dialog", { class: "polish-dialog quality-dialog " + (cls || "") });
  const h = el("h2", { text: title, id: "qd-" + Math.random().toString(36).slice(2) });
  d.setAttribute("aria-labelledby", h.id);
  const body = el("div", { class: "polish-body" });
  const row = el("div", { class: "row" });
  d.append(h, body, row);
  let done = false;
  const close = () => {
    if (done) return;
    done = true;
    try { closeDialog(d); } catch (e) {}
    if (d.parentNode) d.parentNode.removeChild(d);
  };
  d.addEventListener("click", (e) => e.stopPropagation());
  // Closed from elsewhere (Esc handlers call dialog.close()): still tidy up.
  d.addEventListener("close", () => { done = true; if (d.parentNode) d.parentNode.removeChild(d); });
  const button = (label, cls2, fn) => {
    const b = el("button", { type: "button", class: cls2 || "ghost", text: label });
    b.onclick = () => (fn ? fn() : close());
    row.appendChild(b);
    return b;
  };
  const show = () => { document.body.appendChild(d); openDialog(d); };
  return { d, body, button, show, close, onCancel: (fn) => d.addEventListener("cancel", (e) => { e.preventDefault(); fn(); }) };
}

// ---------- text cut where people see a character break ----------

let seg;
function segmenter() {
  if (seg === undefined) { try { seg = new Intl.Segmenter(undefined, { granularity: "grapheme" }); } catch (e) { seg = null; } }
  return seg;
}
// How many characters a person sees (an emoji family, a flag or "é" count once).
export function graphemes(text) {
  text = String(text || "");
  const s = segmenter();
  if (!s) return Array.from(text).length;
  let n = 0;
  const it = s.segment(text)[Symbol.iterator]();
  while (!it.next().done) n++;
  return n;
}
// The text cut to at most n UTF-16 units without splitting a character.
export function clip(text, n) {
  text = String(text == null ? "" : text);
  if (text.length <= n) return text;
  const s = segmenter();
  if (s) {
    let out = "";
    const it = s.segment(text)[Symbol.iterator]();
    for (let r = it.next(); !r.done; r = it.next()) {
      if (out.length + r.value.segment.length > n) break;
      out += r.value.segment;
    }
    return out.replace(/[\ud800-\udbff]$/, ""); // a half emoji left by a maxlength cut
  }
  let cut = n;
  const code = text.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut--; // half of an emoji
  return text.slice(0, cut).replace(/[‍️]+$/, "");
}

// ---------- search highlights ----------

// Wraps every match of q (any case) in <mark class="fm-hl"> inside root.
export function markText(root, q) {
  q = String(q || "").toLowerCase();
  if (!root || !q) return 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
  const nodes = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.parentNode && n.parentNode.closest && n.parentNode.closest(".sr-only, mark.fm-hl")) continue;
    if (n.nodeValue.toLowerCase().indexOf(q) !== -1) nodes.push(n);
  }
  let count = 0;
  for (const n of nodes) {
    const text = n.nodeValue, low = text.toLowerCase();
    const frag = document.createDocumentFragment();
    let at = 0;
    for (let i = low.indexOf(q); i !== -1; i = low.indexOf(q, i + q.length)) {
      if (i > at) frag.appendChild(document.createTextNode(text.slice(at, i)));
      frag.appendChild(el("mark", { class: "fm-hl", text: text.slice(i, i + q.length) }));
      at = i + q.length;
      count++;
    }
    if (at < text.length) frag.appendChild(document.createTextNode(text.slice(at)));
    n.parentNode.replaceChild(frag, n);
  }
  return count;
}
export function unmark(root) {
  if (!root) return;
  Array.prototype.forEach.call(root.querySelectorAll("mark.fm-hl"), (m) => {
    const p = m.parentNode;
    p.replaceChild(document.createTextNode(m.textContent), m);
    p.normalize();
  });
}
// A search result's text, starting a little before the match so it's visible.
export function snippet(text, q) {
  text = String(text || "");
  const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (i < 28) return text;
  let start = i - 20;
  const sp = text.lastIndexOf(" ", start);
  if (sp > i - 34) start = sp + 1;
  const code = text.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff) start--; // don't start inside an emoji
  return "…" + text.slice(start);
}

// ---------- media only when it's near the screen ----------

let lazyIO = null, playIO = null;
const lazyJobs = new Map();
function listRoot() { return $("messages"); }
export function whenVisible(box, fn) {
  if (!window.IntersectionObserver || !listRoot()) { fn(); return; }
  if (!lazyIO) {
    lazyIO = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const job = lazyJobs.get(e.target);
        lazyIO.unobserve(e.target);
        lazyJobs.delete(e.target);
        if (job) try { job(); } catch (err) {}
      }
    }, { root: listRoot(), rootMargin: "700px 0px" });
  }
  lazyJobs.set(box, fn);
  lazyIO.observe(box);
}
// Round video messages loop silently; only the ones you can see play.
export function pauseOffscreen(v) {
  if (!window.IntersectionObserver || !listRoot()) return;
  if (!playIO) {
    playIO = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const vid = e.target;
        if (!e.isIntersecting) { if (!vid.paused && vid.muted) vid.pause(); }
        else if (vid.paused && vid.muted && vid.autoplay && !reducedMotion()) { const p = vid.play(); if (p && p.catch) p.catch(() => {}); }
      }
    }, { root: listRoot(), threshold: 0 });
  }
  if (reducedMotion()) { v.autoplay = false; try { v.pause(); } catch (e) {} }
  playIO.observe(v);
}
// The list was redrawn: forget the old rows (the observers held on to them).
export function resetLazy() {
  if (lazyIO) { lazyIO.disconnect(); lazyIO = null; }
  if (playIO) { playIO.disconnect(); playIO = null; }
  lazyJobs.clear();
}
// Rows about to be removed from the list.
export function dropLazy(root) {
  if (!root || !root.querySelectorAll) return;
  const all = [root].concat(Array.prototype.slice.call(root.querySelectorAll(".file, video")));
  for (const x of all) {
    if (lazyIO && lazyJobs.has(x)) { lazyIO.unobserve(x); lazyJobs.delete(x); }
    if (playIO && x.tagName === "VIDEO") playIO.unobserve(x);
  }
}

// ---------- screen reader announcements ----------

let live = null, queue = [], liveTimer = null;
export function announce(text) {
  if (!text) return;
  if (!live) {
    live = el("div", { id: "sr-live", class: "sr-only", role: "status", "aria-live": "polite", "aria-atomic": "true" });
    document.body.appendChild(live);
  }
  queue.push(clip(text, 300));
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => {
    const said = queue.length === 1 ? queue[0] : `${queue.length} new messages. Latest: ${queue[queue.length - 1]}`;
    queue = [];
    live.textContent = "";
    setTimeout(() => { live.textContent = said; }, 60);
  }, 450);
}

// ---------- offline / reconnecting banner ----------

let netOn = null;         // what the connection last said
let netWhy = null;        // why it's down, when the app knows: "captive" | "offline" | null
let everOn = false;
let shown = null;         // "offline" | "trouble" | "captive" | "back" | null
let offTimer = null, backTimer = null, countTimer = null;
const banners = [];

function makeBanners() {
  if (banners.length) return;
  const spots = [[document.querySelector("#sidebar > header.bar"), "sidebar"], [document.querySelector("#convo > header.bar"), "convo"]];
  for (const [after, where] of spots) {
    if (!after) continue;
    const b = el("div", { class: "net-banner", hidden: true, "data-where": where });
    b.append(el("span", { class: "net-icon", "aria-hidden": "true" }), el("span", { class: "net-text" }),
      el("button", { type: "button", class: "ghost small net-retry", text: "Try now", onclick: () => { ctx.reconnect(); paint("trouble", true); } }));
    after.parentNode.insertBefore(b, after.nextSibling);
    banners.push(b);
  }
}

function paint(state, retrying) {
  shown = state;
  clearInterval(countTimer);
  if (!ctx || !ctx.appVisible()) state = null;
  const waiting = state && state !== "back" ? ctx.waiting() : 0;
  const more = waiting ? ` ${waiting === 1 ? "1 message is" : waiting + " messages are"} waiting to send.` : "";
  const text = state === "offline" ? "You're offline. Messages you send will wait here and go out when you're back online." + more
    : state === "captive" ? (retrying ? "Trying to reconnect…" : "This network is showing its own sign-in page instead of FreeMessenger (common in hotels, airports and schools). Open any web page and sign in to the network; messages wait here and go out after that.") + more
    : state === "trouble" ? (retrying ? "Trying to reconnect…" : "Can't reach the FreeMessenger server or its backup from this network. Trying again by itself… If this Wi-Fi needs you to sign in first (hotels, airports, schools), open any web page to do that.") + more
    : state === "back" ? "Back online." : "";
  for (const b of banners) {
    b.hidden = !state;
    b.dataset.state = state || "";
    b.querySelector(".net-icon").textContent = state === "offline" ? "📴" : state === "trouble" || state === "captive" ? "⚠️" : "✅";
    b.querySelector(".net-text").textContent = text;
    b.querySelector(".net-retry").hidden = !(state === "trouble" || state === "captive") || !!retrying;
  }
  // "Trying to reconnect…" used to stay for good (and the Try now button
  // hidden) when that try failed, since nothing else repaints while still
  // offline: it goes back to the normal text and button after a while.
  if (state === "offline" || state === "trouble" || state === "captive") countTimer = setInterval(() => { if (shown === state) paint(state); }, retrying ? 10000 : 15000);
}

// What the banner says while down: the browser being offline wins, then a
// sign-in page, then "can't reach".
export const downState = (onLine, why) => (onLine === false || why === "offline" ? "offline" : why === "captive" ? "captive" : "trouble");

function goingDown() {
  if (offTimer) return;
  // A short blip (a relay switch, a phone waking up) doesn't need a banner.
  offTimer = setTimeout(() => {
    offTimer = null;
    if (netOn) return;
    const state = downState(navigator.onLine, netWhy);
    if (shown !== state) announce(state === "offline" ? "You're offline. Messages will send when you're back online." : state === "captive" ? "This network wants you to sign in first." : "Can't reach the server. Trying again.");
    paint(state);
  }, everOn ? 3000 : 8000);
}

// Something changed what's waiting to send: update the count on the banner.
// Once for a burst: every message that fails to send asks, and counting reads
// every saved chat (after reconnecting with many waiting, that was once per
// message).
let refreshTimer = null;
export function refreshNet() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => { refreshTimer = null; if (shown === "offline" || shown === "trouble" || shown === "captive") paint(shown); }, 400);
}

export function net(on, why) {
  netOn = !!on;
  netWhy = why || null;
  makeBanners();
  if (on) {
    everOn = true;
    clearTimeout(offTimer);
    offTimer = null;
    if (shown === "offline" || shown === "trouble" || shown === "captive") {
      paint("back");
      announce("Back online.");
      clearTimeout(backTimer);
      backTimer = setTimeout(() => { if (shown === "back") paint(null); }, 2500);
    } else if (shown !== "back") paint(null);
  } else if (shown && shown !== "back" && shown !== downState(navigator.onLine, netWhy)) {
    // Already showing a banner, but now the app knows better why.
    paint(downState(navigator.onLine, netWhy));
  } else goingDown();
}

// ---------- paste: see it before it's sent ----------

const human = (n) => (n < 1024 ? n + " B" : n < 1048576 ? Math.round(n / 1024) + " KB" : (n / 1048576).toFixed(1) + " MB");
export function confirmFiles(list, to) {
  const files = Array.prototype.slice.call(list || []);
  if (!files.length) return Promise.resolve(null);
  return new Promise((resolve) => {
    const urls = [];
    const send = files.slice(0, 10);
    const dlg = dialog("paste-dialog", `Send ${send.length === 1 ? (/^image\//.test(send[0].type) ? "this picture" : "this file") : send.length + " files"} to ${to}?`);
    const grid = el("div", { class: "paste-grid" });
    for (const f of send) {
      const item = el("figure", { class: "paste-item" });
      if (/^image\//.test(f.type) && window.URL && URL.createObjectURL) {
        const u = URL.createObjectURL(f);
        urls.push(u);
        item.appendChild(el("img", { src: u, alt: f.name || "Pasted picture" }));
      } else item.appendChild(el("span", { class: "paste-icon", "aria-hidden": "true", text: "📎" }));
      item.appendChild(el("figcaption", { text: `${f.name || "Pasted file"} · ${human(f.size || 0)}` }));
      grid.appendChild(item);
    }
    dlg.body.appendChild(grid);
    if (files.length > 10) dlg.body.appendChild(el("p", { class: "hint tight", text: `Only the first 10 of ${files.length} are sent at once.` }));
    let result = null, settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      urls.forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) {} });
      resolve(result);
    };
    const close = () => { dlg.close(); finish(); }; // also settles where <dialog> has no close event
    dlg.d.addEventListener("close", finish);
    dlg.onCancel(close);
    dlg.button("Cancel", "ghost", close);
    const ok = dlg.button("Send", "primary", () => { result = send; close(); });
    dlg.show();
    try { ok.focus(); } catch (e) {}
  });
}

// ---------- empty states that teach ----------

export function emptyChat(list, info) {
  const li = el("li", { class: "empty-chat" });
  const box = el("div", { class: "empty-card" });
  if (info.saved) {
    box.append(el("strong", { text: "⭐ Your saved messages" }),
      el("p", { text: "Notes, links and files for yourself. Forward any message here (tap it → Forward) to keep it handy." }));
  } else if (info.broadcast) {
    box.append(el("strong", { text: "📢 Broadcast list" }),
      el("p", { text: "Everyone on the list gets what you send here privately, as if you'd written to them alone. Replies come back to your chat with each person." }));
  } else if (info.group) {
    box.append(el("strong", { text: "👥 No messages yet" }),
      el("p", { text: "Say hello to the group. Tap the member count above to add people or share an invite link." }));
  } else {
    box.append(el("strong", { text: `👋 Say hi to ${info.name}` }),
      el("p", { text: "Messages are encrypted on this device before they're sent." }));
    const tips = el("ul", { class: "empty-tips" });
    ["📎 Photos, files, polls and more are under the paperclip", "🎤 The microphone records a voice message", "📞 Call or video call from the top bar", "🔒 “Verify encryption” shows a code to compare with your friend"]
      .forEach((t) => tips.appendChild(el("li", { text: t })));
    box.appendChild(tips);
  }
  if (!info.saved && ctx && ctx.canSend()) {
    box.appendChild(el("button", { type: "button", class: "ghost small", text: "👋 Wave", onclick: (e) => { e.stopPropagation(); ctx.putText("Hi! 👋"); } }));
  }
  li.appendChild(box);
  list.appendChild(li);
}

// The chat list when it's empty: what to do next, depending on why it's empty.
export function emptyList(box, s) {
  clear(box);
  box.classList.add("empty-list");
  const actions = el("div", { class: "empty-actions" });
  const act = (label, fn) => actions.appendChild(el("button", { type: "button", class: "ghost small", text: label, onclick: (e) => { e.stopPropagation(); fn(); } }));
  let title, text;
  if (s.archived) { title = "Nothing archived"; text = "Swipe a chat left (or use its ⋮ menu) to tuck it away here. New messages bring it back."; act("← Back to chats", ctx.showAll); }
  else if (s.filter === "unread") { title = "You're all caught up 🎉"; text = "Chats with new messages show up here."; act("Show all chats", ctx.showAll); }
  else if (s.filter === "groups") { title = "No groups yet"; text = "Make one for family, friends or a team: up to 256 people."; act("New group", ctx.newGroup); act("Show all chats", ctx.showAll); }
  else if (s.filter === "people") { title = "No one here yet"; text = "Type a friend's username above, or send them your link."; act("Share my link", ctx.shareLink); act("Show all chats", ctx.showAll); }
  else if (s.filter && s.filter.slice(0, 2) === "f:") { title = `“${s.folder || "Folder"}” is empty`; text = "Tap the folder's name above again to choose which chats go in it."; act("Show all chats", ctx.showAll); }
  else {
    title = "No chats yet";
    text = "Type a friend's username above to start chatting. Your username works like a phone number.";
    act("Share my link", ctx.shareLink);
    act("⭐ Notes to myself", ctx.openSaved);
    act("Show me around", () => tour(true));
  }
  box.append(el("strong", { text: title }), el("span", { text }), actions);
}

// The right-hand side on wide screens before a chat is picked.
function fillWelcomePane() {
  const pane = $("empty");
  if (!pane || pane.dataset.filled) return;
  pane.dataset.filled = "1";
  clear(pane);
  const fine = !(window.matchMedia && matchMedia("(pointer: coarse)").matches);
  pane.append(el("div", { class: "empty-card center-card" }, [
    el("div", { class: "empty-art", "aria-hidden": "true", text: "💬" }),
    el("strong", { text: "Pick a chat, or type a username to start one" }),
    el("p", { text: fine ? "Ctrl/⌘ + K jumps to any chat or action. Press ? for all keyboard shortcuts." : "Tap a chat on the left, or type a friend's username above it." }),
    el("button", { type: "button", class: "ghost small", text: "Show me around", onclick: () => tour(true) }),
  ]));
}

// ---------- first-run tour ----------
//
// Same shape as FreeCore's onboarding(id, steps): each step points at
// something on screen (or nothing), steps whose target isn't showing are
// skipped, it's shown once, and Esc skips it. It's a modal <dialog>, so focus
// stays in it (and TV remotes move between its buttons) and comes back after.

const TOUR_KEY = "tour.main";
let touring = false;
export function tour(force) {
  if (touring || !ctx) return Promise.resolve("busy");
  if (!force && store.get(TOUR_KEY, 0)) return Promise.resolve("seen");
  const visible = (x) => !!x && x.getClientRects().length > 0 && !x.closest("[hidden]");
  const notifyAsk = "Notification" in window && Notification.permission === "default";
  const steps = [
    { target: "#me-name", title: "Welcome to FreeMessenger 👋", text: "This is you. Your username works like a phone number: friends type it to reach you." },
    { target: "#add-name", title: "Start a chat", text: "Type a friend's username here and press Go. Or send them your link: ⋯ → Share my link." },
    { target: "#search", title: "Find anything", text: "Search every chat and message. Words like has:photo or from:me narrow it down." },
    { target: "#chat-filters", title: "Sort your chats", text: "Unread, groups and people, plus folders of your own with ＋." },
    { target: "#menu-btn", title: "Everything else", text: "Your profile, groups, stories, settings and your backup file live in this menu." },
    { target: "#banner-backup-btn", title: "Save your backup", text: "Your account lives only in this browser. The backup file is the only way to get it back on a new device. Keep it private." },
    notifyAsk ? { title: "Know when friends write", text: "Turn on notifications to hear about new messages. You can change this any time in Settings.", action: ["Turn on notifications", () => ctx.enableNotifications()] } : null,
    { title: "You're all set", text: "Tap any message for reactions, replies and more. Settings → “Show me around” brings this tour back." },
  ].filter(Boolean).map((s) => Object.assign({}, s, { el: s.target ? document.querySelector(s.target) : null }))
    .filter((s) => !s.target || visible(s.el));
  if (!steps.length) return Promise.resolve("skipped");
  touring = true;
  return new Promise((resolve) => {
    const d = el("dialog", { class: "fm-tour-layer", "aria-label": "Tour" });
    const ring = el("div", { class: "fm-tour-ring", "aria-hidden": "true" });
    const title = el("h2", { id: "fm-tour-title" });
    const text = el("p", { id: "fm-tour-text" });
    const count = el("span", { class: "fm-tour-count" });
    const extra = el("div", { class: "fm-tour-extra" });
    const back = el("button", { type: "button", class: "ghost small", text: "Back", onclick: () => go(i - 1) });
    const next = el("button", { type: "button", class: "primary small", text: "Next", onclick: () => go(i + 1) });
    const skip = el("button", { type: "button", class: "ghost small", text: "Skip", onclick: () => end("skipped") });
    const bubble = el("div", { class: "fm-tour", role: "group", "aria-labelledby": "fm-tour-title", "aria-describedby": "fm-tour-text" },
      [title, text, extra, el("div", { class: "row" }, [count, el("span", { class: "grow" }), skip, back, next])]);
    d.append(ring, bubble);
    let i = 0;
    let ended = false;
    const end = (how) => {
      if (ended) return;
      ended = true;
      touring = false;
      store.set(TOUR_KEY, Date.now());
      removeEventListener("resize", place);
      try { closeDialog(d); } catch (e) {}
      if (d.parentNode) d.parentNode.removeChild(d);
      resolve(how);
    };
    const place = () => {
      const s = steps[i], t = s.el;
      const W = innerWidth, H = innerHeight;
      if (t && visible(t)) {
        try { t.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" }); } catch (e) {}
        const r = t.getBoundingClientRect(), pad = 6;
        Object.assign(ring.style, { display: "block", left: r.left - pad + "px", top: r.top - pad + "px", width: r.width + pad * 2 + "px", height: r.height + pad * 2 + "px" });
        const bw = Math.min(360, W - 24);
        const below = r.bottom + 14 + 190 < H;
        Object.assign(bubble.style, { width: bw + "px", left: Math.max(12, Math.min(W - bw - 12, r.left + r.width / 2 - bw / 2)) + "px",
          top: below ? r.bottom + 14 + "px" : "auto", bottom: below ? "auto" : Math.max(12, H - r.top + 14) + "px", transform: "none" });
      } else {
        ring.style.display = "none";
        Object.assign(bubble.style, { width: Math.min(400, W - 24) + "px", left: "50%", top: "50%", bottom: "auto", transform: "translate(-50%, -50%)" });
      }
    };
    const go = (n) => {
      if (n < 0) return;
      if (n >= steps.length) return end("done");
      i = n;
      const s = steps[i];
      title.textContent = s.title;
      text.textContent = s.text;
      clear(extra);
      if (s.action) extra.appendChild(el("button", { type: "button", class: "primary small", text: s.action[0], onclick: async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        const said = await s.action[1]();
        b.textContent = said || "Done";
      } }));
      count.textContent = `${i + 1} of ${steps.length}`;
      back.hidden = !i;
      next.textContent = i === steps.length - 1 ? "Done" : "Next";
      place();
      try { (s.action ? extra.firstChild : next).focus({ preventScroll: true }); } catch (e) { next.focus(); }
    };
    d.addEventListener("cancel", (e) => { e.preventDefault(); end("skipped"); });
    d.addEventListener("close", () => end("skipped")); // Esc handlers elsewhere call close()
    d.addEventListener("keydown", (e) => {
      if (ctx.spatial() || e.target.tagName === "INPUT") return; // remotes move between the buttons instead
      if (e.key === "ArrowRight") { e.preventDefault(); go(i + 1); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); go(i - 1); }
    });
    addEventListener("resize", place);
    document.body.appendChild(d);
    openDialog(d);
    go(0);
  });
}

// First start on this device: show the tour once things have settled (after
// any dialog that opened at start, like the privacy notice, is closed).
export function maybeTour() {
  if (store.get(TOUR_KEY, 0)) return;
  let tries = 0;
  const wait = () => {
    if (++tries > 120) return;
    if (!ctx.appVisible() || document.querySelector("dialog[open]") || document.body.classList.contains("in-convo")) return setTimeout(wait, 1000);
    // Only new accounts: someone with chats already knows their way around.
    if (ctx.hasChats()) { store.set(TOUR_KEY, Date.now()); return; }
    tour(false);
  };
  setTimeout(wait, 1200);
}

// ---------- pickers: date, sound ----------

export function pickDate(firstTs, cb) {
  const dlg = dialog("date-dialog", "📅 Jump to a date");
  const today = new Date();
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const input = el("input", { type: "date", value: iso(today), max: iso(today), "aria-label": "Date" });
  if (firstTs) input.min = iso(new Date(firstTs));
  const err = el("p", { class: "error", role: "alert" });
  dlg.body.append(el("label", { class: "setting" }, [el("span", { text: "Show messages from" }), input]), err);
  if (firstTs) dlg.body.appendChild(el("p", { class: "hint tight", text: "This chat starts on " + new Date(firstTs).toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" }) + " on this device." }));
  const go = () => {
    const v = input.value;
    const t = v ? new Date(v + "T00:00").getTime() : NaN;
    if (!t) { err.textContent = "Pick a date."; return; }
    dlg.close();
    cb(t);
  };
  dlg.onCancel(() => dlg.close());
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(); } });
  dlg.button("Cancel", "ghost", () => dlg.close());
  dlg.button("Go", "primary", go);
  dlg.show();
  try { input.focus(); } catch (e) {}
}

// Pick a notification sound; each one plays when you choose it.
export function pickSound(opts) {
  const dlg = dialog("sound-dialog", opts.title || "🔔 Notification sound");
  const group = el("div", { role: "radiogroup", "aria-label": "Sounds", class: "sound-list" });
  const name = "snd-" + Math.random().toString(36).slice(2);
  const choices = (opts.allowDefault ? [[null, `Same as everywhere (${opts.defaultLabel})`]] : []).concat(opts.tones);
  let picked = opts.current === undefined ? null : opts.current;
  choices.forEach(([k, label]) => {
    const id = name + "-" + (k || "default");
    const radio = el("input", { type: "radio", name, id, value: k || "" });
    radio.checked = picked === k;
    radio.addEventListener("change", () => { picked = k; opts.play(k || opts.defaultKey); });
    group.appendChild(el("label", { class: "sound-choice", for: id }, [radio, el("span", { text: label })]));
  });
  dlg.body.appendChild(group);
  dlg.body.appendChild(el("p", { class: "hint tight", text: "Sounds are made on this device; nothing is downloaded." }));
  dlg.onCancel(() => dlg.close());
  dlg.button("Cancel", "ghost", () => dlg.close());
  dlg.button("Use this sound", "primary", () => { dlg.close(); opts.done(picked); });
  dlg.show();
  const first = group.querySelector("input:checked") || group.querySelector("input");
  try { first.focus(); } catch (e) {}
}

// ---------- links to a message ----------

export function messageLink(base, chat, mid) {
  return base + "#msg=" + encodeURIComponent(chat) + "/" + encodeURIComponent(mid);
}
export function parseMessageLink(hash) {
  const m = String(hash || "").match(/^#?msg=([^/]+)\/([^/?#]+)$/);
  if (!m) return null;
  try { return { chat: decodeURIComponent(m[1]), mid: decodeURIComponent(m[2]) }; } catch (e) { return null; }
}

// ---------- keyboard and focus ----------

// Menus give focus back to whatever opened them when they close.
function watchMenus() {
  if (!window.MutationObserver) return;
  const opener = new WeakMap();
  const MENUS = ["menu", "chat-menu", "msg-menu", "attach-menu", "emoji-panel"];
  // A menu that moves focus into itself as it opens: remember where focus came from.
  document.addEventListener("focusin", (e) => {
    const menu = e.target && e.target.closest && e.target.closest(MENUS.map((id) => "#" + id).join(","));
    const from = e.relatedTarget;
    if (menu && from && !menu.contains(from) && from !== document.body) opener.set(menu, from);
  });
  const mo = new MutationObserver((records) => {
    for (const r of records) {
      const menu = r.target;
      if (!menu.hidden) {
        const a = document.activeElement;
        if (a && a !== document.body && !menu.contains(a) && !opener.has(menu)) opener.set(menu, a);
        if (!menu.getAttribute("role")) menu.setAttribute("role", "group");
      } else {
        const back = opener.get(menu);
        const a = document.activeElement;
        if (back && back.isConnected && (!a || a === document.body || menu.contains(a)) && back.getClientRects().length) {
          try { back.focus({ preventScroll: true }); } catch (e) {}
        }
        opener.delete(menu);
      }
    }
  });
  MENUS.forEach((id) => { const m = $(id); if (m) mo.observe(m, { attributes: true, attributeFilter: ["hidden"] }); });
  // ↑/↓ (and Home/End) move between a menu's buttons.
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || ["ArrowDown", "ArrowUp", "Home", "End"].indexOf(e.key) === -1) return;
    const menu = e.target && e.target.closest && e.target.closest(".menu:not([hidden])");
    if (!menu || e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
    const items = Array.prototype.filter.call(menu.querySelectorAll("button"), (b) => !b.hidden && !b.disabled && b.getClientRects().length);
    const i = items.indexOf(e.target);
    if (!items.length) return;
    e.preventDefault();
    const n = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[n].focus();
  });
}

// Dialogs give focus back too (older browsers don't), and the old-browser
// fallback (no <dialog>) keeps Tab inside the open box.
function watchDialogs() {
  const restore = (back) => setTimeout(() => {
    const a = document.activeElement;
    if (back && back.isConnected && back.getClientRects().length && (!a || a === document.body)) { try { back.focus({ preventScroll: true }); } catch (e) {} }
  }, 0);
  const D = window.HTMLDialogElement && HTMLDialogElement.prototype;
  if (D && D.showModal && !D.showModal.fmWrapped) {
    const orig = D.showModal;
    D.showModal = function () {
      const back = document.activeElement;
      const r = orig.apply(this, arguments);
      this.addEventListener("close", () => restore(back), { once: true });
      return r;
    };
    D.showModal.fmWrapped = true;
  }
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const box = document.querySelector(".dialog-fallback[open]");
    if (!box) return;
    const f = Array.prototype.filter.call(box.querySelectorAll("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])"), (x) => !x.disabled && x.getClientRects().length);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (!box.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
}

// ↑/↓ move between messages (and chats); Home/End jump to the ends.
function roving() {
  const msgs = $("messages");
  if (msgs) msgs.addEventListener("keydown", (e) => {
    const t = e.target;
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || !t.classList || !t.classList.contains("bubble")) return;
    if (["ArrowDown", "ArrowUp", "Home", "End"].indexOf(e.key) === -1) return;
    e.preventDefault();
    if (e.key === "End") ctx.showLatest();
    let all = Array.prototype.slice.call(msgs.querySelectorAll(".bubble[tabindex]"));
    let i = all.indexOf(t);
    if (e.key === "ArrowUp" && i === 0 && ctx.loadOlder()) { all = Array.prototype.slice.call(msgs.querySelectorAll(".bubble[tabindex]")); i = all.indexOf(t); }
    if (e.key === "ArrowDown" && i === all.length - 1 && ctx.loadNewer()) { all = Array.prototype.slice.call(msgs.querySelectorAll(".bubble[tabindex]")); i = all.indexOf(t); }
    const n = e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : i + (e.key === "ArrowDown" ? 1 : -1);
    const go = all[Math.max(0, Math.min(all.length - 1, n))];
    if (go && go !== t) { go.focus({ preventScroll: true }); go.scrollIntoView({ block: "nearest" }); }
  });
  ["contacts", "results"].forEach((id) => {
    const list = $(id);
    if (list) list.addEventListener("keydown", (e) => {
      const t = e.target;
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || !t || t.parentNode !== list) return;
      if (["ArrowDown", "ArrowUp", "Home", "End"].indexOf(e.key) === -1) return;
      const rows = Array.prototype.filter.call(list.children, (r) => r.tabIndex >= 0);
      const i = rows.indexOf(t);
      if (i === -1) return;
      e.preventDefault();
      const n = e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)));
      rows[n].focus();
      rows[n].scrollIntoView({ block: "nearest" });
    });
  });
}

// The Settings button stays right when notification permission changes in
// the browser's own site settings.
function watchPermission() {
  try {
    if (!navigator.permissions || !navigator.permissions.query) return;
    navigator.permissions.query({ name: "notifications" }).then((st) => {
      const update = () => ctx.permissionChanged();
      if (st.addEventListener) st.addEventListener("change", update); else st.onchange = update;
    }).catch(() => {});
  } catch (e) {}
}

export const SHORTCUTS = [
  ["↑ / ↓ on a message (or a chat)", "Previous / next message (or chat); Home / End: first / latest"],
  ["Enter / Shift + Enter in chat search", "Next older / newer match"],
];

export function init(c) {
  ctx = c;
  makeBanners();
  watchMenus();
  watchDialogs();
  roving();
  watchPermission();
  fillWelcomePane();
  window.addEventListener("offline", () => { if (ctx.appVisible()) { announce("You're offline."); paint("offline"); } });
  window.addEventListener("online", () => {
    if (shown === "offline") paint(netOn ? null : downState(true, netWhy === "offline" ? null : netWhy), true);
    ctx.reconnect();
  });
}
