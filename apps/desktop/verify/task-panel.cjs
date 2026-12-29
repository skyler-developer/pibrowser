// Real-window check: the Agent sidebar keeps the user's own open/closed state while task tabs come to the
// front, while a task ends on a task page and after it ended; only the user's toggle changes it.
// TASK_PANEL_LAYOUT=vertical runs it with the vertical tab strip; TASK_PANEL_MODEL=real drives the agent
// with the configured real model instead of the fixture server.
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, webContents } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");

const REAL = process.env.TASK_PANEL_MODEL === "real";
const TAB_LAYOUT = process.env.TASK_PANEL_LAYOUT ?? "horizontal";
const profile = mkdtempSync(join(tmpdir(), "pibrowser-task-panel-"));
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

function stream(res, delta, finish_reason) {
  const base = { id: "chatcmpl-task-panel", object: "chat.completion.chunk" };
  const usage = { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 };
  const chunks = [{ ...base, choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] }, { ...base, choices: [{ index: 0, delta: {}, finish_reason }], usage }];
  res.writeHead(200, { "content-type": "text/event-stream" }).end(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n");
}

let base;
let claimTarget;
const openTaskGate = Promise.withResolvers();
const server = createServer((req, res) => {
  if (req.url === "/v1/chat/completions") {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const body = JSON.parse(raw);
      const user = body.messages.findLast((message) => message.role === "user")?.content;
      const intent = (typeof user === "string" ? user : user?.find((part) => part.type === "text")?.text)?.split("\n", 1)[0];
      const turn = body.messages.filter((message) => message.role === "tool").length;
      const call = (request_id, code) => stream(res, {
        content: "Checking the fixture page.",
        tool_calls: [{ index: 0, id: `call-${request_id}`, type: "function", function: { name: "browser_js", arguments: JSON.stringify({ effect: "read", request_id, code }) } }],
      }, "tool_calls");
      if (intent === "open-task-pages" && turn === 0) {
        return call("open-pages", `
          const a = await context.newPage(); await a.goto(${JSON.stringify(base + "/work?n=1")});
          const b = await context.newPage(); await b.goto(${JSON.stringify(base + "/work?n=2")});
          return 'opened';
        `);
      }
      if (intent === "open-task-pages") {
        void openTaskGate.promise.then(() => { if (!res.destroyed) stream(res, { content: "panel-ok" }, "stop"); });
        return;
      }
      if (intent === "claim-task-tab" && turn === 0) {
        return call("claim", `const claimed = await claimTab(${JSON.stringify(claimTarget)}); usePage(claimed); return 'claimed';`);
      }
      return stream(res, { content: "panel-ok" }, "stop");
    });
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(`<!doctype html><title>Panel fixture</title><p>Panel fixture page ${req.url}</p>`);
});

async function main() {
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  const window = await waitFor("shell window", () => BrowserWindow.getAllWindows()[0]);
  const js = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
  await waitFor("shell preload", () => js(() => Boolean(window.piBrowser?.settings)));
  const provider = REAL ? {} : { selectedModel: { providerId: "custom-panel-test", modelId: "test" }, customProviders: [{ id: "custom-panel-test", name: "Fixture", api: "openai-completions", baseUrl: `${base}/v1`, models: [{ id: "test" }] }] };
  await js((settings) => window.piBrowser.settings.save(settings), { tabLayout: TAB_LAYOUT, ...provider });
  const user = await js((url) => window.piBrowser.tabs.create(url), `${base}/user`);
  const list = () => js(() => window.piBrowser.tabs.list());
  const layout = () => js(() => window.piBrowser.shell.layout());
  const sidebarHidden = () => js(() => document.getElementById("agent-sidebar").hidden);
  const pageWidth = (url) => {
    const contents = webContents.getAllWebContents().find((item) => item.getURL().startsWith(url));
    return contents ? contents.executeJavaScript("innerWidth") : undefined;
  };
  const activate = (id) => js((tabId) => window.piBrowser.tabs.activate(tabId), id);
  const startTask = (fixturePrompt, realPrompt) => js((text) => window.piBrowser.agent.prompt(text, { mode: "local" }), REAL ? realPrompt : fixturePrompt);
  const finishTask = async (task, fixturePrompt) => {
    const outcome = await waitFor(`task ${fixturePrompt} finished`, () => JSON.parse(readFileSync(join(profile, "tasks", task, "task.json"), "utf8")).outcome, REAL ? 240_000 : 40_000);
    if (outcome !== "done") {
      console.error("task.json", readFileSync(join(profile, "tasks", task, "task.json"), "utf8").slice(0, 1500));
      try { console.error("receipts", readFileSync(join(profile, "tasks", task, "browser-receipts.jsonl"), "utf8").slice(-2500)); } catch { console.error("no browser receipts"); }
    }
    assert.equal(outcome, "done", `task ${fixturePrompt} outcome ${outcome}`);
    if (!REAL) {
      const messages = readFileSync(join(profile, "tasks", task, "task.jsonl"), "utf8").trim().split("\n")
        .map((line) => JSON.parse(line)).filter((event) => event.kind === "message");
      assert.deepEqual(messages.map(({ phase }) => phase), ["commentary", "final_answer"], "the real agent records the phase of a tool-preface and the answer");
    }
  };
  assert.equal((await layout()).tabLayout, TAB_LAYOUT, "the tab layout under test is applied");

  // Baseline: the user's tab is in front and the panel is open.
  await waitFor("user page loaded", () => pageWidth(`${base}/user`), 10_000);
  assert.equal((await layout()).panelVisible, true, "the panel is open by default");
  assert.equal(await sidebarHidden(), false);
  const userWidthOpen = await pageWidth(`${base}/user`);
  const openState = await layout();

  // The agent opens two task pages in the background: the user's tab stays in front with its panel.
  const task = await startTask("open-task-pages", `Open these two pages in the browser, each in its own new page, and tell me the text on each: ${base}/work?n=1 and ${base}/work?n=2`);
  if (REAL) await finishTask(task, "open-task-pages");
  const taskTabs = await waitFor("task pages opened", async () => {
    const tabs = (await list()).filter((tab) => tab.taskGroup && tab.id !== user.id && tab.url.startsWith(`${base}/work`));
    return tabs.length >= (REAL ? 1 : 2) ? tabs : undefined;
  });
  assert.ok(taskTabs.every((tab) => !tab.active), "task pages opened in the background");
  assert.ok((await list()).some((tab) => tab.id === user.id && tab.active), "the user's tab is still in front");
  assert.equal((await layout()).panelVisible, true, "opening task pages leaves the panel alone");
  assert.equal(await pageWidth(`${base}/user`), userWidthOpen);
  await waitFor("task pages loaded", () => pageWidth(taskTabs[0].url), 10_000);
  // The state the user left is the only thing that decides the panel from here on.
  let userState = true;
  if (!REAL) {
    assert.ok(taskTabs.every((tab) => tab.taskOperating), "the fixture holds the task open while the panel is checked");
    userState = await verifyDuringTask(taskTabs, openState, userWidthOpen);
    openTaskGate.resolve();
    await finishTask(task, "open-task-pages");
  }

  // The task ended with a task page in front: nothing reopens or closes the panel on its own, and the
  // pages it kept are regular tabs now.
  assert.equal((await layout()).panelVisible, userState, "the task ending leaves the panel as the user left it");
  assert.equal(await sidebarHidden(), !userState, "the sidebar shows the user's state");
  assert.ok((await list()).filter(({ id }) => taskTabs.some((tab) => tab.id === id)).every((tab) => !tab.taskOperating), "the kept pages are the user's own again");

  // The user's toggle is the only thing that changes it, on every tab.
  if (!userState) {
    await js(() => window.piBrowser.shell.togglePanel(false));
    await waitFor("the user's open lands", async () => !(await sidebarHidden()) && (await layout()).panelSidebarWidth === (await layout()).panelWidth);
  }
  await activate(user.id);
  await delay(150);
  assert.equal((await layout()).panelVisible, true, "the user's open stands on their own tab");
  await activate(taskTabs[0].id);
  await delay(150);
  assert.equal((await layout()).panelVisible, true, "a kept page after the task leaves the panel alone");
  await activate(user.id);
  await delay(150);
  claimTarget = taskTabs[taskTabs.length - 1].id;
  await finishTask(await startTask("claim-task-tab", `Use claimTab to take over the tab with id ${claimTarget} (it is in tabList()), then reply done.`), "claim-task-tab");
  const claimed = (await list()).find((tab) => tab.id === claimTarget);
  assert.equal(claimed?.active, false, "claiming a tab leaves it where the user left it");
  assert.ok((await list()).some((tab) => tab.id === user.id && tab.active), "the user's tab is still in front after a claim");
  assert.equal(claimed.taskGroup, undefined, "the claimed tab left its task group");
  assert.equal((await layout()).panelVisible, true, "claiming a tab leaves the panel alone");
  console.log(`PASS [${TAB_LAYOUT}${REAL ? " real model" : ""}] task pages, a task ending and claimed tabs leave the panel to the user`);

  async function verifyDuringTask(taskTabs, openState, userWidthOpen) {
    // A task page in front leaves the panel exactly as it is: no width transition, no change.
    await activate(taskTabs[0].id);
    const widths = [];
    const deadline = Date.now() + 500;
    while (Date.now() < deadline) {
      widths.push((await layout()).panelSidebarWidth);
      await delay(50);
    }
    assert.deepEqual([...new Set(widths)], [openState.panelSidebarWidth], `the panel width never moved: ${widths}`);
    assert.equal((await layout()).panelVisible, true, "a task page in front does not close the panel");
    assert.equal(await sidebarHidden(), false);
    const taskWidthOpen = await pageWidth(taskTabs[0].url);

    // Task page to task page, and back to the user's tab: the same state.
    if (taskTabs[1]) {
      await activate(taskTabs[1].id);
      await delay(150);
      assert.equal((await layout()).panelVisible, true, "task to task keeps the panel open");
    }
    await activate(user.id);
    await delay(150);
    assert.equal((await layout()).panelVisible, true, "back on the user's tab nothing changed");
    await waitFor("user page width unchanged", async () => (await pageWidth(`${base}/user`)) === userWidthOpen);

    // The user's own close on a task page is never undone.
    await activate(taskTabs[0].id);
    await delay(150);
    await js(() => window.piBrowser.shell.togglePanel(false));
    await waitFor("the user's close lands", async () => (await sidebarHidden()) && (await layout()).panelSidebarWidth === 0);
    assert.equal((await layout()).panelVisible, false);
    const taskWidthClosed = await waitFor("task page widens", async () => { const width = await pageWidth(taskTabs[0].url); return width > taskWidthOpen ? width : undefined; });
    console.log(`[${TAB_LAYOUT}] task page width ${taskWidthOpen} -> ${taskWidthClosed} after the user's close`);
    await activate(user.id);
    await delay(150);
    assert.equal((await layout()).panelVisible, false, "a manual close on a task page is not undone on the user's tab");
    if (taskTabs[1]) {
      await activate(taskTabs[1].id);
      await delay(150);
      assert.equal((await layout()).panelVisible, false, "nor on another task page");
    }

    // Reopening on the user's own tab stands on task pages too.
    await activate(user.id);
    await delay(100);
    await js(() => window.piBrowser.shell.togglePanel(false));
    await waitFor("the user's open lands", async () => !(await sidebarHidden()) && (await layout()).panelSidebarWidth === (await layout()).panelWidth);
    assert.equal((await layout()).panelVisible, true);
    await waitFor("user page width restored", async () => (await pageWidth(`${base}/user`)) === userWidthOpen);
    await activate(taskTabs[0].id);
    await delay(150);
    assert.equal((await layout()).panelVisible, true, "an open made on the user's tab stands on task pages");
    await waitFor("task page width restored", async () => (await pageWidth(taskTabs[0].url)) === taskWidthOpen);

    // Leave a task page in front with the panel closed by the user: the task ends in this state.
    await js(() => window.piBrowser.shell.togglePanel(false));
    await waitFor("closed again", async () => (await sidebarHidden()) && (await layout()).panelSidebarWidth === 0);
    return false;
  }
}

main().then(() => 0, (error) => { console.error(error); return 1; }).then(async (code) => {
  openTaskGate.resolve();
  server.close();
  server.closeAllConnections();
  for (const window of BrowserWindow.getAllWindows()) window.destroy();
  try { await removeProfile(profile); } finally { app.exit(code); }
});
