// Local-file links in agent replies: a markdown link whose target names a file on this machine
// becomes a file token (the panel can open it), everything else keeps the old link behaviour.
// Run with: pnpm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";

// The renderer sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

const { parseInlineTokens, localFileTarget } = await import("../apps/desktop/src/renderer/src/markdown-parse.ts");

/** The single token of a one-link line, with the text around it dropped. */
function only(tokens) {
  const meaningful = tokens.filter((token) => token.kind !== "text" || token.text.trim() !== "");
  assert.equal(meaningful.length, 1, `expected one token, got ${JSON.stringify(tokens)}`);
  return meaningful[0];
}

test("a destination in angle brackets may contain spaces and non-ASCII characters", () => {
  const line = "[示例全景.jpg](</home/user/Downloads/PI 浏览器/示例图片素材/示例全景.jpg>)";
  assert.deepEqual(only(parseInlineTokens(line)), {
    kind: "file",
    path: "/home/user/Downloads/PI 浏览器/示例图片素材/示例全景.jpg",
    label: "示例全景.jpg",
  });
});

test("an absolute POSIX path is a local file", () => {
  assert.deepEqual(only(parseInlineTokens("[a](/home/user/a.png)")), { kind: "file", path: "/home/user/a.png", label: "a" });
  assert.deepEqual(only(parseInlineTokens("[a](</tmp/a b.png>)")), { kind: "file", path: "/tmp/a b.png", label: "a" });
});

test("a Windows drive path is a local file, with either separator", () => {
  assert.deepEqual(only(parseInlineTokens("[a](C:\\Users\\user\\a.png)")), { kind: "file", path: "C:\\Users\\user\\a.png", label: "a" });
  assert.deepEqual(only(parseInlineTokens("[a](C:/Users/user/a.png)")), { kind: "file", path: "C:/Users/user/a.png", label: "a" });
  assert.deepEqual(only(parseInlineTokens("[a](<C:\\Users\\user\\my pictures\\a.png>)")), { kind: "file", path: "C:\\Users\\user\\my pictures\\a.png", label: "a" });
});

test("a file URL is a local file only for this machine", () => {
  assert.equal(localFileTarget("file:///home/user/a.png"), "/home/user/a.png");
  assert.equal(localFileTarget("file://localhost/home/user/a.png"), "/home/user/a.png");
  assert.equal(localFileTarget("file:///home/user/PI%20%E6%B5%8F%E8%A7%88%E5%99%A8/a.png"), "/home/user/PI 浏览器/a.png");
  assert.equal(localFileTarget("file:///C:/Users/user/a.png"), "C:/Users/user/a.png");
  // URL parsing resolves `..` before the path is checked, so this names /home/etc/passwd.
  assert.equal(localFileTarget("file:///home/user/../etc/passwd"), "/home/etc/passwd");
  assert.equal(localFileTarget("file://server/share/a.png"), null);
  assert.equal(localFileTarget("file:not-a-url"), null);
});

test("a :line[:column] suffix is dropped", () => {
  assert.equal(localFileTarget("/home/user/a.py:12"), "/home/user/a.py");
  assert.equal(localFileTarget("/home/user/a.py:12:3"), "/home/user/a.py");
  assert.equal(localFileTarget("C:\\Users\\user\\a.py:12"), "C:\\Users\\user\\a.py");
  // A file URL carries the same convention.
  assert.equal(localFileTarget("file:///home/user/a.py:12"), "/home/user/a.py");
  assert.equal(localFileTarget("file:///C:/Users/user/a.py:12:3"), "C:/Users/user/a.py");
  // A trailing colon run that is not a line number stays part of the name.
  assert.equal(localFileTarget("/home/user/a:b.png"), "/home/user/a:b.png");
});

test("traversal, shares, control characters and directories are not local files", () => {
  assert.equal(localFileTarget("/home/user/../../etc/passwd"), null);
  assert.equal(localFileTarget("C:\\Users\\user\\..\\..\\Windows\\win.ini"), null);
  assert.equal(localFileTarget("//server/share/a.png"), null);
  assert.equal(localFileTarget("\\\\server\\share\\a.png"), null);
  assert.equal(localFileTarget("/home/user/a\u0000.png"), null);
  assert.equal(localFileTarget("/home/user/a\n.png"), null);
  assert.equal(localFileTarget("/home/user/pictures/"), null);
  assert.equal(localFileTarget("relative/a.png"), null);
  assert.equal(localFileTarget("~/a.png"), null);
  assert.equal(localFileTarget(""), null);
});

test("web and mail links keep their old shape", () => {
  assert.deepEqual(only(parseInlineTokens("[x](https://example.com/a)")), { kind: "link", href: "https://example.com/a", label: "x", bare: false });
  assert.deepEqual(only(parseInlineTokens("[x](mailto:a@b.c)")), { kind: "link", href: "mailto:a@b.c", label: "x", bare: false });
  assert.deepEqual(parseInlineTokens("https://example.com/a."), [
    { kind: "link", href: "https://example.com/a", label: "https://example.com/a", bare: true },
    { kind: "text", text: "." },
  ]);
  assert.deepEqual(only(parseInlineTokens("[x](<https://example.com/a b>)")), { kind: "link", href: "https://example.com/a b", label: "x", bare: false });
});

test("a path that is not usable stays an ordinary link token", () => {
  assert.deepEqual(only(parseInlineTokens("[x](/home/user/../../etc/passwd)")), { kind: "link", href: "/home/user/../../etc/passwd", label: "x", bare: false });
  assert.deepEqual(only(parseInlineTokens("[x](relative/a.png)")), { kind: "link", href: "relative/a.png", label: "x", bare: false });
  assert.deepEqual(only(parseInlineTokens("[x](<>)")), { kind: "link", href: "", label: "x", bare: false });
});

test("an image written as a link keeps its bang and becomes a file token", () => {
  const tokens = parseInlineTokens("![alt](/home/user/a.png)");
  assert.deepEqual(tokens, [
    { kind: "text", text: "!" },
    { kind: "file", path: "/home/user/a.png", label: "alt" },
  ]);
});

test("a bare path in prose stays text", () => {
  assert.deepEqual(parseInlineTokens("保存位置：/home/user/a.png。"), [{ kind: "text", text: "保存位置：/home/user/a.png。" }]);
});
