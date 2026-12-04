// Message formatting, mentions and link detection (logic.js).
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFormatted, parseInline, plainText, findLinks, firstLink, countLinks, mentions, mentionRegex, mentionedNames, parseAlertWords, alertRegex } from "../logic.js";

const types = (nodes) => nodes.map((n) => n.t);

test("plain text stays one text node", () => {
  assert.deepEqual(parseFormatted("hello there"), [{ t: "text", v: "hello there" }]);
  assert.deepEqual(parseFormatted(""), []);
});

test("bold, italic, strike, code, spoiler", () => {
  const n = parseFormatted("**b** and _i_ and *j* and ~s~ and `c` and ||sp||");
  assert.deepEqual(types(n).filter((t) => t !== "text"), ["strong", "em", "em", "s", "code", "spoiler"]);
  assert.equal(n[0].kids[0].v, "b");
  assert.equal(plainText(n), "b and i and j and s and c and sp");
});

test("bold can hold other marks", () => {
  const n = parseFormatted("**big `x` here**");
  assert.equal(n[0].t, "strong");
  assert.deepEqual(types(n[0].kids), ["text", "code", "text"]);
});

test("code blocks keep their text and drop the first newline", () => {
  const n = parseFormatted("```\nconst a = **1**;\n```");
  assert.deepEqual(n, [{ t: "pre", v: "const a = **1**;\n" }]);
});

test("underscores and stars inside words are not marks", () => {
  assert.deepEqual(types(parseFormatted("snake_case_name")), ["text"]);
  assert.deepEqual(types(parseFormatted("2*3*4")), ["text"]);
  assert.deepEqual(types(parseFormatted("a_b_ c")), ["text"]);
});

test("marks don't cross lines", () => {
  assert.deepEqual(types(parseFormatted("**not\nbold**")), ["text"]);
  assert.deepEqual(types(parseFormatted("~a\nb~")), ["text"]);
});

test("quote blocks", () => {
  const n = parseFormatted("> first\n> second\nafter");
  assert.equal(n[0].t, "quote");
  assert.equal(plainText(n[0].kids), "first\nsecond");
  assert.equal(plainText(n.slice(1)), "after");
  // ">" without a space, or "> " with nothing after it, is plain text
  assert.deepEqual(types(parseFormatted(">no space")), ["text"]);
  assert.deepEqual(types(parseFormatted(">  ")), ["text"]);
});

test("mentions: names, case, email addresses", () => {
  const n = parseFormatted("hi @Alice_1 and @bo");
  const m = n.filter((x) => x.t === "mention");
  assert.equal(m.length, 1); // @bo is too short to be a username
  assert.equal(m[0].name, "alice_1");
  assert.equal(m[0].v, "@Alice_1");
  assert.deepEqual(types(parseFormatted("mail me@bob.com")).filter((t) => t === "mention"), []);
  assert.deepEqual(types(parseFormatted("x.y@bobby")).filter((t) => t === "mention"), []);
  assert.deepEqual(mentionedNames("@alice, @Alice and @carol_x!"), ["alice", "carol_x"]);
  assert.deepEqual(mentionedNames("`@alice` in code"), []);
});

test("mentions(): whole names only, same rule as the highlight", () => {
  assert.equal(mentions("hey @tester look", "tester"), true);
  assert.equal(mentions("@TESTER", "tester"), true);
  assert.equal(mentions("hey @testers", "tester"), false);
  assert.equal(mentions("mail tester@example.com", "example"), false);
  assert.equal(mentions("x@tester", "tester"), false);
  assert.equal(mentions("a.b@tester", "tester"), false);
  assert.equal(mentions("(@tester)", "tester"), true);
  assert.equal(mentions("", "tester"), false);
  assert.equal(mentions("@tester", ""), false);
  assert.ok(mentionRegex("a_b").test("hi @a_b"));
});

test("alert words: whole words, any case, at least two letters", () => {
  assert.deepEqual(parseAlertWords(" Lunch, my name ,x,, "), ["lunch", "my name"]);
  assert.equal(alertRegex(""), null);
  assert.equal(alertRegex("x, y"), null);
  const re = alertRegex("lunch, c++, my name");
  assert.ok(re.test("Lunch time?"));
  assert.ok(re.test("who knows c++"));
  assert.ok(re.test("that's MY NAME"));
  assert.ok(!re.test("lunchbox"));
  assert.ok(!re.test("brunch"));
  assert.equal(parseAlertWords(Array.from({ length: 60 }, (_, i) => "w" + i).join(",")).length, 40);
});

test("links: found, trailing punctuation left out", () => {
  assert.deepEqual(findLinks("see https://example.org/a?b=1."), [{ start: 4, end: 29, url: "https://example.org/a?b=1" }]);
  assert.equal(firstLink("(http://x.test/path)"), "http://x.test/path");
  assert.equal(firstLink("no links here"), null);
  assert.equal(firstLink("ftp://old.example"), null);
  assert.equal(findLinks("a https://one.test b http://two.test!").length, 2);
  assert.equal(countLinks("https://a.test https://b.test plain"), 2);
  assert.deepEqual(findLinks(null), []);
});

test("links win over formatting marks inside them", () => {
  const n = parseInline("go to https://x.test/a_b_c/**x** now");
  assert.deepEqual(types(n), ["text", "link", "text"]);
  assert.equal(n[1].v, "https://x.test/a_b_c/**x**");
});

test("very long words and text are handled without blowing up", () => {
  const word = "x".repeat(50000);
  const t0 = Date.now();
  assert.deepEqual(parseFormatted(word), [{ t: "text", v: word }]);
  const many = Array.from({ length: 2000 }, (_, i) => (i % 2 ? "**b**" : "_i_")).join(" ");
  assert.equal(parseFormatted(many).filter((n) => n.t !== "text").length, 2000);
  assert.ok(Date.now() - t0 < 2000);
});

test("right-to-left text passes through unchanged", () => {
  const ar = "مرحبا **بك** @tester";
  const n = parseFormatted(ar);
  assert.equal(plainText(n), "مرحبا بك @tester");
  assert.equal(n.find((x) => x.t === "mention").name, "tester");
});
