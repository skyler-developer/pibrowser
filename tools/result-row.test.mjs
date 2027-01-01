// Focused tests for the result row that closes a turn: three states only (完成, 已暂停生成, 失败), a
// turn that ended with warnings reads as 完成, a turn waiting for the user (hand-off, review) gets
// no row, and the line carries the wall-clock time alone in the <1s / 13s / 6m 05s forms.
// Run with: pnpm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";

// agent-core/desktop sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

globalThis.window = { piBrowserUiLanguage: "zh" };
const { entriesFor, formatElapsed, resultLabel, stepKind, taskResults, TOOL_LABEL } = await import("../apps/desktop/src/renderer/src/agent-entries.ts");

const resultText = (event, startedAt) => entriesFor(event, { current: 0 }, { startedAt })[0]?.text;

test("a turn that ended with warnings reads as 完成, like a clean turn", () => {
  assert.equal(resultLabel("done-warnings"), "完成");
  assert.equal(resultLabel("done"), "完成");
  assert.match(resultText({ kind: "done", id: 1, text: "", sessionFile: "", completion: "done-warnings" }, Date.now() - 13_400), /^完成 · 13s$/);
});

test("a turn that ended waiting for the user gets no result row", () => {
  assert.equal(resultLabel("needs-handoff"), null);
  assert.equal(resultLabel("needs-review"), null);
  assert.deepEqual(entriesFor({ kind: "done", id: 1, text: "", sessionFile: "", completion: "needs-handoff" }, { current: 0 }, { startedAt: Date.now() }), []);
  assert.deepEqual(entriesFor({ kind: "done", id: 1, text: "", sessionFile: "", completion: "needs-review" }, { current: 0 }, { startedAt: Date.now() }), []);
});

test("stopping and failing keep their own state words", () => {
  assert.match(resultText({ kind: "cancelled" }, Date.now() - 2_000), /^已暂停生成 · 2s$/);
  const error = entriesFor({ kind: "error", message: "模型请求失败" }, { current: 0 }, { startedAt: Date.now() - 2_000 });
  assert.deepEqual(error.map((entry) => [entry.kind, entry.error]), [["agent", true], ["result", true]]);
  assert.equal(error[1].text, "失败 · 2s");
});

test("a prompt without a wall clock shows the state word alone", () => {
  assert.equal(resultText({ kind: "cancelled" }, 0), "已暂停生成");
});

test("the turn's closing result row pairs with the prompt that started it", () => {
  const prompt = { key: 1, kind: "user", text: "问题", prompt: { mode: "chat", outcome: "done" } };
  const reply = { key: 2, kind: "agent", text: "回答", at: Date.now() };
  const [result] = entriesFor({ kind: "done", id: 1, text: "", sessionFile: "", completion: "done" }, { current: 2 }, { startedAt: Date.now() - 42_000 });
  assert.deepEqual(taskResults([prompt, reply, result]).get(prompt.key), result);
  // A turn that ended more than once (goal mode runs) closes on its last result row.
  const earlier = { key: 4, kind: "result", text: "完成 · 1s" };
  assert.equal(taskResults([prompt, earlier, result]).get(prompt.key), result);
  // Rows that belong to no prompt, and the next turn's rows, stay out of it.
  assert.equal(taskResults([result]).size, 0);
  const next = { key: 6, kind: "user", text: "再问", prompt: { mode: "chat" } };
  assert.equal(taskResults([prompt, result, next]).get(prompt.key), result);
  assert.equal(taskResults([prompt, result, next]).has(next.key), false);
});

test("elapsed time reads as <1s, whole seconds, then minutes and seconds", () => {
  assert.equal(formatElapsed(0), "<1s");
  assert.equal(formatElapsed(999), "<1s");
  assert.equal(formatElapsed(1_000), "1s");
  assert.equal(formatElapsed(59_600), "1m 00s");
  assert.equal(formatElapsed(60_000), "1m 00s");
  assert.equal(formatElapsed(383_700), "6m 24s");
});

test("deliverable cards keep the file name for POSIX and Windows paths", () => {
  for (const path of ["/tmp/work/report.docx", "C:\\Users\\me\\Downloads\\PI 浏览器\\report.docx"]) {
    const [entry] = entriesFor({ kind: "file", path }, { current: 0 }, { startedAt: 0 });
    assert.equal(entry.text, "report.docx");
    assert.equal(entry.path, path);
  }
});

test("PowerShell steps use the same command presentation as bash", () => {
  assert.equal(stepKind({ kind: "tool", tool: "powershell" }), "command");
  assert.equal(TOOL_LABEL.powershell, "运行 PowerShell 命令");
});
