// Security: what becomes a clickable link in a message (logic.js). Mock text
// only; nothing is opened or fetched.
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { findLinks, parseFormatted, LINK_PATTERN } from "../logic.js";

const RLO = String.fromCharCode(0x202e);
const LRI = String.fromCharCode(0x2066);
const WJ = String.fromCharCode(0x2060);

test("only http and https addresses become links", () => {
  for (const s of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)", "file:///etc/passwd", " javascript:alert(1)", "\x01javascript:alert(1)", "\tjavascript:alert(1)"]) {
    assert.deepEqual(findLinks(s), [], s);
  }
  // A scheme hidden in front of a real address only links the real address.
  const l = findLinks("javascript:x//https://example.com/a");
  assert.equal(l.length, 1);
  assert.equal(l[0].url, "https://example.com/a");
  assert.ok(/^https?:\/\//.test(l[0].url));
});

test("links never contain quotes or angle brackets", () => {
  for (const s of ['https://x.example/"onmouseover="alert(1)', "https://x.example/<script>", "https://x.example/'a'"]) {
    for (const { url } of findLinks(s)) assert.ok(!/["'<>]/.test(url), url);
  }
});

test("a right-to-left override ends a link, so it can't read backwards", () => {
  const text = "https://evil.example/" + RLO + "moc.knab";
  const l = findLinks(text);
  assert.equal(l.length, 1);
  assert.equal(l[0].url, "https://evil.example/");
  assert.ok(!l[0].url.includes(RLO));
});

test("isolates, word joiners and control characters end a link too", () => {
  for (const ch of [LRI, WJ, "\x00", "\x7f", String.fromCharCode(0x200f), String.fromCharCode(0xfeff)]) {
    const l = findLinks("see https://a.example/path" + ch + "more");
    assert.equal(l[0].url, "https://a.example/path", JSON.stringify(ch));
  }
});

test("formatted messages only produce link nodes for http(s)", () => {
  const walk = (nodes, out = []) => { nodes.forEach((n) => { if (n.t === "link") out.push(n.v); if (n.kids) walk(n.kids, out); }); return out; };
  const links = walk(parseFormatted("**javascript:alert(1)** _data:text/html,x_ > https://ok.example/x" + RLO + "gpj.exe"));
  assert.deepEqual(links, ["https://ok.example/x"]);
  assert.deepEqual(walk(parseFormatted("> quote https://ok.example/x" + RLO + "gpj.exe")), ["https://ok.example/x"]);
});

test("the shared pattern is what the link cards and export use", () => {
  const re = new RegExp(LINK_PATTERN, "gi");
  assert.deepEqual(("a https://x.example/b" + RLO + "c d").match(re), ["https://x.example/b"]);
});
