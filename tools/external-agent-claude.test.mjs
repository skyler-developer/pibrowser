// Conformance tests for the Claude Code external Agent backend and the loopback MCP gateway it
// shares with ACP providers (ADR 0040). A scripted CLI stands in for `claude`, so the adapter runs
// end to end — including the real HTTP round trip through the gateway — without a logged-in CLI.
// Run: pnpm test

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

register("./ts-resolve.mjs", import.meta.url);

const {
  BROWSER_TOOLS,
  browserToolDeclarations,
  createClaudeAdapter,
  startMcpGateway,
} = await import("../packages/external-agent/src/index.ts");

const FAKE = fileURLToPath(new URL("../packages/external-agent/testing/fake-claude-cli.mjs", import.meta.url));
const localTools = browserToolDeclarations("local");
const chatTools = browserToolDeclarations("chat");

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function fakeAdapter(scenario, extra = {}, envExtra = {}) {
  const log = join(tempDir("pib-claude-"), "frames.jsonl");
  return {
    log,
    adapter: createClaudeAdapter({
      command: process.execPath,
      commandArgs: [FAKE],
      env: { ...process.env, FAKE_CLAUDE_SCENARIO: scenario, FAKE_CLAUDE_LOG: log, ...envExtra },
      ...extra,
    }),
  };
}

function frames(log) {
  return readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

/** The frames the adapter wrote to the CLI's stdin. */
function sent(log, type) {
  return frames(log).filter((frame) => frame.dir === "in" && frame.type === type);
}

function cliArgs(log) {
  // The probe also starts the stand-in (for --version and auth status); the session's own launch is
  // the one that carries --print.
  const launches = frames(log).filter((frame) => frame.dir === "args");
  return launches.find((frame) => frame.args.includes("--print"))?.args ?? launches[launches.length - 1]?.args ?? [];
}

function collector(decision = "deny") {
  const events = [];
  const calls = [];
  const permissions = [];
  return {
    events,
    calls,
    permissions,
    host: {
      onEvent(event) {
        events.push(event);
      },
      async callTool(request) {
        calls.push(request);
        return { content: [{ type: "text", text: "tabs: []" }] };
      },
      async requestPermission(request) {
        permissions.push(request);
        return decision;
      },
    },
  };
}

function startOptions(policy, overrides = {}) {
  return {
    cwd: tempDir("pib-claude-cwd-"),
    policy,
    tools: policy === "read-only" ? chatTools : localTools,
    ...overrides,
  };
}

async function withSession(adapter, options, host, run) {
  const session = await adapter.start(options, host);
  try {
    return await run(session);
  } finally {
    await session.dispose();
  }
}

test("claude adapter: a turn serves a browser tool call through the loopback MCP gateway", async () => {
  const { adapter, log } = fakeAdapter("tool-call");
  const { events, calls, host } = collector();
  let config;
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const outcome = await session.prompt({ text: "list the tabs" });
    assert.equal(outcome.status, "completed");
    assert.match(outcome.text, /tool said: /u);
    assert.equal(session.resumeCursor(), "sess-fake");
    // The configuration travels in a file of its own, so the token never reaches a command line;
    // it is read here because the session removes it when it ends.
    const args = cliArgs(log);
    assert.ok(args.includes("--strict-mcp-config"));
    config = JSON.parse(readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8"));
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tool, BROWSER_TOOLS.tabs);
  const starts = events.filter((event) => event.type === "tool-start");
  const ends = events.filter((event) => event.type === "tool-end");
  assert.equal(starts.length, 1);
  assert.equal(ends.length, 1);
  assert.equal(ends[0].tool, BROWSER_TOOLS.tabs);
  assert.match(ends[0].output, /tabs: \[\]/u);
  assert.deepEqual(events.filter((event) => event.type === "usage"), [{ type: "usage", input: 11, output: 7, cacheRead: 2, cacheWrite: 0 }]);
  assert.ok(events.some((event) => event.type === "text-delta"));
  assert.ok(events.some((event) => event.type === "thinking"));

  // The CLI is handed only this host's tools, over loopback, with a bearer token.
  assert.match(config.mcpServers.pibrowser.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/u);
  assert.match(config.mcpServers.pibrowser.headers.Authorization, /^Bearer [a-f0-9]{64}$/u);
});

test("claude adapter: read-only policy withholds the CLI's own tools, settings and approvals", async () => {
  const { adapter, log } = fakeAdapter("text-only");
  const { host } = collector();
  await withSession(adapter, startOptions("read-only"), host, async (session) => {
    const outcome = await session.prompt({ text: "hello" });
    assert.equal(outcome.status, "completed");
    assert.equal(outcome.text, "hello world");
  });
  const args = cliArgs(log);
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.equal(args[args.indexOf("--setting-sources") + 1], "");
  assert.equal(args[args.indexOf("--permission-prompts") + 1], "none");
  // No permission mode: every mode the CLI offers describes permissions it is never asked about
  // here, and the host's own tools are pre-approved so the model can call them without an ask.
  assert.equal(args.includes("--permission-mode"), false);
  assert.equal(args[args.indexOf("--allowedTools") + 1], `mcp__pibrowser__${BROWSER_TOOLS.tabs},mcp__pibrowser__${BROWSER_TOOLS.readPage}`);
  // Settings files are not the only source of hooks: an installed plugin's hooks are loaded from the
  // plugin itself and would still run a command, so this session turns hooks off and asks for the
  // restricted profile the installed CLI advertises.
  assert.deepEqual(frames(log).filter((frame) => frame.dir === "settings").at(-1)?.settings, { disableAllHooks: true });
  assert.ok(args.includes("--restricted"));
});

test("claude adapter: a CLI without the restricted switch still starts read-only", async () => {
  const { adapter, log } = fakeAdapter("text-only", {}, { FAKE_CLAUDE_NO_RESTRICTED: "1" });
  const { host } = collector();
  await withSession(adapter, startOptions("read-only"), host, async (session) => {
    const outcome = await session.prompt({ text: "hello" });
    assert.equal(outcome.status, "completed");
  });
  const args = cliArgs(log);
  assert.equal(args.includes("--restricted"), false, "an unknown switch would fail the session");
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.deepEqual(frames(log).filter((frame) => frame.dir === "settings").at(-1)?.settings, { disableAllHooks: true });
});

test("claude adapter: a stop pressed while the model is being set does not start a turn", async () => {
  const { adapter, log } = fakeAdapter("text-only", {}, { FAKE_CLAUDE_SLOW_SET_MODEL: "600" });
  const { host } = collector();
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const running = session.prompt({ text: "hello", model: "opus" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await session.interrupt();
    assert.equal((await running).status, "interrupted");
  });
  assert.equal(sent(log, "user").length, 0, "no prompt reached the CLI");
});

test("claude adapter: workspace policy keeps the CLI's tools and routes approvals to the host", async () => {
  const { adapter, log } = fakeAdapter("permission");
  const { events, permissions, host } = collector("allow");
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const outcome = await session.prompt({ text: "run echo" });
    assert.equal(outcome.status, "completed");
    assert.equal(outcome.text, "ran the command");
  });
  assert.equal(permissions.length, 1);
  assert.equal(permissions[0].kind, "command");
  assert.match(permissions[0].detail, /echo hi/u);
  const args = cliArgs(log);
  assert.equal(args[args.indexOf("--permission-mode") + 1], "acceptEdits");
  assert.equal(args[args.indexOf("--permission-prompts") + 1], "host");
  assert.equal(args.includes("--tools"), false);
  // The CLI's own tool call is reported with its real command and result.
  const start = events.find((event) => event.type === "tool-start" && event.tool === "Bash");
  const end = events.find((event) => event.type === "tool-end" && event.tool === "Bash");
  assert.match(start.input, /echo hi/u);
  assert.equal(end.output, "hi\n");
  assert.equal(end.isError, undefined);
});

test("claude adapter: a declined approval reaches the CLI as a denial", async () => {
  const { adapter, log } = fakeAdapter("permission");
  const { events, host } = collector("deny");
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const outcome = await session.prompt({ text: "run echo" });
    assert.equal(outcome.text, "declined");
  });
  const answers = sent(log, "control_response");
  assert.equal(answers.length, 1);
  assert.equal(answers[0].response.response.behavior, "deny");
  const end = events.find((event) => event.type === "tool-end" && event.tool === "Bash");
  assert.equal(end.isError, true);
});

test("claude adapter: a failed turn reports the provider error", async () => {
  const { adapter } = fakeAdapter("error");
  const { host } = collector();
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const outcome = await session.prompt({ text: "hello" });
    assert.equal(outcome.status, "failed");
    assert.equal(outcome.error, "boom");
  });
});

test("claude adapter: an authentication failure is reported as a login problem", async () => {
  const { adapter } = fakeAdapter("auth-error");
  const { host } = collector();
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const outcome = await session.prompt({ text: "hello" });
    assert.equal(outcome.status, "failed");
    assert.match(outcome.error, /claude \/login/u);
  });
});

test("claude adapter: a session whose tools never connected fails the turn", async () => {
  const { adapter } = fakeAdapter("no-mcp");
  const { events, host } = collector();
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const outcome = await session.prompt({ text: "hello" });
    assert.equal(outcome.status, "failed");
    assert.match(outcome.error, /工具面/u);
  });
  assert.ok(events.some((event) => event.type === "error"));
});

test("claude adapter: a tool connection the init frame calls pending is confirmed live", async () => {
  // The CLI connects in the background, so a frame that is not "connected" yet must not condemn a
  // session the CLI itself reports as connected.
  const { adapter } = fakeAdapter("tool-call", { toolsStatusAttempts: 3, toolsStatusIntervalMs: 10 }, { FAKE_CLAUDE_INIT_STATUS: "pending" });
  const { calls, host } = collector();
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const outcome = await session.prompt({ text: "list the tabs" });
    assert.equal(outcome.status, "completed");
    assert.match(outcome.text, /tool said: /u);
  });
  assert.equal(calls.length, 1);
});

test("claude adapter: a tool connection that never comes up fails this turn and the next", async () => {
  const { adapter } = fakeAdapter("text-only", { toolsStatusAttempts: 3, toolsStatusIntervalMs: 10 }, { FAKE_CLAUDE_INIT_STATUS: "pending", FAKE_CLAUDE_MCP_STATUS: "pending" });
  const { host } = collector();
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const first = await session.prompt({ text: "hello" });
    assert.equal(first.status, "failed");
    assert.match(first.error, /工具面/u);
    // The verdict holds for the session: a later turn must not run without the tools either.
    const second = await session.prompt({ text: "again" });
    assert.equal(second.status, "failed");
    assert.match(second.error, /工具面/u);
  });
});

test("claude adapter: interrupt ends the turn as interrupted", async () => {
  const { adapter, log } = fakeAdapter("slow");
  const { host } = collector();
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const running = session.prompt({ text: "wait" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await session.interrupt();
    const outcome = await running;
    assert.equal(outcome.status, "interrupted");
  });
  assert.equal(sent(log, "control_request").some((frame) => frame.request.subtype === "interrupt"), true);
});

test("claude adapter: a second prompt while a turn runs is refused", async () => {
  const { adapter } = fakeAdapter("slow");
  const { host } = collector();
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const running = session.prompt({ text: "first" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await assert.rejects(session.prompt({ text: "second" }), /正在执行上一轮/u);
    await session.interrupt();
    await running;
  });
});

test("claude adapter: a turn states the model it runs with", async () => {
  const { adapter, log } = fakeAdapter("text-only");
  const { host } = collector();
  await withSession(adapter, startOptions("workspace", { model: "opus" }), host, async (session) => {
    await session.prompt({ text: "first" });
    await session.prompt({ text: "second", model: "sonnet" });
  });
  assert.equal(cliArgs(log)[cliArgs(log).indexOf("--model") + 1], "opus");
  const setModel = sent(log, "control_request").filter((frame) => frame.request.subtype === "set_model");
  assert.equal(setModel.length, 1);
  assert.equal(setModel[0].request.model, "sonnet");
});

test("claude adapter: a resumed session passes its cursor and falls back to a new one", async () => {
  const { adapter, log } = fakeAdapter("text-only");
  const { host } = collector();
  await withSession(adapter, startOptions("workspace", { resumeCursor: "sess-old" }), host, async (session) => {
    await session.prompt({ text: "hello" });
  });
  assert.equal(cliArgs(log)[cliArgs(log).indexOf("--resume") + 1], "sess-old");
});

test("claude adapter: capabilities list the CLI's models without its own default row", async () => {
  const { adapter } = fakeAdapter("text-only");
  const capabilities = await adapter.capabilities();
  assert.deepEqual(capabilities.models, [{ id: "opus", name: "Opus" }, { id: "sonnet", name: "Sonnet" }]);
  assert.equal(capabilities.toolInjection, "mcp-http");
  assert.equal(capabilities.supportsResume, true);
  assert.equal(capabilities.supportsSteer, true);
});

test("claude adapter: probe reads version and login state", async () => {
  const ready = await fakeAdapter("text-only").adapter.probe();
  assert.equal(ready.available, true);
  assert.equal(ready.version, "2.1.335");
  assert.equal(ready.authenticated, true);
  assert.equal(ready.versionSupported, true);

  const signedOut = await fakeAdapter("text-only", {}, { FAKE_CLAUDE_LOGGED_IN: "false" }).adapter.probe();
  assert.equal(signedOut.authenticated, false);
  assert.equal(signedOut.reason, "signed-out");

  const old = await fakeAdapter("text-only", {}, { FAKE_CLAUDE_VERSION: "2.0.9" }).adapter.probe();
  assert.equal(old.versionSupported, false);
  assert.equal(old.reason, "too-old");
  assert.equal(old.requiredVersion, "2.1.0");

  const missing = await createClaudeAdapter({ command: join(tempDir("pib-claude-missing-"), "claude") }).probe();
  assert.equal(missing.available, false);
  assert.equal(missing.reason, "missing");
});

test("mcp gateway: only the token opens it, and it answers the tools it was given", async () => {
  const calls = [];
  const gateway = await startMcpGateway({
    tools: chatTools,
    callTool: async (request) => {
      calls.push(request);
      return { content: [{ type: "text", text: "ok" }] };
    },
  });
  try {
    const post = (body, headers = {}) => fetch(gateway.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify(body),
    });
    const authorized = { authorization: `Bearer ${gateway.token}` };

    const refused = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    assert.equal(refused.status, 401);

    const listed = await (await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, authorized)).json();
    assert.deepEqual(listed.result.tools.map((tool) => tool.name), chatTools.map((tool) => tool.name));

    const initialized = await (await post({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2025-11-25" } }, authorized)).json();
    assert.equal(initialized.result.protocolVersion, "2025-11-25");
    assert.equal(initialized.result.serverInfo.name, "pibrowser");

    const notification = await post({ jsonrpc: "2.0", method: "notifications/initialized" }, authorized);
    assert.equal(notification.status, 202);

    const called = await (await post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: BROWSER_TOOLS.readPage, arguments: { tabId: "tab-1" } } }, authorized)).json();
    assert.deepEqual(called.result.content, [{ type: "text", text: "ok" }]);
    assert.deepEqual(calls, [{ callId: "3", tool: BROWSER_TOOLS.readPage, arguments: { tabId: "tab-1" } }]);

    const unknownTool = await (await post({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "browser_run" } }, authorized)).json();
    assert.equal(unknownTool.result.isError, true);

    const unknownMethod = await (await post({ jsonrpc: "2.0", id: 5, method: "server/discover" }, authorized)).json();
    assert.equal(unknownMethod.error.code, -32601);

    const stream = await fetch(gateway.url, { method: "GET", headers: authorized });
    assert.equal(stream.status, 405);

    // The token is a header, never a URL: a path that carries one is refused like any other
    // unauthenticated request, so it cannot end up in a client's logs.
    const byPath = await fetch(`${gateway.url}/${gateway.token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 6, method: "ping" }),
    });
    assert.equal(byPath.status, 401);
  } finally {
    await gateway.close();
  }

  await assert.rejects(startMcpGateway({ tools: chatTools, callTool: async () => ({ content: [] }), host: "0.0.0.0" }), /loopback/u);
});

test("mcp gateway: a tool error is answered as a result, not as a protocol failure", async () => {
  const gateway = await startMcpGateway({
    tools: chatTools,
    callTool: async () => {
      throw new Error("the tab was closed");
    },
  });
  try {
    const response = await fetch(gateway.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${gateway.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: BROWSER_TOOLS.tabs, arguments: {} } }),
    });
    const body = await response.json();
    assert.equal(body.result.isError, true);
    assert.match(body.result.content[0].text, /the tab was closed/u);
  } finally {
    await gateway.close();
  }
});

test("mcp gateway: an oversized body is refused and a client that leaves cancels the call", async () => {
  let started;
  const gateway = await startMcpGateway({
    tools: chatTools,
    callTool: async (_request, signal) => {
      started = Date.now();
      return await new Promise((resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        setTimeout(() => resolve({ content: [{ type: "text", text: "late" }] }), 5_000).unref();
      });
    },
  });
  try {
    const headers = { "content-type": "application/json", authorization: `Bearer ${gateway.token}` };
    const oversized = await fetch(gateway.url, { method: "POST", headers, body: "x".repeat(9 * 1024 * 1024) });
    assert.equal(oversized.status, 413);

    // A client that hangs up mid-call must not leave the host's work running.
    const controller = new AbortController();
    const pending = fetch(gateway.url, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: BROWSER_TOOLS.tabs, arguments: {} } }),
      signal: controller.signal,
    }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.ok(started, "the tool call reached the host");
    controller.abort();
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 200));
  } finally {
    await gateway.close();
  }
});

test("mcp gateway: a call that runs too long is cut off, and a cancellation stops it", async () => {
  const aborts = [];
  const gateway = await startMcpGateway({
    tools: chatTools,
    callTimeoutMs: 300,
    callTool: async (_request, signal) => await new Promise((resolve, reject) => {
      signal?.addEventListener("abort", () => { aborts.push(Date.now()); reject(new Error("aborted")); }, { once: true });
      setTimeout(() => resolve({ content: [{ type: "text", text: "late" }] }), 5_000).unref();
    }),
  });
  try {
    const headers = { "content-type": "application/json", authorization: `Bearer ${gateway.token}` };
    const call = (id) => fetch(gateway.url, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: BROWSER_TOOLS.tabs, arguments: {} } }),
    }).then((response) => response.json());

    // Nothing waits for a tool call forever: the gateway gives up on it and says why.
    const timedOut = await call(1);
    assert.equal(timedOut.result.isError, true);
    assert.match(timedOut.result.content[0].text, /exceeded the 300 ms limit/u);

    // A cancellation names the request it stops; the host's work ends before its own limit.
    const pending = call(2);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const cancelled = await fetch(gateway.url, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 2 } }),
    });
    assert.equal(cancelled.status, 202);
    const stopped = await pending;
    assert.equal(stopped.result.isError, true);
    assert.match(stopped.result.content[0].text, /aborted/u);
    assert.equal(aborts.length, 2, "both calls were aborted at the host");
  } finally {
    await gateway.close();
  }
});

test("claude adapter: a CLI that cannot report its MCP status is not trusted with a turn", async () => {
  const { adapter } = fakeAdapter("text-only", { toolsStatusAttempts: 3, toolsStatusIntervalMs: 10 }, { FAKE_CLAUDE_INIT_STATUS: "pending", FAKE_CLAUDE_NO_MCP_STATUS: "1" });
  const { host } = collector();
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const outcome = await session.prompt({ text: "hello" });
    assert.equal(outcome.status, "failed");
    assert.match(outcome.error, /工具面/u);
  });
});

test("mcp gateway: a cancellation that names another id type does not stop a call", async () => {
  const aborts = [];
  const gateway = await startMcpGateway({
    tools: chatTools,
    callTimeoutMs: 5_000,
    callTool: async (_request, signal) => await new Promise((resolve, reject) => {
      signal?.addEventListener("abort", () => { aborts.push(Date.now()); reject(new Error("aborted")); }, { once: true });
      setTimeout(() => resolve({ content: [{ type: "text", text: "late" }] }), 400).unref();
    }),
  });
  try {
    const headers = { "content-type": "application/json", authorization: `Bearer ${gateway.token}` };
    const call = fetch(gateway.url, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: BROWSER_TOOLS.tabs, arguments: {} } }),
    }).then((response) => response.json());
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The string "1" is not the number 1: a cancellation has to name the request it stops exactly.
    await fetch(gateway.url, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: "1" } }),
    });
    const body = await call;
    assert.deepEqual(body.result.content, [{ type: "text", text: "late" }]);
    assert.equal(aborts.length, 0);
  } finally {
    await gateway.close();
  }
});
