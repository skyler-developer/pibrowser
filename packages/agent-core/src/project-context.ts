// Project rule files (AGENTS.md/CLAUDE.md chain) for a selected project, injected into the local
// session's prompt as pi's <project_context> section (ADR 0031). pi's own context-file discovery
// stays off; the host decides which conversations carry project rules.

import { loadProjectContextFiles } from "@earendil-works/pi-coding-agent";
import { dirname, resolve } from "node:path";

/** Loads a project's rule files: the project directory's AGENTS.md/CLAUDE.md and its ancestors',
 * in pi's inheritance order (outermost first, the project directory last). The app-owned agentDir's
 * own rule file is never project context, so its entry is dropped. */
export function loadProjectRuleFiles(projectDir: string, agentDir: string): Array<{ path: string; content: string }> {
  const internalDir = resolve(agentDir);
  return loadProjectContextFiles({ cwd: projectDir, agentDir })
    .filter((file) => dirname(resolve(file.path)) !== internalDir);
}
