// Device adaptation, install steps and remote/controller navigation.
//
// A port of FreeCore's shared device layer (FreeCore/core/device.js,
// install.js, spatial.js) for FreeMessenger's old-browser bundle, so the
// whole Free suite behaves the same on every device. On import this tags
// <html> with what we're running on and keeps the tags current:
//
//   data-platform  ios | ipados | android | windows | mac | linux | chromeos | tizen | webos | firetv | androidtv | xbox | playstation | nintendo | quest | visionos | kaios | other
//   data-form      phone | tablet | desktop | tv | vr | watch   (suite-wide override: localStorage "freecore.device")
//   data-input     touch | mouse | pen | keys | gamepad          (what the user actually used last)
//   data-display   browser | standalone | fullscreen | minimal-ui | window-controls-overlay
//   data-browser   safari | chrome | edge | firefox | samsung | opera | oculus | other
//   data-orient    portrait | landscape
//   data-lowend    slow device / data saver: blur and animations off
//   data-reducemotion  the user (or a slow device) wants less motion
//
// FreeMessenger already uses data-size for its own text-size setting, so the
// FreeCore size class is not written here. Everything is feature-checked: an
// old browser just gets fewer tags, never an error.

const ua = navigator.userAgent || "";
const has = (re) => re.test(ua);
function mq(q) {
  try { return !!(window.matchMedia && window.matchMedia(q).matches); } catch (e) { return false; }
}

function detectPlatform() {
  if (has(/OculusBrowser|Quest|Pico/i)) return "quest";
  if (has(/Xbox/i)) return "xbox";
  if (has(/PlayStation|PS5|PS4/i)) return "playstation";
  if (has(/Nintendo/i)) return "nintendo";
  if (has(/Tizen/i)) return "tizen";
  if (has(/Web0S|webOS|NetCast/i)) return "webos";
  if (has(/AFT[A-Z]|Fire TV|AmazonWebAppPlatform/i)) return "firetv";
  if (has(/Android/i) && has(/\bTV\b|GoogleTV|BRAVIA|AndroidTV|SMART-TV|Large Screen/i)) return "androidtv";
  if (has(/KAIOS/i)) return "kaios";
  if (has(/iPhone|iPod/)) return "ios";
  if (has(/iPad/) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return "ipados";
  if (has(/Android/i)) return "android";
  if (has(/CrOS/)) return "chromeos";
  const p = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "";
  if (/Win/i.test(p) || has(/Windows/)) return "windows";
  if (/Mac/i.test(p) || has(/Macintosh/)) return "mac";
  if (/Linux|X11/i.test(p) || has(/Linux|X11/)) return "linux";
  return "other";
}

function detectBrowser() {
  if (has(/OculusBrowser/)) return "oculus";
  if (has(/SamsungBrowser/)) return "samsung";
  if (has(/Edg(e|A|iOS)?\//)) return "edge";
  if (has(/OPR\/|Opera/)) return "opera";
  if (has(/Firefox|FxiOS/)) return "firefox";
  if (has(/CriOS|Chrome|Chromium/)) return "chrome";
  if (has(/Safari/)) return "safari";
  return "other";
}

const TV = ["tizen", "webos", "firetv", "androidtv", "xbox", "playstation"];

function detectForm(platform) {
  if (TV.indexOf(platform) !== -1) return "tv";
  if (platform === "quest" || platform === "visionos") return "vr";
  if (platform === "nintendo") return "tablet";
  const sw = Math.min(screen.width || innerWidth, screen.height || innerHeight);
  const coarse = mq("(pointer: coarse)") && !mq("(any-pointer: fine)");
  if (sw && sw < 300) return "watch";
  if (platform === "ios" || platform === "kaios") return "phone";
  if (platform === "ipados") return "tablet";
  if (platform === "android") return sw < 600 ? "phone" : "tablet";
  if (coarse) return sw < 600 ? "phone" : "tablet";
  return "desktop";
}

function displayMode() {
  const modes = ["window-controls-overlay", "fullscreen", "standalone", "minimal-ui"];
  for (let i = 0; i < modes.length; i++) if (mq("(display-mode: " + modes[i] + ")")) return modes[i];
  if (navigator.standalone) return "standalone"; // iOS home-screen apps
  return "browser";
}

function slowDevice() {
  const c = navigator.connection || {};
  const mem = navigator.deviceMemory || 8;
  const cpu = navigator.hardwareConcurrency || 8;
  return !!(c.saveData || /(^|-)2g$/.test(c.effectiveType || "") || mem <= 2 || cpu <= 2);
}

const platform = detectPlatform();
const browser = detectBrowser();

export const device = {
  platform: platform,
  browser: browser,
  detectedForm: detectForm(platform),
  form: "desktop",
  input: mq("(pointer: coarse)") ? "touch" : "mouse",
  display: displayMode(),
  orient: "landscape",
  lowEnd: slowDevice(),
  get standalone() { return this.display !== "browser"; },
  get mobile() { return this.form === "phone" || this.form === "tablet" || this.form === "watch"; },
  label() {
    const P = { ios: "iPhone", ipados: "iPad", android: "Android", windows: "Windows", mac: "Mac", linux: "Linux", chromeos: "Chromebook",
      tizen: "Samsung TV", webos: "LG TV", firetv: "Fire TV", androidtv: "Android / Google TV", xbox: "Xbox", playstation: "PlayStation",
      nintendo: "Nintendo", quest: "Meta Quest", visionos: "Vision Pro", kaios: "KaiOS phone", other: "This device" }[this.platform];
    const F = { phone: "phone", tablet: "tablet", desktop: "computer", tv: "TV", vr: "headset", watch: "watch" }[this.form];
    const B = { safari: "Safari", chrome: "Chrome", edge: "Edge", firefox: "Firefox", samsung: "Samsung Internet", opera: "Opera", oculus: "Meta Quest Browser", other: "browser" }[this.browser];
    const head = /iPhone|iPad|Chromebook|TV|Xbox|PlayStation|Quest|Vision|KaiOS/.test(P) ? P : P + " " + F;
    return head + " · " + B + (this.standalone ? " · installed app" : "");
  },
};

// The suite-wide device override, edited in any FreeCore app (Settings → This device).
const PREF = "freecore.device";
export function devicePrefs() {
  const base = { form: "auto", textScale: 1, motion: "auto", data: "auto", haptics: true };
  try {
    const saved = JSON.parse(localStorage.getItem(PREF) || "{}") || {};
    for (const k in saved) if (Object.prototype.hasOwnProperty.call(saved, k)) base[k] = saved[k];
  } catch (e) {}
  return base;
}

const root = document.documentElement;
const FORMS = ["phone", "tablet", "desktop", "tv", "vr", "watch"];
function flag(name, on) { if (on) root.setAttribute("data-" + name, ""); else root.removeAttribute("data-" + name); }
let lastSig = "";

export function update() {
  const prefs = devicePrefs();
  device.form = FORMS.indexOf(prefs.form) !== -1 ? prefs.form : device.detectedForm;
  device.orient = innerWidth >= innerHeight ? "landscape" : "portrait";
  device.display = displayMode();
  device.lowEnd = prefs.data === "saver" ? true : prefs.data === "full" ? false : slowDevice();
  root.setAttribute("data-platform", device.platform);
  root.setAttribute("data-browser", device.browser);
  root.setAttribute("data-form", device.form);
  root.setAttribute("data-input", device.input);
  root.setAttribute("data-display", device.display);
  root.setAttribute("data-orient", device.orient);
  flag("lowend", device.lowEnd);
  flag("reducemotion", prefs.motion === "reduce" || (prefs.motion === "auto" && (mq("(prefers-reduced-motion: reduce)") || device.lowEnd)));
  // Text scale: the user's suite setting × the form's default (TVs are read from across the room).
  const base = device.form === "tv" ? 1.35 : device.form === "vr" ? 1.2 : device.form === "watch" ? 0.9 : 1;
  const scale = Math.round(base * (Number(prefs.textScale) || 1) * 100) / 100;
  try { root.style.setProperty("--text-scale", String(Math.min(2.5, Math.max(0.6, scale)))); } catch (e) {}
  titleStrip();
  const sig = [device.form, device.input, device.display, device.orient, device.lowEnd].join("|");
  if (sig !== lastSig) {
    lastSig = sig;
    try { window.dispatchEvent(new CustomEvent("fm:device", { detail: device })); } catch (e) {}
  }
}

// Installed on a desktop with the title bar hidden (window-controls-overlay):
// a thin draggable strip with the app name where the title bar used to be.
function titleStrip() {
  let bar = document.getElementById("fm-titlebar");
  if (device.display !== "window-controls-overlay") { if (bar) bar.hidden = true; return; }
  if (!document.body) return;
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "fm-titlebar";
    bar.setAttribute("aria-hidden", "true");
    bar.innerHTML = '<span class="fm-titlebar-logo"></span><span>FreeMessenger</span>';
    document.body.appendChild(bar);
  }
  bar.hidden = false;
}

function setInput(kind) { if (device.input !== kind) { device.input = kind; update(); } }
export const markGamepadInput = () => setInput("gamepad");

window.addEventListener("pointerdown", (e) => setInput(e.pointerType === "pen" ? "pen" : e.pointerType === "touch" ? "touch" : "mouse"), true);
// Browsers without pointer events still tell touch from mouse.
if (!window.PointerEvent) {
  window.addEventListener("touchstart", () => setInput("touch"), true);
  window.addEventListener("mousedown", () => setInput("mouse"), true);
}
window.addEventListener("keydown", (e) => { if (/^(Arrow|Tab|Enter)/.test(e.key || "") && !e.ctrlKey && !e.metaKey) setInput("keys"); }, true);
window.addEventListener("gamepadconnected", () => setInput("gamepad"));
window.addEventListener("storage", (e) => { if (e.key === PREF) update(); });
window.addEventListener("resize", () => (window.requestAnimationFrame ? requestAnimationFrame(update) : update()));
window.addEventListener("orientationchange", update);
["(display-mode: standalone)", "(display-mode: window-controls-overlay)", "(display-mode: fullscreen)", "(prefers-reduced-motion: reduce)", "(pointer: coarse)"].forEach((q) => {
  try {
    const m = window.matchMedia(q);
    if (m.addEventListener) m.addEventListener("change", update); else if (m.addListener) m.addListener(update);
  } catch (e) {}
});
try { if (navigator.connection && navigator.connection.addEventListener) navigator.connection.addEventListener("change", update); } catch (e) {}
update();
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", update);

/* ------------------------------------------------------------- install */

// Exact steps for installing on this device / browser (the same text as
// FreeCore's install guide). Returns { where, can, steps: [text], note? }.
export function installSteps(name, p, b) {
  p = p || device.platform;
  b = b || device.browser;
  const share = "the Share button (square with an arrow)";
  if (p === "ios" || p === "ipados") {
    const where = p === "ios" ? "iPhone" : "iPad";
    if (b === "safari" || b === "other")
      return { where, can: true, steps: ["Tap " + share + " " + (p === "ios" ? "at the bottom" : "at the top") + " of Safari.", "Scroll down and tap \"Add to Home Screen\".", "Keep \"Open as Web App\" on, then tap Add. " + name + " appears on your Home Screen, opens full screen and can send you notifications."] };
    return { where, can: true, steps: ["Tap " + share + " in " + (b === "chrome" ? "Chrome (top right)" : b === "edge" ? "Edge (bottom bar)" : b === "firefox" ? "Firefox (menu ☰ → Share)" : "your browser") + ".", "Choose \"Add to Home Screen\".", "Tap Add."], note: "Needs iOS 16.4 or newer in browsers other than Safari. If you don't see it, open this page in Safari." };
  }
  if (p === "android") {
    if (b === "samsung") return { where: "Android", can: true, steps: ["Tap the menu ☰ at the bottom right.", "Tap \"Add page to\" → \"Home screen\" (or the install icon in the address bar).", "Tap Add / Install."] };
    if (b === "firefox") return { where: "Android", can: true, steps: ["Tap the menu ⋮.", "Tap \"Add app to Home screen\" (or \"Install\").", "Tap Add."] };
    if (b === "opera") return { where: "Android", can: true, steps: ["Tap the menu ⋮.", "Tap \"Add to\" → \"Home screen\"."] };
    return { where: "Android", can: true, steps: ["Tap the menu ⋮ at the top right of Chrome.", "Tap \"Install app\" (or \"Add to Home screen\").", "Tap Install. " + name + " gets its own icon, opens without the browser bar, and shows in your app drawer."] };
  }
  if (p === "quest") return { where: "Meta Quest", can: true, steps: ["Point at the address bar and select the install icon (or open the ⋯ menu and choose \"Install app\").", name + " appears in your Library; pin it to your universal menu or a home environment."] };
  if (p === "mac") {
    if (b === "safari") return { where: "Mac", can: true, steps: ["In Safari's menu bar choose File → \"Add to Dock…\" (or Share → Add to Dock).", "Click Add. " + name + " opens in its own window from the Dock, Launchpad and Spotlight."], note: "Needs macOS Sonoma (14) or newer." };
    if (b === "firefox") return { where: "Mac", can: false, steps: ["Firefox on Mac can't install web apps yet.", "Open this page in Safari, Chrome or Edge and install it from there, or bookmark it."] };
    return { where: "Mac", can: true, steps: ["Click the install icon at the right end of the address bar (or menu ⋮ → \"Cast, save and share\" → \"Install page as app…\").", name + " gets its own window, Dock icon and shows in Launchpad."] };
  }
  if (p === "windows" || p === "linux" || p === "chromeos") {
    const os = p === "windows" ? "Windows PC" : p === "linux" ? "Linux PC" : "Chromebook";
    const land = p === "windows" ? "the Start menu and can be pinned to the taskbar" : p === "chromeos" ? "your launcher and shelf" : "your app menu";
    if (b === "firefox") return { where: os, can: p === "windows", steps: p === "windows" ? ["Firefox 143+ on Windows: right-click the tab or use the address bar's \"Add to taskbar\" icon.", "Older Firefox can't install web apps; use Edge or Chrome instead."] : ["Firefox can't install web apps here.", "Open this page in Chrome, Edge or Chromium and install it from there."] };
    if (b === "edge") return { where: os, can: true, steps: ["Click the app icon in the address bar (or menu … → Apps → \"Install this site as an app\").", "Click Install. " + name + " gets its own window and appears in " + land + "."] };
    return { where: os, can: true, steps: ["Click the install icon at the right end of the address bar (or menu ⋮ → \"Cast, save and share\" → \"Install page as app…\").", "Click Install. " + name + " opens in its own window and appears in " + land + "."] };
  }
  if (TV.indexOf(p) !== -1 || device.form === "tv") return { where: "TV", can: false, steps: ["TVs can't install web apps, but FreeMessenger works full screen with your remote: arrows to move, OK to choose, Back to go back.", "Bookmark this page in your TV's browser, or install it on your phone."] };
  return { where: "this device", can: false, steps: ["Open your browser's menu and look for \"Install app\", \"Add to Home screen\" or \"Add to Dock\"."] };
}

export const INSTALL_PERKS = ["Opens in its own window, like any other app", "Notifications and an unread count on the icon", "Home Screen / Dock / Start menu icon with shortcuts (new chat, saved messages, calls)", "Share from other apps straight into a chat", "Still free: no store, no account, no ads"];

/* ------------------------------------------------- spatial navigation */
//
// Arrow keys / D-pad / left stick move focus to the nearest control in that
// direction, Enter / A activates, Back / B closes the top dialog or menu, or
// leaves the chat. On automatically for TVs, headsets and once a gamepad is
// used. Text fields keep their arrows: left/right always move the caret, and
// up/down only leave a field when the caret is already on its first / last
// line. Add data-nav="off" to anything that wants raw arrow keys.

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), video[controls], summary';
// Layers that trap focus while open, top-most last in document order.
const LAYERS = "dialog[open], .menu:not([hidden]), #emoji-panel:not([hidden]), #lock:not([hidden]), #call:not([hidden]), #gcall:not([hidden]), #viewer:not([hidden]), " +
  "#story-viewer:not([hidden]), #doodle:not([hidden]), #vnote:not([hidden]), #browser:not([hidden]), #admin:not([hidden]), #svc-viewer:not([hidden]), #vr-stage:not([hidden])";
let forced = false;
let onBack = null;
export const spatialActive = () => forced || device.form === "tv" || device.form === "vr" || device.input === "gamepad";
export function enableSpatialNav(on) { forced = on !== false; }

function visible(el) {
  if (el.closest && el.closest('[hidden], [inert], [data-nav="off"]')) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  const s = getComputedStyle(el);
  return s.visibility !== "hidden" && s.display !== "none" && s.opacity !== "0";
}
// The top-most open dialog, menu or full-screen panel, or null.
export function openLayer() {
  const all = Array.prototype.slice.call(document.querySelectorAll(LAYERS)).filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
  return all.length ? all[all.length - 1] : null;
}
function candidates() {
  const scope = openLayer() || document.body;
  return Array.prototype.slice.call(scope.querySelectorAll(FOCUSABLE)).filter(visible);
}
const center = (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });

export function spatialMove(dir) {
  const list = candidates();
  if (!list.length) return false;
  const cur = document.activeElement && list.indexOf(document.activeElement) !== -1 ? document.activeElement : null;
  if (!cur) { focusEl(list[0]); return true; }
  const a = cur.getBoundingClientRect(), ca = center(a);
  let best = null, bestScore = Infinity;
  for (let i = 0; i < list.length; i++) {
    const el = list[i];
    if (el === cur) continue;
    const b = el.getBoundingClientRect(), cb = center(b);
    const dx = cb.x - ca.x, dy = cb.y - ca.y;
    let main, cross, overlap;
    if (dir === "left" || dir === "right") {
      main = dir === "right" ? b.left - a.right : a.left - b.right;
      if ((dir === "right" ? dx : -dx) <= 4) continue;
      overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      cross = Math.abs(dy);
    } else {
      main = dir === "down" ? b.top - a.bottom : a.top - b.bottom;
      if ((dir === "down" ? dy : -dy) <= 4) continue;
      overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      cross = Math.abs(dx);
    }
    // Same row/column first, then the closest.
    const score = Math.max(main, 0) + cross * (overlap > 0 ? 0.3 : 2.2);
    if (score < bestScore) { bestScore = score; best = el; }
  }
  if (best) { focusEl(best); return true; }
  // Nothing that way: scroll so more appears (the message list, the chat list).
  const sc = scrollParent(cur);
  const amt = 0.6 * (dir === "up" || dir === "down" ? sc.clientHeight : sc.clientWidth);
  const dy = dir === "down" ? amt : dir === "up" ? -amt : 0, dx = dir === "right" ? amt : dir === "left" ? -amt : 0;
  if (sc.scrollBy) sc.scrollBy(dx, dy); else { sc.scrollTop += dy; sc.scrollLeft += dx; }
  return false;
}
function scrollParent(el) {
  for (let n = el.parentElement; n; n = n.parentElement) {
    const s = getComputedStyle(n);
    if (/(auto|scroll)/.test(s.overflowY + s.overflowX) && (n.scrollHeight > n.clientHeight || n.scrollWidth > n.clientWidth)) return n;
  }
  return document.scrollingElement || document.documentElement;
}
function focusEl(el) {
  try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
  try { el.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch (e) {}
}

function escape(layer) {
  const a = document.activeElement;
  const t = layer && !(a && layer.contains(a)) ? layer : a || document.body;
  try { t.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); } catch (e) {}
}
export function spatialBack() {
  let ev = null;
  try { ev = new CustomEvent("fm:back", { cancelable: true }); } catch (e) {}
  if (ev && !window.dispatchEvent(ev)) return;
  const layer = openLayer();
  if (layer) { escape(layer); return; }
  if (document.fullscreenElement && document.exitFullscreen) { document.exitFullscreen(); return; }
  if (onBack) onBack();
}

function isTyping(t) {
  return !!t && (t.isContentEditable || t.tagName === "TEXTAREA" || (t.tagName === "INPUT" && !/^(checkbox|radio|button|submit|range|color|file)$/.test(t.type)));
}
// In a text field, up/down only leave it from the first / last line.
function caretAtEdge(t, dir) {
  try {
    if (t.selectionStart == null) return true;
    if (t.selectionStart !== t.selectionEnd) return false;
    const v = t.value || "";
    return dir === "up" ? v.lastIndexOf("\n", t.selectionStart - 1) === -1 : v.indexOf("\n", t.selectionStart) === -1;
  } catch (e) { return true; }
}

const DIRS = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Up: "up", Down: "down", Left: "left", Right: "right" };

export function initSpatial(opts) {
  onBack = (opts && opts.back) || null;
  window.addEventListener("keydown", (e) => {
    const t = e.target;
    // Enter activates focusable non-buttons (chat rows, role="button" spans), for everyone.
    if (e.key === "Enter" && t && t !== document.body && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(t) &&
        t.getAttribute && t.getAttribute("tabindex") !== null && !/^(BUTTON|A|INPUT|SELECT|TEXTAREA|SUMMARY|VIDEO)$/.test(t.tagName)) {
      e.preventDefault();
      t.click();
      return;
    }
    if (!spatialActive() || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const typing = isTyping(t);
    const dir = DIRS[e.key];
    if (dir) {
      if (t && t.closest && t.closest('[data-nav="off"]')) return;
      if (document.fullscreenElement) return;
      if (typing && (dir === "left" || dir === "right")) return;      // caret moves inside text
      if (typing && !caretAtEdge(t, dir)) return;                       // multi-line text keeps up/down
      if (t && t.type === "range" && (dir === "left" || dir === "right")) return;
      if (t && (t.tagName === "SELECT" || t.tagName === "VIDEO")) return;
      // Autocomplete lists (mentions, quick replies) own the arrows while shown.
      const ml = document.getElementById("mention-list");
      if (typing && ml && !ml.hidden) return;
      e.preventDefault();
      e.stopPropagation();
      spatialMove(dir);
    } else if (e.key === "GoBack" || e.key === "BrowserBack" || (e.key === "Backspace" && !typing) || e.keyCode === 10009 /* Tizen */ || e.keyCode === 461 /* webOS */) {
      e.preventDefault();
      spatialBack();
    }
  }, true);
  window.addEventListener("gamepadconnected", startPolling);
  window.addEventListener("focus", () => { if (padsConnected()) startPolling(); });
  if (padsConnected()) startPolling();
}

/* ------------------------------------------------------------- gamepads */

// Standard mapping: 0 A, 1 B, 2 X, 3 Y, 4 LB, 5 RB, 6 LT, 7 RT, 8 View, 9 Menu, 12-15 D-pad.
// The app maps the spare buttons with gamepadMap[i] = fn.
export const gamepadMap = {};
let raf = 0;
const prev = {};
let repeatAt = 0, heldDir = null;
const raf$ = (fn) => (window.requestAnimationFrame ? requestAnimationFrame(fn) : setTimeout(() => fn(Date.now()), 16));

function pads() {
  try { return navigator.getGamepads ? Array.prototype.slice.call(navigator.getGamepads()).filter(Boolean) : []; } catch (e) { return []; }
}
const padsConnected = () => pads().length > 0;
function activate() {
  const el = document.activeElement;
  if (el && el !== document.body) el.click(); else spatialMove("down");
}
function poll(t) {
  raf = 0;
  const list = pads();
  if (!list.length) return;
  for (let n = 0; n < list.length; n++) {
    const p = list[n];
    const was = prev[p.index] || [];
    const now = Array.prototype.map.call(p.buttons, (b) => b.pressed || b.value > 0.5);
    const pressed = (i) => now[i] && !was[i];
    if (now.some(Boolean)) markGamepadInput();
    if (pressed(0)) activate();
    if (pressed(1)) spatialBack();
    [2, 3, 4, 5, 6, 7, 8, 9].forEach((i) => { if (pressed(i) && gamepadMap[i]) gamepadMap[i](); });
    const ax = p.axes[0] || 0, ay = p.axes[1] || 0;
    const dir = now[12] || ay < -0.6 ? "up" : now[13] || ay > 0.6 ? "down" : now[14] || ax < -0.6 ? "left" : now[15] || ax > 0.6 ? "right" : null;
    if (dir && (dir !== heldDir || t > repeatAt)) {
      markGamepadInput();
      const el = document.activeElement;
      if (el && (el.type === "range" || el.tagName === "VIDEO") && (dir === "left" || dir === "right")) {
        try { el.dispatchEvent(new KeyboardEvent("keydown", { key: dir === "left" ? "ArrowLeft" : "ArrowRight", bubbles: true, cancelable: true })); } catch (e) {}
      } else spatialMove(dir);
      repeatAt = t + (dir === heldDir ? 120 : 380);
    }
    heldDir = dir;
    // Right stick scrolls whatever has focus (the message list, mostly).
    const ry = p.axes[3] || 0;
    if (Math.abs(ry) > 0.25) { const sc = scrollParent(document.activeElement || document.body); sc.scrollTop += ry * 22; }
    prev[p.index] = now;
  }
  raf = raf$(poll);
}
function startPolling() { if (!raf) raf = raf$(poll); }
