// Goal mode (ADR 0029): a local-mode prompt keeps running until the model marks its goal complete
// or blocked, or the turn budget runs out. The loop is pi's own settle boundary: when the model
// stops with the goal still active, this extension appends one continuation message and asks pi for
// one more run. pi's agent loop itself is never changed.
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

/** How a goal stands: active, or the reason it stopped. `unmarked` means the run ended (a failed
 *  model call or a stop) while the goal was still active and the model had not reported anything. */
export type GoalStatus = "active" | "complete" | "blocked" | "budget" | "handoff" | "unmarked";

/** The goal's state while the conversation owns it; `active` is a state too. */
interface GoalState {
  status: GoalStatus;
  /** Model runs the goal took so far, the user's own prompt included. */
  turns: number;
  maxTurns: number;
  reason?: string;
}

/** How a goal ended, as the task record keeps it. */
export type GoalOutcome = Omit<GoalState, "status"> & { status: Exclude<GoalStatus, "active"> };

/** Progress of the goal behind one prompt, for the panel's goal row. */
export interface GoalEvent {
  kind: "goal";
  status: GoalStatus;
  turns: number;
  maxTurns: number;
  reason?: string;
}

export const GOAL_TOOL = "update_goal";
/** Most model runs one goal may take before `start` brings the host's budget; the host owns the value. */
const DEFAULT_MAX_TURNS = 8;
/** Consecutive `blocked` reports with which the goal stops instead of continuing. One report may be
 *  a wrong turn; the continuation asks for another route first. */
export const GOAL_BLOCKED_STREAK = 3;
/** Longest form of the user's request that is restated in every continuation message. */
const OBJECTIVE_LIMIT = 2_000;

const GOAL_RULES = [
  "Goal mode is on for this task: your message is the goal, and the task does not end when you stop writing.",
  "When you stop, the goal continues automatically for up to {maxTurns} model runs unless you call update_goal.",
  'Call update_goal({ status: "complete", summary }) only after you have checked the outcome against page or tool evidence, and say what you checked in the summary.',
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
  start(objective: string, maxTurns: number): void;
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
export function createGoalMode(options: { onEvent(event: GoalEvent): void }): GoalMode {
  // Assigned only through `set`: a direct assignment would narrow the property for every closure
  // created below it, and each closure needs the full declared type.
  const state: { goal: GoalState | null } = { goal: null };
  const set = (next: GoalState | null): void => {
    state.goal = next;
  };
  let maxTurns = DEFAULT_MAX_TURNS;
  let objective = "";
  let called = false;
  let blockedStreak = 0;
  let blockedReason: string | undefined;

  const event = (): GoalEvent => ({ kind: "goal", status: state.goal?.status ?? "active", turns: state.goal?.turns ?? 0, maxTurns, ...(state.goal?.reason ? { reason: state.goal.reason } : {}) });

  const end = (status: Exclude<GoalStatus, "active">, turns: number, reason?: string) => {
    set({ status, turns, maxTurns, ...(reason ? { reason } : {}) });
    options.onEvent(event());
  };

  const extension: ExtensionFactory = (pi) => {
    pi.registerTool({
      name: GOAL_TOOL,
      label: "Update goal",
      description: "Reports on the active goal. `complete` ends the task, so call it only after checking the outcome against evidence; `blocked` reports an obstacle you cannot get past. Only available in goal mode.",
      parameters: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["complete", "blocked"] },
          summary: { type: "string", description: "What you checked for complete, or the exact obstacle for blocked." },
        },
        required: ["status", "summary"],
      },
      async execute(_id, raw) {
        const input = raw as { status?: unknown; summary?: unknown };
        const summary = typeof input.summary === "string" ? input.summary.trim() : "";
        if (!state.goal || state.goal.status !== "active") {
          return { content: [{ type: "text" as const, text: "No goal is active for this task." }], details: {} };
        }
        called = true;
        if (input.status === "complete") {
          set({ status: "complete", turns: state.goal.turns, maxTurns, ...(summary ? { reason: summary } : {}) });
          options.onEvent(event());
          return { content: [{ type: "text" as const, text: "Goal recorded as complete. Reply with a short summary; the task ends with it." }], details: {} };
        }
        // The same obstacle twice in a row counts towards the streak; a new one starts it over.
        const obstacle = summary || blockedReason || "obstacle not described";
        blockedStreak = obstacle === blockedReason ? blockedStreak + 1 : 1;
        blockedReason = obstacle;
        const text = `Blocked report ${blockedStreak} of ${GOAL_BLOCKED_STREAK} recorded. ${blockedStreak >= GOAL_BLOCKED_STREAK ? "The goal stops after you reply." : "Try another route before reporting the same obstacle again."}`;
        return { content: [{ type: "text" as const, text }], details: {} };
      },
    });

    // pi runs this once the model stopped and no retry or compaction is pending. A continuation is a
    // session entry (so it is in the log and the model sees it) plus a request for one more run.
    pi.on("agent_before_settle", (boundary) => {
      const current = state.goal;
      if (!current || current.status !== "active") return;
      const turns = current.turns;
      if (boundary.outcome !== "completed") return end("unmarked", turns, "The last model run failed.");
      if (blockedStreak >= GOAL_BLOCKED_STREAK) return end("blocked", turns, blockedReason);
      if (turns >= maxTurns) return end("budget", turns, `Turn budget of ${maxTurns} reached.`);
      set({ ...current, turns: turns + 1 });
      const tail = called
        ? `You reported this obstacle: ${blockedReason ?? "unknown"}. Try a different route; reporting the same obstacle again stops the goal.`
        : "You stopped without calling update_goal.";
      called = false;
      const content = [
        `(Goal mode, run ${turns + 1} of ${maxTurns}. The goal is still active.)`,
        `Goal: ${objective.slice(0, OBJECTIVE_LIMIT)}`,
        tail,
        'Continue until the goal is met, then call update_goal({ status: "complete", summary }); call update_goal({ status: "blocked", summary }) if you cannot.',
      ].join("\n");
      options.onEvent(event());
      return { entries: [...boundary.entries, { type: "custom_message", customType: "goal-continuation", content, display: false }], continue: true };
    });
  };

  return {
    extension,
    start(text, budget) {
      objective = text;
      maxTurns = budget;
      set({ status: "active", turns: 1, maxTurns });
      called = false;
      blockedStreak = 0;
      blockedReason = undefined;
      options.onEvent(event());
    },
    handoff(reason) {
      if (state.goal?.status === "active") end("handoff", state.goal.turns, reason);
    },
    stop(reason) {
      // The outcome records why for the task record; no event, see the interface comment.
      if (state.goal?.status === "active") set({ status: "unmarked", turns: state.goal.turns, maxTurns, reason });
    },
    outcome: () => {
      const goal = state.goal;
      return goal && goal.status !== "active" ? { ...goal, status: goal.status } : null;
    },
    active: () => state.goal?.status === "active",
  };
}
