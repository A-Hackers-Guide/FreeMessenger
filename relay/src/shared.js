// Code shared by the Cloudflare relay (src/index.js) and the home-PC relay
// (server/server.js). Only uses Web APIs both of them have: WebCrypto,
// fetch, TextEncoder, atob/btoa.

export const USERNAME = /^[a-z0-9_]{3,20}$/;
export const RESERVED = new Set([
  "admin", "administrator", "root", "system", "support", "help", "official",
  "freemessenger", "moderator", "mod", "staff", "security", "null", "undefined",
]);
// A file piece is 32 KB, sent once for the person and once for the admin copy.
export const MAX_ENVELOPE_BYTES = 160 * 1024;
export const SITE = "https://a-hackers-guide.github.io/FreeMessenger/";

export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...CORS },
  });
}

export function isPublicJwk(k) {
  return !!k && typeof k === "object" && k.kty === "EC" && k.crv === "P-256" &&
    typeof k.x === "string" && typeof k.y === "string" && !("d" in k);
}

export async function verify(jwk, signatureB64, text) {
  try {
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const sig = Uint8Array.from(atob(signatureB64), (c) => c.charCodeAt(0));
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, sig, new TextEncoder().encode(text));
  } catch {
    return false;
  }
}

export const randomHex = (bytes) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");

// ---------- send limits ----------
//
// Chat messages (the ones that would notify someone) are limited to one a
// second, with a few allowed back to back. Everything else a client sends on
// its own — file pieces, receipts, typing, call setup — gets a much larger
// allowance, just enough to stop floods.

export class RateLimit {
  constructor() { this.buckets = new Map(); }
  take(key, perSecond, burst) {
    const now = Date.now();
    const b = this.buckets.get(key) || { tokens: burst, at: now };
    b.tokens = Math.min(burst, b.tokens + ((now - b.at) / 1000) * perSecond);
    b.at = now;
    this.buckets.set(key, b);
    if (this.buckets.size > 5000) this.buckets.clear();
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }
}

// One message sent to a whole group is one envelope per member, all with the
// same message id, so it only counts once.
export function allowSend(limiter, username, hint, meta) {
  if (hint !== "msg") return limiter.take("o:" + username, 100, 400);
  const mid = meta && meta.mid;
  const recent = limiter.recent || (limiter.recent = new Map());
  const key = username + ":" + mid;
  if (mid && Date.now() - (recent.get(key) || 0) < 60e3) return limiter.take("o:" + username, 100, 400);
  if (!limiter.take("m:" + username, 1, 5)) return false;
  if (mid) {
    if (recent.size > 5000) recent.clear();
    recent.set(key, Date.now());
  }
  return true;
}

// ---------- profiles ----------

const PROFILE_LIMITS = { display: 40, real: 60, status: 80, bio: 300 };
// Still pictures are shrunk to ~80 KB by the app; animated GIF/WebP are sent
// as they are, so they get more room (still under one message's size limit).
export const MAX_AVATAR = 300 * 1024;
// Animated effects someone can put around their picture.
export const AVATAR_FX = ["glow", "rainbow", "pulse", "neon", "fire", "orbit", "sparkle", "float"];

export function cleanProfile(p) {
  const out = {};
  if (!p || typeof p !== "object") return out;
  for (const [k, max] of Object.entries(PROFILE_LIMITS)) {
    if (typeof p[k] === "string" && p[k].trim()) out[k] = p[k].trim().slice(0, max);
  }
  if (typeof p.avatar === "string" && p.avatar.length <= MAX_AVATAR && /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(p.avatar)) {
    out.avatar = p.avatar;
  }
  if (typeof p.fx === "string" && AVATAR_FX.includes(p.fx)) out.fx = p.fx;
  return out;
}

// Small extra details a client may attach to an envelope so the admin panel
// can skip file pieces and put files back together. Never trusted for anything else.
export function cleanMeta(meta) {
  if (!meta || typeof meta !== "object") return undefined;
  const out = {};
  if (meta.k === "chunk" || meta.k === "msg" || meta.k === "control") out.k = meta.k;
  if (typeof meta.fid === "string" && meta.fid.length <= 64) out.fid = meta.fid;
  if (Number.isInteger(meta.i) && meta.i >= 0 && meta.i < 100000) out.i = meta.i;
  if (Number.isInteger(meta.n) && meta.n > 0 && meta.n < 100000) out.n = meta.n;
  if (typeof meta.mid === "string" && meta.mid.length <= 64) out.mid = meta.mid;
  return Object.keys(out).length ? out : undefined;
}

// ---------- TURN (coturn "use-auth-secret" logins) ----------

export async function coturnServers(turn, username) {
  if (!turn || !turn.secret || !turn.host) return [];
  const user = `${Math.floor(Date.now() / 1000) + 6 * 3600}:${username || "guest"}`;
  const key = await crypto.subtle.importKey("raw", enc.encode(turn.secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const credential = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(user)))));
  const port = turn.port || 3478;
  const host = turn.host.includes(":") ? `[${turn.host}]` : turn.host;
  return [{ urls: [`turn:${host}:${port}?transport=udp`, `turn:${host}:${port}?transport=tcp`], username: user, credential }];
}

export const STUN = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];

// ---------- signed sync between the home PC and Cloudflare ----------
//
// The home PC holds a private key; Cloudflare only knows the public half
// (PRIMARY_KEY in wrangler.toml), so nothing secret is stored there.

export async function signSync(privateJwk, body) {
  const text = JSON.stringify(body);
  const key = await crypto.subtle.importKey("jwk", privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(text));
  return JSON.stringify({ text, sig: btoa(String.fromCharCode(...new Uint8Array(sig))) });
}

export async function openSync(publicJwk, raw) {
  try {
    const { text, sig } = JSON.parse(raw);
    if (!(await verify(publicJwk, sig, text))) return null;
    const body = JSON.parse(text);
    if (!Number.isFinite(body.ts) || Math.abs(Date.now() - body.ts) > 5 * 60e3) return null;
    return body;
  } catch {
    return null;
  }
}

// ---------- Web Push (RFC 8291 encryption, RFC 8292 VAPID) ----------

const enc = new TextEncoder();
export const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};

export async function sha256Hex(text) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)));
  return [...h.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function makeVapidKeys() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return {
    publicKey: b64u(await crypto.subtle.exportKey("raw", pair.publicKey)),
    privateJwk: await crypto.subtle.exportKey("jwk", pair.privateKey),
  };
}

export function validPushSub(sub) {
  const endpoint = sub && String(sub.endpoint || "");
  const keys = sub && sub.keys;
  if (!/^https:\/\/[^\s]{10,1000}$/.test(endpoint) || !keys || typeof keys.p256dh !== "string" || typeof keys.auth !== "string") return null;
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

async function hkdf(salt, ikm, info, bytes) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

export async function sendPush(sub, payload, vapid, ttl) {
  // Encrypt the payload for this browser (aes128gcm content encoding).
  const uaPublic = unb64u(sub.keys.p256dh);
  const auth = unb64u(sub.keys.auth);
  const local = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, local.privateKey, 256));
  const ikm = await hkdf(auth, shared, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, concat(payload, new Uint8Array([2]))));
  const header = concat(salt, new Uint8Array([0, 0, 16, 0]), new Uint8Array([asPublic.length]), asPublic);

  // Sign a VAPID token so the push service knows which server is sending.
  const aud = new URL(sub.endpoint).origin;
  const head = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SITE })));
  const signKey = await crypto.subtle.importKey("jwk", vapid.privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signKey, enc.encode(`${head}.${claims}`));

  return fetch(sub.endpoint, {
    method: "POST",
    headers: {
      Authorization: `vapid t=${head}.${claims}.${b64u(sig)}, k=${vapid.publicKey}`,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(ttl),
      Urgency: "high",
    },
    body: concat(header, sealed),
  });
}

// ---------- sealed admin requests (passed on by a backup relay) ----------
//
// On networks that block the home PC's tunnel address, the admin panel sends
// its requests to a backup relay, which only passes them on to the home PC.
// Each browser opens a sealed session with the home PC: an ECDH key agreement
// whose browser half is signed by the account's own key over a one-time
// challenge from the home PC (and whose home-PC half is signed with the sync
// key, which the app can check), then every request and answer is AES-GCM
// sealed and numbered. A relay in the middle can pass requests on or drop
// them, but can't read, change, replay or make them.

const FWD_INFO = enc.encode("fm-fwd-v1");
const b64big = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const fwdOpenText = (challenge, c, p) => `fm-fwd-open:${challenge}:${c.x}:${c.y}:${p.x}:${p.y}`;
export const fwdKeyText = (challenge, p) => `fm-fwd-pk:${challenge}:${p.x}:${p.y}`;

export async function fwdKeyPair() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { privateKey: pair.privateKey, pub: { x: jwk.x, y: jwk.y } };
}

// The AES key both ends get from their own private half and the other's public half.
export async function fwdDerive(privateKey, peer, challenge) {
  const pub = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: peer.x, y: peer.y, ext: true }, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: pub }, privateKey, 256);
  const ikm = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode(String(challenge)), info: FWD_INFO }, ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

// aad names the direction, session and request number, so an answer can't be
// passed off as the answer to a different request.
export async function fwdSeal(key, aad, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, key, enc.encode(JSON.stringify(data))));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return b64big(out);
}

export async function fwdUnseal(key, aad, box) {
  try {
    const raw = unb64(String(box));
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.subarray(0, 12), additionalData: enc.encode(aad) }, key, raw.subarray(12));
    return JSON.parse(new TextDecoder().decode(pt));
  } catch {
    return null;
  }
}

export async function signText(privateJwk, text) {
  const key = await crypto.subtle.importKey("jwk", privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  return b64big(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(text))));
}
