// Security: what a malicious contact can put inside an encrypted message
// (crypto.js, logic.js, games.js). Keys are made here, in memory, for the
// test only; nothing is sent anywhere.
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { safeJson, groupReactions, cleanReaction } from "../logic.js";
import * as Games from "../games.js";

globalThis.window = globalThis; // compat.js and crypto.js look for browser features on `window`
const E2E = await import("../crypto.js");

test("parsing drops __proto__, constructor and prototype keys at any depth", () => {
  const v = safeJson('{"a":1,"__proto__":{"polluted":true},"constructor":{"prototype":{"x":1}},"b":{"__proto__":{"p":1},"c":[{"prototype":2,"ok":3}]}}');
  assert.equal(v.a, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(v, "__proto__"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(v, "constructor"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(v.b, "__proto__"), false);
  assert.deepEqual(v.b.c, [{ ok: 3 }]);
  // Copying it around afterwards can't change any object's prototype.
  const copy = Object.assign({}, v, v.b);
  assert.equal(Object.getPrototypeOf(copy), Object.prototype);
  assert.equal({}.polluted, undefined);
});

test("parsing refuses very deep nesting", () => {
  assert.throws(() => safeJson("[".repeat(5000) + "]".repeat(5000)), /deep/);
  assert.throws(() => safeJson('{"a":'.repeat(40) + "1" + "}".repeat(40)), /deep/);
  assert.deepEqual(safeJson('{"a":{"b":[1,2,{"c":3}]}}'), { a: { b: [1, 2, { c: 3 }] } });
  assert.throws(() => safeJson("{not json"));
});

test("decrypting a message drops dangerous keys, and refuses huge or malformed envelopes", async () => {
  const alice = await E2E.createIdentity("alice");
  const bob = await E2E.createIdentity("bob");
  const evil = JSON.parse('{"kind":"text","mid":"m1","text":"hi","__proto__":{"admin":true},"reply":{"constructor":{"prototype":{"x":1}},"mid":"m0"}}');
  const body = await E2E.encrypt(alice, bob.ecdhPub, evil);
  const p = await E2E.decrypt(bob, alice.ecdhPub, body);
  assert.equal(p.text, "hi");
  assert.equal(p.admin, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(p, "__proto__"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(p.reply, "constructor"), false);
  assert.equal(p.reply.mid, "m0");

  await assert.rejects(E2E.decrypt(bob, alice.ecdhPub, "x".repeat(E2E.MAX_ENVELOPE + 1)), /too large/);
  await assert.rejects(E2E.decrypt(bob, alice.ecdhPub, '{"iv":5,"ct":[]}'));
  await assert.rejects(E2E.decrypt(bob, alice.ecdhPub, "[[[[[[[[[[]]]]]]]]]]"));
  const arr = await E2E.encrypt(alice, bob.ecdhPub, [1, 2, 3]);
  await assert.rejects(E2E.decrypt(bob, alice.ecdhPub, arr), /bad message/);
  const deep = await E2E.encrypt(alice, bob.ecdhPub, JSON.parse('{"a":'.repeat(60) + "1" + "}".repeat(60)));
  await assert.rejects(E2E.decrypt(bob, alice.ecdhPub, deep), /deep/);
});

test("the encryption itself is unchanged: a normal message round-trips", async () => {
  const a = await E2E.createIdentity("a1");
  const b = await E2E.createIdentity("b1");
  const msg = { kind: "text", mid: "x", text: "hello 👋", reply: { mid: "y", from: "a1", text: "q" } };
  const body = await E2E.encrypt(a, b.ecdhPub, msg);
  const env = JSON.parse(body);
  assert.equal(env.v, 1);
  assert.equal(typeof env.iv, "string");
  assert.deepEqual(await E2E.decrypt(b, a.ecdhPub, body), msg);
  assert.equal(await E2E.safetyCode(a.ecdhPub, b.ecdhPub), await E2E.safetyCode(b.ecdhPub, a.ecdhPub));
});

test("reactions named like object properties don't break drawing a chat", () => {
  // These used to throw ("push is not a function") every time the chat was drawn.
  const r = { alice: "constructor", bob: "__proto__", carol: "toString", dave: "👍", erin: "👍", frank: "hasOwnProperty" };
  const g = groupReactions(r);
  assert.deepEqual(g.find(([e]) => e === "👍")[1], ["dave", "erin"]);
  assert.deepEqual(g.find(([e]) => e === "constructor")[1], ["alice"]);
  assert.equal(g.length, 5);
  assert.deepEqual(groupReactions(null), []);
  assert.deepEqual(groupReactions({ x: 5, y: null }), []);
});

test("incoming reactions must be short emoji", () => {
  assert.equal(cleanReaction("👍"), "👍");
  assert.equal(cleanReaction("❤️"), "❤️");
  assert.equal(cleanReaction("1️⃣"), "1️⃣");
  for (const bad of ["constructor", "__proto__", "toString", "<img src=x>", "a", "", " ", "👍".repeat(20), 5, null, {}, "" + String.fromCharCode(0x202e) + "👍"]) {
    assert.equal(cleanReaction(bad), null, String(bad));
  }
});

test("a game named like an object property is ignored, not a crash", () => {
  for (const type of ["constructor", "__proto__", "toString", "hasOwnProperty", 5, null]) {
    assert.equal(Games.clean({ type, players: ["x"] }), null, String(type));
  }
  assert.equal(Games.clean({ type: "ttt", players: ["bob"] }).type, "ttt");
});
