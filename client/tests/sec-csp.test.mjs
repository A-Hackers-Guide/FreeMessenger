// Security: the page's Content-Security-Policy and what it depends on —
// no inline scripts or handlers, no eval, a pinned launcher, and every HTML
// entry page carrying a policy.
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const dir = new URL("../", import.meta.url);
const html = readFileSync(new URL("index.html", dir), "utf8");
const head = html.slice(0, html.indexOf("</head>"));
const metaTag = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);
const policy = {};
for (const part of (metaTag ? metaTag[1] : "").split(";")) {
  const [name, ...values] = part.trim().split(/\s+/);
  if (name) policy[name] = values;
}

test("index.html has a CSP, before any script", () => {
  assert.ok(metaTag, "CSP meta tag missing");
  assert.ok(head.indexOf("Content-Security-Policy") < head.indexOf("<script"), "the policy must come before the first script");
  assert.deepEqual(policy["default-src"], ["'self'"]);
  assert.deepEqual(policy["object-src"], ["'none'"]);
  assert.deepEqual(policy["base-uri"], ["'none'"]);
});

test("scripts: only this site and the pinned launcher; no inline code, no eval", () => {
  assert.deepEqual(policy["script-src"], ["'self'", "https://a-hackers-guide.github.io/FreeCore/launcher.js"]);
  const all = Object.values(policy).flat().join(" ");
  assert.doesNotMatch(all, /'unsafe-eval'|'wasm-unsafe-eval'|'strict-dynamic'/);
  assert.doesNotMatch(policy["script-src"].join(" "), /'unsafe-inline'|data:|blob:|\*/);
  assert.equal(policy["worker-src"].join(" "), "'self'");
  // Directives a meta tag can't carry would only log warnings.
  for (const d of ["frame-ancestors", "report-uri", "sandbox"]) assert.equal(policy[d], undefined, d);
});

test("no inline scripts, inline event handlers or javascript: URLs in the page", () => {
  const scripts = html.match(/<script\b[^>]*>/g) || [];
  for (const tag of scripts) assert.match(tag, /\ssrc="/, "inline script: " + tag);
  assert.doesNotMatch(html.replace(/<!--[\s\S]*?-->/g, ""), /\son[a-z]+\s*=\s*["']/i);
  assert.doesNotMatch(html, /javascript:/i);
});

test("the launcher loads from the same site, so script-src 'self' covers it", () => {
  const tag = (html.match(/<script\b[^>]*launcher\.js[^>]*>/) || [])[0];
  assert.ok(tag);
  assert.match(tag, /src="https:\/\/a-hackers-guide\.github\.io\/FreeCore\/launcher\.js"/);
  assert.ok(policy["script-src"].includes("'self'"));
});

test("what the app loads is allowed: photos/voice as data:/blob:, relays over https/wss, relay pages in frames", () => {
  for (const s of ["'self'", "data:", "blob:"]) {
    assert.ok(policy["img-src"].includes(s), "img-src " + s);
    assert.ok(policy["media-src"].includes(s), "media-src " + s);
  }
  for (const s of ["'self'", "https:", "wss:", "blob:"]) assert.ok(policy["connect-src"].includes(s), "connect-src " + s);
  for (const s of ["'self'", "https:"]) assert.ok(policy["frame-src"].includes(s), "frame-src " + s);
});

test("every HTML entry page in the client has a CSP", () => {
  const pages = readdirSync(dir).filter((f) => f.endsWith(".html"));
  assert.ok(pages.includes("index.html"));
  for (const p of pages) assert.match(readFileSync(new URL(p, dir), "utf8"), /http-equiv="Content-Security-Policy"/, p);
});

test("the startup check is a file, and the service worker caches it for offline use", () => {
  assert.match(html, /<script src="startup-check\.js"><\/script>/);
  assert.match(readFileSync(new URL("sw.js", dir), "utf8"), /"startup-check\.js"/);
  assert.match(readFileSync(new URL("startup-check.js", dir), "utf8"), /FM_LOADED/);
});
