// imageOnlyText serializes an image-only prompt's chips as @name each, matching segmentsMarkup
// (B-063, Tabbit parity). The legacy fixed placeholder stays in agent-entries.ts (pending t()
// migration). Run: pnpm test
import assert from "node:assert/strict";
import test from "node:test";
import { imageOnlyText } from "../apps/desktop/src/renderer/src/image-only-text.ts";

test("an empty chip list has no text", () => {
  assert.equal(imageOnlyText([]), "");
});

test("one chip serializes as its @name", () => {
  assert.equal(imageOnlyText(["image.png"]), "@image.png");
  assert.equal(imageOnlyText(["tabit-probe-red.png"]), "@tabit-probe-red.png");
});

test("several chips join with no separator, in order", () => {
  assert.equal(imageOnlyText(["a.png", "b.png"]), "@a.png@b.png");
  assert.equal(imageOnlyText(["截图 01.png", "截图 02.png", "截图 03.png"]), "@截图 01.png@截图 02.png@截图 03.png");
});

test("the serialized text is never the legacy fixed placeholder", () => {
  assert.notEqual(imageOnlyText(["image.png"]), "（只发送了图片）");
});
