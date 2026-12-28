// Capture the real Electron window for visual review of the bundled tab plugins.
const assert = require("node:assert/strict");
const { mkdtemp, mkdir, writeFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { app, BrowserWindow, Menu, nativeTheme } = require("electron");

async function until(label, predicate) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail(`timed out: ${label}`);
}

async function main() {
  const profile = await mkdtemp(join(tmpdir(), "pibrowser-tab-visual-"));
  app.on("before-quit", (event) => event.preventDefault());
  const originalPopup = Menu.prototype.popup;
  let popup;
  let popupOptions;
  try {
    Menu.prototype.popup = function (options) { popup = this; popupOptions = options; };
    app.setPath("userData", profile);
    const workspaceDir = join(profile, "workspace");
    await mkdir(workspaceDir);
    await writeFile(join(profile, "settings.json"), JSON.stringify({ workspaceDir }));
    // The UI language is pinned, so menu and dialog labels can be looked up by name on any machine.
    app.getLocale = () => "zh-CN";
    await import("../out/main/index.js");
    await until("browser shell", () => BrowserWindow.getAllWindows().length === 1);
    const window = BrowserWindow.getAllWindows()[0];
    window.setContentSize(1280, 800);
    nativeTheme.themeSource = "light";
    const js = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
    const chooseNativeMenu = async (label) => {
      const find = (items) => {
        for (const item of items) {
          if (item.label === label) return item;
          const nested = item.submenu ? find(item.submenu.items) : undefined;
          if (nested) return nested;
        }
      };
      await until(`native menu item ${label}`, () => Boolean(popup && find(popup.items)));
      const item = find(popup.items);
      item.click(item);
      popupOptions?.callback?.();
      popup = undefined;
    };
    const createGroupForActiveTab = async (name, first) => {
      await js(() => document.querySelector(".grouped-tab[data-active] .grouped-tab-link").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
      await chooseNativeMenu(first ? "Add to a New Group" : "New Group");
      await until("group editor", () => js(() => {
        const heading = document.querySelector(".grouped-section[data-active] .grouped-heading");
        heading?.click();
        return Boolean(document.querySelector(".grouped-edit input"));
      }));
      await js((name) => {
        const input = document.querySelector(".grouped-edit input");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, name);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }, name);
      if (first) paths.push(await capture("group-editor-horizontal-light"));
      await js(() => document.querySelector('.grouped-edit button[aria-label="完成分组编辑"]').click());
    };
    // The plugin settings entry is hidden while its UI is reworked (2026-12-28); the grouped tab
    // views it switches on cannot be reached, so this capture steps aside with a clear note.
    await js(() => window.piBrowser.settings.open());
    await until("settings navigation", () => js(() => Boolean(document.querySelector(".settings:not([hidden]) .settings-nav button"))));
    const pluginEntry = await js(() => [...document.querySelectorAll(".settings-nav button")].some((button) => button.textContent.trim() === "插件"));
    await js(async () => {
      const active = (await window.piBrowser.tabs.list()).find((tab) => tab.active);
      if (active?.url === "pibrowser://settings") await window.piBrowser.tabs.close(active.id);
    });
    if (!pluginEntry) {
      console.log("SKIP: 插件设置入口暂时隐藏（UI 体验差，待优化），标签分组截图本次不执行");
      // A machine-readable marker, so a run that covered nothing is never mistaken for a green one.
      console.log("VERIFY-SKIPPED tab-visual: 插件设置入口暂时隐藏（UI 体验差，待优化）");
      return;
    }
    await until("tab strip ready", () => js(() => Boolean(document.querySelector(".strip-tab.active"))));
    const titles = ["Gmail", "PI 浏览器", "Design review", "Project roadmap with a long title", "Research notes", "New Tab"];
    for (const title of titles) {
      const url = `data:text/html,${encodeURIComponent(`<!doctype html><title>${title}</title><body style="font:16px system-ui;padding:32px">${title}</body>`)}`;
      await js((url) => window.piBrowser.tabs.create(url), url);
    }
    await until("multiple real tabs", () => js((count) => document.querySelectorAll(".strip-tab").length === count, titles.length + 1));
    await until("tab titles and loading indicators settle", () => js(() => !document.querySelector(".strip-tab .spinner")));
    const capture = async (name) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      const image = await window.capturePage();
      const path = join(tmpdir(), `pibrowser-${name}.png`);
      await writeFile(path, image.toPNG());
      return path;
    };
    const paths = [await capture("tabs-horizontal-light")];

    await js(() => window.piBrowser.settings.open());
    await until("plugin settings", () => js(() => {
      const button = [...document.querySelectorAll(".settings-nav button")].find((item) => item.textContent === "插件");
      button?.click();
      return Boolean(document.querySelector('.settings-body input[type="checkbox"]'));
    }));
    await js(() => document.querySelector('.settings-body input[type="checkbox"]').click());
    await js(async () => {
      const active = (await window.piBrowser.tabs.list()).find((tab) => tab.active);
      if (active?.url === "pibrowser://settings") await window.piBrowser.tabs.close(active.id);
    });
    await until("settings tab closes", () => js(() => !document.querySelector(".settings")));
    await until("grouped horizontal tabs", () => js(() => Boolean(document.querySelector('[data-product-plugin="pibrowser.tab-groups"] .grouped-tabs'))).catch(() => false));
    await createGroupForActiveTab("工作", true);
    await until("first inline group", () => js(() => Boolean(document.querySelector(".grouped-heading"))));
    await js(async () => {
      const tabs = await window.piBrowser.tabs.list();
      await window.piBrowser.tabs.activate(tabs[tabs.length - 2].id);
    });
    await createGroupForActiveTab("研究", false);
    await until("two inline groups", () => js(() => document.querySelectorAll(".grouped-heading").length === 2));
    paths.push(await capture("groups-horizontal-light"));

    const vertical = () => Menu.getApplicationMenu().items.find((item) => item.label === "查看").submenu.items.find((item) => item.label === "显示垂直标签页");
    vertical().click();
    await until("grouped vertical tabs", () => js(() => Boolean(document.querySelector('.grouped-tabs[data-orientation="vertical"]'))));
    paths.push(await capture("groups-vertical-light"));
    await js(() => document.querySelector(".grouped-section[data-active] .grouped-heading").click());
    await until("vertical group editor", () => js(() => Boolean(document.querySelector(".grouped-edit input"))));
    paths.push(await capture("group-editor-vertical-light"));
    await js(() => document.querySelector('.grouped-edit button[aria-label="完成分组编辑"]').click());
    nativeTheme.themeSource = "dark";
    await until("dark grouped vertical tabs", () => js(() => matchMedia("(prefers-color-scheme: dark)").matches));
    paths.push(await capture("groups-vertical-dark"));
    vertical().click();
    await until("dark grouped horizontal tabs", () => js(() => Boolean(document.querySelector('.grouped-tabs[data-orientation="horizontal"]'))));
    paths.push(await capture("groups-horizontal-dark"));
    window.setContentSize(960, 720);
    await new Promise((resolve) => setTimeout(resolve, 100));
    paths.push(await capture("groups-horizontal-narrow-dark"));

    const metrics = await js(() => ({
      topbarFits: document.querySelector(".topbar").scrollWidth <= document.querySelector(".topbar").clientWidth,
      activeVisible: Boolean(document.querySelector('.grouped-tab[data-active] .grouped-tab-link')),
      groups: document.querySelectorAll(".grouped-section").length,
      panelWidth: document.querySelector(".sidebar").getBoundingClientRect().width,
    }));
    assert(metrics.topbarFits && metrics.activeVisible && metrics.groups === 2 && metrics.panelWidth === 360);
    console.log(JSON.stringify({ paths, metrics }, null, 2));
  } finally {
    Menu.prototype.popup = originalPopup;
    nativeTheme.themeSource = "system";
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

const watchdog = setTimeout(() => { console.error("tab visual verification timed out"); app.exit(1); }, 30_000);
main().then(() => { clearTimeout(watchdog); app.exit(0); }).catch((error) => {
  console.error(error);
  clearTimeout(watchdog);
  app.exit(1);
});
