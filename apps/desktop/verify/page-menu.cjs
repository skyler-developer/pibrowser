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
const ts = require("typescript");

function loadLocales(path) {
  const source = readFileSync(path, "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS } }).outputText;
  const loaded = { exports: {} };
  new Function("exports", "module", "require", code)(loaded.exports, loaded, require);
  return loaded.exports.UI_LOCALES;
}

const desktopLocales = loadLocales(join(__dirname, "../src/shared/ui-locales.ts"));
const pluginLocales = loadLocales(join(__dirname, "../../../packages/plugin-sdk/src/ui-locales.ts"));

function languageForLocale(locale) {
  try {
    const { language, script, region } = new Intl.Locale(locale.replaceAll("_", "-"));
    if (language === "zh" || language === "yue") {
      if (script === "Hans") return "zh";
      return script === "Hant" || ["TW", "HK", "MO"].includes(region) ? "zh-TW" : "zh";
    }
    return ["en", "es", "hi", "ar", "pt", "ru", "ja", "de", "fr", "ko", "it", "id"].includes(language) ? language : "en";
  } catch {
    return "en";
  }
}

function localized(catalogs, language, zh, en) {
  if (language === "zh") return zh;
  if (language === "en") return en;
  return catalogs[language].messages[`${zh.length}:${zh}${en}`];
}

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
  const originalGetLocale = app.getLocale;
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
    const requestedLocale = process.env.PI_BROWSER_VERIFY_UI_LANGUAGE;
    if (requestedLocale) app.getLocale = () => requestedLocale;
    await import("../out/main/index.js");
    await until("browser shell", () => BrowserWindow.getAllWindows().length > 0);
    const window = BrowserWindow.getAllWindows()[0];
    const js = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
    const launchLanguage = languageForLocale(app.getLocale());
    const desktopText = (zh, en) => localized(desktopLocales, launchLanguage, zh, en);
    const pluginText = (zh, en) => localized(pluginLocales, launchLanguage, zh, en);
    const expected = {
      tab: pluginText("新标签页", "New Tab"), newTab: pluginText("新建标签页", "New Tab"), tabs: pluginText("标签页", "Tabs"),
      history: desktopText("历史记录", "History"), permission: desktopText("权限模式", "Permission mode"),
      modes: [desktopText("本地", "Local"), desktopText("对话", "Chat")], goal: desktopText("目标模式", "Goal mode"), send: desktopText("发送", "Send"),
      suggestionLabels: [desktopText("总结", "Summarize"), desktopText("解释", "Explain"), desktopText("润色", "Polish")],
      suggestions: [
        desktopText("阅读当前网页，提炼核心主旨、3–5 个关键要点与结论或建议。", "Read the current page and summarize its main idea, 3–5 key points, and any conclusions or recommendations."),
        desktopText("用通俗语言解释当前选区或页面，拆解术语、举例并补充背景。", "Explain the current selection or page in plain language, clarify its terms, give examples, and add useful background."),
        desktopText("纠正错别字、标点和语法，优化结构与表达，同时保持原意。", "Correct typos, punctuation, and grammar, improve structure and readability, and preserve the original meaning."),
      ],
    };
    await until("localized tab strip and new-tab title", async () => {
      const view = await js(() => ({
        title: document.querySelector('[role="tab"]')?.getAttribute("aria-label"),
        newTab: document.querySelector(".tab-new")?.getAttribute("aria-label"),
        tabs: document.querySelector(".tabstrip")?.getAttribute("aria-label"),
        permission: document.querySelector(".mode-pills")?.getAttribute("aria-label"),
        modes: [...document.querySelectorAll(".mode-pills button")].map((button) => button.getAttribute("aria-label")),
        goal: document.querySelector(".goal-pill")?.getAttribute("aria-label"),
        send: document.querySelector(".send")?.getAttribute("aria-label"),
        language: document.documentElement.lang,
        direction: document.documentElement.dir,
      }));
      if (view.language !== launchLanguage || view.direction !== (launchLanguage === "ar" ? "rtl" : "ltr")) return false;
      return view.title === expected.tab && view.newTab === expected.newTab && view.tabs === expected.tabs
        && view.permission === expected.permission && JSON.stringify(view.modes) === JSON.stringify(expected.modes)
        && view.goal === expected.goal && view.send === expected.send;
    });
    const history = await js(() => window.piBrowser.tabs.create("pibrowser://history"));
    await until("localized internal-page title", async () => {
      const titles = await js(() => window.piBrowser.tabs.list());
      return titles.find((tab) => tab.id === history.id)?.title === expected.history;
    });
    await js((id) => window.piBrowser.tabs.close(id), history.id);
    const tab = await js((target) => window.piBrowser.tabs.create(target), url);
    await until("fixture page loads", () => webContents.getAllWebContents().some((contents) => contents.getURL() === url && !contents.isLoadingMainFrame()));
    const contents = webContents.getAllWebContents().find((candidate) => candidate.getURL() === url);
    await js(() => {
      if (document.querySelector("#agent-sidebar")?.hidden) return window.piBrowser.shell.togglePanel(false);
      return undefined;
    });
    await js(() => window.piBrowser.agent.setMode("chat"));
    await until("localized chat suggestion labels and previews", async () => {
      const suggestions = await js(() => ({
        labels: [...document.querySelectorAll(".agent-suggestion-label")].map((node) => node.textContent),
        previews: [...document.querySelectorAll(".agent-suggestion-prompt")].map((node) => node.textContent),
        cards: [...document.querySelectorAll(".agent-suggestion-card-prompt")].map((node) => node.textContent),
      }));
      return JSON.stringify(suggestions.labels) === JSON.stringify(expected.suggestionLabels)
        && JSON.stringify(suggestions.previews) === JSON.stringify(expected.suggestions)
        && JSON.stringify(suggestions.cards) === JSON.stringify(expected.suggestions);
    });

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

    // A plain page and a selection carry the page translation entry (Chrome's Translate position); a link or
    // an image context does not.
    // The items in both UI languages: the browser's locale decides which one is shown.
        // The application menu is built once, at launch, in the locale the browser runs in.
    const launchLabels = Menu.getApplicationMenu().items.map((item) => item.label);
    for (const name of [["文件", "File"], ["编辑", "Edit"], ["查看", "View"], ["历史记录", "History"], ["书签", "Bookmarks"], ["窗口", "Window"]].map(([zh, en]) => desktopText(zh, en))) {
      assert(launchLabels.includes(name), `the application menu follows the browser locale`);
    }
    for (const language of [
      {
        locale: "en-US", translateItem: "Translate", selectionTranslation: "Translate selection to English",
        plain: "Back / Forward / Reload", save: "Save As… / Print…", source: "View Page Source / Inspect",
        copy: "Copy", search: 'Search Google for "selected words here"', link: "Open Link in New Tab / Open Link in New Window / | / Save Link As… / Copy Link Address / Copy Link Text",
        image: "Open Image in New Tab / Save Image As… / Copy Image / Copy Image Address / Search Image with Google Lens", field: "Undo / Redo / | / Cut / Copy / Paste / Select All",
      },
      {
        locale: "zh-CN", translateItem: "翻译", selectionTranslation: "翻译为 简体中文",
        plain: "后退 / 前进 / 重新加载", save: "网页另存为… / 打印…", source: "查看网页源代码 / 检查",
        copy: "复制", search: "使用 Google 搜索“selected words here”", link: "在新标签页中打开链接 / 在新窗口中打开链接 / | / 链接另存为… / 复制链接地址 / 复制链接文字",
        image: "在新标签页中打开图片 / 图片另存为… / 复制图片 / 复制图片地址 / 使用 Google Lens 搜索图片", field: "撤销 / 重做 / | / 剪切 / 复制 / 粘贴 / 全选",
      },
    ]) {
      app.getLocale = () => language.locale;
      const tail = `| / ${language.save} / | / ${language.source}`;
      const pageItems = `${language.plain} / | / ${language.translateItem} / ${tail}`;
      assert.equal((await rightClick(500, 400, "")).outline, pageItems, `plain page in ${language.locale}`);
      await contents.executeJavaScript("getSelection().selectAllChildren(document.getElementById('text'))");
      assert.equal((await rightClick(100, 85, "text")).outline, `${language.copy} / | / ${language.selectionTranslation} / | / ${language.search} / | / ${language.plain} / ${tail}`, `selected text in ${language.locale}`);
      await contents.executeJavaScript("getSelection().removeAllRanges()");
      assert.equal((await rightClick(40, 148, "link")).outline, `${language.link} / | / ${language.plain} / ${tail}`, `link in ${language.locale}`);
      assert.equal((await rightClick(50, 260, "pic")).outline, `${language.image} / | / ${language.plain} / ${tail}`, `image in ${language.locale}`);
      assert.equal((await rightClick(100, 25, "field")).outline, language.field, `text field in ${language.locale}`);
    }
    // What the items do, in English so the items can be looked up by label.
    app.getLocale = () => "en-US";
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
    await js((id) => window.piBrowser.tabs.activate(id), tab.id);
    clipboard.clear();
    click((await rightClick(40, 148, "link")).menu, "Copy Link Text");
    await until("the link text is on the clipboard", () => clipboard.readText().then((text) => text === "a link"));

    click((await rightClick(500, 400, "")).menu, "View Page Source");
    await until("the source opens in a tab", () => webContents.getAllWebContents().some((candidate) => candidate.getURL().startsWith("view-source:") && !candidate.isLoadingMainFrame()));
    const source = webContents.getAllWebContents().find((candidate) => candidate.getURL().startsWith("view-source:"));
    assert.match(await source.executeJavaScript("document.body.innerText"), /<p id="text"/);
    await js((id) => window.piBrowser.tabs.activate(id), tab.id);

    click((await rightClick(500, 400, "")).menu, "Inspect");
    await until("Inspect opens the page's devtools", () => contents.isDevToolsOpened());
    contents.closeDevTools();
    console.log(`page menu verification passed (${requestedLocale || "system"} startup)`);
  } finally {
    app.getLocale = originalGetLocale;
    Menu.prototype.popup = originalPopup;
    dialog.showSaveDialog = originalSaveDialog;
    server.close();
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    await removeProfile(profile);
  }
}

app.whenReady().then(() => main().then(() => app.exit(0), (error) => { console.error(error); app.exit(1); }));
