// The home PC relay's public sync key: the same value as PRIMARY_KEY in
// relay/wrangler.toml (tests/admin-fwd.test.mjs checks they match). When the
// admin panel's requests go through a backup relay, the home PC signs its
// half of the key agreement with this key, so a relay in the middle can't
// pretend to be the home PC. Public, safe to publish. When running the app
// from this computer (localhost) a local test server is used, so it's not pinned.
const local = typeof location !== "undefined" && ["localhost", "127.0.0.1"].includes(location.hostname);

export const PRIMARY_KEY = local ? null : {
  kty: "EC", crv: "P-256",
  x: "PlqOnue53P6Lu0ptaSJ25mV0x2wZ56ImpYvnm_J1vPw",
  y: "3EuW-Gs5AJcqrhBT-k2Aja-Y-85heFJOb2SY5oOnKh4",
};
