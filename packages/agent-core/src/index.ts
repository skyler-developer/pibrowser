// Agent core on top of the pi SDK. Everything here is Electron-free and Playwright-free.
//
// The session factory bakes in the "switch off coding-agent defaults" list, verified against pi
// 1.10.0: in-memory settings, no prompt templates/themes/context files, host-owned credentials, and a
// system prompt that replaces pi's default coding persona. Extension/skill discovery and the tool
// allowlist are left to the caller: discoverExtensionsAndSkills turns on pi's user-scope locations
// plus the shared pi CLI agent dir, and extension-registered tools only take
// effect when `tools` is omitted. The worker enables both for local mode and neither for chat, so
// nothing outside the app can widen chat's read-only contract. Project-level `.pi/` discovery follows
// the same mode split: a selected local-mode project is trusted and its `.pi/` and `.agents/skills`
// directories load, while chat grants no project trust (ADR 0032, revised 2026-12-18). Conversations
// themselves are persisted when the caller passes a file-backed SessionManager.

import {
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSession,
  getAgentDir,
  type AgentSession,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { withPlatformGuidance, withRuntimeInfo } from "./prompt.js";
import type { CustomProviderRuntime, ModelProviderSettings } from "./protocol.js";
import { t, type UiLanguage } from "./ui-text.js";

export { createChatBrowserTool, CHAT_BROWSER_TOOL, COMPUTER_TOOL_NAMES, type BrowserToolsHost } from "./browser-tools.js";
export { createSiteBlocklist } from "./site-blocklist.js";
export { createChatReadGuard } from "./chat-read-guard.js";
export { createDeliverableTools, DELIVERABLE_TOOL_NAMES, resolveDeliverablePath } from "./deliverables.js";
export { installBundledSkills } from "./bundled-skills.js";
export { createGoalMode, goalPromptNote, GOAL_TOOL, type GoalEvent, type GoalOutcome, type GoalStatus } from "./goal.js";
export { salvageInterruptedReply } from "./interrupted-reply.js";
export { listModelCatalog, EXCLUDED_PROVIDERS } from "./model-catalog.js";
export { discoverModels, DISCOVER_TIMEOUT_MS } from "./model-discovery.js";
export { CHAT_PROMPT, LOCAL_PROMPT, networkLogSection, consoleLogSection, withLogSections, withAgentDir, withPlatformGuidance, withRuntimeInfo } from "./prompt.js";
export { loadProjectRuleFiles } from "./project-context.js";
export { isPathInside, normalizePathSegment } from "./path-utils.js";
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
export type { CliEndpoint, CliErrorName, CliFrame, CliTransport } from "./cli-protocol.js";
export type {
  AgentElementReference,
  AgentEvent,
  AgentFork,
  AgentImage,
  AgentMode,
  AgentBackendSelection,
  BackendInfo,
  BackendModel,
  AgentRelease,
  AgentSettings,
  AgentToHost,
  AgentTranslateBatch,
  AgentTranslateBatchResult,
  AgentTranslateCancel,
  BrowserInventoryResult,
  BrowserInventoryTab,
  BrowserTrace,
  ContextUsage,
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
  /** Names of the tools that stay active; everything else, including extension-registered tools, is
   * off. Omit to enable pi's built-ins plus every registered tool — local mode does this so tools from
   * discovered extensions work; chat keeps an explicit read-only allowlist. */
  tools?: string[];
  /** Discover pi extensions and skills into the session: pi's user-scope locations (the app agentDir
   * and the ~/.agents skills standard) plus the shared pi CLI agent dir (usually ~/.pi/agent). Local
   * mode turns this on so user extensions and skills work there; chat keeps it off so nothing outside
   * the app can widen the read-only contract. Extension-registered tools only take effect when `tools`
   * is omitted. Project-level `.pi/` loads only when `projectTrusted` is on. */
  discoverExtensionsAndSkills?: boolean;
  /** Treat the session's cwd as a trusted project, so pi loads its `.pi/{extensions,skills}` and
   * `.agents/skills` up to the git root (ADR 0032). Defaults to `discoverExtensionsAndSkills`; the
   * worker passes it only when a project is selected, because a project-less local conversation's
   * cwd is the shared deliverables directory. */
  projectTrusted?: boolean;
  /** Project rule files (AGENTS.md/CLAUDE.md chain) rendered as pi's <project_context> prompt
   * section. Omitted for conversations without a selected project and for chat mode; pi's own
   * context-file discovery stays off in every case (ADR 0031). */
  projectContextFiles?: Array<{ path: string; content: string }>;
  /** File-backed to persist the conversation, in-memory otherwise. */
  sessionManager?: SessionManager;
}

/** Windows uses pi's native PowerShell tool. Modifiers keep discovered extension tools active and
 * also remove bash from a restored local session's recorded loadout. */
export function platformToolModifiers(platform: NodeJS.Platform = process.platform): string[] | undefined {
  return platform === "win32" ? ["+powershell", "-bash"] : undefined;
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
      input: model.input ? [...model.input] : ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      reasoning: false,
      contextWindow: model.contextWindow ?? 600_000,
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
export async function resolveModelRuntime(provider: ModelProviderSettings, apiKey: string, uiLanguage: UiLanguage = "zh"): Promise<ResolvedModelRuntime> {
  const key = apiKey || (provider.custom ? KEYLESS_PLACEHOLDER : "");
  const modelRuntime = await ModelRuntime.create({
    credentials: memoryCredentials(provider.id, key),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  if (provider.custom) registerCustomProvider(modelRuntime, provider.id, provider.name, provider.custom, apiKey);
  const model = modelRuntime.getModel(provider.id, provider.model);
  if (!model) throw new Error(t(uiLanguage, `模型 ${provider.model} 不在提供商 ${provider.id} 的模型列表中`, `Model ${provider.model} is not in provider ${provider.id}'s model list`));
  return { modelRuntime, model };
}

/** The entry files of one extension root, the way pi's own discovery resolves it: a package.json with
 * `pi.extensions` lists them, else `index.ts` / `index.js`; null when the root has neither. */
function extensionEntries(root: string): string[] | null {
  const manifestPath = join(root, "package.json");
  if (existsSync(manifestPath)) {
    let listed: unknown;
    try {
      listed = (JSON.parse(readFileSync(manifestPath, "utf8")) as { pi?: { extensions?: unknown } }).pi?.extensions;
    } catch {
      listed = undefined; // a malformed manifest contributes nothing; index.* still counts
    }
    if (Array.isArray(listed)) {
      const files = listed.filter((path): path is string => typeof path === "string").map((path) => resolve(root, path)).filter((path) => existsSync(path));
      if (files.length > 0) return files;
    }
  }
  for (const name of ["index.ts", "index.js"]) {
    if (existsSync(join(root, name))) return [join(root, name)];
  }
  return null;
}

/** Entry files of the shared pi CLI extensions directory, enumerated the way pi's own discovery
 * does: the directory's own entries if it has any, else every non-hidden child that is not
 * node_modules — loose .ts/.js files and resolved subdirectory roots. Symlinks are followed. Only
 * entry files are passed, so a package's bundled prompts/themes/skills never ride along. */
function sharedExtensionRoots(agentDir: string): string[] {
  const dir = join(agentDir, "extensions");
  const own = extensionEntries(dir);
  if (own) return own;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return []; // a missing extensions directory simply contributes nothing
  }
  const roots: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    let isDirectory = entry.isDirectory();
    let isFile = entry.isFile();
    if (entry.isSymbolicLink()) {
      try {
        const stats = statSync(path);
        isDirectory = stats.isDirectory();
        isFile = stats.isFile();
      } catch {
        continue; // a dangling symlink contributes nothing
      }
    }
    if (isFile && (entry.name.endsWith(".ts") || entry.name.endsWith(".js"))) roots.push(path);
    else if (isDirectory) roots.push(...(extensionEntries(path) ?? []));
  }
  return roots;
}

/** Creates a pi agent session with every coding-agent default switched off. */
export async function createBrowserAgentSession(options: BrowserAgentSessionOptions): Promise<AgentSession> {
  const { modelRuntime, model } = await resolveModelRuntime(options.provider, options.apiKey);

  // A selected project is trusted in local mode (ADR 0032, revised 2026-12-18): its .pi/ extensions
  // and skills and its .agents/skills load like the user-level ones. Chat mode keeps trust off along
  // with discovery, so nothing from a project directory reaches a read-only conversation.
  const discover = options.discoverExtensionsAndSkills ?? false;
  const settingsManager = SettingsManager.inMemory(undefined, { projectTrusted: options.projectTrusted ?? discover });
  // Context files stay discovered-off; a project conversation supplies its rule files through the
  // override instead, so nothing outside the selected project's directory chain reaches the prompt.
  const projectContextFiles = options.projectContextFiles ?? [];
  const sharedAgentDir = getAgentDir();
  const sharedSkillsDir = join(sharedAgentDir, "skills");
  const resourceLoader = new DefaultResourceLoader({
    cwd: options.cwd,
    agentDir: options.agentDir,
    settingsManager,
    noSkills: !discover,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    noExtensions: !discover,
    // The system prompt is product-owned: a trusted project's .pi/APPEND_SYSTEM.md never appends to
    // it (project instructions reach the prompt through AGENTS.md, ADR 0031), and its .pi/SYSTEM.md is
    // ignored because the system prompt is given explicitly.
    appendSystemPrompt: [],
    ...(discover
      ? {
          additionalExtensionPaths: sharedExtensionRoots(sharedAgentDir),
          ...(existsSync(sharedSkillsDir) ? { additionalSkillPaths: [sharedSkillsDir] } : {}),
        }
      : {}),
    ...(projectContextFiles.length > 0
      ? { agentsFilesOverride: () => ({ agentsFiles: projectContextFiles }) }
      : {}),
    systemPrompt: withPlatformGuidance(withRuntimeInfo(options.systemPrompt, { provider: model.provider, modelId: model.id })),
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
    tools: options.tools ?? platformToolModifiers(),
  });
  return session;
}
