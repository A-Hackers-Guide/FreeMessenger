// Undo send and scheduling on this device: when a held message goes, the
// waiting list's bookkeeping, and two tabs racing to release the same message
// (logic.js). Mock data, a fake clock and fake cross-tab locks only.
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { heldAction, MISSED_AFTER, undoSeconds, withHeld, withoutHeld, cleanHeld, shortHolds, missingHeld, renameHeld, undoText, exclusive } from "../logic.js";

const T = 1_800_000_000_000;

test("undo send: waits, then goes at its time", () => {
  const x = { id: "alice", mid: "m1", at: T + 5000, local: false };
  const m = { mid: "m1", status: "held" };
  assert.equal(heldAction(x, m, T), "wait");
  assert.equal(heldAction(x, m, T + 4999), "wait");
  assert.equal(heldAction(x, m, T + 5000), "release");
  assert.equal(heldAction(x, m, T + 3600e3), "release"); // the page was closed: it still goes
});

test("scheduled on this device: goes on time, or waits for you if the app was closed too long", () => {
  const x = { id: "alice", mid: "m2", at: T, local: true };
  const m = { mid: "m2", status: "held", localAt: T };
  assert.equal(heldAction(x, m, T - 1), "wait");
  assert.equal(heldAction(x, m, T), "release");
  assert.equal(heldAction(x, m, T + MISSED_AFTER), "release");
  assert.equal(heldAction(x, m, T + MISSED_AFTER + 1), "missed");
  assert.equal(heldAction(x, Object.assign({}, m, { missed: true }), T + 1000), "missed");
});

test("a message that's gone, sent or undone is dropped from the list", () => {
  const x = { id: "alice", mid: "m3", at: T, local: false };
  assert.equal(heldAction(x, null, T), "drop");
  assert.equal(heldAction(x, { status: "sending" }, T), "drop");
  assert.equal(heldAction(x, { status: "sent" }, T + 1e9), "drop");
});

test("undo time is 0 to 30 seconds", () => {
  assert.equal(undoSeconds({}), 0);
  assert.equal(undoSeconds({ undoSend: 10 }), 10);
  assert.equal(undoSeconds({ undoSend: "20" }), 20);
  assert.equal(undoSeconds({ undoSend: 999 }), 30);
  assert.equal(undoSeconds({ undoSend: -5 }), 0);
  assert.equal(undoSeconds({ undoSend: "x" }), 0);
  assert.equal(undoSeconds(null), 0);
});

test("the waiting list: add, replace, remove, clean", () => {
  let l = withHeld([], "alice", { mid: "a", holdUntil: T + 5000 });
  l = withHeld(l, "bob", { mid: "b", localAt: T + 3600e3 });
  l = withHeld(l, "alice", { mid: "a", holdUntil: T + 9000 }); // the same message again: replaced, not doubled
  assert.equal(l.length, 2);
  assert.deepEqual(l.find((x) => x.mid === "a"), { id: "alice", mid: "a", at: T + 9000, local: false });
  assert.equal(l.find((x) => x.mid === "b").local, true);
  assert.deepEqual(withoutHeld(l, "alice", "a").map((x) => x.mid), ["b"]);
  assert.deepEqual(withoutHeld(l, "bob", "a").length, 2); // same mid, other chat: kept
  assert.deepEqual(cleanHeld([null, 5, { id: "x" }, { mid: "y" }, { id: "x", mid: "y" }]), [{ id: "x", mid: "y" }]);
  assert.deepEqual(cleanHeld("junk"), []);
  let big = [];
  for (let i = 0; i < 600; i++) big = withHeld(big, "c", { mid: "m" + i, holdUntil: T });
  assert.equal(big.length, 500);
  assert.equal(big[big.length - 1].mid, "m599");
});

test("the Undo chip counts down for the newest message", () => {
  const l = [
    { id: "a", mid: "1", at: T + 3000, local: false },
    { id: "a", mid: "2", at: T + 9000, local: false },
    { id: "a", mid: "3", at: T + 60e3, local: true },
  ];
  assert.deepEqual(shortHolds(l).map((x) => x.mid), ["2", "1"]);
  assert.equal(undoText(1, 4200), "Sending in 5 s");
  assert.equal(undoText(2, 999), "2 messages sending in 1 s");
  assert.equal(undoText(1, -50), "Sending in 1 s");
});

test("held messages missing from the list are found again", () => {
  const list = [{ id: "alice", mid: "known", at: T, local: false }];
  const chat = [
    { mid: "known", mine: true, status: "held", holdUntil: T },
    { mid: "lost1", mine: true, status: "held", holdUntil: T + 1000 },
    { mid: "lost2", mine: true, status: "held", localAt: T + 9e6 },
    { mid: "sent", mine: true, status: "sent" },
    { mid: "theirs", mine: false, status: "held", holdUntil: T },
    { mid: "noTime", mine: true, status: "held" },
  ];
  assert.deepEqual(missingHeld(list, "alice", chat), [
    { id: "alice", mid: "lost1", at: T + 1000, local: false },
    { id: "alice", mid: "lost2", at: T + 9e6, local: true },
  ]);
  assert.deepEqual(missingHeld(list, "bob", [{ mid: "known", mine: true, status: "held", holdUntil: T }]).length, 1); // other chat
});

test("a renamed chat keeps its waiting messages", () => {
  const l = renameHeld([{ id: "old", mid: "1", at: T }, { id: "x", mid: "2", at: T }], "old", "new");
  assert.deepEqual(l.map((x) => x.id), ["new", "x"]);
});

// ---------- two tabs ----------

// Web Locks as two tabs of one site see them: one shared set of held names.
function fakeLocks() {
  const held = new Set();
  return {
    held,
    request(name, opts, cb) {
      if (held.has(name)) return Promise.resolve(cb(null));
      held.add(name);
      return Promise.resolve().then(() => cb({ name })).finally(() => held.delete(name));
    },
  };
}

// A message store both tabs share (like localStorage), and the app's release:
// re-read, and only a still-held message is flipped to "sending" and sent.
function world() {
  const saved = { m1: { mid: "m1", status: "held", holdUntil: T } };
  const sent = [];
  const release = (tab, mid) => {
    const m = saved[mid];
    if (!m || m.status !== "held") return;
    saved[mid] = Object.assign({}, m, { status: "sending" });
    sent.push(tab + ":" + mid);
  };
  return { saved, sent, release };
}

test("two tabs releasing at the same moment send the message once", async () => {
  const locks = fakeLocks();
  const w = world();
  const a = exclusive(locks, "fm-held-m1", () => w.release("A", "m1"), 50);
  const b = exclusive(locks, "fm-held-m1", () => w.release("B", "m1"), 50);
  const [ra, rb] = await Promise.all([a, b]);
  assert.deepEqual(w.sent, ["A:m1"]);
  assert.equal(ra, true);
  assert.equal(rb, false);
});

test("a tab trying while the other still holds the lock skips; later it sees the message is sending", async () => {
  const locks = fakeLocks();
  const w = world();
  await exclusive(locks, "fm-held-m1", () => w.release("A", "m1"), 30);
  assert.equal(await exclusive(locks, "fm-held-m1", () => w.release("B", "m1"), 0), false); // lock still held for 30 ms
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(await exclusive(locks, "fm-held-m1", () => w.release("B", "m1"), 0), true); // runs, but it's already sending
  assert.deepEqual(w.sent, ["A:m1"]);
});

test("Undo in one tab and the release in another: whichever gets the lock wins, never both", async () => {
  for (const undoFirst of [true, false]) {
    const locks = fakeLocks();
    const w = world();
    const undo = () => { const m = w.saved.m1; if (m && m.status === "held") { delete w.saved.m1; w.sent.push("undone"); } };
    const first = undoFirst ? exclusive(locks, "fm-held-m1", undo, 0) : exclusive(locks, "fm-held-m1", () => w.release("B", "m1"), 20);
    const second = undoFirst ? exclusive(locks, "fm-held-m1", () => w.release("B", "m1"), 20) : exclusive(locks, "fm-held-m1", undo, 0);
    await Promise.all([first, second]);
    assert.equal(w.sent.length, 1, JSON.stringify(w.sent));
    assert.equal(w.sent[0], undoFirst ? "undone" : "B:m1");
  }
});

test("without Web Locks the release still runs (once per call)", async () => {
  const w = world();
  assert.equal(await exclusive(null, "x", () => w.release("A", "m1"), 2000), true);
  assert.equal(await exclusive({}, "x", () => w.release("B", "m1"), 2000), true);
  assert.deepEqual(w.sent, ["A:m1"]);
});

test("a lock request that fails still runs the release, and an error inside doesn't run it twice", async () => {
  let n = 0;
  const broken = { request() { return Promise.reject(new Error("SecurityError")); } };
  assert.equal(await exclusive(broken, "x", () => n++, 0), true);
  assert.equal(n, 1);
  let m = 0;
  const locks = fakeLocks();
  assert.equal(await exclusive(locks, "y", () => { m++; throw new Error("boom"); }, 0), true);
  assert.equal(m, 1);
});

test("two tabs saving the list at once lose an entry; finding missing ones puts it back", () => {
  // Both read the list, each adds its own message, the last save wins.
  const start = [];
  const tabA = withHeld(start, "alice", { mid: "fromA", holdUntil: T + 5000 });
  const tabB = withHeld(start, "alice", { mid: "fromB", holdUntil: T + 5000 });
  const stored = tabB; // A's save was overwritten
  assert.equal(stored.some((x) => x.mid === "fromA"), false);
  const chat = [{ mid: "fromA", mine: true, status: "held", holdUntil: T + 5000 }, { mid: "fromB", mine: true, status: "held", holdUntil: T + 5000 }];
  const fixed = stored.concat(missingHeld(stored, "alice", chat));
  assert.deepEqual(fixed.map((x) => x.mid).sort(), ["fromA", "fromB"]);
  assert.equal(heldAction(fixed.find((x) => x.mid === "fromA"), chat[0], T + 5000), "release");
  assert.ok(tabA.length === 1);
});
