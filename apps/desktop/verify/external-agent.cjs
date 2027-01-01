// Verify the external Agent backend path in the real shell (ADR 0040). A scripted `codex` on PATH
// stands in for a logged-in CLI: the settings page must offer it (the composer carries no Agent
// control), a chat prompt must run through the adapter with only the read-only browser tools, and
// the answer must reach the panel.
// Run: pnpm build && pnpm --filter @pibrowser/desktop verify:external-agent

const assert = require("node:assert/strict");
const { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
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
  if (process.platform === "win32") {
    // npm installs Codex as a `.cmd` shim on Windows, and the product starts it through cmd.exe.
    const path = join(binDir, "codex.cmd");
    writeFileSync(path, [
      "@echo off",
      "setlocal",
      'if "%~1"=="--version" goto version',
      'if "%~1"=="login" goto login',
      'if "%~1"=="app-server" goto appserver',
      "exit /b 1",
      ":version",
      '>>"%FAKE_CODEX_PROBES%" echo probe',
      "echo codex-cli 0.179.0",
      "exit /b 0",
      ":login",
      'if exist "%FAKE_CODEX_STATE%" (',
      "  echo Logged in using ChatGPT",
      "  exit /b 0",
      ")",
      'type nul > "%FAKE_CODEX_STATE%"',
      "ping -n 6 127.0.0.1 >nul",
      "echo Not logged in",
      "exit /b 0",
      ":appserver",
      "set ELECTRON_RUN_AS_NODE=1",
      `"${process.execPath}" "${FAKE_APP_SERVER}" %*`,
      "exit /b %ERRORLEVEL%",
      "",
    ].join("\r\n"));
    return path;
  }
  const path = join(binDir, "codex");
  writeFileSync(path, [
    "#!/bin/sh",
    'case "$1" in',
    '  --version) echo probe >> "$FAKE_CODEX_PROBES"; echo "codex-cli 0.179.0" ;;',
    "  login)",
    "    # With the state file removed, the next status answers \"not logged in\" and takes its time,",
    "    # so a choice that lands while that probe runs can be told apart from one made before it.",
    '    if [ -e "$FAKE_CODEX_STATE" ]; then echo "Logged in using ChatGPT";',
    '    else : > "$FAKE_CODEX_STATE"; sleep 5; echo "Not logged in"; fi ;;',
    `  app-server) ELECTRON_RUN_AS_NODE=1 exec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_APP_SERVER)} ;;`,
    "  *) exit 1 ;;",
    "esac",
    "",
  ].join("\n"));
  chmodSync(path, 0o755);
  return path;
}

/** A stand-in Claude Code that is installed but signed out: the row lists it but must not offer it. */
function writeSignedOutClaude(binDir) {
  if (process.platform === "win32") {
    const path = join(binDir, "claude.cmd");
    writeFileSync(path, [
      "@echo off",
      "setlocal",
      'if "%~1"=="--version" goto version',
      'if "%~1"=="auth" goto auth',
      "exit /b 1",
      ":version",
      "echo 2.1.335 ^(Claude Code^)",
      "exit /b 0",
      ":auth",
      'echo {"loggedIn": false, "authMethod": "none"}',
      "exit /b 0",
      "",
    ].join("\r\n"));
    return path;
  }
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
  if (process.platform === "win32") {
    const path = join(binDir, "dsh.cmd");
    writeFileSync(path, [
      "@echo off",
      "setlocal",
      "set ELECTRON_RUN_AS_NODE=1",
      `"${process.execPath}" "${FAKE_ACP_AGENT}" %*`,
      "exit /b %ERRORLEVEL%",
      "",
    ].join("\r\n"));
    return path;
  }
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
  // A stored backend that is signed out on this machine: the settings row must fall back to the
  // built-in agent and say so, so the panel never sends to an agent that cannot answer.
  writeFileSync(join(profile, "settings.json"), JSON.stringify({ workspaceDir, chromeImportPromptDismissed: true, agentBackend: "claude" }));
  writeFakeCodex(binDir);
  writeSignedOutClaude(binDir);
  writeFakeDsh(binDir);
  const frames = join(profile, "codex-frames.jsonl");
  const acpFrames = join(profile, "acp-frames.jsonl");
  // The stand-in codex is signed in until this file is removed; every probe appends a line to the
  // probe log, so the script can wait for a probe to start and for a re-probe to follow it.
  const codexState = join(profile, "codex-state");
  const codexProbes = join(profile, "codex-probes");
  writeFileSync(codexState, "");
  process.env.FAKE_CODEX_STATE = codexState;
  process.env.FAKE_CODEX_PROBES = codexProbes;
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

  // The agent process connects to Chromium's debugging port as soon as it starts, and the settings
  // page starts it when its Agent backend row probes; wait for the port before that happens.
  const { port } = JSON.parse(readFileSync(join(profile, "debug-port"), "utf8"));
  await until("the debugging port answers", async () => {
    try {
      return (await fetch(`http://127.0.0.1:${port}/json/version`)).ok;
    } catch {
      return false;
    }
  });

  const newTab = await js(() => window.piBrowser.tabs.create());
  await until("the new-tab panel is on screen", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab.empty"))));
  // The Agent that answers is chosen on the settings page only (2026-12-28): the composer carries
  // no Agent control and says nothing about agents at all.
  const toolbar = await js(() => {
    const bar = document.querySelector(".agent-panel.new-tab .session-bar");
    return { controls: bar.querySelectorAll('[id*="backend"], [class*="backend"]').length, text: bar.textContent ?? "" };
  });
  assert.equal(toolbar.controls, 0, "the composer toolbar has no Agent backend control");
  assert.doesNotMatch(toolbar.text, /后端/u, "the composer toolbar says nothing about Agent backends");

  /** Chooses a backend on the settings page, optionally the model it runs, then returns to the panel. */
  const pickBackend = async (id, label, model, expectClearedModel = false) => {
    const settingsTab = await js(() => window.piBrowser.settings.open());
    await until("the settings page shows the Agent backend row", () => js(() => Boolean(document.querySelector(".settings:not([hidden]) #settings-agent-backends"))));
    // The row probes when it comes on screen; wait for that before choosing, and for it to settle
    // again before leaving, so no request is still in flight when the tab closes.
    await until("the row has finished probing", () => js(() => !(document.querySelector("#settings-agent-backends")?.textContent ?? "").includes("正在检测本地 Agent")), probeTimeoutMs);
    // The probe runs when the row mounts; an unusable backend is listed but cannot be chosen.
    await until(`the backend list offers ${label}`, () => js((value) => {
      const input = document.querySelector(`#settings-agent-backends .settings-backend-option input[value="${value}"]`);
      return Boolean(input) && !input.disabled;
    }, id), probeTimeoutMs);
    await click(`#settings-agent-backends .settings-backend-option input[value="${id}"]`);
    await until(`${label} is the chosen agent`, () => js((value) => document.querySelector(`#settings-agent-backends .settings-backend-option input[value="${value}"]`)?.checked === true, id));
    if (expectClearedModel) {
      // A model belongs to the backend it was picked for: the previous backend's model is gone.
      await until("the previous backend's model is cleared", () => js(() => {
        const select = document.querySelector("#settings-agent-backend-model");
        return Boolean(select) && select.getAttribute("data-value") === "";
      }), probeTimeoutMs);
    }
    if (model) {
      // The model that CLI runs is chosen beside it, on the same page.
      await until(`${label} lists its own models`, () => js(() => Boolean(document.querySelector("#settings-agent-backend-model"))), probeTimeoutMs);
      await click("#settings-agent-backend-model");
      await click(`#settings-agent-backend-model-menu .settings-select-option[data-value="${model}"]`);
      await until("the model is saved", () => js((value) => document.querySelector("#settings-agent-backend-model")?.getAttribute("data-value") === value, model));
    }
    await until("the row is idle again", () => js(() => !(document.querySelector("#settings-agent-backends")?.textContent ?? "").includes("正在检测本地 Agent")));
    await js((tabId) => window.piBrowser.tabs.close(tabId), settingsTab);
    await js((tabId) => window.piBrowser.tabs.activate(tabId), newTab.id);
    await until("the panel is back on the new tab", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab"))));
  };

  const settingsTab = await js(() => window.piBrowser.settings.open());
  await until("the settings page shows the Agent backend row", () => js(() => Boolean(document.querySelector(".settings:not([hidden]) #settings-agent-backends"))));
  await until("the backend list has loaded", () => js(() => {
    const rows = [...document.querySelectorAll("#settings-agent-backends .settings-backend-option")];
    return rows.some((row) => row.textContent.includes("Codex")) && rows.some((row) => row.textContent.includes("DeepSeek Harness"));
  }), probeTimeoutMs);
  await until("the unusable stored backend falls back to the built-in agent", () => js(() => {
    const builtIn = document.querySelector('#settings-agent-backends .settings-backend-option input[value=""]');
    return builtIn?.checked === true && (document.querySelector("#settings-agent-backends")?.textContent ?? "").includes("当前不可用，已切回内置 Agent");
  }), probeTimeoutMs);
  const rows = await js(() => [...document.querySelectorAll("#settings-agent-backends .settings-backend-option")].map((row) => {
    const input = row.querySelector("input");
    return { value: input.value, text: row.textContent, disabled: input.disabled, checked: input.checked };
  }));
  assert.equal(rows[0].value, "", "the built-in agent is the first row");
  assert.equal(rows[0].checked, true, "the built-in agent is the choice after the fallback");
  assert.equal(rows.find((row) => row.value === "codex")?.disabled, false, "the usable backend can be chosen");
  const signedOut = rows.find((row) => row.value === "claude");
  assert.equal(signedOut?.disabled, true, "a signed-out backend cannot be chosen");
  assert.match(signedOut?.text ?? "", /尚未登录/u, "the unusable backend is named with its reason");
  await js((tabId) => window.piBrowser.tabs.close(tabId), settingsTab);
  await js((tabId) => window.piBrowser.tabs.activate(tabId), newTab.id);
  await until("the panel is back on the new tab", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab"))));
  // The panel follows the stored choice: an external agent hides the built-in model control, the
  // built-in agent brings it back.
  await until("the built-in model switcher is back", () => js(() => Boolean(document.querySelector("#agent-model-switcher"))));
  // Goal mode is on for the built-in agent; switching to an external agent must take it away for
  // good, not leave it waiting for the switch back.
  await click('.agent-panel.new-tab .bar-pill[aria-label="目标模式"]');
  await until("goal mode is pressed", () => js(() => document.querySelector('.agent-panel.new-tab .bar-pill[aria-label="目标模式"]')?.getAttribute("aria-pressed") === "true"));

  const probes = () => (existsSync(codexProbes) ? readFileSync(codexProbes, "utf8").split("\n").filter(Boolean).length : 0);
  const rowIdle = () => js(() => !(document.querySelector("#settings-agent-backends")?.textContent ?? "").includes("正在检测本地 Agent"));
  const storedBackend = () => JSON.parse(readFileSync(join(profile, "settings.json"), "utf8")).agentBackend;
  const backToPanel = async (settingsTab) => {
    await js((tabId) => window.piBrowser.tabs.close(tabId), settingsTab);
    await js((tabId) => window.piBrowser.tabs.activate(tabId), newTab.id);
    await until("the panel is back on the new tab", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab"))));
  };

  // A choice that lands while this row's probe is still running must not be judged by that probe:
  // the stand-in signs out for one slow probe, so an older list would call Codex unusable. The row
  // has to re-probe and keep a backend the fresh list finds usable.
  rmSync(codexState, { force: true });
  rmSync(codexProbes, { force: true });
  const raceTab = await js(() => window.piBrowser.settings.open());
  await until("the settings page shows the Agent backend row", () => js(() => Boolean(document.querySelector(".settings:not([hidden]) #settings-agent-backends"))));
  await until("the probe reached the CLI", () => probes() >= 1);
  // Another window picks Codex while that probe is still running.
  await js(() => window.piBrowser.settings.save({ agentBackend: "codex", agentBackendModel: "" }));
  await until("the row re-probed for the new choice", () => probes() >= 2, probeTimeoutMs);
  await until("the row is idle", rowIdle, probeTimeoutMs);
  assert.equal(storedBackend(), "codex", "a choice made while a probe ran is not written back by that probe");
  assert.doesNotMatch(await js(() => document.querySelector("#settings-agent-backends")?.textContent ?? ""), /已切回内置 Agent/u, "no fallback was written on the older list");
  await backToPanel(raceTab);
  assert.equal(await js(() => Boolean(document.querySelector("#agent-model-switcher"))), false, "an external agent brings its own model, so no model control is shown");
  assert.equal(await js(() => Boolean(document.querySelector('.agent-panel.new-tab .bar-pill[aria-label="目标模式"]'))), false, "an external agent has no goal switch");

  // The same for a click: a re-check started before it answers for the choice before the click, so
  // the row re-probes once more instead of taking the just-picked backend away.
  const clickTab = await js(() => window.piBrowser.settings.open());
  await until("the settings page shows the Agent backend row", () => js(() => Boolean(document.querySelector(".settings:not([hidden]) #settings-agent-backends"))));
  await until("the row has finished probing", rowIdle, probeTimeoutMs);
  // Start from the built-in agent, so picking Codex below is a real change.
  await click('#settings-agent-backends .settings-backend-option input[value=""]');
  await until("the built-in agent is chosen", () => js(() => document.querySelector('#settings-agent-backends .settings-backend-option input[value=""]')?.checked === true));
  await until("the row is idle", rowIdle, probeTimeoutMs);
  await until("Codex can be chosen", () => js(() => {
    const input = document.querySelector('#settings-agent-backends .settings-backend-option input[value="codex"]');
    return Boolean(input) && !input.disabled;
  }));
  rmSync(codexState, { force: true });
  await click("#settings-agent-backends .settings-button");
  await until("the re-check reached the CLI", () => probes() >= 4, probeTimeoutMs);
  await click('#settings-agent-backends .settings-backend-option input[value="codex"]');
  await until("Codex is the chosen agent", () => js(() => document.querySelector('#settings-agent-backends .settings-backend-option input[value="codex"]')?.checked === true));
  await until("the row re-probed for the click", () => probes() >= 5, probeTimeoutMs);
  await until("the row is idle again", rowIdle, probeTimeoutMs);
  assert.equal(storedBackend(), "codex", "a backend picked while a re-check ran is not taken away by it");
  assert.doesNotMatch(await js(() => document.querySelector("#settings-agent-backends")?.textContent ?? ""), /已切回内置 Agent/u, "no fallback was written on the older list");
  await backToPanel(clickTab);

  await pickBackend("codex", "Codex", "fake-model");
  assert.equal(await js(() => Boolean(document.querySelector("#agent-model-switcher"))), false, "an external agent brings its own model, so no model control is shown");
  assert.equal(await js(() => Boolean(document.querySelector('.agent-panel.new-tab .bar-pill[aria-label="目标模式"]'))), false, "an external agent has no goal switch");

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
  assert.equal(started.params.model, "fake-model", "the model chosen on the settings page reached the thread");
  assert.ok(sent.some((frame) => frame.dir === "out" && frame.method === "item/tool/call"), "the agent called a browser tool");
  assert.ok(sent.some((frame) => frame.dir === "in" && frame.method === "turn/start"), "the adapter started a turn");

  // A second backend on the same conversation: the generic ACP path, through the same gateway.
  await pickBackend("dsh", "DeepSeek Harness", "model-b", true);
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
  assert.ok(acpSent.some((frame) => frame.dir === "in" && frame.method === "session/set_config_option" && frame.params.value === "model-b"), "the model chosen on the settings page reached the ACP session");
  assert.ok(acpSent.some((frame) => frame.dir === "in" && frame.method === "session/prompt"), "the ACP adapter sent a prompt");

  // Back on the built-in agent: its model control returns, the goal switch returns off, and the
  // settings keep neither the backend nor the model of the CLI that answered.
  await pickBackend("", "PI 浏览器");
  await until("the built-in model switcher is back again", () => js(() => Boolean(document.querySelector("#agent-model-switcher"))));
  await click('.agent-panel.new-tab .mode-pills button[aria-label="本地"]');
  await until("local mode is pressed", () => js(() => document.querySelector('.agent-panel.new-tab .mode-pills button[aria-label="本地"]')?.getAttribute("aria-pressed") === "true"));
  await until("the goal switch is back and off", () => js(() => document.querySelector('.agent-panel.new-tab .bar-pill[aria-label="目标模式"]')?.getAttribute("aria-pressed") === "false"));
  const stored = JSON.parse(readFileSync(join(profile, "settings.json"), "utf8"));
  assert.equal(stored.agentBackend, "", "the settings keep the built-in agent");
  assert.equal(stored.agentBackendModel, "", "the settings keep no model for it");

  console.log("PASS: the settings page switches between local Codex and DeepSeek Harness backends and the panel runs read-only turns through them");
  // A settings tab closed mid-request leaves main logging a rejected handler; let the last one land.
  await new Promise((resolve) => setTimeout(resolve, 500));
  for (const open of BrowserWindow.getAllWindows()) open.destroy();
  await removeProfile(profile);
}

const watchdog = setTimeout(() => { console.error("external Agent verification timed out"); app.exit(1); }, 180_000);
main().then(() => { clearTimeout(watchdog); app.exit(0); }).catch((error) => {
  console.error(error);
  clearTimeout(watchdog);
  app.exit(1);
});
