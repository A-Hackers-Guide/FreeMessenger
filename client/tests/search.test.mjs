// Search filters and matching (logic.js), on mock messages only.
process.env.TZ = "UTC";
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSearch, matchesSearch, chatHits, SEARCH_KINDS } from "../logic.js";

const day = (s) => new Date(s + "T00:00:00").getTime();
const msgs = [
  { mid: "1", mine: true, from: "me_user", text: "Lunch at noon?", ts: day("2026-01-10") + 3600e3 },
  { mid: "2", mine: false, from: "alice", text: "sure, see https://maps.test/x", ts: day("2026-01-11") },
  { mid: "3", mine: false, from: "alice", text: "", file: { type: "image/jpeg", name: "cat.jpg" }, ts: day("2026-01-12") },
  { mid: "4", mine: false, from: "bob", text: "voice", file: { type: "audio/webm", voice: true }, ts: day("2026-01-13") },
  { mid: "5", mine: false, from: "bob", text: "", file: { type: "image/png", sticker: true }, ts: day("2026-01-14") },
  { mid: "6", mine: false, from: "bob", text: "deleted lunch", deleted: true, ts: day("2026-01-15") },
  { mid: "7", system: true, text: "Lunch group created", ts: day("2026-01-16") },
  { mid: "8", mine: false, from: "carol", text: "", file: { type: "application/pdf", name: "plan.pdf" }, ts: day("2026-01-17") },
  { mid: "9", mine: false, from: "carol", text: "", file: { type: "video/mp4", name: "v.mp4" }, ts: day("2026-01-18") },
  { mid: "10", mine: false, from: "carol", text: "", file: { type: "image/jpeg", once: true }, ts: day("2026-01-19") },
];
const find = (raw, chat = "g:1", me = "me_user") => { const f = parseSearch(raw.toLowerCase()); return msgs.filter((m) => matchesSearch(m, f, chat, me)).map((m) => m.mid); };

test("plain words, any case, skipping deleted and system messages", () => {
  assert.deepEqual(find("lunch"), ["1"]);
  assert.deepEqual(find("LUNCH"), ["1"]);
  assert.deepEqual(find("nothing like this"), []);
});

test("has: filters and their other names", () => {
  assert.deepEqual(find("has:photo"), ["3"]); // not the sticker, not view-once
  assert.deepEqual(find("has:photos"), ["3"]);
  assert.deepEqual(find("has:pic"), ["3"]);
  assert.deepEqual(find("has:link"), ["2"]);
  assert.deepEqual(find("has:url"), ["2"]);
  assert.deepEqual(find("has:voice"), ["4"]);
  assert.deepEqual(find("has:audio"), ["4"]);
  assert.deepEqual(find("has:file"), ["8"]);
  assert.deepEqual(find("has:doc"), ["8"]);
  assert.deepEqual(find("has:video"), ["9"]);
  assert.equal(parseSearch("has:nonsense").has, null);
  assert.equal(parseSearch("has:nonsense").text, "has:nonsense");
});

test("from: me, a username, or @username", () => {
  assert.deepEqual(find("from:me"), ["1"]);
  assert.deepEqual(find("from:me_user"), ["1"]);
  assert.deepEqual(find("from:@alice"), ["2", "3"]);
  assert.deepEqual(find("from:bob"), ["4"]); // the sticker needs words to show up
  assert.deepEqual(find("see from:alice"), ["2"]);
});

test("in a direct chat, the other person's messages count as from them even without a from field", () => {
  const f = parseSearch("from:dana");
  assert.equal(matchesSearch({ mid: "x", mine: false, text: "hi", ts: 1 }, f, "dana", "me_user"), true);
});

test("dates: before, after, on", () => {
  assert.deepEqual(find("before:2026-01-11"), ["1"]);
  assert.deepEqual(find("after:2026-01-17"), ["9"]);
  assert.deepEqual(find("on:2026-01-12"), ["3"]);
  assert.deepEqual(find("after:2026-01-10 before:2026-01-12"), ["2"]);
});

test("a bad date is left as words to search for, not silently ignored", () => {
  const f = parseSearch("before:soon");
  assert.equal(f.before, 0);
  assert.equal(f.text, "before:soon");
  assert.equal(f.filtered, false);
});

test("filters come out of the words", () => {
  const f = parseSearch("cat has:photo from:alice on:2026-01-12 pictures");
  // Once looked for "cat    pictures" (the spaces around each filter stayed),
  // so a message saying "cat pictures" wasn't found.
  assert.equal(f.text, "cat pictures");
  assert.equal(matchesSearch({ mid: "c", from: "alice", text: "Cat pictures!", file: { type: "image/png" }, ts: day("2026-01-12") + 60e3 }, f, "g:1", "me_user"), true);
  assert.equal(f.has, "photo");
  assert.equal(f.from, "alice");
  assert.ok(f.filtered);
});

test("search in one chat: oldest first, whole saved chat", () => {
  const list = Array.from({ length: 10000 }, (_, i) => ({ mid: "m" + i, text: i % 100 === 0 ? "Needle " + i : "hay", ts: i }));
  list[500].deleted = true;
  list[600].system = true;
  const t0 = Date.now();
  const hits = chatHits(list, "  NEEDLE ");
  assert.ok(Date.now() - t0 < 500);
  assert.equal(hits.length, 98);
  assert.equal(hits[0], "m0");
  assert.equal(hits[hits.length - 1], "m9900");
  assert.deepEqual(chatHits(list, ""), []);
  assert.deepEqual(chatHits(null, "x"), []);
});

test("right-to-left words are found", () => {
  const list = [{ mid: "a", text: "مرحبا كيف حالك" }, { mid: "b", text: "שלום עולם" }];
  assert.deepEqual(chatHits(list, "كيف"), ["a"]);
  assert.deepEqual(chatHits(list, "עולם"), ["b"]);
});

test("every kind test handles a message without a file", () => {
  for (const k of Object.keys(SEARCH_KINDS)) assert.equal(SEARCH_KINDS[k]({ text: "" }), false, k);
});
