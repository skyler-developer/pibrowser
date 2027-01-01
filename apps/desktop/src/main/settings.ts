// App settings on disk. Everything except provider API keys lives in plain settings.json under
// userData; keys are encrypted with the OS keychain (via ./keychain.ts) and kept in a separate
// secrets.json, one slot per provider id. SettingsStore itself stays Electron-free so node:test
// can drive it with a fake keychain.

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_AGENT_MODE, LAYOUT, SETTINGS_CHANGED_ELSEWHERE, type AgentMode, type CustomModelConfig, type CustomProviderConfig, type ModelProviderSettings, type SearchEngine, type TabLayout, type ThemePreference } from "../shared/ipc";
import { HISTORY_COLUMN_WIDTH, clampHistoryColumnWidth } from "../shared/history-column";
import { CUSTOM_PROVIDER_ID } from "./discovery-request";
import { readTranslationPreferences, type TranslationPreferences } from "../shared/translation";

/** Encrypts/decrypts provider keys; the safeStorage-backed adapter lives in ./keychain.ts. */
export interface KeyEncryption {
  isAvailable(): Promise<boolean>;
  encrypt(plain: string): Promise<Buffer>;
  decrypt(encrypted: Buffer): Promise<string>;
}

export interface AppSettings {
  /** Default model for new conversations: a built-in provider id or a custom provider id. */
  selectedModel: { providerId: string; modelId: string };
  /** Last model picked per provider, so switching back restores the previous choice. */
  modelByProvider: Record<string, string>;
  /** User-defined providers; the built-in catalog is never copied into settings. */
  customProviders: CustomProviderConfig[];
  defaultMode: AgentMode;
  workspaceDir: string;
  /** Domains the agent may not touch; one per line in the settings page. */
  blockedSites: string[];
  /** Chrome's app-menu option: confirm before Cmd-Q quits while windows are open. */
  warnBeforeQuit: boolean;
  /** Default search engine (matrix decision: Google, switchable, no commercial tie). */
  searchEngine: SearchEngine;
  /** View menu's Always Show Full URLs (matrix D8). */
  alwaysShowFullUrls: boolean;
  /** Bookmarks bar visible under the top bar (matrix H5). */
  showBookmarksBar: boolean;
  /** Tab strip placement: horizontal (Chrome-like, default) or the left vertical rail. */
  tabLayout: TabLayout;
  theme: ThemePreference;
  /** Preferred sidebar width in CSS pixels; each window applies its own size limit. */
  panelWidth: number;
  /** New-tab history column width in CSS pixels; user-resizable by dragging its edge. */
  historyColumnWidth: number;
  /** The first-launch offer to import from Chrome was declined; importing also ends it. */
  chromeImportPromptDismissed: boolean;
  /** The Chrome profile imported last, for the settings page to show. */
  lastChromeImport: { profileId: string; profileName: string; at: string } | null;
  /** External Agent CLI control plane (ADR 0028): the token-gated socket serving pibrowser-cli.
   * On by default in a packaged build; the skill package installs separately via
   * `pibrowser-cli skill install`. */
  externalAgentCli: boolean;
  /** Which Agent answers the panel's next message (ADR 0040): empty is the built-in agent, any other
   * value is the id of a local Agent CLI. The settings page is the only place that picks it. */
  agentBackend: string;
  /** The model that CLI runs its next turn with; empty leaves the choice to the CLI itself. */
  agentBackendModel: string;
  translation: TranslationPreferences;
}

export const DEFAULT_SETTINGS: AppSettings = {
  selectedModel: { providerId: "deepseek", modelId: "deepseek-flash" },
  modelByProvider: {},
  customProviders: [],
  // A profile that never saved a mode starts in local mode (ADR 0034); a saved defaultMode is kept.
  defaultMode: DEFAULT_AGENT_MODE,
  workspaceDir: join(homedir(), "Downloads", "PI 浏览器"),
  blockedSites: [],
  warnBeforeQuit: false,
  searchEngine: "google",
  alwaysShowFullUrls: false,
  // Tabbit shows the bookmarks bar by default and the three-row header is the target UI shape.
  showBookmarksBar: true,
  tabLayout: "horizontal",
  theme: "system",
  panelWidth: LAYOUT.sidebarWidth,
  historyColumnWidth: HISTORY_COLUMN_WIDTH.default,
  chromeImportPromptDismissed: false,
  lastChromeImport: null,
  externalAgentCli: true,
  agentBackend: "",
  agentBackendModel: "",
  translation: readTranslationPreferences(null),
};

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The last-import record of a parsed file, when it names a profile; anything else means "never imported". */
function lastChromeImport(value: unknown): AppSettings["lastChromeImport"] {
  if (!isRecord(value)) return null;
  const { profileId, profileName, at } = value;
  if (typeof profileId !== "string" || typeof profileName !== "string" || typeof at !== "string") return null;
  return { profileId, profileName, at };
}

function parseSelectedModel(value: unknown): AppSettings["selectedModel"] {
  if (!isRecord(value)) throw new Error("无效的默认模型");
  const { providerId, modelId } = value;
  if (typeof providerId !== "string" || !providerId || providerId.length > 64 || typeof modelId !== "string" || !modelId || modelId.length > 256) {
    throw new Error("无效的默认模型");
  }
  return { providerId, modelId };
}

function isAvailableSelection(selection: AppSettings["selectedModel"], providers: CustomProviderConfig[]): boolean {
  if (!selection.providerId.startsWith("custom")) return true;
  const provider = providers.find((entry) => entry.id === selection.providerId);
  return provider?.models.some((model) => model.id === selection.modelId) ?? false;
}

function isWorkspaceDir(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 1024;
}

function isExistingDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** What the shell knows about a settings update that the store cannot: a new deliverables folder is
 * accepted when it already exists, or when it is the folder this window's native picker just
 * returned. Anything else would let a renderer message create arbitrary directories. */
export interface SettingsUpdateContext {
  pickedWorkspaceDir?: string;
}

/** The shape of an external Agent provider id, or empty for the built-in agent; a hand-edited file
 * must not put an arbitrary string past the disk boundary. Whether the id names a registered
 * provider is decided where the backend is used (the agent process) and by the settings row, which
 * probes and falls back to the built-in agent when the stored id cannot answer. */
function isAgentBackendId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && (value === "" || /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value));
}

/** A model id handed to that backend; empty leaves the choice to the backend itself. */
function isAgentBackendModel(value: unknown): value is string {
  return typeof value === "string" && value.length <= 256;
}

function readField<T>(value: unknown, parse: (input: unknown) => T, fallback: T): T {
  if (value === undefined) return fallback;
  try {
    return parse(value);
  } catch {
    return fallback;
  }
}

const MAX_MODEL_MEMORY = 200;

function parseModelMemory(value: unknown): AppSettings["modelByProvider"] {
  if (!isRecord(value)) throw new Error("无效的供应商模型记忆");
  const entries = Object.entries(value);
  if (entries.some(([providerId, modelId]) => !providerId || providerId.length > 64 || typeof modelId !== "string" || !modelId || modelId.length > 256)) {
    throw new Error("无效的供应商模型记忆");
  }
  return Object.fromEntries(entries) as AppSettings["modelByProvider"];
}

function rememberSelection(models: AppSettings["modelByProvider"], { providerId, modelId }: AppSettings["selectedModel"]): AppSettings["modelByProvider"] {
  const retained = Object.entries(models).filter(([id]) => id !== providerId).slice(1 - MAX_MODEL_MEMORY);
  return { ...Object.fromEntries(retained), [providerId]: modelId };
}

function parseCustomProviders(value: unknown): CustomProviderConfig[] {
  if (!Array.isArray(value) || value.length > 16) throw new Error("自定义供应商数量超出上限");
  const providers = value.map(parseCustomProvider);
  if (new Set(providers.map((provider) => provider.id)).size !== providers.length) throw new Error("存在重复的自定义供应商 ID");
  return providers;
}

function parseCustomProvider(value: unknown, index: number): CustomProviderConfig {
  const label = `自定义供应商 #${index + 1}`;
  if (!isRecord(value)) throw new Error(`${label} 格式无效`);
  const { id, name, baseUrl, api, authStyle } = value;
  if (typeof id !== "string" || !CUSTOM_PROVIDER_ID.test(id)) throw new Error(`${label} 的 ID 无效`);
  if (typeof name !== "string" || !name.trim() || name.length > 64) throw new Error(`${label} 的名称无效`);
  if (typeof baseUrl !== "string" || !baseUrl || baseUrl.length > 2000) throw new Error(`${label} 的 Base URL 无效`);
  const url = URL.parse(baseUrl);
  if (!url) throw new Error(`${label} 的 Base URL 不是合法地址，请检查拼写后重新填写`);
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
    throw new Error(`${label} 的 Base URL 必须是 http(s) 地址且不能包含用户名密码`);
  }
  if (api !== "anthropic-messages" && api !== "openai-completions") throw new Error(`${label} 的 API 格式无效`);
  if (authStyle !== undefined && authStyle !== "bearer" && authStyle !== "x-api-key") throw new Error(`${label} 的鉴权方式无效`);
  if (!Array.isArray(value.models) || value.models.length === 0 || value.models.length > 256) throw new Error(`${label} 的模型列表无效`);
  const models = value.models.map((model, modelIndex) => parseCustomModel(model, label, modelIndex));
  if (new Set(models.map((model) => model.id)).size !== models.length) throw new Error(`${label} 存在重复模型 ID`);
  return { id, name, baseUrl, api, ...(authStyle ? { authStyle } : {}), models };
}

function parseCustomModel(value: unknown, providerLabel: string, modelIndex: number): CustomModelConfig {
  const label = `${providerLabel} 的模型 #${modelIndex + 1}`;
  if (!isRecord(value)) throw new Error(`${label} 格式无效`);
  const { id, name, input } = value;
  if (typeof id !== "string" || !id || id.length > 256) throw new Error(`${label} 的 ID 无效`);
  const model: CustomModelConfig = { id };
  if (name !== undefined) {
    if (typeof name !== "string" || name.length > 64) throw new Error(`${label} 的名称无效`);
    if (name) model.name = name;
  }
  for (const key of ["contextWindow", "maxTokens"] as const) {
    const number = value[key];
    if (number === undefined) continue;
    if (typeof number !== "number" || !Number.isInteger(number) || number < 1 || number > 100_000_000) {
      throw new Error(`${label} 的模型参数必须是正整数`);
    }
    model[key] = number;
  }
  if (input !== undefined) {
    if (!Array.isArray(input) || input.length === 0 || input.some((modality) => modality !== "text" && modality !== "image")) {
      throw new Error(`${label} 的输入模态无效`);
    }
    model.input = input;
  }
  return model;
}

type SettingsUpdate = Partial<Pick<AppSettings, "defaultMode" | "workspaceDir" | "warnBeforeQuit" | "searchEngine" | "alwaysShowFullUrls" | "tabLayout" | "externalAgentCli" | "agentBackend" | "agentBackendModel" | "blockedSites" | "selectedModel" | "modelByProvider" | "customProviders">>;

/** The stored values a save expects; only the fields it names are compared. */
function parseSettingsExpectation(value: unknown): { agentBackend?: string; agentBackendModel?: string } {
  if (!isRecord(value)) throw new Error("无效的设置期望值");
  const expected: { agentBackend?: string; agentBackendModel?: string } = {};
  if (value.agentBackend !== undefined) {
    if (!isAgentBackendId(value.agentBackend)) throw new Error("无效的 Agent 后端");
    expected.agentBackend = value.agentBackend;
  }
  if (value.agentBackendModel !== undefined) {
    if (!isAgentBackendModel(value.agentBackendModel)) throw new Error("无效的 Agent 后端模型");
    expected.agentBackendModel = value.agentBackendModel;
  }
  return expected;
}

/** Decodes the fields the renderer is allowed to change; the rest are owned by the shell. */
function parseSettingsUpdate(value: unknown): SettingsUpdate {
  if (!isRecord(value)) throw new Error("无效的设置更新");
  const update: SettingsUpdate = {};
  if (value.defaultMode !== undefined) {
    if (!isAgentMode(value.defaultMode)) throw new Error("无效的默认模式");
    update.defaultMode = value.defaultMode;
  }
  if (value.workspaceDir !== undefined) {
    if (!isWorkspaceDir(value.workspaceDir)) throw new Error("无效的交付目录");
    update.workspaceDir = value.workspaceDir;
  }
  for (const key of ["warnBeforeQuit", "alwaysShowFullUrls", "externalAgentCli"] as const) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== "boolean") throw new Error("无效的开关设置");
    update[key] = value[key];
  }
  if (value.agentBackend !== undefined) {
    if (!isAgentBackendId(value.agentBackend)) throw new Error("无效的 Agent 后端");
    update.agentBackend = value.agentBackend;
  }
  if (value.agentBackendModel !== undefined) {
    if (!isAgentBackendModel(value.agentBackendModel)) throw new Error("无效的 Agent 后端模型");
    update.agentBackendModel = value.agentBackendModel;
  }
  if (value.searchEngine !== undefined) {
    if (!isSearchEngine(value.searchEngine)) throw new Error("无效的搜索引擎");
    update.searchEngine = value.searchEngine;
  }
  if (value.tabLayout !== undefined) {
    if (!isTabLayout(value.tabLayout)) throw new Error("无效的标签布局");
    update.tabLayout = value.tabLayout;
  }
  if (value.blockedSites !== undefined) {
    if (!Array.isArray(value.blockedSites) || value.blockedSites.length > 1000 || value.blockedSites.some((site) => typeof site !== "string" || site.length > 253)) {
      throw new Error("无效的站点屏蔽列表");
    }
    update.blockedSites = value.blockedSites;
  }
  if (value.selectedModel !== undefined) update.selectedModel = parseSelectedModel(value.selectedModel);
  if (value.modelByProvider !== undefined) {
    const memory = parseModelMemory(value.modelByProvider);
    if (Object.keys(memory).length > MAX_MODEL_MEMORY) throw new Error("无效的供应商模型记忆");
    update.modelByProvider = memory;
  }
  if (value.customProviders !== undefined) update.customProviders = parseCustomProviders(value.customProviders);
  return update;
}

/** The provider/model/key configuration the agent process needs: one provider, one model, no key map. */
export function resolveAgentProvider(settings: Pick<AppSettings, "selectedModel" | "customProviders">): ModelProviderSettings {
  const { providerId, modelId } = settings.selectedModel;
  const custom = settings.customProviders.find((provider) => provider.id === providerId);
  if (custom) {
    return {
      id: custom.id,
      name: custom.name,
      baseUrl: custom.baseUrl,
      api: custom.api,
      model: modelId,
      custom: { baseUrl: custom.baseUrl, api: custom.api, authStyle: custom.authStyle, models: custom.models },
    };
  }
  return { id: providerId, name: providerId, model: modelId };
}

interface SecretsFile {
  /** provider id -> base64-encrypted key. */
  keys: Record<string, string>;
}

/** Writes JSON through a temp file + rename, so a crash mid-write cannot leave a truncated file
 * that would keep the app from starting (settings.json is parsed unconditionally on launch). The
 * temp name carries the pid: two app windows may save concurrently and must not share one tmp. */
function writeJsonAtomic(file: string, value: unknown, indent?: 2): void {
  writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(value, null, indent));
  renameSync(`${file}.${process.pid}.tmp`, file);
}

/** blockedSites feeds a webRequest callback in the main process, where a hand-edited non-array
 * would crash the whole browser; narrow it at the disk boundary instead of trusting the file. */
function readBlockedSites(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((site): site is string => typeof site === "string") : [];
}

/** A hand-edited settings.json must not put a value outside the union past the disk boundary. */
function isAgentMode(value: unknown): value is AgentMode {
  return value === "chat" || value === "local";
}

function isTabLayout(value: unknown): value is TabLayout {
  return value === "horizontal" || value === "vertical";
}

function isSearchEngine(value: unknown): value is SearchEngine {
  return value === "google" || value === "duckduckgo" || value === "bing";
}

/** A boolean preference read from disk; anything but a real boolean falls back to the default. */
function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** Where this build keeps settings; passed in so this module stays testable. */
export class SettingsStore {
  private readonly userData: string;
  private readonly encryption: KeyEncryption;
  private readonly defaultWorkspaceDir: string;
  private readonly defaultExternalAgentCli: boolean;

  constructor(userData: string, encryption: KeyEncryption, defaultWorkspaceDir = DEFAULT_SETTINGS.workspaceDir, defaultExternalAgentCli = DEFAULT_SETTINGS.externalAgentCli) {
    this.userData = userData;
    this.encryption = encryption;
    this.defaultWorkspaceDir = defaultWorkspaceDir;
    this.defaultExternalAgentCli = defaultExternalAgentCli;
  }

  private get secretsFile(): string {
    return join(this.userData, "secrets.json");
  }

  private readSettingsFile(): Record<string, unknown> {
    const file = join(this.userData, "settings.json");
    let raw: string;
    try {
      raw = readFileSync(file, "utf8");
    } catch {
      return {};
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed)) return parsed;
    } catch {
      // An incomplete or invalid settings file should leave the browser able to start.
    }
    try { renameSync(file, `${file}.corrupt`); } catch { /* An invalid file that cannot be moved stays in place. */ }
    return {};
  }

  load(): AppSettings {
    const fileFields = this.readSettingsFile();
    const customProviders = readField(fileFields.customProviders, parseCustomProviders, []);
    const selection = readField(fileFields.selectedModel, parseSelectedModel, DEFAULT_SETTINGS.selectedModel);
    const selectedModel = isAvailableSelection(selection, customProviders) ? selection : DEFAULT_SETTINGS.selectedModel;
    return {
      selectedModel,
      modelByProvider: rememberSelection(readField(fileFields.modelByProvider, parseModelMemory, {}), selectedModel),
      customProviders,
      blockedSites: readBlockedSites(fileFields.blockedSites),
      defaultMode: isAgentMode(fileFields.defaultMode) ? fileFields.defaultMode : DEFAULT_SETTINGS.defaultMode,
      workspaceDir: isWorkspaceDir(fileFields.workspaceDir) ? fileFields.workspaceDir : this.defaultWorkspaceDir,
      warnBeforeQuit: readBoolean(fileFields.warnBeforeQuit, DEFAULT_SETTINGS.warnBeforeQuit),
      alwaysShowFullUrls: readBoolean(fileFields.alwaysShowFullUrls, DEFAULT_SETTINGS.alwaysShowFullUrls),
      showBookmarksBar: readBoolean(fileFields.showBookmarksBar, DEFAULT_SETTINGS.showBookmarksBar),
      tabLayout: isTabLayout(fileFields.tabLayout) ? fileFields.tabLayout : DEFAULT_SETTINGS.tabLayout,
      searchEngine: isSearchEngine(fileFields.searchEngine) ? fileFields.searchEngine : DEFAULT_SETTINGS.searchEngine,
      panelWidth: typeof fileFields.panelWidth === "number" && Number.isFinite(fileFields.panelWidth) ? fileFields.panelWidth : DEFAULT_SETTINGS.panelWidth,
      theme: isThemePreference(fileFields.theme) ? fileFields.theme : DEFAULT_SETTINGS.theme,
      historyColumnWidth: typeof fileFields.historyColumnWidth === "number" ? clampHistoryColumnWidth(fileFields.historyColumnWidth) : DEFAULT_SETTINGS.historyColumnWidth,
      chromeImportPromptDismissed: fileFields.chromeImportPromptDismissed === true,
      lastChromeImport: lastChromeImport(fileFields.lastChromeImport),
      externalAgentCli: readBoolean(fileFields.externalAgentCli, this.defaultExternalAgentCli),
      agentBackend: isAgentBackendId(fileFields.agentBackend) ? fileFields.agentBackend : DEFAULT_SETTINGS.agentBackend,
      agentBackendModel: isAgentBackendModel(fileFields.agentBackendModel) ? fileFields.agentBackendModel : DEFAULT_SETTINGS.agentBackendModel,
      translation: readTranslationPreferences(fileFields.translation),
    };
  }

  /** Prepares a supplied deliverables directory before publishing the new settings to disk or the shell. */
  update(current: AppSettings, value: unknown, expect?: unknown, context: SettingsUpdateContext = {}): AppSettings {
    // Saves run one at a time, so this check and the write below are one step: a caller that
    // decided from a snapshot it read cannot overwrite a decision another window made since.
    if (expect !== undefined) {
      const expected = parseSettingsExpectation(expect);
      if ((expected.agentBackend !== undefined && expected.agentBackend !== current.agentBackend)
        || (expected.agentBackendModel !== undefined && expected.agentBackendModel !== current.agentBackendModel)) {
        throw new Error(SETTINGS_CHANGED_ELSEWHERE);
      }
    }
    const update = parseSettingsUpdate(value);
    const next = { ...current, ...update };
    if (!isAvailableSelection(next.selectedModel, next.customProviders)) throw new Error("所选的自定义供应商或模型不存在");
    if (update.selectedModel || update.modelByProvider) {
      next.modelByProvider = rememberSelection({ ...current.modelByProvider, ...update.modelByProvider }, next.selectedModel);
    }
    // A model belongs to the backend it was picked for: a save that switches the Agent backend
    // without naming a model leaves the choice to the new backend instead of carrying the old id.
    if (update.agentBackend !== undefined && update.agentBackend !== current.agentBackend && update.agentBackendModel === undefined) {
      next.agentBackendModel = DEFAULT_SETTINGS.agentBackendModel;
    }
    if (update.workspaceDir !== undefined) {
      if (update.workspaceDir !== current.workspaceDir && update.workspaceDir !== context.pickedWorkspaceDir && !isExistingDirectory(update.workspaceDir)) {
        throw new Error("交付目录须为已存在的文件夹，或通过「选择目录…」新建。");
      }
      mkdirSync(update.workspaceDir, { recursive: true });
    }
    this.save(next);
    return next;
  }

  save(settings: AppSettings): void {
    mkdirSync(this.userData, { recursive: true });
    writeJsonAtomic(join(this.userData, "settings.json"), settings, 2);
  }

  private readSecrets(): SecretsFile {
    const file = this.secretsFile;
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (!isRecord(parsed) || !isRecord(parsed.keys)) return { keys: {} };
      return { keys: Object.fromEntries(Object.entries(parsed.keys).filter((entry): entry is [string, string] => typeof entry[1] === "string")) };
    } catch {
      // Missing or corrupt secrets do not prevent saving new keys.
      return { keys: {} };
    }
  }

  private writeSecrets(secrets: SecretsFile): void {
    mkdirSync(this.userData, { recursive: true });
    writeJsonAtomic(this.secretsFile, secrets);
  }

  /** Provider ids with a stored key, without decrypting anything. */
  listStoredKeys(): string[] {
    return Object.keys(this.readSecrets().keys);
  }

  /** A provider's key: encrypted on disk when the OS keychain is available; DeepSeek falls back to
   * the development environment key so `pnpm dev` works before the settings page is visited. */
  async loadApiKey(providerId: string): Promise<string | null> {
    if (typeof providerId !== "string" || !providerId) return null;
    const stored = this.readSecrets().keys[providerId];
    if (typeof stored === "string" && stored && (await this.encryption.isAvailable())) {
      const decrypted = await this.encryption.decrypt(Buffer.from(stored, "base64"));
      return decrypted || null;
    }
    if (providerId === "deepseek") return process.env.DEEPSEEK_API_KEY ?? null;
    return null;
  }

  async saveApiKey(providerId: string, key: string): Promise<{ stored: boolean }> {
    // HTTP headers must be Latin-1; a key with spaces or non-ASCII characters (a pasted comment
    // line, quotes) can never work, so refuse it instead of storing a secret that fails on first use.
    if (!/^[\x21-\x7e]+$/.test(key)) throw new Error("API Key 含有空格或非 ASCII 字符");
    if (typeof providerId !== "string" || !providerId || providerId.length > 64) throw new Error("无效的供应商 ID");
    if (!(await this.encryption.isAvailable())) return { stored: false };
    const encrypted: Buffer = await this.encryption.encrypt(key);
    const secrets = this.readSecrets();
    this.writeSecrets({ keys: { ...secrets.keys, [providerId]: encrypted.toString("base64") } });
    return { stored: true };
  }

  async clearApiKey(providerId: string): Promise<void> {
    if (typeof providerId !== "string" || !providerId) return;
    const secrets = this.readSecrets();
    const keys = { ...secrets.keys };
    delete keys[providerId];
    this.writeSecrets({ keys });
  }
}

/** Development convenience: the repo's .env, so `pnpm dev` works before the settings page is visited.
 * A packaged build skips it: there the app path sits inside the bundle, where a `.env` beside the
 * resources would let any local file inject environment such as API keys into the main process. */
export function loadDevEnv(app: { getAppPath(): string; isPackaged: boolean }): void {
  if (app.isPackaged) return;
  const candidates = [join(app.getAppPath(), ".env"), join(app.getAppPath(), "../../.env")];
  for (const file of candidates) {
    if (existsSync(file)) {
      process.loadEnvFile(file);
      break;
    }
  }
}
