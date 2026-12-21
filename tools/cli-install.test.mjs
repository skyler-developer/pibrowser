// The ~/.local/bin/pibrowser-cli launcher installer (ADR 0028): managed script content, safe
// reruns, refusal to overwrite foreign files, and quoting of paths with spaces and quotes.
// Run: pnpm test

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);

const { CLI_MARKER, cliLauncherStatus, installCliLauncher, launcherScript } = await import("../apps/desktop/src/main/cli-install.ts");

test("installCliLauncher writes an executable managed launcher that forwards args", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pib-cli-install-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const binDir = join(root, "with 'quotes' and spaces");
  const entry = join(root, "fake entry's.mjs");
  writeFileSync(entry, "console.log(process.argv.slice(2).join('|'));\n");
  const result = installCliLauncher({ executable: process.execPath, entry, binDir });
  assert.equal(result.changed, true);
  assert.equal(result.path, join(binDir, "pibrowser-cli"));
  const content = readFileSync(result.path, "utf8");
  assert.ok(content.includes(CLI_MARKER));
  assert.ok(content.startsWith("#!/bin/sh\n"));
  assert.match(content, /PI_BROWSER_APP_EXECUTABLE='[^']+node'/, "launcher exports the app executable for ensure-running");
  assert.ok(!content.includes("PI_BROWSER_APP_PATH="), "packaged-style launcher has no app path");
  assert.ok((statSync(result.path).mode & 0o111) !== 0, "launcher is executable");
  const run = spawnSync(result.path, ["--help", "a b"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), "--help|a b");
  assert.deepEqual(cliLauncherStatus(binDir), { path: result.path, installed: true });
});

test("installCliLauncher is idempotent and never overwrites a foreign file", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pib-cli-install-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const binDir = join(root, "bin");
  const first = installCliLauncher({ executable: "/Applications/PI 浏览器.app/Contents/MacOS/PI 浏览器", entry: "/Resources/cli/pibrowser-cli.js", binDir });
  assert.equal(first.changed, true);
  const again = installCliLauncher({ executable: "/Applications/PI 浏览器.app/Contents/MacOS/PI 浏览器", entry: "/Resources/cli/pibrowser-cli.js", binDir });
  assert.equal(again.changed, false);
  const moved = installCliLauncher({ executable: "/Applications/PI 浏览器.app/Contents/MacOS/PI 浏览器", entry: "/other/pibrowser-cli.js", appPath: "/repo/apps/desktop", binDir });
  assert.equal(moved.changed, true, "a changed entry path rewrites the launcher");
  assert.ok(readFileSync(moved.path, "utf8").includes("/other/pibrowser-cli.js"));
  assert.ok(readFileSync(moved.path, "utf8").includes("PI_BROWSER_APP_PATH='/repo/apps/desktop'"));

  const otherDir = join(root, "other");
  mkdirSync(otherDir, { recursive: true });
  const foreign = join(otherDir, "pibrowser-cli");
  writeFileSync(foreign, "#!/bin/sh\necho user's own script\n");
  assert.throws(() => installCliLauncher({ executable: process.execPath, entry: "/x.js", binDir: otherDir }), /not managed by PI 浏览器/);
  assert.equal(readFileSync(foreign, "utf8"), "#!/bin/sh\necho user's own script\n");
  assert.deepEqual(cliLauncherStatus(otherDir), { path: foreign, installed: false });
});

test("cliLauncherStatus reports absent paths as not installed", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pib-cli-status-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(cliLauncherStatus(join(root, "missing")), { path: join(root, "missing", "pibrowser-cli"), installed: false });
  assert.equal(existsSync(join(root, "missing")), false, "status never creates directories");
  assert.equal(launcherScript("/exe", "/entry.js").includes("exec env ELECTRON_RUN_AS_NODE=1"), true);
});
