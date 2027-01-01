// Deterministic Electron update lifecycle: official-client seams feed local CRX-shaped bundles, so
// approval, rollback and disabled-state checks never depend on store availability.
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");
const { mkdtemp, mkdir, cp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const { register } = require("node:module");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);

process.env.PI_BROWSER_DISABLE_EXTENSION_UPDATES = "1";
process.env.PI_BROWSER_TEST_REAL_ELECTRON = "1";

const key = Buffer.alloc(32, 7).toString("base64");
const digest = createHash("sha256").update(Buffer.from(key, "base64")).digest();
const id = [...digest.subarray(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
  .replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));

async function main(profile) {
  const { app, BrowserWindow, WebContentsView, dialog, session } = require("electron");
  const fixtures = join(profile, "fixtures");
  const partition = "persist:pibrowser-update-test";
  const windows = new Set();
  const optionViews = new Set();
  const prompts = [];
  let accept = true;
  let available = null;
  let failCheck = false;
  const watchdog = setTimeout(() => { console.error("extension update verification timed out"); app.exit(1); }, 180_000);
  app.on("before-quit", (event) => event.preventDefault());
  app.setPath("userData", profile);
  app.getLocale = () => "en-US";
  dialog.showMessageBox = async (_owner, options) => {
    prompts.push({ message: options.message, detail: options.detail, buttons: options.buttons, defaultId: options.defaultId, cancelId: options.cancelId });
    return { response: accept ? 1 : 0 };
  };
  try {
    for (const [version, permissions] of [["1.0.0", ["storage"]], ["1.1.0", ["storage"]], ["1.2.0", ["storage", "notifications"]], ["1.3.0", ["storage", "notifications"]]]) {
      const path = join(fixtures, version);
      await mkdir(path, { recursive: true });
      await writeFile(join(path, "manifest.json"), JSON.stringify({
        manifest_version: 3, name: "PIB Update Fixture", version, key, permissions,
        background: { service_worker: "worker.js" }, options_ui: { page: "options.html" },
      }));
      await writeFile(join(path, "worker.js"), "chrome.runtime.onInstalled.addListener(() => {});\n");
      await writeFile(join(path, "options.html"), "<!doctype html><body><script src=\"options.js\"></script></body>");
      await writeFile(join(path, "options.js"), "document.body.textContent = chrome.runtime.getManifest().version;\n");
    }
    register(pathToFileURL(join(__dirname, "../../../tools/ts-resolve.mjs")).href);
    const { ChromeExtensionHost } = await import(pathToFileURL(join(__dirname, "../src/main/chrome-extensions.ts")).href);
    const owner = new BrowserWindow({ show: false });
    const host = new ChromeExtensionHost({
      userData: profile,
      partition,
      compatibilityPreload: join(__dirname, "../out/preload/extension-compat.js"),
      onChanged() {},
      promptOwner: () => owner,
      createTab: async (details) => {
        const window = new BrowserWindow({ show: false });
        const view = new WebContentsView({ webPreferences: { session: session.fromPartition(partition) } });
        window.contentView.addChildView(view);
        view.setBounds({ x: 0, y: 0, width: 500, height: 300 });
        windows.add(window);
        optionViews.add(view);
        await view.webContents.loadURL(details.url);
        return [view.webContents, window];
      },
      selectTab() {},
      removeTab() {},
      createWindow: async () => { throw new Error("not used by this fixture"); },
      removeWindow() {},
      assignTabDetails() {},
      fetchUpdates: async () => {
        if (failCheck) throw new Error("fixture update transport failed");
        return available ? [{ id, version: available, permissions: [], addedPermissions: [], removedPermissions: [] }] : [];
      },
      downloadStoreExtension: async (_id, staging) => {
        const name = `${available ?? "1.0.0"}_0`;
        const destination = join(staging, id, name);
        await mkdir(join(staging, id), { recursive: true });
        await cp(join(fixtures, available ?? "1.0.0"), destination, { recursive: true });
        return destination;
      },
    });
    await host.start();
    const entry = async () => (await host.view(true)).entries.find((item) => item.id === id);
    const registry = async () => JSON.parse(await readFile(join(profile, "chrome-extensions.json"), "utf8"));
    const optionVersion = async () => {
      await host.openOptions(id, owner.id);
      const view = [...optionViews].at(-1);
      const text = await view.webContents.executeJavaScript("document.body.textContent");
      const window = BrowserWindow.fromWebContents(view.webContents);
      window.destroy();
      windows.delete(window);
      optionViews.delete(view);
      return text;
    };

    assert.equal(await host.installFromStore(owner, id), true);
    assert.equal(prompts[0].message, "Add PIB Update Fixture?");
    assert.deepEqual(prompts[0].buttons, ["Cancel", "Add extension"]);
    assert.match(prompts[0].detail, /Store extension data locally \(storage\)/);
    assert.equal((await entry()).version, "1.0.0");
    assert.equal(await optionVersion(), "1.0.0");

    available = "1.1.0";
    await host.checkForUpdates();
    assert.equal((await entry()).version, "1.1.0");
    assert.equal((await entry()).update, undefined);
    assert.equal(await optionVersion(), "1.1.0");
    assert.equal((await registry()).extensions[0].path.endsWith("1.1.0_0"), true);

    available = "1.2.0";
    await host.checkForUpdates();
    assert.equal((await entry()).version, "1.1.0", "added permissions block automatic update");
    assert.deepEqual((await entry()).update.addedPermissions, ["notifications"]);
    await host.checkForUpdates();
    assert.deepEqual((await entry()).update.addedPermissions, ["notifications"], "a later discovery keeps the verified permission diff");
    accept = false;
    assert.equal(await host.updateFromStore(owner, id), false);
    assert.equal((await entry()).version, "1.1.0");
    assert.equal(prompts.at(-1).defaultId, 0);
    assert.match(prompts.at(-1).detail, /notifications/);
    assert.equal(prompts.at(-1).message, "Update PIB Update Fixture to 1.2.0?");
    assert.match(prompts.at(-1).detail, /Show system notifications \(notifications\)/);
    assert.deepEqual(prompts.at(-1).buttons, ["Cancel", "Review and update"]);
    accept = true;
    assert.equal(await host.updateFromStore(owner, id), true);
    assert.equal((await entry()).version, "1.2.0");
    assert.equal(await optionVersion(), "1.2.0");

    await host.setEnabled(id, false);
    available = "1.3.0";
    await host.checkForUpdates();
    assert.equal((await entry()).version, "1.3.0");
    assert.equal((await entry()).enabled, false);
    assert.equal(Boolean(session.fromPartition(partition).extensions.getExtension(id)), false, "a disabled update never loads the new bundle");
    await host.setEnabled(id, true);
    assert.equal(await optionVersion(), "1.3.0");

    available = "1.4.0";
    failCheck = true;
    await assert.rejects(host.checkForUpdates(), /fixture update transport failed/);
    assert.equal((await entry()).version, "1.3.0");
    assert.match((await host.view(true)).updateError, /fixture update transport failed/);
    failCheck = false;

    assert.equal(await host.uninstall(owner, id), true);
    assert.equal(prompts.at(-1).message, "Remove PIB Update Fixture?");
    assert.deepEqual(prompts.at(-1).buttons, ["Cancel", "Remove extension"]);
    assert.deepEqual((await host.view(true)).entries, []);
    assert.deepEqual((await registry()).extensions, []);
    const report = {
      verifiedAt: new Date().toISOString(), platform: process.platform, electron: process.versions.electron,
      checks: { samePermissionAutomaticUpdate: true, expandedPermissionReview: true, cancellationKeptOld: true,
        disabledUpdateDidNotRun: true, failedCheckKeptOld: true, uninstallCleanup: true },
      prompts,
    };
    const reportDir = process.env.PI_BROWSER_EXTENSION_REPORT_DIR ?? tmpdir();
    await writeFile(join(reportDir, "pibrowser-extension-updates-report.json"), JSON.stringify(report, null, 2));
    console.log("PASS: extension automatic updates, permission review, disabled updates and cleanup");
  } finally {
    clearTimeout(watchdog);
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
  }
}

async function orchestrate() {
  const electron = require("electron");
  const profile = await mkdtemp(join(tmpdir(), "pibrowser-extension-updates-"));
  try {
    const { stdout, stderr } = await execFileAsync(electron, [__filename, "--profile", profile], {
      timeout: 200_000,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env },
    });
    process.stdout.write(stdout);
    process.stderr.write(stderr);
  } finally {
    // Chromium keeps performance databases locked until the Windows process exits.
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

if (process.versions.electron) {
  const { app } = require("electron");
  const profileIndex = process.argv.indexOf("--profile");
  assert(profileIndex > 0 && process.argv[profileIndex + 1], "an Electron verification profile is required");
  const profile = process.argv[profileIndex + 1];
  app.whenReady().then(() => main(profile)).then(() => app.exit(0), (error) => { console.error(error); app.exit(1); });
} else {
  orchestrate().catch((error) => { console.error(error); process.exitCode = 1; });
}
