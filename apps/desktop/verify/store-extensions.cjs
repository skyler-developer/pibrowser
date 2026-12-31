// Opt-in network verification against the real Chrome Web Store. This is intentionally separate
// from the deterministic MV3 suite: store markup, extension versions and remote rules can change.
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const http = require("node:http");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const REPORT_PATH = join(tmpdir(), "pibrowser-chrome-store-compatibility.json");
const EXTENSIONS = {
  ublock: "ddkjiahejlhfcafbddmgiahcphecmpfh",
  darkReader: "eimadpbcbfnmbkopoojfekhnkhdbieeh",
  immersiveTranslate: "bpoadfkcbjbfhfodiogcnhhhpibjhbnh",
};

async function until(label, predicate, timeout = 25_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`timed out: ${label}`);
}

async function orchestrate() {
  const electron = require("electron");
  const profile = await mkdtemp(join(tmpdir(), "pibrowser-store-extensions-"));
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<!doctype html><title>Dark Reader target</title><style>body{background:#fff;color:#111}</style><main><h1>Readable page</h1><p>Dark Reader compatibility target.</p></main>");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await writeFile(join(profile, "settings.json"), JSON.stringify({ workspaceDir: profile, chromeImportPromptDismissed: true }));
    for (const stage of ["install", "restart"]) {
      console.log(`RUN: ${stage}`);
      const { stdout, stderr } = await execFileAsync(electron, [__filename, "--stage", stage, profile, baseUrl], {
        timeout: 370_000,
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env },
      });
      process.stdout.write(stdout);
      process.stderr.write(stderr);
    }
    console.log(`PASS: real store installation and restart; report: ${REPORT_PATH}`);
  } finally {
    server.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function runStage(stage, profile, baseUrl) {
  const { app, BrowserWindow, dialog, nativeTheme, session, webContents } = require("electron");
  const watchdog = setTimeout(() => { console.error("store verification timed out"); app.exit(1); }, 360_000);
  const prompts = [];
  let accept = false;
  dialog.showMessageBox = async (...args) => {
    const options = args.at(-1);
    prompts.push({ message: options.message, detail: options.detail, defaultId: options.defaultId, cancelId: options.cancelId });
    return { response: accept ? 1 : 0 };
  };
  app.on("before-quit", (event) => event.preventDefault());
  app.setPath("userData", profile);
  try {
    // The UI language is pinned, so menu and dialog labels can be looked up by name on any machine.
    app.getLocale = () => "zh-CN";
    await import("../out/main/index.js");
    await until("browser shell", () => BrowserWindow.getAllWindows().some((win) => win.webContents.getURL().includes("/renderer/")));
    const shellWindow = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes("/renderer/"));
    const js = (fn, ...args) => shellWindow.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
    // The menu's view is built with the window and stays hidden between opens, so "on screen" is its visibility.
    const menuView = () => shellWindow.contentView.children.find((view) => view.webContents?.getURL().includes("view=browser-menu") && view.getVisible());
    const openExtensionsMenu = async (target) => {
      shellWindow.show();
      app.focus({ steal: true });
      shellWindow.focus();
      const tabs = () => js(() => window.piBrowser.tabs.list());
      const triggerReady = () => js(() => document.querySelector(".browser-menu-trigger")?.ariaExpanded === "false");
      let opening = false;
      await until("browser menu visible", async () => {
        if (menuView()) return true;
        if (!shellWindow.isFocused() || !await triggerReady()) return false;
        if (target) {
          const list = await tabs();
          const tab = list.find((candidate) => candidate.webContentsId === target.id);
          assert(tab, "popup test target should still be open");
          if (!tab.active) {
            await js((id) => window.piBrowser.tabs.activate(id), tab.id);
            return false;
          }
          if (tab.loading) return false;
        }
        // If the last opening lost focus while loading, confirm it is closed on two polls before retrying.
        if (opening) {
          opening = false;
          return false;
        }
        opening = true;
        await js(() => {
          const trigger = document.querySelector(".browser-menu-trigger");
          trigger.focus();
          trigger.click();
        });
        return false;
      });
      const menu = menuView().webContents;
      await menu.executeJavaScript(`document.querySelector('[data-menu-action="extensions"]').click()`);
      return menu;
    };
    const clickMenuItem = (menu, selector) => menu.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).click()`)
      .catch((error) => { if (!menu.isDestroyed()) throw error; });
    const view = () => js(() => window.piBrowser.chromeExtensions.view());
    const mainSession = session.fromPartition("persist:pibrowser-main");
    const entry = async (id) => (await view()).entries.find((item) => item.id === id);
    const waitEntry = async (id) => {
      await until(`extension ${id}`, async () => Boolean(await entry(id)));
      return entry(id);
    };
    const createTab = async (url) => {
      const summary = await js((url) => window.piBrowser.tabs.create(url), url);
      return webContents.fromId(summary.webContentsId);
    };
    const storeUrl = (id) => `https://chromewebstore.google.com/detail/${id}`;
    const storeFrame = (contents) => {
      if (contents.isDestroyed() || !contents.getURL().startsWith("https://chromewebstore.google.com/")) return null;
      return contents.mainFrame;
    };
    const openOptions = async (id) => {
      await js((id) => window.piBrowser.chromeExtensions.openOptions(id), id);
      await until(`options ${id}`, () => js((id) => window.piBrowser.tabs.list().then((tabs) =>
        tabs.find((tab) => tab.active)?.url.startsWith(`chrome-extension://${id}/`)), id));
      const tabs = await js(() => window.piBrowser.tabs.list());
      const active = tabs.find((tab) => tab.active);
      const contents = webContents.fromId(active.webContentsId);
      await until(`options loaded ${id}`, () => !contents.isLoading());
      return contents;
    };

    if (stage === "install") {
      nativeTheme.themeSource = "dark";
      const manageExtensions = await openExtensionsMenu();
      await clickMenuItem(manageExtensions, '[data-menu-action="manage-extensions"]');
      await until("Chrome extensions settings", () => js(() => Boolean(document.querySelector(".extensions-page:not([hidden]) .chrome-extension-install-actions .primary"))));
      await js(() => document.querySelector(".extensions-page:not([hidden]) .chrome-extension-install-actions .primary").click());
      let store;
      await until("Chrome Web Store opens from settings", async () => {
        const tabs = await js(() => window.piBrowser.tabs.list());
        const active = tabs.find((tab) => tab.active);
        store = active && webContents.fromId(active.webContentsId);
        return Boolean(store && storeFrame(store));
      }, 60_000);
      await js((url) => window.piBrowser.tabs.navigate(url), storeUrl(EXTENSIONS.ublock));

      const clickInstall = async (contents, id) => {
        const frame = storeFrame(contents);
        if (!frame || !new URL(frame.url).pathname.endsWith(`/${id}`)) return false;
        // Store subresources can remain pending well after the install control is interactive.
        const point = await frame.executeJavaScript(`(() => {
          const button = [...document.querySelectorAll("button")].find((item) =>
            /^(?:add to |添加至|install extension|安装扩展)/i.test(item.innerText.trim()) && !item.disabled);
          if (!button) return null;
          button.scrollIntoView({ block: "center" });
          const rect = button.getBoundingClientRect();
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        })()`).catch(() => null);
        if (!point) return false;
        shellWindow.focus();
        contents.focus();
        contents.sendInputEvent({ type: "mouseMove", x: point.x, y: point.y });
        contents.sendInputEvent({ type: "mouseDown", x: point.x, y: point.y, button: "left", clickCount: 1 });
        contents.sendInputEvent({ type: "mouseUp", x: point.x, y: point.y, button: "left", clickCount: 1 });
        return true;
      };
      await until("uBlock Origin Lite store install button", () => clickInstall(store, EXTENSIONS.ublock), 60_000);
      try {
        await until("cancel store installation prompt", () => prompts.length === 1, 70_000);
      } catch (error) {
        console.error("Store state after click:", await storeFrame(store)?.executeJavaScript(`({
          text: document.body.innerText.slice(-4000),
          error: chrome.extension?.lastError ?? null,
          buttons: [...document.querySelectorAll("button")].map((button) => button.innerText),
        })`).catch(() => null));
        throw error;
      }
      assert.equal(prompts[0].defaultId, 0);
      assert.equal(prompts[0].cancelId, 0);
      assert.match(prompts[0].detail, /declarativeNetRequest/);
      assert.equal(await entry(EXTENSIONS.ublock), undefined);

      accept = true;
      await until("store install button after cancellation", () => clickInstall(store, EXTENSIONS.ublock));
      await until("confirmed store installation", async () => Boolean(await entry(EXTENSIONS.ublock)), 60_000);
      assert.equal(prompts.length, 2);
      const ublock = await waitEntry(EXTENSIONS.ublock);
      assert.equal(ublock.source, "store");
      assert.equal(ublock.manifestVersion, 3);
      assert.equal(ublock.enabled, true);

      const ublockOptions = await openOptions(EXTENSIONS.ublock);
      let enabledRulesets = [];
      try {
        await until("uBOL enables declarativeNetRequest rulesets", async () => {
          enabledRulesets = await ublockOptions.executeJavaScript("chrome.declarativeNetRequest.getEnabledRulesets()");
          return enabledRulesets.length > 0;
        });
      } catch (error) {
        console.error("uBOL DNR state:", await ublockOptions.executeJavaScript(`(async () => ({
          available: chrome.declarativeNetRequest.getAvailableStaticRulesets
            ? await chrome.declarativeNetRequest.getAvailableStaticRulesets() : [],
          enabled: await chrome.declarativeNetRequest.getEnabledRulesets(),
          dynamic: await chrome.declarativeNetRequest.getDynamicRules(),
          session: await chrome.declarativeNetRequest.getSessionRules(),
        }))()`));
        throw error;
      }

      for (const id of [EXTENSIONS.darkReader, EXTENSIONS.immersiveTranslate]) {
        const extensionStore = await createTab(storeUrl(id));
        await until(`store install button ${id}`, () => clickInstall(extensionStore, id), 60_000);
        await until(`confirmed store install ${id}`, async () => Boolean(await entry(id)), 60_000);
        const installed = await waitEntry(id);
        assert.equal(installed.source, "store");
        assert.equal(installed.manifestVersion, 3);
        assert.equal(installed.enabled, true);
      }

      const darkPage = await createTab(baseUrl);
      await until("Dark Reader transforms a real page", () => darkPage.executeJavaScript(`
        document.documentElement.hasAttribute("data-darkreader-mode") ||
        Boolean(document.querySelector("style.darkreader"))`).catch(() => false));

      const immersiveOptions = await openOptions(EXTENSIONS.immersiveTranslate);
      const immersiveManifest = await immersiveOptions.executeJavaScript("chrome.runtime.getManifest()");
      assert.equal(immersiveManifest.manifest_version, 3);
      await until("immersive translate service worker", () => Object.values(mainSession.serviceWorkers.getAllRunning())
        .some((worker) => worker.scope.startsWith(`chrome-extension://${EXTENSIONS.immersiveTranslate}/`)));

      const menu = await openExtensionsMenu(darkPage);
      const selector = `[data-extension-action="${EXTENSIONS.darkReader}"]`;
      await until("Dark Reader menu action", () => menu.executeJavaScript(`Boolean(document.querySelector(${JSON.stringify(selector)}))`));
      await clickMenuItem(menu, selector);
      await until("Dark Reader native popup", () => BrowserWindow.getAllWindows().some((win) =>
        win.webContents.getURL().startsWith(`chrome-extension://${EXTENSIONS.darkReader}/`) && win.isVisible()));
      const popup = BrowserWindow.getAllWindows().find((win) =>
        win.webContents.getURL().startsWith(`chrome-extension://${EXTENSIONS.darkReader}/`) && win.isVisible());
      await until("Dark Reader popup painted", () => popup.webContents.executeJavaScript("document.body.innerText.length > 0").catch(() => false));
      popup.close();

      const installedView = await view();
      const report = {
        verifiedAt: new Date().toISOString(),
        electron: process.versions.electron,
        extensions: Object.fromEntries(Object.entries(EXTENSIONS).map(([name, id]) => {
          const item = installedView.entries.find((candidate) => candidate.id === id);
          return [name, { id, name: item.name, version: item.version, manifestVersion: item.manifestVersion }];
        })),
        checks: {
          storeOpenedFromBrowserMenu: true,
          storeCancellationAndConfirmation: true,
          ublockEnabledRulesets: enabledRulesets,
          darkReaderPageTransform: true,
          darkReaderNativePopup: true,
          immersiveTranslateOptionsAndWorker: true,
        },
        prompts,
      };
      await writeFile(join(profile, "store-report.json"), JSON.stringify(report, null, 2));
      console.log(`PASS: ${report.extensions.ublock.name} ${report.extensions.ublock.version}; Dark Reader ${report.extensions.darkReader.version}; Immersive Translate ${report.extensions.immersiveTranslate.version}`);
    } else {
      const previous = JSON.parse(await readFile(join(profile, "store-report.json"), "utf8"));
      for (const id of Object.values(EXTENSIONS)) {
        const restored = await waitEntry(id);
        assert.equal(restored.source, "store");
        assert.equal(restored.enabled, true);
        assert.equal(restored.error, undefined);
        assert(mainSession.extensions.getExtension(id));
      }
      const darkPage = await createTab(baseUrl);
      await until("Dark Reader transforms after restart", () => darkPage.executeJavaScript(`
        document.documentElement.hasAttribute("data-darkreader-mode") ||
        Boolean(document.querySelector("style.darkreader"))`).catch(() => false));
      const store = await createTab(storeUrl(EXTENSIONS.ublock));
      await until("store removal API", () => storeFrame(store)?.executeJavaScript("typeof chrome.management?.uninstall === 'function'").catch(() => false), 60_000);
      const removeFromStore = () => store.mainFrame.executeJavaScript(`new Promise((resolve) => {
        chrome.management.uninstall(${JSON.stringify(EXTENSIONS.ublock)}, { showConfirmDialog: true }, resolve);
      })`);
      await removeFromStore();
      assert.equal(prompts.at(-1)?.defaultId, 0);
      assert.equal(prompts.at(-1)?.cancelId, 0);
      assert.equal((await entry(EXTENSIONS.ublock)).enabled, true);
      accept = true;
      await removeFromStore();
      assert.equal(await entry(EXTENSIONS.ublock), undefined);
      for (const id of [EXTENSIONS.darkReader, EXTENSIONS.immersiveTranslate]) await js((id) => window.piBrowser.chromeExtensions.uninstall(id), id);
      assert.deepEqual((await view()).entries, []);
      const report = { ...previous, restartRestored: true, storeUninstall: true, storeRemovalCancellationAndConfirmation: true };
      await writeFile(REPORT_PATH, JSON.stringify(report, null, 2));
      console.log("PASS: store extensions restored after restart and uninstalled cleanly");
    }
  } finally {
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
    clearTimeout(watchdog);
  }
}

const run = process.argv[2] === "--stage"
  ? runStage(process.argv[3], process.argv[4], process.argv[5])
  : orchestrate();

run.then(() => {
  if (process.versions.electron) require("electron").app.exit(0);
}).catch((error) => {
  console.error(error);
  if (process.versions.electron) require("electron").app.exit(1);
  else process.exitCode = 1;
});
