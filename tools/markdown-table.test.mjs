// Table row parsing of the agent panel's Markdown: a pipe inside inline code or written as \| stays
// in its cell, a row wider than the header folds into the header's columns, and the copied Markdown
// source escapes the pipes again. Regression guard for a verification report whose row quoted the
// batch bar `已选 0 项 | 全选/清空 | 删除` and rendered two columns without a header.
// Run with: pnpm test

import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);
const { fitTableRow, splitTableRow, tableSourceCell } = await import("../apps/desktop/src/renderer/src/markdown-table.ts");

/** What Markdown.tsx does to one row of a table whose header has `width` cells. */
const row = (inner, width) => fitTableRow(splitTableRow(inner), width);

test("a pipe inside inline code stays in its cell", () => {
  const cells = row(" 🟠 P0/P1 | 入口：批量操作条提供「置顶」 | **未实现**。操作条只有：`已选 0 项 | 全选/清空 | 删除`，全程没有「置顶」按钮。 ", 3);
  assert.deepEqual(cells, ["🟠 P0/P1", "入口：批量操作条提供「置顶」", "**未实现**。操作条只有：`已选 0 项 | 全选/清空 | 删除`，全程没有「置顶」按钮。"]);
});

test("an escaped pipe is a pipe in its cell", () => {
  assert.deepEqual(row(" a \\| b | c ", 2), ["a | b", "c"]);
  assert.deepEqual(row(" `a \\| b` | c ", 2), ["`a \\| b`", "c"], "the backslash inside code is literal, as in GFM");
});

test("ordinary rows split at every pipe and lose the surrounding space", () => {
  assert.deepEqual(row(" 🔴 P0 | 删除执行 | **删除接口实际不可用**。 ", 3), ["🔴 P0", "删除执行", "**删除接口实际不可用**。"]);
});

test("a row wider than the header joins its extra cells into the last column", () => {
  assert.deepEqual(row(" a | b | c | d | e ", 3), ["a", "b", "c | d | e"]);
  assert.deepEqual(row(" a | b ", 3), ["a", "b"], "a shorter row keeps its cells");
});

test("an unclosed backtick is text and its pipes still separate cells", () => {
  assert.deepEqual(row(" 已选 `0 项 | 全选 ", 2), ["已选 `0 项", "全选"]);
});

test("the copied Markdown source escapes pipes so GFM renderers keep them in the cell", () => {
  assert.equal(tableSourceCell("操作条只有：`已选 0 项 | 全选 | 删除`"), "操作条只有：`已选 0 项 \\| 全选 \\| 删除`");
  assert.equal(tableSourceCell("a \\| b"), "a \\| b");
  assert.equal(tableSourceCell("plain"), "plain");
});
