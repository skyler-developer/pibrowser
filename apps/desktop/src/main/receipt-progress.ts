// What one browser receipt means for the task's outcome (ADR 0042). Pure, so the classification can
// be tested without the shell.

import type { AgentEvent } from "@pibrowser/agent-core";

export interface TaskProgress {
  handoff: boolean;
  companion: boolean;
  waitingForUser: boolean;
  review: boolean;
  warnings: boolean;
  goalMissed: boolean;
}

export type ReceiptEvent = Extract<AgentEvent, { kind: "browser-receipt" }>;

export function newTaskProgress(companion: boolean): TaskProgress {
  return { handoff: false, companion, waitingForUser: false, review: false, warnings: false, goalMissed: false };
}

/** Folds one receipt into a task's progress.
 *
 * A failed step of a read-only run does not downgrade the task: the observation never happened, so it
 * says nothing about what the task changed, and the step's own row still shows the failure. A mutating
 * run's failure, and a receipt that does not say what it declared (an older journal), still warn.
 * Issues are a different matter: they are what a finished run found, so they keep their weight
 * whatever the run declared. */
export function applyReceipt(progress: TaskProgress, event: ReceiptEvent): void {
  if (event.status === "uncertain") progress.review = true;
  if (event.status === "error" && event.effect !== "read") progress.warnings = true;
  const latestAction = event.issues.findLast(({ code }) => code === "WAITING_FOR_USER" || code === "USER_ACTION");
  if (latestAction && progress.companion) progress.waitingForUser = latestAction.code === "WAITING_FOR_USER";
  for (const issue of event.issues) {
    if (issue.code === "AUTHENTICATION_REQUIRED" || issue.code === "SITE_ACCESS_BLOCKED") progress.handoff = true;
    else if (issue.code === "TARGET_NOT_READY") progress.review = true;
    else progress.warnings = true;
  }
}
