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

/** Task name: non-empty, at most 200 characters. */
export function validateTaskName(task: unknown): string {
  if (typeof task !== "string" || !task.trim() || task.length > 200) throw new Error("Provide a task name of at most 200 characters.");
  return task;
}
