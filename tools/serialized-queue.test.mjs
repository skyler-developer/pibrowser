// SerializedQueue runs operations in submission order and never lets a failure break the chain:
// the operation after a rejected one still runs. Run with: pnpm test

import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);
const { SerializedQueue } = await import("../apps/desktop/src/main/serialized-queue.ts");

test("operations run in submission order", async () => {
  const queue = new SerializedQueue();
  const order = [];
  const slow = queue.run(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    order.push("slow");
  });
  const fast = queue.run(async () => { order.push("fast"); });
  await Promise.all([slow, fast]);
  assert.deepEqual(order, ["slow", "fast"]);
});

test("a rejection settles its own promise and the next operation still runs", async () => {
  const queue = new SerializedQueue();
  const ran = [];
  await assert.rejects(queue.run(async () => { throw new Error("boom"); }), /boom/);
  await queue.run(async () => { ran.push("after-failure"); });
  assert.deepEqual(ran, ["after-failure"]);
});

test("the operation's result is the promise's value", async () => {
  const queue = new SerializedQueue();
  assert.equal(await queue.run(async () => 42), 42);
});
