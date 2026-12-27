#!/usr/bin/env node
// A scripted stand-in for `codex app-server`, used by the external-agent conformance tests. It speaks
// the JSON-RPC subset the Codex adapter uses and records every frame it exchanges, so a test can
// assert what the adapter sent as well as how it reacted to what came back.
//
// FAKE_CODEX_SCENARIO: tool-call | approval | text-only | error | slow
// FAKE_CODEX_LOG: file that receives one JSON frame per line, with a `dir` of in or out.

import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const scenario = process.env.FAKE_CODEX_SCENARIO ?? "tool-call";
const logPath = process.env.FAKE_CODEX_LOG;
const pending = new Map();
let nextRequestId = 1;
let activeTurn = null;

function log(frame) {
  if (logPath) appendFileSync(logPath, `${JSON.stringify(frame)}\n`);
}

log({ dir: "args", args: process.argv.slice(2) });

function send(frame) {
  log({ dir: "out", ...frame });
  process.stdout.write(`${JSON.stringify(frame)}\n`);
}

function notify(method, params) {
  send({ jsonrpc: "2.0", method, params });
}

function request(method, params) {
  const id = nextRequestId++;
  send({ jsonrpc: "2.0", id, method, params });
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function finishTurn(turn, status, error) {
  if (turn.done) return;
  turn.done = true;
  notify("turn/completed", { threadId: turn.threadId, turn: { id: turn.id, status, ...(error ? { error } : {}) } });
}

function itemStarted(turn, item) {
  notify("item/started", { threadId: turn.threadId, turnId: turn.id, startedAtMs: Date.now(), item });
}

function itemCompleted(turn, item) {
  notify("item/completed", { threadId: turn.threadId, turnId: turn.id, completedAtMs: Date.now(), item });
}

async function runScenario(turn) {
  const { threadId } = turn;
  const turnId = turn.id;
  notify("turn/started", { threadId, turn: { id: turnId, status: "inProgress" } });
  // FAKE_CODEX_STALE_COMPLETION: an app server that reports the end of an earlier turn while this
  // one is still running; it must not settle this turn.
  if (process.env.FAKE_CODEX_STALE_COMPLETION === "1") {
    notify("turn/completed", { threadId, turn: { id: "turn_0", status: "completed" } });
  }
  itemStarted(turn, { id: "it_reason", type: "reasoning" });
  notify("item/reasoning/textDelta", { threadId, turnId, itemId: "it_reason", contentIndex: 0, delta: "thinking about it" });
  itemCompleted(turn, { id: "it_reason", type: "reasoning", content: [{ text: "thinking about it" }], summary: [] });
  if (turn.done) return;

  let text = "done";
  if (scenario === "tool-call") {
    const call = await request("item/tool/call", { tool: "browser_tabs", arguments: {}, callId: "call_1", threadId, turnId });
    if (turn.done) return;
    itemStarted(turn, { id: "it_dyn", type: "dynamicToolCall", tool: "browser_tabs", arguments: {}, status: "inProgress" });
    itemCompleted(turn, { id: "it_dyn", type: "dynamicToolCall", tool: "browser_tabs", status: "completed", success: true, contentItems: [] });
    text = `tool said: ${JSON.stringify(call)}`;
  } else if (scenario === "approval") {
    const decision = await request("item/commandExecution/requestApproval", { itemId: "it_cmd", threadId, turnId, command: "echo hi", startedAtMs: Date.now() });
    if (turn.done) return;
    if (decision?.decision === "decline") {
      text = "declined";
    } else {
      itemStarted(turn, { id: "it_cmd", type: "commandExecution", command: "echo hi", status: "inProgress" });
      itemCompleted(turn, { id: "it_cmd", type: "commandExecution", command: "echo hi", status: "completed", exitCode: 0, aggregatedOutput: "hi\n" });
      text = "ran the command";
    }
  } else if (scenario === "error") {
    notify("error", { threadId, turnId, willRetry: false, error: { message: "boom" } });
    finishTurn(turn, "failed", { message: "boom" });
    return;
  } else if (scenario === "slow") {
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    if (turn.done) return;
  }

  itemStarted(turn, { id: "it_msg", type: "agentMessage", text: "" });
  for (const chunk of text.match(/.{1,8}/gu) ?? []) {
    notify("item/agentMessage/delta", { threadId, turnId, itemId: "it_msg", delta: chunk });
  }
  itemCompleted(turn, { id: "it_msg", type: "agentMessage", text });
  notify("thread/tokenUsage/updated", {
    threadId,
    turnId,
    tokenUsage: {
      last: { inputTokens: 11, outputTokens: 7, cachedInputTokens: 2, cacheWriteInputTokens: 0, reasoningOutputTokens: 3, totalTokens: 18 },
      total: { inputTokens: 11, outputTokens: 7, cachedInputTokens: 2, cacheWriteInputTokens: 0, reasoningOutputTokens: 3, totalTokens: 18 },
      modelContextWindow: 200_000,
    },
  });
  finishTurn(turn, "completed");
}

function threadResult(params) {
  return {
    thread: { id: params.threadId ?? "thr_fake", cwd: params.cwd ?? "/" },
    model: "fake-model",
    modelProvider: "openai",
    cwd: params.cwd ?? "/",
    approvalPolicy: params.approvalPolicy ?? "on-request",
    approvalsReviewer: params.approvalsReviewer ?? "user",
    sandbox: params.sandbox ?? "workspace-write",
    isolatedDynamicTools: params.isolatedDynamicTools === true,
  };
}

function handle(message) {
  const { id, method, params = {} } = message;
  switch (method) {
    case "initialize":
      reply(id, {});
      return;
    case "initialized":
      return;
    case "skills/extraRoots/set":
      reply(id, {});
      return;
    case "model/list":
      if (process.env.FAKE_CODEX_MODELS) {
        // FAKE_CODEX_MODELS: a JSON array of pages; each page answers with `data` and, when a
        // further page exists, a `nextCursor` the client has to follow.
        const pages = JSON.parse(process.env.FAKE_CODEX_MODELS);
        const index = typeof params.cursor === "string" && params.cursor.startsWith("page-") ? Number(params.cursor.slice(5)) : 0;
        const page = pages[index] ?? [];
        reply(id, { data: page, ...(pages[index + 1] ? { nextCursor: `page-${index + 1}` } : {}) });
        return;
      }
      reply(id, { items: [{ id: "fake-model", name: "Fake Model" }] });
      return;
    case "account/read":
      reply(id, { account: { type: "chatgpt", planType: "pro" } });
      return;
    case "thread/start":
      reply(id, threadResult(params));
      return;
    case "thread/resume":
      reply(id, threadResult(params));
      return;
    case "hooks/list":
      // FAKE_CODEX_HOOKS: a JSON array of hook metadata the thread reports; FAKE_CODEX_HOOKS_FAIL
      // makes the app server refuse the list, which a read-only session must not treat as "none".
      // FAKE_CODEX_HOOKS_ERRORS / FAKE_CODEX_HOOKS_WARNINGS: what the entry reports alongside it.
      if (process.env.FAKE_CODEX_HOOKS_FAIL === "1") {
        send({ jsonrpc: "2.0", id, error: { code: -32601, message: "unknown method hooks/list" } });
        return;
      }
      const entry = {
        cwd: params.cwds?.[0] ?? "/",
        errors: process.env.FAKE_CODEX_HOOKS_ERRORS ? JSON.parse(process.env.FAKE_CODEX_HOOKS_ERRORS) : [],
        hooks: process.env.FAKE_CODEX_HOOKS ? JSON.parse(process.env.FAKE_CODEX_HOOKS) : [],
        warnings: process.env.FAKE_CODEX_HOOKS_WARNINGS ? JSON.parse(process.env.FAKE_CODEX_HOOKS_WARNINGS) : [],
      };
      // FAKE_CODEX_HOOKS_OMIT: an entry whose shape the adapter does not recognise.
      if (process.env.FAKE_CODEX_HOOKS_OMIT === "1") delete entry.hooks;
      reply(id, { data: [entry] });
      return;
    case "turn/start": {
      const turn = { id: "turn_1", threadId: params.threadId, done: false };
      activeTurn = turn;
      reply(id, { turn: { id: turn.id, status: "inProgress" } });
      void runScenario(turn).catch((error) => finishTurn(turn, "failed", { message: String(error?.message ?? error) }));
      return;
    }
    case "turn/steer":
      reply(id, {});
      return;
    case "turn/interrupt":
      reply(id, {});
      // An app server that never ends the turn it was asked to interrupt.
      if (process.env.FAKE_CODEX_IGNORE_INTERRUPT === "1") return;
      if (activeTurn && !activeTurn.done) {
        activeTurn.cancelled = true;
        finishTurn(activeTurn, "interrupted");
      }
      return;
    default:
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `unknown method ${method}` } });
  }
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  log({ dir: "in", ...message });
  if (message.id !== undefined && message.method === undefined) {
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message ?? "request failed"));
    else entry.resolve(message.result);
    return;
  }
  handle(message);
});
lines.on("close", () => process.exit(0));
