// The subset of the Codex app-server protocol (v2) this adapter speaks. Shapes follow the schema
// bundle `codex app-server generate-json-schema --experimental` emits for codex-cli 0.179.0; unknown
// fields are tolerated, never rejected.
// Written from that schema for interoperability only; no Codex code is copied here.

export type CodexApprovalPolicy = "untrusted" | "on-request" | "never";
export type CodexSandboxMode = "read-only" | "workspace-write" | "danger-full-access";
export type CodexApprovalsReviewer = "user" | "auto_review" | "guardian_subagent";

export interface CodexDynamicToolSpec {
  type: "function";
  name: string;
  description: string;
  inputSchema: unknown;
  outputSchema?: unknown;
  deferLoading?: boolean;
}

export interface CodexThreadStartParams {
  cwd: string;
  approvalPolicy?: CodexApprovalPolicy;
  approvalsReviewer?: CodexApprovalsReviewer;
  sandbox?: CodexSandboxMode;
  permissions?: string;
  model?: string;
  modelProvider?: string;
  baseInstructions?: string;
  developerInstructions?: string;
  dynamicTools?: CodexDynamicToolSpec[];
  isolatedDynamicTools?: boolean;
  ephemeral?: boolean;
  experimentalRawEvents?: boolean;
  config?: Record<string, unknown>;
}

export interface CodexTextInput {
  type: "text";
  text: string;
}

export interface CodexImageInput {
  type: "localImage";
  path: string;
  detail?: "auto" | "low" | "high" | "original";
}

export type CodexUserInput = CodexTextInput | CodexImageInput;

export interface CodexTurnStartParams {
  threadId: string;
  input: CodexUserInput[];
  cwd?: string;
  model?: string;
  effort?: string;
  /** Per-turn policy overrides; a resumed thread cannot redeclare its tools, but it can be tightened. */
  approvalPolicy?: CodexApprovalPolicy;
  sandboxPolicy?: { type: "readOnly" | "workspaceWrite" | "dangerFullAccess" };
}

export interface CodexTurn {
  id: string;
  status: string;
  error?: { message?: string } | null;
}

export interface CodexThread {
  id: string;
  sessionId?: string;
  cwd?: string;
  model?: string;
  modelProvider?: string;
}

export interface CodexThreadStartResult {
  thread?: CodexThread;
  threadId?: string;
  model?: string;
  modelProvider?: string;
}

export interface CodexTurnStartResult {
  turn?: CodexTurn;
  turnId?: string;
}

export interface CodexItem {
  id: string;
  type: string;
  [key: string]: unknown;
}

export interface CodexToolCallParams {
  tool: string;
  arguments?: unknown;
  callId?: string;
  itemId?: string;
  threadId?: string;
  turnId?: string;
  namespace?: string | null;
}

export interface CodexTokenUsage {
  last?: Record<string, unknown>;
  total?: Record<string, unknown>;
  modelContextWindow?: number | null;
}
