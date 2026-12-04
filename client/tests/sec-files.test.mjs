// Security: files from other people (logic.js, files.js, bigfile.js). Mock
// bytes only; nothing is uploaded or downloaded.
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { safeMime, imageSize, imageOk, dataImageOk, cleanId, cleanGid, cleanDims, chunkOk } from "../logic.js";

// files.js and bigfile.js reach compat.js, which reads `window` when loaded.
globalThis.window = globalThis;
const F = await import("../files.js");

const OCTET = "application/octet-stream";
const b64 = (s) => Buffer.from(s).toString("base64");

function png(w, h) {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const v = new DataView(b.buffer);
  v.setUint32(16, w); v.setUint32(20, h);
  return b;
}
function gif(w, h) { const b = new Uint8Array(13); b.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, w & 255, w >> 8, h & 255, h >> 8]); return b; }
function jpeg(w, h) {
  // SOI, an APP0 segment, then SOF0 with the size.
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0,
    0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
}
function webpX(w, h) {
  const b = new Uint8Array(30);
  b.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58]);
  const W = w - 1, H = h - 1;
  b.set([W & 255, (W >> 8) & 255, (W >> 16) & 255, H & 255, (H >> 8) & 255, (H >> 16) & 255], 24);
  return b;
}

test("received files that could run as part of the app become plain downloads", () => {
  for (const t of ["text/html", "TEXT/HTML", "text/html; charset=utf-8", "application/xhtml+xml", "image/svg+xml", "text/xml",
    "application/xml", "text/javascript", "application/javascript", "application/pdf", "multipart/x-mixed-replace", "text/plain",
    "", undefined, null, "image/png<script>", "video/mp4\"><x", "image/svg+xml;charset=utf-8", "image/x-icon", "image/bmp"]) {
    assert.equal(safeMime(t), OCTET, String(t));
  }
});

test("photos, audio and video keep their type", () => {
  assert.equal(safeMime("image/png"), "image/png");
  assert.equal(safeMime("IMAGE/JPEG"), "image/jpeg");
  assert.equal(safeMime("image/gif"), "image/gif");
  assert.equal(safeMime("image/webp"), "image/webp");
  assert.equal(safeMime("audio/webm;codecs=opus"), "audio/webm");
  assert.equal(safeMime("video/mp4"), "video/mp4");
});

test("files put back together from pieces get the checked type", async () => {
  const html = F.fromChunks([b64("<script>parent.stolen=localStorage</script>")], "text/html");
  assert.equal(html.type, OCTET);
  const svg = F.fromChunks([b64("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>")], "image/svg+xml");
  assert.equal(svg.type, OCTET);
  assert.equal(F.fromChunks([b64("x")], "image/png").type, "image/png");
  // The admin panel and big files use the same rule.
  assert.equal(await F.readBytes(html).then((b) => b.length), 43);
});

test("big files fetched for the chat get the checked type", async () => {
  const src = await import("node:fs").then((fs) => fs.readFileSync(new URL("../bigfile.js", import.meta.url), "utf8"));
  assert.match(src, /new Blob\(parts, \{ type: safeMime\(type\) \}\)/);
  assert.doesNotMatch(src, /type: type \|\| "application\/octet-stream"/);
});

test("pieces with impossible numbers are ignored", () => {
  const data = b64("hello");
  assert.equal(F.addChunk("f-bad1", 5, 2, data, "image/png"), null);        // index past the end
  assert.equal(F.addChunk("f-bad2", -1, 2, data, "image/png"), null);       // negative
  assert.equal(F.addChunk("f-bad3", "__proto__", 2, data, "image/png"), null);
  assert.equal(F.addChunk("f-bad4", 0, 1e9, data, "image/png"), null);      // a billion pieces
  assert.equal(F.addChunk("f-bad5", 0.5, 2, data, "image/png"), null);
  assert.equal(F.addChunk("f-bad6", 0, NaN, data, "image/png"), null);
  assert.equal(F.progress("f-bad3"), null);
  assert.equal(F.progress("f-bad4"), null);
  // A piece that disagrees with the first one about the count is ignored.
  assert.equal(F.addChunk("f-mix", 0, 3, data, "image/png"), null);
  assert.equal(F.addChunk("f-mix", 1, 1, data, "image/png"), null);
  assert.equal(F.progress("f-mix"), 1 / 3);
});

test("a good file still arrives, in any order", () => {
  const parts = ["aGVs", "bG8g", "d29y", "bGQ="];
  assert.equal(F.addChunk("f-ok", 2, 4, parts[2], "text/html"), null);
  assert.equal(F.addChunk("f-ok", 0, 4, parts[0], "text/html"), null);
  assert.equal(F.addChunk("f-ok", 0, 4, parts[0], "text/html"), null); // a repeat
  assert.equal(F.addChunk("f-ok", 3, 4, parts[3], "text/html"), null);
  const done = F.addChunk("f-ok", 1, 4, parts[1], "text/html");
  assert.ok(done);
  assert.equal(done.blob.type, OCTET);
  assert.equal(done.blob.size, 11);
});

test("chunk checks", () => {
  assert.equal(chunkOk(0, 1, "x"), true);
  assert.equal(chunkOk(1, 1, "x"), false);
  assert.equal(chunkOk(0, 5000, "x"), false);
  assert.equal(chunkOk(0, 1, "x".repeat(300000)), false);
  assert.equal(chunkOk(0, 1, 5), false);
});

test("picture sizes are read from the file itself", () => {
  assert.deepEqual(imageSize(png(640, 480)), { w: 640, h: 480 });
  assert.deepEqual(imageSize(gif(320, 200)), { w: 320, h: 200 });
  assert.deepEqual(imageSize(jpeg(1600, 1200)), { w: 1600, h: 1200 });
  assert.deepEqual(imageSize(webpX(5000, 3000)), { w: 5000, h: 3000 });
  assert.equal(imageSize(new TextEncoder().encode("<svg></svg>")), null);
  assert.equal(imageSize(new Uint8Array(0)), null);
});

test("a tiny file claiming a gigantic picture isn't drawn", () => {
  assert.equal(imageOk(png(640, 480)), true);
  assert.equal(imageOk(png(65535, 65535)), false);
  assert.equal(imageOk(png(0x7fffffff, 1)), false);
  assert.equal(imageOk(jpeg(65000, 65000)), false);
  assert.equal(imageOk(webpX(16000000, 16000000)), false);
  assert.equal(imageOk(png(0, 10)), false);
  assert.equal(imageOk(new TextEncoder().encode("not a picture")), false);
});

test("inline pictures (group photo, story, link preview) are checked the same way", () => {
  const ok = "data:image/png;base64," + Buffer.from(png(100, 100)).toString("base64");
  assert.equal(dataImageOk(ok), true);
  assert.equal(dataImageOk("data:image/png;base64," + Buffer.from(png(60000, 60000)).toString("base64")), false);
  assert.equal(dataImageOk("https://tracker.example/x.png"), false);
  assert.equal(dataImageOk("data:image/svg+xml;base64,PHN2Zy8+"), false);
  assert.equal(dataImageOk(ok, 10), false); // over the size given
});

test("ids from others must be plain ids", () => {
  assert.equal(cleanId("0b7c2f6e-1a2b-4c3d-8e9f-001122334455"), "0b7c2f6e-1a2b-4c3d-8e9f-001122334455");
  for (const bad of ['x"]', "a b", "", "x".repeat(81), "<img>", "__proto__\"", 5, null, {}, ["a"]]) assert.equal(cleanId(bad), null, String(bad));
  assert.equal(cleanGid("0b7c2f6e-1a2b-4c3d-8e9f-001122334455"), "0b7c2f6e-1a2b-4c3d-8e9f-001122334455");
  assert.equal(cleanGid("__proto__"), null);
  assert.equal(cleanGid("../../x"), null);
});

test("a photo's stated size can't be absurd", () => {
  assert.deepEqual(cleanDims(800, 600), { w: 800, h: 600 });
  const big = cleanDims(1e9, 1e9);
  assert.ok(big.w <= 4096 && big.h <= 4096);
  assert.equal(cleanDims("x", 5), null);
  assert.equal(cleanDims(-1, 5), null);
  assert.equal(cleanDims(Infinity, 5), null);
});
