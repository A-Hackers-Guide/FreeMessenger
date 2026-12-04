// Emoji-only messages (drawn big) and emoji counting for chat stats (logic.js).
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { emojiOnly, emojiList } from "../logic.js";

test("single and few emoji are emoji-only", () => {
  for (const s of ["👍", "😂😂😂", "❤️", "👍🏽", "👨‍👩‍👧‍👦", "🏃🏽‍♀️", " 🎉 ", "👍 👍"]) assert.equal(emojiOnly(s), true, s);
});

test("flags, keycaps and subdivision flags count as emoji", () => {
  assert.equal(emojiOnly("🇯🇵"), true);
  assert.equal(emojiOnly("🇯🇵🇫🇷"), true);
  assert.equal(emojiOnly("1️⃣"), true);
  assert.equal(emojiOnly("#️⃣"), true);
  assert.equal(emojiOnly("🏴󠁧󠁢󠁥󠁮󠁧󠁿"), true);
});

test("text, digits or a lone letter next to emoji is not emoji-only", () => {
  for (const s of ["hi 👋", "2 🍕", "1", "123", "#", "*", "ok", "", "   ", "👍.", "🇯"]) assert.equal(emojiOnly(s), false, JSON.stringify(s));
});

test("more than 8 emoji is drawn normally", () => {
  assert.equal(emojiOnly("😀".repeat(8)), true);
  assert.equal(emojiOnly("😀".repeat(9)), false);
  assert.equal(emojiOnly("👨‍👩‍👧‍👦".repeat(4)), true); // 4 families, 44 code units
  assert.equal(emojiOnly("🎉 ".repeat(30)), false);
});

test("emojiList counts what people see", () => {
  assert.deepEqual(emojiList("hi 👍🏽 and 🇯🇵, 1️⃣ 👨‍👩‍👧‍👦!"), ["👍🏽", "🇯🇵", "1️⃣", "👨‍👩‍👧‍👦"]);
  assert.deepEqual(emojiList("no emoji at all 123 #"), []);
  assert.deepEqual(emojiList(""), []);
  assert.deepEqual(emojiList(null), []);
});

test("right-to-left text with emoji", () => {
  assert.equal(emojiOnly("مرحبا 👋"), false);
  assert.deepEqual(emojiList("שלום 👋"), ["👋"]);
});
