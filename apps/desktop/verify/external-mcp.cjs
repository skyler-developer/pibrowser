// Real Electron + the official MCP Client over public stdio (ADR 0044). No model or API key:
// initialize, discover and drive all six tools against the token-gated CLI control plane.
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { existsSync, mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");

const WINDOWS = process.platform === "win32";
const LAUNCHER_NAME = WINDOWS ? "pibrowser-cli.cmd" : "pibrowser-cli";
const profile = mkdtempSync(join(tmpdir(), "pibrowser-external-mcp-"));
writeFileSync(join(profile, "settings.json"), JSON.stringify({ workspaceDir: profile, externalAgentCli: true }));
process.env.PI_BROWSER_CLI_BIN_DIR = join(profile, "bin");
app.setPath("userData", profile);
app.setPath("downloads", join(profile, "downloads"));
app.on("before-quit", (event) => event.preventDefault());
require("../out/main/index.js");

async function waitFor(label, predicate, timeout = 20_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await predicate();
    if (value) return value;
    await delay(25);
  }
  assert.fail(`Timed out: ${label}`);
}

function launcherCommand(launcher, args) {
  return { command: launcher, args };
}

async function openClient(launcher, Client, StdioClientTransport) {
  const command = launcherCommand(launcher, ["mcp"]);
  const transport = new StdioClientTransport({ ...command, env: { ...process.env, PI_BROWSER_USER_DATA: profile }, stderr: "pipe" });
  let stderr = "";
  transport.stderr?.on("data", (chunk) => { stderr += chunk.toString(); });
  const client = new Client({ name: "pibrowser-verifier", version: "1.0.0" });
  try { await client.connect(transport); } catch (error) {
    throw new Error(`MCP stdio initialization failed: ${error}\n${stderr}`);
  }
  const child = transport._process;
  assert(child, "the stdio transport owns a real server process");
  const exit = new Promise((resolve) => child.once("close", (code, signal) => resolve({ code, signal })));
  return { client, exit, stderr: () => stderr };
}

async function assertExit(exit, label) {
  const result = await Promise.race([
    exit,
    delay(5000).then(() => { throw new Error(`Timed out: ${label}`); }),
  ]);
  assert.deepEqual(result, { code: 0, signal: null }, label);
}

async function main() {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const fixture = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<!doctype html><title>MCP Fixture</title><main id=\"value\">mcp-ok</main>");
  });
  await new Promise((resolve) => fixture.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${fixture.address().port}`;
  try {
    await app.whenReady();
    const window = await waitFor("browser window", () => BrowserWindow.getAllWindows()[0]);
    await waitFor("settings bridge", () => window.webContents.executeJavaScript("Boolean(window.piBrowser?.settings)").catch(() => false));
    const launcher = join(profile, "bin", LAUNCHER_NAME);
    await waitFor("MCP launcher", () => existsSync(launcher));
    const { client, exit, stderr } = await openClient(launcher, Client, StdioClientTransport);
    try {
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((tool) => tool.name), [
        "browser_diagnose", "browser_run", "browser_claim", "browser_resume", "browser_receipt", "browser_finish",
      ]);
      const diagnose = await client.callTool({ name: "browser_diagnose", arguments: {} });
      assert.equal(diagnose.isError, undefined, JSON.stringify(diagnose));
      assert.ok(Array.isArray(diagnose.structuredContent.tabs));

      const task = "MCP Verify";
      const read = await client.callTool({ name: "browser_run", arguments: {
        task, effect: "read", code: `await page.goto(${JSON.stringify(base)}, { waitUntil: "domcontentloaded" });
          globalThis.mcpCount = 0; return { title: await page.title(), text: await page.locator("#value").innerText() };`,
      } });
      assert.equal(read.isError, undefined, JSON.stringify(read));
      assert.deepEqual(read.structuredContent.value, { title: "MCP Fixture", text: "mcp-ok" });

      const mutate = { task, effect: "mutate", requestId: "mcp-mutate-1", code: "globalThis.mcpCount += 1; return globalThis.mcpCount;" };
      const first = await client.callTool({ name: "browser_run", arguments: mutate });
      assert.equal(first.structuredContent.value, 1, JSON.stringify(first));
      const replay = await client.callTool({ name: "browser_run", arguments: mutate });
      assert.equal(replay.structuredContent.value, 1, JSON.stringify(replay));
      const stillOne = await client.callTool({ name: "browser_run", arguments: { task, effect: "read", code: "return globalThis.mcpCount;" } });
      assert.equal(stillOne.structuredContent.value, 1, "a request-id replay never executes again");
      const receipt = await client.callTool({ name: "browser_receipt", arguments: { task, requestId: "mcp-mutate-1", waitMs: 0 } });
      assert.equal(receipt.structuredContent.request_id, "mcp-mutate-1");
      const resume = await client.callTool({ name: "browser_resume", arguments: { task } });
      assert.equal(resume.structuredContent.value, "task-opened");

      const target = await window.webContents.executeJavaScript(`window.piBrowser.tabs.create(${JSON.stringify(`${base}/claimed.html`)})`);
      const targetContents = window.contentView.children.find((view) => view.webContents?.id === target.webContentsId).webContents;
      await waitFor("claim target loaded", () => targetContents.executeJavaScript("document.readyState === 'complete' && location.pathname === '/claimed.html'"));
      const claim = await client.callTool({ name: "browser_claim", arguments: { task: "MCP Claim", claims: [target.id.replace("tab-", "tab:")] } });
      assert.equal(claim.isError, undefined, JSON.stringify(claim));
      const claimed = await client.callTool({ name: "browser_run", arguments: {
        task: "MCP Claim", effect: "read", code: "return { url: page.url(), pages: pages().map((open) => open.url()) };",
      } });
      assert.deepEqual(claimed.structuredContent.value, { url: `${base}/claimed.html`, pages: [`${base}/claimed.html`] });
      for (const name of [task, "MCP Claim"]) {
        const finish = await client.callTool({ name: "browser_finish", arguments: { task: name } });
        assert.equal(finish.structuredContent.value, "task-finished");
      }
      const missingId = await client.callTool({ name: "browser_run", arguments: { task: "MCP Invalid", effect: "mutate", code: "return 1;" } });
      assert.equal(missingId.isError, true);
      assert.equal(missingId.structuredContent.error, "MCP_TOOL_ARGUMENT_ERROR");
      const after = await client.callTool({ name: "browser_diagnose", arguments: {} });
      assert.equal(after.structuredContent.tasks.includes("MCP Invalid"), false);
      console.log("PASS: official MCP stdio client discovered and ran all six tools, replay, claim and argument errors");
    } finally {
      await client.close();
      await assertExit(exit, `MCP exits cleanly after an initialized client closes: ${stderr()}`);
    }

    await window.webContents.executeJavaScript("window.piBrowser.settings.save({ externalAgentCli: false })");
    const disabled = await openClient(launcher, Client, StdioClientTransport);
    try {
      const result = await disabled.client.callTool({ name: "browser_diagnose", arguments: {} });
      assert.equal(result.isError, true);
      assert.equal(result.structuredContent.error, "CLI_CONTROL_PLANE_OFF", JSON.stringify(result));
      console.log("PASS: MCP reports a disabled control plane without exposing another transport");
    } finally {
      await disabled.client.close();
      await assertExit(disabled.exit, "MCP exits cleanly when the control plane is disabled");
    }

    const immediate = new StdioClientTransport({
      ...launcherCommand(launcher, ["mcp"]),
      env: { ...process.env, PI_BROWSER_USER_DATA: profile },
      stderr: "pipe",
    });
    await immediate.start();
    const child = immediate._process;
    assert(child, "immediate EOF uses the official cross-spawn transport");
    const immediateExit = new Promise((resolve) => child.once("close", (code, signal) => resolve({ code, signal })));
    await immediate.close();
    await assertExit(immediateExit, "MCP exits cleanly on immediate stdin EOF");
  } finally {
    fixture.close();
  }
}

main().then(() => 0, (error) => { console.error(error); return 1; }).then(async (code) => {
  for (const window of BrowserWindow.getAllWindows()) window.destroy();
  try { await removeProfile(profile); } finally { app.exit(code); }
});
