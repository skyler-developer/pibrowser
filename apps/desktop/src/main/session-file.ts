import { posix, win32 } from "node:path";

/** True for a .jsonl session below the app-owned sessions directory, using the host's path rules. */
export function isManagedSessionFilePath(agentDir: string, path: string, platform: NodeJS.Platform = process.platform): boolean {
  const paths = platform === "win32" ? win32 : posix;
  const root = paths.resolve(paths.join(agentDir, "sessions"));
  const target = paths.resolve(path);
  const local = paths.relative(root, target);
  return local !== "" && local !== ".." && !local.startsWith(`..${paths.sep}`) && !paths.isAbsolute(local) &&
    (platform === "win32" ? target.toLowerCase() : target).endsWith(".jsonl");
}
