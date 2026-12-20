// Bookmarks keep folders: an entry without the current kind field is dropped, an imported
// tree keeps its structure and order, importing twice adds nothing, and removing a folder removes its
// contents. Run with: pnpm test

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);
const { BookmarkStore } = await import("../apps/desktop/src/main/bookmarks.ts");
const { HistoryStore } = await import("../apps/desktop/src/main/history-store.ts");

const userData = () => mkdtempSync(join(tmpdir(), "pibrowser-bookmarks-"));

test("an entry without the current kind field is dropped instead of half-defaulted", () => {
  const dir = userData();
  writeFileSync(join(dir, "bookmarks.json"), JSON.stringify({
    entries: [
      { id: 1, title: "One", url: "https://one.example/", favicon: null, createdAt: "2026-01-01T00:00:00.000Z" },
      { kind: "bookmark", id: 2, title: "Two", url: "https://two.example/", favicon: null, createdAt: "2026-01-01T00:00:00.000Z", parentId: null },
    ],
    nextId: 3,
  }));
  const store = new BookmarkStore(dir);
  assert.deepEqual(store.list(), [{ kind: "bookmark", id: 2, title: "Two", url: "https://two.example/", favicon: null, createdAt: "2026-01-01T00:00:00.000Z", parentId: null }]);
  store.add("Three", "https://three.example/");
  assert.equal(store.list()[1].id, 3);
  assert.equal(store.list()[1].parentId, null);
});

test("importing a tree keeps folders and order and is a no-op the second time", () => {
  const dir = userData();
  const store = new BookmarkStore(dir);
  store.add("Existing", "https://existing.example/");
  const tree = [
    { kind: "bookmark", title: "Bar page", url: "https://bar.example/" },
    { kind: "folder", title: "News", children: [
      { kind: "bookmark", title: "Existing", url: "https://existing.example/" },
      { kind: "folder", title: "Tech", children: [{ kind: "bookmark", title: "Deep", url: "https://deep.example/" }] },
    ] },
  ];
  assert.deepEqual(store.importTree(tree), { added: 2, folders: 2, skipped: 1 });
  const entries = store.list();
  const byTitle = (title) => entries.find((entry) => entry.title === title);
  assert.equal(byTitle("Bar page").parentId, null);
  assert.equal(byTitle("News").kind, "folder");
  assert.equal(byTitle("News").parentId, null);
  assert.equal(byTitle("Deep").parentId, byTitle("Tech").id);
  assert.equal(byTitle("Tech").parentId, byTitle("News").id);
  // Folders are stored before their contents, in import order.
  assert.deepEqual(entries.map((entry) => entry.title), ["Existing", "Bar page", "News", "Tech", "Deep"]);
  assert.equal(entries.filter((entry) => entry.kind === "bookmark").length, 3);
  assert.deepEqual(store.importTree(tree), { added: 0, folders: 0, skipped: 3 });
  assert.equal(store.list().length, entries.length);
  // The same structure survives a reload from disk.
  assert.deepEqual(new BookmarkStore(dir).list(), entries);
});

test("removing a folder removes every folder and page below it", () => {
  const dir = userData();
  const store = new BookmarkStore(dir);
  store.importTree([
    { kind: "bookmark", title: "Loose", url: "https://loose.example/" },
    { kind: "folder", title: "Outer", children: [
      { kind: "bookmark", title: "In outer", url: "https://in-outer.example/" },
      { kind: "folder", title: "Inner", children: [{ kind: "bookmark", title: "In inner", url: "https://in-inner.example/" }] },
    ] },
  ]);
  const outer = store.list().find((entry) => entry.title === "Outer");
  assert.equal(store.countPages(outer.id), 2);
  store.remove(outer.id);
  assert.deepEqual(store.list().map((entry) => entry.title), ["Loose"]);
  assert.equal(JSON.parse(readFileSync(join(dir, "bookmarks.json"), "utf8")).entries.length, 1);
});

test("a corrupt history or bookmarks file is moved aside before the next write replaces it", () => {
  const dir = userData();
  writeFileSync(join(dir, "history.json"), "{ truncated");
  writeFileSync(join(dir, "bookmarks.json"), "{ truncated");
  const history = new HistoryStore(dir);
  history.record("https://after.example/", "After");
  assert.equal(readFileSync(join(dir, "history.json.corrupt"), "utf8"), "{ truncated", "the corrupt history file is preserved, not overwritten");
  assert.equal(JSON.parse(readFileSync(join(dir, "history.json"), "utf8")).entries[0].url, "https://after.example/");
  const bookmarks = new BookmarkStore(dir);
  bookmarks.add("After", "https://after.example/");
  assert.equal(readFileSync(join(dir, "bookmarks.json.corrupt"), "utf8"), "{ truncated", "the corrupt bookmarks file is preserved");
  assert.equal(JSON.parse(readFileSync(join(dir, "bookmarks.json"), "utf8")).entries.length, 1);
});

test("an unreadable history or bookmarks file is never written over in this session", () => {
  const dir = userData();
  // A directory where the file belongs makes every read fail with an I/O error, not a parse error.
  mkdirSync(join(dir, "history.json"));
  mkdirSync(join(dir, "bookmarks.json"));
  const history = new HistoryStore(dir);
  history.record("https://lost.example/", "Lost");
  assert.equal(statSync(join(dir, "history.json")).isDirectory(), true, "the unreadable path is left as it was");
  assert.equal(existsSync(join(dir, "history.json.corrupt")), false, "an I/O error is not treated as corruption");
  const bookmarks = new BookmarkStore(dir);
  bookmarks.add("Lost", "https://lost.example/");
  assert.equal(statSync(join(dir, "bookmarks.json")).isDirectory(), true);
  assert.equal(existsSync(join(dir, "bookmarks.json.corrupt")), false);
});

test("history merge keeps the newest visits, drops repeats and respects the cap", () => {
  const dir = userData();
  const store = new HistoryStore(dir);
  // A visit newer than everything imported, so the test does not depend on the clock.
  assert.equal(store.merge([{ url: "https://now.example/", title: "Now", visitedAt: "2999-01-01T00:00:00.000Z" }]), 1);
  const seeds = Array.from({ length: 600 }, (_, index) => ({
    url: `https://old-${index}.example/`,
    title: `Old ${index}`,
    visitedAt: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
  }));
  // The existing visit is the newest one, so 499 of the 600 imports fit; the count says what stayed.
  assert.equal(store.merge(seeds), 499);
  assert.equal(store.merge(seeds), 0);
  const all = store.list();
  assert.equal(all.length, 500);
  assert.equal(all[0].url, "https://now.example/");
  assert.equal(all[1].url, "https://old-599.example/");
  assert.equal(all[499].url, "https://old-101.example/");
  assert.equal(new HistoryStore(dir).list().length, 500);
  assert.equal(store.merge([{ url: "file:///tmp/x", title: "File", visitedAt: new Date().toISOString() }]), 0);
});

