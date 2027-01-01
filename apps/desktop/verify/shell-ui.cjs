// Verify the built desktop shell in Electron with a disposable profile and local pages.
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { copyFile, mkdtemp, mkdir, readFile, realpath, rm, unlink, writeFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, basename, dirname } = require("node:path");
const { pathToFileURL } = require("node:url");
const { promisify } = require("node:util");
const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, screen, session, webContents: allWebContents } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");
const { COMPOSER, composerInstall, composerSet } = require("./composer.cjs");
const { pinDebugPort } = require("./pin-debug-port.cjs");

pinDebugPort();

/** File-manager wording the renderer uses for the deliverable card's reveal action. */
const REVEAL_ACTION = process.platform === "darwin" ? "在 Finder 中显示" : "在文件夹中显示";
const REVEAL_ERROR = process.platform === "darwin" ? "无法在 Finder 中显示" : "无法在文件夹中显示";

/** Optional, set once the shell window exists: extra state printed with a timeout. */
let diagState = async () => "";

/** The window's page views: every native view that is neither the shell nor one of the shell's own attached
 * views, each of which loads the renderer bundle with a view= query (the status and translate bubbles,
 * the omnibox suggestions dropdown, the site-info panel and the rest). */
const isPageView = (window) => (view) => Boolean(view.webContents) && view.webContents !== window.webContents &&
  view.webContents.getURL() !== window.webContents.getURL() && !view.webContents.getURL().includes("view=");

// Slow CI runners need longer per-step waits; the default keeps local runs quick to fail.
const untilTimeoutMs = Number(process.env.PI_BROWSER_VERIFY_TIMEOUT_MS) || 5000;

/** Polls `predicate` every 30ms until it holds or the step timeout passes; the failure names `diagState`. */
async function until(label, predicate, timeoutMs = untilTimeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail(`timed out: ${label}${(await diagState()) ? ` — ${await diagState()}` : ""}`);
}

async function writeWindowCapture(file, window) {
  // Electron 45 can leave both capturePage() and CDP capture pending for this harness on Windows.
  // Screenshots are diagnostic artifacts; the layout and theme assertions still run everywhere.
  if (process.platform === "win32") return;
  await writeFile(file, (await window.capturePage()).toPNG());
}

async function launchShell(profile) {
  app.setPath("userData", profile);
  app.on("before-quit", (event) => event.preventDefault());
  // Intercept the main process's registration so the fake is in place before the first renderer can
  // mount a model switcher. The real catalog is covered by model-catalog tests and verify:agent.
  const catalogHandler = () => ({
    providers: [
      {
        id: "deepseek",
        name: "DeepSeek",
        models: [
          { id: "deepseek-flash", name: "DeepSeek Flash", api: "openai-completions", input: ["text"], reasoning: false, contextWindow: 128000, maxTokens: 8192 },
          { id: "deepseek-chat", name: "DeepSeek Chat", api: "openai-completions", input: ["text"], reasoning: false, contextWindow: 128000, maxTokens: 8192 },
        ],
      },
      {
        id: "anthropic",
        name: "Anthropic",
        models: [
          { id: "claude-sonnet-4", name: "Claude Sonnet 4", api: "anthropic-messages", input: ["text", "image"], reasoning: true, contextWindow: 200000, maxTokens: 16384 },
          { id: "claude-haiku-4", name: "Claude Haiku 4", api: "anthropic-messages", input: ["text", "image"], reasoning: true, contextWindow: 200000, maxTokens: 8192 },
        ],
      },
    ],
  });
  const handle = ipcMain.handle.bind(ipcMain);
  // The settings page's Agent backend row would otherwise start the real agent when it probes, whose
  // CDP connection applies focus emulation to every new page (B-076) and breaks the focus-contract
  // checks below; the canned list also keeps that row's coverage independent of what this machine
  // has installed. The real backend probe is covered by the external-agent suites.
  const backendsHandler = () => ([
    { id: "claude", displayName: "Claude Code", available: true, version: "2.1.335" },
    { id: "codex", displayName: "Codex", available: false, reason: "signed-out", version: "0.179.0" },
  ]);
  ipcMain.handle = (channel, listener) => handle(
    channel,
    channel === "settings:model-catalog" ? catalogHandler : channel === "agent:backends" ? backendsHandler : listener,
  );
  // The UI language is pinned, so menu and dialog labels can be looked up by name on any machine.
  app.getLocale = () => "zh-CN";
  await import("../out/main/index.js");
  await until("browser shell", () => BrowserWindow.getAllWindows().length > 0);
  const window = BrowserWindow.getAllWindows()[0];
  // Focus assertions need the shell to be the key window even when another app is in front.
  window.show(); window.focus(); app.focus({ steal: true });
  // Verifies fail with a bare "Script failed to execute" when a renderer script throws; surface
  // the console so failures name the actual error instead.
  window.webContents.on("console-message", (_event, _level, message) => { if (message.includes("error") || message.includes("Error")) console.log(`[renderer] ${message}`); });
  const js = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
  await js(composerInstall);
  // The key window is granted asynchronously; wait for it so the first focus-dependent step does not race it.
  await until("shell window focused", async () => window.isFocused() && await js(() => document.hasFocus())).catch(() => undefined);
  // Focus-dependent steps cannot pass while another app owns the keyboard; a timeout says so.
  diagState = async () => `shellFocus=${window.isFocused()} documentFocus=${await js(() => document.hasFocus())} active=${await js(() => document.activeElement?.outerHTML.slice(0, 90))}`;
  return { window, js };
}

/** Puts the shell window back in front: a focus-dependent step cannot pass while another app owns the keyboard. */
async function focusShell(window, js) {
  app.focus({ steal: true });
  window.focus();
  window.webContents.focus();
  await until("shell window focused", async () => window.isFocused() && await js(() => document.hasFocus())).catch(() => undefined);
}

async function main() {
  const profile = await mkdtemp(join(tmpdir(), "pibrowser-shell-ui-"));
  const sourceTheme = nativeTheme.themeSource;
  try {
    const workspaceDir = join(profile, "workspace");
    await mkdir(workspaceDir);
    const settingsFile = join(profile, "settings.json");
    // The disposable profile has no dismissed-import marker; on machines with Chrome installed the
    // first-launch import prompt would modal over the new-tab surface and eat real pointer events.
    await writeFile(settingsFile, JSON.stringify({ workspaceDir, chromeImportPromptDismissed: true }));
    const { window, js } = await launchShell(profile);
    const only = process.env.PI_BROWSER_VERIFY_ONLY;
    if (only && !["model", "downloads", "history", "shell", "newtab", "visual", "omnibox", "browser-menu", "projects", "tooltip", "tabs", "favicons", "execution", "quit"].includes(only)) throw new Error(`Unknown PI_BROWSER_VERIFY_ONLY: ${only}`);
    if (only === "model") await verifyModelSwitcher(window, js, settingsFile);
    else if (only === "execution") {
      await verifyExecutionFolding(window, js);
      await js(() => window.piBrowser.tabs.create());
      await until("a fresh log for scrolling", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab.empty"))));
      window.webContents.debugger.attach("1.3");
      try { await verifyAgentScrolling(window, js); }
      finally { window.webContents.debugger.detach(); }
      console.log("PASS: command details and Markdown scroll independently in the Agent panel");
    }
    else if (only === "omnibox") await verifyOmniboxSuggestions(window, js);
    else if (only === "downloads") await verifyDownloadsTab(window, js, profile);
    else if (only === "history") await verifyHistoryTab(window, js);
    else if (only === "browser-menu") await verifyBrowserMenu(window, js);
    else if (only === "newtab") await verifyNewTabWindow(window, js);
    else if (only === "projects") await verifyProjectSelection(window, js, profile);
    else if (only === "visual") await verifySurfaceColors(window, js);
    else if (only === "tooltip") await verifyTooltips(window, js);
    else if (only === "quit") await verifyLastTabClosesWindow(window, js);
    else if (only === "tabs") {
      await verifyBundledTopTabs(window, js);
      await verifyBundledVerticalTabs(window, js);
      await verifyTabInteractions(window, js);
    }
    else if (only === "favicons") await verifyTabFavicons(window, js);
    else if (only === "shell") {
      await verifyModelSwitcher(window, js, settingsFile);
      await verifyShellUi(window, js);
    }
    else {
      await verifyBundledTopTabs(window, js);
      await verifyBundledVerticalTabs(window, js);
      await verifyBrowserMenu(window, js);
      await verifySettingsTab(window, js);
      await verifyDownloadsTab(window, js, profile);
      await verifyHistoryTab(window, js);
      await verifyThemePreference(window, js, settingsFile);
      await verifySettingsExperience(window, js, settingsFile);
      await verifyModelSwitcher(window, js, settingsFile);
      await verifySurfaceColors(window, js);
      await verifyProjectSelection(window, js, profile);
      await verifyTooltips(window, js);
      await verifyShellUi(window, js);
      await verifyExecutionFolding(window, js);
      await verifyOmniboxSuggestions(window, js);
      await verifyThemeRestart(settingsFile);
      await verifyNewTabWindow(window, js);
      await verifyPagePopups(window, js);
      await verifyServerAsks(window, js);
      await verifyTabInteractions(window, js);
      await verifyTabFavicons(window, js);
      await verifyLastTabClosesWindow(window, js);
    }
  } finally {
    nativeTheme.themeSource = sourceTheme;
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    await removeProfile(profile);
  }
}

// The menu's view is built with the window and stays hidden between opens, so "on screen" is its visibility.
const browserMenuView = (window) => window.contentView.children.find((view) => view.webContents?.getURL().includes("view=browser-menu") && view.getVisible());

async function verifyTooltips(window, js) {
  const selector = ".session-screenshot";
  const tooltipView = () => window.contentView.children.find((child) => child.webContents?.getURL().includes("view=shell-tooltip"));
  const page = await js(() => window.piBrowser.tabs.create('data:text/html,<title>Tooltip test</title>'));
  const originalTheme = nativeTheme.themeSource;
  const previousDiag = diagState;
  let openedPanel = false;
  let initialWidth;
  const debuggerClient = window.webContents.debugger;
  // A pointer move goes through the DevTools protocol rather than sendInputEvent: under Windows
  // focus hand-offs the shell can miss a synthetic move and never enter :hover, while CDP input
  // goes through the same path a real pointer does.
  const move = (x, y) => debuggerClient.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  try {
    debuggerClient.attach("1.3");
    await until("shell tooltip's native view loads", () => Boolean(tooltipView()));
    const view = tooltipView();
    await until("shell tooltip's renderer has mounted", () => view.webContents.executeJavaScript('document.body.classList.contains("shell-tooltip-view")'));
    await until("tooltip test page is active", async () => (await js(() => window.piBrowser.tabs.list())).some((tab) => tab.id === page.id && tab.active));
    openedPanel = await js(() => document.querySelector(".sidebar").hidden);
    if (openedPanel) await js(() => window.piBrowser.shell.togglePanel(false));
    await until("screenshot tooltip trigger", () => js((selector) => document.querySelector(selector)?.offsetWidth > 0, selector));
    diagState = async () => `${await previousDiag()} tip=${JSON.stringify({ visible: view.getVisible(), ...(await js((selector) => {
      const button = document.querySelector(selector);
      return { hover: button?.matches(":hover"), title: button?.getAttribute("title"), ruler: document.querySelector(".tooltip-ruler")?.textContent };
    }, selector)), view: await view.webContents.executeJavaScript(`(() => { const tip = document.querySelector(".tooltip"); const key = document.querySelector(".tooltip kbd"); return { hasTip: Boolean(tip), opacity: tip ? getComputedStyle(tip).opacity : null, anim: tip ? tip.getAnimations().map((a) => a.playState + ":" + a.currentTime) : null, hasKey: Boolean(key), text: tip?.textContent ?? null }; })()`).catch((error) => ({ error: error.message })) })}`;
    initialWidth = await js(() => document.querySelector(".sidebar").offsetWidth);
    const readTip = () => view.webContents.executeJavaScript(`(() => {
      const tip = document.querySelector(".tooltip");
      const key = tip?.querySelector("kbd");
      if (!key || getComputedStyle(tip).opacity !== "1") return null;
      const label = tip.firstElementChild.getBoundingClientRect();
      const arrow = tip.querySelector(".tooltip-arrow").getBoundingClientRect();
      const r = tip.getBoundingClientRect();
      const s = getComputedStyle(tip);
      return { text: tip.firstElementChild.textContent, shortcut: key.textContent,
        top: tip.classList.contains("tooltip-top"), size: [r.height, s.borderRadius, s.padding, s.fontSize, s.fontWeight, s.lineHeight],
        colors: [s.backgroundColor, s.color], gap: key.getBoundingClientRect().left - label.right,
        arrowX: arrow.left + arrow.width / 2, bottom: r.bottom };
    })()`);
    for (const [theme, width] of [["dark", 280], ["light", 360], ["dark", 560]]) {
      nativeTheme.themeSource = theme;
      await js((width) => window.piBrowser.shell.setPanelWidth(width), width);
      await until(`tooltip layout at ${width}px in ${theme}`, () => js((width, theme) =>
        document.querySelector(".sidebar").offsetWidth === width && matchMedia(`(prefers-color-scheme: ${theme})`).matches, width, theme));
      await until("shell renderer is ready for hover", async () => {
        if (window.isFocused() && await js(() => document.hasFocus())) return true;
        app.focus({ steal: true });
        window.focus();
        window.webContents.focus();
        return false;
      });
      await move(12, 12);
      let point;
      await until("screenshot button is visible at its center", async () => {
        point = await js((selector) => {
          const button = document.querySelector(selector);
          const r = button.getBoundingClientRect();
          const x = Math.round(r.left + r.width / 2);
          const y = Math.round(r.top + r.height / 2);
          return button.contains(document.elementFromPoint(x, y)) ? { x, y, top: r.top } : null;
        }, selector);
        return Boolean(point);
      });
      const { x, y, top } = point;
      await move(x, y);
      let result;
      // A move right after a layout pass can land before the renderer resizes; keep sending it
      // until the button reports hover before asserting on the tooltip.
      await until(`screenshot button takes hover at ${width}px in ${theme}`, async () => {
        await move(x, y);
        return await js((selector) => document.querySelector(selector)?.matches(":hover") === true, selector);
      });
      await until(`native tooltip appears above the button at ${width}px in ${theme}`, async () => {
        if (!view.getVisible()) {
          if (!window.isFocused()) {
            app.focus({ steal: true });
            window.focus();
            window.webContents.focus();
            await move(12, 12);
            await move(x, y);
            return false;
          }
          // A stray OS mouse event (window activation) can reset hover during the dwell delay;
          // move the pointer back onto the button until the tooltip reaches the native view.
          if (!await js((selector) => document.querySelector(selector)?.matches(":hover") === true, selector)) await move(x, y);
          return false;
        }
        result = await readTip();
        return Boolean(result);
      });
      assert.equal(result.text, "截图对话");
      assert.equal(result.shortcut, process.platform === "darwin" ? "⌥⌘E" : "Ctrl+Shift+E");
      assert.equal(result.top, true);
      assert.deepEqual(result.size, [28, "10px", "6px 9px", "12px", "500", "16px"]);
      assert.deepEqual(result.colors, ["rgb(26, 26, 26)", "rgb(255, 255, 255)"]);
      assert.equal(result.gap, 8);
      const bounds = view.getBounds();
      assert(Math.abs(bounds.x + result.arrowX - x) <= 1, "arrow points at the screenshot button's center");
      assert(Math.abs(top - bounds.y - result.bottom - 9) <= 1, "tooltip body sits nine pixels above the button");
      await move(12, 12);
      await until("moving the pointer away hides the tooltip", async () => !view.getVisible() && await js((selector) =>
        document.querySelector(selector).hasAttribute("title"), selector));
    }
    await js((selector) => document.querySelector(selector).focus(), selector);
    await until("keyboard focus shows the screenshot tooltip", async () => view.getVisible() && await js((selector) =>
      document.activeElement.matches(selector) && document.activeElement.getAttribute("aria-describedby")?.includes("pi-browser-tooltip"), selector));
    await js(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await until("Escape hides the keyboard tooltip", () => !view.getVisible());
    assert(await js((selector) => document.activeElement.matches(selector), selector), "Escape leaves focus on the button");

    const tabLabel = ".strip-tab.active .title";
    const tabClose = ".strip-tab.active .close";
    const hover = async (selector) => {
      await until(`pointer reaches ${selector}`, async () => {
        const point = await js((selector) => {
          const bounds = document.querySelector(selector)?.getBoundingClientRect();
          return bounds && { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) };
        }, selector);
        if (!point) return false;
        await move(point.x, point.y);
        return js((selector) => document.querySelector(selector)?.matches(":hover"), selector);
      });
    };
    const tooltipText = () => js(() => document.querySelector(".tooltip-ruler").textContent);
    const expectNoTooltip = async (selector) => {
      await hover(selector);
      await until(`${selector} stays under the pointer without a tooltip`, async () =>
        !view.getVisible() && await tooltipText() === "" && await js((selector) => {
          const target = document.querySelector(selector);
          return target.matches(":hover") && !target.closest("[title]:not([title=''])");
        }, selector));
    };

    await expectNoTooltip(".browser-menu-trigger");
    await expectNoTooltip(".tab-new");
    assert(await js(() => document.querySelector(".tab-new").getAttribute("aria-label")), "the new tab button still has an accessible name");
    await expectNoTooltip(".address button.nav:not(.arrow)");
    assert(await js(() => document.querySelector(".address button.nav:not(.arrow)").getAttribute("aria-label")), "the reload button still has an accessible name");
    await expectNoTooltip(tabLabel);

    // Make just the text overflow, keeping the real tab, focus target and close button in place.
    await js((selector) => { document.querySelector(selector).style.maxWidth = "28px"; }, tabLabel);
    await move(12, 12);
    await hover(tabLabel);
    await until("a clipped tab title shows its full text", async () => view.getVisible() && await tooltipText() === "Tooltip test");
    await hover(tabClose);
    await until("hovering the tab close button clears the tab tooltip", async () => !view.getVisible() && await tooltipText() === "");
    await hover(tabLabel);
    await until("returning to the clipped tab shows its tooltip", async () => view.getVisible() && await tooltipText() === "Tooltip test");
    await js((selector) => { document.querySelector(selector).style.removeProperty("max-width"); }, tabLabel);
    await move(12, 12);
    await expectNoTooltip(tabLabel);

    const tab = ".strip-tab.active";
    await js((selector) => { document.querySelector(selector).style.display = "none"; }, tabLabel);
    await js((selector) => document.querySelector(selector).focus(), tab);
    await until("focusing a tab with a hidden label shows its name", async () => view.getVisible() && await tooltipText() === "Tooltip test");
    await js((selector) => { document.querySelector(selector).style.removeProperty("display"); }, tabLabel);
    await js((selector) => document.querySelector(selector).blur(), tab);
    await until("leaving the tab restores its accessible description", async () => !view.getVisible() && await js((selector) =>
      !document.querySelector(selector).hasAttribute("aria-describedby"), tab));

    await move(12, 12);
    await js((id) => window.piBrowser.tabs.togglePin(id), page.id);
    await hover(`${tab}.pinned`);
    await until("a pinned tab still shows its name", async () => view.getVisible() && await tooltipText() === "Tooltip test");
    await js((id) => window.piBrowser.tabs.togglePin(id), page.id);
    await expectNoTooltip(tabLabel);

    await js((selector) => {
      document.querySelector(selector).style.maxWidth = "28px";
      document.querySelector(".tooltip-ruler").style.minHeight = "100vh";
    }, tabLabel);
    await move(12, 12);
    await hover(tabLabel);
    await until("a tooltip too tall for the window uses a native title", async () => !view.getVisible() && await js((selector) =>
      document.querySelector(selector).getAttribute("title") === "Tooltip test", tab));
    await hover(tabClose);
    await until("leaving the title removes the temporary native tooltip", () => js((selector) =>
      !document.querySelector(selector).hasAttribute("title"), tab));
    await js((selector) => {
      document.querySelector(selector).style.removeProperty("max-width");
      document.querySelector(".tooltip-ruler").style.removeProperty("min-height");
    }, tabLabel);
  } finally {
    if (debuggerClient.isAttached()) debuggerClient.detach();
    diagState = previousDiag;
    if (initialWidth !== undefined) await js((width) => window.piBrowser.shell.setPanelWidth(width), initialWidth);
    if (openedPanel) await js(() => window.piBrowser.shell.togglePanel(false));
    await js((id) => window.piBrowser.tabs.close(id), page.id);
    nativeTheme.themeSource = originalTheme;
  }
  console.log("tooltips: hover, keyboard, shortcuts, geometry and themes verified");
}

async function openBrowserMenu(window, js) {
  // An attached view's first file load can fail on this harness (the menu closes again at once);
  // one retry keeps a load flake from failing the section, while a menu that never opens still fails.
  for (let attempt = 0; ; attempt++) {
    await until("browser menu is closed", () => js(() => document.querySelector(".browser-menu-trigger")?.ariaExpanded === "false"));
    await js(() => document.querySelector(".browser-menu-trigger").click());
    try {
      await until("browser menu is visible", () => Boolean(browserMenuView(window)));
      return browserMenuView(window).webContents;
    } catch (error) {
      if (attempt > 0) throw error;
    }
  }
}

async function chooseBrowserMenu(window, js, action, twice = false) {
  const menu = await openBrowserMenu(window, js);
  // A selected item destroys this menu view, so the script may outlive its renderer reply.
  await menu.executeJavaScript(`(() => { const item = document.querySelector('[data-menu-action="${action}"]'); item.click(); if (${twice}) item.click(); })()`).catch((error) => { if (!menu.isDestroyed()) throw error; });
}

async function verifyBrowserMenu(window, js) {
  const tabs = () => js(() => window.piBrowser.tabs.list());
  await until("initial tab is ready", async () => (await tabs()).some((tab) => tab.active));
  const original = (await tabs()).find((tab) => tab.active);
  const tab = await js(() => window.piBrowser.tabs.create('data:text/html,<title>Toolbar menu test</title><button id="page">Source</button>'));
  const page = window.contentView.children.find((view) => view.webContents?.id === tab.webContentsId);
  const closed = () => until("browser menu dismissed", async () => !browserMenuView(window) &&
    await js(() => document.querySelector(".browser-menu-trigger").ariaExpanded === "false"));
  const triggerFocused = () => js(() => document.activeElement.matches(".browser-menu-trigger"));
  const originalTheme = nativeTheme.themeSource;
  const originalSize = window.getContentSize();
  const viewItem = Menu.getApplicationMenu().items.find((item) => item.label === "查看").submenu.items.find((item) => item.label === "显示垂直标签页");
  const wasVertical = viewItem.checked;
  const key = (contents, keyCode) => {
    contents.sendInputEvent({ type: "keyDown", keyCode });
    if (!contents.isDestroyed()) contents.sendInputEvent({ type: "keyUp", keyCode });
  };
  try {
    await until("native page visible", () => page.getVisible() && !page.webContents.isLoading());
    assert(await js(() => {
      const actions = document.querySelector(".strip-actions");
      return actions.lastElementChild.matches(".browser-menu-trigger") && actions.querySelectorAll("button").length === 2;
    }), "only Chat and the browser menu use permanent toolbar space");
    for (const theme of ["light", "dark"]) {
      nativeTheme.themeSource = theme;
      if (theme === "dark") {
        if (!wasVertical) viewItem.click();
        window.setContentSize(640, 345);
        await until("vertical layout measured", () => js(() => Boolean(document.querySelector(".rail-slot-fixed"))));
      }
      const before = page.getBounds();
      const menu = await openBrowserMenu(window, js);
      const shell = await js(() => {
        const trigger = document.querySelector(".browser-menu-trigger").getBoundingClientRect();
        return { right: trigger.right, bottom: trigger.bottom, width: innerWidth, height: innerHeight };
      });
      const bounds = browserMenuView(window).getBounds();
      const layout = await menu.executeJavaScript(`(() => { const menu = document.querySelector(".browser-menu"); const rect = menu.getBoundingClientRect(); return { right: rect.right, top: rect.top, dark: matchMedia("(prefers-color-scheme: dark)").matches, scrolls: menu.scrollHeight > menu.clientHeight, unprivileged: typeof window.piBrowser === "undefined" }; })()`);
      assert(page.getVisible());
      assert.deepEqual(page.getBounds(), before);
      assert(window.contentView.children.indexOf(browserMenuView(window)) > window.contentView.children.indexOf(page));
      assert(Math.abs(bounds.x + layout.right - shell.right) <= 1 && Math.abs(bounds.y + layout.top - shell.bottom - 4) <= 1);
      assert(bounds.x + bounds.width <= shell.width && bounds.y + bounds.height <= shell.height);
      assert.equal(layout.dark, theme === "dark");
      assert.equal(layout.unprivileged, true);
      if (theme === "dark") assert(layout.scrolls, "the menu scrolls within a short window");
      await writeWindowCapture(join(tmpdir(), `pibrowser-browser-menu-${theme}.png`), window);
      key(menu, "End");
      await until("End focuses settings", () => menu.executeJavaScript('document.activeElement.dataset.menuAction === "settings"'));
      key(menu, "Escape");
      await closed();
      await until("Escape restores the menu trigger", triggerFocused);
    }
    // A menu opened by a pointer keeps its focused first row ringless (2026-12-28); the first
    // navigation key brings the ring back on the moved-to row.
    const pointerDebugger = window.webContents.debugger;
    pointerDebugger.attach("1.3");
    try {
      const point = await js(() => {
        const rect = document.querySelector(".browser-menu-trigger").getBoundingClientRect();
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
      });
      const mouse = (type, buttons) => pointerDebugger.sendCommand("Input.dispatchMouseEvent", { type, x: point.x, y: point.y, button: "left", buttons, clickCount: 1 });
      await mouse("mouseMoved", 0);
      await mouse("mousePressed", 1);
      await mouse("mouseReleased", 0);
      await until("the pointer click opens the menu", async () => Boolean(browserMenuView(window)) &&
        await browserMenuView(window).webContents.executeJavaScript('document.activeElement?.dataset?.menuAction === "new-tab"'));
      const ring = () => browserMenuView(window).webContents.executeJavaScript(`(() => { const active = document.activeElement; return { action: active?.dataset?.menuAction ?? null, outline: getComputedStyle(active).outlineStyle, pointerOpen: document.querySelector(".browser-menu").hasAttribute("data-pointer-open") }; })()`);
      assert.deepEqual(await ring(), { action: "new-tab", outline: "none", pointerOpen: true }, "a pointer-opened menu shows no ring on its focused first row");
      key(browserMenuView(window).webContents, "Down");
      await until("ArrowDown moves to 新建窗口", () => browserMenuView(window).webContents.executeJavaScript('document.activeElement?.dataset?.menuAction === "new-window"'));
      assert.deepEqual(await ring(), { action: "new-window", outline: "solid", pointerOpen: false }, "the first navigation key brings the ring back");
      key(browserMenuView(window).webContents, "Escape");
      await closed();
    } finally {
      if (pointerDebugger.isAttached()) pointerDebugger.detach();
    }
    const menu = await openBrowserMenu(window, js);
    await menu.executeJavaScript(`document.querySelector('[data-menu-action="extensions"]').focus()`);
    key(menu, "Right");
    await until("extension section opens from the keyboard", () => menu.executeJavaScript('document.activeElement.dataset.menuAction === "back"'));
    key(menu, "Escape");
    await until("Escape returns from extensions", () => menu.executeJavaScript('document.activeElement.dataset.menuAction === "extensions"'));
    await js(() => document.querySelector(".browser-menu-trigger").click());
    await closed();

    const fileMenu = Menu.getApplicationMenu().items.find((item) => item.label === "文件").submenu;
    await openBrowserMenu(window, js);
    fileMenu.items.find((item) => item.label === "打开位置…").click();
    await closed();
    assert(await js(() => document.activeElement.matches(".omnibox input")), "the location shortcut keeps its focus after closing the menu");

    await openBrowserMenu(window, js);
    page.webContents.sendInputEvent({ type: "mouseDown", button: "left", x: 20, y: 15, clickCount: 1 });
    page.webContents.sendInputEvent({ type: "mouseUp", button: "left", x: 20, y: 15, clickCount: 1 });
    await closed();
    assert(page.getVisible());
    const historyMenu = await openBrowserMenu(window, js);
    assert(await historyMenu.executeJavaScript(`Boolean(document.querySelector('[data-menu-action="find"]'))`));
    await historyMenu.executeJavaScript(`(() => { const key = (name) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })); key("Home"); for (let i = 0; i < 3; i++) key("ArrowDown"); if (document.activeElement.dataset.menuAction !== "history") throw new Error("ArrowDown should focus History"); key("Enter"); })()`).catch((error) => { if (!historyMenu.isDestroyed()) throw error; });
    await until("history opens as a tab and its search receives focus", async () => !page.getVisible() &&
      await js(() => document.activeElement.matches(".visits-search input") && document.querySelector("#agent-sidebar").hidden));
    const historyTab = (await tabs()).find((tab) => tab.active);
    assert.equal(historyTab.url, "pibrowser://history");
    assert.equal(historyTab.title, "历史记录");
    const historyMenuAgain = await openBrowserMenu(window, js);
    assert(await historyMenuAgain.executeJavaScript(`Boolean(document.querySelector('[data-menu-action="find"]'))`), "the history page has its own search, so Find stays offered");
    key(historyMenuAgain, "Escape");
    await closed();
    await js(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    assert(await js(() => Boolean(document.querySelector(".visits-page:not([hidden])"))), "Escape must not close the history tab");
    await js((id) => window.piBrowser.tabs.close(id), historyTab.id);
    await until("closing the history tab restores the source page", () => page.getVisible());
    console.log("PASS: right-aligned browser menu overlays native pages, follows theme, fits short windows, restores focus and opens history as a tab");
  } finally {
    nativeTheme.themeSource = originalTheme;
    const currentViewItem = Menu.getApplicationMenu().items.find((item) => item.label === "查看").submenu.items.find((item) => item.label === "显示垂直标签页");
    if (currentViewItem.checked !== wasVertical) currentViewItem.click();
    window.setContentSize(...originalSize);
    for (const row of await tabs()) if (row.id === tab.id || row.internalPage === "history") await js((id) => window.piBrowser.tabs.close(id), row.id);
    await until("browser menu test restores the original tab", async () => (await tabs()).find((item) => item.active)?.id === original.id);
  }
}

function closeSettingsTab(js) {
  return js(async () => {
    const settings = (await window.piBrowser.tabs.list()).find((tab) => tab.internalPage === "settings");
    if (settings) await window.piBrowser.tabs.close(settings.id);
  });
}

/** B-031 regression guard: the new-tab surface must paint Tabbit's page background plus its opaque
 * wallpaper gradient, the panel hover fill must stay the translucent Tabbit fill token, and the
 * native chrome shades (tab strip, address-bar row, bookmark bar) must stay the unified Tabbit
 * 2.2 chrome (light #f8f8f8, dark #2d2c2d). All assertions accept either theme so the suite runs
 * under whatever theme the host is in. */
async function verifySurfaceColors(window, js) {
  const read = () => js(() => {
    const surface = document.querySelector(".sidebar.new-tab-surface");
    if (!surface) return null;
    return {
      image: getComputedStyle(surface).backgroundImage,
      color: getComputedStyle(surface).backgroundColor,
      hover: getComputedStyle(surface).getPropertyValue("--agent-hover").trim(),
      chromeToken: getComputedStyle(surface).getPropertyValue("--chrome").trim(),
      bookmarksToken: getComputedStyle(surface).getPropertyValue("--bookmarks").trim(),
      topbar: getComputedStyle(document.querySelector(".topbar")).backgroundColor,
    };
  });
  const GRADIENTS = [
    [[255, 255, 255], [250, 250, 250]],
    [[35, 35, 35], [33, 33, 33]],
  ];
  const PAGE_BGS = [[252, 252, 253], [22, 22, 22]];
  const TOPBARS = [[248, 248, 248], [45, 44, 45]];
  const stops = (image) => [...image.matchAll(/rgba?\((\d+), (\d+), (\d+)/g)].map((m) => [+m[1], +m[2], +m[3]]);
  const sameStops = (a, b) => a.length === b.length && a.every((c, i) => c[0] === b[i][0] && c[1] === b[i][1] && c[2] === b[i][2]);
  // Chromium renders color-mix() results as color(srgb r g b) with 0..1 channels; older rgb() strings
  // stay 0..255. Accept both spellings, with a small tolerance for the float form.
  const channels = (color) => {
    const rgb = color.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
    if (rgb) return [+rgb[1], +rgb[2], +rgb[3]];
    const srgb = color.match(/^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)\)$/);
    if (srgb) return [srgb[1], srgb[2], srgb[3]].map((v) => Math.round(+v * 255));
    return null;
  };
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 1.5);
  await until("new-tab surface paints the wallpaper gradient", async () => {
    const s = await read();
    return Boolean(s) && GRADIENTS.some((g) => sameStops(stops(s.image), g));
  });
  await until("new-tab surface keeps Tabbit's page background as fallback", async () => {
    const s = await read();
    const c = s && channels(s.color);
    return Boolean(c) && PAGE_BGS.some((expected) => near(c, expected));
  });
  await until("panel hover fill stays the translucent Tabbit fill token", async () => {
    const s = await read();
    return Boolean(s) && s.hover === "light-dark(rgb(0 0 0 / 5%), rgb(255 255 255 / 7%))";
  });
  await until("native chrome stays Tabbit 2.2's unified shade (tab strip = address row = bookmark bar)", async () => {
    const s = await read();
    const c = s && channels(s.topbar);
    return Boolean(c) && TOPBARS.some((expected) => near(c, expected)) &&
      s.chromeToken === "light-dark(#f8f8f8, #2d2c2d)" &&
      s.bookmarksToken === "light-dark(#f8f8f8, #2d2c2d)";
  });
}

async function verifyDownloadsTab(window, js, profile) {
  const tabs = () => js(() => window.piBrowser.tabs.list());
  const visible = () => js(() => Boolean(document.querySelector('.downloads-page:not([hidden])')));
  const menuItem = (menu, label) => Menu.getApplicationMenu().items.find((item) => item.label === menu).submenu.items.find((item) => item.label === label);
  const search = '.downloads-search input';
  const setSearch = (value) => js((selector, text) => {
    const input = document.querySelector(selector);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, search, value);
  await until('shell startup has selected its first tab', async () => (await tabs()).some((tab) => tab.active && !tab.loading));
  const original = (await tabs()).find((tab) => tab.active);
  const page = await js(() => window.piBrowser.tabs.create('data:text/html,<title>Download tab source</title><input id="source">'));
  const native = window.contentView.children.find((view) => view.webContents?.id === page.webContentsId);
  await until('downloads source is visible', () => native.getVisible() && !native.webContents.isLoading());
  await native.webContents.executeJavaScript('document.querySelector("#source").value = "retained"');
  const priorCount = (await tabs()).length;
  const downloadsDir = app.getPath('downloads');
  const fixtureDir = join(profile, 'downloads');
  await mkdir(fixtureDir);
  app.setPath('downloads', fixtureDir);
  const oldTheme = (await js(() => window.piBrowser.settings.get())).theme;
  const oldSize = window.getContentSize();
  const oldClipboard = await clipboard.readText();
  const requested = [];
  let slowResponse;
  const server = createServer((request, response) => {
    requested.push(request.url);
    const filename = request.url === '/pending' ? '正在下载.txt' : `report-${request.url.slice(1)}.txt`;
    response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    if (request.url === '/pending' || request.url === '/three') {
      response.setHeader('Content-Length', 65540);
      response.write(Buffer.alloc(65536, 'a'));
      if (request.url === '/three') slowResponse = response;
    } else response.end('downloaded content');
  });
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const feedbackIs = (state, message) => js((state, message) =>
      document.querySelector('.download-feedback')?.dataset.state === state &&
      document.querySelector('.download-feedback-live')?.textContent === message, state, message);
    const sourceFocused = () => native.webContents.executeJavaScript('document.hasFocus() && document.activeElement.id === "source"');
    native.webContents.focus();
    await native.webContents.executeJavaScript('document.querySelector("#source").focus()');
    await until('download source input has focus', sourceFocused);
    const pageBounds = native.getBounds();
    native.webContents.downloadURL(`${origin}/three`);
    await until('a slow download shows immediate toolbar feedback', () => feedbackIs('started', '下载已开始：report-three.txt'));
    await until('the browser menu trigger shows the download count', () => js(() => document.querySelector('.browser-menu-trigger .downloads-badge')?.textContent === '1'));
    assert(await sourceFocused(), 'download start keeps focus in the page');
    assert.deepEqual(native.getBounds(), pageBounds, 'download start keeps the native page bounds');
    assert.equal((await tabs()).length, priorCount, 'the notice does not open a tab');
    assert(await js(() => document.querySelector('.download-feedback-label')?.textContent.includes('下载已开始')), 'the toolbar shows start text');
    await writeWindowCapture(join(tmpdir(), 'pibrowser-download-feedback-start.png'), window);
    slowResponse.end('done');
    await until('actual completion replaces start feedback', () => feedbackIs('completed', '下载完成：report-three.txt'));
    assert(await js(() => document.querySelector('.download-feedback-label')?.textContent.includes('下载完成')), 'completion is visible in the toolbar');
    assert(await sourceFocused(), 'download completion keeps focus in the page');
    await writeWindowCapture(join(tmpdir(), 'pibrowser-download-feedback-complete.png'), window);

    await js(() => {
      const button = document.querySelector('.download-feedback');
      button.focus();
      if (document.activeElement !== button) throw new Error('download feedback could not be focused');
      button.click();
    });
    await until('the feedback opens downloads and focuses search', async () => await visible() &&
      await js((selector) => document.activeElement?.matches(selector), search));
    await js((id) => window.piBrowser.tabs.activate(id), page.id);
    await until('the source is visible again after viewing feedback', () => native.getVisible());

    for (const name of ['one', 'two', 'pending']) native.webContents.downloadURL(`${origin}/${name}`);
    const records = () => js(() => window.piBrowser.downloads.list());
    const priorDiagnostics = diagState;
    diagState = async () => `${await priorDiagnostics()} requests=${JSON.stringify(requested)} downloads=${JSON.stringify(await records())}`;
    try {
      await until('real downloads reach completed and progressing states', async () => {
        const rows = await records();
        return rows.filter((row) => row.state === 'completed').length === 3 && rows.some((row) => row.state === 'progressing');
      });
    } finally { diagState = priorDiagnostics; }
    assert.equal((await tabs()).find((tab) => tab.active)?.id, page.id, 'downloading does not take over the current tab');
    await until('the browser menu trigger shows the download count', () => js(() => document.querySelector('.browser-menu-trigger .downloads-badge')?.textContent === '1'));
    await chooseBrowserMenu(window, js, 'downloads', true);
    await until('download tab takes focus and hides the native page', async () => !native.getVisible() && await visible() &&
      await js((selector) => document.activeElement?.matches(selector), search));
    const download = (await tabs()).find((tab) => tab.active);
    assert.equal(download.url, 'pibrowser://downloads');
    assert.equal(download.title, '下载记录');
    assert.equal((await tabs()).length, priorCount + 1, 'rapid opens reuse a single downloads tab');
    const placeholder = window.contentView.children.find((view) => view.webContents?.id === download.webContentsId);
    assert.equal(placeholder.getVisible(), false);
    assert.equal(await placeholder.webContents.executeJavaScript('typeof window.piBrowser'), 'undefined');
    assert(await js((id) => document.querySelector(`[role="tab"][data-tab-id="${id}"]`)?.getAttribute('aria-selected') === 'true' &&
      document.querySelector('.omnibox input').value === 'pibrowser://downloads' && document.querySelector('#agent-sidebar').hidden &&
      document.querySelector('.downloads-page').getBoundingClientRect().right === innerWidth, download.id));
    await until('rows are grouped by local date', () => js(() => document.querySelector('.downloads-group h2')?.textContent === '今天' &&
      document.querySelectorAll('.downloads-row').length === 4));
    await setSearch('NO SUCH FILE');
    await until('a search without matches has its own empty state', () => js(() => document.querySelector('.downloads-empty')?.textContent.includes('未找到匹配')));
    await setSearch('REPORT-ONE');
    await until('download search matches filenames case-insensitively', () => js(() => document.querySelectorAll('.downloads-row').length === 1 &&
      document.querySelector('.downloads-filename')?.textContent === 'report-one.txt'));
    await js((id) => window.piBrowser.tabs.activate(id), page.id);
    await until('switching to the source restores the native page', () => native.getVisible());
    assert.equal(await native.webContents.executeJavaScript('document.querySelector("#source").value'), 'retained');
    menuItem('历史记录', '下载内容').click();
    await until('the Downloads menu reuses the tab and keeps its search', async () => (await tabs()).find((tab) => tab.active)?.id === download.id &&
      await js((selector) => document.querySelector(selector)?.value === 'REPORT-ONE', search));
    await js(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    assert(await visible(), 'Escape must not close the downloads tab');
    await js(() => document.querySelector('button[aria-label="复制下载链接：report-one.txt"]').click());
    await until('copy link uses the selected record URL', async () => await clipboard.readText() === `${origin}/one`);
    await js(() => document.querySelector('button[aria-label="从记录中移除：report-one.txt"]').click());
    await until('remove clears only the selected record', async () => !(await records()).some((row) => row.filename === 'report-one.txt'));
    assert.equal(await readFile(join(fixtureDir, 'report-one.txt'), 'utf8'), 'downloaded content');
    await setSearch('');
    await until('remaining items reappear', () => js(() => document.querySelectorAll('.downloads-row').length === 3));
    for (const theme of ['light', 'dark']) {
      await js((theme) => window.piBrowser.settings.setTheme(theme), theme);
      await until(`downloads adopt ${theme} theme`, () => js((theme) => matchMedia(`(prefers-color-scheme: ${theme})`).matches, theme));
      await writeWindowCapture(join(tmpdir(), `pibrowser-downloads-${theme}.png`), window);
    }
    menuItem('查看', '显示垂直标签页').click();
    window.setContentSize(730, 650);
    await until('downloads fit beside the rail at a narrow width', () => js(() => {
      const rail = document.querySelector('.rail-slot-fixed');
      const surface = document.querySelector('.downloads-page').getBoundingClientRect();
      const list = document.querySelector('.downloads-scroll');
      return rail && surface.left === rail.getBoundingClientRect().right && surface.right === innerWidth && list.scrollWidth === list.clientWidth;
    }));
    await writeWindowCapture(join(tmpdir(), 'pibrowser-downloads-narrow-dark.png'), window);
    await js(() => document.querySelector('.downloads-clear').click());
    await until('clear all skips downloads still in progress', async () => {
      const rows = await records();
      return rows.length === 1 && rows[0].state === 'progressing';
    });
    assert.equal(await readFile(join(fixtureDir, 'report-two.txt'), 'utf8'), 'downloaded content');
    window.setContentSize(540, 650);
    await until('the window reaches the compact toolbar width', () => js(() =>
      innerWidth === 540 && document.querySelector('.rail-slot-fixed')?.offsetWidth === 220));
    await js(() => document.querySelector('button[title="取消下载"]').click());
    await until('live download can still be cancelled', async () => (await records())[0]?.state === 'cancelled');
    await until('cancelled download has its own feedback', () => feedbackIs('cancelled', '下载已取消：正在下载.txt'));
    assert(await js(() => {
      const button = document.querySelector('.download-feedback');
      const menu = document.querySelector('.browser-menu-trigger');
      const bounds = button.getBoundingClientRect();
      const label = button.querySelector('.download-feedback-label');
      return matchMedia('(prefers-color-scheme: dark)').matches && bounds.right <= menu.getBoundingClientRect().left &&
        label.textContent === '下载已取消' && label.getBoundingClientRect().right <= bounds.right &&
        document.querySelector('.omnibox input').clientWidth > 0;
    }), 'feedback keeps its status text visible beside the omnibox at a compact width in dark mode');
    await writeWindowCapture(join(tmpdir(), 'pibrowser-download-feedback-dark.png'), window);
    window.setContentSize(730, 650);
    menuItem('查看', '显示垂直标签页').click();
    await js(() => document.querySelector('.downloads-clear').click());
    await until('empty download history is shown', () => js(() => document.querySelector('.downloads-empty')?.textContent.includes('暂无下载记录')));
    menuItem('文件', '关闭标签页').click();
    await until('closing the tab returns to the source', async () => (await tabs()).length === priorCount && native.getVisible());
    await js(() => window.piBrowser.tabs.navigate('chrome://downloads/'));
    await until('Chrome address alias opens the internal page in place', async () => await visible() && (await tabs()).find((tab) => tab.active)?.url === 'pibrowser://downloads');
    await js(() => window.piBrowser.tabs.back());
    await until('Back from typed downloads returns to its native page', async () => !(await visible()) && native.getVisible());
    await js(() => window.piBrowser.tabs.forward());
    await until('Forward restores the internal page', async () => await visible() && !native.getVisible());
    await until('the notice goes away without leaving an empty toolbar button', () =>
      js(() => !document.querySelector('.download-feedback')), Math.max(6500, untilTimeoutMs));
    console.log('PASS: download feedback announces start, completion and cancellation, keeps page focus and opens downloads; the download tab reuses tabs, restores the native page, groups and filters records, and fits both tab layouts');
  } finally {
    if (await js(() => Boolean(document.querySelector('.rail-slot-fixed')))) menuItem('查看', '显示垂直标签页').click();
    window.setContentSize(...oldSize);
    await js((theme) => window.piBrowser.settings.setTheme(theme), oldTheme);
    await clipboard.writeText(oldClipboard);
    app.setPath('downloads', downloadsDir);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    const current = await tabs();
    for (const row of current) if (row.id === page.id || row.internalPage === 'downloads') await js((id) => window.piBrowser.tabs.close(id), row.id);
    await js((id) => window.piBrowser.tabs.activate(id), original.id);
    await until('downloads test restores the original tab', async () => (await tabs()).find((tab) => tab.active)?.id === original.id && !(await visible()));
  }
}

/** History and extensions are internal-page tabs like Settings and Downloads: ⌘Y and the menu open or
 * reselect one history tab whose own search takes ⌘F, a row navigates that tab itself (⌘-click opens a
 * background tab), rows can be removed, the chrome:// alias loads in place with normal Back, and the
 * extensions page opens from its API and from the settings search. */
async function verifyHistoryTab(window, js) {
  const tabs = () => js(() => window.piBrowser.tabs.list());
  const historyVisible = () => js(() => Boolean(document.querySelector('.visits-page:not([hidden])')));
  const extensionsVisible = () => js(() => Boolean(document.querySelector('.extensions-page:not([hidden])')));
  const menuItem = (menu, label) => Menu.getApplicationMenu().items.find((item) => item.label === menu).submenu.items.find((item) => item.label === label);
  const search = '.visits-search input';
  const setSearch = (value) => js((selector, text) => {
    const input = document.querySelector(selector);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, search, value);
  const titles = () => js(() => [...document.querySelectorAll('.visits-page .visits-title')].map((node) => node.textContent));
  const key = (contents, keyCode) => {
    contents.sendInputEvent({ type: 'keyDown', keyCode });
    if (!contents.isDestroyed()) contents.sendInputEvent({ type: 'keyUp', keyCode });
  };
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(`<title>History ${request.url.slice(1)}</title><body>${request.url}</body>`);
  });
  await until('shell startup has selected its first tab', async () => (await tabs()).some((tab) => tab.active && !tab.loading));
  const original = (await tabs()).find((tab) => tab.active);
  const page = await js(() => window.piBrowser.tabs.create('data:text/html,<title>History tab source</title>'));
  const native = window.contentView.children.find((view) => view.webContents?.id === page.webContentsId);
  const priorCount = (await tabs()).length;
  const oldTheme = (await js(() => window.piBrowser.settings.get())).theme;
  const opened = [];
  let origin = '';
  const priorDiagnostics = diagState;
  diagState = async () => `${await priorDiagnostics()} children=${JSON.stringify(window.contentView.children.map((view) => view.webContents?.getURL()))} expanded=${await js(() => document.querySelector('.browser-menu-trigger')?.getAttribute('aria-expanded'))} rows=${JSON.stringify(await titles())} q=${JSON.stringify(await js(() => document.querySelector('.visits-page:not([hidden]) .visits-search input')?.value ?? null))} err=${JSON.stringify(await js(() => document.querySelector('.plugin-error')?.textContent ?? null))} loading=${JSON.stringify((await tabs()).filter((tab) => tab.loading).map((tab) => tab.url))}`;
  try {
    await until('history source is visible', () => native.getVisible() && !native.webContents.isLoading());
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
    const records = () => js(() => window.piBrowser.browserHistory.list());
    const visit = async (name) => {
      await js((url) => window.piBrowser.tabs.navigate(url), `${origin}/${name}`);
      await until(`visited ${name}`, async () => !native.webContents.isLoading() && (await records()).some((row) => row.url === `${origin}/${name}`));
    };
    await visit('one');
    await visit('two');

    menuItem('历史记录', '显示完整历史记录').click();
    await until('⌘Y opens the history tab with its search focused', async () => await historyVisible() && !native.getVisible() &&
      await js((selector) => document.activeElement?.matches(selector), search));
    const history = (await tabs()).find((tab) => tab.active);
    opened.push(history.id);
    assert.equal(history.url, 'pibrowser://history');
    assert.equal(history.title, '历史记录');
    assert.equal((await tabs()).length, priorCount + 1, 'history opens one new tab');
    const placeholder = window.contentView.children.find((view) => view.webContents?.id === history.webContentsId);
    assert.equal(placeholder.getVisible(), false, 'the internal document stays hidden behind the shell page');
    assert.equal(await placeholder.webContents.executeJavaScript('typeof window.piBrowser'), 'undefined');
    assert(await js((id) => document.querySelector(`[role="tab"][data-tab-id="${id}"]`)?.getAttribute('aria-selected') === 'true' &&
      document.querySelector('.omnibox input').value === 'pibrowser://history' && document.querySelector('#agent-sidebar').hidden &&
      document.querySelector('.visits-page').getBoundingClientRect().right === innerWidth, history.id), 'history has a selected tab, its own address and the full content area');
    await until('visits are grouped by day with the newest first', async () => {
      const list = await titles();
      return await js(() => document.querySelector('.visits-group h2')?.textContent === '今天') && list.includes('History one') && list.includes('History two') && list.indexOf('History two') < list.indexOf('History one');
    });
    assert(await js(() => {
      const clear = document.querySelector('.visits-page:not([hidden]) .visits-clear').getBoundingClientRect();
      const header = document.querySelector('.visits-page:not([hidden]) .visits-header').getBoundingClientRect();
      // Fractional DPI scaling (150%) snaps layout edges to device pixels, so compare with a
      // sub-pixel tolerance instead of requiring an exact CSS pixel boundary.
      return clear.right <= header.right - 20 + 0.5 && clear.left >= header.left - 0.5;
    }), await js(() => JSON.stringify({ clear: document.querySelector('.visits-page:not([hidden]) .visits-clear').getBoundingClientRect(), header: document.querySelector('.visits-page:not([hidden]) .visits-header').getBoundingClientRect(), page: document.querySelector('.visits-page:not([hidden])').getBoundingClientRect(), innerWidth })));
    await writeWindowCapture(join(tmpdir(), 'pibrowser-history-plain.png'), window);
    await setSearch('History one');
    await until('the filter narrows rows by title', async () => (await titles()).length > 0 && (await titles()).every((title) => title === 'History one'));
    await setSearch('NO SUCH PAGE');
    await until('a search without matches has its own empty state', () => js(() => document.querySelector('.visits-page .surface-state-title')?.textContent === '没有匹配的记录'));
    await setSearch('');
    await until('cleared search shows every row again', async () => (await titles()).includes('History two'));
    await chooseBrowserMenu(window, js, 'find');
    await until('Find focuses the history page\'s own search', () => js((selector) => document.activeElement?.matches(selector), search));

    await js(() => [...document.querySelectorAll('.visits-open')].find((button) => button.querySelector('.visits-title')?.textContent === 'History one').click());
    await until('a row opens in the history tab itself', async () => (await tabs()).find((tab) => tab.active)?.url === `${origin}/one` && !await historyVisible() && placeholder.getVisible());
    await js(() => window.piBrowser.tabs.back());
    await until('Back restores the history page in the same tab', async () => await historyVisible() && (await tabs()).find((tab) => tab.active)?.id === history.id);
    await js((primary) => {
      const row = [...document.querySelectorAll('.visits-open')].find((button) => button.querySelector('.visits-title')?.textContent === 'History two');
      row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...primary }));
    }, process.platform === "darwin" ? { metaKey: true } : { ctrlKey: true });
    await until('Cmd/Ctrl-click opens the row in a background tab', async () => (await tabs()).some((tab) => tab.url === `${origin}/two` && !tab.active) && (await tabs()).find((tab) => tab.active)?.id === history.id);
    // A tab records its visit when it stops loading, so a background tab still loading on a slow
    // runner adds a record after the ones below are removed: wait for every tab to settle first.
    await until('every tab finished loading', async () => (await tabs()).every((tab) => !tab.loading));
    const count = (await tabs()).length;
    await chooseBrowserMenu(window, js, 'history', true);
    await until('the browser menu reuses the history tab', async () => (await tabs()).find((tab) => tab.active)?.id === history.id && (await tabs()).length === count && await historyVisible());
    await js(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    assert(await historyVisible(), 'Escape must not close the history tab');

    await setSearch('History one');
    await until('only History one rows match before removal', async () => (await titles()).length > 0 && (await titles()).every((title) => title === 'History one'));
    for (let remaining = (await titles()).length; remaining > 0; remaining--) {
      await js(() => document.querySelector('.visits-row .visits-remove').click());
      await until(`removal leaves ${remaining - 1} rows`, async () => (await titles()).length === remaining - 1);
    }
    await until('remove deletes only the selected records', async () => !(await records()).some((row) => row.url === `${origin}/one`) && (await records()).some((row) => row.url === `${origin}/two`) && await js(() => document.querySelector('.visits-page .surface-state-title')?.textContent === '没有匹配的记录'));

    // ⌘R on the history tab is a reload signal: a record removed behind the UI disappears after it.
    for (const row of await records()) await js((id) => window.piBrowser.browserHistory.remove(id), row.id);
    await setSearch('');
    await until('cleared filter lists the remaining records', async () => (await titles()).length > 0);
    await js(() => window.piBrowser.tabs.reload());
    await until('⌘R re-reads the history list', async () => (await titles()).length === 0 && await js(() => document.querySelector('.visits-page .surface-state-title')?.textContent === '还没有浏览记录'));

    await js((id) => window.piBrowser.tabs.activate(id), page.id);
    await until('the source tab is active again', async () => (await tabs()).find((tab) => tab.active)?.id === page.id && native.getVisible() && !await historyVisible());
    await visit('three');
    await js((id) => window.piBrowser.tabs.activate(id), history.id);
    await until('showing the history tab again reads the new visit', async () => await historyVisible() && (await titles()).includes('History three'));
    await js(() => {
      window.__originalConfirm = window.confirm;
      window.confirm = () => false;
      document.querySelector('.visits-page:not([hidden]) .visits-clear').click();
    });
    const kept = await records();
    assert.equal(kept.length, 1, `cancelling the confirmation keeps the records: ${JSON.stringify(kept.map((row) => row.url))}`);
    assert(await js(() => !document.querySelector('.visits-page .status-text')?.textContent.includes('清空')), 'cancelling the confirmation reports no clear');
    await js(() => {
      window.confirm = () => true;
      document.querySelector('.visits-page:not([hidden]) .visits-clear').click();
    });
    await until('clear empties the history after confirmation', async () => (await records()).length === 0 && await js(() => document.querySelector('.visits-page .surface-state-title')?.textContent === '还没有浏览记录'));

    await js((id) => window.piBrowser.tabs.activate(id), page.id);
    await until('the source tab is active again', async () => (await tabs()).find((tab) => tab.active)?.id === page.id && native.getVisible() && !await historyVisible());
    await js(() => window.piBrowser.tabs.navigate('chrome://history/'));
    await until('Chrome address alias opens the history page in place', async () => await historyVisible() && (await tabs()).find((tab) => tab.active)?.id === page.id && (await tabs()).find((tab) => tab.active)?.url === 'pibrowser://history');
    await js(() => window.piBrowser.tabs.back());
    await until('Back from typed history returns to its native page', async () => !await historyVisible() && native.getVisible());

    const extensions = await js(() => window.piBrowser.chromeExtensions.openTab());
    opened.push(extensions);
    await until('the extensions page opens as a tab', async () => (await tabs()).find((tab) => tab.active)?.id === extensions && await extensionsVisible());
    assert.equal((await tabs()).find((tab) => tab.active)?.url, 'pibrowser://extensions');
    assert.equal((await tabs()).find((tab) => tab.active)?.title, 'Chrome 扩展');
    assert.equal(await js(() => window.piBrowser.chromeExtensions.openTab()), extensions, 'the extensions page is reused');
    assert(await js(() => document.querySelector('#agent-sidebar').hidden && document.querySelector('.omnibox input').value === 'pibrowser://extensions'));
    const extensionsMenu = await openBrowserMenu(window, js);
    assert(await extensionsMenu.executeJavaScript(`!document.querySelector('[data-menu-action="find"]')`), 'the extensions page has no search, so Find is not offered');
    key(extensionsMenu, 'Escape');
    await until('browser menu dismissed', async () => !browserMenuView(window) && await js(() => document.querySelector('.browser-menu-trigger').ariaExpanded === 'false'));

    const settings = await js(() => window.piBrowser.settings.open());
    opened.push(settings);
    await until('settings is shown', () => js(() => Boolean(document.querySelector('.settings:not([hidden])'))));
    assert(await js(() => !document.querySelector('.chrome-extension-settings')), 'extension management left the settings page');
    await js(() => {
      const input = document.querySelector('.settings-search-field input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Chrome 扩展');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await until('the settings search lists the Chrome extensions page', () => js(() => [...document.querySelectorAll('.settings-search-results button')].some((button) => button.textContent.includes('Chrome 扩展'))));
    await js(() => [...document.querySelectorAll('.settings-search-results button')].find((button) => button.textContent.includes('Chrome 扩展')).click());
    await until('the search result opens the extensions tab', async () => (await tabs()).find((tab) => tab.active)?.id === extensions && await extensionsVisible() && !await js(() => Boolean(document.querySelector('.settings:not([hidden])'))));
    for (const theme of ['light', 'dark']) {
      await js((theme) => window.piBrowser.settings.setTheme(theme), theme);
      await until(`internal pages adopt ${theme} theme`, () => js((theme) => matchMedia(`(prefers-color-scheme: ${theme})`).matches, theme));
      await js((id) => window.piBrowser.tabs.activate(id), history.id);
      await until(`history clear button is ready for the ${theme} capture`, () => js(() =>
        Boolean(document.querySelector('.visits-page:not([hidden]) .visits-clear:enabled'))));
      assert(await js(() => document.querySelector('.visits-page:not([hidden]) .visits-clear').getBoundingClientRect().right <= innerWidth - 20 + 0.5), await js(() => JSON.stringify({ clear: document.querySelector('.visits-page:not([hidden]) .visits-clear').getBoundingClientRect(), header: document.querySelector('.visits-page:not([hidden]) .visits-header').getBoundingClientRect(), page: document.querySelector('.visits-page:not([hidden])').getBoundingClientRect(), innerWidth })));
      await writeWindowCapture(join(tmpdir(), `pibrowser-history-${theme}.png`), window);
    }
    console.log('PASS: history and extensions are internal-page tabs — ⌘Y, menu and chrome:// alias open or reuse them, Find maps to the page search, rows navigate in place or in the background, records can be removed, and the settings search links to the extensions page');
  } finally {
    diagState = priorDiagnostics;
    await js(() => { if (window.__originalConfirm) { window.confirm = window.__originalConfirm; delete window.__originalConfirm; } }).catch(() => undefined);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await js((theme) => window.piBrowser.settings.setTheme(theme), oldTheme);
    for (const row of await tabs()) {
      if (row.id === page.id || opened.includes(row.id) || row.internalPage === 'history' || row.internalPage === 'extensions' || row.internalPage === 'settings' || (origin && row.url.startsWith(origin))) {
        await js((id) => window.piBrowser.tabs.close(id), row.id);
      }
    }
    await js((id) => window.piBrowser.tabs.activate(id), original.id);
    await until('history test restores the original tab', async () => (await tabs()).find((tab) => tab.active)?.id === original.id && !await historyVisible());
  }
}

async function verifySettingsTab(window, js) {
  const tabs = () => js(() => window.piBrowser.tabs.list());
  const settingsVisible = () => js(() => Boolean(document.querySelector('.settings:not([hidden])')));
  const original = (await tabs()).find((tab) => tab.active);
  const page = await js(() => window.piBrowser.tabs.create("data:text/html,<title>Settings tab test</title><input id=retained>"));
  const nativePage = window.contentView.children.find((view) => view.webContents?.id === page.webContentsId);
  await until("web tab is visible", () => nativePage.getVisible() && !nativePage.webContents.isLoading());
  await nativePage.webContents.executeJavaScript("document.querySelector('#retained').value = 'preserved'");
  const initialCount = (await tabs()).length;
  await chooseBrowserMenu(window, js, "settings", true);
  await until("settings opens a foreground tab", async () => !nativePage.getVisible() && await settingsVisible());
  const settings = (await tabs()).find((tab) => tab.active);
  assert.equal(settings.url, "pibrowser://settings");
  assert.equal(settings.title, "设置");
  assert.equal((await tabs()).length, initialCount + 1, "rapid opens share one settings tab");
  const internalView = window.contentView.children.find((view) => view.webContents?.id === settings.webContentsId);
  assert.equal(await internalView.webContents.executeJavaScript("typeof window.piBrowser"), "undefined", "the internal document has no privileged bridge");
  assert(await js((id) => document.querySelector(`[role="tab"][data-tab-id="${id}"]`)?.getAttribute("aria-selected") === "true" &&
    document.querySelector(".omnibox input").value === "pibrowser://settings" &&
    document.querySelector(".settings").getBoundingClientRect().right === innerWidth &&
    document.querySelector("#agent-sidebar").hidden, settings.id), "settings has a selected tab, its own address and the full content area");
  await js(() => {
    document.querySelector(".settings-nav button:last-child").click();
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  assert(await settingsVisible(), "Escape does not close a regular tab");
  await js((id) => document.querySelector(`[role="tab"][data-tab-id="${id}"]`).click(), page.id);
  await until("switching tabs restores the native web view", async () => nativePage.getVisible() && !await settingsVisible());
  assert.equal(await nativePage.webContents.executeJavaScript("document.querySelector('#retained').value"), "preserved");
  if (process.platform === "darwin") Menu.getApplicationMenu().items[0].submenu.items.find((item) => item.label === "设置…").click();
  else await js(() => window.piBrowser.settings.open());
  await until("settings command reselects the existing tab without resetting its section", () => js(() =>
    document.querySelector(".settings:not([hidden]) .settings-nav [aria-current=page]")?.textContent === "快捷键与手势"));
  assert.equal((await tabs()).find((tab) => tab.active).id, settings.id);
  assert.equal((await tabs()).length, initialCount + 1);
  await closeSettingsTab(js);
  await until("tab close returns to the browsing tab", async () => nativePage.getVisible() && (await tabs()).length === initialCount);
  const reopened = await js(() => window.piBrowser.tabs.reopenClosedTab());
  assert.equal(reopened.url, "pibrowser://settings");
  await until("closed settings can be reopened as a tab", settingsVisible);
  await js(() => window.piBrowser.tabs.navigate("data:text/html,<title>After Settings</title>"));
  await until("navigation in settings uses normal tab history", async () => !await settingsVisible() && (await tabs()).find((tab) => tab.id === reopened.id)?.canGoBack);
  await js(() => window.piBrowser.tabs.back());
  await until("back restores the settings surface", settingsVisible);
  Menu.getApplicationMenu().items.find((item) => item.label === "文件").submenu.items.find((item) => item.label === "关闭标签页").click();
  await until("the Close Tab command (Cmd-W) also closes settings", async () => (await tabs()).length === initialCount);
  await js(async (pageId, originalId) => {
    await window.piBrowser.tabs.activate(originalId);
    await window.piBrowser.tabs.close(pageId);
  }, page.id, original.id);
  console.log("PASS: native settings tab open, reuse, switch, close, reopen, history and isolated internal document");
}

async function verifySettingsExperience(window, js, settingsFile) {
  const click = (selector) => js((selector) => document.querySelector(selector)?.click(), selector);
  const key = (key) => js((key) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })), key);
  const setInput = (selector, value) => js((selector, value) => {
    const input = document.querySelector(selector);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  }, selector, value);
  const openSection = (label) => js((label) => {
    [...document.querySelectorAll(".settings-nav button")].find((button) => button.textContent === label)?.click();
  }, label);

  window.setContentSize(1280, 800);
  await chooseBrowserMenu(window, js, "settings");
  await until("redesigned settings ready", () => js(() => Boolean(document.querySelector('.settings:not([hidden]) #settings-provider'))));
  // Five sections (ai/appearance/privacy/import/shortcuts); the plugin section is hidden for now.
  assert.equal(await js(() => document.querySelectorAll(".settings-nav button").length), 5);
  assert.equal(await js(() => Boolean(document.querySelector(".settings-head"))), false, "the settings page has no top banner");
  assert.equal(await js(() => [...document.querySelectorAll(".settings-nav button")].some((button) => button.textContent === "插件")), false,
    "the plugin section stays hidden");

  if (!window.isFocused()) {
    app.focus({ steal: true });
    window.focus();
    await until("the settings test window is key", () => window.isFocused());
  }
  window.webContents.focus();
  await setInput('input[aria-label="搜索设置"]', "完整 URL");
  await until("settings search finds a cross-section result", () => js(() => document.querySelector(".settings-search-results")?.textContent.includes("显示完整 URL")));
  await key("Enter");
  await until("search navigates and focuses the setting", () => js(() => document.activeElement?.id === "settings-full-urls" && document.querySelector("#settings-full-urls").getAttribute("role") === "switch"));
  await click("#settings-full-urls");
  await until("switch preference saves immediately", async () => JSON.parse(await readFile(settingsFile, "utf8")).alwaysShowFullUrls === true &&
    await js(() => !document.querySelector(".settings-save-error")));
  await click("#settings-full-urls");
  await until("switch preference restores immediately", async () => JSON.parse(await readFile(settingsFile, "utf8")).alwaysShowFullUrls === false &&
    await js(() => !document.querySelector(".settings-save-error")));

  await openSection("AI 与 Agent");
  await until("model settings ready with the default provider", () => js(() => Boolean(document.querySelector('#settings-provider[data-value="deepseek"]'))));

  // Searchable provider select: Escape closes and returns focus; keyboard search + Enter selects.
  await click("#settings-provider");
  await until("provider catalog loads into the menu", () => js(() => Boolean(document.querySelector('#settings-provider-menu [data-value="anthropic"]'))));
  await until("provider search uses the same caret-only capsule as project search", () => js(() => {
    const field = document.querySelector("#settings-provider-menu .settings-select-search");
    const input = field?.querySelector("input");
    if (!input || input !== document.activeElement) return false;
    const style = getComputedStyle(field);
    return getComputedStyle(input).outlineStyle === "none" &&
      style.outlineStyle === "none" && style.borderTopWidth === "0px" &&
      style.borderRadius === "999px" && style.height === "28px";
  }));
  // Regression: hover caused by programmatic scrolling must not select a new active row, which
  // previously scrolled the list again and produced a stationary-pointer auto-scroll loop.
  const hoverStateBefore = await js(() => ({
    active: document.querySelector("#settings-provider-menu [role='option'].active")?.getAttribute("data-value"),
    scrollTop: document.querySelector("#settings-provider-list")?.scrollTop,
  }));
  await js(() => document.querySelector('#settings-provider-menu [data-value="anthropic"]')?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
  await js(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await js(() => ({
    active: document.querySelector("#settings-provider-menu [role='option'].active")?.getAttribute("data-value"),
    scrollTop: document.querySelector("#settings-provider-list")?.scrollTop,
  })), hoverStateBefore, "hover is visual only and never drives list scrolling");
  await key("Escape");
  await until("Escape closes the provider menu and returns focus", () => js(() => !document.querySelector("#settings-provider-menu") && document.activeElement?.id === "settings-provider"));
  await click("#settings-provider");
  await setInput('input[aria-label="搜索供应商"]', "anthropic");
  await until("provider search narrows the list", () => js(() => document.querySelectorAll('#settings-provider-menu [role="option"]').length === 1));
  await key("Enter");
  await until("provider switch saves a default model for the provider", async () => {
    const saved = JSON.parse(await readFile(settingsFile, "utf8")).selectedModel;
    return saved.providerId === "anthropic" && typeof saved.modelId === "string" && saved.modelId.length > 0 &&
      await js((modelId) => document.querySelector("#settings-model")?.dataset.value === modelId, saved.modelId);
  });
  const firstAnthropicModel = JSON.parse(await readFile(settingsFile, "utf8")).selectedModel.modelId;

  // Searchable model select: move down and pick another model with the keyboard only.
  await click("#settings-model");
  await until("model menu lists catalog models with metadata", () => js(() => {
    const options = [...document.querySelectorAll("#settings-model-menu [role='option']")];
    return options.length > 1 && options.every((option) => option.querySelector("small") && option.querySelector(".settings-select-option-meta"));
  }));
  await key("ArrowDown");
  await key("Enter");
  await until("model change saves immediately", async () => {
    const saved = JSON.parse(await readFile(settingsFile, "utf8")).selectedModel;
    return saved.providerId === "anthropic" && saved.modelId !== firstAnthropicModel &&
      await js(() => !document.querySelector(".settings-save-error"));
  });

  // Switching providers restores the remembered model (modelByProvider), both directions.
  await click("#settings-provider");
  await js(() => document.querySelector('#settings-provider-menu [data-value="deepseek"]').click());
  await until("switching back restores the remembered deepseek model", async () => {
    const saved = JSON.parse(await readFile(settingsFile, "utf8"));
    return saved.selectedModel.providerId === "deepseek" && saved.selectedModel.modelId === "deepseek-flash" && saved.modelByProvider.anthropic !== firstAnthropicModel;
  });

  // Custom provider lifecycle: manual add (no network), per-provider key, blocked default delete, removal.
  await click("#settings-provider");
  await until("provider menu offers the add action", () => js(() => Boolean(document.querySelector("#settings-provider-footer-option-0"))));
  await js(() => document.querySelector("#settings-provider-footer-option-0").click());
  await until("custom provider dialog opens", () => js(() => Boolean(document.querySelector(".settings-modal"))));
  await key("Escape");
  await until("Escape closes the dialog and returns focus", () => js(() => !document.querySelector(".settings-modal") && document.activeElement?.id === "settings-provider"));
  await js(() => document.querySelector("#settings-custom-providers .settings-subsection-heading button")?.click());
  await until("custom provider dialog opens from the section", () => js(() => Boolean(document.querySelector(".settings-modal"))));
  // The dialog is bounded by the visible settings area, not the full (scrollable) settings content.
  await until("dialog fits the window and its body scrolls inside", () => js(() => {
    const modal = document.querySelector(".settings-modal")?.getBoundingClientRect();
    const body = document.querySelector(".settings-modal-body");
    return Boolean(modal && body) && modal.bottom <= window.innerHeight && modal.top >= 0 &&
      document.querySelector(".settings-modal-backdrop").offsetParent?.classList.contains("settings") &&
      getComputedStyle(body).overflowY === "auto";
  }));
  await setInput("#custom-provider-name", "验证用本地端点");
  await setInput("#custom-provider-base-url", "http://127.0.0.1:9/v1");
  assert.deepEqual(await js(() => ["#custom-provider-name", "#custom-provider-base-url"].map((selector) => {
    const input = document.querySelector(selector);
    if (!input) return null;
    input.blur();
    const resting = getComputedStyle(input).borderColor;
    input.focus();
    return [getComputedStyle(input).outlineStyle, getComputedStyle(input).borderColor === resting];
  })), [["none", true], ["none", true]], "the custom provider dialog fields show no focus ring");
  await js(() => [...document.querySelectorAll(".settings-modal button")].find((button) => button.textContent === "手动添加模型")?.click());
  await until("manual model row appears", () => js(() => Boolean(document.querySelector(".custom-model-id"))));
  await setInput(".custom-model-id", "verify-model");
  await click(".custom-model-advanced summary");
  assert.deepEqual(await js(() => {
    const context = document.querySelector("#custom-model-0-context");
    return {
      input: document.querySelector("#custom-model-0-input")?.dataset.value,
      context: context?.value || context?.placeholder,
    };
  }), { input: "text-image", context: "600000" });
  // The last select is near the dialog footer. A DOM click alone would also work on a clipped option.
  await js(() => {
    const body = document.querySelector(".settings-modal-body");
    body.scrollTop = body.scrollHeight;
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await click("#custom-model-0-input");
  await until("the image modality is visible and clickable inside the dialog", () => js(() => {
    const option = document.querySelector('#custom-model-0-input-menu [data-value="text-image"]');
    if (!option) return false;
    const bounds = document.querySelector(".settings-modal-body").getBoundingClientRect();
    const rect = option.getBoundingClientRect();
    return rect.top >= bounds.top && rect.bottom <= bounds.bottom &&
      option.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }));
  await click('#custom-model-0-input-menu [data-value="text-image"]');
  await until("choosing the modality returns focus to the trigger", () => js(() =>
    document.activeElement?.id === "custom-model-0-input" && document.activeElement.dataset.value === "text-image"));
  await js(() => [...document.querySelectorAll(".settings-modal button")].find((button) => button.textContent === "保存供应商")?.click());
  await until("custom provider is saved and selected with its model", async () => {
    const saved = JSON.parse(await readFile(settingsFile, "utf8"));
    return saved.customProviders?.length === 1 &&
      saved.customProviders[0].baseUrl === "http://127.0.0.1:9/v1" &&
      saved.customProviders[0].models.some((model) => model.id === "verify-model" && model.input.includes("image")) &&
      saved.selectedModel.providerId === saved.customProviders[0].id &&
      saved.selectedModel.modelId === "verify-model" &&
      await js(() => Boolean(document.querySelector("#settings-custom-providers .settings-custom-provider-row")));
  });
  await click("#settings-model");
  await until("custom model menu shows the default context and image support", () => js(() => {
    const option = document.querySelector('#settings-model-menu [data-value="verify-model"]');
    return option?.textContent.includes("图像输入") && option.querySelector(".settings-select-option-meta")?.textContent === "600K 上下文";
  }));
  await key("Escape");

  // Per-provider key: save never claims verification, a stored key never echoes back, then clear.
  await setInput("#settings-api-key", "pibrowser-verify-key");
  await js(() => [...document.querySelectorAll(".settings-key-editor button")].find((button) => button.textContent.includes("保存 Key"))?.click());
  await until("key save reports storage without claiming verification", () => js(() => {
    const notice = document.querySelector('[data-setting-row="settings-api-key"] .settings-notice')?.textContent ?? "";
    return notice.length > 0 && !notice.includes("验证成功") && (notice.includes("已加密保存") || notice.includes("安全存储不可用"));
  }));
  if (await js(() => (document.querySelector('[data-setting-row="settings-api-key"] .settings-notice')?.textContent ?? "").includes("已加密保存"))) {
    assert(await js(() => document.querySelector("#settings-api-key").value === ""), "a saved key never echoes back");
    await js(() => [...document.querySelectorAll(".settings-key-editor button")].find((button) => button.textContent.includes("清除 Key"))?.click());
    await until("clearing the key reports it", () => js(() => (document.querySelector('[data-setting-row="settings-api-key"] .settings-notice')?.textContent ?? "").includes("已清除")));
  }

  // Deleting the provider that is the current default is blocked with an actionable message.
  await js(() => [...document.querySelectorAll("#settings-custom-providers .settings-custom-provider-actions button")].find((button) => button.textContent === "删除")?.click());
  await until("deleting the default provider is blocked", () => js(() => (document.querySelector("#settings-custom-providers .settings-notice")?.textContent ?? "").includes("先切换到其他供应商")));
  await click("#settings-provider");
  await js(() => document.querySelector('#settings-provider-menu [data-value="deepseek"]').click());
  await until("default switched back to deepseek", async () => (JSON.parse(await readFile(settingsFile, "utf8")).selectedModel.providerId) === "deepseek");
  await js(() => [...document.querySelectorAll("#settings-custom-providers .settings-custom-provider-actions button")].find((button) => button.textContent === "删除")?.click());
  await until("delete confirmation focuses the safe choice", () => js(() => Boolean(document.querySelector("#settings-custom-providers .settings-confirm")) && document.activeElement?.textContent === "取消"));
  await key("Escape");
  await until("Escape dismisses only the inline confirmation", () => js(() => !document.querySelector("#settings-custom-providers .settings-confirm") && Boolean(document.querySelector(".settings")) && document.activeElement?.textContent === "删除"));
  await js(() => [...document.querySelectorAll("#settings-custom-providers .settings-custom-provider-actions button")].find((button) => button.textContent === "删除")?.click());
  await until("confirmation reopens", () => js(() => Boolean(document.querySelector("#settings-custom-providers .settings-confirm"))));
  await js(() => [...document.querySelectorAll("#settings-custom-providers .settings-confirm button")].find((button) => button.textContent === "确认删除")?.click());
  await until("custom provider removed and the default is intact", async () => {
    const saved = JSON.parse(await readFile(settingsFile, "utf8"));
    // The remembered modelByProvider entry survives because the main process merges (never prunes)
    // that map on save; the renderer re-validates remembered models on provider switch.
    return (saved.customProviders ?? []).length === 0 && saved.selectedModel.providerId === "deepseek";
  });

  // A bad field reports validation as soon as it is committed, without closing the tab.
  const originalWorkspaceDir = JSON.parse(await readFile(settingsFile, "utf8")).workspaceDir;
  await setInput("#settings-workspace", "");
  await key("Enter");
  await until("invalid settings stay open with a recoverable error", () => js(() => Boolean(document.querySelector(".settings")) && document.querySelector(".settings-save-error")?.textContent.includes("交付目录不能为空")));
  await setInput("#settings-workspace", originalWorkspaceDir);
  await key("Enter");
  await until("validation error clears after correction", async () => JSON.parse(await readFile(settingsFile, "utf8")).workspaceDir === originalWorkspaceDir &&
    await js(() => !document.querySelector(".settings-save-error")));
  // A field whose value has a side effect on disk waits for a commit: a pause must not create a
  // folder for a half-typed path (2026-12-28).
  const typedDir = dirname(settingsFile);
  await setInput("#settings-workspace", typedDir);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert.equal(JSON.parse(await readFile(settingsFile, "utf8")).workspaceDir, originalWorkspaceDir, "a pause does not save a half-typed folder");
  await key("Enter");
  await until("the commit saves the typed folder", async () => JSON.parse(await readFile(settingsFile, "utf8")).workspaceDir === typedDir);
  await setInput("#settings-workspace", originalWorkspaceDir);
  await key("Enter");
  await until("the restored draft saves on its commit too", async () => JSON.parse(await readFile(settingsFile, "utf8")).workspaceDir === originalWorkspaceDir);
  // 文本输入框聚焦时不画边框（2026-12-28 用户要求）：保持平时的边框，只有光标。
  assert.deepEqual(await js(() => ["#settings-workspace", "#settings-mobile-endpoint", "#settings-api-key"].map((selector) => {
    const input = document.querySelector(selector);
    if (!input) return null;
    input.blur();
    const resting = getComputedStyle(input).borderColor;
    input.focus();
    return [getComputedStyle(input).outlineStyle, getComputedStyle(input).borderColor === resting];
  })), [["none", true], ["none", true], ["none", true]], "the settings text fields show no focus ring");

  await openSection("隐私与安全");
  const blockedValue = "bank.example.com\n\ninternal.example.com\n";
  await js((value) => {
    const input = document.querySelector("#settings-blocked-sites");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  }, blockedValue);
  await until("domain editing preserves blank lines", () => js((value) => document.querySelector("#settings-blocked-sites")?.value === value, blockedValue));
  await js(() => {
    const input = document.querySelector("#settings-blocked-sites");
    input.blur();
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
  await until("domain blur saves normalized values", async () => {
    const sites = JSON.parse(await readFile(settingsFile, "utf8")).blockedSites;
    return sites.length === 2 && sites[0] === "bank.example.com" && sites[1] === "internal.example.com";
  });
  await js(() => {
    const input = document.querySelector("#settings-blocked-sites");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.blur();
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
  await until("domain list restored", async () => JSON.parse(await readFile(settingsFile, "utf8")).blockedSites.length === 0);
  assert.deepEqual(await js(() => {
    const input = document.querySelector("#settings-blocked-sites");
    input.blur();
    const resting = getComputedStyle(input).borderColor;
    input.focus();
    return [getComputedStyle(input).outlineStyle, getComputedStyle(input).borderColor === resting];
  }), ["none", true], "the domain list shows no focus ring");
  await click("#settings-clear-data");
  await until("destructive action focuses the safe choice", () => js(() => document.querySelector(".settings-confirm") && document.activeElement?.textContent === "取消"));
  await key("Escape");
  await until("Escape dismisses only the inline confirmation", () => js(() => !document.querySelector(".settings-confirm") && document.activeElement?.id === "settings-clear-data" && Boolean(document.querySelector(".settings"))));
  await click("#settings-clear-data");
  await until("confirmation reopens", () => js(() => Boolean(document.querySelector(".settings-confirm"))));
  await js(() => [...document.querySelectorAll(".settings-confirm button")].find((button) => button.textContent === "确认清除")?.click());
  await until("clear data reports a durable result", () => js(() => !document.querySelector(".settings-confirm") && document.querySelector(".settings-notice.success")?.textContent.includes("浏览数据已清除")));

  await openSection("AI 与 Agent");
  for (const theme of ["light", "dark"]) {
    nativeTheme.themeSource = theme;
    await until(`settings ${theme} colors and content paint`, () => js((theme) => {
      const settings = document.querySelector(".settings");
      const content = document.querySelector(".settings-content");
      return matchMedia(`(prefers-color-scheme: ${theme})`).matches &&
        getComputedStyle(settings).backgroundColor === (theme === "dark" ? "rgb(31, 31, 35)" : "rgb(244, 244, 245)") &&
        getComputedStyle(content).opacity === "1";
    }, theme));
    await writeWindowCapture(join(tmpdir(), `pibrowser-settings-${theme}.png`), window);
    assert(await js(() => {
      const body = document.querySelector(".settings-body");
      const group = document.querySelector(".settings-group");
      return body.scrollWidth <= body.clientWidth && group.getBoundingClientRect().right <= document.querySelector(".settings").getBoundingClientRect().right;
    }), `${theme} settings has no horizontal overflow`);
  }
  window.setContentSize(500, 700);
  await until("narrow settings uses compact navigation", () => js(() => {
    const sidebar = document.querySelector(".settings-sidebar").getBoundingClientRect();
    const body = document.querySelector(".settings-body").getBoundingClientRect();
    return body.top >= sidebar.bottom && document.querySelector(".settings-body").scrollWidth <= document.querySelector(".settings-body").clientWidth;
  }));
  await writeWindowCapture(join(tmpdir(), "pibrowser-settings-narrow-dark.png"), window);
  window.setContentSize(1180, 690);
  await closeSettingsTab(js);
  await until("settings close after all edits are saved", () => js(() => !document.querySelector(".settings")));
  console.log("PASS: settings search, keyboard navigation, immediate switch saves, searchable provider/model selects with remembered models, per-provider key save/clear, custom provider add/block/delete, recoverable validation, text commit, destructive confirmation, light/dark and narrow layouts");
}

// The composer's model quick switcher (ExecPlan 模型供应商目录 阶段 E): it lists only runnable
// models and opens upward with keyboard support, saves the selection, keeps the
// previous selection on a failed save, opens the settings page from its pinned footer, and shows
// the model each task actually announced instead of the current default. The prompt handler is
// stubbed, so no real model or key is involved.
async function verifyModelSwitcher(window, js, settingsFile) {
  const { ipcMain } = require("electron");
  const click = (selector) => js((selector) => document.querySelector(selector)?.click(), selector);
  const key = (key) => js((key) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })), key);
  const setInput = (selector, value) => js((selector, value) => {
    const input = document.querySelector(selector);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  }, selector, value);
  const readSettings = async () => JSON.parse(await readFile(settingsFile, "utf8"));
  const switcher = () => js(() => {
    const trigger = document.querySelector("#agent-model-switcher");
    const icon = trigger?.querySelector(".model-switcher-icon");
    return {
      label: trigger?.getAttribute("aria-label"),
      icon: icon?.naturalWidth ? new URL(icon.src).hash : "",
      iconOnly: trigger?.textContent === "" && !trigger.querySelector(".settings-select-caret"),
    };
  });
  const tooltipView = () => window.contentView.children.find((child) => child.webContents?.getURL().includes("view=shell-tooltip"));
  const tooltipText = () => tooltipView()?.webContents.executeJavaScript('document.querySelector(".tooltip")?.textContent ?? ""');
  const switcherCenter = () => js(() => {
    const rect = document.querySelector("#agent-model-switcher").getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  });
  const hoverDebugger = window.webContents.debugger;
  const moveTo = (target) => hoverDebugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: target.x, y: target.y });
  const refocus = () => { if (!window.isFocused()) { app.focus({ steal: true }); window.focus(); window.webContents.focus(); } };
  // Hovers `point` until the tooltip shows `text`. The tooltip only shows for the key window, and a
  // blur while the pointer rests on the trigger cancels its pending dwell without releasing the
  // anchor: a pointer that never leaves could then never bring it back. So leave and enter again
  // whenever the shell lost the keyboard, and after three seconds without the tooltip for a dwell
  // that something else cancelled.
  const hoverUntilTooltip = (label, point, text) => {
    let enteredAt = 0;
    let blurred = false;
    const onBlur = () => { blurred = true; };
    window.on("blur", onBlur);
    window.webContents.on("blur", onBlur);
    return until(label, async () => {
      refocus();
      if (blurred || Date.now() - enteredAt > 3000) {
        blurred = false;
        await moveTo({ x: 2, y: 2 });
        enteredAt = Date.now();
      }
      await moveTo(point);
      return await tooltipText() === text;
    }).finally(() => { window.off("blur", onBlur); window.webContents.off("blur", onBlur); });
  };
  // The model control must stay readable: focusable, and naming the model in its accessible name.
  const footer = () => js(() => {
    const trigger = document.querySelector(".message-footer .model-trigger");
    return trigger && !trigger.disabled ? trigger.getAttribute("aria-label") ?? "" : "";
  });

  // Two custom endpoints make the menu deterministic without depending on the OS keychain: custom
  // providers are always listed, key or not, so switching between them needs no stored key.
  await js(() => window.piBrowser.settings.save({ customProviders: [
    { id: "custom-a", name: "验证网关甲", baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", models: [{ id: "model-a", name: "Alpha Model" }] },
    { id: "custom-b", name: "验证网关乙", baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", models: [{ id: "anthropic/claude-sonnet-4", name: "Claude Sonnet 4 through the test gateway" }] },
  ] }));
  window.setContentSize(1280, 800);
  await js(() => window.piBrowser.tabs.create());
  await until("new-tab composer shows the model switcher", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab.empty #agent-model-switcher"))));
  await until("the trigger shows only the DeepSeek icon and names the model for assistive technology", async () => {
    const trigger = await switcher();
    return trigger.iconOnly && trigger.icon === "#deepseek" && trigger.label === "DeepSeek Flash";
  });

  // The menu lists only runnable models: the keyless default stays with an explicit badge, the
  // custom endpoint appears, the note explains the timing, and the manage action stays pinned.
  // Park the physical pointer away from the menu: if the OS cursor rests over the selected row,
  // :hover gives it a neutral fill and hides the check-only mark the assertions below check for.
  window.webContents.sendInputEvent({ type: "mouseMove", x: 2, y: 2 });
  await click("#agent-model-switcher");
  await until("switcher menu lists the runnable models with the pinned actions", () => js(() => {
    const menu = document.querySelector("#agent-model-switcher-menu");
    if (!menu) return false;
    const options = [...menu.querySelectorAll("[role='option']")];
    const selected = options.find((option) => option.dataset.value === "deepseek\ndeepseek-flash");
    const alpha = options.find((option) => option.dataset.value === "custom-a\nmodel-a");
    const beta = options.find((option) => option.dataset.value === "custom-b\nanthropic/claude-sonnet-4");
    return Boolean(selected && alpha) && beta?.querySelector("strong")?.textContent === "Claude Sonnet 4 through the test gateway" &&
      selected.querySelector(".settings-chip")?.textContent === "未设置 Key" &&
      selected.getAttribute("aria-selected") === "true" &&
      menu.textContent.includes("用于之后发送的消息") &&
      [...menu.querySelectorAll("button")].some((button) => button.textContent === "管理供应商与 Key…");
  }));
  await until("the menu has no search field and focus stays on the trigger", () => js(() => !document.querySelector("#agent-model-switcher-menu input") && document.activeElement?.id === "agent-model-switcher"));
  // No accent highlight: the open trigger and the moved keyboard position keep a neutral look; once
  // the keyboard position moves off it, the current model is marked only by the check mark.
  await key("ArrowDown");
  await until("the switcher highlights neither the trigger nor the current model with the accent color", () => js(() => {
    const root = document.querySelector(".model-switcher");
    const selected = root.querySelector('.settings-select-option[aria-selected="true"]');
    const probe = document.createElement("span");
    probe.style.color = "var(--accent-ink)";
    document.body.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    return getComputedStyle(root.querySelector(".settings-select-trigger")).borderColor !== accent &&
      !selected.classList.contains("active") && getComputedStyle(selected).backgroundColor === "rgba(0, 0, 0, 0)" &&
      getComputedStyle(selected.querySelector("strong")).color !== accent &&
      getComputedStyle(selected.querySelector(".settings-select-check")).color === getComputedStyle(selected.querySelector("strong")).color;
  }));
  assert(await js(() => {
    const menu = document.querySelector("#agent-model-switcher-menu").getBoundingClientRect();
    const trigger = document.querySelector("#agent-model-switcher").getBoundingClientRect();
    return menu.bottom <= trigger.top;
  }), "the menu opens above the trigger");
  await key("Escape");
  await until("Escape closes the switcher and returns focus", () => js(() => !document.querySelector("#agent-model-switcher-menu") && document.activeElement?.id === "agent-model-switcher"));

  // Keyboard-only switch: the trigger keeps focus, the arrows move the active row (named through
  // aria-activedescendant), Enter picks, and the save reaches settings.json with the remembered
  // model for the provider. The selected default sits last, so one ArrowUp lands on the second
  // custom endpoint.
  await click("#agent-model-switcher");
  await key("ArrowUp");
  await until("the active row is the second custom endpoint, named by the trigger", () => js(() => {
    const trigger = document.querySelector("#agent-model-switcher");
    const active = document.querySelector('#agent-model-switcher-menu [role="option"].active');
    const named = trigger?.getAttribute("aria-activedescendant") ? document.getElementById(trigger.getAttribute("aria-activedescendant")) : null;
    return active?.dataset.value === "custom-b\nanthropic/claude-sonnet-4" && Boolean(trigger?.getAttribute("aria-activedescendant")) && named === active;
  }));
  await key("Enter");
  await until("keyboard selection saves the new default", async () => {
    const saved = await readSettings();
    const trigger = await switcher();
    return saved.selectedModel.providerId === "custom-b" && saved.selectedModel.modelId === "anthropic/claude-sonnet-4" &&
      saved.modelByProvider["custom-b"] === "anthropic/claude-sonnet-4" &&
      trigger.iconOnly && trigger.icon === "#claude" && trigger.label === "Claude Sonnet 4 through the test gateway";
  });

  // Check the native tooltip with a real pointer, using a long name to exercise the full label.
  const attachedForHover = !hoverDebugger.isAttached();
  try {
    if (attachedForHover) hoverDebugger.attach("1.3");
    await js(() => document.activeElement?.blur());
    await moveTo({ x: 2, y: 2 });
    await until("the native tooltip renderer is ready", () => tooltipView()?.webContents.executeJavaScript('document.body.classList.contains("shell-tooltip-view")'));
    const point = await switcherCenter();
    await hoverUntilTooltip("hovering the Claude icon shows the full model name", point, "Claude Sonnet 4 through the test gateway");
    await moveTo({ x: 2, y: 2 });
    await until("moving away hides the model name tooltip", () => !tooltipView().getVisible());
  } finally {
    if (attachedForHover && hoverDebugger.isAttached()) hoverDebugger.detach();
  }

  // A failed save keeps the previous selection on screen and in the file, with a retryable error.
  // settings.json is written through tmp+rename, so a read-only file no longer blocks the save
  // (rename only needs the directory's write permission), and a read-only directory is not
  // enforced on Windows. Block the atomic write's temp path with a directory instead:
  // writeFileSync fails before the rename on every platform, and retrying succeeds once it is gone.
  const tempSettings = `${settingsFile}.${process.pid}.tmp`;
  await mkdir(tempSettings);
  try {
    await click("#agent-model-switcher");
    await js(() => [...document.querySelectorAll("#agent-model-switcher-menu [role='option']")].find((option) => option.dataset.value === "custom-a\nmodel-a").click());
    await until("a failed save reports a retryable error and keeps the selection", async () => {
      const saved = await readSettings();
      return await js(() => (document.querySelector(".agent-action-error")?.textContent ?? "").includes("模型切换保存失败")) &&
        (await switcher()).icon === "#claude" && saved.selectedModel.providerId === "custom-b";
    });
  } finally {
    await rm(tempSettings, { recursive: true, force: true });
  }
  await click("#agent-model-switcher");
  await js(() => [...document.querySelectorAll("#agent-model-switcher-menu [role='option']")].find((option) => option.dataset.value === "custom-a\nmodel-a").click());
  await until("retrying the same selection saves it", async () => {
    const saved = await readSettings();
    const trigger = await switcher();
    return saved.selectedModel.providerId === "custom-a" && saved.selectedModel.modelId === "model-a" &&
      trigger.iconOnly && trigger.icon === "#model" && trigger.label === "Alpha Model";
  });
  await until("the successful retry clears the error report", () => js(() => !document.querySelector(".agent-action-error")));

  // The pinned footer is a keyboard row of its own after the last option: while it is the active
  // row the trigger names it through aria-activedescendant, like any option.
  await click("#agent-model-switcher");
  for (let step = 0; step < 5 && !(await js(() => Boolean(document.querySelector("#agent-model-switcher-menu .settings-select-footer button.active")))); step++) {
    await key("ArrowDown");
  }
  await until("the footer row is named as the active option while the keyboard rests on it", () => js(() => {
    const trigger = document.querySelector("#agent-model-switcher");
    const active = document.querySelector("#agent-model-switcher-menu .settings-select-footer button.active");
    const named = trigger?.getAttribute("aria-activedescendant") ? document.getElementById(trigger.getAttribute("aria-activedescendant")) : null;
    return Boolean(active) && named === active && active.id === "agent-model-switcher-footer-option-0";
  }));
  await key("Escape");
  await until("Escape closes the switcher after the footer row", () => js(() => !document.querySelector("#agent-model-switcher-menu")));

  // The pinned footer opens the settings tab; closing it restores the previous tab.
  await click("#agent-model-switcher");
  await js(() => [...document.querySelectorAll("#agent-model-switcher-menu button")].find((button) => button.textContent === "管理供应商与 Key…").click());
  await until("the manage action opens the settings page", () => js(() => Boolean(document.querySelector('.settings:not([hidden]) #settings-provider'))));
  await closeSettingsTab(js);
  await until("closing settings restores the previous tab's switcher", () => js(() => !document.querySelector(".settings") && Boolean(document.querySelector(".agent-panel.new-tab #agent-model-switcher"))));

  // The message footer shows the model the task actually announced (the `model` event), not the
  // current default; each tab's conversation keeps its own model (ADR 0020).
  ipcMain.removeHandler("agent:prompt");
  let promptSeq = 0;
  const respondWithModel = () => {
    const taskId = `model-${++promptSeq}`;
    // Emitted with the task established and before the panel learns the task id, like the shell.
    window.webContents.send("agent:event", taskId, { kind: "model", providerId: "anthropic", providerName: "Anthropic", modelId: `claude-${taskId}`, modelName: `任务模型 ${taskId}` });
    window.webContents.send("agent:event", taskId, { kind: "message", text: `${taskId} 的回答` });
    window.webContents.send("agent:event", taskId, { kind: "done", id: promptSeq, text: `${taskId} 的回答`, sessionFile: "" });
    return Promise.resolve(taskId);
  };
  ipcMain.handle("agent:prompt", respondWithModel);
  const listTabs = () => js(async () => await window.piBrowser.tabs.list());
  const submit = async (text, { modelMenuOpen = false } = {}) => {
    await js(composerSet, COMPOSER, text);
    await until("send button enables", () => js(() => !document.querySelector("button.send[aria-label='发送']").disabled));
    if (modelMenuOpen) {
      await click("#agent-model-switcher");
      await until("model menu is open before submitting", () => js(() => Boolean(document.querySelector("#agent-model-switcher-menu"))));
    }
    await js(() => document.querySelector("button.send[aria-label='发送']").click());
  };
  const firstTab = (await listTabs()).find((tab) => tab.active).id;
  await submit("第一个会话的模型");
  await until("the footer shows the model the task announced, not the default", async () =>
    (await footer()).includes("任务模型 model-1") && (await switcher()).label === "Alpha Model");
  assert(await js(() => document.querySelectorAll(".agent-log .entry").length === 3), "the model event renders no entry of its own");
  // The tooltip names only the action; the model stays in the accessible name checked above.
  assert.doesNotMatch(await js(() => document.querySelector(".message-footer .model-trigger")?.getAttribute("title") ?? ""), /AI 生成/, "the model control's tooltip never carries the model attribution");

  // The real chain flushes deltas before the message, so a streamed reply must still carry its time.
  ipcMain.removeHandler("agent:prompt");
  ipcMain.handle("agent:prompt", () => {
    const taskId = "model-stream";
    window.webContents.send("agent:event", taskId, { kind: "model", providerId: "anthropic", providerName: "Anthropic", modelId: "claude-stream", modelName: "任务模型 stream" });
    window.webContents.send("agent:event", taskId, { kind: "text_delta", delta: "流式" });
    window.webContents.send("agent:event", taskId, { kind: "message", text: "流式回复" });
    window.webContents.send("agent:event", taskId, { kind: "done", id: 90, text: "流式回复", sessionFile: "" });
    return Promise.resolve(taskId);
  });
  await submit("流式回复的时间");
  await until("a streamed reply shows its time under the actions", () => js(() => {
    const bar = [...document.querySelectorAll(".message-footer")].at(-1);
    return Boolean(bar) && /^(今天|昨天|\d+月\d+日) \d{2}:\d{2}$/.test(bar.querySelector(".message-time")?.textContent ?? "");
  }));
  await until("the turn's result row shares that footer's line with the time", () => js(() => {
    const bar = [...document.querySelectorAll(".message-footer")].at(-1);
    const result = bar?.querySelector(".entry.result");
    const time = bar?.querySelector(".message-time");
    if (!result || !time) return false;
    const row = result.getBoundingClientRect();
    const clock = time.getBoundingClientRect();
    return [...document.querySelectorAll(".entry.result")].at(-1)?.closest(".message-footer") === bar &&
      row.height > 0 && Math.abs(row.top - clock.top) < row.height && clock.left >= row.right;
  }));

  // A task that interleaves text with tool calls produces several messages, but the model line is a
  // caption on the finished reply, not on each message: none while the task runs, one under the
  // last reply once it is done.
  ipcMain.removeHandler("agent:prompt");
  let multiTaskId = null;
  ipcMain.handle("agent:prompt", () => {
    multiTaskId = "model-multi";
    const send = (event) => window.webContents.send("agent:event", multiTaskId, event);
    send({ kind: "model", providerId: "anthropic", providerName: "Anthropic", modelId: "claude-multi", modelName: "任务模型 multi" });
    send({ kind: "message", text: "先看一下当前标签页" });
    send({ kind: "tool", phase: "start", callId: "c1", tool: "list_tabs", input: "{}" });
    send({ kind: "tool", phase: "end", callId: "c1", tool: "list_tabs", input: "{}", output: "[]", durationMs: 5 });
    send({ kind: "message", text: "只有一个 400，接下来排查" });
    return Promise.resolve(multiTaskId);
  });
  await submit("多消息任务的模型行", { modelMenuOpen: true });
  await until("the running conversation disables the model switcher", () => js(() => document.querySelector("#agent-model-switcher")?.disabled));
  assert.deepEqual(await js(() => {
    const trigger = document.querySelector("#agent-model-switcher");
    const statusRow = document.querySelector('.agent-status-row[role="status"]');
    return {
      label: trigger.getAttribute("aria-label"),
      expanded: trigger.getAttribute("aria-expanded"),
      menuOpen: Boolean(document.querySelector("#agent-model-switcher-menu")),
      statusTextOnly: Boolean(statusRow) && statusRow.textContent === statusRow.querySelector(".agent-status")?.textContent,
    };
  }), { label: "Alpha Model", expanded: "false", menuOpen: false, statusTextOnly: true });
  await click("#agent-model-switcher");
  assert(await js(() => !document.querySelector("#agent-model-switcher-menu")), "clicking the disabled switcher cannot open its menu");
  // The disabled trigger still says why: a real pointer over it draws the shell tooltip with the
  // reason. A scroll that cannot move the trigger keeps the tooltip; a scroll of an element that
  // holds it hides the tooltip; moving away gives the title back.
  const reason = "Alpha Model\n任务运行中，结束后可切换模型";
  assert.equal(await js(() => document.querySelector("#agent-model-switcher").getAttribute("title")), reason);
  const attachedHere = !hoverDebugger.isAttached();
  try {
    if (attachedHere) hoverDebugger.attach("1.3");
    const point = await switcherCenter();
    const hoverUntilShown = (label) => hoverUntilTooltip(label, point, reason);
    const awayUntilRestored = (label) => until(label, async () => {
      refocus();
      await moveTo({ x: 2, y: 2 });
      return (await tooltipText()) !== reason &&
        await js((expected) => document.querySelector("#agent-model-switcher").getAttribute("title") === expected, reason);
    });
    // The conversation log scrolls while a task runs; a scroll that cannot move the anchor keeps
    // the tooltip on screen instead of cancelling it. The event is dispatched rather than scrolled
    // for real, so following the tail does not shift the composer under the parked pointer. That
    // only holds while the shell keeps the keyboard, so another app (or another view) taking it
    // during the wait is not a product failure: hover again and repeat. A scroll that really hides
    // the tooltip still fails within three attempts.
    let lostFocus = false;
    const onBlur = () => { lostFocus = true; };
    window.on("blur", onBlur);
    window.webContents.on("blur", onBlur);
    try {
      const keepsThroughUnrelatedScroll = async () => {
        assert(await js(() => Boolean(document.querySelector(".agent-log")?.dispatchEvent(new Event("scroll")))), "the conversation log takes a scroll event");
        await new Promise((resolve) => setTimeout(resolve, 200));
        return await tooltipText() === reason;
      };
      for (let attempt = 1; ; attempt++) {
        lostFocus = false;
        await hoverUntilShown("hovering the disabled switcher shows why it is disabled");
        if (await keepsThroughUnrelatedScroll()) break;
        assert(lostFocus, `scrolling the conversation log keeps the reason tooltip (tooltip ${JSON.stringify(await tooltipText())}, shell focused ${window.isFocused()})`);
        assert(attempt < 3, `scrolling the conversation log keeps the reason tooltip, but the shell lost the keyboard ${attempt} times in a row (tooltip ${JSON.stringify(await tooltipText())})`);
        await awayUntilRestored("moving the pointer away gives the title back");
      }
    } finally {
      window.off("blur", onBlur);
      window.webContents.off("blur", onBlur);
    }
    // The same scroll conceals the tooltip once the anchor itself has moved, since a placed tooltip
    // would then point at the wrong place. The shift keeps the trigger under the parked pointer.
    await js(() => { document.querySelector("#agent-model-switcher").closest(".agent-input").style.transform = "translateY(12px)"; });
    await js(() => document.querySelector(".agent-log").dispatchEvent(new Event("scroll")));
    await until("a scroll that moved the anchor hides the tooltip", async () => (await tooltipText()) !== reason);
    await js(() => { document.querySelector("#agent-model-switcher").closest(".agent-input").style.transform = ""; });
    await awayUntilRestored("moving the pointer away gives the title back");
    await hoverUntilShown("hovering again shows the reason");
    await awayUntilRestored("moving the pointer away hides a shown tooltip and gives the title back");
    await hoverUntilShown("hovering once more shows the reason");
    await js(() => document.querySelector("#agent-model-switcher").closest(".agent-input")?.dispatchEvent(new Event("scroll")));
    await until("a scroll of the element that holds the trigger hides the tooltip", async () => (await tooltipText()) !== reason);
    await awayUntilRestored("moving the pointer away gives the title back after the holding element scrolled");
  } finally {
    if (attachedHere && hoverDebugger.isAttached()) hoverDebugger.detach();
  }
  // The two replies of this task, in order; earlier tasks of the conversation stay out of the count.
  const multiRepliesSource = `[...document.querySelectorAll(".agent-log .entry.agent:not(.error)")].filter((el) => /^(先看一下当前标签页|只有一个 400)/.test(el.textContent))`;
  const multiReplies = () => js((source) => eval(source).map((el) => ({
    footers: el.querySelectorAll(".message-footer").length,
    model: el.querySelector(".message-footer .model-trigger")?.getAttribute("aria-label") ?? "",
  })), multiRepliesSource);
  await until("both messages of the running task are on screen", async () => (await multiReplies()).length === 2);
  assert.equal((await multiReplies()).reduce((sum, el) => sum + el.footers, 0), 0, "no footer at all (no copy, fork or model control) while the task is still running");
  window.webContents.send("agent:event", multiTaskId, { kind: "done", id: 99, text: "只有一个 400，接下来排查", sessionFile: "" });
  await until("the finished task shows one footer under its last reply", async () => {
    const replies = await multiReplies();
    return replies.filter((el) => el.footers).length === 1 && replies.at(-1)?.model.includes("任务模型 multi");
  });
  await until("a finished conversation re-enables the switcher without reopening its menu", () => js(() => {
    const trigger = document.querySelector("#agent-model-switcher");
    return trigger && !trigger.disabled && trigger.getAttribute("aria-expanded") === "false";
  }));
  await until("the re-enabled switcher names its model in the tooltip again", () => js(() =>
    document.querySelector("#agent-model-switcher")?.getAttribute("title") === "Alpha Model"));

  // Browser receipts stay visible across tab switches as one quiet state row per receipt.
  const receiptTaskId = "browser-receipt-ui";
  const sendReceipt = (event) => window.webContents.send("agent:event", receiptTaskId, event);
  const evidence = {
    issues: [],
    outcome: { url: "", urlChanged: false, openedPages: [], closedPages: [], pageRoles: [] },
    recovery: { pageStillResponsive: null, retainedTabIds: [] },
  };
  ipcMain.removeHandler("agent:prompt");
  ipcMain.handle("agent:prompt", () => {
    sendReceipt({ kind: "browser-receipt", requestId: "receipt-ui", status: "queued", ...evidence });
    return Promise.resolve(receiptTaskId);
  });
  await submit("浏览器异常状态");
  await until("queued receipt is visible without a running dot", () => js(() => {
    const status = document.querySelector(".agent-status");
    return status?.textContent === "浏览器任务等待执行" && !status.querySelector(".agent-status-dot");
  }));
  const runningReceiptIsVisible = () => js(() => {
    const status = document.querySelector(".agent-status");
    return status?.textContent === "进行中" && Boolean(status.querySelector('.agent-status-dot[aria-hidden="true"]'));
  });
  sendReceipt({ kind: "browser-receipt", requestId: "receipt-ui", status: "running", ...evidence });
  await until("running receipt is visible with a status dot", runningReceiptIsVisible);
  const debuggerClient = window.webContents.debugger;
  debuggerClient.attach("1.3");
  try {
    await debuggerClient.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    await until("running receipt dot is centered and pulses every 1160ms", () => js(() => {
      const status = document.querySelector(".agent-status");
      const dot = status.querySelector(".agent-status-dot");
      const line = status.getBoundingClientRect();
      const circle = dot.getBoundingClientRect();
      const centered = Math.abs(circle.top + circle.height / 2 - (line.top + line.height / 2)) < 0.5;
      return centered && dot.offsetWidth === 8 && dot.offsetHeight === 8 && dot.getAnimations().some((animation) => {
        const { duration, iterations } = animation.effect.getTiming();
        return duration === 1160 && iterations === Infinity;
      });
    }));
    await debuggerClient.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await until("running receipt dot stays still with reduced motion", () => js(() =>
      document.querySelector(".agent-status-dot")?.getAnimations().length === 0,
    ));
  } finally {
    await debuggerClient.sendCommand("Emulation.setEmulatedMedia", { features: [] });
    debuggerClient.detach();
  }
  await js(() => window.piBrowser.tabs.create());
  await until("another blank tab opens during the browser task", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab.empty"))));
  assert(await js(() => document.querySelector("#agent-model-switcher")?.disabled === false), "a task in the background does not disable the active draft's switcher");
  await js((id) => window.piBrowser.tabs.activate(id), firstTab);
  await until("switching back restores the stored running phase", runningReceiptIsVisible);
  sendReceipt({ kind: "browser-receipt", requestId: "receipt-review", status: "running", ...evidence });
  sendReceipt({
    kind: "browser-receipt", requestId: "receipt-ui", status: "ok",
    issues: [{ code: "NAVIGATION_HTTP_ERROR", severity: "warning", recoverable: true, operation: "navigation", origin: "https://example.test", status: 404, timestamp: new Date().toISOString() }],
    outcome: { url: "https://example.test/missing", urlChanged: true, openedPages: [], closedPages: [], pageRoles: [] },
    recovery: { pageStillResponsive: true, retainedTabIds: [] },
  });
  sendReceipt({
    kind: "browser-receipt", requestId: "receipt-review", status: "uncertain", issues: [], outcome: evidence.outcome,
    recovery: { cancellation: { source: "deadline", phase: "running" }, pageStillResponsive: null, retainedTabIds: ["tab-result"] },
  });
  await until("an unconfirmed browser step leaves the ordinary running status and dot", () => js(() => {
    const status = document.querySelector(".agent-status");
    return status?.textContent === "执行中" && Boolean(status.querySelector('.agent-status-dot[aria-hidden="true"]')) && Boolean(document.querySelector(".agent-composer .stop"));
  }));
  // A receipt that never reports a result must not read as success once the task ends.
  sendReceipt({ kind: "browser-receipt", requestId: "receipt-unfinished", status: "running", ...evidence });
  await until("a new running receipt restores the composer status", runningReceiptIsVisible);
  const revealPath = join(tmpdir(), "pibrowser-ai-report.txt");
  sendReceipt({ kind: "file", path: revealPath });
  // A needs-handoff turn keeps no result row: the receipts carry the state and the user must act.
  // Renderer-scope check only: this synthetic done bypasses the shell's completion() classification,
  // which verify:task-browser covers on the host side.
  sendReceipt({ kind: "done", id: 100, text: "", sessionFile: "", completion: "needs-handoff" });
  await until("receipt rows read as quiet state lines without evidence text", () => js(() => {
    const log = document.querySelector(".agent-log");
    const result = [...document.querySelectorAll(".entry.result")].at(-1);
    // Handoff keeps the stage inline. The last result row still belongs to the previous turn.
    return log?.textContent.includes("浏览了网页") &&
      !result?.textContent.includes("需要接管") &&
      !log.textContent.includes("NAVIGATION_HTTP_ERROR") &&
      !log.textContent.includes("浏览器任务 · 完成") &&
      !log.textContent.includes("保留 1 个标签") && !log.textContent.includes("[object Object]");
  }));
  await js(() => {
    for (const head of document.querySelectorAll('.tool-stage-head[aria-expanded="false"], .tool-run-head[aria-expanded="false"]')) head.click();
  });
  await until("problem receipts render their own step rows", () => js(() => document.querySelectorAll(".browser-step").length > 0));
  const receiptState = await js(() => {
    // A completed receipt renders no tree row (B-038); a failed, unconfirmed or unended receipt is
    // its own step row carrying the state word once (PRD §10 item 56). The stage holding a problem
    // receipt shows no state word of its own.
    const steps = [...document.querySelectorAll(".browser-step")];
    const problemStageStates = [...document.querySelectorAll(".tool-stage")]
      .filter((stage) => [...stage.querySelectorAll(".browser-step")].some((step) => step.textContent.includes("结果待核对")))
      .map((stage) => stage.querySelector(".tool-stage-head .tool-state")?.textContent ?? "");
    return {
      texts: steps.map((step) => step.textContent),
      completedRow: steps.some((step) => step.textContent.includes("完成")),
      problemStageStates,
      stray: document.querySelectorAll(".agent-log > .entry.browser").length,
    };
  });
  assert(receiptState.texts.filter((text) => text.includes("结果待核对")).length === 1 && receiptState.texts.some((text) => text.includes("已结束")) &&
    !receiptState.completedRow &&
    receiptState.problemStageStates.length > 0 && receiptState.problemStageStates.every((state) => state === "") && receiptState.stray === 0,
  `problem receipts surface once on their own step rows and completed ones stay out of the tree: ${JSON.stringify(receiptState)}`);

  const revealHandler = ipcMain._invokeHandlers.get("agent:reveal");
  const revealed = [];
  ipcMain.removeHandler("agent:reveal");
  try {
    ipcMain.handle("agent:reveal", (_event, path) => { revealed.push(path); });
    await click(`.file-card[aria-label="${REVEAL_ACTION} pibrowser-ai-report.txt"]`);
    await until("the deliverable reveals its own path", async () => revealed.length === 1 && revealed[0] === revealPath);
    ipcMain.removeHandler("agent:reveal");
    ipcMain.handle("agent:reveal", async () => { throw new Error("injected reveal failure"); });
    await click(`.file-card[aria-label="${REVEAL_ACTION} pibrowser-ai-report.txt"]`);
    await until("a failed reveal explains the recovery in place", () => js((expected) => document.querySelector(".agent-action-error")?.textContent.includes(expected), `${REVEAL_ERROR} pibrowser-ai-report.txt`));
  } finally {
    ipcMain.removeHandler("agent:reveal");
    ipcMain.handle("agent:reveal", revealHandler);
  }

  debuggerClient.attach("1.3");
  try {
    // Exercise the same jump even when the host prefers reduced motion.
    await debuggerClient.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    await js(() => { document.querySelector(".agent-log").scrollTop = 0; });
    await until("scrolling up offers a return-to-bottom action", () => js(() => Boolean(document.querySelector(".jump-bottom"))));
    const jump = await js(() => {
      const button = document.querySelector(".jump-bottom");
      const log = button.closest(".agent-thread").querySelector(".agent-log");
      button.click();
      return { distance: log.scrollHeight - log.scrollTop - log.clientHeight, focused: document.activeElement === log };
    });
    assert(Math.abs(jump.distance) <= 1 && jump.focused, `return-to-bottom immediately restores the reading anchor and log focus: ${JSON.stringify(jump)}`);
    await until("the return-to-bottom button disappears", () => js(() => !document.querySelector(".jump-bottom")));
  } finally {
    await debuggerClient.sendCommand("Emulation.setEmulatedMedia", { features: [] });
    debuggerClient.detach();
  }

  // The receipt task also reports token and context usage, so the session toolbar's token pill
  // (B-071) renders with exact numbers for the assertions below.
  sendReceipt({ kind: "usage", input: 24_946, output: 1_204, cacheRead: 0, cacheWrite: 0 });
  sendReceipt({ kind: "context-usage", usage: { tokens: 26_150, contextWindow: 258_400 } });
  await until("the token pill appears with the reported usage", () => js(() =>
    Boolean(document.querySelector(".session-bar .bar-pill.static"))));

  const receiptTheme = nativeTheme.themeSource;
  try {
    for (const theme of ["light", "dark"]) {
      nativeTheme.themeSource = theme;
      await until(`browser receipts use ${theme} theme`, () => js((theme) => matchMedia(`(prefers-color-scheme: ${theme})`).matches, theme));
      for (const width of [280, 360, 560]) {
        await js(async (width) => {
          document.querySelector(".sidebar").style.width = `${width}px`;
          document.querySelector(".agent-panel").style.width = "100%";
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }, width);
        const layout = await js(() => {
          const panel = document.querySelector(".agent-panel");
          const bounds = panel.getBoundingClientRect();
          const overflow = [...panel.querySelectorAll("*")].flatMap((element) => {
            const rect = element.getBoundingClientRect();
            return rect.width && (rect.right > bounds.right + 1 || rect.left < bounds.left - 1)
              ? [{ className: String(element.className), left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width) }]
              : [];
          });
          return { fits: panel.scrollWidth <= panel.clientWidth + 1, panel: { width: panel.clientWidth, scrollWidth: panel.scrollWidth, left: bounds.left, right: bounds.right }, overflow: overflow.slice(0, 12) };
        });
        assert(layout.fits, `browser receipts fit the ${width}px panel: ${JSON.stringify(layout)}`);
        const toolbar = await js((width) => {
          const bar = document.querySelector(".session-bar");
          const bounds = bar.getBoundingClientRect();
          const controls = [
            bar.querySelector(".session-reference"),
            bar.querySelector(".mode-pills"),
            bar.querySelector(".model-switcher"),
            bar.querySelector(".send, .stop"),
            bar.querySelector(".bar-pill.static"),
          ].filter(Boolean);
          const boxes = controls.map((element) => {
            const rect = element.getBoundingClientRect();
            return { name: element.className, width: rect.width, height: rect.height, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
          });
          const fits = boxes.every((box) => box.width > 0 && box.height > 0 && box.left >= bounds.left - 1 && box.right <= bounds.right + 1);
          const pills = boxes[1];
          const model = boxes[2];
          return { fits, wrapsModel: model.top >= pills.bottom, boxes, width };
        }, width);
        assert(toolbar.fits, `every composer control stays visible inside the ${width}px session toolbar: ${JSON.stringify(toolbar)}`);
        assert(width !== 280 || toolbar.wrapsModel, "the 280px session toolbar moves the model to its second row");
        const tokenPill = await js(() => {
          const pill = document.querySelector(".session-bar .bar-pill.static");
          return pill ? { title: pill.getAttribute("title"), aria: pill.getAttribute("aria-label") } : null;
        });
        assert(tokenPill && tokenPill.aria === tokenPill.title && /上下文已用 \d+(\.\d+)?% · 已用 \d{1,3}(,\d{3})* \/ \d{1,3}(,\d{3})* 词元/.test(tokenPill.title) && /本对话累计 token：\d{1,3}(,\d{3})* in \/ \d{1,3}(,\d{3})* out/.test(tokenPill.title), `the token pill carries exact context usage numbers in its tooltip (B-071): ${tokenPill && tokenPill.title}`);
        if (process.env.PI_BROWSER_AI_SCREENSHOT_DIR) {
          await mkdir(process.env.PI_BROWSER_AI_SCREENSHOT_DIR, { recursive: true });
          await writeWindowCapture(join(process.env.PI_BROWSER_AI_SCREENSHOT_DIR, `receipts-${theme}-${width}.png`), window);
          if (width === 360) {
            await until("receipt detail tree expands", () => js(() => {
              // Idempotent: the tree may already be open from the evidence assertion above.
              for (const head of document.querySelectorAll('.tool-stage-head[aria-expanded="false"], .tool-run-head[aria-expanded="false"]')) head.click();
              const steps = [...document.querySelectorAll(".browser-step")];
              return steps.length > 0 && steps.every((step) => step.getBoundingClientRect().height > 0);
            }));
            await writeWindowCapture(join(process.env.PI_BROWSER_AI_SCREENSHOT_DIR, `receipts-${theme}-360-expanded.png`), window);
          }
        }
      }
    }
  } finally {
    nativeTheme.themeSource = receiptTheme;
    await js(() => {
      document.querySelector(".sidebar").style.width = "";
      document.querySelector(".agent-panel").style.width = "";
    });
  }
  console.log("PASS: browser receipts preserve queued/running across tabs and render evidence, recovery and unfinished receipts at 280/360/560px");

  ipcMain.removeHandler("agent:prompt");
  ipcMain.handle("agent:prompt", respondWithModel);
  await js(() => window.piBrowser.tabs.create());
  await until("second blank tab starts a fresh conversation", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab.empty [role='textbox'][aria-label='输入任务']"))));
  const secondTab = (await listTabs()).find((tab) => tab.active).id;
  await submit("第二个会话的模型");
  await until("the second conversation announces its own model", async () => (await footer()).includes("任务模型 model-2"));
  await js((id) => window.piBrowser.tabs.activate(id), firstTab);
  await until("switching tabs keeps the first conversation's model", async () => (await footer()).includes("任务模型 model-1"));
  await js((id) => window.piBrowser.tabs.activate(id), secondTab);
  await until("switching back keeps the second conversation's model", async () => (await footer()).includes("任务模型 model-2"));
  // Leave the active tab as the later verifies expect it: a blank tab with an empty conversation.
  // The other tabs stay (Ctrl-Tab cycling needs more than one).
  await js(() => window.piBrowser.tabs.create());
  await until("a fresh blank tab is active", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab.empty [role='textbox'][aria-label='输入任务']"))));
  // B-030: typing a URL over the panel tab replaces it, as in Tabbit — the Agent panel dismisses
  // with the navigation (the session only remains in history), and a fresh blank tab brings the
  // full-panel surface back. A modified submit opens the URL in another tab and keeps the panel.
  session.fromPartition("persist:pibrowser-main").protocol.handle("https", (request) => new Response(
    "<!doctype html><meta charset=utf-8><title>replaced</title>", { headers: { "Content-Type": "text/html" } }));
  try {
    await js((primary) => {
      const input = document.querySelector("input[aria-label='搜索或输入网址']");
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "https://tabs.example/elsewhere");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ...primary, bubbles: true, cancelable: true }));
    }, process.platform === "darwin" ? { metaKey: true } : { ctrlKey: true });
    await until("a modified submit opens a background tab and keeps the Agent panel", async () =>
      (await listTabs()).some((tab) => tab.url === "https://tabs.example/elsewhere") &&
      await js(() => !document.getElementById("agent-sidebar").hidden));
    await js(async () => {
      const tab = (await window.piBrowser.tabs.list()).find((t) => t.url === "https://tabs.example/elsewhere");
      await window.piBrowser.tabs.close(tab.id);
    });
    await js(() => {
      const input = document.querySelector("input[aria-label='搜索或输入网址']");
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "https://tabs.example/replaced");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await until("typing a URL over the panel tab dismisses the Agent panel like Tabbit", async () =>
      (await listTabs()).find((tab) => tab.active).url === "https://tabs.example/replaced" &&
      await js(() => document.getElementById("agent-sidebar").hidden));

    // On an ordinary page, navigate with the sidebar already open. The model menu must stay out
    // of the native page, including when the narrow toolbar wraps the trigger onto the left.
    await click(".chat-toggle");
    await until("the right AI sidebar is open", () => js(() => document.querySelector(".panel-resizer")?.getAttribute("aria-valuenow") === "360" &&
      document.querySelector(".sidebar").offsetWidth === 360));
    const url = "https://tabs.example/model-switcher";
    await setInput(".omnibox input", url);
    await key("Enter");
    const page = () => window.contentView.children.find((view) => isPageView(window)(view) && view.getVisible() && view.webContents.getURL() === url);
    await until("the URL loads beside the open AI sidebar", async () => Boolean(page()) && await js(() =>
      document.querySelector(".sidebar").offsetWidth === 360 && !document.querySelector(".agent-panel").inert));

    const themeBefore = nativeTheme.themeSource;
    try {
      for (const [width, theme] of [[360, "dark"], [280, "light"], [560, "dark"]]) {
        nativeTheme.themeSource = theme;
        await js((width) => window.piBrowser.shell.setPanelWidth(width), width);
        await until(`sidebar settles at ${width}px in ${theme}`, () => js((width, theme) =>
          document.querySelector(".sidebar").offsetWidth === width && matchMedia(`(prefers-color-scheme: ${theme})`).matches, width, theme));
        window.webContents.focus();
        await click("#agent-model-switcher");
        await until("the sidebar model menu opens", () => js(() => Boolean(document.querySelector('#agent-model-switcher-menu [role="option"]'))));
        const { x, width: pageWidth } = page().getBounds();
        const geometry = await js(() => {
          const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
          const menu = document.querySelector("#agent-model-switcher-menu").getBoundingClientRect();
          const trigger = document.querySelector("#agent-model-switcher").getBoundingClientRect();
          return { sidebar: sidebar.toJSON(), menu: menu.toJSON(), trigger: trigger.toJSON() };
        });
        assert(geometry.menu.left >= Math.max(x + pageWidth, geometry.sidebar.left) && geometry.menu.right <= geometry.sidebar.right,
          `the ${width}px sidebar contains the entire model menu beside the native page: ${JSON.stringify(geometry)}`);
        await until("the sidebar model menu opens upward", () => js(() =>
          document.querySelector("#agent-model-switcher-menu").getBoundingClientRect().bottom <= document.querySelector("#agent-model-switcher").getBoundingClientRect().top));
        await key("Escape");
        await until("Escape closes the sidebar menu and returns focus", () => js(() =>
          !document.querySelector("#agent-model-switcher-menu") && document.activeElement?.id === "agent-model-switcher"));
      }
    } finally {
      nativeTheme.themeSource = themeBefore;
      await js(() => window.piBrowser.shell.setPanelWidth(360));
    }
  } finally {
    session.fromPartition("persist:pibrowser-main").protocol.unhandle("https");
  }
  await js(() => window.piBrowser.tabs.create());
  await until("the replacement tab restores a fresh panel surface", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab.empty [role='textbox'][aria-label='输入任务']"))));
  // The dismissal above flips the window-wide panel flag; restore it so the later sidebar checks
  // (which navigate the same tab onto ordinary pages) do not inherit a folded panel. togglePanel's
  // argument is the animate flag, not the target state — it always toggles — hence the guard.
  await js(async () => { if (!(await window.piBrowser.shell.layout()).panelVisible) await window.piBrowser.shell.togglePanel(false); });
  await until("the Agent panel is visible again after the B-030 dismissal", () => js(() => !document.getElementById("agent-sidebar").hidden));
  console.log("PASS: model switcher opens upward without a search field, keyboard, failure recovery and the settings entry; tasks show their actual model and parallel conversations never cross");
}

// Project selection through the real main/preload IPC and renderer: native cancel is a no-op, a
// chosen directory is canonicalized and persisted, the prompt carries only its id, and switching a
// running conversation opens a new draft while the old task stays alive. No real agent is contacted.
async function verifyProjectSelection(window, js, profile) {
  const projectDir = join(profile, "selected-project");
  const projectsFile = join(profile, "projects.json");
  const trigger = ".agent-panel.new-tab .project-switcher .settings-select-trigger";
  const click = (selector) => js((selector) => document.querySelector(selector)?.click(), selector);
  const key = (key) => js((key) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })), key);
  const settle = async () => {
    await js(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await until("project picker visual transitions settle", () => js(() => {
      const menu = document.querySelector(".project-switcher .settings-select-menu");
      return Boolean(menu && getComputedStyle(menu).opacity === "1" &&
        document.getAnimations().filter((animation) => animation instanceof CSSTransition).every((animation) => animation.playState === "finished"));
    }));
  };
  const originalShowOpenDialog = dialog.showOpenDialog;
  const originalTheme = nativeTheme.themeSource;
  await mkdir(projectDir);
  try {
    app.focus({ steal: true });
    window.focus();
    window.webContents.focus();
    await until("the shell owns keyboard focus before project selection", async () =>
      window.isFocused() && await js(() => document.hasFocus()));
    // The project strip renders in local mode only (Tabbit gates it the same way, B-013): switch
    // into 本地 for this section and restore the global mode at the end.
    await click('.agent-panel.new-tab .mode-pills button[aria-label="本地"]');
    await until("local mode reveals the project strip", () => js((trigger) => {
      const button = document.querySelector(trigger);
      return Boolean(button && button.offsetParent !== null);
    }, trigger));
    assert(await js(() => {
      const card = document.querySelector(".agent-panel.new-tab .agent-input");
      const row = card?.querySelector(":scope > .composer-project-row");
      const chip = row?.querySelector(".project-chip");
      const button = row?.querySelector(".project-switcher .settings-select-trigger");
      if (!card || !row || !chip || !button) return false;
      const cardRect = card.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      const buttonRect = button.getBoundingClientRect();
      // Tabbit 2.2.29.0's task bar (live CDP 2026-12-30): a 36px row bleeding to the card's edges,
      // the 24px pill 6px from the card edge, and no 本地 label (that belongs to its task composer).
      return !row.querySelector(".composer-project-env") && Math.round(buttonRect.height) === 24 &&
        Math.round(rowRect.height) === 36 && Math.round(buttonRect.left - cardRect.left) === 6 &&
        Math.round(rowRect.left - cardRect.left) === 0;
    }), "the project strip is the input card's 36px top row with the pill 6px from the card edge and no environment label");

    await until("project picker initializes before submit", () => js((trigger) => {
      const button = document.querySelector(trigger);
      return Boolean(button && !button.disabled && button.textContent === "选择项目");
    }, trigger));
    await until("mode selection returns focus to the composer before opening project search", () => js(() =>
      document.activeElement?.matches(".agent-panel.new-tab .composer-editor")));

    await click(trigger);
    // B-056 (Tabbit 2.1.39.0): the dropdown is a dialog with a 搜索项目 pill; opening it focuses
    // the search field, and the trigger keeps its focus-return contract on Escape.
    await until("project dialog opens with focus in the 搜索项目 pill", () => js((trigger) => {
      const menu = document.querySelector(".project-switcher .settings-select-menu");
      return Boolean(menu && document.activeElement === menu.querySelector(".settings-select-search input"));
    }, trigger));
    const searchChrome = () => js(() => {
      const input = document.querySelector(".project-switcher .settings-select-search input");
      return [getComputedStyle(input).outlineStyle, getComputedStyle(input.parentElement).outlineStyle,
        getComputedStyle(input.parentElement).borderTopWidth];
    });
    assert.deepEqual(await searchChrome(), ["none", "none", "0px"], "project search shows the caret without a focus ring");
    const projectSearch = ".project-switcher .settings-select-menu input";
    await key("Enter");
    assert.ok(await js((selector) => document.activeElement?.matches(selector) &&
      !document.activeElement.hasAttribute("aria-activedescendant"), projectSearch), "Enter does not choose an unhighlighted row");
    await key("ArrowDown");
    await until("the first Down highlights the first row", () => js((selector) => {
      const menu = document.querySelector(selector)?.closest(".settings-select-menu");
      const first = menu?.querySelector('[role="option"], .settings-select-footer button');
      return Boolean(first?.classList.contains("active") && document.activeElement?.getAttribute("aria-activedescendant") === first.id);
    }, projectSearch));
    await key("Escape");
    await until("Escape returns focus to the project trigger", () => js((trigger) => document.activeElement === document.querySelector(trigger) && !document.querySelector(".project-switcher .settings-select-menu"), trigger));

    let cancelCalls = 0;
    let menuOpenWhilePicking = null;
    dialog.showOpenDialog = async () => {
      cancelCalls += 1;
      // Tabbit keeps the dialog open behind the native folder picker and closes it when the flow ends.
      menuOpenWhilePicking = await js(() => Boolean(document.querySelector(".project-switcher .settings-select-menu")));
      return { canceled: true, filePaths: [] };
    };
    await click(trigger);
    await js(() => [...document.querySelectorAll(".project-switcher .settings-select-menu button")].find((button) => button.textContent.trim() === "创建项目")?.click());
    await until("native folder cancellation settles without a trust dialog or selection", () => cancelCalls === 1 && js((trigger) =>
      !document.querySelector(trigger)?.disabled && !document.querySelector(".project-modal") &&
      !document.querySelector(".project-switcher .settings-select-menu"), trigger));
    assert.equal(menuOpenWhilePicking, true, "创建项目 keeps the dialog open while the native folder picker is up");
    assert.equal(await js(async () => (await window.piBrowser.projects.list()).selectedProjectId), null);

    // B-056 follow-up (Tabbit 2.1.39.0): 创建项目 picks a folder, then asks 信任此文件夹吗？ before
    // registering it. Cancel is the initial focus, the picked canonical path is shown, and only
    // 信任文件夹 registers and selects the project.
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [projectDir] });
    await click(trigger);
    await js(() => [...document.querySelectorAll(".project-switcher .settings-select-menu button")].find((button) => button.textContent.trim() === "创建项目")?.click());
    const canonical = await realpath(projectDir);
    const trustGeometry = await (async () => {
      await until("picked folder asks for trust before the project is registered", () => js((canonical) => {
        const modal = document.querySelector(".project-modal");
        return Boolean(modal?.getAttribute("role") === "dialog" && modal.textContent.includes("信任此文件夹吗？") &&
          modal.querySelector(".project-modal-path")?.textContent === canonical && document.activeElement === modal.querySelector(".project-modal-cancel") &&
          document.querySelector(".project-switcher .settings-select-menu"));
      }, canonical));
      return js(() => {
        const modal = document.querySelector(".project-modal");
        const cancel = modal.querySelector(".project-modal-cancel");
        const confirm = modal.querySelector(".project-modal-confirm");
        const rect = (n) => { const r = n.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
        return {
          size: rect(modal), radius: getComputedStyle(modal).borderRadius, blur: getComputedStyle(modal).backdropFilter,
          cancel: rect(cancel), confirm: rect(confirm), confirmBg: getComputedStyle(confirm).backgroundColor,
          buttons: [cancel.textContent.trim(), confirm.textContent.trim()],
        };
      });
    })();
    assert.equal(trustGeometry.size[0], 320, `the trust modal keeps Tabbit's 320px width: ${JSON.stringify(trustGeometry)}`);
    assert.equal(trustGeometry.radius, "48px", `the trust modal keeps Tabbit's 48px radius: ${JSON.stringify(trustGeometry)}`);
    assert.match(trustGeometry.blur, /blur\(30px\)/, `the trust modal keeps Tabbit's 30px glass blur: ${JSON.stringify(trustGeometry)}`);
    assert.deepEqual(trustGeometry.cancel, [135, 32], `the trust modal cancel keeps Tabbit's pill size: ${JSON.stringify(trustGeometry)}`);
    assert.deepEqual(trustGeometry.confirm, [135, 32], `the trust modal confirm keeps Tabbit's pill size: ${JSON.stringify(trustGeometry)}`);
    assert.deepEqual(trustGeometry.buttons, ["取消", "信任文件夹"], `the trust modal keeps Tabbit's two actions: ${JSON.stringify(trustGeometry)}`);
    await writeWindowCapture(join(tmpdir(), "pibrowser-project-trust.png"), window);
    // Cancelling the trust modal keeps the registry untouched; the trigger re-enables before focus
    // returns to it, because the trigger is disabled for the whole flow.
    await click(".project-modal-cancel");
    await until("cancelling the trust modal keeps the project unregistered and focuses the trigger", () => js((trigger) =>
      !document.querySelector(".project-modal") && !document.querySelector(trigger)?.disabled &&
      !document.querySelector(".project-switcher .settings-select-menu") &&
      document.activeElement === document.querySelector(trigger), trigger));
    assert.equal(await js(async () => (await window.piBrowser.projects.list()).selectedProjectId), null);
    await click(trigger);
    await js(() => [...document.querySelectorAll(".project-switcher .settings-select-menu button")].find((button) => button.textContent.trim() === "创建项目")?.click());
    await until("picking the same folder again asks for trust again", () => js(() => {
      const modal = document.querySelector(".project-modal");
      return Boolean(modal && document.activeElement === modal.querySelector(".project-modal-cancel"));
    }));
    await click(".project-modal-confirm");
    await until("picked project is selected and persisted after trusting the folder", async () => {
      const saved = await readFile(projectsFile, "utf8").then((raw) => JSON.parse(raw), () => null);
      if (!saved) return false;
      return saved.selectedProjectId === saved.projects[0]?.id && saved.projects[0]?.path === canonical &&
        await js((trigger) => document.querySelector(trigger)?.textContent === "selected-project" && !document.querySelector(".project-modal") &&
          !document.querySelector(".project-switcher .settings-select-menu"), trigger);
    });

    // projects.pick() refocuses the composer one frame later; when the verify window is not the
    // key window that frame is delivered late and would steal focus while the menu below is open,
    // so the later Escape lands on the composer and never closes the menu. Let it land first.
    await until("picked project settles the composer refocus before reopening the menu", () => js(() =>
      document.activeElement?.classList.contains("composer-editor") === true));
    await click(trigger);
    await until("recent project rows are single-line names under the 搜索项目 pill", () => js((canonical) => {
      const menu = document.querySelector(".project-switcher .settings-select-menu");
      if (!menu) return false;
      const input = menu.querySelector(".settings-select-search input");
      const row = menu.querySelector('.settings-select-option[role="option"]');
      return Boolean(input?.getAttribute("aria-label") === "搜索项目" &&
        menu.textContent.includes("最近项目") && menu.textContent.includes("selected-project") &&
        // The path never renders (Tabbit's single-line rows); it stays searchable via keywords.
        !menu.textContent.includes(canonical) && row && !row.querySelector("small"));
    }, canonical));
    // B-056 geometry (Tabbit 2.1.39.0 live CDP): a 304x-high dialog with 28px radius, 28px pill
    // search, 32px single-line rows with 12px radius, and no unbind row — clearing is the chip's ×.
    const dialogGeometry = await js(() => {
      const menu = document.querySelector(".project-switcher .settings-select-menu");
      const search = menu.querySelector(".settings-select-search");
      const row = menu.querySelector('.settings-select-option[role="option"]');
      const footer = menu.querySelector(".settings-select-footer button");
      const footers = [...menu.querySelectorAll(".settings-select-footer button")];
      const rect = (n) => { const r = n.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
      const label = getComputedStyle(row.querySelector("strong"));
      return {
        menu: rect(menu), radius: getComputedStyle(menu).borderRadius,
        search: rect(search), searchRadius: getComputedStyle(search).borderRadius,
        row: rect(row), rowRadius: getComputedStyle(row).borderRadius,
        rowIcon: Boolean(row.querySelector(".settings-select-option-icon .panel-icon")),
        rowLineHeight: label.lineHeight,
        footer: rect(footer),
        footerColor: getComputedStyle(footer).color,
        rowColor: label.color,
        footers: footers.map((button) => ({ label: button.textContent.trim(), rect: rect(button), icon: Boolean(button.querySelector(".settings-select-footer-icon .panel-icon")) })),
        footerGap: getComputedStyle(menu.querySelector(".settings-select-footer")).rowGap,
        footerRowGapPx: (() => {
          const [first, second] = footers.map((button) => button.getBoundingClientRect());
          return Math.round((second.top - first.bottom) * 10) / 10;
        })(),
        footerDivider: getComputedStyle(menu.querySelector(".settings-select-footer"), "::before").height,
        menuHeight: menu.getBoundingClientRect().height,
        headingOutsideList: Boolean(menu.querySelector(":scope > .settings-select-group-label")) &&
          !menu.querySelector(".settings-select-list .settings-select-group-label"),
        headingText: menu.querySelector(":scope > .settings-select-group-label")?.textContent.trim() ?? null,
        idleRowHighlighted: row.classList.contains("active"),
        unbindRow: Boolean(menu.querySelector('[data-value="__no_project__"]')),
      };
    });
    assert(dialogGeometry.rowIcon, "project rows show a folder icon");
    assert.equal(dialogGeometry.idleRowHighlighted, false, "opening the search does not highlight a project");
    assert.equal(dialogGeometry.footerDivider, "0.5px", "a hairline separates projects from footer actions");
    assert.equal(Math.round(dialogGeometry.menu[0]), 304, `project dialog keeps Tabbit's 304px width: ${JSON.stringify(dialogGeometry)}`);
    assert.equal(dialogGeometry.radius, "28px", `project dialog keeps Tabbit's 28px radius: ${JSON.stringify(dialogGeometry)}`);
    assert.deepEqual(dialogGeometry.search, [288, 28], `搜索项目 pill keeps Tabbit's 288x28 shape: ${JSON.stringify(dialogGeometry)}`);
    assert.equal(dialogGeometry.searchRadius, "999px", `搜索项目 pill keeps Tabbit's pill radius: ${JSON.stringify(dialogGeometry)}`);
    assert.deepEqual(dialogGeometry.row, [296, 32], `project rows keep Tabbit's 296x32 single-line shape: ${JSON.stringify(dialogGeometry)}`);
    assert.equal(dialogGeometry.rowRadius, "12px", `project rows keep Tabbit's 12px radius: ${JSON.stringify(dialogGeometry)}`);
    assert.equal(dialogGeometry.rowLineHeight, "18px", `project rows keep Tabbit's 13px/18px single-line text: ${JSON.stringify(dialogGeometry)}`);
    assert.deepEqual(dialogGeometry.footer, [296, 32], `the footer action keeps the project row shape: ${JSON.stringify(dialogGeometry)}`);
    assert.equal(dialogGeometry.footerColor, dialogGeometry.rowColor, `the footer action uses the row text color, not the accent: ${JSON.stringify(dialogGeometry)}`);
    assert.deepEqual(dialogGeometry.footers.map((entry) => entry.label), ["管理项目", "创建项目"], `the dialog footer offers Tabbit's two rows: ${JSON.stringify(dialogGeometry)}`);
    assert(dialogGeometry.footers.every((entry) => entry.icon && entry.rect[0] === 296 && entry.rect[1] === 32), `both footer rows keep the 296x32 row shape with icons: ${JSON.stringify(dialogGeometry)}`);
    assert.equal(dialogGeometry.footerGap, "6px", `the two footer rows sit 6px apart like Tabbit's dialog (row margin 2px + menu gap 4px): ${JSON.stringify(dialogGeometry)}`);
    assert.equal(dialogGeometry.footerRowGapPx, 6, `the two footer rows measure 6px apart: ${JSON.stringify(dialogGeometry)}`);
    assert.equal(dialogGeometry.headingOutsideList, true, `最近项目 sits above the scroll box, not inside it: ${JSON.stringify(dialogGeometry)}`);
    assert.equal(dialogGeometry.headingText, "最近项目", `the pinned heading reads 最近项目: ${JSON.stringify(dialogGeometry)}`);
    // Tabbit 2.2.29.0 measures 256.5px with three project rows and 188.5px with one (live CDP
    // 2026-12-30): 4px padding, 28px pill, 24px heading, 32px rows 2px apart, a 0.5px divider 6px
    // from its neighbours and two 32px footer rows 6px apart.
    assert.ok(Math.abs(dialogGeometry.menuHeight - 188.5) <= 1, `the dialog keeps Tabbit's 188.5px height with one project: ${JSON.stringify(dialogGeometry)}`);
    assert.equal(dialogGeometry.unbindRow, false, `the dialog offers no unbind row (Tabbit clears through the chip ×): ${JSON.stringify(dialogGeometry)}`);
    nativeTheme.themeSource = "light";
    await until("project picker light screenshot", () => js(() => matchMedia("(prefers-color-scheme: light)").matches));
    assert.deepEqual(await searchChrome(), ["none", "none", "0px"]);
    await settle();
    await writeWindowCapture(join(tmpdir(), "pibrowser-project-picker-light.png"), window);
    nativeTheme.themeSource = "dark";
    await until("project picker dark screenshot", () => js(() => matchMedia("(prefers-color-scheme: dark)").matches && Boolean(document.querySelector(".project-switcher .settings-select-menu"))));
    assert.deepEqual(await searchChrome(), ["none", "none", "0px"]);
    await settle();
    await writeWindowCapture(join(tmpdir(), "pibrowser-project-picker-dark.png"), window);
    nativeTheme.themeSource = originalTheme;
    // Tabbit 2.2.29.0 (live CDP 2026-12-30): a query that matches nothing keeps 最近项目 above a 36px
    // centred 没有找到匹配的项目 row (role=status) and grows a 清空搜索 control at the pill's end.
    const typeQuery = (text) => js((selector, text) => {
      const input = document.querySelector(selector);
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, projectSearch, text);
    await typeQuery("zzz-no-match");
    await until("a query that matches nothing keeps the heading, the footer and the empty row", () => js((selector) => {
      const menu = document.querySelector(".project-switcher .settings-select-menu");
      const state = menu?.querySelector(".settings-select-state");
      const heading = menu?.querySelector(":scope > .settings-select-group-label");
      const clear = menu?.querySelector(".settings-select-search-clear");
      return Boolean(menu && state && heading && clear && menu.querySelector(".settings-select-footer") &&
        state.getAttribute("role") === "status" && state.textContent.trim() === "没有找到匹配的项目" &&
        !menu.querySelector(".settings-select-option") && document.activeElement === document.querySelector(selector));
    }, projectSearch));
    const emptyGeometry = await js(() => {
      const menu = document.querySelector(".project-switcher .settings-select-menu");
      const state = menu.querySelector(".settings-select-state");
      const heading = menu.querySelector(":scope > .settings-select-group-label");
      const clear = menu.querySelector(".settings-select-search-clear");
      const pill = menu.querySelector(".settings-select-search");
      const rect = (n) => { const r = n.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
      return {
        menuHeight: menu.getBoundingClientRect().height,
        state: rect(state), stateAlign: getComputedStyle(state).textAlign,
        stateColor: getComputedStyle(state).color, headingColor: getComputedStyle(heading).color,
        clear: rect(clear), clearAria: clear.getAttribute("aria-label"),
        pillPadding: getComputedStyle(pill).padding,
      };
    });
    assert.deepEqual(emptyGeometry.state, [296, 36], `the empty row keeps Tabbit's 36px line: ${JSON.stringify(emptyGeometry)}`);
    assert.equal(emptyGeometry.stateAlign, "center", `the empty row is centred: ${JSON.stringify(emptyGeometry)}`);
    assert.equal(emptyGeometry.stateColor, emptyGeometry.headingColor, `the empty row uses the heading's tertiary colour: ${JSON.stringify(emptyGeometry)}`);
    assert.deepEqual(emptyGeometry.clear, [24, 24], `清空搜索 keeps Tabbit's 24x24 control: ${JSON.stringify(emptyGeometry)}`);
    assert.equal(emptyGeometry.clearAria, "清空搜索", `the clear control is named 清空搜索: ${JSON.stringify(emptyGeometry)}`);
    assert.equal(emptyGeometry.pillPadding, "0px 2px 0px 10px", `the pill gives the clear control its 2px end padding: ${JSON.stringify(emptyGeometry)}`);
    assert.ok(Math.abs(emptyGeometry.menuHeight - 192.5) <= 1, `the dialog keeps Tabbit's 192.5px height with the empty row: ${JSON.stringify(emptyGeometry)}`);
    await click(".project-switcher .settings-select-search-clear");
    await until("清空搜索 clears the query and hands focus back to the search field", () => js((selector) => {
      const menu = document.querySelector(".project-switcher .settings-select-menu");
      const input = document.querySelector(selector);
      return Boolean(menu && input && input.value === "" && document.activeElement === input &&
        !menu.querySelector(".settings-select-search-clear") && menu.querySelectorAll('.settings-select-option[role="option"]').length === 1);
    }, projectSearch));
    await key("Escape");
    await until("Escape closes the project menu after the screenshots", () => js((trigger) =>
      document.activeElement === document.querySelector(trigger) && !document.querySelector(".project-switcher .settings-select-menu"), trigger));

    const calls = [];
    ipcMain.removeHandler("agent:prompt");
    ipcMain.handle("agent:prompt", (_event, text, options) => {
      const id = calls.length + 1;
      const taskId = `project-${id}`;
      const sessionFile = `project-session-${id}.jsonl`;
      calls.push({ text, options });
      window.webContents.send("agent:event", taskId, { kind: "session", sessionFile, mode: "chat" });
      window.webContents.send("agent:event", taskId, { kind: "message", text: "项目任务已收到" });
      if (id > 1) window.webContents.send("agent:event", taskId, { kind: "done", id, text: "完成", sessionFile });
      return Promise.resolve(taskId);
    });
    // The pristine draft keeps the chip's hover-gated clear control (Tabbit B-013). Exercise it
    // before the send below: f2f03d6 locks the picker from a conversation's first send on, so
    // clearing/rebinding only ever happens on empty drafts now (ADR 0016).
    const saved = JSON.parse(await readFile(projectsFile, "utf8"));
    await until("the project chip shows its clear control", () => js(() => {
      const btn = document.querySelector(".composer-project-clear");
      return Boolean(btn && !btn.disabled && btn.getAttribute("aria-label") === "清除选择");
    }));
    // Park the physical pointer away from the composer: a leftover OS cursor over the chip makes
    // :hover match and would race the hover-gate assertion below.
    window.webContents.sendInputEvent({ type: "mouseMove", x: 2, y: 2 });
    await until("the clear control is hover-gated (hidden until the chip is hovered, Tabbit B-013)", () => js(() => {
      const btn = document.querySelector(".composer-project-clear");
      if (!btn) return false;
      const cs = getComputedStyle(btn);
      return cs.opacity === "0" && cs.pointerEvents === "none" &&
        getComputedStyle(document.querySelector(".project-switcher .settings-select-leading")).opacity === "1";
    }));
    // The × is the only clear path now that the dialog has no 不关联项目 row, so keyboard users must
    // reach it: tabbing from the chip lands on the × (the next control in the strip), :focus-visible
    // reveals it, and Enter unbinds and returns focus to the chip (Tabbit's own × is hover only).
    await js((trigger) => document.querySelector(trigger)?.focus(), trigger);
    window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Tab" });
    window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Tab" });
    await until("tabbing from the chip lands on the clear ×", () => js(() =>
      document.activeElement === document.querySelector(".composer-project-clear")));
    // The harness window may not be the frontmost app, so force the keyboard-focus pseudo-class the
    // way the panel-resizer check does; the rules under test only react to :focus-visible.
    window.webContents.debugger.attach("1.3");
    try {
      const { root } = await window.webContents.debugger.sendCommand("DOM.getDocument");
      const { nodeId } = await window.webContents.debugger.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: ".composer-project-clear" });
      await window.webContents.debugger.sendCommand("CSS.enable");
      await window.webContents.debugger.sendCommand("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["focus-visible"] });
      await until("focus on the clear × reveals it in place of the folder icon", () => js(() => {
        const btn = document.querySelector(".composer-project-clear");
        const cs = getComputedStyle(btn);
        return btn.matches(":focus-visible") && cs.opacity === "1" && cs.pointerEvents === "auto" &&
          getComputedStyle(document.querySelector(".project-switcher .settings-select-leading")).opacity === "0";
      }));
      await window.webContents.debugger.sendCommand("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
    } finally { window.webContents.debugger.detach(); }
    await js(() => document.querySelector(".composer-project-clear").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })));
    // A selection refocuses the composer (AgentPanel's focus contract); the cleared draft lands there.
    await until("keyboard activation of the clear × unbinds the project and focuses the composer", () => js((trigger) =>
      document.querySelector(trigger)?.textContent === "选择项目" && document.activeElement?.classList.contains("composer-editor") === true &&
      Boolean(document.querySelector(".agent-panel.new-tab.empty")), trigger));
    await until("unbinding offers the recent project as an inline chip", () => js(() => {
      const chip = document.querySelector(".composer-project-row .project-candidate");
      return Boolean(chip && chip.textContent.trim() === "selected-project" && getComputedStyle(chip).display !== "none");
    }));

    await click(trigger);
    await js((id) => document.querySelector(`.project-switcher [role="option"][data-value="${CSS.escape(id)}"]`)?.click(), saved.projects[0].id);
    await until("rebinding from the menu restores the chip", () => js((trigger) => document.querySelector(trigger)?.textContent === "selected-project", trigger));
    await until("binding a project removes the inline chips", () => js(() => !document.querySelector(".composer-project-row .project-candidate")));

    await js(composerSet, ".agent-panel.new-tab " + COMPOSER, "读取当前项目");
    await until("project task send enables", () => js(() => !document.querySelector(".agent-panel.new-tab button.send")?.disabled));
    await click(".agent-panel.new-tab button.send");
    await until("project prompt reaches main with the selected id", () => calls.length === 1 && js(() => document.querySelector(".agent-log")?.textContent.includes("项目任务已收到")));
    assert.equal(calls[0].options.projectId, saved.projects[0].id);
    assert.equal(calls[0].options.conversation, undefined);

    // f2f03d6: the first send fixes the conversation's project — the trigger disables and the
    // clear control disappears; changing projects now means starting a new conversation.
    await until("the first prompt locks the project picker", () => js((trigger) => {
      const button = document.querySelector(trigger);
      return Boolean(!document.querySelector(".composer-project-clear") && button && button.disabled && button.textContent === "selected-project");
    }, trigger));
    // The session surface has no page header (AgentPanel comment: the conversation's own actions
    // live in the history column), so the real user path is: reveal the column, then 新对话 there.
    await click(".agent-panel.new-tab .sidebar-toggle");
    await until("the history column opens with the conversation actions", () => js(() =>
      Boolean(document.querySelector('.history-head button[aria-label="新对话"]'))));
    await click('.history-head button[aria-label="新对话"]');
    await until("a new conversation opens with an unlocked project picker", () => js((trigger) => {
      const button = document.querySelector(trigger);
      return Boolean(document.querySelector(".agent-panel.new-tab.empty") && button && !button.disabled);
    }, trigger));
    window.webContents.send("agent:event", "project-1", { kind: "done", id: 1, text: "完成", sessionFile: "project-session-1.jsonl" });
    // The column's exit animation keeps .history-column mounted briefly after the 新对话 click;
    // wait it out so the next section starts from a collapsed sidebar.
    await until("the history column collapses behind the new conversation", () => js(() => !document.querySelector(".history-column")));

    // ---- Opening a chat from the history column keeps the project picker locked ----
    // projectLocked (AgentPanel) also covers chats replayed from the history column: a saved chat
    // carries its sessionFile, a task without a pi session only its replayed turns
    // (fromHistory). Either way the replayed chat shows its project chip locked, never an
    // editable picker, so a resumed conversation cannot silently change projects mid-way.
    const historyProject = { id: saved.projects[0].id, name: saved.projects[0].name, path: saved.projects[0].path };
    const historyTurn = (id, text) => ({
      id, startedAt: new Date().toISOString(), text, mode: "local", outcome: "done",
      projectId: historyProject.id, projectName: historyProject.name, projectPath: historyProject.path,
      events: [{ kind: "message", text: `历史回复 ${id}` }],
    });
    const historyRows = [
      { id: "history-project-saved", title: "已保存项目会话", updatedAt: new Date().toISOString(), turnCount: 1, mode: "local", latestOutcome: "done", starred: false,
        sessionFile: join(tmpdir(), "history-project-saved.jsonl"), projectId: historyProject.id, projectName: historyProject.name, projectPath: historyProject.path },
      { id: "history-project-standalone", title: "未保存项目会话", updatedAt: new Date().toISOString(), turnCount: 1, mode: "local", latestOutcome: "done", starred: false,
        projectId: historyProject.id, projectName: historyProject.name, projectPath: historyProject.path },
    ];
    const historyDetails = Object.fromEntries(historyRows.map(({ id, title, mode, sessionFile }) => [id, {
      id, title, mode, sessionFile, project: historyProject,
      turns: [historyTurn(id + "-turn", title)],
    }]));
    window.webContents.ipc.handle("history:list", () => historyRows);
    window.webContents.ipc.handle("history:get", (_event, id) => historyDetails[id] ?? null);
    try {
      for (const row of historyRows) {
        // An empty draft keeps its history toggle among the head actions; a shown chat uses the
        // corner button, so the loop opens the column through whichever control the state exposes.
        await click(".agent-panel.new-tab .sidebar-toggle, .agent-panel.new-tab .agent-head .nav[aria-label='展开历史会话']");
        // A project conversation lives inside its own (folded) project row, so the column opens
        // that project before the row can be chosen.
        await until("the history column lists the saved chat under its project", async () => {
          const listed = await js((title) =>
            [...document.querySelectorAll(".history-column .history-project-rows .history-text")].some((node) => node.textContent.includes(title)), row.title);
          if (listed) return true;
          await js((project) =>
            [...document.querySelectorAll(".history-column .history-project-toggle")].find((toggle) => toggle.textContent.trim() === project)?.click(), historyProject.name);
          return false;
        });
        await js((title) =>
          [...document.querySelectorAll(".history-column .history-project-rows .history-text")].find((node) => node.textContent.includes(title))?.closest("button")?.click(), row.title);
        await until("a chat opened from the history column replays with its project locked", () => js(({ reply, project }) => {
          const button = document.querySelector(".agent-panel.new-tab .project-switcher .settings-select-trigger");
          return Boolean(document.querySelector(".agent-log")?.textContent.includes(reply) &&
            !document.querySelector(".history-column") && button && button.disabled &&
            button.textContent === project && !document.querySelector(".composer-project-clear"));
        }, { reply: `历史回复 ${row.id}-turn`, project: historyProject.name }));
      }
    } finally {
      window.webContents.ipc.removeHandler("history:list");
      window.webContents.ipc.removeHandler("history:get");
    }
    // The drawer keeps the stubbed list until it remounts; the sections below open fresh columns,
    // so the stale cache is never shown.
    // Back to a fresh draft for the manager section below.
    await click(".agent-panel.new-tab .sidebar-toggle");
    await until("the history column opens again for a fresh chat", () => js(() => Boolean(document.querySelector('.history-head button[aria-label="新对话"]'))));
    await click('.history-head button[aria-label="新对话"]');
    await until("the fresh chat unlocks the picker again", () => js((trigger) => {
      const button = document.querySelector(trigger);
      return Boolean(document.querySelector(".agent-panel.new-tab.empty") && button && !button.disabled);
    }, trigger));
    await until("the history column collapses behind the fresh chat", () => js(() => !document.querySelector(".history-column")));

    // ---- 管理项目 / 创建项目 (Tabbit 2.1.39.0 project manager) ----
    // A trailing tab makes the placement observable: Tabbit's link lands the new tab right after
    // its opener, not at the end of the strip (live CDP 2026-12-30).
    const originTabId = await js(async () => (await window.piBrowser.tabs.list()).find((tab) => tab.active)?.id);
    const trailingTab = await js(() => window.piBrowser.tabs.create());
    await js((id) => window.piBrowser.tabs.activate(id), originTabId);
    await until("the origin tab is the active new-tab surface again", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab.empty"))));
    const tabsBefore = await js(async () => (await window.piBrowser.tabs.list()).map((tab) => tab.id));
    await click(trigger);
    await js(() => [...document.querySelectorAll(".project-switcher .settings-select-menu button")].find((button) => button.textContent.trim() === "管理项目")?.click());
    await until("管理项目 opens the 我的项目 page in a new tab", () => js(() => document.querySelector(".project-manager-head h1")?.textContent === "我的项目"));
    const managerTab = await js(async () => (await window.piBrowser.tabs.list()).find((tab) => tab.active));
    assert.equal(managerTab.internalPage, "projects", "管理项目 opens the projects internal page");
    assert.equal(managerTab.title, "我的项目", "the projects tab carries the 我的项目 title");
    // Tabbit's `target="_blank"` link lands the new tab right after its opener (live CDP 2026-12-30).
    assert.equal(await js(async (originId) => {
      const list = await window.piBrowser.tabs.list();
      return list.findIndex((tab) => tab.active) - list.findIndex((tab) => tab.id === originId);
    }, originTabId), 1, "管理项目 opens the 我的项目 tab right after the tab it was opened from");
    const managerGeometry = await js(() => {
      const heading = document.querySelector(".project-manager-head h1");
      const create = document.querySelector(".project-manager-create");
      const tab = document.querySelector(".project-tab");
      const card = document.querySelector("[data-project-card]");
      const action = card.querySelector(".project-card-action");
      const rect = (n) => { const r = n.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
      const cs = (n) => getComputedStyle(n);
      return {
        heading: `${cs(heading).fontSize}/${cs(heading).fontWeight}`,
        create: rect(create), createRadius: cs(create).borderRadius, createFont: `${cs(create).fontSize}/${cs(create).fontWeight}`, createIcon: Boolean(create.querySelector(".panel-icon")),
        tab: rect(tab), tabText: tab.textContent.replace(/\s+/g, " ").trim(),
        cardRadius: cs(card).borderRadius, cardName: card.querySelector(".project-card-name")?.textContent,
        action: rect(action), actionRadius: cs(action).borderRadius,
        countText: card.querySelector(".project-card-count")?.textContent,
        cards: [...document.querySelectorAll("[data-project-card]")].map((c) => c.querySelector(".project-card-name")?.textContent),
      };
    });
    assert.equal(managerGeometry.heading, "24px/500", `the manager heading keeps Tabbit's 24px/500: ${JSON.stringify(managerGeometry)}`);
    assert.equal(managerGeometry.create[1], 32, `the 创建项目 button keeps Tabbit's 32px pill height: ${JSON.stringify(managerGeometry)}`);
    assert.ok(managerGeometry.create[0] >= 90 && managerGeometry.create[0] <= 107, `the 创建项目 button stays near Tabbit's 101px width, tolerating font-metric drift across machines (CI measures 98px): ${JSON.stringify(managerGeometry)}`);
    assert.equal(managerGeometry.createRadius, "999px", `the 创建项目 button stays a pill: ${JSON.stringify(managerGeometry)}`);
    assert.equal(managerGeometry.createFont, "14px/500", `the 创建项目 button text keeps Tabbit's 14px/500: ${JSON.stringify(managerGeometry)}`);
    assert.equal(managerGeometry.createIcon, true, `the 创建项目 button carries its icon: ${JSON.stringify(managerGeometry)}`);
    assert.equal(managerGeometry.tabText, "全部项目1", `the manager opens on the 全部项目 tab with the project count: ${JSON.stringify(managerGeometry)}`);
    assert.equal(managerGeometry.cardRadius, "16px", `project cards keep Tabbit's 16px radius: ${JSON.stringify(managerGeometry)}`);
    assert.equal(managerGeometry.cardName, "selected-project", `the project card shows the project name: ${JSON.stringify(managerGeometry)}`);
    assert.deepEqual(managerGeometry.action, [32, 32], `card actions keep 32x32 circles: ${JSON.stringify(managerGeometry)}`);
    assert.equal(managerGeometry.countText, "0 个本地任务", `the card counts local tasks: ${JSON.stringify(managerGeometry)}`);
    await js(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await writeWindowCapture(join(tmpdir(), "pibrowser-project-manager.png"), window);

    // Search: 搜索我的项目 swaps in a pill field that filters by name or folder; Esc restores the button.
    await click('[aria-label="搜索我的项目"]');
    await until("the manager search field takes focus", () => js(() => {
      const input = document.querySelector(".project-search input");
      return Boolean(input && document.activeElement === input && input.getAttribute("placeholder") === "搜索项目或文件夹" &&
        getComputedStyle(document.querySelector(".project-search")).borderRadius === "999px");
    }));
    const setSearch = (value) => js((value) => {
      const input = document.querySelector(".project-search input");
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);
    await setSearch("no-such-project");
    await until("a search without matches reads 没有匹配的项目", () => js(() =>
      document.querySelector("[data-project-card]") === null && document.querySelector(".project-manager-state")?.textContent.includes("没有匹配的项目")));
    await setSearch("selected");
    await until("search filters the cards by name or folder", () => js((canonical) => {
      const cards = [...document.querySelectorAll("[data-project-card]")];
      const input = document.querySelector(".project-search input");
      return cards.length === 1 && cards[0].querySelector(".project-card-name")?.textContent === "selected-project" &&
        Boolean(input?.closest(".project-manager-toolbar")) && cards[0].querySelector(".project-card-path")?.textContent === canonical;
    }, canonical));
    // Typing a folder path fragment (the profile folder above the project) finds the project too
    // (Tabbit's 搜索项目或文件夹 searches names and paths; the parent segment is not in the name).
    const folderFragment = basename(dirname(canonical));
    assert.ok(folderFragment.length > 0 && !"selected-project".includes(folderFragment.toLowerCase()), "the test picks a path-only fragment");
    await setSearch(folderFragment);
    await until("search also matches the folder path, not only the project name", () => js(() => {
      const cards = [...document.querySelectorAll("[data-project-card]")];
      return cards.length === 1 && cards[0].querySelector(".project-card-name")?.textContent === "selected-project";
    }));
    await key("Escape");
    await until("Esc closes the search and restores the search button focus", () => js(() =>
      !document.querySelector(".project-search") && document.activeElement === document.querySelector('[aria-label="搜索我的项目"]')));

    // 创建项目 from the manager header: picker -> trust modal -> new card + selected project.
    const zetaDir = join(profile, "zeta-project");
    await mkdir(zetaDir);
    const zetaCanonical = await realpath(zetaDir);
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [zetaDir] });
    // Real pointer/keyboard activation focuses the create trigger before the flow starts (the
    // synthetic .click() would leave focus on the search button, the previous focus owner).
    await js(() => {
      const button = document.querySelector(".project-manager-create");
      button.focus();
      button.click();
    });
    await until("the manager 创建项目 asks for trust with the picked path", () => js((canonical) => {
      const modal = document.querySelector(".project-modal");
      return Boolean(modal?.querySelector(".project-modal-path")?.textContent === canonical && document.activeElement === modal.querySelector(".project-modal-cancel"));
    }, zetaCanonical));
    await click(".project-modal-confirm");
    await until("the trusted folder becomes a second project card and focus returns to 创建项目", () => js(() => {
      const cards = [...document.querySelectorAll("[data-project-card]")];
      return cards.length === 2 && cards[0].querySelector(".project-card-name")?.textContent === "zeta-project" &&
        document.querySelector(".project-tab")?.textContent.replace(/\s+/g, " ").trim() === "全部项目2" &&
        !document.querySelector(".project-modal") && document.activeElement === document.querySelector(".project-manager-create");
    }));
    const projectsAfterCreate = await js(async () => (await window.piBrowser.projects.list()));
    assert.equal(projectsAfterCreate.selectedProjectId, projectsAfterCreate.projects.find((project) => project.name === "zeta-project")?.id, "the new project is selected");

    // Sort: 7 radio options; 名称首字母正序 reorders; the menu marks the current choice and Esc returns focus.
    await click(".project-sort-trigger");
    await until("the sort menu opens with Tabbit's label and seven options", () => js(() => {
      const menu = document.querySelector(".project-sort-menu");
      return Boolean(menu && menu.querySelector(".project-menu-label")?.textContent === "项目排序方式" &&
        menu.querySelectorAll('[role="menuitemradio"]').length === 7 &&
        menu.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent.trim() === "默认排序" &&
        getComputedStyle(menu).borderRadius === "28px");
    }));
    await js(() => [...document.querySelectorAll('.project-sort-menu [role="menuitemradio"]')].find((item) => item.textContent.trim() === "名称首字母正序")?.click());
    await until("sorting by name orders the cards alphabetically", () => js(() => {
      const cards = [...document.querySelectorAll("[data-project-card]")].map((card) => card.querySelector(".project-card-name")?.textContent);
      return cards.join(",") === "selected-project,zeta-project" && !document.querySelector(".project-sort-menu");
    }));
    await until("the sort choice returns focus to the sort trigger", () => js(() =>
      document.activeElement === document.querySelector(".project-sort-trigger")));
    assert.equal(await js(() => window.localStorage.getItem("pibrowser-project-sort")), "name-asc", "the sort choice is persisted for the next visit");
    await click(".project-sort-trigger");
    await until("the sort menu remembers the active choice", () => js(() =>
      document.querySelector('.project-sort-menu [role="menuitemradio"][aria-checked="true"]')?.textContent.trim() === "名称首字母正序"));
    await key("Escape");
    await until("Esc closes the sort menu and restores trigger focus", () => js(() =>
      !document.querySelector(".project-sort-menu") && document.activeElement === document.querySelector(".project-sort-trigger")));

    // 项目操作 menu: 打开文件夹 / 置顶 / 移除项目 (danger), pinned section moves the card, Esc returns focus.
    const zetaActions = () => js(() => {
      const card = [...document.querySelectorAll("[data-project-card]")].find((entry) => entry.querySelector(".project-card-name")?.textContent === "zeta-project");
      return card?.querySelector('[aria-label^="项目操作"]')?.getAttribute("data-project-menu-for") ?? null;
    });
    const zetaId = await zetaActions();
    await click(`[data-project-menu-for="${zetaId}"]`);
    await until("项目操作 opens Tabbit's three-row glass menu", () => js(() => {
      const menu = document.querySelector(".project-card-menu");
      const items = [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])];
      return Boolean(menu && items.length === 3 && items[0].textContent.trim() === "打开文件夹" && items[1].textContent.trim() === "置顶" &&
        items[2].textContent.trim() === "移除项目" && items[2].classList.contains("danger") &&
        getComputedStyle(menu).borderRadius === "28px" && Math.round(menu.getBoundingClientRect().width) === 120);
    }));
    await js(() => [...document.querySelectorAll('.project-card-menu [role="menuitem"]')].find((item) => item.textContent.trim() === "置顶")?.click());
    await until("pinning moves the card under Tabbit's 置顶项目 heading", () => js(() => {
      const heading = document.querySelector(".project-section-title");
      const cards = [...document.querySelectorAll("[data-project-card]")];
      return Boolean(heading?.textContent === "置顶项目" && cards.length === 2 && cards[0].querySelector(".project-card-name")?.textContent === "zeta-project" &&
        document.querySelector('.project-manager-sections section[aria-label="未置顶项目"]')?.querySelectorAll("[data-project-card]").length === 1);
    }));
    await click(`[data-project-menu-for="${zetaId}"]`);
    await until("a pinned project's menu offers 取消置顶", () => js(() =>
      [...document.querySelectorAll('.project-card-menu [role="menuitem"]')].some((item) => item.textContent.trim() === "取消置顶")));
    const heldRestore = await js(() => {
      const frame = window.requestAnimationFrame;
      const callbacks = [];
      // A delayed frame from unpinning must not steal focus from the next menu or dialog.
      window.requestAnimationFrame = (callback) => { callbacks.push(callback); return 0; };
      try {
        [...document.querySelectorAll('.project-card-menu [role="menuitem"]')].find((item) => item.textContent.trim() === "取消置顶").click();
      } finally {
        window.requestAnimationFrame = frame;
      }
      window.__piBrowserFlushProjectFocus = () => {
        delete window.__piBrowserFlushProjectFocus;
        for (const callback of callbacks) callback(performance.now());
      };
      return callbacks.length;
    });
    assert(heldRestore > 0, "unpinning schedules focus restoration after the card moves");
    await until("unpinning removes the pinned section", () => js(() => !document.querySelector(".project-section-title") && document.querySelectorAll("[data-project-card]").length === 2));

    // 移除项目: confirmation modal (safe option focused), Esc keeps the card, confirm hides it.
    await click(`[data-project-menu-for="${zetaId}"]`);
    await until("the card menu reopens for removal", () => js(() => Boolean(document.querySelector('.project-card-menu [role="menuitem"]'))));
    assert(await js(() => {
      const item = document.querySelector('.project-card-menu [role="menuitem"].danger');
      if (!item) return false;
      item.click();
      return true;
    }), "the re-opened card menu can request removal");
    await until("removing a project asks for confirmation first", () => js(() => {
      const modal = document.querySelector(".project-modal");
      return Boolean(modal && modal.querySelector("h2")?.textContent === "移除 zeta-project？" &&
        modal.textContent.includes("电脑上的文件和已有任务都会保留") &&
        document.activeElement === modal.querySelector(".project-modal-cancel") &&
        modal.querySelector(".project-modal-confirm")?.textContent.trim() === "移除项目");
    })).catch(async (error) => {
      const state = await js(() => ({
        dialog: document.querySelector(".project-modal h2")?.textContent,
        menuOpen: Boolean(document.querySelector(".project-card-menu")),
      }));
      throw new Error(error.message + "; project UI state: " + JSON.stringify(state), { cause: error });
    });
    assert(await js(() => {
      window.__piBrowserFlushProjectFocus();
      return document.activeElement === document.querySelector(".project-modal-cancel");
    }), "unpinning's delayed focus restore leaves the removal dialog focused");
    await key("Escape");
    await until("Esc cancels the removal and returns focus to the card's 项目操作 trigger", () => js((id) =>
      !document.querySelector(".project-modal") && document.querySelectorAll("[data-project-card]").length === 2 &&
      document.activeElement === document.querySelector(`[data-project-menu-for="${CSS.escape(id)}"]`), zetaId));
    await click(`[data-project-menu-for="${zetaId}"]`);
    await until("the card menu reopens to remove again", () => js(() => Boolean(document.querySelector('.project-card-menu [role="menuitem"]'))));
    await js(() => [...document.querySelectorAll('.project-card-menu [role="menuitem"]')].find((item) => item.textContent.trim() === "移除项目")?.click());
    await until("the removal confirmation is ready to confirm", () => js(() => Boolean(document.querySelector(".project-modal .project-modal-confirm.danger"))));
    await click(".project-modal-confirm");
    await until("confirming hides the project and clears the default selection", async () => {
      const saved = await readFile(projectsFile, "utf8").then((raw) => JSON.parse(raw)).catch(() => null);
      return Boolean(saved && saved.selectedProjectId === null && saved.projects.filter((project) => !project.removed).length === 1 &&
        await js(() => document.querySelectorAll("[data-project-card]").length === 1 &&
          document.querySelector(".project-tab")?.textContent.replace(/\s+/g, " ").trim() === "全部项目1" &&
          document.activeElement === document.querySelector(".project-manager-head h1")));
    });

    // 在 selected-project 中新建本地任务: selects the project, opens a new-tab draft whose own sticky
    // mode is local — the window default mode stays as it was (set to chat first to prove it).
    await js(() => window.piBrowser.agent.setMode("chat"));
    await click('[aria-label="在 selected-project 中新建本地任务"]');
    await until("the card's new-task button opens a local new-tab draft bound to the project", () => js(() => {
      const panel = document.querySelector(".agent-panel.new-tab.empty.local");
      const activeMode = document.querySelector('.agent-panel.new-tab .mode-pills button[aria-pressed="true"]');
      const projectTrigger = document.querySelector(".agent-panel.new-tab .project-switcher .settings-select-trigger");
      // The manager stays mounted with its tab (a workbench page is retained, hidden); what matters
      // is that its cards are no longer the visible surface.
      const card = document.querySelector('[data-project-card]');
      return Boolean(panel && activeMode?.getAttribute("aria-label") === "本地" && projectTrigger?.textContent === "selected-project" &&
        (!card || Boolean(card.closest("[hidden]"))));
    }));
    assert.equal(await js(() => window.piBrowser.agent.mode()), "chat", "新建本地任务 binds the draft's sticky mode without changing the window default mode");
    const tabsAfter = await js(async () => (await window.piBrowser.tabs.list()).map((tab) => tab.id));
    assert.equal(tabsAfter.length, tabsBefore.length + 2, "管理项目 and 新建本地任务 each opened one tab");
    for (const id of tabsAfter.filter((id) => !tabsBefore.includes(id))) await js((id) => window.piBrowser.tabs.close(id), id);
    await js((id) => window.piBrowser.tabs.close(id), trailingTab.id);
    await js((id) => window.piBrowser.tabs.activate(id), originTabId);
    await until("closing the manager tabs returns to the original new-tab surface", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab.empty"))));
    // Closing the extra tabs must not leave the shell webContents unfocused for the sections below.
    if (!window.isFocused()) {
      // macOS can give the key window back to another app after the native folder-picker stub.
      app.focus({ steal: true });
      window.focus();
      await until("the project test window is key again", () => window.isFocused());
    }
    window.webContents.focus();
    await until("the shell keeps keyboard focus after closing the manager tabs", () => js(() => document.hasFocus()));
    // ---- The right-hand AI panel on an ordinary tab (the user's 右侧 AI 面板 case) ----
    const sidebarTabsBefore = await js(async () => (await window.piBrowser.tabs.list()).map((tab) => tab.id));
    // Tabbit's panel behaves the same on the default tab and on an ordinary tab, so the sidebar
    // picker has to match the new-tab surface: the same 36px row flush with the card, the same
    // dialog clamped to the panel width minus Tabbit's 24px, 管理项目 opening a new foreground tab
    // right after the opener and closing the menu, 创建项目 keeping the menu open behind the native
    // folder picker and closing it when the flow ends.
    const panelVisibleBefore = await js(async () => (await window.piBrowser.shell.layout()).panelVisible);
    const panelTab = await js(() => window.piBrowser.tabs.create("data:text/html,<title>面板项目条</title><p>page</p>"));
    await js(async () => { if (!(await window.piBrowser.shell.layout()).panelVisible) await window.piBrowser.shell.togglePanel(false); });
    await until("the right AI panel is visible on the ordinary tab", () => js(() =>
      !document.getElementById("agent-sidebar").hidden && Boolean(document.querySelector(".agent-panel:not(.new-tab) .agent-input"))));
    await click('.agent-panel:not(.new-tab) .mode-pills button[aria-label="本地"]');
    const sidebarTrigger = ".agent-panel:not(.new-tab) .project-switcher .settings-select-trigger";
    await until("local mode reveals the sidebar project strip", () => js((trigger) => {
      const button = document.querySelector(trigger);
      return Boolean(button && button.offsetParent !== null && !button.disabled);
    }, sidebarTrigger));
    assert(await js((trigger) => {
      const card = document.querySelector(".agent-panel:not(.new-tab) .agent-input");
      const row = card?.querySelector(":scope > .composer-project-row");
      const button = row?.querySelector(".project-switcher .settings-select-trigger");
      if (!card || !row || !button) return false;
      const cardRect = card.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      const buttonRect = button.getBoundingClientRect();
      return !row.querySelector(".composer-project-env") && Math.round(buttonRect.height) === 24 &&
        Math.round(rowRect.height) === 36 && Math.round(rowRect.left - cardRect.left) === 0 &&
        Math.round(rowRect.top - cardRect.top) === 0 && Math.round(buttonRect.left - cardRect.left) === 6;
    }, sidebarTrigger), "the sidebar project strip is the card's 36px top row, flush with its edges, with the pill 6px from the card edge");
    await click(sidebarTrigger);
    await until("the sidebar project dialog opens with focus in the 搜索项目 pill", () => js((trigger) => {
      const menu = document.querySelector(".agent-panel:not(.new-tab) .project-switcher .settings-select-menu");
      return Boolean(menu && document.activeElement === menu.querySelector(".settings-select-search input"));
    }, sidebarTrigger));
    const sidebarGeometry = await js(() => {
      const menu = document.querySelector(".agent-panel:not(.new-tab) .project-switcher .settings-select-menu");
      const panel = document.querySelector(".sidebar");
      const row = menu.querySelector('.settings-select-option[role="option"]');
      const footers = [...menu.querySelectorAll(".settings-select-footer button")];
      const menuRect = menu.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      return {
        panelContentWidth: panel.clientWidth,
        menu: [Math.round(menuRect.width), Math.round(menuRect.height)],
        radius: getComputedStyle(menu).borderRadius,
        row: [Math.round(row.getBoundingClientRect().width), Math.round(row.getBoundingClientRect().height)],
        headingOutsideList: Boolean(menu.querySelector(":scope > .settings-select-group-label")) && !menu.querySelector(".settings-select-list .settings-select-group-label"),
        footerRowGapPx: Math.round((footers[1].getBoundingClientRect().top - footers[0].getBoundingClientRect().bottom) * 10) / 10,
        insidePanel: menuRect.left >= panelRect.left - 0.5 && menuRect.right <= panelRect.right + 0.5,
      };
    });
    assert.equal(sidebarGeometry.radius, "28px", `the sidebar dialog keeps Tabbit's 28px radius: ${JSON.stringify(sidebarGeometry)}`);
    assert.equal(sidebarGeometry.headingOutsideList, true, `最近项目 sits above the sidebar scroll box: ${JSON.stringify(sidebarGeometry)}`);
    assert.equal(sidebarGeometry.footerRowGapPx, 6, `the sidebar footer rows sit 6px apart: ${JSON.stringify(sidebarGeometry)}`);
    assert.equal(sidebarGeometry.menu[0], Math.min(304, sidebarGeometry.panelContentWidth - 24), `the sidebar dialog clamps to the panel width minus Tabbit's 24px: ${JSON.stringify(sidebarGeometry)}`);
    assert.deepEqual(sidebarGeometry.row, [sidebarGeometry.menu[0] - 8, 32], `sidebar rows keep Tabbit's single-line shape: ${JSON.stringify(sidebarGeometry)}`);
    assert(sidebarGeometry.insidePanel, `the sidebar dialog stays inside the panel: ${JSON.stringify(sidebarGeometry)}`);
    // 管理项目: a new foreground tab right after the opener, and the menu closes.
    const sidebarOrigin = await js(async () => (await window.piBrowser.tabs.list()).find((tab) => tab.active)?.id);
    await js(() => [...document.querySelectorAll(".agent-panel:not(.new-tab) .project-switcher .settings-select-menu button")].find((button) => button.textContent.trim() === "管理项目")?.click());
    await until("管理项目 opens the 我的项目 page from the sidebar", () => js(() => document.querySelector(".project-manager-head h1")?.textContent === "我的项目"));
    assert(await js(() => document.getElementById("agent-sidebar")?.dataset.panelVisible === "true" &&
      document.querySelector(".agent-panel:not(.new-tab) .agent-page-title")?.textContent === "我的项目"),
    "the right AI panel stays open on the project page and attaches the current workbench page");
    assert(await js(() => {
      const create = document.querySelector(".project-manager-create")?.getBoundingClientRect();
      const panel = document.querySelector(".agent-panel:not(.new-tab)")?.getBoundingClientRect();
      return Boolean(create && panel && create.right <= panel.left);
    }), "the project create action stays inside the workbench column instead of under the right AI panel");
    for (const width of [280, 360, 560]) {
      await js((nextWidth) => window.piBrowser.shell.setPanelWidth(nextWidth), width);
      await until(`the workbench AI panel is ${width}px wide`, () => js(async (nextWidth) =>
        (await window.piBrowser.shell.layout()).panelSidebarWidth === nextWidth, width));
      assert(await js((nextWidth) => {
        const panel = document.querySelector(".agent-panel:not(.new-tab)");
        const sessionBar = panel.querySelector(".session-bar");
        const composer = panel.querySelector(".agent-input");
        return Math.round(panel.getBoundingClientRect().width) === nextWidth &&
          getComputedStyle(sessionBar).display === (nextWidth === 280 ? "grid" : "flex") &&
          panel.scrollWidth <= panel.clientWidth + 1 && composer.scrollWidth <= composer.clientWidth + 1;
      }, width), `the ${width}px workbench AI panel uses its own responsive container without horizontal overflow`);
    }
    await js(() => window.piBrowser.shell.setPanelWidth(360));
    assert.equal(await js(async (originId) => {
      const list = await window.piBrowser.tabs.list();
      return list.findIndex((tab) => tab.active) - list.findIndex((tab) => tab.id === originId);
    }, sidebarOrigin), 1, "the sidebar's 管理项目 opens its tab right after the tab it was opened from");
    const workbenchPanelRoute = await js(async () => ({
      id: (await window.piBrowser.tabs.list()).find((tab) => tab.active)?.id,
      count: (await window.piBrowser.tabs.list()).length,
    }));
    await click(".project-manager-page .sidebar-toggle");
    await until("the workbench navigation column is ready", () => js(() => Boolean(document.querySelector(".history-column"))));
    await click(".history-nav-item:nth-child(2)");
    await until("the workbench route keeps the right AI panel and tab identity", () => js(async (route) => {
      const tabs = await window.piBrowser.tabs.list();
      return tabs.length === route.count && tabs.find((tab) => tab.active)?.id === route.id &&
        tabs.find((tab) => tab.active)?.internalPage === "scheduled-tasks" &&
        document.getElementById("agent-sidebar")?.dataset.panelVisible === "true" &&
        document.querySelector(".agent-panel:not(.new-tab) .agent-page-title")?.textContent === "定时任务";
    }, workbenchPanelRoute));
    await click('.agent-panel:not(.new-tab) .agent-head button[aria-label="历史会话"]');
    await until("the right panel keeps its own history popover", () => js(() => Boolean(document.querySelector(".history-overlay")) &&
      !document.querySelector(".history-overlay .history-nav") && !document.querySelector(".history-column")));
    await js(() => document.querySelector(".history-backdrop").click());
    await until("the right history popover closes", () => js(() => !document.querySelector(".history-overlay")));
    await click(".schedule-page .sidebar-toggle");
    await until("the workbench navigation column reopens", () => js(() => Boolean(document.querySelector(".history-column"))));
    await click(".history-nav-item:last-child");
    await until("the project route returns without replacing the right AI panel", () => js(async (route) => {
      const tabs = await window.piBrowser.tabs.list();
      return tabs.length === route.count && tabs.find((tab) => tab.active)?.id === route.id &&
        tabs.find((tab) => tab.active)?.internalPage === "projects" &&
        document.querySelector(".agent-panel:not(.new-tab) .agent-page-title")?.textContent === "我的项目";
    }, workbenchPanelRoute));
    await js(async () => {
      const tab = (await window.piBrowser.tabs.list()).find((entry) => entry.internalPage === "projects");
      if (tab) await window.piBrowser.tabs.close(tab.id);
    });
    await js((id) => window.piBrowser.tabs.activate(id), sidebarOrigin);
    await until("the ordinary tab is active again with its project menu closed", () => js((trigger) =>
      Boolean(document.querySelector(trigger)) && !document.querySelector(".agent-panel:not(.new-tab) .project-switcher .settings-select-menu"), sidebarTrigger));
    // 创建项目: the menu stays open behind the native picker and closes when the flow ends.
    let sidebarMenuWhilePicking = null;
    dialog.showOpenDialog = async () => {
      sidebarMenuWhilePicking = await js(() => Boolean(document.querySelector(".agent-panel:not(.new-tab) .project-switcher .settings-select-menu")));
      return { canceled: true, filePaths: [] };
    };
    await click(sidebarTrigger);
    await js(() => [...document.querySelectorAll(".agent-panel:not(.new-tab) .project-switcher .settings-select-menu button")].find((button) => button.textContent.trim() === "创建项目")?.click());
    await until("the sidebar's 创建项目 settles after a cancelled picker", () => js((trigger) =>
      !document.querySelector(trigger)?.disabled && !document.querySelector(".project-modal") &&
      !document.querySelector(".agent-panel:not(.new-tab) .project-switcher .settings-select-menu"), sidebarTrigger));
    assert.equal(sidebarMenuWhilePicking, true, "创建项目 keeps the sidebar dialog open while the native folder picker is up");
    // Leave the shell exactly as this section found it: the same tabs, the same panel state and the
    // keyboard focus back on the shell (later sections assert focus-sensitive behaviour).
    await js((id) => window.piBrowser.tabs.close(id), panelTab.id);
    await js(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const sidebarTabsAfter = await js(async () => (await window.piBrowser.tabs.list()).map((tab) => tab.id));
    for (const id of sidebarTabsAfter.filter((id) => !sidebarTabsBefore.includes(id))) await js((id) => window.piBrowser.tabs.close(id), id);
    await js((id) => window.piBrowser.tabs.activate(id), originTabId);
    if (await js(async () => (await window.piBrowser.shell.layout()).panelVisible) !== panelVisibleBefore) await js(() => window.piBrowser.shell.togglePanel(false));
    await until("closing the panel tab returns to the original new-tab surface", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab.empty"))));
    await js(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    window.webContents.focus();
    await until("the shell keeps keyboard focus after the sidebar project checks", () => js(() => document.hasFocus()));
  } finally {
    dialog.showOpenDialog = originalShowOpenDialog;
    nativeTheme.themeSource = originalTheme;
    await js(() => window.piBrowser.agent.setMode("chat")).catch(() => {});
  }
  await until("chat mode hides the project strip while keeping the picker mounted", () => js((trigger) => {
    const button = document.querySelector(trigger);
    return Boolean(button && button.offsetParent === null);
  }, trigger));
  console.log("PASS: project picker cancel/persist/focus, id-only prompt binding and non-destructive project switching");
}

async function verifyNewTabWindow(window, js) {
  await js(() => window.piBrowser.tabs.create());
  await until("a new tab starts a fresh full-page conversation", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab.empty"))));
  const vertical = Menu.getApplicationMenu().items.find((item) => item.label === "查看").submenu.items.find((item) => item.label === "显示垂直标签页");
  if (vertical.checked) vertical.click();
  nativeTheme.themeSource = "dark";
  window.setContentSize(1280, 800);
  await until("full new-tab window ready", () => js(() => matchMedia("(prefers-color-scheme: dark)").matches &&
    Boolean(document.querySelector(".agent-panel.new-tab.empty") && document.querySelector(".top-tabs-slot"))));
  // B-045: the empty new-tab card follows Tabbit's 824x120 glass geometry (dark: rgb(89 89 89 / 35%),
  // 60px backdrop blur, half-pixel inset rim; 32px toolbar controls inside the 56px bar).
  const emptyCard = await js(() => {
    const panel = document.querySelector(".agent-panel.new-tab.empty");
    const input = panel.querySelector(".agent-input");
    const bar = panel.querySelector(".agent-bar");
    const trigger = panel.querySelector(".model-switcher .settings-select-trigger");
    // Local mode adds the project strip as the card's top row (Tabbit 2.2.29.0): 32px over the
    // 120px editor + toolbar body the chat-mode card shows.
    const strip = panel.querySelector(".composer-project-row");
    const rect = input.getBoundingClientRect();
    const style = getComputedStyle(input);
    return {
      size: [Math.round(rect.width), Math.round(rect.height)],
      strip: strip && getComputedStyle(strip).display !== "none" ? Math.round(strip.getBoundingClientRect().height) : 0,
      radius: style.borderRadius,
      border: style.borderTopWidth,
      background: style.backgroundColor,
      backdrop: style.backdropFilter,
      shadow: style.boxShadow,
      bar: Math.round(bar.getBoundingClientRect().height),
      trigger: Math.round(trigger.getBoundingClientRect().height),
    };
  });
  assert.deepEqual(emptyCard.size, [824, 120 + emptyCard.strip], `empty new-tab card keeps Tabbit's 824x120 geometry under the project strip: ${JSON.stringify(emptyCard)}`);
  assert.ok(emptyCard.strip === 0 || emptyCard.strip === 36, `the project strip adds Tabbit's 36px task bar when local mode shows it: ${JSON.stringify(emptyCard)}`);
  assert.equal(emptyCard.radius, "20px", `empty new-tab card keeps Tabbit 2.2.28.0's 20px radius: ${JSON.stringify(emptyCard)}`);
  assert.equal(emptyCard.border, "0px", `empty new-tab card drops the 1px border: ${JSON.stringify(emptyCard)}`);
  assert.equal(emptyCard.background, "rgba(89, 89, 89, 0.35)", `dark glass fill matches Tabbit: ${JSON.stringify(emptyCard)}`);
  assert.match(emptyCard.backdrop, /blur\(60px\).*saturate\(1/, `dark backdrop blur matches Tabbit: ${JSON.stringify(emptyCard)}`);
  assert.match(emptyCard.shadow, /rgba\(255, 255, 255, 0\.2\) 0px 0\.5px 0px 0px inset.*rgba\(255, 255, 255, 0\.08\) 0px -0\.5px 0px 0px inset/,
    `dark inset rim matches Tabbit: ${JSON.stringify(emptyCard)}`);
  assert.deepEqual([emptyCard.bar, emptyCard.trigger], [56, 32], `empty toolbar keeps 32px controls inside 56px: ${JSON.stringify(emptyCard)}`);
  assert(await js(() => {
    const panel = document.querySelector(".agent-panel.new-tab.empty");
    const style = (selector) => { const cs = getComputedStyle(panel.querySelector(selector)); return { color: cs.color, background: cs.backgroundColor, shadow: cs.boxShadow }; };
    const reference = style(".session-reference");
    const activeMode = style('.mode-pills button[aria-pressed="true"]');
    const idleMode = style('.mode-pills button[aria-pressed="false"]');
    const model = style(".model-switcher .settings-select-trigger");
    return reference.color === "rgba(255, 255, 255, 0.75)" &&
      /rgba\(255, 255, 255, 0\.17\) 0px 0px 0px 0\.5px inset/.test(reference.shadow) &&
      activeMode.color === "rgba(255, 255, 255, 0.75)" && activeMode.background === "rgba(0, 0, 0, 0)" &&
      idleMode.color === "rgba(255, 255, 255, 0.45)" && model.color === "rgba(255, 255, 255, 0.6)";
  }), "the new-tab composer toolbar follows Tabbit's neutral control colors");
  const rolling = await js(() => {
    const wrapper = document.querySelector(".agent-panel.new-tab.empty .composer-placeholder-cycle");
    const layer = wrapper?.querySelector(":scope > .in");
    if (!wrapper || !layer) return null;
    const style = getComputedStyle(wrapper);
    return {
      text: layer.textContent,
      ariaHidden: wrapper.getAttribute("aria-hidden"),
      pointerEvents: style.pointerEvents,
      userSelect: style.userSelect,
      overflow: style.overflow,
      display: style.display,
      motion: !matchMedia("(prefers-reduced-motion: reduce)").matches,
    };
  });
  assert.ok(rolling, "the empty new-tab placeholder rolls through its texts instead of showing one fixed line");
  assert.deepEqual([rolling.ariaHidden, rolling.pointerEvents, rolling.userSelect, rolling.overflow, rolling.display], ["true", "none", "none", "hidden", "grid"],
    `the rolling placeholder stays decorative, unselectable and clipped to one line: ${JSON.stringify(rolling)}`);
  // The roll only advances while the window is visible, so an occluded window is a skip rather than
  // a red run; a visible window that never rolls is a real failure.
  const outcome = await js((first) => new Promise((resolve) => {
    const deadline = Date.now() + 6000;
    const poll = () => {
      if (document.visibilityState !== "visible") return resolve("hidden");
      const layer = document.querySelector(".agent-panel.new-tab.empty .composer-placeholder-cycle > .in");
      if (layer && layer.textContent !== first) return resolve("rolled");
      if (Date.now() > deadline) return resolve("timeout");
      setTimeout(poll, 30);
    };
    poll();
  }), rolling.text);
  if (outcome === "rolled") {
    await new Promise((resolve) => setTimeout(resolve, 700));
    const rolled = await js(() => [...document.querySelectorAll(".agent-panel.new-tab.empty .composer-placeholder-cycle > span")].map((layer) => {
      const style = getComputedStyle(layer);
      return {
        cls: layer.className,
        text: layer.textContent,
        animation: style.animationName,
        opacity: style.opacity,
        translateY: style.transform === "none" ? 0 : new DOMMatrixReadOnly(style.transform).m42,
        height: Math.round(layer.getBoundingClientRect().height),
      };
    }));
    const incoming = rolled.find((layer) => layer.cls === "in");
    const outgoing = rolled.find((layer) => layer.cls === "out");
    assert.ok(incoming && outgoing, `the roll keeps the outgoing line beside the incoming one: ${JSON.stringify(rolled)}`);
    assert.notEqual(incoming.text, rolling.text, "the visible placeholder text changed on its own");
    assert.equal(outgoing.text, rolling.text, "the line that leaves is the one that was showing");
    assert.equal(incoming.opacity, "1", `the incoming line ends fully visible: ${JSON.stringify(incoming)}`);
    assert.equal(outgoing.opacity, "0", `the outgoing line ends invisible: ${JSON.stringify(outgoing)}`);
    if (rolling.motion) {
      assert.deepEqual([incoming.animation, outgoing.animation], ["placeholder-roll-in", "placeholder-roll-out"],
        `each line runs its half of the roll: ${JSON.stringify(rolled)}`);
      assert.equal(incoming.translateY, 0, `the incoming line settles in place: ${JSON.stringify(incoming)}`);
      assert.equal(outgoing.translateY, -outgoing.height, `the outgoing line rests one line above: ${JSON.stringify(outgoing)}`);
    } else {
      assert.deepEqual([incoming.animation, outgoing.animation], ["none", "none"],
        `reduced motion swaps the text without animating: ${JSON.stringify(rolled)}`);
      assert.deepEqual([incoming.translateY, outgoing.translateY], [0, 0], `reduced motion moves nothing: ${JSON.stringify(rolled)}`);
    }
    console.log("PASS: the empty new-tab placeholder rolls to its next text, the outgoing line leaving upward");
  } else if (outcome === "hidden") {
    console.log("SKIP: the placeholder roll needs a visible window; its structural contract still holds");
  } else {
    assert.fail(`the placeholder did not roll to its next text within 6s while visible: ${JSON.stringify(rolling)}`);
  }
  await writeWindowCapture(join(tmpdir(), "pibrowser-new-tab-window-dark.png"), window);
  window.setContentSize(640, 600);
  await until("narrow new-tab composer stays within the window", () => js(() => {
    const composer = document.querySelector(".agent-panel.new-tab.empty .agent-input");
    const strip = composer.querySelector(".composer-project-row");
    const stripHeight = strip && getComputedStyle(strip).display !== "none" ? Math.round(strip.getBoundingClientRect().height) : 0;
    const rect = composer.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth && composer.scrollWidth <= composer.clientWidth &&
      Math.round(rect.height) === 120 + stripHeight && document.documentElement.scrollWidth === innerWidth;
  }));
  await writeWindowCapture(join(tmpdir(), "pibrowser-new-tab-window-narrow-dark.png"), window);
  console.log("PASS: new tab full-window and narrow layouts keep one composer without overflow");
  await verifyNewTabMark(window, js);
  await verifyNewTabComposerActions(window, js);
  // B-043: the reference picker opens against the input card inside the clipped surface; its first
  // row stays reachable and its box never crosses the surface bounds. Runs after the idle-mark
  // checks, which end on the first press settling the mark, and before the tab navigates away.
  await js(() => document.querySelector(".agent-panel.new-tab.empty .session-reference").click());
  await until("new-tab reference picker opens", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab.empty .tab-picker"))));
  // B-061: Tabbit's reference surface extends 4px past the input card's end edge (828 vs 824 on
  // a wide window). The picker/card delta is card-width independent, so the narrow window this
  // scenario runs in verifies the same contract.
  assert.deepEqual(await js(() => {
    const picker = document.querySelector(".agent-panel.new-tab.empty .tab-picker");
    const card = document.querySelector(".agent-panel.new-tab.empty .agent-input").getBoundingClientRect();
    const rect = picker.getBoundingClientRect();
    return [Math.round(rect.width - card.width), Math.round(rect.left - card.left), getComputedStyle(picker).borderRadius];
  }), [4, 0, "20px"], "the new-tab reference picker keeps Tabbit's card+4px width and 20px radius");
  assert.deepEqual(await js(() => {
    const input = document.querySelector(".tab-picker-search input");
    return [document.activeElement === input, getComputedStyle(input).outlineStyle, getComputedStyle(input.parentElement).outlineStyle];
  }), [true, "none", "none"], "reference search is ready to type with the Tabbit search pill styling");
  assert.deepEqual(await js(() => {
    const button = document.querySelector(".session-reference");
    const style = getComputedStyle(document.querySelector(".tab-picker"));
    return [button.ariaExpanded, button.ariaLabel, button.querySelector("svg")?.getBoundingClientRect().width, style.backgroundColor, style.backdropFilter];
  }), ["true", "关闭引用面板", 16, "rgb(40, 40, 40)", "none"], "the reference menu has a close icon and an opaque dark surface");
  const picker = await js(() => {
    const element = document.querySelector(".agent-panel.new-tab.empty .tab-picker");
    const surface = element.closest(".sidebar").getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    const first = element.querySelector("[data-reference-option]")?.getBoundingClientRect() ?? element.querySelector("button").getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, surfaceTop: surface.top, surfaceBottom: surface.bottom, innerWidth, firstTop: first.top, firstHeight: first.height };
  });
  assert(picker.top >= picker.surfaceTop && picker.bottom <= picker.surfaceBottom && picker.left >= 0 && picker.right <= picker.innerWidth &&
    picker.firstHeight > 0 && picker.firstTop >= picker.top && picker.firstTop < picker.bottom,
  `new-tab reference picker stays inside the surface with its first row visible: ${JSON.stringify(picker)}`);
  const referenceButton = await js(() => {
    const rect = document.querySelector(".session-reference").getBoundingClientRect();
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
  });
  window.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...referenceButton });
  window.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...referenceButton });
  await until("clicking the close icon restores the reference button", () => js(() =>
    !document.querySelector(".tab-picker") && document.querySelector(".session-reference .bar-at")?.textContent === "@"));
  await js(() => document.querySelector(".session-reference").click());
  await until("new-tab reference picker reopens", () => js(() => Boolean(document.querySelector(".tab-picker"))));
  await js(() => document.querySelector(".tab-picker").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
  await until("Escape closes the new-tab reference picker", () => js(() => !document.querySelector(".tab-picker")));
  console.log("PASS: reference picker swaps @ with the close icon and paints an opaque surface");
  await verifyNewTabSuggestions(window, js);
  if (process.env.PI_BROWSER_VERIFY_LIVE_BING === "1") await verifyLiveBingSuggestions(js);
}

/** CI macOS runners report `prefers-reduced-motion: reduce`, which switches the idle animation off;
 * the mark checks need it, so emulate the default preference for this section only. */
async function verifyNewTabMark(window, js) {
  const reduced = await js(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  const debuggerClient = window.webContents.debugger;
  const motion = [{ name: "prefers-reduced-motion", value: "no-preference" }];
  if (reduced) {
    debuggerClient.attach("1.3");
    await debuggerClient.sendCommand("Emulation.setEmulatedMedia", { features: motion });
  }
  try {
    await verifyNewTabMarkMotion(js);
  } finally {
    if (reduced) {
      await debuggerClient.sendCommand("Emulation.setEmulatedMedia", { features: [] });
      debuggerClient.detach();
    }
  }
}

/** The idle mark is a bare logo that hops and turns, then eases back to rest on the first key press. */
async function verifyNewTabMarkMotion(js) {
  const mark = () => js(() => {
    const mark = document.querySelector(".agent-panel.new-tab.empty .new-tab-mark");
    const logo = mark.querySelector("img");
    const style = getComputedStyle(logo);
    return { glow: getComputedStyle(mark, "::before").content, shadow: style.filter, animation: style.animationName, transform: style.transform };
  });
  const pose = async () => (await mark()).transform;
  const idle = await mark();
  assert.equal(idle.glow, "none", "the idle mark has no glow behind it");
  assert.equal(idle.shadow, "none", "the idle mark is the bare logo without a shadow");
  assert.equal(idle.animation, "mark-play", "the idle mark hops and turns");
  await until("the idle mark moves", async () => (await pose()) !== idle.transform);
  await js(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true })));
  await until("the first key stops the idle animation", async () => (await mark()).animation === "none");
  assert.match(await pose(), /^matrix\(/, "the mark keeps its pose in flight while it starts back to rest");
  await until("the mark eases back to its original position", async () => (await pose()) === "none");
  // The panel is one instance across tabs, so the next new tab must play the idle animation again.
  await js(() => window.piBrowser.tabs.create());
  await until("another new tab plays the idle animation again", async () => (await mark()).animation === "mark-play");
  console.log("PASS: the new-tab mark is bare, hops and turns while idle, and settles on the first key of its tab");
}

async function verifyLiveBingSuggestions(js) {
  await js(() => window.piBrowser.tabs.create());
  const field = ".agent-panel.new-tab.empty .agent-input " + COMPOSER;
  await until("new tab ready for a live Bing request", () => js((field) => window.__piBrowserComposerText(field) === "" && Boolean(document.querySelector('.agent-panel.new-tab .mode-pills button[aria-label="对话"]:not(:disabled)')), field));
  const originalFetch = globalThis.fetch;
  const attempts = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith("https://api.bing.com/osjson.aspx?")) return originalFetch(url, options);
    const attempt = { userAgent: options?.headers?.["User-Agent"] };
    attempts.push(attempt);
    try {
      const response = await originalFetch(url, options);
      attempt.status = response.status;
      return response;
    } catch (error) {
      attempt.error = error.cause?.code ?? error.name;
      throw error;
    }
  };
  try {
    await js(composerSet, field, "北京天气");
    await until("live Bing returns autocomplete suggestions to the composer", () => js(() => document.querySelectorAll(".composer-suggestion").length > 0));
    console.log("PASS: live Bing suggestions render in the new-tab composer");
  } catch (error) {
    throw new Error(`${error.message}: ${JSON.stringify(attempts)}`, { cause: error });
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function verifyNewTabComposerActions(window, js) {
  const selector = ".agent-panel.new-tab .agent-input " + COMPOSER;
  const setDraft = (value) => js(composerSet, selector, value);
  const key = (key, modifiers = {}) => js((key, modifiers) => document.activeElement.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers })), key, modifiers);
  const actionLabels = () => js(() => [...document.querySelectorAll(".composer-action-label")].map((label) => label.textContent));
  const query = "你好 & Bing?";
  window.webContents.ipc.handle("shell:new-tab-search-suggest", () => []);
  await setDraft("  ");
  assert.deepEqual(await actionLabels(), [], "whitespace does not show any input actions");
  await setDraft(`${query} ${"长输入".repeat(100)}`);
  await until("a draft shows exactly two enabled actions without horizontal overflow", () => js(() => {
    const composer = document.querySelector(".agent-panel.new-tab .agent-input");
    return composer.querySelectorAll(".composer-action:enabled").length === 2 && composer.scrollWidth <= composer.clientWidth;
  }));
  assert.deepEqual(await actionLabels(), ["发送对话", "Microsoft Bing 搜索"]);
  const actionInset = await js(() => {
    const card = document.querySelector(".agent-panel.new-tab .agent-input").getBoundingClientRect();
    const menu = document.querySelector(".agent-panel.new-tab .composer-actions").getBoundingClientRect();
    return { left: Math.round(menu.left - card.left), right: Math.round(card.right - menu.right) };
  });
  assert.deepEqual(actionInset, { left: 12, right: 12 }, `the empty new-tab draft menu keeps a 12px inset inside the card: ${JSON.stringify(actionInset)}`);
  await key("ArrowDown");
  assert(await js(() => document.activeElement.matches(".composer-action:last-child")), "Down from the end of the draft selects Bing");
  await key("ArrowUp");
  assert(await js(() => document.activeElement.matches(".composer-action:first-child")), "Up selects the chat action");
  await key("Escape");
  assert.deepEqual(await actionLabels(), [], "Escape dismisses the input actions");
  assert(await js((selector) => document.activeElement.matches(selector) && window.__piBrowserComposerText(selector).length > 0, selector), "Escape returns focus and keeps the draft");

  const prompts = [];
  let promptSeq = 0;
  // Prompts resolve to a task id and finish at once (ADR 0020), so the conversation can take the next one.
  window.webContents.ipc.handle("agent:prompt", (_event, text) => {
    prompts.push(text);
    const taskId = `composer-${++promptSeq}`;
    setTimeout(() => window.webContents.send("agent:event", taskId, { kind: "done", id: promptSeq, text: "ok", sessionFile: "" }), 0);
    return taskId;
  });
  const protocol = window.contentView.children.find(isPageView(window)).webContents.session.protocol;
  const searches = [];
  protocol.handle("https", (request) => {
    searches.push(request.url);
    return new Response("<!doctype html><title>Bing fixture</title>", { headers: { "Content-Type": "text/html" } });
  });
  try {
    await setDraft(query);
    await key("Enter", { isComposing: true });
    assert.deepEqual(await actionLabels(), ["发送对话", "Microsoft Bing 搜索"], "IME confirmation does not submit the draft");
    await js(() => document.querySelector(".composer-action:first-child").click());
    await until("chat action dispatches the prompt and clears the options", async () => prompts.length === 1 && (await actionLabels()).length === 0);
    // A conversation takes one prompt at a time; wait for the stubbed task to settle before the next.
    await until("first prompt settles", () => js(() => !document.querySelector(".agent-thread")?.dataset.taskId));
    await setDraft("用回车发送");
    assert.equal(await js(() => Boolean(document.querySelector(".composer-actions"))), false,
      "a conversation's next draft opens no input actions");
    await key("Enter");
    await until("plain Enter still dispatches a prompt", () => prompts.length === 2);
    assert.deepEqual(prompts, [query, "用回车发送"]);
    assert.deepEqual(searches, [], "sending a chat does not navigate to Bing");
    // Tabbit parity (matrix N7): the hosted conversation becomes the tab's title (a session is a tab).
    await until("the tab takes the conversation's title", () => js(async (query) => {
      const active = (await window.piBrowser.tabs.list()).find((tab) => tab.active);
      return active?.title === query;
    }, query));
    // The strip's visible label follows the conversation title on the new-tab page.
    await until("the visible strip label takes the conversation's title", () => js(async (query) => {
      const label = document.querySelector(".strip-tab.active .title");
      return label?.textContent === query;
    }, query));

    for (const [draft, useShortcut] of [[query, false], ["https://example.com/path?x=1&y=2", true]]) {
      // The input actions belong to a blank new tab (2026-12-28), so each search starts on one.
      await js(() => window.piBrowser.tabs.create());
      await until("another new tab is ready", () => js(() => Boolean(document.querySelector('.agent-panel.new-tab.empty .mode-pills button[aria-label="对话"]:not(:disabled)'))));
      await setDraft(draft);
      if (useShortcut) await key("Enter", process.platform === "darwin" ? { metaKey: true } : { ctrlKey: true });
      else await js(() => document.querySelector(".composer-action:last-child").click());
      await until("Bing search navigates the active tab with the draft as a query", () => js(async (draft) => {
        const active = (await window.piBrowser.tabs.list()).find((tab) => tab.active);
        const url = URL.parse(active?.url ?? "");
        return url?.origin === "https://www.bing.com" && url.pathname === "/search" && url.searchParams.get("q") === draft &&
          !document.querySelector(".agent-panel.new-tab, .composer-actions");
      }, draft));
      await until("navigation restores the page's own title", () => js(async () => {
        const active = (await window.piBrowser.tabs.list()).find((tab) => tab.active);
        return active?.title === "Bing fixture";
      }));
    }
    await js(() => window.piBrowser.tabs.create());
    await until("another new tab is ready", () => js(() => Boolean(document.querySelector('.agent-panel.new-tab.empty .mode-pills button[aria-label="对话"]:not(:disabled)'))));
    assert.deepEqual(prompts, [query, "用回车发送"], "Bing click and shortcut do not submit a prompt");

    // A URL-like draft navigates this tab instead of becoming a task (matrix N1); the menu gains 打开网址
    // as the Enter action and the chat action loses its Enter hint.
    await setDraft("example.org/compose?q=1");
    assert.deepEqual(await actionLabels(), ["打开网址", "发送对话", "Microsoft Bing 搜索"], "a URL draft offers 打开网址 first");
    await key("ArrowDown");
    assert(await js(() => document.activeElement.matches(".composer-action:first-child")), "Down from a URL draft selects 打开网址");
    await js((selector) => document.querySelector(selector).focus(), selector);
    await key("Enter");
    await until("Enter on a URL draft navigates the active tab in place", () => js(async () => {
      const active = (await window.piBrowser.tabs.list()).find((tab) => tab.active);
      return active?.url === "https://example.org/compose?q=1" && !document.querySelector(".agent-panel.new-tab, .composer-actions");
    }));
    assert.deepEqual(prompts, [query, "用回车发送"], "Enter on a URL draft never submits a prompt");
    const titleTab = await js(() => window.piBrowser.tabs.create());
    await until("another new tab is ready", () => js(() => Boolean(document.querySelector('.agent-panel.new-tab.empty .mode-pills button[aria-label="对话"]:not(:disabled)'))));
    await until("the blank document is ready for the navigation fixture", () => js(async (id) =>
      (await window.piBrowser.tabs.list()).some((tab) => tab.id === id && tab.active && !tab.loading), titleTab.id));
    const titleContents = allWebContents.fromId(titleTab.webContentsId);
    assert(titleContents, "the conversation tab has a native view");
    // Tabbit parity (matrix N7 / B-059): a session's tab title is the first 80 characters of its
    // first prompt, with no trailing ellipsis. Hold the blank navigation open while sending.
    const longPrompt = "请阅读当前网页内容并用中文详细总结核心观点与关键论据，然后列出三条可执行的行动建议，最后说明你阅读了页面的哪些段落、是否存在信息缺漏，以及在写作风格上有哪些可以改进的地方。";
    const expectedTitle = [...longPrompt].slice(0, 80).join("");
    titleContents.emit("did-start-navigation", { url: "about:blank", isMainFrame: true, isSameDocument: false });
    await setDraft(longPrompt);
    await key("Enter");
    await until("the long first prompt settles", async () => prompts.length === 3 && await js(() => !document.querySelector(".agent-thread")?.dataset.taskId));
    const readTitle = () => js(async (id) => {
      const tab = (await window.piBrowser.tabs.list()).find((candidate) => candidate.id === id);
      const label = [...document.querySelectorAll(".strip-tab")].find((row) => row.dataset.tabId === id)?.querySelector(".title");
      return { title: tab?.title, label: label?.textContent };
    }, titleTab.id);
    const waitForTitle = async (description) => {
      let actual;
      try {
        await until(description, async () => {
          actual = await readTitle();
          return actual.title === expectedTitle && actual.label === expectedTitle;
        });
      } catch (error) {
        throw new Error(error.message + "; observed title and label: " + JSON.stringify(actual), { cause: error });
      }
    };
    await waitForTitle("the pending blank tab takes the first 80 characters without an ellipsis");
    titleContents.emit("did-navigate");
    await waitForTitle("the session title survives the blank navigation commit");
    // Leave a fresh blank new tab behind, matching the state the sections after this one expect.
    const blankTab = await js(() => window.piBrowser.tabs.create());
    await until("a blank new tab follows the title check", () => js(() => Boolean(document.querySelector('.agent-panel.new-tab.empty .mode-pills button[aria-label="对话"]:not(:disabled)'))));
    const renamed = "Renamed background conversation";
    await js((id, title) => window.piBrowser.shell.setTabTitle(id, title), titleTab.id, renamed);
    const nextTabs = await js(() => window.piBrowser.tabs.list());
    assert.equal(nextTabs.find((tab) => tab.id === titleTab.id)?.title, renamed, "a late update stays on its original tab");
    assert.equal(nextTabs.find((tab) => tab.id === blankTab.id)?.title, "新标签页", "a late update leaves the active draft's title alone");
  } finally {
    protocol.unhandle("https");
    window.webContents.ipc.removeHandler("agent:prompt");
    window.webContents.ipc.removeHandler("shell:new-tab-search-suggest");
  }
  console.log("PASS: new-tab chat and Bing actions, draft dismissal, keyboard navigation and IME safety");
}

async function verifyNewTabSuggestions(window, js) {
  const field = ".agent-input " + COMPOSER;
  const draft = "北京 & 天气";
  const terms = [`${draft}预报`, `${draft}一周`, `${draft}第3条`];
  const type = async (text, compositionEvent) => {
    if (compositionEvent) await js((field, compositionEvent) => document.querySelector(field).dispatchEvent(new CompositionEvent(compositionEvent, { bubbles: true })), field, compositionEvent);
    await js(composerSet, field, text);
  };
  const rows = () => js(() => [...document.querySelectorAll(".composer-suggestion .composer-action-query")].map((row) => row.textContent));
  const requests = [];
  const https = window.contentView.children.find(isPageView(window)).webContents.session.protocol;
  const fetch = globalThis.fetch;
  let resolveOlder;
  let requestUserAgent;
  https.handle("https", () => new Response("<!doctype html><title>Bing fixture</title>", { headers: { "Content-Type": "text/html" } }));
  globalThis.fetch = async (url, options) => {
    const target = new URL(url);
    if (target.hostname !== "api.bing.com" || target.pathname !== "/osjson.aspx") return fetch(url, options);
    const query = target.searchParams.get("query");
    requests.push(query);
    requestUserAgent = options?.headers?.["User-Agent"];
    if (!requestUserAgent || !/\(KHTML, like Gecko\) Chrome\/[\d.]+ Safari\/[\d.]+$/.test(requestUserAgent)) return new Response(null, { status: 204 });
    if (query === "旧关键词") return new Promise((resolve) => { resolveOlder = resolve; });
    if (query === "无结果") return new Response(null, { status: 204 });
    return Response.json([query, [query, terms[0], terms[0], ...terms.slice(1)]]);
  };
  try {
    await type("beij", "compositionstart");
    await new Promise((resolve) => setTimeout(resolve, 325));
    assert.deepEqual(requests, [], "IME composition must not be sent to Bing");
    await type("旧关键词", "compositionend");
    await until("committed text requests Bing suggestions", () => Boolean(resolveOlder)).catch(async (error) => {
      const state = await js(async (field) => ({ active: (await window.piBrowser.tabs.list()).find((tab) => tab.active), draft: window.__piBrowserComposerText(field), focused: document.activeElement?.matches(field) }), field);
      throw new Error(`${error.message}: ${JSON.stringify({ requests, requestUserAgent, ...state })}`);
    });
    // Both edits run inside one page evaluation. The second only re-selects and retypes because the field is
    // still focused, so the gap stays far below the suggestion debounce even on a slow runner.
    await js(async (field, first, final) => {
      await window.__piBrowserComposerSet(field, first);
      const settle = () => new Promise((resolve) => setTimeout(resolve, 40));
      document.execCommand("selectAll");
      await settle();
      document.execCommand("insertText", false, final);
      await settle();
    }, field, "北", draft);
    await until("new draft shows two distinct Bing suggestions", async () => (await rows()).length === 2);
    assert.deepEqual(requests, ["旧关键词", draft], "quick edits only send the final draft");
    assert.deepEqual(await rows(), terms.slice(0, 2), "drop the original term and duplicates and keep at most two suggestions");
    resolveOlder(Response.json(["旧关键词", ["过期的联想"]]));
    await js(() => window.piBrowser.tabs.list());
    assert.deepEqual(await rows(), terms.slice(0, 2), "a slower response cannot replace the current suggestions");

    const logo = await js(() => {
      const { x, y, width, height } = document.querySelector(".new-tab-mark img").getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    });
    const debuggerClient = window.webContents.debugger;
    debuggerClient.attach("1.3");
    try {
      const click = { ...logo, button: "left", clickCount: 1 };
      await debuggerClient.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", ...click });
      await debuggerClient.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", ...click });
    } finally {
      debuggerClient.detach();
    }
    assert(await js((field) => !document.activeElement?.matches(field), field), "clicking the logo moves focus out of the composer");
    assert.deepEqual(await rows(), terms.slice(0, 2), "the same draft keeps both suggestions after clicking the logo");

    await type("无结果");
    await until("failed suggestion request completes", () => requests.includes("无结果"));
    assert.deepEqual(await rows(), [], "results from the old draft are never shown for the new draft");
    assert.equal(await js(() => document.querySelectorAll(".composer-action").length), 2, "failed completions preserve both original actions");

    // Build a File with a real native path in the disposable profile, without touching the system clipboard.
    if (process.platform !== "win32") {
      const path = join(app.getPath("userData"), "local notes ");
      await writeFile(path, "not sent to the suggestion provider");
      await type("");
      await js(() => {
        const picker = document.createElement("input");
        picker.type = "file";
        picker.id = "verify-native-paste";
        document.body.appendChild(picker);
      });
      debuggerClient.attach("1.3");
      try {
        const { root } = await debuggerClient.sendCommand("DOM.getDocument");
        const { nodeId } = await debuggerClient.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: "#verify-native-paste" });
        await debuggerClient.sendCommand("DOM.setFileInputFiles", { nodeId, files: [path] });
      } finally {
        debuggerClient.detach();
      }
      assert.equal(await js((field) => {
        const picker = document.querySelector("#verify-native-paste");
        const data = new DataTransfer();
        data.items.add(picker.files[0]);
        picker.remove();
        document.querySelector(field).focus();
        const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
        document.querySelector(field).dispatchEvent(event);
        return event.defaultPrevented;
      }, field), true);
      await until("the entire native path is pasted", () => js((field, path) => window.__piBrowserComposerText(field) === path, field, path));
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(requests.includes(path.trim()), false, "a pasted path ending in a space stays out of Bing suggestions");
      assert.equal(await js(() => Boolean(document.querySelector(".composer-actions"))), false);
    }

    await type(draft);
    await until("suggestions appear again", async () => (await rows()).length === 2);
    await js((field) => {
      const down = () => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
      document.querySelector(field).focus();
      down();
      down();
    }, field);
    assert(await js(() => document.activeElement.matches(".composer-suggestion")), "Down can select a suggestion after the two original actions");
    debuggerClient.attach("1.3");
    try {
      const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
      await debuggerClient.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", ...enter });
      await debuggerClient.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", ...enter });
    } finally {
      debuggerClient.detach();
    }
    await until("selecting a suggestion searches for that term, not the original draft", () => js(async (term) => {
      const active = (await window.piBrowser.tabs.list()).find((tab) => tab.active);
      const url = URL.parse(active?.url ?? "");
      return url?.origin === "https://www.bing.com" && url.pathname === "/search" && url.searchParams.get("q") === term;
    }, terms[0]));
    const activeId = await js(async () => (await window.piBrowser.tabs.list()).find((tab) => tab.active).id);
    assert.deepEqual(await js((id) => window.piBrowser.shell.newTabSearchSuggest(id, "普通网页草稿"), activeId), [], "the main process does not request suggestions on ordinary pages");
  } finally {
    resolveOlder?.(Response.json([]));
    globalThis.fetch = fetch;
    https.unhandle("https");
  }
  console.log("PASS: default new-tab Bing suggestions, debounce, IME, stale responses, fallback and keyboard selection");
}

async function verifyLastTabClosesWindow(window, js) {
  const remaining = await js(async () => {
    const tabs = await window.piBrowser.tabs.list();
    const active = tabs.find((tab) => tab.active);
    if (!active) throw new Error("no active tab to close");
    await window.piBrowser.tabs.closeOthers(active.id);
    return active.id;
  });
  await until("all but the active tab are closed", () => js(async (id) => {
    const tabs = await window.piBrowser.tabs.list();
    return tabs.length === 1 && tabs[0].id === id;
  }, remaining));
  const closeTab = Menu.getApplicationMenu().items.find((item) => item.label === "文件")
    .submenu.items.find((item) => item.label === "关闭标签页");
  const tabState = () => js(async () => (await window.piBrowser.tabs.list()).map(({ id, url, active }) => ({ id, url, active })));
  const tabsBeforeQuit = await tabState();
  const oldSettings = await js(() => window.piBrowser.settings.get());
  await js(() => window.piBrowser.settings.save({ warnBeforeQuit: true }));
  const showMessageBox = dialog.showMessageBox;
  let promptCount = 0;
  let cancelPrompt;
  dialog.showMessageBox = (owner, options) => {
    assert.equal(owner, window, "the quit prompt is modal to the browser window");
    assert.match(options.message, /^退出 /);
    promptCount++;
    return new Promise((resolve) => { cancelPrompt = () => resolve({ response: options.cancelId }); });
  };
  try {
    for (const [label, requestQuit] of [["app quit", () => app.quit()], ["window close", () => window.close()], ["last tab close", () => closeTab.click()]]) {
      const expectedPromptCount = promptCount + 1;
      requestQuit();
      await until(label + " asks for confirmation", () => promptCount === expectedPromptCount);
      app.quit();
      assert.equal(promptCount, expectedPromptCount, "repeated quit requests share the pending dialog");
      cancelPrompt();
      await new Promise(setImmediate);
      assert.equal(window.isDestroyed(), false, label + " preserves the window on cancel");
      assert.deepEqual(await tabState(), tabsBeforeQuit, label + " preserves the tabs");
    }
  } finally {
    dialog.showMessageBox = showMessageBox;
  }
  await js((warnBeforeQuit) => window.piBrowser.settings.save({ warnBeforeQuit }), oldSettings.warnBeforeQuit);

  let windowAllClosed = false;
  app.once("window-all-closed", () => { windowAllClosed = true; });
  // Closing the last tab destroys the renderer; use the native action so no IPC reply is needed.
  closeTab.click();
  await until("closing the last tab follows Electron's normal application shutdown path", () =>
    windowAllClosed && window.isDestroyed() && BrowserWindow.getAllWindows().length === 0);
  if (process.platform === "darwin") {
    // The harness keeps the process alive, as it would be after a cancelled quit with no windows.
    app.emit("activate", {}, false);
    const reopened = BrowserWindow.getAllWindows()[0];
    assert.ok(reopened?.isVisible(), "Dock activation opens a browser window");
    await until("the reopened window has a tab", () => reopened.webContents.executeJavaScript(
      "window.piBrowser?.tabs.list().then((tabs) => tabs.length > 0)",
    ));
    reopened.close();
    await until("the Dock-reopened window is closed", () => reopened.isDestroyed());
  }
  app.emit("second-instance", {}, [process.execPath]);
  const relaunched = BrowserWindow.getAllWindows()[0];
  assert.ok(relaunched?.isVisible(), "relaunching without a URL recovers a browser window");
  await until("the relaunched window has a tab", () => relaunched.webContents.executeJavaScript(
    "window.piBrowser?.tabs.list().then((tabs) => tabs.length > 0)",
  ));
  relaunched.minimize();
  await until("the relaunched window is minimized", () => relaunched.isMinimized());
  app.emit("second-instance", {}, [process.execPath]);
  await until("relaunch restores the minimized browser window", () => !relaunched.isMinimized() && relaunched.isVisible());
  assert.equal(BrowserWindow.getAllWindows().length, 1, "relaunch reuses the existing window");
  relaunched.close();
  await until("the relaunched window is closed", () => relaunched.isDestroyed());
  console.log("PASS: cancelling quit preserves windows and tabs, closing the last tab triggers shutdown, and relaunch restores the browser");
}

// A page's target=_blank / window.open must become a tab beside the opener, never a second window,
// and must keep the opener link that deny-and-reopen would drop.
async function verifyPagePopups(window, js) {
  const windows = BrowserWindow.getAllWindows().length;
  const requests = [];
  const protocol = session.fromPartition("persist:pibrowser-main").protocol;
  protocol.handle("https", (request) => {
    const url = new URL(request.url);
    if (url.hostname !== "popups.example") return new Response("not found", { status: 404 });
    if (url.pathname === "/popup-target") {
      requests.push(url.href);
      const close = url.searchParams.has("close") ? "setTimeout(() => window.close(), 0);" : "";
      return new Response(`<!doctype html><meta charset=utf-8><title>Popup target</title><p id=method>${request.method}</p><script>${close}</script>`,
        { headers: { "Content-Type": "text/html" } });
    }
    return new Response(readFileSync(join(__dirname, "pages", "popups.html")),
      { headers: { "Content-Type": "text/html" } });
  });
  const tabs = () => js(() => window.piBrowser.tabs.list());
  const views = () => window.contentView.children.filter(isPageView(window));
  const activeView = async () => {
    const active = (await tabs()).find((tab) => tab.active);
    return views().find((view) => view.webContents.id === active.webContentsId);
  };
  // Runs `trigger` on the opener and waits for it to become the active tab right after the opener.
  const opened = async (label, openerId, trigger) => {
    const before = await tabs();
    await trigger();
    return until(label, async () => {
      const list = await tabs();
      const active = list.find((tab) => tab.active);
      return list.length === before.length + 1 && active?.url === "https://popups.example/popup-target" &&
        list.indexOf(active) === list.findIndex((tab) => tab.id === openerId) + 1 &&
        views().some((view) => view.webContents.id === active.webContentsId && view.getVisible());
    }).then(() => tabs());
  };
  try {
    // Creating the opener with its URL side-steps the new-tab page that owns a blank tab.
    const openerTab = await js(() => window.piBrowser.tabs.create("https://popups.example/"));
    const opener = window.contentView.children.find((view) => view.webContents?.id === openerTab.webContentsId);
    await until("opener page loaded", () => opener.webContents.executeJavaScript("Boolean(document.getElementById('post'))"));
    const openerUrl = opener.webContents.getURL();
    const shellUserAgent = await js(() => navigator.userAgent);
    assert.match(shellUserAgent, / Electron\//, "the shell keeps its Electron UA token");
    const pageUserAgent = shellUserAgent.replace(/ Electron\/\S+/, "");
    assert.equal(await opener.webContents.executeJavaScript("navigator.userAgent"), pageUserAgent, "the browser tab drops only the Electron UA token");

    const click = (id) => () => opener.webContents.executeJavaScript(`document.getElementById('${id}').click()`);
    const scripted = await opened("window.open becomes the tab after the opener", openerTab.id, click("scripted"));
    const popup = await activeView();
    assert.equal(await popup.webContents.executeJavaScript("navigator.userAgent"), pageUserAgent, "a page-opened tab exposes the same UA as its opener");
    assert.equal(await popup.webContents.executeJavaScript("window.opener?.location.href"), openerUrl, "the popup keeps its window.opener");
    assert.equal(BrowserWindow.getAllWindows().length, windows, "no second window is created");
    await popup.webContents.executeJavaScript("window.close()");
    await until("window.close() in the popup closes its tab", async () => (await tabs()).length === scripted.length - 1);

    const linked = await opened("a target=_blank link becomes the active tab after the opener", openerTab.id, click("link"));
    assert.equal(await (await activeView()).webContents.executeJavaScript("window.opener"), null, "a default (noopener) link stays noopener");
    await js((id) => window.piBrowser.tabs.close(id), linked.find((tab) => tab.active).id);

    const posted = await opened("a POST form targeting a new tab becomes a tab", openerTab.id, click("post"));
    assert.equal(await (await activeView()).webContents.executeJavaScript("document.getElementById('method').textContent"), "POST", "the POST body reaches the new tab");
    await js((id) => window.piBrowser.tabs.close(id), posted.find((tab) => tab.active).id);

    await click("blank-popup")();
    await until("a popup the opener writes into becomes the active tab", async () => (await tabs()).length === linked.length &&
      ["", "about:blank"].includes((await tabs()).find((tab) => tab.active)?.url));
    const blank = await activeView();
    assert(blank?.getVisible(), "a page-written about:blank popup shows as a page, not as the new-tab page");
    await until("the new-tab composer does not cover the popup", () => js(() => !document.getElementById("agent-sidebar").classList.contains("new-tab-surface")));
    assert.equal(await blank.webContents.executeJavaScript("document.getElementById('written')?.textContent"), "written by opener");

    await click("self-close")();
    await until("a popup that closes itself leaves the rail", async () => requests.some((url) => url.includes("close=1")) && (await tabs()).length === linked.length);
    assert.equal(BrowserWindow.getAllWindows().length, windows, "no second window is created");
    console.log("PASS: page-opened links and popups open as tabs beside the opener with opener, POST and close intact");
  } finally {
    protocol.unhandle("https");
    const remaining = await tabs();
    await js((id) => window.piBrowser.tabs.closeOthers(id), remaining[0].id);
    const views = window.contentView.children.filter(isPageView(window));
    await Promise.all(views.map((view) => view.webContents.loadFile(join(__dirname, "pages", "tab-a.html"))));
  }
}

// A server's login, a page's mailto: link, a trackpad swipe and a certificate error must all end the way
// Chrome ends them: a login form, the system handler after a confirmation, history navigation, and a choice.
async function verifyServerAsks(window, js) {
  const shown = [];
  const opened = [];
  const answer = { choice: 1 };
  const electron = require("electron");
  const realBox = electron.dialog.showMessageBox;
  const realOpen = electron.shell.openExternal;
  // The app asks asynchronously; the stub answers on a later tick, as a click would.
  electron.dialog.showMessageBox = async (options) => { shown.push(options); return { response: answer.choice, checkboxChecked: false }; };
  electron.shell.openExternal = async (url) => { opened.push(url); };
  const protocol = session.fromPartition("persist:pibrowser-main").protocol;
  protocol.handle("https", (request) => new Response(
    `<!doctype html><meta charset=utf-8><title>${new URL(request.url).pathname.slice(1)}</title><a id="mail" href="mailto:someone@example.com">mail</a>`,
    { headers: { "Content-Type": "text/html" } }));
  const cancellable = () => ({ defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });
  try {
    const openerTab = await js(() => window.piBrowser.tabs.create("https://asks.example/first"));
    const view = window.contentView.children.find((child) => child.webContents?.id === openerTab.webContentsId);
    const wc = view.webContents;
    const waitFor = (url) => until(`${url} loaded`, () => wc.executeJavaScript("document.title === '" + url + "'"));
    await waitFor("first");

    // HTTP login: the strip form answers the server, and Escape cancels the request.
    let credentials;
    wc.emit("login", cancellable(), {}, { isProxy: false, scheme: "basic", host: "intranet.example", port: 443, realm: "Admin" }, (username, password) => { credentials = [username, password]; });
    const form = () => js(() => {
      const form = [...document.querySelectorAll("form.permission-pop")].at(-1);
      return form ? { title: form.querySelector("strong").textContent, message: form.querySelector("p").textContent, username: form.querySelector("input").value } : null;
    });
    await until("the login form names the realm and server", async () => {
      const state = await form();
      return state?.title === "登录到“Admin”" && state.message === "intranet.example:443 要求输入用户名和密码。";
    });
    await js(() => {
      const form = [...document.querySelectorAll("form.permission-pop")].at(-1);
      const [username, password] = form.querySelectorAll("input");
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      set.call(username, "alice"); username.dispatchEvent(new Event("input", { bubbles: true }));
      set.call(password, "s3cret"); password.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await until("the login form takes the input", async () => (await form())?.username === "alice");
    await js(() => [...document.querySelectorAll("form.permission-pop")].at(-1).querySelector("button[type=submit]").click());
    await until("Login hands the credentials to the server", () => JSON.stringify(credentials) === JSON.stringify(["alice", "s3cret"]));
    await until("the login form closes after submitting", async () => !(await form()));
    credentials = undefined;
    wc.emit("login", cancellable(), {}, { isProxy: false, scheme: "basic", host: "intranet.example", port: 443, realm: "Admin" }, (username, password) => { credentials = [username, password]; });
    await until("the login form reopens", async () => Boolean(await form()));
    await js(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    await until("Escape cancels the login", () => credentials !== undefined);
    assert.deepEqual(credentials, [undefined, undefined], "a cancelled login sends no credentials");
    console.log("PASS: HTTP authentication shows a login form and submits or cancels it");

    // External protocol: a page's mailto: link asks first, then goes to the system; nothing navigates.
    shown.length = 0;
    opened.length = 0;
    answer.choice = 0;
    await wc.executeJavaScript("document.getElementById('mail').click()");
    await until("Declining leaves the page alone", () => shown.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(opened.length, 0, "nothing opens when the user cancels");
    assert.equal(wc.getURL(), "https://asks.example/first", "the page stays where it was");
    assert.deepEqual(shown[0].buttons, ["取消", "打开"]);
    answer.choice = 1;
    const tabsBefore = (await js(() => window.piBrowser.tabs.list())).length;
    await wc.executeJavaScript("document.getElementById('mail').click(); void window.open('tel:+8610')");
    await until("Confirming opens the system handler", () => opened.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(opened, ["mailto:someone@example.com", "tel:+8610"]);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(wc.getURL(), "https://asks.example/first", "a mailto: link does not navigate");
    assert.equal((await js(() => window.piBrowser.tabs.list())).length, tabsBefore, "window.open('tel:') does not leave a blank tab");
    assert.equal(BrowserWindow.getAllWindows().length, 1, "no second window is created");
    console.log("PASS: mailto: and tel: links from a page go to the system after a confirmation");

    // Trackpad swipe: fingers right go back, left go forward.
    await wc.loadURL("https://asks.example/second");
    await waitFor("second");
    window.emit("swipe", {}, "right");
    await until("swiping right goes back", () => wc.getURL() === "https://asks.example/first");
    window.emit("swipe", {}, "left");
    await until("swiping left goes forward", () => wc.getURL() === "https://asks.example/second");
    console.log("PASS: a swipe navigates back and forward in the active tab");

    // Certificate error (ADR 0036): default deny with no blocking dialog; the failed load lands on
    // the shell error surface, whose 仍要访问 grants the host and is remembered until the app quits.
    shown.length = 0;
    let allowed;
    app.emit("certificate-error", cancellable(), wc, "https://self-signed.example/page", "ERR_CERT_AUTHORITY_INVALID", {}, (value) => { allowed = value; });
    await until("an unknown host is denied without asking", () => allowed === false);
    assert.equal(shown.length, 0, "no dialog blocks the navigation");
    wc.emit("did-fail-load", {}, -202, "ERR_CERT_AUTHORITY_INVALID", "https://self-signed.example/page", true);
    await until("the shell error surface carries the certificate error", async () => (await js(() => window.piBrowser.tabs.list())).some((tab) => tab.active && tab.navigationError?.certificate === true));
    // A mismatched grant (no current certificate error for that URL) is rejected.
    await js((url) => window.piBrowser.tabs.allowInsecureHost(url), "https://other.example/");
    allowed = undefined;
    app.emit("certificate-error", cancellable(), wc, "https://other.example/page", "ERR_CERT_AUTHORITY_INVALID", {}, (value) => { allowed = value; });
    await until("a host the error surface did not show stays denied", () => allowed === false);
    await js((url) => window.piBrowser.tabs.allowInsecureHost(url), "https://self-signed.example/page");
    allowed = undefined;
    app.emit("certificate-error", cancellable(), wc, "https://self-signed.example/page", "ERR_CERT_AUTHORITY_INVALID", {}, (value) => { allowed = value; });
    await until("a granted host loads the page", () => allowed === true);
    assert.equal(shown.length, 0, "granting shows no dialog either");
    allowed = undefined;
    app.emit("certificate-error", cancellable(), wc, "https://self-signed.example/other", "ERR_CERT_AUTHORITY_INVALID", {}, (value) => { allowed = value; });
    await until("the same host is trusted without asking again", () => allowed === true);
    console.log("PASS: a certificate error denies by default, and 仍要访问 is remembered per host");

    // Closing the tab that asked cancels its login and takes the form with it.
    const extraTab = await js(() => window.piBrowser.tabs.create("https://asks.example/third"));
    const extraView = window.contentView.children.find((child) => child.webContents?.id === extraTab.webContentsId);
    let closed;
    extraView.webContents.emit("login", cancellable(), {}, { isProxy: false, scheme: "basic", host: "intranet.example", port: 443, realm: "Admin" }, (username, password) => { closed = [username, password]; });
    await until("the login form opens for the new tab", async () => Boolean(await form()));
    await js((id) => window.piBrowser.tabs.close(id), extraTab.id);
    await until("closing the tab cancels its login and form", async () => closed !== undefined && !(await form()));
    console.log("PASS: closing the tab that asked for a login cancels it");
  } finally {
    electron.dialog.showMessageBox = realBox;
    electron.shell.openExternal = realOpen;
    protocol.unhandle("https");
    const remaining = await js(() => window.piBrowser.tabs.list());
    await js((id) => window.piBrowser.tabs.closeOthers(id), remaining[0].id);
    // The shell's own attached views (omnibox suggestions, status bubble) stay and keep their document; only tab views are reloaded.
    await Promise.all(window.contentView.children.filter(isPageView(window))
      .map((child) => child.webContents.loadFile(join(__dirname, "pages", "tab-a.html"))));
  }
}

// Chrome's tab and address-bar conventions: where Enter and Cmd-T open things, what closes into what,
// which keys stop and step, the window title, the link under the pointer, and tabs that change window
// with their page intact.
async function verifyTabInteractions(window, js) {
  const protocol = session.fromPartition("persist:pibrowser-main").protocol;
  const requests = [];
  protocol.handle("https", (request) => {
    const path = new URL(request.url).pathname;
    requests.push(path);
    const page = "<!doctype html><meta charset=utf-8><title>" + path.slice(1) + "</title><p>page</p>";
    // A page that answers slowly, so that Escape has a load left to stop.
    return path === "/slow" ? new Promise((resolve) => setTimeout(() => resolve(new Response(page, { headers: { "Content-Type": "text/html" } })), 4000))
      : new Response(page, { headers: { "Content-Type": "text/html" } });
  });
  const tabs = () => js(() => window.piBrowser.tabs.list());
  const active = async () => (await tabs()).find((tab) => tab.active);
  const viewOf = (tab) => window.contentView.children.find((child) => child.webContents?.id === tab.webContentsId);
  const key = async (target, keyCode, modifiers) => {
    target.focus();
    target.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    target.sendInputEvent({ type: "keyUp", keyCode, modifiers });
  };
  const openWindows = () => BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed());
  // Menu accelerators are native; the harness triggers the same menu items instead of key presses.
  const menuItem = (...path) => {
    let items = Menu.getApplicationMenu().items;
    let item;
    for (const label of path) {
      item = items.find((entry) => entry.label === label);
      items = item.submenu?.items ?? [];
    }
    item.click();
  };
  try {
    // The window is titled after the active page; Cmd-T opens next to the active tab.
    const first = await js(() => window.piBrowser.tabs.create("https://tabs.example/first"));
    await until("first page loaded", () => viewOf(first).webContents.executeJavaScript("document.title === 'first'"));
    assert.equal(window.getTitle(), "first", "the window is titled after the active page");
    const other = await js(() => window.piBrowser.tabs.create("https://tabs.example/other"));
    await js((id) => window.piBrowser.tabs.activate(id), first.id);
    assert.equal(window.getTitle(), "first", "the title follows the active tab");
    menuItem("文件", "新建标签页");
    await until("Cmd-T opens a tab after the active one", async () => {
      const list = await tabs();
      return list.length >= 4 && list[list.findIndex((tab) => tab.id === first.id) + 1]?.active && list[list.findIndex((tab) => tab.id === first.id) + 2]?.id === other.id;
    });
    await js((id) => window.piBrowser.tabs.close(id), (await active()).id);
    await js((id) => window.piBrowser.tabs.activate(id), first.id);

    // Escape stops a loading page; Cmd-ArrowLeft goes back once a second page has loaded.
    await js(() => window.piBrowser.tabs.navigate("https://tabs.example/slow"));
    await until("slow page started loading", () => requests.includes("/slow"));
    await key(viewOf(first).webContents, "Escape", []);
    await until("Escape stops loading", () => !viewOf(first).webContents.isLoading());
    await js(() => window.piBrowser.tabs.navigate("https://tabs.example/second"));
    await until("second page loaded", () => viewOf(first).webContents.executeJavaScript("document.title === 'second'"));
    menuItem("历史记录", "后退");
    await until("Cmd-Left goes back", () => viewOf(first).webContents.getURL() === "https://tabs.example/first");

    // Enter variants: a background tab next to the active one, a foreground tab, a new window.
    const before = await tabs();
    const opened = await js(() => window.piBrowser.tabs.navigate("https://tabs.example/background", "new-tab"));
    const after = await tabs();
    assert.equal(after.length, before.length + 1, "Cmd-Enter opens one tab");
    assert.equal(after[after.findIndex((tab) => tab.id === opened.id) - 1].id, first.id, "the new tab follows the active one");
    assert.equal((await active()).id, first.id, "Cmd-Enter keeps the current tab in front");
    const front = await js(() => window.piBrowser.tabs.navigate("https://tabs.example/front", "foreground-tab"));
    assert.equal((await active()).id, front.id, "Cmd-Shift-Enter opens in front");
    await js((id) => window.piBrowser.tabs.close(id), front.id);
    await js((id) => window.piBrowser.tabs.close(id), opened.id);
    const windows = openWindows().length;
    await js(() => window.piBrowser.tabs.navigate("https://tabs.example/window", "new-window"));
    await until("Option-Enter opens a window", () => openWindows().length === windows + 1);
    const extra = openWindows().find((win) => win !== window);
    await until("the new window shows the address", () => extra.contentView.children.some((child) => child.webContents?.getURL() === "https://tabs.example/window"));
    await until("the new window's page receives the keyboard", () =>
      extra.contentView.children.find((child) => child.webContents?.getURL() === "https://tabs.example/window").webContents.isFocused());
    extra.close();
    await until("the extra window closes", () => openWindows().length === windows);
    app.focus({ steal: true });
    window.focus();
    window.webContents.focus();
    await until("the original shell regains keyboard focus", async () =>
      window.isFocused() && await js(() => document.hasFocus()));

    // Holding a modifier while pressing Enter in the address bar follows Chrome's keyboard rules.
    const typeAddress = (text, held) => js(([value, keys]) => {
      const input = document.querySelector("input[aria-label='搜索或输入网址']");
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...keys }));
    }, [text, held]);
    const enterBefore = await tabs();
    await typeAddress("tabs.example/typed", process.platform === "darwin" ? { metaKey: true } : { ctrlKey: true });
    await until("Cmd-Enter in the address bar opens a background tab", async () => {
      const list = await tabs();
      const typed = list.find((tab) => tab.url === "https://tabs.example/typed");
      return typed && list.length === enterBefore.length + 1 && !typed.active && list[list.indexOf(typed) - 1].active;
    });
    await until("Cmd-Enter keeps the keyboard with the address bar", async () =>
      (await js(() => document.activeElement?.matches(".omnibox input"))) && (await window.webContents.isFocused()));
    const keptEdit = await js(() => ({
      focused: document.activeElement?.matches(".omnibox input"),
      value: document.querySelector(".omnibox input").value,
    }));
    assert.equal(keptEdit.value, "tabs.example/typed", "Cmd-Enter keeps the typed text for the next open");
    // The background view's attach may hand the focus off and back again: the retention must hold
    // after that settles, not only in the instant sampled above.
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.deepEqual(await js(() => ({ focused: document.activeElement?.matches(".omnibox input"), value: document.querySelector(".omnibox input").value })),
      { focused: true, value: "tabs.example/typed" }, "the address-bar edit survives the background view settling");
    await typeAddress("tabs.example/typed-front", { altKey: true });
    await until("Option-Enter in the address bar opens a foreground tab", async () => (await active()).url === "https://tabs.example/typed-front");
    await until("the foreground tab the address bar opens receives the keyboard", async () => viewOf(await active()).webContents.isFocused());
    await typeAddress("tabs.example/typed-same", {});
    await until("Enter alone navigates the active tab", async () => (await active()).url === "https://tabs.example/typed-same");
    // The focused view follows the commit a tick later on a loaded runner: wait for it like the
    // other focus hand-offs above instead of sampling the instant the URL changes.
    await until("an Enter navigation hands the keyboard to the page", async () => viewOf(await active()).webContents.isFocused());

    // Shift-Cmd-V reads the clipboard into the active tab.
    clipboard.writeText("https://tabs.example/pasted");
    await js(() => window.piBrowser.shell.pasteAndGo());
    await until("Paste and Go opens the clipboard's address", async () => viewOf(await active()).webContents.getURL() === "https://tabs.example/pasted");
    await until("Paste and Go hands the keyboard to the page", async () => viewOf(await active()).webContents.isFocused());

    // Cmd-Option-ArrowRight selects the neighbouring tab and stays at the end.
    menuItem("查看", "显示下一个标签页");
    await until("Show Next Tab selects the next tab", async () => (await active()).id !== first.id);
    for (let step = 0; step < 12; step++) menuItem("查看", "显示下一个标签页");
    const atEnd = await active();
    menuItem("查看", "显示下一个标签页");
    assert.equal((await active()).id, atEnd.id, "the last tab stays selected");

    // Closing a tab returns to the tab that opened it; otherwise to its right-hand neighbour.
    await js((id) => window.piBrowser.tabs.activate(id), first.id);
    await viewOf(first).webContents.executeJavaScript("void window.open('https://tabs.example/popup', 'p')");
    await until("the popup becomes the active tab", async () => (await active()).url === "https://tabs.example/popup");
    const popup = await active();
    await js((id) => window.piBrowser.tabs.close(id), popup.id);
    assert.equal((await active()).id, first.id, "closing a popup returns to the tab that opened it");
    const neighbour = await js(() => window.piBrowser.tabs.navigate("https://tabs.example/neighbour", "foreground-tab"));
    await js((id) => window.piBrowser.tabs.activate(id), first.id);
    await js((id) => window.piBrowser.tabs.close(id), first.id);
    assert.equal((await active()).id, neighbour.id, "closing a tab selects the one to its right");

    // The link under the pointer is shown in a native bubble view docked at the page's bottom-left, as in Chrome.
    const hovered = await active();
    const bubbleContents = allWebContents.getAllWebContents().find((contents) => contents.getURL().includes("view=status-bubble"));
    assert.ok(bubbleContents, "the window owns a status bubble view");
    const bubbleView = () => window.contentView.children.find((child) => child.webContents === bubbleContents);
    const bubbleJs = (fn, ...args) => bubbleContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
    assert.equal(bubbleView()?.getVisible(), false, "with no link hovered the bubble view stays hidden");
    // The hover lands on a page that finished loading: Chromium clears the hovered link while a
    // navigation in the page is still settling, which would reset the bubble the fake event below starts.
    await until("the hovered tab finished loading", async () => !((await tabs()).find((tab) => tab.id === hovered.id))?.loading);
    // Park the pointer away from the bubble before checking its docked position.
    viewOf(hovered).webContents.emit("before-mouse-event", {}, { type: "mouseMove", x: 10, y: 10 });
    viewOf(hovered).webContents.emit("update-target-url", null, "https://tabs.example/hovered");
    // The page area is narrow at this point, so the URL may be elided in the middle; it always starts with its origin.
    await until("the hovered link is shown", () => bubbleJs(() => {
      const shown = document.querySelector(".status-bubble")?.textContent ?? "";
      return shown.startsWith("https://tabs.") && shown.length <= "https://tabs.example/hovered".length && document.querySelector(".status-bubble")?.dataset.phase === "shown";
    }));
    const bubble = bubbleView();
    assert.ok(bubble?.getVisible(), "the bubble view is attached and visible while a link is hovered");
    const page = viewOf(hovered).getBounds();
    const docked = bubble.getBounds();
    assert.equal(docked.x, page.x - 1, "the bubble hugs the page's left edge, its ring overlapping by a pixel");
    assert.equal(docked.y + docked.height, page.y + page.height + 1, "the bubble hugs the page's bottom edge");
    assert.ok(docked.width <= page.width / 3 + 13, "the bubble is no wider than a third of the page");
    assert.ok(await js(() => !document.querySelector(".status-bubble")), "the shell no longer draws the link itself");
    // The pointer within 20px of the bubble slides it down out of the page; moving away docks it again.
    viewOf(hovered).webContents.emit("before-mouse-event", {}, { type: "mouseMove", x: 10, y: page.height - 10 });
    await until("the bubble slides away from the pointer", () => !bubble.getVisible());
    viewOf(hovered).webContents.emit("before-mouse-event", {}, { type: "mouseMove", x: 10, y: page.height - 200 });
    await until("the bubble docks again", () => bubble.getVisible());
    assert.deepEqual(bubble.getBounds(), docked, "the bubble returns to its docked position");
    viewOf(hovered).webContents.emit("update-target-url", null, "");
    await until("leaving the link hides the bubble", () => !bubble.getVisible());
    assert.equal(await bubbleJs(() => document.querySelector(".status-bubble")?.textContent), "", "the hidden bubble keeps no text");

    // A tab dragged off every window gets a window of its own there, reopened at its address.
    await until("the page to drag has an address", async () => (await active()).url === "https://tabs.example/neighbour");
    const dragged = await active();
    const windowsBeforeDrag = openWindows().length;
    // A point on the display but outside every window: where a tab would be dropped to tear it off.
    const work = screen.getPrimaryDisplay().workArea;
    const outside = { x: work.x + 8, y: work.y + work.height - 8 };
    await js((id, point) => window.piBrowser.tabs.dragEnd(id, point.x, point.y), dragged.id, outside).catch((error) => console.log("DRAG-ERR", error.message));
    await until("a tab dropped off the window gets its own", () => openWindows().length === windowsBeforeDrag + 1);
    const torn = openWindows().find((win) => win !== window);
    await until("the torn-off window shows the tab's address", () => torn.contentView.children.some((child) => child.webContents?.getURL() === "https://tabs.example/neighbour" && child.getVisible()));
    await until("the new window is titled after its page", () => torn.getTitle() === "neighbour");
    assert.equal(window.contentView.children.some((child) => child.webContents?.getURL() === "https://tabs.example/neighbour"), false, "the old window lets the tab go");

    // Dropped onto another window, the tab joins it the same way.
    const bounds = window.getBounds();
    const tornTab = await torn.webContents.executeJavaScript("window.piBrowser.tabs.list().then((list) => list.find((tab) => tab.active).id)");
    await torn.webContents.executeJavaScript(`window.piBrowser.tabs.dragEnd(${JSON.stringify(tornTab)}, ${bounds.x + 200}, ${bounds.y + 200})`).catch((error) => console.log("DRAG-ERR", error.message));
    await until("a tab dropped on a window joins it", () => window.contentView.children.some((child) => child.webContents?.getURL() === "https://tabs.example/neighbour" && child.getVisible()));
    await until("the window it left closes with its last tab", () => torn.isDestroyed());

    // A link dropped on the tab strip opens as a tab.
    const stripBefore = (await tabs()).length;
    await js(() => {
      const data = new DataTransfer();
      data.setData("text/uri-list", "https://tabs.example/dropped");
      const strip = document.querySelector(".tabstrip");
      strip.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: data }));
      strip.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    await until("a link dropped on the strip opens a tab", async () => (await tabs()).length === stripBefore + 1);
    console.log("PASS: tab and address-bar interactions follow Chrome (placement, Enter variants, keys, close order, title, hover, moves, dropped links)");
  } finally {
    protocol.unhandle("https");
    for (const win of openWindows()) if (win !== window) win.close();
    const remaining = await js(() => window.piBrowser.tabs.list());
    await js((id) => window.piBrowser.tabs.closeOthers(id), remaining[0].id);
    // The shell's own attached views (omnibox suggestions, status bubble) stay and keep their document; only tab views are reloaded.
    await Promise.all(window.contentView.children.filter(isPageView(window))
      .map((child) => child.webContents.loadFile(join(__dirname, "pages", "tab-a.html"))));
  }
}

/** A site that only serves its icon to a signed-in browser still shows that icon in its tab: the
 * shell fetches the icon with the tab's own session instead of loading it in its own views, which
 * hold none of the tab's login state. A page whose icon address answers with something that is not
 * an image shows the page glyph rather than Chromium's broken-image placeholder. */
async function verifyTabFavicons(window, js) {
  const icon = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
  const requested = [];
  const serve = (mode) => createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    requested.push({ mode, path: url.pathname, cookie: request.headers.cookie ?? null, referer: request.headers.referer ?? null });
    if (url.pathname === '/favicon.ico') {
      // What an SSO-gated site does: an icon for a signed-in browser, a JSON error for anyone else.
      if (mode === 'gated' && (request.headers.cookie ?? '').includes('sso=ok')) {
        response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        response.end(icon);
      } else {
        response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify({ status: 401, data: { message: 'auth failed' } }));
      }
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<!doctype html><html><head><title>Icon page</title></head><body>page</body></html>');
  });
  const gated = serve('gated');
  const never = serve('never');
  try {
    await Promise.all([gated, never].map((server) => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))));
    const gatedOrigin = `http://127.0.0.1:${gated.address().port}`;
    const neverOrigin = `http://127.0.0.1:${never.address().port}`;
    await session.fromPartition('persist:pibrowser-main').cookies.set({ url: gatedOrigin, name: 'sso', value: 'ok' });
    const iconState = (id) => js((tabId) => {
      const row = document.querySelector(`[role="tab"][data-tab-id="${tabId}"]`);
      const img = row?.querySelector('img.favicon');
      return {
        src: img?.getAttribute('src') ?? null,
        complete: img?.complete ?? false,
        width: img?.naturalWidth ?? 0,
        fallback: Boolean(row?.querySelector('.favicon.fallback')),
      };
    }, id);
    const signedInTab = await js((url) => window.piBrowser.tabs.create(url), `${gatedOrigin}/page`);
    await until('the tab shows the icon only a signed-in browser is served', async () => {
      const state = await iconState(signedInTab.id);
      return state.src?.startsWith('pibrowser-icon://') === true && state.complete && state.width > 0;
    });
    const iconRequest = requested.find((hit) => hit.mode === 'gated' && hit.path === '/favicon.ico' && (hit.cookie ?? '').includes('sso=ok'));
    assert(iconRequest, 'the icon request carried the login cookie of the tab session');
    assert((iconRequest.referer ?? '').endsWith('/page'), 'the icon request referred from the page that announced it');
    const noIconTab = await js((url) => window.piBrowser.tabs.create(url), `${neverOrigin}/page`);
    await until('a page whose icon is not an image shows the page glyph', async () => {
      const state = await iconState(noIconTab.id);
      return state.fallback && state.src === null;
    });
    // A bookmark has to outlive the tab's cached bytes, so it keeps the icon itself.
    await js(async (tabId) => {
      const tab = (await window.piBrowser.tabs.list()).find((item) => item.id === tabId);
      await window.piBrowser.bookmarks.add(tab.title || tab.url, tab.url, tab.favicon);
    }, signedInTab.id);
    const saved = (await js(() => window.piBrowser.bookmarks.list())).find((entry) => entry.kind === 'bookmark' && entry.url === `${gatedOrigin}/page`);
    assert(saved?.favicon?.startsWith('data:image/png;base64,'), 'a bookmark keeps the icon bytes instead of the address that serves them');
    await js((id) => window.piBrowser.bookmarks.remove(id), saved.id);
    for (const id of [signedInTab.id, noIconTab.id]) await js((tabId) => window.piBrowser.tabs.close(tabId), id);
    console.log('PASS: a tab shows the icon its own session is served, falls back to a glyph when there is none, and bookmarks keep the bytes');
  } finally {
    gated.close();
    never.close();
  }
}

async function verifyThemePreference(window, js, settingsFile) {
  const themeSelect = "#settings-theme";
  const openAppearance = async () => {
    await chooseBrowserMenu(window, js, "settings");
    await until("settings takes focus before theme selection", () => js(() => document.activeElement?.matches('input[aria-label="搜索设置"]')));
    await js(() => Array.from(document.querySelectorAll(".settings-nav button")).find((button) => button.textContent === "外观与行为").click());
    await until("theme selector ready", () => js((selector) => Boolean(document.querySelector(selector)), themeSelect));
  };
  const closeSettings = async () => {
    await closeSettingsTab(js);
    await until("theme settings tab closes", () => js(() => !document.querySelector(".settings")));
  };
  const theme = () => js((selector) => document.querySelector(selector).dataset.value, themeSelect);
  const pickTheme = async (preference) => {
    await js((selector) => document.querySelector(selector).click(), themeSelect);
    await until("theme dropdown opens", () => js((selector) => Boolean(document.querySelector(`${selector}-menu [role="option"]`)), themeSelect));
    await js((selector, preference) =>
      document.querySelector(`${selector}-menu [role="option"][data-value="${preference}"]`)?.click(), themeSelect, preference);
  };
  const assertScheme = (scheme) => until(`${scheme} theme reaches the renderer`, () => js((scheme) =>
    matchMedia(`(prefers-color-scheme: ${scheme})`).matches &&
    getComputedStyle(document.documentElement).backgroundColor === (scheme === "dark" ? "rgb(31, 31, 35)" : "rgb(244, 244, 245)"), scheme));
  await openAppearance();
  assert.equal(nativeTheme.themeSource, "system");
  assert.equal(await theme(), "system", "an existing profile without a theme follows the system");
  const systemScheme = await js(() => matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

  // The themed dropdown consumes Escape itself so the settings surface stays open.
  await js((selector) => document.querySelector(selector).click(), themeSelect);
  await until("theme dropdown opens for keyboard escape", () => js((selector) => Boolean(document.querySelector(`${selector}-menu`)), themeSelect));
  assert(await js(() => document.activeElement?.matches("#settings-theme-menu")), "the dropdown menu takes focus when opened");
  await js(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
  await until("escape closes only the dropdown", () => js((selector) =>
    !document.querySelector(`${selector}-menu`) && document.querySelector(".settings") &&
    document.activeElement?.matches(selector), themeSelect));

  // Enter on the active option commits it and closes the menu.
  await js((selector) => document.querySelector(selector).click(), themeSelect);
  await until("theme dropdown opens for keyboard commit", () => js((selector) => Boolean(document.querySelector(`${selector}-menu`)), themeSelect));
  await js(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  await until("enter commits and closes the dropdown", () => js((selector) =>
    !document.querySelector(`${selector}-menu`) && document.activeElement?.matches(selector), themeSelect));

  for (const preference of ["light", "dark", "system", "dark"]) {
    await pickTheme(preference);
    await until(`${preference} theme saved independently`, async () =>
      nativeTheme.themeSource === preference && await js((selector) =>
        !document.querySelector(`${selector}-menu`) && document.activeElement?.matches(selector) &&
        document.querySelector("#settings-theme-status")?.textContent.includes("主题已保存"), themeSelect));
    await assertScheme(preference === "system" ? systemScheme : preference);
    assert.equal(JSON.parse(await readFile(settingsFile, "utf8")).theme, preference);
  }

  const invalidThemeError = await js(() => window.piBrowser.settings.setTheme("invalid").then(() => "", (error) => error.message));
  assert.match(invalidThemeError, /Invalid theme preference/);
  assert.equal(nativeTheme.themeSource, "dark", "invalid values do not change the active theme");
  await closeSettings();
  await openAppearance();
  assert.equal(await theme(), "dark", "reopening settings shows the saved preference");
  await closeSettings();
}

async function verifyThemeRestart(settingsFile) {
  const profile = await mkdtemp(join(tmpdir(), "pibrowser-theme-restart-"));
  try {
    // Reuse the actual saved settings in a separate profile so both Electron processes can run safely.
    await copyFile(settingsFile, join(profile, "settings.json"));
    // The child inherits the step timeout; the parent allows that once more for the app startup around it.
    const { stdout } = await promisify(execFile)(process.execPath, [__filename, "--check-restored-theme", profile], { timeout: untilTimeoutMs * 2 + 5_000 });
    assert.match(stdout, /PASS: saved theme restored at startup/);
    console.log(stdout.trim());
  } finally {
    await removeProfile(profile);
  }
}

async function verifyRestoredTheme(profile) {
  const { js } = await launchShell(profile);
  assert.equal(nativeTheme.themeSource, "dark", "the saved theme is applied before the first window");
  await until("restored dark theme in the renderer", () => js(() =>
    Boolean(document.querySelector(".topbar")) && matchMedia("(prefers-color-scheme: dark)").matches).catch(() => false));
  console.log("PASS: saved theme restored at startup");
}

async function verifyTabMotion(window, js, { listSelector, activeSelector, newSelector, closeSelector }) {
  const debug = window.webContents.debugger;
  debug.attach();
  try {
    for (const preference of ["no-preference", "reduce"]) {
      await debug.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: preference }] });
      const reduced = preference === "reduce";
      await until("tab motion preference applied", () => js((reduced) => matchMedia("(prefers-reduced-motion: reduce)").matches === reduced, reduced));
      const result = await js(async (listSelector, activeSelector, newSelector, closeSelector) => {
        const list = document.querySelector(listSelector);
        const active = () => list.querySelector(activeSelector);
        const newButton = document.querySelector(newSelector);
        // Chromium's synthetic clicks bypass native title-bar hit testing. The exit host must
        // have no box on either platform; only its clipped copies may paint outside the origin.
        const exitHost = list.parentElement.querySelector(".pibrowser-tab-exits");
        const exitHostHasNoBox = exitHost.offsetWidth === 0 && exitHost.offsetHeight === 0;
        const original = active().dataset.tabId;
        const observeUpdate = (read) => new Promise((resolve) => {
          const observer = new MutationObserver(() => {
            const updated = read();
            if (updated === undefined) return;
            observer.disconnect();
            resolve(updated);
          });
          observer.observe(list.parentElement, { childList: true, subtree: true, attributes: true });
        });
        const animation = (row, name) => row?.getAnimations().some((motion) => motion.animationName === name) ?? false;
        const readEnter = observeUpdate(() => {
          const row = active();
          if (row && row.dataset.tabId !== original) return animation(row, "pibrowser-tab-enter");
        });
        newButton.click();
        const enter = await readEnter;
        const opened = active();
        const readExit = observeUpdate(() => {
          if (opened.isConnected || active()?.dataset.tabId !== original) return;
          const copy = document.querySelector('.pibrowser-tab-exits [data-tab-motion="exit"]');
          const layer = copy?.closest("[inert]");
          const { x, y, width, height } = newButton.getBoundingClientRect();
          return {
            exit: animation(copy, "pibrowser-tab-exit"),
            inert: layer?.getAttribute("aria-hidden") === "true" && !copy.hasAttribute("data-tab-id") && !layer.contains(document.activeElement),
            newButtonOnTop: newButton.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
          };
        });
        opened.querySelector(closeSelector).click();
        return { enter, exitHostHasNoBox, ...await readExit };
      }, listSelector, activeSelector, newSelector, closeSelector);
      assert.deepEqual(result, { enter: !reduced, exit: !reduced, inert: !reduced, exitHostHasNoBox: true, newButtonOnTop: true },
        `tab motion in ${listSelector} with ${preference}`);
      await until("tab motion leaves no copies or markers", () => js(() => !document.querySelector("[data-tab-motion], .pibrowser-tab-exit-clip")));
    }
    console.log(`PASS: tab motion in ${listSelector} follows the system preference and leaves controls interactive`);
  } finally {
    await debug.sendCommand("Emulation.setEmulatedMedia", { features: [] });
    debug.detach();
  }
}

async function verifyBundledTopTabs(window, js) {
  const slot = '[data-product-region="window.topTabs"][data-product-plugin="pibrowser.top-tabs"]';
  await until("bundled top tabs ready on a clean profile", () => js((slot) => Boolean(document.querySelector(`${slot} .strip-tab.active`)), slot).catch(() => false));
  await verifyTabMotion(window, js, { listSelector: ".tabstrip-list", activeSelector: ".strip-tab.active", newSelector: ".tab-new", closeSelector: ".close" });
  assert.deepEqual((await js(() => window.piBrowser.plugins.view())).installed, [], "built-in tabs need no external installation");
  const clickNew = () => js((slot) => document.querySelector(`${slot} .tab-new`).click(), slot);
  const count = (length) => js((slot, length) => document.querySelectorAll(`${slot} .strip-tab`).length === length, slot, length);
  const activeTab = () => js(async () => (await window.piBrowser.tabs.list()).find((tab) => tab.active)?.id);
  const key = (key) => js((key) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })), key);
  const original = await activeTab();
  await clickNew();
  await until("top tabs plugin creates and selects a tab", async () => await count(2) && (await activeTab()) !== original);
  // Focus, key press and the check retry as one unit: the strip can re-render between separate evaluations.
  await until("plugin supports keyboard focus navigation", () => js((slot) => {
    const current = document.querySelector(`${slot} .strip-tab.active`);
    current.focus();
    current.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    return document.activeElement.matches(`${slot} .strip-tab:first-child`);
  }, slot).catch(() => false));
  await key("Enter");
  await until("top tabs plugin activates the focused tab", async () => (await activeTab()) === original && await js((slot) => Boolean(document.querySelector(`${slot} .strip-tab:first-child[aria-selected=true]`)), slot));
  const dragTab = async (sourceId, targetId, after) => {
    await js((slot, sourceId) => {
      const source = document.querySelector(`${slot} .strip-tab[data-tab-id="${sourceId}"]`);
      window.testShellTabDrag = new DataTransfer();
      source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: window.testShellTabDrag }));
    }, slot, sourceId);
    const accepted = await js((slot, targetId, after) => {
      const target = document.querySelector(`${slot} .strip-tab[data-tab-id="${targetId}"]`);
      const rect = target.getBoundingClientRect();
      return !target.dispatchEvent(new DragEvent("dragover", {
        bubbles: true, cancelable: true, dataTransfer: window.testShellTabDrag, clientX: after ? rect.right - 1 : rect.left + 1,
      }));
    }, slot, targetId, after);
    await js((slot, targetId, after) => {
      const target = document.querySelector(`${slot} .strip-tab[data-tab-id="${targetId}"]`);
      const rect = target.getBoundingClientRect();
      target.dispatchEvent(new DragEvent("drop", {
        bubbles: true, cancelable: true, dataTransfer: window.testShellTabDrag, clientX: after ? rect.right - 1 : rect.left + 1,
      }));
      delete window.testShellTabDrag;
    }, slot, targetId, after);
    return accepted;
  };
  const second = await js(async () => (await window.piBrowser.tabs.list()).find((tab) => !tab.active)?.id);
  assert(await dragTab(second, original, false), "top tab drag sets an insertion target");
  await until("top tabs reorder before an adjacent tab", () => js(async (first, second) => {
    const ids = (await window.piBrowser.tabs.list()).map(({ id }) => id);
    return ids[0] === second && ids[1] === first;
  }, original, second));
  assert(await dragTab(second, original, true), "top tab drag supports the trailing insertion target");
  await until("top tabs restore their original order", () => js(async (first, second) => {
    const ids = (await window.piBrowser.tabs.list()).map(({ id }) => id);
    return ids[0] === first && ids[1] === second;
  }, original, second));
  await js((slot) => document.querySelector(`${slot} .strip-tab:last-of-type .close`).click(), slot);
  await until("top tabs plugin closes the selected target", async () => await count(1) && (await activeTab()) === original);
  await clickNew();
  await until("two shell tabs for the remaining checks", () => count(2));
  await verifyCrowdedTabs(window, js, dragTab);
  await until("crowded test tabs close", () => count(2));
}

async function verifyCrowdedTabs(window, js, dragTab) {
  const [initialWidth, initialHeight] = window.getContentSize();
  const [first, second] = await js(() => window.piBrowser.tabs.list());
  const menu = (label) => Menu.getApplicationMenu().items.find((item) => item.label === "查看").submenu.items.find((item) => item.label === label);
  const viewport = (list, selected, create) => js((list, selected, create) => {
    const scroll = document.querySelector(list);
    const tab = document.querySelector(selected);
    const button = document.querySelector(create);
    if (!scroll || !tab || !button) return false;
    const bounds = scroll.getBoundingClientRect();
    const active = tab.getBoundingClientRect();
    const plus = button.getBoundingClientRect();
    const close = tab.querySelector(".close")?.getBoundingClientRect();
    return (scroll.scrollWidth > scroll.clientWidth || scroll.scrollHeight > scroll.clientHeight) &&
      active.left >= bounds.left - 1 && active.right <= bounds.right + 1 && active.top >= bounds.top - 1 && active.bottom <= bounds.bottom + 1 &&
      plus.right <= innerWidth && plus.bottom <= innerHeight && button.contains(document.elementFromPoint(plus.x + plus.width / 2, plus.y + plus.height / 2)) &&
      (!close || (close.width >= 24 && close.left >= active.left && close.right <= active.right)) &&
      document.documentElement.scrollWidth === innerWidth && scrollX === 0 && scrollY === 0;
  }, list, selected, create);
  const topFits = () => viewport(".tabstrip-list", ".strip-tab.active", ".tab-new");
  const railFits = () => viewport(".rail-scroll", ".rail-tab.active", ".rail .new");
  try {
    window.setContentSize(1280, 720);
    const last = await js(async () => {
      let tab;
      for (let index = 2; index < 64; index += 1) tab = await window.piBrowser.tabs.create();
      return tab.id;
    });
    await until("crowded horizontal strip at 1280px", async () => await js(() => document.querySelectorAll(".strip-tab").length === 64) && await topFits());
    window.setContentSize(800, 540);
    await until("shrinking the window reveals the same active tab", async () => await js(() => innerWidth === 800) && await topFits());
    await js((id) => window.piBrowser.tabs.togglePin(id), last);
    await until("pinning the last tab reveals it at the start of the strip", async () => await js((id) => document.querySelector(".strip-tab.active.pinned")?.dataset.tabId === id, last) && await topFits());
    await js((id) => window.piBrowser.tabs.togglePin(id), last);

    // Start at the first tab so the numeric shortcut has to cross the viewport.
    await js((id) => window.piBrowser.tabs.activate(id), first.id);
    await until("the first tab is selected before the keyboard checks", () => js((id) => document.querySelector(".strip-tab.active")?.dataset.tabId === id, first.id));
    await js((primary) => document.querySelector(".omnibox input").dispatchEvent(new KeyboardEvent("keydown", { key: "9", ...primary, bubbles: true, cancelable: true })), process.platform === "darwin" ? { metaKey: true } : { ctrlKey: true });
    await until("Cmd-9 / Ctrl-9 selects and reveals the rightmost tab", async () =>
      await js(() => document.querySelector(".strip-tab:last-child")?.classList.contains("active")) && await topFits());
    const rightmost = await js(() => document.querySelector(".strip-tab:last-child").dataset.tabId);
    const wheel = await js(() => {
      const list = document.querySelector(".tabstrip-list");
      const { x, y, width, height } = list.getBoundingClientRect();
      return { x: Math.round(x + width / 2), y: Math.round(y + height / 2), start: list.scrollLeft };
    });
    // Use Chromium's input route so a frontmost macOS window is not required for scrolling.
    const debuggerApi = window.webContents.debugger;
    debuggerApi.attach();
    try {
      await debuggerApi.sendCommand("Input.dispatchMouseEvent", { type: "mouseWheel", x: wheel.x, y: wheel.y, deltaX: -180, deltaY: 0 });
    } finally {
      debuggerApi.detach();
    }
    await until("the horizontal wheel scrolls the tab list without moving the shell or changing selection", () => js((start) => {
      const list = document.querySelector(".tabstrip-list");
      return list.scrollLeft < start && list.lastElementChild.matches(".active") && scrollX === 0;
    }, wheel.start));
    await js(() => document.querySelector(".strip-tab.active").dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", ctrlKey: true, bubbles: true, cancelable: true })));
    await until("Ctrl-Tab wraps to the first tab and reveals it", async () =>
      await js(() => document.querySelector(".strip-tab:first-child")?.classList.contains("active")) && await topFits());
    await js((id) => window.piBrowser.tabs.activate(id), rightmost);
    await until("the compact tab to close is visible", async () =>
      await js((id) => document.querySelector(".strip-tab.active")?.dataset.tabId === id, rightmost) && await topFits());
    const previous = await js(() => document.querySelector(".strip-tab.active").previousElementSibling.dataset.tabId);
    assert(await dragTab(rightmost, previous, false), "a crowded strip accepts a drop before the preceding tab");
    await until("the moved active tab is ordered and visible", async () =>
      await js((id) => document.querySelector(".strip-tab.active").nextElementSibling?.dataset.tabId === id, previous) && await topFits());

    // Hit the actual close control of a compact tab and verify the replacement is visible.
    const close = await js(() => {
      const { x, y, width, height } = document.querySelector(".strip-tab.active .close").getBoundingClientRect();
      return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
    });
    window.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...close });
    window.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...close });
    await until("compact close selects a visible neighbour", async () =>
      await js((id) => document.querySelectorAll(".strip-tab").length === 63 && document.querySelector(".strip-tab.active")?.dataset.tabId === id, previous) && await topFits());

    menu("显示垂直标签页").click();
    await js(() => window.piBrowser.tabs.list().then((tabs) => window.piBrowser.tabs.activate(tabs.at(-1).id)));
    await until("crowded vertical rail reveals its last tab", railFits);
    window.setContentSize(800, 390);
    await until("shorter window keeps the active row in view", async () => await js(() => innerHeight === 390) && await railFits());
    menu("折叠标签栏").click();
    await until("collapsed crowded rail keeps the active icon and the new-tab button visible", async () => await js(() => Boolean(document.querySelector(".rail[data-collapsed]"))) && await railFits());
    menu("折叠标签栏").click();
    await until("expanded crowded rail", async () => await js(() => Boolean(document.querySelector(".rail:not([data-collapsed])"))) && await railFits());
    console.log("PASS: 64 tabs stay usable in a narrow horizontal strip and a short, collapsible vertical rail");
  } finally {
    if (menu("显示垂直标签页").checked) menu("显示垂直标签页").click();
    window.setContentSize(initialWidth, initialHeight);
    await js(async (ids) => {
      for (const tab of await window.piBrowser.tabs.list()) if (!ids.includes(tab.id)) await window.piBrowser.tabs.close(tab.id);
      await window.piBrowser.tabs.activate(ids[1]);
    }, [first.id, second.id]);
  }
}

const verticalTabsSlot = '[data-product-region="window.verticalTabs"][data-product-plugin="pibrowser.vertical-tabs"]';
const topTabsSlot = '[data-product-region="window.topTabs"]';

async function verifyBundledVerticalTabs(window, js) {
  const viewAction = (label) => Menu.getApplicationMenu().items.find((item) => item.label === "查看").submenu.items.find((item) => item.label === label);
  const rail = `${verticalTabsSlot} .rail`;
  const click = (selector) => js((selector) => document.querySelector(selector).click(), selector);
  const activeTab = () => js(async () => (await window.piBrowser.tabs.list()).find((tab) => tab.active)?.id);
  const count = (length) => js((rail, length) => document.querySelectorAll(`${rail} .rail-tab`).length === length, rail, length);
  const original = await activeTab();
  viewAction("显示垂直标签页").click();
  await until("bundled vertical tabs mount without the top strip", () => js((rail, top) =>
    !document.querySelector(top) && Boolean(document.querySelector(`${rail} [role=tablist][aria-orientation=vertical] .rail-tab.active`)), rail, topTabsSlot));
  await verifyTabMotion(window, js, { listSelector: ".rail-scroll", activeSelector: ".rail-tab.active", newSelector: ".rail .new", closeSelector: ".close" });
  const expandedWidth = await js((rail) => document.querySelector(rail).getBoundingClientRect().width, rail);
  viewAction("折叠标签栏").click();
  await until("vertical tabs collapse without losing the active tab", () => js((rail, expandedWidth) => {
    const nav = document.querySelector(rail);
    return nav.hasAttribute("data-collapsed") && nav.getBoundingClientRect().width < expandedWidth &&
      Boolean(nav.querySelector(".rail-tab.active")) && !nav.querySelector(".rail-tab .title") &&
      document.querySelector(".topbar").getBoundingClientRect().left === nav.getBoundingClientRect().right;
  }, rail, expandedWidth));
  await click(`${rail} .new.icon-only`);
  await until("collapsed rail creates and activates a tab", async () => await count(3) && (await activeTab()) !== original);
  viewAction("折叠标签栏").click();
  await until("vertical tabs expand and restore labels", () => js((rail) => {
    const nav = document.querySelector(rail);
    return !nav.hasAttribute("data-collapsed") && Boolean(nav.querySelector(".rail-tab.active .title"));
  }, rail));
  await js((rail) => {
    const active = document.querySelector(`${rail} .rail-tab.active`);
    active.focus();
    active.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
  }, rail);
  assert(await js((rail) => document.activeElement.matches(`${rail} .rail-tab:nth-child(2)`), rail), "vertical plugin moves keyboard focus between tabs");
  await js(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  await until("vertical plugin activates the focused tab", async () => (await activeTab()) === original);
  await click(`${rail} .rail-tab:last-child .close`);
  await until("vertical plugin closes the requested tab", async () => await count(2) && (await activeTab()) === original);
  viewAction("显示垂直标签页").click();
  await until("switching back unmounts the vertical plugin", () => js((rail, top) =>
    !document.querySelector(rail) && Boolean(document.querySelector(`${top} .strip-tab.active`)), rail, topTabsSlot));
}

async function verifyShellUi(window, js) {
  const appItems = (label) => Menu.getApplicationMenu().items.find((item) => item.label === label)?.submenu?.items ?? [];
  const click = (selector) => js((selector) => document.querySelector(selector).click(), selector);
  const focus = (selector) => js((selector) => document.querySelector(selector).focus(), selector);
  const focused = (selector) => js((selector) => document.activeElement?.matches(selector), selector);
  const key = (key, extra = {}) => js((key, extra) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra })), key, extra);
  const setInput = (selector, value) => js((selector, value) => {
    const input = document.querySelector(selector);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  }, selector, value);

  assert(await js(() => document.querySelector(".omnibox input").value === "" &&
    !document.querySelector('button[aria-label="网站信息"], .site-panel')),
  "a blank new tab does not show a site information button or dialog");
  assert(await js(() => document.querySelectorAll('.agent-panel.new-tab.empty [role="textbox"][aria-label="输入任务"]').length === 1 &&
    document.querySelectorAll('[role="textbox"][aria-label="输入任务"]').length === 1 &&
    !document.querySelector(".chat-toggle") && document.querySelector(".sidebar").getBoundingClientRect().right === innerWidth),
  "the blank tab has one full-page composer and no sidebar composer or Chat toggle");
  // Tabbit 2.1.39 keeps 新对话 out of the blank new-tab page: the page header only carries the
  // sidebar toggle, and conversation actions live in the sidebar lists.
  assert(await js(() => document.querySelectorAll('.agent-panel.new-tab.empty button[aria-label="新对话"]').length === 0 &&
    Boolean(document.querySelector('.agent-head button[aria-label="展开历史会话"]'))),
    "the blank new-tab header offers the sidebar toggle without a 新对话 action");
  assert(await js(() => !document.querySelector(".history-column") &&
    Boolean(document.querySelector('.agent-head button[aria-label="展开历史会话"]'))),
  "the new-tab conversation sidebar starts collapsed");
  // Tabbit-shaped history on the new-tab surface: one toggle opens a left column; the composer stays usable.
  await js(() => document.querySelector('.agent-head button[aria-label="展开历史会话"]').click());
  await until("history column opens on the blank tab", () => js(() => Boolean(document.querySelector(".history-column"))));
  assert(await js(() => !document.querySelector(".agent-panel").inert && document.querySelector(".history-column").getBoundingClientRect().width === 300 &&
    !document.querySelector(".history-column").hasAttribute("aria-modal") && !document.querySelector(".history-backdrop") &&
    document.querySelector('.agent-head button[aria-label="收起历史会话"]').getAttribute("aria-pressed") === "true"),
  "the new-tab history column keeps the composer usable, stays nonmodal and marks the toggle");
  const previousTheme = nativeTheme.themeSource;
  const wasDark = await js(() => matchMedia("(prefers-color-scheme: dark)").matches);
  if (!wasDark) {
    nativeTheme.themeSource = "dark";
    await until("new-tab sidebar color check switches to dark", () => js(() => matchMedia("(prefers-color-scheme: dark)").matches));
  }
  try {
    assert(await js(() => {
      const column = document.querySelector(".history-column");
      const selected = document.querySelector('.history-nav-item[aria-current="page"]');
      const idle = document.querySelector('.history-nav-item:not([aria-current="page"])');
      const track = document.querySelector(".history-tabs");
      const active = document.querySelector('.history-tab[aria-pressed="true"]');
      const inactive = document.querySelector('.history-tab[aria-pressed="false"]');
      const S = (element) => getComputedStyle(element);
      return parseFloat(S(column).borderRightWidth) === 0 &&
        S(selected).backgroundColor === "rgba(255, 255, 255, 0.15)" && S(selected).color === "rgba(255, 255, 255, 0.9)" &&
        S(idle).color === "rgba(255, 255, 255, 0.75)" &&
        S(track).backgroundColor === "rgba(255, 255, 255, 0.07)" &&
        S(active).backgroundColor === "rgba(255, 255, 255, 0.12)" && S(active).color === "rgb(255, 255, 255)" &&
        S(inactive).color === "rgba(255, 255, 255, 0.6)";
    }), "the new-tab sidebar follows Tabbit's neutral selection, filter and seamless surface colors");
  } finally {
    if (!wasDark) {
      nativeTheme.themeSource = previousTheme;
      await until("new-tab sidebar color check restores the theme", () => js((dark) => matchMedia("(prefers-color-scheme: dark)").matches === dark, wasDark));
    }
  }
  assert(await js(() => {
    const nav = [...document.querySelectorAll(".history-nav .history-nav-item")].map((button) => button.textContent.trim());
    const filters = [...document.querySelectorAll(".history-tabs .history-tab")].map((button) => [button.textContent.trim(), button.getAttribute("aria-pressed")]);
    return JSON.stringify(nav) === JSON.stringify(["对话", "定时任务", "项目"]) &&
      JSON.stringify(filters) === JSON.stringify([["本地", "true"], ["对话", "false"]]);
  }), "the history column puts 对话/定时任务/项目 on top, keeps only 本地/对话 filters and opens on 本地");
  const workbenchRoute = await js(async () => ({
    activeId: (await window.piBrowser.tabs.list()).find((tab) => tab.active)?.id,
    count: (await window.piBrowser.tabs.list()).length,
  }));
  await until("an active tab before workbench navigation", async () => (await js(async () => (await window.piBrowser.tabs.list()).find((tab) => tab.active)?.id)) !== undefined);
  await click(".history-nav-item:last-child");
  await until("项目 opens the project page beside the still-open column", () => js(() =>
    document.querySelector(".history-nav-item:last-child")?.getAttribute("aria-current") === "page" &&
    document.querySelector(".project-manager-head h1")?.textContent === "我的项目" &&
    Boolean(document.querySelector(".history-column .history-filters")) &&
    !document.querySelector(".workspace-navigation-backdrop") && !document.querySelector(".project-manager-page .sidebar-toggle")));
  assert(await js(async (route) => {
    const tabs = await window.piBrowser.tabs.list();
    return tabs.length === route.count && tabs.find((tab) => tab.active)?.id === route.activeId;
  }, workbenchRoute), "项目 changes the default tab's route without opening another tab");
  await click(".history-nav-item:nth-child(2)");
  await until("定时任务 replaces the project route in the same tab", () => js(async (route) => {
    const tabs = await window.piBrowser.tabs.list();
    const active = tabs.find((tab) => tab.active);
    return tabs.length === route.count && active?.id === route.activeId && active.internalPage === "scheduled-tasks" &&
      document.querySelector(".schedule-page h1")?.textContent === "定时任务";
  }, workbenchRoute));
  await click(".schedule-page .sidebar-toggle");
  await until("the workbench navigation column opens for the return route", () => js(() => Boolean(document.querySelector(".history-column"))));
  await click(".history-nav-item:last-child");
  await until("项目 returns in the same workbench tab", () => js(async (route) => {
    const tabs = await window.piBrowser.tabs.list();
    const active = tabs.find((tab) => tab.active);
    return tabs.length === route.count && active?.id === route.activeId && active.internalPage === "projects" &&
      document.querySelector(".project-manager-head h1")?.textContent === "我的项目";
  }, workbenchRoute));
  await click(".history-nav-item:nth-child(1)");
  await until("对话 returns to the workspace with the column still open", async () => {
    const active = await js(async () => (await window.piBrowser.tabs.list()).find((tab) => tab.active));
    return active?.internalPage === undefined && await js(() =>
      document.querySelector(".history-nav-item:nth-child(1)")?.getAttribute("aria-current") === "page" &&
      Boolean(document.querySelector(".history-column .history-filters")));
  });
  assert(await js(async (route) => {
    const tabs = await window.piBrowser.tabs.list();
    const active = tabs.find((tab) => tab.active);
    return tabs.length === route.count && active?.id === route.activeId && active.internalPage === undefined && active.url === "about:blank";
  }, workbenchRoute), "对话 returns to the workspace in the same tab");
  await js(async () => {
    const projects = (await window.piBrowser.tabs.list()).find((tab) => tab.internalPage === "projects");
    if (projects) await window.piBrowser.tabs.close(projects.id);
  });
  const columnWidth = () => js(() => document.querySelector(".history-column").getBoundingClientRect().width);
  const keyOn = (selector, key) => js((selector, key) => document.querySelector(selector).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })), selector, key);
  // Tabbit keeps search behind a trigger that swaps the field in place; one Esc closes the form
  // again (the query resets and focus returns to the trigger), and the field exposes the results
  // region it filters, Tabbit form with accessible disclosure state.
  assert(await js(() => {
    const trigger = document.querySelector('.history-column button[aria-label="搜索项目或会话"]');
    return !document.querySelector(".history-column .history-search") && trigger &&
      trigger.getAttribute("aria-expanded") === "false" && Boolean(trigger.getAttribute("aria-controls"));
  }), "the column keeps search behind an in-place trigger, Tabbit form");
  const searchFieldId = await js(() => document.querySelector('.history-column button[aria-label="搜索项目或会话"]').getAttribute("aria-controls"));
  await focusShell(window, js);
  await click('.history-column button[aria-label="搜索项目或会话"]');
  await until("opening the trigger swaps in the search field with focus", () => focused('.history-column input[aria-label="搜索项目或会话"]'));
  assert(await js((fieldId) => {
    const input = document.querySelector('.history-column input[aria-label="搜索项目或会话"]');
    const list = input && document.getElementById(input.getAttribute("aria-controls"));
    return Boolean(input) && input.id === fieldId && input.getAttribute("aria-expanded") === "true" &&
      list?.classList.contains("history-body") && list.getAttribute("role") === "region";
  }, searchFieldId), "the open search field exposes its expanded state and the result list it filters");
  await keyOn('.history-column input[aria-label="搜索项目或会话"]', "Escape");
  await until("Esc collapses the empty search form back to the trigger", () => js(() =>
    Boolean(document.querySelector('.history-column button[aria-label="搜索项目或会话"]')) &&
    !document.querySelector(".history-column .history-search")));
  assert(await focused('.history-column button[aria-label="搜索项目或会话"]'), "collapsing search returns focus to its trigger");
  await focusShell(window, js);
  await click('.history-column button[aria-label="搜索项目或会话"]');
  await until("search field ready again", () => focused('.history-column input[aria-label="搜索项目或会话"]'));
  await setInput('.history-column input[aria-label="搜索项目或会话"]', "zzz-no-match");
  await until("typing filters through the search field", () => js(() =>
    document.querySelector('.history-column input[aria-label="搜索项目或会话"]')?.value === "zzz-no-match"));
  // Tabbit closes the field on the first Esc even while it holds a query; the query resets so the
  // hidden field can never leave the list filtered.
  await keyOn('.history-column input[aria-label="搜索项目或会话"]', "Escape");
  await until("one Esc closes the filled search form", () => js(() =>
    Boolean(document.querySelector('.history-column button[aria-label="搜索项目或会话"]')) &&
    !document.querySelector(".history-column .history-search")));
  assert(await focused('.history-column button[aria-label="搜索项目或会话"]'), "collapse returns focus to the trigger again");
  await click('.history-column button[aria-label="搜索项目或会话"]');
  await until("the reopened search field is reset", () => js(() => {
    const input = document.querySelector('.history-column input[aria-label="搜索项目或会话"]');
    return input?.value === "" && document.activeElement === input;
  }));
  await keyOn('.history-column input[aria-label="搜索项目或会话"]', "Escape");
  await until("Esc closes the reset search form", () => js(() =>
    Boolean(document.querySelector('.history-column button[aria-label="搜索项目或会话"]')) &&
    !document.querySelector(".history-column .history-search")));
  await js(() => document.querySelector(".history-resizer").focus());
  await keyOn(".history-resizer", "ArrowRight");
  await until("ArrowRight widens the column by 16px", async () => await columnWidth() === 316);
  await keyOn(".history-resizer", "End");
  await until("End reaches the 480px maximum", async () => await columnWidth() === 480 && await js(() => getComputedStyle(document.querySelector(".agent-panel")).paddingLeft === "480px"));
  await keyOn(".history-resizer", "Home");
  await until("Home reaches the 240px minimum", async () => await columnWidth() === 240);
  assert(await js(() => { const column = document.querySelector(".history-column"); return column.scrollWidth <= column.clientWidth; }), "the column never scrolls sideways");
  const grip = await js(() => { const r = document.querySelector(".history-resizer").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 200 }; });
  const gripDebugger = window.webContents.debugger;
  gripDebugger.attach("1.3");
  try {
    await gripDebugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", ...grip, button: "left", buttons: 1, clickCount: 1 });
    await gripDebugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: grip.x + 120, y: grip.y, button: "left", buttons: 1 });
    await gripDebugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x: grip.x + 120, y: grip.y, button: "left", buttons: 0, clickCount: 1 });
  } finally { gripDebugger.detach(); }
  await until("dragging the edge follows the pointer", async () => await columnWidth() === 360);
  await until("the column width persists in settings", async () => JSON.parse(await readFile(join(app.getPath("userData"), "settings.json"), "utf8")).historyColumnWidth === 360);
  // The column opens on the 本地 filter (the profile default), so the row-menu fixture is a local chat.
  const historyFixture = [{ id: "shell-menu-row", title: "侧栏菜单测试", updatedAt: new Date().toISOString(), turnCount: 1, mode: "local", latestOutcome: "done", starred: false, sessionFile: join(tmpdir(), "shell-menu-row.jsonl") }];
  window.webContents.ipc.handle("history:list", () => historyFixture);
  window.webContents.ipc.handle("history:rename", () => ({}));
  window.webContents.ipc.handle("history:delete", () => ({ sessionFile: join(tmpdir(), "shell-menu-row.jsonl") }));
  try {
    await click('.history-head button[aria-label="刷新列表"]');
    await until("a stored conversation renders the row more trigger", () => js(() => Boolean(document.querySelector(".history-column .history-item .history-more"))));
    assert(await js(() => {
      const more = document.querySelector(".history-column .history-more");
      return more.getAttribute("aria-label") === "更多操作 侧栏菜单测试" &&
        more.getAttribute("aria-haspopup") === "menu" && more.getAttribute("aria-expanded") === "false" &&
        more.querySelectorAll("svg path").length === 3 && more.querySelectorAll("svg circle").length === 0;
    }), "row actions collapse behind one ellipsis trigger");
    await click(".history-column .history-more");
    await until("the row more opens a menu", () => js(() => Boolean(document.querySelector(".history-row-menu"))));
    assert(await js(() => {
      const menu = document.querySelector(".history-row-menu");
      const s = getComputedStyle(menu);
      const r = menu.getBoundingClientRect();
      const col = document.querySelector(".history-column").getBoundingClientRect();
      const items = [...menu.querySelectorAll(".history-menu-item")];
      const danger = getComputedStyle(items[4]);
      const dark = matchMedia("(prefers-color-scheme: dark)").matches;
      const sep = menu.querySelector(".history-menu-sep");
      const sepStyle = sep ? getComputedStyle(sep) : null;
      const sepRect = sep?.getBoundingClientRect();
      const sepOk = Boolean(sep && sepStyle && sepRect) &&
        sep.getAttribute("role") === "separator" &&
        Math.round(sepRect.width) === 96 && Math.abs(sepRect.height - 0.5) < 0.01 &&
        sepStyle.backgroundColor === (dark ? "rgba(255, 255, 255, 0.17)" : "rgba(0, 0, 0, 0.12)") &&
        sep.previousElementSibling === items[3] && sep.nextElementSibling === items[4] &&
        Math.abs(r.height - 182.5) < 0.5;
      return s.width === "120px" && s.borderRadius === "28px" && s.padding === "4px" && s.rowGap === "2px" &&
        s.backgroundColor === (dark ? "rgba(40, 40, 40, 0.66)" : "rgb(255, 255, 255)") &&
        s.backdropFilter === "blur(30px) saturate(1)" &&
        r.left >= col.left && r.right <= col.right && r.top >= col.top &&
        items.map((e) => e.textContent.trim()).join(",") === "置顶,重命名,分叉,导出回放,删除" &&
        items.every((e) => Math.round(e.getBoundingClientRect().height) === 32 && getComputedStyle(e).fontSize === "13px" && Math.round(e.querySelector("svg").getBoundingClientRect().width) === 14) &&
        danger.color === (dark ? "rgb(252, 165, 165)" : "rgb(185, 28, 28)") && sepOk && document.activeElement === items[0];
    }), "the row menu matches Tabbit's glass panel, item geometry, hairline separator, destructive red and keyboard focus");
    assert(await js(() => {
      const items = [...document.querySelectorAll(".history-row-menu .history-menu-item")];
      return items.length === 5 && !items[2].hasAttribute("title") && !items[4].hasAttribute("title");
    }), "the fork and delete items carry no hover tooltip");
    await js(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    await until("Escape closes the row menu and returns focus to its trigger", () => js(() => !document.querySelector(".history-row-menu") && document.activeElement?.classList.contains("history-more")));

    // Rename dialog (B-067): Tabbit's 420px glass modal on the panel root — a 48px header with a
    // hairline bottom border, a 16px/500 title, a 14px/20 field, Esc hands focus back to the row.
    await click(".history-column .history-more");
    await until("the row more menu reopens for rename", () => js(() => Boolean(document.querySelector(".history-row-menu"))));
    await js(() => [...document.querySelectorAll(".history-row-menu .history-menu-item")].find((item) => item.textContent.trim() === "重命名")?.click());
    const renameGeometry = await (async () => {
      await until("rename opens on the panel root with the field focused", () => js(() => {
        const dialog = document.querySelector(".history-rename-dialog");
        const input = dialog?.querySelector(".history-rename-field input");
        return Boolean(dialog?.getAttribute("role") === "dialog" && input && document.activeElement === input &&
          input.value === "侧栏菜单测试" && input.selectionStart === input.value.length);
      }));
      return js(() => {
        const dialog = document.querySelector(".history-rename-dialog");
        const head = dialog.querySelector(".history-rename-head");
        const title = dialog.querySelector(".history-rename-head h3");
        const input = dialog.querySelector(".history-rename-field input");
        const layer = dialog.parentElement;
        const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
        const r = layer.getBoundingClientRect();
        return {
          size: [Math.round(dialog.getBoundingClientRect().width)], height: Math.round(dialog.getBoundingClientRect().height), radius: getComputedStyle(dialog).borderRadius,
          head: [Math.round(head.getBoundingClientRect().height)], headBorder: getComputedStyle(head).boxShadow,
          title: [getComputedStyle(title).fontSize, getComputedStyle(title).fontWeight],
          input: [getComputedStyle(input).fontSize, getComputedStyle(input).lineHeight],
          insideSidebar: r.left >= sidebar.left - 0.5 && r.right <= sidebar.right + 0.5 && r.top >= sidebar.top - 0.5 && r.bottom <= sidebar.bottom + 0.5,
        };
      });
    })();
    assert.equal(renameGeometry.size[0], 420, `the rename dialog keeps Tabbit's 420px width: ${JSON.stringify(renameGeometry)}`);
    assert.equal(renameGeometry.height, 168, `the rename dialog keeps Tabbit's 168px height (B-067): ${JSON.stringify(renameGeometry)}`);
    assert.equal(renameGeometry.radius, "48px", `the rename dialog keeps Tabbit's 48px radius: ${JSON.stringify(renameGeometry)}`);
    assert.equal(renameGeometry.head[0], 48, `the rename header keeps Tabbit's 48px height: ${JSON.stringify(renameGeometry)}`);
    assert.match(renameGeometry.headBorder, /inset/, `the rename header carries a hairline bottom border: ${JSON.stringify(renameGeometry)}`);
    assert.deepEqual(renameGeometry.title, ["16px", "500"], `the rename title keeps Tabbit's 16px/500: ${JSON.stringify(renameGeometry)}`);
    assert.deepEqual(renameGeometry.input, ["14px", "20px"], `the rename field keeps Tabbit's 14px/20: ${JSON.stringify(renameGeometry)}`);
    assert.equal(renameGeometry.insideSidebar, true, `the rename layer stays inside the sidebar: ${JSON.stringify(renameGeometry)}`);
    await js(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    await until("Escape closes the rename dialog and returns focus to the row more", () => js(() =>
      !document.querySelector(".history-rename-dialog") && document.activeElement?.classList.contains("history-more")));
    await click(".history-column .history-more");
    await until("the row more menu reopens for the rename save", () => js(() => Boolean(document.querySelector(".history-row-menu"))));
    await js(() => [...document.querySelectorAll(".history-row-menu .history-menu-item")].find((item) => item.textContent.trim() === "重命名")?.click());
    await until("rename reopens on the field", () => js(() => document.activeElement === document.querySelector(".history-rename-field input")));
    await js(() => { const input = document.querySelector(".history-rename-field input"); input.focus(); input.select(); document.execCommand("insertText", false, "重命名后的会话"); });
    await click(".history-rename-button.primary");
    await until("saving the rename updates the row title", () => js(() =>
      !document.querySelector(".history-rename-dialog") && document.querySelector(".history-column .history-item")?.textContent.includes("重命名后的会话")));

    // Delete confirmation (B-066): Tabbit's 320px glass modal on the panel root — equal pill
    // buttons with the danger confirm, backdrop click and Esc both hand focus back to the row.
    await click(".history-column .history-more");
    await until("the row more menu reopens for delete", () => js(() => Boolean(document.querySelector(".history-row-menu"))));
    await js(() => [...document.querySelectorAll(".history-row-menu .history-menu-item")].find((item) => item.textContent.trim() === "删除")?.click());
    const confirmGeometry = await (async () => {
      await until("deleting asks for confirmation on the panel-root modal", () => js(() => {
        const modal = document.querySelector(".history-confirm");
        return Boolean(modal?.getAttribute("role") === "dialog" && modal.textContent.includes("删除会话") &&
          document.activeElement === modal.querySelector(".project-modal-cancel"));
      }));
      return js(() => {
        const modal = document.querySelector(".history-confirm");
        const layer = modal.parentElement;
        const cancel = modal.querySelector(".project-modal-cancel");
        const confirm = modal.querySelector(".project-modal-confirm");
        const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
        const r = layer.getBoundingClientRect();
        const rect = (n) => { const b = n.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; };
        const dark = matchMedia("(prefers-color-scheme: dark)").matches;
        return {
          size: rect(modal), radius: getComputedStyle(modal).borderRadius, blur: getComputedStyle(modal).backdropFilter,
          cancel: rect(cancel), confirm: rect(confirm), confirmBg: getComputedStyle(confirm).backgroundColor,
          confirmBgDark: dark ? "rgb(252, 165, 165)" : "rgb(185, 28, 28)",
          insideSidebar: r.left >= sidebar.left - 0.5 && r.right <= sidebar.right + 0.5 && r.top >= sidebar.top - 0.5 && r.bottom <= sidebar.bottom + 0.5,
        };
      });
    })();
    assert.equal(confirmGeometry.size[0], 320, `the delete confirm keeps Tabbit's 320px width: ${JSON.stringify(confirmGeometry)}`);
    assert.equal(confirmGeometry.radius, "48px", `the delete confirm keeps Tabbit's 48px radius: ${JSON.stringify(confirmGeometry)}`);
    assert.match(confirmGeometry.blur, /blur\(30px\)/, `the delete confirm keeps Tabbit's 30px glass blur: ${JSON.stringify(confirmGeometry)}`);
    assert.deepEqual(confirmGeometry.cancel, [135, 32], `the delete confirm cancel keeps Tabbit's pill size: ${JSON.stringify(confirmGeometry)}`);
    assert.deepEqual(confirmGeometry.confirm, [135, 32], `the delete confirm keeps Tabbit's pill size: ${JSON.stringify(confirmGeometry)}`);
    assert.equal(confirmGeometry.confirmBg, confirmGeometry.confirmBgDark,
      `the delete confirm paints the destructive action with the danger token: ${JSON.stringify(confirmGeometry)}`);
    assert.equal(confirmGeometry.insideSidebar, true, `the delete confirm layer stays inside the sidebar: ${JSON.stringify(confirmGeometry)}`);
    await js(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    await until("Escape closes the confirm and returns focus to the row more", () => js(() =>
      !document.querySelector(".history-confirm") && document.activeElement?.classList.contains("history-more")));
    await click(".history-column .history-more");
    await until("the row more menu reopens for the backdrop test", () => js(() => Boolean(document.querySelector(".history-row-menu"))));
    await js(() => [...document.querySelectorAll(".history-row-menu .history-menu-item")].find((item) => item.textContent.trim() === "删除")?.click());
    await until("the confirm reopens for the backdrop test", () => js(() => Boolean(document.querySelector(".history-confirm"))));
    // Synthetic PointerEvent cannot reproduce the compatibility mousedown that a real pointer fires
    // after pointerdown; the real-pointer preventDefault coverage lives in replay-check's confirm test.
    await js(() => { const layer = document.querySelector(".history-confirm-layer"); layer.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true })); });
    await until("the backdrop click closes the confirm and refocuses the row", () => js(() =>
      !document.querySelector(".history-confirm") && document.activeElement?.classList.contains("history-more")));
    await click(".history-column .history-more");
    await until("the row more menu reopens for the final delete", () => js(() => Boolean(document.querySelector(".history-row-menu"))));
    await js(() => [...document.querySelectorAll(".history-row-menu .history-menu-item")].find((item) => item.textContent.trim() === "删除")?.click());
    await until("the confirm reopens for the final delete", () => js(() => Boolean(document.querySelector(".history-confirm"))));
    // A failed delete keeps the dialog open and surfaces the reason inside it (B-068); the
    // list-level error row stays covered by the dialog's own overlay.
    window.webContents.ipc.removeHandler("history:delete");
    window.webContents.ipc.handle("history:delete", () => { throw new Error("历史记录文件被占用，删除失败。"); });
    await click(".history-confirm .project-modal-confirm");
    await until("a failed delete keeps the dialog open and shows the reason inside it", () => js(() => {
      const modal = document.querySelector(".history-confirm");
      const error = modal?.querySelector(".project-modal-body .history-error");
      return Boolean(modal && error?.getAttribute("role") === "alert" &&
        error.textContent.includes("删除失败") && !modal.querySelector(".project-modal-confirm[aria-busy='true']"));
    }));
    assert.equal(await js(() => document.querySelector(".history-confirm .project-modal-confirm").disabled), false,
      "a failed delete re-enables the confirm button for a retry");
    await click(".history-confirm .project-modal-cancel");
    await until("canceling after a failure surfaces the same reason in the list error row", () => js(() => {
      const row = document.querySelector(".history-error-row .history-error");
      return Boolean(!document.querySelector(".history-confirm") && row?.getAttribute("role") === "alert" &&
        row.textContent.includes("删除失败") && document.activeElement?.classList.contains("history-more"));
    }));
    await click(".history-column .history-more");
    await until("the row more menu reopens after the failed delete", () => js(() => Boolean(document.querySelector(".history-row-menu"))));
    await js(() => [...document.querySelectorAll(".history-row-menu .history-menu-item")].find((item) => item.textContent.trim() === "删除")?.click());
    await until("the confirm reopens without the stale dialog error", () => js(() =>
      Boolean(document.querySelector(".history-confirm") && !document.querySelector(".project-modal-body .history-error"))));
    window.webContents.ipc.removeHandler("history:delete");
    window.webContents.ipc.handle("history:delete", () => ({ sessionFile: join(tmpdir(), "shell-menu-row.jsonl") }));
    await click(".history-confirm .project-modal-confirm");
    await until("confirming the delete removes the row and lands focus on the list", () => js(() =>
      !document.querySelector(".history-confirm") && !document.querySelector(".history-column .history-item") &&
      document.activeElement?.classList.contains("history-body")));
  } finally {
    window.webContents.ipc.removeHandler("history:list");
    window.webContents.ipc.removeHandler("history:rename");
    window.webContents.ipc.removeHandler("history:delete");
  }

  // The 项目 group (Tabbit 2.2.29.0's 本地 history, live CDP 2026-12-30): registered projects as
  // rows that open into their own conversations, above the conversations that belong to no project.
  const projectPath = (name) => join(tmpdir(), `pibrowser-shell-${name}`);
  const projectView = {
    selectedProjectId: null,
    projects: [
      { id: "p-alpha", name: "alpha-project", path: projectPath("alpha"), lastOpenedAt: "2026-12-30T00:00:00.000Z", addedAt: "2026-12-01T00:00:00.000Z", pinned: false, localTaskCount: 23 },
      { id: "p-beta", name: "beta-project", path: projectPath("beta"), lastOpenedAt: "2026-12-29T00:00:00.000Z", addedAt: "2026-12-01T00:00:00.000Z", pinned: false, localTaskCount: 1 },
      { id: "p-gamma", name: "gamma-project", path: projectPath("gamma"), lastOpenedAt: "2026-12-28T00:00:00.000Z", addedAt: "2026-12-01T00:00:00.000Z", pinned: false, localTaskCount: 0 },
    ],
  };
  const projectRow = (id, title, minutesAgo, extra = {}) => ({
    id, title, updatedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(), turnCount: 1, mode: "local",
    latestOutcome: "done", starred: false, sessionFile: join(tmpdir(), `${id}.jsonl`), ...extra,
  });
  const alpha = { projectId: "p-alpha", projectName: "alpha-project", projectPath: projectPath("alpha") };
  const beta = { projectId: "p-beta", projectName: "beta-project", projectPath: projectPath("beta") };
  // A project whose registry record was removed: its conversations still remember it.
  const gone = { projectId: "p-gone", projectName: "已移除项目", projectPath: projectPath("gone") };
  const projectHistory = [
    projectRow("proj-beta-1", "beta 最新会话", 1, beta),
    projectRow("proj-alpha-1", "alpha 会话 01", 2, alpha),
    ...Array.from({ length: 21 }, (_, index) => projectRow(`proj-alpha-${index + 2}`, `alpha 会话 ${String(index + 2).padStart(2, "0")}`, 3 + index, alpha)),
    projectRow("proj-gone-1", "已移除项目的会话", 30, gone),
    projectRow("plain-1", "无项目会话 1", 60),
    projectRow("plain-2", "无项目会话 2", 120),
    projectRow("pinned-alpha", "alpha 置顶会话", 180, { ...alpha, starred: true }),
    projectRow("chat-alpha", "对话模式会话", 240, { ...alpha, mode: "chat" }),
  ];
  const projectRowByKey = (key) => `.history-column .history-project-group[data-project-key="${key}"]`;
  // A stateful copy, so a pin survives the column remounting the way the real store does.
  const projectHistoryState = projectHistory.map((row) => ({ ...row }));
  window.webContents.ipc.handle("projects:list", () => projectView);
  window.webContents.ipc.handle("history:list", () => projectHistoryState);
  window.webContents.ipc.handle("history:set-starred", (_event, id, starred) => {
    const row = projectHistoryState.find((item) => item.id === id);
    if (row) row.starred = Boolean(starred);
  });
  window.webContents.ipc.handle("history:get", (_event, id) => {
    const row = projectHistoryState.find((item) => item.id === id);
    if (!row) return null;
    return {
      id: row.id, title: row.title, sessionFile: row.sessionFile, mode: row.mode, turns: [],
      project: row.projectId ? { id: row.projectId, name: row.projectName, path: row.projectPath } : null,
    };
  });
  try {
    window.webContents.send("projects:changed", projectView);
    await click('.history-head button[aria-label="刷新列表"]');
    await until("the 项目 group lists projects with conversations first", () => js(() =>
      [...document.querySelectorAll(".history-column .history-projects .history-project-name")].map((name) => name.textContent).join(",") === "beta-project,alpha-project,已移除项目,gamma-project"));
    assert(await js(() => {
      const section = document.querySelector(".history-column .history-projects");
      const heading = section.querySelector(".history-projects-heading");
      const rows = [...section.querySelectorAll(".history-project-row")];
      const recent = document.querySelector('.history-column section[aria-label="最近"] .history-item');
      const S = getComputedStyle;
      return heading.textContent.trim() === "项目" && heading.getAttribute("aria-expanded") === "true" &&
        rows.every((row) =>
          Math.abs(row.getBoundingClientRect().width - recent.getBoundingClientRect().width) <= 1 &&
          row.querySelector(".history-project-toggle").getAttribute("aria-expanded") === "false" &&
          row.querySelectorAll(".history-project-toggle .panel-icon").length === 2 &&
          Math.round(row.getBoundingClientRect().height) === 32 &&
          Math.round(row.querySelector(".history-project-folder").getBoundingClientRect().width) === 16 &&
          Math.round(row.querySelector(".history-project-chevron").getBoundingClientRect().width) === 14 &&
          S(row.querySelector(".history-project-name")).fontSize === "13px") &&
        Boolean(section.querySelector('.history-projects-add[aria-label="创建项目"]'));
    }), "project rows start collapsed with Tabbit's 32px row, 14px chevron, 16px folder and 13px name");
    assert(await js((goneSelector) => {
      const rows = [...document.querySelectorAll(".history-column .history-project-row")];
      return rows.every((row) => row.matches(":hover") || !row.querySelector(".history-project-new") || getComputedStyle(row.querySelector(".history-project-new")).opacity === "0") &&
        document.querySelector(`${goneSelector} .history-project-new`) === null &&
        document.querySelectorAll(".history-column .history-project-new").length === 3;
    }, projectRowByKey("p-gone")), "the new-chat action waits for hover, and a project the registry no longer knows offers none");
    await focusShell(window, js);
    await until("keyboard focus reveals the hover-gated new-chat, create and heading chevron controls", () => js(() => {
      const S = getComputedStyle;
      const add = [...document.querySelectorAll(".history-column .history-project-new")].find((button) => !button.closest(".history-project-row")?.matches(":hover"));
      if (!add) return true;
      const create = document.querySelector(".history-column .history-projects-add");
      const heading = document.querySelector(".history-column .history-projects-heading");
      add.focus({ focusVisible: true });
      if (S(add).opacity !== "1") return false;
      create.focus({ focusVisible: true });
      if (S(create).opacity !== "1") return false;
      heading.focus({ focusVisible: true });
      return S(heading.querySelector(".panel-icon")).opacity === "1";
    }));
    await until("blurring hides those controls again", () => js(() => {
      document.activeElement?.blur();
      const S = getComputedStyle;
      return [...document.querySelectorAll(".history-column .history-project-row")].every((row) => row.matches(":hover") || !row.querySelector(".history-project-new") || S(row.querySelector(".history-project-new")).opacity === "0") &&
        S(document.querySelector(".history-column .history-projects-add")).opacity === "0" &&
        S(document.querySelector(".history-column .history-projects-heading > .panel-icon")).opacity === "0";
    }));
    assert(await js(() => {
      const texts = (label) => [...document.querySelectorAll(`.history-column section[aria-label="${label}"] .history-text`)].map((node) => node.textContent);
      return JSON.stringify(texts("最近")) === JSON.stringify(["无项目会话 1", "无项目会话 2"]) &&
        JSON.stringify(texts("置顶")) === JSON.stringify(["alpha 置顶会话"]);
    }), "最近 keeps only the conversations without a project and 置顶 keeps the pinned one");
    await click(`${projectRowByKey("p-alpha")} .history-project-toggle`);
    await until("a project opens with five rows and a 展开更多 stepper", () => js((selector) => {
      const row = document.querySelector(selector);
      const nested = row?.querySelectorAll(".history-project-rows .history-item");
      return row?.querySelector(".history-project-toggle").getAttribute("aria-expanded") === "true" && nested.length === 5 &&
        row.querySelector(".history-project-more")?.textContent.trim() === "展开更多（5 / 23）" &&
        getComputedStyle(row.querySelector(".history-project-new")).opacity === "1";
    }, projectRowByKey("p-alpha")));
    await until("the chevron finished turning down", () => js((selector) => {
      const chevron = document.querySelector(`${selector} .history-project-chevron`);
      return chevron !== null && getComputedStyle(chevron).transform === "matrix(0, 1, -1, 0, 0, 0)";
    }, projectRowByKey("p-alpha")));
    assert(await js((selector) => {
      const row = document.querySelector(selector);
      const nested = row.querySelector(".history-project-rows .history-item");
      const recent = document.querySelector('.history-column section[aria-label="最近"] .history-item');
      return Math.round(nested.getBoundingClientRect().left - recent.getBoundingClientRect().left) === 24 &&
        nested.querySelector(".history-project") === null && nested.querySelector(".history-text").textContent === "alpha 会话 01" &&
        row.querySelector(".history-project-rows").id === row.querySelector(".history-project-toggle").getAttribute("aria-controls");
    }, projectRowByKey("p-alpha")), "nested rows sit 24px in, leave the project name to the heading, start with the newest conversation and are wired by aria-controls");
    await click(`${projectRowByKey("p-alpha")} .history-project-more`);
    await until("展开更多 adds ten rows", () => js((selector) => {
      const row = document.querySelector(selector);
      return row?.querySelectorAll(".history-project-rows .history-item").length === 15 &&
        row.querySelector(".history-project-more")?.textContent.trim() === "展开更多（15 / 23）";
    }, projectRowByKey("p-alpha")));
    await click(`${projectRowByKey("p-alpha")} .history-project-more`);
    await until("a second press shows the rest without a stepper", () => js((selector) => {
      const row = document.querySelector(selector);
      return row?.querySelectorAll(".history-project-rows .history-item").length === 23 && !row.querySelector(".history-project-more");
    }, projectRowByKey("p-alpha")));
    await click(`${projectRowByKey("p-alpha")} .history-project-toggle`);
    await until("the project collapses again", () => js((selector) => {
      const row = document.querySelector(selector);
      return row?.querySelector(".history-project-toggle").getAttribute("aria-expanded") === "false" && !row.querySelector(".history-project-rows");
    }, projectRowByKey("p-alpha")));
    await click(`${projectRowByKey("p-gamma")} .history-project-toggle`);
    await until("a project without conversations says 暂无任务", () => js((selector) => {
      const empty = document.querySelector(`${selector} .history-project-empty`);
      return empty?.textContent === "暂无任务" && empty.getAttribute("role") === "status" && !document.querySelector(`${selector} .history-project-more`);
    }, projectRowByKey("p-gamma")));
    await click(`${projectRowByKey("p-beta")} .history-project-toggle`);
    await until("projects fold independently, not as an accordion", () => js(() =>
      [...document.querySelectorAll(".history-column .history-project-toggle[aria-expanded='true']")].map((toggle) => toggle.textContent.trim()).join(",") === "beta-project,gamma-project"));
    await click('.history-column button[aria-label="搜索项目或会话"]');
    await until("search field ready for the project search", () => focused('.history-column input[aria-label="搜索项目或会话"]'));
    await setInput('.history-column input[aria-label="搜索项目或会话"]', "beta");
    await until("a project-name search keeps that project with all its rows", () => js(() => {
      const rows = [...document.querySelectorAll(".history-column .history-project-group")];
      const first = rows[0];
      return rows.length === 1 && first.dataset.projectKey === "p-beta" &&
        first.querySelector(".history-project-toggle").disabled && first.querySelector(".history-project-toggle").getAttribute("aria-expanded") === "true" &&
        first.querySelectorAll(".history-project-rows .history-item").length === 1 &&
        document.querySelector(".history-column .history-projects-heading").disabled && !document.querySelector(".history-column .history-project-more");
    }));
    await setInput('.history-column input[aria-label="搜索项目或会话"]', "zzz-no-match");
    await until("an unmatched search shows Tabbit's empty state", () => js(() =>
      document.querySelector(".history-column .history-projects-empty")?.textContent === "未找到匹配的聊天记录"));
    await keyOn('.history-column input[aria-label="搜索项目或会话"]', "Escape");
    await until("Esc closes the search and restores the groups", () => js(() =>
      !document.querySelector(".history-column .history-search") && document.querySelectorAll(".history-column .history-project-group").length === 4));
    await click(".history-column .history-tab:nth-child(2)");
    await until("the 对话 filter drops the 项目 group", () => js(() =>
      !document.querySelector(".history-column .history-projects") &&
      [...document.querySelectorAll('.history-column section[aria-label="最近"] .history-text')].map((node) => node.textContent).join(",") === "对话模式会话"));
    await click(".history-column .history-tab:nth-child(1)");
    await until("the 本地 filter brings the 项目 group back", () => js(() => Boolean(document.querySelector(".history-column .history-projects"))));
    await click(".history-column .history-projects-heading");
    await until("the 项目 heading folds the whole group", () => js(() => {
      const heading = document.querySelector(".history-column .history-projects-heading");
      const body = document.querySelector(".history-column .history-projects-body");
      return heading.getAttribute("aria-expanded") === "false" && body.hidden && body.id === heading.getAttribute("aria-controls");
    }));
    await click(".history-column .history-projects-heading");
    await until("the 项目 heading unfolds it again", () => js(() =>
      document.querySelector(".history-column .history-projects-heading").getAttribute("aria-expanded") === "true" &&
      !document.querySelector(".history-column .history-projects-body").hidden));
    // Unpinning a project conversation moves it back into a folded project: the project opens with
    // enough rows to keep the moved row in view, and keyboard focus follows it.
    await click(`${projectRowByKey("p-alpha")} .history-project-toggle`);
    await until("alpha is open for the pin round trip", () => js((selector) =>
      document.querySelectorAll(`${selector} .history-project-rows .history-item`).length === 23, projectRowByKey("p-alpha")));
    await js((selector) => document.querySelectorAll(`${selector} .history-project-rows .history-item .history-more`)[7].click(), projectRowByKey("p-alpha"));
    await until("the row menu opens from the project row", () => js(() => Boolean(document.querySelector(".history-row-menu"))));
    await js(() => [...document.querySelectorAll(".history-row-menu .history-menu-item")].find((item) => item.textContent.trim() === "置顶")?.click());
    await until("pinning moves the row to 置顶 and keeps keyboard focus on it", () => js(() =>
      document.querySelector('.history-column section[aria-label="置顶"] [data-more-for="proj-alpha-8"]') === document.activeElement));
    // A pinned conversation has a row in 置顶 and one in its project; an action started from the
    // project copy hands focus back to that copy.
    await js((selector) => document.querySelector(`${selector} [data-more-for="proj-alpha-8"]`).click(), projectRowByKey("p-alpha"));
    await until("the project copy opens the same row menu", () => js(() => Boolean(document.querySelector(".history-row-menu"))));
    await keyOn(".history-row-menu", "Escape");
    await until("closing it returns focus to the project copy", () => js((selector) =>
      document.querySelector(`${selector} [data-more-for="proj-alpha-8"]`) === document.activeElement, projectRowByKey("p-alpha")));
    // A fresh column folds every project and shows five rows again.
    await js(() => document.querySelector('.agent-head button[aria-label="收起历史会话"]').click());
    await until("the column closes after the pin", () => js(() => !document.querySelector(".history-column")));
    await click('.agent-head button[aria-label="展开历史会话"]');
    await until("the fresh column folds alpha again", () => js((selector) => {
      const toggle = document.querySelector(`${selector} .history-project-toggle`);
      return toggle !== null && document.querySelector(`${selector} .history-project-rows`) === null && !toggle.hasAttribute("aria-controls");
    }, projectRowByKey("p-alpha")));
    await js(() => document.querySelector('.history-column section[aria-label="置顶"] [data-more-for="proj-alpha-8"]').click());
    await until("the 置顶 row menu opens", () => js(() => Boolean(document.querySelector(".history-row-menu"))));
    // A timeout here has to say which part was missing: the column or its surface, the project's
    // rows, the moved row's place among them, or the keyboard focus that follows it.
    const unpinDiagnostics = diagState;
    diagState = async () => `${await unpinDiagnostics()} unpin=${JSON.stringify(await js((selector) => {
      const group = document.querySelector(selector);
      return {
        column: Boolean(document.querySelector(".history-column")),
        newTab: Boolean(document.querySelector(".agent-panel.new-tab")),
        expanded: group?.querySelector(".history-project-toggle")?.getAttribute("aria-expanded") ?? null,
        rows: group?.querySelectorAll(".history-project-rows .history-item").length ?? 0,
        more: group?.querySelector(".history-project-more")?.textContent.trim() ?? null,
        rowFocused: group?.querySelector('[data-more-for="proj-alpha-8"]') === document.activeElement,
        pinnedCopy: Boolean(document.querySelector('.history-column section[aria-label="置顶"] [data-more-for="proj-alpha-8"]')),
        menu: Boolean(document.querySelector(".history-row-menu")),
      };
    }, projectRowByKey("p-alpha")))}`;
    try {
      await js(() => [...document.querySelectorAll(".history-row-menu .history-menu-item")].find((item) => item.textContent.trim() === "取消置顶")?.click());
      await until("unpinning reopens the project with the row in view and focused", () => js((selector) =>
        document.querySelector(selector)?.querySelector(".history-project-toggle")?.getAttribute("aria-expanded") === "true" &&
        document.querySelector(`${selector} [data-more-for="proj-alpha-8"]`) === document.activeElement &&
        document.querySelector(`${selector} .history-project-more`)?.textContent.trim() === "展开更多（8 / 23）", projectRowByKey("p-alpha")));
    } finally {
      diagState = unpinDiagnostics;
    }
    await click(`${projectRowByKey("p-alpha")} .history-project-toggle`);
    // Opening a project conversation from the list leaves its project open in the sidebar; a new
    // chat closes it again.
    await click('.history-column button[aria-label="搜索项目或会话"]');
    await until("search field ready for the project conversation", () => focused('.history-column input[aria-label="搜索项目或会话"]'));
    await setInput('.history-column input[aria-label="搜索项目或会话"]', "alpha 会话 01");
    await until("the search finds the project conversation", () => js((selector) =>
      document.querySelectorAll(`${selector} .history-project-rows .history-item`).length === 1, projectRowByKey("p-alpha")));
    await click(`${projectRowByKey("p-alpha")} .history-project-rows .history-item-main`);
    await until("opening the conversation closes the column", () => js(() => !document.querySelector(".history-column")));
    await click('.agent-head button[aria-label="展开历史会话"]');
    await until("the project holding the open conversation starts expanded", () => js((selector) => {
      const row = document.querySelector(selector);
      return row?.querySelector(".history-project-toggle").getAttribute("aria-expanded") === "true" &&
        row.querySelector(".history-project-rows .history-text")?.textContent === "alpha 会话 01";
    }, projectRowByKey("p-alpha")));
    await click('.history-head button[aria-label="新对话"]');
    await until("a new chat closes the column", () => js(() => !document.querySelector(".history-column")));
    await click('.agent-head button[aria-label="展开历史会话"]');
    await until("every project starts collapsed again", () => js(() =>
      document.querySelectorAll(".history-column .history-project-toggle[aria-expanded='true']").length === 0));
    // No conversations at all, with projects registered: the local list shows the projects, and
    // the 对话 filter keeps its own empty state instead of going blank.
    window.webContents.ipc.removeHandler("history:list");
    window.webContents.ipc.handle("history:list", () => []);
    await click('.history-head button[aria-label="刷新列表"]');
    await until("the local list keeps the projects without conversations", () => js(() =>
      [...document.querySelectorAll(".history-column .history-projects .history-project-name")].map((name) => name.textContent).join(",") === "alpha-project,beta-project,gamma-project" &&
      !document.querySelector(".history-column .history-empty")));
    await click(".history-column .history-tab:nth-child(2)");
    await until("the 对话 filter still explains that there are no chats", () => js(() =>
      document.querySelector(".history-column .history-empty")?.textContent.includes("还没有历史会话")));
    window.webContents.ipc.removeHandler("history:list");
    window.webContents.ipc.handle("history:list", () => projectHistoryState);
    await click(".history-column .history-tab:nth-child(1)");
    // A failed registry read keeps the conversations' own groups and offers a retry in place.
    await js(() => document.querySelector('.agent-head button[aria-label="收起历史会话"]').click());
    await until("the column closes for the registry failure test", () => js(() => !document.querySelector(".history-column")));
    window.webContents.ipc.removeHandler("projects:list");
    window.webContents.ipc.handle("projects:list", () => { throw new Error("项目注册表读取失败（验证注入）"); });
    await click('.agent-head button[aria-label="展开历史会话"]');
    await until("a failed registry read shows its reason and a retry", () => js(() =>
      document.querySelector(".history-column .history-projects-error .history-error")?.getAttribute("role") === "alert" &&
      document.querySelector(".history-column .history-projects-error .chip")?.textContent.trim() === "重试" &&
      document.querySelectorAll(".history-column .history-project-group").length === 3 &&
      !document.querySelector(".history-column .history-projects-empty")));
    window.webContents.ipc.removeHandler("projects:list");
    window.webContents.ipc.handle("projects:list", () => projectView);
    await click(".history-column .history-projects-error .chip");
    await until("retrying reads the registry and clears the error", () => js(() =>
      !document.querySelector(".history-column .history-projects-error") &&
      document.querySelectorAll(".history-column .history-project-group").length === 4));
  } finally {
    window.webContents.ipc.removeHandler("projects:list");
    window.webContents.ipc.removeHandler("history:list");
    window.webContents.ipc.removeHandler("history:set-starred");
    window.webContents.ipc.removeHandler("history:get");
  }
  await js(() => document.querySelector('.agent-head button[aria-label="收起历史会话"]').click());
  await until("history column closes and returns focus to the toggle", () => js(() => !document.querySelector(".history-column") &&
    document.activeElement?.matches('.agent-head button[aria-label="展开历史会话"]')));

  // The remaining panel checks exercise the ordinary sidebar rather than the full-page new tab.
  await js(() => window.piBrowser.tabs.navigate("data:text/html,<title>Shell UI test</title>"));
  await until("ordinary page restores the sidebar presentation", () => js(() => Boolean(document.querySelector(".agent-panel:not(.new-tab)"))));
  await until("right panel settles after leaving the new-tab surface", () => js(() => {
    const dark = matchMedia("(prefers-color-scheme: dark)").matches;
    const panel = document.querySelector(".agent-panel:not(.new-tab)");
    const color = dark ? "rgba(255, 255, 255, 0.6)" : "rgba(0, 0, 0, 0.65)";
    return [...panel.querySelectorAll(".agent-head .nav")].every((button) => getComputedStyle(button).color === color) &&
      Math.abs(panel.querySelector(".agent-input").getBoundingClientRect().width - panel.getBoundingClientRect().width) <= 1;
  }));
  assert(await js(() => {
    const dark = matchMedia("(prefers-color-scheme: dark)").matches;
    const sidebar = document.querySelector(".sidebar");
    const panel = document.querySelector(".agent-panel:not(.new-tab)");
    const head = panel.querySelector(".agent-head");
    const buttons = [...panel.querySelectorAll(".agent-head .nav")];
    const card = panel.querySelector(".agent-input");
    const editor = panel.querySelector(".composer-editor");
    const placeholder = panel.querySelector(".composer-placeholder");
    const bar = panel.querySelector(".session-bar");
    const reference = panel.querySelector(".session-reference");
    const modes = panel.querySelector(".mode-pills");
    const activeMode = modes.querySelector('.bar-pill[aria-pressed="true"]');
    const idleMode = modes.querySelector('.bar-pill[aria-pressed="false"]');
    const indicator = getComputedStyle(modes, "::before");
    const model = panel.querySelector(".model-switcher .settings-select-trigger");
    const modelRect = model.getBoundingClientRect();
    const modelIcon = model.querySelector(".model-switcher-icon");
    const S = (element) => getComputedStyle(element);
    return parseFloat(S(sidebar).borderLeftWidth) === 0 &&
      S(panel).backgroundColor === (dark ? "rgb(35, 35, 36)" : "rgb(244, 244, 246)") &&
      Math.round(head.getBoundingClientRect().height) === 32 &&
      buttons.length === 2 && buttons.every((button) => Math.round(button.getBoundingClientRect().width) === 28 && Math.round(button.getBoundingClientRect().height) === 28 &&
        S(button).borderRadius === "50%" && S(button).color === (dark ? "rgba(255, 255, 255, 0.6)" : "rgba(0, 0, 0, 0.65)")) &&
      Math.abs(card.getBoundingClientRect().width - panel.getBoundingClientRect().width) <= 1 &&
      S(card).borderRadius === "14px 14px 12px 12px" && S(card).borderTopWidth === "0px" &&
      S(card).backgroundColor === (dark ? "rgba(178, 178, 178, 0.35)" : "rgba(255, 255, 255, 0.9)") &&
      S(editor).fontSize === "14px" && S(editor).lineHeight === "24px" && S(editor).color === (dark ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)") &&
      S(placeholder).fontSize === "14px" && S(placeholder).lineHeight === "24px" &&
      Math.round(bar.getBoundingClientRect().bottom) === Math.round(card.getBoundingClientRect().bottom - 10) &&
      reference.matches(".session-reference") && /rgba\((?:255, 255, 255, 0\.17|0, 0, 0, 0\.12)\) 0px 0px 0px 0\.5px inset/.test(S(reference).boxShadow) &&
      Math.round(modes.getBoundingClientRect().width) === 72 && Math.round(modes.getBoundingClientRect().height) === 32 &&
      S(modes).backgroundColor === (dark ? "rgba(0, 0, 0, 0.15)" : "rgba(0, 0, 0, 0.06)") && S(modes).padding === "0px 2px" &&
      indicator.width === "32px" && indicator.height === "28px" &&
      indicator.backgroundColor === (dark ? "rgba(255, 255, 255, 0.12)" : "rgba(255, 255, 255, 0.55)") &&
      S(activeMode).backgroundColor === "rgba(0, 0, 0, 0)" && S(activeMode).color === (dark ? "rgba(255, 255, 255, 0.75)" : "rgba(0, 0, 0, 0.75)") &&
      S(idleMode).color === (dark ? "rgba(255, 255, 255, 0.45)" : "rgba(0, 0, 0, 0.45)") &&
      Math.round(modelRect.width) === 32 && Math.round(modelRect.height) === 32 && S(model).borderRadius === "50%" &&
      Boolean(model.getAttribute("aria-label")) && model.textContent === "" && modelIcon?.naturalWidth > 0 &&
      modelIcon.width === 16 && modelIcon.height === 16;
  }), "the right AI panel matches Tabbit's surface, header, composer, editor, reference, segmented modes and model trigger");

  const search = '.agent-head button[aria-label="搜索对话"]';
  await click(search);
  await until("Agent search focus", () => focused(".agent-search input"));
  await key("Escape");
  await until("Agent search returns focus", () => focused(search));
  // The wide-view shortcut was removed; resizing remains available through the drag/keyboard path.
  // Tabbit's right panel shows 新对话 only while a conversation exists; the blank panel keeps
  // 历史会话 / 搜索对话 and has no wide-view action.
  assert.deepEqual(await js(() => [...document.querySelectorAll(".agent-head .head-actions button")].map((button) => button.getAttribute("aria-label"))),
    ["历史会话", "搜索对话"], "the blank sidebar header has no 新对话 or wide-view action");
  // A conversation puts 新对话 back at the left of the action group; using it returns the panel to
  // the blank two-action header (Tabbit 2.1.39: the action exists only while a conversation exists).
  ipcMain.removeHandler("agent:prompt");
  ipcMain.handle("agent:prompt", () => Promise.resolve("sidebar-new-chat"));
  try {
    await js(composerSet, COMPOSER, "侧栏新对话检查");
    await until("the sidebar send button enables", () => js(() => !document.querySelector("button.send[aria-label='发送']")?.disabled));
    await js(() => document.querySelector("button.send[aria-label='发送']").click());
    window.webContents.send("agent:event", "sidebar-new-chat", { kind: "message", text: "侧栏回复" });
    window.webContents.send("agent:event", "sidebar-new-chat", { kind: "done", id: 1, text: "侧栏回复", sessionFile: "sidebar-new-chat.jsonl" });
    await until("the sidebar conversation renders", () => js(() => document.querySelector(".agent-log")?.textContent.includes("侧栏回复")));
    assert.deepEqual(await js(() => [...document.querySelectorAll(".agent-head .head-actions button")].map((button) => button.getAttribute("aria-label"))),
      ["新对话", "历史会话", "搜索对话"], "a sidebar conversation shows 新对话 at the left of the action group");
    assert(await js(() => {
      const button = document.querySelector('.agent-head button[aria-label="新对话"]');
      const next = document.querySelector('.agent-head button[aria-label="历史会话"]').getBoundingClientRect();
      return !button.disabled && button.getBoundingClientRect().right <= next.left;
    }), "the sidebar 新对话 is enabled and sits left of 历史会话");
    await click('.agent-head button[aria-label="新对话"]');
    await until("新对话 returns the sidebar to its blank header", () => js(() =>
      [...document.querySelectorAll(".agent-head .head-actions button")].map((button) => button.getAttribute("aria-label")).join(",") === "历史会话,搜索对话" &&
      document.querySelectorAll(".agent-thread .entry").length === 0));
  } finally {
    ipcMain.removeHandler("agent:prompt");
  }
  const history = '.agent-head button[aria-label="历史会话"]';
  await until("history trigger ready", () => js((selector) => Boolean(document.querySelector(`${selector}:enabled`)), history));
  await click(history);
  await until("history popover opens headless like Tabbit", () => js(() => Boolean(document.querySelector(".history-overlay:not(.closing)")) && !document.querySelector(".history-overlay .history-head")));
  assert(await js(() => document.querySelector(".agent-panel").inert), "the history drawer makes the underlying Agent panel inert");
  assert(await js(() => document.querySelector(".history-overlay").getAttribute("aria-modal") === "true" &&
    Boolean(document.querySelector(".history-backdrop"))), "the sidebar history is a floating modal with a backdrop");
  // B-027: the overlay is an anchored popover, not a full-height drawer — 288px wide, 16px off the
  // panel's right edge, opening below the 32px agent head, and never reaching the sidebar bottom.
  // 288 assumes the default sidebar width; a 280px sidebar clamps it to 248 via max-width.
  // Wait out the scale entrance animation before measuring.
  await until("history popover anchors under the agent head at 288px", () => js(() => { const d = document.querySelector(".history-overlay"); const r = d.getBoundingClientRect(); const s = document.querySelector(".sidebar").getBoundingClientRect(); return r.width === 288 && Math.round(s.right - r.right) === 16 && r.top === s.top + 32 && r.bottom < s.bottom && getComputedStyle(d).borderRadius === "28px" && getComputedStyle(d).maxHeight === "calc(100% - 48px)"; }));
  assert(await js(() => document.querySelectorAll(".history-tabs .history-tab").length === 2 &&
    Boolean(document.querySelector('.history-search input[aria-label="搜索项目或会话"]')) &&
    Boolean(document.querySelector(".history-live")) &&
    Boolean(document.querySelector(".history-empty"))), "history shows mode filters, title search and an empty state");
  await until("history popover takes focus in the search field", () => focused('.history-search input[aria-label="搜索项目或会话"]'));
  await focus(".history-page-related .history-group-toggle");
  assert(await focused(".history-page-related .history-group-toggle"), "the related-conversations fold is keyboard focusable");
  await focus('.history-group[aria-label="全部对话"] .history-group-toggle');
  assert(await focused('.history-group[aria-label="全部对话"] .history-group-toggle'), "the all-conversations fold is keyboard focusable");
  await key("Tab");
  await until("Tab wraps the last history control to the first filter", () => focused(".history-filters .history-tab"));
  // The overlay search field is always mounted; an empty field lets Esc fall through to close the drawer.
  await focus('.history-search input[aria-label="搜索项目或会话"]');
  await key("Escape");
  await until("history drawer returns focus before its exit finishes", async () => await focused(history) &&
    await js(() => !document.querySelector(".agent-panel").inert));
  await click(history);
  await until("history can reopen during its exit transition", () => js(() => Boolean(document.querySelector(".history-overlay:not(.closing)"))));
  await until("reopened history recovers its initial focus", () => focused('.history-search input[aria-label="搜索项目或会话"]'));
  // The overlay field stays mounted: Escape clears a typed query without dismissing the popover.
  await setInput('.history-search input[aria-label="搜索项目或会话"]', "zzz-no-match");
  await until("the overlay search filters through its field", () => js(() =>
    document.querySelector('.history-search input[aria-label="搜索项目或会话"]')?.value === "zzz-no-match"));
  await key("Escape");
  await until("Escape clears the overlay query without closing the popover", () => js(() => {
    const input = document.querySelector('.history-search input[aria-label="搜索项目或会话"]');
    return Boolean(document.querySelector(".history-overlay:not(.closing)")) && input?.value === "" && document.activeElement === input;
  }));
  // B-028: a click on the conversation area must land on the backdrop and dismiss the popover.
  assert(await js(() => { const log = document.querySelector(".agent-log").getBoundingClientRect(); const d = document.querySelector(".history-overlay").getBoundingClientRect(); const el = document.elementFromPoint(Math.max(log.left + 40, d.left - 60), Math.min((log.top + log.bottom) / 2, d.bottom - 10)); if (!el?.classList.contains("history-backdrop")) return false; el.dispatchEvent(new MouseEvent("click", { bubbles: true })); return true; }), "clicking the conversation area dismisses the popover through the backdrop");
  await until("backdrop click dismisses history and returns focus", () => focused(history));
  await until("history exit copy unmounts", () => js(() => !document.querySelector(".history")));

  // Address-focus preservation only applies between ordinary pages: switching onto a new-tab
  // panel tab hands focus to its composer. Pin the cycle with a page tab so the switch target
  // is deterministic regardless of the panel tabs earlier sections left behind.
  const active = await js(async () => (await window.piBrowser.tabs.list()).find((tab) => tab.active).id);
  const switchTarget = await js(() => window.piBrowser.tabs.create("data:text/html,<title>Tab switch target</title>"));
  await until("switch target tab exists", () => js(async (id) => Boolean((await window.piBrowser.tabs.list()).find((tab) => tab.id === id)), switchTarget.id));
  await js((id) => window.piBrowser.tabs.activate(id), switchTarget.id);
  await js((id) => window.piBrowser.tabs.activate(id), active);
  await until("activated tab is back on screen", () => js(async (id) => (await window.piBrowser.tabs.list()).find((tab) => tab.active).id === id, active));
  await focus(".omnibox input");
  await key("Tab", { ctrlKey: true });
  await until("keyboard tab switch", () => js(async (id) => (await window.piBrowser.tabs.list()).find((tab) => tab.active).id !== id, active));
  assert(await focused(".omnibox input"), "tab switching preserves address focus");
  await js(async (id, back) => { await window.piBrowser.tabs.activate(back); await window.piBrowser.tabs.close(id); }, switchTarget.id, active);

  const views = window.contentView.children.filter(isPageView(window));
  await Promise.all(views.map((view) => view.webContents.loadFile(join(__dirname, "pages", "tab-a.html"))));
  await until("active native view", () => views.some((view) => view.getVisible()));
  const page = views.find((view) => view.getVisible());
  const site = '.omnibox button[aria-label="网站信息"]';
  const protocol = page.webContents.session.protocol;
  protocol.handle("https", () => new Response("<!doctype html><title>Site information test</title>", { headers: { "Content-Type": "text/html" } }));
  try {
    await page.webContents.loadURL("https://site.example/");
    await until("web page shows a site information button", () => js((selector) => Boolean(document.querySelector(selector)), site));
    // Page-attachment chip (Tabbit side-panel form): lives inside the input card with a 6px inset —
    // favicon-or-glyph plus the title only; the URL text is gone and stays in the tooltip. The project
    // strip is the card's first row in local mode, so the chip follows it there and only takes the
    // card's top edge in chat mode.
    await until("the page-attachment chip sits inside the input card, 6px from the edges", () => js(() => {
      const card = document.querySelector(".agent-panel .agent-input");
      const chip = card?.querySelector(":scope > .agent-page");
      if (!chip) return false;
      const c = card.getBoundingClientRect();
      const r = chip.getBoundingClientRect();
      const strip = card.querySelector(":scope > .composer-project-row");
      const shown = Boolean(strip) && getComputedStyle(strip).display !== "none";
      const above = shown ? Math.round(r.top - strip.getBoundingClientRect().bottom) : Math.round(r.top - c.top);
      return (shown ? above >= 0 && above <= 8 : above === 6) &&
        Math.round(r.left - c.left) === 6 && Math.round(c.right - r.right) === 6 &&
        Math.round(r.height) === 28 && getComputedStyle(chip).fontSize === "13px" &&
        getComputedStyle(chip.querySelector(".agent-page-title")).fontSize === "12px" &&
        getComputedStyle(chip.querySelector(".agent-page-title")).fontWeight === "500" &&
        !chip.querySelector(".agent-page-label") && !chip.querySelector(".agent-page-url") &&
        Boolean(chip.querySelector(".agent-page-favicon, .panel-icon"));
    }));
    // Unbind capability (B-020, Tabbit side-panel CDP 2026-12-13): the link button toggles the
    // implicit page grant — the row dims and the button flips to 恢复引用; clicking again re-attaches.
    // The button only renders in local mode (chat carries no page grant); switch and restore.
    await js(() => window.piBrowser.agent.setMode("local"));
    await until("the page chip's link button reads 取消引用 while attached", () => js(() =>
      document.querySelector(".agent-panel .agent-page .agent-page-link")?.getAttribute("aria-label") === "取消引用"));
    await click(".agent-panel .agent-page .agent-page-link");
    await until("detaching dims the row and flips the button to 恢复引用", () => js(() => {
      const chip = document.querySelector(".agent-panel .agent-page");
      return Boolean(chip?.classList.contains("agent-page-detached")) &&
        chip?.querySelector(".agent-page-link")?.getAttribute("aria-label") === "恢复引用" &&
        getComputedStyle(chip).opacity === "0.5";
    }));
    await click(".agent-panel .agent-page .agent-page-link");
    await until("re-attaching restores the connected chip", () => js(() => {
      const chip = document.querySelector(".agent-panel .agent-page");
      return Boolean(chip && !chip.classList.contains("agent-page-detached")) &&
        chip?.querySelector(".agent-page-link")?.getAttribute("aria-label") === "取消引用";
    }));
    await js(() => window.piBrowser.agent.setMode("chat")).catch(() => {});

    // Tabbit 2.1.39 selection chip: the full quote stays in the DOM and tooltip, while the inline
    // mention is capped at 160px and ellipsized. A real mouseUp makes the host mirror the selection.
    await js(() => getSelection().removeAllRanges());
    const pageHasFocus = () => page.webContents.executeJavaScript("document.hasFocus()");
    page.webContents.focus();
    await until("the native page holds focus before selecting text", pageHasFocus);
    const quoteText = "长选文排版验证：算法能力是各业务发展的刚需，推荐、搜索、风控、增长、治理、供给运营等都希望用前沿算法提升模型效果与业务指标。".repeat(4);
    await page.webContents.executeJavaScript(`(() => {
      document.body.innerHTML = ${JSON.stringify(`<p id="quote-fixture">${quoteText}</p>`)};
      const paragraph = document.querySelector("#quote-fixture");
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    })()`);
    page.webContents.sendInputEvent({ type: "mouseUp", x: 20, y: 20, button: "left", clickCount: 1 });
    await until("a long selection stays a 160px inline chip without horizontal overflow", () => js((expected) => {
      const chip = document.querySelector(".agent-panel .quote-chip");
      const editor = document.querySelector(".agent-panel .composer-editor");
      if (!chip || !editor) return false;
      const rect = chip.getBoundingClientRect();
      return chip.querySelector(".quote-chip-text")?.textContent === expected && chip.title === expected &&
        rect.width <= 160 && Math.round(rect.height) === 24 && getComputedStyle(chip).backgroundColor === "rgba(0, 0, 0, 0)" &&
        !chip.querySelector(".quote-chip-origin") && Boolean(chip.querySelector(".panel-icon")) &&
        editor.scrollWidth <= editor.clientWidth + 1 && chip.closest(".composer-chip-node").getBoundingClientRect().width <= 160;
    }, quoteText));
    assert(await js(() => !document.querySelector(".agent-panel .composer-editor").contains(getSelection().anchorNode)),
      "mirroring a native page selection does not create a caret in the composer");
    assert(await pageHasFocus(), "mirroring a native page selection leaves keyboard focus in the page");
    for (const width of [280, 360, 560]) {
      await js((value) => window.piBrowser.shell.setPanelWidth(value), width);
      await until(`the quote chip does not overflow a ${width}px sidebar`, () => js(() => {
        const chip = document.querySelector(".agent-panel .quote-chip");
        const editor = document.querySelector(".agent-panel .composer-editor");
        return chip.getBoundingClientRect().width <= 160 && editor.scrollWidth <= editor.clientWidth + 1;
      }));
    }
    await js(() => window.piBrowser.shell.setPanelWidth(344));
    await until("the quote chip returns with the working sidebar width", () => js(() =>
      document.querySelector(".sidebar").getBoundingClientRect().width === 344));
    await js(() => window.piBrowser.settings.setTheme("light"));
    await until("the quote chip also fits the light sidebar", () => js(() => {
      const chip = document.querySelector(".agent-panel .quote-chip");
      const editor = document.querySelector(".agent-panel .composer-editor");
      return matchMedia("(prefers-color-scheme: light)").matches &&
        chip.getBoundingClientRect().width <= 160 && editor.scrollWidth <= editor.clientWidth + 1;
    }));
    await writeWindowCapture(join(tmpdir(), "pibrowser-selection-quote-light.png"), window);
    await js(() => window.piBrowser.settings.setTheme("dark"));
    await until("the dark quote chip is ready for hover", () => js(() => matchMedia("(prefers-color-scheme: dark)").matches));
    await writeWindowCapture(join(tmpdir(), "pibrowser-selection-quote-dark.png"), window);
    const quotePoint = await js(() => {
      const rect = document.querySelector(".agent-panel .quote-chip").getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    });
    window.webContents.sendInputEvent({ type: "mouseMove", x: 12, y: 12 });
    await until("the quote remove control is hidden at rest", () => js(() =>
      getComputedStyle(document.querySelector(".agent-panel .quote-chip-remove")).opacity === "0"));
    window.webContents.sendInputEvent({ type: "mouseMove", ...quotePoint });
    await until("hover reveals the quote remove control without expanding the chip", () => js(() => {
      const chip = document.querySelector(".agent-panel .quote-chip");
      return getComputedStyle(chip.querySelector(".quote-chip-remove")).opacity === "1" &&
        getComputedStyle(chip.querySelector(".quote-chip-text")).clipPath !== "none" &&
        chip.getBoundingClientRect().width <= 160;
    }));
    window.webContents.sendInputEvent({ type: "mouseMove", x: 12, y: 12 });
    await until("the quote remove control hides again after hover", () => js(() =>
      getComputedStyle(document.querySelector(".agent-panel .quote-chip-remove")).opacity === "0"));
    const editorPoint = await js(() => {
      const rect = document.querySelector(".agent-panel .composer-editor").getBoundingClientRect();
      return { x: Math.round(rect.right - 10), y: Math.round(rect.top + 12) };
    });
    window.webContents.focus();
    window.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...editorPoint });
    window.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...editorPoint });
    await until("clicking the composer creates an editing caret", () => js(() => {
      const editor = document.querySelector(".agent-panel .composer-editor");
      const selection = getSelection();
      return document.hasFocus() && document.activeElement === editor && selection.isCollapsed && editor.contains(selection.anchorNode);
    }));
    await window.webContents.insertText("补充问题");
    await until("the composer accepts typed text alongside the page quote", () => js(() =>
      document.querySelector(".agent-panel .composer-editor [data-lexical-text]")?.textContent === "补充问题" &&
      Boolean(document.querySelector(".agent-panel .quote-chip"))));
    await js(() => document.querySelector(".agent-panel .quote-chip-remove").focus());
    await until("keyboard focus reveals the quote remove control", () => js(() =>
      document.activeElement === document.querySelector(".agent-panel .quote-chip-remove") &&
      getComputedStyle(document.querySelector(".agent-panel .quote-chip-remove")).opacity === "1"));
    await js(() => document.querySelector(".agent-panel .quote-chip-remove").click());
    await until("removing the quote clears the chip and restores editor focus", () => js(() =>
      !document.querySelector(".agent-panel .quote-chip") && document.activeElement === document.querySelector(".agent-panel .composer-editor")));
    await js(composerSet, COMPOSER, "");
    await page.webContents.executeJavaScript("getSelection().removeAllRanges()");
    page.webContents.sendInputEvent({ type: "mouseUp", x: 20, y: 20, button: "left", clickCount: 1 });
    window.webContents.sendInputEvent({ type: "mouseMove", x: 12, y: 12 });

    assert(await js((selector) => {
      const button = document.querySelector(selector);
      const input = document.querySelector(".omnibox input");
      const icon = button.getBoundingClientRect();
      const field = input.getBoundingClientRect();
      return icon.left > field.left && icon.top > field.top && icon.bottom < field.bottom &&
        icon.right < field.left + parseFloat(getComputedStyle(input).paddingLeft) &&
        button.contains(document.elementFromPoint(icon.left + icon.width / 2, icon.top + icon.height / 2));
    }, site), "the site button sits inside the address pill, before the URL text, and is clickable");
    const anchored = await js(() => {
      const { left, bottom } = document.querySelector(".omnibox input").getBoundingClientRect();
      return { x: Math.round(left), y: Math.round(bottom + 4) };
    });
    // The omnibox suggestions and shell tooltip views stay attached and may also be visible while the
    // site info popup is open; the host query marker identifies the site info view.
    const floatingView = () => window.contentView.children.find((child) => child.webContents &&
      child.webContents !== window.webContents && !views.includes(child) && child.getVisible() &&
      child.webContents.getURL().includes("host="));
    const openSite = async () => {
      await click(site);
      await until("site information takes focus in a separate native view", async () => {
        const popup = floatingView();
        return popup?.getVisible() && await popup.webContents.executeJavaScript(`
          document.activeElement?.matches('[role="dialog"]') &&
          getComputedStyle(document.querySelector('.site-panel header button')).outlineStyle === "none" &&
          document.querySelector('[role="dialog"]').textContent.includes("site.example") &&
          !window.piBrowser && document.querySelector('[role="dialog"]').scrollHeight <= innerHeight`);
      });
      const popup = floatingView();
      // The main process focuses the popup when it opens; the harness window can still lose OS focus,
      // so focus it explicitly before the key events below are sent to this view.
      popup.webContents.focus();
      // webContents.isFocused() also reports false when the harness window is not the frontmost application;
      // the popup's own document focus is the condition the key events below depend on.
      await until("site information popup holds the keyboard focus", () => popup.webContents.executeJavaScript(`
        document.hasFocus() && document.activeElement?.matches('[role="dialog"]')`));
      return popup;
    };
    const pageBounds = page.getBounds();
    const popup = await openSite();
    const bounds = popup.getBounds();
    assert.deepEqual({ x: bounds.x, y: bounds.y }, anchored, "the native popup aligns with the omnibox");
    assert(bounds.y + bounds.height > pageBounds.y && window.contentView.children.indexOf(popup) > window.contentView.children.indexOf(page),
      "the native popup overlaps and is stacked above the page view");
    assert(page.getVisible(), "the underlying page remains visible");
    assert.deepEqual(page.getBounds(), pageBounds, "opening site info does not move or resize the page");
    popup.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    await until("Escape removes the floating view and restores trigger focus", async () => !floatingView() &&
      await focused(`${site}[aria-expanded="false"]`));

    const reopen = await openSite();
    await reopen.webContents.executeJavaScript(`document.querySelector('.site-panel header button').click()`);
    await until("the close button removes the floating view and restores focus", async () => !floatingView() && await focused(site));

    const keyboard = await openSite();
    const pressTab = () => {
      keyboard.webContents.sendInputEvent({ type: "keyDown", keyCode: "Tab" });
      keyboard.webContents.sendInputEvent({ type: "keyUp", keyCode: "Tab" });
    };
    pressTab();
    await until("Tab gives the close button a visible keyboard focus ring", () => keyboard.webContents.executeJavaScript(`
      document.activeElement?.ariaLabel === "关闭站点信息" && getComputedStyle(document.activeElement).outlineStyle === "solid"`));
    pressTab();
    await until("Tab past the close button continues to the URL field", async () => !floatingView() && await focused(".omnibox input"));

    await openSite();
    await click(site);
    await until("clicking the trigger again closes the popup instead of reopening it", async () => !floatingView() &&
      await focused(`${site}[aria-expanded="false"]`));

    await openSite();
    await page.webContents.executeJavaScript(`document.addEventListener('click', () => { document.title = 'Page clicked'; }, { once: true })`);
    const outside = { x: pageBounds.width - 16, y: 100 };
    page.webContents.sendInputEvent({ type: "mouseMove", ...outside });
    assert(floatingView(), "moving the pointer off the popup does not dismiss it");
    page.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...outside });
    page.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...outside });
    await until("outside clicks dismiss the floating view and reach the page", () => !floatingView() && page.webContents.getTitle() === "Page clicked");
    assert.equal(page.webContents.getURL(), "https://site.example/", "closing site info does not navigate the page");

    await openSite();
    await page.webContents.loadURL("https://other.example/");
    await until("navigation removes the previous site's popup", async () => !floatingView() &&
      await js((selector) => document.querySelector(selector)?.ariaExpanded === "false", site));
  } finally {
    protocol.unhandle("https");
    await page.webContents.loadFile(join(__dirname, "pages", "tab-a.html"));
  }
  await verifyNavigationError(page, js);
  await verifyPendingAddress(page, js);
  const verticalTabs = () => appItems("查看").find((item) => item.label === "显示垂直标签页");
  const bookmarksBar = () => appItems("书签").find((item) => item.label === "显示书签栏");
  // The strip is only rendered once a bookmark exists; the preference alone must not leave a blank band.
  if (!bookmarksBar().checked) bookmarksBar().click();
  // The native page view follows the same rule: flush with the header while the bar is not drawn.
  await until("empty bookmarks bar stays hidden with the preference on", async () => !await js(() => Boolean(document.querySelector(".bookmarks-bar"))) &&
    page.getBounds().y === await js(() => document.querySelector(".topbar").getBoundingClientRect().bottom));
  await js(() => window.piBrowser.bookmarks.add("示例站点", "https://example.com/", ""));
  await until("first bookmark reveals the bar", async () => await js(() => Boolean(document.querySelector(".bookmarks-bar"))) &&
    page.getBounds().y === await js(() => document.querySelector(".bookmarks-bar").getBoundingClientRect().bottom));
  for (const vertical of [false, true]) {
    const layout = vertical ? "vertical" : "horizontal";
    if (verticalTabs().checked !== vertical) verticalTabs().click();
    await until(`${layout} tab layout`, () => js((vertical, top, rail) => {
      const topSlot = document.querySelector(top);
      const verticalSlot = document.querySelector(rail);
      const bounds = document.querySelector(".topbar").getBoundingClientRect();
      if (vertical) return !topSlot && verticalSlot?.getBoundingClientRect().right === bounds.left;
      return !verticalSlot && topSlot?.getBoundingClientRect().bottom === bounds.top;
    }, vertical, topTabsSlot, verticalTabsSlot));
    for (const bookmarks of [false, true]) {
      if (bookmarksBar().checked !== bookmarks) bookmarksBar().click();
      await until(`bookmarks bar ${bookmarks}`, () => js((shown) => Boolean(document.querySelector(".bookmarks-bar")) === shown, bookmarks));
      for (const theme of ["light", "dark"]) {
        nativeTheme.themeSource = theme;
        await until(`${theme} color scheme`, () => js((theme) => matchMedia(`(prefers-color-scheme: ${theme})`).matches, theme));
        for (const width of [280, 360, 560, 708]) {
          window.setContentSize(width === 560 ? 940 : 1180, 690);
          await js((width) => window.piBrowser.shell.setPanelWidth(width), width);
          await until(`${layout}, bookmarks ${bookmarks}, ${theme}: sidebar ${width} and native alignment`, async () => {
            const shell = await js(() => {
              const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
              const header = document.querySelector(".topbar").getBoundingClientRect();
              const bookmarks = document.querySelector(".bookmarks-bar")?.getBoundingClientRect();
              const composer = document.querySelector(".agent-composer");
              return {
                width: sidebar.width,
                left: sidebar.left,
                pageLeft: header.left,
                pageTop: bookmarks?.bottom ?? header.bottom,
                address: document.querySelector(".omnibox input").getBoundingClientRect().width,
                composerFits: composer.scrollWidth <= composer.clientWidth,
              };
            });
            const bounds = page.getBounds();
            return shell.width === width && bounds.x === shell.pageLeft && bounds.y === shell.pageTop &&
              bounds.x + bounds.width === shell.left && shell.address >= 100 && shell.composerFits;
          });
        }
        await chooseBrowserMenu(window, js, "settings");
        await until("settings focus and native view hidden", async () => !page.getVisible() && await focused('input[aria-label="搜索设置"]'));
        await closeSettingsTab(js);
        await until("closing the settings tab restores the native view", async () => page.getVisible() && !await js(() => Boolean(document.querySelector(".settings"))));
      }
    }
  }
  await js(() => window.piBrowser.shell.setPanelWidth(344));
  await until("keyboard setup restores the 344px panel", () => js(() => document.querySelector(".panel-resizer").getAttribute("aria-valuenow") === "344"));
  await until("panel handle is hidden without hover or focus", () => js(() =>
    Number(getComputedStyle(document.querySelector(".panel-resizer"), "::after").opacity) === 0));
  await focus(".panel-resizer");
  window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Right" });
  window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Right" });
  await until("ArrowRight narrows the panel by the native 50px step", () => js(() => document.querySelector(".panel-resizer").getAttribute("aria-valuenow") === "294"));
  window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Left" });
  window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Left" });
  await until("ArrowLeft widens the panel by the native 50px step", () => js(() => document.querySelector(".panel-resizer").getAttribute("aria-valuenow") === "344"));
  window.webContents.debugger.attach("1.3");
  try {
    const { root } = await window.webContents.debugger.sendCommand("DOM.getDocument");
    const { nodeId } = await window.webContents.debugger.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: ".panel-resizer" });
    await window.webContents.debugger.sendCommand("CSS.enable");
    await window.webContents.debugger.sendCommand("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["focus-visible"] });
    await until("keyboard focus shows the 4 by 24 handle and its focus ring without a drag edge", () => js(() => {
      const grip = document.querySelector(".panel-resizer");
      const handle = getComputedStyle(grip, "::after");
      return grip.matches(":focus-visible") && getComputedStyle(grip).outlineStyle === "none" &&
        getComputedStyle(grip, "::before").content === "none" && Number(handle.opacity) === 1 &&
        handle.width === "4px" && handle.height === "24px" && handle.left === "2px" &&
        handle.borderRadius === "2px" && handle.outlineStyle === "solid" && handle.outlineWidth === "2px";
    }));
    await window.webContents.debugger.sendCommand("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
  } finally { window.webContents.debugger.detach(); }
  await js(() => document.querySelector(".panel-resizer").blur());
  await js(() => window.piBrowser.shell.setPanelWidth(280));
  await until("pointer setup restores the 280px panel", () => js(() => document.querySelector(".panel-resizer").getAttribute("aria-valuenow") === "280"));
  const panelGrip = await js(() => {
    const grip = document.querySelector(".panel-resizer").getBoundingClientRect();
    const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
    return { x: grip.left + grip.width / 2, y: grip.top + 200, width: grip.width, inside: grip.left === sidebar.left };
  });
  assert(panelGrip.width === 9 && panelGrip.inside, "the panel has a 9px grip inside the sidebar edge");
  assert(await js(() => !document.querySelector(".panel-resizer").hasAttribute("title")), "hovering the panel grip does not show a tooltip");
  window.webContents.debugger.attach("1.3");
  try {
    await window.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", x: panelGrip.x, y: panelGrip.y, button: "left", buttons: 1, clickCount: 1 });
    await until("panel drag state and short handle appear on press without a full-height edge", () => js(() => {
      const grip = document.querySelector(".panel-resizer");
      return grip.classList.contains("dragging") && document.body.classList.contains("panel-dragging") &&
        getComputedStyle(grip, "::before").content === "none" && Number(getComputedStyle(grip, "::after").opacity) > 0;
    }));
    assert(await js(() => getComputedStyle(document.querySelector(".panel-resizer")).outlineStyle === "none"),
      "pointer dragging never outlines the full-height panel grip");
    await window.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: panelGrip.x - 64, y: panelGrip.y, button: "left", buttons: 1 });
    await until("panel and native page follow the same drag frame", async () => await js(() => document.querySelector(".panel-resizer").getAttribute("aria-valuenow") === "344") &&
      page.getBounds().x + page.getBounds().width === Math.round(panelGrip.x - panelGrip.width / 2 - 64));
    const firstRelease = { x: panelGrip.x - 64, y: panelGrip.y };
    await window.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", ...firstRelease, button: "left", buttons: 0, clickCount: 1 });
    await until("first pointer release clears the drag state", () => js(() => !document.querySelector(".panel-resizer").classList.contains("dragging") &&
      !document.body.classList.contains("panel-dragging")));
    assert(await js(() => document.activeElement !== document.querySelector(".panel-resizer")),
      "the first pointer drag must not leave keyboard focus on the grip");
    const { root } = await window.webContents.debugger.sendCommand("DOM.getDocument");
    const { nodeId } = await window.webContents.debugger.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: ".panel-resizer" });
    await window.webContents.debugger.sendCommand("CSS.enable");
    // A native child view may take hover during synthetic input; keep it explicitly on the grip to
    // check the case where a trackpad pointer is still on the divider after release.
    await window.webContents.debugger.sendCommand("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover"] });
    await until("the short handle stays visible while hovering over the released grip without a full-height edge", () => js(() => {
      const grip = document.querySelector(".panel-resizer");
      return getComputedStyle(grip, "::before").content === "none" && Number(getComputedStyle(grip, "::after").opacity) > 0;
    }));
    await window.webContents.debugger.sendCommand("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
    // Start a second drag without clicking anywhere else first.
    await window.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", ...firstRelease, button: "left", buttons: 1, clickCount: 1 });
    const maxWidth = Math.floor(window.getContentBounds().width * 0.6);
    await window.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: panelGrip.y, button: "left", buttons: 1 });
    await until("dragging farther left caps the panel at 60% of the whole window", async () =>
      page.getBounds().x + page.getBounds().width === window.getContentBounds().width - maxWidth &&
      await js((max) => {
        const grip = document.querySelector(".panel-resizer");
        return Number(grip.getAttribute("aria-valuenow")) === max && Number(grip.getAttribute("aria-valuemax")) === max;
      }, maxWidth));
    await window.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x: 10, y: panelGrip.y, button: "left", buttons: 0, clickCount: 1 });
    await until("panel drag state clears on release", () => js(() => !document.querySelector(".panel-resizer").classList.contains("dragging") &&
      !document.body.classList.contains("panel-dragging")));
  } finally { window.webContents.debugger.detach(); }
  // CSS rects can be fractional at non-integer display scales (e.g. 150% on Windows), while
  // Electron's native view bounds stay whole DIPs; compare geometry with a sub-pixel tolerance.
  const panelAligned = (width, max) => js((width, max, pageRight) => {
    const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
    const grip = document.querySelector(".panel-resizer");
    const near = (a, b) => Math.abs(a - b) <= 1;
    return near(sidebar.width, width) && near(sidebar.left, pageRight) && Number(grip.getAttribute("aria-valuemax")) === max;
  }, width, max, page.getBounds().x + page.getBounds().width);
  await js(() => window.piBrowser.shell.setPanelWidth(344));
  await until("sidebar restores its normal width", () => panelAligned(344, 708));
  await js(() => window.piBrowser.shell.setPanelWidth(2000));
  await until("the main process clamps a width above 60%", () => panelAligned(708, 708));
  assert(await panelAligned(708, 708), "the main process and native page share the clamped width");
  window.setContentSize(801, 690);
  // Non-integer display scales round setContentSize to a nearby DIP width (801 -> 802 at 150%),
  // so derive the 60% clamp from the actual content bounds instead of hard-coding 480.
  const narrowMax = Math.floor(window.getContentBounds().width * 0.6);
  await until("narrower windows clamp the sidebar and native view together", () => panelAligned(narrowMax, narrowMax));
  window.setContentSize(1180, 690);
  const grownMax = Math.floor(window.getContentBounds().width * 0.6);
  await until("growing the window restores the preferred width", () => panelAligned(grownMax, grownMax));
  await js(() => window.piBrowser.shell.setPanelWidth(344));
  await until("sidebar returns to its working width", () => panelAligned(344, 708));
  // The shell toggle animates native page bounds and the React sidebar together. Check a frame in
  // flight, a quick reversal from that frame, and reduced motion's immediate final geometry.
  await js(() => window.piBrowser.shell.togglePanel(true));
  const firstHideWidth = await js(() => document.querySelector(".sidebar").getBoundingClientRect().width);
  assert(firstHideWidth > 280 && firstHideWidth <= 344,
    `the first hide frame stays near the visible width instead of flashing closed (got ${firstHideWidth})`);
  await until("sidebar hide begins from the visible width instead of snapping", () => js((pageRight) => {
    const width = document.querySelector(".sidebar").getBoundingClientRect().width;
    return width > 0 && width < 344 && document.querySelector(".sidebar").getBoundingClientRect().left === pageRight &&
      document.querySelector(".sidebar").inert === false && document.querySelector(".agent-panel").inert;
  }, page.getBounds().x + page.getBounds().width));
  await js(() => window.piBrowser.shell.togglePanel(true));
  await until("quick sidebar reversal continues from the in-flight width", () => js(() => {
    const sidebar = document.querySelector(".sidebar");
    return sidebar.getBoundingClientRect().width > 0 && !document.querySelector(".agent-panel").inert;
  }));
  await until("quick sidebar reversal settles fully open", () => panelAligned(344, 708));
  await js(() => window.piBrowser.shell.togglePanel(false));
  // The main process lays the native page out inside the handler, so its geometry is final here;
  // only React's commit of the hidden sidebar lands later, so the DOM is read two frames on.
  const hiddenPageRight = page.getBounds().x + page.getBounds().width;
  const contentWidth = window.getContentBounds().width;
  await js(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await js(() => ({
    hidden: document.querySelector("#agent-sidebar").hidden,
    pressed: document.querySelector(".chat-toggle").getAttribute("aria-pressed"),
  })), { hidden: true, pressed: "false" }, "reduced-motion sidebar hide is immediate");
  assert.equal(hiddenPageRight, contentWidth, "the native page fills the content area as soon as the panel hides");
  await until("closed toggle restores the product mark", () => js(() =>
    Number(getComputedStyle(document.querySelector(".chat-toggle-logo")).opacity) === 1));
  await js(() => window.piBrowser.shell.togglePanel(false));
  await until("reduced-motion sidebar show is immediate and aligned", () => panelAligned(344, 708));
  await until("the open sidebar toggle shows its collapse glyph", () => js(() =>
    Number(getComputedStyle(document.querySelector(".chat-toggle .toolbar-icon")).opacity) === 1));
  await focus(".browser-menu-trigger");

  appItems("编辑").find((item) => item.label === "查找").submenu.items.find((item) => item.label === "查找…").click();
  await until("find is focused", () => focused(".findbar input"));
  assert(await js((y) => document.querySelector(".findbar").getBoundingClientRect().bottom <= y, page.getBounds().y), "find bar stays outside the native view");
  await key("Escape", { isComposing: true });
  assert(await focused(".findbar input"), "IME Escape does not close Find");
  await key("Escape");
  await until("Find Escape restores focus", () => focused(".browser-menu-trigger"));

  window.webContents.debugger.attach("1.3");
  try {
    await window.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await until("reduced motion tokens", () => js(() => ["--motion-fast", "--motion-pop", "--motion-panel"].every((token) => getComputedStyle(document.documentElement).getPropertyValue(token).trim() === "0ms")));
    await verifyAgentScrolling(window, js);
    await verifyMarkdownBlocks(window, js);
  } finally { window.webContents.debugger.detach(); }
  console.log("PASS: omnibox site button and native popup stacking, shell focus, keyboard tab switch and resize, light/dark, both tab layouts, bookmarks bar, sidebar drag and 60% window clamp, native view alignment and visibility, Find IME guard, reduced motion and Agent Markdown/tool detail scrolling");
  await verifyFullScreenLights(window, js);
  await verifyParallelConversations(window, js, until);
}

// Parallel conversations (ADR 0020): events are routed by task id, so two conversations can run at
// once without mixing, a new conversation moves the running one to the background, and the history
// list switches back to a running conversation. The real prompt handler is replaced with a fake that
// returns task ids, so no model or key is involved.
async function verifyParallelConversations(window, js, until) {
  const { ipcMain } = require("electron");
  let seq = 0;
  ipcMain.removeHandler("agent:prompt");
  ipcMain.handle("agent:prompt", () => Promise.resolve(`synthetic-${++seq}`));
  // The project-picker section left the window in chat mode; the history column opens on the 本地
  // filter (the profile default), so the conversations submitted here must run in local mode to be listed.
  await js(() => window.piBrowser.agent.setMode("local"));
  // A fresh blank tab guarantees the full-page panel (and its event subscription) is mounted.
  await js(() => window.piBrowser.tabs.create());
  await until("parallel test tab ready", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab.empty [role='textbox'][aria-label='输入任务']"))));
  const send = (taskId, event) => window.webContents.send("agent:event", taskId, event);
  const thread = () => js(() => ({
    taskId: document.querySelector(".agent-thread").dataset.taskId ?? null,
    text: [...document.querySelectorAll(".entry.agent:not(.error) .md")].map((node) => node.textContent.trim()),
  }));
  const submit = async (text) => {
    await js(composerSet, COMPOSER, text);
    await until("send button enables", () => js(() => !document.querySelector("button.send[aria-label='发送']").disabled));
    await js(() => document.querySelector("button.send[aria-label='发送']").click());
    await until("prompt attaches to its task", async () => /^synthetic-\d+$/.test((await thread()).taskId ?? ""));
    return (await thread()).taskId;
  };
  const a = await submit("第一个会话");
  // The session surface has no page header: its actions live in the sidebar, behind one corner toggle.
  await js(() => document.querySelector(".sidebar-toggle").click());
  await until("the sidebar opens", () => js(() => Boolean(document.querySelector(".history-column"))));
  await js(() => document.querySelector('.history-head button[aria-label="新对话"]').click());
  await until("new conversation opens an empty thread", async () => { const t = await thread(); return t.taskId === null && t.text.length === 0; });
  const b = await submit("第二个会话");
  assert.notEqual(a, b, "each conversation gets its own task");
  send(a, { kind: "text_delta", delta: "A 的" });
  send(b, { kind: "text_delta", delta: "B 的" });
  send(a, { kind: "text_delta", delta: "回复" });
  send(b, { kind: "text_delta", delta: "回复" });
  send(a, { kind: "message", text: "A 的回复" });
  send(b, { kind: "message", text: "B 的回复" });
  await until("only the active conversation's text is on screen", async () => JSON.stringify((await thread()).text) === JSON.stringify(["B 的回复"]));
  assert(await js(() => !document.querySelector(".agent-log").textContent.includes("A 的回复")), "the background conversation never leaks into the active thread");
  await until("the history column closes behind the new conversation", () => js(() => !document.querySelector(".history-column")));
  assert(await js(() => !document.querySelector(".agent-thread").textContent.includes("个会话在后台回复")), "the active thread has no background reply banner");
  await js(() => document.querySelector(".sidebar-toggle").click());
  await until("history lists the running conversations", () => js(() => {
    const rows = [...document.querySelectorAll(".history-column .history-item.live")];
    return rows.length === 2 && rows.some((row) => row.textContent.includes("第一个会话")) && rows.some((row) => row.textContent.includes("当前"));
  }));
  // Folding is an overlay-only behavior; the column keeps Tabbit's static plain-text headers (B-026).
  assert(await js(() => Boolean(document.querySelector(".history-column .history-group-title")) &&
    !document.querySelector(".history-column .history-group-toggle")), "the column keeps plain headers and never renders fold toggles");
  await js(() => [...document.querySelectorAll(".history-column .history-item.live")].find((row) => row.textContent.includes("第一个会话")).click());
  await until("switching back shows the first conversation intact", async () => { const t = await thread(); return t.taskId === a && JSON.stringify(t.text) === JSON.stringify(["A 的回复"]); });
  assert(await js(() => {
    const status = document.querySelector(".agent-status");
    return status?.textContent === "执行中" && Boolean(status.querySelector(".agent-status-dot"));
  }), "reopening a running conversation shows the ordinary execution status and dot");
  // Picking a live conversation closes the history column, like picking a stored one.
  send(b, { kind: "done", id: 2, text: "B 的回复", sessionFile: "b.jsonl" });
  send(a, { kind: "text_delta", delta: "仍在" });
  send(a, { kind: "message", text: "仍在继续" });
  await until("the active conversation keeps streaming", async () => JSON.stringify((await thread()).text) === JSON.stringify(["A 的回复", "仍在继续"]));
  await js(() => document.querySelector(".sidebar-toggle").click());
  const liveTitles = () => js(() => [...document.querySelectorAll(".history-column .history-item.live")].map((row) => row.textContent));
  await until("the finished conversation leaves the running list", async () => { const rows = await liveTitles(); return rows.length === 1 && rows[0].includes("第一个会话"); });
  send(a, { kind: "done", id: 1, text: "仍在继续", sessionFile: "a.jsonl" });
  await until("nothing is left running", async () => (await liveTitles()).length === 0 && (await thread()).taskId === null);
  await js(() => document.querySelector('.history-head button[aria-label="收起侧边栏"]').click());
  await until("history column closes", () => js(() => !document.querySelector(".history-column")));
  await until("collapsing the sidebar returns focus to the page's toggle", () => js(() =>
    document.activeElement?.matches(".sidebar-toggle") === true));
  // Sending from the session surface keeps the sidebar open and its actions in place.
  await js(() => document.querySelector(".sidebar-toggle").click());
  await until("history column reopens", () => js(() => Boolean(document.querySelector(".history-column"))));
  // Resolve to a boolean: Animation objects cannot cross back to the main process.
  await js(async () => { await Promise.all(document.querySelector(".agent-panel").getAnimations().map((animation) => animation.finished)); return true; });
  const toggleRect = () => js(() => { const r = document.querySelector('.history-head button[aria-label="收起侧边栏"]').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; });
  const before = await toggleRect();
  await submit("第三条");
  send("synthetic-3", { kind: "done", id: 3, text: "ok", sessionFile: "c.jsonl" });
  assert(await js(() => Boolean(document.querySelector(".history-column"))), "sending leaves the sidebar open");
  assert.deepEqual(await toggleRect(), before, "the sidebar's actions keep their position after sending");
  // Regression: the thread centers its conversation column with side padding, the composer shares it
  // via width + align-self. A global `.history-open` style once collapsed the thread to its content
  // width and pushed the conversation to the left edge of the drawer.
  assert(await js(() => {
    const log = document.querySelector(".agent-log");
    const style = getComputedStyle(log);
    const rect = log.getBoundingClientRect();
    const composer = document.querySelector(".agent-composer").getBoundingClientRect();
    const left = rect.left + parseFloat(style.paddingLeft);
    const right = rect.right - parseFloat(style.paddingRight);
    return Math.abs(left - composer.left) <= 1 && Math.abs(right - composer.right) <= 1;
  }), "with the history column open, the conversation column aligns with the composer");
  assert(await js(() => {
    const bubble = [...document.querySelectorAll(".user-bubble")].at(-1);
    const row = bubble?.closest(".entry-row");
    if (!bubble || !row) return false;
    // The row spans the column; the bubble sits against its right edge, inside the row's 8px inset.
    return Math.abs(row.getBoundingClientRect().right - bubble.getBoundingClientRect().right - 8) <= 1;
  }), "the user's bubble sits flush against the right edge of the conversation column");
  // The session surface has no page header at all. With the sidebar open the page keeps no toggle of
  // its own: the sidebar's collapse control is the only way back.
  assert(await js(() => !document.querySelector(".agent-panel .agent-head") && !document.querySelector(".new-tab-title") &&
    Boolean(document.querySelector(".history-column")) && !document.querySelector(".sidebar-toggle") &&
    Boolean(document.querySelector('.history-head button[aria-label="收起侧边栏"]'))),
  "the session surface shows no page header or title row, and the open sidebar owns the only control");
  console.log("PASS: parallel conversations route events by task, run in the background and switch via the sidebar; sending keeps it open and the conversation aligned with the composer");
  await verifyPerTabConversations(window, js, until);
}

// Conversations belong to tabs (ADR 0020): a blank tab that never sent a conversation keeps its
// default state, and switching tabs swaps the panel to each tab's own conversation.
async function verifyPerTabConversations(window, js, until) {
  const { ipcMain } = require("electron");
  ipcMain.removeHandler("agent:prompt");
  ipcMain.handle("agent:prompt", () => Promise.resolve("synthetic-per-tab"));
  const list = () => js(async () => (await window.piBrowser.tabs.list()).map((tab) => ({ id: tab.id, active: tab.active })));
  await js(() => window.piBrowser.tabs.create());
  const home = (await list()).find((tab) => tab.active).id;
  await js(() => window.piBrowser.tabs.create());
  const chat = (await list()).find((tab) => tab.active).id;
  await until("second blank tab starts a fresh conversation", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab.empty"))));
  const send = (taskId, event) => window.webContents.send("agent:event", taskId, event);
  await js(composerSet, COMPOSER, "标签页自己的会话");
  await until("send button enables", () => js(() => !document.querySelector("button.send[aria-label='发送']").disabled));
  await js(() => document.querySelector("button.send[aria-label='发送']").click());
  send("synthetic-per-tab", { kind: "text_delta", delta: "B 页的" });
  send("synthetic-per-tab", { kind: "text_delta", delta: "回复" });
  send("synthetic-per-tab", { kind: "message", text: "B 页的回复" });
  await until("the conversation appears on its own tab", () => js(() => document.querySelector(".agent-log").textContent.includes("B 页的回复")));
  // Switch back to the blank tab that never sent anything: it must stay in its default state.
  await js((id) => window.piBrowser.tabs.activate(id), home);
  await until("the untouched tab keeps its default state", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab.empty")) &&
    !document.querySelector(".agent-log").textContent.includes("B 页的回复")));
  assert(await js(() => document.querySelector(".agent-thread").dataset.taskId === undefined), "the untouched tab shows no task");
  // Switching back to the second tab shows its own conversation, not a fresh draft.
  await js((id) => window.piBrowser.tabs.activate(id), chat);
  await until("the conversation returns with its tab", () => js(() => document.querySelector(".agent-log").textContent.includes("B 页的回复") &&
    document.querySelector(".agent-thread").dataset.taskId === "synthetic-per-tab"));
  send("synthetic-per-tab", { kind: "done", id: 9, text: "B 页的回复", sessionFile: "per-tab.jsonl" });
  await until("the conversation settles", () => js(() => document.querySelector(".agent-thread").dataset.taskId === undefined));
  console.log("PASS: conversations belong to tabs - an untouched blank tab keeps its default state and each tab shows its own conversation");
}

// Native macOS fullscreen hides the system traffic lights; the strip draws stand-ins and the title
// goes blank so the revealed title bar carries no app name.
async function verifyFullScreenLights(window, js) {
  if (process.platform !== "darwin") return;
  const before = window.getTitle();
  window.setFullScreen(true);
  await until("stand-in traffic lights in fullscreen", async () => window.isFullScreen() &&
    await js(() => document.querySelectorAll(".window-lights .light").length === 3));
  assert.equal(window.getTitle(), "", "the window title is blank in native fullscreen");
  assert(await js(() => document.querySelector(".window-lights").getBoundingClientRect().left === 12), "the stand-ins sit at the native traffic-light position");
  await js(() => document.querySelector('.window-lights .light[aria-label="退出全屏"]').click());
  await until("stand-in lights leave with fullscreen", async () => !window.isFullScreen() && await js(() => !document.querySelector(".window-lights")));
  assert.equal(window.getTitle(), before, "the window title is restored after fullscreen");
  console.log("PASS: native macOS fullscreen draws stand-in traffic lights and restores the window title");
}

/** A page that has not answered yet is still shown by its address, as Chrome does, instead of an empty
 * bar left over from the about:blank the tab started on. */
async function verifyPendingAddress(page, js) {
  const protocol = page.webContents.session.protocol;
  const url = "https://slow.example/article?page=2";
  let answer;
  protocol.handle("https", (request) => request.url === url
    ? new Promise((resolve) => { answer = resolve; })
    : new Response("<!doctype html><title>Recovered</title>", { headers: { "Content-Type": "text/html" } }));
  const active = () => js(async () => (await window.piBrowser.tabs.list()).find((tab) => tab.active));
  try {
    await js((url) => window.piBrowser.tabs.navigate(url), url);
    await until("a navigation that has not committed yet shows its address in the omnibox", async () =>
      page.webContents.isLoading() && page.webContents.getURL().startsWith("file:") &&
      (await active()).url === url && await js(() => document.querySelector(".omnibox input").value === "slow.example/article?page=2"));
    assert.equal((await active()).loading, true);
    answer(new Response("<!doctype html><title>Slow page</title>", { headers: { "Content-Type": "text/html" } }));
    await until("the committed page keeps the same address", async () => !page.webContents.isLoading() &&
      page.webContents.getURL() === url && (await active()).url === url);
  } finally {
    protocol.unhandle("https");
    await page.webContents.loadFile(join(__dirname, "pages", "tab-a.html"));
  }
  console.log("PASS: a loading page shows its pending address before commit");
}

async function verifyNavigationError(page, js) {
  const protocol = page.webContents.session.protocol;
  const url = "https://unavailable.example/docs?q=one";
  let attempts = 0;
  let available = false;
  protocol.handle("https", (request) => {
    if (request.url === url) {
      attempts++;
      if (!available) return Response.error();
    }
    return new Response("<!doctype html><title>Recovered</title><p>Page loaded</p>", { headers: { "Content-Type": "text/html" } });
  });
  const active = () => js(async () => (await window.piBrowser.tabs.list()).find((tab) => tab.active));
  const errorVisible = () => js((url) => {
    const error = document.querySelector(".navigation-error");
    const address = document.querySelector(".omnibox input");
    return error?.querySelector("code")?.textContent.startsWith("ERR_") && error.querySelector("button:enabled") &&
      address.value === url && !document.querySelector(".site-trigger");
  }, url);
  try {
    await js((url) => window.piBrowser.tabs.navigate(url), url);
    await until("failed navigation keeps the target URL and renders a retry action", async () => !page.getVisible() && await errorVisible());
    assert.equal((await active()).url, url);
    assert(!(await js(() => window.piBrowser.browserHistory.list())).some((entry) => entry.url === url), "failed requests are not saved as visits");
    await js(() => window.piBrowser.tabs.back());
    await until("Back restores the previous page and clears the error", async () => page.getVisible() && !page.webContents.isLoading() &&
      (await active()).url.startsWith("file:") && !(await active()).navigationError);
    await js(() => window.piBrowser.tabs.forward());
    await until("Forward returns directly to the failure without a synthetic history entry", async () => !page.getVisible() && await errorVisible());

    const beforeReload = attempts;
    await js(() => document.querySelector('button[aria-label="重新加载"]').click());
    await until("toolbar Reload retries the failed URL", async () => attempts > beforeReload && await errorVisible());
    available = true;
    await js(() => document.querySelector(".navigation-error button").click());
    await until("retry recovers at the same URL", async () => page.getVisible() && !page.webContents.isLoading() &&
      page.webContents.getURL() === url && !(await active()).navigationError);
    await js(() => window.piBrowser.tabs.back());
    await until("retry did not add any extra Back step", async () => page.getVisible() && !page.webContents.isLoading() &&
      (await active()).url.startsWith("file:"));
  } finally {
    protocol.unhandle("https");
    await page.webContents.loadFile(join(__dirname, "pages", "tab-a.html"));
  }
  console.log("PASS: failed navigation address, retry, and native Back/Forward history");
}

async function verifyExecutionFolding(window, js) {
  await js(() => window.piBrowser.agent.setMode("local"));
  await js(() => window.piBrowser.tabs.create());
  await until("blank local session", () => js(() => Boolean(document.querySelector(".agent-panel.new-tab.empty"))));
  let count = 0;
  const promptHandler = ipcMain._invokeHandlers.get("agent:prompt");
  ipcMain.removeHandler("agent:prompt");
  ipcMain.handle("agent:prompt", () => `execution-fold-${++count}`);
  const submit = async (text) => {
    await js(composerSet, COMPOSER, text);
    await until("execution prompt can send", () => js(() => document.querySelector("button.send[aria-label='发送']")?.disabled === false));
    const id = `execution-fold-${count + 1}`;
    await js(() => document.querySelector("button.send[aria-label='发送']").click());
    await until("execution task attached", () => js((id) => document.querySelector(".agent-thread")?.dataset.taskId === id, id));
    return (event) => window.webContents.send("agent:event", id, event);
  };
  const head = ".tool-group-head";
  const final = "## 核对结论\n\n- 第一项\n- 第二项";
  const source = "回合中的过程说明";
  const start = (callId, tool) => ({ kind: "tool", phase: "start", callId, tool, input: JSON.stringify({ path: callId }) });
  const end = (callId, tool, exitCode = 0) => ({ kind: "tool", phase: "end", callId, tool, exitCode, durationMs: 300, output: "返回内容" });
  try {
    const send = await submit("分组检查");
    const sources = [{ url: "https://example.test/source", title: "引用的核对页面" }];
    send({ kind: "sources", sources });
    send({ kind: "thinking", text: "计划先读两个文件" });
    send({ kind: "message", phase: "commentary", text: source });
    send(start("first", "read"));
    await until("the running timeline shows the prose and the tool with its details closed", () => js((source) =>
      document.querySelector(".agent-log").textContent.includes(source) &&
      !document.querySelector(".tool-group-head") &&
      document.querySelector('.entry.tool[data-tool="read"] button')?.getAttribute("aria-expanded") === "false", source));
    send(end("first", "read"));
    send(start("second", "read"));
    send(end("second", "read"));
    send(start("before-steer", "bash"));
    send({ kind: "steered", queueId: "execution-steer", text: "继续核对" });
    send(end("before-steer", "bash", 7));
    send({ kind: "message", phase: "commentary", text: "追问后的说明" });
    send(start("after-steer", "bash"));
    send(end("after-steer", "bash"));
    send({ kind: "file", path: join(tmpdir(), "fold-result.txt") });
    send({ kind: "text_delta", delta: final });
    await until("the streamed answer stays visible and both process segments collapse", () => js((head, source) => {
      const log = document.querySelector(".agent-log");
      const groups = [...log.querySelectorAll(head)];
      const answer = log.querySelector(".entry.agent.streaming");
      return groups.length === 2 && groups.every((group) => group.getAttribute("aria-expanded") === "false") &&
        !log.textContent.includes(source) && !log.textContent.includes("追问后的说明") && !log.querySelector(".tool-stage") &&
        Boolean(answer) && !answer.querySelector(".message-footer") && answer.querySelector("h2")?.textContent === "核对结论" &&
        answer.querySelectorAll("li").length === 2 && answer.querySelector(".source-chip")?.textContent === "引用的核对页面" &&
        log.querySelector(".file-card .file-name")?.textContent === "fold-result.txt";
    }, head, source));
    send({ kind: "message", phase: "final_answer", text: final });
    send({ kind: "done", id: 1, text: final, sessionFile: "" });
    await until("the settled group shows one turn duration and the final reply has its footer", () => js(() =>
      document.querySelectorAll(".tool-group-duration").length === 1 && Boolean(document.querySelector(".agent-log .message-footer"))));
    await js(() => document.querySelector(".sidebar-toggle")?.click());
    await until("session history reveals the search action", () => js(() => Boolean(document.querySelector('.history-head button[aria-label="搜索对话"]'))));
    await js(() => document.querySelector('.history-head button[aria-label="搜索对话"]').click());
    await until("the conversation search is ready", () => js(() => Boolean(document.querySelector(".agent-search input"))));
    await js((text) => {
      const input = document.querySelector(".agent-search input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, source);
    await until("search reveals the matching folded commentary", () => js((text) =>
      document.querySelector(".agent-log .entry.agent.process")?.textContent.trim() === text &&
      document.querySelector(".agent-search .hint")?.textContent === "1 条匹配" && !document.querySelector(".tool-group-head"), source));
    await js(() => document.querySelector(".agent-search input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await until("closing search restores both folded segments", () => js(() => !document.querySelector(".agent-search") &&
      document.querySelectorAll('.tool-group-head[aria-expanded="false"]').length === 2));

    await js(() => document.querySelector(".tool-group-head").focus());
    window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Space" });
    window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Space" });
    await until("keyboard opening reveals only its own segment in order", () => js((source) => {
      const log = document.querySelector(".agent-log");
      const text = log.textContent;
      const stage = log.querySelector(".tool-stage-head");
      const groups = [...log.querySelectorAll(".tool-group-head")];
      return groups[0]?.getAttribute("aria-expanded") === "true" && groups[1]?.getAttribute("aria-expanded") === "false" &&
        document.activeElement === groups[0] && stage?.textContent.includes("读取了文件、运行了命令") &&
        text.indexOf(source) < text.indexOf("读取了文件、运行了命令") && text.indexOf("读取了文件、运行了命令") < text.indexOf("继续核对");
    }, source));
    await js(() => document.querySelector(".tool-stage-head").click());
    await until("repeated operations and the failed command are drillable", () => js(() =>
      document.querySelector(".tool-run-head")?.textContent.includes("读取文件 ×2") &&
      document.querySelector('.entry.tool[data-tool="bash"] .tool-state')?.textContent === "失败"));
    await js(() => document.querySelector('.entry.tool[data-tool="bash"] button').click());
    await until("the failed command retains its exit code", () => js(() => document.querySelector(".tool-exit")?.textContent === "退出码 7"));

    const stop = await submit("停止检查");
    stop({ kind: "message", phase: "commentary", text: "停止前的说明" });
    stop(start("unfinished", "write"));
    stop({ kind: "cancelled", id: 2, sessionFile: "" });
    await until("stopping retains the timeline and incomplete command", () => js(() => {
      const log = document.querySelector(".agent-log");
      return log.querySelectorAll(".tool-group-head").length === 2 && log.textContent.includes("停止前的说明") &&
        log.textContent.includes("已暂停生成") && [...log.querySelectorAll(".tool-stage-head")].some((button) => button.textContent.includes("修改了文件"));
    }));
    console.log("PASS: local execution timeline, streaming fold, steered sections, search, sources, files, keyboard disclosure, failed and stopped commands");
  } finally {
    ipcMain.removeHandler("agent:prompt");
    ipcMain.handle("agent:prompt", promptHandler);
  }
}

async function verifyAgentScrolling(window, js) {
  const short = ".md-code:first-of-type .md-code-pre";
  const tall = ".md-code:last-of-type .md-code-pre";
  const table = ".md-table-wrap";
  const detail = ".tool-output";
  const text = [
    ...Array.from({ length: 20 }, (_, i) => `Conversation intro ${i + 1}`), "",
    "```text", "long-line-".repeat(24), "```", "",
    "| Heading |", "| --- |", "| Table content |", "",
    "```text", ...Array.from({ length: 40 }, (_, i) => `Line ${i + 1}`), "```", "",
    ...Array.from({ length: 45 }, (_, i) => `Conversation line ${i + 1}`),
  ].join("\n");
  const send = (event) => window.webContents.send("agent:event", null, event);
  send({ kind: "message", text });
  send({ kind: "tool", phase: "start", callId: "scroll-test", tool: "bash", input: JSON.stringify({ command: "seq 1 40" }) });
  // A running node opens itself: the command is already there, the return and the exit code are not.
  await until("a running node opens itself with its command and no exit code yet", () => js(() => {
    const node = [...document.querySelectorAll(".tool-node")].find((item) => item.querySelector(".tool-command")?.textContent === "seq 1 40");
    return Boolean(node) && node.querySelector(".tool-output")?.textContent.includes("等待命令返回") && !node.querySelector(".tool-exit");
  }));
  send({ kind: "tool", phase: "end", callId: "scroll-test", tool: "bash", durationMs: 100, exitCode: 0, output: "Tool result line\n".repeat(40) });
  // Two short reads of the same kind form a run, the level that caps its own height.
  send({ kind: "tool", phase: "start", callId: "read-1", tool: "read", input: JSON.stringify({ path: "AGENTS.md" }) });
  send({ kind: "tool", phase: "end", callId: "read-1", tool: "read", durationMs: 20, output: "first read\n" });
  send({ kind: "tool", phase: "start", callId: "read-2", tool: "read", input: JSON.stringify({ path: "ARCHITECTURE.md" }) });
  send({ kind: "tool", phase: "end", callId: "read-2", tool: "read", durationMs: 20, output: "second read\n" });
  const tail = "Conversation after the tool";
  send({ kind: "message", text: `${tail}\n`.repeat(40) });
  await until("Agent conversation renders and follows the tail", () => js((tail) => {
    const log = document.querySelector(".agent-log");
    return log.textContent.includes(tail) && log.scrollHeight - log.clientHeight - log.scrollTop < 1;
  }, tail));
  await until("the finished node closes itself", () => js(() =>
    ![...document.querySelectorAll(".tool-node")].some((item) => item.querySelector(".tool-command")?.textContent === "seq 1 40")));
  await js(() => document.querySelector('.tool-group-head[aria-expanded="false"]')?.click());
  await until("the turn row carries its elapsed time after the chevron", () => js(() => {
    const head = document.querySelector(".tool-group-head");
    return Boolean(head) && head.querySelector(".tool-group-duration")?.textContent.startsWith("用时 ") &&
      head.querySelector(".tool-group-title")?.textContent === "执行步骤";
  }));
  await until("the stage row says what its steps did", () => js(() =>
    [...document.querySelectorAll(".tool-stage-head")].some((head) => head.textContent.includes("运行了命令")) &&
    [...document.querySelectorAll(".tool-stage-head")].some((head) => head.textContent.includes("读取了文件"))));
  await js(() => {
    for (const head of document.querySelectorAll('.tool-stage-head[aria-expanded="false"]')) head.click();
  });
  await until("the repeated calls read as one collapsed run", () => js(() => {
    const run = [...document.querySelectorAll(".tool-run-head")].find((head) => head.textContent.includes("读取文件 ×2"));
    return Boolean(run) && run.getAttribute("aria-expanded") === "false" && !run.parentElement.querySelector(".tool-run-body");
  }));
  await js(() => {
    [...document.querySelectorAll(".tool-run-head")].find((head) => head.textContent.includes("读取文件 ×2"))?.click();
  });
  await until("the run's body caps its own height", () => js(() => {
    // B-014 (re-measured 2026-12-14 on Tabbit 2.0.50): the step list draws a 1px left rule, and the
    // run body keeps its height cap so a long task stays inside the panel.
    const body = document.querySelector(".tool-run-body");
    // Fractional display scales snap a 1px CSS border to one device pixel (0.667px at 150%).
    const border = body ? getComputedStyle(body).borderLeftWidth : "";
    return Boolean(body) && getComputedStyle(body).maxHeight === "384px" &&
      getComputedStyle(body).borderLeftStyle === "solid" && Math.abs(parseFloat(border) - 1) <= 0.5;
  }));
  await js(() => {
    [...document.querySelectorAll(".tool-run-head")].find((head) => head.textContent.includes("读取文件 ×2"))?.click();
    [...document.querySelectorAll(".entry.tool")]
      .find((item) => item.dataset.tool === "bash")?.querySelector(".tool-toggle").click();
  });
  await until("the node shows command, return and exit code", () => js(() => {
    const node = [...document.querySelectorAll(".tool-node")].find((item) => item.querySelector(".tool-command")?.textContent === "seq 1 40");
    return Boolean(node) && node.querySelector(".tool-output")?.textContent.includes("Tool result line") &&
      node.querySelector(".tool-exit")?.textContent === "退出码 0" && node.querySelector(".tool-more")?.textContent === "展开更多输出";
  }));
  // The node opens on the return's recent tail (its last 12 lines), not on the whole output.
  await until("the node opens on the recent tail of the return", () => js(() => {
    const node = [...document.querySelectorAll(".tool-node")].find((item) => item.querySelector(".tool-command")?.textContent === "seq 1 40");
    const output = node?.querySelector(".tool-output");
    return Boolean(output) && output.textContent.split("\n").length === 12 && output.textContent.length < 680;
  }));
  await js(() => {
    const node = [...document.querySelectorAll(".tool-node")].find((item) => item.querySelector(".tool-command")?.textContent === "seq 1 40");
    node?.querySelector(".tool-more").click();
  });
  await until("the whole return stays capped and offers the recent tail again", () => js(() => {
    const node = [...document.querySelectorAll(".tool-node")].find((item) => item.querySelector(".tool-command")?.textContent === "seq 1 40");
    const output = node?.querySelector(".tool-output");
    return Boolean(output) && output.textContent.split("\n").length === 41 && output.scrollHeight > output.clientHeight &&
      node.querySelector(".tool-more")?.textContent === "仅显示最近输出";
  }));
  await until("expanded command return overflows vertically", () => js((selector) => {
    const block = document.querySelector(selector);
    return block.clientHeight > 0 && block.scrollHeight > block.clientHeight;
  }, detail));
  if (process.env.PI_BROWSER_AI_SCREENSHOT_DIR) {
    await js(() => document.querySelector(".tool-node")?.scrollIntoView({ block: "center" }));
    await new Promise((resolve) => setTimeout(resolve, 200));
    await writeWindowCapture(join(process.env.PI_BROWSER_AI_SCREENSHOT_DIR, "execution-node.png"), window);
  }

  const position = (selector) => js((selector) => {
    const block = document.querySelector(selector);
    return { log: block.closest(".agent-log").scrollTop, top: block.scrollTop, left: block.scrollLeft, max: block.scrollHeight - block.clientHeight };
  }, selector);
  const wheel = async (selector, deltaX, deltaY) => {
    const { x, y, hit } = await js((selector) => {
      const rect = document.querySelector(selector).getBoundingClientRect();
      const x = Math.round(rect.left + rect.width / 2);
      const y = Math.round(rect.top + rect.height / 2);
      return { x, y, hit: Boolean(document.elementFromPoint(x, y)?.closest(selector)) };
    }, selector);
    assert(hit, `wheel hits ${selector} at (${x}, ${y})`);
    // Dispatch trusted input so Chromium runs its native scroll chaining.
    await window.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX, deltaY });
  };
  const center = (selector) => js((selector) => document.querySelector(selector).scrollIntoView({ block: "center" }), selector);

  await center(short);
  assert(await js((selector) => {
    const block = document.querySelector(selector);
    return block.scrollHeight === block.clientHeight && block.scrollWidth > block.clientWidth;
  }, short), "the short code block overflows only horizontally");
  let before = await position(short);
  await wheel(short, 0, 70);
  await until("vertical wheel over short code scrolls the Agent log", async () => (await position(short)).log > before.log);
  before = await position(short);
  await wheel(short, 70, 0);
  await until("horizontal wheel scrolls the code block", async () => (await position(short)).left > before.left);
  assert.equal((await position(short)).log, before.log, "horizontal code scrolling does not move the Agent log");

  await center(table);
  before = await position(table);
  await wheel(table, 0, 70);
  await until("vertical wheel over a Markdown table scrolls the Agent log", async () => (await position(table)).log > before.log);

  for (const [selector, label] of [[tall, "tall Markdown code"], [detail, "the node's command return"]]) {
    await center(selector);
    before = await position(selector);
    await wheel(selector, 0, 70);
    await until(`vertical wheel scrolls ${label} internally`, async () => (await position(selector)).top > before.top);
    assert.equal((await position(selector)).log, before.log, `the Agent log stays put while ${label} can scroll`);

    for (const direction of [1, -1]) {
      const edge = direction === 1 ? "bottom" : "top";
      await center(selector);
      await js((selector, direction) => {
        const block = document.querySelector(selector);
        block.scrollTop = direction === 1 ? block.scrollHeight - block.clientHeight - 20 : 20;
      }, selector, direction);
      await wheel(selector, 0, 24 * direction);
      await until(`vertical wheel reaches the ${edge} of ${label}`, async () => {
        const { top, max } = await position(selector);
        return Math.abs(top - (direction === 1 ? max : 0)) < 1;
      });
      before = await position(selector);
      await wheel(selector, 0, 70 * direction);
      await until(`vertical wheel at the ${edge} of ${label} scrolls the Agent log`, async () => ((await position(selector)).log - before.log) * direction > 0);
    }
  }
}

// Markdown blocks carry their own actions the way the reference panel does: a code block shows its
// language, downloads and folds; a table offers copy-as-Markdown, CSV download and an expanded view.
async function verifyMarkdownBlocks(window, js) {
  const code = 'def hello(name: str) -> str:\n    return f"hi {name}"';
  const text = [
    "Text with ~~gone~~ and bare https://example.com/path, plus [OpenAI](https://openai.com).", "",
    "- [ ] todo one", "- [x] todo two", "",
    "```python", code, "```", "",
    "| Feature | PI 浏览器 |", "| --- | --- |", "| Code copy | yes |",
  ].join("\n");
  const send = (event) => window.webContents.send("agent:event", null, event);
  send({ kind: "message", text });
  // The message is located by its code block's language label, independent of entry ordering.
  const rootOf = (label) => `[...document.querySelectorAll(".md-code-lang")].find((el) => el.textContent === "${label}")?.closest(".md")`;
  const conditions = (code) => js((code) => {
    const root = [...document.querySelectorAll(".md-code-lang")].find((el) => el.textContent === "PYTHON")?.closest(".md");
    const bare = root?.querySelector("a.md-link-bare");
    const tasks = root?.querySelectorAll("li.md-task");
    const cell = (index) => tasks?.[index]?.querySelector(".md-task-box");
    return {
      strike: root?.querySelector("del.md-del")?.textContent === "gone",
      bareText: bare?.textContent === "https://example.com/path",
      bareHref: bare?.getAttribute("href") === "https://example.com/path",
      bareComma: root?.textContent.includes("path, plus"),
      linkText: root?.querySelector("a.md-link:not(.md-link-bare)")?.textContent === "OpenAI",
      taskCount: tasks?.length === 2,
      taskStates: cell(0)?.getAttribute("aria-label") === "未完成" && cell(1)?.getAttribute("aria-label") === "已完成" &&
        !cell(0)?.classList.contains("done") && Boolean(cell(1)?.classList.contains("done")),
      taskText: tasks?.[0]?.textContent.includes("todo one") && tasks?.[1]?.textContent.includes("todo two"),
      langLabel: root?.querySelector(".md-code-lang")?.textContent === "PYTHON",
      codeText: root?.querySelector(".md-code-pre code")?.textContent === code &&
        root?.querySelectorAll(".md-code-pre .tok-keyword").length === 2 &&
        root?.querySelector(".md-code-pre .tok-string")?.textContent === '"hi {name}"' &&
        [...root?.querySelectorAll(".md-code-pre .tok") ?? []].every((node) => node.closest("code") !== null),
      noFold: !root?.querySelector('button[aria-label="收起代码"]'),
    };
  }, code);
  await until("rich Markdown renders inline and block additions", async () => {
    const results = await conditions(code);
    const failed = Object.keys(results).filter((key) => !results[key]);
    if (failed.length) console.log("MD-FAILED-CONDITIONS:", failed);
    return failed.length === 0;
  });

  // Copies are captured at the renderer's clipboard API, the one copyText() writes through.
  const captureCopies = () => js(() => {
    window.__copied = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: (text) => { window.__copied.push(text); return Promise.resolve(); } } });
  });
  await captureCopies();
  await js(`() => (${rootOf("PYTHON")}).querySelector('button[aria-label="复制代码"]').click()`);
  await until("code copy puts the raw code on the clipboard", () => js((code) => window.__copied[0] === code, code));

  // The download goes through the shell's download manager into the system Downloads folder; an
  // earlier run's file makes it add " (n)" before the extension.
  const savedAs = (name) => {
    const [stem, extension] = name.split(".");
    const pattern = new RegExp(`(^|[\\\\/])${stem}( \\(\\d+\\))?\\.${extension}$`);
    return (entry) => entry.state === "completed" && pattern.test(entry.savePath);
  };
  await js(`() => (${rootOf("PYTHON")}).querySelector('button[aria-label="下载代码"]').click()`);
  let saved = null;
  await until("code download reaches the download manager", async () => {
    saved = (await js(() => window.piBrowser.downloads.list())).find(savedAs("code.py"));
    return Boolean(saved);
  });
  assert.equal(await readFile(saved.savePath, "utf8"), code, "the saved file holds the raw code");

  await captureCopies();
  await js(`() => (${rootOf("PYTHON")}).querySelector('button[aria-label="复制表格"]').click()`);
  await until("copy table puts Markdown source on the clipboard", () => js((expected) => window.__copied[0] === expected,
    "| Feature | PI 浏览器 |\n| --- | --- |\n| Code copy | yes |"));

  await js(`() => (${rootOf("PYTHON")}).querySelector('button[aria-label="下载表格为 CSV"]').click()`);
  let csv = null;
  await until("table CSV download reaches the download manager", async () => {
    csv = (await js(() => window.piBrowser.downloads.list())).find(savedAs("table.csv"));
    return Boolean(csv);
  });
  assert.equal(await readFile(csv.savePath, "utf8"), '\uFEFF"Feature","PI 浏览器"\n"Code copy","yes"', "CSV has a byte-order mark and quoted cells");
  await Promise.all([unlink(saved.savePath), unlink(csv.savePath)]);

  await js(`() => (${rootOf("PYTHON")}).querySelector('button[aria-label="展开表格"]').click()`);
  await until("expanded table dialog opens over the panel and takes focus", async () => {
    const dialog = await js(() => {
      const dialog = document.querySelector(".md-table-dialog[role=dialog]");
      const panel = dialog?.closest(".sidebar");
      const rect = dialog?.getBoundingClientRect();
      return { label: dialog?.getAttribute("aria-label"), rows: dialog?.querySelectorAll("tbody tr").length,
        covers: Boolean(rect && panel && rect.top <= panel.getBoundingClientRect().top + 1 && rect.height >= panel.getBoundingClientRect().height - 1),
        // The page view is native and covers the renderer outside the sidebar, so a dialog is
        // usable only while its whole rect lies inside it.
        inside: [...document.querySelectorAll('[role="dialog"]')].every((layer) => {
          const r = layer.getBoundingClientRect();
          const s = panel?.getBoundingClientRect();
          return Boolean(s) && r.left >= s.left - 1 && r.right <= s.right + 1 && r.top >= s.top - 1 && r.bottom <= s.bottom + 1;
        }),
        focused: document.activeElement?.getAttribute("aria-label") };
    });
    return dialog.label === "展开表格" && dialog.rows === 1 && dialog.covers && dialog.inside && dialog.focused === "关闭";
  });
  await js(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" })));
  await until("Tab stays inside the dialog, wrapping from the close button to the first action", () =>
    js(() => document.activeElement?.closest(".md-table-dialog") !== null && document.activeElement?.getAttribute("aria-label") === "下载表格为 CSV"));
  await js(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  await until("Escape closes the dialog and returns focus to its trigger", async () =>
    !(await js(() => Boolean(document.querySelector(".md-table-dialog")))) &&
    (await js(() => document.activeElement?.getAttribute("aria-label"))) === "展开表格");

  send({ kind: "message", text: "```text\n" + Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join("\n") + "\n```" });
  const lastTextRoot = `[...document.querySelectorAll(".md-code-lang")].filter((el) => el.textContent === "TEXT").at(-1)?.closest(".md")`;
  await until("a long code block offers a fold toggle", () => js(`() => Boolean((${lastTextRoot})?.querySelector('button[aria-label="收起代码"]'))`));
  await js(`() => (${lastTextRoot}).querySelector('button[aria-label="收起代码"]').click()`);
  await until("a folded code block hides its body and keeps its text in the tree", () => js(() => {
    const root = [...document.querySelectorAll(".md-code-lang")].filter((el) => el.textContent === "TEXT").at(-1)?.closest(".md");
    return root.querySelector(".md-code-pre").hidden && root.querySelector(".md-code-pre").textContent.includes("Line 30") &&
      root.querySelector('button[aria-label="展开代码"]').getAttribute("aria-expanded") === "false";
  }));
  assert(!(await js(() => Boolean(document.querySelector('.downloads-page:not([hidden])')))), 'downloading an artifact leaves the current page in front');
  console.log("PASS: Markdown code block header (language, download, fold), table actions (copy, CSV, expand dialog), bare links, strikethrough and task lists");
}

// The omnibox suggestions dropdown hangs into the page area, so it is drawn in its own native view stacked
// above the tab view. The shell keeps the rows, the keyboard and the focus; the view only reports
// pointer intent, and stale reports about replaced rows are dropped. Hovering a row is a state of the
// row itself: it highlights the row and shows a visit's remove control without moving the keyboard's
// row or the field.
async function verifyOmniboxSuggestions(window, js) {
  const pageUrl = pathToFileURL(join(__dirname, "pages", "tab-a.html")).href;
  await js((url) => window.piBrowser.tabs.create(url), pageUrl);
  // Earlier sections end with their tab back on this page; such a leftover would already be a second
  // tab at the same address, so the first rows would offer the switch button this scenario opens with
  // its own second tab further down. Close the leftovers, keeping only the tab just opened.
  await js(async (url) => {
    const tabs = await window.piBrowser.tabs.list();
    const active = tabs.find((tab) => tab.active);
    for (const tab of tabs) if (tab.id !== active?.id && tab.url === url) await window.piBrowser.tabs.close(tab.id);
  }, pageUrl);
  let page = null;
  await until("local page opens in a visible tab view", () => {
    page = window.contentView.children.find((child) => child.getVisible() && child.webContents?.getURL().includes("tab-a.html")) ?? null;
    return Boolean(page?.getVisible());
  });
  // The suggestions view is the visible child that is neither the shell nor the tab view under test.
  // The shell's own document, not a tab's page: a second tab opened below would otherwise pass for it.
  const suggestionView = () => window.contentView.children.find((child) => child.webContents &&
    child.webContents !== window.webContents && child.getVisible() && child.webContents.getURL().includes("out/renderer/index.html"));
  const type = (value) => js((value) => {
    const input = document.querySelector(".omnibox input");
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
  const key = (key) => js((key) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })), key);
  const focusedInput = () => js(() => document.activeElement?.matches(".omnibox input"));
  const shownRows = (view) => view.webContents.executeJavaScript(`[...document.querySelectorAll(".suggest-row")].map((row) => ({
    text: row.querySelector(".suggest-text").textContent, bold: row.querySelector(".suggest-text b")?.textContent ?? null,
    detail: row.querySelector(".suggest-detail")?.textContent ?? "", on: row.classList.contains("on"), hover: row.matches(":hover"),
    history: row.classList.contains("kind-history"), switchTab: Boolean(row.querySelector(".suggest-switch")),
    remove: (() => { const control = row.querySelector(".suggest-remove"); return Boolean(control) && getComputedStyle(control).display !== "none"; })(),
  }))`);
  // Row i of the view sits at 4px padding + i * 38px + half a row (the `.suggestions` and `.suggest-row` rules).
  const rowY = (index) => Math.round(4 + index * 38 + 19);
  // A synthetic pointer enters the view on one row and then moves onto the target, with a pause between
  // the two as a hand on a mouse has; a view shown a moment ago may ignore its first movement, so this
  // repeats until the target row reports the hover.
  const hoverRow = async (view, index) => {
    const other = index === 0 ? 1 : index - 1;
    const end = Date.now() + untilTimeoutMs;
    while (Date.now() < end) {
      view.webContents.sendInputEvent({ type: "mouseEnter", x: 40, y: rowY(other) });
      view.webContents.sendInputEvent({ type: "mouseMove", x: 40, y: rowY(other) });
      await new Promise((resolve) => setTimeout(resolve, 120));
      view.webContents.sendInputEvent({ type: "mouseMove", x: 40, y: rowY(index) });
      await new Promise((resolve) => setTimeout(resolve, 120));
      if (await view.webContents.executeJavaScript(`document.querySelectorAll(".suggest-row")[${index}]?.matches(":hover") === true`)) return;
    }
    assert.fail(`timed out: hovering row ${index}`);
  };
  const activeTabId = () => js(async () => (await window.piBrowser.tabs.list()).find((tab) => tab.active)?.id);
  // Rows that change under the pointer drop the report that would freeze them, so wait until the
  // expected rows have been in place for a moment before moving onto one.
  const settledRows = async (expected) => {
    let previous = "";
    let stableSince = 0;
    await until(`the rows settle as ${expected}`, async () => {
      const view = suggestionView();
      if (!view) return false;
      const texts = (await shownRows(view)).map((row) => row.text).join();
      if (texts !== previous) { previous = texts; stableSince = Date.now(); return false; }
      return texts === expected && Date.now() - stableSince >= 400;
    });
  };
  const rows = [
    { kind: "history", text: "pibrowser first page", url: "https://first.example/", id: 11 },
    { kind: "history", text: "pibrowser second page", url: "https://second.example/oab", id: 12 },
    { kind: "history", text: "pibrowser open page", url: pageUrl, id: 13 },
    // Only the later "oa" query matches this visit, so the click-away checks still see a visit that
    // merely contains the typed text after the removal cases above have taken the other three.
    { kind: "history", text: "other page", url: "https://other.example/oab", id: 14 },
  ];
  const removed = [];
  ipcMain.removeHandler("omnibox:suggest");
  ipcMain.removeHandler("omnibox:search-suggest");
  ipcMain.removeHandler("omnibox:remove-history");
  ipcMain.handle("omnibox:suggest", (_e, query) => rows.filter((row) => `${row.text} ${row.url}`.toLowerCase().includes(String(query).toLowerCase())));
  ipcMain.handle("omnibox:search-suggest", () => [{ kind: "suggest", text: "pibrowser engine suggestion", detail: " - Microsoft Bing 搜索" }]);
  ipcMain.handle("omnibox:remove-history", (_e, id) => { removed.push(id); rows.splice(rows.findIndex((row) => row.id === id), 1); });
  try {
    const pageBounds = page.getBounds();
    await type("pibrowser");
    // The rows keep a fixed order: the typed text, the visits (pages open in another tab last), then
    // the engine's suggestions, which arrive later and only append at the bottom; the first match
    // under the typed-text row is highlighted.
    await until("suggestions open in a native view above the page", async () => {
      const view = suggestionView();
      return view?.getVisible() && await view.webContents.executeJavaScript('document.querySelectorAll(".suggest-row").length === 5');
    });
    const view = suggestionView();
    const bounds = view.getBounds();
    const field = await js(() => { const r = document.querySelector(".omnibox").getBoundingClientRect(); return { x: r.left, y: r.bottom + 6, width: r.width }; });
    assert(Math.abs(bounds.x - field.x) <= 1 && Math.abs(bounds.y - field.y) <= 1 && Math.abs(bounds.width - field.width) <= 1,
      "the suggestions view sits directly under the address pill");
    assert(bounds.y < pageBounds.y + pageBounds.height && bounds.y + bounds.height > pageBounds.y &&
      bounds.x < pageBounds.x + pageBounds.width && bounds.x + bounds.width > pageBounds.x, "the suggestions overlap the page area");
    assert(window.contentView.children.indexOf(view) > window.contentView.children.indexOf(page), "the suggestions view is stacked above the page view");
    assert(page.getVisible() && page.getBounds().y === pageBounds.y, "the page stays visible and in place under the suggestions");
    assert.equal(bounds.height, 8 + 38 * 5, "the view is as tall as its rows");
    assert(await view.webContents.executeJavaScript('!window.piBrowser && document.querySelector("[role=listbox]").getAttribute("aria-label") === "地址与搜索建议"'),
      "the suggestions view has the listbox and no shell APIs");
    // The pointer is not part of this snapshot: the remove control follows the highlighted row and
    // any row the pointer happens to rest on, which is asserted right after.
    const firstRows = await shownRows(view);
    assert.deepEqual(firstRows.map(({ remove, hover, ...row }) => row), [
      { text: "pibrowser", bold: null, detail: "", on: false, history: false, switchTab: false },
      { text: "pibrowser first page", bold: "pibrowser", detail: " - first.example", on: true, history: true, switchTab: false },
      { text: "pibrowser second page", bold: "pibrowser", detail: " - second.example/oab", on: false, history: true, switchTab: false },
      { text: "pibrowser open page", bold: "pibrowser", detail: ` - ${pageUrl}`, on: false, history: true, switchTab: false },
      { text: "pibrowser engine suggestion", bold: "pibrowser", detail: " - Microsoft Bing 搜索", on: false, history: false, switchTab: false },
    ], "typed-text row, titled visits with their address (the current tab's own page is not an open tab), the engine suggestion with the engine's name last and the first visit highlighted; the field keeps the typed text because no row starts with it");
    assert.deepEqual(firstRows.map((row) => row.remove), firstRows.map((row) => row.history && (row.on || row.hover)),
      "only the highlighted visit and a visit under the pointer show a remove control");
    assert.equal(await js(() => document.querySelector(".omnibox input").value), "pibrowser", "a visit that does not start with the typed text leaves the field alone");
    assert(await view.webContents.executeJavaScript('document.querySelector(".suggest-row.kind-search .suggest-text").textContent === "pibrowser" && Boolean(document.querySelector(".suggest-row.kind-search .suggest-icon svg")) && Boolean(document.querySelector(".suggest-row.kind-history .suggest-icon svg"))'),
      "the typed-text row and visits have their icons");
    await js(() => document.querySelector(".omnibox input").focus());
    await key("ArrowDown");
    await until("ArrowDown highlights the second visit in the view and the field shows its address", async () =>
      (await shownRows(suggestionView())).map((row) => row.on).join() === "false,false,true,false,false" &&
      await js(() => document.querySelector(".omnibox input").value === "https://second.example/oab"));
    await key("ArrowDown");
    await until("ArrowDown moves the highlight to the open page's visit", async () =>
      (await shownRows(suggestionView())).map((row) => row.on).join() === "false,false,false,true,false");
    const view2 = suggestionView();
    await hoverRow(view2, 4);
    // Hover is the row's own state, as in Chrome: the keyboard keeps its row and the field keeps the
    // address of the visit it moved to, so a pointer passing over the list never rewrites the field.
    await until("hovering the engine suggestion highlights only the row under the pointer", async () => {
      const rows = await shownRows(view2);
      return rows.map((row) => row.on).join() === "false,false,false,true,false" &&
        rows.map((row) => row.hover).join() === "false,false,false,false,true";
    });
    assert.equal(await js(() => document.querySelector(".omnibox input").value), pageUrl,
      "hovering a row leaves the field with the keyboard's row");
    assert(await focusedInput(), "hovering the suggestions keeps keyboard focus in the address bar");
    // The keyboard moves on from its own row, not from the row under the pointer.
    await key("ArrowDown");
    await until("ArrowDown moves the highlight to the engine suggestion and the field shows it", async () =>
      (await shownRows(view2)).map((row) => row.on).join() === "false,false,false,false,true" &&
      await js(() => document.querySelector(".omnibox input").value === "pibrowser engine suggestion"));
    // Back on the keyboard's own row, so the click below opens the pointer's row and not it.
    await key("ArrowUp");
    await until("ArrowUp returns the highlight to the open page's visit and the field shows its address", async () =>
      (await shownRows(view2)).map((row) => row.on).join() === "false,false,false,true,false" &&
      await js((value) => document.querySelector(".omnibox input").value === value, pageUrl));
    const navigated = new Promise((resolve) => page.webContents.once("did-start-navigation", (_event, url) => resolve(url)));
    view2.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, x: 40, y: rowY(4) });
    view2.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, x: 40, y: rowY(4) });
    // The network is not part of this check: the navigation starting is the proof of the click.
    assert.equal(await navigated, "https://www.google.com/search?q=pibrowser%20engine%20suggestion",
      "clicking the search suggestion under the pointer searches for it, not the keyboard's row");
    page.webContents.stop();
    await until("the chosen suggestion closes the suggestions view", async () => !suggestionView()?.getVisible() && !(await focusedInput()));
    // The stopped navigation settles on an error page; its address change would otherwise re-run the
    // suggestions under the next hover.
    await until("the stopped search navigation settles", () => js(async () => {
      const tab = (await window.piBrowser.tabs.list()).find((candidate) => candidate.active);
      return Boolean(tab) && !tab.loading;
    }));

    // A second tab at the same page: the visit's row then offers to switch to that tab.
    const originalTabId = await activeTabId();
    const otherTabId = await js(async (url) => {
      await window.piBrowser.tabs.create(url);
      return (await window.piBrowser.tabs.list()).find((tab) => tab.active)?.id;
    }, pageUrl);
    assert.notEqual(otherTabId, originalTabId, "the second tab opened");
    // The visit matches the open tab by the tab's own address.
    rows[2].url = await js(async (id) => (await window.piBrowser.tabs.list()).find((tab) => tab.id === id)?.url, otherTabId);
    const openUrl = rows[2].url;
    await js((id) => window.piBrowser.tabs.activate(id), originalTabId);
    await until("the original tab is active again", async () => (await activeTabId()) === originalTabId && page.getVisible());
    // The pointer rested on the dropdown's earlier position, and a hover freezes the rows; move it onto
    // the page before typing again, as a user who goes back to the keyboard does.
    window.webContents.sendInputEvent({ type: "mouseMove", x: 700, y: 600 });
    suggestionView()?.webContents.sendInputEvent({ type: "mouseLeave", x: 40, y: 61 });

    await type("pibrowser");
    const settled = () => until("typing reopens the suggestions view with every row", async () => {
      const reopened = suggestionView();
      return reopened?.getVisible() && await reopened.webContents.executeJavaScript('document.querySelectorAll(".suggest-row").length === 5');
    });
    await settledRows("pibrowser,pibrowser first page,pibrowser second page,pibrowser open page,pibrowser engine suggestion");
    await shownRows(suggestionView());
    // A visit under the pointer shows its remove control, while the keyboard's row stays the default
    // first match and the field keeps the typed text.
    await hoverRow(suggestionView(), 2);
    await until("hovering a visit shows its remove control without moving the highlight", async () => {
      const rows = await shownRows(suggestionView());
      return rows.map((row) => row.on).join() === "false,true,false,false,false" &&
        rows.map((row) => row.remove).join() === "false,true,true,false,false" &&
        rows.map((row) => row.hover).join() === "false,false,true,false,false";
    });
    assert.equal(await js(() => document.querySelector(".omnibox input").value), "pibrowser",
      "hovering a row never fills the field with it");
    await suggestionView().webContents.executeJavaScript('document.querySelectorAll(".suggest-row")[2].querySelector(".suggest-remove").click()');
    await until("the row's remove button deletes that history entry and row", async () =>
      (await shownRows(suggestionView())).map((row) => row.text).join() === "pibrowser,pibrowser first page,pibrowser open page,pibrowser engine suggestion");
    assert.deepEqual(removed, [12], "removal goes through the history store");
    // A press in the view moved native focus to it; the shell must hold it again for typing and keys.
    await until("removing a row returns keyboard focus to the address bar", () => js(() => document.hasFocus() && document.activeElement?.matches(".omnibox input")));
    // With the visit gone the first match is highlighted again, while the field keeps the typed text.
    assert(await js(() => document.querySelector(".omnibox input").value === "pibrowser"), "returning focus keeps the typed draft");

    // The keyboard's row below the one the pointer removes moves up with it and keeps the field.
    await key("ArrowDown");
    await until("ArrowDown highlights the open page's visit and the field shows its address", async () =>
      (await shownRows(suggestionView())).map((row) => row.on).join() === "false,false,true,false" &&
      await js((value) => document.querySelector(".omnibox input").value === value, openUrl));
    await hoverRow(suggestionView(), 1);
    await until("hovering the visit above the keyboard's row shows its remove control and leaves the keyboard's row alone", async () => {
      const rows = await shownRows(suggestionView());
      return rows.map((row) => row.on).join() === "false,false,true,false" &&
        rows.map((row) => row.remove).join() === "false,true,true,false" &&
        rows.map((row) => row.hover).join() === "false,true,false,false";
    });
    await suggestionView().webContents.executeJavaScript('document.querySelectorAll(".suggest-row")[1].querySelector(".suggest-remove").click()');
    await until("removing the visit above the keyboard's row keeps the keyboard on its own row", async () => {
      const rows = await shownRows(suggestionView());
      return rows.map((row) => row.text).join() === "pibrowser,pibrowser open page,pibrowser engine suggestion" &&
        rows.map((row) => row.on).join() === "false,true,false";
    });
    assert.equal(await js(() => document.querySelector(".omnibox input").value), openUrl,
      "the field keeps the keyboard's row when another row is removed");
    assert.deepEqual(removed, [12, 11], "removal goes through the history store");
    await until("removing a row returns keyboard focus to the address bar", () => js(() => document.hasFocus() && document.activeElement?.matches(".omnibox input")));

    // The typed-text row takes the keyboard back, so the pointer's row is not the keyboard's row.
    await key("ArrowUp");
    await until("ArrowUp highlights the typed-text row and the field shows the typed text", async () =>
      (await shownRows(suggestionView())).map((row) => row.on).join() === "true,false,false" &&
      await js(() => document.querySelector(".omnibox input").value === "pibrowser"));
    await hoverRow(suggestionView(), 1);
    await until("the open page's row under the pointer offers the switch, the typed-text row stays highlighted", async () => {
      const rows = await shownRows(suggestionView());
      return rows[1].switchTab === true && rows.map((row) => row.on).join() === "true,false,false" &&
        rows.map((row) => row.hover).join() === "false,true,false";
    });
    await suggestionView().webContents.executeJavaScript('document.querySelectorAll(".suggest-row")[1].querySelector(".suggest-switch").click()');
    await new Promise((resolve) => setTimeout(resolve, 500));
    await until("the switch button activates the tab that already shows the page and closes the suggestions", async () =>
      (await activeTabId()) === otherTabId && !suggestionView()?.getVisible() && !(await focusedInput()));
    await js((id) => window.piBrowser.tabs.activate(id), originalTabId);
    await until("the original tab is active again after the switch check", async () => (await activeTabId()) === originalTabId && page.getVisible());

    await type("pibrowser");
    await until("typing reopens the suggestions view after the switch", async () => suggestionView()?.getVisible());
    await settledRows("pibrowser,pibrowser open page,pibrowser engine suggestion");
    // Removing the keyboard's own row leaves no row to stay on: it falls back to the default match.
    await key("ArrowUp");
    await until("ArrowUp highlights the typed-text row", async () =>
      (await shownRows(suggestionView())).map((row) => row.on).join() === "true,false,false");
    await key("ArrowDown");
    await until("ArrowDown highlights the open page's visit and the field shows its address", async () =>
      (await shownRows(suggestionView())).map((row) => row.on).join() === "false,true,false" &&
      await js((value) => document.querySelector(".omnibox input").value === value, openUrl));
    await hoverRow(suggestionView(), 1);
    await until("hovering the keyboard's own row shows its remove control", async () => {
      const rows = await shownRows(suggestionView());
      return rows.map((row) => row.on).join() === "false,true,false" && rows[1].remove === true &&
        rows.map((row) => row.hover).join() === "false,true,false";
    });
    await suggestionView().webContents.executeJavaScript('document.querySelectorAll(".suggest-row")[1].querySelector(".suggest-remove").click()');
    await until("removing the keyboard's own row falls back to the default match", async () => {
      const rows = await shownRows(suggestionView());
      return rows.map((row) => row.text).join() === "pibrowser,pibrowser engine suggestion" &&
        rows.map((row) => row.on).join() === "false,true";
    });
    assert.equal(await js(() => document.querySelector(".omnibox input").value), "pibrowser",
      "the field goes back to the typed text once the keyboard's row is gone (type() allows no inline completion)");
    assert.deepEqual(removed, [12, 11, 13], "removal goes through the history store");
    await until("removing a row returns keyboard focus to the address bar", () => js(() => document.hasFocus() && document.activeElement?.matches(".omnibox input")));
    await key("Escape");
    await until("Escape closes the suggestions and keeps the typed text", async () => !suggestionView()?.getVisible() &&
      await js(() => document.querySelector(".omnibox input").value === "pibrowser"));

    await type("oa");
    const restored = (value) => js((value) => {
      const input = document.querySelector(".omnibox input");
      return document.activeElement !== input && input.getAttribute("aria-expanded") === "false" && input.value === value;
    }, value);
    const reopen = async () => {
      await type("oa");
      await until("suggestions reopen once the text changes", async () => suggestionView()?.getVisible());
    };
    await reopen();
    // Chrome closes the dropdown on a click in the tab strip or the toolbar's empty space. Those are
    // window-drag regions that swallow clicks, so they must take the click while the suggestions show.
    const blank = await js(() => {
      for (const selector of [".top-tabs-slot", ".topbar"]) {
        const region = document.querySelector(selector);
        if (!region) continue;
        const r = region.getBoundingClientRect();
        if (r.height === 0) continue;
        for (let x = r.right - 12; x > r.left; x -= 8) {
          const y = r.top + r.height / 2;
          if (document.elementFromPoint(x, y) === region) return { x: Math.round(x), y: Math.round(y), selector };
        }
      }
      return null;
    });
    assert(blank, "the chrome has an empty spot to click");
    const clickChrome = () => {
      window.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, x: blank.x, y: blank.y });
      window.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, x: blank.x, y: blank.y });
    };
    const clickPage = () => {
      page.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, x: 20, y: pageBounds.height - 20 });
      page.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, x: 20, y: pageBounds.height - 20 });
    };
    const dragRegion = () => js((selector) => getComputedStyle(document.querySelector(selector)).getPropertyValue("-webkit-app-region"), blank.selector);
    await js(() => document.querySelector(".omnibox input").blur());
    await until("the address bar exits editing before the click-away checks", async () => !(await focusedInput()) && !suggestionView()?.getVisible() && await dragRegion() === "drag");
    const defaultAddress = await js(() => document.querySelector(".omnibox input").value);
    const closed = (label) => until(label, async () => !suggestionView()?.getVisible() && await restored(defaultAddress));
    const focusAddress = async () => {
      window.webContents.focus();
      await js(() => document.querySelector(".omnibox input").focus());
      await until("the address bar is focused without suggestions", async () => await focusedInput() && !suggestionView()?.getVisible());
    };
    await focusAddress();
    assert.equal(await dragRegion(), "no-drag", "empty chrome takes clicks even before typing");
    clickChrome();
    await closed("clicking empty chrome blurs the address bar before typing");
    await focusAddress();
    clickPage();
    await closed("clicking the native page blurs the address bar before typing");
    await focusAddress();
    await reopen();
    clickChrome();
    await closed("clicking an empty chrome area closes the suggestions and restores the page URL");
    assert.equal(await js((selector) => getComputedStyle(document.querySelector(selector)).getPropertyValue("-webkit-app-region"), blank.selector), "drag",
      "the window can be dragged again once the suggestions are closed");

    await reopen();
    // A visit that merely contains the typed text is highlighted but must not replace the field.
    assert.equal(await js(() => document.querySelector(".omnibox input").value), "oa", "a visit matching inside its address does not fill the field");
    await reopen();
    // A press on the page reaches the main process before the page, which reports it to the shell.
    clickPage();
    await closed("a click on the page closes the suggestions");

    await reopen();
    // Another app taking focus closes the dropdown as well; the blur path asks which view took focus.
    await js(() => window.dispatchEvent(new Event("blur")));
    await closed("the window losing focus closes the suggestions");
    await js(() => document.querySelector(".omnibox input").blur());

    // Shift+Backspace removes the keyboard's own row, which leaves no row to stay on.
    await js(() => document.querySelector(".omnibox input").focus());
    await type("oa");
    await settledRows("oa,other page,pibrowser engine suggestion");
    await key("ArrowUp");
    await until("ArrowUp highlights the typed-text row", async () =>
      (await shownRows(suggestionView())).map((row) => row.on).join() === "true,false,false");
    await key("ArrowDown");
    await until("ArrowDown highlights the visit whose address merely contains the text and the field shows it", async () =>
      (await shownRows(suggestionView())).map((row) => row.on).join() === "false,true,false" &&
      await js((value) => document.querySelector(".omnibox input").value === value, "https://other.example/oab"));
    await js(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", shiftKey: true, bubbles: true, cancelable: true })));
    await until("Shift+Backspace removes the keyboard's row and falls back to the default match", async () => {
      const rows = await shownRows(suggestionView());
      return rows.map((row) => row.text).join() === "oa,pibrowser engine suggestion" &&
        rows.map((row) => row.on).join() === "false,true";
    });
    assert.equal(await js(() => document.querySelector(".omnibox input").value), "oa",
      "the field goes back to the typed text once the keyboard's row is gone (type() allows no inline completion)");
    assert.deepEqual(removed, [12, 11, 13, 14], "removal goes through the history store");
    await key("Escape");
    await until("Escape closes the suggestions", async () => !suggestionView()?.getVisible());

    // The keyboard follows the navigation, as in Chrome: an internal page and a failed navigation's
    // error page are drawn by the shell, so the keyboard stays with it instead of a hidden view.
    const addressEnter = (text, held) => js(([value, keys]) => {
      const input = document.querySelector(".omnibox input");
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...keys }));
    }, [text, held ?? {}]);
    await addressEnter("pibrowser://settings");
    await until("Enter opens the settings page", () => js(async () => (await window.piBrowser.tabs.list()).some((tab) => tab.active && tab.internalPage === "settings")));
    // Like the site information popup, these views are asked for their own document focus: webContents.isFocused()
    // also reports false when the harness window is not the frontmost application.
    const docFocused = (webContents) => webContents.executeJavaScript("document.hasFocus()");
    const tabViewFocused = (contentsId) => {
      const view = window.contentView.children.find((child) => child.webContents?.id === contentsId);
      return view ? docFocused(view.webContents) : false;
    };
    assert(await docFocused(window.webContents), "an internal page keeps the keyboard with the shell surface that draws it");
    const internalContentsId = await js(async () => (await window.piBrowser.tabs.list()).find((tab) => tab.active)?.webContentsId);
    assert.equal(await tabViewFocused(internalContentsId), false, "no hidden native view holds the keyboard");
    await addressEnter("localhost:1");
    await until("a failed navigation shows the error page", () => js(() => Boolean(document.querySelector(".navigation-error"))));
    assert(await docFocused(window.webContents), "the error page keeps the keyboard with the shell surface that draws it");
    // The same holds for a failed navigation opened as a foreground tab: its view stays hidden, so
    // not even the page-ready keyboard grant that followed it may leave the shell without a keyboard.
    await addressEnter("localhost:1/fg", { altKey: true });
    await until("the failed foreground tab shows its error page", () => js(async () => {
      const tabs = await window.piBrowser.tabs.list();
      return tabs.some((tab) => tab.active && tab.url === "https://localhost:1/fg" && tab.navigationError);
    }));
    const failedContentsId = await js(async () => (await window.piBrowser.tabs.list()).find((tab) => tab.active)?.webContentsId);
    assert(await docFocused(window.webContents), "a failed foreground navigation keeps the keyboard with the shell");
    assert.equal(await tabViewFocused(failedContentsId), false, "the failed tab's hidden view holds no keyboard");
    // The most common start is the new-tab page, which the shell draws itself: Enter there must still
    // hand the keyboard to the page once that page has loaded.
    await js(() => window.piBrowser.tabs.create());
    await until("a new tab opens", () => js(async () => Boolean((await window.piBrowser.tabs.list()).find((tab) => tab.active && (!tab.url || tab.url === "about:blank")))));
    await addressEnter(pageUrl);
    await until("Enter on the new-tab page hands the keyboard to the page", async () => {
      const opened = await js(async (url) => (await window.piBrowser.tabs.list()).find((tab) => tab.active && tab.url === url), pageUrl);
      return Boolean(opened) && await tabViewFocused(opened.webContentsId);
    });
    // Leave only tabs at the fixture page, so later narrow layout checks do not see the tabs these
    // focus checks opened.
    await js(async (url) => {
      for (const tab of await window.piBrowser.tabs.list()) {
        if (tab.url !== url) await window.piBrowser.tabs.close(tab.id);
      }
    }, pageUrl);
    console.log("PASS: omnibox suggestions render above the page in a native view with Chrome's rows (typed-text search, engine name on the first suggestion, titled visits with their address, switch to an open tab, remove on the highlighted or hovered visit); keyboard, hover that never fills the field, click, Escape, chrome click, page focus and window blur");
  } finally {
    ipcMain.removeHandler("omnibox:suggest");
    ipcMain.removeHandler("omnibox:search-suggest");
    ipcMain.removeHandler("omnibox:remove-history");
    ipcMain.handle("omnibox:suggest", (_e, query) => []);
  }
}

// A hang guard, not a speed budget: a GitHub macOS runner needs well over a minute for all sections.
const watchdog = setTimeout(() => { console.error("shell UI verification timed out"); app.exit(1); }, 180_000);
const run = process.argv[2] === "--check-restored-theme" ? verifyRestoredTheme(process.argv[3]) : main();
run.then(() => { clearTimeout(watchdog); app.exit(0); }).catch((error) => {
  console.error(error);
  clearTimeout(watchdog);
  app.exit(1);
});
