// Picking a relay, call relays, the chat list's order and late messages
// (relays.js, ice.js, logic.js). Mock data only.
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.window = globalThis;
globalThis.location = { hostname: "example.org" };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const { firstInOrder, choose, looksCaptive } = await import("../relays.js");
const Ice = await import("../ice.js");
const { chatOrder, insertAt } = await import("../logic.js");

const later = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));

test("relay pick: the first backup in the list that answers, without waiting on a dead one ahead of it", async () => {
  assert.deepEqual(await firstInOrder([Promise.resolve(null), later(5, "b")]), { index: 1, value: "b" });
  assert.deepEqual(await firstInOrder([later(20, "a"), later(1, "b")]), { index: 0, value: "a" }, "earlier ones win when they answer");
  assert.equal(await firstInOrder([Promise.resolve(null), Promise.reject(new Error("x"))]), null);
  assert.equal(await firstInOrder([]), null);
  const t = Date.now();
  // A black-holed first one that fails late still lets the second be chosen once it fails.
  assert.deepEqual(await firstInOrder([later(30, null), Promise.resolve("b")]), { index: 1, value: "b" });
  assert.ok(Date.now() - t < 500);
});

test("relay pick: home server when it answers, else a backup that answered, else stay put", () => {
  const list = ["https://backup", "https://extra"];
  assert.equal(choose({ primaryOk: true, primary: "https://home", liveBackup: "https://backup", list, current: "https://backup" }), "https://home");
  assert.equal(choose({ primaryOk: false, primary: "https://home", liveBackup: "https://extra", list, current: "https://home" }), "https://extra");
  // Nothing answered (offline, sign-in page): no switch, so no second switch back later.
  assert.equal(choose({ primaryOk: false, primary: "https://home", liveBackup: null, list, current: "https://home" }), "https://home");
  assert.equal(choose({ primaryOk: false, primary: null, liveBackup: null, list, current: null }), "https://backup");
});

test("sign-in page: noticed on this app's own site, where answers can be read", () => {
  const res = (status, type, extra) => Object.assign({ status, ok: status >= 200 && status < 300, type: "basic", headers: new Map([["content-type", type]]) }, extra);
  assert.equal(looksCaptive(res(200, "text/javascript")), false);
  assert.equal(looksCaptive(res(200, "text/html; charset=utf-8")), true);
  assert.equal(looksCaptive(res(0, "", { type: "opaqueredirect" })), true);
  assert.equal(looksCaptive(res(302, "text/html")), true);
  assert.equal(looksCaptive(res(511, "")), true);
  assert.equal(looksCaptive(res(404, "text/html")), false);
  assert.equal(looksCaptive(null), false);
});

test("call relays: answers from the home server and the backup relay are merged without repeats", () => {
  const home = [{ urls: ["stun:a:3478"] }, { urls: ["turn:1.2.3.4:3478?transport=udp", "turn:1.2.3.4:3478?transport=tcp"], username: "u", credential: "c" }];
  const backup = [{ urls: ["stun:a:3478"] }, { urls: ["turns:turn.example:443?transport=tcp", "turn:turn.example:80?transport=tcp"], username: "v", credential: "d" }];
  const all = Ice.merge([home, null, backup]);
  assert.equal(all.length, 3);
  assert.deepEqual(Ice.relayKinds(all), { udp: true, tcp: true, tls: true });
  assert.deepEqual(Ice.relayKinds(home), { udp: true, tcp: true, tls: false });
  assert.deepEqual(Ice.relayKinds([{ urls: "stun:x" }]), { udp: false, tcp: false, tls: false });
  assert.deepEqual(Ice.merge([null, undefined]), []);
  assert.deepEqual(Ice.merge([[{ urls: [] }, { nope: 1 }]]), []);
});

test("call failed: says whether the network blocks calls and whether a call relay could help", () => {
  const stunOnly = [{ urls: "stun:x" }];
  const udpOnly = [{ urls: "turn:h:3478?transport=udp", username: "u", credential: "c" }];
  const tcp = [{ urls: ["turn:h:3478?transport=udp", "turn:h:3478?transport=tcp"], username: "u", credential: "c" }];
  assert.match(Ice.failureReason(stunOnly, false), /no call relay is set up/);
  assert.match(Ice.failureReason(udpOnly, false), /only works over UDP/);
  assert.match(Ice.failureReason(tcp, false), /can't be reached from it either/);
  assert.match(Ice.failureReason(tcp, true), /through the call relay/);
  for (const t of [Ice.failureReason(stunOnly, false), Ice.failureReason(tcp, false)]) assert.doesNotMatch(t, /Cloudflare|Google|TURN|ICE/);
});

test("call failed: reads whether the browser got a call relay address", async () => {
  const pc = (types) => ({ getStats: async () => new Map(types.map((t, i) => [i, { type: "local-candidate", candidateType: t }])) });
  const tcp = [{ urls: "turn:h:3478?transport=tcp", username: "u", credential: "c" }];
  assert.match(await Ice.explain(pc(["host", "srflx"]), tcp), /can't be reached/);
  assert.match(await Ice.explain(pc(["host", "relay"]), tcp), /through the call relay/);
  assert.match(await Ice.explain({ getStats: async () => { throw new Error("closed"); } }, tcp), /can't be reached/);
});

test("chat list: pinned, then newest first, then chats without messages by name", () => {
  const chats = {
    old: { last: 100 }, recent: { last: 300 }, pinned: { last: 50, pinnedChat: true },
    zed: { last: 0 }, amy: {}, "g:1": { last: 0, name: "Book club" },
  };
  const title = (id) => (id === "g:1" ? "Book club" : "@" + id);
  const order = Object.keys(chats).sort(chatOrder(chats, title));
  assert.deepEqual(order, ["pinned", "recent", "old", "@amy", "g:1", "@zed"].map((x) => x.replace("@", "")));
});

test("late incoming message goes before newer received ones, never before your own", () => {
  const list = [{ ts: 10, from: "a" }, { ts: 20, mine: true }, { ts: 30, from: "a" }, { ts: 40, from: "a" }];
  assert.equal(insertAt(list, 50), 4);
  assert.equal(insertAt(list, 35), 3);
  assert.equal(insertAt(list, 25), 2);
  assert.equal(insertAt(list, 5), 2, "stops at your own message (its time is from this device's clock)");
  assert.equal(insertAt([], 5), 0);
  assert.equal(insertAt([{ ts: 9, system: true }], 1), 1);
});
