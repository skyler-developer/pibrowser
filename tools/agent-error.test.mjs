// Focused tests for failed replies: the provider error text is reduced to the line Tabbit's error
// block shows (the server's own message, a status line, or a network hint), non-provider failures
// keep their wording, and each error row stays paired with the prompt it can resend.
// Run with: pnpm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";

register("./ts-resolve.mjs", import.meta.url);

// ui-text reads the language when its module loads; the panel's default locale here is Chinese.
globalThis.window = { piBrowserUiLanguage: "zh" };
const { agentErrorText, entriesFor, errorPrompts, replayEntries } = await import("../apps/desktop/src/renderer/src/agent-entries.ts");

test("provider HTTP errors show the server's message, like Tabbit's error block", () => {
  assert.equal(agentErrorText('500: {"message":"本地验证端点模拟服务端失败","type":"server_error","code":"fixture_500"}', true), "本地验证端点模拟服务端失败");
  assert.equal(agentErrorText('400: {"error":{"message":"Mock model rejected the request"}}', true), "Mock model rejected the request");
  assert.equal(agentErrorText('Azure OpenAI API error (429): {"error":{"message":"Rate limit reached"}}', true), "Rate limit reached");
  assert.equal(agentErrorText('500: {"error":"plain failure"}', true), "plain failure");
  // The Anthropic SDK prints the JSON body after a space; Google's prefixes a stream error.
  assert.equal(agentErrorText('400 {"type":"error","error":{"message":"max_tokens: Field required"}}', true), "max_tokens: Field required");
  assert.equal(agentErrorText('got status: 429. {"error":{"message":"Quota exceeded","code":429,"status":"RESOURCE_EXHAUSTED"}}', true), "Quota exceeded");
  // The Google SDK can also surface the JSON body alone.
  assert.equal(agentErrorText('{"error":{"message":"API key invalid","code":401}}', true), "API key invalid");
  // openai-responses appends a hint line; the body on the first line still carries the message.
  assert.equal(agentErrorText('OpenAI API error (429): {"error":{"message":"Rate limit reached"}}\nCheck your ChatGPT usage: https://example.test/usage', true), "Rate limit reached");
});

test("a provider failure without a message shows the status line", () => {
  assert.equal(agentErrorText('500: {"code":500}', true), "接口异常：500，请重试");
  assert.equal(agentErrorText("502: Bad Gateway", true), "接口异常：502，请重试");
  assert.equal(agentErrorText("403 status code (no body)", true), "接口异常：403，请重试");
});

test("connection and generic provider failures get their hints", () => {
  assert.equal(agentErrorText("Connection error.: fetch failed: connect ECONNREFUSED 127.0.0.1:9", true), "网络连接失败，请检查网络设置后重试");
  assert.equal(agentErrorText("fetch failed", true), "网络连接失败，请检查网络设置后重试");
  assert.equal(agentErrorText("model request failed", true), "发生错误，请重试");
  assert.equal(agentErrorText("Request was aborted", true), "发生错误，请重试");
  assert.equal(agentErrorText("An unknown error occurred", true), "发生错误，请重试");
  assert.equal(agentErrorText("", true), "发生错误，请重试");
});

test("non-provider failures keep their own text unless they carry a JSON error body", () => {
  assert.equal(agentErrorText("外部 Agent 未能完成这一轮。"), "外部 Agent 未能完成这一轮。");
  assert.equal(agentErrorText("500: backend crashed"), "500: backend crashed");
  assert.equal(agentErrorText("403 status code (no body)"), "403 status code (no body)");
  assert.equal(agentErrorText("500: backend crashed", true), "接口异常：500，请重试");
  // Older history rows predate the provider mark; their JSON envelope still formats.
  assert.equal(agentErrorText('400 {"error":{"message":"Mock model rejected the request"}}'), "Mock model rejected the request");
  assert.equal(agentErrorText('500: {"message":"旧会话错误"}'), "旧会话错误");
});

test("an error event records whether the built-in provider failed", () => {
  const [provider] = entriesFor({ kind: "error", id: 1, message: "500: {}", provider: true }, { current: 0 }, { startedAt: 0 });
  assert.equal(provider.providerError, true);
  const [external] = entriesFor({ kind: "error", id: 1, message: "500: backend crashed" }, { current: 0 }, { startedAt: 0 });
  assert.equal(external.providerError, undefined);
});

test("each error row keeps the prompt that failed, across later turns and history replay", () => {
  const first = { key: 1, kind: "user", text: "第一条", prompt: { taskId: "t1", mode: "chat" } };
  const error = { key: 2, kind: "agent", text: "500: {}", error: true };
  const result = { key: 3, kind: "result", text: "失败 · 1s", error: true };
  const second = { key: 4, kind: "user", text: "第二条", prompt: { taskId: "t2", mode: "chat" } };
  const reply = { key: 5, kind: "agent", text: "回答" };
  const secondError = { key: 6, kind: "agent", text: "错误", error: true };
  const prompts = errorPrompts([first, error, result, second, reply, secondError]);
  assert.equal(prompts.get(error.key), first);
  assert.equal(prompts.get(secondError.key), second);
  assert.equal(prompts.has(reply.key), false);
  assert.equal(errorPrompts([error]).size, 0, "an error without a prompt has no retry target");

  // A 立即追问 row mid-turn carries no prompt of its own: a failure of that turn retries the task's prompt.
  const steered = { key: 7, kind: "user", text: "立即追问" };
  const turnError = { key: 8, kind: "agent", text: "错误", error: true };
  const steeredPrompts = errorPrompts([first, steered, turnError]);
  assert.equal(steeredPrompts.get(turnError.key), first);
  // A queued follow-up that starts its own task owns its own retry target.
  const queued = { key: 9, kind: "user", text: "队列里的问题", prompt: { taskId: "t3", mode: "local" } };
  const queuedError = { key: 10, kind: "agent", text: "错误", error: true };
  assert.equal(errorPrompts([first, error, result, queued, queuedError]).get(queuedError.key), queued);

  const replayed = replayEntries({
    id: "failed-conversation",
    title: "失败的问题",
    mode: "chat",
    turns: [{ id: "t1", startedAt: "2026-12-30T00:00:00.000Z", text: "失败的问题", mode: "chat", outcome: "failed", events: [{ kind: "error", id: 1, message: "500: {}", provider: true }] }],
  });
  const [errorEntry] = replayed.entries.filter((entry) => entry.kind === "agent" && entry.error);
  const [promptEntry] = replayed.entries.filter((entry) => entry.prompt);
  assert.ok(errorEntry, "history replay keeps the error row");
  assert.equal(errorEntry.providerError, true, "history replay keeps the provider mark");
  assert.equal(errorPrompts(replayed.entries).get(errorEntry.key), promptEntry, "a replayed error row retries its own turn");
});
