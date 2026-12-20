// Serialized mutations: one promise chain per host class, shared here instead of hand-rolled in
// every store. Operations run in submission order; a failure never breaks the chain.
// Electron-free so node:test can drive it.

/** Runs operations one at a time in submission order. */
export class SerializedQueue {
  private tail: Promise<void> = Promise.resolve();

  /** Runs `operation` after every operation submitted before it. The returned promise settles with
   * the operation's own result or rejection; the chain swallows both and stays ready. */
  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation, operation);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}
