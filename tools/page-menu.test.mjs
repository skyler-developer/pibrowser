import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";

register("./ts-resolve.mjs", import.meta.url);

const { pageMenuItems, IMAGE_SEARCH_URL } = await import("../apps/desktop/src/main/page-menu.ts");
const { uiLanguageOf } = await import("../apps/desktop/src/shared/ui-language.ts");

/** A click context; the tests change what the click landed on. */
function context(overrides = {}) {
  return {
    linkURL: "", linkText: "", srcURL: "", mediaType: "none", selectionText: "",
    isEditable: false, canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: false,
    ...overrides,
  };
}

/** Records every action the menu triggers, so an item is checked by what it does. */
function target(overrides = {}) {
  const calls = [];
  const record = (name) => (...args) => calls.push([name, ...args]);
  return {
    calls,
    language: "en", engine: "google", canGoBack: false, canGoForward: true, canViewSource: true,
    undo: record("undo"), redo: record("redo"), cut: record("cut"), copy: record("copy"), paste: record("paste"),
    selectAll: record("selectAll"), search: record("search"), openInNewTab: record("openInNewTab"),
    openInNewWindow: record("openInNewWindow"), copyText: record("copyText"), copyImage: record("copyImage"),
    saveUrlAs: record("saveUrlAs"), searchImage: record("searchImage"), back: record("back"),
    forward: record("forward"), reload: record("reload"), savePage: record("savePage"), print: record("print"),
    viewSource: record("viewSource"), inspect: record("inspect"),
    ...overrides,
  };
}

/** Labels with a separator shown as "|". */
const outline = (items) => items.map((item) => item.type === "separator" ? "|" : item.label).join(" / ");
const item = (items, label) => items.find((entry) => entry.label === label);
const labels = (items) => items.filter((entry) => entry.type !== "separator").map((entry) => entry.label);

test("a plain page gets Chrome's page items", () => {
  const t = target();
  const items = pageMenuItems(context(), t);
  assert.equal(outline(items), "Back / Forward / Reload / | / Save As… / Print… / | / View Page Source / Inspect");
  assert.equal(item(items, "Back").enabled, false);
  assert.equal(item(items, "Forward").enabled, true);
  item(items, "Save As…").click();
  item(items, "View Page Source").click();
  item(items, "Inspect").click();
  assert.deepEqual(t.calls, [["savePage"], ["viewSource"], ["inspect"]]);
});

test("a selection adds Copy and a search with the default engine", () => {
  const t = target({ engine: "duckduckgo" });
  const items = pageMenuItems(context({ selectionText: "  a long\n  answer   that goes past the cut  " }), t);
  assert.equal(labels(items).slice(0, 2).join(" / "), 'Copy / Search DuckDuckGo for "a long answer that goes past the…"');
  item(items, "Copy").click();
  item(items, 'Search DuckDuckGo for "a long answer that goes past the…"').click();
  assert.deepEqual(t.calls, [["copy"], ["search", "a long\n  answer   that goes past the cut"]]);
  assert.equal(items.filter((entry) => entry.type === "separator").length, 3);
});

test("a text field gets the editing items only, each following its edit flag", () => {
  const t = target();
  const items = pageMenuItems(context({ isEditable: true, canUndo: true, canCopy: true, selectionText: "x" }), t);
  assert.equal(outline(items), "Undo / Redo / | / Cut / Copy / Paste / Select All");
  assert.deepEqual(items.map((entry) => entry.enabled), [true, false, undefined, false, true, false, undefined]);
  item(items, "Paste").click();
  assert.deepEqual(t.calls, [["paste"]]);
});

test("an image gets the image items, and Save Image As and the image search use its address", () => {
  const t = target();
  const address = "https://img.example/pic.png?x=1&y=2";
  const items = pageMenuItems(context({ mediaType: "image", srcURL: address }), t);
  assert.equal(
    outline(items),
    "Open Image in New Tab / Save Image As… / Copy Image / Copy Image Address / Search Image with Google Lens / | / Back / Forward / Reload / | / Save As… / Print… / | / View Page Source / Inspect",
  );
  item(items, "Copy Image").click();
  item(items, "Copy Image Address").click();
  item(items, "Save Image As…").click();
  item(items, "Search Image with Google Lens").click();
  assert.deepEqual(t.calls, [
    ["copyImage"],
    ["copyText", address],
    ["saveUrlAs", address],
    ["searchImage", address],
  ]);
  assert.equal(IMAGE_SEARCH_URL + encodeURIComponent("https://img.example/pic.png?x=1&y=2"), "https://lens.google.com/uploadbyurl?url=https%3A%2F%2Fimg.example%2Fpic.png%3Fx%3D1%26y%3D2");
});

const linkItems = "Open Link in New Tab / Open Link in New Window / | / Save Link As… / Copy Link Address / Copy Link Text";

test("a link inside a selection gets both groups, the selection first", () => {
  const t = target();
  const items = pageMenuItems(context({ linkURL: "https://example.com/a", linkText: "a link", selectionText: "read me" }), t);
  const pageItems = "Back / Forward / Reload / | / Save As… / Print… / | / View Page Source / Inspect";
  assert.equal(outline(items), `Copy / Search Google for "read me" / | / ${linkItems} / | / ${pageItems}`);
  item(items, "Open Link in New Tab").click();
  item(items, "Copy Link Address").click();
  item(items, "Copy Link Text").click();
  item(items, "Save Link As…").click();
  assert.deepEqual(t.calls, [
    ["openInNewTab", "https://example.com/a"],
    ["copyText", "https://example.com/a"],
    ["copyText", "a link"],
    ["saveUrlAs", "https://example.com/a"],
  ]);
});

test("a javascript: link cannot be saved and has no link text to copy", () => {
  const items = pageMenuItems(context({ linkURL: "javascript:void(0)", linkText: "" }), target());
  assert.equal(item(items, "Save Link As…").enabled, false);
  assert.equal(item(items, "Copy Link Text").enabled, false);
});

test("a link that is an image lists the link items, then the image items", () => {
  const items = pageMenuItems(context({ linkURL: "https://example.com/a", linkText: "a link", selectionText: "a link", mediaType: "image", srcURL: "https://img.example/a.png" }), target());
  assert.equal(outline(items).startsWith(`${linkItems} / | / Open Image in New Tab`), true);
});

test("a click on a link reports the link text as the selection and gets no Copy or Search group", () => {
  const items = pageMenuItems(context({ linkURL: "https://example.com/a", linkText: "a link", selectionText: "a link" }), target());
  assert.equal(outline(items).startsWith(`${linkItems} / | / Back`), true);
});

test("an image with an empty address and whitespace-only selection add nothing", () => {
  assert.equal(outline(pageMenuItems(context({ mediaType: "image", srcURL: "" }), target())).startsWith("Back /"), true);
  assert.equal(outline(pageMenuItems(context({ selectionText: "  \n " }), target())).startsWith("Back /"), true);
});

test("an image that is not a web address cannot be searched with Google Lens", () => {
  assert.equal(item(pageMenuItems(context({ mediaType: "image", srcURL: "data:image/png;base64,iVBOR" }), target()), "Search Image with Google Lens").enabled, false);
});

test("View Page Source is disabled where Chromium has no page source", () => {
  assert.equal(item(pageMenuItems(context(), target({ canViewSource: false })), "View Page Source").enabled, false);
});
test("in Chinese the items are Chrome's own Simplified Chinese labels, in the same order", () => {
  const t = target({ language: "zh" });
  const plain = pageMenuItems(context(), t);
  assert.equal(outline(plain), "后退 / 前进 / 重新加载 / | / 网页另存为… / 打印… / | / 查看网页源代码 / 检查");
  const all = pageMenuItems(context({ linkURL: "https://example.com/a", linkText: "a link", selectionText: "read me", mediaType: "image", srcURL: "https://img.example/a.png" }), t);
  assert.equal(
    outline(all),
    "复制 / 使用 Google 搜索“read me” / | / 在新标签页中打开链接 / 在新窗口中打开链接 / | / 链接另存为… / 复制链接地址 / 复制链接文字 / | / 在新标签页中打开图片 / 图片另存为… / 复制图片 / 复制图片地址 / 使用 Google Lens 搜索图片 / | / 后退 / 前进 / 重新加载 / | / 网页另存为… / 打印… / | / 查看网页源代码 / 检查",
  );
  assert.equal(outline(pageMenuItems(context({ isEditable: true }), t)), "撤销 / 重做 / | / 剪切 / 复制 / 粘贴 / 全选");
});

test("system locales map to a complete major UI language or English fallback", () => {
  for (const locale of ["zh-CN", "zh-Hans-CN", "ZH", "yue"]) assert.equal(uiLanguageOf(locale), "zh", locale);
  for (const locale of ["zh_TW", "zh-HK", "zh-Hant", "yue-Hant-HK"]) assert.equal(uiLanguageOf(locale), "zh-TW", locale);
  for (const locale of ["en-US", "en_GB", "nl", ""]) assert.equal(uiLanguageOf(locale), "en", locale);
  for (const [locale, language] of Object.entries({ ja: "ja", fr: "fr", de: "de", es: "es", ko: "ko", it: "it", pt: "pt", ru: "ru", ar: "ar", hi: "hi", id: "id" })) assert.equal(uiLanguageOf(locale), language, locale);
});
