// Receipt values: binary data inside a script's return becomes a size marker instead of its bytes,
// and an oversized value keeps its head and tail. Run: pnpm test

import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";
import vm from "node:vm";

register("./ts-resolve.mjs", import.meta.url);

const { RECEIPT_VALUE_LIMIT, serializeReceiptValue, truncateReceiptText } = await import("../packages/agent-core/src/repl-value.ts");

test("a value without binary data serializes exactly as JSON.stringify does", () => {
  const value = { text: "draft", n: 1, list: [1, "two", null, true], nested: { when: new Date(0), missing: undefined, fn() {} } };
  assert.equal(serializeReceiptValue(value), JSON.stringify(value));
  assert.equal(serializeReceiptValue("plain"), JSON.stringify("plain"));
  assert.equal(serializeReceiptValue(null), "null");
  assert.equal(serializeReceiptValue(undefined), undefined);
  assert.equal(serializeReceiptValue(() => {}), undefined);
});

test("a buffer nested in a returned object becomes a size marker instead of a wall of numbers", () => {
  const serialized = serializeReceiptValue({ text: "draft", mentions: 5, screenshot: Buffer.alloc(120_000, 7) });
  assert.ok(serialized.length < 1_000, `the receipt stays small (${serialized.length} characters)`);
  const value = JSON.parse(serialized);
  assert.equal(value.text, "draft");
  assert.equal(value.mentions, 5);
  assert.equal(value.screenshot.type, "Buffer");
  assert.equal(value.screenshot.bytes, 120_000);
  assert.match(value.screenshot.note, /return the buffer itself/);
  assert.ok(!serialized.includes("7,7,7"), "no byte of the buffer reaches the receipt");
});

test("every binary shape is replaced, at any depth, inside arrays too", () => {
  const value = {
    list: [new Uint8Array([1, 2, 3]), { deep: new ArrayBuffer(8) }],
    view: new DataView(new ArrayBuffer(4)),
    floats: new Float64Array(2),
  };
  const parsed = JSON.parse(serializeReceiptValue(value));
  assert.equal(parsed.list[0].bytes, 3);
  assert.equal(parsed.list[1].deep.type, "Buffer");
  assert.equal(parsed.list[1].deep.bytes, 8);
  assert.equal(parsed.view.bytes, 4);
  assert.equal(parsed.floats.bytes, 16);
});

test("binary data of another realm is replaced too: a script's ArrayBuffer comes from the REPL's vm context", () => {
  const foreign = vm.runInNewContext("({ ab: new ArrayBuffer(64), u8: new Uint8Array([1, 2, 3]), view: new DataView(new ArrayBuffer(4)), sab: new SharedArrayBuffer(8) })");
  const parsed = JSON.parse(serializeReceiptValue({ fromScript: foreign }));
  assert.deepEqual([parsed.fromScript.ab.bytes, parsed.fromScript.u8.bytes, parsed.fromScript.view.bytes, parsed.fromScript.sab.bytes], [64, 3, 4, 8]);
});

test("a shared reference is not a cycle, and a cycle still fails the way JSON.stringify fails", () => {
  const shared = { x: 1 };
  assert.equal(serializeReceiptValue({ a: shared, b: shared }), '{"a":{"x":1},"b":{"x":1}}');
  const cyclic = { name: "loop", shot: Buffer.from("x") };
  cyclic.self = cyclic;
  assert.throws(() => serializeReceiptValue(cyclic), TypeError);
});

test("a toJSON the value carries still runs: private fields, internal slots and binary it returns", () => {
  class Money {
    #cents;
    constructor(cents) {
      this.#cents = cents;
      this.raw = Buffer.from("x");
    }
    toJSON() {
      return { amount: this.#cents / 100, receipt: Buffer.alloc(1000) };
    }
  }
  const parsed = JSON.parse(serializeReceiptValue({ price: new Money(5), when: Object.assign(new Date(0), { raw: Buffer.from("x") }) }));
  assert.equal(parsed.price.amount, 0.05, "a private field the toJSON reads is intact");
  assert.equal(parsed.price.receipt.bytes, 1000, "binary a toJSON returns is replaced as well");
  assert.equal(parsed.when, "1970-01-01T00:00:00.000Z", "a value with internal slots serializes as JSON.stringify serializes it");
});

test("a buffer behind an accessor is read once, and a value that already looks serialized is a marker too", () => {
  let reads = 0;
  const parsed = JSON.parse(serializeReceiptValue({ get shot() { reads += 1; return Buffer.alloc(4); } }));
  assert.equal(parsed.shot.bytes, 4);
  assert.equal(reads, 1, "the accessor is read once, as JSON.stringify reads it");
  const fake = JSON.parse(serializeReceiptValue({ payload: { type: "Buffer", data: [1, 2, 3] } }));
  assert.equal(fake.payload.bytes, 3, "a value shaped like a serialized buffer reports its size");
  assert.match(fake.payload.note, /return the buffer itself/);
});

test("a deeply nested value serializes as far as JSON.stringify does", () => {
  // How deep JSON.stringify gets depends on the stack the platform gives the main thread, so the
  // depth has to stay far below every platform's limit: 5000 fits on macOS and overflows on the
  // Linux runner.
  let deep = { end: true };
  for (let i = 0; i < 1000; i++) deep = { next: deep };
  assert.equal(serializeReceiptValue(deep), JSON.stringify(deep));
  // Far past every platform's limit: the two must agree, whether that is a text or a throw.
  let tooDeep = { end: true };
  for (let i = 0; i < 200_000; i++) tooDeep = { next: tooDeep };
  const outcome = (serialize) => {
    try { return { text: serialize() }; } catch (error) { return { error: error.constructor.name }; }
  };
  assert.deepEqual(outcome(() => serializeReceiptValue(tooDeep)), outcome(() => JSON.stringify(tooDeep)),
    "past the stack the two agree instead of one returning something shorter");
});

test("an oversized value keeps its head and tail and names what was omitted", () => {
  const serialized = JSON.stringify({ head: "H", body: "x".repeat(RECEIPT_VALUE_LIMIT), tail: "T" });
  const cut = truncateReceiptText(serialized);
  assert.ok(cut.length <= RECEIPT_VALUE_LIMIT, `the cut text stays within the limit (${cut.length})`);
  assert.ok(cut.startsWith('{"head":"H"'), "the fields a receipt is read by survive");
  assert.ok(cut.endsWith('"tail":"T"}'), "the outcome at the end survives");
  assert.match(cut, /\d+ characters omitted; return only the required fields/);
  assert.equal(truncateReceiptText('{"a":1}'), '{"a":1}', "a value within the limit is untouched");
});

test("a cut never splits a surrogate pair", () => {
  const serialized = JSON.stringify({ head: "H", body: "😀".repeat(RECEIPT_VALUE_LIMIT), tail: "T" });
  const cut = truncateReceiptText(serialized);
  const [head, , tail] = cut.split("\n");
  assert.doesNotMatch(head, /[\uD800-\uDBFF]$/, "the head does not end on a lone high surrogate");
  assert.doesNotMatch(tail, /^[\uDC00-\uDFFF]/, "the tail does not start on a lone low surrogate");
  assert.ok(cut.includes("😀"), "the pairs themselves survive");
});
