import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";

register("./ts-resolve.mjs", import.meta.url);

const { taskPageCommand } = await import("../apps/desktop/src/main/task-page-cdp.ts");

test("an emulated viewport never resizes the task page's native view", () => {
  // Without dontSetVisibleSize, Chromium resizes the view past its bounds and the page paints over
  // neighbouring tabs and the shell's sidebar (observed with page.setViewportSize in local mode).
  const params = { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false };
  const sent = taskPageCommand("Emulation.setDeviceMetricsOverride", params);
  assert.equal(sent.dontSetVisibleSize, true);
  assert.equal(sent.width, 1400);
  assert.equal(sent.height, 900);
  assert.equal(sent.mobile, false);
  // The caller's object is not mutated: Playwright compares its own copy to decide whether to resend.
  assert.equal("dontSetVisibleSize" in params, false);
});

test("a host-set dontSetVisibleSize is kept, and a false one is still corrected", () => {
  assert.deepEqual(taskPageCommand("Emulation.setDeviceMetricsOverride", { width: 10, height: 10, dontSetVisibleSize: false }), { width: 10, height: 10, dontSetVisibleSize: true });
});

test("other page commands reach Chromium unchanged", () => {
  const params = { enabled: true };
  assert.equal(taskPageCommand("Emulation.setFocusEmulationEnabled", params), params);
  assert.equal(taskPageCommand("Page.captureScreenshot", { format: "png" }).format, "png");
  assert.equal(taskPageCommand("Emulation.clearDeviceMetricsOverride", {}).dontSetVisibleSize, undefined);
});

test("Emulation.setVisibleSize is refused: it would resize the native view the rewrite cannot correct", () => {
  // Playwright never sends setVisibleSize, so refusing it breaks no primitive; a model script
  // sending it directly gets the same viewport boundary as the rewritten metrics override.
  assert.throws(() => taskPageCommand("Emulation.setVisibleSize", { width: 1400, height: 900 }), /cannot resize the native view/);
});
