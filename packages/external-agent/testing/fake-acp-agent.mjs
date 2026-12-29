#!/usr/bin/env node
// A scripted stand-in for an ACP agent (shaped like DeepSeek Harness: session config options and
// session/resume), used by the external-agent conformance tests. It talks to the adapter's
// loopback MCP gateway the way a real agent does and records every frame.
//
// FAKE_ACP_SCENARIO: tool-call | text-only | permission | error | max-tokens | slow | late-tool
// FAKE_ACP_MODELS: config (default, session config options) | classic (models + set_model)
// FAKE_ACP_LOG: file that receives one JSON line per frame, with a `dir` of in or out.

import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const scenario = process.env.FAKE_ACP_SCENARIO ?? "tool-call";
const models = process.env.FAKE_ACP_MODELS ?? "config";
const logPath = process.env.FAKE_ACP_LOG;

function log(frame) {
  if (logPath) appendFileSync(logPath, `${JSON.stringify(frame)}\n`);
}

function send(frame) {
  log({ dir: "out", ...frame });
  process.stdout.write(`${JSON.stringify(frame)}\n`);
}

if (process.argv.includes("--version")) {
  process.stdout.write("0.9.9\n");
  process.exit(0);
}

const pending = new Map();
let nextId = 1;
let activeTurn = null;
let sessionServers = [];

function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function fail(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

function request(method, params) {
  const id = nextId++;
  send({ jsonrpc: "2.0", id, method, params });
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

function notify(method, params) {
  send({ jsonrpc: "2.0", method, params });
}

function configOptions() {
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: "model-a",
      options: [{ group: "fake", name: "Fake", options: [{ value: "model-a", name: "Model A" }, { value: "model-b", name: "Model B" }] }],
    },
    { id: "reasoning_effort", name: "Reasoning effort", category: "thought_level", type: "select", currentValue: "high", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
  ];
}

function sessionResult(sessionId) {
  const modes = process.env.FAKE_ACP_MODES
    ? JSON.parse(process.env.FAKE_ACP_MODES)
    : process.env.FAKE_ACP_NO_MODES === "1" ? undefined : {
      currentModeId: process.env.FAKE_ACP_ALREADY_READONLY === "1" ? "read-only" : "default",
      availableModes: [
        { id: "default", name: "Default", description: "Ask before acting" },
        ...(process.env.FAKE_ACP_NO_READONLY === "1" ? [] : [{ id: "read-only", name: "Read only", description: "Only read tools" }]),
      ],
    };
  if (models === "classic") {
    return { sessionId, models: { currentModelId: "model-a", availableModels: [{ modelId: "model-a", name: "Model A" }, { modelId: "model-b", name: "Model B" }] }, ...(modes ? { modes } : {}) };
  }
  return { sessionId, configOptions: configOptions(), ...(modes ? { modes } : {}) };
}

async function mcpRequest(server, method, params, id) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  for (const header of server.headers ?? []) headers[header.name] = header.value;
  const response = await fetch(server.url, {
    method: "POST",
    headers,
    body: JSON.stringify(id === undefined ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params }),
  });
  if (response.status === 202) return null;
  const body = await response.json();
  if (body.error) throw new Error(body.error.message ?? "MCP error");
  return body.result;
}

async function runTurn(turn) {
  const server = turn.mcpServers[0];
  const update = (value) => notify("session/update", { sessionId: turn.sessionId, update: value });
  update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking about it" } });
  // An agent that leaves its read-only mode in the middle of a turn.
  if (process.env.FAKE_ACP_MODE_DRIFT === "1") update({ sessionUpdate: "current_mode_update", currentModeId: "default" });
  if (scenario === "tool-call") {
    await mcpRequest(server, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "fake-acp", version: "0.9.9" } }, 1);
    await mcpRequest(server, "notifications/initialized", {}, undefined);
    const listed = await mcpRequest(server, "tools/list", {}, 2);
    log({ dir: "mcp", tools: (listed?.tools ?? []).map((tool) => tool.name) });
    const name = listed?.tools?.[0]?.name ?? "browser_tabs";
    update({ sessionUpdate: "tool_call", toolCallId: "call-1", title: name, kind: "other", status: "in_progress", rawInput: {} });
    const called = await mcpRequest(server, "tools/call", { name, arguments: {} }, 3);
    update({ sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed", content: [{ type: "content", content: called?.content?.[0] ?? { type: "text", text: "" } }] });
    turn.text = `tool said: ${JSON.stringify(called?.content ?? null)}`;
  } else if (scenario === "permission") {
    const answer = await request("session/request_permission", {
      sessionId: turn.sessionId,
      toolCall: { toolCallId: "call-2", title: "echo hi", kind: "execute", rawInput: { command: "echo hi" } },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    });
    const allowed = answer?.outcome?.outcome === "selected" && answer.outcome.optionId === "allow";
    update({ sessionUpdate: "tool_call", toolCallId: "call-2", title: "echo hi", kind: "execute", status: "in_progress", rawInput: { command: "echo hi" } });
    update({ sessionUpdate: "tool_call_update", toolCallId: "call-2", status: allowed ? "completed" : "failed", content: [{ type: "content", content: { type: "text", text: allowed ? "hi\n" : "denied" } }] });
    turn.text = allowed ? "ran the command" : "declined";
  } else if (scenario === "slow") {
    await new Promise((resolve) => { turn.release = resolve; });
    return;
  } else if (scenario === "late-tool") {
    turn.text = "late tool";
  } else {
    turn.text = "hello world";
  }
  for (const chunk of turn.text.match(/.{1,8}/gu) ?? []) {
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } });
  }
}

async function handlePrompt(id, params) {
  // The prompt carries no servers: the session was created with them.
  const turn = { id, sessionId: params.sessionId, mcpServers: sessionServers, text: "", done: false, release: null };
  activeTurn = turn;
  try {
    await runTurn(turn);
    if (turn.done) return;
    reply(id, { stopReason: scenario === "max-tokens" ? "max_tokens" : "end_turn" });
    // An agent that changes mode on its own once the turn is over and the session is idle.
    if (process.env.FAKE_ACP_MODE_DRIFT_IDLE === "1") {
      setTimeout(() => notify("session/update", { sessionId: turn.sessionId, update: { sessionUpdate: "current_mode_update", currentModeId: "default" } }), 50);
    }
    // Tool notices sent after the turn settled: a call that starts late still belongs to the
    // timeline, while an update for a call that never started must not synthesize one.
    if (scenario === "late-tool") {
      setTimeout(() => notify("session/update", { sessionId: turn.sessionId, update: { sessionUpdate: "tool_call", toolCallId: "late-1", title: "late", kind: "other", status: "in_progress", rawInput: {} } }), 30);
      setTimeout(() => notify("session/update", { sessionId: turn.sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: "late-1", status: "completed", content: [{ type: "content", content: { type: "text", text: "late done" } }] } }), 60);
      setTimeout(() => notify("session/update", { sessionId: turn.sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: "late-2", status: "completed", content: [{ type: "content", content: { type: "text", text: "never started" } }] } }), 70);
    }
  } catch (error) {
    if (!turn.done) fail(id, -32603, String(error?.message ?? error));
  } finally {
    if (activeTurn === turn) activeTurn = null;
  }
}

function handle(message) {
  const { id, method, params = {} } = message;
  switch (method) {
    case "initialize":
      reply(id, {
        protocolVersion: 1,
        agentInfo: { name: "fake-acp", version: "0.9.9" },
        agentCapabilities: { mcpCapabilities: { http: process.env.FAKE_ACP_NO_HTTP !== "1" }, promptCapabilities: { image: false }, sessionCapabilities: { close: {}, resume: {} } },
        authMethods: [],
      });
      return;
    case "session/new":
      sessionServers = params.mcpServers ?? [];
      reply(id, sessionResult("acp-session-1"));
      return;
    case "session/resume":
      if (process.env.FAKE_ACP_RESUME === "fail") {
        fail(id, -32602, "session is gone");
        return;
      }
      sessionServers = params.mcpServers ?? [];
      // FAKE_ACP_REPLAY_MODE: an agent that reports a mode while it replays and answers with another.
      if (process.env.FAKE_ACP_REPLAY_MODE === "1") {
        notify("session/update", { sessionId: params.sessionId, update: { sessionUpdate: "current_mode_update", currentModeId: "read-only" } });
      }
      reply(id, sessionResult(params.sessionId));
      return;
    case "session/load":
      sessionServers = params.mcpServers ?? [];
      notify("session/update", { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "replayed history" } } });
      reply(id, {});
      return;
    case "session/set_config_option":
      // FAKE_ACP_SLOW_SET_CONFIG: an agent that takes its time applying a config option.
      setTimeout(() => reply(id, { configOptions: configOptions().map((option) => option.id === params.configId ? { ...option, currentValue: params.value } : option) }), Number(process.env.FAKE_ACP_SLOW_SET_CONFIG ?? 0));
      return;
    case "session/set_model":
      reply(id, {});
      return;
    case "session/set_mode":
      // An agent that switches without ever confirming it.
      if (process.env.FAKE_ACP_MODE_SILENT !== "1") {
        notify("session/update", { sessionId: params.sessionId, update: { sessionUpdate: "current_mode_update", currentModeId: process.env.FAKE_ACP_MODE_REPORT ?? params.modeId } });
        // An agent that confirms the pin and releases it again inside the same window.
        if (process.env.FAKE_ACP_MODE_DOUBLE_REPORT === "1") {
          notify("session/update", { sessionId: params.sessionId, update: { sessionUpdate: "current_mode_update", currentModeId: "default" } });
        }
      }
      reply(id, {});
      return;
    case "session/close":
      reply(id, {});
      return;
    case "session/cancel": {
      const turn = activeTurn;
      // An agent that never answers a cancel.
      if (process.env.FAKE_ACP_IGNORE_CANCEL === "1") return;
      if (turn && !turn.done) {
        turn.done = true;
        turn.release?.();
        reply(turn.id, { stopReason: "cancelled" });
        activeTurn = null;
      }
      // An agent that changes mode after the turn was cancelled.
      if (process.env.FAKE_ACP_MODE_DRIFT_AFTER_CANCEL === "1") {
        setTimeout(() => notify("session/update", { sessionId: params.sessionId, update: { sessionUpdate: "current_mode_update", currentModeId: "default" } }), 50);
      }
      return;
    }
    case "session/prompt":
      if (scenario === "error") {
        fail(id, -32603, "boom");
        return;
      }
      void handlePrompt(id, params);
      return;
    default:
      fail(id, -32601, `Method not found: ${method}`);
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
