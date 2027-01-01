// End-to-end Chrome extension verification. Node orchestrates three real Electron launches so
// disabled/enabled restoration is tested across process boundaries with one disposable profile.
// PI_BROWSER_VERIFY_EXTENSION_DIR opts into a smoke test for a trusted, unpacked third-party MV3 bundle.
// PI_BROWSER_VERIFY_EXTENSION_DNR=1 additionally verifies modifyHeaders on the local HTTP server.
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { mkdir, mkdtemp, readFile, rename, rmdir, rm, stat, writeFile } = require("node:fs/promises");
const http = require("node:http");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { promisify } = require("node:util");

const externalBundle = process.env.PI_BROWSER_VERIFY_EXTENSION_DIR ? resolve(process.env.PI_BROWSER_VERIFY_EXTENSION_DIR) : undefined;
const verifyExternalDnr = process.env.PI_BROWSER_VERIFY_EXTENSION_DNR === "1";
const fixture = externalBundle || join(__dirname, "extension-fixture");
const execFileAsync = promisify(execFile);

class ExternalStageError extends Error {}

async function until(label, predicate, timeout = 12_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  assert.fail(`timed out: ${label}`);
}

async function orchestrate() {
  const electron = require("electron");
  const profile = await mkdtemp(join(tmpdir(), "pibrowser-chrome-extensions-"));
  const ruleHeaders = [];
  const server = http.createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    if (request.url === "/rule-probe") {
      ruleHeaders.push(request.headers["x-pibrowser-extension-probe"]);
      response.end("<!doctype html><title>Local request probe</title>");
      return;
    }
    response.end("<!doctype html><title>MV3 target</title><main id=\"target\"></main>");
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    await writeFile(join(profile, "settings.json"), JSON.stringify({ workspaceDir: profile, chromeImportPromptDismissed: true }));
    let id = "";
    const stages = externalBundle ? ["external-install", "external-restart"] : ["install", "disabled-restart", "enabled-restart"];
    for (const stage of stages) {
      console.log(`RUN: ${stage}`);
      ruleHeaders.length = 0;
      // Electron 45 on Windows exits with -1 when a URL-looking argument is followed by another
      // argument, so the stage URL stays last.
      const { stdout, stderr } = await execFileAsync(electron, [__filename, "--stage", stage, profile, id, baseUrl], {
        timeout: 50_000,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env },
      }).catch((error) => {
        if (!externalBundle) throw error;
        throw new ExternalStageError(`${stage} failed (${error.signal ?? error.code ?? "unknown"})`);
      });
      if (externalBundle) {
        // Third-party output can contain local paths. Report the verified stage instead.
        console.log(`PASS: ${stage} — background and popup`);
      } else {
        process.stdout.write(stdout);
        process.stderr.write(stderr);
      }
      if (externalBundle && verifyExternalDnr) {
        assert.deepEqual(ruleHeaders, [undefined, "verified", undefined], `${stage}: server observed baseline, rule and cleanup`);
        console.log("PASS: loopback server observed the request header being added and removed");
      }
      if (stage === "install" || stage === "external-install") {
        const registry = JSON.parse(await readFile(join(profile, "chrome-extensions.json"), "utf8"));
        id = registry.extensions[0]?.id ?? "";
        assert.match(id, /^[a-p]{32}$/);
        assert.equal(registry.extensions[0].enabled, stage === "external-install");
      }
    }
    console.log(externalBundle ? "PASS: external MV3 bundle install, background, popup and restart" :
      "PASS: MV3 install, permissions, APIs, native popup, isolation, disable/enable, two restarts and uninstall");
  } finally {
    server.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function runStage(stage, profile, knownId, baseUrl) {
  const { app, BrowserWindow, dialog, nativeTheme, session, webContents } = require("electron");
  const watchdog = setTimeout(() => { console.error("extension verification timed out"); app.exit(1); }, 40_000);
  const prompts = [];
  let accept = false;
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] });
  dialog.showMessageBox = async (...args) => {
    const options = args.at(-1);
    prompts.push(options);
    return { response: accept ? 1 : 0 };
  };
  app.on("before-quit", (event) => event.preventDefault());
  app.setPath("userData", profile);
  if (externalBundle) {
    // Keep the fixture on the loopback server without installing a webRequest listener,
    // which can change how Electron interposes on the native rule pipeline.
    app.commandLine.appendSwitch("no-proxy-server");
    app.commandLine.appendSwitch("host-resolver-rules", "EXCLUDE 127.0.0.1, MAP * ~NOTFOUND");
  }
  let shellWindow;
  try {
    const workerErrors = [];
    if (externalBundle) {
      await app.whenReady();
      const target = session.fromPartition("persist:pibrowser-main");
      target.serviceWorkers.on("console-message", (_event, details) => {
        if (details.sourceUrl?.startsWith("chrome-extension:") && /Uncaught/.test(details.message)) workerErrors.push(details.message);
      });
    }
    // The UI language is pinned, so menu and dialog labels can be looked up by name on any machine.
    app.getLocale = () => "zh-CN";
    await import("../out/main/index.js");
    await until("browser shell", () => BrowserWindow.getAllWindows().some((win) => win.webContents.getURL().includes("/renderer/")));
    shellWindow = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes("/renderer/"));
    const js = (fn, ...args) => shellWindow.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
    const view = () => js(() => window.piBrowser.chromeExtensions.view());
    // The menu's view is built with the window and stays hidden between opens, so "on screen" is its visibility.
    const menuView = (window = shellWindow) => window.contentView.children.find((view) => view.webContents?.getURL().includes("view=browser-menu") && view.getVisible());
    const openMenu = async (window = shellWindow) => {
      window.show();
      app.focus({ steal: true });
      window.focus();
      let opening = false;
      await until("browser menu visible", async () => {
        if (menuView(window)) return true;
        const closed = await window.webContents.executeJavaScript('document.querySelector(".browser-menu-trigger")?.ariaExpanded === "false"');
        if (!window.isFocused() || !closed) return false;
        // A page loading in parallel can take focus between the click and the native popup opening.
        // Confirm a closed state on two polls before retrying instead of issuing a close-click.
        if (opening) {
          opening = false;
          return false;
        }
        opening = true;
        await window.webContents.executeJavaScript(`(() => {
          const trigger = document.querySelector(".browser-menu-trigger");
          trigger.focus();
          trigger.click();
        })()`);
        return false;
      });
      return menuView(window).webContents;
    };
    const openExtensionsMenu = async () => {
      const menu = await openMenu();
      await menu.executeJavaScript(`document.querySelector('[data-menu-action="extensions"]').click()`);
      return menu;
    };
    const clickExtensionAction = async (id, twice = false) => {
      const menu = await openExtensionsMenu();
      const selector = `[data-extension-action="${id}"]`;
      await until("extension action in the browser menu", () => menu.executeJavaScript(`Boolean(document.querySelector(${JSON.stringify(selector)}))`));
      await menu.executeJavaScript(`(() => { const button = document.querySelector(${JSON.stringify(selector)}); button.click(); if (${twice}) button.click(); })()`)
        .catch((error) => { if (!menu.isDestroyed()) throw error; });
    };
    const mainSession = session.fromPartition("persist:pibrowser-main");
    const createPage = async (path, expectScript) => {
      const summary = await js((url) => window.piBrowser.tabs.create(url), `${baseUrl}${path}`);
      const contents = webContents.fromId(summary.webContentsId);
      await until(`page loaded ${path}`, () => !contents.isDestroyed() && !contents.isLoading());
      if (expectScript) {
        await until(`content script ${path}`, () => contents.executeJavaScript("document.querySelector('#mv3-content-script')?.textContent")
          .then((text) => text === `content-script:${path}`).catch(() => false));
      } else {
        await new Promise((resolve) => setTimeout(resolve, 150));
        assert.equal(await contents.executeJavaScript("document.querySelector('#mv3-content-script')"), null);
      }
      return summary;
    };
    const openSettings = async () => {
      const menu = await openExtensionsMenu();
      await menu.executeJavaScript(`document.querySelector('[data-menu-action="manage-extensions"]').click()`).catch((error) => { if (!menu.isDestroyed()) throw error; });
      await until("extension settings", () => js(() => Boolean(document.querySelector(".extensions-page:not([hidden]) .chrome-extension-list, .extensions-page:not([hidden]) .chrome-extension-empty"))));
    };
    const closeSettings = async () => {
      await js(async () => {
        const active = (await window.piBrowser.tabs.list()).find((tab) => tab.active);
        if (active?.url === "pibrowser://extensions") await window.piBrowser.tabs.close(active.id);
      });
      await until("settings closed", () => js(() => !document.querySelector(".extensions-page")));
    };

    if (stage.startsWith("external-")) {
      const manifest = JSON.parse(await readFile(join(fixture, "manifest.json"), "utf8"));
      assert.equal(manifest.manifest_version, 3);
      assert(manifest.action?.default_popup && manifest.background?.service_worker, "external smoke test requires an action popup and worker");
      if (stage === "external-install") {
        accept = true;
        assert((await js(() => window.piBrowser.chromeExtensions.installUnpacked())).entries.some((entry) => entry.enabled));
        assert.equal(prompts[0].defaultId, 0);
        assert.equal(prompts[0].cancelId, 0);
      }
      const [entry] = (await view()).entries;
      assert(entry?.enabled, "external extension is enabled");
      assert.equal(entry.version, manifest.version);
      if (stage === "external-restart") assert.equal(entry.id, knownId);
      const origin = `chrome-extension://${entry.id}/`;
      await until("external extension worker running", () => Object.values(mainSession.serviceWorkers.getAllRunning()).some((worker) => worker.scope === origin));
      await createPage("/external", false);
      shellWindow.focus();
      await clickExtensionAction(entry.id);
      const popupUrl = new URL(manifest.action.default_popup, origin).href;
      const findPopup = () => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL() === popupUrl && win.isVisible());
      await until("external action popup window", () => Boolean(findPopup()));
      const popup = findPopup();
      await until("external popup renders visible text", () => popup.webContents.executeJavaScript("document.body.innerText.trim().length > 0").catch(() => false));
      if (verifyExternalDnr) {
        const updateRule = (enabled) => popup.webContents.executeJavaScript(`chrome.declarativeNetRequest.updateDynamicRules(${JSON.stringify({
          removeRuleIds: [2_000_000_000],
          addRules: enabled ? [{
            id: 2_000_000_000,
            priority: 1,
            condition: { urlFilter: `|${baseUrl}/rule-probe|`, resourceTypes: ["main_frame"] },
            action: { type: "modifyHeaders", requestHeaders: [{ header: "x-pibrowser-extension-probe", operation: "set", value: "verified" }] },
          }] : [],
        })})`);
        // Open the probe in a hidden window with the same session; opening a shell tab can blur
        // and destroy the action popup before the rule is cleaned up.
        const probe = new BrowserWindow({ show: false, webPreferences: { session: mainSession } });
        const sendProbe = () => probe.loadURL(`${baseUrl}/rule-probe`);
        try {
          await sendProbe();
          await updateRule(true);
          const rules = await popup.webContents.executeJavaScript("chrome.declarativeNetRequest.getDynamicRules()");
          assert(rules.some((rule) => rule.id === 2_000_000_000), "the engine accepted the dynamic rule");
          await sendProbe();
          await updateRule(false);
          await sendProbe();
        } finally {
          probe.destroy();
        }
      }
      assert.deepEqual(workerErrors, [], "extension worker must not report uncaught errors");
      console.log(`PASS: ${manifest.name} ${entry.version} (${stage})`);
      popup.close();
    } else if (stage === "install") {
      assert.equal(await js(() => window.piBrowser.chromeExtensions.installUnpacked()), null);
      assert.equal((await view()).entries.length, 0);
      assert.equal(prompts[0].defaultId, 0);
      assert.equal(prompts[0].cancelId, 0);
      assert.match(prompts[0].detail, /storage/);
      assert.match(prompts[0].detail, /127\.0\.0\.1/);

      accept = true;
      await openSettings();
      await js(() => [...document.querySelectorAll("button")].find((button) => button.textContent === "加载本地扩展…").click());
      await until("unpacked extension installed", async () => {
        const entry = (await view()).entries[0];
        return entry?.source === "unpacked" && entry.enabled;
      });
      const entry = (await view()).entries[0];
      const id = entry.id;
      assert.equal(entry.name, "PI 浏览器 MV3 Verification");
      assert.equal(entry.manifestVersion, 3);
      assert.equal(entry.source, "unpacked");
      assert.equal(entry.enabled, true);
      assert.equal(entry.hasAction, true);
      assert.equal(entry.hasOptions, true);
      await until("registry persisted after install", async () => {
        try {
          const registry = JSON.parse(await readFile(join(profile, "chrome-extensions.json"), "utf8"));
          return registry.extensions.some((item) => item.id === id && item.source === "unpacked" && item.enabled);
        } catch {
          return false;
        }
      });
      const registry = JSON.parse(await readFile(join(profile, "chrome-extensions.json"), "utf8"));
      assert.notEqual(registry.extensions[0].path, fixture);
      assert.equal((await stat(registry.extensions[0].path)).isDirectory(), true);

      const normal = await createPage("/installed", true);
      await openSettings();
      await until("install action settled", () => js((id) => {
        const article = document.querySelector(`[data-extension-id="${id}"]`);
        const button = [...article.querySelectorAll("button")].find((item) => item.textContent === "选项");
        return button && !button.disabled;
      }, id));
      await js((id) => {
        const article = document.querySelector(`[data-extension-id="${id}"]`);
        [...article.querySelectorAll("button")].find((button) => button.textContent === "选项").click();
      }, id);
      await until("extension options tab", () => js(() => window.piBrowser.tabs.list().then((tabs) =>
        tabs.find((tab) => tab.active)?.url.includes("/options.html"))));
      let tabs = await js(() => window.piBrowser.tabs.list());
      const optionsTab = tabs.find((tab) => tab.active);
      assert(tabs.some((tab) => tab.url === "pibrowser://extensions" && !tab.active), "opening extension options keeps the extensions tab");
      const options = webContents.fromId(optionsTab.webContentsId);
      await until("service worker, storage and tabs.query", () => options.executeJavaScript(`window.runProbe().then((result) =>
        result.ok && result.stored.optionsProbe && result.stored.workerStarted && result.hasHttpTab && result.tabCount >= 2)`).catch(() => false));
      const created = await options.executeJavaScript(`window.runProbe(${JSON.stringify(`${baseUrl}/created-by-extension`)})`);
      assert.equal(created.ok, true);
      assert.equal(typeof created.created.id, "number");
      await until("chrome.tabs.create uses a real PI 浏览器 tab", () => js((expected) => window.piBrowser.tabs.list().then((tabs) =>
        tabs.some((tab) => tab.url === expected)), `${baseUrl}/created-by-extension`));

      await js((id) => window.piBrowser.tabs.activate(id), normal.id);
      shellWindow.focus();
      await clickExtensionAction(id, true);
      await until("native action popup", () => BrowserWindow.getAllWindows().some((win) => win.webContents.getURL().includes("/popup.html") && win.isVisible()));
      const popup = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes("/popup.html"));
      await until("extension activation closes the browser menu", () => !menuView());
      await until("popup storage and runtime messaging", () => popup.webContents.executeJavaScript(`document.body.dataset.ready === "true" &&
        JSON.parse(document.querySelector("#result").textContent).probe.ok`).catch(() => false));
      assert(popup.getBounds().width > 0 && popup.getBounds().height > 0);
      await writeFile(join(tmpdir(), "pibrowser-chrome-extension-popup.png"), (await popup.webContents.capturePage()).toPNG());
      popup.close();

      const menu = await openMenu();
      await menu.executeJavaScript(`document.querySelector('[data-menu-action="temporary-window"]').click()`).catch((error) => { if (!menu.isDestroyed()) throw error; });
      await until("temporary shell", () => BrowserWindow.getAllWindows().some((win) =>
        win !== shellWindow && win.webContents.getURL().includes("/renderer/")));
      const temporary = BrowserWindow.getAllWindows().find((win) =>
        win !== shellWindow && win.webContents.getURL().includes("/renderer/"));
      await until("temporary extension isolation", () => temporary.webContents.executeJavaScript(`window.piBrowser.chromeExtensions.view().then((view) =>
        !view.managementAvailable && view.entries.length === 0 && typeof window.browserAction === "undefined")`).catch(() => false));
      const temporaryMenu = await openMenu(temporary);
      assert(await temporaryMenu.executeJavaScript(`!document.querySelector('[data-menu-action="extensions"]') && typeof window.browserAction === "undefined"`));
      await temporaryMenu.executeJavaScript('window.piBrowserBrowserMenu.close()').catch((error) => { if (!temporaryMenu.isDestroyed()) throw error; });
      const temporaryError = await temporary.webContents.executeJavaScript(`window.piBrowser.chromeExtensions.setEnabled(${JSON.stringify(id)}, true).then(() => "", (error) => error.message)`);
      assert.match(temporaryError, /临时窗口/);
      temporary.close();
      shellWindow.focus();

      const invalidBoolean = await js((id) => window.piBrowser.chromeExtensions.setEnabled(id, "false").then(() => "", (error) => error.message), id);
      assert.match(invalidBoolean, /布尔值/);
      const invalidId = await js((id) => window.piBrowser.chromeExtensions.setEnabled([id], false).then(() => "", (error) => error.message), id);
      assert.match(invalidId, /扩展 ID/);
      const promptCount = prompts.length;
      const duplicateError = await js(() => window.piBrowser.chromeExtensions.installUnpacked().then(() => "", (error) => error.message));
      assert.match(duplicateError, /已安装/);
      assert.equal(prompts.length, promptCount, "duplicate install is rejected before another permission prompt");
      assert.equal(mainSession.extensions.getExtension(id).id, id);

      const recordsPath = join(profile, "chrome-extensions.json");
      const backup = `${recordsPath}.bak`;
      await rename(recordsPath, backup);
      try {
        await mkdir(recordsPath);
        await assert.rejects(js((id) => window.piBrowser.chromeExtensions.setEnabled(id, false), id));
        assert.equal(mainSession.extensions.getExtension(id).id, id, "failed registry write leaves the loaded extension alone");
        assert.equal((await view()).entries[0].enabled, true);
      } finally {
        await rmdir(recordsPath);
        await rename(backup, recordsPath);
      }
      await js((id) => window.piBrowser.chromeExtensions.setEnabled(id, false), id);
      assert.equal(Boolean(mainSession.extensions.getExtension(id)), false);
      await createPage("/disabled", false);
      const disabledRegistry = JSON.parse(await readFile(join(profile, "chrome-extensions.json"), "utf8"));
      assert.equal(disabledRegistry.extensions[0].enabled, false);
      console.log(`PASS: install ${id}, MV3 APIs, native popup, temporary isolation and disabled state`);
    } else if (stage === "disabled-restart") {
      const id = knownId;
      assert.equal(Boolean(mainSession.extensions.getExtension(id)), false, "disabled extension must not load during startup");
      await createPage("/disabled-restart", false);
      await js((id) => window.piBrowser.chromeExtensions.setEnabled(id, true), id);
      await until("extension enabled after restart", () => Boolean(mainSession.extensions.getExtension(id)));
      await createPage("/enabled-again", true);
      const registry = JSON.parse(await readFile(join(profile, "chrome-extensions.json"), "utf8"));
      assert.equal(registry.extensions[0].enabled, true);
      console.log("PASS: disabled restart stayed unloaded; explicit enable restored content scripts");
    } else if (stage === "enabled-restart") {
      const id = knownId;
      assert.equal(mainSession.extensions.getExtension(id).id, id, "enabled extension restored during startup");
      await createPage("/enabled-restart", true);
      const optionsTab = await js((url) => window.piBrowser.tabs.create(url), `chrome-extension://${id}/options.html`);
      const options = webContents.fromId(optionsTab.webContentsId);
      await until("storage persists across restarts", () => options.executeJavaScript(`window.runProbe().then((result) =>
        result.ok && result.stored.optionsProbe && result.stored.workerStarted && result.stored.workerStarts >= 1)`).catch(() => false));

      await openSettings();
      for (const theme of ["light", "dark"]) {
        nativeTheme.themeSource = theme;
        await until(`${theme} extension settings painted`, () => js((theme) => matchMedia(`(prefers-color-scheme: ${theme})`).matches, theme));
        assert(await js(() => {
          const body = document.querySelector(".extensions-body");
          const entry = document.querySelector(".chrome-extension-entry");
          return body.scrollWidth <= body.clientWidth && entry.getBoundingClientRect().right <= body.getBoundingClientRect().right;
        }), `${theme} extension settings has no horizontal overflow`);
        await writeFile(join(tmpdir(), `pibrowser-chrome-extensions-settings-${theme}.png`), (await shellWindow.webContents.capturePage()).toPNG());
      }
      shellWindow.setContentSize(760, 700);
      await until("narrow extension settings", () => js(() => {
        const body = document.querySelector(".extensions-body");
        const entry = document.querySelector(".chrome-extension-entry");
        return body.scrollWidth <= body.clientWidth && entry.getBoundingClientRect().right <= body.getBoundingClientRect().right;
      }));
      await writeFile(join(tmpdir(), "pibrowser-chrome-extensions-settings-narrow-dark.png"), (await shellWindow.webContents.capturePage()).toPNG());

      const remove = () => js((id) => {
        const article = document.querySelector(`[data-extension-id="${id}"]`);
        [...article.querySelectorAll("button")].find((button) => button.textContent === "移除").click();
      }, id);
      await remove();
      await until("cancel uninstall preserves extension", async () => (await view()).entries.length === 1);
      const beforeUninstall = JSON.parse(await readFile(join(profile, "chrome-extensions.json"), "utf8"));
      const managedPath = beforeUninstall.extensions[0].path;
      accept = true;
      await remove();
      await until("uninstall removes registry entry", async () => (await view()).entries.length === 0);
      assert.equal(Boolean(mainSession.extensions.getExtension(id)), false);
      const registry = JSON.parse(await readFile(join(profile, "chrome-extensions.json"), "utf8"));
      assert.deepEqual(registry.extensions, []);
      await assert.rejects(stat(managedPath), /ENOENT/);

      const concurrent = await js(() => Promise.allSettled([
        window.piBrowser.chromeExtensions.installUnpacked(),
        window.piBrowser.chromeExtensions.installUnpacked(),
      ]).then((results) => results.map((result) => result.status)));
      assert.deepEqual(concurrent.sort(), ["fulfilled", "rejected"], "concurrent duplicate installs are serialized");
      await until("one extension survives concurrent installation", async () => (await view()).entries.length === 1);
      const reinstalled = (await view()).entries[0];
      await js((id) => window.piBrowser.chromeExtensions.uninstall(id), reinstalled.id);
      await until("concurrent verification cleanup", async () => (await view()).entries.length === 0);
      await closeSettings();
      console.log("PASS: enabled restart restored storage and scripts; responsive settings, confirmed uninstall and concurrent install serialization passed");
    } else {
      throw new Error(`unknown stage: ${stage}`);
    }
  } finally {
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
    clearTimeout(watchdog);
  }
}

const run = process.argv[2] === "--stage"
  ? runStage(process.argv[3], process.argv[4], process.argv[5], process.argv[6])
  : orchestrate();

run.then(() => {
  if (process.versions.electron) require("electron").app.exit(0);
}).catch((error) => {
  if (externalBundle && !process.versions.electron) {
    // Only our generated summary is safe to share; don't print either process's stack.
    if (error instanceof ExternalStageError) console.error(error.message);
    else console.error(`External extension verification failed (${error.code ?? error.name ?? "unknown"})`);
  } else console.error(error);
  if (process.versions.electron) require("electron").app.exit(1);
  else process.exitCode = 1;
});
