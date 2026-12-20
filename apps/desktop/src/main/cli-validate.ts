// Input validation for the external Agent CLI control plane (ADR 0028), shell-side copy.
// The same rules live in @pibrowser/agent-core/cli for the CLI package; desktop duplicates the
// few lines rather than importing agent-core values, which the package boundary forbids.

/** Repeated tab:<id> claim values, e.g. ["tab:17", "tab:42"]. */
export function validateClaims(claims: unknown): string[] {
  if (claims === undefined) return [];
  if (!Array.isArray(claims) || !claims.every((claim) => typeof claim === "string" && /^tab:\d+$/.test(claim))) {
    throw new Error("Claims must be repeated tab:<id> values.");
  }
  return claims as string[];
}

/** Task name: non-empty, at most 200 characters, and never a bare `.` or `..` path segment. */
export function validateTaskName(task: unknown): string {
  if (typeof task !== "string" || !task.trim() || task.length > 200) throw new Error("Provide a task name of at most 200 characters.");
  if (task === "." || task === "..") throw new Error("A task name cannot be '.' or '..'.");
  return task;
}

/** Checks a `nodejs` frame's declared effect; an omitted effect keeps the older inference (a
 * request id marks a mutation). A declared mutation must carry a request id, the same rule the
 * task REPL enforces. */
export function validateEffect(effect: unknown, requestId: unknown): void {
  if (effect === undefined) return;
  if (effect !== "read" && effect !== "mutate") throw new Error("Declare effect as read or mutate.");
  if (effect === "mutate" && (typeof requestId !== "string" || requestId.length === 0)) {
    throw new Error("Mutating runs require an explicit request id (--request-id).");
  }
}
