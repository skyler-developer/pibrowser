// Placement of the image chip's hover preview: it stays inside the panel the chip belongs to, because
// the page view beside the panel is native and covers whatever the renderer draws there. Outside a
// panel it keeps an 8px margin to the viewport. Run with: pnpm test

import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);
const { placeChipPopup } = await import("../apps/desktop/src/renderer/src/chip-popup.ts");

const viewport = { width: 1400, height: 800 };
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });

test("a chip near the panel's left edge keeps the preview inside the panel", () => {
  // Sidebar from x=1040; the 256px preview centred on a chip at x=1050 would start at 922, under the page.
  const placed = placeChipPopup(rect(1050, 700, 40, 24), 256, 256, "above", rect(1040, 44, 360, 756), viewport);
  assert.equal(placed.left, 1048);
  assert.ok(placed.top < 700, "the draft preview sits above the composer chip");
});

test("a chip further in keeps the preview centred on it", () => {
  const placed = placeChipPopup(rect(1220, 700, 40, 24), 256, 256, "above", rect(1040, 44, 360, 756), viewport);
  assert.equal(placed.left, 1112);
});

test("outside a panel the preview keeps an 8px margin to the viewport", () => {
  assert.equal(placeChipPopup(rect(10, 700, 40, 24), 256, 256, "above", null, viewport).left, 8);
  assert.equal(placeChipPopup(rect(1380, 700, 40, 24), 256, 256, "above", null, viewport).left, 1136);
});

test("a preview with no room above moves below the chip", () => {
  assert.equal(placeChipPopup(rect(1200, 40, 40, 24), 256, 256, "above", rect(1040, 44, 360, 756), viewport).top, 72);
});
