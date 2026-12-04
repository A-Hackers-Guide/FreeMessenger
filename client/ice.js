// Call relays (TURN) and what to tell people when a call can't connect.
//
// Calls go straight between the two browsers when they can. Networks that
// block UDP (many offices, schools and hotels) need a call relay reached over
// TCP, or over TLS on port 443, which looks like ordinary web traffic. The
// home server offers its own relay; the backup relay may offer one that works
// over 443, so the app asks both and gives the browser everything: it tries
// them all and keeps whatever connects.

export const FALLBACK = [{ urls: "stun:stun.cloudflare.com:3478" }];

const urlsOf = (s) => (s && s.urls ? (Array.isArray(s.urls) ? s.urls : [s.urls]) : []).filter((u) => typeof u === "string");

// One list from several answers (null for one that failed), without repeats.
export function merge(lists) {
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const s of list) {
      const urls = urlsOf(s);
      if (!urls.length) continue;
      const key = JSON.stringify([urls.slice().sort(), s.username || "", s.credential || ""]);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(s);
    }
  }
  return out;
}

// Which kinds of call relay a list offers: plain UDP, TCP, and TLS (turns:).
export function relayKinds(list) {
  const k = { udp: false, tcp: false, tls: false };
  for (const s of list || []) {
    for (const u of urlsOf(s)) {
      if (/^turns:/i.test(u)) k.tls = true;
      else if (/^turn:/i.test(u)) {
        if (/transport=tcp/i.test(u)) k.tcp = true;
        else k.udp = true;
      }
    }
  }
  return k;
}

// What went wrong, from what the list offered and what the browser managed
// to set up (gotRelay: it got an address on a call relay).
export function failureReason(list, gotRelay) {
  const k = relayKinds(list);
  const tip = " Try another network, or mobile data.";
  if (!k.udp && !k.tcp && !k.tls) return "Couldn't connect the call: this network seems to block direct calls, and no call relay is set up." + tip;
  if (!gotRelay) {
    return k.tls || k.tcp
      ? "Couldn't connect the call: this network blocks calls, and the call relay can't be reached from it either." + tip
      : "Couldn't connect the call: this network blocks calls, and the call relay only works over UDP, which it blocks too." + tip;
  }
  return "Couldn't connect the call through the call relay. Try again in a moment.";
}

// Did the browser get an address on a call relay for this connection?
export async function hadRelay(pc) {
  let gotRelay = false;
  try {
    const stats = await pc.getStats();
    stats.forEach((r) => { if (r.type === "local-candidate" && (r.candidateType === "relay" || r.candidateType === "relayed")) gotRelay = true; });
  } catch {}
  return gotRelay;
}

// Looks at a failed connection and says why.
export async function explain(pc, list) {
  return failureReason(list, await hadRelay(pc));
}
