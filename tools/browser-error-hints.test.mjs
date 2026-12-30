// Guidance appended to common Playwright script failures in browser receipts. Run: pnpm test

import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);

const { BROWSER_ERROR_MESSAGE_LIMIT, browserErrorHint, withBrowserErrorHint } = await import("../packages/agent-core/src/browser-error-hints.ts");

test("a malformed CSS selector points to quoted attributes and role locators", () => {
  const message = 'page.click: Unexpected token "=" while parsing css selector "button[aria-label=Sign up]"';
  assert.match(browserErrorHint(message), /Quote attribute values/);
  const receipt = withBrowserErrorHint(message);
  assert.ok(receipt.startsWith(message));
  assert.match(receipt, /\nHint: .*getByRole/);
});

test("FrameLocator waitForTimeout explains the missing helper", () => {
  const message = "inner.waitForTimeout is not a function";
  assert.match(browserErrorHint(message), /FrameLocator objects have no waitForTimeout/);
  assert.match(withBrowserErrorHint(message), /page\.waitForTimeout/);
});

test("page globals used in the Node REPL point to page.evaluate", () => {
  assert.match(browserErrorHint("location is not defined"), /Node REPL/);
  assert.match(browserErrorHint("window is not defined"), /page\.evaluate/);
  assert.match(withBrowserErrorHint("document is not defined"), /page\.evaluate/);
});

test("Page.url property misuse points to the method", () => {
  assert.match(browserErrorHint("p.url.includes is not a function"), /is a method, not a string property/);
  assert.match(browserErrorHint("page.url.startsWith is not a function"), /page\.url\(\)/);
  assert.match(withBrowserErrorHint("p.url.includes is not a function"), /p\.url\(\)/);
});

test("shadowing an injected helper explains the TDZ error", () => {
  const message = "Cannot access 'pages' before initialization";
  assert.match(browserErrorHint(message), /shadows the injected `pages` helper/);
  assert.match(withBrowserErrorHint(message), /Rename the local variable/);
  assert.equal(browserErrorHint("Cannot access 'result' before initialization"), undefined, "ordinary TDZ errors stay unchanged");
});

test("locator timeouts and strict mode violations carry inspection guidance", () => {
  const timeout = "locator.click: Timeout 10000ms exceeded.\nCall log:\n  - waiting for locator('li', { hasText: 'Old webhook' })";
  assert.match(browserErrorHint(timeout), /not found or actionable in time/);
  assert.match(browserErrorHint("strict mode violation: locator('button') resolved to 3 elements"), /matched more than one element/);
});

test("actionability failures name their own cause instead of a missing element", () => {
  const disabled = [
    "locator.click: Timeout 10000ms exceeded.",
    "Call log:",
    "  - waiting for getByRole('button', { name: 'Ready for review', exact: true }).first()",
    "    - locator resolved to <button aria-disabled=\"true\" aria-describedby=\"_r_1k_\">…</button>",
    "  - attempting click action",
    "    19 × waiting for element to be visible, enabled and stable",
    "      - element is not enabled",
  ].join("\n");
  assert.match(browserErrorHint(disabled), /control is disabled/);
  assert.match(browserErrorHint(disabled), /aria-describedby or title/);
  assert.doesNotMatch(browserErrorHint(disabled), /not found or actionable/);
  for (const actionabilityHint of [disabled, "locator.click: Timeout 10000ms exceeded.\n  - element is not visible", "locator.click: Timeout 10000ms exceeded.\n  - <div> intercepts pointer events"]) {
    assert.doesNotMatch(browserErrorHint(actionabilityHint), /not sent/i, "a hint never claims whether input was dispatched");
  }
  assert.match(browserErrorHint("locator.hover: Timeout 10000ms exceeded.\n  - element is not visible"), /element exists but is hidden/);
  assert.match(browserErrorHint("locator.click: Timeout 10000ms exceeded.\n  - <div class=\"overlay\"> intercepts pointer events"), /Another element covers the target/);
  assert.match(browserErrorHint("locator.click: Timeout 10000ms exceeded.\n  - waiting for locator('#missing')"), /not found or actionable in time/);
});

test("unrecognized errors stay unchanged and every message respects the limit", () => {
  assert.equal(browserErrorHint("page.goto: net::ERR_CONNECTION_TIMED_OUT"), undefined);
  assert.equal(withBrowserErrorHint("short plain error"), "short plain error");
  const long = `page.click: Unexpected token "=" while parsing css selector "${"x".repeat(BROWSER_ERROR_MESSAGE_LIMIT)}"`;
  const receipt = withBrowserErrorHint(long);
  assert.ok(receipt.length <= BROWSER_ERROR_MESSAGE_LIMIT);
  assert.match(receipt, /Hint: CSS selector syntax is invalid/);
});

test("certificate errors point to the user, not to a retry (ADR 0036)", () => {
  const message = "page.goto: net::ERR_CERT_AUTHORITY_INVALID at https://self-signed.example/";
  assert.match(browserErrorHint(message), /certificate failed validation/);
  assert.match(withBrowserErrorHint(message), /仍要访问/);
});

test("a screenshot timeout points at a longer budget or the DOM, not at a repeat", () => {
  const message = "page.screenshot: Timeout 10000ms exceeded.\nCall log:\n  - taking page screenshot\n  - waiting for fonts to load...\n  - fonts loaded";
  assert.match(browserErrorHint(message), /longer timeout on the same call/);
  assert.match(browserErrorHint(message), /page\.screenshot\(\{ timeout: 60000 \}\)/);
  assert.match(browserErrorHint(message), /verify from the DOM/);
  assert.match(withBrowserErrorHint(message), /\nHint: The capture ran out of time/);
  assert.match(browserErrorHint("locator.screenshot: Timeout 10000ms exceeded."), /capture ran out of time/);
  assert.match(browserErrorHint("locator.click: Timeout 10000ms exceeded.\n  - waiting for locator('#missing')"), /not found or actionable in time/, "a locator timeout keeps its own guidance");
});

test("the blocked cookie and storage APIs point at the page instead", () => {
  const message = "browserContext.cookies: Protocol error (Storage.getCookies): CDP command unavailable at the task browser root: Storage.getCookies";
  assert.match(browserErrorHint(message), /Cookies and storage cannot be read from a task/);
  assert.match(browserErrorHint(message), /fetchPage/);
  assert.match(browserErrorHint("context.storageState: Protocol error (Storage.getCookies)"), /Cookies and storage/);
  assert.equal(browserErrorHint("page.goto: net::ERR_CONNECTION_TIMED_OUT"), undefined, "unrelated errors stay unchanged");
});

test("the page and scope guards say what to do instead", () => {
  const usePage = browserErrorHint("usePage expects a Page returned by pages().");
  assert.match(usePage, /Page object from pages\(\) or context\.newPage\(\)/);
  assert.match(usePage, /scope: 'source'/);
  const original = browserErrorHint("This is the original tab; use scope 'source' to work on it");
  assert.match(original, /scope: 'source'/);
  assert.doesNotMatch(original, /claim it/, "the refusal comes from claimTab itself, so the hint must not send the model back to it");
});
