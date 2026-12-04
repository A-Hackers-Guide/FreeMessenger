// Chat folder bookkeeping (logic.js): add and remove chats, deleted and
// renamed chats, saving, limits. The lists given are never changed.
import "./_no-network.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { FOLDER_MAX, cleanFolders, toggleChat, forgetChat, renameChat, saveFolder, removeFolder } from "../logic.js";

const base = () => [
  { id: "f1", name: "Family", chats: ["mom", "dad", "g:fam"] },
  { id: "f2", name: "Work", chats: ["boss", "dad"] },
];
const frozen = (x) => JSON.parse(JSON.stringify(x));

test("cleaning drops broken folders, repeats and stray values", () => {
  const raw = [null, { id: "a" }, { name: "x" }, { id: "f1", name: "One", chats: ["a", "a", 5, "b"] }, { id: "f1", name: "Dup" }, { id: "f3", name: "No chats" }];
  assert.deepEqual(cleanFolders(raw), [{ id: "f1", name: "One", chats: ["a", "b"] }, { id: "f3", name: "No chats", chats: [] }]);
  assert.deepEqual(cleanFolders("junk"), []);
  assert.equal(cleanFolders(Array.from({ length: 30 }, (_, i) => ({ id: "f" + i, name: "N" + i }))).length, FOLDER_MAX);
});

test("toggle adds and removes a chat, without changing the list given", () => {
  const all = base();
  const before = frozen(all);
  const r1 = toggleChat(all, "f2", "mom");
  assert.deepEqual(all, before);
  assert.equal(r1.added, true);
  assert.deepEqual(r1.folders[1].chats, ["boss", "dad", "mom"]);
  const r2 = toggleChat(r1.folders, "f2", "mom");
  assert.equal(r2.added, false);
  assert.deepEqual(r2.folders[1].chats, ["boss", "dad"]);
  const r3 = toggleChat(all, "nope", "mom");
  assert.equal(r3.found, false);
});

test("a deleted chat leaves every folder", () => {
  const r = forgetChat(base(), "dad");
  assert.equal(r.changed, true);
  assert.deepEqual(r.folders.map((f) => f.chats), [["mom", "g:fam"], ["boss"]]);
  assert.equal(forgetChat(base(), "stranger").changed, false);
});

test("a renamed chat keeps its folders, without doubles", () => {
  const r = renameChat(base(), "dad", "father");
  assert.equal(r.changed, true);
  assert.deepEqual(r.folders.map((f) => f.chats), [["mom", "father", "g:fam"], ["boss", "father"]]);
  const r2 = renameChat([{ id: "f", name: "F", chats: ["old", "new"] }], "old", "new");
  assert.deepEqual(r2.folders[0].chats, ["new"]);
  assert.equal(renameChat(base(), "nobody", "x").changed, false);
});

test("saving a new folder and editing one", () => {
  let n = 0;
  const id = () => "new" + ++n;
  const r = saveFolder(base(), { name: "  Games  ", chats: ["a", "b", "a"] }, id);
  assert.deepEqual(r.folder, { id: "new1", name: "Games", chats: ["a", "b"] });
  assert.equal(r.folders.length, 3);
  const e = saveFolder(r.folders, { id: "f1", name: "Fam", chats: ["mom"] }, id);
  assert.deepEqual(e.folders[0], { id: "f1", name: "Fam", chats: ["mom"] });
  assert.equal(e.folders.length, 3);
  assert.equal(n, 1);
});

test("names are needed and cut to 30 characters", () => {
  assert.equal(saveFolder(base(), { name: "   ", chats: [] }, () => "x").error, "Give the folder a name.");
  assert.equal(saveFolder(base(), { name: "x".repeat(50), chats: [] }, () => "x").folder.name.length, 30);
});

test("at most 20 folders; editing still works when full", () => {
  const full = Array.from({ length: FOLDER_MAX }, (_, i) => ({ id: "f" + i, name: "N" + i, chats: [] }));
  assert.match(saveFolder(full, { name: "One more", chats: [] }, () => "x").error, /up to 20/);
  assert.equal(saveFolder(full, { id: "f3", name: "Renamed", chats: [] }, () => "x").folders[3].name, "Renamed");
});

test("removing a folder", () => {
  assert.deepEqual(removeFolder(base(), "f1").map((f) => f.id), ["f2"]);
  assert.deepEqual(removeFolder(base(), "zzz").length, 2);
});

test("folder names in right-to-left scripts and with emoji are kept as typed", () => {
  const r = saveFolder([], { name: "العائلة 👨‍👩‍👧", chats: [] }, () => "f");
  assert.equal(r.folder.name, "العائلة 👨‍👩‍👧");
});
