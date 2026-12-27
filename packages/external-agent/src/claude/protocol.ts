// The subset of Claude Code's stream-json protocol this adapter speaks (claude --print
// --input-format stream-json --output-format stream-json). Shapes follow the Agent SDK's published
// types for claude-code 2.1.x; unknown frames and fields are tolerated, never rejected.
// Written from that published wire protocol for interoperability only: no code from the Claude
// Agent SDK (© Anthropic PBC, all rights reserved) is used or redistributed in this repository.

export type ClaudeContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } };

/** One prompt written to the CLI's stdin. */
export interface ClaudeUserInput {
  type: "user";
  message: { role: "user"; content: ClaudeContentBlock[] };
  parent_tool_use_id: null;
  session_id?: string;
}

/** A request either side may send on the same stream; the receiver answers with one control_response. */
export interface ClaudeControlRequest {
  type: "control_request";
  request_id: string;
  request: Record<string, unknown>;
}

export interface ClaudeControlResponse {
  type: "control_response";
  response: {
    subtype: "success" | "error";
    request_id: string;
    response?: Record<string, unknown>;
    error?: string;
  };
}

/** One row of the model catalog the CLI reports in its initialize answer. */
export interface ClaudeModel {
  value: string;
  displayName?: string;
  description?: string;
  resolvedModel?: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: string[];
}

/** The payload of a successful `initialize` control response. */
export interface ClaudeInitializeResult {
  models?: ClaudeModel[];
  claude_code_version?: string;
  account?: { tokenSource?: string; apiProvider?: string };
  current_permission_mode?: string;
  session_state?: string;
}
