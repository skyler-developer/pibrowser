// Verify the page context menu (matrix E1) in Electron: real right-clicks on a local fixture page,
// with a disposable profile. The native menu is intercepted before it shows; its items and what they
// do are checked against Chrome's variants.
const assert = require("node:assert/strict");
const { existsSync, readFileSync, statSync } = require("node:fs");
const { mkdtemp, mkdir, writeFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { basename, join } = require("node:path");
const { app, BrowserWindow, clipboard, dialog, Menu, webContents } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");

const watchdog = setTimeout(() => { console.error("page menu verification timed out"); app.exit(1); }, 60_000);

// A 2x2 opaque PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGP4z8DwHwyBNAMDAwMABksD/3ypXwAAAABJRU5ErkJggg==";

const page = `<!doctype html><title>Menu fixture</title><body style="margin:0;font:16px sans-serif">
<input id="field" style="position:absolute;left:10px;top:10px;width:240px;height:30px" value="typed text">
<p id="text" style="position:absolute;left:10px;top:60px;width:320px">selected words here</p>
<a id="link" href="/target" style="position:absolute;left:10px;top:140px">a link</a>
<img id="pic" src="data:image/png;base64,${PNG}" width="100" height="100" style="position:absolute;left:10px;top:220px">
</body>`;

async function until(label, predicate) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail(`timed out: ${label}`);
}

async function main() {
  const profile = await mkdtemp(join(tmpdir(), "pibrowser-page-menu-"));
  app.on("before-quit", (event) => event.preventDefault());
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(page);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/page`;
  const originalPopup = Menu.prototype.popup;
  const originalSaveDialog = dialog.showSaveDialog;
  let popup;
  let saveTarget = "";
  let offeredName = "";
  try {
    app.setPath("userData", profile);
    const workspaceDir = join(profile, "workspace");
    await mkdir(workspaceDir);
    await writeFile(join(profile, "settings.json"), JSON.stringify({ workspaceDir, chromeImportPromptDismissed: true }));
    Menu.prototype.popup = function () { popup = this; };
    dialog.showSaveDialog = async (_window, options) => {
      offeredName = basename(options.defaultPath);
      return { canceled: false, filePath: saveTarget };
    };
    await import("../out/main/index.js");
    await until("browser shell", () => BrowserWindow.getAllWindows().length > 0);
    const window = BrowserWindow.getAllWindows()[0];
    const js = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
    await js((target) => window.piBrowser.tabs.create(target), url);
    await until("fixture page loads", () => webContents.getAllWebContents().some((contents) => contents.getURL() === url && !contents.isLoadingMainFrame()));
    const contents = webContents.getAllWebContents().find((candidate) => candidate.getURL() === url);

    /** A real right-click at a point of the fixture; returns the menu it opened, as "items / | / items". */
    const rightClick = async (x, y, expectedId) => {
      popup = undefined;
      const landed = await contents.executeJavaScript(`(() => {
        const element = document.elementFromPoint(${x}, ${y});
        const rects = [...document.querySelectorAll("input,p,a,img")].map((node) => node.id + ":" + JSON.stringify(node.getBoundingClientRect().toJSON())).join(";");
        return (element ? element.tagName + "#" + element.id : "none") + " zoom=" + window.devicePixelRatio + " " + rects;
      })()`);
      assert.equal(landed.split(" ")[0].split("#")[1] ?? "", expectedId, `the click lands on the fixture element: ${landed}`);
      for (let attempt = 0; attempt < 3 && !popup; attempt++) {
        contents.sendInputEvent({ type: "mouseDown", x, y, button: "right", clickCount: 1 });
        contents.sendInputEvent({ type: "mouseUp", x, y, button: "right", clickCount: 1 });
        const end = Date.now() + 1500;
        while (!popup && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 30));
      }
      await until(`context menu over #${expectedId}`, () => Boolean(popup));
      return { menu: popup, outline: popup.items.map((item) => item.type === "separator" ? "|" : item.label).join(" / ") };
    };
    const click = (menu, label) => {
      const item = menu.items.find((entry) => entry.label === label);
      assert(item, `menu has "${label}"`);
      assert.notEqual(item.enabled, false, `"${label}" is enabled`);
      item.click();
    };

    // A plain page and a selection carry the page translation entry (Chrome's Translate position);
    // a link or an image context does not. The label mirrors the main process's own locale mapping
    // (computed here because app.getLocale() is only settled after ready).
    const locale = app.getLocale().toLowerCase();
    const translateTarget = locale.startsWith("zh") ? "中文" : locale.startsWith("en") ? "English" : (() => {
      const base = /^[a-z]{2,3}/.exec(locale)?.[0];
      try {
        return (base && new Intl.DisplayNames(["en"], { type: "language" }).of(base)) || locale;
      } catch {
        return locale;
      }
    })();
    const translateItem = `翻译为${translateTarget}`;
    const pageItems = `Back / Forward / Reload / | / ${translateItem} / | / Save As… / Print… / | / View Page Source / Inspect`;
    const pageItemsWithoutTranslate = "Back / Forward / Reload / | / Save As… / Print… / | / View Page Source / Inspect";
    assert.equal((await rightClick(500, 400, "")).outline, pageItems, "plain page");
    await contents.executeJavaScript("getSelection().selectAllChildren(document.getElementById('text'))");
    assert.equal((await rightClick(100, 85, "text")).outline, `Copy / Search Google for "selected words here" / | / ${pageItems}`, "selected text");
    await contents.executeJavaScript("getSelection().removeAllRanges()");
    assert.equal((await rightClick(40, 148, "link")).outline, `Open Link in New Tab / Open Link in New Window / | / Save Link As… / Copy Link Address / Copy Link Text / | / ${pageItemsWithoutTranslate}`, "link");
    assert.equal(
      (await rightClick(50, 260, "pic")).outline,
      `Open Image in New Tab / Save Image As… / Copy Image / Copy Image Address / Search Image with Google Lens / | / ${pageItemsWithoutTranslate}`,
      "image",
    );
    assert.equal((await rightClick(100, 25, "field")).outline, "Undo / Redo / | / Cut / Copy / Paste / Select All", "text field");

    // What the items do.
    click((await rightClick(50, 260, "pic")).menu, "Copy Image");
    await until("the image is on the clipboard", () => clipboard.has("image/png"));
    clipboard.clear();

    saveTarget = join(profile, "pic.png");
    click((await rightClick(50, 260, "pic")).menu, "Save Image As…");
    await until("Save Image As… writes the chosen file", () => existsSync(saveTarget));
    assert.equal(statSync(saveTarget).size, Buffer.from(PNG, "base64").length);
    assert.equal(offeredName, "download", "an image without a file name in its address is offered as download");

    saveTarget = join(profile, "page.html");
    click((await rightClick(500, 400, "")).menu, "Save As…");
    await until("Save As… writes the chosen file", () => existsSync(saveTarget));
    assert.match(readFileSync(saveTarget, "utf8"), /selected words here/);

    const target = new URL("/target", url).href;
    click((await rightClick(40, 148, "link")).menu, "Open Link in New Tab");
    await until("the link opens a tab with its address", () => webContents.getAllWebContents().some((candidate) => candidate.getURL() === target));
    clipboard.clear();
    click((await rightClick(40, 148, "link")).menu, "Copy Link Text");
    await until("the link text is on the clipboard", () => clipboard.readText().then((text) => text === "a link"));

    click((await rightClick(500, 400, "")).menu, "View Page Source");
    await until("the source opens in a tab", () => webContents.getAllWebContents().some((candidate) => candidate.getURL().startsWith("view-source:") && !candidate.isLoadingMainFrame()));
    const source = webContents.getAllWebContents().find((candidate) => candidate.getURL().startsWith("view-source:"));
    assert.match(await source.executeJavaScript("document.body.innerText"), /<p id="text"/);

    click((await rightClick(500, 400, "")).menu, "Inspect");
    await until("Inspect opens the page's devtools", () => contents.isDevToolsOpened());
    contents.closeDevTools();
    console.log("page menu verification passed");
  } finally {
    Menu.prototype.popup = originalPopup;
    dialog.showSaveDialog = originalSaveDialog;
    server.close();
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    await removeProfile(profile);
  }
}

app.whenReady().then(() => main().then(() => app.exit(0), (error) => { console.error(error); app.exit(1); }));
