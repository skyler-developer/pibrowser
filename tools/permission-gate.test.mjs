import assert from "node:assert/strict";
import { test } from "node:test";
import { createPermissionGate } from "../packages/agent-core/src/permission-gate.ts";

function gateWith(policy) {
  const handlers = new Map();
  createPermissionGate(policy)({ on: (event, handler) => handlers.set(event, handler), registerTool: () => {} });
  return handlers.get("tool_call");
}

test("The permission gate blocks browser goto outside the allowlist and reports the reason", () => {
  const blocked = [];
  const onToolCall = gateWith({
    allowedUrlPrefixes: ["https://example.com/"],
    onBlocked: (info) => blocked.push(info),
  });
  assert.deepEqual(onToolCall({ toolName: "browser", input: { action: "goto", url: "https://evil.test/" } }), {
    block: true,
    reason: "navigation to https://evil.test/ is not allowed",
  });
  assert.deepEqual(blocked, [{ toolName: "browser", reason: "navigation to https://evil.test/ is not allowed" }]);
});

test("The permission gate passes allowlisted goto and ignores other tools and actions", () => {
  const blocked = [];
  const onToolCall = gateWith({
    allowedUrlPrefixes: ["https://example.com/"],
    onBlocked: (info) => blocked.push(info),
  });
  assert.equal(onToolCall({ toolName: "browser", input: { action: "goto", url: "https://example.com/page" } }), undefined);
  assert.equal(onToolCall({ toolName: "browser", input: { action: "list_tabs" } }), undefined);
  assert.equal(onToolCall({ toolName: "bash", input: { command: "open https://evil.test/" } }), undefined);
  assert.equal(blocked.length, 0);
});
