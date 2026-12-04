// Startup order: app.js runs start() (and every other top-level call) only
// after all the top-level let/const it can reach exist. Before, start() ran
// mid-file, so opening a chat at startup (?to=, a shared link) or touching
// the connection banner hit `presence` / `appVisible` / `afterUnlock` before
// their lines ran ("Cannot access … before initialization" here, a TypeError
// in the bundled app.min.js).
//
// Two checks: a static one on the source, and the real app.js loaded in a
// small stand-in page (ids and `hidden` taken from index.html) with a signed-in
// user, a chat that has no messages yet, ?to=<token> and ?share=. Mock data
// only, no network.
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const app = src("app.js").replace(/\r\n/g, "\n");

// Top-level statements: lines that start at column 0 (the file's style).
function topLevel(code) {
  const lines = code.split("\n");
  const decls = [], boots = [];
  lines.forEach((l, i) => {
    const d = /^(?:let|const|class)\s+([A-Za-z_$][\w$]*)/.exec(l);
    if (d) decls.push({ name: d[1], line: i + 1 });
    if (/^\s{0,2}start\(\);/.test(l) && /^if \(me\) \{$/.test(lines[i - 1] || "")) boots.push(i + 1);
  });
  return { decls, boots };
}

test("the top-level start() call comes after every top-level let/const/class", () => {
  const { decls, boots } = topLevel(app);
  assert.equal(boots.length, 1, "exactly one top-level `if (me) { start(); }` boot block");
  const late = decls.filter((d) => d.line > boots[0]);
  assert.deepEqual(late.map((d) => d.name + ":" + d.line), [], "declared after the boot call");
});

test("no one-tick workaround is left around opening a chat at startup", () => {
  const i = app.indexOf("\nfunction start() {");
  const body = app.slice(i, app.indexOf("\n}\n", i));
  assert.doesNotMatch(body, /setTimeout\(.*openChatToken/);
});

// ---------- a small page ----------

const html = src("index.html");
const pageIds = new Map();
for (const m of html.matchAll(/<([a-zA-Z][\w-]*)\b([^>]*?)\sid="([^"]+)"([^>]*)>/g)) {
  pageIds.set(m[3], { tag: m[1].toUpperCase(), hidden: /\shidden(\s|=|$)/.test(" " + m[2] + " " + m[4] + " ") });
}

const listeners = new WeakMap();
function on(t, type, fn) {
  if (!listeners.has(t)) listeners.set(t, new Map());
  const m = listeners.get(t);
  if (!m.has(type)) m.set(type, []);
  m.get(type).push(fn);
}
function fire(t, type, ev) {
  const m = listeners.get(t);
  const e = Object.assign({ type, target: t, preventDefault() {}, stopPropagation() {} }, ev);
  if (m && m.get(type)) for (const f of m.get(type).slice()) f(e);
  if (typeof t["on" + type] === "function") t["on" + type](e);
}

class El {
  constructor(tag, id) {
    this.tagName = tag;
    this.nodeName = tag;
    this.nodeType = 1;
    this.id = id || "";
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.value = "";
    this.children = [];
    this.parentNode = null;
    this.style = { setProperty() {}, removeProperty() {}, getPropertyValue: () => "" };
    this.dataset = {};
    this.attrs = new Map();
    this._text = "";
    this._html = "";
    this.scrollTop = 0; this.scrollHeight = 0; this.clientHeight = 0; this.clientWidth = 0;
    this.offsetWidth = 0; this.offsetHeight = 0; this.offsetTop = 0;
    this.selectionStart = 0; this.selectionEnd = 0;
    this.files = [];
    this.options = [];
    const cls = new Set();
    this.classList = {
      add: (...c) => c.forEach((x) => cls.add(x)),
      remove: (...c) => c.forEach((x) => cls.delete(x)),
      toggle: (c, f) => { const on = f === undefined ? !cls.has(c) : !!f; if (on) cls.add(c); else cls.delete(c); return on; },
      contains: (c) => cls.has(c),
      replace: (a, b) => { cls.delete(a); cls.add(b); },
      [Symbol.iterator]: () => cls.values(),
      get length() { return cls.size; },
    };
    Object.defineProperty(this, "className", { get: () => [...cls].join(" "), set: (v) => { cls.clear(); String(v).split(/\s+/).filter(Boolean).forEach((x) => cls.add(x)); } });
  }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  get firstElementChild() { return this.firstChild; }
  get lastElementChild() { return this.lastChild; }
  get childNodes() { return this.children; }
  get childElementCount() { return this.children.length; }
  get nextSibling() { const p = this.parentNode; return p ? p.children[p.children.indexOf(this) + 1] || null : null; }
  get previousSibling() { const p = this.parentNode; return p ? p.children[p.children.indexOf(this) - 1] || null : null; }
  get nextElementSibling() { return this.nextSibling; }
  get previousElementSibling() { return this.previousSibling; }
  get parentElement() { return this.parentNode; }
  get isConnected() { return true; }
  get open() { return this.attrs.has("open"); }
  set open(v) { if (v) this.attrs.set("open", ""); else this.attrs.delete("open"); }
  set textContent(v) { this._text = String(v == null ? "" : v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set innerText(v) { this.textContent = v; }
  get innerText() { return this.textContent; }
  set innerHTML(v) { this._html = String(v); this.children = []; this._text = ""; parseInto(this, this._html); }
  get innerHTML() { return this._html; }
  appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
  append(...cs) { cs.forEach((c) => this.appendChild(typeof c === "string" ? document.createTextNode(c) : c)); }
  prepend(...cs) { cs.reverse().forEach((c) => this.insertBefore(typeof c === "string" ? document.createTextNode(c) : c, this.firstChild)); }
  insertBefore(c, ref) {
    if (c.parentNode) c.parentNode.removeChild(c);
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
    return c;
  }
  insertAdjacentElement(_, c) { return this.appendChild(c); }
  insertAdjacentHTML() {}
  replaceChildren(...cs) { this.children = []; this.append(...cs); }
  replaceWith(n) { const p = this.parentNode; if (p) { p.insertBefore(n, this); p.removeChild(this); } }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  cloneNode() { return new El(this.tagName); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === "hidden") this.hidden = true; }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  removeAttribute(k) { this.attrs.delete(k); if (k === "hidden") this.hidden = false; }
  hasAttribute(k) { return this.attrs.has(k); }
  toggleAttribute(k, f) { const on = f === undefined ? !this.attrs.has(k) : !!f; if (on) this.attrs.set(k, ""); else this.attrs.delete(k); return on; }
  addEventListener(t, f) { on(this, t, f); }
  removeEventListener() {}
  dispatchEvent(e) { fire(this, e.type, e); return true; }
  // Elements from index.html have markup this stand-in doesn't model: their
  // own parts come back as empty elements.
  querySelector(sel) { return findIn(this, sel) || (this.fromPage ? new El("DIV") : null); }
  querySelectorAll(sel) { const r = findIn(this, sel); return r ? [r] : []; }
  getElementsByTagName() { return []; }
  closest() { return null; }
  matches() { return false; }
  contains(n) { while (n) { if (n === this) return true; n = n.parentNode; } return false; }
  focus() { document.activeElement = this; }
  blur() {}
  click() { fire(this, "click", {}); }
  select() {}
  setSelectionRange() {}
  scrollIntoView() {}
  scrollTo() {}
  scrollBy() {}
  showModal() { this.open = true; }
  show() { this.open = true; }
  close() { if (this.open) { this.open = false; fire(this, "close", {}); } }
  getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }; }
  getClientRects() { return []; }
  animate() { return { finished: Promise.resolve(), cancel() {}, onfinish: null }; }
  getContext() { return null; }
  play() { return Promise.resolve(); }
  pause() {}
  load() {}
  attachShadow() { return new El("SHADOW"); }
}
// Enough of innerHTML for the app's small fixed templates: tags, class, text.
const VOID = /^(br|hr|img|input|meta|link|source|wbr)$/i;
function parseInto(root, html) {
  let cur = root;
  for (const m of html.matchAll(/<\/([\w-]+)\s*>|<([\w-]+)((?:\s+[^\s=>]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g)) {
    if (m[1]) { if (cur !== root) cur = cur.parentNode; continue; }
    if (m[4]) { if (cur.children.length) cur.appendChild(document.createTextNode(m[4])); else cur._text += m[4]; continue; }
    const el = new El(m[2].toUpperCase());
    for (const a of (m[3] || "").matchAll(/([^\s=]+)(?:="([^"]*)")?/g)) {
      if (a[1] === "class") el.className = a[2] || "";
      else el.setAttribute(a[1], a[2] == null ? "" : a[2]);
    }
    cur.appendChild(el);
    if (!VOID.test(m[2])) cur = el;
  }
}

// Only the simple selectors app code uses on its own new elements: tag, .class.
function findIn(root, sel) {
  const s = String(sel).trim();
  const one = /^([a-zA-Z][\w-]*)?(?:\.([\w-]+))?$/.exec(s);
  if (!one) return null;
  const want = (n) => (!one[1] || n.tagName === one[1].toUpperCase()) && (!one[2] || n.classList.contains(one[2]));
  const walk = (n) => { for (const c of n.children) { if (c instanceof El && want(c)) return c; const r = walk(c); if (r) return r; } return null; };
  return walk(root);
}

const byId = new Map();
const body = new El("BODY");
const docEl = new El("HTML");
const head = new El("HEAD");
const errors = [];

function setupPage(search) {
  const mem = new Map(), sess = new Map();
  const storage = (m) => {
    const s = {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
      clear: () => m.clear(),
      key: (i) => [...m.keys()][i] || null,
      get length() { return m.size; },
    };
    // Object.keys(localStorage) lists the stored keys, like a real browser.
    return new Proxy(s, { ownKeys: () => [...m.keys()], getOwnPropertyDescriptor: (t, k) => (m.has(k) ? { value: m.get(k), enumerable: true, configurable: true } : Object.getOwnPropertyDescriptor(t, k)) });
  };
  for (const [id, info] of pageIds) { const e = new El(info.tag, id); e.hidden = info.hidden; e.fromPage = true; byId.set(id, e); }
  const g = globalThis;
  const def = (k, v) => Object.defineProperty(g, k, { value: v, writable: true, configurable: true });
  def("window", g);
  def("self", g);
  def("localStorage", storage(mem));
  def("sessionStorage", storage(sess));
  def("navigator", { userAgent: "test", language: "en", languages: ["en"], onLine: true, platform: "test", maxTouchPoints: 0, hardwareConcurrency: 4, getGamepads: () => [] });
  const loc = { protocol: "http:", hostname: "localhost", host: "localhost", origin: "http://localhost", pathname: "/", search, hash: "" };
  Object.defineProperty(loc, "href", { get: () => loc.origin + loc.pathname + loc.search + loc.hash, enumerable: true });
  def("location", loc);
  def("history", { state: null, replaceState(_, __, url) { const u = new URL(url, loc.origin); loc.pathname = u.pathname; loc.search = u.search; loc.hash = u.hash; }, pushState() {}, back() {} });
  def("document", {
    documentElement: docEl, body, head, hidden: false, visibilityState: "visible", activeElement: body, title: "",
    readyState: "complete", referrer: "", cookie: "", fonts: { ready: Promise.resolve() },
    getElementById: (id) => byId.get(id) || null,
    createElement: (t) => new El(String(t).toUpperCase()),
    createElementNS: (_, t) => new El(String(t).toUpperCase()),
    createTextNode: (t) => { const n = new El("#text"); n._text = String(t); n.nodeType = 3; return n; },
    createDocumentFragment: () => new El("#fragment"),
    querySelector: (sel) => findIn(body, sel),
    querySelectorAll: () => [],
    getElementsByTagName: () => [],
    addEventListener: (t, f) => on(document, t, f),
    removeEventListener() {},
    hasFocus: () => true,
    execCommand: () => false,
  });
  def("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  def("addEventListener", (t, f) => on(g, t, f));
  def("removeEventListener", () => {});
  def("dispatchEvent", () => true);
  def("getComputedStyle", () => new Proxy({}, { get: (_, k) => (k === "getPropertyValue" ? () => "" : "") }));
  def("requestAnimationFrame", (f) => setTimeout(() => f(Date.now()), 16));
  def("cancelAnimationFrame", (t) => clearTimeout(t));
  def("requestIdleCallback", (f) => setTimeout(() => f({ timeRemaining: () => 10, didTimeout: false }), 1));
  def("innerWidth", 1280); def("innerHeight", 800); def("devicePixelRatio", 1);
  def("screen", { width: 1280, height: 800, orientation: { type: "landscape-primary" } });
  def("scrollTo", () => {});
  def("alert", () => {}); def("confirm", () => false); def("prompt", () => null);
  def("open", () => null);
  def("BroadcastChannel", undefined);
  def("indexedDB", undefined);
  def("Notification", undefined);
  def("MutationObserver", class { observe() {} disconnect() {} takeRecords() { return []; } });
  def("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  def("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  def("Image", class extends El { constructor() { super("IMG"); } });
  def("Audio", class extends El { constructor() { super("AUDIO"); } });
  def("HTMLElement", El);
  def("Element", El);
  def("Node", El);
  def("HTMLDialogElement", El);
  def("Event", class { constructor(type, o) { this.type = type; Object.assign(this, o); } preventDefault() {} stopPropagation() {} });
  def("CustomEvent", g.Event);
  def("KeyboardEvent", g.Event);
  // Timers never keep the test process alive.
  const st = g.setTimeout, si = g.setInterval;
  def("setTimeout", (f, ms, ...a) => { const t = st(() => { try { f(...a); } catch (e) { errors.push(e); } }, ms); if (t && t.unref) t.unref(); return t; });
  def("setInterval", (f, ms, ...a) => { const t = si(() => { try { f(...a); } catch (e) { errors.push(e); } }, ms); if (t && t.unref) t.unref(); return t; });
  setupPage.last = sess;
  return { mem, sess, loc };
}

const tick = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); });
const isOrderBug = (e) => e instanceof ReferenceError || /before initialization|is not defined/.test(String(e && e.message));
process.on("uncaughtException", (e) => errors.push(e));
process.on("unhandledRejection", (e) => errors.push(e));

// Signs "alice" in and loads a fresh copy of app.js with this address.
// bob: a chat with no messages yet; carol: a contact (known key) with no
// chat; bobby: a chat with messages.
let boots = 0;
async function boot(params, signedIn = true) {
  errors.length = 0;
  byId.clear();
  body.children = [];
  const { mem, loc } = setupPage("");
  const put = (k, v) => mem.set("fm." + k, JSON.stringify(v));
  if (signedIn) put("identity", { username: "alice", sigPub: { kty: "EC", crv: "P-256", x: "x", y: "y" }, ecdhPub: { kty: "EC", crv: "P-256", x: "x", y: "y" } });
  put("backedUp", true);
  put("privacyNotice4", true);
  put("chats", { bob: { type: "dm", last: 0, unread: 0, preview: "" }, bobby: { type: "dm", last: Date.now() - 1000, unread: 0, preview: "hi" } });
  put("peers", { bob: { x: "b" }, carol: { x: "c" }, bobby: { x: "d" } });
  // A Free app's chat token for bob (fccard.js keeps them in fm.fcTokens).
  const Fc = await import("../fccard.js");
  const token = Fc.chatTokens(() => JSON.parse(mem.get("fm.fcTokens") || "{}"), (t) => mem.set("fm.fcTokens", JSON.stringify(t))).tokenFor("bob");
  loc.search = "?" + params.replace("{bob}", encodeURIComponent(token));
  await import("../app.js?boot=" + ++boots);
  const orderBugs = errors.filter(isOrderBug);
  assert.deepEqual(orderBugs.map((e) => e.stack || String(e)), [], "no use-before-declaration while starting");
  await tick(100);
  assert.deepEqual(errors.filter(isOrderBug).map((e) => e.stack || String(e)), [], "no use-before-declaration just after starting");
  assert.equal(byId.get("app").hidden, !signedIn, "start() ran when signed in");
  if (signedIn) assert.equal(loc.search, "", "the parameters are taken off the address");
  return { loc, sess: setupPage.last };
}

test("?to=<token> opens that chat (one with no messages yet) right at startup", async () => {
  await boot("to={bob}");
  assert.ok(body.classList.contains("in-convo"), "the chat is open");
  assert.match(byId.get("peer-name").textContent, /bob/);
});

test("?share= with ?to=: Send to… lists chats without messages and contacts; typing filters and picks", async () => {
  await boot("share=Hello%20there&to={bob}");
  const dialog = body.children.find((c) => c.classList.contains("picker-dialog"));
  assert.ok(dialog, "Send to… picker opened");
  const input = findIn(dialog, "input");
  const list = findIn(dialog, ".picker-list");
  const labels = () => list.children.map((b) => b.textContent);
  const type = (v) => { input.value = v; input.oninput(); };

  const all = labels();
  assert.ok(all[0].includes("@bob") && all[0].includes("Suggested"), "the ?to= chat is offered first: " + all[0]);
  assert.ok(all.some((t) => t.includes("@carol")), "a contact without a chat is listed: " + all);
  assert.ok(all.some((t) => t.includes("@bobby")), "a chat with messages is listed");

  type("car");
  const found = labels().filter((t) => !/New chat with/.test(t));
  assert.deepEqual(found.map((t) => t.includes("@carol")), [true], "typing filters the list: " + labels());
  type("@carol");
  assert.ok(labels()[0].includes("@carol"), "@username of a contact without a chat: " + labels());
  type("@bob");
  assert.ok(labels()[0].includes("@bob") && !labels()[0].includes("@bobby"), "the exact @username comes first: " + labels());
  assert.ok(list.children[0].classList.contains("on"), "and is selected");
  assert.ok(!labels().some((t) => /New chat with/.test(t)), "no 'new chat' row for a known contact");
  type("bob");
  assert.ok(labels()[0].includes("@bob") && !labels()[0].includes("@bobby"), "also without the @: " + labels());
  type("@zed_new");
  assert.ok(labels().some((t) => t.includes("New chat with @zed_new")), "an unknown username can still be tried");

  // Enter on the typed contact puts the text in that chat's message box.
  type("@carol");
  input.onkeydown({ key: "Enter", preventDefault() {}, stopPropagation() {} });
  await tick(50);
  assert.match(byId.get("peer-name").textContent, /carol/);
  assert.equal(byId.get("send-text").value, "Hello there");
  assert.deepEqual(errors.filter(isOrderBug), []);
});

test("?action=saved opens Saved messages at startup", async () => {
  await boot("action=saved");
  assert.ok(body.classList.contains("in-convo"));
  assert.match(byId.get("peer-name").textContent, /Saved messages/);
});

test("signed out with ?share=: the welcome screen shows and the share waits for sign-in", async () => {
  const { loc, sess } = await boot("share=Hi&to={bob}", false);
  assert.equal(byId.get("welcome").hidden, false);
  assert.equal(sess.get("fm.pendingShare"), "Hi");
  assert.equal(loc.search, "");
});
