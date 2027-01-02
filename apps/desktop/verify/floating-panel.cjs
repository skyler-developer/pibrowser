// Real-window check for the docked <-> floating Agent panel. Uses the built renderer, a disposable
// profile and a local model fixture; no prompt is sent to an external service.
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");
const { COMPOSER, composerInstall, composerSet } = require("./composer.cjs");

const profile = mkdtempSync(join(tmpdir(), "pibrowser-floating-panel-"));
writeFileSync(join(profile, "settings.json"), JSON.stringify({ workspaceDir: profile, chromeImportPromptDismissed: true }));
app.setPath("userData", profile);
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

function stream(res, text) {
  const base = { id: "chatcmpl-floating-panel", object: "chat.completion.chunk" };
  const chunks = [
    { ...base, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
  ];
  const payload = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
  if (res.headersSent) res.end(payload);
  else res.writeHead(200, { "content-type": "text/event-stream" }).end(payload);
}

function holdStream(res, text) {
  const chunk = { id: "chatcmpl-floating-panel", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] };
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write(`data: ${JSON.stringify(chunk)}\n\n`);
}

function toolStream(res) {
  const base = { id: "chatcmpl-floating-panel", object: "chat.completion.chunk" };
  const chunks = [
    { ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call-floating-history", type: "function", function: { name: "browser_js", arguments: JSON.stringify({ action: "list_tabs" }) } }] }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ];
  res.writeHead(200, { "content-type": "text/event-stream" }).end(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n");
}

let base;
let held;
const server = createServer((req, res) => {
  if (req.url === "/v1/chat/completions") {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const body = JSON.parse(raw);
      const user = body.messages.findLast((message) => message.role === "user")?.content;
      const intent = (typeof user === "string" ? user : user?.find((part) => part.type === "text")?.text)?.split("\n", 1)[0].trim();
      if (intent === "hold" && !body.messages.some((message) => message.role === "tool")) {
        toolStream(res);
        return;
      }
      if (intent === "hold" || intent === "float-origin") {
        held = res;
        if (intent === "float-origin") holdStream(res, "float-before-");
        return;
      }
      stream(res, intent === "float-origin" ? "float-origin-ok" : "floating-ok");
    });
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end("<!doctype html><title>Panel fixture</title><p>Panel fixture page</p>");
});

async function main() {
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  const mainWindow = await waitFor("shell window", () => BrowserWindow.getAllWindows()[0]);
  const js = (fn, ...args) => mainWindow.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
  await waitFor("shell preload", () => js(() => Boolean(window.piBrowser?.settings)));
  await js(composerInstall);
  await js((settings) => window.piBrowser.settings.save(settings), {
    theme: "dark",
    selectedModel: { providerId: "custom-floating-test", modelId: "test" },
    customProviders: [{ id: "custom-floating-test", name: "Fixture", api: "openai-completions", baseUrl: `${base}/v1`, models: [{ id: "test" }] }],
  });
  await js((url) => window.piBrowser.tabs.create(url), `${base}/page`);
  await waitFor("the ordinary page and its attachment", () => js(() => document.querySelector(".agent-panel:not(.new-tab) .agent-page-title")?.textContent === "Panel fixture"));
  await waitFor("composer ready", () => js(() => !document.querySelector(".agent-panel:not(.new-tab) .mode-pills button")?.disabled));
  await js(composerSet, `.agent-panel:not(.new-tab) ${COMPOSER}`, "hold");
  await waitFor("send enabled", () => js(() => !document.querySelector(".agent-panel:not(.new-tab) button.send")?.disabled));
  await js(() => document.querySelector(".agent-panel:not(.new-tab) .composer-editor").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  await waitFor("the running prompt", () => js(() => document.querySelector(".agent-panel:not(.new-tab) .entry.user")?.textContent.includes("hold")));
  await js(composerSet, `.agent-panel:not(.new-tab) ${COMPOSER}`, "保留这段草稿");
  await waitFor("the unsubmitted draft", () => js(() => document.querySelector(".agent-panel:not(.new-tab) .composer-editor")?.textContent.includes("保留这段草稿")));
  await waitFor("the fixture model is holding the running task", () => held);
  await waitFor("the persisted tool group", () => js(() => Boolean(document.querySelector(".agent-panel:not(.new-tab) .tool-toggle"))));
  await js(() => { if (!document.querySelector(".agent-panel:not(.new-tab) .agent-log")?.textContent.includes("list_tabs")) document.querySelector(".agent-panel:not(.new-tab) .tool-toggle")?.click(); });
  await waitFor("the persisted tool row before the history transfer", () => js(() => document.querySelector(".agent-panel:not(.new-tab) .agent-log")?.textContent.includes("list_tabs")));

  const floatingWindow = () => BrowserWindow.getAllWindows().find((candidate) => candidate !== mainWindow && candidate.webContents.getURL().includes("view=agent-floating"));
  const floatJs = (fn, ...args) => {
    const floating = floatingWindow();
    assert(floating, "the floating window exists");
    return floating.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
  };
  await js(() => document.querySelector('.agent-panel:not(.new-tab) button[aria-label="切换到浮窗模式"]').click());
  let floating = await waitFor("the floating native window", floatingWindow);
  await waitFor("floating renderer ready", () => floatJs(() => Boolean(document.querySelector(".agent-panel.floating"))));
  assert.equal(floating.getContentBounds().width, 320);
  assert.equal(floating.getContentBounds().height, 480);
  assert.deepEqual(floating.getMinimumSize(), [320, 480]);
  assert.equal(floating.isAlwaysOnTop(), true);
  assert.equal(await floatJs(() => innerWidth), 320);
  assert.equal(await floatJs(() => innerHeight), 480);
  assert.equal(await floatJs(() => document.querySelector(".floating-panel-window").getBoundingClientRect().width), 302);
  assert.equal(await floatJs(() => document.querySelector(".floating-panel-window").getBoundingClientRect().height), 462);
  assert.equal(await floatJs(() => document.querySelector('.agent-panel.floating[data-panel-mode="floating"]') !== null), true);
  assert.equal(await floatJs(() => document.querySelector('.agent-panel.floating .floating-window-actions button[aria-label="切换到侧边栏模式"]') !== null), true);
  assert.equal(await floatJs(() => document.querySelector('.agent-panel.floating .floating-window-actions button[aria-label="关闭"]') !== null), true);
  assert.equal(await floatJs(() => document.querySelector(".agent-panel.floating .composer-editor")?.textContent.includes("保留这段草稿")), true, "the draft crosses surfaces");
  assert.equal(await js(() => document.getElementById("agent-sidebar").hidden), true, "detaching closes only the docked surface");
  assert.equal((await js(() => window.piBrowser.shell.layout())).panelFloating, true);
  await waitFor("the floating window's own native tooltip", async () => {
    const shown = await floatJs(() => window.piBrowser.shell.showTooltip({ visit: 1, text: "切换到侧边栏模式", side: "bottom", arrow: 20, left: 20, top: 20, width: 120, height: 40 }));
    return shown && floating.contentView.children.some((child) => child.webContents?.getURL().includes("view=shell-tooltip") && child.getVisible());
  });

  await floatJs(() => document.querySelector('.agent-panel.floating button[aria-label="切换到侧边栏模式"]').click());
  await waitFor("attach during the running task", async () => !floatingWindow() && (await js(() => window.piBrowser.shell.layout())).panelVisible);
  await js(() => document.querySelector('.agent-head button[aria-label="历史会话"]').click());
  await waitFor("the running history row", () => js(() => Boolean(document.querySelector(".history-item.live"))));
  assert.equal(await js(() => document.querySelectorAll(".history-item.live").length), 1, "one task has only one running conversation snapshot");
  await js(() => document.querySelector(".history-backdrop").click());
  await waitFor("history closes", () => js(() => !document.querySelector(".history-layer")));
  await js(composerSet, `.agent-panel:not(.new-tab) ${COMPOSER}`, "追加一条随后撤回的追问");
  await js(() => document.querySelector(".agent-panel:not(.new-tab) .composer-editor").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  await waitFor("the running conversation accepts a follow-up", () => js(() => Boolean(document.querySelector(".agent-queue-item"))));
  await js(() => document.querySelector(".agent-queue-remove").click());
  await waitFor("the follow-up is withdrawn", () => js(() => !document.querySelector(".agent-queue-item")));

  await js(() => document.querySelector('.agent-panel:not(.new-tab) button[aria-label="新对话"]').click());
  await waitFor("a blank docked conversation beside the running task", () => js(() => !document.querySelector(".agent-panel:not(.new-tab) .entry.user") && !document.querySelector(".agent-panel:not(.new-tab) .agent-thread")?.dataset.taskId));
  await js(() => document.querySelector('.agent-panel:not(.new-tab) button[aria-label="切换到浮窗模式"]').click());
  await waitFor("the blank conversation floats", floatingWindow);
  await waitFor("the blank floating renderer", () => floatJs(() => Boolean(document.querySelector(".agent-panel.floating"))));
  await floatJs(() => document.querySelector('.agent-head button[aria-label="历史会话"]').click());
  await waitFor("the running task is available from stored history", () => floatJs(() => [...document.querySelectorAll(".history-item-main")].some((row) => row.textContent.includes("hold"))));
  await floatJs(() => [...document.querySelectorAll(".history-item-main")].find((row) => row.textContent.includes("hold")).click());
  await waitFor("history reopens the running task in the float", () => floatJs(() => document.querySelector(".agent-panel.floating .entry.user")?.textContent.includes("hold") && Boolean(document.querySelector(".agent-panel.floating .agent-thread")?.dataset.taskId)));
  await floatJs(() => { if (!document.querySelector(".agent-panel.floating .agent-log")?.textContent.includes("list_tabs")) document.querySelector(".agent-panel.floating .tool-toggle")?.click(); });
  await waitFor("the replayed tool row", () => floatJs(() => document.querySelector(".agent-panel.floating .agent-log")?.textContent.includes("list_tabs")));
  assert.equal(await floatJs(() => document.querySelector(".agent-panel.floating .agent-log")?.textContent.split("list_tabs").length - 1), 1, "history replays the persisted tool once");
  await floatJs(() => document.querySelector('.agent-panel.floating button[aria-label="切换到侧边栏模式"]').click());
  await waitFor("the history-reopened task returns to the dock", async () => !floatingWindow() && (await js(() => window.piBrowser.shell.layout())).panelVisible);
  await js(() => { if (!document.querySelector(".agent-panel:not(.new-tab) .agent-log")?.textContent.includes("list_tabs")) document.querySelector(".agent-panel:not(.new-tab) .tool-toggle")?.click(); });
  await waitFor("the attached live tool row", () => js(() => document.querySelector(".agent-panel:not(.new-tab) .agent-log")?.textContent.includes("list_tabs")));
  assert.equal(await js(() => document.querySelector(".agent-panel:not(.new-tab) .agent-log")?.textContent.split("list_tabs").length - 1), 1, "the authoritative live snapshot is not overwritten by history replay");
  await js(() => document.querySelector('.agent-head button[aria-label="历史会话"]').click());
  await waitFor("the merged running history row", () => js(() => Boolean(document.querySelector(".history-item.live"))));
  assert.equal(await js(() => document.querySelectorAll(".history-item.live").length), 1, "history reopen and transfer keep one running snapshot");
  await js(() => document.querySelector(".history-backdrop").click());
  await waitFor("merged history closes", () => js(() => !document.querySelector(".history-layer")));
  await js(composerSet, `.agent-panel:not(.new-tab) ${COMPOSER}`, "合并后追问");
  await js(() => document.querySelector(".agent-panel:not(.new-tab) .composer-editor").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  await waitFor("the merged conversation still accepts a follow-up", () => js(() => Boolean(document.querySelector(".agent-queue-item"))));
  await js(() => document.querySelector(".agent-queue-remove").click());
  await waitFor("the merged follow-up is withdrawn", () => js(() => !document.querySelector(".agent-queue-item")));
  await js(composerSet, `.agent-panel:not(.new-tab) ${COMPOSER}`, "保留这段草稿");
  assert(held, "the fixture model is waiting while the task crosses surfaces");
  stream(held, "floating-ok");
  held = null;
  await waitFor("the answer returns to the docked surface once", () => js(() => document.querySelector(".agent-panel:not(.new-tab) .agent-log")?.textContent.includes("floating-ok")));
  assert.equal(await js(() => document.querySelector(".agent-panel:not(.new-tab) .agent-log")?.textContent.split("floating-ok").length - 1), 1, "the attached running task does not duplicate its answer");

  await js(() => document.querySelector('.agent-panel:not(.new-tab) button[aria-label="新对话"]').click());
  await waitFor("a blank dock beside the completed task", () => js(() => !document.querySelector(".agent-panel:not(.new-tab) .entry.user")));
  await js(() => document.querySelector('.agent-panel:not(.new-tab) button[aria-label="切换到浮窗模式"]').click());
  await waitFor("the completed-history floating window", floatingWindow);
  await waitFor("the completed-history floating renderer", () => floatJs(() => Boolean(document.querySelector(".agent-panel.floating"))));
  await floatJs(() => document.querySelector('.agent-head button[aria-label="历史会话"]').click());
  await waitFor("the completed task in stored history", () => floatJs(() => [...document.querySelectorAll(".history-item-main")].some((row) => row.textContent.includes("hold"))));
  await floatJs(() => [...document.querySelectorAll(".history-item-main")].find((row) => row.textContent.includes("hold")).click());
  await waitFor("the completed task opens from history", () => floatJs(() => document.querySelector(".agent-panel.floating .agent-log")?.textContent.includes("floating-ok")));
  assert.equal(await floatJs(() => document.querySelector(".agent-panel.floating .agent-log")?.textContent.split("floating-ok").length - 1), 1);
  await floatJs(() => document.querySelector('.agent-panel.floating button[aria-label="切换到侧边栏模式"]').click());
  await waitFor("the completed history task attaches", async () => !floatingWindow() && (await js(() => window.piBrowser.shell.layout())).panelVisible);
  assert.equal(await js(() => document.querySelector(".agent-panel:not(.new-tab) .agent-log")?.textContent.split("floating-ok").length - 1), 1, "completed history does not duplicate the reply");
  await js(composerSet, `.agent-panel:not(.new-tab) ${COMPOSER}`, "保留这段草稿");
  await js(() => document.querySelector('.agent-panel:not(.new-tab) button[aria-label="切换到浮窗模式"]').click());
  floating = await waitFor("the running transcript is back in a float", floatingWindow);
  await waitFor("the running answer lands in the floating surface", () => floatJs(() => document.querySelector(".agent-panel.floating .agent-log")?.textContent.includes("floating-ok")));
  assert.equal(await floatJs(() => document.querySelector(".agent-panel.floating .agent-log")?.textContent.split("floating-ok").length - 1), 1, "the answer is neither lost nor duplicated");

  floating.setContentSize(480, 600);
  await waitFor("native resize", async () => (await floatJs(() => innerWidth)) === 480 && (await floatJs(() => innerHeight)) === 600 &&
    (await floatJs(() => document.querySelector(".floating-panel-window").getBoundingClientRect().width)) === 462 &&
    (await floatJs(() => document.querySelector(".floating-panel-window").getBoundingClientRect().height)) === 582);
  floating.setPosition(120, 140);
  await waitFor("native move", () => {
    const bounds = floating.getContentBounds();
    return bounds.x === 120 && bounds.y === 140;
  });
  await floatJs(() => document.querySelector('.agent-panel.floating button[aria-label="切换到侧边栏模式"]').click());
  await waitFor("attach closes the float and reopens the dock", async () => !floatingWindow() && (await js(() => window.piBrowser.shell.layout())).panelVisible);
  assert.equal(await js(() => document.querySelector(".agent-panel:not(.new-tab) .composer-editor")?.textContent.includes("保留这段草稿")), true, "the draft comes back");
  assert.equal(await js(() => document.querySelector(".agent-panel:not(.new-tab) .agent-log")?.textContent.split("floating-ok").length - 1), 1, "the attached transcript is unchanged");

  await js(() => document.querySelector('.agent-panel:not(.new-tab) button[aria-label="切换到浮窗模式"]').click());
  const reopened = await waitFor("the second floating window", floatingWindow);
  await waitFor("the remembered bounds", () => {
    const bounds = reopened.getContentBounds();
    return bounds.width === 480 && bounds.height === 600;
  });
  await waitFor("the reopened floating draft", () => floatJs(() => document.querySelector(".agent-panel.floating .composer-editor")?.textContent.includes("保留这段草稿")));
  writeFileSync("/tmp/pibrowser-floating-panel.png", (await reopened.webContents.capturePage()).toPNG());
  if (process.env.PI_BROWSER_FLOATING_PANEL_PREVIEW === "1") {
    console.log("PREVIEW: floating panel left open for native move/resize and theme checks");
    return;
  }
  reopened.close();
  await waitFor("close leaves the docked panel closed", async () => !floatingWindow() && !(await js(() => window.piBrowser.shell.layout())).panelVisible && !(await js(() => window.piBrowser.shell.layout())).panelFloating);
  await js(() => window.piBrowser.shell.togglePanel(false));
  await waitFor("the user can reopen the sidebar after closing the float", () => js(() => !document.getElementById("agent-sidebar").hidden));
  await waitFor("the closed float's draft returns on the next dock", () => js(() => document.querySelector(".agent-panel:not(.new-tab) .composer-editor")?.textContent.includes("保留这段草稿")));
  await js(() => document.querySelector('.agent-panel:not(.new-tab) button[aria-label="切换到浮窗模式"]').click());
  await waitFor("the header-close floating window", floatingWindow);
  await waitFor("the header-close draft", () => floatJs(() => document.querySelector(".agent-panel.floating .composer-editor")?.textContent.includes("保留这段草稿")));
  await floatJs(() => document.querySelector('.agent-panel.floating button[aria-label="关闭"]').click());
  await waitFor("the header close also leaves the dock closed", async () => !floatingWindow() && !(await js(() => window.piBrowser.shell.layout())).panelVisible && !(await js(() => window.piBrowser.shell.layout())).panelFloating);
  await js(() => window.piBrowser.shell.togglePanel(false));
  await waitFor("the header-close draft returns too", () => js(() => document.querySelector(".agent-panel:not(.new-tab) .composer-editor")?.textContent.includes("保留这段草稿")));

  await js(() => document.querySelector('.agent-panel:not(.new-tab) button[aria-label="切换到浮窗模式"]').click());
  await waitFor("the floating-origin window", floatingWindow);
  await waitFor("the floating-origin renderer", () => floatJs(() => Boolean(document.querySelector(".agent-panel.floating"))));
  await floatJs(composerInstall);
  await floatJs(composerSet, `.agent-panel.floating ${COMPOSER}`, "float-origin");
  await waitFor("the floating-origin send is enabled", () => floatJs(() => !document.querySelector(".agent-panel.floating button.send")?.disabled));
  await floatJs(() => document.querySelector(".agent-panel.floating .composer-editor").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  await waitFor("the floating-origin reply is streaming", async () => held && floatJs(() => document.querySelector(".agent-panel.floating .agent-log")?.textContent.includes("float-before-")));
  assert.equal(await floatJs(() => document.querySelector(".agent-panel.floating .agent-log")?.textContent.split("float-before-").length - 1), 1);
  await floatJs(() => document.querySelector('.agent-panel.floating button[aria-label="切换到侧边栏模式"]').click());
  await waitFor("the completed floating-origin task attaches", async () => !floatingWindow() && (await js(() => window.piBrowser.shell.layout())).panelVisible);
  await waitFor("the streaming prefix reaches the dock once", () => js(() => document.querySelector(".agent-panel:not(.new-tab) .agent-log")?.textContent.includes("float-before-")));
  assert.equal(await js(() => document.querySelector(".agent-panel:not(.new-tab) .agent-log")?.textContent.split("float-before-").length - 1), 1, "the running transfer does not duplicate its earlier deltas");
  assert(held, "the floating-origin task is still running after the transfer");
  stream(held, "float-origin-ok");
  held = null;
  await waitFor("the floating-origin reply completes on the dock", () => js(() => document.querySelector(".agent-panel:not(.new-tab) .agent-log")?.textContent.includes("float-origin-ok")));
  assert.equal(await js(() => document.querySelector(".agent-panel:not(.new-tab) .agent-log")?.textContent.split("float-before-").length - 1), 1, "the prefix survives completion exactly once");
  assert.equal(await js(() => document.querySelector(".agent-panel:not(.new-tab) .agent-log")?.textContent.split("float-origin-ok").length - 1), 1, "post-transfer deltas and done apply exactly once");

  await js(() => document.querySelector('.agent-panel:not(.new-tab) button[aria-label="切换到浮窗模式"]').click());
  const raceWindow = await waitFor("the close-and-reopen race window", floatingWindow);
  await waitFor("the close-and-reopen race renderer", () => floatJs(() => Boolean(document.querySelector(".agent-panel.floating"))));
  const previousId = raceWindow.webContents.id;
  await floatJs(async () => {
    const state = await window.piBrowserFloatingPanel.state();
    void window.piBrowserFloatingPanel.close(state);
    void window.piBrowser.shell.openFloatingPanel(state);
    void window.piBrowser.shell.openFloatingPanel(state);
  });
  await waitFor("close and concurrent opens settle into a replacement", () => {
    const candidate = floatingWindow();
    return candidate && candidate.webContents.id !== previousId ? candidate : null;
  });
  await waitFor("the replacement renderer", () => floatJs(() => Boolean(document.querySelector(".agent-panel.floating"))));
  await delay(200);
  assert.equal(BrowserWindow.getAllWindows().filter((candidate) => candidate !== mainWindow && candidate.webContents.getURL().includes("view=agent-floating")).length, 1, "concurrent close and opens leave exactly one floating window per shell");
  await floatJs(() => document.querySelector('.agent-panel.floating button[aria-label="关闭"]').click());
  await waitFor("the concurrency fixture closes", async () => !floatingWindow());

  await js(() => window.piBrowser.shell.togglePanel(false));
  await waitFor("the dock before the crash fixture", () => js(() => !document.getElementById("agent-sidebar").hidden));
  await js(() => document.querySelector('.agent-panel:not(.new-tab) button[aria-label="切换到浮窗模式"]').click());
  const crashWindow = await waitFor("the crash fixture float", floatingWindow);
  await waitFor("the crash fixture renderer", () => floatJs(() => Boolean(document.querySelector(".agent-panel.floating"))));
  crashWindow.webContents.forcefullyCrashRenderer();
  await waitFor("a crashed floating renderer still closes its window", async () => !floatingWindow());
  console.log("PASS: floating panel — transfer merge/dedup, concurrent open/close, native bounds, resize/move, attach, independent close and crashed-renderer close");
}

main().then(() => 0, (error) => { console.error(error); return 1; }).then(async (code) => {
  if (process.env.PI_BROWSER_FLOATING_PANEL_PREVIEW === "1") return;
  if (held) held.destroy();
  server.close();
  server.closeAllConnections();
  for (const window of BrowserWindow.getAllWindows()) window.destroy();
  try { await removeProfile(profile); } finally { app.exit(code); }
});
