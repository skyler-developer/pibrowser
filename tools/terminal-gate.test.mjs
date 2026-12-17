// The local-mode bash gate: destructive commands reach the user as a handoff, whatever option form
// they use. Run: pnpm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { createTerminalActionGate } from "../packages/agent-core/src/terminal-gate.ts";

function gate() {
  let onToolCall;
  const handoffs = [];
  createTerminalActionGate({ onHandoff: (info) => handoffs.push(info) })({
    on: (event, handler) => {
      if (event === "tool_call") onToolCall = handler;
    },
  });
  return { onToolCall, handoffs };
}

test("The terminal gate blocks recursive force deletion in combined, separate and long options", () => {
  for (const command of [
    "rm -rf build/",
    "rm -fr build/",
    "rm -r -f build/",
    "rm -f -r build/",
    "rm -R -f build/",
    "rm -r --force build/",
    "rm --recursive --force build/",
    "rm -v -rf build/",
    "echo ok; rm -r -f build/",
    "npm run clean && rm -r -f node_modules",
  ]) {
    const { onToolCall, handoffs } = gate();
    assert.deepEqual(
      onToolCall({ toolName: "bash", input: { command } }),
      {
        block: true,
        reason:
          "This shell command is in the destructive-command list. This step is left to the user. Tell them what to do in which tab, then wait.",
      },
      command,
    );
    assert.equal(handoffs.length, 1, command);
  }
});

test("The terminal gate leaves non-recursive or non-forced rm and other bash commands alone", () => {
  for (const command of [
    "rm build/report.txt",
    "rm -f build/report.txt",
    "rm -r build/empty-dir",
    "rm --recursive build/empty-dir",
    "ls -la",
    "cat rm.txt",
    "confirm status",
  ]) {
    const { onToolCall, handoffs } = gate();
    assert.equal(onToolCall({ toolName: "bash", input: { command } }), undefined, command);
    assert.equal(handoffs.length, 0, command);
  }
});

test("The terminal gate ignores other tools and missing commands", () => {
  const { onToolCall, handoffs } = gate();
  assert.equal(onToolCall({ toolName: "read", input: { path: "rm -r -f /" } }), undefined);
  assert.equal(onToolCall({ toolName: "bash", input: {} }), undefined);
  assert.equal(handoffs.length, 0);
});
