// Focused tests for the citation-driven source row (B-018/B-036): the `sources` event carries only
// the pages the prompt explicitly referenced, the reply consumes them once (streamed or not), a
// turn without references shows no row, and history replay restores the row. Run with: pnpm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";

// agent-core/desktop sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

// conversations.ts subscribes to window.piBrowser.agent.onEvent at module scope; stub the surface so the
// test feeds the events itself and the store never depends on a preload being present.
const listeners = [];
globalThis.window = { piBrowserUiLanguage: "zh", piBrowser: { agent: { onEvent: (listener) => { listeners.push(listener); return () => {}; } } } };

const { ConversationStore } = await import("../apps/desktop/src/renderer/src/conversations.ts");
const { replayEntries } = await import("../apps/desktop/src/renderer/src/agent-entries.ts");
const { referenceSources } = await import("../packages/agent-core/src/references.ts");

const emit = (taskId, event) => { for (const listener of listeners) listener(taskId, event); };

const SOURCES = { kind: "sources", sources: [{ url: "https://example.test/page", title: "Example Page" }] };
const MODEL = { kind: "model", providerId: "deepseek", providerName: "DeepSeek", modelId: "deepseek-chat", modelName: "DeepSeek Chat" };

function conversation(store) {
  store.startDraft();
  const id = store.beginPrompt("帮我对比", [], undefined, "local");
  return { id, task: (name) => { store.attach(id, name); return name; } };
}

test("sources attach to the turn's streamed reply and clear for the next turn", () => {
  const store = new ConversationStore();
  const { id, task } = conversation(store);
  emit(task("t1"), SOURCES);
  emit("t1", { kind: "text_delta", delta: "对比结果" });
  emit("t1", { kind: "message", text: "对比结果" });
  const reply = store.get(id).entries.find((entry) => entry.kind === "agent");
  assert.deepEqual(reply.sources, SOURCES.sources);
  // A reply-less next turn must not inherit the previous turn's row.
  store.beginPrompt("再来一条", [], undefined, "local");
  emit(task("t2"), MODEL);
  emit("t2", { kind: "message", text: "第二条" });
  const replies = store.get(id).entries.filter((entry) => entry.kind === "agent" && !entry.streaming);
  assert.equal(replies[1].sources, undefined);
});

test("a reply that never streamed still gets the row; a turn without references shows none", () => {
  const store = new ConversationStore();
  const { id, task } = conversation(store);
  emit(task("t1"), SOURCES);
  emit("t1", { kind: "message", text: "直接完成" });
  assert.deepEqual(store.get(id).entries.find((entry) => entry.kind === "agent").sources, SOURCES.sources);
  const other = new ConversationStore();
  const otherId = other.startDraft();
  other.beginPrompt("无引用", [], undefined, "local");
  other.attach(otherId, "u1");
  emit("u1", { kind: "message", text: "无引用" });
  assert.equal(other.get(otherId).entries.find((entry) => entry.kind === "agent").sources, undefined);
});

test("history replay restores the citation row from the logged sources event", () => {
  const detail = {
    sessionFile: "s1",
    turns: [{
      mode: "local", text: "帮我对比", startedAt: new Date().toISOString(),
      events: [SOURCES, { kind: "message", text: "对比结果" }],
    }],
  };
  const { entries } = replayEntries(detail);
  const reply = entries.find((entry) => entry.kind === "agent");
  assert.deepEqual(reply.sources, SOURCES.sources);
});

test("referenceSources keeps only resolved, sanitized, distinct pages", () => {
  const resolved = [
    { kind: "page", title: "A 页面", url: "https://user:pass@a.test/p?q=secret#frag" },
    { kind: "selection", title: "A again", url: "https://a.test/p" },
    { kind: "unavailable", title: "Gone", url: "https://gone.test/" },
  ];
  assert.deepEqual(referenceSources(resolved), [{ url: "https://a.test/p", title: "A 页面" }]);
  assert.deepEqual(referenceSources([]), []);
});
