// Phase 2 verification, agent side: runs inside an Electron utility process and drives tabs over CDP.
// Started by apps/desktop/verify/main.cjs; not meant to be run directly.
//
// Protocol with the main process (MessagePort):
//   main -> worker  { type: "init", debuggingPort, files }
//   worker -> main  { type: "rpc", id, method, params }      methods: tabs.list | tabs.activate | tabs.create
//   main -> worker  { type: "rpc-result", id, ok, result | error }
//   worker -> main  { type: "done", results: [{ name, ok, detail }] }

import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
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
  // checks (rAF-driven "stable"); the adapter grants it per agent-resolvable tab for actions that need
  // it (pageForAction, gated by the tab registry), never blanket, so mirror that here for the tabs under test.
  for (const page of [a, b]) {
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

  if (msg.verifyRoutes) await verifyRoutes(context, a, b, msg.routeFixture, rpc);
  if (msg.agentTab) {
    const agentPage = await pageByTargetId(context, msg.agentTab.targetId);
    assert.ok(agentPage && agentPage !== a, "The shell must provide a separate Agent CDP target.");
    await verifyIsolatedRoutes(agentPage, a, msg.routeFixture, rpc);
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
