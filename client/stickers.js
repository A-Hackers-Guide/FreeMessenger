// Stickers made on this device:
//
//   - "Bean", an original sticker pack drawn here as SVG (no downloads).
//     Some of them move: their frames are drawn on a canvas and saved as an
//     animated GIF by the small encoder below.
//   - text stickers: type a word, pick a style and (optionally) an animation.
//
// Every sticker is sent as an ordinary image attachment marked as a sticker,
// so it travels encrypted exactly like a photo and needs nothing new from the
// relay. Saved text stickers join "your stickers" (the same "myStickers" list
// and "sticker:<id>" files the picture stickers use).

import { store, files } from "./store.js";
import { openDialog, closeDialog, uuid } from "./compat.js";

const SIZE = 200;

// ---------- GIF encoder (GIF89a, LZW, looped, transparent) ----------
//
// One fixed palette for every frame: index 0 is transparent, then a
// 6×7×6 colour cube. A 4×4 ordered dither smooths the gradients.

const PALETTE = (() => {
  const p = [[0, 0, 0]];
  for (let r = 0; r < 6; r++) for (let g = 0; g < 7; g++) for (let b = 0; b < 6; b++) p.push([r * 51, Math.round((g * 255) / 6), b * 51]);
  while (p.length < 256) p.push([0, 0, 0]);
  return p;
})();
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v / 16 - 0.5));

function indexFrame(rgba, w, h) {
  const out = new Uint8Array(w * h);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const o = i * 4;
      if (rgba[o + 3] < 128) { out[i] = 0; continue; }
      const d = BAYER[(y & 3) * 4 + (x & 3)];
      const q = (v, steps) => Math.max(0, Math.min(steps, Math.round((v / 255) * steps + d)));
      out[i] = 1 + q(rgba[o], 5) * 42 + q(rgba[o + 1], 6) * 6 + q(rgba[o + 2], 5);
    }
  }
  return out;
}

function lzw(indices, out) {
  const minSize = 8, clearCode = 256, eoi = 257;
  let codeSize = minSize + 1, next = eoi + 1, table = new Map();
  let cur = 0, bits = 0;
  const bytes = [];
  const emit = (code) => {
    cur |= code << bits;
    bits += codeSize;
    while (bits >= 8) { bytes.push(cur & 255); cur >>>= 8; bits -= 8; }
  };
  emit(clearCode);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const hit = table.get(key);
    if (hit !== undefined) { prefix = hit; continue; }
    emit(prefix);
    if (next === 4096) {
      emit(clearCode);
      table = new Map();
      codeSize = minSize + 1;
      next = eoi + 1;
    } else {
      if (next >= 1 << codeSize) codeSize++;
      table.set(key, next++);
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (bits > 0) bytes.push(cur & 255);
  out.push(minSize);
  for (let i = 0; i < bytes.length; i += 255) {
    const n = Math.min(255, bytes.length - i);
    out.push(n);
    for (let j = 0; j < n; j++) out.push(bytes[i + j]);
  }
  out.push(0);
}

// frames: [Uint8ClampedArray rgba…], all w×h. delay in milliseconds.
export function encodeGif(frames, w, h, delay) {
  const out = [];
  const str = (s) => { for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i)); };
  const u16 = (v) => { out.push(v & 255, (v >> 8) & 255); };
  str("GIF89a");
  u16(w); u16(h);
  out.push(0xf7, 0, 0);
  PALETTE.forEach((c) => out.push(c[0], c[1], c[2]));
  out.push(0x21, 0xff, 0x0b); str("NETSCAPE2.0"); out.push(3, 1); u16(0); out.push(0);
  const cs = Math.max(2, Math.round((delay || 80) / 10));
  frames.forEach((rgba) => {
    out.push(0x21, 0xf9, 4, 0x09); u16(cs); out.push(0, 0); // restore to background, transparent index 0
    out.push(0x2c); u16(0); u16(0); u16(w); u16(h); out.push(0);
    lzw(indexFrame(rgba, w, h), out);
  });
  out.push(0x3b);
  return new Blob([new Uint8Array(out)], { type: "image/gif" });
}

// ---------- the Bean pack (original artwork) ----------

const INK = "#1f2937";
const TAU = Math.PI * 2;
const f1 = (n) => Math.round(n * 10) / 10;

function eyes(kind) {
  switch (kind) {
    case "happy": return `<path d="M62 98q10-12 20 0M118 98q10-12 20 0" stroke="${INK}" stroke-width="6" fill="none" stroke-linecap="round"/>`;
    case "closed": return `<path d="M62 100h20M118 100h20" stroke="${INK}" stroke-width="6" stroke-linecap="round"/>`;
    case "wide": return `<circle cx="72" cy="96" r="13" fill="#fff" stroke="${INK}" stroke-width="5"/><circle cx="128" cy="96" r="13" fill="#fff" stroke="${INK}" stroke-width="5"/><circle cx="74" cy="98" r="5" fill="${INK}"/><circle cx="130" cy="98" r="5" fill="${INK}"/>`;
    case "hearts": return [72, 128].map((x) => `<path transform="translate(${x - 12} 84)" d="M12 22C-6 10 2-4 12 5 22-4 30 10 12 22z" fill="#ef4444" stroke="${INK}" stroke-width="3"/>`).join("");
    case "angry": return `<path d="M58 84l24 10M142 84l-24 10" stroke="${INK}" stroke-width="6" stroke-linecap="round"/><circle cx="72" cy="102" r="6" fill="${INK}"/><circle cx="128" cy="102" r="6" fill="${INK}"/>`;
    case "sad": return `<path d="M60 90l20-6M140 90l-20-6" stroke="${INK}" stroke-width="5" stroke-linecap="round"/><circle cx="72" cy="102" r="6" fill="${INK}"/><circle cx="128" cy="102" r="6" fill="${INK}"/>`;
    case "wink": return `<circle cx="72" cy="98" r="7" fill="${INK}"/><path d="M118 98q10-10 20 0" stroke="${INK}" stroke-width="6" fill="none" stroke-linecap="round"/>`;
    default: return `<circle cx="72" cy="98" r="7" fill="${INK}"/><circle cx="128" cy="98" r="7" fill="${INK}"/><circle cx="74" cy="95" r="2.2" fill="#fff"/><circle cx="130" cy="95" r="2.2" fill="#fff"/>`;
  }
}

function mouth(kind, open) {
  switch (kind) {
    case "laugh": return `<path d="M76 118q24 ${f1(30 + (open || 0) * 8)} 48 0z" fill="#7f1d1d" stroke="${INK}" stroke-width="5" stroke-linejoin="round"/><path d="M86 128q14 8 28 0" fill="#f87171"/>`;
    case "frown": return `<path d="M82 134q18-14 36 0" stroke="${INK}" stroke-width="6" fill="none" stroke-linecap="round"/>`;
    case "o": return `<ellipse cx="100" cy="128" rx="${f1(9 + (open || 0) * 3)}" ry="${f1(12 + (open || 0) * 4)}" fill="#7f1d1d" stroke="${INK}" stroke-width="5"/>`;
    case "flat": return `<path d="M86 128h28" stroke="${INK}" stroke-width="6" stroke-linecap="round"/>`;
    case "grit": return `<rect x="78" y="118" width="44" height="18" rx="6" fill="#fff" stroke="${INK}" stroke-width="5"/><path d="M92 118v18M108 118v18" stroke="${INK}" stroke-width="3"/>`;
    default: return `<path d="M80 120q20 20 40 0" stroke="${INK}" stroke-width="6" fill="none" stroke-linecap="round"/>`;
  }
}

// The Bean: a round friend. dy moves it up/down, sq squashes it.
function bean(o) {
  const c = o.color || "#fcd34d";
  const dy = o.dy || 0, sq = o.sq || 0, rot = o.rot || 0;
  return `<g transform="translate(100 ${f1(176 + dy)}) rotate(${f1(rot)}) scale(${f1(1 + sq * 0.06)} ${f1(1 - sq * 0.06)}) translate(-100 -176)">` +
    `<ellipse cx="100" cy="112" rx="72" ry="66" fill="${c}" stroke="${INK}" stroke-width="6"/>` +
    `<ellipse cx="78" cy="74" rx="20" ry="10" fill="#fff" opacity=".45" transform="rotate(-20 78 74)"/>` +
    (o.blush === false ? "" : `<ellipse cx="56" cy="122" rx="11" ry="7" fill="#fb7185" opacity=".55"/><ellipse cx="144" cy="122" rx="11" ry="7" fill="#fb7185" opacity=".55"/>`) +
    eyes(o.eyes) + mouth(o.mouth, o.open) + (o.extra || "") + `</g>`;
}

const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="${SIZE}" height="${SIZE}">${body}</svg>`;
const heart = (x, y, s, fill) => `<path transform="translate(${f1(x)} ${f1(y)}) scale(${f1(s)})" d="M0 8C-14-2-8-14 0-6 8-14 14-2 0 8z" fill="${fill || "#ef4444"}" stroke="${INK}" stroke-width="${f1(2 / s)}"/>`;
const label = (text, y, fill) => `<text x="100" y="${y}" text-anchor="middle" font-family="Arial Black, Arial, sans-serif" font-weight="900" font-size="30" fill="${fill || "#fff"}" stroke="${INK}" stroke-width="7" paint-order="stroke" stroke-linejoin="round">${text}</text>`;
const star = (x, y, r, rot, fill) => {
  let d = "";
  for (let i = 0; i < 10; i++) {
    const a = (i * Math.PI) / 5 - Math.PI / 2 + rot;
    const rr = i % 2 ? r * 0.45 : r;
    d += (i ? "L" : "M") + f1(x + Math.cos(a) * rr) + " " + f1(y + Math.sin(a) * rr);
  }
  return `<path d="${d}z" fill="${fill || "#facc15"}" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/>`;
};

// [id, name, frames (1 = still), draw(t in 0..1)]
export const PACK = [
  ["hi", "Hi!", 12, (t) => svg(bean({ eyes: "happy", dy: -Math.abs(Math.sin(t * TAU)) * 4,
    extra: `<g transform="rotate(${f1(Math.sin(t * TAU) * 22)} 160 120)"><ellipse cx="172" cy="84" rx="16" ry="20" fill="#fcd34d" stroke="${INK}" stroke-width="5"/></g>` }) + label("Hi!", 34))],
  ["love", "Love", 10, (t) => { const s = 1 + Math.sin(t * TAU) * 0.15; return svg(bean({ color: "#fda4af", eyes: "hearts", sq: Math.sin(t * TAU) }) + heart(36, 40, 2 * s) + heart(166, 30, 1.5 * (2.15 - s)) + heart(172, 70, 1.1 * s)); }],
  ["lol", "LOL", 8, (t) => svg(bean({ eyes: "closed", mouth: "laugh", open: Math.abs(Math.sin(t * TAU)), rot: Math.sin(t * TAU * 2) * 6,
    extra: `<path d="M52 106q-8 18 0 24q8-6 0-24z" fill="#60a5fa" stroke="${INK}" stroke-width="3"/><path d="M148 106q-8 18 0 24q8-6 0-24z" fill="#60a5fa" stroke="${INK}" stroke-width="3"/>` }) + label("LOL", 36))],
  ["thumbs", "Nice", 1, () => svg(bean({ eyes: "wink", color: "#86efac",
    extra: `<g transform="translate(150 120)"><rect x="-4" y="0" width="34" height="40" rx="10" fill="#fcd34d" stroke="${INK}" stroke-width="5"/><rect x="4" y="-28" width="14" height="34" rx="7" fill="#fcd34d" stroke="${INK}" stroke-width="5"/></g>` }) + label("Nice!", 36))],
  ["sad", "Sad", 12, (t) => svg(bean({ color: "#93c5fd", eyes: "sad", mouth: "frown",
    extra: `<path transform="translate(0 ${f1(t * 40)})" opacity="${f1(1 - t)}" d="M70 108q-8 14 0 20q8-6 0-20z" fill="#3b82f6" stroke="${INK}" stroke-width="3"/>` }))],
  ["angry", "Grr", 8, (t) => { const p = (t * 2) % 1; return svg(bean({ color: "#fca5a5", eyes: "angry", mouth: "grit", rot: Math.sin(t * TAU * 4) * 3,
    extra: [42, 158].map((x) => `<g opacity="${f1(1 - p)}" transform="translate(${x} ${f1(40 - p * 26)}) scale(${f1(0.6 + p * 0.7)})"><circle cx="0" cy="0" r="10" fill="#e5e7eb" stroke="${INK}" stroke-width="3"/><circle cx="12" cy="-6" r="8" fill="#e5e7eb" stroke="${INK}" stroke-width="3"/></g>`).join("") })); }],
  ["party", "Party", 12, (t) => {
    let bits = "";
    for (let i = 0; i < 14; i++) {
      const x = 20 + ((i * 53) % 160), y = ((i * 37 + t * 200) % 200);
      bits += `<rect x="${x}" y="${f1(y)}" width="8" height="12" rx="2" fill="hsl(${(i * 47) % 360} 85% 60%)" transform="rotate(${f1(t * 360 + i * 40)} ${x + 4} ${f1(y + 6)})"/>`;
    }
    return svg(bits + bean({ eyes: "happy", mouth: "laugh", open: 0.6, dy: -Math.abs(Math.sin(t * TAU)) * 6,
      extra: `<path d="M84 52L104 6 124 52z" fill="#a855f7" stroke="${INK}" stroke-width="5" stroke-linejoin="round"/><circle cx="104" cy="8" r="7" fill="#facc15" stroke="${INK}" stroke-width="3"/>` }));
  }],
  ["sleepy", "Sleepy", 12, (t) => {
    const z = (k) => { const p = (t + k / 3) % 1; return `<text x="${f1(140 + p * 30)}" y="${f1(70 - p * 50)}" font-family="Arial, sans-serif" font-weight="700" font-size="${f1(16 + p * 16)}" fill="#6366f1" opacity="${f1(1 - p)}">z</text>`; };
    return svg(bean({ color: "#c4b5fd", eyes: "closed", mouth: "o", open: Math.sin(t * TAU) * 0.3, sq: Math.sin(t * TAU) * 0.6 }) + z(0) + z(1) + z(2));
  }],
  ["hmm", "Hmm", 10, (t) => svg(bean({ eyes: "default", mouth: "flat", color: "#fdba74",
    extra: `<circle cx="62" cy="150" r="13" fill="#fdba74" stroke="${INK}" stroke-width="5"/>` }) +
    `<text x="160" y="${f1(56 + Math.sin(t * TAU) * 6)}" text-anchor="middle" font-family="Arial Black, Arial, sans-serif" font-weight="900" font-size="46" fill="#fff" stroke="${INK}" stroke-width="6" paint-order="stroke">?</text>`)],
  ["wow", "Wow", 10, (t) => svg(bean({ eyes: "wide", mouth: "o", open: Math.abs(Math.sin(t * TAU)), color: "#67e8f9" }) + star(30, 40, 16 + Math.sin(t * TAU) * 4, t * TAU) + star(172, 52, 12 + Math.cos(t * TAU) * 3, -t * TAU) + label("WOW", 196))],
  ["thanks", "Thanks", 1, () => svg(bean({ eyes: "happy", color: "#fde68a", extra: `<path d="M72 150q28 22 56 0" stroke="${INK}" stroke-width="5" fill="#fcd34d"/>` }) + label("Thanks!", 36))],
  ["ok", "OK", 1, () => svg(bean({ eyes: "default", color: "#a7f3d0" }) + `<circle cx="160" cy="42" r="26" fill="#22c55e" stroke="${INK}" stroke-width="5"/><path d="M147 42l9 9 17-18" stroke="#fff" stroke-width="7" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` + label("OK", 196))],
  ["coffee", "Coffee", 12, (t) => {
    const steam = [80, 100, 120].map((x, i) => { const p = (t + i / 3) % 1; return `<path d="M${x} ${f1(70 - p * 40)}q8-8 0-16q-8-8 0-16" stroke="#9ca3af" stroke-width="5" fill="none" stroke-linecap="round" opacity="${f1(1 - p)}"/>`; }).join("");
    return svg(steam + `<path d="M48 84h104l-10 92a10 10 0 01-10 8H68a10 10 0 01-10-8z" fill="#fef3c7" stroke="${INK}" stroke-width="6" stroke-linejoin="round"/><path d="M150 104q34 0 26 30q-6 20-30 18" stroke="${INK}" stroke-width="6" fill="none"/><circle cx="84" cy="126" r="6" fill="${INK}"/><circle cx="116" cy="126" r="6" fill="${INK}"/><path d="M88 144q12 10 24 0" stroke="${INK}" stroke-width="5" fill="none" stroke-linecap="round"/>`);
  }],
  ["heart", "Heart", 10, (t) => { const s = 1 + Math.pow(Math.max(0, Math.sin(t * TAU)), 3) * 0.18; return svg(`<g transform="translate(100 104) scale(${f1(s)})"><path d="M0 70C-110 0-60-80 0-30 60-80 110 0 0 70z" fill="#ef4444" stroke="${INK}" stroke-width="7" stroke-linejoin="round"/><ellipse cx="-40" cy="-28" rx="16" ry="9" fill="#fff" opacity=".5" transform="rotate(-30 -40 -28)"/></g>`); }],
  ["star", "Star", 12, (t) => svg(`<g transform="translate(0 ${f1(Math.sin(t * TAU) * 5)})">${star(100, 104, 84, t * TAU / 5)}<circle cx="84" cy="100" r="6" fill="${INK}"/><circle cx="116" cy="100" r="6" fill="${INK}"/><path d="M88 118q12 10 24 0" stroke="${INK}" stroke-width="5" fill="none" stroke-linecap="round"/></g>`)],
  ["night", "Good night", 1, () => svg(`<path d="M120 20a80 80 0 1 0 60 120a64 64 0 1 1-60-120z" fill="#fde68a" stroke="${INK}" stroke-width="6" stroke-linejoin="round"/><path d="M78 104q8 6 16 0M110 116q8 6 16 0" stroke="${INK}" stroke-width="5" fill="none" stroke-linecap="round"/>` + star(160, 40, 12, 0, "#fff") + star(34, 170, 9, 0.4, "#fff") + label("Night!", 196))],
];

const svgUrl = (s) => "data:image/svg+xml;charset=utf-8," + encodeURIComponent(s);

function loadImg(src) {
  return new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => fail(new Error("image"));
    img.src = src;
  });
}

async function frameData(canvas, c, src) {
  const img = await loadImg(src);
  c.clearRect(0, 0, SIZE, SIZE);
  c.drawImage(img, 0, 0, SIZE, SIZE);
  return c.getImageData(0, 0, SIZE, SIZE).data;
}

const made = new Map(); // id -> Blob, made once per session

// Makes the image file for a pack sticker: PNG for still ones, GIF for moving ones.
export async function packSticker(id) {
  if (made.has(id)) return made.get(id);
  const s = PACK.filter((p) => p[0] === id)[0];
  if (!s) return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const c = canvas.getContext("2d");
  let blob;
  if (s[2] <= 1) {
    await frameData(canvas, c, svgUrl(s[3](0)));
    blob = await new Promise((ok) => canvas.toBlob(ok, "image/png"));
  } else {
    const frames = [];
    for (let i = 0; i < s[2]; i++) frames.push(await frameData(canvas, c, svgUrl(s[3](i / s[2]))));
    blob = encodeGif(frames, SIZE, SIZE, 90);
  }
  if (blob) made.set(id, blob);
  return blob;
}

// Adds the pack (and the text-sticker button) to the sticker grid.
// send(file) sends a sticker; afterSave() redraws the picker.
export function drawPack(grid, send, afterSave, toast) {
  const head = document.createElement("p");
  head.className = "sticker-head";
  head.textContent = "Bean pack";
  grid.appendChild(head);
  PACK.forEach(([id, name, n, draw]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "sticker-pick own pack" + (n > 1 ? " moving" : "");
    b.title = name + (n > 1 ? " (moves)" : "");
    b.setAttribute("aria-label", name + " sticker" + (n > 1 ? ", animated" : ""));
    const img = document.createElement("img");
    img.alt = "";
    img.src = svgUrl(draw(0));
    b.appendChild(img);
    b.onclick = async (ev) => {
      ev.stopPropagation();
      b.disabled = true;
      try {
        const blob = await packSticker(id);
        if (!blob) throw new Error("none");
        send(new File([blob], `${id}.${blob.type === "image/gif" ? "gif" : "png"}`, { type: blob.type }));
      } catch (e) {
        toast("This browser couldn't draw that sticker.");
      } finally { b.disabled = false; }
    };
    grid.appendChild(b);
  });
  const head2 = document.createElement("p");
  head2.className = "sticker-head";
  head2.textContent = "Your stickers";
  grid.appendChild(head2);
  const t = document.createElement("button");
  t.type = "button";
  t.className = "sticker-pick add text-add";
  t.textContent = "Aa";
  t.title = "Make a text sticker";
  t.setAttribute("aria-label", "Make a text sticker");
  t.onclick = (ev) => { ev.stopPropagation(); textSticker(send, afterSave, toast); };
  grid.appendChild(t);
}

// ---------- text stickers ----------

const STYLES = [
  ["classic", "Classic", { fill: "#ffffff", stroke: "#111827" }],
  ["sunny", "Sunny", { grad: ["#fde047", "#f97316"], stroke: "#111827" }],
  ["neon", "Neon", { fill: "#f0abfc", glow: "#d946ef", stroke: "#4a044e" }],
  ["ocean", "Ocean", { grad: ["#67e8f9", "#2563eb"], stroke: "#0b1b3f" }],
  ["bubble", "Bubble", { fill: "#111827", box: "#fef08a", stroke: "#111827" }],
  ["rainbow", "Rainbow", { rainbow: true, stroke: "#111827" }],
];
const ANIMS = [["", "Still"], ["bounce", "Bounce"], ["wiggle", "Wiggle"], ["pulse", "Pulse"], ["rainbow", "Colour cycle"], ["shake", "Shake"]];

function wrapLines(c, text, max) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  words.forEach((w) => {
    const t = line ? line + " " + w : w;
    if (c.measureText(t).width > max && line) { lines.push(line); line = w; } else line = t;
  });
  if (line) lines.push(line);
  return lines.slice(0, 4);
}

function drawText(c, text, style, anim, t) {
  const st = (STYLES.filter((s) => s[0] === style)[0] || STYLES[0])[2];
  c.clearRect(0, 0, SIZE, SIZE);
  c.save();
  let size = 54;
  const font = (s) => `900 ${s}px "Arial Black", Arial, sans-serif`;
  c.font = font(size);
  let lines = wrapLines(c, text, SIZE - 30);
  while (size > 18 && (lines.length * size * 1.05 > SIZE - 30 || lines.some((l) => c.measureText(l).width > SIZE - 24))) {
    size -= 3;
    c.font = font(size);
    lines = wrapLines(c, text, SIZE - 30);
  }
  const wave = Math.sin(t * TAU);
  c.translate(SIZE / 2, SIZE / 2);
  if (anim === "bounce") c.translate(0, -Math.abs(wave) * 16 + 6);
  if (anim === "wiggle") c.rotate(wave * 0.14);
  if (anim === "pulse") { const s = 1 + wave * 0.1; c.scale(s, s); }
  if (anim === "shake") c.translate(Math.sin(t * TAU * 3) * 5, 0);
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.lineJoin = "round";
  const h = lines.length * size * 1.05;
  if (st.box) {
    const w = Math.max.apply(null, lines.map((l) => c.measureText(l).width)) + 28;
    c.fillStyle = st.box;
    c.strokeStyle = st.stroke;
    c.lineWidth = 6;
    const x = -w / 2, y = -h / 2 - 10, r = 18, bh = h + 20;
    c.beginPath();
    c.moveTo(x + r, y); c.lineTo(x + w - r, y); c.quadraticCurveTo(x + w, y, x + w, y + r); c.lineTo(x + w, y + bh - r);
    c.quadraticCurveTo(x + w, y + bh, x + w - r, y + bh); c.lineTo(x + r, y + bh); c.quadraticCurveTo(x, y + bh, x, y + bh - r);
    c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y); c.closePath();
    c.fill(); c.stroke();
  }
  lines.forEach((l, i) => {
    const y = -h / 2 + size * 1.05 * (i + 0.5);
    let fill = st.fill || "#fff";
    if (st.grad) { const g = c.createLinearGradient(0, y - size / 2, 0, y + size / 2); g.addColorStop(0, st.grad[0]); g.addColorStop(1, st.grad[1]); fill = g; }
    if (st.rainbow || anim === "rainbow") {
      const g = c.createLinearGradient(-SIZE / 2, 0, SIZE / 2, 0);
      for (let k = 0; k <= 6; k++) g.addColorStop(k / 6, `hsl(${Math.round((k * 60 + (anim === "rainbow" ? t * 360 : 0)) % 360)} 90% 60%)`);
      fill = g;
    }
    if (!st.box) {
      c.lineWidth = Math.max(6, size * 0.22);
      c.strokeStyle = st.stroke;
      if (st.glow) { c.shadowColor = st.glow; c.shadowBlur = 14; }
      c.strokeText(l, 0, y);
      c.shadowBlur = 0;
    }
    c.fillStyle = fill;
    c.fillText(l, 0, y);
  });
  c.restore();
}

export async function makeTextSticker(text, style, anim) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const c = canvas.getContext("2d");
  if (!anim) {
    drawText(c, text, style, "", 0);
    return new Promise((ok) => canvas.toBlob(ok, "image/png"));
  }
  const frames = [];
  const n = 12;
  for (let i = 0; i < n; i++) { drawText(c, text, style, anim, i / n); frames.push(c.getImageData(0, 0, SIZE, SIZE).data); }
  return encodeGif(frames, SIZE, SIZE, 80);
}

export async function saveSticker(blob) {
  const sid = uuid();
  await files.put("sticker:" + sid, blob);
  store.set("myStickers", store.get("myStickers", []).concat(sid).slice(-60));
  return sid;
}

let textDlg = null;
function textSticker(send, afterSave, toast) {
  if (textDlg) try { textDlg.remove(); } catch (e) {}
  const d = document.createElement("dialog");
  textDlg = d;
  d.className = "polish-dialog textsticker-dialog";
  d.innerHTML = `<h2>✍️ Text sticker</h2>
    <label>Text <input id="ts-text" maxlength="40" autocomplete="off" placeholder="On my way!"></label>
    <canvas id="ts-preview" width="${SIZE}" height="${SIZE}" class="ts-preview" role="img" aria-label="Sticker preview"></canvas>
    <div class="ts-picks" id="ts-styles" role="radiogroup" aria-label="Style"></div>
    <label>Animation <select id="ts-anim"></select></label>
    <p class="fine">Made on this device. It's sent like a photo, encrypted.</p>
    <div class="row"><button type="button" class="ghost" id="ts-cancel">Cancel</button><button type="button" class="ghost" id="ts-save">Save</button><button type="button" class="primary" id="ts-send">Send</button></div>`;
  document.body.appendChild(d);
  const q = (id) => d.querySelector("#" + id);
  let style = store.get("textStickerStyle", "classic");
  ANIMS.forEach(([k, l]) => q("ts-anim").appendChild(new Option(l, k)));
  const c = q("ts-preview").getContext("2d");
  let raf = 0, t0 = 0;
  const reduce = (() => { try { return matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { return false; } })();
  const text = () => q("ts-text").value.trim() || "On my way!";
  const paint = (now) => {
    const anim = q("ts-anim").value;
    if (!t0) t0 = now || 0;
    const t = anim && !reduce ? (((now || 0) - t0) / 960) % 1 : 0;
    drawText(c, text(), style, anim, t);
    cancelAnimationFrame(raf);
    if (anim && !reduce && d.open) raf = requestAnimationFrame(paint);
  };
  STYLES.forEach(([k, l]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = l;
    b.setAttribute("role", "radio");
    b.dataset.k = k;
    b.onclick = () => { style = k; mark(); paint(); };
    q("ts-styles").appendChild(b);
  });
  const mark = () => Array.prototype.forEach.call(q("ts-styles").children, (b) => { b.classList.toggle("on", b.dataset.k === style); b.setAttribute("aria-checked", b.dataset.k === style ? "true" : "false"); });
  mark();
  q("ts-text").oninput = () => paint();
  q("ts-anim").onchange = () => paint();
  const close = () => { cancelAnimationFrame(raf); try { closeDialog(d); } catch (e) {} d.remove(); textDlg = null; };
  d.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
  d.addEventListener("click", (e) => e.stopPropagation());
  const build = async () => {
    store.set("textStickerStyle", style);
    const blob = await makeTextSticker(text(), style, q("ts-anim").value);
    if (!blob) throw new Error("none");
    return blob;
  };
  q("ts-cancel").onclick = close;
  q("ts-save").onclick = async () => {
    try { await saveSticker(await build()); close(); afterSave(); toast("Saved to your stickers."); } catch (e) { toast("Couldn't make that sticker here."); }
  };
  q("ts-send").onclick = async () => {
    try {
      const blob = await build();
      close();
      send(new File([blob], blob.type === "image/gif" ? "sticker.gif" : "sticker.png", { type: blob.type }));
    } catch (e) { toast("Couldn't make that sticker here."); }
  };
  openDialog(d);
  paint();
  setTimeout(() => { try { q("ts-text").focus(); } catch (e) {} }, 30);
}
