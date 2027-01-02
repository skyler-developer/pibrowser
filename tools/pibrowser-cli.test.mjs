// CLI-side tests for pibrowser-cli (ADR 0028): argument parsing and the socket round trip
// against a real CliService. Run: pnpm test

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";
import { test } from "node:test";
import { Readable, Writable } from "node:stream";

register("./ts-resolve.mjs", import.meta.url);

const { cliMain, defaultUserData, loadEndpoint, parseArgs } = await import("../packages/cli/src/index.ts");
const { ENDPOINT_VERSION } = await import("../packages/agent-core/src/cli-protocol.ts");
const { CliService } = await import("../apps/desktop/src/main/cli-service.ts");

function streams() {
  const stdout = new Writable({ write(chunk, _enc, cb) { this.chunks ??= []; this.chunks.push(String(chunk)); cb(); } });
  const stderr = new Writable({ write(chunk, _enc, cb) { this.chunks ??= []; this.chunks.push(String(chunk)); cb(); } });
  const stdin = Readable.from([]);
  return { stdin, stdout, stderr };
}

test("defaultUserData follows Electron's userData root on each platform", () => {
  assert.equal(defaultUserData("win32", { APPDATA: "/appdata" }, "/home/me"), join("/appdata", "PI 浏览器"));
  assert.equal(defaultUserData("win32", {}, "/home/me"), join("/home/me", "AppData", "Roaming", "PI 浏览器"));
  assert.equal(defaultUserData("darwin", {}, "/home/me"), join("/home/me", "Library", "Application Support", "PI 浏览器"));
  assert.equal(defaultUserData("linux", { XDG_CONFIG_HOME: "/xdg" }, "/home/me"), join("/xdg", "PI 浏览器"));
  assert.equal(defaultUserData("linux", {}, "/home/me"), join("/home/me", ".config", "PI 浏览器"));
});

test("parseArgs accepts every flag shape", () => {

  const parsed = parseArgs(["nodejs", "--task", "Research", "--effect", "mutate", "--request-id", "open-1", "--claim", "tab:17", "--claim", "tab:42", "--timeout-ms", "5000"]);
  assert.equal(parsed.command, "nodejs");
  assert.equal(parsed.task, "Research");
  assert.equal(parsed.requestId, "open-1");
  assert.equal(parsed.effect, "mutate");
  assert.deepEqual(parsed.claims, ["tab:17", "tab:42"]);
  assert.equal(parsed.timeoutMs, 5000);
  assert.equal(parseArgs(["nodejs", "--task", "Research", "--effect", "read"]).effect, "read");
  assert.throws(() => parseArgs(["finish", "--task", "Research", "--discard"]), /Unknown argument/);
  const diagnose = parseArgs(["diagnose"]);
  assert.equal(diagnose.command, "diagnose");
  assert.deepEqual(parseArgs(["skill", "install"]).skillAction, "install");
});

test("parseArgs rejects unknown flags, bad values and bare commands", () => {
  assert.throws(() => parseArgs(["nodejs", "--wat"]), /Unknown argument/);
  assert.throws(() => parseArgs(["claim", "--task", "x", "--claim", "window:3"]), /tab:<id>/);
  assert.throws(() => parseArgs(["nodejs", "--task"]), /expects a value/);
  assert.throws(() => parseArgs(["nodejs", "--timeout-ms", "-2"]), /positive number/);
  assert.throws(() => parseArgs(["nodejs", "--timeout-ms", "20.5"]), /positive number/);
  assert.throws(() => parseArgs(["nodejs", "--task", "x", "--request-id", "bad id"]), /Invalid --request-id/);
  assert.throws(() => parseArgs(["receipt", "--task", "x", "--request-id", "r", "--wait-ms", "200001"]), /non-negative integer/);
  assert.throws(() => parseArgs(["resume", "--task", ""]), /task name/);
  assert.throws(() => parseArgs(["nodejs", "--task", "x", "--effect", "write"]), /read or mutate/);
  assert.throws(() => parseArgs(["nodejs", "--task", "x", "--effect", "mutate"]), /explicit request id/);
  assert.throws(() => parseArgs(["diagnose", "--effect", "read"]), /only valid for nodejs/);
  assert.throws(() => parseArgs(["nodejs", "--task", ".."]), /\.' or '\.\.'/);
  assert.throws(() => parseArgs(["frobnicate"]), /Unknown command: frobnicate\. Run "pibrowser-cli help"/);
});

test("help prints usage and exits 0", async () => {
  for (const argv of [
    ["help"],
    ["--help"],
    ["-h"],
    ["nodejs", "--help"],
    [],
  ]) {
    const s = streams();
    const code = await cliMain(argv, { userData: "/tmp/unused", ...s });
    assert.equal(code, 0, `${JSON.stringify(argv)} exits 0`);
    const out = s.stdout.chunks.join("");
    assert.match(out, /usage: pibrowser-cli/, `${JSON.stringify(argv)} prints usage`);
    assert.match(out, /skill install \| uninstall/);
    assert.match(out, /help \| --help \| -h/);
    assert.match(out, /nodejs --task "Read example" --effect read <<'JS'/, "a minimal working example");
    assert.match(out, /await page\.goto\("https:\/\/example\.com\/"/);
    assert.match(out, /^JS$/m, "the heredoc terminator sits at the start of its line so the example runs as copied");
    assert.match(out, /Injected in every script: browser, context, page, pages\(\), usePage\(page\), tabList\(\), claimTab\(tabId\)/);
    assert.match(out, /starts with one blank task page as `page`/);
    assert.match(out, /run `pibrowser-cli skill\s+install`/);
    assert.match(out, /debugging port is not an automation entry/);
  }
});

test("missing endpoint.json maps to CLI_ENDPOINT_MISSING with the friendly message", async () => {
  const s = streams();
  const code = await cliMain(["diagnose"], { userData: mkdtempSync(join(tmpdir(), "pib-cli-none-")), ...s });
  assert.equal(code, 2);
  assert.match(s.stderr.chunks.join(""), /CLI_ENDPOINT_MISSING/);
  assert.match(s.stderr.chunks.join(""), /PI 浏览器 is not running/);
});

test("a live browser with the external CLI switch off reports CLI_CONTROL_PLANE_OFF", async () => {
  const userData = mkdtempSync(join(tmpdir(), "pib-cli-off-"));
  mkdirSync(join(userData, "LocalAgent"), { recursive: true });
  writeFileSync(join(userData, "LocalAgent", "control-plane.json"), JSON.stringify({ enabled: false, browserPid: process.pid }) + "\n");
  const s = streams();
  const code = await cliMain(["diagnose"], { userData, ...s });
  assert.equal(code, 2);
  const err = s.stderr.chunks.join("");
  assert.match(err, /CLI_CONTROL_PLANE_OFF/);
  assert.match(err, /switch is off/);
});

test("a stale control state from a dead browser falls back to CLI_ENDPOINT_MISSING", async () => {
  const userData = mkdtempSync(join(tmpdir(), "pib-cli-dead-"));
  mkdirSync(join(userData, "LocalAgent"), { recursive: true });
  const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
  writeFileSync(join(userData, "LocalAgent", "control-plane.json"), JSON.stringify({ enabled: false, browserPid: deadPid }) + "\n");
  const s = streams();
  const code = await cliMain(["diagnose"], { userData, ...s });
  assert.equal(code, 2);
  const err = s.stderr.chunks.join("");
  assert.match(err, /CLI_ENDPOINT_MISSING/);
  assert.match(err, /not running/);
});

test("a live browser with the switch on but no endpoint yet reports the startup case", async () => {
  const userData = mkdtempSync(join(tmpdir(), "pib-cli-starting-"));
  mkdirSync(join(userData, "LocalAgent"), { recursive: true });
  writeFileSync(join(userData, "LocalAgent", "control-plane.json"), JSON.stringify({ enabled: true, browserPid: process.pid }) + "\n");
  const s = streams();
  const code = await cliMain(["diagnose"], { userData, ...s });
  assert.equal(code, 2);
  const err = s.stderr.chunks.join("");
  assert.match(err, /CLI_ENDPOINT_MISSING/);
  assert.match(err, /not published its CLI endpoint yet/);
});

test("ensure-running reports an already live endpoint without starting the app", async () => {
  const userData = mkdtempSync(join(tmpdir(), "pib-ensure-ready-"));
  mkdirSync(join(userData, "LocalAgent"), { recursive: true });
  writeFileSync(join(userData, "LocalAgent", "endpoint.json"), JSON.stringify({ address: join(userData, "sock"), token: "t", browserPid: process.pid, generation: "g", transport: "unix_socket", version: ENDPOINT_VERSION }) + "\n");
  const s = streams();
  const code = await cliMain(["ensure-running"], { userData, ...s });
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(s.stdout.chunks.join("")), { ready: true, started: false, browserPid: process.pid });
  rmSync(userData, { recursive: true, force: true });
});

test("ensure-running starts the launcher's app and waits until the endpoint is live", async (t) => {
  const userData = mkdtempSync(join(tmpdir(), "pib-ensure-start-"));
  const appScript = join(userData, "fake-app.cjs");
  writeFileSync(appScript, [
    "const fs = require('node:fs');",
    `const dir = ${JSON.stringify(join(userData, "LocalAgent"))};`,
    "fs.mkdirSync(dir, { recursive: true });",
    "setTimeout(() => {",
    `  fs.writeFileSync(dir + '/endpoint.json', JSON.stringify({ address: dir + '/sock', token: 't', browserPid: ${process.pid}, generation: 'g', transport: 'unix_socket', version: ${ENDPOINT_VERSION} }) + '\\n');`,
    "}, 80);",
  ].join("\n") + "\n");
  const saved = { exec: process.env.PI_BROWSER_APP_EXECUTABLE, path: process.env.PI_BROWSER_APP_PATH };
  process.env.PI_BROWSER_APP_EXECUTABLE = process.execPath;
  process.env.PI_BROWSER_APP_PATH = appScript;
  t.after(() => {
    if (saved.exec === undefined) delete process.env.PI_BROWSER_APP_EXECUTABLE; else process.env.PI_BROWSER_APP_EXECUTABLE = saved.exec;
    if (saved.path === undefined) delete process.env.PI_BROWSER_APP_PATH; else process.env.PI_BROWSER_APP_PATH = saved.path;
    rmSync(userData, { recursive: true, force: true });
  });
  const s = streams();
  const code = await cliMain(["ensure-running", "--timeout-ms", "5000"], { userData, ...s });
  assert.equal(code, 0, s.stderr.chunks?.join(""));
  assert.deepEqual(JSON.parse(s.stdout.chunks.join("")), { ready: true, started: true, browserPid: process.pid });
});

test("ensure-running reports CLI_APP_NOT_INSTALLED without a launcher app target", async (t) => {
  const userData = mkdtempSync(join(tmpdir(), "pib-ensure-missing-"));
  const saved = { exec: process.env.PI_BROWSER_APP_EXECUTABLE, path: process.env.PI_BROWSER_APP_PATH };
  delete process.env.PI_BROWSER_APP_EXECUTABLE;
  delete process.env.PI_BROWSER_APP_PATH;
  t.after(() => {
    if (saved.exec !== undefined) process.env.PI_BROWSER_APP_EXECUTABLE = saved.exec;
    if (saved.path !== undefined) process.env.PI_BROWSER_APP_PATH = saved.path;
    rmSync(userData, { recursive: true, force: true });
  });
  const s = streams();
  const code = await cliMain(["ensure-running"], { userData, ...s });
  assert.equal(code, 2);
  assert.match(s.stderr.chunks.join(""), /CLI_APP_NOT_INSTALLED/);
});

test("ensure-running times out with CLI_ENDPOINT_MISSING when the app never publishes", async (t) => {
  const userData = mkdtempSync(join(tmpdir(), "pib-ensure-timeout-"));
  const appScript = join(userData, "noop-app.cjs");
  writeFileSync(appScript, "setTimeout(() => {}, 200);\n");
  const saved = { exec: process.env.PI_BROWSER_APP_EXECUTABLE, path: process.env.PI_BROWSER_APP_PATH };
  process.env.PI_BROWSER_APP_EXECUTABLE = process.execPath;
  process.env.PI_BROWSER_APP_PATH = appScript;
  t.after(() => {
    if (saved.exec === undefined) delete process.env.PI_BROWSER_APP_EXECUTABLE; else process.env.PI_BROWSER_APP_EXECUTABLE = saved.exec;
    if (saved.path === undefined) delete process.env.PI_BROWSER_APP_PATH; else process.env.PI_BROWSER_APP_PATH = saved.path;
    rmSync(userData, { recursive: true, force: true });
  });
  const s = streams();
  const code = await cliMain(["ensure-running", "--timeout-ms", "200"], { userData, ...s });
  assert.equal(code, 2);
  assert.match(s.stderr.chunks.join(""), /CLI_ENDPOINT_MISSING/);
  assert.match(s.stderr.chunks.join(""), /did not publish its CLI endpoint/);
});

test("ensure-running keeps CLI_CONTROL_PLANE_OFF when the browser is running with the switch off", async () => {
  const userData = mkdtempSync(join(tmpdir(), "pib-ensure-off-"));
  mkdirSync(join(userData, "LocalAgent"), { recursive: true });
  writeFileSync(join(userData, "LocalAgent", "control-plane.json"), JSON.stringify({ enabled: false, browserPid: process.pid }) + "\n");
  const s = streams();
  const code = await cliMain(["ensure-running"], { userData, ...s });
  assert.equal(code, 2);
  assert.match(s.stderr.chunks.join(""), /CLI_CONTROL_PLANE_OFF/);
  rmSync(userData, { recursive: true, force: true });
});

test("nodejs without --task is a business refusal", async () => {
  const s = streams();
  const code = await cliMain(["nodejs"], { userData: "/tmp/unused", ...s });
  assert.equal(code, 1);
  assert.match(s.stderr.chunks.join(""), /--task/);
});

async function withService(t) {
  const userData = mkdtempSync(join(tmpdir(), "pib-cli-main-"));
  const service = new CliService({
    userData,
    browserPid: process.pid,
    delegate: {
      async handle(command) {
        if (command.command === "nodejs") return { status: "ok", value: { ran: command.code.trim(), task: command.task, count: 1 } };
        return { echo: command.command, task: "task" in command ? command.task : null };
      },
    },
  });
  await service.start();
  t.after(() => {
    service.stop();
    rmSync(userData, { recursive: true, force: true });
  });
  return userData;
}

test("diagnose over the socket: JSON on stdout, exit 0", async (t) => {
  const userData = await withService(t);
  const s = streams();
  const code = await cliMain(["diagnose"], { userData, ...s });
  assert.equal(code, 0);
  const out = JSON.parse(s.stdout.chunks.join(""));
  assert.deepEqual(out, { echo: "diagnose", task: null });
  // The CLI ends its own socket once the response is in; that close must not print a transport error.
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(s.stderr.chunks?.length ?? 0, 0, "no stderr noise");
});

test("nodejs pipes stdin as the script frame and prints the receipt", async (t) => {
  const userData = await withService(t);
  const stdin = Readable.from([Buffer.from('return "hello";\n')]);
  const stdout = new Writable({ write(chunk, _enc, cb) { this.chunks ??= []; this.chunks.push(String(chunk)); cb(); } });
  const stderr = new Writable({ write(chunk, _enc, cb) { this.chunks ??= []; this.chunks.push(String(chunk)); cb(); } });
  const code = await cliMain(["nodejs", "--task", "Research", "--effect", "mutate", "--request-id", "r-1"], { userData, stdin, stdout, stderr });
  assert.equal(code, 0);
  const out = JSON.parse(stdout.chunks.join(""));
  assert.equal(out.status, "ok");
  assert.deepEqual(out.value, { ran: 'return "hello";', task: "Research", count: 1 }, "structured receipt values pass through stdout unchanged");
});

test("receipts with status ok and error issues carry attention: error without changing exit 0", async (t) => {
  const userData = mkdtempSync(join(tmpdir(), "pib-cli-attention-"));
  const errorReceipt = {
    request_id: "r-1",
    status: "ok",
    value: { ok: false, error: "page.goto: Timeout 30000ms exceeded." },
    issues: [{ code: "NAVIGATION_TIMEOUT", severity: "error", recoverable: true, timestamp: "2026-12-21T19:43:36.478Z" }],
    outcome: { url: "about:blank", urlChanged: false, openedPages: [], closedPages: [], pageRoles: [] },
    recovery: { pageStillResponsive: true, retainedTabIds: ["tab-4"] },
  };
  const warningReceipt = {
    request_id: "r-2",
    status: "ok",
    value: { ok: true },
    issues: [{ code: "TARGET_NOT_READY", severity: "warning", recoverable: true, timestamp: "2026-12-21T19:43:36.478Z" }],
  };
  const errorStatusReceipt = {
    request_id: "r-3",
    status: "error",
    message: "Script failed.",
    issues: [{ code: "NAVIGATION_TIMEOUT", severity: "error", recoverable: true, timestamp: "2026-12-21T19:43:36.478Z" }],
  };
  const service = new CliService({
    userData,
    browserPid: process.pid,
    delegate: {
      async handle(command) {
        if (command.command === "nodejs" || command.command === "receipt") {
          if (command.requestId === "r-2") return warningReceipt;
          if (command.requestId === "r-3") return errorStatusReceipt;
          return errorReceipt;
        }
        return { echo: command.command };
      },
    },
  });
  await service.start();
  t.after(() => {
    service.stop();
    rmSync(userData, { recursive: true, force: true });
  });
  const run = async (args) => {
    const stdout = new Writable({ write(chunk, _enc, cb) { this.chunks ??= []; this.chunks.push(String(chunk)); cb(); } });
    const stderr = new Writable({ write(chunk, _enc, cb) { this.chunks ??= []; this.chunks.push(String(chunk)); cb(); } });
    const code = await cliMain(args, { userData, stdin: Readable.from([Buffer.from("return {ok:false};")]), stdout, stderr });
    return { code, stdout: stdout.chunks?.join("") ?? "", stderr: stderr.chunks?.join("") ?? "" };
  };

  const failed = await run(["nodejs", "--task", "Research", "--effect", "read", "--request-id", "r-1"]);
  assert.equal(failed.code, 0);
  assert.equal(failed.stderr, "");
  const failedOut = JSON.parse(failed.stdout);
  assert.equal(failedOut.status, "ok");
  assert.equal(failedOut.attention, "error");
  assert.equal(failedOut.value.ok, false);
  assert.equal(failedOut.issues[0].code, "NAVIGATION_TIMEOUT");

  const polled = await run(["receipt", "--task", "Research", "--request-id", "r-1"]);
  assert.equal(polled.code, 0);
  assert.equal(JSON.parse(polled.stdout).attention, "error");

  const warned = await run(["nodejs", "--task", "Research", "--effect", "read", "--request-id", "r-2"]);
  assert.equal(warned.code, 0);
  assert.equal("attention" in JSON.parse(warned.stdout), false, "warning-only issues do not set attention");

  const polledWarning = await run(["receipt", "--task", "Research", "--request-id", "r-2"]);
  assert.equal(polledWarning.code, 0);
  assert.equal("attention" in JSON.parse(polledWarning.stdout), false, "warning-only receipts stay unmarked");

  const errorStatus = await run(["nodejs", "--task", "Research", "--effect", "read", "--request-id", "r-3"]);
  assert.equal(errorStatus.code, 0);
  const errorStatusOut = JSON.parse(errorStatus.stdout);
  assert.equal(errorStatusOut.status, "error");
  assert.equal("attention" in errorStatusOut, false, "non-ok receipts already carry their own status");
});

test("an explicit --effect reaches the control plane and a declared mutation without an id is refused", async (t) => {
  const userData = mkdtempSync(join(tmpdir(), "pib-cli-effect-"));
  const seen = [];
  const service = new CliService({
    userData,
    browserPid: process.pid,
    delegate: {
      async handle(command) {
        if (command.command === "nodejs") {
          seen.push(command.effect ?? null);
          return { status: "ok", value: "ran" };
        }
        return { echo: command.command };
      },
    },
  });
  await service.start();
  t.after(() => {
    service.stop();
    rmSync(userData, { recursive: true, force: true });
  });
  const run = async (args) => {
    const stdout = new Writable({ write(chunk, _enc, cb) { this.chunks ??= []; this.chunks.push(String(chunk)); cb(); } });
    const stderr = new Writable({ write(chunk, _enc, cb) { this.chunks ??= []; this.chunks.push(String(chunk)); cb(); } });
    const code = await cliMain(args, { userData, stdin: Readable.from([Buffer.from("return 1;")]), stdout, stderr });
    return { code, stdout: stdout.chunks?.join("") ?? "", stderr: stderr.chunks?.join("") ?? "" };
  };
  assert.equal((await run(["nodejs", "--task", "t", "--effect", "read"])).code, 0);
  assert.equal((await run(["nodejs", "--task", "t", "--effect", "mutate", "--request-id", "buy-1"])).code, 0);
  const undeclared = await run(["nodejs", "--task", "t"]);
  assert.equal(undeclared.code, 1);
  assert.match(undeclared.stderr, /requires --effect/);
  assert.deepEqual(seen, ["read", "mutate"], "only runs with a declared effect reach the control plane");
  const refused = await run(["nodejs", "--task", "t", "--effect", "mutate"]);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /explicit request id/);
  assert.equal(seen.length, 2, "a refused command never reaches the control plane");
});

test("a wrong token yields CLI_UNAUTHORIZED and exit 2", async (t) => {
  const userData = await withService(t);
  const s = streams();
  // Corrupt the token by overriding it through the options seam.
  const code = await cliMain(["diagnose"], { userData, ...s, token: "wrong" });
  assert.equal(code, 2);
  assert.match(s.stderr.chunks.join(""), /CLI_UNAUTHORIZED/);
});

function fakeSocketPath(dir, label) {
  if (process.platform === "win32") return `\\\\.\\pipe\\pibrowser-test-${label}-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return join(dir, "runtime.sock");
}

function silentServer(t) {
  const fakeDir = mkdtempSync(join(tmpdir(), "pib-cli-silent-"));
  const fakePath = fakeSocketPath(fakeDir, "silent");
  const sockets = [];
  const server = createServer((client) => {
    sockets.push(client);
    client.on("data", (chunk) => {
      const first = chunk.toString().split("\n")[0];
      if (first.includes('"hello"')) client.write(JSON.stringify({ type: "hello.result", ok: true }) + "\n");
    });
  });
  return new Promise((resolve) => {
    server.listen(fakePath, () => {
      t.after(() => {
        for (const socket of sockets) socket.destroy();
        server.close();
        rmSync(fakeDir, { recursive: true, force: true });
      });
      resolve(fakePath);
    });
  });
}

test("an unanswered command exits 2 with a timeout message instead of hanging", async (t) => {
  const fakePath = await silentServer(t);
  const s = streams();
  const code = await cliMain(["diagnose"], { userData: "/tmp/unused", ...s, address: fakePath, token: "whatever", responseTimeoutMs: 80 });
  assert.equal(code, 2);
  const error = JSON.parse(s.stderr.chunks.join(""));
  assert.equal(error.error, "CLI_TRANSPORT_ERROR");
  assert.match(error.message, /did not answer within/);
  assert.match(error.message, /pibrowser-cli diagnose/);
});

test("a timed-out nodejs command names the receipt command for the same request id", async (t) => {
  const fakePath = await silentServer(t);
  const stdin = Readable.from([Buffer.from("return 1;")]);
  const stdout = new Writable({ write(chunk, _enc, cb) { this.chunks ??= []; this.chunks.push(String(chunk)); cb(); } });
  const stderr = new Writable({ write(chunk, _enc, cb) { this.chunks ??= []; this.chunks.push(String(chunk)); cb(); } });
  const code = await cliMain(["nodejs", "--task", "Research", "--effect", "mutate", "--request-id", "r-9"], { userData: "/tmp/unused", stdin, stdout, stderr, address: fakePath, token: "whatever", responseTimeoutMs: 80 });
  assert.equal(code, 2);
  const error = JSON.parse(stderr.chunks.join(""));
  assert.equal(error.error, "CLI_TRANSPORT_ERROR");
  assert.match(error.message, /pibrowser-cli receipt --task Research --request-id r-9/);
  assert.match(error.message, /script may still be running/);
});

test("the MCP hint style names MCP tools instead of pibrowser-cli commands", async (t) => {
  const fakePath = await silentServer(t);
  const s = streams();
  const code = await cliMain(["nodejs", "--task", "Research", "--effect", "mutate", "--request-id", "r-9"], { ...s, stdin: Readable.from([Buffer.from("return 1;")]), userData: "/tmp/unused", address: fakePath, token: "whatever", responseTimeoutMs: 80, hints: "mcp" });
  assert.equal(code, 2);
  const error = JSON.parse(s.stderr.chunks.join(""));
  assert.equal(error.error, "CLI_TRANSPORT_ERROR");
  assert.match(error.message, /call browser_receipt with task "Research" and requestId "r-9"/);
  assert.doesNotMatch(error.message, /pibrowser-cli/);
});

test("the MCP hint style asks the user to start the browser instead of naming pibrowser-cli", () => {
  assert.throws(
    () => loadEndpoint(join(tmpdir(), "pib-endpoint-missing-mcp"), { hints: "mcp" }),
    (error) => error.code === "CLI_ENDPOINT_MISSING" && /Ask the user to start it/.test(error.message) && !/pibrowser-cli/.test(error.message),
  );
});

test("the MCP hint style asks the user for control-plane and endpoint recovery steps", (t) => {
  const userData = mkdtempSync(join(tmpdir(), "pib-endpoint-hints-mcp-"));
  mkdirSync(join(userData, "LocalAgent"), { recursive: true });
  t.after(() => rmSync(userData, { recursive: true, force: true }));
  writeFileSync(join(userData, "LocalAgent", "control-plane.json"), JSON.stringify({ enabled: false, browserPid: process.pid }) + "\n");
  assert.throws(
    () => loadEndpoint(userData, { hints: "mcp" }),
    (error) => error.code === "CLI_CONTROL_PLANE_OFF" && /Ask the user to turn it on/.test(error.message),
  );
  writeFileSync(join(userData, "LocalAgent", "endpoint.json"), "not json\n");
  assert.throws(
    () => loadEndpoint(userData, { hints: "mcp" }),
    (error) => error.code === "CLI_ENDPOINT_STALE" && /Ask the user to restart/.test(error.message),
  );
});

test("an aborted signal stops waiting for the browser and reports an unknown outcome", async (t) => {
  const fakePath = await silentServer(t);
  const s = streams();
  const controller = new AbortController();
  const pending = cliMain(["diagnose"], { userData: "/tmp/unused", ...s, address: fakePath, token: "whatever", responseTimeoutMs: 30_000, signal: controller.signal, hints: "mcp" });
  setTimeout(() => controller.abort(), 30);
  assert.equal(await pending, 2);
  const error = JSON.parse(s.stderr.chunks.join(""));
  assert.equal(error.error, "CLI_TRANSPORT_ERROR");
  assert.match(error.message, /MCP client cancelled the call/);
  assert.match(error.message, /browser_receipt/);
  const already = new AbortController();
  already.abort();
  const s2 = streams();
  assert.equal(await cliMain(["diagnose"], { userData: "/tmp/unused", ...s2, address: fakePath, token: "whatever", responseTimeoutMs: 30_000, signal: already.signal }), 2);
  assert.match(JSON.parse(s2.stderr.chunks.join("")).message, /cancelled before PI 浏览器 answered/);
});

test("a clean close before the response fails as CLI_TRANSPORT_ERROR, never a quiet exit 0", async (t) => {
  // A fake control plane: authenticates, then closes the connection on the request frame.
  const fakeDir = mkdtempSync(join(tmpdir(), "pib-cli-close-"));
  const fakePath = fakeSocketPath(fakeDir, "close");
  const proxy = createServer((client) => {
    client.on("data", (chunk) => {
      const first = chunk.toString().split("\n")[0];
      if (first.includes('"hello"')) client.write(JSON.stringify({ type: "hello.result", ok: true }) + "\n");
      else client.destroy(); // the request frame gets the connection closed with no response
    });
  });
  await new Promise((resolve) => proxy.listen(fakePath, resolve));
  t.after(() => {
    proxy.close();
    rmSync(fakeDir, { recursive: true, force: true });
  });
  const s = streams();
  const code = await cliMain(["diagnose"], { userData: "/tmp/unused", ...s, address: fakePath, token: "whatever" });
  assert.equal(code, 2, "a dropped connection is a transport failure");
  assert.match(s.stderr.chunks.join(""), /CLI_TRANSPORT_ERROR/);
  assert.match(s.stderr.chunks.join(""), /closed the connection/);
});
