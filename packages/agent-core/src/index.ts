// Agent core on top of the pi SDK. Everything here is Electron-free and Playwright-free.
//
// The session factory bakes in the "switch off coding-agent defaults" list that was verified
// against pi 1.7.0: an explicit tool allowlist, in-memory settings, no discovered
// extensions/skills/prompt templates/context files, host-owned credentials, and a system prompt
// that replaces pi's default coding persona. Conversations themselves are persisted when the caller
// passes a file-backed SessionManager.

import {
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSession,
  type AgentSession,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import type { CustomProviderRuntime, ModelProviderSettings } from "./protocol.js";

export { createChatBrowserTool, CHAT_BROWSER_TOOL, COMPUTER_TOOL_NAMES, type BrowserToolsHost } from "./browser-tools.js";
export { createPermissionGate, type NavigationPolicy } from "./permission-gate.js";
export { createSiteBlocklist } from "./site-blocklist.js";
export { createDeliverableTools, DELIVERABLE_TOOL_NAMES, resolveDeliverablePath } from "./deliverables.js";
export { createGoalMode, goalPromptNote, GOAL_TOOL, type GoalEvent, type GoalOutcome, type GoalStatus } from "./goal.js";
export { salvageInterruptedReply } from "./interrupted-reply.js";
export { listModelCatalog, EXCLUDED_PROVIDERS } from "./model-catalog.js";
export { discoverModels, DISCOVER_TIMEOUT_MS } from "./model-discovery.js";
export { CHAT_PROMPT, LOCAL_PROMPT, networkLogSection, consoleLogSection, withLogSections } from "./prompt.js";
export { loadProjectRuleFiles } from "./project-context.js";
export type {
  BrowserCancellationSource,
  BrowserEvidence,
  BrowserIssue,
  BrowserIssueCode,
  BrowserOutcome,
  BrowserPageRole,
  BrowserPageRoleEntry,
  BrowserRecovery,
  BrowserSource,
  BrowserTargetSnapshot,
} from "./browser-evidence.js";
export type { BrowserQuery, BrowserRun, ReplReceipt, ReplResult } from "./browser-repl.js";
export {
  CLI_EXIT_BUSINESS,
  CLI_EXIT_OK,
  CLI_EXIT_TRANSPORT,
  ENDPOINT_DIR,
  ENDPOINT_FILE,
  ENDPOINT_VERSION,
  exitCodeForError,
  readEndpoint,
  validateClaims,
  validateTaskName,
} from "./cli-protocol.js";
export type { CliEndpoint, CliErrorName, CliFrame } from "./cli-protocol.js";
export type {
  AgentEvent,
  AgentFork,
  AgentImage,
  AgentMode,
  AgentRelease,
  AgentSettings,
  AgentToHost,
  AgentTranslateBatch,
  AgentTranslateBatchResult,
  AgentTranslateCancel,
  BrowserInventoryResult,
  BrowserInventoryTab,
  BrowserTrace,
  CustomApi,
  CustomAuthStyle,
  CustomModelConfig,
  CustomProviderConfig,
  CustomProviderRuntime,
  DiscoverModelsRequest,
  DiscoverModelsResult,
  HostToAgent,
  ModelCatalogModel,
  ModelCatalogProvider,
  ModelProviderSettings,
  TaskBrowserScope,
  TaskCompletion,
  TerminalCategory,
} from "./protocol.js";
export type { TabInfo } from "@pibrowser/browser-adapter";

export interface BrowserAgentSessionOptions {
  /** Working directory pi reports in its prompt. Point it at an app-owned directory, not a user one. */
  cwd: string;
  /** Directory pi would use for its own state. Keep it app-owned. */
  agentDir: string;
  /** Model provider and key, supplied by the host from its settings. */
  provider: ModelProviderSettings;
  apiKey: string;
  /** The product's own system prompt. pi's default coding prompt is never used. */
  systemPrompt: string;
  /** Inline extensions (tools, hooks, commands). Nothing is discovered from disk. */
  extensions: ExtensionFactory[];
  /** Names of the tools that stay active. Everything else, including pi's defaults, is off. */
  tools: string[];
  /** Project rule files (AGENTS.md/CLAUDE.md chain) rendered as pi's <project_context> prompt
   * section. Omitted for conversations without a selected project and for chat mode; pi's own
   * context-file discovery stays off in every case (ADR 0031). */
  projectContextFiles?: Array<{ path: string; content: string }>;
  /** File-backed to persist the conversation, in-memory otherwise. */
  sessionManager?: SessionManager;
}

/** Minimal in-memory credential store; the host owns credential storage, not pi. */
function memoryCredentials(provider: string, apiKey: string) {
  let entry: { type: "api_key"; key: string } | undefined = { type: "api_key", key: apiKey };
  return {
    async read(providerId: string) {
      return providerId === provider ? entry : undefined;
    },
    async list() {
      return entry ? [{ providerId: provider, type: entry.type }] : [];
    },
    async modify(providerId: string, update: (current: typeof entry) => Promise<typeof entry>) {
      if (providerId === provider) entry = await update(entry);
      return entry;
    },
    async delete(providerId: string) {
      if (providerId === provider) entry = undefined;
    },
  };
}

/** Registers a custom provider through pi's public `registerProvider` instead of writing a shared
 * models.json (parallel sessions used to overwrite each other's file). Costs are zero: the product
 * never shows custom-model pricing. `apiKey` is the provider's real key, possibly empty: authHeader
 * (Bearer) is only meaningful with one, and pi rejects authHeader without a resolvable key. */
function registerCustomProvider(modelRuntime: Awaited<ReturnType<typeof ModelRuntime.create>>, id: string, name: string, custom: CustomProviderRuntime, apiKey: string) {
  modelRuntime.registerProvider(id, {
    name,
    baseUrl: custom.baseUrl,
    api: custom.api,
    // pi maps authHeader to `Authorization: Bearer`; the anthropic default is x-api-key.
    authHeader: custom.api === "anthropic-messages" && custom.authStyle === "bearer" && apiKey ? true : undefined,
    models: custom.models.map((model) => ({
      id: model.id,
      name: model.name ?? model.id,
      api: custom.api,
      input: model.input ? [...model.input] : (["text"] as [("text" | "image")]),
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      reasoning: false,
      contextWindow: model.contextWindow ?? 128_000,
      maxTokens: model.maxTokens ?? 16_384,
    })),
  });
}

/** Placeholder credential for keyless custom endpoints. pi refuses to issue any request without
 * resolvable auth ("Provider is not configured"), even for a local endpoint that needs none; a
 * dummy key is pi's own documented pattern for such servers (its Ollama guidance uses one). Built-in
 * providers never get it: an unset key must stay a configuration error there. */
const KEYLESS_PLACEHOLDER = "unused";

/** A model runtime built from the host's provider settings, plus the resolved model to call. Shared by
 * the conversation session and the stateless completions (translation); the credential store is
 * in-memory and pi's own state on disk is never read. */
export interface ResolvedModelRuntime {
  modelRuntime: Awaited<ReturnType<typeof ModelRuntime.create>>;
  model: NonNullable<ReturnType<Awaited<ReturnType<typeof ModelRuntime.create>>["getModel"]>>;
}

/** Resolves provider settings and key into a callable model. Strict on the model id: pi otherwise
 * substitutes the provider's default model for an unknown id, and the user picked this one explicitly. */
export async function resolveModelRuntime(provider: ModelProviderSettings, apiKey: string): Promise<ResolvedModelRuntime> {
  const key = apiKey || (provider.custom ? KEYLESS_PLACEHOLDER : "");
  const modelRuntime = await ModelRuntime.create({
    credentials: memoryCredentials(provider.id, key),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  if (provider.custom) registerCustomProvider(modelRuntime, provider.id, provider.name, provider.custom, apiKey);
  const model = modelRuntime.getModel(provider.id, provider.model);
  if (!model) throw new Error(`模型 ${provider.model} 不在提供商 ${provider.id} 的模型列表中`);
  return { modelRuntime, model };
}

/** Creates a pi agent session with every coding-agent default switched off. */
export async function createBrowserAgentSession(options: BrowserAgentSessionOptions): Promise<AgentSession> {
  const { modelRuntime, model } = await resolveModelRuntime(options.provider, options.apiKey);

  const settingsManager = SettingsManager.inMemory();
  // Context files stay discovered-off; a project conversation supplies its rule files through the
  // override instead, so nothing outside the selected project's directory chain reaches the prompt.
  const projectContextFiles = options.projectContextFiles ?? [];
  const resourceLoader = new DefaultResourceLoader({
    cwd: options.cwd,
    agentDir: options.agentDir,
    settingsManager,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    ...(projectContextFiles.length > 0
      ? { agentsFilesOverride: () => ({ agentsFiles: projectContextFiles }) }
      : {}),
    systemPrompt: options.systemPrompt,
    extensionFactories: options.extensions,
  });
  await resourceLoader.reload();

  const { session } = await createAgentSession({
    cwd: options.cwd,
    agentDir: options.agentDir,
    modelRuntime,
    model,
    resourceLoader,
    settingsManager,
    sessionManager: options.sessionManager ?? SessionManager.inMemory(options.cwd),
    tools: options.tools,
  });
  return session;
}
