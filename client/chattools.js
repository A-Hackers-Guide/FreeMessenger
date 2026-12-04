// Round three of everyday features, all on this device:
//
//   - :smile: emoji autocomplete in the message box
//   - double-tap a message to react with your top reaction
//   - a little confetti for "congrats", balloons for "happy birthday"…
//     (only on your screen, and never with "reduce motion")
//   - link cards made only from the message text (no fetching), with
//     warnings for addresses that look tricky
//   - a gallery for each chat with filters (photos, videos, files, voice, links)
//   - export a chat as a web page or text file, decrypted on this device
//   - a storage manager for downloaded photos and files
//   - "read later" and reminders on this device
//   - groups in common and shared media on someone's profile
//   - more keyboard shortcuts, game-controller bumpers, poll voter lists
//
// Nothing here talks to the relay or any other server, and nothing new is
// sent to anyone: messages and files leave this device only as they always
// did. Settings live in the app's own "fm." localStorage keys.

import { store } from "./store.js";
import { clear, openDialog, closeDialog } from "./compat.js";
import { searchEmoji, emojiName, quickReactions } from "./polish.js";
import { LINK_PATTERN, cleanName } from "./logic.js";

const $ = (id) => document.getElementById(id);
let ctx = null;
const S = () => ctx.settings;
const saveSettings = () => store.set("settings", ctx.settings);
const reduceMotion = () => { try { return matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.hasAttribute("data-reducemotion"); } catch (e) { return false; } };
const human = (n) => (n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(0) + " KB" : n < 1073741824 ? (n / 1048576).toFixed(1) + " MB" : (n / 1073741824).toFixed(2) + " GB");
// The same links the chat shows (logic.js): they end at hidden direction marks.
const LINK_RE = new RegExp(LINK_PATTERN, "gi");
const HAS_LINK = /\bhttps?:\/\/\S/i;

function makeDialog(cls, title) {
  const d = document.createElement("dialog");
  d.className = "polish-dialog " + (cls || "");
  const h = document.createElement("h2");
  h.textContent = title;
  d.appendChild(h);
  const body = document.createElement("div");
  body.className = "polish-body";
  d.appendChild(body);
  const row = document.createElement("div");
  row.className = "row";
  d.appendChild(row);
  let finished = false;
  const closers = [];
  const done = () => { closers.splice(0).forEach((fn) => { try { fn(); } catch (e) {} }); };
  const close = () => {
    if (finished) return;
    finished = true;
    try { closeDialog(d); } catch (e) {}
    if (d.parentNode) d.parentNode.removeChild(d);
    done();
  };
  d.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
  // Closed some other way (Esc handlers elsewhere call dialog.close()): tidy up too.
  d.addEventListener("close", () => { finished = true; if (d.parentNode) d.parentNode.removeChild(d); done(); });
  d.addEventListener("click", (e) => e.stopPropagation());
  const button = (label, cls2, fn) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls2 || "ghost";
    b.textContent = label;
    b.onclick = () => (fn ? fn() : close());
    row.appendChild(b);
    return b;
  };
  const show = () => {
    document.body.appendChild(d);
    openDialog(d);
    setTimeout(() => { const f = d.querySelector("input, select, button.primary, button"); if (f) try { f.focus(); } catch (e) {} }, 30);
  };
  return { d, body, row, button, close, show, onClose: (fn) => closers.push(fn) };
}
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// ---------- :emoji: autocomplete ----------

let emo = null; // { start, list, sel }

function emojiQuery() {
  const ta = $("send-text");
  const before = ta.value.slice(0, ta.selectionStart || 0);
  const m = before.match(/(^|[\s(])(:([a-z0-9_+-]{2,20}))$/i);
  return m ? { start: before.length - m[2].length, q: m[3].toLowerCase() } : null;
}

function hideEmo() {
  if (!emo) return;
  emo = null;
  const box = $("mention-list");
  if (box && box.dataset.kind === "emoji") { box.hidden = true; delete box.dataset.kind; }
}

function pickEmo(e) {
  const ta = $("send-text");
  const q = emojiQuery();
  if (!q) return hideEmo();
  const end = ta.selectionStart || 0;
  ta.value = ta.value.slice(0, q.start) + e + " " + ta.value.slice(end);
  ta.selectionStart = ta.selectionEnd = q.start + e.length + 1;
  hideEmo();
  ctx.noteEmoji(e);
  ctx.composerChanged();
  ta.focus();
}

function paintEmo() {
  const box = $("mention-list");
  clear(box);
  box.dataset.kind = "emoji";
  box.setAttribute("role", "listbox");
  box.setAttribute("aria-label", "Emoji suggestions");
  emo.list.forEach((e, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "option");
    b.setAttribute("aria-selected", i === emo.sel ? "true" : "false");
    b.className = i === emo.sel ? "on" : "";
    b.textContent = e + "  ";
    const s = el("small", "", ":" + (emojiName(e) || "") + ":");
    b.appendChild(s);
    b.onmousedown = (ev) => { ev.preventDefault(); pickEmo(e); };
    b.onclick = (ev) => { if (ev.detail === 0) pickEmo(e); };
    box.appendChild(b);
  });
  box.hidden = false;
}

function emojiInput() {
  if (S().emojiComplete === false) return hideEmo();
  const ta = $("send-text");
  // A finished :name: becomes the emoji straight away.
  const before = ta.value.slice(0, ta.selectionStart || 0);
  const done = before.match(/(^|[\s(]):([a-z0-9_+-]{2,20}):$/i);
  if (done) {
    const hit = searchEmoji(done[2].toLowerCase().replace(/_/g, " "), []).filter((e) => emojiName(e) === done[2].toLowerCase())[0] || searchEmoji(done[2].toLowerCase(), [])[0];
    if (hit) {
      const start = before.length - done[2].length - 2;
      ta.value = ta.value.slice(0, start) + hit + ta.value.slice(before.length);
      ta.selectionStart = ta.selectionEnd = start + hit.length;
      ctx.noteEmoji(hit);
      ctx.composerChanged();
      return hideEmo();
    }
  }
  const q = emojiQuery();
  if (!q) return hideEmo();
  const list = searchEmoji(q.q.replace(/_/g, " "), []).slice(0, 8);
  if (!list.length) return hideEmo();
  emo = { list, sel: 0 };
  paintEmo();
}

function emojiKeys(e) {
  if (!emo || $("mention-list").hidden || $("mention-list").dataset.kind !== "emoji") return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    e.stopPropagation();
    emo.sel = (emo.sel + (e.key === "ArrowDown" ? 1 : emo.list.length - 1)) % emo.list.length;
    paintEmo();
  } else if ((e.key === "Enter" && !e.shiftKey && !e.isComposing) || e.key === "Tab") {
    e.preventDefault();
    e.stopPropagation();
    pickEmo(emo.list[emo.sel]);
  } else if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    hideEmo();
  }
}

// ---------- double-tap to react ----------

let lastTap = null; // { mid, at, timer }

// Called for a tap/click on a message bubble. Returns true when it handled it.
export function bubbleTap(id, m, e) {
  if (S().doubleTap === false || e.detail === 0 || m.deleted || m.system) return false;
  const now = Date.now();
  if (lastTap && lastTap.mid === m.mid && now - lastTap.at < 320) {
    clearTimeout(lastTap.timer);
    lastTap = null;
    e.stopPropagation();
    const emoji = quickReactions(["❤️"])[0] || "❤️";
    ctx.react(id, m.mid, emoji);
    try { if (navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) navigator.vibrate(10); } catch (err) {}
    const bubble = e.target.closest(".bubble");
    if (bubble && !reduceMotion()) {
      const pop = el("span", "tap-heart", emoji);
      pop.setAttribute("aria-hidden", "true");
      bubble.appendChild(pop);
      setTimeout(() => pop.remove(), 800);
    }
    return true;
  }
  // First tap: wait a moment to see if a second one follows, then open the menu.
  e.stopPropagation();
  const saved = { clientX: e.clientX, clientY: e.clientY, target: e.target, stopPropagation() {}, preventDefault() {} };
  if (lastTap) clearTimeout(lastTap.timer);
  lastTap = { mid: m.mid, at: now, timer: setTimeout(() => { lastTap = null; ctx.openMenu(id, m.mid, saved); }, 260) };
  return true;
}

// ---------- message effects from words ----------

const WORD_FX = [
  [/\b(congrats|congratulations|congratz|well done|mazel tov)\b|🎉|🥳/i, "confetti"],
  [/\bhappy (birthday|bday|b-day)\b|🎂/i, "balloons"],
  [/\bhappy new year\b|🎆/i, "fireworks"],
  [/\b(love you|luv u|love u)\b/i, "hearts"],
  [/\b(let it snow|merry christmas)\b|☃️|⛄/i, "snow"],
];
// The effect a message's words call for, if any (shown only on this screen).
export function wordEffect(text) {
  if (!text || S().wordEffects === false || reduceMotion()) return "";
  for (let i = 0; i < WORD_FX.length; i++) if (WORD_FX[i][0].test(text)) return WORD_FX[i][1];
  return "";
}

// ---------- link cards from the text alone ----------

const RISKY_EXT = /\.(exe|msi|bat|cmd|scr|com|ps1|vbs|jar|apk|dmg|pkg|appimage|deb|rpm)$/i;
const SHORTENERS = /^(bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|buff\.ly|rebrand\.ly|cutt\.ly|shorturl\.at|rb\.gy|tiny\.cc)$/i;

function describe(u) {
  let url;
  try { url = new URL(u); } catch (e) { return null; }
  const host = url.hostname.replace(/^www\./, "").toLowerCase();
  const warn = [];
  if (url.protocol === "http:") warn.push("Not encrypted (http)");
  if (/(^|\.)xn--/.test(host)) warn.push("Uses look-alike letters: check the address carefully");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.indexOf(":") !== -1) warn.push("Goes to a bare IP address, not a website name");
  if (url.username || url.password) warn.push("The part before @ is hiding the real site: " + host);
  if (SHORTENERS.test(host)) warn.push("A short link: you can't tell where it really goes");
  const path = decodeURIComponent(url.pathname || "/").replace(/\/+$/, "");
  const last = path.split("/").pop() || "";
  if (RISKY_EXT.test(last)) warn.push("Downloads a program (" + last.split(".").pop().toUpperCase() + "): only open it if you trust the sender");
  let kind = "🔗", title = "";
  if (/(^|\.)(youtube\.com|youtu\.be)$/.test(host)) { kind = "▶️"; title = "YouTube video"; }
  else if (/(^|\.)wikipedia\.org$/.test(host) && /^\/wiki\//.test(path)) { kind = "📖"; title = "Wikipedia: " + last.replace(/_/g, " "); }
  else if (/(^|\.)(openstreetmap\.org)$/.test(host) || /maps\.(google|apple)\./.test(url.hostname) || /google\.[a-z.]+$/.test(host) && /^\/maps/.test(path)) { kind = "🗺️"; title = "Map"; }
  else if (/(^|\.)github\.com$/.test(host)) { kind = "💻"; title = "GitHub" + (path.split("/").filter(Boolean).slice(0, 2).length ? ": " + path.split("/").filter(Boolean).slice(0, 2).join("/") : ""); }
  else if (/\.(pdf)$/i.test(last)) { kind = "📄"; title = last; }
  else if (/\.(jpe?g|png|gif|webp|svg)$/i.test(last)) { kind = "🖼️"; title = last; }
  else if (/\.(mp4|webm|mov|mkv)$/i.test(last)) { kind = "🎬"; title = last; }
  else if (/\.(mp3|ogg|wav|flac|m4a)$/i.test(last)) { kind = "🎵"; title = last; }
  else if (last && last.length > 2 && !/^\d+$/.test(last)) title = last.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[-_+]+/g, " ").slice(0, 80);
  return { url: url.href, host, kind, title: cleanName(title, 80), warn };
}

// A card under a message for its links, made only from the address itself.
export function linkCards(m) {
  if (!m || !m.text || m.preview || S().linkCards === false) return null;
  const urls = (m.text.match(LINK_RE) || []).filter((u, i, a) => a.indexOf(u) === i).slice(0, 8);
  if (!urls.length) return null;
  const box = el("div", "link-cards");
  // The first two links, plus any later ones that need a warning.
  urls.map(describe).filter((d, i) => d && (i < 2 || d.warn.length)).slice(0, 5).forEach((d) => {
    const a = el("a", "link-card" + (d.warn.length ? " risky" : ""));
    a.href = d.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer nofollow";
    a.onclick = (e) => e.stopPropagation();
    const icon = el("span", "lc-icon", d.kind);
    icon.setAttribute("aria-hidden", "true");
    const info = el("span", "lc-info");
    info.appendChild(el("strong", "", d.host));
    if (d.title) info.appendChild(el("span", "", d.title));
    d.warn.forEach((w) => info.appendChild(el("small", "lc-warn", "⚠️ " + w)));
    a.setAttribute("aria-label", "Link to " + d.host + (d.title ? ", " + d.title : "") + (d.warn.length ? ". Warning: " + d.warn.join(". ") : ""));
    a.appendChild(icon);
    a.appendChild(info);
    box.appendChild(a);
  });
  return box.children.length ? box : null;
}

// ---------- gallery ----------

const KINDS = [
  ["photo", "Photos", (m) => m.file && /^image\//.test(m.file.type || "") && !m.file.sticker && !m.file.once],
  ["video", "Videos", (m) => m.file && /^video\//.test(m.file.type || "") && !m.file.once],
  ["file", "Files", (m) => m.file && !m.file.voice && !m.file.sticker && !m.file.once && !/^(image|video)\//.test(m.file.type || "")],
  ["voice", "Voice", (m) => m.file && !!m.file.voice],
  ["link", "Links", (m) => HAS_LINK.test(m.text || "")],
  ["sticker", "Stickers", (m) => m.file && !!m.file.sticker],
];
let galleryTab = "photo";

export function openGallery(id, start) {
  const msgs = ctx.loadChat(id).filter((m) => !m.deleted && !m.system).reverse();
  const dlg = makeDialog("gallery-dialog", "🖼️ Shared in " + ctx.chatTitle(id));
  // Each picture it shows holds the whole file in memory until it's let go:
  // closing the gallery lets go of the ones the chat itself isn't showing.
  const used = new Set();
  const urlFor = (fid) => { used.add(fid); return ctx.blobUrl(fid); };
  dlg.onClose(() => { if (ctx.unshow) ctx.unshow(Array.from(used)); });
  const tabs = el("div", "chat-filters gallery-tabs");
  tabs.setAttribute("role", "tablist");
  const search = el("input", "gallery-search");
  search.type = "search";
  search.placeholder = "Filter by name or address";
  search.setAttribute("aria-label", "Filter");
  const out = el("div", "gallery-out");
  out.setAttribute("role", "tabpanel");
  const counts = {};
  KINDS.forEach(([k, , test]) => { counts[k] = k === "link" ? msgs.reduce((n, m) => n + ((m.text || "").match(LINK_RE) || []).length, 0) : msgs.filter(test).length; });
  if (start) galleryTab = start;
  else if (!counts[galleryTab]) galleryTab = (KINDS.filter(([k]) => counts[k])[0] || KINDS[0])[0];
  const go = (mid) => { dlg.close(); ctx.openAt(id, mid); };
  const paint = () => {
    clear(tabs);
    KINDS.forEach(([k, label]) => {
      const b = el("button", k === galleryTab ? "on" : "", label + (counts[k] ? " " + counts[k] : ""));
      b.type = "button";
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", k === galleryTab ? "true" : "false");
      b.onclick = () => { galleryTab = k; paint(); };
      tabs.appendChild(b);
    });
    clear(out);
    const q = search.value.trim().toLowerCase();
    const test = KINDS.filter((x) => x[0] === galleryTab)[0][2];
    const list = msgs.filter(test);
    const grid = galleryTab === "photo" || galleryTab === "video" || galleryTab === "sticker";
    const box = el("div", grid ? "media-grid" : "media-list");
    out.appendChild(box);
    let shown = 0;
    list.forEach((m) => {
      if (shown >= 300) return;
      const f = m.file;
      const date = new Date(m.ts).toLocaleDateString([], { dateStyle: "medium" });
      if (galleryTab === "link") {
        (m.text.match(LINK_RE) || []).forEach((u) => {
          if (q && u.toLowerCase().indexOf(q) === -1) return;
          const d = describe(u);
          const row = el("div", "gallery-row");
          const a = el("a", "media-row", (d ? d.kind + " " + d.host : "") + (d && d.title ? " · " + d.title : ""));
          a.href = u;
          a.target = "_blank";
          a.rel = "noopener noreferrer nofollow";
          a.title = u;
          const small = el("small", "", u);
          a.appendChild(document.createElement("br"));
          a.appendChild(small);
          const j = el("button", "ghost small", "Show");
          j.type = "button";
          j.setAttribute("aria-label", "Show in chat, " + date);
          j.onclick = () => go(m.mid);
          row.appendChild(a);
          row.appendChild(j);
          box.appendChild(row);
          shown++;
        });
        return;
      }
      if (q && String(f.name || "").toLowerCase().indexOf(q) === -1 && String(m.text || "").toLowerCase().indexOf(q) === -1) return;
      shown++;
      if (grid) {
        const b = el("button", "media-thumb");
        b.type = "button";
        b.setAttribute("aria-label", (galleryTab === "video" ? "Video" : galleryTab === "sticker" ? "Sticker" : "Photo") + ", " + date + (m.mine ? ", from you" : ""));
        if (f.missing || !f.ready) { b.classList.add("missing"); b.textContent = f.missing ? "Not saved here" : "Arriving…"; }
        else urlFor(f.fid).then((url) => {
          if (!url) { b.classList.add("missing"); b.textContent = "Not saved here"; return; }
          const media = document.createElement(galleryTab === "video" ? "video" : "img");
          media.src = url;
          if (galleryTab === "video") { media.muted = true; media.preload = "metadata"; } else media.alt = "";
          b.appendChild(media);
        });
        b.onclick = () => go(m.mid);
        box.appendChild(b);
        return;
      }
      const row = el("div", "gallery-row");
      const info = el("button", "media-row", (galleryTab === "voice" ? "🎤 Voice message" : "📎 " + (f.name || "File")));
      info.type = "button";
      info.appendChild(document.createElement("br"));
      info.appendChild(el("small", "", [date, f.size ? human(f.size) : "", m.mine ? "from you" : ctx.shortName(m.from || id), f.duration ? Math.round(f.duration) + " s" : "", f.missing ? "not saved here" : ""].filter(Boolean).join(" · ")));
      info.onclick = () => go(m.mid);
      row.appendChild(info);
      if (galleryTab === "voice" && f.ready && !f.missing) {
        const a = document.createElement("audio");
        a.controls = true;
        a.preload = "none";
        a.setAttribute("aria-label", "Play voice message from " + date);
        urlFor(f.fid).then((url) => { if (url) a.src = url; else a.remove(); });
        row.appendChild(a);
      } else if (f.ready && !f.missing) {
        const s = el("button", "ghost small", "Save");
        s.type = "button";
        s.setAttribute("aria-label", "Save " + (f.name || "file"));
        s.onclick = () => ctx.saveFile(f);
        row.appendChild(s);
      }
      box.appendChild(row);
    });
    if (!shown) out.appendChild(el("p", "hint", q ? "Nothing matches." : "Nothing here yet."));
  };
  search.oninput = paint;
  dlg.body.appendChild(tabs);
  dlg.body.appendChild(search);
  dlg.body.appendChild(out);
  dlg.button("Close", "primary");
  paint();
  dlg.show();
}

// ---------- export ----------

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function blobToDataUrl(blob) {
  return new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => ok(""); r.readAsDataURL(blob); });
}

async function buildHtml(id, withPhotos) {
  const list = ctx.loadChat(id);
  const title = ctx.chatTitle(id);
  let budget = 40 * 1048576;
  const rows = [];
  let day = "";
  for (const m of list) {
    if (m.deleted) continue;
    const d = new Date(m.ts);
    const dk = d.toDateString();
    if (dk !== day) { day = dk; rows.push(`<li class="day">${esc(d.toLocaleDateString([], { dateStyle: "full" }))}</li>`); }
    if (m.system) { rows.push(`<li class="sys">${esc(m.text)}</li>`); continue; }
    const who = m.mine ? "You" : ctx.shortName(m.from || id);
    let body = "";
    if (m.reply) body += `<blockquote>${esc((m.reply.from === (ctx.me() || {}).username ? "You" : ctx.shortName(m.reply.from)) + ": " + (m.reply.text || ""))}</blockquote>`;
    if (m.file) {
      let shown = false;
      if (withPhotos && m.file.ready && !m.file.missing && !m.file.once && /^image\//.test(m.file.type || "") && m.file.size < budget) {
        const blob = await ctx.files.get(m.file.fid);
        if (blob && blob.size < budget) {
          const url = await blobToDataUrl(blob);
          if (url) { budget -= blob.size; body += `<img src="${esc(url)}" alt="${esc(m.file.name || "Photo")}">`; shown = true; }
        }
      }
      if (!shown) body += `<p class="att">${esc(ctx.previewText(Object.assign({}, m, { text: "" })))}${m.file.size ? " (" + human(m.file.size) + ")" : ""}</p>`;
    } else if (!m.text) body += `<p class="att">${esc(ctx.previewText(m) || "")}</p>`;
    if (m.text) body += `<p>${esc(m.text).replace(/\n/g, "<br>").replace(new RegExp(LINK_PATTERN, "gi"), (u) => `<a href="${u}" rel="noopener noreferrer nofollow">${u}</a>`)}</p>`;
    const reacts = m.reactions ? Object.keys(m.reactions).map((k) => m.reactions[k]).join(" ") : "";
    rows.push(`<li class="${m.mine ? "me" : "them"}"><div class="b"><b>${esc(who)}</b>${body}<small>${esc(d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }))}${m.edited ? " · edited" : ""}${reacts ? " · " + esc(reacts) : ""}</small></div></li>`);
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${esc(title)}</title><style>
body{font:15px/1.45 system-ui,sans-serif;margin:0;background:#eef1f5;color:#15171c}header{padding:16px;background:#2f6fed;color:#fff}header small{opacity:.85}
ul{list-style:none;margin:0 auto;padding:12px;max-width:760px}li{display:flex;margin:4px 0}li.me{justify-content:flex-end}.b{max-width:78%;padding:8px 12px;border-radius:16px;background:#fff;box-shadow:0 1px 1px rgba(0,0,0,.08);overflow-wrap:anywhere}
li.me .b{background:#d9e6ff}.b b{display:block;font-size:12px;color:#2f6fed}.b p{margin:2px 0}.b small{display:block;text-align:right;font-size:11px;color:#667}.b img{max-width:100%;border-radius:10px;margin-top:4px}
blockquote{margin:2px 0;padding:2px 8px;border-left:3px solid #2f6fed;color:#555;font-size:13px}.att{color:#555;font-style:italic}li.day,li.sys{justify-content:center;color:#667;font-size:12px;margin:12px 0}
@media (prefers-color-scheme:dark){body{background:#0f1115;color:#e7e9ee}.b{background:#1d2128}li.me .b{background:#24375f}.b small,li.day,li.sys,.att,blockquote{color:#9aa3b2}}
</style></head><body><header><strong>${esc(title)}</strong><br><small>Exported from FreeMessenger on ${esc(new Date().toLocaleString())} · ${list.length} messages · decrypted copy, keep it private</small></header><ul>${rows.join("\n")}</ul></body></html>`;
}

function buildText(id) {
  const lines = [`${ctx.chatTitle(id)} — exported ${new Date().toLocaleString()}`, ""];
  for (const m of ctx.loadChat(id)) {
    if (m.deleted) continue;
    const who = m.system ? "•" : m.mine ? "You" : ctx.shortName(m.from || id);
    lines.push(`[${new Date(m.ts).toLocaleString()}] ${who}: ${m.system ? m.text : ctx.previewText(m) || ""}`);
  }
  return lines.join("\n");
}

export function exportChat(id) {
  const dlg = makeDialog("export-dialog", "📤 Export this chat");
  const warn = el("p", "export-warn", "The file is a readable, decrypted copy of this chat. Anyone who gets it can read it, and it isn't protected by your app lock. Keep it somewhere private.");
  warn.setAttribute("role", "note");
  dlg.body.appendChild(warn);
  const fmt = el("label", "setting");
  fmt.appendChild(el("span", "", "Format"));
  const sel = document.createElement("select");
  sel.appendChild(new Option("Web page (.html), looks like the chat", "html"));
  sel.appendChild(new Option("Plain text (.txt)", "txt"));
  fmt.appendChild(sel);
  dlg.body.appendChild(fmt);
  const ph = el("label", "setting");
  ph.appendChild(el("span", "", "Include photos saved on this device (up to 40 MB)"));
  const cb = document.createElement("input");
  cb.type = "checkbox";
  ph.appendChild(cb);
  dlg.body.appendChild(ph);
  sel.onchange = () => { ph.hidden = sel.value !== "html"; };
  dlg.body.appendChild(el("p", "fine", "It's made on this device and saved straight to your downloads; nothing is uploaded."));
  dlg.button("Cancel");
  const go = dlg.button("Download", "primary", async () => {
    go.disabled = true;
    go.textContent = "Making…";
    const base = ctx.chatTitle(id).replace(/[^\w@ -]+/g, "").trim() || "chat";
    try {
      if (sel.value === "html") ctx.download(new Blob([await buildHtml(id, cb.checked)], { type: "text/html" }), base + ".html");
      else ctx.download(new Blob([buildText(id)], { type: "text/plain" }), base + ".txt");
      dlg.close();
    } catch (e) {
      go.disabled = false;
      go.textContent = "Download";
      ctx.toast("Couldn't make the file.");
    }
  });
  dlg.show();
}

// ---------- storage manager ----------

export async function openStorage() {
  const dlg = makeDialog("storage-dialog", "💾 Storage on this device");
  const top = el("div", "storage-top");
  dlg.body.appendChild(top);
  const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate().catch(() => null) : null;
  if (est && est.quota) {
    const bar = el("div", "storage-bar");
    const fill = el("span");
    fill.style.width = Math.min(100, (est.usage / est.quota) * 100).toFixed(1) + "%";
    bar.appendChild(fill);
    bar.setAttribute("role", "img");
    bar.setAttribute("aria-label", `${human(est.usage)} used of ${human(est.quota)} available`);
    top.appendChild(bar);
    top.appendChild(el("p", "hint tight", `FreeMessenger uses ${human(est.usage)} here. The browser allows up to ${human(est.quota)}.`));
  }
  const persistRow = el("div", "setting");
  persistRow.appendChild(el("span", "", "Ask the browser not to clear FreeMessenger's data when space runs low"));
  const pb = el("button", "ghost small", "Ask");
  pb.type = "button";
  persistRow.appendChild(pb);
  if (navigator.storage && navigator.storage.persisted) {
    navigator.storage.persisted().then((on) => { if (on) { pb.textContent = "On"; pb.disabled = true; } }).catch(() => {});
    pb.onclick = () => navigator.storage.persist().then((on) => { pb.textContent = on ? "On" : "Not allowed"; pb.disabled = on; if (!on) ctx.toast("The browser said no. Installing the app usually helps."); }).catch(() => {});
    top.appendChild(persistRow);
  }
  const ageRow = el("label", "setting");
  ageRow.appendChild(el("span", "", "Free up photos, videos and files"));
  const age = document.createElement("select");
  [["0", "All of them"], ["7", "Older than a week"], ["30", "Older than a month"], ["180", "Older than 6 months"]].forEach(([v, l]) => age.appendChild(new Option(l, v)));
  age.value = "30";
  ageRow.appendChild(age);
  dlg.body.appendChild(ageRow);
  dlg.body.appendChild(el("p", "fine", "Messages stay; only the downloaded files go, and they can't be downloaded again. Save anything you want to keep first."));
  const list = el("div", "storage-list");
  dlg.body.appendChild(list);
  const paint = () => {
    clear(list);
    const cutoff = Number(age.value) ? Date.now() - Number(age.value) * 86400e3 : Infinity;
    const rows = ctx.chatIds().map((id) => {
      let all = 0, n = 0, free = 0, fn = 0;
      ctx.loadChat(id).forEach((m) => {
        const f = m.file;
        if (!f || !f.ready || f.missing || f.once || !f.fid) return;
        all += f.size || 0; n++;
        if (m.ts < cutoff) { free += f.size || 0; fn++; }
      });
      return { id, all, n, free, fn };
    }).filter((r) => r.n).sort((a, b) => b.all - a.all);
    if (!rows.length) { list.appendChild(el("p", "hint", "No downloaded photos or files yet.")); return; }
    rows.forEach((r) => {
      const row = el("div", "storage-row");
      const info = el("span", "", ctx.chatTitle(r.id));
      info.appendChild(document.createElement("br"));
      info.appendChild(el("small", "", `${r.n} ${r.n === 1 ? "file" : "files"} · ${human(r.all)}`));
      const b = el("button", "ghost small danger-text", r.fn ? "Free " + human(r.free) : "Nothing to free");
      b.type = "button";
      b.disabled = !r.fn;
      b.setAttribute("aria-label", `Free ${human(r.free)} in ${ctx.chatTitle(r.id)}`);
      b.onclick = async () => {
        if (!confirm(`Remove ${r.fn} downloaded ${r.fn === 1 ? "file" : "files"} (${human(r.free)}) from ${ctx.chatTitle(r.id)} on this device? They can't be downloaded again.`)) return;
        await freeChat(r.id, cutoff);
        ctx.toast(`Freed ${human(r.free)}.`);
        paint();
      };
      row.appendChild(info);
      row.appendChild(b);
      list.appendChild(row);
    });
  };
  age.onchange = paint;
  paint();
  dlg.button("Done", "primary");
  dlg.show();
}

async function freeChat(id, cutoff) {
  const list = ctx.loadChat(id);
  const gone = [];
  list.forEach((m) => {
    const f = m.file;
    if (!f || !f.ready || f.missing || f.once || !f.fid || m.ts >= cutoff) return;
    gone.push(f.fid);
    m.file = Object.assign({}, f, { missing: true });
  });
  ctx.saveChat(id, list);
  for (const fid of gone) await ctx.files.remove(fid);
  ctx.forget(gone);
  if (ctx.active() === id) ctx.reopen(id);
}

// ---------- read later and reminders on this device ----------

const LATER = "readLater";
const later = () => (store.get(LATER, []) || []).filter((x) => x && x.id && x.mid);
const saveLater = (l) => { store.set(LATER, l.slice(-200)); paintLaterBadge(); };

export function isLater(id, mid) { return later().some((x) => x.id === id && x.mid === mid); }

export function toggleLater(id, m) {
  const l = later();
  if (l.some((x) => x.id === id && x.mid === m.mid)) {
    saveLater(l.filter((x) => !(x.id === id && x.mid === m.mid)));
    return ctx.toast("Removed from Read later.");
  }
  l.push({ id, mid: m.mid, added: Date.now(), at: 0, text: (m.text || ctx.previewText(m) || "").slice(0, 200), from: m.mine ? "You" : ctx.shortName(m.from || id) });
  saveLater(l);
  ctx.toast("Saved to Read later (⋯ → Read later).");
}

// A reminder that fires on this device while FreeMessenger is open.
export function remindHere(id, m, at) {
  const l = later().filter((x) => !(x.id === id && x.mid === m.mid));
  l.push({ id, mid: m.mid, added: Date.now(), at, text: (m.text || ctx.previewText(m) || "").slice(0, 200), from: m.mine ? "You" : ctx.shortName(m.from || id) });
  saveLater(l);
  ctx.toast(`I'll remind you ${new Date(at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}, while FreeMessenger is open on this device.`);
}

function checkDue() {
  if (!ctx || !ctx.me()) return;
  const now = Date.now();
  const l = later();
  let changed = false;
  l.forEach((x) => {
    if (x.at && !x.fired && x.at <= now) {
      x.fired = true;
      changed = true;
      ctx.remindNow(x.id, x.text ? x.from + ": " + x.text : "A message you asked to be reminded about");
    }
  });
  if (changed) saveLater(l);
}

function paintLaterBadge() {
  const b = $("later-btn");
  if (!b) return;
  const n = later().length;
  b.textContent = "🔖 Read later" + (n ? ` (${n})` : "");
}

export function openLater() {
  const dlg = makeDialog("later-dialog", "🔖 Read later");
  const box = el("div", "later-list");
  dlg.body.appendChild(box);
  const paint = () => {
    clear(box);
    const l = later().sort((a, b) => (a.at || a.added) - (b.at || b.added));
    if (!l.length) { box.appendChild(el("p", "hint", "Nothing saved. Tap a message → 🔖 Read later, or ⏰ Remind me.")); return; }
    l.forEach((x) => {
      const row = el("div", "later-row");
      const open = el("button", "media-row", ctx.chatTitle(x.id));
      open.type = "button";
      open.appendChild(document.createElement("br"));
      open.appendChild(el("small", "", (x.from ? x.from + ": " : "") + (x.text || "")));
      if (x.at) open.appendChild(el("small", "later-when", (x.fired ? "⏰ Reminded " : "⏰ ") + new Date(x.at).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })));
      open.onclick = () => { dlg.close(); ctx.openAt(x.id, x.mid); };
      const done = el("button", "ghost small", "Done");
      done.type = "button";
      done.setAttribute("aria-label", "Remove from Read later");
      done.onclick = () => { saveLater(later().filter((y) => !(y.id === x.id && y.mid === x.mid))); paint(); };
      row.appendChild(open);
      row.appendChild(done);
      box.appendChild(row);
    });
  };
  paint();
  dlg.button("Close", "primary");
  dlg.show();
}

// ---------- profile: groups in common, shared media ----------

export function profileExtras(name) {
  const dlg = $("profile-dialog");
  if (!dlg) return;
  let box = $("profile-extra");
  if (!box) {
    box = el("div", "profile-extra");
    box.id = "profile-extra";
    const err = $("profile-error");
    dlg.insertBefore(box, err || null);
  }
  clear(box);
  const me = ctx.me();
  if (!me || name === me.username) { box.hidden = true; return; }
  box.hidden = false;
  const groups = ctx.chatIds().filter((id) => id.slice(0, 2) === "g:" && !ctx.chat(id).left && (ctx.chat(id).members || []).indexOf(name) !== -1);
  const h = el("h3", "settings-head", groups.length ? `Groups in common (${groups.length})` : "No groups in common");
  box.appendChild(h);
  if (groups.length) {
    const gl = el("div", "profile-groups");
    groups.slice(0, 12).forEach((id) => {
      const b = el("button", "chip", ctx.chatTitle(id));
      b.type = "button";
      b.onclick = () => { closeDialog(dlg); ctx.openChat(id); };
      gl.appendChild(b);
    });
    box.appendChild(gl);
  }
  if (!ctx.chat(name)) return;
  const media = ctx.loadChat(name).filter((m) => !m.deleted && m.file && m.file.ready && !m.file.missing && !m.file.once && !m.file.sticker && /^(image|video)\//.test(m.file.type || "")).slice(-6).reverse();
  const all = ctx.loadChat(name).filter((m) => !m.deleted && (m.file || HAS_LINK.test(m.text || ""))).length;
  const h2 = el("h3", "settings-head", "Shared with you");
  box.appendChild(h2);
  if (media.length) {
    const grid = el("div", "media-grid profile-media");
    // Let go of these pictures when the profile closes (see openGallery).
    if (ctx.unshow) dlg.addEventListener("close", () => ctx.unshow(media.map((m) => m.file.fid)), { once: true });
    media.forEach((m) => {
      const b = el("button", "media-thumb");
      b.type = "button";
      b.setAttribute("aria-label", "Photo or video from " + new Date(m.ts).toLocaleDateString());
      ctx.blobUrl(m.file.fid).then((url) => {
        if (!url) return b.remove();
        const media2 = document.createElement(/^video/.test(m.file.type) ? "video" : "img");
        media2.src = url;
        if (media2.tagName === "IMG") media2.alt = ""; else media2.muted = true;
        b.appendChild(media2);
      });
      b.onclick = () => { closeDialog(dlg); ctx.openAt(name, m.mid); };
      grid.appendChild(b);
    });
    box.appendChild(grid);
  }
  const seeAll = el("button", "ghost small", all ? `See all ${all} photos, files and links` : "Nothing shared yet");
  seeAll.type = "button";
  seeAll.disabled = !all;
  seeAll.onclick = () => { closeDialog(dlg); openGallery(name); };
  box.appendChild(seeAll);
}

// ---------- poll voters ----------

export function pollVoters(poll) {
  const dlg = makeDialog("voters-dialog", "📊 " + poll.q);
  const votes = poll.votes || {};
  const voters = Object.keys(votes);
  poll.options.forEach((opt, i) => {
    const who = voters.filter((v) => votes[v].indexOf(i) !== -1);
    const h = el("h3", "settings-head", `${opt} — ${who.length} ${who.length === 1 ? "vote" : "votes"}${poll.quiz === i ? " ✅" : ""}`);
    dlg.body.appendChild(h);
    const p = el("p", "hint tight", who.length ? who.map((v) => (ctx.me() && v === ctx.me().username ? "You" : ctx.shortName(v))).join(", ") : "Nobody yet");
    dlg.body.appendChild(p);
  });
  dlg.button("Close", "primary");
  dlg.show();
}

// ---------- keyboard and controllers ----------

const typing = (t) => t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);

function initKeys() {
  window.addEventListener("keydown", (e) => {
    if (!ctx.appVisible() || e.defaultPrevented) return;
    const k = (e.key || "").toLowerCase();
    const mod = e.ctrlKey || e.metaKey;
    const id = ctx.active();
    const inChat = id && !$("convo").hidden;
    // Ctrl/⌘+↑: edit your last message, even with text in the box.
    if (mod && !e.shiftKey && !e.altKey && e.key === "ArrowUp" && inChat) { e.preventDefault(); ctx.editLast(); return; }
    if (mod && e.shiftKey && !e.altKey && k === "m" && inChat) { e.preventDefault(); ctx.toggleMute(id); return; }
    if (e.altKey && !mod && !e.shiftKey) {
      if (k === "g" && inChat) { e.preventDefault(); openGallery(id); return; }
      if (k === "l") { e.preventDefault(); openLater(); return; }
      if (k === "a" && inChat) { e.preventDefault(); ctx.toggleArchive(id); return; }
      if (k === "s" && inChat) { e.preventDefault(); ctx.starLast(); return; }
      if (k === "e" && inChat && !typing(e.target)) { e.preventDefault(); exportChat(id); return; }
    }
  }, true);
}

function initPads() {
  const map = ctx.gamepadMap;
  if (!map) return;
  const step = (dir) => {
    const rows = Array.prototype.slice.call(document.querySelectorAll("#contacts li[data-id]"));
    if (!rows.length) return;
    const ids = rows.map((r) => r.dataset.id);
    let i = ids.indexOf(ctx.active());
    i = i === -1 ? 0 : Math.max(0, Math.min(ids.length - 1, i + dir));
    ctx.openChat(ids[i]);
  };
  const page = (dir) => { const l = $("messages"); if (l && ctx.active()) l.scrollBy ? l.scrollBy({ top: dir * l.clientHeight * 0.8, behavior: reduceMotion() ? "auto" : "smooth" }) : (l.scrollTop += dir * l.clientHeight * 0.8); };
  if (!map[4]) map[4] = () => step(-1); // LB: previous chat
  if (!map[5]) map[5] = () => step(1);  // RB: next chat
  if (!map[6]) map[6] = () => page(-1); // LT: scroll up
  if (!map[7]) map[7] = () => page(1);  // RT: scroll down
}

export const SHORTCUTS = [
  ["Ctrl / ⌘ + ↑", "Edit your last message"],
  ["Ctrl / ⌘ + Shift + M", "Mute or unmute this chat"],
  ["Alt + G", "Photos, files and links in this chat"],
  ["Alt + L", "Read later"],
  ["Alt + A", "Archive this chat (or unarchive)"],
  ["Alt + S", "Star their last message"],
  ["Alt + E", "Export this chat"],
  [":name in the message box", "Emoji suggestions (:smile → 😄); ↑ ↓ and Enter or Tab pick one"],
  ["Double-tap a message", "React with your top reaction"],
  ["Controller LB / RB, LT / RT", "Previous / next chat, scroll messages"],
];

// ---------- settings ----------

export function fillSettings() {
  const s = S();
  const set = (id, v) => { if ($(id)) $(id).checked = v; };
  set("set-doubletap", s.doubleTap !== false);
  set("set-wordfx", s.wordEffects !== false);
  set("set-linkcards", s.linkCards !== false);
  set("set-emojicomplete", s.emojiComplete !== false);
}

function initSettings() {
  const bind = (id, key) => { const e = $(id); if (e) e.addEventListener("change", () => { S()[key] = e.checked; saveSettings(); if (key === "linkCards" && ctx.active()) ctx.reopen(ctx.active()); }); };
  bind("set-doubletap", "doubleTap");
  bind("set-wordfx", "wordEffects");
  bind("set-linkcards", "linkCards");
  bind("set-emojicomplete", "emojiComplete");
  const on = (id, fn) => { const e = $(id); if (e) e.addEventListener("click", fn); };
  on("storage-btn", () => openStorage());
  on("later-btn", () => { const m = $("menu"); if (m) m.hidden = true; openLater(); });
}

// ---------- phone polish ----------

function initPhone() {
  const ta = $("send-text");
  if (!ta) return;
  const hint = () => ta.setAttribute("enterkeyhint", S().enterSends === false ? "enter" : "send");
  hint();
  const enter = $("set-enter");
  if (enter) enter.addEventListener("change", () => setTimeout(hint, 0));
  ta.setAttribute("autocapitalize", "sentences");
  ta.setAttribute("aria-keyshortcuts", "Control+E");
}

export function init(c) {
  ctx = c;
  initSettings();
  initKeys();
  initPads();
  initPhone();
  const ta = $("send-text");
  if (ta) {
    // After the app's own composer listeners (@mentions, / commands), which
    // hide the shared suggestion list when they have nothing to show.
    setTimeout(() => ta.addEventListener("input", emojiInput), 0);
    ta.addEventListener("blur", () => setTimeout(hideEmo, 150));
    // Capture on the form, so the picker gets Enter/Tab/arrows before sending.
    const form = $("send-form");
    if (form) form.addEventListener("keydown", emojiKeys, true);
  }
  paintLaterBadge();
  checkDue();
  setInterval(checkDue, 20000);
}
