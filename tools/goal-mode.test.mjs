// Goal mode (ADR 0029): the agent-core extension continues a local-mode prompt until the model
// reports its goal complete or blocked, or the turn budget runs out; the panel renders the goal's
// progress and never labels an unmet goal as a plain 完成. Run with: pnpm test

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { register } from "node:module";

// agent-core sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

const { createGoalMode, goalPromptNote, GOAL_TOOL, GOAL_BLOCKED_STREAK } = await import("../packages/agent-core/src/goal.ts");
const { createBrowserAgentSession } = await import("../packages/agent-core/src/index.ts");
const { SessionManager } = await import("../packages/agent-core/src/fork-session.ts");

/** A pi stand-in that records the registered tool and the settle handler. */
function fakePi() {
  const pi = { tool: null, settle: null };
  pi.registerTool = (tool) => {
    pi.tool = tool;
  };
  pi.on = (event, handler) => {
    if (event === "agent_before_settle") pi.settle = handler;
  };
  return pi;
}

/** A goal mode wired to a fake pi, with the recorded events. */
function setup(maxTurns = 8, objective = "把这三个页面的价格整理成表格") {
  const events = [];
  const mode = createGoalMode({ onEvent: (event) => events.push(event) });
  const pi = fakePi();
  mode.extension(pi);
  const settle = (outcome = "completed") => pi.settle({ outcome, entries: [] });
  const report = (status, summary) => pi.tool.execute("call-1", { status, summary });
  mode.start(objective, maxTurns);
  return { mode, pi, events, settle, report };
}

test("without a started goal the extension neither continues nor accepts reports", () => {
  const mode = createGoalMode({ onEvent: () => assert.fail("no event expected") });
  const pi = fakePi();
  mode.extension(pi);
  assert.equal(pi.tool.name, GOAL_TOOL);
  assert.equal(pi.settle({ outcome: "completed", entries: [] }), undefined);
  assert.equal(mode.outcome(), null);
  assert.equal(mode.active(), false);
});

test("a started goal continues after a stop without a report and restates the objective", async () => {
  const { events, settle, report, mode } = setup();
  assert.deepEqual(events, [{ kind: "goal", status: "active", turns: 1, maxTurns: 8 }]);
  // The tool refuses before a report is made only when no goal is active; here it is.
  const result = await settle();
  assert.equal(result.continue, true);
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].type, "custom_message");
  assert.match(result.entries[0].content, /run 2 of 8/);
  assert.match(result.entries[0].content, /把这三个页面的价格整理成表格/);
  assert.match(result.entries[0].content, /stopped without calling update_goal/);
  assert.equal(events.at(-1).status, "active");
  assert.equal(events.at(-1).turns, 2);
  assert.equal(mode.active(), true);
  await report("complete", "checked the table on page 2");
  assert.deepEqual(mode.outcome(), { status: "complete", turns: 2, maxTurns: 8, reason: "checked the table on page 2" });
  // Once complete the settle boundary lets the run end.
  assert.equal(settle(), undefined);
  assert.equal(events.at(-1).status, "complete");
});

test("the same obstacle reported three runs in a row stops the goal as blocked", async () => {
  const { events, settle, report, mode } = setup(8);
  await report("blocked", "需要登录");
  const first = await settle();
  assert.match(first.entries[0].content, /You reported this obstacle: 需要登录/);
  await report("blocked", "需要登录");
  await settle();
  await report("blocked", "需要登录");
  assert.equal(settle(), undefined, "the streak is complete, so no further run is requested");
  assert.equal(mode.outcome().status, "blocked");
  assert.equal(mode.outcome().reason, "需要登录");
  assert.equal(events.at(-1).status, "blocked");
});

test("a different obstacle starts the blocked streak over", async () => {
  const { settle, report, mode } = setup(8);
  for (let index = 1; index < GOAL_BLOCKED_STREAK; index += 1) {
    await report("blocked", `障碍 ${index}`);
    assert.notEqual(settle(), undefined, `obstacle ${index} is new, so the goal continues`);
  }
  assert.equal(mode.outcome(), null, "an active goal has no outcome yet");
  assert.equal(mode.active(), true);
});

test("the goal stops at the turn budget", () => {
  const { events, settle, mode } = setup(2);
  const continued = settle();
  assert.equal(continued.continue, true);
  assert.equal(settle(), undefined);
  assert.equal(mode.outcome().status, "budget");
  assert.equal(events.at(-1).reason, "Turn budget of 2 reached.");
});

test("a failed run, a handoff and a stop each end the goal without continuing", async () => {
  const failed = setup();
  assert.equal(failed.settle("error"), undefined);
  assert.equal(failed.mode.outcome().status, "unmarked");
  assert.equal(failed.events.at(-1).status, "unmarked");

  const handed = setup();
  handed.mode.handoff("A page needs the user to sign in.");
  assert.equal(handed.settle(), undefined);
  assert.equal(handed.mode.outcome().status, "handoff");
  assert.equal(handed.events.at(-1).status, "handoff");
  assert.match((await handed.report("complete", "x")).content[0].text, /No goal is active/);

  const stopped = setup();
  const before = stopped.events.length;
  stopped.mode.stop("The task stopped before the goal was reported.");
  assert.equal(stopped.events.length, before, "the task's own cancelled or error event already said how it ended");
  assert.equal(stopped.settle(), undefined);
  assert.deepEqual(stopped.mode.outcome(), { status: "unmarked", turns: 1, maxTurns: 8, reason: "The task stopped before the goal was reported." });
});

test("the prompt note states the goal rules and the budget", () => {
  const note = goalPromptNote(8);
  assert.match(note, /Goal mode is on for this task/);
  assert.match(note, /up to 8 model runs/);
  assert.match(note, /update_goal\(\{ status: "complete", summary \}\)/);
});

test("the panel shows the goal's progress and never labels an unmet goal 完成", async () => {
  globalThis.window = { piBrowserUiLanguage: "zh" };
  const { entriesFor } = await import("../apps/desktop/src/renderer/src/agent-entries.ts");
  const key = { current: 0 };
  const task = { startedAt: 0 };
  const row = (event) => entriesFor(event, key, task).map((entry) => entry.text);
  assert.deepEqual(row({ kind: "goal", status: "active", turns: 2, maxTurns: 8 }), ["目标模式 · 第 2/8 轮"]);
  assert.deepEqual(row({ kind: "goal", status: "budget", turns: 8, maxTurns: 8 }), ["目标未完成：已达 8 轮上限"]);
  assert.deepEqual(row({ kind: "goal", status: "handoff", turns: 1, maxTurns: 8 }), ["目标已暂停：有一步需要你亲手完成，做完后可再次发送继续"]);
  const done = (goal) => row({ kind: "done", id: 1, text: "", sessionFile: "", completion: "done-warnings", goal });
  assert.deepEqual(done({ status: "budget", turns: 8, maxTurns: 8 }), ["目标未完成"]);
  assert.deepEqual(done({ status: "complete", turns: 3, maxTurns: 8 }), ["完成"]);
});

// ---------------------------------------------------------------- real pi session

function sse(...chunks) {
  return `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
}

const usage = { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } };
const textTurn = (text) => sse(
  { id: "chatcmpl-goal", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
  { id: "chatcmpl-goal", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage },
);
const toolTurn = (name, args) => sse(
  { id: "chatcmpl-goal", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call-goal", type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] },
  { id: "chatcmpl-goal", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage },
);

/** Answers each model request from the script; the last entry repeats. */
function scriptedServer(script) {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      requests.push(JSON.parse(raw || "{}"));
      res.statusCode = 200;
      res.setHeader("content-type", "text/event-stream");
      res.end(script[Math.min(requests.length - 1, script.length - 1)]);
    });
  });
  return { server, requests };
}

test("a real pi session continues the goal until update_goal reports complete", async () => {
  const { server, requests } = scriptedServer([textTurn("第一步做完了"), toolTurn("update_goal", { status: "complete", summary: "核对了页面上的价格表" }), textTurn("全部完成")]);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const agentDir = mkdtempSync(join(tmpdir(), "pibrowser-goal-agent-"));
  const cwd = mkdtempSync(join(tmpdir(), "pibrowser-goal-cwd-"));
  const events = [];
  const mode = createGoalMode({ onEvent: (event) => events.push(event) });
  try {
    const session = await createBrowserAgentSession({
      cwd,
      agentDir,
      provider: { id: "custom-openai-goal", name: "Goal Provider", model: "goal-model", custom: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: "openai-completions", models: [{ id: "goal-model", name: "Goal Model" }] } },
      apiKey: "sk-goal",
      systemPrompt: "You are a local agent.",
      extensions: [mode.extension, (pi) => pi.registerTool({ name: "unlisted", label: "Unlisted", description: "Never in the tool list.", parameters: { type: "object", properties: {} }, async execute() { return { content: [{ type: "text", text: "never" }], details: {} }; } })],
      // This test pins pi's allowlist semantics itself; the worker now omits `tools` for local mode
      // and deactivates update_goal by filtering the session's own active list (ADR 0032).
      tools: [GOAL_TOOL],
      sessionManager: SessionManager.create(cwd, join(agentDir, "sessions")),
    });
    // pi drops a registered tool that is not in an explicit tool list: that is why an allowlist
    // has to name update_goal for it to exist at all.
    assert.deepEqual(session.getAllTools().map((tool) => tool.name).filter((name) => name === "unlisted"), []);
    assert.deepEqual(session.getActiveToolNames(), ["update_goal"]);
    session.setActiveToolsByName([]);
    assert.deepEqual(session.getActiveToolNames(), [], "an active goal prompt re-activates the tool; a plain prompt leaves it off");
    session.setActiveToolsByName([GOAL_TOOL]);

    mode.start("把价格整理成表格", 8);
    await session.prompt("把价格整理成表格");

    assert.equal(requests.length, 3, "the first run stops without a report, the second reports, the third wraps up");
    assert.ok(requests[0].tools.some((tool) => tool.function.name === "update_goal"), "the model is offered update_goal");
    assert.match(JSON.stringify(requests[1].messages), /Goal mode, run 2 of 8/);
    assert.match(JSON.stringify(requests[1].messages), /stopped without calling update_goal/);
    assert.match(JSON.stringify(requests[2].messages), /Goal recorded as complete/);
    assert.deepEqual(events.map((event) => event.status), ["active", "active", "complete"]);
    assert.equal(mode.outcome().status, "complete");
    assert.equal(mode.outcome().turns, 2);
    session.dispose();
  } finally {
    server.close();
    rmSync(agentDir, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});
