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
const { BrowserReceiptCollector, emptyBrowserEvidence, safeBrowserText, safeBrowserUrl } = await import("../packages/agent-core/src/browser-evidence.ts");

const taskTransport = {
  send: () => assert.fail("this test does not start a browser connection"),
  close: () => {},
  inventory: async () => ({ status: "ok", tabs: [] }),
};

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

test("unfinished current journal entries recover as uncertain without replay and keep their phases", async () => {
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-receipt-journal-"));
  const code = "globalThis.executions = (globalThis.executions ?? 0) + 1; return executions;";
  const file = join(taskDir, "browser-receipts.jsonl");
  try {
    const phases = ["queued", "running"];
    writeFileSync(file, phases.map((phase) => JSON.stringify({ id: phase, fingerprint: fingerprint(code), at: new Date().toISOString(), phase })).join("\n"));
    const repl = new BrowserRepl({ taskDir, taskTransport });
    for (const phase of phases) {
      const receipt = await repl.run({ effect: "read", request_id: phase, code, wait_ms: 0 });
      assert.equal(receipt.status, "uncertain");
      assert.deepEqual(receipt.recovery.cancellation, { source: "transport_closed", phase });
      assert.equal(receipt.recovery.pageStillResponsive, null);
      assert.deepEqual(receipt.recovery.retainedTabIds, []);
      assert.throws(() => repl.run({ effect: "read", request_id: phase, code: "return 2", wait_ms: 0 }), /different script/);
    }
    const entries = readFileSync(file, "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(entries.length, 4, "recovery appends final receipts rather than rewriting history");
    assert.deepEqual(entries.slice(2).map(({ result }) => result.status), ["uncertain", "uncertain"]);
    await repl.finish();
    const reopened = new BrowserRepl({ taskDir, taskTransport });
    assert.equal((await reopened.query({ request_id: "running" })).status, "uncertain");
    assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 4, "reopening a settled journal does not append");
    await reopened.finish();
  } finally {
    unlinkSync(file);
    rmdirSync(taskDir);
  }
});

test("journal reads fail closed on invalid entries without appending new receipts", () => {
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-receipt-invalid-"));
  const file = join(taskDir, "browser-receipts.jsonl");
  const start = { id: "stuck", fingerprint: fingerprint("return 1"), at: new Date().toISOString(), phase: "running" };
  try {
    for (const line of ["null", "{ truncated", JSON.stringify({ ...start, phase: undefined }),
      JSON.stringify({ ...start, result: { ...emptyBrowserEvidence(), status: "running" } }),
      JSON.stringify({ ...start, result: { ...emptyBrowserEvidence(), issues: [null], status: "ok" } })]) {
      const input = JSON.stringify(start) + "\n" + line;
      writeFileSync(file, input);
      assert.throws(() => new BrowserRepl({ taskDir, taskTransport }), /Invalid browser receipt journal/);
      assert.equal(readFileSync(file, "utf8"), input);
    }
  } finally {
    rmSync(taskDir, { recursive: true, force: true });
  }
});

test("a journal write rejection settles the wait without an unhandled rejection", async () => {
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-receipt-io-"));
  const file = join(taskDir, "browser-receipts.jsonl");
  const repl = new BrowserRepl({ taskDir, taskTransport });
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
    assert.deepEqual(inventory.value.tabs, [{ url: "https://example.com/", title: "Example", role: "user-original", original: true }]);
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

test("host prompt events become WAITING_FOR_USER / USER_ACTION / NAVIGATION_BLOCKED issues (ADR 0036)", () => {
  const noopPage = { url: () => "http://fixture.local/form", isClosed: () => false, on: () => {},
    goto: () => {}, reload: () => {}, goBack: () => {}, goForward: () => {}, waitForNavigation: () => {}, waitForURL: () => {} };
  const context = { pages: () => [noopPage], on: () => {} };
  const collector = new BrowserReceiptCollector(context, "scratch");
  const mark = collector.begin(noopPage);
  collector.reportHostEvent({ kind: "http-auth", state: "pending", origin: "fixture.local:443" });
  collector.reportHostEvent({ kind: "permission", state: "pending", origin: "http://fixture.local", detail: "geolocation" });
  collector.reportHostEvent({ kind: "http-auth", state: "resolved", detail: "submitted" });
  collector.reportHostEvent({ kind: "external-protocol", state: "blocked", detail: "mailto:someone@example.com" });
  const codes = collector.finish(mark, noopPage).issues.map((issue) => [issue.code, issue.severity]);
  assert.deepEqual(codes, [
    ["WAITING_FOR_USER", "warning"],
    ["WAITING_FOR_USER", "warning"],
    ["USER_ACTION", "info"],
    ["NAVIGATION_BLOCKED", "warning"],
  ]);
});

test("a permission outcome reads as the user's answer only when the user decided", () => {
  const noopPage = { url: () => "http://fixture.local/form", isClosed: () => false, on: () => {},
    goto: () => {}, reload: () => {}, goBack: () => {}, goForward: () => {}, waitForNavigation: () => {}, waitForURL: () => {} };
  const context = { pages: () => [noopPage], on: () => {} };
  const collector = new BrowserReceiptCollector(context, "scratch");
  const mark = collector.begin(noopPage);
  const decided = collector.reportHostEvent({ kind: "permission", state: "resolved", origin: "http://fixture.local", detail: "allow-once" });
  const dropped = collector.reportHostEvent({ kind: "permission", state: "resolved", origin: "http://fixture.local", detail: "page closed" });
  const superseded = collector.reportHostEvent({ kind: "permission", state: "resolved", origin: "http://fixture.local", detail: "superseded" });
  assert.equal(decided.details, "The user answered the shell's permission prompt: allowed this time.");
  assert.equal(dropped.details, "The shell closed its permission prompt without a user answer: the tab was closed.");
  assert.equal(superseded.details, "The shell closed its permission prompt without a user answer: it was replaced by a newer request.");
  collector.finish(mark, noopPage);
});

test("the task-page print hook surfaces PRINT_BLOCKED instead of freezing the renderer", () => {
  let consoleListener;
  const page = { url: () => "http://fixture.local/report", isClosed: () => false,
    on: (event, cb) => { if (event === "console") consoleListener = cb; },
    goto: () => {}, reload: () => {}, goBack: () => {}, goForward: () => {}, waitForNavigation: () => {}, waitForURL: () => {} };
  const context = { pages: () => [page], on: () => {} };
  const collector = new BrowserReceiptCollector(context, "scratch");
  const mark = collector.begin(page);
  consoleListener({ text: () => "__PI_BROWSER_PRINT_BLOCKED__" });
  consoleListener({ text: () => "unrelated page log" });
  const issues = collector.finish(mark, page).issues;
  assert.equal(issues.length, 1);
  assert.equal(issues[0].code, "PRINT_BLOCKED");
  assert.equal(issues[0].severity, "info");
});

test("the receipt journal keeps the receipt fields but never the screenshot bytes", async () => {
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-receipt-image-"));
  const file = join(taskDir, "browser-receipts.jsonl");
  const repl = new BrowserRepl({ taskDir, taskTransport });
  try {
    repl.append({
      id: "shot",
      fingerprint: fingerprint("return 1"),
      at: new Date().toISOString(),
      phase: "running",
      result: { ...emptyBrowserEvidence(), status: "ok", value: "screenshot", image: { data: "A".repeat(4096), mimeType: "image/png" } },
    });
    const text = readFileSync(file, "utf8");
    const entry = JSON.parse(text.trim());
    assert.equal(entry.result.status, "ok");
    assert.equal(entry.result.value, "screenshot");
    assert.equal("image" in entry.result, false, "the base64 screenshot is not persisted");
    assert.ok(text.length < 2048, "the journal line stays small");
    const reopened = new BrowserRepl({ taskDir, taskTransport });
    const replayed = await reopened.query({ request_id: "shot", wait_ms: 0 });
    assert.equal(replayed.status, "ok");
    assert.equal("image" in replayed, false, "a replay from the journal omits the image too");
    await reopened.finish();
  } finally {
    await repl.finish();
    unlinkSync(file);
    rmdirSync(taskDir);
  }
});
