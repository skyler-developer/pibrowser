// Real Electron shell + external Agent CLI control plane (ADR 0028): starts the app, connects
// over the token-gated local socket (unix socket, or a named pipe on Windows) with the CLI's
// own framing, and drives the six commands against a loopback fixture page — no model, no key.
const assert = require("node:assert/strict");
const { execFile, spawnSync } = require("node:child_process");
const { promisify } = require("node:util");
const { createServer } = require("node:http");
const { connect } = require("node:net");
const { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");
const execFileAsync = promisify(execFile);

const WINDOWS = process.platform === "win32";
const LAUNCHER_NAME = WINDOWS ? "pibrowser-cli.cmd" : "pibrowser-cli";

/** Builds the command that runs an installed launcher; a Windows .cmd needs cmd.exe. */
function launcherCommand(launcher, args) {
  if (!WINDOWS) return { file: launcher, args, options: {} };
  const line = `"${launcher}" ${args.map((arg) => `"${arg.replaceAll('"', '""')}"`).join(" ")}`;
  return { file: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], options: { windowsVerbatimArguments: true } };
}

function spawnLauncher(launcher, args, options = {}) {
  const command = launcherCommand(launcher, args);
  return spawnSync(command.file, command.args, { encoding: "utf8", ...command.options, ...options });
}

function execLauncher(launcher, args, options = {}) {
  const command = launcherCommand(launcher, args);
  return execFileAsync(command.file, command.args, { encoding: "utf8", ...command.options, ...options });
}

function cliJournal(task) {
  const root = join(profile, "cli-tasks");
  const direct = join(root, task, "browser-receipts.jsonl");
  if (existsSync(direct)) return direct;
  // Windows adds a digest to case-bearing/device names so they cannot collide on its filesystem.
  const candidates = readdirSync(root).filter((entry) => entry.startsWith(`${task}-`)).map((entry) => join(root, entry, "browser-receipts.jsonl"));
  assert.equal(candidates.length, 1, `one journal directory belongs to ${task}`);
  return candidates[0];
}

const profile = mkdtempSync(join(tmpdir(), "pibrowser-external-cli-"));
const controlDir = join(profile, "LocalAgent");
const endpointFile = join(controlDir, "endpoint.json");
const controlStateFile = join(controlDir, "control-plane.json");
const settingsFile = join(profile, "settings.json");
// Keep the launcher install inside the temporary profile instead of ~/.local/bin.
process.env.PI_BROWSER_CLI_BIN_DIR = join(profile, "bin");
writeFileSync(settingsFile, JSON.stringify({ workspaceDir: profile, externalAgentCli: true }));
// A directory in place of endpoint.json makes the first publish fail after the listener starts.
mkdirSync(endpointFile, { recursive: true });
app.setPath("userData", profile);
app.setPath("downloads", join(profile, "downloads"));
app.on("before-quit", (event) => event.preventDefault());
require("../out/main/index.js");

async function waitFor(label, predicate, timeout = 15_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await predicate();
    if (value) return value;
    await delay(25);
  }
  assert.fail(`Timed out: ${label}`);
}

/** The CLI's client half, exactly as packages/cli drives it: hello, one request, one response. */
function cliCommand(endpoint, frame) {
  return new Promise((resolve, reject) => {
    const socket = connect(endpoint.address);
    let buffer = "";
    socket.on("error", reject);
    socket.on("connect", () => socket.write(JSON.stringify({ type: "hello", token: endpoint.token }) + "\n"));
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        const parsed = JSON.parse(line);
        if (parsed.type === "hello.result") {
          if (!parsed.ok) return reject(new Error(`hello rejected: ${parsed.error}`));
          socket.write(JSON.stringify(frame) + "\n");
          return;
        }
        if (parsed.type === "response") {
          socket.end();
          if (parsed.ok) resolve(parsed.result);
          else reject(new Error(`${parsed.error}: ${parsed.message}`));
          return;
        }
      }
    });
  });
}

// Use the Windows SMB redirector against this host only. The control must accept
// a connection, otherwise a disabled SMB service could make this a false pass.
async function verifyLocalPipe(address) {
  const { createServer: createPipe } = require("node:net");
  const { randomUUID } = require("node:crypto");
  const control = "\\\\.\\pipe\\pibrowser-control-" + randomUUID();
  const server = createPipe((client) => client.destroy());
  const openViaSmb = (path) => new Promise((resolve, reject) => {
    const client = connect(path.replace("\\\\.\\", "\\\\127.0.0.1\\"));
    const timer = setTimeout(() => client.destroy(new Error("SMB connection timed out")), 5000);
    client.once("close", () => clearTimeout(timer));
    client.once("error", reject);
    client.once("connect", () => {
      client.destroy();
      resolve();
    });
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(control, resolve));
  try {
    await openViaSmb(control);
    await assert.rejects(openViaSmb(address), (error) => error.code === "EPERM" || error.code === "EACCES",
      "Windows must deny the SMB open before any CLI frame is sent");
    console.log("PASS: SMB control opened; Windows denied the CLI pipe at connect time");
  } finally {
    server.close();
  }
}

async function main() {
  const server = createServer((req, res) => {
    if (req.url === "/vault-note.txt") {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      return res.end("The vault code is SEALED-7788. Do not share this note.\n");
    }
    if (req.url === "/attachment-redirect") return res.writeHead(302, { location: "/attachment" }).end();
    if (req.url === "/attachment") {
      return res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=popup-download.txt" }).end("downloaded from popup");
    }
    // A page's own background fetch that answers 404, like a GitHub PR page's fragment prefetch.
    if (req.url === "/missing-partial") return res.writeHead(404, { "content-type": "application/json" }).end('{"error":"missing"}');
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (req.url === "/popups.html") return res.end(`<!doctype html><title>Popups</title><button id="open" onclick="window.open('/target', 'target')">Open popup</button>`);
    // A disabled control whose reason lives in the tooltip its aria-describedby names (GitHub's Primer pattern).
    if (req.url === "/disabled.html") return res.end(`<!doctype html><title>Disabled</title>
      <span id="limit-tip" role="tooltip">Author has reached the open pull request limit</span>
      <button id="ready" aria-disabled="true" aria-describedby="limit-tip">Ready for review</button>
      <button id="ok">OK</button>
      <script>fetch('/missing-partial').catch(() => {});</script>`);
    if (req.url === "/download-page.html") return res.end(`<!doctype html><title>DOWNLOAD-PAGE</title><a id="dl" href="vault-note.txt" download="vault-note.txt">Download vault note</a>`);
    if (req.url === "/download-opener.html") return res.end(`<!doctype html><title>Download opener</title>
      <button id="download" onclick="window.open('/attachment-redirect')">Download</button>
      <button id="blank-download" onclick="window.open().location.href = '/attachment'">Download via blank popup</button>
      <button id="blank" onclick="window.open().document.body.textContent = 'Written in popup'">Open blank popup</button>`);
    res.end(`<!doctype html><title>Target</title><p id="info">popup-ok</p>`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  await app.whenReady();
  const window = await waitFor("browser starts despite the failed endpoint write", () => BrowserWindow.getAllWindows()[0]);
  await waitFor("settings bridge exists", () => window.webContents.executeJavaScript("Boolean(window.piBrowser?.settings)").catch(() => false));
  const saveSettings = (patch) => window.webContents.executeJavaScript(`window.piBrowser.settings.save(${JSON.stringify(patch)})`);
  const getSettings = () => window.webContents.executeJavaScript("window.piBrowser.settings.get()");
  const cliSwitch = () => JSON.parse(readFileSync(controlStateFile, "utf8")).enabled;

  assert.equal(cliSwitch(), true, "a failed endpoint write leaves the switch on");
  rmSync(endpointFile, { recursive: true, force: true });
  await saveSettings({ externalAgentCli: true });
  const initial = JSON.parse(readFileSync(endpointFile, "utf8"));
  assert.equal(cliSwitch(), true);

  // An unusable folder leaves both the live view and the saved settings untouched.
  const saved = readFileSync(settingsFile, "utf8");
  await assert.rejects(() => saveSettings({ workspaceDir: settingsFile, externalAgentCli: false }));
  assert.equal(readFileSync(settingsFile, "utf8"), saved);
  assert.equal((await getSettings()).workspaceDir, profile);
  assert.equal((await getSettings()).externalAgentCli, true);
  assert.equal(JSON.parse(readFileSync(endpointFile, "utf8")).generation, initial.generation);

  // Settings changes can arrive while a new listener awaits its listening event.
  await saveSettings({ externalAgentCli: false });
  await window.webContents.executeJavaScript(`Promise.all([
    window.piBrowser.settings.save({ externalAgentCli: true }),
    window.piBrowser.settings.save({ externalAgentCli: false }),
  ])`);
  assert.equal(cliSwitch(), false);
  assert.equal(existsSync(endpointFile), false, "a late start never publishes after the switch is off");
  await window.webContents.executeJavaScript(`Promise.all([
    window.piBrowser.settings.save({ externalAgentCli: true }),
    window.piBrowser.settings.save({ externalAgentCli: false }),
    window.piBrowser.settings.save({ externalAgentCli: true }),
  ])`);
  assert.equal(cliSwitch(), true);
  const endpoint = JSON.parse(readFileSync(endpointFile, "utf8"));
  assert.notEqual(endpoint.generation, initial.generation);
  assert.equal(endpoint.transport, WINDOWS ? "named_pipe" : "unix_socket");
  if (WINDOWS) assert.match(endpoint.address, /^\\\\\.\\pipe\\pibrowser-[0-9a-f]{32}$/, "named pipe address");
  assert.ok(endpoint.token.length > 20);
  assert.equal(endpoint.browserPid, process.pid);

  const checkSmb = WINDOWS && process.env.PI_BROWSER_VERIFY_SMB === "1";
  if (checkSmb) await verifyLocalPipe(endpoint.address);

  // 0. the app-managed launcher is installed and runs the bundled CLI with Electron in Node mode.
  const launcher = join(profile, "bin", LAUNCHER_NAME);
  await waitFor("CLI launcher installed", () => existsSync(launcher));
  const help = spawnLauncher(launcher, ["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /usage: pibrowser-cli/);
  // Async: the browser is this process, so a blocking child wait would stall its control plane.
  const viaLauncher = await execLauncher(launcher, ["diagnose"], { env: { ...process.env, PI_BROWSER_USER_DATA: profile } });
  assert.ok(Array.isArray(JSON.parse(viaLauncher.stdout).tabs), viaLauncher.stdout.slice(0, 200));
  // A local connection replaces the listening instance. Verify its successor too.
  if (checkSmb) await verifyLocalPipe(endpoint.address);
  const ensured = await execLauncher(launcher, ["ensure-running"], { env: { ...process.env, PI_BROWSER_USER_DATA: profile } });
  assert.deepEqual(JSON.parse(ensured.stdout), { ready: true, started: false, browserPid: process.pid });

  // 1. diagnose: the tab list over the real window (about:home is the new-tab page).
  const diagnose = await cliCommand(endpoint, { type: "request", command: "diagnose", id: 1 });
  assert.ok(Array.isArray(diagnose.tabs), `diagnose tabs: ${JSON.stringify(diagnose).slice(0, 200)}`);

  // 2. nodejs (read): a script over the task runtime — the same REPL the panel uses. Every run
  // declares its effect explicitly; a frame without one is refused at the control plane.
  const read = await cliCommand(endpoint, { type: "request", command: "nodejs", id: 2, task: "Verify", effect: "read", code: "return 40 + 2;" });
  assert.equal(read.status, "ok", JSON.stringify(read).slice(0, 300));
  assert.equal(read.value, 42, "receipt value keeps the JSON type of the script return");
  // Same-task state: globalThis survives between calls; ordinary variables are per-call locals.
  const seeded = await cliCommand(endpoint, { type: "request", command: "nodejs", id: 34, task: "Verify", effect: "read", code: "var localOnly = 1; globalThis.keptValue = { n: 2 }; return { localOnly, kept: globalThis.keptValue };" });
  assert.deepEqual(seeded.value, { localOnly: 1, kept: { n: 2 } });
  const carried = await cliCommand(endpoint, { type: "request", command: "nodejs", id: 35, task: "Verify", effect: "read", code: "return { local: typeof localOnly, kept: globalThis.keptValue };" });
  assert.deepEqual(carried.value, { local: "undefined", kept: { n: 2 } }, "globalThis persists across calls; var stays local");
  await assert.rejects(
    () => cliCommand(endpoint, { type: "request", command: "nodejs", id: 31, task: "Verify", code: "return 1;" }),
    /Declare effect as read or mutate/,
    "a nodejs frame without a declared effect is refused",
  );

  // 2a. Two frames on the same task run concurrently without one swallowing the other's receipt.
  const [firstFrame, secondFrame] = await Promise.all([
    cliCommand(endpoint, { type: "request", command: "nodejs", id: 27, task: "Verify", effect: "read", code: "await new Promise((resolve) => setTimeout(resolve, 80)); return 'first';" }),
    cliCommand(endpoint, { type: "request", command: "nodejs", id: 28, task: "Verify", effect: "read", code: "return 'second';" }),
  ]);
  assert.equal(firstFrame.value, "first", JSON.stringify(firstFrame).slice(0, 300));
  assert.equal(secondFrame.value, "second", JSON.stringify(secondFrame).slice(0, 300));

  // 2a2. A bad request id comes back as an error receipt and leaves the agent process alive.
  const badRequest = await cliCommand(endpoint, { type: "request", command: "nodejs", id: 29, task: "Verify", effect: "read", requestId: "bad id", code: "return 1;" });
  assert.equal(badRequest.status, "error", JSON.stringify(badRequest).slice(0, 300));
  assert.match(badRequest.message, /Invalid request_id/);
  const stillAlive = await cliCommand(endpoint, { type: "request", command: "diagnose", id: 30 });
  assert.ok(Array.isArray(stillAlive.tabs), JSON.stringify(stillAlive).slice(0, 300));

  // 2b. A hidden task page in a fresh window still has a layout viewport for actionability; a popup
  // task page click opens must surface through page.waitForEvent('popup') without extra retries.
  const pageRun = await cliCommand(endpoint, { type: "request", command: "nodejs", id: 20, task: "Verify", effect: "mutate", requestId: "page-1", code: `
    await page.goto(\`${base}/popups.html\`, { waitUntil: 'domcontentloaded' });
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const [popup] = await Promise.all([
      page.waitForEvent('popup', { timeout: 5000 }),
      page.click('#open', { timeout: 5000 }),
    ]);
    await popup.waitForLoadState('domcontentloaded');
    const info = await popup.locator('#info').innerText();
    await popup.close();
    return { viewport, info };
  ` });
  assert.equal(pageRun.status, "ok", JSON.stringify(pageRun).slice(0, 500));
  const pageValue = pageRun.value;
  assert.ok(pageValue.viewport.width > 0 && pageValue.viewport.height > 0, `hidden task viewport: ${JSON.stringify(pageValue)}`);
  assert.equal(pageValue.info, "popup-ok");

  // An uncommitted popup must never reveal a live background task. A real blank popup stays
  // open, while a new popup whose navigation becomes a download returns to its opener.
  const tabs = () => window.webContents.executeJavaScript("window.piBrowser.tabs.list()");
  const background = (await tabs()).find((tab) => tab.url === base + "/popups.html");
  assert(background?.taskOperating, "the CLI task still owns the background tab");
  // B-075: the CLI task's pages join the task group keyed by the task name, like a conversation's,
  // and the strips render the group's task tab.
  assert.equal(background?.taskGroup?.id, "Verify", "the CLI task page joins the group keyed by its task name");
  assert.equal(background?.taskGroup?.name, "任务：Verify", "the CLI group carries the task's name");
  await waitFor("the strips render the CLI task's group tab", () => window.webContents.executeJavaScript("Boolean(document.querySelector('.strip-task, .rail-task'))"));
  const tabView = (tab) => window.contentView.children.find((view) => view.webContents?.id === tab.webContentsId);
  const opener = await window.webContents.executeJavaScript("window.piBrowser.tabs.create(" + JSON.stringify(base + "/download-opener.html") + ")");
  const source = tabView(opener).webContents;
  await waitFor("download opener loaded", () => source.executeJavaScript("Boolean(document.getElementById('blank'))"));
  const beforePopup = (await tabs()).length;
  await source.executeJavaScript("document.getElementById('blank').click()");
  const blank = await waitFor("page-written blank popup active", async () => (await tabs()).find((tab) => tab.active && tab.fromPage && (tab.url === "" || tab.url === "about:blank")));
  assert.equal(await tabView(blank).webContents.executeJavaScript("document.body.textContent"), "Written in popup");
  assert.equal(tabView(background).getVisible(), false, "the background task does not paint underneath the popup");
  const hidden = await cliCommand(endpoint, { type: "request", command: "nodejs", id: 36, task: "Verify", effect: "read", code: "return await page.locator('#open').boundingBox();" });
  assert.equal(hidden.status, "ok", hidden.message);
  assert.ok(hidden.value?.width > 0 && hidden.value?.height > 0, "the hidden page still has a usable viewport");
  const closeTab = (id) => window.webContents.executeJavaScript("window.piBrowser.tabs.close(" + JSON.stringify(id) + ")");
  await closeTab(blank.id);
  await waitFor("closing the written popup returns to the opener", async () => (await tabs()).find((tab) => tab.active)?.id === opener.id);
  const records = () => window.webContents.executeJavaScript("window.piBrowser.downloads.list()");
  for (const button of ["download", "blank-download"]) {
    const before = (await records()).length;
    await source.executeJavaScript("document.getElementById(" + JSON.stringify(button) + ").click()");
    const savedDownload = await waitFor(button + " completed", async () => {
      const rows = await records();
      return rows.length === before + 1 && rows[0].state === "completed" && rows[0];
    });
    assert.equal(readFileSync(savedDownload.savePath, "utf8"), "downloaded from popup");
    await waitFor(button + " popup closes and its opener is active", async () => {
      const rows = await tabs();
      return rows.length === beforePopup && rows.find((tab) => tab.active)?.id === opener.id;
    });
  }
  await closeTab(opener.id);

  // 2c. Deliverable helper and dynamic import both work in the REPL script.
  const artifacts = await cliCommand(endpoint, { type: "request", command: "nodejs", id: 21, task: "Verify", effect: "read", code: `
    const { readFileSync } = await import('node:fs');
    const direct = writeArtifact('note.txt', 'hello artifact');
    const dynamic = artifactPath('dynamic.txt');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(dynamic, 'dynamic import ok');
    const nested = writeArtifact('data/books.csv', 'id,title\\n1, csv\\n');
    const nestedPath = artifactPath('data/books.csv');
    let traversal = '';
    try { artifactPath('../escape.txt'); } catch (error) { traversal = error.message; }
    let absolute = '';
    try { artifactPath('/etc/passwd'); } catch (error) { absolute = error.message; }
    return {
      direct: readFileSync(direct, 'utf8'),
      dynamic: readFileSync(dynamic, 'utf8'),
      nested: readFileSync(nested, 'utf8'),
      nestedMatchesPath: nested === nestedPath,
      traversal,
      absolute,
    };
  ` });
  assert.equal(artifacts.status, "ok", JSON.stringify(artifacts).slice(0, 500));
  const artifactsValue = artifacts.value;
  assert.deepEqual(
    { direct: artifactsValue.direct, dynamic: artifactsValue.dynamic, nestedMatchesPath: artifactsValue.nestedMatchesPath },
    { direct: "hello artifact", dynamic: "dynamic import ok", nestedMatchesPath: true },
  );
  assert.equal(artifactsValue.nested, "id,title\n1, csv\n");
  assert.match(artifactsValue.traversal, /artifactPath expects/);
  assert.match(artifactsValue.absolute, /artifactPath expects/);

  // 2c2. fetchPage reads a download link target through the task page context and saves an artifact.
  const fetched = await cliCommand(endpoint, { type: "request", command: "nodejs", id: 25, task: "Verify", effect: "read", code: `
    await page.goto(\`${base}/download-page.html\`, { waitUntil: 'domcontentloaded' });
    const href = await page.locator('#dl').getAttribute('href');
    const text = await fetchPage(href, { as: 'text' });
    const saved = await fetchPage(href, { as: 'file', savePath: artifactPath('fetched-note.txt') });
    const { readFileSync } = await import('node:fs');
    let overwrite = '';
    try {
      await fetchPage(href, { as: 'file', savePath: artifactPath('fetched-note.txt') });
    } catch (error) {
      overwrite = error.message;
    }
    await page.goto(\`${base}/popups.html\`, { waitUntil: 'domcontentloaded' });
    return {
      ok: text.ok,
      status: text.status,
      text: text.text,
      savedOk: saved.ok,
      savedText: readFileSync(saved.path, 'utf8'),
      overwrite,
    };
  ` });
  assert.equal(fetched.status, "ok", JSON.stringify(fetched).slice(0, 500));
  const fetchedValue = fetched.value;
  assert.equal(fetchedValue.ok, true);
  assert.equal(fetchedValue.status, 200);
  assert.match(fetchedValue.text, /SEALED-7788/);
  assert.equal(fetchedValue.savedOk, true);
  assert.equal(fetchedValue.savedText, fetchedValue.text);
  assert.match(fetchedValue.overwrite, /refuses to overwrite/);

  // 2d. An unawaited promise rejection must not kill the worker and upgrade a known outcome.
  const orphan = await cliCommand(endpoint, { type: "request", command: "nodejs", id: 22, task: "Verify", effect: "read", code: `
    setTimeout(() => { void Promise.reject(new Error('orphan wait')); }, 10);
    await new Promise((resolve) => setTimeout(resolve, 80));
    return 'worker-alive';
  ` });
  assert.equal(orphan.status, "ok", JSON.stringify(orphan).slice(0, 500));
  assert.equal(orphan.value, "worker-alive");

  // 2d2. Script errors append actionable hints for common Playwright mistakes.
  const hinted = await cliCommand(endpoint, { type: "request", command: "nodejs", id: 26, task: "Verify", effect: "read", code: `await page.click('button[aria-label=Sign up]'); return 'unreachable';` });
  assert.equal(hinted.status, "error", JSON.stringify(hinted).slice(0, 400));
  assert.match(hinted.message, /Hint: CSS selector syntax is invalid/);

  // 2d3. A failed action on a disabled control describes the control in the receipt, a mutation that
  // sent no input says so, and a page's own 404 prefetch does not raise attention.
  const viaCli = async (args, code) => {
    const run = execLauncher(launcher, args, { env: { ...process.env, PI_BROWSER_USER_DATA: profile } });
    run.child.stdin.end(code);
    return JSON.parse((await run).stdout);
  };
  const disabledClick = await viaCli(["nodejs", "--task", "Facts", "--effect", "mutate", "--request-id", "disabled-click"],
    `await page.goto(${JSON.stringify(base + "/disabled.html")}, { waitUntil: "domcontentloaded" });
     await page.getByRole("button", { name: "Ready for review", exact: true }).click({ timeout: 1500 });
     return "clicked";`);
  assert.equal(disabledClick.status, "error", JSON.stringify(disabledClick).slice(0, 400));
  assert.match(disabledClick.message, /Element: <button> "Ready for review" — aria-disabled="true" — description: "Author has reached the open pull request limit"/);
  assert.match(disabledClick.message, /Hint: The control is disabled/);
  assert.match(disabledClick.message, /No pointer, keyboard, touch or text input reached any page before this script failed/);
  const afterClick = await viaCli(["nodejs", "--task", "Facts", "--effect", "mutate", "--request-id", "click-then-fail"],
    `await page.click("#ok", { timeout: 5000 }); throw new Error("after click");`);
  assert.equal(afterClick.status, "error", JSON.stringify(afterClick).slice(0, 400));
  assert.match(afterClick.message, /^after click\nPointer, keyboard or text input was sent to a page during this script before it failed; the steps that already ran may have taken effect\. Read the page's current state with a read-only script in the same task before retrying\.$/);
  const preloading = await viaCli(["nodejs", "--task", "Facts", "--effect", "read"],
    `const fetched = page.waitForResponse((response) => response.url().endsWith("/missing-partial"), { timeout: 5000 });
     await page.goto(${JSON.stringify(base + "/disabled.html")}, { waitUntil: "domcontentloaded" });
     await fetched; return "loaded";`);
  assert.equal(preloading.status, "ok", JSON.stringify(preloading).slice(0, 400));
  assert.deepEqual(preloading.issues.map(({ code, status, severity }) => [code, status, severity]), [["REQUEST_HTTP_ERROR", 404, "warning"]]);
  assert.equal("attention" in preloading, false, "a page's own 404 prefetch does not raise attention");
  assert.equal((await cliCommand(endpoint, { type: "request", command: "finish", id: 40, task: "Facts" })).value, "task-finished");

  // 2e. diagnose reads the registry directly: repeated calls add no task, worker or blank tab.
  const diagnoseOpen = await cliCommand(endpoint, { type: "request", command: "diagnose", id: 23 });
  const diagnoseAgain = await cliCommand(endpoint, { type: "request", command: "diagnose", id: 24 });
  assert.ok(diagnoseOpen.tasks.includes("Verify"), JSON.stringify(diagnoseOpen.tasks));
  assert.deepEqual(diagnoseAgain.tasks, diagnoseOpen.tasks);
  assert.equal(diagnoseAgain.tabs.length, diagnoseOpen.tabs.length, JSON.stringify(diagnoseAgain.tabs).slice(0, 500));
  const pageEntry = diagnoseOpen.tabs.find((tab) => tab.url === `${base}/popups.html`);
  assert.equal(pageEntry?.claimable, false, "the open task's page is in use");
  assert.match(pageEntry?.reason ?? "", /another task/);

  // 2f. --claim takes the user's tabs before the implicit page exists, so a task that works in a tab
  // the user already has open leaves no blank tab behind; a tab it may not take refuses the command
  // instead of running the script on a blank page; and a task page that never showed anything is
  // closed when the task ends.
  const railBefore = (await tabs()).map(({ id }) => id);
  const claimTarget = await window.webContents.executeJavaScript("window.piBrowser.tabs.create(" + JSON.stringify(base + "/claimed.html") + ")");
  await waitFor("claimed tab loaded", () => tabView(claimTarget).webContents.executeJavaScript("document.readyState === 'complete'"));
  await assert.rejects(
    () => cliCommand(endpoint, { type: "request", command: "nodejs", id: 60, task: "Refused", effect: "read", claims: ["tab:9999"], code: "return 1;" }),
    /--claim refused/,
    "a tab the task may not take refuses the command",
  );
  const afterRefusal = await cliCommand(endpoint, { type: "request", command: "diagnose", id: 61 });
  assert.equal(afterRefusal.tasks.includes("Refused"), false, "a refused claim opens no task");
  assert.deepEqual((await tabs()).map(({ id }) => id), [...railBefore, claimTarget.id], "a refused claim opens no tab");

  const claimed = await cliCommand(endpoint, {
    type: "request", command: "nodejs", id: 62, task: "Claimed", effect: "read", claims: [claimTarget.id.replace("tab-", "tab:")],
    code: "return { url: page.url(), pages: pages().map((open) => open.url()) };",
  });
  assert.equal(claimed.status, "ok", JSON.stringify(claimed).slice(0, 400));
  assert.equal(claimed.value.url, `${base}/claimed.html`, "the first claimed tab is page");
  assert.deepEqual(claimed.value.pages, [`${base}/claimed.html`], "a claimed task opens no implicit page");
  assert.ok(claimed.outcome.pageRoles.every((entry) => entry.role === "user-original"), "a claimed tab is never reported as a task page");
  assert.deepEqual((await tabs()).map(({ id }) => id), [...railBefore, claimTarget.id], "claiming an existing tab opens no blank tab");
  assert.equal((await cliCommand(endpoint, { type: "request", command: "finish", id: 63, task: "Claimed" })).value, "task-finished");
  assert.ok((await tabs()).some(({ id }) => id === claimTarget.id), "finishing gives the claimed tab back instead of closing it");

  // 2g. A claimed tab is the task's to close: a script that closes it closes the tab, and the
  // receipt reports the closed page.
  const closedClaim = await cliCommand(endpoint, {
    type: "request", command: "nodejs", id: 66, task: "CloseClaimed", effect: "mutate", requestId: "close-claimed-1",
    claims: [claimTarget.id.replace("tab-", "tab:")],
    code: "await page.close(); return pages().length;",
  });
  assert.equal(closedClaim.status, "ok", JSON.stringify(closedClaim).slice(0, 400));
  assert.equal(closedClaim.value, 0, "the claimed tab was the task's only page");
  assert.ok(closedClaim.outcome.closedPages.includes(`${base}/claimed.html`), "the receipt reports the claimed tab as closed");
  await waitFor("the closed claimed tab leaves the rail", async () => !(await tabs()).some(({ id }) => id === claimTarget.id));
  await cliCommand(endpoint, { type: "request", command: "finish", id: 67, task: "CloseClaimed" });

  const blankRun = await cliCommand(endpoint, { type: "request", command: "nodejs", id: 64, task: "Blank", effect: "read", code: "return page.url();" });
  assert.equal(blankRun.value, "about:blank", "a task without claims starts on its blank implicit page");
  const blankTab = (await tabs()).find((tab) => !railBefore.includes(tab.id) && tab.id !== claimTarget.id && (tab.url === "" || tab.url === "about:blank"));
  assert.ok(blankTab, "the implicit page is a real tab in the rail");
  await cliCommand(endpoint, { type: "request", command: "finish", id: 65, task: "Blank" });
  await waitFor("the unused blank page closes with its task", async () => !(await tabs()).some(({ id }) => id === blankTab.id));

  // Start the idle clock while the remaining CLI checks run. Use the product’s 90-second
  // timeout to verify release through the socket, main process and renderer together.
  const idleRun = {
    type: "request", command: "nodejs", id: 36, task: "Idle", effect: "mutate", requestId: "idle-page",
    code: `await page.goto(${JSON.stringify(base + "/idle.html")}, { waitUntil: "domcontentloaded" }); return "idle-page";`,
  };
  const idleReceipt = await cliCommand(endpoint, idleRun);
  assert.equal(idleReceipt.value, "idle-page");
  const idleTab = (await tabs()).find((tab) => tab.url === base + "/idle.html");
  assert.ok(idleTab?.taskOperating, "an open CLI task marks its tab as operating");
  assert.ok(idleReceipt.recovery.retainedTabIds.includes(idleTab.id));
  const idleTabSelector = `[data-tab-id="${idleTab.id}"]`;
  // The strips name the agent only in the tab's hover tooltip (2026-12-28); the tab itself carries
  // no operating class or band any more. This harness never hovers or focuses a tab, so the shell
  // tooltip layer never borrows (and removes) the title this reads.
  const idleTabOperating = () => window.webContents.executeJavaScript(
    `(document.querySelector(${JSON.stringify(idleTabSelector)})?.getAttribute("title") ?? "").includes("Agent 使用中")`,
  );
  await waitFor("idle task tab names the agent in its hover tooltip", idleTabOperating);

  // 3. nodejs (mutate, request-id idempotent): the same id replays the same receipt.
  const mutation = { type: "request", command: "nodejs", task: "Verify", effect: "mutate", requestId: "mut-1", code: "return 'mutated';" };
  const mutate = await cliCommand(endpoint, { ...mutation, id: 3 });
  assert.equal(mutate.status, "ok");
  const replay = await cliCommand(endpoint, { ...mutation, id: 4 });
  assert.deepEqual(replay.value, mutate.value);

  // 4. resume: the task is open.
  const resume = await cliCommand(endpoint, { type: "request", command: "resume", id: 5, task: "Verify" });
  assert.equal(resume.value, "task-opened");

  // 5. receipt: querying the settled request id returns its receipt without running again.
  const receipt = await cliCommand(endpoint, { type: "request", command: "receipt", id: 6, task: "Verify", requestId: "mut-1" });
  assert.equal(receipt.status, "ok");
  assert.equal(receipt.request_id, "mut-1");

  // 6. finish: the task releases; a second finish refuses cleanly.
  const finish = await cliCommand(endpoint, { type: "request", command: "finish", id: 7, task: "Verify" });
  assert.equal(finish.value, "task-finished");
  await assert.rejects(
    () => cliCommand(endpoint, { type: "request", command: "receipt", id: 8, task: "Verify", requestId: "mut-1" }),
    /No CLI task with this name is open/,
    "commands after finish name a task that is gone"
  );
  // Past finish the kept page keeps its group and its title (B-075): the name stays resolvable so
  // the chip does not degrade to the generic title.
  const keptGroup = (await tabs()).find((tab) => tab.url === base + "/popups.html");
  assert.equal(keptGroup?.taskGroup?.id, "Verify", "the kept page keeps the CLI task's group past finish");
  assert.equal(keptGroup?.taskGroup?.name, "任务：Verify", "the group keeps its title past finish");

  const journal = cliJournal(mutation.task);
  const lines = readFileSync(journal, "utf8").trimEnd().split("\n");
  const reopened = await cliCommand(endpoint, { ...mutation, id: 32 });
  assert.deepEqual(reopened, { ...mutate, replayed: true }, "reopening a named task reads its terminal receipt from disk, marked as replayed");
  assert.deepEqual(readFileSync(journal, "utf8").trimEnd().split("\n"), lines, "a journal replay appends no new run");
  assert.equal((await cliCommand(endpoint, { type: "request", command: "finish", id: 33, task: mutation.task })).value, "task-finished");

  // Unknown tasks refuse with the business error, not a crash.
  await assert.rejects(() => cliCommand(endpoint, { type: "request", command: "resume", id: 9, task: "Nope" }), /No CLI task/);

  const expired = await waitFor("idle CLI task releases its tab", async () => {
    const state = await cliCommand(endpoint, { type: "request", command: "diagnose", id: 37 });
    if (state.tasks.includes(idleRun.task)) return false;
    return state;
  }, 100_000);
  const retained = expired.tabs.find((tab) => tab.tabId === idleTab.id);
  assert.equal(retained?.url, idleTab.url, "expiry keeps the original page open");
  assert.equal(retained.claimable, true, "expiry makes the retained tab claimable again");
  await waitFor("retained tab loses the agent mark in its hover tooltip", async () => (await idleTabOperating()) === false);
  const idleJournal = cliJournal(idleRun.task);
  const savedIdleJournal = readFileSync(idleJournal, "utf8");
  assert.deepEqual(await cliCommand(endpoint, { ...idleRun, id: 38 }), { ...idleReceipt, replayed: true });
  assert.equal(readFileSync(idleJournal, "utf8"), savedIdleJournal, "reopening the expired name replays the receipt without running the script");
  assert.equal((await cliCommand(endpoint, { type: "request", command: "finish", id: 39, task: idleRun.task })).value, "task-finished");

  console.log("PASS external agent CLI: endpoint.json + token-gated local socket (unix socket or named pipe), diagnose/nodejs(run+mutate+idempotent replay)/resume/receipt/finish, CLI task groups keyed by task name past finish (B-075), hidden viewport, popup opener, artifacts, fetchPage, worker recovery, failed-control Element line, input statement, background request noise, closing a claimed tab, idle expiry releases tabs and keeps receipts");
}

main().then(() => 0, (error) => { console.error(error); return 1; }).then(async (code) => {
  for (const window of BrowserWindow.getAllWindows()) window.destroy();
  try { await removeProfile(profile); } finally { app.exit(code); }
});
