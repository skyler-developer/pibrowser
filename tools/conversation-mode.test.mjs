// Mid-conversation mode switching (ADR 0020 决策 2 修订, ExecPlan 2026-12-15): the conversation
// store re-points a conversation's sticky mode, TaskStore summarizes the newest mode plus the
// mode trajectory for the history rows, and the session factory reloads the same conversation
// file with the other mode's session directory and working directory — the reload path
// worker.ts open() takes when a switched conversation's next prompt arrives. Run with: pnpm test

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { register } from "node:module";

// agent-core/desktop sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

// conversations.ts subscribes to window.piBrowser.agent.onEvent at module scope; stub the surface
// so the test feeds the events itself and the store never depends on a preload being present.
const listeners = [];
globalThis.window = { piBrowser: { agent: { onEvent: (listener) => { listeners.push(listener); return () => {}; } } } };

const { ConversationStore } = await import("../apps/desktop/src/renderer/src/conversations.ts");
const { TaskStore } = await import("../apps/desktop/src/main/task-store.ts");
const { createBrowserAgentSession } = await import("../packages/agent-core/src/index.ts");
const { SessionManager } = await import("../packages/agent-core/src/fork-session.ts");

/** Seeds one conversation of turns with the given modes on a shared session file. */
async function seedTurns(store, sessionFile, modes) {
  let oldestId;
  for (const [index, mode] of modes.entries()) {
    // Task ids carry a millisecond timestamp; begins in the same millisecond would collide.
    if (index > 0) await delay(2);
    const task = store.begin({ text: `第${index + 1}轮`, mode });
    oldestId ??= task.id;
    store.attachSession(task.id, sessionFile);
    store.finish(task.id, "done");
  }
  return oldestId;
}

test("switchMode re-points the sticky mode of a started conversation", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("查一下这个页面", [], undefined, "chat");
  assert.equal(store.get(id).mode, "chat");
  store.switchMode(id, "local");
  assert.equal(store.get(id).mode, "local", "the next prompt in this conversation runs local");
  store.switchMode(id, "local");
  assert.equal(store.get(id).mode, "local", "switching to the current mode is a no-op");
  // The panel captures the id before the setMode round-trip; a conversation the user switched to
  // meanwhile must stay untouched (CR 2026-12-15).
  store.startDraft();
  const otherId = store.beginPrompt("另一个会话", [], undefined, "chat");
  assert.notEqual(otherId, id);
  store.switchMode(id, "chat");
  assert.equal(store.get(id).mode, "chat");
  assert.equal(store.get(otherId).mode, "chat", "a switch aimed at another conversation never lands here");
});

test("a draft without a first prompt keeps following the window switch", () => {
  const store = new ConversationStore();
  const id = store.startDraft();
  store.switchMode(id, "local");
  assert.equal(store.get(id).mode, null, "a draft has no sticky mode to re-point");
});

test("listConversations reports the newest mode and the trajectory of a switched conversation", async () => {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-tasks-"));
  try {
    const store = new TaskStore(userData);
    const sessionFile = join(userData, "sessions", "chat", "a.jsonl");
    const oldestId = await seedTurns(store, sessionFile, ["chat", "chat", "local"]);
    const summary = store.listConversations().find((conversation) => conversation.id === oldestId);
    assert.ok(summary, "the conversation is summarized");
    assert.equal(summary.mode, "local", "the newest turn's mode is the conversation's current mode");
    assert.deepEqual(summary.modes, ["chat", "local"], "the trajectory lists mode runs oldest first");

    // A separate conversation: shared session files group into one conversation.
    const roundTrip = await seedTurns(store, join(userData, "sessions", "chat", "b.jsonl"), ["chat", "local", "chat"]);
    const switched = store.listConversations().find((conversation) => conversation.id === roundTrip);
    assert.ok(switched, "the round-trip conversation is summarized");
    assert.equal(switched.mode, "chat");
    assert.deepEqual(switched.modes, ["chat", "local", "chat"], "a chat → local → chat conversation keeps all three runs");

    const single = store.begin({ text: "纯对话任务", mode: "chat" });
    store.finish(single.id, "done");
    const plain = store.listConversations().find((conversation) => conversation.id === single.id);
    assert.ok(plain, "the standalone task is summarized");
    assert.equal(plain.modes, undefined, "a single-mode conversation keeps its tooltip to one label");
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- session reload across modes

/** A minimal pi extension with one tool, so the agent loop is real even without browser tools. */
function echoExtension(pi) {
  pi.registerTool({
    name: "echo",
    label: "Echo",
    description: "Returns its input text unchanged.",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    async execute(_toolCallId, params) {
      return { content: [{ type: "text", text: `echo: ${params.text}` }], details: {} };
    },
  });
}

function openaiText(text) {
  const chunks = [
    { id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    { id: "chatcmpl-test", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } } },
  ];
  return `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
}

/** Records the body of every request, then answers from the script; the last entry repeats. */
function scriptedServer(script) {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      let body = {};
      try {
        body = JSON.parse(raw || "{}");
      } catch {
        body = { raw };
      }
      requests.push({ body });
      const turn = script[Math.min(requests.length - 1, script.length - 1)];
      res.statusCode = 200;
      res.setHeader("content-type", "text/event-stream");
      res.end(turn);
    });
  });
  return { server, requests };
}

test("the same conversation file reloads with the other mode's session dir and cwd", async () => {
  const { server, requests } = scriptedServer([openaiText("第一轮完成"), openaiText("第二轮完成")]);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const agentDir = mkdtempSync(join(tmpdir(), "pibrowser-mode-agent-"));
  const chatCwd = mkdtempSync(join(tmpdir(), "pibrowser-mode-chat-cwd-"));
  const localCwd = mkdtempSync(join(tmpdir(), "pibrowser-mode-local-cwd-"));
  const base = {
    provider: {
      id: "custom-openai-e2e",
      name: "E2E Provider",
      model: "e2e-model",
      custom: {
        baseUrl: `http://127.0.0.1:${port}/v1`,
        api: "openai-completions",
        models: [{ id: "e2e-model", name: "E2E Model" }],
      },
    },
    apiKey: "sk-e2e",
    agentDir,
    tools: ["echo"],
    extensions: [echoExtension],
  };
  try {
    const chatManager = SessionManager.create(chatCwd, join(agentDir, "sessions", "chat"));
    const chat = await createBrowserAgentSession({ ...base, cwd: chatCwd, systemPrompt: "You are a chat agent.", sessionManager: chatManager });
    await chat.prompt("第一轮：对话模式的任务");
    const file = chatManager.getSessionFile();
    assert.ok(file, "the chat turn saved a conversation file");
    chat.dispose();

    // The reload path worker.ts open() takes when the switched conversation's next prompt arrives:
    // same file, the other mode's session directory and working directory.
    const localManager = SessionManager.open(file, join(agentDir, "sessions", "local"), localCwd);
    const local = await createBrowserAgentSession({ ...base, cwd: localCwd, systemPrompt: "You are a local agent.", sessionManager: localManager });
    await local.prompt("第二轮：本机模式的任务");
    assert.equal(local.getLastAssistantText(), "第二轮完成");
    assert.ok(
      JSON.stringify(requests[1].body.messages).includes("第一轮：对话模式的任务"),
      "the reloaded session carries the earlier mode's turn history on the same file",
    );
    local.dispose();
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
    rmSync(chatCwd, { recursive: true, force: true });
    rmSync(localCwd, { recursive: true, force: true });
    server.close();
  }
});
