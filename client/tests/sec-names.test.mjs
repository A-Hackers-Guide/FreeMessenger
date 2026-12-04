// Security: names, profiles and notification text from other people
// (logic.js). Mock data only.
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanName, cleanProfile, callNotice } from "../logic.js";

const ch = (n) => String.fromCharCode(n);
const RLO = ch(0x202e), LRO = ch(0x202d), PDF = ch(0x202c), RLI = ch(0x2067), PDI = ch(0x2069), LRM = ch(0x200e), RLM = ch(0x200f), ALM = ch(0x061c);
const ZWJ = ch(0x200d), ZWNJ = ch(0x200c);

// A tiny valid PNG header (1x1) as a data: address.
function pngHeader(w, h) {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  b.set([8, 6, 0, 0, 0], 24);
  return b;
}
const dataUrl = (bytes, type = "png") => `data:image/${type};base64,` + Buffer.from(bytes).toString("base64");

test("direction overrides and isolates are removed from names", () => {
  assert.equal(cleanName("invoice" + RLO + "fdp.exe"), "invoicefdp.exe");
  assert.equal(cleanName(LRO + "alice" + PDF), "alice");
  assert.equal(cleanName("bob" + RLI + "(@alice)" + PDI), "bob(@alice)");
  assert.equal(cleanName("a" + LRM + "b" + RLM + "c" + ALM), "abc");
  for (const c of [RLO, LRO, PDF, RLI, PDI, LRM, RLM, ALM, ch(0x2066), ch(0x2068), ch(0x202a), ch(0x202b)]) {
    assert.ok(!cleanName("x" + c + "y").includes(c), c.charCodeAt(0).toString(16));
  }
});

test("control characters and line breaks are removed; length is capped", () => {
  assert.equal(cleanName("a\nb\r\tc\x00d\x7f"), "abcd");
  assert.equal(cleanName("x".repeat(500), 40).length, 40);
  assert.equal(cleanName(null), "");
  assert.equal(cleanName(undefined, 10), "");
  assert.equal(cleanName("line one\nline " + RLO + "two", 100, true), "line one\nline two");
});

test("emoji sequences, Persian joiners and right-to-left scripts stay", () => {
  const family = "👨" + ZWJ + "👩" + ZWJ + "👧";
  assert.equal(cleanName("Family " + family), "Family " + family);
  assert.equal(cleanName("می" + ZWNJ + "خواهم"), "می" + ZWNJ + "خواهم");
  assert.equal(cleanName("שלום"), "שלום");
});

test("a profile picture must be an inline photo, never a web address", () => {
  const ok = dataUrl(pngHeader(64, 64));
  assert.equal(cleanProfile({ avatar: ok }).avatar, ok);
  for (const bad of ["https://tracker.example/pixel.png", "http://x.example/a.png", "//x.example/a.png", "javascript:alert(1)",
    "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", "data:text/html;base64,PHNjcmlwdD4=", dataUrl(pngHeader(64, 64)) + "\"onerror=\"x", 42, {}]) {
    assert.equal(cleanProfile({ avatar: bad }).avatar, undefined, String(bad).slice(0, 40));
  }
});

test("a profile picture that claims billions of pixels is refused", () => {
  assert.equal(cleanProfile({ avatar: dataUrl(pngHeader(60000, 60000)) }).avatar, undefined);
  assert.equal(cleanProfile({ avatar: dataUrl(pngHeader(10000, 10000)) }).avatar, undefined); // 100 MP
});

test("profile text is limited and cleaned; unknown fields and effects are dropped", () => {
  const p = cleanProfile({ display: "Alice" + RLO + " (@bob)", real: "x".repeat(100), status: "hi", bio: "one\ntwo", fx: "constructor", extra: "<b>", __proto__: { polluted: 1 } });
  assert.equal(p.display, "Alice (@bob)");
  assert.equal(p.real.length, 60);
  assert.equal(p.bio, "one\ntwo");
  assert.equal(p.fx, undefined);
  assert.equal(p.extra, undefined);
  assert.equal(p.polluted, undefined);
  assert.equal(cleanProfile({ fx: "glow" }).fx, "glow");
  assert.deepEqual(cleanProfile(null), {});
  assert.deepEqual(cleanProfile("str"), {});
});

test("call notifications say who only when the settings allow it", () => {
  assert.deepEqual(callNotice("full", false, "Alice", true), { title: "Alice is calling", body: "Video call" });
  assert.deepEqual(callNotice("name", false, "Alice", false), { title: "Alice is calling", body: "Voice call" });
  for (const [mode, locked] of [["none", false], ["full", true], ["name", true]]) {
    const n = callNotice(mode, locked, "Alice", true);
    assert.ok(!JSON.stringify(n).includes("Alice"), mode + " " + locked);
  }
});
