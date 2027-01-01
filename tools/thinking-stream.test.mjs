// Focused tests for the thinking (reasoning) stream: thinking deltas accumulate into one
// 思考过程 entry, the final thinking event replaces the streamed text, the done event closes a
// still-streaming node, a fresh prompt opens a fresh node, and history replay renders thinking
// from the persisted events. Run with: pnpm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";

// agent-core/desktop sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

// conversations.ts subscribes to window.piBrowser.agent.onEvent at module scope; stub the surface so
// the test feeds the events itself and the store never depends on a preload being present.
const listeners = [];
globalThis.window = { piBrowserUiLanguage: "zh", piBrowser: { agent: { onEvent: (listener) => { listeners.push(listener); return () => {}; } } } };

const { ConversationStore } = await import("../apps/desktop/src/renderer/src/conversations.ts");
const { entriesFor, replayEntries } = await import("../apps/desktop/src/renderer/src/agent-entries.ts");

const emit = (taskId, event) => { for (const listener of listeners) listener(taskId, event); };

test("thinking deltas accumulate into one entry the final thinking event replaces", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("想想这个问题");
  store.attach(id, "task-1");
  emit("task-1", { kind: "thinking_delta", delta: "先看看页面。" });
  emit("task-1", { kind: "thinking_delta", delta: "再数一下条目。" });
  const streaming = store.get(id).entries.map((entry) => [entry.kind, entry.streaming ? "streaming" : "done", entry.text]);
  assert.deepEqual(streaming, [["user", "done", "想想这个问题"], ["thinking", "streaming", "先看看页面。再数一下条目。"]]);
  emit("task-1", { kind: "thinking", text: "先看看页面，再数一下条目。" });
  emit("task-1", { kind: "text_delta", delta: "共 " });
  emit("task-1", { kind: "message", text: "共 三 条。" });
  emit("task-1", { kind: "done", id: 1, text: "共三条。", sessionFile: "" });
  // The thinking node sits above the reply, closed, with the authoritative text.
  const [userEntry, thinkingEntry, agentEntry, resultEntry] = store.get(id).entries;
  assert.equal(userEntry.kind, "user");
  assert.equal(thinkingEntry.kind, "thinking");
  assert.equal(thinkingEntry.streaming, false);
  assert.equal(thinkingEntry.text, "先看看页面，再数一下条目。");
  assert.equal(agentEntry.kind, "agent");
  assert.equal(agentEntry.text, "共 三 条。");
  assert.match(resultEntry.text, /^完成 · (<1s|\d+s)$/);
});

test("a thinking event without prior deltas starts its node standalone", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("任务");
  store.attach(id, "task-1");
  emit("task-1", { kind: "thinking", text: "模型只给了完整思考" });
  const entries = store.get(id).entries;
  assert.deepEqual(entries.map((entry) => entry.kind), ["user", "thinking"]);
  assert.deepEqual(entries.filter((entry) => entry.kind === "thinking").map((entry) => entry.text), ["模型只给了完整思考"]);
});

test("whitespace-only reasoning never creates a live node", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("任务");
  store.attach(id, "task-1");
  emit("task-1", { kind: "thinking_delta", delta: " \n" });
  emit("task-1", { kind: "thinking_end" });
  emit("task-1", { kind: "thinking", text: " \t" });
  assert.deepEqual(store.get(id).entries.map((entry) => entry.kind), ["user"]);
});

test("reasoning stops at the block boundary and reconciles into one final node", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("任务");
  store.attach(id, "task-1");
  const thinking = () => store.get(id).entries.filter((entry) => entry.kind === "thinking");
  emit("task-1", { kind: "thinking_delta", delta: "First" });
  emit("task-1", { kind: "thinking_delta", delta: " " });
  emit("task-1", { kind: "thinking_end" });
  emit("task-1", { kind: "text_delta", delta: "Answer " });
  assert.deepEqual(thinking().map(({ text, streaming }) => ({ text, streaming })), [{ text: "First ", streaming: false }]);
  assert.equal(store.get(id).running, true);
  emit("task-1", { kind: "thinking_delta", delta: "second" });
  assert.deepEqual(thinking().map(({ text, streaming }) => ({ text, streaming })), [{ text: "First second", streaming: true }]);
  emit("task-1", { kind: "thinking_end" });
  emit("task-1", { kind: "thinking", text: "First second." });
  assert.deepEqual(thinking().map(({ text, streaming }) => ({ text, streaming })), [{ text: "First second.", streaming: false }]);
});

test("the done event closes a thinking node that never received its final text", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("任务");
  store.attach(id, "task-1");
  emit("task-1", { kind: "thinking_delta", delta: "思考被打断了" });
  emit("task-1", { kind: "done", id: 1, text: "", sessionFile: "" });
  const thinking = store.get(id).entries.find((entry) => entry.kind === "thinking");
  assert.equal(thinking.streaming, false, "the node no longer counts as streaming");
  assert.equal(thinking.text, "思考被打断了", "the streamed text stays visible");
});

test("a fresh prompt opens a fresh thinking node instead of appending to the previous one", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("第一轮");
  store.attach(id, "task-1");
  emit("task-1", { kind: "thinking_delta", delta: "第一轮思考" });
  emit("task-1", { kind: "message", text: "第一轮回答" });
  emit("task-1", { kind: "done", id: 1, text: "第一轮回答", sessionFile: "" });
  store.beginPrompt("第二轮");
  store.attach(id, "task-2");
  emit("task-2", { kind: "thinking_delta", delta: "第二轮思考" });
  const thinking = store.get(id).entries.filter((entry) => entry.kind === "thinking");
  assert.deepEqual(thinking.map((entry) => entry.text), ["第一轮思考", "第二轮思考"]);
});

test("entry mapping: a thinking event yields a thinking entry, a thinking delta yields none", () => {
  const key = { current: 0 };
  const task = { startedAt: 0 };
  assert.deepEqual(entriesFor({ kind: "thinking", text: "思考" }, key, task).map((entry) => entry.kind), ["thinking"]);
  assert.deepEqual(entriesFor({ kind: "thinking_delta", delta: "…" }, key, task), []);
});

test("history replay renders only non-blank 思考过程 nodes from the persisted events", () => {
  const replayed = replayEntries({
    sessionFile: "/tmp/session.jsonl",
    turns: [{
      id: "t0",
      startedAt: "2026-12-12T00:00:00.000Z",
      text: "历史任务",
      mode: "chat",
      outcome: "done",
      modelId: "deepseek-chat",
      events: [
        { kind: "thinking", text: " " },
        { kind: "thinking", text: "历史思考" },
        { kind: "message", text: "历史回答" },
      ],
    }],
  });
  assert.deepEqual(replayed.entries.map((entry) => entry.kind), ["user", "thinking", "agent", "mode"]);
  assert.equal(replayed.entries.find((entry) => entry.kind === "thinking").text, "历史思考");
});
