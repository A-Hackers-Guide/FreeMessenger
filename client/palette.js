// A searchable list in a dialog, used for the command palette (Ctrl/⌘+K) and
// the "Send to…" chat picker when another Free app shares something here.
//
//   openPicker({ title, placeholder, intro, items: (query) => [item], onClose })
//   item = { label, hint?, icon?, keywords?, key?, avatar?(el), run(query) }
//   (always: kept while searching, listed last; first: listed first while
//   searching, e.g. the exact name typed)
//
// Up/Down pick, Enter runs, Esc closes. Matches every word of the query
// (accents ignored), earlier and whole-word matches first. Plain DOM, works
// in old browsers (the <dialog> falls back to a fixed box).

import { clear, openDialog, closeDialog } from "./compat.js";

const norm = (s) => {
  s = String(s || "").toLowerCase();
  try { s = s.normalize("NFD").replace(/[̀-ͯ]/g, ""); } catch (e) {}
  return s;
};

export function score(item, q) {
  const hay = norm([item.label, item.hint].concat(item.keywords || []).join(" "));
  const words = norm(q).split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  let s = 0;
  for (let i = 0; i < words.length; i++) {
    const at = hay.indexOf(words[i]);
    if (at < 0) return 0;
    s += 10 - Math.min(9, at / 4) + (at === 0 || hay[at - 1] === " " || hay[at - 1] === "@" ? 5 : 0);
  }
  return s;
}

let current = null;
export const pickerOpen = () => !!current;

export function openPicker(opts) {
  if (current) current.close();
  const d = document.createElement("dialog");
  d.className = "picker-dialog";
  d.setAttribute("aria-label", opts.title || "Search");
  const head = document.createElement("h2");
  head.textContent = opts.title || "Search";
  d.appendChild(head);
  if (opts.intro) {
    const p = document.createElement("p");
    p.className = "picker-intro";
    p.textContent = opts.intro;
    d.appendChild(p);
  }
  const input = document.createElement("input");
  input.type = "search";
  input.className = "picker-input";
  input.placeholder = opts.placeholder || "Search…";
  input.setAttribute("aria-label", opts.placeholder || "Search");
  input.setAttribute("autocomplete", "off");
  input.setAttribute("spellcheck", "false");
  const list = document.createElement("div");
  list.className = "picker-list";
  list.setAttribute("role", "listbox");
  const foot = document.createElement("div");
  foot.className = "row";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "ghost";
  cancel.textContent = opts.cancelLabel || "Cancel";
  foot.appendChild(cancel);
  d.appendChild(input);
  d.appendChild(list);
  d.appendChild(foot);
  document.body.appendChild(d);

  let items = [], sel = 0, closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    current = null;
    try { closeDialog(d); } catch (e) {}
    if (d.parentNode) d.parentNode.removeChild(d);
    if (opts.onClose) opts.onClose();
  };
  const run = (it) => {
    const q = input.value;
    opts.onClose = null; // picked: not a cancel
    close();
    setTimeout(() => it.run(q), 0);
  };
  const mark = () => {
    const kids = list.children;
    for (let i = 0; i < kids.length; i++) {
      kids[i].classList.toggle("on", i === sel);
      kids[i].setAttribute("aria-selected", String(i === sel));
      if (i === sel && kids[i].scrollIntoView) { try { kids[i].scrollIntoView({ block: "nearest" }); } catch (e) {} }
    }
  };
  const render = () => {
    const q = input.value.trim();
    const all = opts.items(q) || [];
    items = q ? all.map((it, i) => [it, score(it, q), i]).filter((x) => x[1] > 0 || x[0].always)
      .sort((a, b) => (b[0].first ? 1 : 0) - (a[0].first ? 1 : 0) || (a[0].always ? 1 : 0) - (b[0].always ? 1 : 0) || b[1] - a[1] || a[2] - b[2]).map((x) => x[0]) : all;
    items = items.slice(0, 60);
    sel = Math.min(sel, Math.max(0, items.length - 1));
    clear(list);
    if (!items.length) {
      const e = document.createElement("p");
      e.className = "hint";
      e.textContent = q ? "Nothing matches “" + q + "”." : opts.emptyText || "Nothing here yet.";
      list.appendChild(e);
      return;
    }
    items.forEach((it, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "picker-item" + (i === sel ? " on" : "");
      b.setAttribute("role", "option");
      b.setAttribute("aria-selected", String(i === sel));
      const ic = document.createElement("span");
      ic.className = "picker-icon";
      if (it.avatar) { ic.className += " avatar"; it.avatar(ic); } else ic.textContent = it.icon || "›";
      const meta = document.createElement("span");
      meta.className = "picker-meta";
      const t = document.createElement("strong");
      t.textContent = it.label;
      meta.appendChild(t);
      if (it.hint) { const s = document.createElement("small"); s.textContent = it.hint; meta.appendChild(s); }
      b.appendChild(ic);
      b.appendChild(meta);
      if (it.key) { const k = document.createElement("kbd"); k.textContent = it.key; b.appendChild(k); }
      b.onclick = (e) => { e.stopPropagation(); run(it); };
      b.onmousemove = () => { if (sel !== i) { sel = i; mark(); } };
      list.appendChild(b);
    });
  };
  input.oninput = () => { sel = 0; render(); };
  input.onkeydown = (e) => {
    if (e.key === "ArrowDown" || e.key === "Down") { e.preventDefault(); e.stopPropagation(); sel = Math.min(items.length - 1, sel + 1); mark(); }
    else if (e.key === "ArrowUp" || e.key === "Up") { e.preventDefault(); e.stopPropagation(); sel = Math.max(0, sel - 1); mark(); }
    else if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); e.stopPropagation(); if (items[sel]) run(items[sel]); }
  };
  cancel.onclick = (e) => { e.stopPropagation(); close(); };
  // Esc / the browser's dialog cancel, and clicks on the backdrop.
  d.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
  d.addEventListener("close", close);
  d.addEventListener("keydown", (e) => { if (e.key === "Escape" || e.key === "Esc") { e.preventDefault(); e.stopPropagation(); close(); } });
  d.addEventListener("click", (e) => {
    e.stopPropagation();
    if (e.target !== d) return;
    const r = d.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
  });
  render();
  openDialog(d);
  setTimeout(() => { try { input.focus(); } catch (e) {} }, 30);
  current = { close, refresh: render };
  return current;
}
