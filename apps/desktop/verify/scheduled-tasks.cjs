const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, nativeTheme, powerMonitor } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");
const { pinDebugPort } = require("./pin-debug-port.cjs");

const profile = mkdtempSync(join(tmpdir(), "pibrowser-schedules-"));
app.setPath("userData", profile);
app.getLocale = () => "zh-CN";
app.on("before-quit", (event) => event.preventDefault());
const held = Promise.withResolvers();
const stopHeld = Promise.withResolvers();
const requests = [];
let inventory;
const server = createServer((request, response) => {
  if (request.url !== "/v1/chat/completions") {
    response.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Schedule fixture page</title>");
    return;
  }
  let raw = "";
  request.on("data", (part) => { raw += part; });
  request.on("end", () => {
    const messages = JSON.parse(raw).messages;
    const text = messages.findLast((item) => item.role === "user")?.content;
    const prompt = typeof text === "string" ? text : text?.find((part) => part.type === "text")?.text;
    const intent = ["scheduled-first", "scheduled-second", "scheduled-stop"].find((value) => prompt?.includes(value));
    const tool = messages.findLast((item) => item.role === "tool");
    if (!tool) requests.push(intent);
    const reply = (delta, reason) => {
      if (response.destroyed) return;
      const chunk = (choice) => "data: " + JSON.stringify({ id: "schedule-fixture", object: "chat.completion.chunk", choices: [{ index: 0, ...choice }] }) + "\n\n";
      response.writeHead(200, { "content-type": "text/event-stream" }).end(
        chunk({ delta: { role: "assistant", ...delta }, finish_reason: null }) + chunk({ delta: {}, finish_reason: reason }) + "data: [DONE]\n\n",
      );
    };
    if (intent === "scheduled-first" && !tool) {
      const code = 'const work = page ?? await context.newPage(); await work.goto(' + JSON.stringify(base + "/task-owned") + '); const { tabs } = await tabList(); return { visible: tabs.filter(tab => tab.claimable).length, url: work.url() };';
      reply({ tool_calls: [{ index: 0, id: "call-schedule-inventory", type: "function", function: { name: "browser_js", arguments: JSON.stringify({ effect: "read", request_id: "schedule-inventory", code }) } }] }, "tool_calls");
    } else if (intent === "scheduled-first") {
      inventory = tool?.content;
      void held.promise.then(() => reply({ content: "schedule-fixture-complete" }, "stop"));
    } else if (intent === "scheduled-stop") {
      void stopHeld.promise.then(() => reply({ content: "schedule-fixture-complete" }, "stop"));
    } else {
      reply({ content: "schedule-fixture-complete" }, "stop");
    }
  });
});

// Only the scheduler clock is advanced, while Chromium input and model transport use real time.
const now = Date.now.bind(Date);
let base;
async function until(label, predicate, limit = 12_000) {
  const deadline = now() + limit;
  while (now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await delay(25);
  }
  assert.fail("Timed out: " + label);
}

async function main() {
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  base = "http://127.0.0.1:" + server.address().port;
  writeFileSync(join(profile, "settings.json"), JSON.stringify({
    workspaceDir: profile, chromeImportPromptDismissed: true,
    selectedModel: { providerId: "custom-scheduler-fixture", modelId: "schedule-fixture" },
    customProviders: [{ id: "custom-scheduler-fixture", name: "Fixture", api: "openai-completions", baseUrl: base + "/v1", models: [{ id: "schedule-fixture" }] }],
  }));
  const morning = new Date(2027, 0, 4, 9, 0).getTime();
  let clock = morning;
  Date.now = () => clock;
  pinDebugPort();
  await import("../out/main/index.js");
  const win = await until("browser window", () => BrowserWindow.getAllWindows()[0]);
  win.setContentSize(780, 680);
  win.show(); win.focus();
  await until("renderer loaded", () => !win.webContents.isLoading() && win.webContents.getURL().includes("index.html"));
  const js = (fn, ...args) => win.webContents.executeJavaScript("(" + fn + ")(..." + JSON.stringify(args) + ")");
  const click = async (name, selector = "button") => {
    const target = await until(name, () => js((label, selector) => {
      const button = [...document.querySelectorAll(selector)].find((element) => (element.getAttribute("aria-label") ?? element.textContent.trim()) === label
        && !element.disabled && !element.closest("[inert]") && element.getClientRects().length > 0);
      if (!button) return false;
      button.click();
      return true;
    }, name, selector));
    assert.ok(target);
  };
  const fill = (selector, value) => js((selector, value) => {
    const item = document.querySelector(selector);
    Object.getOwnPropertyDescriptor(item.constructor.prototype, "value").set.call(item, value);
    item.dispatchEvent(new Event("input", { bubbles: true }));
  }, selector, value);
  const schedules = () => js(() => window.piBrowser.scheduledTasks.list());
  const activeTab = () => js(async () => (await window.piBrowser.tabs.list()).find(({ active }) => active));
  const readTask = (id) => JSON.parse(readFileSync(join(profile, "tasks", id, "task.json"), "utf8"));

  const workbenchStart = await activeTab();
  const workbenchTabCount = (await js(() => window.piBrowser.tabs.list())).length;
  await click("展开历史会话");
  await click("定时任务", ".history-nav-item");
  await until("scheduled tasks tab", async () => (await activeTab())?.internalPage === "scheduled-tasks");
  const pageId = (await activeTab()).id;
  assert.equal(pageId, workbenchStart.id, "the workbench destination reuses the default tab");
  assert.equal((await js(() => window.piBrowser.tabs.list())).length, workbenchTabCount, "opening scheduled tasks adds no tab");
  await click("展开侧边栏", ".schedule-page button");
  await until("module selected in the sidebar", () => js(() => document.querySelector('.history-nav-item[aria-current="page"]')?.textContent === "定时任务"));
  await click("收起侧边栏");
  await click("创建任务", ".schedule-page header button");
  await fill(".schedule-form input[placeholder]", "首个定时任务");
  await fill(".schedule-form textarea", "scheduled-first");
  await click("添加执行时间段");
  await click("选择时间段");
  await click("11", ".schedule-time-hours button");
  await click("结束 --:--");
  await click("11", ".schedule-time-hours button");
  await click("15", ".schedule-time-minutes button");
  await click("11:00–11:15");
  nativeTheme.themeSource = "dark";
  await until("dialog remains within the dark workbench", () => js(() => {
    const dialog = document.querySelector(".schedule-dialog").getBoundingClientRect();
    const page = document.querySelector(".schedule-page").getBoundingClientRect();
    return matchMedia("(prefers-color-scheme: dark)").matches && dialog.top >= page.top && dialog.bottom <= page.bottom && dialog.width <= 470;
  }));
  await click("保存");
  const first = await until("saved schedule", async () => (await schedules())[0]);
  assert.deepEqual(first.windows, [{ start: "10:00", end: "10:30" }, { start: "11:00", end: "11:15" }]);
  assert.equal(first.frequency.kind, "weekly");
  await click("任务操作：首个定时任务");
  await click("暂停", '[role="menuitem"]');
  await until("paused", async () => (await schedules())[0]?.status === "paused");
  await click("任务操作：首个定时任务");
  await click("恢复", '[role="menuitem"]');

  await js((draft) => window.piBrowser.scheduledTasks.save(null, draft), { ...first, name: "第二个定时任务", prompt: "scheduled-second" });
  const userPage = await js((url) => window.piBrowser.tabs.create(url), base + "/unrelated");
  await until("unrelated tab loaded", async () => (await activeTab()).url.endsWith("/unrelated"));
  clock = new Date(2027, 0, 4, 10, 1).getTime();
  powerMonitor.emit("resume");
  await until("first job starts and second queues", async () => {
    const [a, b] = await schedules();
    return requests.includes("scheduled-first") && a.runs[0]?.outcome === "running" && b.queued;
  }, 30_000);
  assert.equal((await activeTab()).id, userPage.id, "background run does not take the foreground");
  assert.deepEqual(requests, ["scheduled-first"]);
  const firstRun = await until("first run id", async () => (await schedules())[0].runs[0].taskId);
  assert.equal(readTask(firstRun).sourceDetached, true);
  assert.equal(readTask(firstRun).mode, "local");
  let receipt;
  await until("no user tabs in the task inventory", () => {
    const file = readFileSync(join(profile, "tasks", firstRun, "task.jsonl"), "utf8");
    receipt = file.split("\n").filter(Boolean).map((line) => JSON.parse(line)).find((event) => event.kind === "browser-receipt" && ["ok", "error", "uncertain"].includes(event.status));
    return receipt;
  }, 30_000);
  assert.equal(receipt.status, "ok", JSON.stringify(receipt));
  await until("model receives task inventory", () => inventory);
  assert.match(JSON.stringify(inventory), /visible[^0-9]+0/);
  await until("task uses its own web page", () => js(async (url) => (await window.piBrowser.tabs.list()).some((tab) => tab.url === url && !tab.active), base + "/task-owned"), 30_000);
  held.resolve();
  await until("both tasks complete in order", async () => (await schedules()).every((entry) => entry.runCount === 1 && entry.runs[0]?.outcome === "done"), 30_000);
  assert.deepEqual(requests, ["scheduled-first", "scheduled-second"]);

  await js((id) => window.piBrowser.tabs.activate(id), pageId);
  await click("搜索定时任务");
  await fill(".schedule-search input", "第二个");
  await until("task search filters the rows", () => js(() => document.querySelectorAll(".schedule-task-row").length === 1));
  await click("卡片视图");
  await until("card layout", () => js(() => Boolean(document.querySelector(".schedule-rows.cards"))));
  nativeTheme.themeSource = "light";
  await click("任务操作：第二个定时任务");
  await click("运行记录", '[role="menuitem"]');
  const beforeConversationTabCount = (await js(() => window.piBrowser.tabs.list())).length;
  await click("查看会话");
  await until("persisted conversation opens in the workbench tab", () => js(() => document.querySelector(".agent-log")?.textContent.includes("schedule-fixture-complete")));
  assert.equal((await activeTab()).id, pageId, "a run conversation replaces the workbench route instead of adding a workspace tab");
  assert.equal((await js(() => window.piBrowser.tabs.list())).length, beforeConversationTabCount, "opening the run conversation adds no tab");
  await click("展开侧边栏");
  await click("定时任务", ".history-nav-item");
  await until("the scheduled route returns in the same tab", async () => (await activeTab()).id === pageId && (await activeTab()).internalPage === "scheduled-tasks");
  await click("任务操作：第二个定时任务");
  await click("删除", '[role="menuitem"]');
  await click("删除", '.schedule-dialog button');
  await until("confirmed deletion persisted", async () => (await schedules()).length === 1);
  await click("搜索定时任务");
  await fill(".schedule-search input", "首个");
  await click("任务操作：首个定时任务");
  await click("编辑", '[role="menuitem"]');
  await fill(".schedule-form textarea", "scheduled-stop");
  await click("保存");
  await until("edited prompt saved", async () => (await schedules())[0].prompt === "scheduled-stop");
  await click("任务操作：首个定时任务");
  await click("立即执行", '[role="menuitem"]');
  await until("manual run reaches the model", () => requests.includes("scheduled-stop"), 30_000);
  await click("任务操作：首个定时任务");
  await click("停止执行", '[role="menuitem"]');
  await until("manual run stops", async () => (await schedules())[0].runs[0].outcome === "cancelled", 30_000);
  assert.equal((await schedules())[0].runCount, 1);

  await js(() => window.piBrowser.shell.newTemporaryWindow());
  const incognito = await until("temporary window", () => BrowserWindow.getAllWindows().find((candidate) => candidate !== win));
  await until("temporary renderer loaded", () => !incognito.webContents.isLoading() && incognito.webContents.getURL().includes("index.html"));
  assert.equal(await incognito.webContents.executeJavaScript('window.piBrowser.scheduledTasks.list().then(() => false, () => true)'), true);
  incognito.close();
  await until("temporary window closes", () => incognito.isDestroyed());
  console.log("PASS scheduled task management, background execution, serial dispatch, conversation replay, and temporary-window isolation");
}

void main().then(() => 0, (error) => { console.error(error); return 1; }).then(async (code) => {
  Date.now = now;
  held.resolve();
  stopHeld.resolve();
  server.closeAllConnections();
  server.close();
  try { await removeProfile(profile); }
  catch (error) { console.error("Could not remove verification profile:", error); }
  finally { process.exit(code); }
});
