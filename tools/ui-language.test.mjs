import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";
import { untranslated, untranslatedProductText } from "./ui-text-gate.mjs";

register("./ts-resolve.mjs", import.meta.url);
const { t: productText } = await import("../packages/plugin-sdk/src/product-ui.ts");

test("renderer UI text is written in both UI languages", () => {
  assert.deepEqual(untranslated(), []);
});

test("bundled product plugin UI text is written in both UI languages", () => {
  assert.deepEqual(untranslatedProductText(), []);
});

test("product plugins use one consistent fallback when an older host omits the language", () => {
  assert.equal(productText(undefined, "新标签页", "New Tab"), "新标签页");
  assert.equal(productText("zh", "新标签页", "New Tab"), "新标签页");
  assert.equal(productText("en", "新标签页", "New Tab"), "New Tab");
});
