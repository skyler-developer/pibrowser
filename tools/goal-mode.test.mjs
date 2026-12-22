// Goal mode (ADR 0029): the agent-core extension continues a local-mode prompt until the model
// reports its goal complete or blocked, or the turn budget runs out; the panel renders the goal's
// progress and never labels an unmet goal as a plain 完成. Run with: pnpm test

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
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
const { emptyBrowserEvidence } = await import("../packages/agent-core/src/browser-evidence.ts");

/** A pi stand-in that records the registered tool and the settle handler. */
function fakePi() {
  const pi = { tool: null, handlers: {} };
  pi.registerTool = (tool) => {
    pi.tool = tool;
  };
  pi.on = (event, handler) => {
    pi.handlers[event] = handler;
  };
  return pi;
}

/** A goal mode wired to a fake pi, with the recorded events. */
function setup(maxTurns = 8, objective = "把这三个页面的价格整理成表格", cwd = tmpdir()) {
  const events = [];
  const mode = createGoalMode({ cwd, onEvent: (event) => events.push(event) });
  const pi = fakePi();
  mode.extension(pi);
  const settle = (outcome = "completed", pendingMessages = [], llmMessages = [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Result" }] }]) => pi.handlers.agent_before_settle({ outcome, entries: [], context: { pendingMessages, llmMessages } });
  const report = (status, summary, evidence, next_step) => pi.tool.execute("report", { status, summary, evidence, next_step });
  const observe = (toolName, toolCallId, text, extra = {}) => pi.handlers.tool_result({ toolName, toolCallId, isError: false, input: {}, content: [{ type: "text", text }], ...extra });
  mode.start(objective, maxTurns);
  return { mode, pi, events, settle, report, observe };
}

const receipt = (id, status, extra = {}) => ({ ...emptyBrowserEvidence(), request_id: id, status, ...extra });

test("without a started goal the extension neither continues nor accepts reports", () => {
  const mode = createGoalMode({ cwd: tmpdir(), onEvent: () => assert.fail("no event expected") });
  const pi = fakePi();
  mode.extension(pi);
  assert.equal(pi.tool.name, GOAL_TOOL);
  assert.equal(pi.handlers.agent_before_settle({ outcome: "completed", entries: [] }), undefined);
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
  assert.match(result.entries[0].content, /Take the next concrete step/);
  assert.equal(events.at(-1).status, "active");
  assert.equal(events.at(-1).turns, 2);
  assert.equal(mode.active(), true);
  mode.recordBrowserReceipt(receipt("page-2", "ok", { value: "price table" }));
  await report("complete", "checked the table on page 2", ["browser:page-2"]);
  assert.equal(mode.outcome(), null, "a completion report is finalized at the settle boundary");
  assert.equal(settle(), undefined);
  assert.deepEqual(mode.outcome(), { status: "complete", turns: 2, maxTurns: 8, reason: "checked the table on page 2", evidence: ["browser:page-2"] });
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

test("repeated reports of the same obstacle count as one run", async () => {
  const { settle, report, mode } = setup();
  const obstacle = "缺少报价";
  for (let index = 0; index < GOAL_BLOCKED_STREAK; index += 1) {
    const response = await report("blocked", obstacle);
    assert.match(response.content[0].text, /1 of 3 consecutive runs/);
  }
  assert.equal(settle()?.continue, true);
  await report("blocked", obstacle);
  assert.equal(settle()?.continue, true);
  await report("blocked", obstacle);
  assert.equal(settle(), undefined);
  assert.deepEqual(mode.outcome(), { status: "blocked", turns: 3, maxTurns: 8, reason: obstacle });
});

test("a run without a blocked report breaks the streak", async () => {
  const { settle, report, mode } = setup();
  const obstacle = "缺少报价";
  await report("blocked", obstacle);
  assert.equal(settle()?.continue, true);
  assert.equal(settle()?.continue, true, "run two ends without reporting an obstacle");
  for (let index = 1; index < GOAL_BLOCKED_STREAK; index += 1) {
    await report("blocked", obstacle);
    assert.equal(settle()?.continue, true);
  }
  await report("blocked", obstacle);
  assert.equal(settle(), undefined);
  assert.deepEqual(mode.outcome(), { status: "blocked", turns: 5, maxTurns: 8, reason: obstacle });
});

test("a different final obstacle for a run starts the blocked streak over", async () => {
  const { settle, report, mode } = setup();
  for (let index = 1; index < GOAL_BLOCKED_STREAK; index += 1) {
    await report("blocked", "缺少报价");
    assert.equal(settle()?.continue, true);
  }
  await report("blocked", "缺少报价");
  for (let index = 1; index < GOAL_BLOCKED_STREAK; index += 1) {
    await report("blocked", "缺少库存");
    assert.equal(settle()?.continue, true);
  }
  await report("blocked", "缺少库存");
  assert.equal(settle(), undefined);
  assert.deepEqual(mode.outcome(), { status: "blocked", turns: 5, maxTurns: 8, reason: "缺少库存" });
});

test("the final report can confirm the same obstacle after trying another route", async () => {
  const { settle, report, mode } = setup();
  const obstacle = "缺少报价";
  for (let index = 1; index < GOAL_BLOCKED_STREAK; index += 1) {
    await report("blocked", obstacle);
    assert.equal(settle()?.continue, true);
  }
  await report("blocked", "缺少库存");
  await report("blocked", obstacle);
  assert.equal(settle(), undefined);
  assert.deepEqual(mode.outcome(), { status: "blocked", turns: 3, maxTurns: 8, reason: obstacle });
});

test("the goal stops at the turn budget", () => {
  const { events, settle, mode, observe } = setup(2);
  observe("read", "first", "observed first file");
  const continued = settle();
  assert.equal(continued.continue, true);
  observe("read", "second", "observed second file");
  assert.equal(settle(), undefined);
  assert.equal(mode.outcome().status, "budget");
  assert.equal(events.at(-1).reason, "Turn budget of 2 reached.");
});

test("completion requires a nonblank explanation and evidence from the current task", async () => {
  const { report, mode, settle } = setup();
  await assert.rejects(report("complete", "  ", ["self"]), /summary/);
  await assert.rejects(report("complete", "I checked what I wrote"), /requires evidence/);
  await assert.rejects(report("complete", "I checked page A", ["browser:prior-task"]), /not verified/);
  mode.recordBrowserReceipt(receipt("page-a", "ok", { value: "result" }));
  await assert.rejects(report("complete", "I checked page A", ["self"]), /instead of self-checking/);
  await report("complete", "I checked page A", ["browser:page-a"]);
  settle();
  assert.deepEqual(mode.outcome().evidence, ["browser:page-a"]);
  mode.start("Check the next task", 8);
  await assert.rejects(report("complete", "I checked the new result", ["browser:page-a"]), /not verified/);
});

test("browser receipts keep the task open while pending and cannot certify an uncertain result", async () => {
  const { report, settle, mode } = setup();
  mode.recordBrowserReceipt(receipt("price", "ok", { value: 42 }));
  mode.recordBrowserReceipt(receipt("original-submit", "running"));
  await assert.rejects(report("complete", "I checked the price", ["browser:price"]), /still pending: original-submit/);
  for (let i = 0; i < 3; i += 1) {
    const next = settle();
    assert.equal(next.continue, true);
    assert.match(next.entries[0].content, /original-submit.*query_receipt/);
  }
  mode.recordBrowserReceipt(receipt("original-submit", "uncertain", { message: "transport lost" }));
  await assert.rejects(report("complete", "I submitted", ["browser:original-submit"]), /not verified/);
  assert.match(settle().entries[0].content, /original-submit.*live page before repeating/);
  mode.recordBrowserReceipt(receipt("check-result", "ok", { value: "submitted" }));
  await report("complete", "I checked the resulting page", ["browser:check-result"]);
  settle();
  assert.equal(mode.outcome()?.status, "complete");
});

test("failed and replayed observations and progress notes do not keep a goal running", async () => {
  const { observe, report, settle, mode } = setup();
  const value = { value: { price: 42 } };
  mode.recordBrowserReceipt(receipt("first", "ok", value));
  assert.equal(settle()?.continue, true);
  mode.recordBrowserReceipt(receipt("first", "ok", value));
  await report("in_progress", "Saw the price", ["browser:first"], "Check the total");
  assert.equal(settle()?.continue, true);
  mode.recordBrowserReceipt(receipt("different-id", "ok", value));
  mode.recordBrowserReceipt(receipt("polled-id", "queued"));
  mode.recordBrowserReceipt(receipt("polled-id", "running"));
  mode.recordBrowserReceipt(receipt("polled-id", "ok", value));
  observe("bash", "failed", "Command failed", { isError: true });
  observe("browser_js", "tab-list", "tab list", { input: { action: "list_tabs" } });
  await report("in_progress", "Still saw the price", ["browser:first"], "Check the total");
  assert.equal(settle(), undefined);
  assert.deepEqual(mode.outcome(), { status: "stalled", turns: 3, maxTurns: 8, reason: "Check the total" });
});

test("a new result resets the consecutive idle counter, including when it arrives after a wait", () => {
  const { observe, settle, mode } = setup();
  assert.equal(settle()?.continue, true);
  observe("bash", "one", "42", { structuredContent: { exit_code: 0, output: "42" } });
  assert.equal(settle()?.continue, true);
  observe("bash", "two", "42");
  assert.equal(settle()?.continue, true);
  mode.recordBrowserReceipt(receipt("asynchronous", "ok", { value: "ready" }));
  assert.equal(settle()?.continue, true);
  assert.equal(settle()?.continue, true);
  assert.equal(settle(), undefined);
  assert.equal(mode.outcome()?.turns, 6);
});

test("file evidence refers to a file this task observed and is rechecked when the goal settles", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pibrowser-goal-files-"));
  try {
    const { report, mode, settle, observe } = setup(8, "Deliver the report", cwd);
    const file = join(cwd, "report.txt");
    writeFileSync(file, "output contents");
    await assert.rejects(report("complete", "Checked output", ["file:report.txt"]), /not verified/);
    const result = observe("write", "write", "Wrote report.txt", { input: { path: "report.txt" } });
    assert.match(result.content.at(-1).text, /file:.*report.txt/);
    await assert.rejects(report("complete", "Checked output", ["tool:write"]), /delivered file/);
    await report("complete", "Checked output", ["file:report.txt"]);
    unlinkSync(file);
    const continuation = settle();
    assert.equal(continuation.continue, true);
    assert.match(continuation.entries[0].content, /not verified/);
    writeFileSync(file, "new content after a fresh read");
    observe("read", "fresh-read", "new content after a fresh read", { input: { path: "report.txt" } });
    await report("complete", "Checked restored output", ["file:report.txt"]);
    settle();
    assert.deepEqual(mode.outcome().evidence, ["file:report.txt"]);
    mode.start("Check the shell output", 8);
    const checked = observe("bash", "shell", "archive integrity OK\nGoal file: report.txt\nGoal file: no-such-file.txt");
    assert.match(checked.content.at(-1).text, /file:.*report.txt/);
    assert.doesNotMatch(checked.content.at(-1).text, /no-such-file/);
    await report("complete", "Checked report with the shell", ["file:report.txt"]);
    settle();
    assert.deepEqual(mode.outcome().evidence, ["file:report.txt"]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("source pages and tools can provide evidence, preserving the tool's structured result", async () => {
  const { report, mode, settle, observe } = setup();
  const sourceRead = { input: { action: "read_source" }, details: { sourceRead: false } };
  observe("browser_js", "no-source", "Missing original tab", sourceRead);
  await assert.rejects(report("complete", "Checked page", ["tool:no-source"]), /not verified/);
  observe("browser_js", "source", "Original tab content", { ...sourceRead, details: { sourceRead: true } });
  mode.recordReference(2);
  const structuredContent = { output: "42", exit_code: 0 };
  assert.deepEqual(observe("bash", "compute", "42", { structuredContent }).structuredContent, structuredContent);
  observe("browser_js", "tabs", "Two tabs", { input: { action: "list_tabs" }, details: { status: "ok" } });
  await assert.rejects(report("complete", "Checked page", ["reference:1"]), /not verified/);
  await report("complete", "Checked page and computed the answer", ["tool:source", "tool:compute", "tool:tabs", "reference:2"]);
  settle();
  assert.deepEqual(mode.outcome().evidence, ["tool:source", "tool:compute", "tool:tabs", "reference:2"]);
});

test("a temporary file removed by the task does not have to be cited as a deliverable", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pibrowser-goal-scratch-"));
  try {
    const { report, mode, settle, observe } = setup(8, "Verify a scratch file and remove it", cwd);
    const file = join(cwd, "scratch.txt");
    writeFileSync(file, "fixture");
    observe("write", "write", "Wrote scratch.txt", { input: { path: "scratch.txt" } });
    unlinkSync(file);
    observe("bash", "cleanup", "Verified scratch.txt and removed it");
    await assert.rejects(report("complete", "Checked cleanup", ["file:scratch.txt"]), /not verified/);
    await report("complete", "Verified the scratch file and removed it", ["tool:cleanup"]);
    settle();
    assert.deepEqual(mode.outcome().evidence, ["tool:cleanup"]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a browser artifact returned by a receipt can be cited with the receipt", async () => {
  const taskDir = mkdtempSync(join(tmpdir(), "pibrowser-goal-artifact-"));
  try {
    const dir = join(taskDir, "browser-artifacts");
    mkdirSync(dir);
    const file = join(dir, "export.csv");
    writeFileSync(file, "product,price\nSample,42\n");
    const { report, mode, settle } = setup();
    mode.start("Download the export", 8, taskDir);
    mode.recordBrowserReceipt(receipt("download", "ok", { value: { path: file } }));
    await assert.rejects(report("complete", "Checked export", ["browser:download"]), /delivered file/);
    await report("complete", "Checked export", ["browser:download", "file:" + file]);
    settle();
    assert.equal(mode.outcome()?.status, "complete");
  } finally {
    rmSync(taskDir, { recursive: true, force: true });
  }
});

test("a completion report gives way to further tool work, queued user input and handoff", async () => {
  const { report, mode, settle, observe, pi } = setup();
  await report("complete", "Checked a text result", ["self"]);
  assert.equal(settle("completed", [{ role: "user" }]), undefined);
  assert.equal(mode.outcome(), null);
  pi.handlers.message_start({ message: { role: "user" } });
  assert.match(settle().entries[0].content, /new instructions/);
  observe("bash", "check", "42");
  await report("complete", "Checked 42", ["tool:check"]);
  pi.handlers.tool_call({ toolName: "browser_js" });
  assert.match(settle().entries[0].content, /latest tool results/);
  await report("complete", "Checked 42 again", ["tool:check"]);
  mode.handoff("Requires sign-in");
  assert.equal(settle(), undefined);
  assert.equal(mode.outcome()?.status, "handoff");
});

test("a missing or truncated last reply cannot finalize a goal", async () => {
  const { report, mode, settle } = setup();
  await report("complete", "Checked the answer", ["self"]);
  const continuation = settle("completed", [], [{ role: "assistant", stopReason: "length", content: [{ type: "text", text: "Part" }] }]);
  assert.match(continuation.entries[0].content, /final reply was missing or cut off/);
  assert.equal(mode.outcome(), null);
  await report("complete", "Checked the recovered answer", ["self"]);
  settle("completed", [], []);
  assert.equal(mode.outcome()?.status, "stalled");
});

test("continuation retains the full user goal and latest progress across context compaction", async () => {
  const objective = "Original objective. " + "background ".repeat(350) + "Preserve this final acceptance condition.";
  const { report, settle, pi, mode, observe } = setup(8, objective);
  const context = (messages) => pi.handlers.context({ messages })?.messages ?? messages;
  const custom = (entry) => ({ ...entry, role: "custom" });
  observe("read", "observation", "First observed value");
  await report("in_progress", "Verified the first value", ["tool:observation"], "Read the second value");
  const first = custom(settle().entries[0]);
  assert.ok(first.content.includes(objective));
  assert.match(first.content, /Verified the first value[\s\S]*Read the second value[\s\S]*tool:observation/);
  const second = custom(settle().entries[0]);
  assert.deepEqual(context([first, second]), [second]);
  const restored = context([{ role: "compactionSummary", summary: "Older context" }]).at(-1);
  assert.ok(restored.content.includes(objective));
  assert.match(restored.content, /Verified the first value/);
  mode.start("The next user's goal", 8);
  const current = { role: "user", content: [{ type: "text", text: "The next user's goal" }] };
  assert.deepEqual(context([first, second, current]), [current]);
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
  assert.match(note, /up to 8 runs/);
  assert.match(note, /update_goal\(\{ status: "complete", summary, evidence \}\)/);
});

test("the panel shows the goal's progress and never labels an unmet goal 完成", async () => {
  globalThis.window = { piBrowserUiLanguage: "zh" };
  const { entriesFor } = await import("../apps/desktop/src/renderer/src/agent-entries.ts");
  const key = { current: 0 };
  const task = { startedAt: 0 };
  const row = (event) => entriesFor(event, key, task).map((entry) => entry.text);
  assert.deepEqual(row({ kind: "goal", status: "active", turns: 2, maxTurns: 8 }), ["目标模式 · 第 2/8 轮"]);
  assert.deepEqual(row({ kind: "goal", status: "budget", turns: 8, maxTurns: 8 }), ["目标未完成：已达 8 轮上限"]);
  assert.deepEqual(row({ kind: "goal", status: "stalled", turns: 2, maxTurns: 8 }), ["目标未完成：连续两轮没有新进展，已停止"]);
  assert.deepEqual(row({ kind: "goal", status: "complete", turns: 2, maxTurns: 8, evidence: ["self"] }), ["目标已完成（2 轮，模型自检）"]);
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
const toolBatch = (...calls) => sse(
  { id: "chatcmpl-goal", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", tool_calls: calls.map(([name, args, id], index) => ({ index, id, type: "function", function: { name, arguments: JSON.stringify(args) } })) }, finish_reason: null }] },
  { id: "chatcmpl-goal", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage },
);
const toolTurn = (name, args, id = "call-goal") => toolBatch([name, args, id]);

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
  const { server, requests } = scriptedServer([textTurn("第一步做完了"), toolTurn("update_goal", { status: "complete", summary: "核对了页面上的价格表", evidence: ["browser:prices"] }), textTurn("全部完成")]);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const agentDir = mkdtempSync(join(tmpdir(), "pibrowser-goal-agent-"));
  const cwd = mkdtempSync(join(tmpdir(), "pibrowser-goal-cwd-"));
  const events = [];
  const mode = createGoalMode({ cwd, onEvent: (event) => events.push(event) });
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
    mode.recordBrowserReceipt(receipt("prices", "ok", { value: "price table" }));
    await session.prompt("把价格整理成表格");

    assert.equal(requests.length, 3, "the first run stops without a report, the second reports, the third wraps up");
    assert.ok(requests[0].tools.some((tool) => tool.function.name === "update_goal"), "the model is offered update_goal");
    assert.match(JSON.stringify(requests[1].messages), /Goal mode, run 2 of 8/);
    assert.match(JSON.stringify(requests[1].messages), /browser:prices/);
    assert.match(JSON.stringify(requests[2].messages), /Completion evidence accepted/);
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

test("in a real pi session, an invalid completion neither settles the goal nor counts as progress", async () => {
  const { server, requests } = scriptedServer([
    toolTurn(GOAL_TOOL, { status: "complete", summary: " ", evidence: ["self"] }),
    textTurn("我会继续核对"),
    textTurn("我仍在核对"),
  ]);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const cwd = mkdtempSync(join(tmpdir(), "pibrowser-goal-invalid-"));
  const mode = createGoalMode({ cwd, onEvent: () => {} });
  let session;
  try {
    session = await createBrowserAgentSession({
      cwd,
      agentDir: cwd,
      provider: { id: "custom-invalid-goal", name: "Goal Provider", model: "fixture", custom: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: "openai-completions", models: [{ id: "fixture" }] } },
      apiKey: "",
      systemPrompt: "You are a local agent.",
      extensions: [mode.extension],
      tools: [GOAL_TOOL],
    });
    mode.start("Check the result", 8);
    await session.prompt("Check the result");
    assert.equal(requests.length, 3);
    assert.ok(session.messages.some((message) => message.role === "toolResult" && message.isError));
    assert.equal(mode.outcome()?.status, "stalled");
    assert.equal(mode.outcome()?.turns, 2);
  } finally {
    session?.dispose();
    server.closeAllConnections();
    server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a real pi session requires a fresh completion after an update shares a response with other work", async () => {
  const { server, requests } = scriptedServer([
    toolTurn("write", { path: "report.txt", content: "original" }, "write-original"),
    toolBatch(
      [GOAL_TOOL, { status: "complete", summary: "Verified the original report", evidence: ["file:report.txt"] }, "complete-too-early"],
      ["write", { path: "report.txt", content: "revised" }, "write-revision"],
    ),
    textTurn("I revised the report"),
    toolTurn(GOAL_TOOL, { status: "complete", summary: "Verified the revised report", evidence: ["file:report.txt"] }, "complete-revision"),
    textTurn("The revised report is ready"),
  ]);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const cwd = mkdtempSync(join(tmpdir(), "pibrowser-goal-tool-batch-"));
  const mode = createGoalMode({ cwd, onEvent: () => {} });
  let session;
  try {
    session = await createBrowserAgentSession({
      cwd,
      agentDir: cwd,
      provider: { id: "custom-batched-goal", name: "Goal Provider", model: "fixture", custom: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: "openai-completions", models: [{ id: "fixture" }] } },
      apiKey: "",
      systemPrompt: "You are a local agent.",
      extensions: [mode.extension],
      tools: ["write", GOAL_TOOL],
    });
    mode.start("Deliver the verified report", 8);
    await session.prompt("Deliver the verified report");
    assert.equal(requests.length, 5);
    assert.ok(session.messages.some((message) => message.role === "toolResult" && message.toolCallId === "complete-too-early" && message.isError));
    assert.deepEqual(mode.outcome(), { status: "complete", turns: 2, maxTurns: 8, reason: "Verified the revised report", evidence: ["file:report.txt"] });
  } finally {
    session?.dispose();
    server.closeAllConnections();
    server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});
