// Sealed admin requests: the browser's side of the key agreement and sealing
// the home PC does in fwdOp (server/server.js, helpers in relay/src/shared.js).
// Kept byte-for-byte compatible with those; tests/admin-fwd.test.mjs checks it.

const enc = new TextEncoder();
const FWD_INFO = enc.encode("fm-fwd-v1");

const b64big = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const openText = (challenge, c, p) => `fm-fwd-open:${challenge}:${c.x}:${c.y}:${p.x}:${p.y}`;
export const keyText = (challenge, p) => `fm-fwd-pk:${challenge}:${p.x}:${p.y}`;

export function supported() {
  return !!(typeof crypto !== "undefined" && crypto.subtle && typeof TextEncoder !== "undefined");
}

export async function keyPair() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { privateKey: pair.privateKey, pub: { x: jwk.x, y: jwk.y } };
}

export async function derive(privateKey, peer, challenge) {
  const pub = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: peer.x, y: peer.y, ext: true }, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: pub }, privateKey, 256);
  const ikm = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode(String(challenge)), info: FWD_INFO }, ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function seal(key, aad, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, key, enc.encode(JSON.stringify(data))));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return b64big(out);
}

export async function unseal(key, aad, box) {
  try {
    const raw = unb64(String(box));
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.subarray(0, 12), additionalData: enc.encode(aad) }, key, raw.subarray(12));
    return JSON.parse(new TextDecoder().decode(pt));
  } catch {
    return null;
  }
}

// Checks the home PC's half of the key agreement against its known sync key.
export async function verify(jwk, sigB64, text) {
  try {
    const key = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, ext: true }, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, unb64(String(sigB64)), enc.encode(text));
  } catch {
    return false;
  }
}
