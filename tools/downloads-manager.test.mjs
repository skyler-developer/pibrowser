// Download tracking: a save folder that cannot be created must not throw out of the will-download
// listener; the item stays tracked with its target path so the list can show it. Run: pnpm test

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);
const { app } = await import("electron");
const { DownloadManager } = await import("../apps/desktop/src/main/downloads.ts");

function fakeItem() {
  let savePath = "";
  return {
    getURLChain: () => ["https://example.com/report.pdf"],
    getURL: () => "https://example.com/report.pdf",
    getFilename: () => "report.pdf",
    getTotalBytes: () => 12,
    getReceivedBytes: () => 0,
    isPaused: () => false,
    setSavePath: (path) => { savePath = path; },
    getSavePath: () => savePath,
    on: () => {},
    once: () => {},
  };
}

test("a download whose save folder cannot be created stays tracked instead of throwing out of will-download", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const root = mkdtempSync(join(tmpdir(), "pibrowser-downloads-"));
  const blocker = join(root, "not-a-folder");
  writeFileSync(blocker, "a file where the downloads folder would be");
  const previous = app.getPath;
  app.getPath = (name) => (name === "downloads" ? blocker : previous(name));
  try {
    let willDownload;
    const manager = new DownloadManager();
    manager.attach({ on: (event, listener) => { if (event === "will-download") willDownload = listener; } }, () => undefined);
    const item = fakeItem();
    assert.doesNotThrow(() => willDownload({}, item, undefined));
    const [row] = manager.list();
    assert.notEqual(row, undefined, "the download is listed");
    assert.equal(row.savePath, join(blocker, "report.pdf"), "the row keeps the target the app chose");
    assert.equal(item.getSavePath(), join(blocker, "report.pdf"), "the item is pointed at the same target");
    assert.equal(warn.mock.callCount(), 1, "the failed folder creation is logged");
  } finally {
    app.getPath = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
