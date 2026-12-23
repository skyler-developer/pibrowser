// Verification: the chat-mode session exposes exactly the single browser tool (ADR 0024) and pi's
// read tool (for the per-tab network and console logs, ADR 0008 / 0025), and both prompts carry the
// log directories instead of the placeholder. No model call is made, so no API key is needed.
// Run from the repo root after `pnpm build`:
//   node packages/agent-core/verify/network-log-session.mjs

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { CHAT_PROMPT, CHAT_BROWSER_TOOL, LOCAL_PROMPT, COMPUTER_TOOL_NAMES, createBrowserAgentSession, createChatBrowserTool, withLogSections } from "@pibrowser/agent-core";

const NETWORK_DIR = join(tmpdir(), "pibrowser-network-w-1");
const CONSOLE_DIR = join(tmpdir(), "pibrowser-console-w-1");
const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
}

async function main() {
  const agentDir = mkdtempSync(join(tmpdir(), "pibrowser-netlog-agent-"));
  const cwd = mkdtempSync(join(tmpdir(), "pibrowser-netlog-cwd-"));
  const provider = { id: "deepseek", name: "DeepSeek", model: "" };
  const modelRuntime = await ModelRuntime.create({
    credentials: { read: async () => ({ type: "api_key", key: "dummy" }), list: async () => [], modify: async () => undefined, delete: async () => {} },
    modelsPath: null,
    refreshOnCreate: false,
  });
  const models = await modelRuntime.getAvailable("deepseek");
  provider.model = models[0].id;

  // The browser tool registers through its extension; the adapter is only reached on execute, which
  // this check never does.
  const browserTool = createChatBrowserTool({ adapter: { activeTab: () => null, tabs: () => [] }, refreshTabs: async () => {}, blockedSites: () => [] });
  const session = await createBrowserAgentSession({
    cwd,
    agentDir,
    provider,
    apiKey: "dummy",
    systemPrompt: withLogSections(CHAT_PROMPT, NETWORK_DIR, CONSOLE_DIR),
    extensions: [browserTool],
    tools: [CHAT_BROWSER_TOOL, "read"],
  });
  const active = session.getActiveToolNames().sort();
  record("chat mode has the browser tool and read", active.join(",") === "browser,read", active.join(","));
  record("chat mode has none of bash/write/edit", !COMPUTER_TOOL_NAMES.some((t) => t !== "read" && active.includes(t)));
  record("chat prompt names the log directories", session.systemPrompt.includes(NETWORK_DIR) && session.systemPrompt.includes(CONSOLE_DIR), `${NETWORK_DIR} ${CONSOLE_DIR}`);
  record("chat prompt has no placeholder left", !session.systemPrompt.includes("__NETWORK_LOG__"));
  record("local prompt names the log directories", withLogSections(LOCAL_PROMPT, NETWORK_DIR, CONSOLE_DIR).includes(NETWORK_DIR) && withLogSections(LOCAL_PROMPT, NETWORK_DIR, CONSOLE_DIR).includes(CONSOLE_DIR));
  session.dispose();
  await modelRuntime.dispose?.();
  rmSync(agentDir, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
