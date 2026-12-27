import type { Page } from "@pibrowser/browser-adapter";

// Tab inventory is metadata only: a stalled title() (page teardown, busy renderer) must degrade to an
// empty title. It runs on the REPL queue, which serializes every later browser call, so one hung page
// could otherwise stall a whole task (observed 93.8s in the 2026-12-11 evaluation, case c29).
const TAB_TITLE_TIMEOUT_MS = 5_000;

/** Resolves a page title, or "" when the title fetch stalls past the deadline or fails. */
export function tabTitle(open: Page, timeoutMs: number = TAB_TITLE_TIMEOUT_MS): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    open.title().catch(() => ""), // past the deadline the original promise stays pending until page teardown; bounded, acceptable
    new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve(""), timeoutMs);
      timer.unref();
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
