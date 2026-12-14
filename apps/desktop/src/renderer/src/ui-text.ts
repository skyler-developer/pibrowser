// The renderer's user-visible text in the UI language (ExecPlan 2026-12-14-ui-language). The language
// is the browser's own, handed over once by the main process, and does not change while the app runs.
// It is read when this module loads: every module that calls t() imports it first, so module-level
// calls such as constant tables already see the language. Texts are written in both languages at each
// call site.

import { uiText, type UiLanguage } from "../../shared/ui-language";

const language: UiLanguage = typeof window === "undefined" ? "en" : window.piBrowserUiLanguage;

/** A string in the UI language. */
export function t(zh: string, en: string): string {
  return uiText(language, zh, en);
}
