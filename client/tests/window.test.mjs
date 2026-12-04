// Which stretch of a long chat is drawn when it opens (logic.js chooseWindow).
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseWindow } from "../logic.js";

const W = 100, P = 80;
const pick = (n, o) => chooseWindow(n, o, W, P);

test("a short chat is drawn whole", () => {
  assert.deepEqual(pick(0, {}), [0, 0]);
  assert.deepEqual(pick(30, {}), [0, 30]);
  assert.deepEqual(pick(100, {}), [0, 100]);
});

test("a 10,000-message chat draws only the latest window", () => {
  assert.deepEqual(pick(10000, {}), [9900, 10000]);
  assert.deepEqual(pick(10000, { highlight: -1, firstUnread: -1, resume: -1 }), [9900, 10000]);
});

test("redrawing in place keeps the same stretch", () => {
  assert.deepEqual(pick(10000, { keep: [4000, 4319] }), [4000, 4320]);
  assert.deepEqual(pick(10000, { keep: [4000, -1] }), [4000, 10000]);
  assert.deepEqual(pick(10000, { keep: [4000, 3000] }), [4000, 10000]); // end before start: to the end
});

test("a message far back is drawn with some context around it", () => {
  assert.deepEqual(pick(10000, { highlight: 5000 }), [4960, 5040]);
  assert.deepEqual(pick(10000, { highlight: 10 }), [0, 50]);
  // already inside the latest window: nothing special
  assert.deepEqual(pick(10000, { highlight: 9950 }), [9900, 10000]);
});

test("many unread: start a little above the first unread", () => {
  assert.deepEqual(pick(10000, { firstUnread: 9000, unread: 1000 }), [8980, 9080]);
  // two or fewer unread, or the first unread near the end: just the latest
  assert.deepEqual(pick(10000, { firstUnread: 9000, unread: 2 }), [9900, 10000]);
  assert.deepEqual(pick(10000, { firstUnread: 9950, unread: 50 }), [9900, 10000]);
});

test("reopening where you stopped reading", () => {
  assert.deepEqual(pick(10000, { resume: 7000 }), [6980, 7080]);
  assert.deepEqual(pick(10000, { resume: 9990 }), [9900, 10000]);
  assert.deepEqual(pick(150, { resume: 3 }), [0, 100]);
});

test("the order of preference: keep, then a highlight, then unread, then where you stopped", () => {
  assert.deepEqual(pick(10000, { keep: [100, 200], highlight: 5000, firstUnread: 3000, unread: 50, resume: 7000 }), [100, 201]);
  assert.deepEqual(pick(10000, { highlight: 5000, firstUnread: 3000, unread: 50, resume: 7000 }), [4960, 5040]);
  assert.deepEqual(pick(10000, { firstUnread: 3000, unread: 50, resume: 7000 }), [2980, 3080]);
});

test("indexes out of range are ignored", () => {
  assert.deepEqual(pick(500, { highlight: 900, resume: -5, firstUnread: 1e9, unread: 10 }), [400, 500]);
  assert.deepEqual(pick(500, { keep: [-1, 10] }), [400, 500]);
});

test("the window never has more than the window size plus a page", () => {
  for (const n of [1, 99, 100, 101, 5000, 10000]) {
    for (const o of [{}, { highlight: Math.floor(n / 2) }, { firstUnread: Math.floor(n / 3), unread: 9 }, { resume: 1 }]) {
      const [a, b] = pick(n, o);
      assert.ok(a >= 0 && b <= n && a <= b && b - a <= W + P, JSON.stringify({ n, o, a, b }));
    }
  }
});
