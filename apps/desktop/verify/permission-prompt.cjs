// Verify the permission prompt (E4) in Electron: the built shell, a disposable profile and loopback
// fixture pages that ask for location and notifications. Chrome's prompt is the reference: a chip in
// the omnibox asks the question, the bubble in its own native view under the chip names the site and
// lists the request with the choices as stacked tonal buttons and no default action, Escape closes
// the bubble and keeps the request behind the chip, a decision turns the chip into a confirmation, and
// a block made for the site is applied to the next request without a prompt.
const assert = require("node:assert/strict");
const { mkdtemp, mkdir, writeFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { app, BrowserWindow, webContents } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");

const watchdog = setTimeout(() => { console.error("permission prompt verification timed out"); app.exit(1); }, 120_000);

/** Asks for the location when `ask` is clicked and records the outcome code in `document.title`; `askNotify`
 * records the notifications answer in `document.body.dataset.notify`. */
const geolocationPage = `<!doctype html><title>geo</title><body style="margin:0;font:16px sans-serif"><button id="ask">ask</button><button id="askNotify">notify</button><script>
document.getElementById("ask").onclick = () => {
  navigator.geolocation.getCurrentPosition(() => { document.title = "geo:ok"; }, (error) => { document.title = "geo:" + error.code; });
};
document.getElementById("askNotify").onclick = async () => {
  document.body.dataset.notify = await Notification.requestPermission();
};
</script></body>`;
/** Asks for notification permission when `ask` is clicked and records the answer in `document.title`. */
const notificationsPage = `<!doctype html><title>notify</title><body style="margin:0;font:16px sans-serif"><button id="ask">ask</button><script>
document.getElementById("ask").onclick = async () => { document.title = "notify:" + await Notification.requestPermission(); };
</script></body>`;

async function until(label, predicate, budget = 8000) {
  const end = Date.now() + budget;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail(`timed out: ${label}`);
}

async function main() {
  const profile = await mkdtemp(join(tmpdir(), "pibrowser-permission-"));
  app.on("before-quit", (event) => event.preventDefault());
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(request.url === "/geo" ? geolocationPage : notificationsPage);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    app.setPath("userData", profile);
    const workspaceDir = join(profile, "workspace");
    await mkdir(workspaceDir);
    await writeFile(join(profile, "settings.json"), JSON.stringify({ workspaceDir, chromeImportPromptDismissed: true }));
    // The UI language is pinned, so the prompt's copy can be asserted by name on any machine.
    app.getLocale = () => "zh-CN";
    await import("../out/main/index.js");
    await until("browser shell", () => BrowserWindow.getAllWindows().length > 0);
    const window = BrowserWindow.getAllWindows()[0];
    window.show(); window.focus(); app.focus({ steal: true });
    const js = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
    const openTab = async (path) => {
      const url = `${base}${path}`;
      const summary = await js((target) => window.piBrowser.tabs.create(target), url);
      await until("page loads", () => webContents.getAllWebContents().some((contents) => contents.getURL() === url && !contents.isLoadingMainFrame()));
      return { summary, contents: webContents.getAllWebContents().find((candidate) => candidate.getURL() === url) };
    };
    const ask = (tab) => tab.contents.executeJavaScript("document.getElementById('ask').click()");
    /** The one webContents whose URL marks the permission bubble view. */
    const bubble = () => webContents.getAllWebContents().find((candidate) => candidate.getURL().includes("view=permission"));
    const bubbleState = async () => {
      await until("the permission bubble view exists", () => Boolean(bubble()));
      const contents = bubble();
      await until("bubble drew the request", async () => (await contents.executeJavaScript("Boolean(document.querySelector('.permission-bubble'))")));
      return contents.executeJavaScript(`(() => ({
        title: document.querySelector('.permission-title').textContent,
        strong: document.querySelector('.permission-title strong').textContent,
        lines: [...document.querySelectorAll('.permission-lines li')].map((line) => line.textContent),
        buttons: [...document.querySelectorAll('.permission-buttons button')].map((button) => button.textContent),
        focusOnButton: document.activeElement?.closest('button') !== null,
        focusInBubble: document.activeElement?.classList.contains('permission-bubble') ?? false,
      }))()`);
    };
    const chip = () => js(() => {
      const node = document.querySelector(".permission-chip");
      return node ? { text: node.textContent, expanded: node.getAttribute("aria-expanded"), collapsed: node.classList.contains("collapsed"), confirmation: node.classList.contains("confirmation") } : null;
    });
    const clickButton = async (label) => {
      await until("the permission bubble view exists", () => Boolean(bubble())).catch(async (error) => {
        console.log(`[permission verify] no bubble: views=${JSON.stringify(webContents.getAllWebContents().map((candidate) => candidate.getURL()))} chip=${JSON.stringify(await chip())}`);
        throw error;
      });
      const contents = bubble();
      await until("the bubble drew its buttons", async () => (await contents.executeJavaScript("document.querySelectorAll('.permission-buttons button').length")) > 0);
      // The main process closes the view as soon as the decision lands, possibly before this script's reply.
      return contents.executeJavaScript(`(() => { const button = [...document.querySelectorAll('.permission-buttons button')].find((b) => b.textContent === ${JSON.stringify(label)}); if (!button) throw new Error("no button " + ${JSON.stringify(label)}); button.click(); return true; })()`)
        .catch((error) => { if (!/Render frame was disposed/.test(String(error))) throw error; return true; });
    };

    // Location: Chrome's three choices, with the site named without its scheme.
    const step = (name) => console.log(`[permission verify] ${name}`);
    /** Reloads the location page and waits for its fresh document: the old one is marked first, since a granted
     * request can leave its title unchanged. */
    const reloadGeo = async () => {
      await geo.contents.executeJavaScript("document.title = 'stale'");
      await geo.contents.reload();
      await until("page loads again", async () => (await geo.contents.executeJavaScript("document.title")) === "geo" && !geo.contents.isLoadingMainFrame());
    };
    step("open geo tab");
    const geo = await openTab("/geo");
    assert.equal(await chip(), null, "no chip before the page asks");
    step("ask location");
    await ask(geo);
    await until("chip asks the location question", async () => (await chip())?.text === "允许使用位置信息？");
    assert.equal((await chip()).expanded, "true", "the bubble opens with the request");
    let state = await bubbleState();
    assert.deepEqual({ strong: state.strong, rest: state.title.slice(state.strong.length) }, { strong: new URL(base).host, rest: " 想要：" }, "the title names the host in bold, then 'wants to'");
    assert.deepEqual(state.lines, ["使用位置信息"], "one line per permission in Chrome's wording");
    assert.deepEqual(state.buttons, ["每次访问时都允许", "仅限这一次", "一律不允许"], "Chrome's three choices in its order");
    assert.equal(state.focusOnButton, false, "no button has focus: the prompt has no default action");
    assert.equal(state.focusInBubble, true, "the bubble itself takes focus");
    if (process.env.PI_BROWSER_VERIFY_CAPTURES) {
      const { writeFile: writeCapture } = require("node:fs/promises");
      await writeCapture(join(process.env.PI_BROWSER_VERIFY_CAPTURES, "permission-shell.png"), (await window.capturePage()).toPNG());
      await writeCapture(join(process.env.PI_BROWSER_VERIFY_CAPTURES, "permission-bubble.png"), (await bubble().capturePage()).toPNG());
    }

    // Escape closes the bubble; the request stays behind the chip, which reopens it when clicked.
    step("escape closes the bubble");
    const escapeTarget = bubble();
    escapeTarget.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    await until("Escape closed the bubble", () => !bubble());
    await until("chip stays with the request", async () => (await chip())?.expanded === "false");
    assert.equal((await chip()).text, "允许使用位置信息？", "the chip keeps its question");
    step("chip reopens the bubble");
    await js(() => document.querySelector(".permission-chip").click());
    await until("the chip reopened the bubble", () => Boolean(bubble()));
    state = await bubbleState();
    assert.deepEqual(state.buttons, ["每次访问时都允许", "仅限这一次", "一律不允许"], "the reopened bubble shows the same request");

    // Allow this time: the bubble goes with the answer and the chip confirms the one-time grant.
    step("address bar, tab switch, navigation");
    // The address bar taking the keyboard closes the bubble. The harness must hand the shell renderer the
    // keyboard first: a pointer event sent to it does not move native focus, and a programmatic focus() on a
    // document without the keyboard fires no focus event.
    window.webContents.focus();
    await until("the shell has the keyboard", () => js(() => document.hasFocus()));
    await js(() => document.querySelector(".omnibox .input").focus());
    await until("the address bar closed the bubble", () => !bubble()).catch(async (error) => {
      console.log(`[permission verify] after address focus: chip=${JSON.stringify(await chip())} active=${await js(() => document.activeElement?.className)} hasFocus=${await js(() => document.hasFocus())}`);
      throw error;
    });
    await until("the chip keeps the request", async () => (await chip())?.expanded === "false");
    await js(() => document.querySelector(".permission-chip").click());
    await until("the chip reopened the bubble after the address bar", () => Boolean(bubble()));
    // A real click on the chip moves focus to it; the programmatic one leaves the address bar focused, and a
    // request that arrives while the address bar has focus shows only the chip.
    await js(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
    const otherTab = await js(async (geoId) => (await window.piBrowser.tabs.list()).find((tab) => tab.id !== geoId)?.id, geo.summary.id);
    await js((id) => window.piBrowser.tabs.activate(id), otherTab);
    await until("another tab hides the chip", async () => (await chip()) === null && !bubble());
    await js((id) => window.piBrowser.tabs.activate(id), geo.summary.id);
    await until("back on the tab the bubble reopens", () => Boolean(bubble())).catch(async (error) => {
      console.log(`[permission verify] after returning: chip=${JSON.stringify(await chip())} views=${JSON.stringify(webContents.getAllWebContents().map((candidate) => candidate.getURL()))} active=${JSON.stringify(await js(async () => (await window.piBrowser.tabs.list()).find((tab) => tab.active)?.id))} geo=${geo.summary.id}`);
      throw error;
    });
    assert.equal((await chip())?.expanded, "true", "the request's bubble was still marked open");
    await geo.contents.executeJavaScript("location.href = '/notify'");
    await until("navigation dropped the prompt", async () => (await chip()) === null && !bubble());
    await until("the other page loads", () => !geo.contents.isLoadingMainFrame() && geo.contents.getURL() === `${base}/notify`);
    await geo.contents.loadURL(`${base}/geo`);
    await until("page loads again", () => !geo.contents.isLoadingMainFrame() && geo.contents.getURL() === `${base}/geo`);
    // An address bar that merely keeps the focused element (the user clicked it earlier, then went back to the
    // page) is not typing: the request still opens its bubble.
    window.webContents.focus();
    await until("the shell has the keyboard again", () => js(() => document.hasFocus()));
    await js(() => document.querySelector(".omnibox .input").focus());
    geo.contents.focus();
    await ask(geo);
    await until("chip asks after the navigation", async () => (await chip())?.text === "允许使用位置信息？");
    assert.equal((await chip())?.expanded, "true", "a request during page use opens its bubble although the address bar holds the focused element");
    await bubbleState();
    // A request that arrives while the user types in the address bar shows only its chip, as Chrome's does, until
    // the chip is clicked. The request that was waiting is superseded: it is refused and nothing is recorded.
    window.webContents.focus();
    await until("the shell has the keyboard for typing", () => js(() => document.hasFocus()));
    await js(() => document.querySelector(".omnibox .input").focus());
    await until("the address bar closed the bubble", () => !bubble());
    window.webContents.sendInputEvent({ type: "keyDown", keyCode: "x" });
    window.webContents.sendInputEvent({ type: "char", keyCode: "x" });
    window.webContents.sendInputEvent({ type: "keyUp", keyCode: "x" });
    await until("the address bar holds a draft", () => js(() => document.querySelector(".omnibox .input").value.endsWith("x")));
    // Notifications ask without a user gesture, so one can arrive while the user's hands are on the omnibox.
    await geo.contents.executeJavaScript("document.getElementById('askNotify').click()");
    await until("chip asks while typing", async () => (await chip())?.text === "接收通知？" && (await chip())?.expanded === "false").catch(async (error) => {
      console.log(`[permission verify] while typing: chip=${JSON.stringify(await chip())} address=${JSON.stringify(await js(() => ({ value: document.querySelector(".omnibox .input").value })))} bubble=${Boolean(bubble())} title=${await geo.contents.executeJavaScript("document.title")} notify=${await geo.contents.executeJavaScript("document.body.dataset.notify ?? ''")}`);
      throw error;
    });
    assert.equal(await bubble(), undefined, "no bubble opens over a draft being typed");
    await until("the superseded request is refused", async () => (await geo.contents.executeJavaScript("document.title")) === "geo:1");
    // The chip, once clicked, opens the superseding request's own choices: notifications offer allow and block,
    // since no one-time grant exists for them.
    window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    await js(() => document.querySelector(".permission-chip").click());
    state = await bubbleState();
    assert.deepEqual(state.lines, ["显示通知"], "the notifications line");
    assert.deepEqual(state.buttons, ["允许", "屏蔽"], "two choices where no one-time grant exists");
    await clickButton("允许");
    await until("the page is granted notifications", async () => (await geo.contents.executeJavaScript("document.body.dataset.notify ?? ''")) === "granted");
    await until("chip confirms the grant", async () => (await chip())?.text === "已允许");
    await until("the confirmation goes away", async () => (await chip()) === null, 6000);
    // The user leaves the address bar; it reverts its draft, so the next request opens its bubble.
    window.webContents.focus();
    await until("the shell has the keyboard again", () => js(() => document.hasFocus()));
    window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    await until("the address bar holds no draft", () => js(() => !document.querySelector(".omnibox .input").value.endsWith("x")));
    await geo.contents.executeJavaScript("document.title = 'geo'");
    await ask(geo);
    await until("chip asks again", async () => (await chip())?.text === "允许使用位置信息？");
    await bubbleState();
    await clickButton("仅限这一次");
    await until("the bubble is gone", () => !bubble());
    await until("chip confirms the one-time grant", async () => (await chip())?.text === "这次已允许");
    assert.notEqual(await geo.contents.executeJavaScript("document.title"), "geo:1", "a granted request is not refused");

    // Never allow: the page is refused and the choice is applied to the site's next request.
    step("never allow");
    await until("the confirmation goes away", async () => (await chip()) === null, 6000);
    await reloadGeo();
    await ask(geo);
    await until("chip asks again", async () => (await chip())?.text === "允许使用位置信息？");
    await clickButton("一律不允许");
    await until("the page is refused", async () => (await geo.contents.executeJavaScript("document.title")) === "geo:1");
    await until("the bubble is gone", () => !bubble());
    await until("chip confirms the block", async () => (await chip())?.text === "不允许");
    await until("the confirmation goes away", async () => (await chip()) === null, 6000);
    await reloadGeo();
    await ask(geo);
    await until("the stored block refuses the request", async () => (await geo.contents.executeJavaScript("document.title")) === "geo:1");
    assert.equal(await chip(), null, "a blocked site asks without a prompt");

    // Notifications: the grant made for the site answers its next request without a prompt.
    step("notifications");
    const notify = await openTab("/notify");
    await ask(notify);
    await until("the stored grant answers the page", async () => (await notify.contents.executeJavaScript("document.title")) === "notify:granted");
    assert.equal(await chip(), null, "a granted site asks without a prompt");

    console.log("permission prompt verification passed");
  } finally {
    server.close();
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    await removeProfile(profile);
  }
}

app.whenReady().then(() => main().then(() => app.exit(0), (error) => { console.error(error); app.exit(1); }));
