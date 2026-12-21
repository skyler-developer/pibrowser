// App settings on disk. Everything except provider API keys lives in plain settings.json under
// userData; keys are encrypted with the OS keychain (via ./keychain.ts) and kept in a separate
// secrets.json, one slot per provider id. SettingsStore itself stays Electron-free so node:test
// can drive it with a fake keychain.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_AGENT_MODE, LAYOUT, type AgentMode, type CustomProviderConfig, type ModelProviderSettings, type SearchEngine, type TabLayout, type ThemePreference } from "../shared/ipc";
import { HISTORY_COLUMN_WIDTH, clampHistoryColumnWidth } from "../shared/history-column";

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
   * Off by default; the skill package installs separately via `pibrowser-cli skill install`. */
  externalAgentCli: boolean;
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
  externalAgentCli: false,
};

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

/** A parsed settings.json at the disk boundary: the current shape plus whatever unknown keys an
 * older or hand-edited file carries, stripped before the value becomes AppSettings. */
type ParsedSettings = Partial<AppSettings> & { provider?: unknown };

/** The last-import record of a parsed file, when it names a profile; anything else means "never imported". */
function lastChromeImport(value: unknown): AppSettings["lastChromeImport"] {
  if (!value || typeof value !== "object") return null;
  const record = value as { profileId?: unknown; profileName?: unknown; at?: unknown };
  if (typeof record.profileId !== "string" || typeof record.profileName !== "string" || typeof record.at !== "string") return null;
  return { profileId: record.profileId, profileName: record.profileName, at: record.at };
}

/** The selected model from a parsed file; an invalid or missing selection falls back to the default. */
function readSelectedModel(parsed: ParsedSettings): AppSettings["selectedModel"] {
  const selected = parsed.selectedModel;
  if (
    selected &&
    typeof selected.providerId === "string" && selected.providerId.length > 0 && selected.providerId.length <= 64 &&
    typeof selected.modelId === "string" && selected.modelId.length > 0 && selected.modelId.length <= 256
  ) {
    return { providerId: selected.providerId, modelId: selected.modelId };
  }
  return DEFAULT_SETTINGS.selectedModel;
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
  keys?: Record<string, string>;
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

/** A boolean preference read from disk; anything but a real boolean falls back to the default. */
function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** Where this build keeps settings; passed in so this module stays testable. */
export class SettingsStore {
  private readonly userData: string;
  private readonly encryption: KeyEncryption;

  constructor(userData: string, encryption: KeyEncryption) {
    this.userData = userData;
    this.encryption = encryption;
  }

  private get secretsFile(): string {
    return join(this.userData, "secrets.json");
  }

  load(): AppSettings {
    const file = join(this.userData, "settings.json");
    let parsed: ParsedSettings = {};
    if (existsSync(file)) {
      try {
        parsed = JSON.parse(readFileSync(file, "utf8")) as ParsedSettings;
        // `null` parses fine and would crash the model selection read below instead of the parser.
        if (parsed === null || typeof parsed !== "object") parsed = {};
      } catch {
        // A truncated or hand-corrupted settings.json must not keep the browser from launching:
        // move it aside and fall back to defaults; the next save writes a clean file. A failed move
        // (read-only or locked directory) must not itself surface as the startup crash.
        try { renameSync(file, `${file}.corrupt`); } catch { /* the unreadable file stays; it is skipped on the next launch too */ }
      }
    }
    // A file written before the provider field was removed may still carry it; drop it here so
    // saves stop writing it back.
    const fileFields: Partial<AppSettings> = { ...parsed };
    delete (fileFields as ParsedSettings).provider;
    const selectedModel = readSelectedModel(fileFields);
    const modelByProvider: Record<string, string> = {};
    if (parsed.modelByProvider && typeof parsed.modelByProvider === "object") {
      for (const [providerId, modelId] of Object.entries(parsed.modelByProvider as Record<string, unknown>)) {
        if (typeof providerId !== "string" || typeof modelId !== "string" || Object.keys(modelByProvider).length >= 200) continue;
        modelByProvider[providerId] = modelId;
      }
    }
    modelByProvider[selectedModel.providerId] = selectedModel.modelId;
    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      ...fileFields,
      selectedModel,
      modelByProvider,
      customProviders: Array.isArray(fileFields.customProviders) ? fileFields.customProviders : [],
      blockedSites: readBlockedSites(fileFields.blockedSites),
      defaultMode: isAgentMode(fileFields.defaultMode) ? fileFields.defaultMode : DEFAULT_SETTINGS.defaultMode,
      workspaceDir: typeof fileFields.workspaceDir === "string" && fileFields.workspaceDir.trim() && fileFields.workspaceDir.length <= 1024 ? fileFields.workspaceDir : DEFAULT_SETTINGS.workspaceDir,
      warnBeforeQuit: readBoolean(fileFields.warnBeforeQuit, DEFAULT_SETTINGS.warnBeforeQuit),
      alwaysShowFullUrls: readBoolean(fileFields.alwaysShowFullUrls, DEFAULT_SETTINGS.alwaysShowFullUrls),
      showBookmarksBar: readBoolean(fileFields.showBookmarksBar, DEFAULT_SETTINGS.showBookmarksBar),
      tabLayout: isTabLayout(fileFields.tabLayout) ? fileFields.tabLayout : DEFAULT_SETTINGS.tabLayout,
      searchEngine: fileFields.searchEngine === "duckduckgo" || fileFields.searchEngine === "bing" ? fileFields.searchEngine : DEFAULT_SETTINGS.searchEngine,
      panelWidth: typeof fileFields.panelWidth === "number" && Number.isFinite(fileFields.panelWidth) ? fileFields.panelWidth : DEFAULT_SETTINGS.panelWidth,
      theme: isThemePreference(fileFields.theme) ? fileFields.theme : DEFAULT_SETTINGS.theme,
      historyColumnWidth: clampHistoryColumnWidth(fileFields.historyColumnWidth),
      chromeImportPromptDismissed: fileFields.chromeImportPromptDismissed === true,
      lastChromeImport: lastChromeImport(fileFields.lastChromeImport),
      externalAgentCli: fileFields.externalAgentCli === true,
    };
    return settings;
  }

  save(settings: AppSettings): void {
    mkdirSync(this.userData, { recursive: true });
    writeJsonAtomic(join(this.userData, "settings.json"), settings, 2);
  }

  private readSecrets(): SecretsFile {
    const file = this.secretsFile;
    if (!existsSync(file)) return {};
    try {
      return JSON.parse(readFileSync(file, "utf8")) as SecretsFile;
    } catch {
      // Corrupt secrets: the stored keys are unreadable either way; treat the file as empty so
      // key reads and writes keep working instead of throwing on every loadApiKey.
      return {};
    }
  }

  private writeSecrets(secrets: SecretsFile): void {
    mkdirSync(this.userData, { recursive: true });
    writeJsonAtomic(this.secretsFile, secrets);
  }

  /** Provider ids with a stored key, without decrypting anything. */
  listStoredKeys(): string[] {
    return Object.keys(this.readSecrets().keys ?? {});
  }

  /** A provider's key: encrypted on disk when the OS keychain is available; DeepSeek falls back to
   * the development environment key so `pnpm dev` works before the settings page is visited. */
  async loadApiKey(providerId: string): Promise<string | null> {
    if (typeof providerId !== "string" || !providerId) return null;
    const stored = this.readSecrets().keys?.[providerId];
    if (stored && (await this.encryption.isAvailable())) {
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

/** Development convenience: the repo's .env, so `pnpm dev` works before the settings page is visited. */
export function loadDevEnv(app: { getAppPath(): string }): void {
  const candidates = [join(app.getAppPath(), ".env"), join(app.getAppPath(), "../../.env")];
  for (const file of candidates) {
    if (existsSync(file)) {
      process.loadEnvFile(file);
      break;
    }
  }
}
