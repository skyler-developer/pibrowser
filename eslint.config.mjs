// Package boundary rules, enforced by lint. The rules encode ADR 0001 and ADR 0003:
//   - agent-core never touches Electron or Playwright; it reaches the browser only through @pibrowser/browser-adapter
//   - browser-adapter never touches Electron at runtime (it runs inside Electron's utility process via globals)
//   - desktop never touches Playwright and never imports agent-core code; it only talks to it over a MessagePort
// tools/boundary-rules.test.mjs asserts that each rule actually fires.

import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

const NEVER = { allowTypeImports: false };
const TYPES_ONLY = { allowTypeImports: true };

export default tseslint.config(
  { ignores: ["**/node_modules/**", "**/dist/**", "**/out/**", "**/verify/**", "references/**", "**/.pydeps/**", "evaluation/cases/**", "evaluation/evidence/**", "evaluation/harness/run-tabbit.mjs", "evaluation/harness/wire-probe.mjs", "evaluation/harness/panel-probe.mjs", "docs/research/**"] },
  tseslint.configs.recommended,
  {
    files: ["apps/desktop/src/renderer/**/*.{ts,tsx}", "packages/plugin-*/src/**/*.{ts,tsx}"],
    extends: [reactHooks.configs.flat.recommended],
  },
  {
    files: ["packages/plugin-*/src/**/*.{ts,tsx,js,mjs}"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [{
        group: ["@pibrowser/desktop", "@pibrowser/desktop/**", "**/apps/desktop/**", "electron", "electron/**"],
        message: "Product plugins depend on the public SDK, not the desktop implementation.",
        ...NEVER,
      }] }],
    },
  },
  {
    files: ["packages/agent-core/**/*.{ts,tsx,js,mjs}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["electron", "electron/**"], message: "agent-core must not depend on Electron; reach the browser through @pibrowser/browser-adapter.", ...NEVER },
            { group: ["playwright", "playwright-core", "playwright/**", "playwright-core/**"], message: "agent-core must not import Playwright; reach the browser through @pibrowser/browser-adapter.", ...NEVER },
            { group: ["@pibrowser/desktop", "@pibrowser/desktop/**"], message: "agent-core must not import the shell.", ...NEVER },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/browser-adapter/**/*.{ts,tsx,js,mjs}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["electron", "electron/**"], message: "browser-adapter runs in a utility process; use its globals, not the electron module.", ...TYPES_ONLY },
            { group: ["@pibrowser/agent-core", "@pibrowser/agent-core/**", "@pibrowser/desktop", "@pibrowser/desktop/**"], message: "browser-adapter is the lowest layer and must not import packages above it.", ...NEVER },
          ],
        },
      ],
    },
  },
  {
    files: ["apps/desktop/**/*.{ts,tsx,js,mjs,cjs}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["playwright", "playwright-core", "playwright/**", "playwright-core/**"], message: "desktop must not import Playwright; it lives in the agent process only.", ...NEVER },
            { group: ["@pibrowser/agent-core", "@pibrowser/agent-core/**"], message: "desktop must not import agent-core code; talk to the agent process over the MessagePort (type-only imports are allowed).", ...TYPES_ONLY },
            { group: ["@pibrowser/cli", "@pibrowser/cli/**", "**/apps/desktop/**"], message: "desktop ships its own control plane; the CLI package runs in agent hosts, not inside the shell.", ...NEVER },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/cli/**/*.{ts,tsx,js,mjs}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["electron", "electron/**"], message: "the CLI must run standalone in any agent host; it talks to the browser only through the token-gated socket.", ...NEVER },
            { group: ["@pibrowser/desktop", "@pibrowser/desktop/**", "**/apps/desktop/**"], message: "the CLI must not depend on the shell.", ...NEVER },
          ],
        },
      ],
    },
  },
);
