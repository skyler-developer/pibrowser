// SettingsStore tests with a fake keychain: old single-provider settings and secrets migrate to
// selectedModel/customProviders/per-provider key slots, keys stay isolated and never stored in the
// clear, DeepSeek keeps its env fallback while other providers get none, and the legacy provider
// view is derived, never authoritative. A fresh store starts in local mode and a saved default mode
// is kept as saved. Run with: pnpm test

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";
import { test } from "node:test";

// settings.ts imports the shared history-column module extensionless (the app bundler resolves it);
// plain Node needs the hook to retry with a .ts suffix, so this import stays dynamic.
register("./ts-resolve.mjs", import.meta.url);
const { SettingsStore, legacyProviderView, resolveAgentProvider } = await import("../apps/desktop/src/main/settings.ts");

/** Base64 stand-in for keychain encryption: reversible and enough to prove isolation. */
const fakeEncryption = {
  isAvailable: () => Promise.resolve(true),
  encrypt: (plain) => Promise.resolve(Buffer.from(`enc:${plain}`, "utf8")),
  decrypt: (encrypted) => Promise.resolve(encrypted.toString("utf8").replace(/^enc:/u, "")),
};

function newStore() {
  const dir = mkdtempSync(join(tmpdir(), "pibrowser-settings-"));
  return { store: new SettingsStore(dir, fakeEncryption), dir };
}

function write(dir, file, value) {
  writeFileSync(join(dir, file), JSON.stringify(value));
}

test("a fresh store yields the DeepSeek default with an empty custom list", async () => {
  const { store } = newStore();
  const settings = store.load();
  assert.deepEqual(settings.selectedModel, { providerId: "deepseek", modelId: "deepseek-flash" });
  assert.deepEqual(settings.customProviders, []);
  assert.deepEqual(settings.provider, { id: "deepseek", name: "DeepSeek", model: "deepseek-flash" });
});

test("a corrupt settings file that cannot be moved aside still loads defaults", () => {
  const { store, dir } = newStore();
  writeFileSync(join(dir, "settings.json"), "{ broken");
  mkdirSync(join(dir, "settings.json.corrupt"));
  const settings = store.load();
  assert.deepEqual(settings.selectedModel, { providerId: "deepseek", modelId: "deepseek-flash" });
});

test("a fresh store starts in local mode; a saved default mode is kept as saved", () => {
  const { store, dir } = newStore();
  assert.equal(store.load().defaultMode, "local");
  // An install that saved the earlier default, or chose chat on purpose, stays in chat mode.
  write(dir, "settings.json", { defaultMode: "chat" });
  assert.equal(store.load().defaultMode, "chat");
  write(dir, "settings.json", { defaultMode: "local" });
  assert.equal(store.load().defaultMode, "local");
});

test("old single-provider settings migrate: built-in selection keeps its model", async () => {
  const { store, dir } = newStore();
  write(dir, "settings.json", { provider: { id: "deepseek", name: "DeepSeek", model: "deepseek-chat" }, blockedSites: ["x.com"] });
  const settings = store.load();
  assert.deepEqual(settings.selectedModel, { providerId: "deepseek", modelId: "deepseek-chat" });
  assert.deepEqual(settings.provider, { id: "deepseek", name: "DeepSeek", model: "deepseek-chat" });
  assert.deepEqual(settings.blockedSites, ["x.com"]);
});

test("a deliverables directory left at the pre-rename default follows the renamed default; a chosen one stays", async () => {
  const { store, dir } = newStore();
  const { DEFAULT_SETTINGS } = await import("../apps/desktop/src/main/settings.ts");
  assert.equal(DEFAULT_SETTINGS.workspaceDir, join(homedir(), "Downloads", "PI 浏览器"));
  write(dir, "settings.json", { workspaceDir: join(homedir(), "Downloads", "OpenAgentBrowser") });
  assert.equal(store.load().workspaceDir, DEFAULT_SETTINGS.workspaceDir);
  write(dir, "settings.json", { workspaceDir: "/Users/me/Documents/deliverables" });
  assert.equal(store.load().workspaceDir, "/Users/me/Documents/deliverables");
});

test("the old custom endpoint becomes one custom provider with its model", async () => {
  const { store, dir } = newStore();
  write(dir, "settings.json", { provider: { id: "custom", name: "Custom (OpenAI compatible)", baseUrl: "https://api.example.com/v1", api: "openai-completions", model: "m1" } });
  const settings = store.load();
  assert.deepEqual(settings.selectedModel, { providerId: "custom", modelId: "m1" });
  assert.equal(settings.customProviders.length, 1);
  const provider = settings.customProviders[0];
  assert.equal(provider.id, "custom");
  assert.equal(provider.baseUrl, "https://api.example.com/v1");
  assert.equal(provider.api, "openai-completions");
  assert.deepEqual(provider.models, [{ id: "m1" }]);
  assert.deepEqual(settings.provider, { id: "custom", name: "Custom (OpenAI compatible)", baseUrl: "https://api.example.com/v1", api: "openai-completions", model: "m1" });
});

test("the old global key migrates into the old provider's slot and stays isolated", async () => {
  const { store, dir } = newStore();
  const encrypted = Buffer.from("enc:sk-old-key", "utf8").toString("base64");
  write(dir, "secrets.json", { apiKey: encrypted });
  write(dir, "settings.json", { provider: { id: "deepseek", name: "DeepSeek", model: "deepseek-flash" } });
  const settings = store.load();
  assert.deepEqual(settings.selectedModel, { providerId: "deepseek", modelId: "deepseek-flash" });
  assert.equal(await store.loadApiKey("deepseek"), "sk-old-key");
  // The legacy field is gone; the key lives under the provider's slot.
  const secrets = JSON.parse(readFileSync(join(dir, "secrets.json"), "utf8"));
  assert.equal(secrets.apiKey, undefined);
  assert.deepEqual(Object.keys(secrets), ["keys"]);
  assert.deepEqual(store.listStoredKeys(), ["deepseek"]);
});

test("keys are stored per provider, isolated, clearable, and never in the clear", async () => {
  const { store, dir } = newStore();
  assert.equal(await store.loadApiKey("openai"), null);
  assert.deepEqual(await store.saveApiKey("openai", "sk-openai"), { stored: true });
  assert.deepEqual(await store.saveApiKey("anthropic", "sk-ant"), { stored: true });
  assert.equal(await store.loadApiKey("openai"), "sk-openai");
  assert.equal(await store.loadApiKey("anthropic"), "sk-ant");
  assert.deepEqual(store.listStoredKeys().sort(), ["anthropic", "openai"]);
  const secrets = readFileSync(join(dir, "secrets.json"), "utf8");
  assert.ok(!secrets.includes("sk-openai"));
  assert.ok(!secrets.includes("sk-ant"));

  await store.clearApiKey("openai");
  assert.equal(await store.loadApiKey("openai"), null);
  assert.equal(await store.loadApiKey("anthropic"), "sk-ant");
  assert.deepEqual(store.listStoredKeys(), ["anthropic"]);

  await store.clearApiKey("anthropic");
  assert.equal(await store.loadApiKey("anthropic"), null);
  assert.equal(store.listStoredKeys().length, 0);
});

test("DeepSeek falls back to the dev env key; other providers never do", async () => {
  const { store } = newStore();
  process.env.DEEPSEEK_API_KEY = "env-fallback-key";
  try {
    assert.equal(await store.loadApiKey("deepseek"), "env-fallback-key");
    assert.equal(await store.loadApiKey("openai"), null);
    // A stored key wins over the env fallback.
    await store.saveApiKey("deepseek", "sk-stored");
    assert.equal(await store.loadApiKey("deepseek"), "sk-stored");
    await store.clearApiKey("deepseek");
    assert.equal(await store.loadApiKey("deepseek"), "env-fallback-key");
  } finally {
    delete process.env.DEEPSEEK_API_KEY;
  }
});

test("keys with spaces or non-ASCII characters are rejected before storage", async () => {
  const { store } = newStore();
  await assert.rejects(() => store.saveApiKey("openai", "sk with spaces"));
  await assert.rejects(() => store.saveApiKey("openai", "密码"));
  await assert.rejects(() => store.saveApiKey("", "sk-valid"));
  assert.equal(store.listStoredKeys().length, 0);
});

test("resolveAgentProvider yields the worker payload; the legacy view is derived from it", async () => {
  const { store } = newStore();
  const settings = store.load();
  settings.selectedModel = { providerId: "custom-openai", modelId: "my-model" };
  settings.customProviders = [{
    id: "custom-openai",
    name: "我的网关",
    baseUrl: "https://gw.example.com/v1",
    api: "openai-completions",
    models: [{ id: "my-model", name: "My Model", contextWindow: 100000, maxTokens: 8192, input: ["text", "image"] }],
  }];
  const agent = resolveAgentProvider(settings);
  assert.equal(agent.id, "custom-openai");
  assert.equal(agent.model, "my-model");
  assert.equal(agent.baseUrl, "https://gw.example.com/v1");
  assert.equal(agent.custom.models.length, 1);
  assert.equal(agent.custom.models[0].contextWindow, 100000);

  const view = legacyProviderView(settings);
  assert.deepEqual(view, { id: "custom-openai", name: "我的网关", baseUrl: "https://gw.example.com/v1", api: "openai-completions", model: "my-model" });
});

test("modelByProvider merges on load and the default selection is recorded", async () => {
  const { store, dir } = newStore();
  write(dir, "settings.json", {
    provider: { id: "deepseek", name: "DeepSeek", model: "deepseek-flash" },
    modelByProvider: { openai: "gpt-x", deepseek: "deepseek-chat" },
  });
  const settings = store.load();
  assert.deepEqual(settings.modelByProvider, { openai: "gpt-x", deepseek: "deepseek-flash" });
});

test("a corrupted settings.json falls back to defaults instead of failing the launch", async () => {
  const { store, dir } = newStore();
  writeFileSync(join(dir, "settings.json"), '{"selectedModel": {"providerId": "de');
  const settings = store.load();
  assert.deepEqual(settings.selectedModel, { providerId: "deepseek", modelId: "deepseek-flash" });
  // The corrupt file is kept aside for inspection and the next save writes a clean file.
  assert.equal(existsSync(join(dir, "settings.json.corrupt")), true);
  store.save(settings);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).selectedModel, settings.selectedModel);
});

test("a corrupted secrets.json reads as empty instead of throwing on every key access", async () => {
  const { store, dir } = newStore();
  writeFileSync(join(dir, "secrets.json"), "{not json");
  assert.deepEqual(store.listStoredKeys(), []);
  assert.equal(await store.loadApiKey("deepseek"), null);
  await store.saveApiKey("openai", "sk-after-corruption");
  assert.deepEqual(store.listStoredKeys(), ["openai"]);
});

test("hand-edited settings fields are narrowed at the disk boundary", async () => {
  const { store, dir } = newStore();
  write(dir, "settings.json", { blockedSites: "x.com", panelWidth: "wide", searchEngine: "baidu" });
  const settings = store.load();
  assert.deepEqual(settings.blockedSites, []);
  assert.equal(settings.panelWidth, 360);
  assert.equal(settings.searchEngine, "google");
});

// Cleanup helpers leave temp dirs behind; the OS reaps tmpdir, matching repo test conventions.
