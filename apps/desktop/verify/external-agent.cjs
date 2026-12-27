// Verify the external Agent backend path in the real shell (ADR 0040). A scripted `codex` on PATH
// stands in for a logged-in CLI: the panel's backend switcher must offer it, a chat prompt must run
// through the adapter with only the read-only browser tools, and the answer must reach the panel.
// Run: pnpm build && pnpm --filter @pibrowser/desktop verify:external-agent

const assert = require("node:assert/strict");
const { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { delimiter, join } = require("node:path");
const { app, BrowserWindow } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");
const { COMPOSER, composerInstall, composerSet } = require("./composer.cjs");

const untilTimeoutMs = Number(process.env.PI_BROWSER_VERIFY_TIMEOUT_MS) || 30_000;
/** The first probe starts the agent process and runs a command per backend; give it room on a cold start. */
const probeTimeoutMs = Number(process.env.PI_BROWSER_VERIFY_PROBE_TIMEOUT_MS) || 60_000;
const FAKE_APP_SERVER = require.resolve("../../../packages/external-agent/testing/fake-codex-app-server.mjs");
const FAKE_ACP_AGENT = require.resolve("../../../packages/external-agent/testing/fake-acp-agent.mjs");

async function until(label, predicate, timeoutMs = untilTimeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`timed out: ${label}`);
}

/** A stand-in CLI that answers the probe and serves the scripted app server. */
function writeFakeCodex(binDir) {
  const path = join(binDir, "codex");
  writeFileSync(path, [
    "#!/bin/sh",
    'case "$1" in',
    '  --version) echo "codex-cli 0.179.0" ;;',
    '  login) echo "Logged in using ChatGPT" ;;',
    `  app-server) ELECTRON_RUN_AS_NODE=1 exec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_APP_SERVER)} ;;`,
    "  *) exit 1 ;;",
    "esac",
    "",
  ].join("\n"));
  chmodSync(path, 0o755);
  return path;
}

/** A stand-in Claude Code that is installed but signed out: it must not be offered as a row. */
function writeSignedOutClaude(binDir) {
  const path = join(binDir, "claude");
  writeFileSync(path, [
    "#!/bin/sh",
    'case "$1" in',
    '  --version) echo "2.1.335 (Claude Code)" ;;',
    '  auth) echo \'{"loggedIn": false, "authMethod": "none"}\' ;;',
    "  *) exit 1 ;;",
    "esac",
    "",
  ].join("\n"));
  chmodSync(path, 0o755);
  return path;
}

/** A stand-in DeepSeek Harness: it answers the probe and serves the scripted ACP agent. */
function writeFakeDsh(binDir) {
  const path = join(binDir, "dsh");
  writeFileSync(path, [
    "#!/bin/sh",
    `ELECTRON_RUN_AS_NODE=1 exec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_ACP_AGENT)} "$@"`,
    "",
  ].join("\n"));
  chmodSync(path, 0o755);
  return path;
}

async function main() {
  // Everything before the shell is required runs synchronously: an await here would let Electron
  // become ready first, and the shell's remote-debugging-port switch would then never land — the
  // agent process connects to that port.
  const profile = mkdtempSync(join(tmpdir(), "pibrowser-external-agent-"));
  const binDir = join(profile, "bin");
  mkdirSync(binDir, { recursive: true });
  const workspaceDir = join(profile, "workspace");
  mkdirSync(workspaceDir);
  writeFileSync(join(profile, "settings.json"), JSON.stringify({ workspaceDir, chromeImportPromptDismissed: true }));
  writeFakeCodex(binDir);
  writeSignedOutClaude(binDir);
  writeFakeDsh(binDir);
  const frames = join(profile, "codex-frames.jsonl");
  const acpFrames = join(profile, "acp-frames.jsonl");
  // The agent process inherits this environment: the stand-in CLI is found on PATH and the scripted
  // app server records every frame it exchanges.
  process.env.PATH = `${binDir}${delimiter}${process.env.PATH ?? ""}`;
  process.env.FAKE_CODEX_SCENARIO = "tool-call";
  process.env.FAKE_CODEX_LOG = frames;
  process.env.FAKE_ACP_SCENARIO = "tool-call";
  process.env.FAKE_ACP_LOG = acpFrames;
  app.setPath("userData", profile);
  app.getLocale = () => "zh-CN";

  // Required synchronously, exactly like a normal launch, so the shell's remote-debugging-port
  // switch lands before the app is ready; the agent process connects to that port.
  require("../out/main/index.js");
  await until("browser shell", () => BrowserWindow.getAllWindows().length > 0);
  const window = BrowserWindow.getAllWindows()[0];
  window.webContents.on("console-message", (_event, _level, message) => {
    if (message.includes("error") || message.includes("Error")) console.log(`[renderer] ${message}`);
  });
  const js = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
  const click = (selector) => js((target) => { const element = document.querySelector(target); if (!element) throw new Error(`missing ${target}`); element.click(); }, selector);
  await js(composerInstall);

  // The agent process connects to Chromium's debugging port as soon as it starts, and the panel
  // starts it when the backend switcher mounts; wait for the port before that happens.
  const { port } = JSON.parse(readFileSync(join(profile, "debug-port"), "utf8"));
  await until("the debugging port answers", async () => {
    try {
      return (await fetch(`http://127.0.0.1:${port}/json/version`)).ok;
    } catch {
      return false;
    }
  });

  await js(() => window.piBrowser.tabs.create());
  await until("the new-tab panel shows the backend switcher", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab.empty #agent-backend-switcher"))));

  // The probe runs when the switcher mounts; an unusable backend is not offered as a row.
  await until("the backend list has loaded", () => js(() => {
    const trigger = document.querySelector("#agent-backend-switcher");
    return trigger?.getAttribute("aria-label") === "PI 浏览器";
  }), probeTimeoutMs);
  await click("#agent-backend-switcher");
  await until("the backend menu lists the built-in agent and Codex", () => js(() => {
    const labels = [...document.querySelectorAll("#agent-backend-switcher-menu .settings-select-option strong")].map((node) => node.textContent);
    return labels.includes("PI 浏览器") && labels.includes("Codex");
  }), probeTimeoutMs);
  const optionLabels = await js(() => [...document.querySelectorAll("#agent-backend-switcher-menu .settings-select-option strong")].map((node) => node.textContent));
  assert.equal(optionLabels[0], "PI 浏览器", "the built-in agent is the first row");
  assert.ok(optionLabels.includes("Codex"), "the usable backend is offered");
  assert.equal(optionLabels.includes("Claude Code"), false, "a signed-out backend is not offered as a row");
  const note = await js(() => document.querySelector("#agent-backend-switcher-menu .settings-select-note")?.textContent ?? "");
  assert.match(note, /Claude Code 未连接/u, "the unusable backend is named with its reason");

  await click('#agent-backend-switcher-menu .settings-select-option[data-value="codex"]');
  await until("the switcher shows Codex", () => js(() => document.querySelector("#agent-backend-switcher")?.getAttribute("aria-label") === "Codex"));
  assert.equal(await js(() => Boolean(document.querySelector("#agent-model-switcher"))), false, "the pi model switcher is replaced");
  await until("the backend's own model switcher appears", () => js(() => Boolean(document.querySelector("#agent-backend-model-switcher"))));

  // Chat mode: the agent may only read; the scripted turn calls browser_tabs and answers with it.
  await click('.agent-panel.new-tab .mode-pills button[aria-label="对话"]');
  await until("chat mode is pressed", () => js(() => document.querySelector('.agent-panel.new-tab .mode-pills button[aria-label="对话"]')?.getAttribute("aria-pressed") === "true"));
  await js(composerSet, `.agent-panel.new-tab ${COMPOSER}`, "列出标签页");
  await until("send enables", () => js(() => !document.querySelector(".agent-panel.new-tab button.send")?.disabled));
  await click(".agent-panel.new-tab button.send");
  await until("the answer reaches the panel", () => js(() => {
    const log = document.querySelector(".agent-panel.new-tab .agent-log");
    return Boolean(log?.textContent?.includes("tool said:"));
  }));
  // The streamed text and the settled answer are one reply, not two.
  assert.equal(await js(() => (document.querySelector(".agent-panel.new-tab .agent-log")?.textContent ?? "").split("tool said:").length - 1), 1, "the answer is shown once");

  const sent = readFileSync(frames, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const started = sent.find((frame) => frame.dir === "in" && frame.method === "thread/start");
  assert.ok(started, "the adapter started a thread");
  const toolNames = (started.params.dynamicTools ?? []).map((tool) => tool.name);
  assert.deepEqual(toolNames, ["browser_tabs", "browser_read_page"], "chat mode declares only the read-only tools");
  assert.equal(started.params.isolatedDynamicTools, true, "chat mode isolates the thread");
  assert.ok(sent.some((frame) => frame.dir === "out" && frame.method === "item/tool/call"), "the agent called a browser tool");
  assert.ok(sent.some((frame) => frame.dir === "in" && frame.method === "turn/start"), "the adapter started a turn");

  // A second backend on the same conversation: the generic ACP path, through the same gateway.
  await click("#agent-backend-switcher");
  await until("the backend menu lists DeepSeek Harness", () => js(() => {
    const labels = [...document.querySelectorAll("#agent-backend-switcher-menu .settings-select-option strong")].map((node) => node.textContent);
    return labels.includes("DeepSeek Harness");
  }));
  await click('#agent-backend-switcher-menu .settings-select-option[data-value="dsh"]');
  await until("the switcher shows DeepSeek Harness", () => js(() => document.querySelector("#agent-backend-switcher")?.getAttribute("aria-label") === "DeepSeek Harness"));
  await js(composerSet, `.agent-panel.new-tab ${COMPOSER}`, "再列一次标签页");
  await until("send enables again", () => js(() => !document.querySelector(".agent-panel.new-tab button.send")?.disabled));
  await click(".agent-panel.new-tab button.send");
  await until("the ACP answer reaches the panel", () => js(() => {
    const log = document.querySelector(".agent-panel.new-tab .agent-log");
    return (log?.textContent?.split("tool said:").length ?? 1) - 1 >= 2;
  }));
  const acpSent = readFileSync(acpFrames, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  // The first session/new belongs to the model-list probe (no servers); the conversation's own
  // session is the one that carries this host's gateway.
  const acpSession = acpSent.find((frame) => frame.dir === "in" && frame.method === "session/new" && (frame.params.mcpServers ?? []).length > 0);
  assert.ok(acpSession, "the ACP adapter created a session");
  assert.equal(acpSession.params.mcpServers[0].type, "http", "the browser tools reached the agent through the loopback gateway");
  assert.ok(acpSent.some((frame) => frame.dir === "in" && frame.method === "session/prompt"), "the ACP adapter sent a prompt");

  console.log("PASS: the panel switches between local Codex and DeepSeek Harness backends and runs read-only turns through them");
  for (const open of BrowserWindow.getAllWindows()) open.destroy();
  await removeProfile(profile);
}

const watchdog = setTimeout(() => { console.error("external Agent verification timed out"); app.exit(1); }, 180_000);
main().then(() => { clearTimeout(watchdog); app.exit(0); }).catch((error) => {
  console.error(error);
  clearTimeout(watchdog);
  app.exit(1);
});
