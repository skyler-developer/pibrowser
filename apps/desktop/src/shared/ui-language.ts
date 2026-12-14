// The language the UI is shown in (ExecPlan 2026-12-14-ui-language): the one the OS gives the browser,
// as with Chrome's own UI language. Shared by the main process and the renderer.

export type UiLanguage = "zh" | "en";

/** `zh` for every Chinese locale (Cantonese included, as Chrome does), `en` for any other, until another language has a full set of strings. */
export function uiLanguageOf(locale: string): UiLanguage {
  return /^(zh|yue)/i.test(locale) ? "zh" : "en";
}

/** A user-visible string in the UI language. Both texts are always written at the call site, so a new
 * string cannot reach the UI in one language only. */
export function uiText(language: UiLanguage, zh: string, en: string): string {
  return language === "zh" ? zh : en;
}
