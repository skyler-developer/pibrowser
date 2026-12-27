// Abort-signal helpers for adapters that serve tool calls from more than one source.

/** One signal that aborts as soon as any of the given ones does; undefined when there is none. */
export function combineSignals(...signals: (AbortSignal | undefined)[]): AbortSignal | undefined {
  const list = signals.filter((signal): signal is AbortSignal => signal !== undefined);
  if (list.length === 0) return undefined;
  if (list.length === 1) return list[0];
  return AbortSignal.any(list);
}
