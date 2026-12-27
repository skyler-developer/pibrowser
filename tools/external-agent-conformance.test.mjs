// The provider conformance suite (ADR 0040 decision 13): every adapter must pass the same cases —
// start → prompt → tool call → permission → interrupt → resume — against its own scripted stand-in.
// A new provider adds one row to PROVIDERS and nothing else; the cases below never change.
// Run: pnpm test

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

register("./ts-resolve.mjs", import.meta.url);

const { browserToolDeclarations, createAcpAdapter, createClaudeAdapter, createCodexAdapter } = await import("../packages/external-agent/src/index.ts");

const testing = (name) => fileURLToPath(new URL(`../packages/external-agent/testing/${name}`, import.meta.url));
const localTools = browserToolDeclarations("local");

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function frames(log) {
  return readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

/** What one provider needs to be stood in for: its scripted process and how its frames are read. */
const PROVIDERS = [
  {
    name: "codex",
    scenarios: { toolCall: "tool-call", permission: "approval", slow: "slow" },
    adapter: (env, interruptGraceMs) => createCodexAdapter({ command: process.execPath, appServerArgs: [testing("fake-codex-app-server.mjs")], env, ...(interruptGraceMs ? { interruptGraceMs } : {}) }),
    env: (scenario, log) => ({ FAKE_CODEX_SCENARIO: scenario, FAKE_CODEX_LOG: log }),
    ignoreCancel: { FAKE_CODEX_IGNORE_INTERRUPT: "1" },
    resumed: (log) => frames(log).some((frame) => frame.dir === "in" && frame.method === "thread/resume"),
    // `thread/resume` cannot redeclare a thread's tools or its isolation, so a read-only
    // conversation starts a fresh isolated thread instead of inheriting a wider one.
    chatResumes: false,
    readOnly: (log) => {
      const started = frames(log).find((frame) => frame.dir === "in" && frame.method === "thread/start");
      return started?.params?.isolatedDynamicTools === true
        && (started.params.dynamicTools ?? []).map((tool) => tool.name).join() === "browser_tabs,browser_read_page";
    },
    cursor: "thr_old",
  },
  {
    name: "claude",
    scenarios: { toolCall: "tool-call", permission: "permission", slow: "slow" },
    adapter: (env, interruptGraceMs) => createClaudeAdapter({ command: process.execPath, commandArgs: [testing("fake-claude-cli.mjs")], env, ...(interruptGraceMs ? { interruptGraceMs } : {}) }),
    env: (scenario, log) => ({ FAKE_CLAUDE_SCENARIO: scenario, FAKE_CLAUDE_LOG: log }),
    ignoreCancel: { FAKE_CLAUDE_IGNORE_INTERRUPT: "1" },
    resumed: (log) => frames(log).some((frame) => frame.dir === "args" && frame.args.includes("--resume")),
    chatResumes: true,
    readOnly: (log) => {
      const args = frames(log).find((frame) => frame.dir === "args" && frame.args.includes("--print"))?.args ?? [];
      return args[args.indexOf("--tools") + 1] === ""
        && args[args.indexOf("--allowedTools") + 1] === "mcp__pibrowser__browser_tabs,mcp__pibrowser__browser_read_page"
        && args[args.indexOf("--permission-prompts") + 1] === "none";
    },
    cursor: "sess-old",
  },
  {
    name: "acp",
    scenarios: { toolCall: "tool-call", permission: "permission", slow: "slow" },
    adapter: (env, interruptGraceMs) => createAcpAdapter({ id: "fake-acp", displayName: "Fake ACP", command: process.execPath, args: [testing("fake-acp-agent.mjs")] }, { ...(interruptGraceMs ? { interruptGraceMs } : {}) }),
    env: (scenario, log) => ({ FAKE_ACP_SCENARIO: scenario, FAKE_ACP_LOG: log }),
    ignoreCancel: { FAKE_ACP_IGNORE_CANCEL: "1" },
    // The ACP adapter reads the ambient environment, which this row pins around the session.
    ambient: true,
    resumed: (log) => frames(log).some((frame) => frame.dir === "in" && frame.method === "session/resume"),
    chatResumes: true,
    readOnly: (log) => {
      const pinned = frames(log).find((frame) => frame.dir === "in" && frame.method === "session/set_mode");
      const listed = frames(log).filter((frame) => frame.dir === "mcp").at(-1);
      return pinned?.params?.modeId === "read-only" && (listed?.tools ?? []).join() === "browser_tabs,browser_read_page";
    },
    cursor: "acp-old",
  },
];

/** A host that answers by kind, so one decision covers every provider's own option vocabulary. */
function host(decision) {
  const events = [];
  const calls = [];
  const permissions = [];
  return {
    events,
    calls,
    permissions,
    onEvent: (event) => events.push(event),
    callTool: async (request) => {
      calls.push(request);
      return { content: [{ type: "text", text: "tabs: []" }] };
    },
    requestPermission: async (request) => {
      permissions.push(request);
      const wanted = decision === "allow" ? ["allow", "allow-session"] : ["deny", "cancel"];
      return request.options.find((option) => wanted.includes(option.kind))?.id ?? null;
    },
  };
}

function startOptions(overrides = {}) {
  return { cwd: tempDir("pib-conformance-cwd-"), policy: "workspace", tools: localTools, ...overrides };
}

/** Runs one case with the provider's scripted process and always disposes the session. */
async function withProvider(provider, scenario, run, decision = "deny") {
  const log = join(tempDir("pib-conformance-"), "frames.jsonl");
  const environment = { ...process.env, ...provider.env(scenario, log) };
  const previous = new Map(Object.keys(provider.env(scenario, log)).map((key) => [key, process.env[key]]));
  if (provider.ambient) for (const [key, value] of Object.entries(provider.env(scenario, log))) process.env[key] = value;
  try {
    const adapter = provider.adapter(environment);
    const context = host(decision);
    const session = await adapter.start(startOptions(), context);
    try {
      await run(session, context, log);
    } finally {
      await session.dispose();
    }
  } finally {
    if (provider.ambient) {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }
}

/** Runs one case in chat mode, where the tool surface must be read-only by protocol. */
async function withReadOnlyProvider(provider, scenario, run) {
  const log = join(tempDir("pib-conformance-"), "frames.jsonl");
  const environment = { ...process.env, ...provider.env(scenario, log) };
  const previous = new Map(Object.keys(provider.env(scenario, log)).map((key) => [key, process.env[key]]));
  if (provider.ambient) for (const [key, value] of Object.entries(provider.env(scenario, log))) process.env[key] = value;
  try {
    const adapter = provider.adapter(environment);
    const context = host("deny");
    const session = await adapter.start({ ...startOptions(), policy: "read-only", tools: browserToolDeclarations("chat") }, context);
    try {
      await run(session, context, log);
    } finally {
      await session.dispose();
    }
  } finally {
    if (provider.ambient) {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }
}

/** Starts a provider's session without disposing it, for a case that has to look at the session or
 * its frames after it ended; the caller restores the ambient environment. */
async function startProvider(provider, scenario, options = {}, decision = "deny") {
  const log = join(tempDir("pib-conformance-"), "frames.jsonl");
  const environment = { ...process.env, ...provider.env(scenario, log) };
  const previous = new Map(Object.keys(provider.env(scenario, log)).map((key) => [key, process.env[key]]));
  if (provider.ambient) for (const [key, value] of Object.entries(provider.env(scenario, log))) process.env[key] = value;
  const session = await provider.adapter(environment).start(startOptions(options), host(decision));
  return {
    session,
    log,
    restore() {
      if (!provider.ambient) return;
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
}

for (const provider of PROVIDERS) {
  test(`conformance ${provider.name}: a prompt runs, serves a tool call and answers`, async () => {
    await withProvider(provider, provider.scenarios.toolCall, async (session, context) => {
      const outcome = await session.prompt({ text: "list the tabs" });
      assert.equal(outcome.status, "completed");
      assert.ok(outcome.text.length > 0, "the turn produced an answer");
      assert.ok(session.resumeCursor(), "the session has a resume cursor");
      assert.deepEqual(context.calls.map((call) => call.tool), ["browser_tabs"]);
      assert.ok(context.events.some((event) => event.type === "tool-start"), "the tool call started");
      assert.ok(context.events.some((event) => event.type === "tool-end"), "the tool call ended");
    });
  });

  test(`conformance ${provider.name}: the host's answer decides a permission`, async () => {
    await withProvider(provider, provider.scenarios.permission, async (session, context) => {
      const outcome = await session.prompt({ text: "run echo" });
      assert.equal(context.permissions.length, 1);
      assert.equal(outcome.text, "declined");
    }, "deny");
    await withProvider(provider, provider.scenarios.permission, async (session, context) => {
      const outcome = await session.prompt({ text: "run echo" });
      assert.equal(context.permissions.length, 1);
      assert.equal(outcome.text, "ran the command");
    }, "allow");
  });

  test(`conformance ${provider.name}: interrupt ends the turn and a second prompt is refused`, async () => {
    await withProvider(provider, provider.scenarios.slow, async (session) => {
      const running = session.prompt({ text: "wait" });
      await new Promise((resolve) => setTimeout(resolve, 200));
      await assert.rejects(session.prompt({ text: "second" }), /上一轮/u);
      await session.interrupt();
      assert.equal((await running).status, "interrupted");
    });
  });

  test(`conformance ${provider.name}: a session resumes from its cursor`, async () => {
    const log = join(tempDir("pib-conformance-"), "frames.jsonl");
    const environment = { ...process.env, ...provider.env(provider.scenarios.toolCall, log) };
    const previous = new Map(Object.keys(provider.env(provider.scenarios.toolCall, log)).map((key) => [key, process.env[key]]));
    if (provider.ambient) for (const [key, value] of Object.entries(provider.env(provider.scenarios.toolCall, log))) process.env[key] = value;
    try {
      const adapter = provider.adapter(environment);
      const context = host("deny");
      const session = await adapter.start(startOptions({ resumeCursor: provider.cursor }), context);
      try {
        assert.ok(session.resumeCursor(), "the session reports a cursor");
        assert.ok(provider.resumed(log), "the provider was asked to resume");
      } finally {
        await session.dispose();
      }
    } finally {
      if (provider.ambient) {
        for (const [key, value] of previous) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }
  });

  test(`conformance ${provider.name}: chat mode offers only the read-only tools`, async () => {
    await withReadOnlyProvider(provider, provider.scenarios.toolCall, async (session, context, log) => {
      const outcome = await session.prompt({ text: "list the tabs" });
      assert.equal(outcome.status, "completed");
      assert.deepEqual(context.calls.map((call) => call.tool), ["browser_tabs"], "only a read-only tool was served");
      assert.ok(provider.readOnly(log), "the provider's own surface is restricted to the read-only pair");
    });
  });

  test(`conformance ${provider.name}: a session reports whether it can still take a prompt`, async () => {
    const { session, restore } = await startProvider(provider, provider.scenarios.toolCall);
    try {
      assert.equal(session.alive, true, "a new session can take a prompt");
      await session.dispose();
      assert.equal(session.alive, false, "a disposed session cannot");
    } finally {
      restore();
    }
  });

  test(`conformance ${provider.name}: a chat session continues its thread only where it can be re-pinned`, async () => {
    const { session, log, restore } = await startProvider(provider, provider.scenarios.toolCall, {
      policy: "read-only",
      tools: browserToolDeclarations("chat"),
      resumeCursor: provider.cursor,
    });
    try {
      assert.equal(provider.resumed(log), provider.chatResumes, "a read-only session must not inherit a thread it cannot re-isolate");
    } finally {
      await session.dispose();
      restore();
    }
  });

  test(`conformance ${provider.name}: a prompt after an interrupted turn still runs`, async () => {
    await withProvider(provider, provider.scenarios.slow, async (session) => {
      const running = session.prompt({ text: "wait" });
      await new Promise((resolve) => setTimeout(resolve, 200));
      await session.interrupt();
      assert.equal((await running).status, "interrupted");
      // The next turn must not be refused, and the session that answered the first one is still
      // the one that answers it.
      const second = session.prompt({ text: "again" });
      await new Promise((resolve) => setTimeout(resolve, 200));
      await session.interrupt();
      assert.equal((await second).status, "interrupted");
      assert.equal(session.alive, true, "an interrupted session can take the next prompt");
    });
  });

  test(`conformance ${provider.name}: an agent that ignores the cancel is cut off`, async () => {
    const log = join(tempDir("pib-conformance-"), "frames.jsonl");
    const own = { ...provider.env(provider.scenarios.slow, log), ...provider.ignoreCancel };
    const environment = { ...process.env, ...own };
    const previous = new Map(Object.keys(own).map((key) => [key, process.env[key]]));
    if (provider.ambient) for (const [key, value] of Object.entries(own)) process.env[key] = value;
    try {
      const session = await provider.adapter(environment, 300).start(startOptions(), host("deny"));
      const running = session.prompt({ text: "wait" });
      await new Promise((resolve) => setTimeout(resolve, 200));
      await session.interrupt();
      const outcome = await running;
      assert.equal(outcome.status, "interrupted", "the turn is settled even though the agent never answered the cancel");
      assert.equal(session.alive, false, "the session is abandoned so nothing keeps running");
      await session.dispose();
    } finally {
      if (provider.ambient) {
        for (const [key, value] of previous) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }
  });
}
