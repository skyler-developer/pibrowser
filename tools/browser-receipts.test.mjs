// Receipt journal recovery and URL redaction tests. These use no browser, provider or network;
// real execution and idempotency are covered by the Electron fixtures. Run: pnpm test

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);
const { BrowserRepl } = await import("../packages/agent-core/src/browser-repl.ts");
const { BrowserReceiptCollector, safeBrowserText, safeBrowserUrl } = await import("../packages/agent-core/src/browser-evidence.ts");

function fingerprint(code, effect = "read", scope = "task") {
  return createHash("sha256").update((scope === "source" ? "source\0" : "") + effect + "\0" + code).digest("hex");
}

test("safeBrowserUrl keeps only origin/path and removes credentials, query and fragment", () => {
  assert.equal(safeBrowserUrl("https://user:password@example.com/a/b?token=secret#private"), "https://example.com/a/b");
  assert.equal(safeBrowserUrl("file:///tmp/result.html?token=secret#private"), "file:///tmp/result.html");
  assert.equal(safeBrowserUrl("about:blank"), "about:blank");
  assert.equal(safeBrowserUrl("chrome-extension://private/page"), "");
});

test("safeBrowserText redacts URLs inside browser errors", () => {
  const text = safeBrowserText("Navigation to https://user:password@example.com/a?token=secret#private failed");
  assert.ok(text.includes("https://example.com/a"));
  assert.ok(!text.includes("secret") && !text.includes("password"));
});

test("an unfinished legacy journal is normalized to uncertain transport_closed without replay", async () => {
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-receipt-journal-"));
  const code = "globalThis.executions = (globalThis.executions ?? 0) + 1; return executions;";
  const file = join(taskDir, "browser-receipts.jsonl");
  try {
    writeFileSync(file, JSON.stringify({ id: "legacy", fingerprint: fingerprint(code), at: new Date().toISOString() }) + "\n");
    const repl = new BrowserRepl({ taskDir });
    const receipt = await repl.run({ effect: "read", request_id: "legacy", code, wait_ms: 0 });
    assert.equal(receipt.status, "uncertain");
    assert.deepEqual(receipt.recovery.cancellation, { source: "transport_closed", phase: "running" });
    assert.equal(receipt.recovery.pageStillResponsive, null);
    assert.deepEqual(receipt.recovery.retainedTabIds, []);
    assert.throws(() => repl.run({ effect: "read", request_id: "legacy", code: "return 2", wait_ms: 0 }), /different script/);
    const entries = readFileSync(file, "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(entries.length, 2, "recovery appends a final receipt rather than rewriting history");
    assert.equal(entries[1].result.status, "uncertain");
    await repl.finish();
  } finally {
    unlinkSync(file);
    rmdirSync(taskDir);
  }
});

test("a journal write rejection settles the wait without an unhandled rejection", async () => {
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-receipt-io-"));
  const file = join(taskDir, "browser-receipts.jsonl");
  const repl = new BrowserRepl({ taskDir });
  const unhandled = [];
  const listener = (error) => unhandled.push(error);
  process.on("unhandledRejection", listener);
  try {
    const waiting = repl.run({ effect: "read", request_id: "io-failure", code: "return 1", wait_ms: 20 });
    unlinkSync(file);
    rmdirSync(taskDir);
    const receipt = await waiting;
    assert.ok(receipt.status === "queued" || receipt.status === "running");
    await repl.finish();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", listener);
    if (existsSync(file)) unlinkSync(file);
    if (existsSync(taskDir)) rmdirSync(taskDir);
  }
});

test("host inventory answers without joining a running script's serial queue", async () => {
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-inventory-"));
  let inventoryScope;
  const repl = new BrowserRepl({
    taskDir,
    taskTransport: {
      send: () => {},
      close: () => {},
      inventory: async (scope) => {
        inventoryScope = scope;
        return {
          status: "ok",
          tabs: [{ url: "https://example.com/", title: "Example", role: "user-original", original: true }],
        };
      },
    },
  });
  try {
    const running = await repl.run({ effect: "read", code: "return 1", wait_ms: 0 });
    assert.equal(running.status, "queued");
    const inventory = await repl.inventory();
    assert.equal(inventory.status, "ok");
    assert.equal(inventoryScope, "task");
    assert.deepEqual(JSON.parse(inventory.value).tabs, [{ url: "https://example.com/", title: "Example", role: "user-original", original: true }]);
    await repl.finish();
  } finally {
    rmSync(taskDir, { recursive: true, force: true });
  }
});

test("a popup whose address is not yet committed still shows up in the receipt", () => {
  // window.open() targets report an empty address until the CDP attach completes. An empty
  // string used to be filtered out of openedPages/pageRoles, so the agent's own receipt never
  // mentioned the popup it had just opened and it retried blindly (c29, 2026-12-13).
  let pageListener;
  const noopPage = () => ({ url: () => "", isClosed: () => false, on: () => {} });
  const original = { url: () => "http://fixture.local/popups.html", isClosed: () => false, on: () => {},
    goto: noopPage, reload: noopPage, goBack: noopPage, goForward: noopPage, waitForNavigation: noopPage, waitForURL: noopPage };
  const popup = { url: () => "", isClosed: () => false, on: () => {},
    goto: noopPage, reload: noopPage, goBack: noopPage, goForward: noopPage, waitForNavigation: noopPage, waitForURL: noopPage };
  const context = {
    pages: () => [original, popup],
    on: (event, cb) => { if (event === "page") pageListener = cb; },
  };
  const collector = new BrowserReceiptCollector(context, "scratch");
  const mark = collector.begin(original);
  pageListener(popup);
  const evidence = collector.finish(mark, original);
  assert.deepEqual(evidence.outcome.openedPages, ["about:blank"]);
  assert.ok(evidence.outcome.pageRoles.some((entry) => entry.pageUrl === "about:blank" && entry.role === "scratch"));
});
