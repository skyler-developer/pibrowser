// Skill package installation for external Agent hosts (ADR 0028): copies the app-managed skill
// directory into ~/.agents/skills/pibrowser. Explicit only — never scans hosts, never touches a
// host's browser defaults. The installed copy carries the managed marker so the app can replace
// it wholesale on updates and users are told not to hand-edit it.

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The user-level skill directory most Agent hosts discover. */
export function skillInstallRoot(): string {
  return join(homedir(), ".agents", "skills");
}

/** The installed skill's directory name. */
export const SKILL_DIR = "pibrowser";
/** Managed marker: the app replaces this directory wholesale; hand edits are lost by design. */
export const MANAGED_MARKER = ".pibrowser-managed";

export interface SkillInstallOptions {
  /** Source skill package directory (SKILL.md and references/); defaults live beside the CLI. */
  source: string;
  /** Install root override (tests). */
  root?: string;
}

/** Installs or updates the skill package: replaces the destination wholesale, then writes the
 * managed marker. Returns the installed path. */
export function installSkill(options: SkillInstallOptions): string {
  const { source, root = skillInstallRoot() } = options;
  if (!existsSync(join(source, "SKILL.md"))) throw new Error(`No SKILL.md in ${source}; is the skill package present?`);
  const destination = join(root, SKILL_DIR);
  mkdirSync(root, { recursive: true });
  // A same-named directory without the marker is the user's own skill: never replace it silently,
  // matching the refusal uninstallSkill applies on its side.
  if (existsSync(destination) && !existsSync(join(destination, MANAGED_MARKER))) {
    throw new Error(`${destination} exists without the managed marker; it is not ours, move it away before installing.`);
  }
  // Replace wholesale: an update must not leave stale files from an older skill behind.
  rmSync(destination, { recursive: true, force: true });
  cpSync(source, destination, { recursive: true });
  writeFileSync(join(destination, MANAGED_MARKER), "This directory is managed by PI 浏览器 and replaced on updates; do not hand-edit.\n");
  return destination;
}

/** Removes the installed skill; safe when it never existed. Refuses to remove a directory that
 * is not ours (no managed marker) so an unrelated user skill of the same name survives. */
export function uninstallSkill(root = skillInstallRoot()): boolean {
  const destination = join(root, SKILL_DIR);
  if (!existsSync(destination)) return false;
  if (!existsSync(join(destination, MANAGED_MARKER))) {
    throw new Error(`${destination} exists without the managed marker; it is not ours, remove it manually.`);
  }
  rmSync(destination, { recursive: true, force: true });
  return true;
}

/** Whether the skill is installed. */
export function skillInstalled(root = skillInstallRoot()): boolean {
  return existsSync(join(root, SKILL_DIR, "SKILL.md"));
}

/** The skill package version, from SKILL.md's front matter; "unknown" without one. */
export function skillVersion(source: string): string {
  try {
    const head = readFileSync(join(source, "SKILL.md"), "utf8").split("---")[1] ?? "";
    const match = head.match(/^version:\s*(\S+)/m);
    return match?.[1] ?? "unknown";
  } catch {
    return "unknown";
  }
}
