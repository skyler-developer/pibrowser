// DeepSeek Harness as the first agent on the generic ACP path (ADR 0040 decision 13). It ships
// inside its application bundle and is not on PATH, so the descriptor names where to look.

import { homedir } from "node:os";
import { join } from "node:path";
import type { ProviderAdapter } from "../contract.js";
import { createAcpAdapter } from "./adapter.js";

export const DSH_PROVIDER_ID = "dsh";

/** Where the application keeps its CLI. The Windows locations follow the same layout as the macOS
 * bundle and are still to be confirmed on a Windows machine. */
function candidatePaths(): string[] {
  const home = homedir();
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");
    const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
    const relative = join("DeepSeek Harness", "resources", "runtime", "cli", "bin", "dsh.cmd");
    return [join(local, "Programs", relative), join(programFiles, relative)];
  }
  const bundle = join("DeepSeek Harness.app", "Contents", "Resources", "runtime", "cli", "bin", "dsh");
  return [join("/Applications", bundle), join(home, "Applications", bundle)];
}

export function createDshAdapter(): ProviderAdapter {
  return createAcpAdapter({
    id: DSH_PROVIDER_ID,
    displayName: "DeepSeek Harness",
    command: "dsh",
    candidatePaths: candidatePaths(),
    args: ["--profile", "acp"],
    minVersion: "0.2.0",
  });
}
