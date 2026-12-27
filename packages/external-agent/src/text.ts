// Small text helpers shared by the provider adapters: clipping and summarising tool payloads so a
// panel row never carries an unbounded string.

export function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

export function summarise(value: unknown, limit: number): string | undefined {
  if (value === undefined) return undefined;
  try {
    return clip(typeof value === "string" ? value : JSON.stringify(value) ?? String(value), limit);
  } catch {
    return clip(String(value), limit);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
