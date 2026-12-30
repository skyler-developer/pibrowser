// A page capture has no selector to wait for: its time is rendering, so the task's 10s action
// default (chosen so a wrong selector fails in seconds) cuts off heavy pages that legitimately need
// longer. Captures keep Playwright's own 30s default unless the script passes its own timeout.

import type { Page } from "@pibrowser/browser-adapter";

/** The budget one page capture gets when the script names none. */
export const SCREENSHOT_TIMEOUT_MS = 30_000;

type ScreenshotOptions = { timeout?: number };
type Screenshot = (options?: ScreenshotOptions) => unknown;

/** Prototypes already budgeted: pages of one connection share theirs, so one pass covers them all. */
const budgeted = new WeakSet<object>();

/** Gives the pages of this connection the capture budget, once. An explicit timeout still wins. */
export function budgetScreenshots(page: Page): void {
  const prototype = Object.getPrototypeOf(page) as { screenshot?: Screenshot } | null;
  const original = prototype?.screenshot;
  if (!prototype || typeof original !== "function" || budgeted.has(prototype)) return;
  budgeted.add(prototype);
  prototype.screenshot = function (this: unknown, options?: ScreenshotOptions): unknown {
    if (options?.timeout !== undefined) return original.call(this, options);
    return original.call(this, { ...options, timeout: SCREENSHOT_TIMEOUT_MS });
  };
}
