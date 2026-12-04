// Everyday polish on top of the chat screen, all kept on this device:
//
//   - edit history for edited messages (the earlier versions you received)
//   - recent emoji: reactions and the picker learn what you use, plus emoji search
//   - an "unread messages" line, and a count on the jump-to-latest button
//   - a formatting toolbar (bold, italic, strike, code, spoiler, quote)
//   - slash commands: /shrug /me /tableflip /spoiler /poll /schedule …
//   - a colour and pattern for each chat
//   - mute until a time you pick
//   - notification previews (name and text / name only / nothing)
//   - hide the screen when switching apps, high contrast
//   - unlock the app lock with a fingerprint, face or device PIN (WebAuthn)
//   - swipe a message to reply, swipe a chat to archive or mark it read
//   - more keyboard shortcuts and screen-reader labels
//
// Nothing here talks to the relay or any other server. Settings live in the
// app's own "fm." localStorage keys. The app hands in what it needs through
// init(ctx), so this file never reaches into app.js's variables.

import { store } from "./store.js";
import { clear, openDialog, closeDialog } from "./compat.js";

const $ = (id) => document.getElementById(id);
let ctx = null;
const S = () => ctx.settings;
const saveSettings = () => store.set("settings", ctx.settings);

// ---------- small dialog helper ----------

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
  const close = () => {
    if (finished) return;
    finished = true;
    try { closeDialog(d); } catch (e) {}
    if (d.parentNode) d.parentNode.removeChild(d);
  };
  d.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
  d.addEventListener("click", (e) => e.stopPropagation());
  const button = (label, cls2, fn) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls2 || "ghost";
    b.textContent = label;
    b.onclick = () => fn ? fn() : close();
    row.appendChild(b);
    return b;
  };
  const show = () => {
    document.body.appendChild(d);
    openDialog(d);
    setTimeout(() => { const f = d.querySelector("input, select, button.primary, button"); if (f) try { f.focus(); } catch (e) {} }, 30);
  };
  return { d, body, button, close, show };
}

// ---------- edit history ----------

// The patch for an edited message: the new text, plus the text it replaces
// added to the message's local history (never sent anywhere).
export function editPatch(m, text, ts) {
  const history = (Array.isArray(m.history) ? m.history : []).concat(m.text === text ? [] : [{ text: m.text || "", ts: m.edited || m.ts }]).slice(-20);
  return { text, edited: ts, history };
}

export function showHistory(m) {
  const dlg = makeDialog("history-dialog", "🕓 Edit history");
  const list = document.createElement("ol");
  list.className = "history-list";
  const versions = [{ text: m.text, ts: m.edited || m.ts, now: true }].concat((m.history || []).slice().reverse());
  versions.forEach((v, i) => {
    const li = document.createElement("li");
    const when = document.createElement("small");
    when.textContent = (v.now ? "Now · " : i === versions.length - 1 ? "Original · " : "") + new Date(v.ts).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    const t = document.createElement("div");
    t.className = "history-text";
    t.textContent = v.text || "(empty)";
    li.appendChild(when);
    li.appendChild(t);
    list.appendChild(li);
  });
  dlg.body.appendChild(list);
  const p = document.createElement("p");
  p.className = "fine";
  p.textContent = "Earlier versions are kept only on this device, from when the edits arrived here.";
  dlg.body.appendChild(p);
  dlg.button("Close", "primary");
  dlg.show();
}

// ---------- recent emoji ----------

const RECENT_KEY = "emoji.recent";
const recentList = () => (store.get(RECENT_KEY, []) || []).filter((r) => r && typeof r.e === "string");

export function noteEmoji(e) {
  if (!e) return;
  const now = Date.now();
  const list = recentList().filter((r) => r.e !== e);
  const old = recentList().filter((r) => r.e === e)[0];
  list.unshift({ e, n: (old ? old.n : 0) + 1, t: now });
  store.set(RECENT_KEY, list.slice(0, 40));
}

// Most used lately first: uses, fading with age (half-life about a week).
export function recentEmoji(max) {
  const now = Date.now();
  return recentList()
    .map((r) => ({ e: r.e, score: r.n * Math.pow(0.5, (now - (r.t || now)) / (7 * 86400e3)) + (now - (r.t || 0) < 3600e3 ? 2 : 0) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, max || 32)
    .map((r) => r.e);
}

// The six quick reactions: your recent ones first, then the defaults.
export function quickReactions(defaults) {
  const out = [];
  recentEmoji(6).concat(defaults).forEach((e) => { if (out.indexOf(e) === -1 && out.length < 6) out.push(e); });
  return out;
}

// Words for emoji search. Not every emoji has words; the category names
// ("animals", "food"…) match the rest.
const WORDS = (
  "😀 grin smile happy|😃 smile happy joy|😄 smile laugh happy|😁 grin teeth|😆 laugh lol|😅 sweat relief nervous|🤣 rofl rolling laugh|😂 joy tears laugh lol crying|" +
  "🙂 smile slight|🙃 upside down silly|😉 wink|😊 blush smile shy|😇 angel innocent halo|🥰 love hearts adore|😍 heart eyes love crush|🤩 star struck wow|😘 kiss blow|" +
  "😋 yum tasty delicious|😛 tongue|😜 wink tongue crazy|🤪 zany crazy silly|🤑 money rich|🤗 hug hugs|🤭 oops giggle|🤫 shush quiet secret|🤔 think thinking hmm|" +
  "🤐 zip mouth secret|🤨 raised eyebrow suspicious|😐 neutral meh|😑 expressionless|😶 speechless silent|😏 smirk|😒 unamused meh|🙄 eye roll whatever|😬 grimace awkward|" +
  "😌 relieved calm|😔 pensive sad|😪 sleepy|🤤 drool|😴 sleep tired zzz|😷 mask sick|🤒 sick fever ill|🤕 hurt injured|🤢 nausea sick|🤮 vomit sick|🥵 hot heat|🥶 cold freezing|" +
  "🥴 woozy drunk|😵 dizzy|🤯 mind blown exploding|🤠 cowboy|🥳 party celebrate birthday|😎 cool sunglasses|🤓 nerd geek|🧐 monocle curious|😕 confused|😟 worried|" +
  "🙁 frown sad|😮 wow surprised oh|😲 astonished shocked|😳 flushed embarrassed|🥺 pleading puppy please|😨 fear scared|😰 anxious sweat|😥 sad relieved|😢 cry sad tear|" +
  "😭 sob crying sad|😱 scream fear shocked|😖 confounded|😞 disappointed sad|😓 sweat downcast|😩 weary tired|😫 tired exhausted|🥱 yawn bored tired|😤 triumph huff|" +
  "😡 angry mad rage|😠 angry mad|🤬 swearing cursing angry|😈 devil evil smile|👿 devil angry|💀 skull dead dying lol|☠️ skull crossbones danger|💩 poop poo|🤡 clown|" +
  "👻 ghost boo halloween|👽 alien ufo|🤖 robot bot|😺 cat smile|😹 cat joy laugh|😻 cat love|🙀 cat scream|" +
  "👋 wave hello hi bye|✋ hand stop high five|👌 ok okay perfect|✌️ peace victory|🤞 fingers crossed luck hope|🤟 love you|🤘 rock metal|🤙 call me shaka|👈 left point|" +
  "👉 right point|👆 up point|👇 down point|☝️ one up point|👍 thumbs up yes like ok good|👎 thumbs down no dislike bad|✊ fist|👊 punch fist bump|👏 clap applause bravo|" +
  "🙌 raised hands hooray celebrate|🤝 handshake deal agree|🙏 pray please thanks thank you hope|✍️ write writing|💪 muscle strong flex|🧠 brain smart think|👀 eyes look see|" +
  "🤦 facepalm|🤷 shrug dunno whatever|🙋 raise hand hi|🙇 bow sorry|💃 dance dancing|🕺 dance disco|🏃 run running|🚶 walk walking|" +
  "❤️ red heart love|🧡 orange heart|💛 yellow heart|💚 green heart|💙 blue heart|💜 purple heart|🖤 black heart|🤍 white heart|💔 broken heart sad|💕 hearts love|💖 sparkling heart love|" +
  "💯 hundred perfect 100|🔥 fire lit hot|✨ sparkles magic shiny|⭐ star|🌟 star glowing|💫 dizzy star|⚡ lightning zap|💥 boom collision|💤 zzz sleep|💬 speech chat|🎉 party tada celebrate|" +
  "🎊 confetti celebrate|🎂 birthday cake|🎁 gift present|🎈 balloon party|🏆 trophy win winner|🥇 gold medal first|⚽ soccer football|🏀 basketball|🎮 game gaming controller|🎵 music note|" +
  "🎶 music notes song|🎤 mic sing karaoke|🎧 headphones music|📷 camera photo|📞 phone call|📱 phone mobile|💻 laptop computer|⌨️ keyboard|💡 idea bulb light|📌 pin|📎 paperclip attach|" +
  "✅ check done yes|❌ cross no wrong|❓ question|❗ exclamation|⚠️ warning|🚫 no forbidden|💰 money bag|💸 money flying|🛒 cart shopping|⏰ alarm clock time|⌛ hourglass time wait|" +
  "🐶 dog puppy|🐱 cat kitty|🐭 mouse|🐰 rabbit bunny|🦊 fox|🐻 bear|🐼 panda|🐨 koala|🐯 tiger|🦁 lion|🐮 cow|🐷 pig|🐸 frog|🐵 monkey|🙈 see no evil monkey|🙉 hear no evil|🙊 speak no evil|" +
  "🐔 chicken|🐧 penguin|🐦 bird|🦄 unicorn|🐝 bee|🦋 butterfly|🐢 turtle|🐍 snake|🐙 octopus|🐬 dolphin|🐳 whale|🦈 shark|🌸 flower blossom|🌹 rose flower|🌻 sunflower|🌈 rainbow|" +
  "☀️ sun sunny|🌙 moon night|☁️ cloud|🌧️ rain|❄️ snow snowflake cold|⛄ snowman|🌊 wave ocean sea|🍎 apple|🍌 banana|🍓 strawberry|🍉 watermelon|🍕 pizza|🍔 burger hamburger|🍟 fries|" +
  "🌭 hot dog|🌮 taco|🍣 sushi|🍜 noodles ramen|🍩 donut doughnut|🍪 cookie|🍰 cake|🍫 chocolate|🍿 popcorn|☕ coffee tea|🍺 beer|🍻 cheers beers|🍷 wine|🥂 cheers champagne toast|" +
  "🚗 car|🚕 taxi|🚌 bus|🚀 rocket launch|✈️ plane flight travel|🏠 house home|🏖️ beach holiday|🗺️ map|🎄 christmas tree|🎃 pumpkin halloween|🇺🇸 usa america flag|🏳️‍🌈 rainbow pride flag"
).split("|").map((s) => { const i = s.indexOf(" "); return [s.slice(0, i), s.slice(i + 1)]; });
const WORD_MAP = {};
WORDS.forEach(([e, w]) => { WORD_MAP[e] = w; });
export const emojiName = (e) => (WORD_MAP[e] || "").split(" ")[0] || "";

// all: the app's picker categories [[icon, name, [emoji…]], …]
export function searchEmoji(q, all) {
  q = String(q || "").trim().toLowerCase();
  if (!q) return [];
  const out = [];
  const add = (e) => { if (out.indexOf(e) === -1) out.push(e); };
  WORDS.forEach(([e, w]) => { if ((" " + w).indexOf(" " + q) !== -1) add(e); });
  (all || []).forEach((c) => { if (String(c[1]).toLowerCase().indexOf(q) === 0) c[2].forEach(add); });
  return out.slice(0, 120);
}

// ---------- unread line and jump-to-latest count ----------

let unseen = 0;
export function nearBottom() {
  const list = $("messages");
  return !list || list.scrollHeight - list.scrollTop - list.clientHeight < 120;
}
function paintUnseen() {
  const btn = $("scroll-bottom");
  if (!btn) return;
  let badge = btn.querySelector(".unseen");
  if (!badge) { badge = document.createElement("span"); badge.className = "unseen"; btn.appendChild(badge); }
  badge.textContent = unseen > 99 ? "99+" : String(unseen);
  badge.hidden = !unseen;
  btn.setAttribute("aria-label", unseen ? `Jump to latest (${unseen} new)` : "Jump to latest");
}
// A message from someone else arrived while you were reading further up.
export function noteIncoming() { unseen++; paintUnseen(); }
export function resetUnseen() { unseen = 0; paintUnseen(); }

// Puts an "N unread messages" line above the first unread one and scrolls to it.
// Returns true if it did.
export function markUnread(list, mid, n) {
  const el = list.querySelector(`[data-mid="${mid}"]`);
  if (!el) return false;
  const sep = document.createElement("li");
  sep.className = "day unread-line";
  sep.id = "unread-line";
  sep.textContent = n === 1 ? "1 unread message" : `${n} unread messages`;
  el.parentNode.insertBefore(sep, el);
  const go = () => { try { sep.scrollIntoView({ block: "start" }); } catch (e) { sep.scrollIntoView(); } };
  go();
  // On phones the chat only becomes visible after this runs; scroll again once it's laid out.
  (window.requestAnimationFrame || setTimeout)(go);
  return true;
}

function jumpUnreadOrLatest() {
  const line = $("unread-line");
  const list = $("messages");
  if (!list) return;
  // First press: the unread line (if any); after that: the latest message.
  if (line && !line.dataset.visited) { line.dataset.visited = "1"; line.scrollIntoView({ block: "start" }); return; }
  if (ctx.showLatest) ctx.showLatest(); else list.scrollTop = list.scrollHeight;
}

// ---------- formatting toolbar ----------

let barPinned = false;
function showFormatBar(on) {
  const bar = $("format-bar");
  if (!bar) return;
  bar.hidden = !on;
}
function selectionInComposer() {
  const ta = $("send-text");
  return document.activeElement === ta && ta.selectionStart !== ta.selectionEnd;
}
function syncFormatBar() { if (!barPinned) showFormatBar(selectionInComposer()); }

// "> " in front of each selected line (or the current one); again to remove.
function quoteLines() {
  const ta = $("send-text");
  const v = ta.value;
  let a = ta.selectionStart || 0, b = ta.selectionEnd || 0;
  a = v.lastIndexOf("\n", a - 1) + 1;
  const endNl = v.indexOf("\n", b > a && v[b - 1] === "\n" ? b - 1 : b);
  b = endNl === -1 ? v.length : endNl;
  const lines = v.slice(a, b).split("\n");
  const all = lines.every((l) => /^> ?/.test(l));
  const out = lines.map((l) => (all ? l.replace(/^> ?/, "") : "> " + l)).join("\n");
  ta.value = v.slice(0, a) + out + v.slice(b);
  ta.selectionStart = a;
  ta.selectionEnd = a + out.length;
  ctx.composerChanged();
}

function initFormatBar() {
  const bar = $("format-bar");
  if (!bar) return;
  bar.addEventListener("mousedown", (e) => { if (e.target.closest("button")) e.preventDefault(); }); // keep the selection
  bar.addEventListener("click", (e) => {
    e.stopPropagation();
    const b = e.target.closest("button");
    if (!b) return;
    if (b.id === "format-close") { barPinned = false; showFormatBar(false); $("send-text").focus(); return; }
    const ta = $("send-text");
    if (ta.disabled) return;
    ta.focus();
    if (b.dataset.line) quoteLines();
    else if (b.dataset.mark) ctx.wrapSelection(b.dataset.mark);
  });
  const ta = $("send-text");
  ["select", "keyup", "mouseup", "touchend"].forEach((ev) => ta.addEventListener(ev, () => setTimeout(syncFormatBar, 0)));
  ta.addEventListener("blur", () => setTimeout(() => { if (!barPinned && !(document.activeElement && bar.contains(document.activeElement))) showFormatBar(false); }, 150));
  const open = $("attach-format-btn");
  if (open) open.onclick = () => { barPinned = true; showFormatBar(true); ta.focus(); };
}
export const toggleFormatBar = () => { barPinned = !barPinned || $("format-bar").hidden; showFormatBar(barPinned); };

// ---------- slash commands ----------

const COMMANDS = [
  { cmd: "shrug", args: "[text]", hint: "Adds ¯\\_(ツ)_/¯", text: (a) => (a ? a + " " : "") + "¯\\_(ツ)_/¯" },
  { cmd: "tableflip", args: "[text]", hint: "(╯°□°)╯︵ ┻━┻", text: (a) => (a ? a + " " : "") + "(╯°□°)╯︵ ┻━┻" },
  { cmd: "unflip", args: "[text]", hint: "┬─┬ノ( º _ ºノ)", text: (a) => (a ? a + " " : "") + "┬─┬ノ( º _ ºノ)" },
  { cmd: "lenny", args: "[text]", hint: "( ͡° ͜ʖ ͡°)", text: (a) => (a ? a + " " : "") + "( ͡° ͜ʖ ͡°)" },
  { cmd: "me", args: "<action>", hint: "Say what you're doing: /me waves", need: true, text: (a) => "_" + ctx.myName() + " " + a + "_" },
  { cmd: "spoiler", args: "<text>", hint: "Hidden until tapped", need: true, text: (a) => "||" + a + "||" },
  { cmd: "bold", args: "<text>", hint: "Bold text", need: true, text: (a) => "**" + a + "**" },
  { cmd: "italic", args: "<text>", hint: "Italic text", need: true, text: (a) => "_" + a + "_" },
  { cmd: "code", args: "<text>", hint: "Code", need: true, text: (a) => (a.indexOf("\n") !== -1 ? "```\n" + a + "\n```" : "`" + a + "`") },
  { cmd: "quote", args: "<text>", hint: "A quote block", need: true, text: (a) => a.split("\n").map((l) => "> " + l).join("\n") },
  { cmd: "poll", args: "[question]", hint: "Start a poll", run: (a) => ctx.openPoll(a) },
  { cmd: "schedule", args: "[text]", hint: "Send it later", run: (a) => ctx.openSchedule(a) },
  { cmd: "search", args: "<words>", hint: "Search this chat", run: (a) => ctx.searchChat(a) },
  { cmd: "date", args: "", hint: "Jump to a date", run: () => ctx.jumpToDate() },
  { cmd: "format", args: "", hint: "Show the formatting toolbar", run: () => { barPinned = true; showFormatBar(true); } },
  { cmd: "help", args: "", hint: "List these commands", run: () => showCommands() },
];

// Commands matching what's typed so far ("/sh" → shrug), for the suggestion list.
export function commandMatches(typed) {
  const m = String(typed || "").match(/^\/([a-z]*)$/i);
  if (!m) return [];
  const q = m[1].toLowerCase();
  return COMMANDS.filter((c) => c.cmd.indexOf(q) === 0).map((c) => ({
    label: "/" + c.cmd + (c.args ? " " + c.args : ""),
    hint: c.hint,
    insert: "/" + c.cmd + (c.args ? " " : ""),
    instant: !c.args && !!c.run,
  }));
}

// Runs a typed command. Returns null (not a command: send it as typed),
// { text } (send this instead) or { handled: true } (done, send nothing).
export function runSlash(raw) {
  const m = String(raw || "").match(/^\/([a-z]+)(?:[ \t]+([\s\S]*))?$/i);
  if (!m) return null;
  const c = COMMANDS.filter((x) => x.cmd === m[1].toLowerCase())[0];
  if (!c) return null;
  const arg = (m[2] || "").trim();
  if (c.need && !arg) { ctx.toast(`Type something after /${c.cmd}, like: /${c.cmd} ${c.cmd === "me" ? "waves" : "hello"}`); return { handled: true, keep: true }; }
  if (c.run) { c.run(arg); return { handled: true }; }
  return { text: c.text(arg) };
}

function showCommands() {
  const dlg = makeDialog("commands-dialog", "⌨️ Slash commands");
  const dl = document.createElement("dl");
  dl.className = "shortcuts";
  COMMANDS.forEach((c) => {
    const dt = document.createElement("dt");
    const k = document.createElement("kbd");
    k.textContent = "/" + c.cmd + (c.args ? " " + c.args : "");
    dt.appendChild(k);
    const dd = document.createElement("dd");
    dd.textContent = c.hint;
    dl.appendChild(dt);
    dl.appendChild(dd);
  });
  dlg.body.appendChild(dl);
  const p = document.createElement("p");
  p.className = "fine";
  p.textContent = "Type / in a chat to see these and your quick replies. Commands just change the text before it's encrypted and sent.";
  dlg.body.appendChild(p);
  dlg.button("Done", "primary");
  dlg.show();
}

// ---------- chat colour and pattern ----------

export const CHAT_COLORS = ["", "#2f6fed", "#7c3aed", "#c026d3", "#db2777", "#dc2626", "#ea580c", "#ca8a04", "#16a34a", "#0d9488", "#0891b2", "#475569", "#111827"];
export const PATTERNS = [["", "None"], ["dots", "Dots"], ["grid", "Grid"], ["stripes", "Stripes"], ["scales", "Scales"], ["zigzag", "Zigzag"], ["checks", "Checks"], ["rings", "Rings"], ["weave", "Weave"]];

function readable(hex) {
  const h = String(hex || "").replace("#", "");
  if (h.length !== 6) return "#ffffff";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? "#15171c" : "#ffffff";
}
function rgba(hex, a) {
  const h = String(hex || "").replace("#", "");
  if (h.length !== 6) return "";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

// Applies a chat's own colour (your bubbles, buttons) and pattern, or clears them.
export function applyChatStyle(style) {
  const convo = $("convo");
  if (!convo) return;
  const color = style && /^#[0-9a-f]{6}$/i.test(style.color || "") ? style.color : "";
  const props = ["--mine", "--mine-text", "--accent", "--accent-text", "--pat"];
  if (color) {
    convo.style.setProperty("--mine", color);
    convo.style.setProperty("--mine-text", readable(color));
    convo.style.setProperty("--accent", color);
    convo.style.setProperty("--accent-text", readable(color));
    convo.style.setProperty("--pat", rgba(color, 0.2));
  } else props.forEach((p) => convo.style.removeProperty(p));
  let layer = $("chat-pattern");
  if (!layer) {
    layer = document.createElement("div");
    layer.id = "chat-pattern";
    layer.setAttribute("aria-hidden", "true");
    const bg = $("chat-bg");
    if (bg && bg.parentNode) bg.parentNode.insertBefore(layer, bg.nextSibling);
  }
  const pat = style && PATTERNS.some((p) => p[0] && p[0] === style.pattern) ? style.pattern : "";
  if (pat) layer.setAttribute("data-pattern", pat); else layer.removeAttribute("data-pattern");
}

export function editChatStyle(id, current, onSave) {
  const start = { color: (current && current.color) || "", pattern: (current && current.pattern) || "" };
  const pick = { color: start.color, pattern: start.pattern };
  const dlg = makeDialog("chatstyle-dialog", "🎨 Chat colour and pattern");
  const p = document.createElement("p");
  p.className = "hint tight";
  p.textContent = "Only you see this. It colours your bubbles and buttons in " + ctx.chatTitle(id) + ".";
  dlg.body.appendChild(p);
  const colors = document.createElement("div");
  colors.className = "swatches";
  colors.setAttribute("role", "radiogroup");
  colors.setAttribute("aria-label", "Colour");
  const pats = document.createElement("div");
  pats.className = "pattern-picks";
  pats.setAttribute("role", "radiogroup");
  pats.setAttribute("aria-label", "Pattern");
  const paint = () => {
    Array.prototype.forEach.call(colors.children, (b) => { b.classList.toggle("on", b.dataset.c === pick.color); b.setAttribute("aria-checked", b.dataset.c === pick.color ? "true" : "false"); });
    Array.prototype.forEach.call(pats.children, (b) => { b.classList.toggle("on", b.dataset.p === pick.pattern); b.setAttribute("aria-checked", b.dataset.p === pick.pattern ? "true" : "false"); });
    applyChatStyle(pick);
  };
  CHAT_COLORS.forEach((c) => {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.c = c;
    b.setAttribute("role", "radio");
    b.className = "swatch" + (c ? "" : " none");
    if (c) b.style.background = c;
    b.textContent = c ? "" : "Auto";
    b.setAttribute("aria-label", c ? "Colour " + c : "Default colour");
    b.onclick = () => { pick.color = c; paint(); };
    colors.appendChild(b);
  });
  PATTERNS.forEach(([k, label]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.p = k;
    b.setAttribute("role", "radio");
    b.className = "pattern-pick";
    const sw = document.createElement("span");
    sw.className = "pattern-sample";
    if (k) sw.setAttribute("data-pattern", k);
    const t = document.createElement("span");
    t.textContent = label;
    b.appendChild(sw);
    b.appendChild(t);
    b.onclick = () => { pick.pattern = k; paint(); };
    pats.appendChild(b);
  });
  const h1 = document.createElement("h3");
  h1.className = "settings-head";
  h1.textContent = "Colour";
  const h2 = document.createElement("h3");
  h2.className = "settings-head";
  h2.textContent = "Pattern";
  dlg.body.appendChild(h1);
  dlg.body.appendChild(colors);
  dlg.body.appendChild(h2);
  dlg.body.appendChild(pats);
  dlg.button("Cancel", "ghost", () => { applyChatStyle(start); dlg.close(); });
  dlg.button("Save", "primary", () => { dlg.close(); onSave(pick.color || pick.pattern ? { color: pick.color || undefined, pattern: pick.pattern || undefined } : null); });
  dlg.d.addEventListener("cancel", () => applyChatStyle(start));
  paint();
  dlg.show();
}

// ---------- pick a date and time ----------

export function pickTime(title, defaultAt, done) {
  const dlg = makeDialog("time-dialog", title);
  const input = document.createElement("input");
  input.type = "datetime-local";
  input.className = "time-pick";
  const pad = (n) => String(n).padStart(2, "0");
  const t = new Date(defaultAt);
  t.setSeconds(0, 0);
  input.value = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}`;
  const label = document.createElement("label");
  label.textContent = "Until";
  label.appendChild(input);
  dlg.body.appendChild(label);
  const err = document.createElement("p");
  err.className = "error";
  err.setAttribute("role", "alert");
  dlg.body.appendChild(err);
  dlg.button("Cancel");
  dlg.button("OK", "primary", () => {
    // Browsers without a date picker show a text box: accept "2026-12-24 18:30" too.
    const at = new Date(String(input.value).replace(" ", "T")).getTime();
    if (!(at > Date.now() + 30e3)) { err.textContent = "Pick a time in the future."; return; }
    dlg.close();
    done(at);
  });
  dlg.show();
}

// ---------- notifications, screen shield, contrast ----------

// What a notification shows: "full" (name and text), "name" (who wrote) or "none".
export const notifyMode = () => (S() && S().notifyPreview) || "full";

function applyContrast() {
  const want = (S() && S().contrast) || "auto";
  let high = want === "high";
  if (want === "auto") try { high = !!(window.matchMedia && (matchMedia("(prefers-contrast: more)").matches || matchMedia("(forced-colors: active)").matches)); } catch (e) {}
  if (high) document.documentElement.setAttribute("data-contrast", "high"); else document.documentElement.removeAttribute("data-contrast");
}

function shield(on) {
  if (on && S() && S().shield) document.documentElement.setAttribute("data-shield", "");
  else document.documentElement.removeAttribute("data-shield");
}
function initShield() {
  document.addEventListener("visibilitychange", () => shield(document.hidden));
  window.addEventListener("pagehide", () => shield(true));
  window.addEventListener("pageshow", () => shield(document.hidden));
  // Losing focus to another window (desktop app switchers, phone recents),
  // but not to a frame inside the page (the services viewer, the suite switcher).
  window.addEventListener("blur", () => setTimeout(() => {
    const a = document.activeElement;
    if (a && a.tagName === "IFRAME") return;
    if (!document.hasFocus()) shield(true);
  }, 0));
  window.addEventListener("focus", () => shield(false));
  document.addEventListener("pointerdown", () => shield(false), true);
}

// ---------- unlock with fingerprint / face / device PIN (WebAuthn) ----------
//
// A convenience on top of the PIN lock, like the PIN itself a screen lock
// only: the account keys aren't touched. The credential lives in this
// device's authenticator; only its id is kept here.

const PASSKEY = "lock.passkey";
const b64u = (buf) => btoa(String.fromCharCode.apply(null, new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/") + "===".slice((String(s).length + 3) % 4)), (c) => c.charCodeAt(0));
const rand = (n) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return a; };

let bioAvailable = false;
async function checkBio() {
  try {
    bioAvailable = !!(window.PublicKeyCredential && window.isSecureContext && PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable &&
      await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
  } catch (e) { bioAvailable = false; }
  paintBio();
}
export const hasPasskey = () => !!store.get(PASSKEY, null);

function paintBio() {
  const row = $("lock-bio-row"), btn = $("lock-bio-btn"), lockBtn = $("lock-bio");
  const pinOn = !!store.get("lock", null);
  if (row) row.hidden = !bioAvailable || !pinOn;
  if (btn) btn.textContent = hasPasskey() ? "Turn off" : "Turn on";
  if (lockBtn) lockBtn.hidden = !bioAvailable || !hasPasskey();
}

async function enrollBio() {
  if (hasPasskey()) {
    store.remove(PASSKEY);
    paintBio();
    return ctx.toast("Fingerprint / face unlock is off. Your PIN still works.");
  }
  if (!store.get("lock", null)) return ctx.toast("Set an app lock PIN first.");
  try {
    const me = ctx.me();
    const cred = await navigator.credentials.create({ publicKey: {
      challenge: rand(32),
      rp: { name: "FreeMessenger app lock" },
      user: { id: rand(16), name: me ? "@" + me.username : "FreeMessenger", displayName: me ? "@" + me.username + " (app lock)" : "FreeMessenger app lock" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "discouraged" },
      timeout: 60000,
      attestation: "none",
    } });
    if (!cred) return;
    store.set(PASSKEY, { id: b64u(cred.rawId), at: Date.now() });
    paintBio();
    ctx.toast("Done. Unlock FreeMessenger with your fingerprint, face or device PIN.");
  } catch (e) {
    if (e && e.name === "NotAllowedError") return;
    ctx.toast("This device couldn't set that up.");
  }
}

export async function unlockWithBio() {
  const pk = store.get(PASSKEY, null);
  if (!pk) return false;
  try {
    const challenge = rand(32);
    const a = await navigator.credentials.get({ publicKey: {
      challenge,
      allowCredentials: [{ type: "public-key", id: unb64u(pk.id), transports: ["internal"] }],
      userVerification: "required",
      timeout: 60000,
    } });
    if (!a || b64u(a.rawId) !== pk.id) return false;
    // The browser fills in what was asked; check it answered this request.
    const client = JSON.parse(new TextDecoder().decode(a.response.clientDataJSON));
    if (client.type !== "webauthn.get" || client.challenge !== b64u(challenge)) return false;
    const flags = new Uint8Array(a.response.authenticatorData)[32];
    if (!(flags & 0x04)) return false; // user verified (fingerprint, face or device PIN)
    ctx.unlock();
    return true;
  } catch (e) {
    return false;
  }
}

// ---------- swipe gestures ----------

const swipeOn = () => !S() || S().swipe !== false;
let swallowClick = 0;

function swipeable(container, rowSel, opts) {
  let st = null;
  container.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch" || !swipeOn() || e.clientX < 24 || e.clientX > window.innerWidth - 24) return;
    const row = e.target.closest(rowSel);
    if (!row || !container.contains(row) || e.target.closest("audio, video, input, a, .reaction-row")) return;
    st = { row, x: e.clientX, y: e.clientY, dx: 0, id: e.pointerId, moving: false, dead: false };
  });
  container.addEventListener("pointermove", (e) => {
    if (!st || e.pointerId !== st.id || st.dead) return;
    const dx = e.clientX - st.x, dy = e.clientY - st.y;
    if (!st.moving) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { st.dead = true; return; }
      if (Math.abs(dx) < 12) return;
      if (!opts.allow(st.row, dx)) { st.dead = true; return; }
      st.moving = true;
      st.row.classList.add("swiping");
    }
    st.dx = Math.max(-110, Math.min(110, dx));
    if (!opts.allow(st.row, st.dx)) st.dx = 0;
    st.row.style.transform = `translateX(${st.dx}px)`;
    const hint = opts.hint(st.row, st.dx);
    st.row.setAttribute("data-swipe", Math.abs(st.dx) >= opts.at ? hint : "");
  });
  const end = (e) => {
    if (!st || (e && e.pointerId !== st.id)) return;
    const s = st;
    st = null;
    if (!s.moving) return;
    s.row.classList.remove("swiping");
    s.row.style.transform = "";
    s.row.removeAttribute("data-swipe");
    swallowClick = Date.now();
    if (Math.abs(s.dx) >= opts.at) {
      try { if (navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) navigator.vibrate(12); } catch (err) {}
      opts.done(s.row, s.dx);
    }
  };
  container.addEventListener("pointerup", end);
  container.addEventListener("pointercancel", end);
  // A swipe isn't a tap: don't open the chat / message menu afterwards.
  container.addEventListener("click", (e) => { if (Date.now() - swallowClick < 400) { e.stopPropagation(); e.preventDefault(); } }, true);
}

function initSwipes() {
  const msgs = $("messages"), chats = $("contacts");
  if (msgs) swipeable(msgs, "li[data-mid]", {
    at: 60,
    allow: (row, dx) => dx > 0 && !row.classList.contains("system") && !$("send-text").disabled,
    hint: () => "↩",
    done: (row) => ctx.replyTo(row.dataset.mid),
  });
  if (chats) swipeable(chats, "li[data-id]", {
    at: 80,
    allow: () => true,
    hint: (row, dx) => (dx < 0 ? (ctx.chat(row.dataset.id) || {}).archived ? "Unarchive" : "Archive" : ctx.isUnread(row.dataset.id) ? "Read" : "Unread"),
    done: (row, dx) => (dx < 0 ? ctx.toggleArchive(row.dataset.id) : ctx.toggleUnread(row.dataset.id)),
  });
}

// ---------- keyboard ----------

function initKeys() {
  // Capture phase on window, so these run before the older shortcut handlers.
  window.addEventListener("keydown", (e) => {
    if (!ctx.appVisible() || e.defaultPrevented) return;
    const k = (e.key || "").toLowerCase();
    const mod = e.ctrlKey || e.metaKey;
    // Alt+Shift+↑/↓: previous / next chat with unread messages.
    if (e.altKey && e.shiftKey && !mod && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      // Before the plain Alt+↑/↓ handlers, which would also switch chats.
      e.preventDefault();
      e.stopImmediatePropagation();
      const rows = Array.prototype.slice.call(document.querySelectorAll("#contacts li[data-id]"));
      const ids = rows.map((r) => r.dataset.id);
      const cur = ids.indexOf(ctx.active());
      const order = e.key === "ArrowDown" ? ids.slice(cur + 1).concat(ids.slice(0, cur + 1)) : ids.slice(0, Math.max(cur, 0)).reverse().concat(ids.slice(Math.max(cur, 0)).reverse());
      const next = order.filter((id) => id !== ctx.active() && ctx.isUnread(id))[0];
      if (next) ctx.openChat(next); else ctx.toast("No other unread chats.");
      return;
    }
    if (mod && e.shiftKey && !e.altKey && k === "f") { e.preventDefault(); ctx.globalSearch(); return; }
    if (e.altKey && !mod && !e.shiftKey && ctx.active() && !$("convo").hidden) {
      if (k === "j") { e.preventDefault(); jumpUnreadOrLatest(); return; }
      if (k === "p") { e.preventDefault(); ctx.jumpPinned(); return; }
      if (k === "u") { e.preventDefault(); ctx.toggleUnread(ctx.active()); return; }
      if (k === "r") { e.preventDefault(); ctx.replyLast(); return; }
    }
    if (e.key === "Escape" && !$("format-bar").hidden && document.activeElement === $("send-text")) { barPinned = false; showFormatBar(false); }
  }, true);
}

// ---------- screen readers ----------

function labelIcons(root) {
  Array.prototype.forEach.call((root || document).querySelectorAll("button:not([aria-label])"), (b) => {
    const text = (b.textContent || "").replace(/[\s‍️]/g, "");
    // Buttons that are only an icon or emoji: use their tooltip as the name.
    if (b.title && (!text || /^[^\w]{1,3}$/.test(text))) b.setAttribute("aria-label", b.title);
  });
}

function initA11y() {
  const list = $("messages");
  // Not a live region: the list is redrawn when a chat opens (and as you
  // scroll), which would read out dozens of old messages. New messages are
  // announced on their own (quality.js announce()).
  if (list) { list.setAttribute("role", "log"); list.setAttribute("aria-label", "Messages"); list.setAttribute("aria-live", "off"); }
  const contacts = $("contacts");
  if (contacts) contacts.setAttribute("aria-label", "Chats");
  labelIcons(document);
  try {
    let pending = false;
    new MutationObserver(() => {
      if (pending) return;
      pending = true;
      setTimeout(() => { pending = false; labelIcons(document); }, 300);
    }).observe(document.body, { childList: true, subtree: true });
  } catch (e) {}
}

// ---------- voice message waveform ----------

const waves = new Map(); // fid -> peaks
let decoding = Promise.resolve();
const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;

async function peaksFor(fid, url) {
  if (waves.has(fid)) return waves.get(fid);
  const job = decoding.then(async () => {
    const buf = await (await fetch(url)).arrayBuffer();
    const ac = new OfflineCtx(1, 2, 44100);
    const audio = await new Promise((ok, fail) => { const p = ac.decodeAudioData(buf, ok, fail); if (p && p.catch) p.catch(fail); });
    const data = audio.getChannelData(0);
    const n = 48, step = Math.max(1, Math.floor(data.length / n));
    const peaks = [];
    for (let i = 0; i < n; i++) {
      let max = 0;
      for (let j = i * step, end = Math.min(data.length, j + step); j < end; j += 16) { const v = Math.abs(data[j]); if (v > max) max = v; }
      peaks.push(max);
    }
    const top = Math.max.apply(null, peaks) || 1;
    return peaks.map((p) => Math.max(0.08, p / top));
  });
  decoding = job.catch(() => {});
  const peaks = await job;
  waves.set(fid, peaks);
  return peaks;
}

// Draws the voice message's shape above its player; tap it to jump there.
export function waveform(box, url, audio, fid) {
  if (!OfflineCtx || !window.fetch || !box || !audio) return;
  const canvas = document.createElement("canvas");
  canvas.className = "waveform";
  canvas.setAttribute("aria-hidden", "true");
  canvas.width = 192;
  canvas.height = 32;
  box.insertBefore(canvas, audio);
  let peaks = null;
  const draw = () => {
    if (!peaks) return;
    const c = canvas.getContext("2d");
    const w = canvas.width, h = canvas.height;
    c.clearRect(0, 0, w, h);
    const color = getComputedStyle(canvas).color || "#888";
    const done = audio.duration ? audio.currentTime / audio.duration : 0;
    const bw = w / peaks.length;
    peaks.forEach((p, i) => {
      c.globalAlpha = (i + 0.5) / peaks.length <= done ? 1 : 0.4;
      c.fillStyle = color;
      const bh = Math.max(2, p * (h - 4));
      c.fillRect(i * bw + 1, (h - bh) / 2, Math.max(1, bw - 2), bh);
    });
    c.globalAlpha = 1;
  };
  peaksFor(fid, url).then((p) => { peaks = p; draw(); }).catch(() => { canvas.remove(); });
  audio.addEventListener("timeupdate", draw);
  audio.addEventListener("ended", draw);
  canvas.onclick = (e) => {
    e.stopPropagation();
    if (!audio.duration || !isFinite(audio.duration)) { audio.play(); return; }
    const r = canvas.getBoundingClientRect();
    audio.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * audio.duration;
    if (audio.paused) audio.play();
  };
}

// ---------- settings ----------

export function fillSettings() {
  const s = S();
  if ($("set-notify-preview")) $("set-notify-preview").value = s.notifyPreview || "full";
  if ($("set-shield")) $("set-shield").checked = !!s.shield;
  if ($("set-contrast")) $("set-contrast").value = s.contrast || "auto";
  if ($("set-swipe")) $("set-swipe").checked = s.swipe !== false;
  paintBio();
}

export function lockChanged() { if (!store.get("lock", null)) store.remove(PASSKEY); paintBio(); }
export const lockShown = () => paintBio();

function initSettings() {
  const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
  on("set-notify-preview", "change", () => {
    S().notifyPreview = $("set-notify-preview").value;
    saveSettings();
    // The service worker reads this for notifications while the app is closed.
    ctx.files.put("notifyPrivacy", S().notifyPreview);
  });
  on("set-shield", "change", () => { S().shield = $("set-shield").checked; saveSettings(); });
  on("set-contrast", "change", () => { S().contrast = $("set-contrast").value; saveSettings(); applyContrast(); });
  on("set-swipe", "change", () => { S().swipe = $("set-swipe").checked; saveSettings(); });
  on("lock-bio-btn", "click", enrollBio);
  on("lock-bio", "click", () => unlockWithBio().then((ok) => { if (!ok && $("lock-error")) $("lock-error").textContent = "Not recognised. Try again or use your PIN."; }));
  try {
    ["(prefers-contrast: more)", "(forced-colors: active)"].forEach((q) => {
      const m = window.matchMedia(q);
      if (m.addEventListener) m.addEventListener("change", applyContrast); else if (m.addListener) m.addListener(applyContrast);
    });
  } catch (e) {}
}

export function init(c) {
  ctx = c;
  applyContrast();
  initSettings();
  initFormatBar();
  initShield();
  initSwipes();
  initKeys();
  initA11y();
  const list = $("messages");
  if (list) list.addEventListener("scroll", () => { if (unseen && nearBottom()) resetUnseen(); }, { passive: true });
  paintUnseen();
  checkBio();
}
