// Shapes shared by the main process, the preload and the renderer (the shell's own IPC).
// Agent event shapes come from the agent package as types only.

import type { AgentMode, CustomProviderConfig, DiscoverModelsRequest, DiscoverModelsResult, ModelCatalogProvider } from "@pibrowser/agent-core";
import type { SearchEngine, TabLayout } from "./tabs";

export type ThemePreference = "system" | "light" | "dark";

/** Mode of a profile that never saved one: local (ADR 0034). A stored `defaultMode` is the user's and
 * is kept; main seeds each window's mode from it, and the panel shows it before the IPC round-trip
 * settles. */
export const DEFAULT_AGENT_MODE: AgentMode = "local";

/** Shell-side defaults for custom models, mirrored by agent-core registration. */
export const CUSTOM_MODEL_DEFAULTS = {
  contextWindow: 600_000,
  maxTokens: 16_384,
  input: ["text", "image"],
} as const;

/** Settings as the page sees them; keys are handled separately and never sent back in full. */
export interface AppSettingsView {
  /** Default model for new conversations: a built-in provider id or a custom provider id. */
  selectedModel: { providerId: string; modelId: string };
  /** Last model picked per provider, so switching back restores the previous choice. */
  modelByProvider: Record<string, string>;
  /** User-defined providers; the built-in catalog is never copied into settings. */
  customProviders: CustomProviderConfig[];
  defaultMode: AgentMode;
  workspaceDir: string;
  blockedSites: string[];
  /** Confirm before Cmd-Q quits (the app-menu checkbox). */
  warnBeforeQuit: boolean;
  /** External Agent CLI control plane (ADR 0028): token-gated socket for pibrowser-cli. */
  externalAgentCli: boolean;
  /** Which Agent answers the panel's next message (ADR 0040): empty is the built-in agent, any other
   * value is the id of a local Agent CLI. Chosen on the settings page only. */
  agentBackend: string;
  /** The model that CLI runs its next turn with; empty leaves the choice to the CLI itself. */
  agentBackendModel: string;
  /** Where the app-managed pibrowser-cli launcher lives and how to verify it. */
  externalAgentCliInstall: { path: string; installed: boolean; verifyCommand: string };
  /** Default search engine for omnibox searches and the new-tab page fallback. */
  searchEngine: SearchEngine;
  /** Always show `https://` in the address bar (View menu checkbox, matrix D8). */
  alwaysShowFullUrls: boolean;
  /** Tab strip placement: horizontal tabs above the omnibox (default) or a left vertical rail. */
  tabLayout: TabLayout;
  theme: ThemePreference;
  /** Which providers have a stored key (never the keys themselves). */
  hasApiKeys: Record<string, boolean>;
  /** Whether the OS keychain is available to store keys encrypted. */
  keyStorageAvailable: boolean;
  /** Chrome is installed and the first-launch offer to import from it has not been answered yet. */
  chromeImportPrompt: boolean;
  /** When the last Chrome import ran and from which profile; null before the first import. */
  lastChromeImport: { profileName: string; at: string } | null;
}

/** Settings the page may write back; key state is read-only. Absent model-selection and Agent-backend
 * fields keep the stored values: the settings page's own draft never carries the backend choice,
 * which the Agent-backend row owns and saves on its own. */
export type AppSettingsUpdate = Omit<AppSettingsView, "hasApiKeys" | "keyStorageAvailable" | "theme" | "selectedModel" | "modelByProvider" | "customProviders" | "agentBackend" | "agentBackendModel" | "chromeImportPrompt" | "lastChromeImport" | "externalAgentCliInstall">
  & Partial<Pick<AppSettingsView, "selectedModel" | "modelByProvider" | "customProviders" | "agentBackend" | "agentBackendModel">>;

/** A model-selection-only save: the Agent panel's quick switcher writes exactly these two fields. */
export type ModelSelectionUpdate = Pick<AppSettingsView, "selectedModel" | "modelByProvider">;

/** What a save expects to find on disk. A caller that decided from a snapshot it read (the Agent
 * backend row falls back only when the backend it saw is unusable) passes what it saw; a save that
 * finds something else is refused instead of overwriting the newer decision. */
export interface SettingsExpectation {
  agentBackend?: string;
  agentBackendModel?: string;
}

/** The message a refused save carries. The renderer matches on it to tell "another window saved
 * first" from a real failure; it is an error marker, not UI text. */
export const SETTINGS_CHANGED_ELSEWHERE = "设置已被其他窗口更新";

export interface SettingsApi {
  /** Opens a settings tab in this window, or switches to its existing settings tab. */
  open(): Promise<string>;
  get(): Promise<AppSettingsView>;
  onChanged(listener: () => void): () => void;
  onReload(listener: (tabId: string) => void): () => void;
  save(settings: Partial<AppSettingsUpdate>, expect?: SettingsExpectation): Promise<void>;
  setTheme(theme: ThemePreference): Promise<void>;
  onThemeChanged(listener: (theme: ThemePreference) => void): () => void;
  /** Stores one provider's API key. */
  setApiKey(providerId: string, key: string): Promise<{ stored: boolean }>;
  /** Removes one provider's stored key. */
  clearApiKey(providerId: string): Promise<void>;
  /** The offline built-in provider/model catalog; no keys, no prices. */
  modelCatalog(): Promise<{ providers: ModelCatalogProvider[] }>;
  /** Fetches a custom endpoint's model list; only issued by an explicit user action. */
  discoverModels(request: DiscoverModelsRequest): Promise<DiscoverModelsResult>;
  clearBrowsingData(): Promise<void>;
  pickDirectory(): Promise<string | null>;
}
