// One conversation, one window. Every window has its own agent process whose in-worker guards
// cannot see another window's tasks, so the shell records here which window holds each session
// file for as long as its agent process keeps the conversation in memory, and prompts from other
// windows are refused while the claim lasts (ADR 0020's file-backed conversations stay consistent).

export class ConversationClaims {
  /** Session file -> the claim key of the window whose agent process holds it. */
  private readonly owners = new Map<string, number>();

  owner(file: string): number | undefined {
    return this.owners.get(file);
  }

  /** Claims `file` for `window`:
   *
   * - `"new"` — the file was unclaimed, `window` holds it now;
   * - `"held"` — `window` already held it (re-prompting an open conversation is free);
   * - `"refused"` — another window holds it.
   *
   * Only a `"new"` claim needs unwinding on failure: a `"held"` one outlives this prompt, since
   * the window's agent process keeps the conversation in memory regardless of what the prompt did. */
  claim(file: string, window: number): "new" | "held" | "refused" {
    const owner = this.owners.get(file);
    if (owner !== undefined && owner !== window) return "refused";
    this.owners.set(file, window);
    return owner === undefined ? "new" : "held";
  }

  /** Lifts `window`'s claim on `file`; a claim another window holds is left alone. */
  release(file: string, window: number): void {
    if (this.owners.get(file) === window) this.owners.delete(file);
  }

  /** Lifts every claim of one window: its agent process exited, so it holds nothing any more. */
  releaseWindow(window: number): void {
    for (const [file, owner] of this.owners) if (owner === window) this.owners.delete(file);
  }
}
