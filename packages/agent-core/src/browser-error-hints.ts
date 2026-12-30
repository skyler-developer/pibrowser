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
  if (/\b(?:location|window|document|navigator|localStorage|sessionStorage|alert) is not defined\b/.test(message)) {
    return `This script runs in the task's Node REPL, not inside the page. Read page globals with page.evaluate(() => ...) (for example page.evaluate(() => location.href)), or use Playwright locators.`;
  }
  if (/\.url\.\w+ is not a function\b/.test(message)) {
    return `Page.url is a method, not a string property. Call page.url() (or p.url() for a page from pages()), then inspect the returned string.`;
  }
  const shadowed = message.match(/Cannot access '(browser|context|page|pages|tabList|claimTab|fetchPage|usePage|artifactPath|writeArtifact|assert|expect|reportIssue|agentLabel|setPageRole|settleToOriginal)' before initialization/);
  if (shadowed) {
    return `A local variable shadows the injected \`${shadowed[1]}\` helper. Rename the local variable so injected helpers stay available.`;
  }
  if (/(?:browserContext|context)\.(?:cookies|storageState)\b|\bStorage\.(?:getCookies|getStorageKey|getUsageAndQuota)\b/.test(message)) {
    return `Cookies and storage cannot be read from a task: the browser root answers only Target commands, so context.cookies() and context.storageState() always fail. Check the signed-in state from the page instead (a visible account name or avatar, or a fetchPage request that only succeeds when signed in).`;
  }
  if (/usePage expects a Page returned by pages\(\)/.test(message)) {
    return `usePage(page) takes a Page object from pages() or context.newPage(); a tab id, a locator or an element is not a page. To work on the tab the user sent the turn from, use scope: 'source' instead.`;
  }
  if (/This is the original tab; use scope 'source' to work on it/.test(message)) {
    return `That is the tab the user sent this turn from, and claimTab cannot lend it. Send this run with scope: 'source' to act on it instead.`;
  }
  if (/strict mode violation/i.test(message)) {
    return `The locator matched more than one element. Narrow it with a role/text locator or .first(), and inspect the page before retrying a mutation.`;
  }
  if (/element is not enabled\b/i.test(message)) {
    return `The control is disabled (a disabled attribute or aria-disabled="true"), so Playwright kept waiting for it to become enabled until the timeout. Its reason is often the text the control's aria-describedby or title points to; the Element line above shows them when they could be read. Wait for the control to become enabled, or report the reason to the user instead of forcing the click.`;
  }
  if (/element is not visible\b/i.test(message)) {
    return `The element exists but is hidden (display: none, visibility: hidden or a zero-size box), so Playwright kept waiting for it to become visible until the timeout. It may sit inside a closed menu, tab or accordion, or appear after a hover or a loading state; open that first or wait for it. The Element line above shows how the page hides it when it could be read.`;
  }
  if (/intercepts pointer events/i.test(message)) {
    return `Another element covers the target (an overlay, a cookie banner, a sticky header or a loading mask), which blocks the action. The call log names the covering element: dismiss it or wait for it to go instead of forcing the action.`;
  }
  if (/\bscreenshot: Timeout \d+ms exceeded/i.test(message)) {
    return `The capture ran out of time: a heavy page can take many seconds to render. Pass a longer timeout on the same call (for example await page.screenshot({ timeout: 60000 })) or verify from the DOM instead of repeating the same call.`;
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
