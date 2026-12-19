// Host-side correlation for CLI task frames: each outgoing frame gets its own call id so a late
// result from an interrupted or still-running call can never settle a newer one on the same task.

export class CliCallRegistry {
  private nextCallId = 1;
  private readonly pending = new Map<number, (result: unknown) => void>();

  /** Reserves a fresh call id to put on the outgoing agent frame. */
  allocate(): number {
    return this.nextCallId++;
  }

  /** Registers the waiter first, then sends the frame; a send failure removes the waiter again. */
  wait(callId: number, send: () => void): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.pending.set(callId, resolve);
      try {
        send();
      } catch (error) {
        this.pending.delete(callId);
        reject(error);
      }
    });
  }

  /** Resolves the waiter for this call id; unknown ids are ignored. */
  settle(callId: number, result: unknown): boolean {
    const resolve = this.pending.get(callId);
    if (!resolve) return false;
    this.pending.delete(callId);
    resolve(result);
    return true;
  }

  /** Resolves every pending waiter with the same terminal receipt and clears the map. */
  settleAll(result: unknown): void {
    const waiters = [...this.pending.values()];
    this.pending.clear();
    for (const resolve of waiters) resolve(result);
  }
}
