// Security: the checks are actually used where other people's data comes in
// (app.js, stories.js, vr.js, computers.js). The modules that need a page
// get a tiny stand-in; mock data only, no network.
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const app = src("app.js");
const fn = (name) => {
  const i = app.search(new RegExp("\\n(async )?function " + name + "\\("));
  assert.ok(i !== -1, name + " not found");
  return app.slice(i, app.indexOf("\n}\n", i) + 2);
};

// A very small page: enough for stories.js, vr.js and computers.js.
const mem = new Map();
globalThis.window = globalThis;
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k), key: () => null, length: 0 };
class Node_ {
  constructor(tag) { this.tagName = tag; this.children = []; this.style = {}; this.className = ""; this._text = ""; this.htmlWrites = 0; }
  get firstChild() { return this.children[0] || null; }
  appendChild(c) { this.children.push(c); return c; }
  removeChild(c) { this.children.splice(this.children.indexOf(c), 1); return c; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set innerHTML(v) { this.htmlWrites++; this._html = v; }
  get innerHTML() { return this._html || ""; }
}
const banner = new Node_("div");
globalThis.document = {
  getElementById: (id) => (id === "remote-banner" ? banner : null),
  createElement: (t) => new Node_(t.toUpperCase()),
  createTextNode: (t) => { const n = new Node_("#text"); n._text = String(t); return n; },
  querySelector: () => null,
};


test("remote access banners show names and paths as text, with no inline handlers", async () => {
  const { Computers } = await import("../computers.js");
  const evil = "<img src=x onerror=alert(1)>";
  Computers.handleFileRequest({ requester: evil, path: "</strong><script>x()</script>", fileId: "a'),alert(1),('", sessionId: "s" });
  assert.equal(banner.htmlWrites, 0);
  assert.ok(banner.textContent.includes(evil));
  const buttons = banner.children.filter((c) => c.tagName === "BUTTON");
  assert.equal(buttons.length, 2);
  assert.equal(typeof buttons[0].onclick, "function");
  Computers.handleAIRequest({ requester: evil, provider: "<b>", purpose: "<i>", requestId: "r", sessionId: "s" });
  assert.equal(banner.htmlWrites, 0);
  assert.ok(banner.textContent.includes("<b>") && banner.textContent.includes("<i>"));
  assert.doesNotMatch(src("computers.js"), /innerHTML|onclick="/);
});

test("stories: web-address pictures, odd ids and floods are refused", async () => {
  const Stories = await import("../stories.js");
  const list = () => JSON.parse(localStorage.getItem("fm.stories") || "[]");
  Stories.receive("mallory", { kind: "story", sid: 'x"]', text: "a" }, Date.now());
  assert.equal(list().length, 0);
  Stories.receive("mallory", { kind: "story", sid: "s-img", text: "a", image: "https://tracker.example/p.png" }, Date.now());
  assert.equal(list()[0].image, null);
  for (let i = 0; i < 100; i++) Stories.receive("mallory", { kind: "story", sid: "s" + i, text: "spam" }, Date.now());
  assert.equal(list().filter((s) => s.from === "mallory").length, 30);
  Stories.receive("alice", { kind: "story", sid: "a1", text: "hi" }, Date.now());
  assert.equal(list().filter((s) => s.from === "alice").length, 1);
});

test("VR windows from others: their own ids, real positions, a few dozen at most", async () => {
  const VR = await import("../vr.js");
  const w = {};
  assert.equal(VR.peerWindow(w, "bob", { id: "__proto__", p: [0, 1, 2] }), null);
  assert.equal(VR.peerWindow(w, "bob", { id: "alice:1", p: [0, 1, 2] }), null); // someone else's
  assert.equal(VR.peerWindow(w, "bob", { id: "bob:1", p: "abc" }), null);
  assert.equal(VR.peerWindow(w, "bob", { id: "bob:1", p: [0, NaN, 1] }), null);
  const ok = VR.peerWindow(w, "bob", { id: "bob:1", p: [0, 1, 2], owner: "alice" });
  assert.deepEqual(ok, { p: [0, 1, 2], q: [0, 0, 0, 1], owner: "bob" });
  for (let i = 0; i < 40; i++) w["bob:" + i] = ok;
  assert.equal(VR.peerWindow(w, "bob", { id: "bob:999", p: [0, 1, 2] }), null);
  assert.ok(VR.peerWindow(w, "bob", { id: "bob:3", p: [0, 1, 2] })); // moving an existing one is fine
});

test("WebXR is asked at start-up only in a headset's browser or after VR was found (keeps the back/forward cache)", async () => {
  const VR = await import("../vr.js");
  assert.equal(VR.shouldProbeAtStart({ hasXR: true, uaMatch: false }, false), false); // an ordinary desktop Chrome / Edge
  assert.equal(VR.shouldProbeAtStart({ hasXR: true, uaMatch: true }, false), true);   // a headset's browser
  assert.equal(VR.shouldProbeAtStart({ hasXR: true, uaMatch: false }, true), true);   // VR found here before (VR panel)
  assert.equal(VR.shouldProbeAtStart({ hasXR: false, uaMatch: true }, true), false);  // nothing to ask
  assert.equal(VR.shouldProbeAtStart({ hasXR: true, uaMatch: false }, "yes"), false);
  const auto = src("vr.js").slice(src("vr.js").indexOf("export async function autoEnhance"));
  assert.ok(auto.slice(0, 300).includes("if (shouldProbeAtStart()) { try { info = await probe();"));
});

test("incoming messages go through the checks", () => {
  const recv = fn("receiveMessage");
  assert.match(recv, /Logic\.cleanId\(p\.mid\)/);
  assert.match(recv, /cleanFileInfo\(p\)/);
  assert.doesNotMatch(recv, /type: String\(p\.type/);
  assert.doesNotMatch(recv, /w: p\.w, h: p\.h/);
  const info = fn("cleanFileInfo");
  for (const s of ["Logic.cleanId(p.fid)", "Logic.safeMime(p.type)", "Logic.cleanName(p.name, 200)", "Logic.cleanDims(p.w, p.h)"]) assert.ok(info.includes(s), s);
  const hist = fn("importHistory");
  assert.match(hist, /Logic\.cleanGid\(p\.gid\)/);
  assert.match(hist, /Logic\.cleanId\(p\.mid\)/);
  assert.match(hist, /cleanFileInfo\(p\)/);
  const inc = fn("handleIncoming");
  assert.match(inc, /!Logic\.cleanGid\(p\.gid\)/);
  const chunk = fn("handleChunk");
  assert.match(chunk, /Logic\.cleanId\(p\.fid\)/);
  assert.match(chunk, /checkedPicture\(done\.blob\)/);
  assert.match(fn("fetchBig"), /checkedPicture\(await BigFile\.fetchAll/);
  assert.match(fn("checkedPicture"), /Logic\.imageOk/);
  assert.match(app, /case "react": \{[\s\S]{0,300}Logic\.cleanReaction\(p\.emoji\)/);
  assert.match(app, /case "pin": \{[\s\S]{0,200}Logic\.cleanId\(p\.mid\)/);
});

test("saved files open with a checked type; pictures are drawn only if safe", () => {
  assert.match(fn("blobUrl"), /Logic\.safeMime\(blob\.type\)/);
  const r = fn("renderFile");
  assert.match(r, /const shownType = Logic\.safeMime\(f\.type\)/);
  assert.match(r, /isImage = \/\^image\\\/\/\.test\(shownType\)/);
  assert.match(r, /a\.download = fileName/);
});

test("reactions are drawn from a Map, not an object keyed by emoji", () => {
  const r = fn("renderMessage");
  assert.match(r, /Logic\.groupReactions\(m\.reactions\)/);
  assert.doesNotMatch(r, /counts\[m\.reactions\[who\]\]/);
});

test("profiles, group photos and link previews are checked before they're kept", () => {
  assert.match(fn("rememberProfile"), /Logic\.cleanProfile\(p\)/);
  assert.match(fn("handleGroupEvent"), /Logic\.dataImageOk\(p\.photo, 90000\)/);
  assert.match(fn("handleGroupEvent"), /Logic\.cleanName\(p\.name, 60\)/);
  assert.match(fn("cleanExtras"), /Logic\.dataImageOk\(pv\.image, 90000\)/);
});

test("the encryption check names the person by @username only", () => {
  assert.match(app, /\$\("safety-peer"\)\.textContent = "@" \+ active;/);
  assert.doesNotMatch(app, /\$\("safety-peer"\)\.textContent = chatTitle/);
});

test("call notifications respect Settings → Notifications and locked chats", () => {
  const h = fn("handleCall");
  assert.match(h, /Logic\.callNotice\(Polish\.notifyMode\(\), chats\[from\] && chats\[from\]\.locked/);
  assert.doesNotMatch(h, /showLocal\(`\$\{shortName\(from\)\} is calling`/);
});

test("links in messages are isolated from the direction of the text around them", () => {
  assert.match(fn("linkify"), /a\.dir = "ltr"/);
});

test("chat stats count names and reactions without built-in object keys", () => {
  assert.match(src("everyday.js"), /const by = Object\.create\(null\), days = Object\.create\(null\), emo = Object\.create\(null\);/);
});

test("link cards and the chat export use the same link rule as the chat", () => {
  const t = src("chattools.js");
  assert.match(t, /const LINK_RE = new RegExp\(LINK_PATTERN, "gi"\);/);
  assert.match(t, /\.replace\(new RegExp\(LINK_PATTERN, "gi"\)/);
  assert.match(t, /title: cleanName\(title, 80\)/);
});
