// Turns common Playwright script failures into actionable guidance appended to the receipt message.
// The original error stays first so existing assertions and debugging keep working.

/** Longest error message a receipt carries; any appended hint stays inside this budget. */
export const BROWSER_ERROR_MESSAGE_LIMIT = 4000;

/** Guidance for one recognized failure pattern, or undefined for an unknown error. */
export function browserErrorHint(message: string): string | undefined {
  if (/while parsing (?:css )?selector|is not a valid selector|Unexpected token .*selector/i.test(message)) {
    return `CSS selector syntax is invalid. Quote attribute values inside the selector string (for example page.locator('button[aria-label="Sign up"]')) or use a role/text locator such as page.getByRole("button", { name: "Sign up" }).`;
  }
  if (/waitForTimeout is not a function/.test(message)) {
    return `Locator and FrameLocator objects have no waitForTimeout. Wait for a condition on the frame or locator (for example frame.getByText("...").waitFor()) or call page.waitForTimeout(...).`;
  }
  if (/strict mode violation/i.test(message)) {
    return `The locator matched more than one element. Narrow it with a role/text locator or .first(), and inspect the page before retrying a mutation.`;
  }
  if (/Timeout \d+ms exceeded/i.test(message) && /waiting for (?:locator|selector)|locator\.(?:click|fill|check|selectOption|waitFor)/i.test(message)) {
    return `The element was not found or actionable in time. Inspect the page first (locator count or visible text), prefer role/text locators, and quote attribute values in CSS selectors.`;
  }
  if (/net::ERR_CERT/i.test(message)) {
    return `The site's certificate failed validation and cannot be bypassed programmatically. Tell the user; they can choose 仍要访问 on the tab's error surface, after which the site loads.`;
  }
  return undefined;
}

/** Appends matching guidance to a script error while keeping the receipt message under the limit. */
export function withBrowserErrorHint(message: string): string {
  const hint = browserErrorHint(message);
  if (!hint) return message.slice(0, BROWSER_ERROR_MESSAGE_LIMIT);
  const suffix = `\nHint: ${hint}`;
  const base = message.slice(0, Math.max(0, BROWSER_ERROR_MESSAGE_LIMIT - suffix.length));
  return `${base}${suffix}`;
}
