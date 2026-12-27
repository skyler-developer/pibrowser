// The subset of the Agent Client Protocol this adapter speaks (agent-client-protocol 0.4.x, plus the
// newer session config options and `session/resume` that DeepSeek Harness already implements).
// Shapes follow the published schema; unknown fields and update kinds are tolerated, never rejected.
// Written from that published schema for interoperability only; no third-party code is copied here.

/** The protocol revision this client speaks; an agent that answers with another one is refused. */
export const ACP_PROTOCOL_VERSION = 1;

export interface AcpAuthMethod {
  id: string;
  name: string;
  description?: string | null;
}

export interface AcpAgentCapabilities {
  loadSession?: boolean;
  mcpCapabilities?: { http?: boolean; sse?: boolean };
  promptCapabilities?: { image?: boolean; audio?: boolean; embeddedContext?: boolean };
  /** Newer revisions split session lifecycle; an entry means the method exists. */
  sessionCapabilities?: { close?: unknown; list?: unknown; resume?: unknown };
}

export interface AcpInitializeResult {
  protocolVersion: number;
  agentInfo?: { name?: string; version?: string };
  agentCapabilities?: AcpAgentCapabilities;
  authMethods?: AcpAuthMethod[];
}

export interface AcpModelInfo {
  modelId: string;
  name: string;
  description?: string | null;
}

/** One selectable value of a config option; an option may group its values. */
export interface AcpConfigChoice {
  group?: string;
  name?: string;
  value?: string;
  description?: string | null;
  options?: AcpConfigChoice[];
}

/** A session setting the agent lets the client choose (model, reasoning effort, …). */
export interface AcpConfigOption {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  options?: AcpConfigChoice[];
}

export interface AcpSessionResult {
  sessionId?: string;
  models?: { currentModelId: string; availableModels: AcpModelInfo[] } | null;
  /** The agent's own permission modes; a read-only one is what chat mode needs to be provable. */
  modes?: { currentModeId: string; availableModes: { id: string; name?: string; description?: string | null }[] } | null;
  configOptions?: AcpConfigOption[];
}

export type AcpStopReason = "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled";

export interface AcpPermissionOption {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always" | string;
}
