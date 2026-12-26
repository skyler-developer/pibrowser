// The Element line of a failed locator action: what it reads from the page and where it goes in the
// message. These use no browser; the real read is covered by verify:external-cli. Run: pnpm test

import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

register("./ts-resolve.mjs", import.meta.url);

const {
  attachElementFacts,
  describeFailedAction,
  describeLocatorTarget,
  formatElementFacts,
  isActionabilityFailure,
  readElementFacts,
  rememberFailedAction,
} = await import("../packages/agent-core/src/browser-element-facts.ts");

const facts = {
  tag: "button",
  label: "",
  text: "Ready for review",
  disabled: false,
  ariaDisabled: "true",
  title: "",
  describedBy: "Author has reached the open pull request limit",
  hidden: false,
};

test("the Element line names the control, its blocking state and the text that explains it", () => {
  assert.equal(formatElementFacts(facts), '<button> "Ready for review" — aria-disabled="true" — description: "Author has reached the open pull request limit"');
  assert.equal(
    formatElementFacts({ ...facts, label: "Close", ariaDisabled: "", disabled: true, hidden: true, title: "Closes the PR", describedBy: "" }),
    '<button> "Close" — disabled, hidden — title: "Closes the PR"',
  );
  assert.equal(formatElementFacts({ ...facts, text: "", ariaDisabled: "", describedBy: "" }), "<button>");
});

test("the Element line follows the error headline, ahead of Playwright's call log", () => {
  const message = attachElementFacts("locator.click: Timeout 10000ms exceeded.\nCall log:\n  - element is not enabled", "<button> \"Save\"");
  assert.equal(message, 'locator.click: Timeout 10000ms exceeded.\nElement: <button> "Save"\nCall log:\n  - element is not enabled');
  assert.equal(attachElementFacts("boom", "x"), "boom\nElement: x");
});

test("only an actionability wait on a resolved element gets an Element line", () => {
  assert.equal(isActionabilityFailure("locator.click: Timeout 10000ms exceeded.\n  - element is not enabled"), true);
  assert.equal(isActionabilityFailure("locator.hover: Timeout 10000ms exceeded.\n  - element is not visible"), true);
  assert.equal(isActionabilityFailure("locator.click: Timeout 10000ms exceeded.\n  - waiting for locator('#missing')"), false);
  assert.equal(isActionabilityFailure("page.click: net::ERR_CERT_AUTHORITY_INVALID"), false);
});

/** The page globals readElementFacts touches, restored after the test; `described` maps ids to text. */
function pageGlobals(t, described = {}) {
  const previous = { getComputedStyle: globalThis.getComputedStyle, document: globalThis.document };
  t.after(() => {
    for (const name of ["getComputedStyle", "document"]) {
      if (previous[name] === undefined) delete globalThis[name];
      else globalThis[name] = previous[name];
    }
  });
  globalThis.getComputedStyle = () => ({ display: "block", visibility: "visible" });
  globalThis.document = { getElementById: (id) => (id in described ? { textContent: described[id] } : null) };
}

test("the page function reads the facts from the element and the nodes its aria-describedby names", () => {
  // Playwright ships only the function's source to the page: rebuild it in a bare context, so a
  // reference to anything in this module fails here instead of in a real run.
  const inPage = (element, described) => {
    const context = { element, getComputedStyle: () => ({ display: "block", visibility: "visible" }), document: { getElementById: (id) => (id in described ? { textContent: described[id] } : null) } };
    return runInNewContext(`(${readElementFacts.toString()})(element)`, context);
  };
  const element = {
    tagName: "BUTTON",
    innerText: "  Ready for\n  review ",
    getAttribute: (name) => ({ "aria-describedby": "missing tip", "aria-disabled": "true" })[name] ?? null,
    getBoundingClientRect: () => ({ width: 120, height: 32 }),
  };
  assert.deepEqual(JSON.parse(JSON.stringify(inPage(element, { tip: "  Author has\nreached the limit  " }))), {
    tag: "button",
    label: "",
    text: "Ready for review",
    disabled: false,
    ariaDisabled: "true",
    title: "",
    describedBy: "Author has reached the limit",
    hidden: false,
  });
  assert.equal(inPage({ ...element, getBoundingClientRect: () => ({ width: 0, height: 0 }) }, {}).hidden, true);
  assert.equal(inPage({ tagName: "svg", textContent: "icon", getAttribute: () => null, getBoundingClientRect: () => ({ width: 9, height: 9 }) }, {}).text, "icon", "an SVG element has no innerText");
});

test("describeLocatorTarget reads through the locator's first match, redacts and gives up quietly", async (t) => {
  pageGlobals(t, { tip: "Author has reached the limit" });
  const through = (element) => ({ first: () => ({ elementHandle: async () => ({ evaluate: async (fn) => fn(element) }) }) });
  assert.equal(
    await describeLocatorTarget(through({
      tagName: "BUTTON", innerText: "Ready for review", getBoundingClientRect: () => ({ width: 1, height: 1 }),
      getAttribute: (name) => ({ "aria-disabled": "true", "aria-describedby": "tip" })[name] ?? null,
    })),
    '<button> "Ready for review" — aria-disabled="true" — description: "Author has reached the limit"',
  );
  assert.equal(
    await describeLocatorTarget(through({
      tagName: "A", innerText: "Open https://user:secret@example.com/?token=secret#x", getBoundingClientRect: () => ({ width: 1, height: 1 }),
      getAttribute: () => null,
    })),
    '<a> "Open https://example.com/"',
  );
  assert.equal(
    await describeLocatorTarget(through({
      tagName: "BUTTON", innerText: "Save", getBoundingClientRect: () => ({ width: 1, height: 1 }),
      getAttribute: (name) => ({ "aria-disabled": "See https://user:secret@example.com/?token=secret" })[name] ?? null,
    })),
    '<button> "Save" — aria-disabled="See https://example.com/"',
    "every text field is redacted the same way",
  );
  assert.equal(await describeLocatorTarget({ first: () => ({ elementHandle: () => new Promise(() => {}) }) }, 20), undefined, "a page that stops answering yields no Element line");
  assert.equal(await describeLocatorTarget({ first: () => ({ elementHandle: async () => null }) }, 20), undefined, "a locator that no longer matches has nothing to describe");
  assert.equal(await describeLocatorTarget({ first: () => ({ elementHandle: async () => ({ evaluate: async () => { throw new Error("Execution context was destroyed"); } }) }) }, 20), undefined);
});

test("describeFailedAction adds the line only for the actionability failure the run threw", async (t) => {
  pageGlobals(t);
  const through = (text) => ({ first: () => ({ elementHandle: async () => ({ evaluate: async (fn) => fn({
    tagName: "BUTTON", innerText: text, getBoundingClientRect: () => ({ width: 1, height: 1 }), getAttribute: (name) => ({ "aria-disabled": "true" })[name] ?? null,
  }) }) }) });
  const failures = [];
  const disabled = new Error("locator.click: Timeout 10000ms exceeded.\nCall log:\n  - element is not enabled");
  const hidden = new Error("locator.click: Timeout 10000ms exceeded.\nCall log:\n  - element is not visible");
  rememberFailedAction(failures, through("Ready for review"), disabled);
  rememberFailedAction(failures, through("Merge"), hidden);
  rememberFailedAction(failures, through("Other"), new Error("locator.click: Timeout 10000ms exceeded.\n  - waiting for locator('#gone')"));
  assert.equal(failures.length, 2, "a locator that matched nothing is not recorded");
  assert.equal(
    await describeFailedAction(disabled.message, failures),
    'locator.click: Timeout 10000ms exceeded.\nElement: <button> "Ready for review" — aria-disabled="true"\nCall log:\n  - element is not enabled',
  );
  assert.match(await describeFailedAction(hidden.message, failures), /Element: <button> "Merge"/, "the run's own error picks its locator among concurrent failures");
  const wrapped = "Wrapped: element is not enabled";
  assert.equal(await describeFailedAction(wrapped, failures), wrapped, "an error the action did not throw as-is gets no Element line");
  assert.equal(await describeFailedAction(disabled.message, []), disabled.message);
});
