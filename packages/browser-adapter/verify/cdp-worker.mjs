// Phase 2 verification, agent side: runs inside an Electron utility process and drives tabs over CDP.
// Started by apps/desktop/verify/main.cjs; not meant to be run directly.
//
// Protocol with the main process (MessagePort):
//   main -> worker  { type: "init", debuggingPort, files }
//   worker -> main  { type: "rpc", id, method, params }      methods: tabs.list | tabs.activate | tabs.create
//   main -> worker  { type: "rpc-result", id, ok, result | error }
//   worker -> main  { type: "done", results: [{ name, ok, detail }] }

import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
}

function connectRpc(port) {
  const pending = new Map();
  let nextId = 1;
  port.on("message", (event) => {
    const msg = event.data;
    if (msg.type === "rpc-result" && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.ok) resolve(msg.result);
      else reject(new Error(msg.error));
    }
  });
  port.start();
  return (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      port.postMessage({ type: "rpc", id, method, params });
    });
}

async function pageByTargetId(context, targetId) {
  for (const page of context.pages()) {
    const session = await context.newCDPSession(page);
    const { targetInfo } = await session.send("Target.getTargetInfo");
    await session.detach();
    if (targetInfo.targetId === targetId) return page;
  }
  return null;
}

async function run(msg, rpc, port) {
  const { debuggingPort, files } = msg;
  const t0 = Date.now();
  const browser = await chromium.connectOverCDP({ endpointURL: `http://127.0.0.1:${debuggingPort}`, noDefaults: true });
  record("connect over CDP", true, `${Date.now() - t0} ms; chromium=${browser.version()}; worker node=${process.versions.node}`);

  const context = browser.contexts()[0];
  record("default context found", Boolean(context), `contexts=${browser.contexts().length}`);

  const tabs = await rpc("tabs.list");
  const a = await pageByTargetId(context, tabs.find((t) => t.id === "tab-1").targetId);
  const b = await pageByTargetId(context, tabs.find((t) => t.id === "tab-2").targetId);
  record("map tab id -> Page via target id", Boolean(a && b), `a="${await a?.title()}" b="${await b?.title()}"`);

  // Regression: connecting must not restyle the shell. Playwright's default media emulation would turn
  // `prefers-color-scheme` to light on every page of the default context, including the shell UI.
  // noDefaults also skips Playwright's focus emulation, which background tabs need for actionability
  // checks (rAF-driven "stable"); the adapter re-enables it per page, so mirror that here.
  for (const page of context.pages()) {
    const session = await context.newCDPSession(page);
    await session.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  }
  const dark = await a.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches);
  const reduced = await a.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  record("connect leaves prefers-color-scheme alone", dark === msg.dark, `page dark=${dark}; shell dark=${msg.dark}`);
  record("connect leaves prefers-reduced-motion alone", reduced === msg.reducedMotion, `page reduce=${reduced}; shell reduce=${msg.reducedMotion}`);

  // Drive each tab, then prove they did not interfere.
  await a.fill("#name", "Alice");
  await a.click("#submit");
  await b.fill("#name", "Bob");
  await b.click("#submit");
  const aText = await a.textContent("#result");
  const bText = await b.textContent("#result");
  record("navigate / fill / click per tab", aText === "Hello, Alice" && bText === "Hello, Bob", `a="${aText}" b="${bText}"`);

  record("act on a non-active tab", (await b.inputValue("#name")) === "Bob", `tab-2 input="${await b.inputValue("#name")}"; tab-1 still="${await a.inputValue("#name")}" (active tab is tab-1)`);

  const shotA = await a.screenshot();
  record("screenshot", shotA.length > 0, `${shotA.length} bytes`);

  if (msg.verifyRepl && !msg.agentTab) await verifyRepl(debuggingPort, a, tabs, files);
  if (msg.verifyRoutes) await verifyRoutes(context, a, b, msg.routeFixture, rpc);
  if (msg.agentTab) {
    const agentPage = await pageByTargetId(context, msg.agentTab.targetId);
    assert.ok(agentPage && agentPage !== a, "The shell must provide a separate Agent CDP target.");
    await verifyIsolatedRoutes(agentPage, a, msg.routeFixture, rpc);
    if (msg.verifyRepl) await verifyReplIsolation(debuggingPort, msg.agentTab, msg.routeFixture, rpc);
  }

  // A tab opened later by the main process must show up here.
  const newPage = new Promise((resolve) => context.once("page", resolve));
  const created = await rpc("tabs.create", { file: files.a });
  const page = await newPage;
  const laterSession = await context.newCDPSession(page);
  await laterSession.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await page.waitForLoadState("load");
  const later = await pageByTargetId(context, created.targetId);
  record("tab opened later is visible", Boolean(later), `created=${created.id}; targetId match=${Boolean(later)}; pages=${context.pages().length}`);

  await browser.close().catch(() => {});
  port.postMessage({ type: "done", results });
}

async function verifyRepl(debuggingPort, page, tabs, files) {
  const { BrowserRepl } = await import("../../agent-core/dist/browser-repl.js");
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-repl-"));
  const opts = { debuggingPort, taskDir, tabs: () => ({ tabs, activeTabId: "tab-1" }), idleMs: 200, deadlineMs: 8000 };
  const task = new BrowserRepl(opts);
  const { createBrowserJsTool } = await import("../../agent-core/dist/browser-js-tool.js");
  let tool;
  createBrowserJsTool(() => task)({ registerTool: (registered) => { tool = registered; } });
  assert.equal(tool.name, "browser_js");
  const read = (code) => task.run({ effect: "read", code });
  try {
    const missingId = { effect: "mutate", code: "return 42" };
    assert.throws(() => task.run(missingId), /explicit request_id/);
    assert.equal((await read("return await page.title();")).value, "TAB-A");
    await page.evaluate(() => sessionStorage.setItem("repl-submits", "0"));
    const request = { effect: "mutate", request_id: "fixture-submit", code: `
      await page.goto(${JSON.stringify(pathToFileURL(files.a).href)}, { waitUntil: "domcontentloaded", timeout: 3500 });
      assert.ok(pages().includes(page));
      globalThis.submissions = 0;
      await page.locator("#name").fill("REPL", { timeout: 3500 });
      await page.evaluate(() => document.querySelector("#form").addEventListener("submit", () => {
        sessionStorage.setItem("repl-submits", String(Number(sessionStorage.getItem("repl-submits")) + 1));
      }));
      await page.getByRole("button", { name: "Submit" }).click({ timeout: 3500 });
      await expect(page.locator("#result")).toHaveText("Hello, REPL", { timeout: 3500 });
      submissions++;
      usePage(pages().find(p => p.url().endsWith("tab-b.html")));
      return { count: submissions, tab: await page.title() };
    ` };
    const [first, duplicate] = await Promise.all([task.run(request), task.run(request)]);
    assert.equal(first.status, "ok");
    assert.equal(first.request_id, "fixture-submit");
    assert.deepEqual(first.value, { count: 1, tab: "TAB-B" });
    assert.deepEqual(first.issues, []);
    assert.deepEqual(first, duplicate);
    assert.equal((await read("return submissions;")).value, 1);
    const asyncRequest = { effect: "read", request_id: "async-wait", wait_ms: 10, deadline_ms: 5000, code: "await new Promise(resolve => setTimeout(resolve, 300)); return 'async-ok';" };
    const running = await task.run(asyncRequest);
    assert.equal(running.status, "running");
    const queryAbort = new AbortController();
    const waiting = task.query({ request_id: "async-wait", wait_ms: 5000 }, queryAbort.signal);
    setTimeout(() => queryAbort.abort(), 20);
    assert.equal((await waiting).status, "running", "aborting query stops only the wait");
    const queried = await task.query({ request_id: "async-wait", wait_ms: 2000 });
    assert.equal(queried.status, "ok");
    assert.equal(queried.value, "async-ok");
    assert.equal((await read("return submissions;")).value, 1, "query never replays code");
    assert.equal((await read("return %")).status, "error");
    assert.equal((await read('throw new Error("expected")')).message, "expected");
    const screenshot = await tool.execute("screenshot", { effect: "read", code: 'usePage(pages().find(p => p.url().endsWith("tab-a.html"))); return await page.screenshot({ timeout: 2000 });' });
    assert.equal(screenshot.details.status, "ok", screenshot.content[0].text);
    assert.equal(screenshot.content[1].mimeType, "image/png");
    assert.equal((await read('return artifactPath("../outside");')).status, "error");
    assert.throws(() => task.run({ ...request, code: "return 0" }), /different script/);
    record("browser_js REPL: Playwright actions, switching, screenshots, state and concurrent replay", true, "");

    await delay(400);
    assert.equal((await read("return typeof submissions;")).value, "undefined");
    const slow = { effect: "read", request_id: "deadline", code: "while (true) {}" };
    const timeoutTask = new BrowserRepl({ ...opts, taskDir: mkdtempSync(join(taskDir, "timeout-")), deadlineMs: 2500 });
    try {
      const timedOut = await timeoutTask.run(slow);
      assert.equal(timedOut.status, "uncertain");
      assert.match(timedOut.message, /deadline/);
      assert.deepEqual(timedOut.recovery.cancellation, { source: "deadline", phase: "running" });
      assert.deepEqual(await timeoutTask.run(slow), timedOut);
    } finally {
      await timeoutTask.finish();
    }
    assert.equal(await page.locator("#result").innerText(), "Hello, REPL");
    assert.equal((await read("return await page.title();")).value, "TAB-A");
    const stopController = new AbortController();
    const stopTask = new BrowserRepl({ ...opts, taskDir: mkdtempSync(join(taskDir, "stop-")), signal: stopController.signal });
    const busy = stopTask.run({ ...slow, request_id: "stop" });
    setTimeout(() => stopController.abort(), 100);
    assert.match((await busy).message, /script stopped/);
    await stopTask.finish();
    await tool.execute("finish", { action: "finish" });
    assert.throws(() => read("return 42"), /finished/);
    record("browser_js idle, deadline, Stop and finish release threads, not user pages", true, "");

    const reopened = new BrowserRepl(opts);
    assert.deepEqual(await reopened.run(request), first);
    const journal = join(taskDir, "browser-receipts.jsonl");
    const start = readFileSync(journal, "utf8").trim().split("\n").map((line) => JSON.parse(line)).find((entry) => entry.id === request.request_id && !entry.result);
    // Simulate losing the final write after the page action really happened.
    const interrupted = mkdtempSync(join(taskDir, "interrupted-"));
    // Legacy entries had no phase: recovery must not guess whether execution began.
    delete start.phase;
    appendFileSync(join(interrupted, "browser-receipts.jsonl"), JSON.stringify(start) + "\n");
    const noFinal = new BrowserRepl({ ...opts, taskDir: interrupted });
    const recovered = await noFinal.run(request);
    assert.equal(recovered.status, "uncertain");
    assert.deepEqual(recovered.recovery.cancellation, { source: "transport_closed", phase: "running" });
    assert.equal(await page.evaluate(() => sessionStorage.getItem("repl-submits")), "1");
    await reopened.finish();
    await noFinal.finish();
    record("browser_js lost reply and incomplete journal never repeat a submitted action", true, "");
  } finally {
    await task.finish();
    rmSync(taskDir, { recursive: true, force: true });
  }
}

async function verifyRoutes(context, page, secondPage, { allowed, blocked }, rpc) {
  const seen = [];
  const filter = async (route) => {
    const url = new URL(route.request().url());
    seen.push(url.href);
    if (url.origin === blocked) await route.abort("blockedbyclient");
    else await route.continue();
  };
  await context.route("**/*", filter);
  try {
    await page.goto(`${allowed}/ok`);
    assert.equal(await page.evaluate(async (url) => (await fetch(url).then(() => "allowed", () => "blocked")), `${blocked}/xhr`), "blocked");
    await assert.rejects(secondPage.goto(`${blocked}/direct`), /ERR_BLOCKED_BY_CLIENT/);
    record("context.route blocks direct goto and page fetch, allows unlisted hosts", true, "");
    const expectedBlock = await page.goto(`${allowed}/redirect`).then(() => false, () => true);
    record("context.route also blocks a redirect into a listed host", expectedBlock, `destination=${page.url()}, route saw target=${seen.includes(`${blocked}/redirect-target`)}`);
    const ordinaryNavigation = await rpc("tabs.navigate", { id: "tab-1", url: `${blocked}/ordinary-navigation` });
    const shellRequestIntercepted = seen.includes(`${blocked}/ordinary-navigation`);
    record("context.route does not affect shell-initiated browsing in the shared context", ordinaryNavigation === "loaded" && !shellRequestIntercepted, `loadURL=${ordinaryNavigation}, route saw shell request=${shellRequestIntercepted}`);
  } finally {
    await context.unroute("**/*", filter);
  }
}

async function verifyIsolatedRoutes(agent, ordinary, { allowed, blocked }, rpc) {
  const navigate = (page, origin, path) => page.goto(`${origin}${path}`, { timeout: 5000 });
  assert.equal((await navigate(agent, allowed, "/fixture-account")).status(), 401);
  const signIn = await rpc("tabs.navigate", { id: "tab-1", url: `${allowed}/fixture-login` });
  assert.equal(signIn, "loaded");
  assert.equal((await navigate(agent, allowed, "/fixture-account")).status(), 200);
  assert.equal(await agent.locator("body").innerText(), "fixture account");
  assert.ok(!(await agent.evaluate(() => document.cookie)).includes("pibrowser_fixture_session"));
  record("Agent view shares ordinary browsing's HttpOnly session cookie without exporting it", true, "401 before sign-in; 200 after");

  const requestViaPage = (url) => agent.evaluate((url) => fetch(url).then((response) => `HTTP ${response.status}`, () => "blocked"), url);
  assert.equal(await requestViaPage(`${allowed}/allowed-fetch`), "HTTP 200");
  assert.equal(await requestViaPage(`${blocked}/agent-fetch`), "blocked");
  assert.equal(await requestViaPage(`${allowed}/redirect`), "blocked");
  await agent.evaluate((url) => {
    const frame = document.createElement("iframe");
    frame.src = url;
    document.body.appendChild(frame);
  }, `${blocked}/agent-frame`);
  const frameDeadline = Date.now() + 5000;
  while (Date.now() < frameDeadline) {
    const { blocked: cancellations } = await rpc("routes.evidence");
    if (cancellations.some(({ path }) => path === "/agent-frame")) break;
    await delay(25);
  }
  assert.equal(await agent.evaluate((url) => window.open(url) === null, `${blocked}/agent-popup`), true);
  await assert.rejects(navigate(agent, allowed, "/chain"), /ERR_BLOCKED_BY_CLIENT/);
  await assert.rejects(navigate(agent, blocked, "/agent-direct"), /ERR_BLOCKED_BY_CLIENT/);
  const { hits, blocked: cancellations } = await rpc("routes.evidence");
  for (const path of ["/agent-fetch", "/redirect-target", "/chain-target", "/agent-direct", "/agent-frame"]) {
    assert.ok(cancellations.some((request) => request.path === path), `no cancellation for ${path}`);
    assert.ok(!hits.some((request) => request.origin === blocked && request.path === path), `fixture received blocked request ${path}`);
  }
  assert.ok(hits.some((request) => request.origin === allowed && request.path === "/redirect-hop"));
  assert.ok(!hits.some((request) => request.path === "/agent-popup"));
  record("Agent HTTP gate blocks navigation, fetch, iframe and redirected destinations; shell denies popup creation", true, `${cancellations.length} cancellations, no blocked request reached fixture`);

  const manual = await rpc("tabs.navigate", { id: "tab-1", url: `${blocked}/ordinary-navigation` });
  assert.equal(manual, "loaded");
  assert.equal(await ordinary.locator("body").innerText(), "fixture");
  assert.equal(await ordinary.evaluate(async (url) => (await fetch(url)).status, `${blocked}/ordinary-fetch`), 200);
  assert.equal((await navigate(ordinary, allowed, "/chain")).status(), 200);
  assert.equal(ordinary.url(), `${blocked}/chain-target`);
  const afterNormal = await rpc("routes.evidence");
  assert.deepEqual(afterNormal.blocked, cancellations);
  record("Ordinary view is unaffected by the Agent policy in the same session", true, "shell navigation, fetch, and redirects still succeed");
}

async function verifyReplIsolation(debuggingPort, agentTab, { allowed, blocked }, rpc) {
  const { BrowserRepl } = await import("../../agent-core/dist/browser-repl.js");
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-repl-route-"));
  const repl = new BrowserRepl({ debuggingPort, taskDir, tabs: () => ({ tabs: [agentTab], activeTabId: agentTab.id }), deadlineMs: 8000 });
  try {
    const receipt = await repl.run({ effect: "read", code: `
      const account = await page.goto(${JSON.stringify(`${allowed}/fixture-account`)});
      const denied = await page.evaluate(url => fetch(url).then(() => false, () => true), ${JSON.stringify(`${blocked}/repl-fetch`)});
      return { status: account.status(), denied };
    ` });
    assert.equal(receipt.status, "ok", receipt.message);
    assert.deepEqual(receipt.value, { status: 200, denied: true });
    const evidence = await rpc("routes.evidence");
    assert.ok(evidence.blocked.some(({ path }) => path === "/repl-fetch"));
    assert.ok(!evidence.hits.some(({ path }) => path === "/repl-fetch"));
    record("Production REPL thread driving the dedicated target inherits the host's HTTP gate", true, "authenticated account readable, blocked fetch never reached fixture");
  } finally {
    await repl.finish();
    rmSync(taskDir, { recursive: true, force: true });
  }
}

process.parentPort.on("message", async (event) => {
  const msg = event.data;
  if (msg.type !== "init") return;
  const [port] = event.ports;
  try {
    await run(msg, connectRpc(port), port);
  } catch (error) {
    record("worker crashed", false, String(error?.stack ?? error));
    port.postMessage({ type: "done", results });
  }
});
