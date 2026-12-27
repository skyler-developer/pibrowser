// Describes the control a failed locator action targeted. When an action times out because the
// control is disabled or hidden, the receipt message gains an "Element:" line with the control's
// state and the text its aria-describedby or title points to, so an agent does not need a second
// run to read them (GitHub names the reason for a disabled button only in such a tooltip).

import type { Locator } from "@pibrowser/browser-adapter";
import { safeBrowserText } from "./browser-evidence.js";

/** Facts about one element that explain why an action on it did not run. Empty strings mean absent. */
export interface ElementFacts {
  tag: string;
  /** aria-label, else empty. */
  label: string;
  /** Visible text, collapsed and cut. */
  text: string;
  /** The native disabled attribute (button, input, select, textarea, option, fieldset). */
  disabled: boolean;
  /** aria-disabled, else empty. */
  ariaDisabled: string;
  title: string;
  /** Text of every element aria-describedby names, joined with " | ". */
  describedBy: string;
  /** display: none, visibility: hidden, or an empty box. */
  hidden: boolean;
}

/** Page function: reads the facts of one element. It must stay self-contained (Playwright ships its source
 * to the page), so its limits are local constants rather than module ones. */
export function readElementFacts(element: HTMLElement | SVGElement): ElementFacts {
  const labelLimit = 120;
  const textLimit = 160;
  const descriptionLimit = 240;
  const clean = (value: string | null | undefined, limit: number): string => (value ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
  const attribute = (name: string): string => clean(element.getAttribute(name), labelLimit);
  const described = (element.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean)
    .map((id) => clean(document.getElementById(id)?.textContent, descriptionLimit))
    .filter(Boolean);
  const style = getComputedStyle(element);
  const box = element.getBoundingClientRect();
  return {
    tag: element.tagName.toLowerCase(),
    label: attribute("aria-label"),
    text: clean("innerText" in element ? element.innerText : element.textContent, textLimit),
    disabled: "disabled" in element && element.disabled === true,
    ariaDisabled: attribute("aria-disabled"),
    title: attribute("title"),
    describedBy: described.join(" | "),
    hidden: style.display === "none" || style.visibility === "hidden" || box.width === 0 || box.height === 0,
  };
}

/** One line for the receipt: the element, its name, its blocking state and where its reason is written. */
export function formatElementFacts(facts: ElementFacts): string {
  const name = facts.label || facts.text;
  const state = [
    facts.disabled ? "disabled" : "",
    facts.ariaDisabled ? `aria-disabled="${facts.ariaDisabled}"` : "",
    facts.hidden ? "hidden" : "",
  ].filter(Boolean).join(", ");
  const reasons = [
    facts.title ? `title: "${facts.title}"` : "",
    facts.describedBy ? `description: "${facts.describedBy}"` : "",
  ].filter(Boolean);
  return [`<${facts.tag}>${name ? ` "${name}"` : ""}`, ...(state ? [state] : []), ...reasons].join(" — ");
}

/** Playwright's call-log lines for an action that waited on an element it had resolved: the element exists,
 * so its facts explain the wait. A locator that matched nothing has no element to describe. */
export function isActionabilityFailure(message: string): boolean {
  return /element is not (?:enabled|visible)\b/i.test(message);
}

/** Resolves when `promise` settles or when `budgetMs` passes, whichever comes first; failures read as undefined. */
function withinBudget<T>(promise: Promise<T>, budgetMs: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), budgetMs);
    timer.unref();
    const done = (value: T | undefined) => {
      clearTimeout(timer);
      resolve(value);
    };
    promise.then((value) => done(value), () => done(undefined));
  });
}

/** Reads the element `locator` resolves to and describes it. Undefined when the element cannot be read
 * within the budget (the page navigated, the locator matches nothing, the page stopped answering);
 * the caller then keeps the plain message. */
export async function describeLocatorTarget(locator: Locator, budgetMs = 1500): Promise<string | undefined> {
  const handle = await withinBudget(locator.first().elementHandle(), budgetMs);
  if (!handle) return undefined;
  const facts = await withinBudget(handle.evaluate(readElementFacts), budgetMs);
  if (!facts) return undefined;
  const clean = (value: string): string => safeBrowserText(value);
  return formatElementFacts({
    ...facts,
    label: clean(facts.label),
    text: clean(facts.text),
    ariaDisabled: clean(facts.ariaDisabled),
    title: clean(facts.title),
    describedBy: clean(facts.describedBy),
  });
}

/** Places the Element line after the error's first line, ahead of Playwright's call log, so the receipt's
 * message cap can only ever cut the log and never the facts. */
export function attachElementFacts(message: string, facts: string): string {
  const [headline = "", ...rest] = message.split("\n");
  return [headline, `Element: ${facts}`, ...rest].join("\n");
}

/** A locator action that rejected with an actionability failure during the current run. */
export interface FailedLocatorAction {
  locator: Locator;
  /** The rejection's message: the run's own error carries the same text when this failure is what it threw. */
  message: string;
}

/** Records an action's rejection when it is an actionability failure. Keying the record by the error keeps
 * concurrent actions apart: the receipt describes the locator whose failure the run actually threw. */
export function rememberFailedAction(failures: FailedLocatorAction[], locator: Locator, error: unknown): void {
  if (error instanceof Error && isActionabilityFailure(error.message)) failures.push({ locator, message: error.message });
}

/** The message for a failed script, with an Element line when the failure is an actionability wait on an
 * element one of the run's locator actions resolved to and the page still allows reading it. */
export async function describeFailedAction(message: string, failures: readonly FailedLocatorAction[]): Promise<string> {
  const failed = failures.find((entry) => entry.message === message);
  if (!failed) return message;
  const facts = await describeLocatorTarget(failed.locator);
  return facts === undefined ? message : attachElementFacts(message, facts);
}
