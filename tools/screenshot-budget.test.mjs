// A page capture keeps Playwright's own budget instead of the task's 10s action default.
// Run: pnpm test

import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);

const { SCREENSHOT_TIMEOUT_MS, budgetScreenshots } = await import("../packages/agent-core/src/screenshot-budget.ts");

/** A fresh page class per test: pages of one connection share a prototype, and one pass covers them all. */
function pageClass() {
  return class {
    constructor() {
      this.calls = [];
    }
    async screenshot(options) {
      this.calls.push(options);
      return "image";
    }
    async click() {
      return "clicked";
    }
  };
}

test("a capture without a timeout gets the budget and keeps its other options", async () => {
  const Page = pageClass();
  const page = new Page();
  budgetScreenshots(page);
  await page.screenshot();
  await page.screenshot({ fullPage: true });
  assert.deepEqual(page.calls, [{ timeout: SCREENSHOT_TIMEOUT_MS }, { fullPage: true, timeout: SCREENSHOT_TIMEOUT_MS }]);
  assert.equal(SCREENSHOT_TIMEOUT_MS, 30_000, "the budget is Playwright's own default");
});

test("an explicit timeout wins, and a second pass does not wrap the method again", async () => {
  const Page = pageClass();
  const page = new Page();
  budgetScreenshots(page);
  budgetScreenshots(page);
  await page.screenshot({ timeout: 5_000 });
  await page.screenshot({ timeout: undefined });
  assert.deepEqual(page.calls, [{ timeout: 5_000 }, { timeout: SCREENSHOT_TIMEOUT_MS }]);
});

test("one pass covers every page of the connection and leaves other actions alone", async () => {
  const Page = pageClass();
  const first = new Page();
  const second = new Page();
  budgetScreenshots(first);
  await second.screenshot();
  await second.click();
  assert.deepEqual(second.calls, [{ timeout: SCREENSHOT_TIMEOUT_MS }]);
});

test("a page whose prototype has no screenshot is left alone", () => {
  assert.doesNotThrow(() => budgetScreenshots({ url: () => "about:blank" }));
});
