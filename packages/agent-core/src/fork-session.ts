// Forking copies the whole pi session or the active branch through a recorded entry. Session entry
// IDs stay the same in the fork so its copied task records can still point to them.

import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";

/** Re-exported for callers and tests that build session fixtures next to the fork logic. */
export { SessionManager } from "@earendil-works/pi-coding-agent";

export interface ForkSessionInput {
  /** Session file of the conversation to fork; must already exist on disk. */
  sourceFile: string;
  /** Directory the forked session file is written to (created when missing). */
  sessionDir: string;
  /** Working directory recorded in the forked session's header. */
  cwd: string;
  /** Last session entry to keep; omit to fork the whole file. */
  entryId?: string;
}

/** Branched pi sessions rewrite label entries. Anchor to the last entry they copy by ID. */
export function sessionBoundary(session: SessionManager): string | null {
  let entry = session.getLeafEntry();
  while (entry?.type === "label") entry = entry.parentId ? session.getEntry(entry.parentId) : undefined;
  return entry?.id ?? null;
}

export function forkSessionFile(input: ForkSessionInput): string {
  if (!existsSync(input.sourceFile)) throw new Error("源会话文件已不存在，无法分叉。请刷新历史列表。");
  if (!statSync(input.sourceFile).isFile()) throw new Error("源会话路径不是文件，无法分叉。");
  mkdirSync(input.sessionDir, { recursive: true });
  let forked: string | undefined;
  if (input.entryId === undefined) {
    forked = SessionManager.forkFrom(input.sourceFile, input.cwd, input.sessionDir).getSessionFile();
  } else {
    // createBranchedSession re-points its manager. Use a separate manager for the copy.
    const source = SessionManager.open(input.sourceFile, input.sessionDir, input.cwd);
    if (!source.getBranch().some((entry) => entry.id === input.entryId)) {
      throw new Error("该轮次已不在当前会话分支中，请刷新后重试。");
    }
    forked = source.createBranchedSession(input.entryId);
  }
  if (!forked || !existsSync(forked)) throw new Error("分叉会话创建失败。");
  return forked;
}

/** Session directory layout for a mode, under the shell's agent directory. */
export function sessionDirFor(agentDir: string, mode: "chat" | "local"): string {
  return join(agentDir, "sessions", mode);
}
