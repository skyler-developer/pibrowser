// User-visible text of the main process in the UI language: menus, dialogs, window titles and errors
// shown to the user. The language is the one the OS gives the browser (shared/ui-language.ts).

import { app } from "electron";
import { uiLanguageOf, uiText, type UiLanguage } from "../shared/ui-language";

/** The UI language; it changes only between launches. */
export function uiLanguage(): UiLanguage {
  return uiLanguageOf(app.getLocale());
}

/** A string in the UI language, written in both languages at the call site. */
export function t(zh: string, en: string): string {
  return uiText(uiLanguage(), zh, en);
}
