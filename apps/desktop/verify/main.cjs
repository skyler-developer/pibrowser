// Phase 2 verification: control Electron tabs with Playwright from a utility process over CDP.
//   cd apps/desktop && pnpm verify:cdp
//   pnpm verify:task-browser exercises the REPL over the production task transport.
//   pnpm verify:cdp --routes probes the ADR 0018 route-only policy; intentionally reports failure
//   when shared-context routing cannot isolate shell navigation or block redirected destinations.
//   pnpm verify:cdp --isolated-routes checks WebContents-scoped request blocking and shared cookies.
//
// What this exercises:
//   - the main process exposes Chromium remote debugging on a random loopback port
//   - the agent side (packages/browser-adapter) connects with chromium.connectOverCDP inside a
//     utility process and drives a specific tab without touching the others
//   - tab identity mapping (tab id <-> CDP target id) comes from the main process over a MessagePort
//   - a tab opened later by the main process is visible to the agent side
//
// This file is verification code, not the product's shell.

const { BrowserWindow, MessageChannelMain, WebContentsView, app, nativeTheme, utilityProcess } = require("electron");
const http = require("node:http");
const { mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { removeProfile } = require("./cleanup-profile.cjs");

const VERIFY_ROUTES = process.argv.includes("--routes");
const VERIFY_ISOLATED_ROUTES = process.argv.includes("--isolated-routes");
if (VERIFY_ROUTES && VERIFY_ISOLATED_ROUTES) throw new Error("Run the shared and isolated route probes separately.");
const profile = VERIFY_ISOLATED_ROUTES ? mkdtempSync(path.join(tmpdir(), "pibrowser-isolated-routes-")) : undefined;
if (profile) app.setPath("userData", profile);

function exit(code) {
  if (profile) {
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    void removeProfile(profile).finally(() => app.exit(code));
  } else app.exit(code);
}
const WORKER = path.resolve(__dirname, "../../../packages/browser-adapter/verify/cdp-worker.mjs");
const PAGE_A = path.join(__dirname, "pages/tab-a.html");
const PAGE_B = path.join(__dirname, "pages/tab-b.html");
const WATCHDOG_MS = 60_000;

function freeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function main() {
  if (process.argv.includes("--repl")) throw new Error("Run pnpm verify:task-browser for the production browser REPL.");
  const debuggingPort = await freeLoopbackPort();
  let routeServer;
  let routeFixture;
  const hits = [];
  if (VERIFY_ROUTES || VERIFY_ISOLATED_ROUTES) {
    routeServer = http.createServer((req, res) => {
      const url = new URL(req.url, `http://${req.headers.host}`);
      hits.push({ origin: url.origin, path: url.pathname });
      const headers = { "content-type": "text/plain", "access-control-allow-origin": "*", "cache-control": "no-store" };
      switch (url.pathname) {
        case "/redirect":
          res.writeHead(302, { location: `${routeFixture.blocked}/redirect-target` }).end();
          break;
        case "/chain":
          res.writeHead(302, { location: "/redirect-hop" }).end();
          break;
        case "/redirect-hop":
          res.writeHead(307, { location: `${routeFixture.blocked}/chain-target` }).end();
          break;
        case "/fixture-login":
          res.writeHead(200, { ...headers, "set-cookie": "pibrowser_fixture_session=present; HttpOnly; SameSite=Lax; Path=/" }).end("signed in");
          break;
        case "/fixture-account": {
          const signedIn = req.headers.cookie?.split(/;\s*/).includes("pibrowser_fixture_session=present");
          res.writeHead(signedIn ? 200 : 401, headers).end(signedIn ? "fixture account" : "signed out");
          break;
        }
        default:
          res.writeHead(200, headers).end("fixture");
      }
    });
    await new Promise((resolve, reject) => {
      routeServer.once("error", reject);
      routeServer.listen(0, "127.0.0.1", resolve);
    });
    const port = routeServer.address().port;
    routeFixture = { allowed: `http://127.0.0.1:${port}`, blocked: `http://localhost:${port}` };
  }
  // Must be set before the app is ready.
  app.commandLine.appendSwitch("remote-debugging-port", String(debuggingPort));
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
  await app.whenReady();

  const win = new BrowserWindow({ width: 900, height: 600, title: "PI 浏览器 CDP spike" });
  const tabs = new Map();
  const agentContents = new Set();
  const blockedRequests = [];
  let seq = 0;

  async function targetIdOf(webContents) {
    // Identity only: a short-lived debugger session gives the CDP target id of this WebContents.
    const { debugger: dbg } = webContents;
    dbg.attach("1.3");
    try {
      const { targetInfo } = await dbg.sendCommand("Target.getTargetInfo");
      return targetInfo.targetId;
    } finally {
      dbg.detach();
    }
  }

  async function createTab(file, agentOnly = false) {
    const id = `tab-${++seq}`;
    // Both kinds of pages use the same browser partition (and its cookie jar) in the isolated test.
    const view = new WebContentsView({ webPreferences: VERIFY_ISOLATED_ROUTES ? { partition: "persist:pibrowser-isolated-routes" } : {} });
    if (agentOnly) {
      const contentsId = view.webContents.id;
      agentContents.add(contentsId);
      view.webContents.once("destroyed", () => agentContents.delete(contentsId));
      // A just-opened popup would have no registered owner when its first request starts.
      view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    }
    win.contentView.addChildView(view);
    view.setBounds(win.getContentBounds());
    view.webContents.loadFile(file);
    await new Promise((resolve) => view.webContents.once("did-finish-load", resolve));
    const info = {
      id,
      targetId: await targetIdOf(view.webContents),
      url: view.webContents.getURL(),
      title: view.webContents.getTitle(),
    };
    tabs.set(id, { view, info });
    activeTab = id;
    return info;
  }

  let activeTab = null;
  function activate(id) {
    activeTab = id;
    for (const [tabId, { view }] of tabs) view.setVisible(tabId === id);
  }

  function listTabs() {
    return [...tabs.values()].map((t) => ({ ...t.info, active: t.info.id === activeTab }));
  }

  const a = await createTab(PAGE_A);
  const b = await createTab(PAGE_B);
  activate(a.id);
  let agentTab;
  const routeSession = tabs.get(a.id).view.webContents.session;
  if (VERIFY_ISOLATED_ROUTES) {
    const blockedHostname = new URL(routeFixture.blocked).hostname;
    routeSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (details, callback) => {
      const url = new URL(details.url);
      const cancel = agentContents.has(details.webContentsId) && url.hostname === blockedHostname;
      if (cancel) blockedRequests.push({ path: url.pathname, resourceType: details.resourceType });
      callback({ cancel });
    });
    // Attach the policy before creating/loading the agent page; its first HTTP request must be covered.
    agentTab = await createTab(PAGE_A, true);
    activate(a.id);
  }

  const child = utilityProcess.fork(WORKER, [], { stdio: "pipe" });
  child.stdout.on("data", (d) => process.stdout.write(`[worker] ${d}`));
  child.stderr.on("data", (d) => process.stderr.write(`[worker] ${d}`));

  const { port1, port2 } = new MessageChannelMain();
  let finished = false;
  port1.on("message", async (event) => {
    const msg = event.data;
    if (msg.type === "done") {
      finished = true;
      console.log(`[main] worker pid=${child.pid} node=${process.versions.node} electron=${process.versions.electron}`);
      console.log(`[main] debugging port=${debuggingPort}`);
      for (const r of msg.results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}  ${r.detail}`);
      const failed = msg.results.filter((r) => !r.ok).length;
      console.log(`[main] ${msg.results.length - failed}/${msg.results.length} checks passed`);
      clearTimeout(watchdog);
      routeServer?.close();
      if (VERIFY_ISOLATED_ROUTES) {
        for (const { view } of tabs.values()) view.webContents.close();
        routeSession.webRequest.onBeforeRequest(null);
      }
      exit(failed ? 1 : 0);
      return;
    }
    if (msg.type === "rpc") {
      try {
        let result;
        if (msg.method === "tabs.list") result = listTabs();
        else if (msg.method === "tabs.activate") result = void activate(msg.params.id);
        else if (VERIFY_ISOLATED_ROUTES && msg.method === "routes.evidence") result = { hits: [...hits], blocked: [...blockedRequests] };
        else if ((VERIFY_ROUTES || VERIFY_ISOLATED_ROUTES) && msg.method === "tabs.navigate") {
          result = await tabs.get(msg.params.id).view.webContents.loadURL(msg.params.url).then(() => "loaded", (error) => error.code);
        } else if (msg.method === "tabs.create") {
          result = await createTab(msg.params.file);
          activate(result.id);
        } else throw new Error(`unknown method ${msg.method}`);
        port1.postMessage({ type: "rpc-result", id: msg.id, ok: true, result });
      } catch (error) {
        port1.postMessage({ type: "rpc-result", id: msg.id, ok: false, error: String(error) });
      }
    }
  });
  port1.start();

  const watchdog = setTimeout(() => {
    console.error(`[main] watchdog: no result after ${WATCHDOG_MS} ms`);
    exit(3);
  }, WATCHDOG_MS);

  child.postMessage({ type: "init", debuggingPort, verifyRoutes: VERIFY_ROUTES, agentTab, routeFixture, files: { a: PAGE_A, b: PAGE_B }, dark: nativeTheme.shouldUseDarkColors, reducedMotion: nativeTheme.shouldUseReducedMotion ?? false }, [port2]);
  // A worker that dies before reporting (e.g. a syntax error at load) must fail fast, not hit the watchdog.
  child.on("exit", (code) => {
    if (finished) return;
    console.error(`[main] worker exited early with code ${code}`);
    clearTimeout(watchdog);
    exit(4);
  });
  console.log(`[main] worker started, pid=${child.pid}`);
}

main().catch((error) => {
  console.error(error);
  exit(2);
});
