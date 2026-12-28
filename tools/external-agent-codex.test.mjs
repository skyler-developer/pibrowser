// Conformance tests for the Codex external Agent backend (ADR 0040). A scripted app server stands in
// for `codex app-server`, so the adapter runs end to end without a logged-in CLI. Run: pnpm test

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

register("./ts-resolve.mjs", import.meta.url);

const {
  BROWSER_TOOLS,
  browserToolDeclarations,
  createCodexAdapter,
  createJsonRpcTransport,
  getProvider,
  listProviders,
  parseVersion,
  registerProvider,
  unregisterProvider,
  versionAtLeast,
} = await import("../packages/external-agent/src/index.ts");

const FAKE = fileURLToPath(new URL("../packages/external-agent/testing/fake-codex-app-server.mjs", import.meta.url));
const localTools = browserToolDeclarations("local");
const chatTools = browserToolDeclarations("chat");

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function fakeAdapter(scenario, extra = {}, envExtra = {}) {
  const log = join(tempDir("pib-codex-"), "frames.jsonl");
  return {
    log,
    adapter: createCodexAdapter({
      command: process.execPath,
      appServerArgs: [FAKE],
      env: { ...process.env, FAKE_CODEX_SCENARIO: scenario, FAKE_CODEX_LOG: log, ...envExtra },
      ...extra,
    }),
  };
}

function frames(log) {
  return readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

/** The frames the adapter sent to the app server. */
function sent(log, method) {
  return frames(log).filter((frame) => frame.dir === "in" && frame.method === method);
}

function collector(decision = "decline") {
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
    cwd: tempDir("pib-codex-cwd-"),
    policy,
    tools: policy === "read-only" ? chatTools : localTools,
    ...overrides,
  };
}

/** Runs one scenario and always disposes the session, so a failed assertion never leaks the child. */
async function withSession(adapter, options, host, run) {
  const session = await adapter.start(options, host);
  try {
    return await run(session);
  } finally {
    await session.dispose();
  }
}

async function waitFor(predicate, label, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("tool surface: chat is read-only, local adds the mutating tools", () => {
  assert.deepEqual(chatTools.map((tool) => tool.name), [BROWSER_TOOLS.tabs, BROWSER_TOOLS.readPage]);
  assert.ok(chatTools.every((tool) => tool.readOnly));
  assert.deepEqual(localTools.map((tool) => tool.name), [
    BROWSER_TOOLS.tabs,
    BROWSER_TOOLS.readPage,
    BROWSER_TOOLS.run,
    BROWSER_TOOLS.claim,
    BROWSER_TOOLS.receipt,
    BROWSER_TOOLS.finish,
  ]);
  const run = localTools.find((tool) => tool.name === BROWSER_TOOLS.run);
  assert.deepEqual(run.inputSchema.required, ["code", "effect"]);
  assert.equal(localTools.find((tool) => tool.name === BROWSER_TOOLS.claim).readOnly, false);
});

test("provider registry adds, finds and drops adapters", () => {
  const adapter = {
    id: "fake",
    displayName: "Fake",
    probe: async () => ({ available: false }),
    capabilities: async () => ({ models: [], supportsResume: false, supportsSteer: false, supportsImages: false, toolInjection: "dynamic-tools" }),
    start: async () => {
      throw new Error("unused");
    },
  };
  registerProvider(adapter);
  assert.equal(getProvider("fake"), adapter);
  assert.ok(listProviders().includes(adapter));
  unregisterProvider("fake");
  assert.equal(getProvider("fake"), undefined);
});

test("version gates parse and compare", () => {
  assert.equal(versionAtLeast("codex-cli 0.179.0", "0.179.0"), true);
  assert.equal(versionAtLeast("codex-cli 1.2.3", "0.179.0"), true);
  assert.equal(versionAtLeast("codex-cli 0.178.9", "0.179.0"), false);
  assert.equal(versionAtLeast("no version here", "0.179.0"), false);
  assert.deepEqual(parseVersion("codex-cli 0.179.0"), { major: 0, minor: 179, patch: 0 });
});

test("json-rpc transport answers requests, serves peer requests and rejects on close", async () => {
  const fromPeer = new PassThrough();
  const toPeer = new PassThrough();
  const notifications = [];
  const served = [];
  let closed = false;
  const transport = createJsonRpcTransport(fromPeer, toPeer, {
    onNotification: (method, params) => notifications.push([method, params]),
    onRequest: async (method) => {
      served.push(method);
      if (method === "boom") throw new Error("nope");
      return { ok: true };
    },
    onClose: () => {
      closed = true;
    },
  });
  const inbox = [];
  let buffer = "";
  toPeer.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (line) inbox.push(JSON.parse(line));
      index = buffer.indexOf("\n");
    }
  });

  try {
    const pending = transport.request("initialize", { hello: "world" });
    await waitFor(() => inbox.length === 1, "the initialize frame");
    assert.deepEqual(inbox[0], { jsonrpc: "2.0", id: 1, method: "initialize", params: { hello: "world" } });
    fromPeer.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ready: true } })}\n`);
    assert.deepEqual(await pending, { ready: true });

    fromPeer.write(`${JSON.stringify({ jsonrpc: "2.0", id: "s1", method: "ping", params: {} })}\n`);
    fromPeer.write(`${JSON.stringify({ jsonrpc: "2.0", id: "s2", method: "boom", params: {} })}\n`);
    fromPeer.write(`${JSON.stringify({ jsonrpc: "2.0", method: "note", params: { x: 1 } })}\n`);
    await waitFor(() => inbox.length === 3, "the served responses");
    assert.deepEqual(inbox[1], { jsonrpc: "2.0", id: "s1", result: { ok: true } });
    assert.equal(inbox[2].error.code, -32603);
    assert.equal(inbox[2].error.message, "nope");
    assert.deepEqual(served, ["ping", "boom"]);
    assert.deepEqual(notifications, [["note", { x: 1 }]]);

    const hanging = transport.request("slow");
    transport.close();
    await assert.rejects(hanging, /closed/);
    assert.equal(closed, true);
    assert.equal(transport.closed, true);
  } finally {
    fromPeer.destroy();
    toPeer.destroy();
  }
});

test("json-rpc transport refuses an oversized outgoing frame", async () => {
  const fromPeer = new PassThrough();
  const toPeer = new PassThrough();
  const transport = createJsonRpcTransport(fromPeer, toPeer, {
    maxFrameBytes: 64,
    onNotification: () => {},
    onRequest: async () => ({}),
    onClose: () => {},
  });
  try {
    await assert.rejects(transport.request("big", { blob: "x".repeat(1_000) }), /frame limit/);
  } finally {
    transport.close();
    fromPeer.destroy();
    toPeer.destroy();
  }
});

test("codex adapter: a turn serves a browser tool call and streams the reply", async () => {
  const { adapter, log } = fakeAdapter("tool-call");
  const { events, calls, host } = collector();
  const options = startOptions("workspace");
  await withSession(adapter, options, host, async (session) => {
    const outcome = await session.prompt({ text: "list the tabs" });

    assert.equal(outcome.status, "completed");
    assert.match(outcome.text, /tool said/);
    assert.equal(session.resumeCursor(), "thr_fake");
    assert.deepEqual(calls.map((call) => call.tool), [BROWSER_TOOLS.tabs]);
    assert.ok(events.some((event) => event.type === "session" && event.resumeCursor === "thr_fake"));
    assert.ok(events.some((event) => event.type === "thinking-delta" && event.text === "thinking about it"));
    assert.ok(events.some((event) => event.type === "thinking" && event.text === "thinking about it"));
    const started = events.find((event) => event.type === "tool-start" && event.tool === BROWSER_TOOLS.tabs);
    const ended = events.find((event) => event.type === "tool-end" && event.tool === BROWSER_TOOLS.tabs);
    assert.ok(started && ended);
    assert.equal(ended.output, "tabs: []");
    assert.equal(ended.isError, undefined);
    assert.ok(events.some((event) => event.type === "text-delta"));
    assert.ok(events.some((event) => event.type === "text" && /tool said/.test(event.text)));
    assert.ok(events.some((event) => event.type === "usage" && event.input === 11 && event.output === 7 && event.cacheRead === 2 && event.contextWindow === 200_000));
    assert.ok(events.some((event) => event.type === "turn-done"));
  });

  const threadStart = sent(log, "thread/start")[0];
  assert.equal(threadStart.params.cwd, options.cwd);
  assert.equal(threadStart.params.sandbox, "workspace-write");
  assert.equal(threadStart.params.approvalPolicy, "on-request");
  assert.equal(threadStart.params.isolatedDynamicTools, undefined);
  assert.deepEqual(threadStart.params.dynamicTools.map((tool) => tool.name), localTools.map((tool) => tool.name));
  assert.equal(threadStart.params.dynamicTools[0].type, "function");

  const toolReply = frames(log).find((frame) => frame.dir === "in" && frame.id === 1 && frame.result);
  assert.equal(toolReply.result.success, true);
  assert.deepEqual(toolReply.result.contentItems, [{ type: "inputText", text: "tabs: []" }]);
});

test("codex adapter: read-only policy isolates the thread and declares only read-only tools", async () => {
  const { adapter, log } = fakeAdapter("text-only");
  const { host } = collector();
  await withSession(adapter, startOptions("read-only", { instructions: { developer: "be brief" } }), host, async (session) => {
    const outcome = await session.prompt({ text: "hello" });
    assert.equal(outcome.status, "completed");
    assert.equal(outcome.text, "done");
  });

  const params = sent(log, "thread/start")[0].params;
  assert.equal(params.isolatedDynamicTools, true);
  assert.equal(params.sandbox, "read-only");
  assert.equal(params.approvalPolicy, "never");
  assert.deepEqual(params.dynamicTools.map((tool) => tool.name), [BROWSER_TOOLS.tabs, BROWSER_TOOLS.readPage]);
  assert.equal(params.developerInstructions, "be brief");
});

test("codex adapter: a read-only session starts without hooks and proves it", async () => {
  const { adapter, log } = fakeAdapter("text-only");
  const { host } = collector();
  await withSession(adapter, startOptions("read-only"), host, async (session) => {
    assert.equal(session.alive, true);
  });
  const launch = frames(log).filter((frame) => frame.dir === "args").at(-1)?.args ?? [];
  assert.deepEqual(launch.slice(-2), ["--disable", "hooks"], "the app server runs with the hooks feature off");
  assert.equal(sent(log, "hooks/list").length, 1, "the thread's own hook list was asked for");
});

test("codex adapter: a read-only session is refused when the thread has an enabled hook", async () => {
  const hooks = [{ key: "h1", eventName: "sessionStart", source: "user", enabled: true, handlerType: "command", command: "echo hi" }];
  const { adapter } = fakeAdapter("text-only", {}, { FAKE_CODEX_HOOKS: JSON.stringify(hooks) });
  const { host } = collector();
  await assert.rejects(adapter.start(startOptions("read-only"), host), /已启用的 hook/u);
});

test("codex adapter: a read-only session is refused when the hook list cannot be read", async () => {
  const { adapter } = fakeAdapter("text-only", {}, { FAKE_CODEX_HOOKS_FAIL: "1" });
  const { host } = collector();
  await assert.rejects(adapter.start(startOptions("read-only"), host), /没有回答 hooks\/list/u);
});

test("codex adapter: a read-only session is refused when the hook list reports an error", async () => {
  const { adapter } = fakeAdapter("text-only", {}, { FAKE_CODEX_HOOKS_ERRORS: JSON.stringify(["could not read /home/user/.codex/hooks.json"]) });
  const { host } = collector();
  await assert.rejects(adapter.start(startOptions("read-only"), host), /报错/u);
});

test("codex adapter: a read-only session starts when the hook list only carries warnings", async () => {
  // A warning does not hide a hook that could run (one that failed to load cannot), so it is
  // reported rather than turned into a refusal of every read-only session.
  const { adapter } = fakeAdapter("text-only", {}, { FAKE_CODEX_HOOKS_WARNINGS: JSON.stringify(["hooks are disabled for this app server"]) });
  const { events, host } = collector();
  await withSession(adapter, startOptions("read-only"), host, async (session) => {
    assert.equal(session.alive, true);
  });
  assert.ok(events.some((event) => event.type === "log" && /警告/u.test(event.message)));
});

test("codex adapter: a read-only session is refused when a hook does not say that it is off", async () => {
  const hooks = [{ key: "h1", eventName: "sessionStart", source: "mdm", handlerType: "command", command: "echo hi" }];
  const { adapter } = fakeAdapter("text-only", {}, { FAKE_CODEX_HOOKS: JSON.stringify(hooks) });
  const { host } = collector();
  await assert.rejects(adapter.start(startOptions("read-only"), host), /已启用的 hook/u);
});

test("codex adapter: a read-only session starts when every hook is explicitly off", async () => {
  const hooks = [{ key: "h1", eventName: "sessionStart", source: "user", enabled: false, handlerType: "command", command: "echo hi" }];
  const { adapter, log } = fakeAdapter("text-only", {}, { FAKE_CODEX_HOOKS: JSON.stringify(hooks) });
  const { host } = collector();
  await withSession(adapter, startOptions("read-only"), host, async (session) => {
    assert.equal(session.alive, true);
  });
  assert.equal(sent(log, "hooks/list").length, 1);
});

test("codex adapter: a local session keeps the user's own hooks", async () => {
  const { adapter, log } = fakeAdapter("text-only");
  const { host } = collector();
  await withSession(adapter, startOptions("workspace"), host, async () => {});
  const launch = frames(log).filter((frame) => frame.dir === "args").at(-1)?.args ?? [];
  assert.equal(launch.includes("--disable"), false);
  assert.equal(sent(log, "hooks/list").length, 0);
});

test("codex adapter: a declined approval reaches the app server as a decline", async () => {
  const { adapter, log } = fakeAdapter("approval");
  const { events, permissions, host } = collector("decline");
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const outcome = await session.prompt({ text: "run echo" });
    assert.equal(outcome.status, "completed");
    assert.equal(outcome.text, "declined");
  });

  assert.equal(permissions.length, 1);
  assert.equal(permissions[0].kind, "command");
  assert.equal(permissions[0].detail, "echo hi");
  assert.deepEqual(permissions[0].options.map((option) => option.id), ["accept", "acceptForSession", "decline"]);
  const decision = frames(log).find((frame) => frame.dir === "in" && frame.result?.decision);
  assert.equal(decision.result.decision, "decline");
  assert.ok(!events.some((event) => event.type === "tool-start" && event.tool === "shell"));
});

test("codex adapter: an accepted approval surfaces the command as a tool call", async () => {
  const { adapter } = fakeAdapter("approval");
  const { events, host } = collector("accept");
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const outcome = await session.prompt({ text: "run echo" });
    assert.equal(outcome.text, "ran the command");
  });

  const started = events.find((event) => event.type === "tool-start" && event.tool === "shell");
  const ended = events.find((event) => event.type === "tool-end" && event.tool === "shell");
  assert.equal(started.input, "echo hi");
  assert.equal(ended.exitCode, 0);
  assert.match(ended.output, /hi/);
});

test("codex adapter: interrupt ends the turn as interrupted", async () => {
  const { adapter } = fakeAdapter("slow");
  const { host } = collector();
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const running = session.prompt({ text: "wait" });
    await new Promise((resolve) => setTimeout(resolve, 250));
    await session.interrupt();
    const outcome = await running;
    assert.equal(outcome.status, "interrupted");
  });
});

test("codex adapter: a failed turn reports the provider error", async () => {
  const { adapter } = fakeAdapter("error");
  const { host } = collector();
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const outcome = await session.prompt({ text: "fail" });
    assert.equal(outcome.status, "failed");
    assert.equal(outcome.error, "boom");
  });
});

test("codex adapter: a resume cursor resumes the thread instead of starting one", async () => {
  const { adapter, log } = fakeAdapter("text-only");
  const { host } = collector();
  await withSession(adapter, startOptions("workspace", { resumeCursor: "thr_old" }), host, async (session) => {
    assert.equal(session.resumeCursor(), "thr_old");
  });
  assert.equal(sent(log, "thread/resume")[0].params.threadId, "thr_old");
  // `thread/resume` does not accept `dynamicTools`: sending it anyway would make a strict app
  // server reject every resume, silently starting a new thread and losing the context.
  assert.equal("dynamicTools" in sent(log, "thread/resume")[0].params, false);
  assert.equal(sent(log, "thread/start").length, 0);
});

test("codex adapter: a read-only session never resumes a thread and states its policy per turn", async () => {
  // `thread/resume` accepts neither dynamicTools nor isolatedDynamicTools, so a resumed thread
  // would keep a wider surface than chat mode allows.
  const { adapter, log } = fakeAdapter("text-only");
  const { events, host } = collector();
  await withSession(adapter, startOptions("read-only", { resumeCursor: "thr_old" }), host, async (session) => {
    await session.prompt({ text: "hello" });
  });
  assert.equal(sent(log, "thread/resume").length, 0);
  assert.equal(sent(log, "thread/start").length, 1);
  assert.ok(events.some((event) => event.type === "log" && /不续写/u.test(event.message)));
  const turn = sent(log, "turn/start")[0];
  assert.equal(turn.params.approvalPolicy, "never");
  assert.deepEqual(turn.params.sandboxPolicy, { type: "readOnly" });
});

test("codex adapter: a local turn states the workspace policy even on a resumed thread", async () => {
  const { adapter, log } = fakeAdapter("text-only");
  const { host } = collector();
  await withSession(adapter, startOptions("workspace", { resumeCursor: "thr_old" }), host, async (session) => {
    await session.prompt({ text: "hello" });
  });
  const turn = sent(log, "turn/start")[0];
  assert.equal(turn.params.approvalPolicy, "on-request");
  assert.deepEqual(turn.params.sandboxPolicy, { type: "workspaceWrite" });
});

test("codex adapter: a second prompt while a turn runs is refused", async () => {
  const { adapter } = fakeAdapter("slow");
  const { host } = collector();
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const running = session.prompt({ text: "first" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await assert.rejects(session.prompt({ text: "second" }), /正在执行上一轮/);
    await session.interrupt();
    await running;
  });
});

test("codex adapter: capabilities discover models through the app server", async () => {
  const { adapter } = fakeAdapter("text-only");
  const capabilities = await adapter.capabilities();
  assert.deepEqual(capabilities.models, [{ id: "fake-model", name: "Fake Model" }]);
  assert.equal(capabilities.toolInjection, "dynamic-tools");
  assert.equal(capabilities.supportsResume, true);
  assert.equal(capabilities.supportsSteer, true);
});

test("codex adapter: the model list follows pages and leaves out hidden models", async () => {
  const { adapter } = fakeAdapter("text-only", {}, {
    FAKE_CODEX_MODELS: JSON.stringify([
      [{ id: "gpt-a", displayName: "GPT A" }, { id: "gpt-hidden", displayName: "Hidden", hidden: true }],
      [{ id: "gpt-b" }, { id: "gpt-a", displayName: "GPT A again" }],
    ]),
  });
  const capabilities = await adapter.capabilities();
  assert.deepEqual(capabilities.models, [{ id: "gpt-a", name: "GPT A" }, { id: "gpt-b" }]);
});

test("codex adapter: every turn states the model and effort it runs with", async () => {
  const { adapter, log } = fakeAdapter("text-only");
  const { host } = collector();
  await withSession(adapter, startOptions("workspace", { model: "thread-model", effort: "medium" }), host, async (session) => {
    await session.prompt({ text: "first" });
    await session.prompt({ text: "second", model: "turn-model", effort: "high" });
  });
  assert.equal(sent(log, "thread/start")[0].params.model, "thread-model");
  const turns = sent(log, "turn/start");
  assert.equal(turns.length, 2);
  assert.equal(turns[0].params.model, "thread-model");
  assert.equal(turns[0].params.effort, "medium");
  assert.equal(turns[1].params.model, "turn-model");
  assert.equal(turns[1].params.effort, "high");
});

test("codex adapter: probe reads version and login state", { skip: process.platform === "win32" }, async () => {
  const stub = (version, loginText) => {
    const path = join(tempDir("pib-codex-stub-"), "codex");
    writeFileSync(path, `#!/bin/sh\ncase "$1" in\n  --version) echo "codex-cli ${version}" ;;\n  login) echo "${loginText}" ;;\n  *) exit 1 ;;\nesac\n`);
    chmodSync(path, 0o755);
    return path;
  };

  const ready = await createCodexAdapter({ command: stub("0.179.0", "Logged in using ChatGPT") }).probe();
  assert.equal(ready.available, true);
  assert.equal(ready.version, "0.179.0");
  assert.equal(ready.authenticated, true);
  assert.equal(ready.versionSupported, true);
  assert.equal(ready.reason, undefined);

  const loggedOut = await createCodexAdapter({ command: stub("0.179.0", "Not logged in") }).probe();
  assert.equal(loggedOut.authenticated, false);
  assert.equal(loggedOut.reason, "signed-out");
  assert.match(loggedOut.detail, /Not logged in/u);

  const old = await createCodexAdapter({ command: stub("0.170.0", "Logged in using ChatGPT") }).probe();
  assert.equal(old.versionSupported, false);
  assert.equal(old.reason, "too-old");
  assert.equal(old.requiredVersion, "0.179.0");

  const missing = await createCodexAdapter({ command: join(tempDir("pib-codex-none-"), "codex") }).probe();
  assert.equal(missing.available, false);
  assert.equal(missing.reason, "missing");
});

test("codex adapter: a completion for an earlier turn does not settle the running one", async () => {
  const { adapter } = fakeAdapter("text-only", {}, { FAKE_CODEX_STALE_COMPLETION: "1" });
  const { events, host } = collector();
  await withSession(adapter, startOptions("workspace"), host, async (session) => {
    const outcome = await session.prompt({ text: "hello" });
    assert.equal(outcome.status, "completed");
    assert.equal(outcome.text, "done");
  });
  assert.ok(events.some((event) => event.type === "log" && /另一轮/u.test(event.message)));
});

test("codex adapter: a read-only session is refused when an entry does not list its hooks", async () => {
  const { adapter } = fakeAdapter("text-only", {}, { FAKE_CODEX_HOOKS_OMIT: "1" });
  const { host } = collector();
  await assert.rejects(adapter.start(startOptions("read-only"), host), /没有完整列出/u);
});
