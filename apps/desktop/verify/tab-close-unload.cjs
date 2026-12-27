// A user close of a tab whose page has a beforeunload handler must ask before unloading (E7): the
// tab asks in the blocking dialog, 留在本页 keeps the tab without a Reopen Closed Tab entry, and
// 离开 closes it and keeps it for reopening. The model's closes take the closeTaskPage path and
// never ask; verify:task-browser covers those.
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, dialog } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");

const profile = mkdtempSync(join(tmpdir(), "pibrowser-tab-close-unload-"));
app.setPath("userData", profile);
app.getLocale = () => "zh-CN";

const guarded = createServer((request, response) => {
  response.writeHead(200, { "content-type": "text/html" });
  response.end('<!doctype html><title>unsaved form</title><script>window.addEventListener("beforeunload", (event) => { event.preventDefault(); event.returnValue = ""; });</script><p>unsaved form</p>');
});

async function until(label, predicate, limit = 15_000) {
  const deadline = Date.now() + limit;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await delay(25);
  }
  assert.fail("Timed out: " + label);
}

async function main() {
  await new Promise((resolve, reject) => { guarded.once("error", reject); guarded.listen(0, "127.0.0.1", resolve); });
  const guardedUrl = "http://127.0.0.1:" + guarded.address().port + "/guarded";
  writeFileSync(join(profile, "settings.json"), JSON.stringify({ workspaceDir: profile, chromeImportPromptDismissed: true }));
  await import("../out/main/index.js");
  const win = await until("browser window", () => BrowserWindow.getAllWindows()[0]);
  await until("renderer loaded", () => !win.webContents.isLoading() && win.webContents.getURL().includes("index.html"));
  const js = (fn, ...args) => win.webContents.executeJavaScript("(" + fn + ")(..." + JSON.stringify(args) + ")");
  const tabs = () => js(async () => window.piBrowser.tabs.list());

  await js((target) => window.piBrowser.tabs.create(target), guardedUrl);
  // The tab's URL is set before the document's script has run; wait for the page itself.
  await until("guarded tab loaded", async () => {
    const tab = (await tabs()).find((candidate) => candidate.url === guardedUrl);
    return tab !== undefined && !tab.loading && tab.title === "unsaved form";
  });
  const first = (await tabs()).find((tab) => tab.url === guardedUrl);

  let answer = 1; // 留在本页
  const prompts = [];
  dialog.showMessageBoxSync = (...args) => {
    prompts.push(args[0]);
    return answer;
  };

  await js((id) => window.piBrowser.tabs.close(id), first.id);
  await until("the unload dialog asks on a user close", () => prompts.length === 1);
  assert.equal(prompts[0].message, "离开此页面？");
  assert.deepEqual(prompts[0].buttons, ["离开", "留在本页"]);
  await delay(200);
  assert.equal((await tabs()).some((tab) => tab.id === first.id), true, "留在本页 keeps the tab");
  assert.equal(await js(() => window.piBrowser.tabs.reopenClosedTab()), null, "a kept close earns no Reopen Closed Tab entry");

  answer = 0; // 离开
  await js((id) => window.piBrowser.tabs.close(id), first.id);
  await until("the close proceeds after 离开", async () => !(await tabs()).some((tab) => tab.id === first.id));
  assert.equal(prompts.length, 2);

  const reopened = await js(() => window.piBrowser.tabs.reopenClosedTab());
  assert.equal(reopened?.url, guardedUrl, "离开 keeps the tab for Reopen Closed Tab");
  await until("reopened guarded tab loads", async () => {
    const tab = (await tabs()).find((candidate) => candidate.url === guardedUrl);
    return tab !== undefined && !tab.loading && tab.title === "unsaved form";
  });
  console.log("PASS: a user close asks the beforeunload dialog; 留在本页 keeps the tab without a history entry; 离开 closes it and Shift-Cmd-T reopens it");
}

const watchdog = setTimeout(() => { console.error("tab close unload verification timed out"); app.exit(1); }, 90_000);
main().then(async () => {
  clearTimeout(watchdog);
  guarded.closeAllConnections();
  guarded.close();
  try { await removeProfile(profile); }
  catch (error) { console.error("Could not remove verification profile:", error); }
  app.exit(0);
}).catch((error) => {
  console.error(error);
  clearTimeout(watchdog);
  app.exit(1);
});
