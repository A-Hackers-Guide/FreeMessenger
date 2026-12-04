// The connection to the relay. It uses a WebSocket when it can. Many school,
// work and hotel networks, proxies and VPN apps block or break WebSockets, so
// when one doesn't come up it switches to ordinary HTTPS requests that poll
// for new messages. Either way the app sees the same thing: messages arrive
// through onMessage, and send() reports what the relay said.
//
// What it does on networks that get in the way:
//   - WebSocket blocked or held by a buffering proxy: switches to HTTPS
//     requests and remembers that for a day, but only once a fresh WebSocket
//     try fails while HTTPS works (a relay restarting, or being offline, isn't
//     a blocked network).
//   - WebSocket cut every few seconds by a proxy: after a few short-lived
//     connections, switches to HTTPS requests too.
//   - A Wi-Fi sign-in page answering instead of the relay: never counted as
//     connected (nothing is marked sent), and `problem` says "captive" so the
//     app can tell the person to sign in to the network.
//   - Offline: retries don't count as "blocked", and the backoff stays short.

const WS_TIMEOUT_MS = 10000;          // a WebSocket that isn't signed in by then is treated as blocked
const PREFER_HTTP_MS = 24 * 3600e3;   // after a blocked WebSocket, go straight to HTTP for a day
const SHORT_LIVED_MS = 60e3;          // a signed-in WebSocket that dies sooner than this...
const SHORT_LIVED_MAX = 3;            // ...this many times in a row means a proxy keeps cutting it
const PROBE_GAP_MS = 10 * 60e3;       // at most one switch back to WebSocket this often

// How long to wait before try number `n` (1, 2, 3…): doubles from base up to
// max, never below base. Offline (the browser says so), it stays at base: the
// app reconnects as soon as the browser says the network is back anyway.
export function backoff(n, { base = 1000, max = 30000, offline = false } = {}) {
  if (offline) return base;
  return Math.min(max, base * 2 ** Math.max(0, n - 1));
}

// A 2xx answer from the relay is always JSON. Anything else (a Wi-Fi sign-in
// page, a proxy's "blocked" page) means something on the network answered
// instead of the relay.
export function parseRelayAnswer(status, text, type) {
  let data = null;
  try { data = JSON.parse(text); } catch {}
  const json = data !== null && typeof data === "object";
  if (status === 511) return { captive: true };
  if (status >= 200 && status < 300 && !json) return { captive: true, html: /html/i.test(type || "") || /<html|<!doctype|<body|<form/i.test(String(text).slice(0, 2000)) };
  // A login page that redirected elsewhere and answered with an error page.
  if (!json && /html/i.test(type || "") && status !== 0) return { captive: true, html: true };
  return { data: json ? data : {} };
}

// Plain XMLHttpRequest with a text/plain body: works in every browser, and
// counts as a "simple" request, so there's no CORS preflight for proxies to drop.
// Rejects with Error("network") when the relay can't be reached; that error has
// .captive set when a sign-in page (or other non-relay page) answered instead.
export function request(url, body, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open(body === undefined ? "GET" : "POST", url);
    x.timeout = timeout;
    if (body !== undefined) x.setRequestHeader("Content-Type", "text/plain;charset=UTF-8");
    x.onload = () => {
      let type = "";
      try { type = x.getResponseHeader("Content-Type") || ""; } catch {}
      const a = parseRelayAnswer(x.status, x.responseText, type);
      if (a.captive) return reject(Object.assign(new Error("network"), { captive: true }));
      resolve({ status: x.status, ok: x.status >= 200 && x.status < 300, data: a.data });
    };
    x.onerror = x.ontimeout = () => reject(new Error("network"));
    x.send(body === undefined ? null : typeof body === "string" ? body : JSON.stringify(body));
  });
}

// What the HTTP connection should do about the WebSocket once HTTPS works
// again after a fallback: "keep" (remember HTTPS for a day), "probe" (try a
// WebSocket once more first: the relay may only have been restarting).
export function afterFallback(reason) {
  return reason === "blocked" ? "probe" : "keep";
}

const browserOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

export function createConnection({ relay, username, sign, store, onMessage, onState, onFatal, onFlags, onEvent }) {
  const flagsFrom = (m) => ({ admin: !!m.admin, proxy: !!m.proxy, primary: !!m.primary });
  let mode = null;
  let stopped = false;
  let nonce = null; // this sign-in's challenge (WebSocket) or session token (HTTP)
  let ready = false;
  let problem = null; // why it isn't connected: "captive", "offline", "unreachable", or null
  const setReady = (on) => {
    if (on) problem = null;
    if (on !== ready) { ready = on; onState(on, mode); }
  };
  const wsUrl = relay.replace(/^http/, "ws") + "/api/ws/" + username;

  // ---------- WebSocket ----------

  let ws = null;
  let refSeq = 0;
  const pending = new Map();
  let wsRetry = 0;
  let wsFailures = 0;
  let shortLived = 0;
  let wsTimer = null;

  function startWs() {
    mode = "ws";
    let signedIn = false;
    let signedInAt = 0;
    let sock;
    try {
      sock = ws = new WebSocket(wsUrl);
    } catch {
      return fallBack("blocked");
    }
    // Not signed in in time: blocked, or held by a proxy that buffers.
    const timer = setTimeout(() => {
      if (signedIn || ws !== sock) return;
      if (browserOffline()) { try { sock.close(); } catch {} } else fallBack("blocked");
    }, WS_TIMEOUT_MS);
    sock.onmessage = async (ev) => {
      heard = Date.now();
      if (ev.data === "pong") return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === "challenge") {
        nonce = msg.challenge;
        try { sock.send(JSON.stringify({ type: "auth", signature: await sign(msg.challenge) })); } catch {}
      } else if (msg.type === "ready") {
        signedIn = true;
        signedInAt = Date.now();
        if (onFlags) onFlags(flagsFrom(msg));
        clearTimeout(timer);
        wsRetry = wsFailures = 0;
        store.set("transport", null);
        setReady(true);
      } else if (msg.type === "message") {
        onMessage(msg);
      } else if (msg.type === "announce" || msg.type === "mirror" || msg.type === "admin-request") {
        if (onEvent) onEvent(msg);
      } else if (msg.type === "error" && msg.error && /banned/i.test(msg.error)) {
        stopped = true;
        onFatal(msg.error);
      } else if (msg.type === "sent") {
        const resolve = pending.get(msg.ref);
        pending.delete(msg.ref);
        if (resolve) resolve(msg);
      }
    };
    sock.onclose = (ev) => {
      clearTimeout(timer);
      sock.onclose = sock.onmessage = null;
      if (mode !== "ws" || ws !== sock) return;
      setReady(false);
      for (const resolve of pending.values()) resolve({ error: "offline" });
      pending.clear();
      if (ev.code === 4001) return onFatal();
      if (ev.code === 4003) { stopped = true; return onFatal(ev.reason === "removed" ? "This account was removed by the admin." : "This account has been banned."); }
      if (stopped) return;
      const offline = browserOffline();
      problem = offline ? "offline" : "unreachable";
      if (signedIn) {
        // Signed in, then cut soon after, again and again: a proxy that ends
        // long-held connections. Plain requests get through those.
        shortLived = !offline && Date.now() - signedInAt < SHORT_LIVED_MS ? shortLived + 1 : 0;
        if (shortLived >= SHORT_LIVED_MAX) return fallBack("short");
      } else if (!offline && ++wsFailures >= 2) {
        // Never got signed in twice in a row: something on the way blocks
        // WebSockets (or the relay is down; HTTPS tells which).
        return fallBack("blocked");
      }
      clearTimeout(wsTimer);
      wsTimer = setTimeout(() => { if (!stopped && mode === "ws") startWs(); }, backoff(++wsRetry, { offline }));
    };
  }

  // Ping often enough that proxies which cut idle connections after 30-60
  // seconds leave it alone. The relay answers pings without waking up.
  // A connection that went quiet (the network changed under it and nothing
  // said so) is given up on instead of looking connected for minutes.
  let heard = 0;
  const pinger = setInterval(() => {
    if (mode === "ws" && ws && ws.readyState === 1) {
      if (ready && Date.now() - heard > 60e3) return dead(ws);
      try { ws.send("ping"); } catch {}
    }
  }, 25000);

  let fallbackReason = null;
  let lastProbe = -Infinity;

  function dropWs() {
    clearTimeout(wsTimer);
    if (ws) {
      ws.onclose = ws.onmessage = null;
      try { ws.close(); } catch {}
      ws = null;
    }
    for (const resolve of pending.values()) resolve({ error: "offline" });
    pending.clear();
  }

  function fallBack(reason) {
    if (mode !== "ws") return;
    mode = "http";
    fallbackReason = reason;
    dropWs();
    setReady(false);
    startHttp();
  }

  // Does a WebSocket come up at all right now? (It only has to say hello.)
  function probeWs() {
    return new Promise((resolve) => {
      let s;
      try { s = new WebSocket(wsUrl); } catch { return resolve(false); }
      const done = (ok) => {
        clearTimeout(t);
        s.onmessage = s.onclose = s.onerror = null;
        try { s.close(); } catch {}
        resolve(ok);
      };
      const t = setTimeout(() => done(false), WS_TIMEOUT_MS);
      s.onmessage = (ev) => { let m = null; try { m = JSON.parse(ev.data); } catch {} done(!!m && m.type === "challenge"); };
      s.onclose = s.onerror = () => done(false);
    });
  }

  // HTTPS works after the WebSocket didn't: remember that, unless a fresh
  // WebSocket try shows it was only the relay restarting.
  async function settleFallback() {
    const reason = fallbackReason;
    fallbackReason = null;
    if (!reason) return;
    if (afterFallback(reason) === "probe" && Date.now() - lastProbe > PROBE_GAP_MS) {
      lastProbe = Date.now();
      if (await probeWs()) {
        if (stopped || mode !== "http") return;
        clearTimeout(pollTimer);
        pollTimer = null;
        token = null;
        cursor = null;
        setReady(false);
        wsFailures = 0;
        return startWs();
      }
    }
    if (!stopped && mode === "http") store.set("transport", { http: Date.now(), why: reason });
  }

  // ---------- HTTPS polling ----------

  let token = null;
  let cursor = null;        // newest message seen, so each poll only returns newer ones
  let fastUntil = 0;
  let pollTimer = null;
  let httpRetry = 0;
  let more = false;
  const url = relay + "/api/http/" + username;

  async function call(op, data, timeout) {
    let r;
    try {
      r = await request(url, Object.assign({ op, token }, data), timeout);
    } catch (e) {
      problem = e.captive ? "captive" : browserOffline() ? "offline" : "unreachable";
      throw e;
    }
    if (r.status === 401 && op !== "auth") {
      // Signed out on the relay: sign in again on the next poll, and report
      // offline until then so the app resends anything that failed meanwhile.
      token = null;
      setReady(false);
      throw new Error("session");
    }
    if (r.status === 403) { stopped = true; onFatal(r.data && r.data.error !== "auth failed" ? r.data.error : undefined); throw new Error("auth"); }
    if (!r.ok) throw new Error(r.data.error || "relay " + r.status);
    return r.data;
  }

  async function signIn() {
    const { challenge } = await call("challenge", {});
    if (typeof challenge !== "string") throw new Error("network");
    const r = await call("auth", { challenge, signature: await sign(challenge) });
    if (typeof r.token !== "string") throw new Error("network");
    token = r.token;
    nonce = r.token;
    if (onFlags) onFlags(flagsFrom(r));
  }

  async function poll() {
    pollTimer = null;
    if (stopped || mode !== "http") return;
    try {
      if (!token) await signIn();
      const r = await call("poll", cursor ? { after: cursor } : {});
      // Only a real answer counts as connected.
      if (!r || !Array.isArray(r.messages)) throw new Error("network");
      if (stopped || mode !== "http") return;
      const { messages, events } = r;
      if (Array.isArray(events) && onEvent) for (const ev of events) try { onEvent(ev); } catch {}
      httpRetry = 0;
      setReady(true);
      if (messages.length) boost(20000);
      for (const m of messages) {
        if (!m || typeof m !== "object") continue;
        if (!m.ephemeral && (!cursor || m.ts > cursor.ts || (m.ts === cursor.ts && m.id > cursor.id))) cursor = { ts: m.ts, id: m.id };
        onMessage(Object.assign({ type: "message" }, m));
      }
      if (fallbackReason) settleFallback();
      // A full page: there's more waiting, get it right away.
      more = !!r.more;
    } catch (e) {
      if (stopped) return;
      more = false;
      if (e.message !== "session") { setReady(false); httpRetry++; }
    }
    schedule();
  }

  function schedule() {
    if (stopped || mode !== "http") return;
    clearTimeout(pollTimer);
    const delay = httpRetry
      ? backoff(httpRetry, { offline: browserOffline() })
      : more ? 200 : Date.now() < fastUntil ? 1000 : document.hidden ? 15000 : 4000;
    pollTimer = setTimeout(poll, delay);
  }

  function startHttp() {
    mode = "http";
    poll();
  }

  // Poll every second for a while: after messages arrive, and during calls.
  function boost(ms) {
    fastUntil = Math.max(fastUntil, Date.now() + ms);
    if (mode === "http" && pollTimer) schedule();
  }

  const onVisible = () => {
    if (mode === "http" && !document.hidden && pollTimer) {
      clearTimeout(pollTimer);
      poll();
    }
  };
  document.addEventListener("visibilitychange", onVisible);

  // Back/forward cache: the browser closes the socket when the page is put
  // away. That is not a network failure (it must not count towards "WebSockets
  // are blocked"), so drop it ourselves and connect again when the page comes back.
  const onPageHide = (e) => {
    if (!e || !e.persisted || stopped) return;
    if (mode === "ws") { dropWs(); setReady(false); }
    clearTimeout(pollTimer);
  };
  const onPageShow = (e) => {
    if (!e || !e.persisted || stopped) return;
    if (mode === "ws") { if (!ws) { wsRetry = 0; startWs(); } }
    else if (mode === "http") { clearTimeout(pollTimer); poll(); }
  };
  const pageEvents = typeof addEventListener === "function";
  if (pageEvents) { addEventListener("pagehide", onPageHide); addEventListener("pageshow", onPageShow); }

  // ---------- what the app uses ----------

  // hint tells the relay whether to send a notification if the other person
  // is offline: "msg" for messages, "call" for calls, nothing for the rest.
  function send(to, body, ephemeral, hint, extra) {
    return op("send", Object.assign({ to, body, ephemeral: !!ephemeral, hint }, extra));
  }

  // Stops this connection for good (the app is switching relays).
  function close() {
    stopped = true;
    setReady(false);
    mode = "closed";
    clearTimeout(pollTimer);
    clearInterval(pinger);
    document.removeEventListener("visibilitychange", onVisible);
    if (pageEvents) { removeEventListener("pagehide", onPageHide); removeEventListener("pageshow", onPageShow); }
    dropWs();
  }

  // Any request to the relay, over whichever connection is up. opts.timeout
  // gives slow requests (big admin answers) longer than the usual 15-20 s.
  function op(type, data, opts) {
    const timeout = (opts && opts.timeout) || 0;
    if (!ready) return Promise.resolve({ error: "offline" });
    if (mode === "http") {
      if (type === "send") boost(20000);
      return call(type, data, timeout || 20000).catch((e) => ({ error: e.message }));
    }
    if (!ws || ws.readyState !== 1) return Promise.resolve({ error: "offline" });
    return new Promise((resolve) => {
      const ref = ++refSeq;
      pending.set(ref, resolve);
      try {
        ws.send(JSON.stringify(Object.assign({ type, ref }, data)));
      } catch {
        pending.delete(ref);
        return resolve({ error: "offline" });
      }
      setTimeout(() => { if (pending.delete(ref)) resolve({ error: "timeout" }); }, timeout || 15000);
    });
  }

  function ack(items) {
    if (mode === "http") call("ack", { items }).catch(() => {});
    else if (ws && ws.readyState === 1) try { ws.send(JSON.stringify({ type: "ack", items })); } catch {}
  }

  // The network came back (the browser said so): try again now instead of
  // waiting out the backoff.
  // Closes a socket that stopped answering and handles it as closed now
  // (a dead connection can take a minute to report its own close).
  function dead(sock) {
    const f = sock.onclose;
    sock.onclose = sock.onmessage = null;
    try { sock.close(); } catch {}
    if (f) f({ code: 1006 });
  }

  // Is the WebSocket really still there? Asked when the network changed.
  function check() {
    const sock = ws;
    if (!sock || sock.readyState !== 1) return;
    const asked = Date.now();
    try { sock.send("ping"); } catch { return dead(sock); }
    setTimeout(() => { if (ws === sock && heard < asked && sock.readyState === 1) dead(sock); }, 5000);
  }

  function wake() {
    if (stopped) return;
    if (ready) { if (mode === "ws") check(); return; }
    if (mode === "http") { httpRetry = Math.min(httpRetry, 1); clearTimeout(pollTimer); poll(); }
    else if (mode === "ws" && (!ws || ws.readyState > 1)) { clearTimeout(wsTimer); wsRetry = 0; startWs(); }
  }

  const preferHttp = store.get("transport", null);
  if (!window.WebSocket || (preferHttp && Date.now() - preferHttp.http < PREFER_HTTP_MS)) startHttp();
  else startWs();

  return {
    relay,
    close,
    send,
    op,
    ack,
    boost,
    wake,
    get ready() { return ready; },
    get nonce() { return nonce; },
    get mode() { return mode; },
    get problem() { return ready ? null : problem; },
  };
}
