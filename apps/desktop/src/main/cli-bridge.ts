// Bridges CLI frames to the live shell and the agent process (ADR 0028): diagnose answers from
// the tab registry and the CLI task list; nodejs/claim/resume/receipt/finish map onto the
// AgentProcess's external CLI task methods, which run in the same REPL runtime as panel tasks
// with the same permissions. The bridge is the CliService's delegate, so the socket layer stays
// free of shell knowledge.

import type { CliFrame } from "@pibrowser/agent-core/cli";
import type { AgentProcess } from "./agent";

/** Live agent processes keyed by their window; the CLI uses the primary window's process. */
export interface AgentRef {
  agent: AgentProcess;
}

export interface CliBridgeOptions {
  /** The shells map of the running app; the bridge picks the primary (first) one. */
  shells(): Iterable<AgentRef>;
}

export class CliBridge {
  private readonly options: CliBridgeOptions;

  constructor(options: CliBridgeOptions) {
    this.options = options;
  }

  primary(): AgentRef | undefined {
    let found: AgentRef | undefined;
    for (const shell of this.options.shells()) found ??= shell;
    return found;
  }

  async handle(frame: CliFrame & { type: "request" }): Promise<unknown> {
    const shell = this.primary();
    if (!shell) throw new Error("No PI 浏览器 window is open.");
    const agent = shell.agent;
    switch (frame.command) {
      case "diagnose":
        return this.diagnose(agent, frame.task);
      case "nodejs": {
        // `--claim` takes the user's tabs before the task's implicit page exists, so a task that
        // works in tabs the user already has open leaves no blank tab behind (ADR 0028). On an
        // open task the same flag claims them now; a tab the task may not take fails the command
        // instead of running the script against a page the caller never asked for.
        const claims = frame.claims ?? [];
        if (!agent.cliTaskNames().includes(frame.task)) await agent.openCliTask(frame.task, claims);
        else if (claims.length > 0) await agent.claimCliTask(frame.task, claims);
        // `--timeout-ms` is how long the caller waits for a receipt; when it exceeds the REPL's
        // default execution deadline (120 s in browser-repl.ts), the script may use the whole
        // window instead of being killed at 120 s while the caller still waits. Smaller values
        // keep the default deadline so a short wait never shortens execution.
        const deadlineMs = frame.timeoutMs !== undefined && frame.timeoutMs > 120_000 ? frame.timeoutMs : undefined;
        return agent.runCliTask(frame.task, { code: frame.code, effect: frame.effect, requestId: frame.requestId, waitMs: frame.timeoutMs, deadlineMs });
      }
      case "claim": {
        // The CLI always sends claims; another authenticated client may omit them, so default like
        // the nodejs branch does instead of crashing on undefined.
        const claims = frame.claims ?? [];
        const { claimed } = agent.cliTaskNames().includes(frame.task)
          ? await agent.claimCliTask(frame.task, claims)
          : await agent.openCliTask(frame.task, claims);
        return {
          status: "ok",
          value: "task-opened",
          claimed: claimed.map((entry) => ({ tabId: entry.tabId, url: entry.url })),
          note: agent.cliTaskNames().includes(frame.task)
            ? "the claimed tabs are in pages(); page stays the task's existing page"
            : "the claimed tabs are in pages(); the first one is page",
        };
      }
      case "resume": {
        if (!agent.cliTaskNames().includes(frame.task)) throw new Error("No CLI task with this name is open; open it with nodejs first.");
        return { status: "ok", value: "task-opened", task: frame.task };
      }
      case "receipt":
        return agent.cliQuery(frame.task, frame.requestId, frame.waitMs);
      case "finish":
        return await agent.finishCliTask(frame.task);
      default:
        throw new Error("Unknown command.");
    }
  }

  /** Task list plus the window's agent-visible tabs (internal and extension pages excluded,
   * matching listForAgent). Nothing here claims tabs or runs code. */
  private diagnose(agent: AgentProcess, task: string | undefined): { task: string | null; tasks: string[]; tabs: unknown } {
    return { task: task ?? null, tasks: agent.cliTaskNames(), tabs: agent.cliTabList() };
  }
}
