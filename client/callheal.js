// Keeping a call going when the network changes under it (Wi-Fi to mobile
// data, a router restart, a few seconds offline), for 1-to-1 and group calls.
//
// A call that was connected and then drops gets an "ICE restart": a fresh
// offer that makes both browsers look for a new way to reach each other, with
// freshly fetched call relay logins (they expire). It travels the same
// encrypted way as the rest of the call setup. While that happens the call
// says "Reconnecting…"; only if nothing works for RECOVER_MS does it end.
//
// Both sides may notice the drop at once and both send an offer. The rule
// that settles it: the person whose username sorts first gives way (drops
// their own offer and answers the other one); the other ignores the offer
// that crossed theirs. Each side works it out alone and they always agree.
//
// Nothing here touches the network itself: the call code hands in the
// connection, how to send, and how to fetch call relays.

import { relayKinds } from "./ice.js";

export const RECOVER_MS = 20000;   // give up on a dropped call after this
export const RETRY_MS = 4000;      // resend an unanswered offer this often
export const NEW_OFFER_MS = 8000;  // answered but still down: try a new offer after this
export const CONNECT_MS = 30000;   // a group member who never connects, after both sides answered
const LATE_MAX = 100;

// One word for how the connection is doing. Older Firefox and Safari only
// report iceConnectionState.
export function normState(connectionState, iceConnectionState) {
  return connectionState ||
    ({ completed: "connected", checking: "connecting" })[iceConnectionState] || iceConnectionState || "new";
}

// The person whose username sorts first gives way when two offers cross.
export const polite = (me, peer) => String(me) < String(peer);

// What to do with an offer from the other side to reconnect:
//   "accept"   — nothing of ours in the way: answer it
//   "rollback" — ours crossed theirs and we give way: drop ours, answer theirs
//   "ignore"   — ours crossed theirs and they give way: they'll answer ours
//   "reanswer" — the same offer again (our answer got lost): send it again
export function remoteOfferAction({ polite: givesWay, makingOffer, signalingState, duplicate }) {
  if (duplicate && signalingState === "stable" && !makingOffer) return "reanswer";
  const collision = !!makingOffer || signalingState !== "stable";
  if (!collision) return "accept";
  return givesWay ? "rollback" : "ignore";
}

// What a reconnect attempt does now:
//   "new"    — make a fresh offer (dropping one of ours still unanswered)
//   "resend" — our offer is still unanswered: send the same one again
//   "wait"   — mid-answer to theirs, or an answer just came: give it time
export function retryAction({ signalingState, sinceOffer, fresh }) {
  if (signalingState === "closed" || signalingState === "have-remote-offer") return "wait";
  if (fresh) return "new";
  if (signalingState === "have-local-offer") return "resend";
  return sinceOffer >= NEW_OFFER_MS ? "new" : "wait";
}

// The clock for one connection: notices a drop after it was connected,
// keeps trying, and gives up after RECOVER_MS.
//   restart(fresh) — try to reconnect (fresh: a new offer with new relays)
//   show(on)       — "Reconnecting…" on or off
//   fail()         — it didn't come back
//   isUp()         — connected right now (after a restart that changed
//                    nothing visible, the state may never change)
export function createHealer({ restart, show, fail, isUp = () => false, recoverMs = RECOVER_MS, retryMs = RETRY_MS, timers = globalThis }) {
  let wasUp = false;
  let healing = false;
  let stopped = false;
  let answered = false;
  let deadline = null;
  let retry = null;
  let check = null;
  const quiet = () => {
    timers.clearTimeout(deadline);
    timers.clearInterval(retry);
    timers.clearTimeout(check);
    deadline = retry = check = null;
  };
  const recovered = () => {
    if (!healing) return;
    healing = false;
    answered = false;
    quiet();
    show(false);
  };
  const begin = () => {
    if (stopped || healing || !wasUp) return false;
    healing = true;
    answered = false;
    show(true);
    deadline = timers.setTimeout(() => {
      if (!healing || stopped) return;
      healing = false;
      stopped = true;
      quiet();
      fail();
    }, recoverMs);
    retry = timers.setInterval(() => {
      if (!healing || stopped) return;
      if (answered && isUp()) return recovered();
      restart(false);
    }, retryMs);
    restart(true);
    return true;
  };
  return {
    // The connection's state changed (normState).
    state(s) {
      if (stopped) return;
      if (s === "connected") {
        wasUp = true;
        return recovered();
      }
      if (s === "disconnected" || s === "failed") begin();
    },
    // The device's network changed (online/offline, Wi-Fi to mobile data):
    // the old path may be gone before the browser notices, so move now. A
    // call that still looks fine moves quietly; if it then drops, the usual
    // "Reconnecting…" and 20 s apply.
    netChange() {
      if (stopped || !wasUp) return;
      if (healing) restart(true);
      else if (isUp()) restart(true);
      else begin();
    },
    // The messaging connection is back: an offer that couldn't be sent can go now.
    signalUp() {
      if (healing && !stopped) restart(false);
    },
    // A reconnect offer was answered (either way round).
    answered() {
      if (!healing || stopped) return;
      answered = true;
      timers.clearTimeout(check);
      check = timers.setTimeout(() => { if (healing && !stopped && isUp()) recovered(); }, 1500);
    },
    stop() {
      stopped = true;
      healing = false;
      quiet();
    },
    get healing() { return healing; },
    get wasUp() { return wasUp; },
  };
}

// ---- the offer/answer steps, shared by 1-to-1 and group calls ----
// h holds what one connection needs between steps:
//   { makingOffer, offerAt, acceptedAt, lastReoffer, lateIce: [] }
export const newState = () => ({ makingOffer: false, offerAt: 0, acceptedAt: 0, lastReoffer: null, lateIce: [] });

// Candidates that couldn't be added yet (they belong to an offer that hasn't
// arrived) are kept and tried again after the next offer or answer.
export async function addCandidate(pc, h, c) {
  try {
    await pc.addIceCandidate(c);
  } catch {
    if (h.lateIce.length < LATE_MAX) h.lateIce.push(c);
  }
}

async function flushLate(pc, h) {
  for (const c of h.lateIce.splice(0)) {
    try { await pc.addIceCandidate(c); } catch {}
  }
}

// Try to reconnect: send(sdp) carries the offer; iceServers() fetches call
// relays again (fresh logins). Returns what it did (retryAction, or "error").
export async function restartIce(pc, h, { fresh, send, iceServers, now = Date.now }) {
  const act = retryAction({ signalingState: pc.signalingState, sinceOffer: now() - (h.offerAt || 0), fresh });
  if (act === "wait") return act;
  if (act === "resend") {
    if (pc.localDescription) send(pc.localDescription.sdp);
    return act;
  }
  const began = now();
  h.makingOffer = true;
  try {
    if (pc.signalingState === "have-local-offer") await pc.setLocalDescription({ type: "rollback" });
    if (fresh && iceServers) {
      const list = await iceServers();
      if (list && list.length && pc.signalingState !== "closed") {
        try { pc.setConfiguration(Object.assign({}, pc.getConfiguration(), { iceServers: list })); } catch {}
      }
    }
    // Their offer arrived meanwhile and was answered: that reconnects too.
    if (pc.signalingState !== "stable" || h.acceptedAt >= began) return "wait";
    const offer = await pc.createOffer({ iceRestart: true });
    if (pc.signalingState !== "stable" || h.acceptedAt >= began) return "wait";
    await pc.setLocalDescription(offer);
    h.offerAt = now();
  } catch {
    return "error";
  } finally {
    h.makingOffer = false;
  }
  send(pc.localDescription.sdp);
  return "new";
}

// Their offer to reconnect. send(sdp) carries our answer.
export async function takeReoffer(pc, h, { polite: givesWay, sdp, send, now = Date.now }) {
  if (!pc.remoteDescription || pc.signalingState === "closed" || typeof sdp !== "string") return "ignore";
  const act = remoteOfferAction({ polite: givesWay, makingOffer: h.makingOffer, signalingState: pc.signalingState, duplicate: h.lastReoffer === sdp });
  if (act === "ignore") return act;
  try {
    if (act !== "reanswer") {
      if (pc.signalingState === "have-local-offer") await pc.setLocalDescription({ type: "rollback" });
      await pc.setRemoteDescription({ type: "offer", sdp });
      h.lastReoffer = sdp;
      h.acceptedAt = now();
      await flushLate(pc, h);
      await pc.setLocalDescription(await pc.createAnswer());
    }
  } catch {
    return "error";
  }
  if (pc.localDescription) send(pc.localDescription.sdp);
  return act;
}

// Their answer to our offer to reconnect. True when it was used.
export async function takeReanswer(pc, h, sdp) {
  if (pc.signalingState !== "have-local-offer" || typeof sdp !== "string") return false;
  try {
    await pc.setRemoteDescription({ type: "answer", sdp });
  } catch {
    return false;
  }
  await flushLate(pc, h);
  return true;
}

// ---- group calls: what to say on someone's tile ----

// Why one person in a group call can't be reached, using what ice.js uses
// for 1-to-1 calls (did this browser get a call relay address?) plus what the
// group shows: when others connect fine, the trouble is most likely theirs.
//   lost: they were connected and the connection didn't come back
export function peerProblem({ name, list, gotRelay, othersOk, lost }) {
  const k = relayKinds(list);
  if (lost) {
    return othersOk || gotRelay
      ? `Lost ${name} — the connection to them dropped and didn't come back. Their network may have changed or gone down.`
      : `Lost ${name} — your connection dropped and didn't come back.`;
  }
  if (!k.udp && !k.tcp && !k.tls) return `Can't connect to ${name} — a network in between blocks direct calls, and no call relay is set up.`;
  if (othersOk || gotRelay) return `Can't connect to ${name} — their network blocks calls. They could try another network, or mobile data.`;
  return k.tls || k.tcp
    ? `Can't connect to ${name} — this network blocks calls, and the call relay can't be reached from it either. Try another network, or mobile data.`
    : `Can't connect to ${name} — this network blocks calls, and the call relay only works over UDP, which it blocks too. Try another network, or mobile data.`;
}

// The short line on a group member's tile, by state.
export function tileState(state) {
  return state === "reconnecting" ? "Reconnecting…" : state === "connecting" ? "Connecting…" : "";
}
