// What a script's return becomes inside a receipt: JSON with binary data replaced by a size marker,
// cut to its head and tail when it is still too long.

/** Longest serialized value a receipt carries as JSON; past it the receipt carries cut text instead. */
export const RECEIPT_VALUE_LIMIT = 100_000;
/** Characters kept from the start of a cut value: the fields a receipt is read by come first. */
const HEAD_CHARS = 60_000;
/** Characters kept from the end, leaving room for the note that says how much was omitted. */
const TAIL_CHARS = RECEIPT_VALUE_LIMIT - HEAD_CHARS - 1_000;
/** What a binary value inside a receipt becomes in place of its bytes. */
const BINARY_NOTE = "binary data omitted; return the buffer itself (for example await page.screenshot()) to hand it over";

/** Binary data of any realm: a script's own `ArrayBuffer` comes from the REPL's vm context, so
 * `instanceof` cannot see it, while views (typed arrays, DataView, Buffer) carry the slot that
 * `ArrayBuffer.isView` checks. */
function isBinary(value: unknown): value is { byteLength: number } {
  if (value === null || typeof value !== "object") return false;
  if (ArrayBuffer.isView(value)) return true;
  const tag = Object.prototype.toString.call(value);
  return tag === "[object ArrayBuffer]" || tag === "[object SharedArrayBuffer]";
}

/** The shape `Buffer.prototype.toJSON` leaves behind. A replacer runs after `toJSON`, so a buffer
 * reaches it as its byte array, whose length is the size the marker reports. */
function isSerializedBuffer(value: unknown): value is { type: "Buffer"; data: unknown[] } {
  return typeof value === "object" && value !== null
    && (value as { type?: unknown }).type === "Buffer" && Array.isArray((value as { data?: unknown }).data);
}

function marker(bytes: number): { type: "Buffer"; bytes: number; note: string } {
  return { type: "Buffer", bytes, note: BINARY_NOTE };
}

/** Serializes a script's return for a receipt, replacing binary data with a size marker so a buffer
 * nested in a returned object cannot turn into a hundred thousand numbers. Nothing is copied: a
 * value's own `toJSON`, internal slots and private fields behave exactly as JSON.stringify treats
 * them, and the answer is undefined for a value JSON cannot serialize (undefined, a function, a
 * symbol) while a cycle throws, exactly like JSON.stringify. An accessor is read once, as
 * JSON.stringify reads it. */
export function serializeReceiptValue(value: unknown): string | undefined {
  return JSON.stringify(value, (_key: string, serialized: unknown) => {
    if (isBinary(serialized)) return marker(serialized.byteLength);
    if (isSerializedBuffer(serialized)) return marker(serialized.data.length);
    return serialized;
  });
}

/** Cuts a serialized value that is over the limit to its head and tail, naming what was omitted in
 * between. The head carries the fields a receipt is read by and the tail its outcome, so neither
 * end of a long value is lost; a cut never splits a surrogate pair. */
export function truncateReceiptText(serialized: string): string {
  if (serialized.length <= RECEIPT_VALUE_LIMIT) return serialized;
  let head = serialized.slice(0, HEAD_CHARS);
  if (/[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1);
  let tail = serialized.slice(-TAIL_CHARS);
  if (/^[\uDC00-\uDFFF]/.test(tail)) tail = tail.slice(1);
  const omitted = serialized.length - head.length - tail.length;
  return `${head}\n…[${omitted} characters omitted; return only the required fields.]…\n${tail}`;
}
