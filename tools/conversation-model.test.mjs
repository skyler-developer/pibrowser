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
const remoteStarts = [];
globalThis.window = { piBrowserUiLanguage: "zh", piBrowser: {
  agent: { onEvent: (listener) => { listeners.push(listener); return () => {}; } },
  history: { onCompanionTask: (listener) => { remoteStarts.push(listener); return () => {}; } },
} };

const { ConversationStore } = await import("../apps/desktop/src/renderer/src/conversations.ts");
const { conversationRows, replayEntries, runningStatusLabel, taskReplies } = await import("../apps/desktop/src/renderer/src/agent-entries.ts");
const { renderReplayHtml } = await import("../apps/desktop/src/renderer/src/replay-export.ts");

const emit = (taskId, event, sequence) => { for (const listener of listeners) listener(taskId, event, sequence); };
const receipt = (requestId, status) => ({
  kind: "browser-receipt", requestId, status, issues: [],
  outcome: { url: "", urlChanged: false, openedPages: [], closedPages: [], pageRoles: [] },
  recovery: { pageStillResponsive: null, retainedTabIds: [] },
});

const MODEL_X = { kind: "model", providerId: "deepseek", providerName: "DeepSeek", modelId: "deepseek-chat", modelName: "DeepSeek Chat" };
const MODEL_Y = { kind: "model", providerId: "anthropic", providerName: "Anthropic", modelId: "claude-sonnet-4", modelName: "Claude Sonnet 4" };

test("a mobile turn is streamed into the open desktop chat when it wins concurrent admission", () => {
  const store = new ConversationStore();
  const sessionFile = "desktop-companion-race.jsonl";
  const detail = { id: "desktop-companion-race", title: "桌面历史", mode: "chat", sessionFile, turns: [] };
  const id = store.loadFromHistory(detail);
  store.beginPrompt("这条桌面消息会回到输入框");
  const task = { id: "remote-race", sessionFile, startedAt: new Date().toISOString(), text: "手机续聊", mode: "chat" };
  remoteStarts.at(-1)(detail.id, task, true);
  store.failPrompt(id);
  assert.equal(store.get(id).taskId, task.id);
  assert.deepEqual(store.get(id).entries.map(({ text }) => text), [task.text]);
  assert.equal(store.loadFromHistory({ ...detail, runningTaskId: task.id }), id);
  emit(task.id, { kind: "text_delta", delta: "逐步回答" });
  const snapshot = store.get(id);
  assert.equal(snapshot.entries.at(-1).text, "逐步回答");
  assert.equal(snapshot.running, true);
  assert.equal(snapshot.companionId, undefined, "desktop capabilities continue to follow desktop chat settings");
});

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

test("completed history transfer keeps the authoritative live tool and reply entries", () => {
  const target = new ConversationStore();
  const targetId = target.beginPrompt("已完成任务", [], undefined, "local");
  const taskId = "completed-transfer";
  const sessionFile = "completed-transfer.jsonl";
  target.attach(targetId, taskId);
  const events = [
    { kind: "session", sessionFile, mode: "local" },
    { kind: "tool", phase: "start", callId: "completed-call", tool: "browser_js", input: "{}" },
    { kind: "tool", phase: "end", callId: "completed-call", tool: "browser_js", output: "done", durationMs: 5 },
    { kind: "message", text: "完成回复" },
    { kind: "done", id: 1, text: "完成回复", sessionFile },
  ];
  events.forEach((event, index) => emit(taskId, event, index + 1));
  const source = new ConversationStore();
  const sourceId = source.loadFromHistory({
    id: "completed-history", title: "已完成任务", mode: "local", sessionFile,
    turns: [{ id: taskId, startedAt: "2027-01-01T00:00:00.000Z", text: "已完成任务", mode: "local", outcome: "done", events }],
  });
  const transfer = source.transferSnapshot(sourceId);
  target.importTransfer(transfer.snapshot, undefined, sourceId, events.map((event, index) => ({ sequence: index + 1, taskId, event })));
  const merged = target.get(targetId);
  assert.equal(merged.entries.filter((entry) => entry.kind === "tool").length, 1, "the persisted tool is not replayed over the completed live snapshot");
  assert.equal(merged.entries.filter((entry) => entry.kind === "agent" && entry.text === "完成回复").length, 1);
  assert.equal(merged.eventCursor, events.length);
});

test("the running status follows active browser requests and leaves unconfirmed results to the step rows", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("第一轮");
  const label = () => runningStatusLabel(store.get(id).browserReceipts.values());
  store.attach(id, "task-1");
  emit("task-1", receipt("old", "uncertain"));
  assert.equal(label(), "执行中");
  emit("task-1", { kind: "done", id: 1, text: "完成", sessionFile: "", completion: "needs-review" });
  store.beginPrompt("第二轮");
  assert.equal(store.get(id).browserReceipts.size, 0);
  assert.equal(label(), "执行中");
  store.attach(id, "task-2");
  emit("task-2", receipt("slow", "running"));
  emit("task-2", receipt("next", "queued"));
  emit("task-2", receipt("slow", "ok"));
  assert.equal(label(), "浏览器任务等待执行");
  emit("task-2", receipt("next", "running"));
  assert.equal(label(), "进行中");
  emit("task-2", receipt("next", "uncertain"));
  assert.equal(label(), "执行中");
  emit("task-2", receipt("check", "queued"));
  assert.equal(label(), "浏览器任务等待执行");
});

test("two tab-local snapshots cannot submit into the same running session file", () => {
  const store = new ConversationStore();
  const running = store.beginPrompt("原任务");
  store.attach(running, "task-running");
  emit("task-running", { kind: "session", sessionFile: "shared.jsonl", mode: "chat" });
  store.startDraft();
  const history = { id: "old", title: "前一任务", mode: "chat", sessionFile: "shared.jsonl", turns: [{ id: "old", startedAt: "2026-12-05T10:00:00.000Z", text: "前一任务", mode: "chat", outcome: "done", events: [] }] };
  store.loadFromHistory(history);
  assert.equal(store.sessionRunningElsewhere("shared.jsonl"), true);
  assert.equal(store.sessionRunningElsewhere("other.jsonl"), false);
  emit("task-running", { kind: "done", id: 1, text: "完成", sessionFile: "shared.jsonl" });
  assert.equal(store.sessionRunningElsewhere("shared.jsonl"), false);
});

test("a follow-up queued while running stays out of the log and keeps Stop on the running task", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("正在执行");
  store.attach(id, "task-running");
  assert.equal(store.enqueuePrompt("q-1", "排队追问"), id);
  assert.equal(store.enqueuePrompt("q-2", "第二条排队追问"), id);
  assert.equal(store.get(id).taskId, "task-running");
  assert.equal(store.owns("task-running"), true);
  assert.deepEqual(store.get(id).queue.map((item) => item.text), ["排队追问", "第二条排队追问"]);
  emit("task-running", { kind: "message", text: "排队期间继续输出" });
  assert.deepEqual(store.get(id).entries.map((entry) => entry.text), ["正在执行", "排队期间继续输出"], "queued items never enter the transcript while the task streams");
  store.dropQueueItem(id, "q-1");
  assert.deepEqual(store.get(id).queue.map((item) => item.text), ["第二条排队追问"]);
  emit("task-running", { kind: "cancelled", id: 1, text: "已停止", sessionFile: "" });
  emit("task-running", { kind: "queued-dropped", sessionFile: "", count: 1 });
  assert.equal(store.get(id).queue.length, 0);
  assert.deepEqual(store.get(id).entries.map((entry) => entry.kind), ["user", "agent", "result"]);
});

test("a queued follow-up that fires becomes the running task and logs its user row then", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("先执行");
  store.attach(id, "task-first");
  emit("task-first", { kind: "session", sessionFile: "queue.jsonl", mode: "local" });
  store.enqueuePrompt("q-next", "随后执行", [{ src: "data:image/png;base64,AA", name: "shot.png" }], "随后执行 @shot.png");
  emit("task-first", { kind: "done", id: 1, text: "完成", sessionFile: "queue.jsonl" });
  assert.equal(store.get(id).running, false);
  assert.deepEqual(store.get(id).queue.map((item) => item.text), ["随后执行"], "the item waits in the queue until its task actually starts");
  emit("task-next", { kind: "queued", sessionFile: "queue.jsonl", queueId: "q-next" });
  const snapshot = store.get(id);
  assert.equal(snapshot.taskId, "task-next");
  assert.equal(snapshot.running, true);
  assert.equal(snapshot.outcome, null);
  assert.equal(snapshot.queue.length, 0);
  const user = snapshot.entries.find((entry) => entry.text === "随后执行");
  assert.deepEqual(user.images, ["data:image/png;base64,AA"]);
  assert.equal(user.markup, "随后执行 @shot.png");
  assert.equal(store.owns("task-next"), true);
});

test("a duplicate view of a session does not receive another tab's queued task", () => {
  const store = new ConversationStore();
  const sessionFile = "shared.jsonl";
  const detail = { id: "shared", title: "共享会话", mode: "local", sessionFile, turns: [] };
  const original = store.loadFromHistory(detail);
  const later = store.loadFromHistory(detail);
  store.beginPrompt("主任务");
  store.attach(later, "owner-task");
  store.enqueuePrompt("owner-queue", "排队消息", [], undefined, "local");
  emit("next-task", { kind: "queued", sessionFile, queueId: "owner-queue" });
  assert.equal(store.get(original).entries.length, 0);
  assert.equal(store.get(later).queue.length, 0);
  assert.equal(store.get(later).entries.at(-1).prompt.taskId, "next-task");
  assert.equal(store.get(later).entries.at(-1).text, "排队消息");
});

test("立即追问 moves a queued follow-up into the running turn without ending the task", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("正在执行");
  store.attach(id, "task-running");
  store.enqueuePrompt("q-1", "马上追问");
  store.setQueueSteering(id, "q-1", true);
  assert.equal(store.get(id).queue[0].steering, true);
  emit("task-running", { kind: "steered", queueId: "q-1", text: "马上追问" });
  const snapshot = store.get(id);
  assert.equal(snapshot.queue.length, 0);
  assert.equal(snapshot.running, true);
  assert.equal(snapshot.taskId, "task-running", "the running task keeps the same id after a steer");
  assert.equal(snapshot.entries.at(-1).kind, "user");
  assert.equal(snapshot.entries.at(-1).text, "马上追问");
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

test("live and replayed replies share the task's recorded fork boundaries after a steer", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("首条任务", [], undefined, "local", undefined, { sourceDetached: true });
  const session = { kind: "session", mode: "local", sessionFile: "session.jsonl", sessionStartId: null };
  const done = { kind: "done", id: 1, text: "最终回答", sessionFile: "session.jsonl", sessionEndId: "end" };
  const events = [
    session,
    { kind: "message", text: "中间回答" },
    { kind: "steered", queueId: "q-1", text: "立即追问" },
    { kind: "message", text: "最终回答" },
    done,
  ];
  // Events that race ahead of the invoke result are replayed when the task ID arrives.
  events.forEach((event) => emit("steered-task", event));
  store.attach(id, "steered-task");
  const replayed = replayEntries({
    id: "steered-conversation", title: "首条任务", mode: "local", sessionFile: "session.jsonl",
    turns: [{ id: "steered-task", startedAt: "2026-12-05T10:00:00.000Z", text: "首条任务", mode: "local", outcome: "done", sessionStartId: null, sessionEndId: "end", sourceDetached: true, events }],
  });
  for (const entries of [store.get(id).entries, replayed.entries]) {
    const pairs = taskReplies(entries);
    assert.equal(pairs.size, 1);
    const [key, prompt] = [...pairs][0];
    assert.equal(entries.find((entry) => entry.key === key).text, "最终回答");
    assert.equal(prompt.text, "首条任务");
    const { taskId, sessionStartId, sessionEndId, sourceDetached } = prompt.prompt;
    assert.deepEqual({ taskId, sessionStartId, sessionEndId, sourceDetached }, { taskId: "steered-task", sessionStartId: null, sessionEndId: "end", sourceDetached: true });
  }
});

test("an element in a steered follow-up replays without starting a task or duplicating a receipt", () => {
  const reference = {
    type: "element", tabId: "tab-1", tabInstance: "d5f19484-c851-4382-9d2b-1a28d9cf52aa", title: "Save", url: "http://localhost:5173/form",
    element: { tag: "button", role: "button", name: "Save", region: "General", selector: "#save", match: "attribute", nodeId: "936d6aa3-ebc9-4dc6-aa41-f6e1acc8c495" },
  };
  const htmlContent = '<p>接着检查 <pibrowser-reference data-type="element" data-title="Save">@Save</pibrowser-reference></p>';
  const store = new ConversationStore();
  const id = store.beginPrompt("原任务", [], undefined, "local");
  store.attach(id, "original-task");
  const events = [
    { kind: "session", mode: "local", sessionFile: "session.jsonl", sessionStartId: null },
    receipt("request-1", "running"),
    { kind: "steered", queueId: "q-element", text: "接着检查 @Save", htmlContent, references: [reference] },
    receipt("request-1", "ok"),
    { kind: "message", text: "结果", phase: "final_answer" },
    { kind: "done", id: 1, text: "结果", sessionFile: "session.jsonl", sessionEndId: "end" },
  ];
  events.forEach((event) => emit("original-task", event));
  const detail = {
    id: "element-conversation", title: "原任务", mode: "local", sessionFile: "session.jsonl",
    turns: [{ id: "original-task", startedAt: "2026-12-05T10:00:00.000Z", text: "原任务", mode: "local", outcome: "done", sessionStartId: null, sessionEndId: "end", events }],
  };
  for (const entries of [store.get(id).entries, replayEntries(detail).entries]) {
    const next = entries.find((entry) => entry.text === "接着检查 @Save");
    assert.equal(next.prompt, undefined);
    assert.equal(next.followUpMarkup, htmlContent);
    assert.deepEqual(next.followUpReferences, [reference]);
    assert.equal(taskReplies(entries).get(entries.find((entry) => entry.text === "结果").key)?.prompt.taskId, "original-task");
    assert.deepEqual(entries.filter((entry) => entry.requestId === "request-1").map((entry) => entry.receiptStatus), ["ok"]);
  }
  assert.match(renderReplayHtml(detail).html, /href="http:\/\/localhost:5173\/form"[^>]*>Save<\/a>/);
});

test("a local task folds its ordered process when an answer streams and keeps review stages visible", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("分析", [], undefined, "local");
  const taskId = "local-fold";
  store.attach(id, taskId);
  const rows = () => {
    const snapshot = store.get(id);
    return conversationRows(snapshot.entries, snapshot.running);
  };
  const start = (callId, tool) => ({ kind: "tool", phase: "start", callId, tool, input: callId });
  const end = (callId, tool, exitCode) => ({ kind: "tool", phase: "end", callId, tool, exitCode, durationMs: 200 });
  const events = [
    { kind: "thinking", text: "思考路线" },
    { kind: "message", phase: "commentary", text: "先读文件" },
    start("read", "read"), start("bash", "bash"), end("bash", "bash", 7), end("read", "read", 0),
    { kind: "message", phase: "commentary", text: "再看页面" },
    receipt("review", "uncertain"),
  ];
  for (const event of events) emit(taskId, event);
  assert.equal(rows().some((row) => row.kind === "execution"), false);
  emit(taskId, { kind: "text_delta", delta: "暂定说明" });
  assert.equal(rows().filter((row) => row.kind === "execution").length, 1);
  emit(taskId, { kind: "text_delta", delta: "", phase: "commentary" });
  assert.equal(rows().some((row) => row.kind === "execution"), false);
  const extra = [
    { kind: "message", phase: "commentary", text: "暂定说明" },
    start("extra", "read"), end("extra", "read", 0),
    { kind: "message", phase: "final_answer", text: "## 结论\n\n- 甲\n- 乙" },
    { kind: "done", id: 1, text: "## 结论\n\n- 甲\n- 乙", sessionFile: "s.jsonl", completion: "needs-review" },
  ];
  events.push(...extra);
  for (const event of extra) emit(taskId, event);
  const replay = replayEntries({
    sessionFile: "s.jsonl",
    turns: [{ id: taskId, text: "分析", mode: "local", startedAt: "2026-12-24T09:00:00.000Z", events }],
  });
  for (const view of [rows(), conversationRows(replay.entries, false)]) {
    const [group] = view.filter((row) => row.kind === "execution");
    assert.equal(view.filter((row) => row.kind === "execution").length, 1);
    const inner = view.filter((row) => row.groupKey === group.key);
    assert.deepEqual(inner.map((row) => row.kind === "stage" ? row.entries.map((entry) => entry.tool) : row.entry.text), [
      "思考路线", "先读文件", ["read", "bash"], "再看页面", "暂定说明", ["read"],
    ]);
    assert.equal(inner[2].entries[1].error, true, "a finished non-zero command still folds");
    assert.equal(view.find((row) => row.kind === "stage" && row.entries[0].requestId === "review").groupKey, undefined);
    assert.equal(view.find((row) => row.entry?.phase === "final_answer").entry.text, "## 结论\n\n- 甲\n- 乙");
  }
});

test("older local turns keep the last answer, user steers and unresolved tool starts in place", () => {
  const command = (phase, callId) => ({ kind: "tool", phase, callId, tool: "bash" });
  const message = (text) => ({ kind: "message", text });
  const detail = {
    sessionFile: "s.jsonl",
    turns: [
      { id: "t1", mode: "local", text: "无步骤", startedAt: "2026-12-24T09:00:00Z", outcome: "done", events: [message("42")] },
      { id: "t2", mode: "local", text: "有追问", startedAt: "2026-12-24T09:01:00Z", endedAt: "2026-12-24T09:01:10Z", outcome: "done", events: [
        message("第一段说明"), command("start", "one"), { kind: "steered", queueId: "q", text: "立即追问" },
        command("end", "one"), message("第二段说明"), command("end", "two"), message("最终回答"),
      ] },
      { id: "t3", mode: "local", text: "停止", startedAt: "2026-12-24T09:02:00Z", outcome: "cancelled", events: [
        command("start", "unfinished"), { ...message("已输出的部分内容"), phase: "commentary" },
      ] },
      { id: "t4", mode: "local", text: "失败", startedAt: "2026-12-24T09:03:00Z", outcome: "failed", events: [
        command("end", "error"), message("部分结果"), { kind: "error", message: "模型失败" },
      ] },
      { id: "t5", mode: "local", text: "等待接管", startedAt: "2026-12-24T09:04:00Z", outcome: "needs-handoff", events: [
        command("end", "handoff"), message("请登录"),
      ] },
      { id: "t6", mode: "local", text: "没有回答", startedAt: "2026-12-24T09:05:00Z", outcome: "done", events: [
        message("开始检查"), command("end", "no-answer"),
      ] },
    ],
  };
  const { entries } = replayEntries(detail);
  const rows = conversationRows(entries, false);
  const groups = rows.filter((row) => row.kind === "execution");
  const steer = rows.findIndex((row) => row.entry?.text === "立即追问");
  const answer = rows.findIndex((row) => row.entry?.text === "最终回答");
  assert.equal(groups.length, 2);
  assert.equal(groups[0].durationMs, 10_000);
  assert.equal(groups[1].durationMs, undefined);
  assert.ok(rows.indexOf(groups[0]) < steer && steer < rows.indexOf(groups[1]) && rows.indexOf(groups[1]) < answer);
  assert.equal(rows[answer].groupKey, undefined);
  assert.equal(rows.find((row) => row.kind === "stage" && row.entries[0].incomplete).groupKey, undefined);
  assert.ok(rows.some((row) => row.entry?.error && row.entry.text === "模型失败"));
  const replies = taskReplies(entries);
  assert.equal(replies.has(entries.find((entry) => entry.text === "开始检查").key), false);
  assert.equal(replies.get(entries.find((entry) => entry.text === "已输出的部分内容").key)?.prompt.taskId, "t3");
});

test("history replay restores the model from turn metadata and shows it on the turn line", () => {
  const detail = {
    id: "history-conversation", title: "历史任务", mode: "chat",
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
  const failed = replayEntries({ id: "failed", title: "任务失败", mode: "chat", turns: [{ id: "t0", startedAt: "2026-11-01T00:00:00.000Z", text: "任务失败", mode: "chat", outcome: "failed", events: [] }] });
  assert.equal(failed.model, null);
});

test("history replay restores a capsule turn's chips from htmlContent; a quote-only turn stays text", () => {
  const capsuleMarkup = '<pibrowser-reference data-type="capsule" data-title="总结" data-icon="summary">总结这个页面</pibrowser-reference>';
  const replayed = replayEntries({ turns: [{ id: "t1", startedAt: "2026-12-20T00:00:00.000Z", text: "总结这个页面", mode: "chat", outcome: "done", htmlContent: capsuleMarkup, events: [] }] });
  const capsuleRow = replayed.entries[0];
  assert.equal(capsuleRow.kind, "user");
  assert.equal(capsuleRow.capsuleMarkup, capsuleMarkup);
  assert.equal(capsuleRow.markup, undefined, "an image layout and a capsule never share the field");

  const quote = replayEntries({ turns: [{ id: "t2", startedAt: "2026-12-20T00:00:00.000Z", text: "这段是什么意思", mode: "chat", outcome: "done", htmlContent: '<pibrowser-reference data-type="selection" data-title="选段">这段是什么意思</pibrowser-reference>', events: [] }] });
  const quoteRow = quote.entries[0];
  assert.equal(quoteRow.capsuleMarkup, undefined, "a quote-only turn replays as plain text, matching its live row");
  assert.equal(quoteRow.markup, undefined);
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

test("retitle renames every in-memory snapshot of a session file and history replay restores a custom title", () => {
  const store = new ConversationStore();
  const id = store.beginPrompt("第一段提问");
  store.attach(id, "task-rename-1");
  emit("task-rename-1", { kind: "session", sessionFile: "/tmp/sessions/chat/a.jsonl", mode: "chat" });
  const other = store.startDraft();
  store.beginPrompt("无关任务");
  store.attach(other, "task-rename-2");
  emit("task-rename-2", { kind: "session", sessionFile: "/tmp/sessions/chat/b.jsonl", mode: "chat" });

  store.retitle("/tmp/sessions/chat/a.jsonl", "周报");
  assert.equal(store.get(id).title, "周报", "the renamed conversation shows the new title");
  assert.equal(store.get(other).title, "无关任务", "other conversations keep their titles");
  store.retitle("/tmp/sessions/chat/missing.jsonl", "无");
  store.retitle(null, "无");
  assert.equal(store.get(other).title, "无关任务", "an unknown session or no session file changes nothing");

  // A later prompt in the renamed conversation keeps the name instead of its own first prompt.
  const resumed = store.loadFromHistory({
    id: "renamed-chat", title: "项目复盘", mode: "chat",
    sessionFile: "/tmp/sessions/chat/c.jsonl",
    turns: [
      { id: "t-old", startedAt: "2026-12-01T00:00:00.000Z", text: "旧提问", mode: "chat", events: [] },
      { id: "t-new", startedAt: "2026-12-02T00:00:00.000Z", text: "新提问", mode: "chat", events: [] },
    ],
  });
  assert.equal(store.get(resumed).title, "项目复盘", "a renamed conversation replays under its custom title");
  const unnamed = store.loadFromHistory({
    id: "plain-chat", title: "普通提问", mode: "chat",
    turns: [{ id: "t-plain", startedAt: "2026-12-01T00:00:00.000Z", text: "普通提问", mode: "chat", events: [] }],
  });
  assert.equal(store.get(unnamed).title, "普通提问", "a conversation without a custom title replays under its first prompt");
  store.activate(resumed);
  store.beginPrompt("追问");
  assert.equal(store.get(resumed).title, "项目复盘", "a later prompt keeps the custom title");
});

test("a process death drops queued items in their owning conversation, even off screen", () => {
  const store = new ConversationStore();
  const bg = store.beginPrompt("后台任务");
  store.attach(bg, "task-bg");
  emit("task-bg", { kind: "session", sessionFile: "/tmp/sessions/chat/bg.jsonl", mode: "chat" });
  store.enqueuePrompt("q-bg", "排队的追问");
  assert.deepEqual(store.get(bg).queue.map((item) => item.text), ["排队的追问"], "the follow-up waits in the queue while the task runs");
  // The user is looking at another conversation when the agent process dies.
  const fg = store.startDraft();
  store.activate(fg);
  store.beginPrompt("前台任务");
  emit(null, { kind: "queued-dropped", sessionFile: "/tmp/sessions/chat/bg.jsonl", count: 1 });
  assert.equal(store.get(bg).queue.length, 0, "the queued item is dropped in its owner");
  assert.equal(store.get(bg).running, false);
  assert.deepEqual(store.get(bg).entries.map((entry) => entry.text), ["后台任务"], "dropping the queue leaves the task's rows alone");
  assert.deepEqual(store.get(fg).entries.filter((entry) => entry.kind === "user").map((entry) => entry.text), ["前台任务"], "the on-screen conversation keeps its entries");
});
