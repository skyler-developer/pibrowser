// Chrome's page context menu (matrix E1): the items for each click context, in Chrome's order and
// groups. Building the list touches neither the page nor a window, so the variants are checked without
// a native menu; the shell supplies what each item does and the UI language. Labels are Chrome's own in English and
// Simplified Chinese.

import type { MenuItemConstructorOptions } from "electron";
import { ENGINE_LABEL } from "../shared/address";
import type { SearchEngine } from "../shared/ipc";
import { uiText, type UiLanguage } from "../shared/ui-language";

/** The click context, from Electron's 'context-menu' params. */
export interface PageMenuContext {
  linkURL: string;
  /** Chromium reports the link's own text as the selection when the click selects nothing else. */
  linkText: string;
  srcURL: string;
  mediaType: string;
  selectionText: string;
  isEditable: boolean;
  canUndo: boolean;
  canRedo: boolean;
  canCut: boolean;
  canCopy: boolean;
  canPaste: boolean;
}

/** What the shell does for each item. `openInNewTab` places the tab beside the page's, as in Chrome. */
export interface PageMenuTarget {
  /** The language the items are written in. */
  language: UiLanguage;
  engine: SearchEngine;
  canGoBack: boolean;
  canGoForward: boolean;
  /** False for pages Chromium shows no source for (internal pages, about:blank). */
  canViewSource: boolean;
  undo(): void;
  redo(): void;
  cut(): void;
  copy(): void;
  paste(): void;
  selectAll(): void;
  search(text: string): void;
  openInNewTab(url: string): void;
  openInNewWindow(url: string): void;
  copyText(text: string): void;
  copyImage(): void;
  /** Asks where to save the next download of the address, like Chrome's Save … As… items. */
  saveUrlAs(url: string): void;
  searchImage(url: string): void;
  back(): void;
  forward(): void;
  reload(): void;
  savePage(): void;
  print(): void;
  viewSource(): void;
  inspect(): void;
}

/** Chrome's image search by address, whatever the default engine is; only web addresses can be searched. */
export const IMAGE_SEARCH_URL = "https://lens.google.com/uploadbyurl?url=";

/** True for an http(s) address, the only links Chrome offers to save and the only pages with a source view. */
export const isWebUrl = (url: string) => /^https?:/i.test(url);

/** The shell-supplied page translation entry, placed where Chrome's Translate item sits. The shell
 * decides the label, whether it is enabled and what it does (it owns the translation state); when
 * it is absent the menu is exactly the Chrome set below. */
export interface PageTranslateItem {
  label: string;
  enabled: boolean;
  click(): void;
}

type Item = MenuItemConstructorOptions;

/** The menu for one right-click: Chrome's groups, separated by single separators. The optional
 * `translation` entry rides between the navigation and save groups, where Chrome's Translate item
 * sits. A selected passage gets its own translation action next to Copy and Search. */
export function pageMenuItems(context: PageMenuContext, target: PageMenuTarget, translation?: PageTranslateItem, selectionTranslation?: PageTranslateItem): Item[] {
  const items: Item[] = [];
  const t = (zh: string, en: string) => uiText(target.language, zh, en);
  const group = (...entries: Item[]) => {
    if (items.length) items.push({ type: "separator" });
    items.push(...entries);
  };
  // A text field gets the editing items only: Chrome adds no page items to them.
  if (context.isEditable) {
    group(
      { label: t("撤销", "Undo"), enabled: context.canUndo, click: () => target.undo() },
      { label: t("重做", "Redo"), enabled: context.canRedo, click: () => target.redo() },
    );
    group(
      { label: t("剪切", "Cut"), enabled: context.canCut, click: () => target.cut() },
      { label: t("复制", "Copy"), enabled: context.canCopy, click: () => target.copy() },
      { label: t("粘贴", "Paste"), enabled: context.canPaste, click: () => target.paste() },
      { label: t("全选", "Select All"), click: () => target.selectAll() },
    );
    return items;
  }

  const selection = context.selectionText.trim();
  // A click on a link makes Chromium report the link's text as the selection; Chrome shows the
  // selection items only for a selection of the user's own.
  const selected = Boolean(selection) && !(context.linkURL && selection === context.linkText.trim());
  if (selected) {
    const quote = truncate(selection);
    group({ label: t("复制", "Copy"), click: () => target.copy() });
    if (selectionTranslation) group(selectionTranslation);
    const search = { label: t(`使用 ${ENGINE_LABEL[target.engine]} 搜索“${quote}”`, `Search ${ENGINE_LABEL[target.engine]} for "${quote}"`), click: () => target.search(selection) };
    if (selectionTranslation) group(search);
    else items.push(search);
  }
  const link = context.linkURL;
  if (link) {
    group(
      { label: t("在新标签页中打开链接", "Open Link in New Tab"), click: () => target.openInNewTab(link) },
      { label: t("在新窗口中打开链接", "Open Link in New Window"), click: () => target.openInNewWindow(link) },
    );
    group(
      { label: t("链接另存为…", "Save Link As…"), enabled: isWebUrl(link), click: () => target.saveUrlAs(link) },
      { label: t("复制链接地址", "Copy Link Address"), click: () => target.copyText(link) },
      { label: t("复制链接文字", "Copy Link Text"), enabled: context.linkText.trim() !== "", click: () => target.copyText(context.linkText) },
    );
  }
  const image = context.mediaType === "image" ? context.srcURL : "";
  if (image) {
    group(
      { label: t("在新标签页中打开图片", "Open Image in New Tab"), click: () => target.openInNewTab(image) },
      { label: t("图片另存为…", "Save Image As…"), click: () => target.saveUrlAs(image) },
      { label: t("复制图片", "Copy Image"), click: () => target.copyImage() },
      { label: t("复制图片地址", "Copy Image Address"), click: () => target.copyText(image) },
      { label: t("使用 Google Lens 搜索图片", "Search Image with Google Lens"), enabled: isWebUrl(image), click: () => target.searchImage(image) },
    );
  }
  group(
    { label: t("后退", "Back"), enabled: target.canGoBack, click: () => target.back() },
    { label: t("前进", "Forward"), enabled: target.canGoForward, click: () => target.forward() },
    { label: t("重新加载", "Reload"), click: () => target.reload() },
  );
  if (translation && !selected && !link && !image) {
    group({ label: translation.label, enabled: translation.enabled, click: () => translation.click() });
  }
  group({ label: t("网页另存为…", "Save As…"), click: () => target.savePage() }, { label: t("打印…", "Print…"), click: () => target.print() });
  group(
    { label: t("查看网页源代码", "View Page Source"), enabled: target.canViewSource, click: () => target.viewSource() },
    { label: t("检查", "Inspect"), click: () => target.inspect() },
  );
  return items;
}

/** Chrome shows the quoted selection on one line, cut after a few words. */
function truncate(text: string, max = 32): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > max ? `${single.slice(0, max)}…` : single;
}
