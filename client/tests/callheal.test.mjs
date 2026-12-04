// Calls that drop and reconnect (callheal.js): when to restart, the rule for
// two offers crossing, the 20 s limit, and what a group call says about
// someone it can't reach. Fake connections and a fake clock only.
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";

const H = await import("../callheal.js");

// A clock that only moves when told to.
function fakeTimers() {
  let now = 0;
  let next = 1;
  const jobs = new Map();
  const add = (fn, ms, every) => { const id = next++; jobs.set(id, { fn, at: now + ms, every: every ? ms : 0 }); return id; };
  return {
    setTimeout: (fn, ms) => add(fn, ms, false),
    setInterval: (fn, ms) => add(fn, ms, true),
    clearTimeout: (id) => jobs.delete(id),
    clearInterval: (id) => jobs.delete(id),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let due = null;
        for (const [id, j] of jobs) if (j.at <= end && (!due || j.at < due[1].at)) due = [id, j];
        if (!due) break;
        const [id, j] = due;
        now = j.at;
        if (j.every) j.at += j.every; else jobs.delete(id);
        j.fn();
      }
      now = end;
    },
    get pending() { return jobs.size; },
  };
}

function healer(extra = {}) {
  const t = fakeTimers();
  const log = [];
  let up = false;
  const h = H.createHealer(Object.assign({
    timers: t,
    restart: (fresh) => log.push(fresh ? "restart-fresh" : "restart-again"),
    show: (on) => log.push(on ? "show" : "hide"),
    fail: () => log.push("fail"),
    isUp: () => up,
  }, extra));
  return { h, t, log, setUp: (v) => { up = v; } };
}

test("state names: connectionState first, older browsers' iceConnectionState mapped", () => {
  assert.equal(H.normState("connected", "checking"), "connected");
  assert.equal(H.normState(undefined, "completed"), "connected");
  assert.equal(H.normState(undefined, "checking"), "connecting");
  assert.equal(H.normState(undefined, "disconnected"), "disconnected");
  assert.equal(H.normState(undefined, undefined), "new");
});

test("a drop before the call ever connected isn't a restart (the connect watchdog handles it)", () => {
  const { h, log } = healer();
  h.state("connecting");
  h.state("disconnected");
  h.state("failed");
  h.netChange();
  assert.deepEqual(log, []);
  assert.equal(h.healing, false);
});

test("connected, then dropped: restart at once with fresh relays, say Reconnecting, recover quietly", () => {
  const { h, t, log } = healer();
  h.state("connected");
  h.state("disconnected");
  assert.deepEqual(log, ["show", "restart-fresh"]);
  assert.equal(h.healing, true);
  h.state("failed"); // already on it: no second fresh restart
  assert.deepEqual(log, ["show", "restart-fresh"]);
  t.advance(H.RETRY_MS);
  assert.deepEqual(log, ["show", "restart-fresh", "restart-again"]);
  h.state("connected");
  assert.equal(h.healing, false);
  assert.equal(log.at(-1), "hide");
  t.advance(60000);
  assert.ok(!log.includes("fail"));
  assert.equal(t.pending, 0, "no timers left running");
});

test("not back within 20 s: the call ends, once", () => {
  const { h, t, log } = healer();
  h.state("connected");
  h.state("failed");
  t.advance(H.RECOVER_MS - 1);
  assert.ok(!log.includes("fail"));
  t.advance(1);
  assert.equal(log.filter((x) => x === "fail").length, 1);
  assert.equal(h.healing, false);
  h.state("disconnected");
  h.netChange();
  t.advance(60000);
  assert.equal(log.filter((x) => x === "fail").length, 1, "stopped for good");
  assert.equal(t.pending, 0);
});

test("a second drop after recovering gets a new 20 s", () => {
  const { h, t, log } = healer();
  h.state("connected");
  h.state("disconnected");
  t.advance(15000);
  h.state("connected");
  h.state("disconnected");
  t.advance(15000);
  assert.ok(!log.includes("fail"));
  t.advance(5000);
  assert.ok(log.includes("fail"));
});

test("network change: a call that's down moves at once; one already reconnecting starts over fresh", () => {
  const { h, log } = healer();
  h.netChange();
  assert.deepEqual(log, [], "never connected: nothing to move");
  h.state("connected");
  h.netChange();
  assert.deepEqual(log, ["show", "restart-fresh"]);
  h.netChange();
  assert.deepEqual(log, ["show", "restart-fresh", "restart-fresh"]);
});

test("network change: a call that still looks fine moves quietly, with no 20 s clock", () => {
  const { h, t, log, setUp } = healer();
  h.state("connected");
  setUp(true);
  h.netChange();
  assert.deepEqual(log, ["restart-fresh"]);
  assert.equal(h.healing, false);
  t.advance(60000);
  assert.deepEqual(log, ["restart-fresh"], "no retries, no end");
  // It drops after all: the usual reconnecting.
  setUp(false);
  h.state("disconnected");
  assert.deepEqual(log, ["restart-fresh", "show", "restart-fresh"]);
});

test("messaging back: an unsent offer goes again, but only while reconnecting", () => {
  const { h, log } = healer();
  h.signalUp();
  h.state("connected");
  h.signalUp();
  assert.deepEqual(log, []);
  h.state("disconnected");
  h.signalUp();
  assert.deepEqual(log, ["show", "restart-fresh", "restart-again"]);
});

test("a restart that changed nothing visible: answered and still connected counts as recovered", () => {
  const { h, t, log, setUp } = healer();
  h.state("connected");
  h.netChange(); // down when the network changed...
  setUp(true);   // ...and back without a state change the browser reports
  h.answered();
  t.advance(1500);
  assert.equal(h.healing, false);
  assert.equal(log.at(-1), "hide");
  t.advance(60000);
  assert.ok(!log.includes("fail"));
});

test("answered but not up yet: keeps trying, and stopping cancels everything", () => {
  const { h, t, log } = healer();
  h.state("connected");
  h.state("disconnected");
  h.answered();
  t.advance(1500);
  assert.equal(h.healing, true);
  h.stop();
  t.advance(60000);
  assert.ok(!log.includes("fail"));
  assert.equal(t.pending, 0);
});

test("two offers crossing: the username that sorts first gives way, the same on both sides", () => {
  assert.equal(H.polite("alice", "bob"), true);
  assert.equal(H.polite("bob", "alice"), false);
  // Both sides think they're making an offer when the other's arrives.
  const a = H.remoteOfferAction({ polite: H.polite("alice", "bob"), makingOffer: true, signalingState: "stable" });
  const b = H.remoteOfferAction({ polite: H.polite("bob", "alice"), makingOffer: false, signalingState: "have-local-offer" });
  assert.equal(a, "rollback");
  assert.equal(b, "ignore");
  // Exactly one side answers.
  for (const [x, y] of [["ann", "ben"], ["zed", "amy"], ["a1", "a10"]]) {
    const one = H.remoteOfferAction({ polite: H.polite(x, y), makingOffer: false, signalingState: "have-local-offer" });
    const two = H.remoteOfferAction({ polite: H.polite(y, x), makingOffer: false, signalingState: "have-local-offer" });
    assert.deepEqual([one, two].sort(), ["ignore", "rollback"]);
  }
});

test("their offer with nothing of ours in the way is answered; a repeat gets the same answer again", () => {
  assert.equal(H.remoteOfferAction({ polite: false, makingOffer: false, signalingState: "stable" }), "accept");
  assert.equal(H.remoteOfferAction({ polite: false, makingOffer: false, signalingState: "stable", duplicate: true }), "reanswer");
  assert.equal(H.remoteOfferAction({ polite: false, makingOffer: false, signalingState: "have-local-offer", duplicate: true }), "ignore");
});

test("retry: resend an unanswered offer, wait on an answered one, then try a new one", () => {
  assert.equal(H.retryAction({ signalingState: "have-local-offer", sinceOffer: 100, fresh: false }), "resend");
  assert.equal(H.retryAction({ signalingState: "have-local-offer", sinceOffer: 100, fresh: true }), "new");
  assert.equal(H.retryAction({ signalingState: "stable", sinceOffer: 1000, fresh: false }), "wait");
  assert.equal(H.retryAction({ signalingState: "stable", sinceOffer: H.NEW_OFFER_MS, fresh: false }), "new");
  assert.equal(H.retryAction({ signalingState: "have-remote-offer", sinceOffer: 1e9, fresh: true }), "wait");
  assert.equal(H.retryAction({ signalingState: "closed", sinceOffer: 1e9, fresh: true }), "wait");
});

// A stand-in for RTCPeerConnection: signaling states, rollback, and
// candidates that only fit the offer they came with.
function fakePc(name) {
  let n = 0;
  const pc = {
    name,
    signalingState: "stable",
    localDescription: { type: "answer", sdp: `${name}-0` },
    remoteDescription: { type: "offer", sdp: "first" },
    config: { iceServers: [{ urls: "turn:old" }], bundlePolicy: "max-bundle" },
    added: [],
    ufrag: "old",
    getConfiguration() { return Object.assign({}, this.config); },
    setConfiguration(c) { this.config = c; },
    async createOffer(o) { assert.equal(o && o.iceRestart, true); n++; return { type: "offer", sdp: `${name}-offer-${n}` }; },
    async createAnswer() { n++; return { type: "answer", sdp: `${name}-answer-${n}` }; },
    async setLocalDescription(d) {
      if (d.type === "rollback") {
        assert.equal(this.signalingState, "have-local-offer");
        this.signalingState = "stable";
        return;
      }
      this.localDescription = d;
      this.signalingState = d.type === "offer" ? "have-local-offer" : "stable";
    },
    async setRemoteDescription(d) {
      if (d.type === "offer" && this.signalingState === "have-local-offer") throw new Error("glare");
      if (d.type === "answer" && this.signalingState !== "have-local-offer") throw new Error("no offer");
      this.remoteDescription = d;
      this.ufrag = d.sdp;
      this.signalingState = d.type === "offer" ? "have-remote-offer" : "stable";
    },
    async addIceCandidate(c) {
      if (c.for !== this.ufrag) throw new Error("unknown ufrag");
      this.added.push(c);
    },
  };
  return pc;
}

test("restart: a fresh offer with freshly fetched relays; an unanswered one is resent as is", async () => {
  const pc = fakePc("a");
  const h = H.newState();
  const sent = [];
  let clock = 1000;
  const opts = { send: (s) => sent.push(s), iceServers: async () => [{ urls: "turns:new:443", username: "u2", credential: "c2" }], now: () => clock };
  assert.equal(await H.restartIce(pc, h, Object.assign({ fresh: true }, opts)), "new");
  assert.deepEqual(sent, ["a-offer-1"]);
  assert.equal(pc.config.iceServers[0].urls, "turns:new:443", "new relay logins used");
  assert.equal(pc.config.bundlePolicy, "max-bundle", "the rest of the setup kept");
  assert.equal(await H.restartIce(pc, h, Object.assign({ fresh: false }, opts)), "resend");
  assert.deepEqual(sent, ["a-offer-1", "a-offer-1"]);
  // A new network: drop the unanswered one and make another.
  assert.equal(await H.restartIce(pc, h, Object.assign({ fresh: true }, opts)), "new");
  assert.deepEqual(sent, ["a-offer-1", "a-offer-1", "a-offer-2"]);
});

test("restart: the relay fetch failing (offline) keeps the old relays", async () => {
  const pc = fakePc("a");
  await H.restartIce(pc, H.newState(), { fresh: true, send: () => {}, iceServers: async () => [] });
  assert.equal(pc.config.iceServers[0].urls, "turn:old");
});

test("two sides restarting at once end up with one offer and one answer", async () => {
  const alice = fakePc("alice");
  const bob = fakePc("bob");
  const ha = H.newState();
  const hb = H.newState();
  const toBob = [];
  const toAlice = [];
  await H.restartIce(alice, ha, { fresh: true, send: (s) => toBob.push({ kind: "reoffer", sdp: s }) });
  await H.restartIce(bob, hb, { fresh: true, send: (s) => toAlice.push({ kind: "reoffer", sdp: s }) });
  // The offers cross.
  const atBob = await H.takeReoffer(bob, hb, { polite: H.polite("bob", "alice"), sdp: toBob[0].sdp, send: (s) => toAlice.push({ kind: "reanswer", sdp: s }) });
  const atAlice = await H.takeReoffer(alice, ha, { polite: H.polite("alice", "bob"), sdp: toAlice[0].sdp, send: (s) => toBob.push({ kind: "reanswer", sdp: s }) });
  assert.equal(atBob, "ignore");
  assert.equal(atAlice, "rollback");
  assert.equal(alice.remoteDescription.sdp, "bob-offer-1");
  assert.equal(alice.signalingState, "stable");
  const answer = toBob.find((m) => m.kind === "reanswer");
  assert.ok(answer, "alice answered bob's offer");
  assert.equal(await H.takeReanswer(bob, hb, answer.sdp), true);
  assert.equal(bob.signalingState, "stable");
  assert.equal(bob.remoteDescription.sdp, answer.sdp);
  // Alice's own offer was dropped, so an answer to it would be ignored.
  assert.equal(await H.takeReanswer(alice, ha, "stray"), false);
});

test("a lost answer: the same offer again gets the same answer again, without starting over", async () => {
  const bob = fakePc("bob");
  const h = H.newState();
  const out = [];
  assert.equal(await H.takeReoffer(bob, h, { polite: false, sdp: "alice-offer-1", send: (s) => out.push(s) }), "accept");
  assert.equal(await H.takeReoffer(bob, h, { polite: false, sdp: "alice-offer-1", send: (s) => out.push(s) }), "reanswer");
  assert.equal(out.length, 2);
  assert.equal(out[0], out[1]);
});

test("candidates that arrive before their offer are kept and added once it's in", async () => {
  const bob = fakePc("bob");
  const h = H.newState();
  await H.addCandidate(bob, h, { for: "alice-offer-1", c: 1 });
  await H.addCandidate(bob, h, { for: "stale", c: 2 });
  assert.equal(bob.added.length, 0);
  assert.equal(h.lateIce.length, 2);
  await H.takeReoffer(bob, h, { polite: false, sdp: "alice-offer-1", send: () => {} });
  assert.deepEqual(bob.added.map((c) => c.c), [1]);
  assert.equal(h.lateIce.length, 0, "the stale one is dropped, not kept forever");
  for (let i = 0; i < 500; i++) await H.addCandidate(bob, h, { for: "nope" });
  assert.ok(h.lateIce.length <= 100);
});

test("no reconnect offer is taken before the call was set up, or after it closed", async () => {
  const pc = fakePc("x");
  pc.remoteDescription = null;
  assert.equal(await H.takeReoffer(pc, H.newState(), { polite: true, sdp: "o", send: () => assert.fail() }), "ignore");
  const closed = fakePc("y");
  closed.signalingState = "closed";
  assert.equal(await H.takeReoffer(closed, H.newState(), { polite: true, sdp: "o", send: () => assert.fail() }), "ignore");
  assert.equal(await H.restartIce(closed, H.newState(), { fresh: true, send: () => assert.fail() }), "wait");
  assert.equal(await H.takeReoffer(fakePc("z"), H.newState(), { polite: true, sdp: 42, send: () => assert.fail() }), "ignore");
});

test("their offer answered while ours was being made: ours isn't sent on top of it", async () => {
  const pc = fakePc("alice");
  const h = H.newState();
  const sent = [];
  let release;
  const slowIce = () => new Promise((r) => { release = r; });
  const p = H.restartIce(pc, h, { fresh: true, send: (s) => sent.push(s), iceServers: slowIce });
  assert.equal(h.makingOffer, true);
  // Bob's offer lands during the relay fetch; alice gives way.
  assert.equal(await H.takeReoffer(pc, h, { polite: true, sdp: "bob-offer-1", send: (s) => sent.push("answer:" + s) }), "rollback");
  release([{ urls: "turn:new" }]);
  assert.equal(await p, "wait");
  assert.deepEqual(sent.map((s) => s.split(":")[0]), ["answer"]);
});

const relays = {
  none: [{ urls: "stun:stun.example:3478" }],
  udp: [{ urls: "turn:relay.example:3478" }],
  tls: [{ urls: ["turn:relay.example:3478", "turns:relay.example:443?transport=tcp"] }],
};

test("group: who can't be reached, and whose network is most likely to blame", () => {
  const theirs = H.peerProblem({ name: "@bob", list: relays.tls, gotRelay: true, othersOk: true });
  assert.match(theirs, /^Can't connect to @bob — their network blocks calls/);
  assert.match(H.peerProblem({ name: "@bob", list: relays.tls, gotRelay: false, othersOk: true }), /their network/);
  assert.match(H.peerProblem({ name: "@bob", list: relays.tls, gotRelay: true, othersOk: false }), /their network/,
    "this browser got a call relay address, so its side works");
  const ours = H.peerProblem({ name: "@bob", list: relays.tls, gotRelay: false, othersOk: false });
  assert.match(ours, /this network blocks calls, and the call relay can't be reached/);
  assert.match(H.peerProblem({ name: "@bob", list: relays.udp, gotRelay: false, othersOk: false }), /only works over UDP/);
  assert.match(H.peerProblem({ name: "@bob", list: relays.none, gotRelay: false, othersOk: true }), /no call relay is set up/);
  assert.match(H.peerProblem({ name: "@bob", list: [], gotRelay: false, othersOk: false }), /no call relay is set up/);
});

test("group: someone lost mid-call is told apart from someone never reached", () => {
  assert.match(H.peerProblem({ name: "@bob", list: relays.tls, gotRelay: true, othersOk: true, lost: true }), /^Lost @bob — .*Their network/);
  assert.match(H.peerProblem({ name: "@bob", list: relays.tls, gotRelay: false, othersOk: false, lost: true }), /your connection/);
});

test("group: tile lines", () => {
  assert.equal(H.tileState("reconnecting"), "Reconnecting…");
  assert.equal(H.tileState("connecting"), "Connecting…");
  assert.equal(H.tileState("connected"), "");
});
