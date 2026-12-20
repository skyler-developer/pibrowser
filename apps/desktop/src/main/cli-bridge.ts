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
        if (!agent.cliTaskNames().includes(frame.task)) await agent.openCliTask(frame.task);
        // An older CLI sends no effect: a request id was its only mutation signal. The service has
        // already refused a declared mutation without a request id.
        const effect = frame.effect ?? (frame.requestId === undefined ? "read" : "mutate");
        return agent.runCliTask(frame.task, { code: frame.code, effect, requestId: frame.requestId, waitMs: frame.timeoutMs });
      }
      case "claim": {
        if (!agent.cliTaskNames().includes(frame.task)) await agent.openCliTask(frame.task);
        return { status: "ok", value: "task-opened", claimed: frame.claims, note: "claim inside a script with claimTab(tabId) from tabList()" };
      }
      case "resume": {
        if (!agent.cliTaskNames().includes(frame.task)) throw new Error("No CLI task with this name is open; open it with nodejs first.");
        return { status: "ok", value: "task-opened", task: frame.task };
      }
      case "receipt":
        return agent.cliQuery(frame.task, frame.requestId, frame.waitMs);
      case "finish": {
        // The flag is part of the ADR 0028 command set but its semantics are not decided yet; a
        // loud refusal beats silently ignoring it, which would claim the scene was discarded.
        if (frame.discard) throw new Error("finish --discard is not implemented; tabs and receipts are always kept.");
        return await agent.finishCliTask(frame.task);
      }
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
