// Installs the skills bundled with the app into the agent directory (ADR 0033). The skill-creator
// skill, adapted from Anthropic's, ships inside this package and is copied into the discovered
// skills directory on first boot. An installed copy is never overwritten — deleting the directory
// reinstalls the bundled version on the next boot.

import { cpSync, existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

/** The bundled skills directory: <package>/skills, one level above this module in src/ or dist/. */
const bundledSkillsDir = fileURLToPath(new URL("../skills/", import.meta.url));

/** Copies every bundled skill into `<agentDir>/skills/<name>` when that name is not installed yet.
 * @returns the names newly installed. */
export function installBundledSkills(agentDir: string): string[] {
  const installed: string[] = [];
  let entries;
  try {
    entries = readdirSync(bundledSkillsDir, { withFileTypes: true });
  } catch {
    return installed; // a build without bundled skills installs nothing
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const target = join(agentDir, "skills", entry.name);
    if (existsSync(target)) continue; // an installed copy (possibly user-modified) is never touched
    cpSync(join(bundledSkillsDir, entry.name), target, { recursive: true });
    installed.push(entry.name);
  }
  return installed;
}
