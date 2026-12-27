#!/usr/bin/env node
// A scripted stand-in for the Claude Code CLI, used by the external-agent conformance tests. It
// speaks the stream-json subset the Claude adapter uses, talks to the adapter's loopback MCP
// gateway the way the real client does (initialize → tools/list → tools/call over HTTP), and
// records every frame and its own arguments so a test can assert both directions.
//
// FAKE_CLAUDE_SCENARIO: tool-call | text-only | permission | error | auth-error | slow | no-mcp
// FAKE_CLAUDE_LOG: file that receives one JSON line per frame, with a `dir` of in, out or args.
// FAKE_CLAUDE_VERSION / FAKE_CLAUDE_LOGGED_IN: what `--version` and `auth status --json` answer.

import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const scenario = process.env.FAKE_CLAUDE_SCENARIO ?? "tool-call";
const logPath = process.env.FAKE_CLAUDE_LOG;
const args = process.argv.slice(2);

function log(frame) {
  if (logPath) appendFileSync(logPath, `${JSON.stringify(frame)}\n`);
}

function send(frame) {
  log({ dir: "out", ...frame });
  process.stdout.write(`${JSON.stringify(frame)}\n`);
}

log({ dir: "args", args });

const settingsIndex = args.indexOf("--settings");
if (settingsIndex >= 0) {
  try {
    log({ dir: "settings", settings: JSON.parse(readFileSync(args[settingsIndex + 1], "utf8")) });
  } catch {
    log({ dir: "settings", settings: null });
  }
}

if (args.includes("--version")) {
  process.stdout.write(`${process.env.FAKE_CLAUDE_VERSION ?? "2.1.335"} (Claude Code)\n`);
  process.exit(0);
}
if (args.includes("--help")) {
  // The adapter reads the installed CLI's help to see whether the restricted switch exists.
  process.stdout.write(`Usage: claude [options]\n  --tools <tools...>  Built-in tools\n${process.env.FAKE_CLAUDE_NO_RESTRICTED === "1" ? "" : "  --restricted        Restricted mode\n"}`);
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "status") {
  process.stdout.write(`${JSON.stringify({ loggedIn: process.env.FAKE_CLAUDE_LOGGED_IN !== "false", authMethod: "oauth", apiProvider: "firstParty" })}\n`);
  process.exit(0);
}

const sessionId = "sess-fake";
let activeTurn = null;
let mcpConfig = null;
let mcpReady = null;

function mcpServer() {
  if (mcpConfig) return mcpConfig;
  const index = args.indexOf("--mcp-config");
  if (index < 0) return null;
  try {
    // The CLI takes a JSON string or a file path; the adapter passes a file.
    const value = args[index + 1] ?? "";
    const parsed = JSON.parse(value.trim().startsWith("{") ? value : readFileSync(value, "utf8"));
    const server = parsed?.mcpServers?.pibrowser;
    if (server?.url) mcpConfig = { url: server.url, headers: server.headers ?? {} };
  } catch {
    mcpConfig = null;
  }
  return mcpConfig;
}

async function mcpRequest(method, params, id) {
  const server = mcpServer();
  if (!server) throw new Error("no MCP server configured");
  const response = await fetch(server.url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...server.headers },
    body: JSON.stringify(id === undefined ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params }),
  });
  if (response.status === 202) return null;
  const body = await response.json();
  if (body.error) throw new Error(body.error.message ?? "MCP error");
  return body.result;
}

function mcpInit() {
  if (mcpReady) return mcpReady;
  mcpReady = (async () => {
    const server = mcpServer();
    if (!server) return { connected: false, tools: [] };
    try {
      await mcpRequest("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "claude-code", version: "2.1.335" } }, 1);
      await mcpRequest("notifications/initialized", {}, undefined);
      const listed = await mcpRequest("tools/list", {}, 2);
      return { connected: true, tools: listed?.tools ?? [] };
    } catch {
      return { connected: false, tools: [] };
    }
  })();
  return mcpReady;
}

function controlResponse(requestId, payload) {
  send({ type: "control_response", response: { subtype: "success", request_id: requestId, response: payload } });
}

function streamBlock(turn, index, kind, text) {
  const block = kind === "text" ? { type: "text", text: "" } : { type: "thinking", thinking: "" };
  send({ type: "stream_event", event: { type: "content_block_start", index, content_block: block }, session_id: sessionId, parent_tool_use_id: null });
  for (const chunk of text.match(/.{1,8}/gu) ?? []) {
    send({ type: "stream_event", event: { type: "content_block_delta", index, delta: kind === "text" ? { type: "text_delta", text: chunk } : { type: "thinking_delta", thinking: chunk } }, session_id: sessionId, parent_tool_use_id: null });
  }
  send({ type: "stream_event", event: { type: "content_block_stop", index }, session_id: sessionId, parent_tool_use_id: null });
  send({ type: "assistant", message: { role: "assistant", content: [kind === "text" ? { type: "text", text } : { type: "thinking", thinking: text }] }, parent_tool_use_id: null, session_id: sessionId, uuid: `uuid-${index}` });
}

function finish(turn, status, extra = {}) {
  if (turn.done) return;
  turn.done = true;
  send({
    type: "result",
    subtype: status === "failed" ? "error_during_execution" : "success",
    is_error: status === "failed",
    result: turn.text,
    session_id: sessionId,
    duration_ms: 5,
    total_cost_usd: 0,
    usage: { input_tokens: 11, output_tokens: 7, cache_read_input_tokens: 2, cache_creation_input_tokens: 0 },
    ...extra,
  });
  if (activeTurn === turn) activeTurn = null;
}

async function runTurn(turn) {
  const mcp = await mcpInit();
  send({
    type: "system",
    subtype: "init",
    session_id: sessionId,
    cwd: process.cwd(),
    tools: [],
    // FAKE_CLAUDE_INIT_STATUS: what the init frame says about this host's server, for a CLI that
    // reports it before the background connection is up.
    mcp_servers: [{ name: "pibrowser", status: process.env.FAKE_CLAUDE_INIT_STATUS ?? (scenario === "no-mcp" || !mcp.connected ? "failed" : "connected") }],
    model: "claude-opus-5-5",
    permissionMode: "default",
  });
  if (turn.done) return;
  if (scenario === "no-mcp") {
    turn.text = "answering without tools";
    streamBlock(turn, 0, "text", turn.text);
    finish(turn, "completed");
    return;
  }
  streamBlock(turn, 0, "thinking", "thinking about it");
  if (turn.done) return;

  if (scenario === "tool-call") {
    const name = mcp.tools[0]?.name ?? "browser_tabs";
    send({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: `mcp__pibrowser__${name}`, input: {} }] }, parent_tool_use_id: null, session_id: sessionId, uuid: "uuid-tool" });
    const called = await mcpRequest("tools/call", { name, arguments: {} }, 3);
    if (turn.done) return;
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: called?.content ?? [] }] }, parent_tool_use_id: null, session_id: sessionId });
    turn.text = `tool said: ${JSON.stringify(called?.content ?? null)}`;
  } else if (scenario === "permission") {
    send({ type: "control_request", request_id: "perm-1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "echo hi" }, tool_use_id: "toolu_2" } });
    const decision = await turn.permission;
    if (turn.done) return;
    send({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_2", name: "Bash", input: { command: "echo hi" } }] }, parent_tool_use_id: null, session_id: sessionId, uuid: "uuid-bash" });
    const allowed = decision?.response?.behavior === "allow";
    send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_2", content: allowed ? [{ type: "text", text: "hi\n" }] : [{ type: "text", text: "denied" }], is_error: !allowed }] }, parent_tool_use_id: null, session_id: sessionId });
    turn.text = allowed ? "ran the command" : "declined";
  } else if (scenario === "error") {
    finish(turn, "failed", { errors: ["boom"] });
    return;
  } else if (scenario === "auth-error") {
    send({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Not logged in · Please run /login" }] }, parent_tool_use_id: null, session_id: sessionId, uuid: "uuid-auth", error: "authentication_failed", is_api_error_message: true });
    turn.text = "Not logged in · Please run /login";
    finish(turn, "completed");
    return;
  } else if (scenario === "slow") {
    await new Promise((resolve) => { turn.release = resolve; });
    if (turn.done) return;
    turn.text = "never";
  } else {
    turn.text = "hello world";
  }
  if (turn.done) return;
  streamBlock(turn, 1, "text", turn.text);
  finish(turn, "completed");
}

function handle(message) {
  if (message.type === "control_request") {
    const request = message.request ?? {};
    if (request.subtype === "initialize") {
      controlResponse(message.request_id, {
        commands: [],
        agents: [],
        models: [
          { value: "default", displayName: "Default (recommended)", resolvedModel: "claude-opus-5-5" },
          { value: "opus", displayName: "Opus", resolvedModel: "claude-opus-5-5" },
          { value: "sonnet", displayName: "Sonnet", resolvedModel: "claude-sonnet-5-5" },
        ],
        account: { tokenSource: "oauth", apiProvider: "firstParty" },
        claude_code_version: "2.1.335",
      });
    } else if (request.subtype === "interrupt") {
      controlResponse(message.request_id, { still_queued: [] });
      // A CLI that never ends the turn it was asked to interrupt.
      if (process.env.FAKE_CLAUDE_IGNORE_INTERRUPT === "1") return;
      const turn = activeTurn;
      if (turn && !turn.done) {
        turn.release?.();
        finish(turn, "interrupted");
      }
    } else if (request.subtype === "set_model" && process.env.FAKE_CLAUDE_SLOW_SET_MODEL) {
      // A CLI that takes its time switching the model.
      setTimeout(() => controlResponse(message.request_id, {}), Number(process.env.FAKE_CLAUDE_SLOW_SET_MODEL));
    } else if (request.subtype === "mcp_status" && process.env.FAKE_CLAUDE_NO_MCP_STATUS === "1") {
      // A CLI that does not know the request: nothing proves the tools are there.
      send({ type: "control_response", response: { subtype: "error", request_id: message.request_id, error: "unknown request subtype mcp_status" } });
    } else if (request.subtype === "mcp_status") {
      // The CLI's own live answer; FAKE_CLAUDE_MCP_STATUS overrides it for a connection that never
      // comes up.
      void mcpInit().then((mcp) => controlResponse(message.request_id, {
        mcpServers: [{ name: "pibrowser", status: process.env.FAKE_CLAUDE_MCP_STATUS ?? (mcp.connected ? "connected" : "failed") }],
      }));
    } else {
      controlResponse(message.request_id, {});
    }
    return;
  }
  if (message.type === "control_response") {
    const turn = activeTurn;
    if (turn?.resolvePermission) {
      turn.resolvePermission(message.response);
      turn.resolvePermission = null;
    }
    return;
  }
  if (message.type === "user") {
    const turn = { text: "", done: false, release: null, permission: null, resolvePermission: null };
    turn.permission = new Promise((resolve) => { turn.resolvePermission = resolve; });
    activeTurn = turn;
    void runTurn(turn).catch((error) => finish(turn, "failed", { errors: [String(error?.message ?? error)] }));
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
  handle(message);
});
lines.on("close", () => process.exit(0));
