// What a stored permission decision is keyed by. The shell remembers "allow-always" and "deny" per
// origin and permission kind (Chrome persists its own the same way), and the request that stores
// one and the answer that reads it must agree on the key.

import type { PermissionKind } from "../shared/ipc";

/** The keys one request's decision is stored under: one per kind the prompt named, or the raw
 * permission when the shell could not map it onto a kind. */
export function decisionKeys(kinds: readonly PermissionKind[], permission: string): string[] {
  return kinds.map((kind) => (kind === "other" ? permission : kind));
}
