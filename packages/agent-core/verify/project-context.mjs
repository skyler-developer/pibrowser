// Verification: project rule files (AGENTS.md/CLAUDE.md chain) load exactly from a selected
// project's directory chain and reach the session's resource loader as context files (ADR 0031).
// Keyless: no model call, no network. Run from the repo root:
//   pnpm build && node packages/agent-core/verify/project-context.mjs
//
// Checks:
//   A  project AGENTS.md and its ancestor's AGENTS.md load, outermost first, project last
//   B  CLAUDE.md is a fallback: AGENTS.md wins in the same directory
//   C  AGENTS.override.md beats AGENTS.md in the same directory
//   D  the app-owned agentDir's own rule file is never project context
//   E  a project without its own rule file inherits its ancestor's; a chain without any yields none
//   F  createBrowserAgentSession threads the files into DefaultResourceLoader's context files,
//      and pi renders them as the <project_context> prompt section; without them nothing loads
//      (pi's own discovery stays off)

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBrowserAgentSession, listModelCatalog, loadProjectRuleFiles } from "../dist/index.js";

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
}

const root = mkdtempSync(join(tmpdir(), "pib-project-context-"));
try {
  // root/AGENTS.md (ancestor), root/proj as the project, agent/ as the app-owned agentDir.
  writeFileSync(join(root, "AGENTS.md"), "ancestor rules\n");
  mkdirSync(join(root, "proj"));
  writeFileSync(join(root, "proj", "AGENTS.md"), "project rules\n");
  writeFileSync(join(root, "proj", "CLAUDE.md"), "claude fallback\n");
  mkdirSync(join(root, "proj-override"));
  writeFileSync(join(root, "proj-override", "AGENTS.override.md"), "override rules\n");
  writeFileSync(join(root, "proj-override", "AGENTS.md"), "shadowed rules\n");
  mkdirSync(join(root, "agent"));
  writeFileSync(join(root, "agent", "AGENTS.md"), "internal rules\n");
  mkdirSync(join(root, "proj-empty"));

  const agentDir = join(root, "agent");

  // A: ancestor + project, outermost first.
  const chain = loadProjectRuleFiles(join(root, "proj"), agentDir);
  record(
    "A ancestor and project rule files, outermost first",
    chain.length === 2 && chain[0].content === "ancestor rules\n" && chain[1].content === "project rules\n",
    JSON.stringify(chain.map((f) => f.content.trim())),
  );

  // B: AGENTS.md beats CLAUDE.md in the same directory.
  record(
    "B AGENTS.md wins over CLAUDE.md",
    chain.some((f) => f.content === "project rules\n") && !chain.some((f) => f.content === "claude fallback\n"),
    "project dir contributes one file",
  );

  // C: AGENTS.override.md beats AGENTS.md.
  const overridden = loadProjectRuleFiles(join(root, "proj-override"), agentDir);
  record(
    "C AGENTS.override.md wins over AGENTS.md",
    overridden.length === 2 &&
      overridden[1].content === "override rules\n" &&
      !overridden.some((f) => f.content === "shadowed rules\n"),
    JSON.stringify(overridden.map((f) => f.content.trim())),
  );

  // D: the agentDir's own file is dropped.
  record(
    "D agentDir rule file excluded",
    !chain.some((f) => f.content === "internal rules\n") && !overridden.some((f) => f.content === "internal rules\n"),
    "internal rules never in the chain",
  );

  // E: no rule files anywhere in the chain -> none. proj-empty itself has none but still inherits
  // root/AGENTS.md (correct ancestor semantics), so the empty case needs a fresh root.
  const inherits = loadProjectRuleFiles(join(root, "proj-empty"), agentDir);
  record(
    "E project without its own rule file still inherits the ancestor's",
    inherits.length === 1 && inherits[0].content === "ancestor rules\n",
    JSON.stringify(inherits.map((f) => f.content.trim())),
  );
  const bareRoot = mkdtempSync(join(tmpdir(), "pib-project-context-bare-"));
  try {
    mkdirSync(join(bareRoot, "proj"));
    const empty = loadProjectRuleFiles(join(bareRoot, "proj"), agentDir);
    record("E chain without any rule files yields none", empty.length === 0, `got ${empty.length}`);
  } finally {
    rmSync(bareRoot, { recursive: true, force: true });
  }

  // F: end-to-end through the real session factory. A built-in catalog provider resolves without
  // a key or network (no prompt is ever sent), so the check reads the assembled system prompt:
  // the project rule files must appear as pi's <project_context> section, and without them pi's
  // own discovery must stay off.
  const [catalogProvider] = await listModelCatalog();
  const provider = { id: catalogProvider.id, name: catalogProvider.name, model: catalogProvider.models[0].id };
  const session = await createBrowserAgentSession({
    cwd: join(root, "proj"),
    agentDir,
    provider,
    apiKey: "unused",
    systemPrompt: "verification persona",
    extensions: [],
    tools: [],
    projectContextFiles: chain,
  });
  const prompt = session.systemPrompt;
  record(
    "F project rule files render as <project_context> in the session prompt",
    prompt.includes("<project_context>") && prompt.includes("ancestor rules") && prompt.includes("project rules"),
    `<project_context> section ${prompt.includes("<project_context>") ? "present" : "missing"}`,
  );
  record(
    "F project_context does not leak the agentDir rule file or the fallback",
    !prompt.includes("internal rules") && !prompt.includes("claude fallback"),
    "only the project chain is included",
  );
  await session.dispose?.();

  const bareSession = await createBrowserAgentSession({
    cwd: join(root, "proj"),
    agentDir,
    provider,
    apiKey: "unused",
    systemPrompt: "verification persona",
    extensions: [],
    tools: [],
  });
  record(
    "F without project context files, nothing is discovered",
    !bareSession.systemPrompt.includes("<project_context>") && !bareSession.systemPrompt.includes("rules"),
    "pi's own context-file discovery stays off",
  );
  await bareSession.dispose?.();
} finally {
  rmSync(root, { recursive: true, force: true });
}

const failures = results.filter((r) => !r.ok);
console.log(failures.length === 0 ? "\nall checks passed" : `\n${failures.length} check(s) failed`);
process.exit(failures.length === 0 ? 0 : 1);
