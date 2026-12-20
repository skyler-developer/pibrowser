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

test("locator timeouts and strict mode violations carry inspection guidance", () => {
  const timeout = "locator.click: Timeout 10000ms exceeded.\nCall log:\n  - waiting for locator('li', { hasText: 'Old webhook' })";
  assert.match(browserErrorHint(timeout), /not found or actionable in time/);
  assert.match(browserErrorHint("strict mode violation: locator('button') resolved to 3 elements"), /matched more than one element/);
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
