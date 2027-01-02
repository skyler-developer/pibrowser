// Chat mode's read tool guard: pi's built-in read has no path boundary, but chat mode is read-only
// browsing (ADR 0005, ADR 0024) and its read tool exists for the per-tab network and console logs
// (ADR 0008, ADR 0025). Without this guard a page-injected prompt could read local files and send
// them out through a navigation URL. Only files under the window's two log directories are opened.

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

/** Unicode space variants pi's own path normalisation folds to a plain space. */
const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

export interface ChatReadGuardOptions {
  /** Absolute directories the read tool may open: the window's network and console log roots. */
  allowedDirs(): readonly string[];
  /** The chat session's cwd, the base for relative paths, resolved the way pi resolves them. */
  cwd(): string;
}

/** Resolves a read path as pi's read tool does: unicode spaces folded, a leading `@` stripped, `~`
 * expanded, `file://` converted, then resolved against the session cwd. */
function resolveReadTarget(raw: string, cwd: string): string {
  let value = raw.replace(UNICODE_SPACES, " ");
  if (value.startsWith("@")) value = value.slice(1);
  if (value === "~") value = homedir();
  else if (value.startsWith("~/") || value.startsWith("~\\")) value = join(homedir(), value.slice(2));
  if (/^file:\/\//.test(value)) {
    try {
      value = fileURLToPath(value);
    } catch {
      // An unparseable file URL is not a log file; the plain resolve below keeps it outside.
    }
  }
  return isAbsolute(value) ? resolve(value) : resolve(cwd, value);
}

function comparisonKey(path: string): string {
  const resolved = resolve(path);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** Resolves a path through the symlinks of its existing prefix: a link inside the log directory
 * cannot point the read tool at a file outside it, and a file that does not exist yet is judged
 * where its directory really is. Returns null when a failure other than a missing name leaves
 * the location undecidable, so callers withhold the read. */
function canonicalPath(path: string): string | null {
  let current = resolve(path);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(current);
      return tail.length > 0 ? join(real, ...tail.reverse()) : real;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Only a missing name (or a file where a directory would be) says nothing exists yet.
      if (code !== "ENOENT" && code !== "ENOTDIR") return null;
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      tail.push(basename(current));
      current = parent;
    }
  }
}

/** True when `file` is `dir` or inside it. */
export function isInsideDirectory(dir: string, file: string): boolean {
  const root = comparisonKey(dir);
  const key = comparisonKey(file);
  if (key === root) return true;
  return key.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

/** The withholding reply for every read the log directories do not cover. */
const WITHHELD = {
  block: true,
  reason: "In chat mode the read tool only opens the tab network and console logs named in the prompt. Tell the user to switch to local mode for other files.",
};

/** Withholds chat-mode read calls outside the allowed log directories. */
export function createChatReadGuard(options: ChatReadGuardOptions): ExtensionFactory {
  return (pi) => {
    pi.on("tool_call", (event) => {
      if (event.toolName !== "read") return undefined;
      // Model-supplied tool arguments are a trust boundary: a non-string path fails closed.
      const raw: unknown = event.input.path;
      if (typeof raw !== "string") return WITHHELD;
      const target = resolveReadTarget(raw, options.cwd());
      // Compare where the paths really lead, not only their names: pi's read follows a symlink
      // placed inside a log directory to whatever file it names. A path whose location cannot be
      // resolved is withheld.
      const targetReal = canonicalPath(target);
      if (targetReal !== null && options.allowedDirs().some((dir) => {
        const dirReal = canonicalPath(dir);
        return dirReal !== null && isInsideDirectory(dirReal, targetReal);
      })) return undefined;
      return WITHHELD;
    });
  };
}
