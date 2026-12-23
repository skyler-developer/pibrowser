// Strict model-resolution tests for createBrowserAgentSession: builtin and custom provider lookups
// fail loudly on unknown model ids, custom providers register through pi's public registerProvider
// (openai-completions and anthropic-messages both), and no models.json is written anywhere (the
// shared-file write is gone). Session creation is offline; no prompt is run, so no provider is
// contacted. Run with: pnpm test

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";
import { test } from "node:test";

// agent-core's internal imports use .js specifiers (the tsc build maps them to .ts); plain Node
// needs this hook, so the import of the session factory stays dynamic.
register("./ts-resolve.mjs", import.meta.url);
const { createBrowserAgentSession } = await import("../packages/agent-core/src/index.ts");

function openaiCustom(id) {
  return {
    id,
    name: "网关",
    model: "my-model",
    custom: {
      baseUrl: "http://127.0.0.1:9/v1",
      api: "openai-completions",
      models: [{ id: "my-model", name: "My Model", contextWindow: 60000, maxTokens: 4096, input: ["text"] }],
    },
  };
}

async function newSessionDir() {
  const agentDir = mkdtempSync(join(tmpdir(), "pibrowser-agent-dir-"));
  const cwd = mkdtempSync(join(tmpdir(), "pibrowser-agent-cwd-"));
  return { agentDir, cwd };
}

const BASE = {
  apiKey: "sk-not-used-offline",
  systemPrompt: "You are a web browser agent.",
  extensions: [],
  tools: [],
};

test("an unknown builtin model is rejected instead of silently defaulted", async () => {
  const { agentDir, cwd } = await newSessionDir();
  await assert.rejects(
    () => createBrowserAgentSession({
      ...BASE,
      cwd,
      agentDir,
      provider: { id: "deepseek", name: "DeepSeek", model: "no-such-model" },
    }),
    /不在提供商 deepseek 的模型列表中/u,
  );
});

test("a valid builtin model resolves offline and writes nothing to agentDir", async () => {
  const { agentDir, cwd } = await newSessionDir();
  const session = await createBrowserAgentSession({
    ...BASE,
    cwd,
    agentDir,
    provider: { id: "deepseek", name: "DeepSeek", model: "deepseek-flash" },
  });
  assert.ok(session);
  assert.deepEqual(readdirSync(agentDir), []);
});

test("a custom openai-completions provider registers and resolves its model", async () => {
  const { agentDir, cwd } = await newSessionDir();
  const session = await createBrowserAgentSession({
    ...BASE,
    cwd,
    agentDir,
    provider: openaiCustom("custom-openai"),
  });
  assert.deepEqual(session.model.input, ["text"]);
  assert.equal(session.model.contextWindow, 60_000);
  assert.equal(session.model.maxTokens, 4_096);
  // The models.json write is gone: registering through pi leaves no shared file behind.
  assert.equal(existsSync(join(agentDir, "models.json")), false);
  assert.deepEqual(readdirSync(agentDir), []);
});

test("a custom anthropic-messages provider registers and resolves its model", async () => {
  const { agentDir, cwd } = await newSessionDir();
  const session = await createBrowserAgentSession({
    ...BASE,
    cwd,
    agentDir,
    provider: {
      id: "custom-anthropic",
      name: "Claude 网关",
      model: "claude-custom",
      custom: {
        baseUrl: "http://127.0.0.1:9",
        api: "anthropic-messages",
        authStyle: "bearer",
        models: [{ id: "claude-custom" }],
      },
    },
  });
  assert.ok(session);
  assert.equal(existsSync(join(agentDir, "models.json")), false);
});

test("an unknown model of a custom provider is rejected", async () => {
  const { agentDir, cwd } = await newSessionDir();
  await assert.rejects(
    () => createBrowserAgentSession({
      ...BASE,
      cwd,
      agentDir,
      provider: { ...openaiCustom("custom-openai"), model: "not-registered" },
    }),
    /不在提供商 custom-openai 的模型列表中/u,
  );
});

test("a custom provider defaults its model metadata when unset", async () => {
  const { agentDir, cwd } = await newSessionDir();
  const session = await createBrowserAgentSession({
    ...BASE,
    cwd,
    agentDir,
    provider: {
      id: "custom-bare",
      name: "Bare",
      model: "bare-model",
      custom: { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", models: [{ id: "bare-model" }] },
    },
  });
  assert.deepEqual(session.model.input, ["text", "image"]);
  assert.equal(session.model.contextWindow, 600_000);
  assert.equal(session.model.maxTokens, 16_384);
});
