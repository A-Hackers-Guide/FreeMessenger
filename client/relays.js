// Which relay to talk to. The main one runs on the site owner's computer and
// its address changes when it restarts, so an always-on backup relay (on
// Cloudflare, RELAY_URL) says where it is. If the main one can't be reached,
// everything goes through a backup, and the two copy messages to each other.
//
// You can add more backups in Settings — another domain for the same relay, a
// friend's relay, or a proxy that forwards to one — so a block on the built-in
// one (or on GitHub/Cloudflare) is routed around by the next.

import { RELAY_URL } from "./config.js";
import { request } from "./transport.js";
import { store } from "./store.js";

export const extraRelays = () => (store.get("relays.extra", []) || []).filter((u) => /^https?:\/\/[^\s]+$/i.test(u));
export const backups = () => [RELAY_URL, ...extraRelays()];
export const isBackup = (url) => backups().includes(url);

export let BACKUP = RELAY_URL;                 // the backup in use right now
let current = store.get("relay", null) || RELAY_URL;
// What the last pick() saw, for the app's status line: "captive" when a Wi-Fi
// sign-in page answered instead of every relay, "none" when nothing answered.
export let lastProblem = null;

export const get = () => current;
export const onPrimary = () => !isBackup(current);

async function reachable(url) {
  try {
    const r = await request(url + "/api", undefined, 6000);
    return r.ok && r.data && r.data.service === "FreeMessenger relay" ? r.data : null;
  } catch (e) {
    if (e && e.captive) sawCaptive = true;
    return null;
  }
}
let sawCaptive = false;

// Answers from a relay on another site can't be read when a Wi-Fi sign-in
// page answers instead (the browser hides them as plain network errors). This
// app's own site can: a redirect, or a page where a script should be, means
// something on the network is answering for every site. HEAD, so the offline
// copy never answers it and nothing gets saved.
export function looksCaptive(res) {
  if (!res) return false;
  if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400) || res.status === 511) return true;
  const type = (res.headers && res.headers.get && res.headers.get("content-type")) || "";
  return res.ok && /html/i.test(type);
}
export async function ownSiteCaptive() {
  if (typeof fetch !== "function" || typeof location === "undefined" || !/^https?:$/.test(location.protocol || "")) return false;
  try {
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    const t = ctl && setTimeout(() => ctl.abort(), 6000);
    const res = await fetch(new URL("startup-check.js?net=" + Date.now(), location.href).href, { method: "HEAD", cache: "no-store", redirect: "manual", signal: ctl ? ctl.signal : undefined });
    clearTimeout(t);
    return looksCaptive(res);
  } catch {
    return false;
  }
}

// The first of these (in list order) that answers, without waiting on a
// slow or black-holed earlier one once a later one has answered and every
// earlier one has failed. Each item is a promise of a value or null.
export async function firstInOrder(promises) {
  const results = promises.map(() => undefined);
  return new Promise((resolve) => {
    const settle = () => {
      for (let i = 0; i < results.length; i++) {
        if (results[i] === undefined) return;   // still waiting on an earlier one
        if (results[i] !== null) return resolve({ index: i, value: results[i] });
      }
      resolve(null);
    };
    promises.forEach((p, i) => Promise.resolve(p).then((v) => v, () => null).then((v) => { results[i] = v == null ? null : v; settle(); }));
    if (!promises.length) resolve(null);
  });
}

// What pick() decides from what answered (kept apart so tests can check it).
//   primaryOk: the home server answered as the home server
//   liveBackup: the first backup that answered, or null
// When nothing answered at all, the relay in use stays as it is: switching to
// a backup that didn't answer either would only cost a reconnect and, once
// the network is back, a second switch home.
export function choose({ primaryOk, primary, liveBackup, list, current: cur }) {
  if (primaryOk) return primary;
  if (liveBackup) return liveBackup;
  return cur || list[0];
}

// Finds the best relay: the home server if a reachable backup can point us to
// it and it answers, otherwise the first backup that responds at all.
export async function pick() {
  const list = backups();
  sawCaptive = false;
  // Offline: nothing would answer, and the browser says when it's back.
  if (typeof navigator !== "undefined" && navigator.onLine === false) { lastProblem = "offline"; return current; }
  const stored = store.get("primary", null);
  // Ask every backup where the home server is, and the home server we know
  // about whether it's up, all at once.
  const asks = list.map((b) => request(b + "/api/primary", undefined, 7000)
    .then((r) => (r.ok ? { url: r.data && typeof r.data.url === "string" ? r.data.url : null } : null))
    .catch((e) => { if (e && e.captive) sawCaptive = true; return null; }));
  const storedProbe = stored ? reachable(stored) : Promise.resolve(null);
  const [found, storedInfo] = await Promise.all([firstInOrder(asks), storedProbe]);
  const liveBackup = found ? list[found.index] : null;
  let primary = stored;
  let primaryOk = !!(storedInfo && storedInfo.primary);
  if (found && found.value.url && found.value.url !== stored) {
    primary = found.value.url;
    store.set("primary", primary);
    const info = await reachable(primary);
    primaryOk = !!(info && info.primary);
  }
  BACKUP = liveBackup || BACKUP || list[0];
  if (!list.includes(BACKUP)) BACKUP = list[0];
  if (!primaryOk && !liveBackup && !sawCaptive && (await ownSiteCaptive())) sawCaptive = true;
  lastProblem = primaryOk || liveBackup ? null : sawCaptive ? "captive" : "none";
  current = choose({ primaryOk, primary, liveBackup, list, current });
  store.set("relay", current);
  return current;
}
