import assert from "node:assert/strict";
import { test } from "node:test";
import { untranslated } from "./ui-text-gate.mjs";

/** Renderer files whose text is not yet written through t(); each leaves this list with its own change. */
const PENDING = [
  "AgentPanel.tsx",
  "agent-entries.ts",
  // The rows and surfaces AgentPanel.tsx used to draw inline; their text came with them.
  "agent-panel-entry-view.tsx",
  "agent-panel-parts.tsx",
  "agent-panel-turns.ts",
  "agent-panel-view-state.ts",
  "agent-panel-send.ts",
  "agent-panel-bridge.ts",
  "agent-panel-composer.tsx",
  "agent-panel-thread.tsx",
];

test("renderer UI text is written in both UI languages", () => {
  assert.deepEqual(untranslated(PENDING), []);
});
