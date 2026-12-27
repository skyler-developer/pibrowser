// Verify the Chrome import and bookmark folders in the built shell: a synthetic Chrome profile (never
// the user's own), the first-launch offer, the settings section, the import report, and the bar's
// folder and overflow menus. Native menus are captured instead of opened, so nothing blocks the run.
// Run with: pnpm --filter @pibrowser/desktop verify:chrome-import (after pnpm build)
const assert = require("node:assert/strict");
const { mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { mkdirSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { createCipheriv, createHash, pbkdf2Sync } = require("node:crypto");
/** The synthetic profile's keychain password; the real one is never read by this script. */
const KEYCHAIN_PASSWORD = "verify-password";
const cookieKey = pbkdf2Sync(KEYCHAIN_PASSWORD, "saltysalt", 1003, 16, "sha1");
const { app, BrowserWindow, Menu } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");

// Chromium reads --remote-debugging-port once, during browser startup, and silently ignores the
// switch once "ready" has fired. This in-process harness lets "ready" fire while the app module
// graph evaluates, so the agent worker would lose its CDP server for the whole run. Pin the port
// here, during synchronous entry evaluation (always before browser startup finishes), and hand it
// to the app through the environment.
const debugPort = 20000 + Math.floor(Math.random() * 20000);
process.env.PI_BROWSER_DEBUG_PORT = String(debugPort);
app.commandLine.appendSwitch("remote-debugging-port", String(debugPort));
app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");

const CHROME_EPOCH_MS = Date.UTC(1601, 0, 1);
const BAR_PAGES = 40;
/** Native menus the shell asked for: [template, popup options]. */
const poppedMenus = [];

async function until(label, predicate) {
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail(`timed out: ${label}`);
}

/** A Chrome profile with a full bookmarks bar, one folder, history and only extensions that are skipped. */
async function syntheticChrome() {
  const dir = await mkdtemp(join(tmpdir(), "pibrowser-synthetic-chrome-"));
  const profile = join(dir, "Default");
  mkdirSync(profile);
  const date = (day) => String((Date.UTC(2026, 0, day) - CHROME_EPOCH_MS) * 1000);
  const bar = Array.from({ length: BAR_PAGES }, (_, index) => ({ type: "url", name: `Bar page ${index + 1}`, url: `https://bar-${index + 1}.example/`, date_added: date(2) }));
  bar.splice(3, 0, { type: "folder", name: "新闻", date_added: date(1), children: [{ type: "url", name: "Nested page", url: "https://nested.example/" }] });
  writeFileSync(join(dir, "Local State"), JSON.stringify({ profile: { last_used: "Default", info_cache: { Default: { name: "个人资料 1" } } } }));
  writeFileSync(join(profile, "Bookmarks"), JSON.stringify({ roots: {
    bookmark_bar: { name: "书签栏", children: bar },
    other: { name: "其他书签", children: [{ type: "url", name: "Other page", url: "https://other.example/" }] },
  } }));
  const db = new DatabaseSync(join(profile, "History"));
  db.exec("CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT); CREATE TABLE visits (id INTEGER PRIMARY KEY, url INTEGER, visit_time INTEGER);");
  for (const id of [1, 2]) {
    db.prepare("INSERT INTO urls VALUES (?, ?, ?)").run(id, `https://visited-${id}.example/`, `Visited ${id}`);
    db.prepare("INSERT INTO visits VALUES (?, ?, ?)").run(id, id, (Date.UTC(2026, 0, 3 + id) - CHROME_EPOCH_MS) * 1000);
  }
  db.close();
  // Encrypted the way Chrome 130+ encrypts cookies on macOS: AES-128-CBC, a fixed IV, a "v10"
  // prefix, and the database version 24 value layout SHA-256(host_key) + value.
  const encrypt = (host, value) => {
    const cipher = createCipheriv("aes-128-cbc", cookieKey, Buffer.alloc(16, 0x20));
    const digest = createHash("sha256").update(host, "utf8").digest();
    return Buffer.concat([Buffer.from("v10"), cipher.update(Buffer.concat([digest, Buffer.from(value, "utf8")])), cipher.final()]);
  };
  const cookies = new DatabaseSync(join(profile, "Cookies"));
  cookies.exec("CREATE TABLE cookies (creation_utc INTEGER, host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, has_expires INTEGER, samesite INTEGER)");
  cookies.exec("CREATE TABLE meta (key TEXT, value TEXT); INSERT INTO meta VALUES ('version', '24');");
  const add = cookies.prepare("INSERT INTO cookies (host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, has_expires, samesite) VALUES (?, ?, '', ?, '/', ?, ?, ?, ?, ?)");
  add.run(".example.com", "sid", encrypt(".example.com", "domain-session"), (Date.UTC(2999, 0, 1) - CHROME_EPOCH_MS) * 1000, 1, 1, 1, 1);
  add.run("host.example", "theme", encrypt("host.example", "dark"), 0, 0, 0, 0, -1);
  cookies.close();
  const builtin = "c".repeat(32);
  const disabled = "b".repeat(32);
  writeFileSync(join(profile, "Secure Preferences"), JSON.stringify({ extensions: { settings: {
    [builtin]: { location: 5, manifest: { name: "Built-in", manifest_version: 3 } },
    [disabled]: { location: 1, from_webstore: true, disable_reasons: [1], manifest: { name: "Disabled ext", manifest_version: 3 } },
  } } }));
  return dir;
}

async function main() {
  const chromeDir = await syntheticChrome();
  process.env.PI_BROWSER_CHROME_USER_DATA_DIR = chromeDir;
  process.env.PI_BROWSER_CHROME_COOKIE_KEY = cookieKey.toString("hex");
  const profile = await mkdtemp(join(tmpdir(), "pibrowser-chrome-import-"));
  app.setPath("userData", profile);
  app.on("before-quit", (event) => event.preventDefault());
  const build = Menu.buildFromTemplate.bind(Menu);
  Menu.buildFromTemplate = (template) => {
    const menu = build(template);
    menu.popup = (options) => { poppedMenus.push([template, options]); };
    return menu;
  };
  // The UI language is pinned, so menu and dialog labels can be looked up by name on any machine.
  app.getLocale = () => "zh-CN";
  await import("../out/main/index.js");
  await until("browser shell", () => BrowserWindow.getAllWindows().length > 0);
  const window = BrowserWindow.getAllWindows()[0];
  window.show(); window.focus(); app.focus({ steal: true });
  window.webContents.on("console-message", (event, legacyLevel, legacyMessage) => {
    const message = typeof event === "object" && event !== null && "message" in event ? event.message : legacyMessage;
    if (/error/i.test(message)) console.log(`[renderer] ${message}`);
  });
  const js = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`)
    .catch((error) => { throw new Error(`${error.message} — in ${fn.toString().slice(0, 160)}`); });
  const labels = (template) => template.flatMap((item) => item.submenu ? labels(item.submenu) : item.label === undefined ? [] : [item.label]);
  try {
    // 1. The first-launch offer appears over the new tab, with the forward action focused, and Escape ends it.
    await until("first-launch import offer", () => js(() => Boolean(document.querySelector('[aria-labelledby="import-prompt-title"]'))));
    assert.equal(await js(() => document.activeElement?.textContent), "去导入…", "the safe forward action takes the initial focus");
    assert.equal(await js(() => document.querySelector(".history-layer") === null), true, "the history drawer waits for the offer");
    await new Promise((resolve) => setTimeout(resolve, 400));
    await window.webContents.capturePage().then((image) => writeFile(join(tmpdir(), "pibrowser-import-prompt.png"), image.toPNG()));
    // The dialog's focus trap, with real key events when the shell owns the keyboard and synthetic
    // ones otherwise (another app may be in front during an automated run).
    const focused = await js(() => document.hasFocus());
    const key = async (keyCode, modifiers = []) => {
      if (focused) {
        window.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
        window.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
      } else {
        await js((code, mods) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: code, shiftKey: mods.includes("shift"), bubbles: true, cancelable: true })), keyCode, modifiers);
      }
    };
    // Focus starts on the last control, so Tab leaves the dialog unless the trap wraps it.
    await key("Tab");
    await until("Tab wraps to the first control", async () => await js(() => document.activeElement?.textContent) === "暂不");
    await key("Tab", ["shift"]);
    await until("Shift+Tab wraps back to the forward action", async () => await js(() => document.activeElement?.textContent) === "去导入…");
    await key("Escape");
    await until("offer closed by Escape", async () => !await js(() => Boolean(document.querySelector('[aria-labelledby="import-prompt-title"]'))));
    await until("decline persisted", async () => JSON.parse(await readFile(join(profile, "settings.json"), "utf8")).chromeImportPromptDismissed === true);

    // 2. Settings lists the import section and previews the profile before anything is written.
    const tabId = await js(() => window.piBrowser.settings.open());
    await until("settings page", () => js(async (id) => {
      const tabs = await window.piBrowser.tabs.list();
      return Boolean(document.querySelector(".settings:not([hidden]) input")) && tabs.some((tab) => tab.id === id && tab.active);
    }, tabId));
    await js(() => [...document.querySelectorAll(".settings-nav button")].find((button) => button.textContent.includes("从 Chrome 导入")).click());
    await until("profile preview", () => js(() => document.querySelector("#settings-chrome-import-bookmarks-description")?.textContent.includes("42 个书签")));
    assert.equal(await js(() => document.querySelector("#settings-chrome-import-history-description").textContent), "导入最近的 2 条访问记录。");
    assert.equal(await js(() => document.querySelector("#settings-chrome-import-extensions").disabled), true, "nothing installable disables the switch");
    const cookiesDescription = process.platform === "win32"
      ? "导入 2 个 Cookie，登录 Chrome 中已登录的网站。Chrome 127 及以上使用应用绑定加密（v20）的 Cookie 无法解密，导入时会单独报告数量。"
      : "导入 2 个 Cookie，登录 Chrome 中已登录的网站。需要系统钥匙串授权，开启后导入时会弹出一次。";
    assert.equal(await js(() => document.querySelector("#settings-chrome-import-cookies-description").textContent), cookiesDescription);
    // Logins are opt-in: nothing reads the keychain until the user turns the switch on.
    assert.equal(await js(() => document.querySelector("#settings-chrome-import-cookies").checked), false, "logins start switched off");
    await js(() => document.querySelector("#settings-chrome-import-cookies").click());
    await js(() => document.querySelector(".settings-import-extension-list summary").click());
    assert.deepEqual(await js(() => [...document.querySelectorAll(".settings-import-extension-list li.skipped")].map((li) => li.textContent)),
      ["Built-in不导入：Chrome 内置或由组织管理", "Disabled ext不导入：在 Chrome 中已停用"]);
    await window.webContents.capturePage().then((image) => writeFile(join(tmpdir(), "pibrowser-import-settings.png"), image.toPNG()));

    // A bar with room for everything measures again after a bookmark is added: nothing moves into overflow.
    await js(async () => { await window.piBrowser.bookmarks.add("First", "https://first.example/"); await window.piBrowser.bookmarks.add("Second", "https://second.example/"); return true; });
    await until("bar shows the first bookmarks", async () => await js(() => document.querySelectorAll(".bookmarks-bar .bookmark").length) === 2);
    await js(() => window.piBrowser.bookmarks.add("Third", "https://third.example/"));
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(await js(() => document.querySelectorAll(".bookmarks-bar .bookmark").length), 3, "the third bookmark stays on the bar");
    for (const entry of await js(async () => await window.piBrowser.bookmarks.list())) await js((id) => window.piBrowser.bookmarks.remove(id), entry.id);
    await until("bar emptied", async () => await js(() => document.querySelectorAll(".bookmarks-bar").length) === 0);

    // 3. The import writes bookmarks with their folder, history and the last-import record.
    await js(() => document.querySelector("#settings-chrome-import-run").click());
    await until("import report", () => js(() => Boolean(document.querySelector(".settings-import-report"))));
    assert.equal(await js(() => document.querySelector(".settings-import-report").getAttribute("role")), "status");
    assert.deepEqual(await js(() => [...document.querySelectorAll(".settings-import-report li")].map((li) => li.textContent)), [
      "书签：新增 42 个，新建 2 个文件夹。", "历史记录：新增 2 条。", "登录状态：新增 2 个 Cookie。", "扩展：2 个未导入。",
      "“Built-in”未导入：Chrome 内置或由组织管理。", "“Disabled ext”未导入：在 Chrome 中已停用。",
    ]);
    const settings = JSON.parse(await readFile(join(profile, "settings.json"), "utf8"));
    assert.deepEqual([settings.chromeImportPromptDismissed, settings.lastChromeImport.profileName], [true, "个人资料 1"]);
    assert.equal((await js(() => window.piBrowser.browserHistory.list())).length, 2);
    // The session re-encrypted the values with its own key and kept host-only cookies host-only.
    const session = require("electron").session.fromPartition("persist:pibrowser-main");
    const domain = (await session.cookies.get({ name: "sid" }))[0];
    const hostOnly = (await session.cookies.get({ name: "theme" }))[0];
    assert.deepEqual([domain.value, domain.domain, domain.secure, domain.httpOnly, domain.sameSite], ["domain-session", ".example.com", true, true, "lax"]);
    // Chromium keeps a cookie for at most 400 days, so a far expiry (here year 2999) is capped on write.
    const maxAgeDays = (domain.expirationDate - Date.now() / 1000) / 86_400;
    assert.ok(maxAgeDays > 398 && maxAgeDays <= 400, `far expiries are capped to 400 days: ${maxAgeDays}`);
    assert.deepEqual([hostOnly.value, hostOnly.domain, hostOnly.hostOnly, hostOnly.expirationDate], ["dark", "host.example", true, undefined]);

    // 4. The bar shows root entries and a folder, moves what does not fit into the overflow menu, and the
    //    menus the main process builds hold the expected pages.
    const root = await js(async () => (await window.piBrowser.bookmarks.list()).filter((entry) => entry.parentId === null));
    assert.equal(root.length, BAR_PAGES + 2);
    await js(() => window.piBrowser.shell.setRailCollapsed(false));
    await until("bar with overflow", () => js(() => Boolean(document.querySelector(".bookmark-overflow"))));
    const shown = await js(() => document.querySelectorAll(".bookmarks-bar .bookmark:not(.bookmark-overflow)").length);
    assert.ok(shown < root.length && shown > 5, `${shown} of ${root.length} entries fit`);
    const widths = await js(() => [...document.querySelectorAll(".bookmarks-bar .bookmark:not(.bookmark-overflow)")].slice(0, 4).map((item) => item.offsetWidth));
    assert.ok(widths.every((width) => width >= 60), `entries keep their titles: ${widths}`);
    const folder = root.find((entry) => entry.kind === "folder" && entry.title === "新闻");
    await js((id) => document.querySelector(`.bookmark[data-bookmark-id="${id}"]`).click(), folder.id);
    await until("folder menu", () => poppedMenus.length === 1);
    assert.deepEqual(labels(poppedMenus[0][0]), ["Nested page"]);
    await js(() => document.querySelector(".bookmark-overflow").click());
    await until("overflow menu", () => poppedMenus.length === 2);
    assert.equal(labels(poppedMenus[1][0]).length, root.length - shown, "the overflow menu lists exactly the entries that do not fit");
    const page = root.find((entry) => entry.kind === "bookmark");
    await js((id) => window.piBrowser.bookmarks.popupItemMenu(id, 10, 60), page.id);
    await until("item menu", () => poppedMenus.length === 3);
    assert.deepEqual(labels(poppedMenus[2][0]), ["打开", "在新标签页中打开", "删除书签"]);
    await window.webContents.capturePage().then((image) => writeFile(join(tmpdir(), "pibrowser-import-bar.png"), image.toPNG()));

    // 4b. A resized bar is measured again in both directions. (The window cannot grow past the
    //     display, so "wider" means restoring its original size.)
    const hiddenCount = async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
      return root.length - await js(() => document.querySelectorAll(".bookmarks-bar .bookmark:not(.bookmark-overflow)").length);
    };
    const originalSize = window.getSize();
    window.setSize(900, originalSize[1]);
    const narrow = await hiddenCount();
    window.setSize(originalSize[0], originalSize[1]);
    const restored = await hiddenCount();
    assert.ok(narrow > restored, `a narrower bar hides more entries: narrow ${narrow}, restored ${restored}`);

    // 5. Importing again adds nothing.
    const again = await js(() => window.piBrowser.chromeImport.run("Default", { bookmarks: true, history: true, cookies: true, extensions: true }));
    assert.deepEqual(again.cookies, { added: 2, expired: 0, failed: 0 }, "importing cookies again overwrites the same names");
    // Logins can be imported on their own, without the other kinds.
    const loginsOnly = await js(() => window.piBrowser.chromeImport.run("Default", { bookmarks: false, history: false, cookies: true, extensions: false }));
    assert.deepEqual([loginsOnly.bookmarks.added, loginsOnly.history.added, loginsOnly.cookies.added, loginsOnly.extensions.length], [0, 0, 2, 0]);
    assert.deepEqual([again.bookmarks.added, again.bookmarks.folders, again.history.added], [0, 0, 0]);
    assert.equal((await js(async () => (await window.piBrowser.bookmarks.list()).length)), BAR_PAGES + 4);
    console.log("chrome import verification passed");
  } finally {
    await rm(chromeDir, { recursive: true, force: true, maxRetries: 3 });
    await removeProfile(profile);
  }
}

const watchdog = setTimeout(() => { console.error("chrome import verification timed out"); app.exit(1); }, 60_000);
app.whenReady().then(main).then(() => { clearTimeout(watchdog); app.exit(0); }).catch((error) => {
  console.error(error);
  clearTimeout(watchdog);
  app.exit(1);
});
