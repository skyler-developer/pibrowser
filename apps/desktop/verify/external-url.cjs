// Verify that a URL another application hands to the browser opens in a real Electron shell, with a
// disposable profile. Both hand-off paths are driven the way macOS delivers them: `open-url` before the
// first window exists (a cold launch) and `second-instance` once the browser is up.
const assert = require("node:assert/strict");
const { mkdtemp, mkdir, writeFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { app, BrowserWindow, webContents } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");

const watchdog = setTimeout(() => { console.error("external URL verification timed out"); app.exit(1); }, 60_000);

async function until(label, predicate) {
  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail(`timed out: ${label}`);
}

async function main() {
  const profile = await mkdtemp(join(tmpdir(), "pibrowser-external-url-"));
  app.on("before-quit", (event) => event.preventDefault());
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(`<!doctype html><title>${request.url}</title><body>${request.url}</body>`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = (path) => `http://127.0.0.1:${server.address().port}/${path}`;
  try {
    app.setPath("userData", profile);
    const workspaceDir = join(profile, "workspace");
    await mkdir(workspaceDir);
    await writeFile(join(profile, "settings.json"), JSON.stringify({ workspaceDir, chromeImportPromptDismissed: true }));
    await import("../out/main/index.js");
    // Cold launch: the OS hands the URL over before the first window exists.
    app.emit("open-url", { preventDefault() {} }, url("cold"));
    await until("browser shell", () => BrowserWindow.getAllWindows().length === 1);
    const window = BrowserWindow.getAllWindows()[0];
    const tabs = () => window.webContents.executeJavaScript("window.piBrowser.tabs.list()");
    const loaded = (target) => webContents.getAllWebContents().some((contents) => contents.getURL() === target && !contents.isLoadingMainFrame());
    await until("cold-launch URL loads in the first window", async () => loaded(url("cold")) && (await tabs()).some((tab) => tab.url === url("cold")));
    // A second process started with the URL: it goes to the running browser as a new foreground tab.
    app.emit("second-instance", {}, [process.execPath, "--flag", url("warm")]);
    await until("second-instance URL opens as the active tab", async () => {
      const list = await tabs();
      return list.length === 3 && list.some((tab) => tab.url === url("warm") && tab.active);
    });
    await until("second-instance URL loads", () => loaded(url("warm")));
    // Other schemes are not the browser's to open.
    app.emit("open-url", { preventDefault() {} }, "mailto:someone@example.com");
    app.emit("second-instance", {}, [process.execPath, "mailto:someone@example.com"]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal((await tabs()).length, 3, "a non-web URL is ignored");
    assert.equal(BrowserWindow.getAllWindows().length, 1, "external URLs reuse the main window");
    console.log("external URL verification passed");
  } finally {
    clearTimeout(watchdog);
    await removeProfile(profile);
    await new Promise((resolve) => server.close(resolve));
    app.exit(0);
  }
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
