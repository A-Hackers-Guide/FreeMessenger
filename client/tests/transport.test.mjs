// The connection on restricted networks (transport.js): when it gives up on
// WebSockets and when it doesn't, captive sign-in pages, backoff. Fake
// WebSocket, XMLHttpRequest and clock only: nothing reaches a network.
import "./_no-network.mjs";
import { test, mock } from "node:test";
import assert from "node:assert/strict";

// A tiny browser for transport.js.
const listeners = {};
globalThis.window = globalThis;
globalThis.document = { hidden: false, addEventListener: (t, f) => { listeners[t] = f; }, removeEventListener: () => {} };
Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true, writable: true });

const net = { ws: "ok", http: "ok", wsLifeMs: 0, opened: 0, polls: 0, sends: 0, silent: false };

class FakeWs {
  constructor() {
    this.readyState = 0;
    net.opened++;
    const how = net.ws;
    const life = net.wsLifeMs;
    setTimeout(() => {
      if (how === "block") { this.readyState = 3; this.onclose && this.onclose({ code: 1006 }); return; }
      if (how === "hang") return;
      this.readyState = 1;
      this.onmessage && this.onmessage({ data: JSON.stringify({ type: "challenge", challenge: "c1" }) });
      if (life) setTimeout(() => { if (this.readyState === 1) { this.readyState = 3; this.onclose && this.onclose({ code: 1006 }); } }, life);
    }, 5);
  }
  send(text) {
    if (text === "ping") { if (!net.silent) setTimeout(() => this.onmessage && this.onmessage({ data: "pong" }), 5); return; }
    const m = JSON.parse(text);
    if (m.type === "auth") setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ type: "ready" }) }), 5);
    if (m.type === "send") setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ type: "sent", ref: m.ref, id: "x", queued: true }) }), 5);
  }
  close() { if (this.readyState === 3) return; this.readyState = 3; const f = this.onclose; setTimeout(() => f && f({ code: 1000 }), 0); }
}

class FakeXhr {
  open(method, url) { this.url = url; }
  setRequestHeader() {}
  getResponseHeader(h) { return /content-type/i.test(h) ? this.type : null; }
  send(body) {
    const how = net.http;
    setTimeout(() => {
      if (how === "down") return this.onerror();
      if (how === "captive") { this.status = 200; this.type = "text/html"; this.responseText = "<!doctype html><title>Sign in</title><form></form>"; return this.onload(); }
      const msg = JSON.parse(body);
      const data = msg.op === "challenge" ? { challenge: "c2" } : msg.op === "auth" ? { token: "t".repeat(48) } : msg.op === "poll" ? (net.polls++, { messages: [] }) : msg.op === "send" ? (net.sends++, { id: "y", queued: true }) : { ok: true };
      this.status = 200; this.type = "application/json"; this.responseText = JSON.stringify(data);
      this.onload();
    }, 5);
  }
}
globalThis.WebSocket = FakeWs;
globalThis.XMLHttpRequest = FakeXhr;

const { createConnection, backoff, parseRelayAnswer, afterFallback, request } = await import("../transport.js");

function memStore() {
  const m = new Map();
  return { get: (k, d) => (m.has(k) ? m.get(k) : d), set: (k, v) => { m.set(k, v); return true; }, m };
}
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
async function run(ms, step = 5) { for (let t = 0; t < ms; t += step) { mock.timers.tick(step); await flush(); } }

function connect(store) {
  const states = [];
  const c = createConnection({
    relay: "https://relay.test", username: "sam", sign: async () => "sig", store,
    onMessage: () => {}, onState: (on, mode) => states.push([on, mode]), onFatal: () => {}, onFlags: () => {}, onEvent: () => {},
  });
  return { c, states };
}
function reset(over) {
  Object.assign(net, { ws: "ok", http: "ok", wsLifeMs: 0, opened: 0, polls: 0, sends: 0, silent: false }, over);
  navigator.onLine = true;
}

test("backoff doubles up to the cap, and stays short while the browser is offline", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((n) => backoff(n)), [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  assert.equal(backoff(0), 1000);
  assert.equal(backoff(9, { offline: true }), 1000);
  assert.deepEqual([1, 2, 5].map((n) => backoff(n, { base: 2000, max: 30000 })), [2000, 4000, 30000]);
});

test("a sign-in page answering instead of the relay is never taken for the relay", () => {
  assert.equal(parseRelayAnswer(200, "<!doctype html><html><body>Sign in</body></html>", "text/html").captive, true);
  assert.equal(parseRelayAnswer(200, "Please log in", "text/plain").captive, true); // not JSON at all
  assert.equal(parseRelayAnswer(511, "", "").captive, true);
  assert.equal(parseRelayAnswer(302, "<html>moved</html>", "text/html").captive, true);
  assert.deepEqual(parseRelayAnswer(200, '{"messages":[]}', "application/json"), { data: { messages: [] } });
  assert.deepEqual(parseRelayAnswer(404, '{"error":"No such user"}', "application/json"), { data: { error: "No such user" } });
  assert.deepEqual(parseRelayAnswer(0, "", ""), { data: {} }); // nothing came back (handled as a network error)
  assert.equal(parseRelayAnswer(200, "null", "application/json").captive, true);
});

test("request() rejects a captive answer with a network error marked captive", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  try {
    reset({ http: "captive" });
    const p = request("https://relay.test/api", undefined);
    const caught = p.then(() => null, (e) => e);
    await run(20);
    const e = await caught;
    assert.equal(e.message, "network");
    assert.equal(e.captive, true);
  } finally { mock.timers.reset(); }
});

test("only a blocked WebSocket (not a restarting relay) is remembered for a day", () => {
  assert.equal(afterFallback("blocked"), "probe");
  assert.equal(afterFallback("short"), "keep");
});

test("WebSocket blocked: switches to HTTPS, checks once more, then remembers it", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  try {
    reset({ ws: "block" });
    const store = memStore();
    const { c } = connect(store);
    await run(4000);
    assert.equal(c.mode, "http");
    assert.equal(c.ready, true);
    assert.ok(store.get("transport", null), "HTTPS is remembered");
    assert.equal(net.opened, 3, "two tries and one check");
    c.close();
  } finally { mock.timers.reset(); }
});

test("relay restarting (WebSocket fails twice, then works): back on a WebSocket, nothing remembered", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  try {
    reset({ ws: "block", http: "down" }); // the relay is down: nothing answers
    const store = memStore();
    const { c } = connect(store);
    await run(1500); // two failed tries: on HTTPS now, which fails too
    assert.equal(c.mode, "http");
    net.ws = "ok";   // the relay is back
    net.http = "ok";
    await run(6000);
    assert.equal(c.mode, "ws");
    assert.equal(c.ready, true);
    assert.equal(store.get("transport", null), null);
    c.close();
  } finally { mock.timers.reset(); }
});

test("offline: failed WebSocket tries don't count as a blocked network", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  try {
    reset({ ws: "block" });
    navigator.onLine = false;
    const store = memStore();
    const { c } = connect(store);
    await run(10000, 20);
    assert.equal(c.mode, "ws", "still trying WebSockets");
    assert.equal(store.get("transport", null), null);
    assert.ok(net.opened >= 8, "keeps retrying every second while offline (" + net.opened + ")");
    navigator.onLine = true;
    net.ws = "ok";
    c.wake();
    await run(200);
    assert.equal(c.ready, true);
    assert.equal(c.mode, "ws");
    c.close();
  } finally { mock.timers.reset(); }
});

test("WebSocket held by a buffering proxy: HTTPS after the timeout", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  try {
    reset({ ws: "hang" });
    const store = memStore();
    const { c } = connect(store);
    await run(9000, 50);
    assert.equal(c.ready, false);
    await run(12000, 50); // 10 s sign-in limit, then the check (also held) times out
    assert.equal(c.mode, "http");
    assert.equal(c.ready, true);
    assert.ok(store.get("transport", null));
    c.close();
  } finally { mock.timers.reset(); }
});

test("a proxy cutting the WebSocket every 30 s: HTTPS after three short connections", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  try {
    reset({ ws: "ok", wsLifeMs: 30000 });
    const store = memStore();
    const { c, states } = connect(store);
    await run(100);
    assert.equal(c.mode, "ws");
    await run(100000, 100);
    assert.equal(c.mode, "http");
    assert.equal(c.ready, true);
    assert.equal(store.get("transport", null).why, "short");
    assert.ok(states.filter((s) => s[0] === false).length >= 3);
    c.close();
  } finally { mock.timers.reset(); }
});

test("captive portal: never connected, says why, sends fail instead of looking sent", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  try {
    reset({ ws: "block", http: "captive" });
    const store = memStore();
    const { c, states } = connect(store);
    await run(8000, 20);
    assert.equal(c.mode, "http");
    assert.equal(c.ready, false);
    assert.equal(states.some((s) => s[0] === true), false, "never reported connected");
    assert.equal(c.problem, "captive");
    assert.equal(store.get("transport", null), null, "a sign-in page isn't a blocked WebSocket");
    const r = await c.send("bob", "x", false, "msg");
    assert.equal(r.error, "offline");
    // Signed in to the network: works, nothing sent twice.
    net.http = "ok";
    c.wake();
    await run(200);
    assert.equal(c.ready, true);
    assert.equal(c.problem, null);
    c.close();
  } finally { mock.timers.reset(); }
});

test("HTTPS polling backs off on errors, and wake() skips the wait", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  try {
    reset({ ws: "block", http: "down" });
    const store = memStore();
    store.set("transport", { http: Date.now() });
    const { c } = connect(store);
    await run(60000, 100);
    assert.equal(c.ready, false);
    assert.equal(c.problem, "unreachable");
    net.http = "ok";
    c.wake();
    await run(100);
    assert.equal(c.ready, true);
    c.close();
  } finally { mock.timers.reset(); }
});

test("a WebSocket that went quiet after a network change is replaced, not trusted", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  try {
    reset({ ws: "ok" });
    const store = memStore();
    const { c, states } = connect(store);
    await run(100);
    assert.equal(c.ready, true);
    await run(70000, 100); // pings answered: stays up
    assert.equal(net.opened, 1);
    net.silent = true;     // the network changed; the old connection is dead
    c.wake();              // the browser said "online"
    await run(5200, 50);
    assert.ok(states.some((s) => s[0] === false), "reported down");
    net.silent = false;
    await run(3000, 50);
    assert.equal(net.opened, 2, "a new connection");
    assert.equal(c.ready, true);
    c.close();
  } finally { mock.timers.reset(); }
});

test("back/forward cache: putting the page away is not a WebSocket failure, and it reconnects on return", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const page = {};
  globalThis.addEventListener = (t, f) => { page[t] = f; };
  globalThis.removeEventListener = (t) => { delete page[t]; };
  try {
    reset();
    const store = memStore();
    const { c } = connect(store);
    await run(100);
    assert.equal(c.ready, true);
    assert.equal(c.mode, "ws");
    for (let i = 0; i < 3; i++) {
      page.pagehide({ persisted: true });
      assert.equal(c.ready, false);
      await run(60000, 500);
      page.pageshow({ persisted: true });
      await run(100);
      assert.equal(c.mode, "ws", "never falls back to HTTPS because of the cache");
      assert.equal(c.ready, true);
    }
    assert.equal(store.get("transport", null), null);
    c.close();
    assert.equal(page.pagehide, undefined);
  } finally { delete globalThis.addEventListener; delete globalThis.removeEventListener; mock.timers.reset(); }
});
