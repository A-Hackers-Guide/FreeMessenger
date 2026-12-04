// Chat folders: your own tabs next to All / Unread / Groups / People
// ("Family", "Work"...). Kept only in this browser, like the chat list
// itself; nothing is sent to the relay.

import { store } from "./store.js";
import { clear, openDialog, closeDialog } from "./compat.js";
import { FOLDER_MAX, cleanFolders, toggleChat, forgetChat, renameChat, saveFolder, removeFolder } from "./logic.js";

// The bookkeeping itself is in logic.js (tests/folders.test.mjs).
const MAX = FOLDER_MAX;
export const list = () => cleanFolders(store.get("folders", []));
const save = (all) => store.set("folders", cleanFolders(all));
export const get = (id) => list().filter((f) => f.id === id)[0] || null;
export const has = (id, chat) => { const f = get(id); return !!f && (f.chats || []).indexOf(chat) !== -1; };

export function toggle(id, chat) {
  const r = toggleChat(list(), id, chat);
  if (!r.found) return false;
  save(r.folders);
  return r.added;
}

// Forget a chat everywhere (deleted chats).
export function forget(chat) {
  const r = forgetChat(list(), chat);
  if (r.changed) save(r.folders);
}

// A chat's id changed (the other person renamed their account).
export function rename(from, to) {
  const r = renameChat(list(), from, to);
  if (r.changed) save(r.folders);
}

// The new/edit dialog: a name plus ticks next to every chat.
//   folder: an existing folder, null, or { chats: [...] } to start a new one with those ticked
//   chats: [{ id, title }]   done(folder | null)  (null = deleted or cancelled)
export function edit(folder, chats, done) {
  const isNew = !folder || !folder.id;
  if (isNew && list().length >= MAX) { if (done) done(null, "You can have up to " + MAX + " folders."); return; }
  const d = document.createElement("dialog");
  d.className = "folder-dialog";
  d.innerHTML = '<form class="stack-form"><h2></h2><label>Name<input class="folder-name" maxlength="30" autocomplete="off" placeholder="Family, Work, Gaming…"></label>' +
    '<p class="hint tight">Chats in this folder:</p><div class="forward-list folder-list"></div><p class="error" role="alert"></p>' +
    '<div class="row"><button type="button" class="ghost folder-delete">Delete</button><button type="button" class="ghost folder-cancel">Cancel</button><button type="submit" class="primary">Save</button></div></form>';
  d.querySelector("h2").textContent = isNew ? "New folder" : "Edit folder";
  const name = d.querySelector(".folder-name");
  name.value = folder ? folder.name : "";
  const box = d.querySelector(".folder-list");
  clear(box);
  const inFolder = (folder && folder.chats) || [];
  chats.forEach((c) => {
    const label = document.createElement("label");
    label.className = "forward-row";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = c.id;
    cb.checked = inFolder.indexOf(c.id) !== -1;
    const t = document.createElement("span");
    t.textContent = c.title;
    label.appendChild(cb);
    label.appendChild(t);
    box.appendChild(label);
  });
  const del = d.querySelector(".folder-delete");
  del.hidden = isNew;
  document.body.appendChild(d);
  let finished = false;
  const finish = (result) => {
    if (finished) return;
    finished = true;
    try { closeDialog(d); } catch (e) {}
    if (d.parentNode) d.parentNode.removeChild(d);
    if (done) done(result);
  };
  d.addEventListener("cancel", (e) => { e.preventDefault(); finish(null); });
  d.addEventListener("click", (e) => e.stopPropagation());
  d.querySelector(".folder-cancel").onclick = () => finish(null);
  del.onclick = () => {
    if (!confirm("Delete the folder “" + folder.name + "”? The chats stay where they are.")) return;
    save(removeFolder(list(), folder.id));
    finish(null);
  };
  d.querySelector("form").onsubmit = (e) => {
    e.preventDefault();
    const picked = Array.prototype.slice.call(box.querySelectorAll("input:checked")).map((b) => b.value);
    const r = saveFolder(list(), { id: isNew ? null : folder.id, name: name.value, chats: picked },
      () => "f" + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36));
    if (r.error) { d.querySelector(".error").textContent = r.error; return; }
    save(r.folders);
    finish(r.folder);
  };
  openDialog(d);
  setTimeout(() => { try { name.focus(); } catch (e) {} }, 30);
}
