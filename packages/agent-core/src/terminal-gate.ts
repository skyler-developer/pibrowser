// ADR 0018 moves browser terminal actions to the model handoff contract. The bash gate is unchanged.
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

// `rm` recursion and force may come as combined short options (`-rf`), separate short options
// (`-r -f`) or long options (`--recursive --force`); all three forms count, in either order.
const DESTRUCTIVE_COMMAND =
  /\brm\b(?=[^|;&\n]*(?:\s(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\b))(?=[^|;&\n]*(?:\s(?:-[a-zA-Z]*f[a-zA-Z]*|--force)\b))|\bgit\s+push\b[^|;&]*(\s-f\b|\s--force\b|\s--force-with-lease\b)|\bgit\s+reset\s+--hard|\bgit\s+clean\s+-[a-z]*f|\bmkfs(\.\w+)?\b|\bdd\s+if=|\b(shutdown|reboot|halt|poweroff)\b|\b(sfdisk|wipefs|shred)\b|:\(\)\s*\{|\bchmod\s+(-R\s+)?[0-7]*777\b|>\s*\/dev\/(sd|disk|nvme|hd)|\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|k)?sh\b/;

export function createTerminalActionGate(options: { onHandoff(info: { category: "destructive-command"; reason: string }): void }): ExtensionFactory {
  return (pi) => {
    pi.on("tool_call", (event) => {
      const input = event.input as { command?: unknown } | undefined;
      if (event.toolName !== "bash" || typeof input?.command !== "string" || !DESTRUCTIVE_COMMAND.test(input.command)) return undefined;
      const reason = "This shell command is in the destructive-command list.";
      options.onHandoff({ category: "destructive-command", reason });
      return { block: true, reason: `${reason} This step is left to the user. Tell them what to do in which tab, then wait.` };
    });
  };
}
