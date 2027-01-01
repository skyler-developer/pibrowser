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
const { BrowserReceiptCollector, emptyBrowserEvidence, markClaimedPage, safeBrowserText, safeBrowserUrl } = await import("../packages/agent-core/src/browser-evidence.ts");

const taskTransport = {
  send: () => assert.fail("this test does not start a browser connection"),
  close: () => {},
  inventory: async () => ({ status: "ok", tabs: [] }),
};

function fingerprint(code, effect = "read", scope = "task") {
  return createHash("sha256").update((scope === "source" ? "source\0" : "") + effect + "\0" + code).digest("hex");
}

/** A worker that answers only when a test posts a message, so a run stays in flight until then. */
function silentWorker() {
  const handlers = { message: [], error: [], exit: [] };
  const worker = {
    on: (type, handler) => { handlers[type].push(handler); return worker; },
    once: (type, handler) => { handlers[type].push(handler); return worker; },
    off: (type, handler) => { handlers[type] = handlers[type].filter((entry) => entry !== handler); return worker; },
    postMessage: () => {},
    terminate: async () => { for (const handler of handlers.exit) handler(); },
  };
  return { worker, handlers };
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

test("a receipt carries the effect its run declared, and the journal keeps it for a replay", async () => {
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-receipt-effect-"));
  const file = join(taskDir, "browser-receipts.jsonl");
  try {
    const entries = [
      { id: "mutating", fingerprint: fingerprint("return 1", "mutate"), at: new Date().toISOString(), phase: "running", effect: "mutate", result: { ...emptyBrowserEvidence(), status: "ok", value: 1 } },
      { id: "reading", fingerprint: fingerprint("return 2", "read"), at: new Date().toISOString(), phase: "running", effect: "read", result: { ...emptyBrowserEvidence(), status: "ok", value: 2 } },
      { id: "older", fingerprint: fingerprint("return 3", "read"), at: new Date().toISOString(), phase: "running", result: { ...emptyBrowserEvidence(), status: "ok", value: 3 } },
    ];
    writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join("\n"));
    const repl = new BrowserRepl({ taskDir, taskTransport });
    assert.equal((await repl.query({ request_id: "mutating" })).effect, "mutate");
    assert.equal((await repl.query({ request_id: "reading" })).effect, "read");
    assert.equal((await repl.query({ request_id: "older" })).effect, undefined, "a journal written before effects were recorded replays without one");
    const seen = [];
    repl.setReceiptHandler((receipt) => seen.push([receipt.request_id, receipt.status, receipt.effect]));
    const queued = await repl.run({ effect: "mutate", request_id: "fresh", code: "return 4", wait_ms: 0 });
    assert.equal(queued.effect, "mutate", "a queued receipt already says what the run declared");
    assert.deepEqual(seen[0], ["fresh", "queued", "mutate"]);
    assert.ok(seen.every(([, , effect]) => effect === "mutate"), "every phase of the run reports it");
    await repl.finish();
    assert.equal(JSON.parse(readFileSync(file, "utf8").trim().split("\n").at(-1)).effect, "mutate", "the journal entry records it too");
  } finally {
    rmSync(taskDir, { recursive: true, force: true });
  }
});

test("a journal entry with an unknown effect fails closed", () => {
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-receipt-effect-invalid-"));
  const file = join(taskDir, "browser-receipts.jsonl");
  try {
    const entry = { id: "stuck", fingerprint: fingerprint("return 1"), at: new Date().toISOString(), phase: "running", effect: "write" };
    writeFileSync(file, JSON.stringify(entry));
    assert.throws(() => new BrowserRepl({ taskDir, taskTransport }), /Invalid browser receipt journal/);
  } finally {
    rmSync(taskDir, { recursive: true, force: true });
  }
});

test("a wait that expires and one that is aborted still report the declared effect", async () => {
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-receipt-wait-"));
  const { worker } = silentWorker();
  const repl = new BrowserRepl({ taskDir, taskTransport });
  repl.startWorker = () => worker;
  // The wait's own timer is unref'd, so nothing else keeps the loop alive while it runs out.
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const started = Date.now();
    const expired = await repl.run({ effect: "mutate", request_id: "expired", code: "return 1", wait_ms: 20 });
    assert.equal(expired.status, "running", "the run was still in flight when the wait ran out");
    assert.ok(Date.now() - started >= 15, "the wait ran out instead of the run settling");
    assert.equal(expired.effect, "mutate", "a wait that expires reports what the run declared");

    const controller = new AbortController();
    const pending = repl.run({ effect: "read", request_id: "aborted", code: "return 2", wait_ms: 10000 }, controller.signal);
    controller.abort();
    const aborted = await pending;
    assert.equal(aborted.status, "queued", "the run still waited behind the first one");
    assert.equal(aborted.effect, "read", "an aborted wait reports what the run declared");
    await repl.finish();
  } finally {
    clearInterval(keepAlive);
    rmSync(taskDir, { recursive: true, force: true });
  }
});

test("a run that settles while its wait is open reports the declared effect", async () => {
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-receipt-settled-"));
  const { worker, handlers } = silentWorker();
  const repl = new BrowserRepl({ taskDir, taskTransport });
  repl.startWorker = () => worker;
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const pending = repl.run({ effect: "mutate", request_id: "settled", code: "return 1", wait_ms: 10000 });
    for (let attempt = 0; attempt < 1000 && handlers.message.length === 0; attempt++) await new Promise((resolve) => setTimeout(resolve, 1));
    assert.ok(handlers.message.length > 0, "the run reached the worker");
    handlers.message[0]({ type: "result", result: { ...emptyBrowserEvidence(), status: "ok", value: 1 } });
    const receipt = await pending;
    assert.equal(receipt.status, "ok");
    assert.equal(receipt.effect, "mutate", "a receipt that settles while the wait is open carries what the run declared");
    await repl.finish();
  } finally {
    clearInterval(keepAlive);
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

test("the journal compacts to the newest 500 entries on open", async () => {
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-receipt-compact-"));
  const file = join(taskDir, "browser-receipts.jsonl");
  try {
    const entries = [];
    for (let i = 1; i <= 600; i++) {
      entries.push({ id: `r-${i}`, fingerprint: fingerprint(`return ${i}`), at: new Date(Date.UTC(2026, 11, 26, 0, 0, i)).toISOString(), phase: "queued", result: { ...emptyBrowserEvidence(), status: "ok" } });
    }
    writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join("\n"));
    const repl = new BrowserRepl({ taskDir, taskTransport });
    const lines = readFileSync(file, "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(lines.length, 500, "the journal is capped at 500 entries");
    assert.deepEqual([lines[0].id, lines.at(-1).id], ["r-101", "r-600"], "the oldest entries are dropped, the newest kept");
    assert.equal((await repl.query({ request_id: "r-600" })).status, "ok", "a kept entry still replays");
    await repl.finish();
  } finally {
    rmSync(taskDir, { recursive: true, force: true });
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

test("a claimed tab the model closes is a closed page; a claim the user takes back is not", () => {
  // Handing a claimed tab back ends its page object without closing the tab, so only a close the
  // model asked for may read as a closed page (ADR 0021, revised 2026-12-30).
  const listeners = new Map();
  const noop = async () => {};
  const page = (url) => ({
    url: () => url,
    isClosed: () => false,
    on: (event, handler) => { listeners.set(`${url} ${event}`, handler); },
    goto: noop, reload: noop, goBack: noop, goForward: noop, waitForNavigation: noop, waitForURL: noop,
  });
  const claimed = page("http://fixture.local/claimed");
  const handedBack = page("http://fixture.local/handed-back");
  const taskPage = page("http://fixture.local/task-page");
  const context = { pages: () => [claimed, handedBack, taskPage], on: () => {} };
  const collector = new BrowserReceiptCollector(context, "scratch");
  collector.markClaimed(claimed);
  collector.markClaimed(handedBack);
  const mark = collector.begin(claimed);
  collector.markClosing(claimed);
  listeners.get("http://fixture.local/claimed close")();
  listeners.get("http://fixture.local/handed-back close")();
  listeners.get("http://fixture.local/task-page close")();
  const evidence = collector.finish(mark, undefined);
  assert.deepEqual(evidence.outcome.closedPages, ["http://fixture.local/claimed", "http://fixture.local/task-page"], "the model's claimed close and a task page's close are reported; a claim the user took back is not");
  assert.deepEqual(evidence.outcome.openedPages, [], "a claimed tab is never reported as opened");
  assert.deepEqual(evidence.outcome.pageRoles.map((entry) => entry.role), ["user-original", "user-original", "scratch"], "claimed tabs keep the user's role");
});

test("a close of an already-ended claimed page object is not a closed page", async () => {
  // The user took the claim back: the host ends the page object while the tab stays open, and
  // Playwright resolves close() without an error on an ended page. The wrapper must not turn
  // that stale reference into a closed page in the receipt (ADR 0021, revised 2026-12-30).
  const listeners = new Map();
  const noop = async () => {};
  let touched = false;
  const page = {
    url: () => "http://fixture.local/claimed",
    isClosed: () => true,
    close: async () => { touched = true; },
    on: (event, handler) => { listeners.set(`claimed ${event}`, handler); },
    goto: noop, reload: noop, goBack: noop, goForward: noop, waitForNavigation: noop, waitForURL: noop,
  };
  const context = { pages: () => [page], on: () => {} };
  const collector = new BrowserReceiptCollector(context, "scratch");
  markClaimedPage(page, collector);
  const mark = collector.begin(page);
  listeners.get("claimed close")();
  await page.close();
  assert.equal(touched, false, "an ended page object is not closed again");
  assert.deepEqual(collector.finish(mark, undefined).outcome.closedPages, [], "the hand-back's close event is not the model's close");
});

test("the claimed close wrapper records only a close that reached the tab", async () => {
  const listeners = new Map();
  const noop = async () => {};
  const page = (url, closeImpl) => ({
    url: () => url,
    isClosed: () => false,
    close: closeImpl,
    on: (event, handler) => { listeners.set(`${url} ${event}`, handler); },
    goto: noop, reload: noop, goBack: noop, goForward: noop, waitForNavigation: noop, waitForURL: noop,
  });
  const live = page("http://fixture.local/live", async () => {});
  const takenBack = page("http://fixture.local/taken-back", async () => { throw new Error("Target closed"); });
  const context = { pages: () => [live, takenBack], on: () => {} };
  const collector = new BrowserReceiptCollector(context, "scratch");
  markClaimedPage(live, collector);
  markClaimedPage(takenBack, collector);
  let mark = collector.begin(live);
  await live.close();
  listeners.get("http://fixture.local/live close")();
  assert.deepEqual(collector.finish(mark, undefined).outcome.closedPages, ["http://fixture.local/live"]);
  mark = collector.begin(takenBack);
  await assert.rejects(() => takenBack.close());
  listeners.get("http://fixture.local/taken-back close")();
  assert.deepEqual(collector.finish(mark, undefined).outcome.closedPages, [], "a close that threw did not reach the tab");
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

test("page background request noise stays below error severity while real failures keep it", () => {
  // A GitHub PR page prefetches a fragment that answers 404 and then aborts its body; the page is
  // fine, so neither may raise attention. A lost session, a server fault and a failed write still do.
  let responseListener;
  let failedListener;
  const page = { url: () => "http://fixture.local/app", isClosed: () => false, mainFrame: () => "main-frame",
    on: (event, cb) => { if (event === "response") responseListener = cb; if (event === "requestfailed") failedListener = cb; },
    goto: () => {}, reload: () => {}, goBack: () => {}, goForward: () => {}, waitForNavigation: () => {}, waitForURL: () => {} };
  const context = { pages: () => [page], on: () => {} };
  const collector = new BrowserReceiptCollector(context, "scratch");
  const mark = collector.begin(page);
  const request = (path, method = "GET", navigation = false) => ({ url: () => `http://fixture.local${path}`, method: () => method, resourceType: () => (navigation ? "document" : "fetch"),
    isNavigationRequest: () => navigation, frame: () => "main-frame", failure: () => ({ errorText: "net::ERR_ABORTED" }) });
  const respond = (status, req) => responseListener({ request: () => req, status: () => status, url: () => req.url(), headers: () => ({}) });
  const prefetch = request("/issues/1/show_partial");
  respond(404, prefetch);
  failedListener(prefetch);
  failedListener(request("/api/poll"));
  failedListener(request("/api/save", "POST"));
  failedListener(request("/redirect-loop", "GET", true));
  respond(401, request("/api/me"));
  respond(500, request("/api/list"));
  respond(500, request("/api/save", "POST"));
  respond(404, request("/api/save", "POST"));
  respond(404, request("/api/item"));
  const issues = collector.finish(mark, page).issues;
  assert.deepEqual(issues.map(({ code, url, method, status, severity }) => [code, url, method, status, severity]), [
    ["REQUEST_HTTP_ERROR", "http://fixture.local/issues/1/show_partial", "GET", 404, "warning"],
    ["REQUEST_FAILED", "http://fixture.local/api/poll", "GET", undefined, "info"],
    ["REQUEST_FAILED", "http://fixture.local/api/save", "POST", undefined, "warning"],
    ["NAVIGATION_FAILED", "http://fixture.local/redirect-loop", "GET", undefined, "warning"],
    ["REQUEST_HTTP_ERROR", "http://fixture.local/api/me", "GET", 401, "error"],
    ["REQUEST_HTTP_ERROR", "http://fixture.local/api/list", "GET", 500, "error"],
    ["REQUEST_HTTP_ERROR", "http://fixture.local/api/save", "POST", 500, "error"],
    ["REQUEST_HTTP_ERROR", "http://fixture.local/api/save", "POST", 404, "error"],
    ["REQUEST_HTTP_ERROR", "http://fixture.local/api/item", "GET", 404, "warning"],
  ]);
});

test("replayed receipts are marked while fresh runs are not", async () => {
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-receipt-replayed-"));
  const file = join(taskDir, "browser-receipts.jsonl");
  const repl = new BrowserRepl({ taskDir, taskTransport });
  try {
    const code = "return 1";
    repl.append({
      id: "replay",
      fingerprint: fingerprint(code),
      at: new Date().toISOString(),
      phase: "running",
      result: { ...emptyBrowserEvidence(), status: "ok", value: 1 },
    });
    const replayed = await repl.run({ code, effect: "read", request_id: "replay", wait_ms: 0 });
    assert.equal(replayed.status, "ok");
    assert.equal(replayed.replayed, true);
    assert.equal((await repl.query({ request_id: "replay", wait_ms: 0 })).replayed, true);
    const fresh = await repl.run({ code: "return 2", effect: "read", wait_ms: 0 });
    assert.equal("replayed" in fresh, false, "a new request has no replayed marker");
    await repl.finish();
  } finally {
    await repl.finish().catch(() => {});
    if (existsSync(file)) unlinkSync(file);
    rmdirSync(taskDir);
  }
});

test("in-flight runs and queries are not marked as replayed", async (t) => {
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-receipt-active-"));
  const repl = new BrowserRepl({ taskDir, taskTransport });
  const pending = Promise.withResolvers();
  t.mock.method(repl, "execute", () => pending.promise);
  try {
    const code = "return 3";
    const first = await repl.run({ code, effect: "read", request_id: "active", wait_ms: 0 });
    assert.equal(first.status, "queued");
    assert.equal("replayed" in first, false);
    const again = await repl.run({ code, effect: "read", request_id: "active", wait_ms: 0 });
    assert.equal("replayed" in again, false, "an active call is not a replay");
    const queried = await repl.query({ request_id: "active", wait_ms: 0 });
    assert.equal("replayed" in queried, false);
    pending.resolve({ ...emptyBrowserEvidence(), status: "ok", value: 3 });
    await repl.query({ request_id: "active" });
    await repl.finish();
  } finally {
    pending.resolve({ ...emptyBrowserEvidence(), status: "ok", value: 3 });
    await repl.finish().catch(() => {});
    rmSync(taskDir, { recursive: true, force: true });
  }
});

test("a failed mutation says whether the script sent any input, and the count stays out of the receipt", async (t) => {
  // Playwright times out before dispatching anything when a control is disabled; the receipt used to
  // warn about possible changes all the same, and the agent inspected a page nothing had touched.
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-receipt-input-"));
  const file = join(taskDir, "browser-receipts.jsonl");
  const repl = new BrowserRepl({ taskDir, taskTransport });
  const failed = (inputEvents) => ({ ...emptyBrowserEvidence(), status: "error", message: "locator.click: Timeout 10000ms exceeded.", ...(inputEvents === undefined ? {} : { inputEvents }) });
  t.mock.method(repl, "execute", (code) => failed({ none: 0, some: 4 }[code]));
  try {
    const none = await repl.run({ code: "none", effect: "mutate", request_id: "none", wait_ms: 200 });
    assert.equal(none.status, "error");
    assert.match(none.message, /Timeout 10000ms exceeded\.\nNo pointer, keyboard, touch or text input reached any page before this script failed, so nothing was clicked or typed up to that point\. This does not cover navigation, page\.evaluate, fetchPage, request calls, selectOption or setInputFiles, nor a promise the script left running \(such as a click it did not await\)\.$/);
    assert.equal("inputEvents" in none, false);
    const some = await repl.run({ code: "some", effect: "mutate", request_id: "some", wait_ms: 200 });
    assert.equal(some.message, "locator.click: Timeout 10000ms exceeded.\nPointer, keyboard or text input was sent to a page during this script before it failed; the steps that already ran may have taken effect. Read the page's current state with a read-only script in the same task before retrying.");
    const unknown = await repl.run({ code: "unknown", effect: "mutate", request_id: "unknown", wait_ms: 200 });
    assert.match(unknown.message, /A failed script may have applied some changes; read the page's current state with a read-only script in the same task before retrying\.$/);
    const read = await repl.run({ code: "none", effect: "read", wait_ms: 200 });
    assert.equal(read.message, "locator.click: Timeout 10000ms exceeded.", "a failed read carries no mutation warning");
    const stored = readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    assert.equal(stored.length, 12, "each run appends its queued start, its running phase and its final receipt");
    assert.ok(stored.every((entry) => entry.result === undefined || !("inputEvents" in entry.result)), "the input count never reaches the journal");
    assert.equal((await repl.query({ request_id: "none", wait_ms: 0 })).message, none.message);
    await repl.finish();
  } finally {
    await repl.finish().catch(() => {});
    rmSync(taskDir, { recursive: true, force: true });
  }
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
