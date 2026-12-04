// The formatting reader moved out of app.js into logic.js. This keeps a copy
// of the old app.js reader (DOM swapped for plain objects) and checks the new
// one gives the same result on many generated messages.
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFormatted } from "../logic.js";

// ---- the old app.js code (formatText / formatInline / formatPlain), unchanged but for output ----
let fmtRe = null;
function oldFormatText(el, text) {
  if (!/(^|\n)> \S/.test(text)) return oldFormatInline(el, text);
  const lines = text.split("\n");
  for (let i = 0; i < lines.length;) {
    const quote = /^> /.test(lines[i]);
    let j = i;
    while (j < lines.length && /^> /.test(lines[j]) === quote) j++;
    const chunk = lines.slice(i, j);
    if (quote) { const q = { t: "quote", kids: [] }; oldFormatInline(q.kids, chunk.map((l) => l.slice(2)).join("\n")); el.push(q); }
    else oldFormatInline(el, chunk.join("\n"));
    i = j;
  }
}
function oldFormatInline(el, text) {
  const linkRe = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/gi;
  let last = 0;
  let m;
  while ((m = linkRe.exec(text))) {
    if (m.index > last) oldFormatPlain(el, text.slice(last, m.index));
    el.push({ t: "link", v: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) oldFormatPlain(el, text.slice(last));
}
function oldFormatPlain(el, text) {
  if (!fmtRe) fmtRe = new RegExp("(```[\\s\\S]+?```|`[^`\\n]+`|\\*\\*[^*\\n]+?\\*\\*|(?<![\\w*])\\*[^*\\n]+?\\*(?![\\w*])|(?<![\\w])_[^_\\n]+?_(?![\\w])|~[^~\\n]+?~|\\|\\|[^|\\n]+?\\|\\||@[a-z0-9_]{3,20})", "gi");
  fmtRe.lastIndex = 0;
  let last = 0;
  let m;
  while ((m = fmtRe.exec(text))) {
    if (m.index > last) el.push({ t: "text", v: text.slice(last, m.index) });
    const t = m[0];
    let node;
    if (t.startsWith("```")) node = { t: "pre", v: t.slice(3, -3).replace(/^\n/, "") };
    else if (t[0] === "`") node = { t: "code", v: t.slice(1, -1) };
    else if (t.startsWith("**")) { node = { t: "strong", kids: [] }; oldFormatPlain(node.kids, t.slice(2, -2)); fmtRe.lastIndex = m.index + t.length; }
    else if (t[0] === "*" || t[0] === "_") node = { t: "em", v: t.slice(1, -1) };
    else if (t[0] === "~") node = { t: "s", v: t.slice(1, -1) };
    else if (t.startsWith("||")) node = { t: "spoiler", v: t.slice(2, -2) };
    else if (m.index > 0 && /[\w.+-]/.test(text[m.index - 1])) node = { t: "text", v: t };
    else node = { t: "mention", v: t, name: t.slice(1).toLowerCase() };
    el.push(node);
    last = m.index + t.length;
    fmtRe.lastIndex = last;
  }
  if (last < text.length) el.push({ t: "text", v: text.slice(last) });
}
const old = (text) => { const out = []; oldFormatText(out, text); return out; };

// Adjacent text nodes are the same thing on screen; join them before comparing.
function norm(nodes) {
  const out = [];
  for (const n of nodes) {
    const c = n.kids ? Object.assign({}, n, { kids: norm(n.kids) }) : n;
    const prev = out[out.length - 1];
    if (c.t === "text" && prev && prev.t === "text") out[out.length - 1] = { t: "text", v: prev.v + c.v };
    else out.push(c);
  }
  return out;
}

// A small seeded random generator, so failures repeat.
function rng(seed) {
  return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
}
const PIECES = ["**", "*", "_", "~", "`", "```", "||", "@", "@alice", "@bob_99", "me@bob.com", "> ", "\n", "\n> ", " ", "  ", "word", "x", "مرحبا", "😀", "👨‍👩‍👧", "https://ex.test/a_b", "http://x.test/**y**.", "(", ")", ".", "snake_case", "2*3"];

test("new reader matches the old one on known messages", () => {
  const samples = [
    "plain", "**b** _i_ *j* ~s~ `c` ||sp||", "> q\nnot q\n> q2", "**a `b` c**", "```\ncode\n```",
    "@alice hi me@bob.com", "x_y_z and _real_", "see https://ex.test/a_b_c/**x** now.", "**unclosed", "~~double~~", "|| |", "",
  ];
  for (const s of samples) assert.deepEqual(norm(parseFormatted(s)), norm(old(s)), JSON.stringify(s));
});

test("new reader matches the old one on 3000 generated messages", () => {
  const r = rng(42);
  for (let i = 0; i < 3000; i++) {
    const n = 1 + Math.floor(r() * 14);
    let s = "";
    for (let k = 0; k < n; k++) s += PIECES[Math.floor(r() * PIECES.length)];
    assert.deepEqual(norm(parseFormatted(s)), norm(old(s)), JSON.stringify(s));
  }
});
