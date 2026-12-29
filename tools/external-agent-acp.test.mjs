// Conformance tests for the generic ACP backend (ADR 0040 decision 13). A scripted agent shaped like
// DeepSeek Harness (session config options, session/resume) stands in for a real one, so the adapter
// runs end to end — including the HTTP round trip through the loopback MCP gateway.
// Run: pnpm test

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

register("./ts-resolve.mjs", import.meta.url);

const { BROWSER_TOOLS, browserToolDeclarations, createAcpAdapter } = await import("../packages/external-agent/src/index.ts");

const FAKE = fileURLToPath(new URL("../packages/external-agent/testing/fake-acp-agent.mjs", import.meta.url));
const localTools = browserToolDeclarations("local");
const chatTools = browserToolDeclarations("chat");

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function fakeAdapter(scenario, envExtra = {}) {
  const log = join(tempDir("pib-acp-"), "frames.jsonl");
  const adapter = createAcpAdapter({
    id: "fake",
    displayName: "Fake ACP",
    command: process.execPath,
    args: [FAKE],
    versionArgs: [FAKE, "--version"],
    minVersion: "0.2.0",
  });
  return { log, adapter, env: { ...process.env, FAKE_ACP_SCENARIO: scenario, FAKE_ACP_LOG: log, ...envExtra } };
}

/** The descriptor reads the ambient environment, so a test pins it for the adapter's lifetime. */
function withEnv(values, run) {
  const previous = new Map(Object.keys(values).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) process.env[key] = value;
  const restore = () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  return Promise.resolve(run()).finally(restore);
}

function frames(log) {
  return readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function sent(log, method) {
  return frames(log).filter((frame) => frame.dir === "in" && frame.method === method);
}

function collector(decision = "reject") {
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
    cwd: tempDir("pib-acp-cwd-"),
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

test("acp adapter: a turn serves a browser tool call through the gateway", async () => {
  const { adapter, log, env } = fakeAdapter("tool-call");
  const { events, calls, host } = collector();
  await withEnv(env, () => withSession(adapter, startOptions("workspace"), host, async (session) => {
    const outcome = await session.prompt({ text: "list the tabs" });
    assert.equal(outcome.status, "completed");
    assert.match(outcome.text, /tool said: /u);
    assert.equal(session.resumeCursor(), "acp-session-1");
  }));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tool, BROWSER_TOOLS.tabs);
  // The agent reports its own tool rows; the gateway only serves the call.
  const start = events.find((event) => event.type === "tool-start");
  const end = events.find((event) => event.type === "tool-end");
  assert.equal(start.tool, BROWSER_TOOLS.tabs);
  assert.equal(end.tool, BROWSER_TOOLS.tabs);
  assert.match(end.output, /tabs: \[\]/u);
  assert.ok(events.some((event) => event.type === "thinking-delta"));
  assert.ok(events.some((event) => event.type === "text-delta"));

  const created = sent(log, "session/new")[0];
  const server = created.params.mcpServers[0];
  assert.equal(server.type, "http");
  assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/u);
  assert.match(server.headers[0].value, /^Bearer [a-f0-9]{64}$/u);
});

test("acp adapter: a tool update after the turn settled never synthesizes a started call", async () => {
  const { adapter, env } = fakeAdapter("late-tool");
  const { events, host } = collector();
  await withEnv(env, () => withSession(adapter, startOptions("read-only"), host, async (session) => {
    const outcome = await session.prompt({ text: "hello" });
    assert.equal(outcome.status, "completed");
    // Wait for the late tool notices to land after the turn settled, then give the last one
    // (the update for a call that never started) room to be processed.
    const deadline = Date.now() + 3000;
    while (!events.some((event) => event.type === "tool-end" && event.callId === "late-1") && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    await new Promise((resolve) => setTimeout(resolve, 150));
  }));
  const started = events.filter((event) => event.type === "tool-start");
  assert.deepEqual(started.map((event) => event.callId), ["late-1"], "only the call that really started is reported");
  assert.deepEqual(events.filter((event) => event.type === "tool-end").map((event) => event.callId), ["late-1"]);
});

test("acp adapter: chat mode offers only the read-only tools", async () => {
  const { adapter, log, env } = fakeAdapter("text-only");
  const { host } = collector();
  await withEnv(env, () => withSession(adapter, startOptions("read-only"), host, async (session) => {
    const outcome = await session.prompt({ text: "hello" });
    assert.equal(outcome.status, "completed");
    assert.equal(outcome.text, "hello world");
  }));
  // Chat mode is read-only by protocol: the agent is pinned to its own read-only mode.
  assert.deepEqual(sent(log, "session/set_mode").map((frame) => frame.params.modeId), ["read-only"]);
});

test("acp adapter: chat mode is refused when the agent has no read-only mode", async () => {
  for (const envExtra of [{ FAKE_ACP_NO_MODES: "1" }, { FAKE_ACP_NO_READONLY: "1" }]) {
    const { adapter, env } = fakeAdapter("text-only", envExtra);
    const { host } = collector();
    await withEnv(env, async () => {
      await assert.rejects(adapter.start(startOptions("read-only"), host), /只读档位/u);
    });
  }
});

test("acp adapter: a mode whose name only mentions read-only is not taken for one", async () => {
  // The first mode is the agent's default; its description must not make it pass for read-only,
  // and an id that negates the word must not either.
  const modes = {
    currentModeId: "default",
    availableModes: [
      { id: "default", name: "Default", description: "Full access. Use plan mode when you only want research." },
      { id: "no-read-only", name: "No read only", description: "Everything" },
    ],
  };
  const { adapter, env } = fakeAdapter("text-only", { FAKE_ACP_MODES: JSON.stringify(modes) });
  const { host } = collector();
  await withEnv(env, async () => {
    await assert.rejects(adapter.start(startOptions("read-only"), host), /只读档位/u);
  });
});

test("acp adapter: an agent that reports another mode after the pin is refused", async () => {
  const { adapter, env } = fakeAdapter("text-only", { FAKE_ACP_MODE_REPORT: "default" });
  const { host } = collector();
  await withEnv(env, async () => {
    await assert.rejects(adapter.start(startOptions("read-only"), host), /没有切到只读档位/u);
  });
});

test("acp adapter: an agent that never confirms the pin is refused", async () => {
  const { adapter, env } = fakeAdapter("text-only", { FAKE_ACP_MODE_SILENT: "1" });
  const { host } = collector();
  await withEnv(env, async () => {
    // `session/set_mode` answers with nothing, so an agent that reports no mode cannot be proven
    // read-only; it must not run with its own permissions.
    await assert.rejects(adapter.start(startOptions("read-only"), host), /没有确认切到只读档位/u);
  });
});

test("acp adapter: a session already in the read-only mode needs no switch", async () => {
  const { adapter, log, env } = fakeAdapter("text-only", { FAKE_ACP_ALREADY_READONLY: "1" });
  const { host } = collector();
  await withEnv(env, () => withSession(adapter, startOptions("read-only"), host, async (session) => {
    const outcome = await session.prompt({ text: "hello" });
    assert.equal(outcome.status, "completed");
  }));
  assert.equal(sent(log, "session/set_mode").length, 0);
});

test("acp adapter: an agent that leaves the read-only mode mid-turn stops the turn", async () => {
  const { adapter, env } = fakeAdapter("text-only", { FAKE_ACP_MODE_DRIFT: "1" });
  const { events, host } = collector();
  await withEnv(env, () => withSession(adapter, startOptions("read-only"), host, async (session) => {
    const outcome = await session.prompt({ text: "hello" });
    assert.equal(outcome.status, "failed");
    assert.match(outcome.error, /离开了只读档位/u);
    assert.equal(session.alive, false, "the session is abandoned, so the next message cannot reuse it");
  }));
  assert.equal(events.filter((event) => event.type === "error").length, 0, "the turn carries the reason itself");
});

test("acp adapter: an agent that leaves the read-only mode while idle is abandoned", async () => {
  const { adapter, env } = fakeAdapter("text-only", { FAKE_ACP_MODE_DRIFT_IDLE: "1" });
  const { events, host } = collector();
  await withEnv(env, async () => {
    const session = await adapter.start(startOptions("read-only"), host);
    assert.equal((await session.prompt({ text: "hello" })).status, "completed");
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(session.alive, false, "the session no longer runs with an unpinned mode");
    assert.ok(events.some((event) => event.type === "error" && /离开了只读档位/u.test(event.message)));
    await session.dispose();
  });
});

test("acp adapter: a mode change after a stop still ends the session", async () => {
  const { adapter, env } = fakeAdapter("slow", { FAKE_ACP_MODE_DRIFT_AFTER_CANCEL: "1" });
  const { events, host } = collector();
  await withEnv(env, () => withSession(adapter, startOptions("read-only"), host, async (session) => {
    const running = session.prompt({ text: "wait" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await session.interrupt();
    assert.equal((await running).status, "interrupted");
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(session.alive, false, "a mode change after a stop is not dropped");
  }));
  assert.ok(events.some((event) => event.type === "error" && /离开了只读档位/u.test(event.message)));
});

test("acp adapter: a stop pressed while the model is being set does not start a turn", async () => {
  const { adapter, log, env } = fakeAdapter("text-only", { FAKE_ACP_SLOW_SET_CONFIG: "600" });
  const { host } = collector();
  await withEnv(env, () => withSession(adapter, startOptions("workspace"), host, async (session) => {
    const running = session.prompt({ text: "hello", model: "model-b" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await session.interrupt();
    assert.equal((await running).status, "interrupted");
  }));
  assert.equal(sent(log, "session/prompt").length, 0, "no prompt reached the agent");
});

test("acp adapter: a pin that is released again inside the window is refused", async () => {
  const { adapter, env } = fakeAdapter("text-only", { FAKE_ACP_MODE_DOUBLE_REPORT: "1" });
  const { host } = collector();
  await withEnv(env, async () => {
    await assert.rejects(adapter.start(startOptions("read-only"), host), /在确认只读档位后又切走了/u);
  });
});

test("acp adapter: an approval is answered with the host's policy", async () => {
  const allowed = fakeAdapter("permission");
  const first = collector("allow");
  await withEnv(allowed.env, () => withSession(allowed.adapter, startOptions("workspace"), first.host, async (session) => {
    const outcome = await session.prompt({ text: "run echo" });
    assert.equal(outcome.text, "ran the command");
  }));
  assert.equal(first.permissions.length, 1);
  assert.equal(first.permissions[0].kind, "command");
  assert.deepEqual(first.permissions[0].options.map((option) => option.kind), ["allow", "deny"]);
  const answered = sent(allowed.log, "session/prompt");
  assert.equal(answered.length, 1);
  const end = first.events.find((event) => event.type === "tool-end");
  assert.equal(end.isError, undefined);

  const refused = fakeAdapter("permission");
  const second = collector("reject");
  await withEnv(refused.env, () => withSession(refused.adapter, startOptions("workspace"), second.host, async (session) => {
    const outcome = await session.prompt({ text: "run echo" });
    assert.equal(outcome.text, "declined");
  }));
  assert.equal(second.events.find((event) => event.type === "tool-end").isError, true);
});

test("acp adapter: a failed prompt reports the agent's error", async () => {
  const { adapter, env } = fakeAdapter("error");
  const { host } = collector();
  await withEnv(env, () => withSession(adapter, startOptions("workspace"), host, async (session) => {
    const outcome = await session.prompt({ text: "hello" });
    assert.equal(outcome.status, "failed");
    assert.match(outcome.error, /boom/u);
  }));
});

test("acp adapter: a turn that hits a limit is reported as failed", async () => {
  const { adapter, env } = fakeAdapter("max-tokens");
  const { host } = collector();
  await withEnv(env, () => withSession(adapter, startOptions("workspace"), host, async (session) => {
    const outcome = await session.prompt({ text: "hello" });
    assert.equal(outcome.status, "failed");
    assert.match(outcome.error, /输出上限/u);
  }));
});

test("acp adapter: interrupt cancels the turn", async () => {
  const { adapter, log, env } = fakeAdapter("slow");
  const { host } = collector();
  await withEnv(env, () => withSession(adapter, startOptions("workspace"), host, async (session) => {
    const running = session.prompt({ text: "wait" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await session.interrupt();
    const outcome = await running;
    assert.equal(outcome.status, "interrupted");
  }));
  assert.equal(sent(log, "session/cancel").length, 1);
});

test("acp adapter: a turn states the model and effort it runs with", async () => {
  const { adapter, log, env } = fakeAdapter("text-only");
  const { host } = collector();
  await withEnv(env, () => withSession(adapter, startOptions("workspace", { model: "model-a", effort: "low" }), host, async (session) => {
    await session.prompt({ text: "first" });
    await session.prompt({ text: "second", model: "model-b", effort: "high" });
  }));
  const options = sent(log, "session/set_config_option").map((frame) => [frame.params.configId, frame.params.value]);
  assert.deepEqual(options, [["model", "model-a"], ["reasoning_effort", "low"], ["model", "model-b"], ["reasoning_effort", "high"]]);
});

test("acp adapter: a classic agent switches models with session/set_model", async () => {
  const { adapter, log, env } = fakeAdapter("text-only", { FAKE_ACP_MODELS: "classic" });
  const { host } = collector();
  await withEnv(env, () => withSession(adapter, startOptions("workspace"), host, async (session) => {
    await session.prompt({ text: "first", model: "model-b" });
  }));
  assert.deepEqual(sent(log, "session/set_model").map((frame) => frame.params.modelId), ["model-b"]);
  const capabilities = await withEnv(env, () => adapter.capabilities());
  assert.deepEqual(capabilities.models, [{ id: "model-a", name: "Model A" }, { id: "model-b", name: "Model B" }]);
});

test("acp adapter: capabilities read models and efforts from a session", async () => {
  const { adapter, env } = fakeAdapter("text-only");
  const capabilities = await withEnv(env, () => adapter.capabilities());
  assert.deepEqual(capabilities.models, [{ id: "model-a", name: "Model A" }, { id: "model-b", name: "Model B" }]);
  assert.deepEqual(capabilities.efforts, ["low", "high"]);
  assert.equal(capabilities.toolInjection, "acp-mcp-http");
  assert.equal(capabilities.supportsResume, true);
  assert.equal(capabilities.supportsSteer, false);
  assert.equal(capabilities.supportsImages, false);
});

test("acp adapter: a resumed session keeps its id, and a lost one starts a new session", async () => {
  const resumed = fakeAdapter("text-only");
  const first = collector();
  await withEnv(resumed.env, () => withSession(resumed.adapter, startOptions("workspace", { resumeCursor: "acp-old" }), first.host, async (session) => {
    assert.equal(session.resumeCursor(), "acp-old");
  }));
  assert.equal(sent(resumed.log, "session/resume")[0].params.sessionId, "acp-old");
  assert.equal(sent(resumed.log, "session/new").length, 0);

  const lost = fakeAdapter("text-only", { FAKE_ACP_RESUME: "fail" });
  const second = collector();
  await withEnv(lost.env, () => withSession(lost.adapter, startOptions("workspace", { resumeCursor: "acp-old" }), second.host, async (session) => {
    assert.equal(session.resumeCursor(), "acp-session-1");
  }));
  assert.equal(sent(lost.log, "session/new").length, 1);
});

test("acp adapter: an agent that cannot take tools is refused", async () => {
  const { adapter, env } = fakeAdapter("text-only", { FAKE_ACP_NO_HTTP: "1" });
  const { host } = collector();
  await withEnv(env, async () => {
    await assert.rejects(adapter.start(startOptions("workspace"), host), /mcpCapabilities\.http/u);
  });
});

test("acp adapter: probe reads the version and refuses a missing executable", async () => {
  const { adapter, env } = fakeAdapter("text-only");
  const ready = await withEnv(env, () => adapter.probe());
  assert.equal(ready.available, true);
  assert.equal(ready.version, "0.9.9");
  assert.equal(ready.versionSupported, true);

  const missing = await createAcpAdapter({ id: "missing", displayName: "Missing", command: join(tempDir("pib-acp-missing-"), "agent"), args: [] }).probe();
  assert.equal(missing.available, false);
});

test("acp adapter: a mode reported while replaying does not skip the pin", async () => {
  // The agent reports the read-only mode while it replays and answers with another one: neither can
  // be trusted over the other, so the pin has to be set and confirmed by the agent itself.
  const { adapter, log, env } = fakeAdapter("text-only", { FAKE_ACP_REPLAY_MODE: "1" });
  const { host } = collector();
  await withEnv(env, () => withSession(adapter, startOptions("read-only", { resumeCursor: "acp-old" }), host, async (session) => {
    assert.equal(session.alive, true);
  }));
  assert.deepEqual(sent(log, "session/set_mode").map((frame) => frame.params.modeId), ["read-only"]);
});

test("acp adapter: a replayed mode the agent never confirms refuses the session", async () => {
  const { adapter, env } = fakeAdapter("text-only", { FAKE_ACP_REPLAY_MODE: "1", FAKE_ACP_MODE_SILENT: "1" });
  const { host } = collector();
  await withEnv(env, async () => {
    await assert.rejects(adapter.start(startOptions("read-only", { resumeCursor: "acp-old" }), host), /没有确认切到只读档位/u);
  });
});
