// Control-plane tests for the external Agent CLI socket (ADR 0028): token gating, frame
// validation and delegate routing, over a real unix socket in a temp directory.
// Run: pnpm test

import assert from "node:assert/strict";
import { connect } from "node:net";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);

const { CliService } = await import("../apps/desktop/src/main/cli-service.ts");
const { readEndpoint } = await import("../packages/agent-core/src/cli-protocol.ts");

const WINDOWS = process.platform === "win32";
const TRANSPORT = WINDOWS ? "named_pipe" : "unix_socket";

function tempUserData() {
  return mkdtempSync(join(tmpdir(), "pib-cli-test-"));
}

/** One framed client: sends lines, collects parsed frames in order. */
function client(address) {
  const frames = [];
  const pending = [];
  const socket = connect(address);
  const connection = new Promise((resolve, reject) => {
    socket.on("connect", () => resolve());
    socket.on("error", reject);
  });
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      const frame = JSON.parse(line);
      frames.push(frame);
      const waiter = pending.shift();
      if (waiter) waiter(frame);
    }
  });
  return {
    socket,
    connected: connection,
    frames,
    send(frame) {
      socket.write(JSON.stringify(frame) + "\n");
    },
    /** Resolves on the next frame (skipping nothing; callers send one request at a time). */
    next() {
      return new Promise((resolve) => pending.push(resolve));
    },
    end() {
      socket.destroy();
    },
  };
}

async function startedService(t) {
  const userData = tempUserData();
  const handled = [];
  const service = new CliService({
    userData,
    browserPid: process.pid,
    delegate: {
      async handle(command) {
        handled.push(command);
        if (command.command === "nodejs" && command.code === "boom") throw new Error("script refused by policy");
        return { echo: command.command, id: command.id };
      },
    },
  });
  await service.start();
  t.after(() => {
    service.stop();
    rmSync(userData, { recursive: true, force: true });
  });
  return { service, handled, userData };
}

test("start writes endpoint.json (0600) with the socket address and a token", async (t) => {
  const { service, userData } = await startedService(t);
  const endpoint = readEndpoint(userData);
  assert.equal(endpoint.transport, TRANSPORT);
  if (WINDOWS) assert.match(endpoint.address, /^\\\\\.\\pipe\\pibrowser-[0-9a-f]{32}$/, "named pipe address");
  else assert.ok(endpoint.address.startsWith("/"), "unix socket path");
  assert.equal(endpoint.browserPid, process.pid);
  assert.ok(endpoint.token.length > 20, "random token");
  if (!WINDOWS) assert.equal(statSync(service.endpointFile).mode & 0o777, 0o600, "endpoint file is owner-only");
});

test("requests before hello are refused, a wrong token is refused, the right token passes", async (t) => {
  const { service } = await startedService(t);
  const { address, token } = JSON.parse(readFileSync(service.endpointFile, "utf8"));
  const c = client(address);
  await c.connected;
  c.send({ type: "request", command: "diagnose", id: 1 });
  assert.equal((await c.next()).error, "CLI_UNAUTHORIZED", "unauthenticated request refused");
  c.send({ type: "hello", token: "wrong" });
  assert.equal((await c.next()).ok, false, "wrong token refused");
  c.send({ type: "hello", token });
  assert.equal((await c.next()).ok, true, "right token accepted");
  c.end();
});

test("an authenticated diagnose reaches the delegate and returns its result", async (t) => {
  const { service, handled } = await startedService(t);
  const { address, token } = JSON.parse(readFileSync(service.endpointFile, "utf8"));
  const c = client(address);
  await c.connected;
  c.send({ type: "hello", token });
  await c.next();
  c.send({ type: "request", command: "diagnose", id: 7 });
  const response = await c.next();
  assert.equal(response.id, 7);
  assert.equal(response.ok, true);
  assert.deepEqual(response.result, { echo: "diagnose", id: 7 });
  assert.equal(handled.length, 1);
  assert.equal(handled[0].command, "diagnose");
  c.end();
});

test("invalid task names and claims are refused before the delegate", async (t) => {
  const { service, handled } = await startedService(t);
  const { address, token } = JSON.parse(readFileSync(service.endpointFile, "utf8"));
  const c = client(address);
  await c.connected;
  c.send({ type: "hello", token });
  await c.next();
  c.send({ type: "request", command: "resume", id: 1, task: "" });
  assert.equal((await c.next()).error, "CLI_INVALID_ARGUMENT");
  c.send({ type: "request", command: "claim", id: 2, task: "ok", claims: ["window:3"] });
  assert.equal((await c.next()).error, "CLI_INVALID_ARGUMENT");
  c.send({ type: "request", command: "nodejs", id: 3, task: "ok", code: "" });
  assert.equal((await c.next()).error, "CLI_INVALID_ARGUMENT");
  assert.equal(handled.length, 0, "nothing reached the delegate");
  c.end();
});

test("a declared mutating run must carry a request id; an undeclared effect is refused", async (t) => {
  const { service, handled } = await startedService(t);
  const { address, token } = JSON.parse(readFileSync(service.endpointFile, "utf8"));
  const c = client(address);
  await c.connected;
  c.send({ type: "hello", token });
  await c.next();
  c.send({ type: "request", command: "nodejs", id: 1, task: "ok", code: "return 1;", effect: "mutate" });
  const missingId = await c.next();
  assert.equal(missingId.error, "CLI_INVALID_ARGUMENT");
  assert.match(missingId.message, /explicit request id/);
  c.send({ type: "request", command: "nodejs", id: 2, task: "ok", code: "return 1;", effect: "write" });
  assert.equal((await c.next()).error, "CLI_INVALID_ARGUMENT");
  c.send({ type: "request", command: "nodejs", id: 4, task: "ok", code: "return 1;" });
  const undeclared = await c.next();
  assert.equal(undeclared.error, "CLI_INVALID_ARGUMENT");
  assert.match(undeclared.message, /Declare effect as read or mutate/);
  assert.equal(handled.length, 0, "refused frames never reach the delegate");
  c.send({ type: "request", command: "nodejs", id: 3, task: "ok", code: "return 1;", effect: "mutate", requestId: "buy-1" });
  assert.equal((await c.next()).ok, true);
  assert.deepEqual(handled.map((frame) => frame.effect), ["mutate"]);
  c.end();
});

test("the bridge forwards the declared effect to the task runtime", async () => {
  const { CliBridge } = await import("../apps/desktop/src/main/cli-bridge.ts");
  const runs = [];
  const bridge = new CliBridge({
    shells: () => [{ agent: { cliTaskNames: () => ["t1"], runCliTask: async (task, input) => (runs.push({ task, ...input }), { status: "ok" }) } }],
  });
  await bridge.handle({ type: "request", command: "nodejs", id: 3, task: "t1", code: "return 1;", effect: "read", requestId: "r-2" });
  await bridge.handle({ type: "request", command: "nodejs", id: 4, task: "t1", code: "click();", effect: "mutate", requestId: "r-3" });
  assert.deepEqual(runs.map((input) => input.effect), ["read", "mutate"]);
});

test("the bridge extends the execution deadline only for a receipt wait beyond the default", async () => {
  const { CliBridge } = await import("../apps/desktop/src/main/cli-bridge.ts");
  const runs = [];
  const bridge = new CliBridge({
    shells: () => [{ agent: { cliTaskNames: () => ["t1"], runCliTask: async (task, input) => (runs.push({ task, ...input }), { status: "ok" }) } }],
  });
  await bridge.handle({ type: "request", command: "nodejs", id: 1, task: "t1", code: "return 1;", effect: "read", requestId: "r-1", timeoutMs: 200_000 });
  await bridge.handle({ type: "request", command: "nodejs", id: 2, task: "t1", code: "return 2;", effect: "read", requestId: "r-2", timeoutMs: 30_000 });
  await bridge.handle({ type: "request", command: "nodejs", id: 3, task: "t1", code: "return 3;", effect: "read", requestId: "r-3" });
  assert.deepEqual(runs.map((input) => input.waitMs), [200_000, 30_000, undefined]);
  assert.deepEqual(runs.map((input) => input.deadlineMs), [200_000, undefined, undefined]);
});

test("delegate errors surface as CLI_INVALID_ARGUMENT with the message", async (t) => {
  const { service } = await startedService(t);
  const { address, token } = JSON.parse(readFileSync(service.endpointFile, "utf8"));
  const c = client(address);
  await c.connected;
  c.send({ type: "hello", token });
  await c.next();
  c.send({ type: "request", command: "nodejs", id: 9, task: "work", effect: "read", code: "boom" });
  const response = await c.next();
  assert.equal(response.ok, false);
  assert.equal(response.error, "CLI_INVALID_ARGUMENT");
  assert.match(response.message, /script refused by policy/);
  c.end();
});

test("a frame over the size limit is refused and the connection closed", async (t) => {
  const { service, handled } = await startedService(t);
  const { address, token } = JSON.parse(readFileSync(service.endpointFile, "utf8"));
  const c = client(address);
  await c.connected;
  c.send({ type: "hello", token });
  await c.next();
  c.socket.write("x".repeat(1024 * 1024 + 16));
  assert.equal((await c.next()).error, "CLI_INVALID_ARGUMENT");
  await new Promise((resolve) => c.socket.once("close", resolve));
  assert.equal(handled.length, 0, "an oversized frame never reaches the delegate");
});

test("a wrong token of a different length is refused like any other", async (t) => {
  const { service } = await startedService(t);
  const { address, token } = JSON.parse(readFileSync(service.endpointFile, "utf8"));
  const c = client(address);
  await c.connected;
  c.send({ type: "hello", token: `${token}x` });
  assert.equal((await c.next()).ok, false);
  c.end();
});

test("a client that disconnects mid-request does not block later connections", async (t) => {
  const userData = tempUserData();
  let release;
  let requested;
  const requestedPromise = new Promise((resolve) => { requested = resolve; });
  const service = new CliService({
    userData,
    browserPid: process.pid,
    delegate: {
      handle(command) {
        if (command.command === "nodejs") {
          requested();
          return new Promise((resolve) => { release = resolve; });
        }
        return Promise.resolve({ echo: command.command, id: command.id });
      },
    },
  });
  await service.start();
  t.after(() => {
    service.stop();
    rmSync(userData, { recursive: true, force: true });
  });
  const { address, token } = JSON.parse(readFileSync(service.endpointFile, "utf8"));
  const first = client(address);
  await first.connected;
  first.send({ type: "hello", token });
  await first.next();
  first.send({ type: "request", command: "nodejs", id: 1, task: "work", effect: "read", code: "return 1;" });
  await requestedPromise;
  first.end();
  await new Promise((resolve) => setTimeout(resolve, 20));

  const second = client(address);
  await second.connected;
  second.send({ type: "hello", token });
  await second.next();
  second.send({ type: "request", command: "diagnose", id: 2 });
  assert.deepEqual(await second.next(), { type: "response", id: 2, ok: true, result: { echo: "diagnose", id: 2 } });
  // The abandoned request settling late must not disturb the working connection.
  release({ status: "ok", value: "late" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  second.send({ type: "request", command: "diagnose", id: 3 });
  assert.deepEqual(await second.next(), { type: "response", id: 3, ok: true, result: { echo: "diagnose", id: 3 } });
  second.end();
});

test("malformed JSON frames are answered without killing the connection", async (t) => {
  const { service } = await startedService(t);
  const { address, token } = JSON.parse(readFileSync(service.endpointFile, "utf8"));
  const c = client(address);
  await c.connected;
  c.socket.write("not json\n");
  assert.equal((await c.next()).error, "CLI_INVALID_ARGUMENT");
  // A JSON value that is not an object is not a frame either: it must not throw out of the
  // socket handler.
  for (const line of ["null", "42", "\"hello\"", "[]"]) {
    c.socket.write(line + "\n");
    const response = await c.next();
    assert.equal(response.error, "CLI_INVALID_ARGUMENT", `frame ${line}`);
    assert.equal(response.message, "Malformed JSON frame.");
  }
  // The connection survives: a valid handshake still works afterwards.
  c.send({ type: "hello", token });
  assert.equal((await c.next()).ok, true);
  c.end();
});

test("stop closes the socket and removes the endpoint and runtime directory", async () => {
  const userData = tempUserData();
  const service = new CliService({ userData, browserPid: process.pid, delegate: { handle: async () => ({}) } });
  await service.start();
  const { address } = JSON.parse(readFileSync(service.endpointFile, "utf8"));
  const c = client(address);
  await c.connected;
  service.stop();
  await new Promise((resolve) => c.socket.once("close", resolve));
  // stop() destroys the socket first, so "close" is immediate; a short wait keeps ordering honest
  // even if destroy resolves asynchronously.
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(existsSync(service.endpointFile), false, "endpoint removed");
  if (!WINDOWS) assert.equal(existsSync(address), false, "runtime dir removed");
  rmSync(userData, { recursive: true, force: true });
});

test("finish without flags finishes the task; the discard flag no longer exists", async () => {
  const { CliBridge } = await import("../apps/desktop/src/main/cli-bridge.ts");
  const finished = [];
  const bridge = new CliBridge({
    shells: () => [{ agent: { finishCliTask: async (task) => (finished.push(task), { status: "ok" }) } }],
  });
  await bridge.handle({ type: "request", command: "finish", id: 1, task: "t1" });
  await bridge.handle({ type: "request", command: "finish", id: 2, task: "t1" });
  assert.deepEqual(finished, ["t1", "t1"], "a plain finish goes through");
});

test("a task-naming command without a task is refused before the delegate", async (t) => {
  const { service, handled } = await startedService(t);
  const { address, token } = JSON.parse(readFileSync(service.endpointFile, "utf8"));
  const c = client(address);
  await c.connected;
  c.send({ type: "hello", token });
  await c.next();
  c.send({ type: "request", command: "nodejs", id: 1, code: "return 1;", effect: "read" });
  const response = await c.next();
  assert.equal(response.error, "CLI_INVALID_ARGUMENT");
  assert.match(response.message, /task name/);
  assert.equal(handled.length, 0, "nothing reached the delegate");
  c.end();
});

test("a start that fails leaves nothing half-started, so a retry can succeed", async (t) => {
  const userData = tempUserData();
  const blocker = join(userData, "LocalAgent");
  writeFileSync(blocker, "not a directory");
  const service = new CliService({ userData, browserPid: process.pid, delegate: { handle: async () => ({}) } });
  t.after(() => {
    service.stop();
    rmSync(userData, { recursive: true, force: true });
  });
  await assert.rejects(() => service.start());
  rmSync(blocker, { force: true });
  await service.start();
  assert.equal(readEndpoint(userData).transport, TRANSPORT);
});

test("stopping during start leaves the restarted service's endpoint intact", async (t) => {
  const userData = tempUserData();
  const service = new CliService({ userData, browserPid: process.pid, delegate: { handle: async () => ({}) } });
  t.after(() => {
    service.stop();
    rmSync(userData, { recursive: true, force: true });
  });
  const firstStart = service.start();
  assert.equal(service.start(), firstStart, "concurrent starts await the same listening attempt");
  const stopped = assert.rejects(firstStart, /stopped/);
  service.stop();
  await service.start();
  await stopped;
  const { address, token } = readEndpoint(userData);
  const c = client(address);
  t.after(() => c.end());
  await c.connected;
  c.send({ type: "hello", token });
  assert.deepEqual(await c.next(), { type: "hello.result", ok: true });
});

test("Windows refuses to publish a CLI endpoint without the local-only helper", { skip: !WINDOWS }, async (t) => {
  const userData = tempUserData();
  const service = new CliService({ userData, browserPid: process.pid, cliDir: userData, delegate: { handle: async () => ({}) } });
  t.after(() => {
    service.stop();
    rmSync(userData, { recursive: true, force: true });
  });
  await assert.rejects(service.start(), { code: "ENOENT" });
  assert.equal(existsSync(service.endpointFile), false);
});

test("Windows withdraws the endpoint after helper exit and can restart", { skip: !WINDOWS, timeout: 10000 }, async (t) => {
  const userData = tempUserData();
  const { promise: failed, resolve: onFailure } = Promise.withResolvers();
  const service = new CliService({ userData, browserPid: process.pid, onFailure, delegate: { handle: async () => ({}) } });
  t.after(() => {
    service.stop();
    rmSync(userData, { recursive: true, force: true });
  });
  await service.start();
  const first = readEndpoint(userData);
  // EOF simulates losing the parent stream without stopping the service itself.
  service.server.child.stdin.end();
  assert.match((await failed).message, /helper exited/);
  assert.equal(existsSync(service.endpointFile), false);
  await service.start();
  const next = readEndpoint(userData);
  assert.notEqual(next.address, first.address);
  assert.notEqual(next.token, first.token);
  const c = client(next.address);
  await c.connected;
  c.send({ type: "hello", token: next.token });
  assert.equal((await c.next()).ok, true);
  c.end();
});

test("concurrent clients keep separate authentication and multi-chunk responses", { timeout: 10000 }, async (t) => {
  const userData = tempUserData();
  const text = "文".repeat(80000);
  const service = new CliService({ userData, browserPid: process.pid, delegate: { handle: async () => text } });
  t.after(() => {
    service.stop();
    rmSync(userData, { recursive: true, force: true });
  });
  await service.start();
  const { address, token } = readEndpoint(userData);
  const a = client(address);
  const b = client(address);
  await Promise.all([a.connected, b.connected]);
  a.send({ type: "hello", token });
  assert.equal((await a.next()).ok, true);
  a.send({ type: "request", command: "diagnose", id: 1 });
  b.send({ type: "request", command: "diagnose", id: 2 });
  const [allowed, denied] = await Promise.all([a.next(), b.next()]);
  assert.equal(denied.error, "CLI_UNAUTHORIZED");
  assert.equal(allowed.result, text);
  a.end();
  b.end();
});

test("the bridge claims the requested tabs before it opens a task", async () => {
  const { CliBridge } = await import("../apps/desktop/src/main/cli-bridge.ts");
  const calls = [];
  const claimedTab = (claim) => ({ claim, tabId: claim.replace(":", "-"), url: `https://example.com/${claim}` });
  const bridge = new CliBridge({
    shells: () => [{
      agent: {
        cliTaskNames: () => [],
        openCliTask: async (task, claims) => (calls.push(["open", task, claims]), { claimed: claims.map(claimedTab), refused: [] }),
        claimCliTask: async (task, claims) => (calls.push(["claim", task, claims]), { claimed: claims.map(claimedTab), refused: [] }),
        runCliTask: async () => ({ status: "ok", value: 1 }),
      },
    }],
  });
  await bridge.handle({ type: "request", command: "nodejs", id: 1, task: "t1", effect: "read", claims: ["tab:17"], code: "return 1;" });
  assert.deepEqual(calls, [["open", "t1", ["tab:17"]]], "a new task is opened with its claims, before any script runs");
  const claim = await bridge.handle({ type: "request", command: "claim", id: 2, task: "t2", claims: ["tab:18"] });
  assert.deepEqual(calls.at(-1), ["open", "t2", ["tab:18"]]);
  assert.deepEqual(claim.claimed, [{ tabId: "tab-18", url: "https://example.com/tab:18" }]);
  // A task without claims opens exactly as before: no claim call reaches the agent.
  await bridge.handle({ type: "request", command: "nodejs", id: 3, task: "t3", effect: "read", code: "return 1;" });
  assert.deepEqual(calls.at(-1), ["open", "t3", []]);
});

test("an open task takes a later --claim, and a refused claim fails the command", async () => {
  const { CliBridge } = await import("../apps/desktop/src/main/cli-bridge.ts");
  const calls = [];
  const bridge = new CliBridge({
    shells: () => [{
      agent: {
        cliTaskNames: () => ["t1"],
        openCliTask: async () => { throw new Error("the task is already open"); },
        claimCliTask: async (task, claims) => {
          calls.push([task, claims]);
          if (claims.includes("tab:9")) throw new Error("--claim refused: tab:9 (Only regular web pages can be claimed)");
          return { claimed: claims.map((claim) => ({ claim, tabId: claim.replace(":", "-"), url: "https://example.com/" })), refused: [] };
        },
        runCliTask: async () => ({ status: "ok", value: 1 }),
      },
    }],
  });
  await bridge.handle({ type: "request", command: "nodejs", id: 1, task: "t1", effect: "read", claims: ["tab:17"], code: "return 1;" });
  assert.deepEqual(calls, [["t1", ["tab:17"]]], "the claims of a later call are taken instead of ignored");
  await assert.rejects(
    () => bridge.handle({ type: "request", command: "nodejs", id: 2, task: "t1", effect: "read", claims: ["tab:9"], code: "return 1;" }),
    /--claim refused: tab:9/,
    "a tab the task may not take refuses the command instead of running the script on a blank page",
  );
});
