// Minimal permission gate example: every tool call goes through pi's `tool_call` event, so the gate
// sees calls made directly and calls made from inside codemode scripts alike. The policy here is
// intentionally small: navigation is restricted to an allowlist of URL prefixes on the browser
// tool's goto action.

import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

export interface NavigationPolicy {
  /** URL prefixes the agent may navigate to. */
  allowedUrlPrefixes: readonly string[];
  /** Called whenever a call is blocked, so the host can surface it. */
  onBlocked?(info: { toolName: string; reason: string }): void;
}

/** Blocks browser tool navigation (action goto) to any URL outside the allowlist. Returns the extension factory. */
export function createPermissionGate(policy: NavigationPolicy): ExtensionFactory {
  return (pi) => {
    pi.on("tool_call", (event) => {
      if (event.toolName !== "browser") return;
      const input = event.input as { action?: unknown; url?: unknown };
      if (input.action !== "goto") return;
      const url = String(input.url ?? "");
      if (policy.allowedUrlPrefixes.some((prefix) => url.startsWith(prefix))) return;
      const reason = `navigation to ${url} is not allowed`;
      policy.onBlocked?.({ toolName: event.toolName, reason });
      return { block: true, reason };
    });
  };
}
