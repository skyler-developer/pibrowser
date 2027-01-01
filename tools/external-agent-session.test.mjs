// Session-level tests for external Agent backends (ADR 0040): the host's event mapping and tool
// surface, and the conversation runner that owns a backend session plus its transcript file.
// Run: pnpm test

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);

const { createExternalHost, readTabPage } = await import("../packages/agent-core/src/external-backend.ts");
const { createExternalSessionRunner } = await import("../packages/agent-core/src/external-session.ts");
const { registerProvider, unregisterProvider } = await import("../packages/external-agent/src/index.ts");

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function hostContext(overrides = {}) {
  const events = [];
  const permissions = [];
  return {
    events,
    permissions,
    context: {
      promptId: () => 1,
      repl: () => null,
      tabs: () => [{ id: "tab-1", url: "https://example.com/", title: "Example", active: true }],
      readPage: async (tabId) => (tabId === "missing"
        ? { ok: false, message: "The tab was closed or cannot be read." }
        : { ok: true, title: "Example", url: "https://example.com/", markdown: "# Example" }),
      emit: (event) => events.push(event),
      policy: "workspace",
      ...overrides,
    },
  };
}

function fakeProvider(behaviour = {}) {
  const state = { starts: [], prompts: [], steers: [], interrupts: 0, disposed: 0 };
  const adapter = {
    id: "fake",
    displayName: "Fake Agent",
    async probe() {
      return { available: true, version: "1.0.0", authenticated: true, versionSupported: true };
    },
    async capabilities() {
      return { models: [{ id: "fake-model", name: "Fake Model" }], supportsResume: true, supportsSteer: true, supportsImages: false, toolInjection: "dynamic-tools" };
    },
    async start(options, host) {
      state.starts.push(options);
      if (behaviour.failStart) throw new Error("未找到 fake 可执行文件。");
      if (behaviour.slowStart) await new Promise((resolve) => { state.release = resolve; });
      const cursor = options.resumeCursor ?? "cursor-1";
      host.onEvent({ type: "session", resumeCursor: cursor });
      let pending = null;
      let alive = true;
      return {
        providerId: "fake",
        get alive() {
          return alive;
        },
        async prompt(input) {
          state.prompts.push(input);
          if (behaviour.fail) {
            host.onEvent({ type: "error", message: "boom" });
            return { status: "failed", text: "", error: "boom" };
          }
          if (behaviour.hang) {
            return await new Promise((resolve) => {
              pending = () => {
                host.onEvent({ type: "turn-done", text: "" });
                resolve({ status: "interrupted", text: "" });
              };
            });
          }
          host.onEvent({ type: "thinking-delta", text: "think" });
          host.onEvent({ type: "thinking", text: "think" });
          await host.callTool({ callId: "call-1", tool: "browser_tabs", arguments: {} });
          host.onEvent({ type: "text-delta", text: "hello" });
          host.onEvent({ type: "text", text: "hello world" });
          host.onEvent({ type: "usage", input: 3, output: 4, contextWindow: 1_000 });
          host.onEvent({ type: "turn-done", text: "hello world" });
          if (behaviour.dieAfterTurn) alive = false;
          return { status: "completed", text: "hello world" };
        },
        async steer(text) {
          state.steers.push(text);
          if (behaviour.steerThrow) throw new Error("steer failed");
          return behaviour.steerRefuse !== true;
        },
        async interrupt() {
          state.interrupts += 1;
          pending?.();
          pending = null;
          if (behaviour.interruptThrow) throw new Error("interrupt failed");
        },
        resumeCursor: () => cursor,
        async dispose() {
          state.disposed += 1;
          alive = false;
        },
      };
    },
  };
  return { adapter, state };
}

function runnerDeps(overrides = {}) {
  const sent = [];
  const events = [];
  const cancelled = new Set();
  const agentDir = tempDir("pib-ext-agentdir-");
  const tabs = [{ id: "tab-1", targetId: "t1", url: "https://example.com/", title: "Example" }];
  return {
    sent,
    events,
    cancelled,
    agentDir,
    deps: {
      send: (message) => sent.push(message),
      emit: (event, id = null) => events.push({ id, event }),
      adapter: { tabs: () => tabs, activeTab: () => tabs[0], pageFor: async () => null },
      settings: () => ({ provider: { id: "x", name: "x", model: "m" }, apiKey: "", workspaceDir: tempDir("pib-ext-workspace-"), blockedSites: [] }),
      agentDir,
      configVersion: () => 0,
      refreshTabs: async () => {},
      requestInventory: async () => ({ status: "ok", tabs: [] }),
      taskDir: () => undefined,
      sourceTab: () => null,
      cancelSignal: () => undefined,
      registerRepl: () => {},
      unregisterRepl: () => {},
      isCancelled: (id) => cancelled.has(id),
      ...overrides,
    },
  };
}

function promptMessage(overrides = {}) {
  return { type: "prompt", id: 1, text: "hi", mode: "chat", backend: { id: "fake" }, ...overrides };
}

function eventsOf(events, kind) {
  return events.map((entry) => entry.event).filter((event) => event.kind === kind);
}

/** Runs `body` behind an unhandled-rejection listener so a rejection that escapes the runner fails
 * the test's own assertion instead of crashing the file. */
async function rejectionsFrom(body) {
  const rejections = [];
  const onRejection = (reason) => rejections.push(reason);
  process.on("unhandledRejection", onRejection);
  try {
    await body();
    await new Promise((resolve) => setTimeout(resolve, 10));
  } finally {
    process.off("unhandledRejection", onRejection);
  }
  return rejections;
}

test("host: streams map onto panel events and the turn's answer settles last", () => {
  const { events, context } = hostContext();
  const host = createExternalHost(context);
  host.onEvent({ type: "session", resumeCursor: "thr-1" });
  host.onEvent({ type: "thinking-delta", text: "think" });
  host.onEvent({ type: "thinking", text: "thinking" });
  host.onEvent({ type: "tool-start", callId: "c1", tool: "browser_tabs", input: "{}" });
  host.onEvent({ type: "tool-end", callId: "c1", tool: "browser_tabs", output: "tabs: []", durationMs: 12 });
  host.onEvent({ type: "text-delta", text: "hello" });
  host.onEvent({ type: "text", text: "hello world" });
  host.onEvent({ type: "usage", input: 3, output: 4, cacheRead: 1, contextWindow: 1_000 });
  host.onEvent({ type: "turn-done", text: "hello world" });

  assert.equal(host.resumeCursor(), "thr-1");
  assert.deepEqual(events.filter((event) => event.kind === "thinking_delta").map((event) => event.delta), ["think"]);
  assert.deepEqual(events.filter((event) => event.kind === "thinking").map((event) => event.text), ["thinking"]);
  const tools = events.filter((event) => event.kind === "tool");
  assert.equal(tools.length, 2);
  assert.equal(tools[0].phase, "start");
  assert.equal(tools[1].phase, "end");
  assert.equal(tools[1].output, "tabs: []");
  assert.equal(tools[1].durationMs, 12);
  assert.deepEqual(events.filter((event) => event.kind === "text_delta").map((event) => event.delta), ["hello"]);
  const messages = events.filter((event) => event.kind === "message");
  assert.deepEqual(messages, [{ kind: "message", text: "hello world", phase: "final_answer" }]);
  const usage = events.find((event) => event.kind === "usage");
  assert.deepEqual(usage, { kind: "usage", input: 3, output: 4, cacheRead: 1, cacheWrite: 0 });
  assert.deepEqual(events.find((event) => event.kind === "context-usage"), { kind: "context-usage", usage: { tokens: 3, contextWindow: 1_000 } });
});

test("host: a reply followed by more work settles as commentary", () => {
  const { events, context } = hostContext();
  const host = createExternalHost(context);
  host.onEvent({ type: "text-delta", text: "checking" });
  host.onEvent({ type: "text", text: "checking the tabs" });
  host.onEvent({ type: "tool-start", callId: "c1", tool: "browser_tabs" });
  host.onEvent({ type: "text", text: "done" });
  host.onEvent({ type: "turn-done", text: "done" });

  const messages = events.filter((event) => event.kind === "message");
  assert.deepEqual(messages, [
    { kind: "message", text: "checking the tabs", phase: "commentary" },
    { kind: "message", text: "done", phase: "final_answer" },
  ]);
});

test("host: an unfinished reply is settled by flush", () => {
  const { events, context } = hostContext();
  const host = createExternalHost(context);
  host.onEvent({ type: "text", text: "partial" });
  host.flush("commentary");
  host.flush("final_answer");
  assert.deepEqual(events.filter((event) => event.kind === "message"), [{ kind: "message", text: "partial", phase: "commentary" }]);
});

test("host: a backend's own diagnostics reach the panel as notices", () => {
  const { events, context } = hostContext();
  const host = createExternalHost(context);
  host.onEvent({ type: "log", message: "无法恢复先前的 Codex 会话，已开始新会话。" });
  host.onEvent({ type: "error", message: "Claude Code 没有加载本浏览器的工具面。" });
  assert.deepEqual(events, [
    { kind: "notice", text: "无法恢复先前的 Codex 会话，已开始新会话。", tone: "info" },
    { kind: "notice", text: "Claude Code 没有加载本浏览器的工具面。", tone: "warning" },
  ]);
});

test("host: a page read that was already cancelled answers at once", async () => {
  const controller = new AbortController();
  controller.abort();
  const started = Date.now();
  const read = await readTabPage(
    { activeTab: () => ({ id: "tab-1" }), pageFor: async () => { throw new Error("the page must not be opened"); } },
    undefined,
    { blockedSites: [], signal: controller.signal },
  );
  assert.equal(read.ok, false);
  assert.match(read.message, /cancelled/u);
  assert.ok(Date.now() - started < 1_000, "it did not wait for the read timeout");
});

test("host: a page read refuses a blocklisted or extension page before reading it", async () => {
  const calls = [];
  const page = { url: () => "https://private.example.org/landing", title: async () => "Private", evaluate: async () => { calls.push("evaluate"); return ""; } };
  const adapter = { activeTab: () => ({ id: "tab-1" }), pageFor: async () => page };
  const blocked = await readTabPage(adapter, undefined, { blockedSites: ["example.org"] });
  assert.equal(blocked.ok, false);
  assert.match(blocked.message, /blocklist/u);
  page.url = () => "chrome-extension://abc/options.html";
  const extension = await readTabPage(adapter, undefined, { blockedSites: [] });
  assert.equal(extension.ok, false);
  assert.match(extension.message, /Extension pages/u);
  assert.deepEqual(calls, [], "neither page is read");
});

test("host: permissions follow the mode policy", async () => {
  const options = [
    { id: "accept", label: "allow", kind: "allow" },
    { id: "decline", label: "deny", kind: "deny" },
  ];
  const workspace = hostContext({ policy: "workspace" });
  const readOnly = hostContext({ policy: "read-only" });
  const workspaceHost = createExternalHost(workspace.context);
  const readOnlyHost = createExternalHost(readOnly.context);
  const request = { id: "p1", kind: "command", title: "run", options };

  assert.equal(await workspaceHost.requestPermission(request), "accept");
  assert.equal(await readOnlyHost.requestPermission(request), "decline");
  assert.equal(await workspaceHost.requestPermission({ ...request, kind: "user-input" }), "decline");
  assert.equal(await workspaceHost.requestPermission({ id: "p2", kind: "command", title: "run", options: [{ id: "cancel", label: "skip", kind: "cancel" }] }), "cancel");
});

test("host: tools answer without a task browser and refuse what the mode withholds", async () => {
  const { context } = hostContext();
  const host = createExternalHost(context);
  const call = (tool, args = {}) => host.callTool({ callId: "c", tool, arguments: args });

  const tabs = await call("browser_tabs");
  assert.equal(tabs.isError, undefined);
  assert.deepEqual(JSON.parse(tabs.content[0].text), { tabs: [{ id: "tab-1", url: "https://example.com/", title: "Example", active: true }] });

  const page = await call("browser_read_page", { tabId: "tab-1" });
  assert.equal(page.isError, undefined);
  assert.match(page.content[0].text, /# Example/);

  const missing = await call("browser_read_page", { tabId: "missing" });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /closed or cannot be read/);

  for (const tool of ["browser_run", "browser_claim", "browser_receipt", "browser_finish"]) {
    const result = await call(tool, { code: "return 1", effect: "read", tabIds: ["tab-1"], requestId: "r1" });
    assert.equal(result.isError, true, tool);
    assert.match(result.content[0].text, /not available in this conversation's mode/);
  }

  const unknown = await call("browser_nope");
  assert.equal(unknown.isError, true);
  assert.match(unknown.content[0].text, /Unknown tool/);
});

test("host: a run's receipt event carries the declared effect", async () => {
  const { context, events } = hostContext();
  const evidence = {
    issues: [{ code: "REQUEST_FAILED", severity: "error", pageUrl: "https://example.com/" }],
    outcome: { url: "https://example.com/", openedPages: [] },
    recovery: { pageStillResponsive: true, retainedTabIds: ["tab-1"] },
  };
  let publish = () => {};
  const runs = [];
  const repl = {
    setReceiptHandler: (handler) => { publish = handler; },
    run: async (input) => {
      runs.push(input);
      // A receipt journaled before the field existed comes back without one.
      const receipt = { request_id: input.request_id ?? "generated", ...(input.code === "legacy" ? {} : { effect: input.effect }), status: "ok", value: 1, ...evidence };
      publish(receipt);
      return receipt;
    },
  };
  const host = createExternalHost({ ...context, repl: () => repl });
  const call = (args) => host.callTool({ callId: "c", tool: "browser_run", arguments: args });

  const read = await call({ code: "return 1", effect: "read" });
  assert.equal(read.isError, undefined);
  assert.equal(JSON.parse(read.content[0].text).effect, "read", "the model reads what the run declared");

  const refused = await call({ code: "return 1", effect: "mutate" });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /unique requestId/);
  assert.equal(runs.length, 1, "a mutate run without an id never reaches the REPL");

  const mutate = await call({ code: "return 1", effect: "mutate", requestId: "m1" });
  assert.equal(mutate.isError, undefined);
  assert.deepEqual({ effect: runs[1].effect, request_id: runs[1].request_id }, { effect: "mutate", request_id: "m1" });

  await call({ code: "legacy", effect: "read" });

  const receiptEvents = events.filter(({ kind }) => kind === "browser-receipt");
  assert.deepEqual(receiptEvents.map(({ requestId, status, effect }) => ({ requestId, status, ...(effect === undefined ? {} : { effect }) })), [
    { requestId: "generated", status: "ok", effect: "read" },
    { requestId: "m1", status: "ok", effect: "mutate" },
    { requestId: "generated", status: "ok" },
  ], "every published receipt carries its declared effect");
  assert.equal("effect" in receiptEvents[2], false, "a receipt journaled before the field existed carries none");
  assert.deepEqual(receiptEvents[0], { kind: "browser-receipt", requestId: "generated", status: "ok", effect: "read", ...evidence }, "the event forwards the receipt's evidence as well");
});

test("runner: a chat prompt runs end to end and records the transcript", async () => {
  const { adapter, state } = fakeProvider();
  registerProvider(adapter);
  const { sent, events, deps } = runnerDeps();
  const runner = createExternalSessionRunner(deps);
  try {
    await runner.prompt(promptMessage());

    assert.equal(state.starts.length, 1);
    assert.equal(state.starts[0].policy, "read-only");
    assert.deepEqual(state.starts[0].tools.map((tool) => tool.name), ["browser_tabs", "browser_read_page"]);
    assert.match(state.starts[0].instructions.developer, /read-only/);
    assert.equal(state.prompts[0].text.includes("<browser_state>"), true);

    const session = eventsOf(events, "session")[0];
    assert.equal(session.mode, "chat");
    assert.equal(session.sessionStartId, null);
    assert.ok(existsSync(session.sessionFile));
    assert.deepEqual(eventsOf(events, "model")[0], { kind: "model", providerId: "fake", providerName: "Fake Agent", modelId: "default", modelName: "Fake Agent" });
    assert.deepEqual(eventsOf(events, "message"), [{ kind: "message", text: "hello world", phase: "final_answer" }]);
    const done = eventsOf(events, "done")[0];
    assert.equal(done.text, "hello world");
    assert.equal(done.sessionFile, session.sessionFile);
    assert.ok(done.sessionEndId);
    assert.equal(sent.some((message) => message.type === "task.browser.finish"), false);

    const file = readFileSync(session.sessionFile, "utf8");
    assert.match(file, /"role":"user"/u);
    assert.match(file, /pibrowser\.external-agent\.reply/u);
    assert.match(file, /pibrowser\.external-agent\.session/u);
    assert.match(file, /cursor-1/u);

    runner.releaseIdle();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(state.disposed, 1);
    assert.deepEqual(sent.filter((message) => message.type === "conversations.released"), [{ type: "conversations.released", sessionFiles: [session.sessionFile] }]);
  } finally {
    unregisterProvider("fake");
  }
});

test("runner: the selected model and effort reach the backend on every turn", async () => {
  const { adapter, state } = fakeProvider();
  registerProvider(adapter);
  const { events, deps } = runnerDeps();
  const runner = createExternalSessionRunner(deps);
  try {
    await runner.prompt(promptMessage({ backend: { id: "fake", model: "fake-model", effort: "high" } }));
    assert.equal(state.starts[0].model, "fake-model");
    assert.equal(state.starts[0].effort, "high");
    assert.equal(state.prompts[0].model, "fake-model");
    assert.equal(state.prompts[0].effort, "high");
    assert.deepEqual(eventsOf(events, "model")[0], { kind: "model", providerId: "fake", providerName: "Fake Agent", modelId: "fake-model", modelName: "fake-model" });

    // A later turn of the same conversation carries its own selection; the session is reused.
    const sessionFile = eventsOf(events, "session")[0].sessionFile;
    await runner.prompt(promptMessage({ id: 2, conversation: sessionFile, backend: { id: "fake", model: "other-model" } }));
    assert.equal(state.starts.length, 1);
    assert.equal(state.prompts[1].model, "other-model");
    assert.equal(state.prompts[1].effort, undefined);
  } finally {
    unregisterProvider("fake");
  }
});

test("runner: a reopened conversation resumes from the recorded cursor", async () => {
  const { adapter, state } = fakeProvider();
  registerProvider(adapter);
  const { events, deps } = runnerDeps();
  const runner = createExternalSessionRunner(deps);
  try {
    await runner.prompt(promptMessage());
    const sessionFile = eventsOf(events, "session")[0].sessionFile;
    runner.releaseIdle();
    await new Promise((resolve) => setTimeout(resolve, 20));

    await runner.prompt(promptMessage({ id: 2, conversation: sessionFile, continued: true }));
    assert.equal(state.starts.length, 2);
    assert.equal(state.starts[1].resumeCursor, "cursor-1");
    assert.equal(eventsOf(events, "session")[1].sessionStartId !== null, true);
    assert.match(state.prompts[1].text, /continues an earlier conversation/);
  } finally {
    unregisterProvider("fake");
  }
});

test("runner: a backend session that died is replaced instead of reused", async () => {
  const { adapter, state } = fakeProvider({ dieAfterTurn: true });
  registerProvider(adapter);
  const { events, deps } = runnerDeps();
  const runner = createExternalSessionRunner(deps);
  try {
    await runner.prompt(promptMessage());
    const sessionFile = eventsOf(events, "session")[0].sessionFile;
    await runner.prompt(promptMessage({ id: 2, conversation: sessionFile, continued: true }));
    assert.equal(state.starts.length, 2, "the dead session was not reused");
    assert.equal(state.starts[1].resumeCursor, "cursor-1", "the replacement resumes from the recorded cursor");
  } finally {
    unregisterProvider("fake");
  }
});

test("runner: a stop pressed while the backend opens does not start a turn", async () => {
  const { adapter, state } = fakeProvider({ slowStart: true });
  registerProvider(adapter);
  const { events, cancelled, deps } = runnerDeps();
  const runner = createExternalSessionRunner(deps);
  try {
    const running = runner.prompt(promptMessage());
    await new Promise((resolve) => setTimeout(resolve, 20));
    cancelled.add(1);
    runner.cancel(1);
    state.release();
    await running;
    assert.equal(state.prompts.length, 0, "no turn reached the backend");
    assert.equal(eventsOf(events, "cancelled").length, 1);
    assert.equal(eventsOf(events, "done").length, 0);
  } finally {
    unregisterProvider("fake");
  }
});

test("runner: a forked conversation starts a backend session of its own", async () => {
  const { adapter, state } = fakeProvider();
  registerProvider(adapter);
  const { events, deps } = runnerDeps();
  const runner = createExternalSessionRunner(deps);
  try {
    await runner.prompt(promptMessage());
    const sessionFile = eventsOf(events, "session")[0].sessionFile;
    runner.releaseIdle();
    await new Promise((resolve) => setTimeout(resolve, 20));
    runner.markForked(sessionFile, "chat");

    await runner.prompt(promptMessage({ id: 2, conversation: sessionFile, continued: true }));
    assert.equal(state.starts.length, 2);
    assert.equal(state.starts[1].resumeCursor, undefined, "the fork does not inherit the source's cursor");
  } finally {
    unregisterProvider("fake");
  }
});

test("runner: a cancelled turn interrupts the backend and settles as cancelled", async () => {
  const { adapter, state } = fakeProvider({ hang: true });
  registerProvider(adapter);
  const { events, cancelled, deps } = runnerDeps();
  const runner = createExternalSessionRunner(deps);
  try {
    const running = runner.prompt(promptMessage());
    await new Promise((resolve) => setTimeout(resolve, 30));
    cancelled.add(1);
    runner.cancel(1);
    await running;
    assert.equal(state.interrupts, 1);
    assert.equal(eventsOf(events, "cancelled").length, 1);
    assert.equal(eventsOf(events, "done").length, 0);
  } finally {
    unregisterProvider("fake");
  }
});

test("runner: a follow-up steers the running turn or is refused", async () => {
  const { adapter, state } = fakeProvider({ hang: true });
  registerProvider(adapter);
  const { sent, events, cancelled, deps } = runnerDeps();
  const runner = createExternalSessionRunner(deps);
  try {
    const running = runner.prompt(promptMessage());
    await new Promise((resolve) => setTimeout(resolve, 30));
    const sessionFile = eventsOf(events, "session")[0].sessionFile;

    assert.equal(runner.steer({ type: "steer", requestId: 7, promptId: 1, queueId: "q1", conversation: sessionFile, text: "also this" }), true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(state.steers, ["also this"]);
    assert.deepEqual(sent.find((message) => message.type === "steer.result"), { type: "steer.result", requestId: 7, ok: true });
    assert.equal(eventsOf(events, "steered")[0].text, "also this");

    cancelled.add(1);
    runner.cancel(1);
    await running;
    assert.equal(runner.steer({ type: "steer", requestId: 8, promptId: 1, queueId: "q2", conversation: sessionFile, text: "too late" }), true);
    assert.equal(sent.find((message) => message.type === "steer.result" && message.requestId === 8).ok, false);
    assert.equal(runner.steer({ type: "steer", requestId: 9, promptId: 1, queueId: "q3", conversation: join(deps.agentDir, "nope.jsonl"), text: "x" }), false);
  } finally {
    unregisterProvider("fake");
  }
});

test("runner: a steer the backend refuses with an error is reported as not taken", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { adapter } = fakeProvider({ hang: true, steerThrow: true });
  registerProvider(adapter);
  const { sent, events, deps } = runnerDeps();
  const runner = createExternalSessionRunner(deps);
  try {
    const running = runner.prompt(promptMessage());
    await new Promise((resolve) => setTimeout(resolve, 30));
    const sessionFile = eventsOf(events, "session")[0].sessionFile;
    assert.equal(runner.steer({ type: "steer", requestId: 21, promptId: 1, queueId: "q", conversation: sessionFile, text: "again" }), true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(sent.find((message) => message.type === "steer.result" && message.requestId === 21), { type: "steer.result", requestId: 21, ok: false, error: "这条消息没有加入当前轮次" });
    assert.equal(eventsOf(events, "steered").length, 0, "a refused follow-up never shows as steered");
    assert.equal(warn.mock.callCount(), 1, "the backend's error is logged");
    runner.cancel(1);
    await running;
  } finally {
    unregisterProvider("fake");
  }
});

test("runner: a steer result that cannot reach a closed host rejects nothing", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { adapter } = fakeProvider({ hang: true });
  registerProvider(adapter);
  const { events, deps } = runnerDeps({ send: (message) => { if (message.type === "steer.result") throw new Error("host gone"); } });
  const runner = createExternalSessionRunner(deps);
  try {
    const rejections = await rejectionsFrom(async () => {
      const running = runner.prompt(promptMessage());
      await new Promise((resolve) => setTimeout(resolve, 30));
      const sessionFile = eventsOf(events, "session")[0].sessionFile;
      assert.equal(runner.steer({ type: "steer", requestId: 22, promptId: 1, queueId: "q", conversation: sessionFile, text: "again" }), true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(eventsOf(events, "steered").length, 1, "the follow-up still reaches the running turn");
      assert.equal(warn.mock.callCount(), 1, "the undelivered result is logged");
      runner.cancel(1);
      await running;
    });
    assert.deepEqual(rejections, [], "the undelivered result never rejects unhandled");
  } finally {
    unregisterProvider("fake");
  }
});

test("runner: a failing interrupt settles the turn instead of rejecting unhandled", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { adapter } = fakeProvider({ hang: true, interruptThrow: true });
  registerProvider(adapter);
  const { cancelled, events, deps } = runnerDeps();
  const runner = createExternalSessionRunner(deps);
  try {
    const rejections = await rejectionsFrom(async () => {
      const running = runner.prompt(promptMessage());
      await new Promise((resolve) => setTimeout(resolve, 30));
      cancelled.add(1);
      runner.cancel(1);
      await running;
    });
    assert.equal(eventsOf(events, "cancelled").length, 1, "the turn still settles as cancelled");
    assert.equal(warn.mock.callCount(), 1, "the failed interrupt is logged");
    assert.deepEqual(rejections, [], "the failed interrupt does not escape as an unhandled rejection");
  } finally {
    unregisterProvider("fake");
  }
});

test("runner: a release notice that cannot reach a closed host rejects nothing", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { adapter, state } = fakeProvider({ hang: true });
  registerProvider(adapter);
  let version = 0;
  const { deps } = runnerDeps({ configVersion: () => version, send: (message) => { if (message.type === "conversations.released") throw new Error("host gone"); } });
  const runner = createExternalSessionRunner(deps);
  try {
    const rejections = await rejectionsFrom(async () => {
      const running = runner.prompt(promptMessage());
      await new Promise((resolve) => setTimeout(resolve, 30));
      version = 1;
      runner.cancel(1);
      await running;
    });
    assert.equal(state.disposed, 1, "the conversation still disposes after the notice fails");
    assert.equal(warn.mock.callCount(), 1, "the undelivered notice is logged");
    assert.deepEqual(rejections, [], "the undelivered notice never rejects unhandled");
  } finally {
    unregisterProvider("fake");
  }
});

test("runner: a failed turn reports the provider error", async () => {
  const { adapter } = fakeProvider({ fail: true });
  registerProvider(adapter);
  const { events, deps } = runnerDeps();
  const runner = createExternalSessionRunner(deps);
  try {
    await runner.prompt(promptMessage());
    const error = eventsOf(events, "error")[0];
    assert.match(error.message, /^boom（/u);
    // A turn the backend itself failed carries the way to its settings row.
    assert.match(error.message, /设置 → AI 与 Agent → Agent 后端/u);
    assert.equal(eventsOf(events, "done").length, 0);
  } finally {
    unregisterProvider("fake");
  }
});

test("runner: an unknown backend fails the prompt", async () => {
  const { events, deps } = runnerDeps();
  const runner = createExternalSessionRunner(deps);
  await runner.prompt(promptMessage({ backend: { id: "missing" } }));
  const message = eventsOf(events, "error")[0].message;
  assert.match(message, /未找到外部 Agent 后端 missing/);
  // That is the host's own refusal, not a connection failure: no settings hint is added.
  assert.doesNotMatch(message, /设置 → AI 与 Agent/);
});

test("runner: a backend whose session cannot be started points at the settings page", async () => {
  const { adapter } = fakeProvider({ failStart: true });
  registerProvider(adapter);
  const { events, deps } = runnerDeps();
  const runner = createExternalSessionRunner(deps);
  try {
    await runner.prompt(promptMessage());
    const error = eventsOf(events, "error")[0];
    assert.match(error.message, /未找到 fake 可执行文件。/u);
    // The panel has no Agent control, so the message names the settings row that has one.
    assert.match(error.message, /设置 → AI 与 Agent → Agent 后端/u);
  } finally {
    unregisterProvider("fake");
  }
});

test("runner: a turn without a resume cursor says the backend starts without context", async () => {
  const { adapter } = fakeProvider();
  registerProvider(adapter);
  const { events, deps } = runnerDeps();
  const runner = createExternalSessionRunner(deps);
  try {
    await runner.prompt(promptMessage());
    const sessionFile = eventsOf(events, "session")[0].sessionFile;
    runner.releaseIdle();
    await new Promise((resolve) => setTimeout(resolve, 20));

    // A continued conversation resumes from its recorded cursor: nothing to say.
    await runner.prompt(promptMessage({ id: 2, conversation: sessionFile, continued: true }));
    assert.equal(eventsOf(events, "notice").length, 0);

    // A fork has no cursor the backend may resume from (two conversations must not drive one CLI
    // session), so the panel is told this turn starts without the history.
    runner.releaseIdle();
    await new Promise((resolve) => setTimeout(resolve, 20));
    runner.markForked(sessionFile, "chat");
    await runner.prompt(promptMessage({ id: 3, conversation: sessionFile, continued: true }));
    const notices = eventsOf(events, "notice");
    assert.equal(notices.length, 1);
    assert.match(notices[0].text, /Fake Agent/);
    assert.match(notices[0].text, /没有可续写的上下文/);
    assert.equal(notices[0].tone, "warning");

    // The session that turn opened is the context the next one continues: said once, not per turn.
    await runner.prompt(promptMessage({ id: 4, conversation: sessionFile, continued: true }));
    assert.equal(eventsOf(events, "notice").length, 1);
  } finally {
    unregisterProvider("fake");
  }
});

test("runner: settings can list backends and their models", async () => {
  const { adapter } = fakeProvider();
  registerProvider(adapter);
  const { sent, deps } = runnerDeps();
  const runner = createExternalSessionRunner(deps);
  try {
    await runner.list(11);
    assert.deepEqual(sent.find((message) => message.type === "backend.list.result"), {
      type: "backend.list.result",
      requestId: 11,
      backends: [{ id: "fake", displayName: "Fake Agent", available: true, version: "1.0.0", authenticated: true, versionSupported: true }],
    });
    await runner.models(12, "fake");
    assert.deepEqual(sent.find((message) => message.type === "backend.models.result"), {
      type: "backend.models.result",
      requestId: 12,
      backendId: "fake",
      models: [{ id: "fake-model", name: "Fake Model" }],
    });
    await runner.models(13, "missing");
    assert.equal(sent.find((message) => message.type === "backend.models.failure").requestId, 13);
  } finally {
    unregisterProvider("fake");
  }
});
