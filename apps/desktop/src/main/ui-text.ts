// User-visible text of the main process in the UI language: menus, dialogs, window titles and errors
// shown to the user. The language is the one the OS gives the browser (shared/ui-language.ts).

import { app } from "electron";
import { uiLanguageOf, uiText, type UiLanguage } from "../shared/ui-language";
import type { InternalPage } from "../shared/ipc";

/** The UI language; it changes only between launches. */
export function uiLanguage(): UiLanguage {
  return uiLanguageOf(app.getLocale());
}

/** A string in the UI language, written in both languages at the call site. */
export function t(zh: string, en: string): string {
  return uiText(uiLanguage(), zh, en);
}

const internalPageTitles: Record<InternalPage, () => string> = {
  settings: () => t("设置", "Settings"),
  downloads: () => t("下载记录", "Downloads"),
  history: () => t("历史记录", "History"),
  extensions: () => t("Chrome 扩展", "Chrome Extensions"),
  "task-group": () => t("任务组", "Task Group"),
  projects: () => t("我的项目", "My Projects"),
  "scheduled-tasks": () => t("定时任务", "Scheduled Tasks"),
  translation: () => t("翻译选项", "Translation options"),
  "quick-translate": () => t("快速翻译", "Quick translate"),
};

export function internalPageTitle(page: InternalPage): string {
  return internalPageTitles[page]();
}
