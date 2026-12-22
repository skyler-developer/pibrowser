// Shell tooltip placement (renderer/tooltip-placement.ts): below the element first, then above, to the
// right and to the left, always inside the window. The tooltip is a native view over the page area, so
// the page does not restrict it. The state the shell sends to that view is validated on arrival
// (shared/ipc.ts). Run with: pnpm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";

register("./ts-resolve.mjs", import.meta.url);

const { placeTooltip, TOOLTIP_GAP } = await import("../apps/desktop/src/renderer/src/tooltip-placement.ts");
const { parseShellTooltipState, SHELL_TOOLTIP_MARGIN } = await import("../apps/desktop/src/shared/ipc.ts");

const viewport = { width: 1000, height: 700 };
const tip = { width: 120, height: 28 };

test("a control gets the tooltip below it, centred on the control, with the arrow under its centre", () => {
  const placed = placeTooltip({ left: 100, top: 30, width: 32, height: 32 }, tip, viewport);
  assert.deepEqual(placed, { side: "bottom", left: 56, top: 30 + 32 + TOOLTIP_GAP, arrow: 60 });
});

test("a control at the bottom of the window gets the tooltip above it", () => {
  const placed = placeTooltip({ left: 500, top: 650, width: 40, height: 40 }, tip, viewport);
  assert.equal(placed.side, "top");
  assert.equal(placed.top + 28, 650 - TOOLTIP_GAP);
});

test("a composer control prefers above and flips below if there is no room", () => {
  const anchor = { left: 100, top: 300, width: 32, height: 32 };
  assert.deepEqual(placeTooltip(anchor, tip, viewport, "top"), { side: "top", left: 56, top: 300 - TOOLTIP_GAP - tip.height, arrow: 60 });
  assert.equal(placeTooltip({ ...anchor, top: 20 }, tip, viewport, "top").side, "bottom");
});

test("a control between the window's top and bottom edges gets the tooltip to its right", () => {
  const placed = placeTooltip({ left: 8, top: 40, width: 32, height: 620 }, tip, viewport);
  assert.deepEqual(placed, { side: "right", left: 8 + 32 + TOOLTIP_GAP, top: 350 - 14, arrow: 14 });
});

test("a tooltip near a window edge shifts along its axis and the arrow follows the control", () => {
  const left = placeTooltip({ left: 10, top: 40, width: 20, height: 20 }, tip, viewport);
  assert.equal(left.left, 8);
  assert.equal(left.arrow, 12);
  const right = placeTooltip({ left: 970, top: 40, width: 20, height: 20 }, tip, viewport);
  assert.equal(right.left, 1000 - 8 - 120);
  // The arrow stops short of the tooltip's ends, so it no longer reaches the control.
  assert.equal(right.arrow, 120 - 12);
  assert.ok(right.left + right.arrow <= 980);
});

test("a tooltip larger than the window on every side has no place, so the native tooltip stays", () => {
  assert.equal(placeTooltip({ left: 500, top: 350, width: 40, height: 40 }, { width: 1200, height: 800 }, viewport), null);
});

const valid = { visit: 3, text: "设置", side: "bottom", arrow: 20, left: 10, top: 20, width: 47, height: 30 };

test("a tooltip state passes as sent and loses nothing", () => {
  assert.deepEqual(parseShellTooltipState(valid), valid);
  const withShortcut = { ...valid, shortcut: "⌥⌘E" };
  assert.deepEqual(parseShellTooltipState(withShortcut), withShortcut);
  assert.equal(SHELL_TOOLTIP_MARGIN > 0, true);
});

test("a tooltip state with a missing, non-finite or empty field is refused", () => {
  for (const broken of [null, "text", { ...valid, text: "  " }, { ...valid, shortcut: " " }, { ...valid, shortcut: 13 }, { ...valid, side: "over" }, { ...valid, width: 0 }, { ...valid, height: -1 }, { ...valid, left: Number.NaN }, { ...valid, arrow: "4" }, { ...valid, visit: undefined }]) {
    assert.equal(parseShellTooltipState(broken), null, JSON.stringify(broken));
  }
});
