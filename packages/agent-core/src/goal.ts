// Goal mode (ADR 0029) picks up an unfinished local task at pi's settle boundary. It keeps the
// user's objective and the latest progress in context and validates evidence before completion.
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { createHash, randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { BROWSER_JS_TOOL } from "./browser-js-tool.js";
import type { ReplReceipt } from "./browser-repl.js";

/** How a goal stands: active, or the reason it stopped. `unmarked` means the run ended (a failed
 *  model call or a stop) while the goal was still active and the model had not reported anything. */
export type GoalStatus = "active" | "complete" | "blocked" | "budget" | "stalled" | "handoff" | "unmarked";

/** The goal's state while the conversation owns it; `active` is a state too. */
interface GoalState {
  status: GoalStatus;
  /** Model runs the goal took so far, the user's own prompt included. */
  turns: number;
  maxTurns: number;
  reason?: string;
  /** References checked by the host, or the explicit self-check marker for a text-only task. */
  evidence?: string[];
}

/** How a goal ended, as the task record keeps it. */
export type GoalOutcome = Omit<GoalState, "status"> & { status: Exclude<GoalStatus, "active"> };

/** Progress of the goal behind one prompt, for the panel's goal row. */
export interface GoalEvent extends GoalState {
  kind: "goal";
}

export const GOAL_TOOL = "update_goal";
/** Most model runs one goal may take before `start` brings the host's budget; the host owns the value. */
const DEFAULT_MAX_TURNS = 8;
/** Consecutive runs reporting the same obstacle before the goal stops. */
export const GOAL_BLOCKED_STREAK = 3;
const GOAL_IDLE_RUNS = 2;
const RECENT_EVIDENCE = 4;
const CONTINUATION = "goal-continuation";
const STATE_TOOLS = new Set([GOAL_TOOL, "tool_search"]);
const EVIDENCE_LIMIT = 16;
const EVIDENCE_REF_LIMIT = 1024;
const PROGRESS_LIMIT = 600;

interface FileObservation {
  path: string;
  revision: string;
}

const GOAL_RULES = [
  "Goal mode is on for this task: your message is the goal, and the task does not end when you stop writing.",
  `When you stop, the goal may continue for up to {maxTurns} runs. ${GOAL_IDLE_RUNS} consecutive runs without new progress or an obstacle report can end it early.`,
  'After checking each requirement, call update_goal({ status: "complete", summary, evidence }) on its own. Cite current-task browser:<request_id>, file:<path>, tool:<call_id>, or reference:<number> (an inlined page or selection). Cite the delivered file and any relevant browser_js receipts. To cite a file you checked with a shell command, print its path on a line starting with "Goal file: ". For a text-only task, use ["self"] and explain what you checked.',
  'For unfinished multi-step work, call update_goal with status "in_progress", a short summary of what is verified, and next_step for what remains. Cite any evidence you checked. Progress notes alone do not extend the run.',
  'Call update_goal({ status: "blocked", summary }) when you cannot make progress; name the exact obstacle in the summary.',
  "A step left to the user (login, password, payment, captcha) pauses the goal: describe what they must do, then stop.",
].join("\n");

/** The goal-mode note appended to the user's prompt; it is part of the prompt, so it is in the session log. */
export function goalPromptNote(maxTurns: number): string {
  return `\n\n(${GOAL_RULES.replace("{maxTurns}", String(maxTurns))})`;
}

export interface GoalMode {
  extension: ExtensionFactory;
  /** Starts the goal of one prompt with its turn budget. A goal that is still active is replaced. */
  start(objective: string, maxTurns: number, taskDir?: string): void;
  /** The task's own structured browser receipts, including updates that arrive after a tool returns. */
  recordBrowserReceipt(receipt: ReplReceipt): void;
  /** A file created by a PIB deliverable tool. */
  recordFile(path: string): void;
  /** A numbered page or selection the user included in this task. */
  recordReference(index: number): void;
  /** Ends the active goal because a step was handed to the user; the run may go on until the model stops. */
  handoff(reason: string): void;
  /** Ends the active goal because its task stopped before the model reported; the next prompt starts
   *  clean. Emits nothing: the task's own cancelled or error event already said how it ended. */
  stop(reason: string): void;
  /** The goal of the current or last prompt; null before the first start. */
  outcome(): GoalOutcome | null;
  /** True while a started goal has not ended. */
  active(): boolean;
}

/** The goal extension of one local-mode conversation. The conversation owns it; each goal prompt
 *  calls `start`, which also sets the turn budget. `update_goal` is registered here and activated
 *  per prompt by the caller. */
export function createGoalMode(options: { cwd: string; onEvent(event: GoalEvent): void }): GoalMode {
  const state: { goal: GoalState | null } = { goal: null };
  let maxTurns = DEFAULT_MAX_TURNS;
  let goalId = "";
  let objective = "";
  let artifactDir: string | undefined;
  let runObstacle: string | undefined;
  let previousRunObstacle: string | undefined;
  let blockedStreak = 0;
  let idleRuns = 0;
  let runChanged = false;
  let mixedToolResponse = false;
  let runRejection = "";
  let candidate: { summary: string; evidence: string[] } | undefined;
  let progress: { summary: string; evidence: string[]; nextStep?: string } | undefined;
  const receipts = new Map<string, ReplReceipt["status"] | "needs-review">();
  const observed = new Set<string>();
  const files = new Map<string, FileObservation>();
  const deliverables = new Set<string>();
  const toolResults = new Set<string>();
  const references = new Set<string>();

  const streakWith = (obstacle: string) => obstacle === previousRunObstacle ? blockedStreak + 1 : 1;

  const set = (next: GoalState) => {
    state.goal = next;
    options.onEvent({ kind: "goal", ...next });
  };

  const end = (status: Exclude<GoalStatus, "active">, turns: number, reason?: string, evidence?: string[]) => {
    set({ status, turns, maxTurns, ...(reason ? { reason } : {}), ...(evidence ? { evidence } : {}) });
  };

  const observe = (kind: string, ...values: unknown[]) => {
    const key = createHash("sha256").update(JSON.stringify([kind, ...values])).digest("hex");
    if (observed.has(key)) return;
    observed.add(key);
    runChanged = true;
  };

  function withinWorkspace(root: string, path: string): boolean {
    const local = relative(root, path);
    return Boolean(local && local !== ".." && !local.startsWith(".." + sep) && !isAbsolute(local));
  }

  function fileObservation(reference: string): FileObservation | undefined {
    if (!reference) return;
    const path = resolve(options.cwd, reference);
    const root = artifactDir && withinWorkspace(artifactDir, path) ? artifactDir : options.cwd;
    if (!withinWorkspace(root, path)) return;
    try {
      const target = realpathSync(path);
      if (!withinWorkspace(realpathSync(root), target)) return;
      const info = statSync(target, { throwIfNoEntry: false, bigint: true });
      if (info?.isFile()) return { path, revision: [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":") };
    } catch { /* A vanished or unreadable file cannot be cited. */ }
  }

  const noteFile = (file: FileObservation, produced: boolean) => {
    files.set(file.path, file);
    if (produced) deliverables.add(file.path);
    observe("file", file.path, file.revision);
  };

  const recordFile = (path: string) => {
    if (state.goal?.status !== "active") return;
    const file = fileObservation(path);
    if (file) noteFile(file, true);
  };

  function validEvidence(reference: string): boolean {
    if (reference.startsWith("browser:")) return receipts.get(reference.slice(8)) === "ok";
    if (reference.startsWith("tool:")) return toolResults.has(reference.slice(5));
    if (reference.startsWith("reference:")) return references.has(reference.slice(10));
    if (reference.startsWith("file:")) {
      const observedFile = files.get(resolve(options.cwd, reference.slice(5)));
      return Boolean(observedFile && fileObservation(observedFile.path)?.revision === observedFile.revision);
    }
    return false;
  }

  const openReceipts = () => [...receipts].filter(([, status]) => status === "queued" || status === "running").map(([id]) => id);
  const uncertainReceipts = () => [...receipts].filter(([, status]) => status === "uncertain" || status === "needs-review").map(([id]) => id);

  function continuationContent(turns: number, instruction: string) {
    const pending = openReceipts();
    const uncertain = uncertainReceipts();
    const available = [...new Set([
      ...(progress?.evidence.filter(validEvidence) ?? []),
      ...[...receipts].filter(([, status]) => status === "ok").slice(-RECENT_EVIDENCE).map(([id]) => `browser:${id}`),
      ...[...files.keys()].slice(-RECENT_EVIDENCE).map((path) => `file:${path}`).filter(validEvidence),
      ...[...toolResults].slice(-RECENT_EVIDENCE).map((id) => `tool:${id}`),
      ...[...references].slice(-RECENT_EVIDENCE).map((id) => `reference:${id}`),
    ])];
    return [
      `(Goal mode, run ${turns} of ${maxTurns}. The goal is still active.)`,
      `Original user goal (preserve all requirements):\n${objective}`,
      progress && `Last reported progress: ${progress.summary}`,
      progress?.nextStep && `Next step: ${progress.nextStep}`,
      available.length && `Available task evidence references: ${JSON.stringify(available)}. Cite the ones relevant to the result.`,
      pending.length && `Pending browser receipts: ${JSON.stringify(pending.slice(-EVIDENCE_LIMIT))}. Wait with query_receipt using the original IDs.`,
      uncertain.length && `Browser receipts with an uncertain or unverified outcome: ${JSON.stringify(uncertain.slice(-EVIDENCE_LIMIT))}. Check the original receipt and live page before repeating an action.`,
      instruction,
      'When verified, first call update_goal({ status: "complete", summary, evidence }), then give the requested final reply. This internal status call applies even when the answer needs no other tools. Use evidence: ["self"] only if you verified a text-only result without other tools or sources.',
    ].filter(Boolean).join("\n");
  }

  function completionProblem(evidence: string[]): string | undefined {
    if (!evidence.length) return 'Completion requires evidence. Cite a current-task result, or use ["self"] for a text-only self-check.';
    const pending = openReceipts();
    if (pending.length) return `Browser receipts are still pending: ${pending.slice(-EVIDENCE_LIMIT).join(", ")}. Use query_receipt with the original request IDs.`;
    if (evidence.length === 1 && evidence[0] === "self") {
      if (receipts.size || toolResults.size || references.size || files.size) return "Cite the task's browser, file, tool or page-reference results instead of self-checking.";
      return;
    }
    const missing = evidence.find((ref) => !validEvidence(ref));
    if (missing !== undefined) return `Evidence is not verified for this task: ${JSON.stringify(missing)}. Cite a successful result or check the original receipt and current page.`;
    if ([...receipts.values()].includes("ok") && !evidence.some((ref) => ref.startsWith("browser:"))) return "Cite a successful browser receipt for the browser work you verified.";
    const hasDeliverable = evidence.some((ref) => ref.startsWith("file:") && deliverables.has(resolve(options.cwd, ref.slice(5))));
    if (!hasDeliverable && [...deliverables].some(fileObservation)) return "Cite the delivered file you verified.";
  }

  const extension: ExtensionFactory = (pi) => {
    pi.registerTool({
      name: GOAL_TOOL,
      label: "Update goal",
      description: "Record progress, completion with evidence, or a specific obstacle for the active goal.",
      exposure: "model-only",
      executionMode: "sequential",
      parameters: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["in_progress", "complete", "blocked"] },
          summary: { type: "string", minLength: 1, maxLength: 1200, description: "What was verified or the specific obstacle." },
          evidence: { type: "array", maxItems: EVIDENCE_LIMIT, items: { type: "string", minLength: 1, maxLength: EVIDENCE_REF_LIMIT }, description: 'Use browser:<request_id>, file:<path>, tool:<call_id>, or reference:<number> from this task. Use ["self"] only for text-only self-checks. Required for complete.' },
          next_step: { type: "string", maxLength: PROGRESS_LIMIT, description: "The next concrete action or unmet requirement for in_progress." },
        },
        required: ["status", "summary"],
      },
      async execute(_id, raw, signal) {
        const input = raw as { status?: unknown; summary?: unknown; evidence?: unknown; next_step?: unknown };
        const summary = typeof input.summary === "string" ? input.summary.trim() : "";
        if (!state.goal || state.goal.status !== "active" || signal?.aborted) {
          return { content: [{ type: "text" as const, text: "No goal is active for this task." }], details: {} };
        }
        candidate = undefined;
        const reject = (message: string): never => { runRejection = message; throw new Error(message); };
        if (!summary) reject("Explain what was checked or name the specific obstacle in summary.");
        const evidence = Array.isArray(input.evidence) ? [...new Set(input.evidence.map((value: string) => value.trim()))] : [];
        runRejection = "";
        if (input.status === "complete") {
          if (mixedToolResponse) reject("Report completion on its own after checking the latest tool results.");
          const problem = completionProblem(evidence);
          if (problem) reject(problem);
          candidate = { summary, evidence };
          return { content: [{ type: "text" as const, text: "Completion evidence accepted. Give the final reply without further tool work." }], details: {} };
        }
        const missing = evidence.find((ref) => !validEvidence(ref));
        if (missing !== undefined) reject(`Evidence is not verified for this task: ${JSON.stringify(missing)}.`);
        if (input.status === "in_progress") {
          const nextStep = typeof input.next_step === "string" ? input.next_step.trim() : "";
          progress = { summary: summary.slice(0, PROGRESS_LIMIT), evidence, ...(nextStep ? { nextStep } : {}) };
          runObstacle = undefined;
          return { content: [{ type: "text" as const, text: "Progress recorded. Continue with the remaining work." }], details: {} };
        }
        // The last obstacle reported in this run is counted once, at settlement.
        runObstacle = summary;
        const streak = streakWith(runObstacle);
        const guidance = streak >= GOAL_BLOCKED_STREAK
          ? "If this remains the reported obstacle, the goal stops when this run ends."
          : "Try another route before reporting the same obstacle again.";
        const text = `Obstacle recorded for this run (${streak} of ${GOAL_BLOCKED_STREAK} consecutive runs). ${guidance}`;
        return { content: [{ type: "text" as const, text }], details: {} };
      },
    });

    // A completion report in a tool batch cannot account for that batch's results, whichever
    // tool executes first. Inspect the finalized response before pi starts executing its calls.
    pi.on("message_end", ({ message }) => {
      if (state.goal?.status !== "active" || message.role !== "assistant") return;
      mixedToolResponse = message.content.filter((part) => part.type === "toolCall").length > 1;
    });

    pi.on("tool_call", ({ toolName }) => {
      if (!candidate || STATE_TOOLS.has(toolName)) return;
      candidate = undefined;
      runRejection = "Check the latest tool results before reporting completion again.";
    });
    pi.on("message_start", ({ message }) => {
      if (message.role === "user" && candidate) {
        candidate = undefined;
        runRejection = "Check the user's new instructions before reporting completion again.";
      }
    });

    pi.on("tool_result", (result) => {
      if (state.goal?.status !== "active" || result.isError || STATE_TOOLS.has(result.toolName) || result.toolName === "codemode") return;
      if (result.toolName === BROWSER_JS_TOOL) {
        const details = result.details as { sourceRead?: boolean; status?: ReplReceipt["status"] } | undefined;
        const observedPage = result.input.action === "read_source" && details?.sourceRead;
        const observedTabs = result.input.action === "list_tabs" && details?.status === "ok";
        if (!observedPage && !observedTabs) return;
      }
      const output = result.content.map((part) => part.type === "text" ? part.text : part.data).join("\n");
      if (!output.trim()) return;
      const path = result.input.path;
      const file = typeof path === "string" && ["read", "write", "edit"].includes(result.toolName) ? fileObservation(path) : undefined;
      if (file) noteFile(file, result.toolName === "write");
      toolResults.add(result.toolCallId);
      observe("tool", result.toolName, output);
      const verifiedFiles = file ? [file.path] : [];
      if (result.toolName === "bash" || result.toolName === "powershell") {
        for (const match of [...output.matchAll(/^Goal file:[ \t]+(.+)$/gm)].slice(-EVIDENCE_LIMIT)) {
          const checked = fileObservation(match[1]?.trim() ?? "");
          if (!checked) continue;
          noteFile(checked, false);
          verifiedFiles.push(checked.path);
        }
      }
      const refs = [`tool:${result.toolCallId}`, ...verifiedFiles.map((path) => `file:${path}`)];
      return { content: [...result.content, { type: "text", text: `Goal evidence references: ${JSON.stringify(refs)}` }], structuredContent: result.structuredContent };
    });

    // Retain the entries in the log for replay. Keep only the current goal's latest reminder in
    // model context, and restore it when compaction has removed the original and the reminder.
    pi.on("context", ({ messages }) => {
      const current = state.goal;
      const active = current?.status === "active";
      const latest = active
        ? messages.findLastIndex((message) => message.role === "custom" && message.customType === CONTINUATION && (message.details as { goalId?: string } | undefined)?.goalId === goalId)
        : -1;
      const kept = messages.filter((message, index) => message.role !== "custom" || message.customType !== CONTINUATION || index === latest);
      const containsObjective = active && latest < 0 && messages.some((message) => {
        if (message.role !== "user") return false;
        return typeof message.content === "string" ? message.content.startsWith(objective)
          : message.content.some((part) => part.type === "text" && part.text.startsWith(objective));
      });
      if (active && latest < 0 && !containsObjective) {
        kept.push({ role: "custom", customType: CONTINUATION, content: continuationContent(current.turns, "The goal context has been restored."), display: false, timestamp: Date.now() });
        return { messages: kept };
      }
      if (kept.length !== messages.length) return { messages: kept };
    });

    // pi runs this once the model stopped and no retry or compaction is pending. A continuation is a
    // session entry (so it is in the log and the model sees it) plus a request for one more run.
    pi.on("agent_before_settle", (boundary) => {
      const current = state.goal;
      if (!current || current.status !== "active") return;
      const turns = current.turns;
      if (boundary.outcome !== "completed") return end("unmarked", turns, "The last model run failed.");
      if (boundary.context.pendingMessages.length) return;
      if (candidate) {
        const problem = completionProblem(candidate.evidence);
        const finalReply = boundary.context.llmMessages.findLast((message) => message.role === "assistant");
        const hasReply = finalReply?.stopReason === "stop" && finalReply.content.some((part) => part.type === "text" && part.text.trim());
        if (!problem && hasReply) return end("complete", turns, candidate.summary, candidate.evidence);
        runRejection = problem ?? "The final reply was missing or cut off. Give the requested result and report completion again.";
        candidate = undefined;
      }
      const obstacle = runObstacle;
      runObstacle = undefined;
      blockedStreak = obstacle === undefined ? 0 : streakWith(obstacle);
      previousRunObstacle = obstacle;
      if (blockedStreak >= GOAL_BLOCKED_STREAK) return end("blocked", turns, obstacle);
      if (turns >= maxTurns) return end("budget", turns, `Turn budget of ${maxTurns} reached.`);
      const pending = openReceipts();
      idleRuns = runChanged || obstacle ? 0 : idleRuns + 1;
      if (idleRuns >= GOAL_IDLE_RUNS && !pending.length) return end("stalled", turns, progress?.nextStep ?? (runRejection || undefined));
      const tail = obstacle !== undefined
        ? `You reported this obstacle: ${obstacle}. Try a different route; reporting the same obstacle for ${GOAL_BLOCKED_STREAK} consecutive runs stops the goal.`
        : runRejection ? `The last goal update was rejected: ${runRejection}` : "Take the next concrete step, or record completion if the last reply already satisfies the goal.";
      const content = continuationContent(turns + 1, tail);
      runChanged = false;
      runRejection = "";
      set({ ...current, turns: turns + 1 });
      return { entries: [...boundary.entries, { type: "custom_message", customType: CONTINUATION, content, display: false, details: { goalId } }], continue: true };
    });
  };

  return {
    extension,
    start(text, budget, taskDir) {
      goalId = randomUUID();
      objective = text;
      artifactDir = taskDir ? join(taskDir, "browser-artifacts") : undefined;
      maxTurns = budget;
      runObstacle = undefined;
      previousRunObstacle = undefined;
      blockedStreak = 0;
      idleRuns = 0;
      runChanged = false;
      mixedToolResponse = false;
      runRejection = "";
      candidate = undefined;
      progress = undefined;
      receipts.clear();
      observed.clear();
      files.clear();
      deliverables.clear();
      toolResults.clear();
      references.clear();
      set({ status: "active", turns: 1, maxTurns });
    },
    recordBrowserReceipt(receipt) {
      if (state.goal?.status !== "active") return;
      const id = receipt.request_id;
      const status = receipt.status === "ok" && receipt.issues.some((issue) => issue.code === "TARGET_NOT_READY" || issue.severity === "error") ? "needs-review" : receipt.status;
      const previous = receipts.get(id);
      if (previous === status) return;
      receipts.set(id, status);
      if (status !== "ok" && status !== "queued" && status !== "running") {
        observe("browser-status", status, receipt.outcome.url, receipt.issues.map((issue) => issue.code), "message" in receipt ? receipt.message : undefined);
      }
      if (status !== "ok" || receipt.status !== "ok") return;
      const outcome = receipt.outcome;
      observe("browser", outcome.url, outcome.urlChanged, outcome.openedPages, outcome.closedPages, outcome.pageRoles, receipt.value ?? null, receipt.image?.data ?? null);
      const value = receipt.value;
      const artifact = typeof value === "string" ? value : value && typeof value === "object" && !Array.isArray(value) ? value.path : undefined;
      if (artifactDir && typeof artifact === "string" && isAbsolute(artifact) && withinWorkspace(artifactDir, artifact)) recordFile(artifact);
    },
    recordFile,
    recordReference(index) {
      if (state.goal?.status !== "active") return;
      references.add(String(index));
      observe("reference", index);
    },
    handoff(reason) {
      if (state.goal?.status === "active") end("handoff", state.goal.turns, reason);
    },
    stop(reason) {
      // The outcome records why for the task record; no event, see the interface comment.
      if (state.goal?.status === "active") state.goal = { status: "unmarked", turns: state.goal.turns, maxTurns, reason };
      candidate = undefined;
    },
    outcome: () => {
      const goal = state.goal;
      return goal && goal.status !== "active" ? { ...goal, status: goal.status } : null;
    },
    active: () => state.goal?.status === "active",
  };
}
