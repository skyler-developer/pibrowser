// SettingsStore tests with a fake keychain: a strict read of the current settings.json shape,
// keys stored per provider, isolated, clearable and never in the clear, DeepSeek keeps its env
// fallback while other providers get none, and resolveAgentProvider yields the worker payload.
// A fresh store starts in local mode and a saved default mode is kept as saved. Run with: pnpm test

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";
import { test } from "node:test";

// settings.ts imports the shared history-column module extensionless (the app bundler resolves it);
// plain Node needs the hook to retry with a .ts suffix, so this import stays dynamic.
register("./ts-resolve.mjs", import.meta.url);
const { SettingsStore, loadDevEnv, resolveAgentProvider } = await import("../apps/desktop/src/main/settings.ts");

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
});

test("committing a model selection keeps the model memory within its input limit", () => {
  const { store, dir } = newStore();
  try {
    const modelByProvider = Object.fromEntries(Array.from({ length: 200 }, (_, index) => ["provider-" + index, "model"]));
    const saved = store.update(store.load(), { modelByProvider });
    assert.equal(Object.keys(saved.modelByProvider).length, 200);
    assert.equal(saved.modelByProvider.deepseek, saved.selectedModel.modelId);
    assert.doesNotThrow(() => store.update(store.load(), { modelByProvider: saved.modelByProvider }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
  // An install that chose chat on purpose stays in chat mode.
  write(dir, "settings.json", { defaultMode: "chat" });
  assert.equal(store.load().defaultMode, "chat");
  write(dir, "settings.json", { defaultMode: "local" });
  assert.equal(store.load().defaultMode, "local");
});

test("a file without a valid selectedModel falls back to the default selection", () => {
  const { store, dir } = newStore();
  write(dir, "settings.json", { selectedModel: { providerId: "", modelId: "deepseek-flash" }, blockedSites: ["x.com"] });
  const settings = store.load();
  assert.deepEqual(settings.selectedModel, { providerId: "deepseek", modelId: "deepseek-flash" });
  assert.deepEqual(settings.blockedSites, ["x.com"]);
});

test("only current settings fields load and reach the next save", () => {
  const { store, dir } = newStore();
  write(dir, "settings.json", {
    selectedModel: { providerId: "deepseek", modelId: "deepseek-chat", unknownField: true },
    provider: { id: "stale" },
    unknownField: true,
  });
  const settings = store.load();
  assert.deepEqual(settings.selectedModel, { providerId: "deepseek", modelId: "deepseek-chat" });
  assert.equal(Object.hasOwn(settings, "unknownField"), false);
  store.save(settings);
  const saved = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
  assert.equal(Object.hasOwn(saved, "unknownField"), false);
  assert.equal(Object.hasOwn(saved, "provider"), false);
});

test("a chosen deliverables directory stays as saved", async () => {
  const { store, dir } = newStore();
  const { DEFAULT_SETTINGS } = await import("../apps/desktop/src/main/settings.ts");
  assert.equal(DEFAULT_SETTINGS.workspaceDir, join(homedir(), "Downloads", "PI 浏览器"));
  write(dir, "settings.json", { workspaceDir: "/Users/me/Documents/deliverables" });
  assert.equal(store.load().workspaceDir, "/Users/me/Documents/deliverables");
});

test("a non-list customProviders value reads as an empty list", () => {
  const { store, dir } = newStore();
  write(dir, "settings.json", { customProviders: "nope" });
  assert.deepEqual(store.load().customProviders, []);
});

test("the current custom provider configuration is validated on disk and during updates", () => {
  const { store, dir } = newStore();
  const custom = { id: "custom-test", name: "Test", baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", models: [{ id: "a" }] };
  const selectedModel = { providerId: custom.id, modelId: "a" };
  for (const invalid of [null, { ...custom, models: [null] }]) {
    write(dir, "settings.json", { selectedModel, customProviders: [invalid], defaultMode: "chat" });
    const settings = store.load();
    assert.deepEqual(settings.customProviders, []);
    assert.equal(settings.defaultMode, "chat");
    assert.equal(resolveAgentProvider(settings).id, "deepseek");
    assert.throws(() => store.update(settings, { customProviders: [invalid] }), /格式无效/);
  }
  const updated = store.update(store.load(), { selectedModel, customProviders: [custom] });
  assert.deepEqual(store.load(), updated);
  assert.equal(resolveAgentProvider(updated).id, custom.id);
  assert.throws(() => store.update(updated, { customProviders: [] }), /不存在/);
});

test("a selection pointing to the retired bare custom provider uses the default", () => {
  const { store, dir } = newStore();
  const selectedModel = { providerId: "custom", modelId: "old" };
  write(dir, "settings.json", {
    selectedModel,
    customProviders: [{ id: "custom", name: "Old endpoint", baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", models: [{ id: "old" }] }],
  });
  const settings = store.load();
  assert.deepEqual(settings.customProviders, []);
  assert.deepEqual(settings.selectedModel, { providerId: "deepseek", modelId: "deepseek-flash" });
  assert.throws(() => store.update(settings, { selectedModel }), /不存在/);
});

test("a new deliverables directory needs an existing folder or the window's picker", () => {
  const { store, dir } = newStore();
  mkdirSync(join(dir, "original"));
  const before = store.update(store.load(), { workspaceDir: join(dir, "original") });
  const settingsFile = join(dir, "settings.json");
  const saved = readFileSync(settingsFile, "utf8");
  assert.throws(() => store.update(before, { workspaceDir: settingsFile, defaultMode: "chat" }));
  assert.equal(readFileSync(settingsFile, "utf8"), saved);
  assert.deepEqual(store.load(), before);

  // A path the renderer merely names is refused: only an existing folder or the one the native
  // picker returned may become the deliverables directory, so a settings message cannot create
  // arbitrary directories.
  const named = join(dir, "new", "deliverables");
  assert.throws(() => store.update(before, { workspaceDir: named, defaultMode: "chat" }));
  assert.equal(existsSync(named), false);
  assert.equal(readFileSync(settingsFile, "utf8"), saved);
  assert.deepEqual(store.load(), before);

  const after = store.update(before, { workspaceDir: named, defaultMode: "chat" }, undefined, { pickedWorkspaceDir: named });
  assert.equal(statSync(named).isDirectory(), true);
  assert.equal(after.workspaceDir, named);
  assert.equal(after.defaultMode, "chat");
  assert.deepEqual(store.load(), after);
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

test("resolveAgentProvider yields the worker payload for a custom provider and for a built-in", () => {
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

  const builtin = resolveAgentProvider({ selectedModel: { providerId: "deepseek", modelId: "deepseek-chat" }, customProviders: [] });
  assert.deepEqual(builtin, { id: "deepseek", name: "deepseek", model: "deepseek-chat" });
});

test("modelByProvider merges on load and the default selection is recorded", async () => {
  const { store, dir } = newStore();
  write(dir, "settings.json", {
    selectedModel: { providerId: "deepseek", modelId: "deepseek-chat" },
    modelByProvider: { openai: "gpt-x", deepseek: "deepseek-chat" },
  });
  const settings = store.load();
  assert.deepEqual(settings.modelByProvider, { openai: "gpt-x", deepseek: "deepseek-chat" });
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

test("hand-edited settings outside their allowed values fall back to defaults", async () => {
  const { store, dir } = newStore();
  const { DEFAULT_SETTINGS } = await import("../apps/desktop/src/main/settings.ts");
  write(dir, "settings.json", {
    defaultMode: "chat-local",
    tabLayout: "sideways",
    workspaceDir: 42,
    showBookmarksBar: "yes",
    warnBeforeQuit: 1,
    alwaysShowFullUrls: null,
  });
  const loaded = store.load();
  assert.equal(loaded.defaultMode, DEFAULT_SETTINGS.defaultMode);
  assert.equal(loaded.tabLayout, DEFAULT_SETTINGS.tabLayout);
  assert.equal(loaded.workspaceDir, DEFAULT_SETTINGS.workspaceDir);
  assert.equal(loaded.showBookmarksBar, DEFAULT_SETTINGS.showBookmarksBar);
  assert.equal(loaded.warnBeforeQuit, DEFAULT_SETTINGS.warnBeforeQuit);
  assert.equal(loaded.alwaysShowFullUrls, DEFAULT_SETTINGS.alwaysShowFullUrls);
  // Valid saved values still win over the defaults.
  write(dir, "settings.json", { defaultMode: "chat", tabLayout: "vertical", workspaceDir: "/tmp/work", showBookmarksBar: false, warnBeforeQuit: true });
  const saved = store.load();
  assert.equal(saved.defaultMode, "chat");
  assert.equal(saved.tabLayout, "vertical");
  assert.equal(saved.workspaceDir, "/tmp/work");
  assert.equal(saved.showBookmarksBar, false);
  assert.equal(saved.warnBeforeQuit, true);
});

test("the external Agent CLI switch defaults on, keeps a saved value and follows the store's default", () => {
  const { store, dir } = newStore();
  assert.equal(store.load().externalAgentCli, true);
  write(dir, "settings.json", { externalAgentCli: false });
  assert.equal(store.load().externalAgentCli, false);
  write(dir, "settings.json", { externalAgentCli: true });
  assert.equal(store.load().externalAgentCli, true);
  write(dir, "settings.json", { externalAgentCli: "yes" });
  assert.equal(store.load().externalAgentCli, true);
  const unpackaged = new SettingsStore(dir, fakeEncryption, undefined, false);
  assert.equal(unpackaged.load().externalAgentCli, false);
});

test("the Agent backend choice round-trips, is narrowed at the disk boundary and drops a stale model", () => {
  const { store, dir } = newStore();
  const fresh = store.load();
  assert.equal(fresh.agentBackend, "");
  assert.equal(fresh.agentBackendModel, "");
  // A saved backend and the model it runs come back as saved.
  const chosen = store.update(fresh, { agentBackend: "codex", agentBackendModel: "gpt-5.1-codex-max" });
  assert.equal(chosen.agentBackend, "codex");
  assert.equal(chosen.agentBackendModel, "gpt-5.1-codex-max");
  const reloaded = store.load();
  assert.equal(reloaded.agentBackend, "codex");
  assert.equal(reloaded.agentBackendModel, "gpt-5.1-codex-max");
  // A save that switches the backend without naming a model leaves the choice to the new backend.
  const switched = store.update(reloaded, { agentBackend: "dsh" });
  assert.equal(switched.agentBackend, "dsh");
  assert.equal(switched.agentBackendModel, "");
  // The built-in agent is the empty id, and a model named for it in the same save is kept.
  const builtIn = store.update(switched, { agentBackend: "", agentBackendModel: "" });
  assert.equal(builtIn.agentBackend, "");
  assert.equal(builtIn.agentBackendModel, "");
  // Values outside the allowed shape are refused before anything is written.
  assert.throws(() => store.update(builtIn, { agentBackend: "codex --yolo" }), /无效的 Agent 后端/u);
  assert.throws(() => store.update(builtIn, { agentBackend: "x".repeat(65) }), /无效的 Agent 后端/u);
  assert.throws(() => store.update(builtIn, { agentBackendModel: 42 }), /无效的 Agent 后端模型/u);
  // A hand-edited file falls back to the built-in agent instead of putting it past the boundary.
  write(dir, "settings.json", { agentBackend: "codex --yolo", agentBackendModel: 7 });
  const hand = store.load();
  assert.equal(hand.agentBackend, "");
  assert.equal(hand.agentBackendModel, "");
});

test("a save that expects a different stored Agent backend is refused instead of overwriting it", () => {
  const { store } = newStore();
  const chosen = store.update(store.load(), { agentBackend: "codex", agentBackendModel: "m1" });
  // The expectation matches what is stored: the save goes through.
  const kept = store.update(chosen, { agentBackendModel: "m2" }, { agentBackend: "codex" });
  assert.equal(kept.agentBackendModel, "m2");
  // Another writer changed the backend first: a save that still expects the old one is refused, and
  // nothing of it reaches the disk.
  const other = store.update(kept, { agentBackend: "dsh", agentBackendModel: "" });
  assert.throws(() => store.update(other, { agentBackend: "", agentBackendModel: "" }, { agentBackend: "codex" }), /已被其他窗口更新/u);
  assert.equal(store.load().agentBackend, "dsh");
  // The model is compared as well when the expectation names it.
  assert.throws(() => store.update(other, { agentBackend: "" }, { agentBackendModel: "m2" }), /已被其他窗口更新/u);
  assert.equal(store.load().agentBackend, "dsh");
  // A malformed expectation is refused before anything is written.
  assert.throws(() => store.update(other, { agentBackend: "" }, { agentBackend: "codex --yolo" }), /无效的 Agent 后端/u);
  assert.equal(store.load().agentBackend, "dsh");
});

test("the repo .env is read by a development run only, never by a packaged build", () => {
  const dir = mkdtempSync(join(tmpdir(), "pibrowser-dev-env-"));
  writeFileSync(join(dir, ".env"), "PIBROWSER_DEV_ENV_PROBE=from-file\n");
  try {
    loadDevEnv({ getAppPath: () => dir, isPackaged: true });
    assert.equal(process.env.PIBROWSER_DEV_ENV_PROBE, undefined, "a packaged build ignores a .env beside its resources");
    loadDevEnv({ getAppPath: () => dir, isPackaged: false });
    assert.equal(process.env.PIBROWSER_DEV_ENV_PROBE, "from-file", "a development run reads the repo .env");
  } finally {
    delete process.env.PIBROWSER_DEV_ENV_PROBE;
    rmSync(dir, { recursive: true, force: true });
  }
});
