import assert from "node:assert/strict";
import { test } from "node:test";
import { untranslated } from "./ui-text-gate.mjs";

/** Renderer files whose text is not yet written through t(); each leaves this list with its own change. */
const PENDING = ["AgentPanel.tsx", "agent-entries.ts"];

test("renderer UI text is written in both UI languages", () => {
  assert.deepEqual(untranslated(PENDING), []);
});
