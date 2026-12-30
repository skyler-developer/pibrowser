// Verifies failed replies through the real agent path: the local fake OpenAI-compatible model
// rejects the first prompt with an HTTP 400 JSON error (non-retryable, so pi surfaces it at once). The panel shows the server's message as
// Tabbit's error block does (muted 14/20 text with a 32px 重试 pill, no raw provider envelope),
// announces it with role=alert, and 重试 resends the same prompt in the same conversation while the
// old error row stays. The conversation history records both turns.
//
// Run: pnpm build && ./apps/desktop/node_modules/.bin/electron apps/desktop/verify/agent-error.cjs
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, nativeTheme } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");
const { COMPOSER, composerInstall } = require("./composer.cjs");

async function until(label, predicate, timeout = 15_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await predicate()) return;
    await delay(30);
  }
  assert.fail(`timed out: ${label}`);
}

/** Records chat requests; the first 请报错 prompt fails with a 400 JSON error, the retry succeeds. */
function startModelServer() {
  const requests = [];
  let failed = false;
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      requests.push(body);
      const lastUser = body.messages?.filter((message) => message.role === "user").at(-1);
      const text = typeof lastUser?.content === "string" ? lastUser.content : (lastUser?.content ?? []).map((part) => part.text ?? "").join("");
      if (text.includes("请报错") && !failed) {
        failed = true;
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "本地验证模型服务失败", type: "invalid_request_error", code: "fixture_400" } }));
        return;
      }
      if (text.includes("再报错")) {
        res.writeHead(400, { "content-type": "text/plain" });
        res.end("fixture-plain-upstream");
        return;
      }
      const chunks = [
        { id: "chatcmpl-e2e", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "重试后的回答" }, finish_reason: null }] },
        { id: "chatcmpl-e2e", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } } },
      ];
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    server,
    requests,
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
  })));
}

// The profile and the settings the shell reads at start-up must exist before it is required.
const profile = mkdtempSync(join(tmpdir(), "pibrowser-agent-error-"));
writeFileSync(join(profile, "settings.json"), JSON.stringify({ workspaceDir: profile }));
app.setPath("userData", profile);
app.getLocale = () => "zh-CN";
app.on("before-quit", (event) => event.preventDefault());
// Pin the debug port during synchronous evaluation: Chromium ignores --remote-debugging-port once
// "ready" has fired, so the in-process import below must never race browser startup for it.
const debugPort = 20000 + Math.floor(Math.random() * 20000);
process.env.PI_BROWSER_DEBUG_PORT = String(debugPort);
app.commandLine.appendSwitch("remote-debugging-port", String(debugPort));
app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
require("../out/main/index.js");

async function main() {
  const sourceTheme = nativeTheme.themeSource;
  const model = await startModelServer();
  try {
    await until("browser shell", () => BrowserWindow.getAllWindows().length > 0);
    const window = BrowserWindow.getAllWindows()[0];
    window.setContentSize(1280, 800);
    window.show();
    window.focus();
    app.focus({ steal: true });
    window.webContents.on("console-message", (_event, _level, message) => { if (message.includes("Error")) console.log(`[renderer] ${message}`); });
    const js = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`).catch((error) => {
      console.error(`[js] ${error.message} in: ${String(fn).slice(0, 160)}`);
      throw error;
    });
    await js(composerInstall);
    nativeTheme.themeSource = "dark";
    await until("dark theme applies", () => js(() => matchMedia("(prefers-color-scheme: dark)").matches));

    await until("model view ready", () => js(() => Boolean(document.querySelector("#agent-model-switcher"))));
    await js((settings) => window.piBrowser.settings.save(settings), {
      selectedModel: { providerId: "custom-e2e", modelId: "e2e-text" },
      customProviders: [{
        id: "custom-e2e",
        name: "本地验证端点",
        baseUrl: model.baseUrl,
        api: "openai-completions",
        models: [{ id: "e2e-text", name: "E2E Text", input: ["text"] }],
      }],
    });
    await until("the model switcher reflects the saved selection", () => js(() => document.querySelector("#agent-model-switcher")?.dataset.value === "custom-e2e\ne2e-text"));

    await js(() => window.piBrowser.tabs.create());
    await until("new-tab composer ready", () => js((field) => Boolean(document.querySelector(`.agent-panel.new-tab.empty ${field}`)), COMPOSER));
    await until("the agent process answers the catalog", () => js(async () => (await window.piBrowser.settings.modelCatalog()).providers.length > 0), 30_000);

    const type = async (text) => {
      await js((field) => document.querySelector(field).focus(), COMPOSER);
      await delay(60);
      window.webContents.insertText(text);
      await delay(60);
    };
    const pressEnter = () => js((field) => document.querySelector(field).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })), COMPOSER);

    await type("请报错");
    await pressEnter();
    await until("the failed reply is shown", () => js(() => document.querySelectorAll(".entry.agent.error").length === 1 && document.querySelector(".entry.result")?.textContent.includes("失败")), 30_000);
    await until("the error action is enabled after the failed turn", () => js(() => document.querySelector(".agent-retry")?.disabled === false));

    const error = await js(() => {
      const entry = document.querySelector(".entry.agent.error");
      const text = entry.querySelector(".agent-error-text");
      const button = entry.querySelector(".agent-retry");
      const cs = getComputedStyle(text);
      const bs = getComputedStyle(button);
      const rect = button.getBoundingClientRect();
      return {
        entryText: entry.textContent,
        text: text.textContent,
        textRole: text.getAttribute("role"),
        textStyle: { color: cs.color, fontSize: cs.fontSize, lineHeight: cs.lineHeight, fontWeight: cs.fontWeight },
        gap: getComputedStyle(entry).rowGap,
        buttonText: button.textContent,
        buttonSize: [Math.round(rect.width), Math.round(rect.height)],
        buttonStyle: { bg: bs.backgroundColor, color: bs.color, radius: bs.borderRadius, padding: bs.padding, fontSize: bs.fontSize, lineHeight: bs.lineHeight, fontWeight: bs.fontWeight, cursor: bs.cursor },
      };
    });
    assert.equal(error.text, "本地验证模型服务失败", "the server's message is shown, not the raw 400 JSON envelope");
    assert.equal(error.entryText.includes("fixture_400") || error.entryText.includes("invalid_request_error"), false, "the provider error body stays out of the UI");
    assert.equal(error.textRole, "alert", "the failed reply is announced as an alert");
    assert.deepEqual(error.textStyle, { color: "rgba(255, 255, 255, 0.6)", fontSize: "14px", lineHeight: "20px", fontWeight: "400" }, "the error line matches Tabbit's muted 14/20 status text");
    assert.equal(error.gap, "8px", "the error line sits 8px above its action");
    assert.equal(error.buttonText, "重试");
    assert.equal(error.buttonSize[1], 32, "the retry pill is 32px tall");
    assert.ok(error.buttonSize[0] >= 44 && error.buttonSize[0] <= 76, `the retry pill hugs its label (got ${error.buttonSize[0]}px)`);
    assert.deepEqual(error.buttonStyle, {
      bg: "rgba(255, 255, 255, 0.1)", color: "rgba(255, 255, 255, 0.9)", radius: "999px", padding: "4px 12px",
      fontSize: "14px", lineHeight: "24px", fontWeight: "500", cursor: "pointer",
    }, "the retry pill matches Tabbit's measured pill");
    assert.equal(model.requests.length, 1);
    assert.match(JSON.stringify(model.requests[0].messages.filter((message) => message.role === "user").at(-1).content), /请报错/);

    // 重试 resends the failed prompt in the same conversation: the old error row stays, a new user
    // row and a successful reply land below it.
    await js(() => document.querySelector(".agent-retry").click());
    await until("the retried turn answers", () => js(() =>
      document.querySelector(".entry.agent:not(.error) .md")?.textContent.trim() === "重试后的回答" &&
      [...document.querySelectorAll(".entry.result")].some((row) => row.textContent.includes("完成")) &&
      !document.querySelector("button.stop")), 30_000);
    assert.equal(model.requests.length, 2, "the retry makes one new model request");
    assert.match(JSON.stringify(model.requests[1].messages.filter((message) => message.role === "user").at(-1).content), /请报错/, "the retry resends the failed prompt");
    assert.equal(await js(() => document.querySelectorAll(".entry.agent.error").length), 1, "the old error row stays visible");
    assert.equal(await js(() => document.querySelectorAll(".entry.user").length), 2, "the retry lands as a new user turn");
    assert.equal(await js(() => document.querySelector(".agent-retry")?.disabled), false, "the error action is available again after the retry");

    const list = await js(() => window.piBrowser.history.list());
    const conversation = list.find((item) => item.title === "请报错");
    assert.ok(conversation, "the failed conversation is stored");
    const detail = await js((id) => window.piBrowser.history.get(id), conversation.id);
    assert.equal(detail.turns.length, 2, "the failed turn and the retried turn are both stored");
    assert.deepEqual(detail.turns.map((turn) => turn.outcome), ["failed", "done"], "history keeps the failure and the retry outcome");
    assert.deepEqual(detail.turns.map((turn) => turn.text), ["请报错", "请报错"], "both turns carry the same prompt");

    // A provider failure whose body carries no JSON message gets the localized status line: only the
    // built-in provider path is normalized, which proves the provider marker crossed the worker.
    await type("再报错");
    await pressEnter();
    await until("the second failed reply is shown", () => js(() => document.querySelectorAll(".entry.agent.error").length === 2), 30_000);
    const plainFailure = await js(() => {
      const row = [...document.querySelectorAll(".entry.agent.error")].at(-1);
      return { text: row.querySelector(".agent-error-text").textContent, raw: row.textContent };
    });
    assert.equal(plainFailure.text, "接口异常：400，请重试", "a provider failure without a JSON message body shows the localized status line");
    assert.equal(plainFailure.raw.includes("fixture-plain-upstream"), false, "the plain-text provider body stays out of the UI");
    const detailAfter = await js((id) => window.piBrowser.history.get(id), conversation.id);
    assert.equal(detailAfter.turns.length, 3, "the second failed turn is stored too");
    assert.deepEqual(detailAfter.turns.map((turn) => turn.outcome), ["failed", "done", "failed"], "history keeps each turn's outcome");
    console.log("PASS: failed replies show the server message with a 重试 pill and role=alert, 重试 resends the prompt in the same conversation, and provider envelopes are normalized");
  } finally {
    nativeTheme.themeSource = sourceTheme;
    model.server.closeAllConnections();
    model.server.close();
  }
}

const watchdog = setTimeout(() => { console.error("agent error verification timed out"); app.exit(1); }, 90_000);
main().then(async () => {
  clearTimeout(watchdog);
  try { await removeProfile(profile); }
  catch (error) { console.error("Could not remove verification profile:", error); }
  app.exit(0);
}).catch((error) => {
  console.error(error);
  clearTimeout(watchdog);
  app.exit(1);
});
