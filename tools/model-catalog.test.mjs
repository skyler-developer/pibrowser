// Catalog tests for the offline pi model catalog (ExecPlan 2026-12-04 stage A): admissible providers
// all carry API-key auth and chat models, the exclusion list is explicit, the DTO is a field
// whitelist with no key/header/price/function, and the provider-id snapshot catches pi upgrades
// that add, remove or rename providers so the admission audit gets re-run. Run with: pnpm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { EXCLUDED_PROVIDERS, listModelCatalog } from "../packages/agent-core/src/model-catalog.ts";

// The provider id set of the locked pi 1.12.0 (admitted plus excluded). A pi upgrade that
// changes this set fails here on purpose: re-audit admission before shipping the new catalog.
const PI_PROVIDERS = [
  "amazon-bedrock", "ant-ling", "anthropic", "azure", "baseten", "cerebras", "cloudflare-ai-gateway",
  "cloudflare-workers-ai", "deepseek", "fireworks", "github-copilot", "google", "google-ai-ultra", "google-vertex",
  "groq", "huggingface", "kimi-coding", "meta", "minimax", "minimax-cn", "mistral", "moonshotai",
  "moonshotai-cn", "nvidia", "openai", "openai-codex", "opencode", "opencode-go", "openrouter",
  "qwen-token-plan", "qwen-token-plan-cn", "qwen-token-plan-individual", "qwen-token-plan-individual-cn",
  "radius", "together", "typesafe", "vercel-ai-gateway", "xai", "xiaomi", "xiaomi-token-plan-ams",
  "xiaomi-token-plan-cn", "xiaomi-token-plan-sgp", "zai", "zai-coding-cn",
];

test("the exclusion list covers exactly the providers the generic check would hold out", async () => {
  const catalog = await listModelCatalog();
  const ids = catalog.map((provider) => provider.id);
  const expected = PI_PROVIDERS.filter((id) => !(id in EXCLUDED_PROVIDERS));
  assert.deepEqual([...ids].sort(), [...expected].sort());
});

test("every exclusion entry names a provider that exists in pi's catalog", async () => {
  const catalog = await listModelCatalog();
  const ids = new Set(catalog.map((provider) => provider.id));
  for (const excluded of Object.keys(EXCLUDED_PROVIDERS)) {
    assert.ok(!ids.has(excluded), `${excluded} is excluded but passed the generic check`);
    assert.ok(PI_PROVIDERS.includes(excluded), `${excluded} is not a known pi provider`);
    assert.ok(EXCLUDED_PROVIDERS[excluded].length > 0, `${excluded} lacks an audited reason`);
  }
});

test("the exclusion list holds the known non-single-key providers", () => {
  for (const id of ["amazon-bedrock", "azure", "cloudflare-ai-gateway", "cloudflare-workers-ai", "google-ai-ultra", "google-vertex", "openai-codex", "radius", "typesafe"]) {
    assert.ok(id in EXCLUDED_PROVIDERS, `${id} should be explicitly excluded`);
  }
});

test("the catalog carries chat models and the default providers", async () => {
  const catalog = await listModelCatalog();
  assert.ok(catalog.length >= 30);
  for (const provider of catalog) {
    assert.ok(provider.models.length > 0, `${provider.id} has no chat models`);
    assert.ok(provider.id && provider.name);
  }
  const byId = new Map(catalog.map((provider) => [provider.id, provider]));
  assert.ok(byId.has("deepseek"));
  assert.ok(byId.has("anthropic"));
  assert.deepEqual(byId.get("deepseek").models.map((model) => model.id).sort(), ["deepseek-flash", "deepseek-v4-pro"]);
});

test("recent Pi models are available under API-key providers", async () => {
  const catalog = await listModelCatalog();
  const anthropic = catalog.find((provider) => provider.id === "anthropic");
  const google = catalog.find((provider) => provider.id === "google");
  const githubCopilot = catalog.find((provider) => provider.id === "github-copilot");
  const kimiCoding = catalog.find((provider) => provider.id === "kimi-coding");
  const openrouter = catalog.find((provider) => provider.id === "openrouter");
  assert.ok(anthropic?.models.some((model) => model.id === "claude-opus-5-6" && model.name === "Claude Opus 5.6"));
  assert.ok(anthropic?.models.some((model) => model.id === "claude-sonnet-5-6" && model.name === "Claude Sonnet 5.6"));
  assert.ok(google?.models.some((model) => model.id === "gemini-helium" && model.name === "Gemini Helium"));
  assert.ok(githubCopilot?.models.some((model) => model.id === "claude-opus-5.6"));
  assert.ok(githubCopilot?.models.some((model) => model.id === "claude-sonnet-5.6"));
  assert.ok(kimiCoding?.models.some((model) => model.id === "k3.2-flash"));
  assert.ok(openrouter?.models.some((model) => model.id === "moonshotai/kimi-k3.2-flash"));
  assert.ok(!openrouter?.models.some((model) => model.id === "thinkingmachines/inkling-small"));
});

test("the DTO is a bounded whitelist: no auth, headers, prices or functions", async () => {
  const catalog = await listModelCatalog();
  const providerFields = new Set(catalog.flatMap((provider) => Object.keys(provider)));
  assert.deepEqual([...providerFields].sort(), ["id", "models", "name"]);
  const modelFields = new Set(catalog.flatMap((provider) => provider.models.flatMap((model) => Object.keys(model))));
  assert.deepEqual([...modelFields].sort(), ["api", "contextWindow", "id", "input", "maxTokens", "name", "reasoning"]);
  for (const provider of catalog) {
    for (const model of provider.models) {
      assert.ok(model.contextWindow > 0);
      assert.ok(model.maxTokens > 0);
      for (const modality of model.input) assert.ok(modality === "text" || modality === "image");
    }
  }
  // Structured-cloneable, like the MessagePort payload it becomes.
  assert.deepEqual(structuredClone(catalog), catalog);
  assert.equal(JSON.parse(JSON.stringify(catalog)).length, catalog.length);
});
