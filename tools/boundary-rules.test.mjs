// Asserts that every package boundary rule in eslint.config.js actually fires, and does not over-fire.
// Run with: pnpm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

const eslint = new ESLint({ cwd: fileURLToPath(new URL("..", import.meta.url)) });

async function violations(code, filePath) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.map((m) => `${m.ruleId}: ${m.message}`);
}

const cases = [
  {
    name: "mobile: importing desktop agent internals is rejected",
    file: "apps/mobile/src/x.ts",
    code: 'import type { AgentEvent } from "@pibrowser/agent-core";\nexport type T = AgentEvent;\n',
    expectError: /platform-neutral protocol/,
  },
  {
    name: "mobile: importing the companion protocol is allowed",
    file: "apps/mobile/src/x.ts",
    code: 'import type { CompanionConversation } from "@pibrowser/companion-protocol";\nexport type T = CompanionConversation;\n',
    expectError: null,
  },
  {
    name: "product plugin: private desktop types are rejected",
    file: "packages/plugin-tab-groups/src/x.ts",
    code: `import type { TabSummary } from "../../../apps/desktop/src/shared/ipc.js";\nexport type T = TabSummary;\n`,
    expectError: /public SDK/,
  },
  {
    name: "product plugin: SDK imports are allowed",
    file: "packages/plugin-tab-groups/src/x.ts",
    code: `import type { ProductTab } from "@pibrowser/plugin-sdk";\nexport type T = ProductTab;\n`,
    expectError: null,
  },
  {
    name: "agent-core: value import of electron is rejected",
    file: "packages/agent-core/src/x.ts",
    code: `import { app } from "electron";\nexport const x = app;\n`,
    expectError: /must not depend on Electron/,
  },
  {
    name: "agent-core: type import of electron is rejected too",
    file: "packages/agent-core/src/x.ts",
    code: `import type { App } from "electron";\nexport type T = App;\n`,
    expectError: /must not depend on Electron/,
  },
  {
    name: "agent-core: importing playwright is rejected",
    file: "packages/agent-core/src/x.ts",
    code: `import { chromium } from "playwright";\nexport const x = chromium;\n`,
    expectError: /must not import Playwright/,
  },
  {
    name: "agent-core: importing browser-adapter is allowed",
    file: "packages/agent-core/src/x.ts",
    code: `import type { TabInfo } from "@pibrowser/browser-adapter";\nexport type T = TabInfo;\n`,
    expectError: null,
  },
  {
    name: "browser-adapter: value import of electron is rejected",
    file: "packages/browser-adapter/src/x.ts",
    code: `import { app } from "electron";\nexport const x = app;\n`,
    expectError: /not the electron module/,
  },
  {
    name: "browser-adapter: type import of electron is allowed",
    file: "packages/browser-adapter/src/x.ts",
    code: `import type { MessagePortMain } from "electron";\nexport type T = MessagePortMain;\n`,
    expectError: null,
  },
  {
    name: "browser-adapter: importing agent-core is rejected",
    file: "packages/browser-adapter/src/x.ts",
    code: `import type { T } from "@pibrowser/agent-core";\nexport type U = T;\n`,
    expectError: /lowest layer/,
  },
  {
    name: "desktop: importing playwright is rejected",
    file: "apps/desktop/src/main/x.ts",
    code: `import { chromium } from "playwright";\nexport const x = chromium;\n`,
    expectError: /must not import Playwright/,
  },
  {
    name: "desktop: value import of agent-core is rejected",
    file: "apps/desktop/src/main/x.ts",
    code: `import { createBrowserAgentSession } from "@pibrowser/agent-core";\nexport const x = createBrowserAgentSession;\n`,
    expectError: /must not import agent-core code/,
  },
  {
    name: "desktop: type import of agent-core is allowed",
    file: "apps/desktop/src/main/x.ts",
    code: `import type { BrowserAgentSessionOptions } from "@pibrowser/agent-core";\nexport type T = BrowserAgentSessionOptions;\n`,
    expectError: null,
  },
  {
    name: "desktop: importing the CLI package is rejected",
    file: "apps/desktop/src/main/x.ts",
    code: `import { cliMain } from "@pibrowser/cli";\nexport const x = cliMain;\n`,
    expectError: /desktop ships its own control plane/,
  },
  {
    name: "cli: importing electron is rejected",
    file: "packages/cli/src/x.ts",
    code: `import { app } from "electron";\nexport const x = app;\n`,
    expectError: /standalone in any agent host/,
  },
  {
    name: "cli: importing the desktop shell is rejected",
    file: "packages/cli/src/x.ts",
    code: `import { TabManager } from "@pibrowser/desktop";\nexport const x = TabManager;\n`,
    expectError: /must not depend on the shell/,
  },
  {
    name: "external-agent: importing electron is rejected",
    file: "packages/external-agent/src/x.ts",
    code: `import { app } from "electron";\nexport const x = app;\n`,
    expectError: /must not depend on Electron/,
  },
  {
    name: "external-agent: importing playwright is rejected",
    file: "packages/external-agent/src/x.ts",
    code: `import { chromium } from "playwright";\nexport const x = chromium;\n`,
    expectError: /must not import Playwright/,
  },
  {
    name: "external-agent: importing agent-core is rejected",
    file: "packages/external-agent/src/x.ts",
    code: `import type { T } from "@pibrowser/agent-core";\nexport type U = T;\n`,
    expectError: /owns its own contract/,
  },
  {
    name: "external-agent: importing pi is rejected",
    file: "packages/external-agent/src/x.ts",
    code: `import { SessionManager } from "@earendil-works/pi-coding-agent";\nexport const x = SessionManager;\n`,
    expectError: /must not depend on pi/,
  },
  {
    name: "external-agent: node builtins are allowed",
    file: "packages/external-agent/src/x.ts",
    code: `import { spawn } from "node:child_process";\nexport const x = spawn;\n`,
    expectError: null,
  },
  {
    name: "desktop: importing external-agent code is rejected",
    file: "apps/desktop/src/main/x.ts",
    code: `import { createCodexAdapter } from "@pibrowser/external-agent";\nexport const x = createCodexAdapter;\n`,
    expectError: /provider sessions live in the agent process/,
  },
];

for (const c of cases) {
  await test(c.name, async () => {
    const messages = await violations(c.code, c.file);
    const boundary = messages.filter((m) => m.startsWith("no-restricted-imports"));
    if (c.expectError) {
      assert.equal(boundary.length, 1, `expected one boundary violation, got: ${JSON.stringify(messages)}`);
      assert.match(boundary[0], c.expectError);
    } else {
      assert.deepEqual(boundary, [], `expected no boundary violation, got: ${JSON.stringify(messages)}`);
    }
  });
}
