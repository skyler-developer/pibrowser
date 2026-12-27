// Public surface of the external Agent backends (ADR 0040).

export type {
  BackendEvent,
  BackendHost,
  BackendSession,
  PermissionOption,
  PermissionRequest,
  PromptInput,
  ProviderAdapter,
  ProviderCapabilities,
  ProviderModel,
  ProviderProbe,
  StartOptions,
  ToolCallRequest,
  ToolContent,
  ToolDeclaration,
  ToolInjection,
  ToolResult,
  TurnOutcome,
  PermissionPolicy,
} from "./contract.js";
export { BROWSER_TOOLS, browserToolDeclarations, isBrowserToolName, type BrowserToolMode, type BrowserToolName } from "./tools.js";
export { getProvider, listProviders, registerProvider, unregisterProvider } from "./registry.js";
export { createJsonRpcTransport, JsonRpcError, type JsonRpcTransport, type JsonRpcTransportOptions } from "./jsonl.js";
export { compareVersions, detachedSpawn, firstExecutable, isExecutableFile, killTrackedChildren, parseVersion, quoteForCmd, resolveAgentCommand, resolveOnPath, runCommand, spawnAgent, spawnFailure, terminateProcessTree, trackChild, versionAtLeast, type CommandResult, type RunOptions, type SpawnAgentOptions, type Version } from "./process.js";
export { combineSignals } from "./signals.js";
export { readJsonLines, type JsonLinesOptions, type JsonLinesReader } from "./lines.js";
export { MCP_PROTOCOL_VERSION, startMcpGateway, type McpGateway, type McpGatewayOptions } from "./mcp/gateway.js";
export { CLAUDE_MIN_VERSION, CLAUDE_PROVIDER_ID, claudePolicyArgs, createClaudeAdapter, type ClaudeAdapterOptions } from "./claude/adapter.js";
export type { ClaudeControlRequest, ClaudeControlResponse, ClaudeInitializeResult, ClaudeModel, ClaudeUserInput } from "./claude/protocol.js";
export { createAcpAdapter, type AcpAdapterOptions, type AcpProviderDescriptor } from "./acp/adapter.js";
export { ACP_PROTOCOL_VERSION, type AcpAgentCapabilities, type AcpConfigOption, type AcpInitializeResult, type AcpSessionResult, type AcpStopReason } from "./acp/protocol.js";
export { createDshAdapter, DSH_PROVIDER_ID } from "./acp/dsh.js";
export { CODEX_MIN_VERSION, CODEX_PROVIDER_ID, createCodexAdapter, type CodexAdapterOptions } from "./codex/adapter.js";
export type {
  CodexApprovalPolicy,
  CodexApprovalsReviewer,
  CodexDynamicToolSpec,
  CodexItem,
  CodexSandboxMode,
  CodexThreadStartParams,
  CodexTurn,
  CodexUserInput,
} from "./codex/protocol.js";

import { createCodexAdapter } from "./codex/adapter.js";
import { createClaudeAdapter } from "./claude/adapter.js";
import { createDshAdapter } from "./acp/dsh.js";
import { registerProvider } from "./registry.js";

/** Registers the adapters that ship with the app; a new provider adds one line here. */
export function registerDefaultProviders(): void {
  registerProvider(createCodexAdapter());
  registerProvider(createClaudeAdapter());
  registerProvider(createDshAdapter());
}
