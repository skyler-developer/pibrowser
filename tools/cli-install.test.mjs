// The ~/.local/bin/pibrowser-cli launcher installer (ADR 0028): managed script content, safe
// reruns, refusal to overwrite foreign files, and quoting of paths with spaces and quotes.
// On Windows the launcher is a .cmd batch file; the same invariants apply.
// Run: pnpm test

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);

const { CLI_MARKER, cliLauncherStatus, installCliLauncher, launcherScript, launcherScriptWindows } = await import("../apps/desktop/src/main/cli-install.ts");

const WINDOWS = process.platform === "win32";
const LAUNCHER_NAME = WINDOWS ? "pibrowser-cli.cmd" : "pibrowser-cli";

/** Runs an installed launcher natively; a Windows .cmd needs cmd.exe and its quoting rules. */
function runLauncher(path, args) {
  if (!WINDOWS) return spawnSync(path, args, { encoding: "utf8" });
  const line = `"${path}" ${args.map((arg) => `"${arg.replaceAll('"', '""')}"`).join(" ")}`;
  return spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${line}"`], { encoding: "utf8", windowsVerbatimArguments: true });
}

test("installCliLauncher writes an executable managed launcher that forwards args", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pib-cli-install-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const binDir = join(root, "with 'quotes' ! and spaces 中文");
  const entry = join(root, "fake 入口's.mjs");
  writeFileSync(entry, "console.log(process.argv.slice(2).join('|'));\n");
  const result = installCliLauncher({ executable: process.execPath, entry, binDir });
  assert.equal(result.changed, true);
  assert.equal(result.path, join(binDir, LAUNCHER_NAME));
  const content = readFileSync(result.path, "utf8");
  assert.ok(content.includes(CLI_MARKER));
  if (WINDOWS) {
    assert.ok(content.startsWith("@echo off\r\n"));
    assert.ok(content.includes("chcp 65001>nul"));
    assert.ok(content.includes('set "ELECTRON_RUN_AS_NODE=1"'));
    assert.ok(content.includes(`set "PI_BROWSER_APP_EXECUTABLE=${process.execPath.replaceAll("%", "%%")}"`), "launcher exports the app executable for ensure-running");
    assert.ok(!content.includes("PI_BROWSER_APP_PATH="), "packaged-style launcher has no app path");
  } else {
    assert.ok(content.startsWith("#!/bin/sh\n"));
    assert.match(content, /PI_BROWSER_APP_EXECUTABLE='[^']+node'/, "launcher exports the app executable for ensure-running");
    assert.ok(!content.includes("PI_BROWSER_APP_PATH="), "packaged-style launcher has no app path");
    assert.ok((statSync(result.path).mode & 0o111) !== 0, "launcher is executable");
  }
  const run = runLauncher(result.path, ["--help", "a b"]);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), "--help|a b");
  assert.deepEqual(cliLauncherStatus(binDir), { path: result.path, installed: true });
});

test("installCliLauncher is idempotent and never overwrites a foreign file", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pib-cli-install-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const binDir = join(root, "bin");
  const executable = WINDOWS ? "C:\\Program Files\\PI 浏览器\\PI 浏览器.exe" : "/Applications/PI 浏览器.app/Contents/MacOS/PI 浏览器";
  const entry = WINDOWS ? "C:\\Program Files\\PI 浏览器\\resources\\cli\\pibrowser-cli.js" : "/Resources/cli/pibrowser-cli.js";
  const otherEntry = WINDOWS ? "C:\\other\\pibrowser-cli.js" : "/other/pibrowser-cli.js";
  const appPath = WINDOWS ? "C:\\repo\\apps\\desktop" : "/repo/apps/desktop";
  const first = installCliLauncher({ executable, entry, binDir });
  assert.equal(first.changed, true);
  const again = installCliLauncher({ executable, entry, binDir });
  assert.equal(again.changed, false);
  const moved = installCliLauncher({ executable, entry: otherEntry, appPath, binDir });
  assert.equal(moved.changed, true, "a changed entry path rewrites the launcher");
  const movedContent = readFileSync(moved.path, "utf8");
  assert.ok(movedContent.includes(otherEntry));
  if (WINDOWS) assert.ok(movedContent.includes(`set "PI_BROWSER_APP_PATH=${appPath}"`));
  else assert.ok(movedContent.includes("PI_BROWSER_APP_PATH='/repo/apps/desktop'"));

  const otherDir = join(root, "other");
  mkdirSync(otherDir, { recursive: true });
  const foreign = join(otherDir, LAUNCHER_NAME);
  const foreignContent = WINDOWS ? "@echo off\r\necho user's own script\r\n" : "#!/bin/sh\necho user's own script\n";
  writeFileSync(foreign, foreignContent);
  assert.throws(() => installCliLauncher({ executable: process.execPath, entry: "/x.js", binDir: otherDir }), /not managed by PI 浏览器/);
  assert.equal(readFileSync(foreign, "utf8"), foreignContent);
  assert.deepEqual(cliLauncherStatus(otherDir), { path: foreign, installed: false });
});

test("cliLauncherStatus reports absent paths as not installed", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pib-cli-status-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(cliLauncherStatus(join(root, "missing")), { path: join(root, "missing", LAUNCHER_NAME), installed: false });
  assert.equal(existsSync(join(root, "missing")), false, "status never creates directories");
  assert.equal(launcherScript("/exe", "/entry.js").includes("exec env ELECTRON_RUN_AS_NODE=1"), true);
});

test("launcherScriptWindows writes a UTF-8 .cmd that forwards args and keeps the app target", () => {
  const executable = "C:\\Program Files\\PI 浏览器\\PI 浏览器.exe";
  const entry = "C:\\Users\\me\\AppData\\Local\\Programs\\PI 浏览器\\resources\\cli\\pibrowser-cli.js";
  const script = launcherScriptWindows(executable, entry);
  assert.ok(script.startsWith("@echo off\r\n"));
  assert.ok(script.includes("setlocal DisableDelayedExpansion"), "exclamation marks in paths are literal even under cmd /v:on");
  assert.ok(script.includes(CLI_MARKER));
  assert.ok(script.includes("chcp 65001>nul"));
  assert.ok(script.includes('set "ELECTRON_RUN_AS_NODE=1"'));
  assert.ok(script.includes(`set "PI_BROWSER_APP_EXECUTABLE=${executable}"`));
  assert.ok(script.includes(`"${executable}" "${entry}" %*`));
  assert.ok(script.includes('set "PIB_EXIT=%ERRORLEVEL%"'));
  assert.ok(script.includes("exit /b %PIB_EXIT%"));
  assert.ok(!script.includes("PI_BROWSER_APP_PATH="), "packaged-style launcher has no app path");
  const dev = launcherScriptWindows("exe", "entry", "C:\\repo\\apps\\desktop");
  assert.ok(dev.includes('set "PI_BROWSER_APP_PATH=C:\\repo\\apps\\desktop"'));
  assert.ok(dev.includes('"exe" "entry" %*'));
  const percent = launcherScriptWindows("C:\\100%\\PI 浏览器.exe", "entry.js");
  assert.ok(percent.includes('set "PI_BROWSER_APP_EXECUTABLE=C:\\100%%\\PI 浏览器.exe"'), "batch values double % so it is not expanded");
  assert.ok(percent.includes('"C:\\100%%\\PI 浏览器.exe" "entry.js" %*'));
});
