// Focused tests for the `model` agent event: it records the task's actual model on each
// conversation snapshot without adding a message entry, parallel conversations keep their own
// models, a new prompt clears the previous one until the task announces its own, buffered events
// (arriving before the panel learns the task id) replay the same way, and history replay restores
// the model from turn metadata. Run with: pnpm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";

// agent-core/desktop sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

// conversations.ts subscribes to window.piBrowser.agent.onEvent at module scope; stub the surface so the
// test feeds the events itself and the store never depends on a preload being present.
const listeners = [];
globalThis.window = { piBrowser: { agent: { onEvent: (listener) => { listeners.push(listener); return () => {}; } } } };

const { ConversationStore } = await import("../apps/desktop/src/renderer/src/conversations.ts");
const { browserPhaseLabel, replayEntries } = await import("../apps/desktop/src/renderer/src/agent-entries.ts");

const emit = (taskId, event) => { for (const listener of listeners) listener(taskId, event); };
const receipt = (requestId, status) => ({
  kind: "browser-receipt", requestId, status, issues: [],
  outcome: { url: "", urlChanged: false, openedPages: [], closedPages: [], pageRoles: [] },
  recovery: { pageStillResponsive: null, retainedTabIds: [] },
});

const MODEL_X = { kind: "model", providerId: "deepseek", providerName: "DeepSeek", modelId: "deepseek-chat", modelName: "DeepSeek Chat" };
const MODEL_Y = { kind: "model", providerId: "anthropic", providerName: "Anthropic", modelId: "claude-sonnet-4", modelName: "Claude Sonnet 4" };

test("a model event records the model without adding a message entry", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("第一个任务");
  store.attach(id, "task-1");
  emit("task-1", MODEL_X);
  emit("task-1", { kind: "message", text: "回答" });
  const snapshot = store.get(id);
  assert.deepEqual(snapshot.model, { providerId: "deepseek", providerName: "DeepSeek", modelId: "deepseek-chat", modelName: "DeepSeek Chat" });
  assert.deepEqual(snapshot.entries.map((entry) => entry.kind), ["user", "agent"], "the model event renders no entry of its own");
  assert.equal(snapshot.entries.find((entry) => entry.kind === "agent").model.modelName, "DeepSeek Chat");
});

test("parallel conversations keep their own models and never cross", () => {
  const store = new ConversationStore();
  const a = store.startDraft();
  store.beginPrompt("A 的任务");
  store.attach(a, "task-a");
  emit("task-a", MODEL_X);
  const b = store.startDraft();
  store.beginPrompt("B 的任务");
  store.attach(b, "task-b");
  emit("task-b", MODEL_Y);
  emit("task-a", { kind: "message", text: "A 的回答" });
  emit("task-b", { kind: "message", text: "B 的回答" });
  assert.equal(store.get(a).model.modelName, "DeepSeek Chat");
  assert.equal(store.get(b).model.modelName, "Claude Sonnet 4");
  assert.deepEqual(store.get(a).entries.map((entry) => entry.text), ["A 的任务", "A 的回答"], "the other conversation's model and text never leak in");
  assert.deepEqual(store.get(b).entries.map((entry) => entry.text), ["B 的任务", "B 的回答"]);
});

test("a new prompt clears the previous model until the task announces its own", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("第一次");
  store.attach(id, "task-1");
  emit("task-1", MODEL_X);
  emit("task-1", { kind: "done", id: 1, text: "完成", sessionFile: "" });
  assert.equal(store.get(id).model.modelName, "DeepSeek Chat");
  store.beginPrompt("第二次");
  assert.equal(store.get(id).model, null, "the footer falls back to the default until the model event arrives");
  store.attach(id, "task-2");
  emit("task-2", MODEL_Y);
  assert.equal(store.get(id).model.modelName, "Claude Sonnet 4");
});

test("browser phases belong to the current prompt and an older completion cannot hide queued work", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("第一轮");
  store.attach(id, "task-1");
  emit("task-1", receipt("old", "uncertain"));
  emit("task-1", { kind: "done", id: 1, text: "完成", sessionFile: "", completion: "needs-review" });
  store.beginPrompt("第二轮");
  assert.equal(store.get(id).browserReceipts.size, 0);
  assert.equal(browserPhaseLabel(store.get(id).browserReceipts.values()), null);
  store.attach(id, "task-2");
  emit("task-2", receipt("slow", "running"));
  emit("task-2", receipt("next", "queued"));
  emit("task-2", receipt("slow", "ok"));
  assert.equal(browserPhaseLabel(store.get(id).browserReceipts.values()), "浏览器任务等待执行");
  emit("task-2", receipt("next", "running"));
  assert.equal(browserPhaseLabel(store.get(id).browserReceipts.values()), "浏览器任务运行中");
});

test("two tab-local snapshots cannot submit into the same running session file", () => {
  const store = new ConversationStore();
  const running = store.beginPrompt("原任务");
  store.attach(running, "task-running");
  emit("task-running", { kind: "session", sessionFile: "shared.jsonl", mode: "chat" });
  store.startDraft();
  const history = { sessionFile: "shared.jsonl", turns: [{ id: "old", startedAt: "2026-12-05T10:00:00.000Z", text: "旧任务", mode: "chat", outcome: "done", events: [] }] };
  store.loadFromHistory(history);
  assert.equal(store.sessionRunningElsewhere("shared.jsonl"), true);
  assert.equal(store.sessionRunningElsewhere("other.jsonl"), false);
  emit("task-running", { kind: "done", id: 1, text: "完成", sessionFile: "shared.jsonl" });
  assert.equal(store.sessionRunningElsewhere("shared.jsonl"), false);
});

test("queueing a follow-up keeps the running task id available to Stop", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("正在执行");
  store.attach(id, "task-running");
  store.beginPrompt("排队追问");
  store.beginPrompt("第二条排队追问");
  assert.equal(store.get(id).taskId, "task-running");
  assert.equal(store.owns("task-running"), true);
  assert.deepEqual(store.get(id).entries.map((entry) => entry.text), ["正在执行", "排队追问", "第二条排队追问"]);
  emit("task-running", { kind: "message", text: "排队期间继续输出" });
  emit("task-running", { kind: "cancelled", id: 1, text: "已停止", sessionFile: "" });
  emit("task-running", { kind: "queued-dropped", sessionFile: "", count: 2 });
  assert.deepEqual(store.get(id).entries.map((entry) => entry.kind), ["user", "agent", "result"]);
  assert.equal(store.get(id).entries[0].text, "正在执行", "marked queued bubbles are removed even when later output follows them");
});

test("a queued prompt that starts becomes running and keeps Stop attached to its new task", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("先执行");
  store.attach(id, "task-first");
  emit("task-first", { kind: "session", sessionFile: "queue.jsonl", mode: "chat" });
  store.beginPrompt("随后执行");
  emit("task-first", { kind: "done", id: 1, text: "完成", sessionFile: "queue.jsonl" });
  assert.equal(store.get(id).running, false);
  emit("task-next", { kind: "queued", sessionFile: "queue.jsonl" });
  const snapshot = store.get(id);
  assert.equal(snapshot.taskId, "task-next");
  assert.equal(snapshot.running, true);
  assert.equal(snapshot.outcome, null);
  assert.equal(snapshot.entries.find((entry) => entry.text === "随后执行").queued, false);
  assert.equal(store.owns("task-next"), true);
});

test("a direct prompt clears only its own stale queue mark after a completion race", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("第一轮");
  store.attach(id, "task-first");
  store.beginPrompt("直接开始的第二轮");
  const directEntryKey = store.get(id).lastKey;
  emit("task-first", { kind: "done", id: 1, text: "完成", sessionFile: "" });
  store.attach(id, "task-second", directEntryKey);
  assert.equal(store.get(id).entries.find((entry) => entry.key === directEntryKey).queued, false);
  store.beginPrompt("真正排队的第三轮");
  emit("task-second", { kind: "cancelled", id: 2, text: "已停止", sessionFile: "" });
  emit("task-second", { kind: "queued-dropped", sessionFile: "", count: 1 });
  assert.deepEqual(store.get(id).entries.filter((entry) => entry.kind === "user").map((entry) => entry.text), ["第一轮", "直接开始的第二轮"]);
});

test("model events that beat the task id are buffered and replayed like any other event", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("先到的事件");
  emit("task-late", MODEL_Y);
  emit("task-late", { kind: "text_delta", delta: "流式" });
  store.attach(id, "task-late");
  const snapshot = store.get(id);
  assert.equal(snapshot.model.modelName, "Claude Sonnet 4");
  assert.deepEqual(snapshot.entries.map((entry) => entry.text), ["先到的事件", "流式"]);
});

test("history replay restores the model from turn metadata and shows it on the turn line", () => {
  const detail = {
    sessionFile: "s.jsonl",
    turns: [
      {
        id: "t1",
        startedAt: "2026-12-05T10:00:00.000Z",
        text: "历史任务",
        mode: "chat",
        outcome: "done",
        providerId: "deepseek",
        providerName: "DeepSeek",
        modelId: "deepseek-chat",
        modelName: "DeepSeek Chat",
        events: [MODEL_X, { kind: "message", text: "旧回答" }],
      },
      {
        id: "t2",
        startedAt: "2026-12-05T11:00:00.000Z",
        text: "第二轮",
        mode: "chat",
        outcome: "done",
        providerId: "anthropic",
        providerName: "Anthropic",
        modelId: "claude-sonnet-4",
        modelName: "Claude Sonnet 4",
        events: [MODEL_Y, { kind: "message", text: "新回答" }],
      },
    ],
  };
  const replayed = replayEntries(detail);
  assert.equal(replayed.model.modelName, "Claude Sonnet 4", "the newest turn with metadata wins");
  assert.ok(!replayed.entries.some((entry) => entry.text === "DeepSeek" || entry.text === "Claude Sonnet 4"),
    "the replayed model event adds no entry");
  const turnLines = replayed.entries.filter((entry) => entry.kind === "mode").map((entry) => entry.text);
  assert.equal(turnLines.length, 2);
  assert.match(turnLines[0], /对话 · DeepSeek Chat · 完成/u);
  assert.match(turnLines[1], /对话 · Claude Sonnet 4 · 完成/u);
  assert.equal(replayed.entries.find((entry) => entry.text === "旧回答").model.modelName, "DeepSeek Chat");
  assert.equal(replayed.entries.find((entry) => entry.text === "新回答").model.modelName, "Claude Sonnet 4",
    "each historical reply keeps the model of its own turn");

  const store = new ConversationStore();
  const id = store.loadFromHistory(detail);
  assert.equal(store.get(id).model.modelName, "Claude Sonnet 4");
  // Old tasks recorded before model metadata existed fall back to the default placeholder.
  const legacy = replayEntries({ turns: [{ id: "t0", startedAt: "2026-11-01T00:00:00.000Z", text: "旧任务", mode: "chat", outcome: "failed", events: [] }] });
  assert.equal(legacy.model, null);
});

test("history replay folds browser receipts and keeps warning outcomes distinct", () => {
  const detail = {
    sessionFile: "receipt-session.jsonl",
    turns: [{
      id: "receipt-turn", startedAt: "2026-12-08T01:00:00.000Z", text: "异常任务", mode: "local", outcome: "done-warnings",
      events: [receipt("historic", "queued"), receipt("historic", "running"), receipt("historic", "ok"), { kind: "done", completion: "done-warnings" }],
    }],
  };
  const replayed = replayEntries(detail);
  const browsers = replayed.entries.filter((entry) => entry.kind === "browser");
  assert.equal(browsers.length, 1);
  assert.equal(browsers[0].receiptStatus, "ok");
  const mode = replayed.entries.find((entry) => entry.kind === "mode");
  assert.ok(mode?.text.includes("完成但有警告"), "the turn line keeps the full six-outcome label (PRD §10 49)");
  assert.ok(!replayed.entries.some((entry) => entry.kind === "result"),
    "replay drops result rows and closes the turn with the mode line; the live result row folds warnings into 完成");
});

test("a failed model request shows no citation row, live and replay agree", () => {
  const SOURCES = [{ title: "引用页", url: "https://example.com/page" }];
  // Live: the sources event arrives before the error; the error turn must not surface them.
  const store = new ConversationStore();
  const id = store.beginPrompt("会失败的任务");
  store.attach(id, "task-9");
  emit("task-9", { kind: "sources", sources: SOURCES });
  emit("task-9", { kind: "error", message: "model request failed" });
  assert.ok(!store.get(id).entries.some((entry) => entry.sources?.length), "live drops the sources on error");
  // Replay: the same turn read back from history matches the live rendering.
  const replayed = replayEntries({
    sessionFile: "failed-session.jsonl",
    turns: [{
      id: "failed-turn", startedAt: "2026-12-14T01:00:00.000Z", text: "会失败的任务", mode: "chat", outcome: "failed",
      events: [{ kind: "sources", sources: SOURCES }, { kind: "error", message: "model request failed" }],
    }],
  });
  assert.ok(!replayed.entries.some((entry) => entry.sources?.length), "replay attaches no sources to the error entry");
});

test("dropSession removes every snapshot of a deleted conversation and falls back to a fresh draft", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("要被删除的任务");
  store.attach(id, "task-1");
  emit("task-1", { kind: "session", sessionFile: "/tmp/sessions/chat/doomed.jsonl", mode: "chat" });
  emit("task-1", { kind: "message", text: "回答" });
  const other = store.startDraft();
  store.beginPrompt("无关任务");
  store.attach(other, "task-2");
  emit("task-2", { kind: "message", text: "另一个回答" });
  // Put the doomed conversation back on screen so the drop has a view to replace.
  store.activate(id);

  store.dropSession("/tmp/sessions/chat/doomed.jsonl");
  assert.equal(store.get(id), undefined, "the doomed conversation is gone from memory");
  assert.ok(store.get(other), "unrelated conversations survive");
  const current = store.active();
  assert.equal(current.entries.length, 0, "the view falls back to a fresh draft");
  assert.equal(current.sessionFile, null);
  store.dropSession("/tmp/sessions/chat/missing.jsonl");
  assert.equal(store.active().entries.length, 0, "dropping an unknown session is a no-op");
});

test("a process death drops queued bubbles in their owning conversation, even off screen", () => {
  const store = new ConversationStore();
  const bg = store.beginPrompt("后台任务");
  store.attach(bg, "task-bg");
  emit("task-bg", { kind: "session", sessionFile: "/tmp/sessions/chat/bg.jsonl", mode: "chat" });
  store.beginPrompt("排队的追问");
  assert.equal(store.get(bg).entries.some((entry) => entry.kind === "user" && entry.queued), true, "the follow-up sits queued while the task runs");
  // The user is looking at another conversation when the agent process dies.
  const fg = store.startDraft();
  store.activate(fg);
  store.beginPrompt("前台任务");
  emit(null, { kind: "queued-dropped", sessionFile: "/tmp/sessions/chat/bg.jsonl", count: 1 });
  assert.equal(store.get(bg).entries.some((entry) => entry.kind === "user" && entry.queued), false, "the queued bubble is dropped in its owner");
  assert.equal(store.get(bg).running, false);
  assert.deepEqual(store.get(fg).entries.filter((entry) => entry.kind === "user").map((entry) => entry.text), ["前台任务"], "the on-screen conversation keeps its entries");
});
