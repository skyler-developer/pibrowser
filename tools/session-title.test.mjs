// Tab title for a new-tab conversation: Tabbit shows the first 80 characters of the first prompt
// without an ellipsis (W-tab-session-title / B-059). Run: pnpm test

import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);
const { SESSION_TITLE_MAX, sessionTitleOverride } = await import("../apps/desktop/src/shared/session-title.ts");

test("an empty or missing session title clears the override", () => {
  assert.equal(sessionTitleOverride(null), undefined);
  assert.equal(sessionTitleOverride(""), undefined);
  assert.equal(sessionTitleOverride("   "), undefined);
});

test("a short title passes through trimmed", () => {
  assert.equal(sessionTitleOverride("  用三点总结这篇文章  "), "用三点总结这篇文章");
});

test("a title of exactly 80 characters stays whole without an ellipsis", () => {
  const title = "字".repeat(SESSION_TITLE_MAX);
  assert.equal(sessionTitleOverride(title), title);
  assert.equal(sessionTitleOverride(title).includes("…"), false);
});

test("a 170-character prompt is cut to its first 80 characters without an ellipsis", () => {
  const prompt = "当前标签页是发布流程步骤列表（初始顺序：Test、Lint、Deploy）。请把 Deploy 拖到最上面，使顺序变为 Deploy、Test、Lint，然后点保存并确认，再把结果告诉我，最后补充说明你都做了哪些操作。";
  assert.ok([...prompt].length > SESSION_TITLE_MAX);
  const title = sessionTitleOverride(prompt);
  assert.equal([...title].length, SESSION_TITLE_MAX);
  assert.equal(title, [...prompt].slice(0, SESSION_TITLE_MAX).join(""));
  assert.equal(title.endsWith("…"), false);
});

test("the cutoff never splits an emoji surrogate pair", () => {
  const title = "a".repeat(SESSION_TITLE_MAX - 1) + "🙂🙂";
  const cut = sessionTitleOverride(title);
  assert.equal(cut, "a".repeat(SESSION_TITLE_MAX - 1) + "🙂");
  assert.equal(cut.isWellFormed(), true);
});
