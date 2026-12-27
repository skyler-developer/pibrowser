// The provider contract of the external Agent backends (ADR 0040). This package owns its own narrow
// vocabulary on purpose: agent-core maps it to the panel's AgentEvent in exactly one file, so a new
// provider never has to know pi, the shell or the panel's event shapes.

/** How a provider receives this host's tools: declared in its own protocol (Codex `dynamicTools`),
 * or through the loopback MCP gateway — directly for an MCP client such as the Claude Code CLI, and
 * through `session/new.mcpServers` for an ACP agent. */
export type ToolInjection = "dynamic-tools" | "mcp-http" | "acp-mcp-http";

/** What the host lets the external agent do outside the browser tools. */
export type PermissionPolicy = "read-only" | "workspace" | "full-access";

export interface ProviderModel {
  id: string;
  name?: string;
}

export interface ProviderCapabilities {
  /** Empty when the provider discovers its models only after a session starts. */
  models: ProviderModel[];
  defaultModel?: string;
  efforts?: string[];
  supportsResume: boolean;
  supportsSteer: boolean;
  supportsImages: boolean;
  toolInjection: ToolInjection;
}

export interface ProviderProbe {
  /** The executable was found and answered a version query. */
  available: boolean;
  path?: string;
  version?: string;
  /** Undefined when the provider cannot report it without starting a session. */
  authenticated?: boolean;
  /** False when the installed version is below the adapter's floor. */
  versionSupported?: boolean;
  /** Why an unusable backend is unusable; the UI turns it into its own language. */
  reason?: "missing" | "unreadable" | "too-old" | "signed-out";
  /** The version a too-old backend needs, for the message the UI builds. */
  requiredVersion?: string;
  /** A diagnostic detail for the settings page, never a sentence the UI renders as copy. */
  detail?: string;
}

export interface ToolDeclaration {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
}

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; data: string };

export interface ToolResult {
  content: ToolContent[];
  structured?: unknown;
  isError?: boolean;
}

export interface ToolCallRequest {
  callId: string;
  tool: string;
  arguments: unknown;
}

export interface PermissionOption {
  id: string;
  label: string;
  kind: "allow" | "allow-session" | "deny" | "cancel";
}

export interface PermissionRequest {
  id: string;
  kind: "command" | "file-change" | "permissions" | "user-input" | "other";
  title: string;
  detail?: string;
  options: PermissionOption[];
  /** The provider's own payload, kept for diagnostics and for adapters that need it back. */
  raw?: unknown;
}

export type BackendEvent =
  | { type: "session"; resumeCursor: string | null }
  | { type: "text-delta"; text: string }
  | { type: "text"; text: string }
  | { type: "thinking-delta"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool-start"; callId: string; tool: string; input?: string }
  | { type: "tool-end"; callId: string; tool: string; output?: string; isError?: boolean; durationMs?: number; exitCode?: number }
  | { type: "usage"; input: number; output: number; cacheRead?: number; cacheWrite?: number; contextWindow?: number }
  | { type: "turn-done"; text: string }
  | { type: "error"; message: string }
  | { type: "log"; message: string };

export interface TurnOutcome {
  status: "completed" | "interrupted" | "failed";
  text: string;
  error?: string;
}

export interface PromptInput {
  text: string;
  /** Local image paths; the host writes prompt images into the task directory first. */
  images?: { path: string; detail?: "auto" | "low" | "high" | "original" }[];
  /** Model for this turn; falls back to the one the session started with. */
  model?: string;
  /** Reasoning effort for this turn; falls back to the one the session started with. */
  effort?: string;
  /** Aborted when the host cancels this turn; tool calls made during it stop with it. */
  signal?: AbortSignal;
}

export interface StartOptions {
  cwd: string;
  policy: PermissionPolicy;
  model?: string;
  effort?: string;
  resumeCursor?: string | null;
  instructions?: { base?: string; developer?: string };
  /** Extra skill roots the provider may read; never written into the user's own directories. */
  skillRoots?: string[];
  /** Already filtered by the host for the session's mode. */
  tools: readonly ToolDeclaration[];
  env?: Record<string, string | undefined>;
  signal?: AbortSignal;
}

export interface BackendHost {
  onEvent(event: BackendEvent): void;
  callTool(request: ToolCallRequest, signal?: AbortSignal): Promise<ToolResult>;
  /** Resolves with the chosen option id, or null when the host cancels the request. */
  requestPermission(request: PermissionRequest): Promise<string | null>;
}

export interface BackendSession {
  readonly providerId: string;
  /** False once this session can no longer take a prompt: its process or transport is gone. A host
   * that keeps a session between turns must open a new one instead of reusing a dead session. */
  readonly alive: boolean;
  prompt(input: PromptInput): Promise<TurnOutcome>;
  steer(text: string): Promise<boolean>;
  interrupt(): Promise<void>;
  resumeCursor(): string | null;
  dispose(): Promise<void>;
}

export interface ProviderAdapter {
  id: string;
  displayName: string;
  probe(): Promise<ProviderProbe>;
  capabilities(): Promise<ProviderCapabilities>;
  start(options: StartOptions, host: BackendHost): Promise<BackendSession>;
}
