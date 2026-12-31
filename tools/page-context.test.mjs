// References inlined into prompts (ExecPlan 2026-12-07-references-inline-context): resolving the pages a
// prompt references, rendering them as a block the model receives with the user's text, the bilibili
// subtitle recipe's markdown, and the IPC-side validation of references.
// Run: pnpm test

import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";
import { resolve } from "node:path";

// agent-core/desktop sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

const { resolveReferences, renderLocalReferences, renderReferences, referenceSources } = await import("../packages/agent-core/src/references.ts");
const { formatBilibili, siteRecipeFor, SITE_RECIPES, extractPageContext, domToMarkdown } = await import("../packages/browser-adapter/src/page-context.ts");
const { parsePromptReferences, parsePromptHtmlContent, MAX_PROMPT_REFERENCES } = await import("../apps/desktop/src/main/prompt-references.ts");
const { isDevelopmentPage } = await import("../apps/desktop/src/shared/address.ts");

/** A page stub whose `evaluate` answers by which in-page function it was asked to run. */
function pageAnswering({ markdown = "", video = null, url = "https://example.com/video/BV1/" }) {
  const calls = [];
  return {
    calls,
    url: () => url,
    title: async () => "Example",
    evaluate: async (fn) => {
      calls.push(fn.name);
      if (fn.name === "domToMarkdown") return markdown;
      if (fn.name === "readBilibiliVideo") return video;
      throw new Error("unexpected evaluate");
    },
  };
}

function adapterWithPages(pages) {
  return { pageFor: async (tabId) => pages.get(tabId) ?? null };
}

test("a webpage reference is read once per tab, in prompt order", async () => {
  const page = pageAnswering({ markdown: "# Example\n\nBody text" });
  const adapter = adapterWithPages(new Map([["a", page], ["b", pageAnswering({ markdown: "Second" })]]));
  const resolved = await resolveReferences(adapter, [
    { type: "webpage", tabId: "b", title: "B", url: "https://b.example/" },
    { type: "webpage", tabId: "a", title: "A", url: "https://a.example/" },
    { type: "webpage", tabId: "a", title: "A again", url: "https://a.example/" },
  ]);
  assert.deepEqual(resolved.map((r) => r.kind), ["page", "page"]);
  assert.equal(resolved[0].markdown, "Second");
  assert.equal(resolved[0].title, "Example", "the page's own title wins over the chip label");
  assert.equal(resolved[1].url, "https://example.com/video/BV1/", "the page's current URL is sent");
});

test("a selection reference sends the selected text and then the page it came from", async () => {
  const page = pageAnswering({ markdown: "page text" });
  const resolved = await resolveReferences(adapterWithPages(new Map([["a", page]])), [
    { type: "selection", tabId: "a", title: "example.com", url: "https://example.com/page", text: "selected words" },
  ]);
  assert.deepEqual(resolved, [
    { kind: "selection", title: "example.com", url: "https://example.com/video/BV1/", text: "selected words" },
    { kind: "page", title: "Example", url: "https://example.com/video/BV1/", markdown: "page text" },
  ]);
});

test("a selection cites the URL the page actually resolved to when the chip's URL went stale", async () => {
  const page = pageAnswering({ markdown: "page text", url: "https://example.com/navigated" });
  const resolved = await resolveReferences(adapterWithPages(new Map([["a", page]])), [
    { type: "selection", tabId: "a", title: "example.com", url: "https://example.com/stale", text: "selected words" },
  ]);
  assert.deepEqual(resolved.map((r) => r.url), ["https://example.com/navigated", "https://example.com/navigated"],
    "selection and page entries agree on the resolved address, so the citation row lists one source");
});

test("two different selections of one tab both resolve over the tab's single page read", async () => {
  const page = pageAnswering({ markdown: "page text" });
  const resolved = await resolveReferences(adapterWithPages(new Map([["a", page]])), [
    { type: "selection", tabId: "a", title: "example.com", url: "https://example.com/page", text: "first words" },
    { type: "selection", tabId: "a", title: "example.com", url: "https://example.com/page", text: "second words" },
  ]);
  assert.deepEqual(resolved.map((r) => r.kind), ["selection", "page", "selection"]);
  assert.deepEqual(resolved.filter((r) => r.kind === "selection").map((r) => r.text), ["first words", "second words"],
    "a second, different selection of the same tab is not deduped away");
  assert.equal(resolved.filter((r) => r.kind === "page").length, 1);
  assert.deepEqual(page.calls, ["domToMarkdown"], "the tab is read once for both selections");
});

test("the same selection repeated on one tab resolves once", async () => {
  const page = pageAnswering({ markdown: "page text" });
  const resolved = await resolveReferences(adapterWithPages(new Map([["a", page]])), [
    { type: "selection", tabId: "a", title: "example.com", url: "https://example.com/page", text: "same words" },
    { type: "selection", tabId: "a", title: "example.com", url: "https://example.com/page", text: "same words" },
  ]);
  assert.deepEqual(resolved.map((r) => r.kind), ["selection", "page"]);
  assert.deepEqual(resolved.filter((r) => r.kind === "selection").map((r) => r.text), ["same words"],
    "an exact repeat of one selection is dropped");
  assert.deepEqual(page.calls, ["domToMarkdown"]);
});

test("regenerating matches saved references by URL before reading a reused tab ID", async () => {
  const page = pageAnswering({ markdown: "unrelated content", url: "https://other.example/" });
  const refs = [
    { type: "webpage", tabId: "a", title: "Original", url: "https://original.example/" },
    { type: "selection", tabId: "a", title: "Original", url: "https://original.example/", text: "original selection" },
  ];
  const resolved = await resolveReferences(adapterWithPages(new Map([["a", page]])), refs, { matchUrl: true });
  assert.equal(page.calls.length, 0, "the unrelated page was never inspected");
  assert.deepEqual(resolved.map(({ kind }) => kind), ["unavailable", "selection"]);
  assert.match(renderReferences(resolved), /original selection/);
  assert.doesNotMatch(renderReferences(resolved), /unrelated content/);
});

test("a tab referenced both as a selection and on its own is read once", async () => {
  const page = pageAnswering({ markdown: "page text" });
  const resolved = await resolveReferences(adapterWithPages(new Map([["a", page]])), [
    { type: "selection", tabId: "a", title: "t", url: "https://example.com/", text: "x" },
    { type: "webpage", tabId: "a", title: "t", url: "https://example.com/" },
  ]);
  assert.deepEqual(resolved.map((r) => r.kind), ["selection", "page"]);
  assert.deepEqual(page.calls, ["domToMarkdown"]);
});

test("a selection and a webpage of one tab with a stale chip URL resolve to one current source", async () => {
  const page = pageAnswering({ markdown: "page text", url: "https://example.com/navigated" });
  const resolved = await resolveReferences(adapterWithPages(new Map([["a", page]])), [
    { type: "selection", tabId: "a", title: "example.com", url: "https://example.com/stale", text: "selected words" },
    { type: "webpage", tabId: "a", title: "example.com", url: "https://example.com/stale" },
  ]);
  // The selection reuses the webpage read's resolved URL instead of the stale chip URL, so the
  // citation row lists one source and it points at the page the model actually received.
  assert.deepEqual(resolved.map((r) => r.url), ["https://example.com/navigated", "https://example.com/navigated"]);
  assert.deepEqual(referenceSources(resolved), [{ url: "https://example.com/navigated", title: "example.com" }], "one source: the selection entry comes first, so its chip title wins the dedup");
  assert.deepEqual(page.calls, ["domToMarkdown"], "the tab is read once for both references");
});

test("a webpage before a selection of one tab still yields one page and current sources", async () => {
  const page = pageAnswering({ markdown: "page text", url: "https://example.com/navigated" });
  const resolved = await resolveReferences(adapterWithPages(new Map([["a", page]])), [
    { type: "webpage", tabId: "a", title: "example.com", url: "https://example.com/stale" },
    { type: "selection", tabId: "a", title: "example.com", url: "https://example.com/stale", text: "selected words" },
  ]);
  assert.deepEqual(resolved.map((r) => r.kind), ["page", "selection"], "the page is pushed once, before its selection");
  assert.deepEqual(resolved.map((r) => r.url), ["https://example.com/navigated", "https://example.com/navigated"]);
  assert.deepEqual(referenceSources(resolved), [{ url: "https://example.com/navigated", title: "Example" }], "the webpage entry comes first, so the page read's own title wins the dedup");
  assert.deepEqual(page.calls, ["domToMarkdown"], "the tab is read once for both references");
});

test("a closed tab and a blocklisted site resolve to an unavailable note, not an error", async () => {
  const adapter = adapterWithPages(new Map([["blocked", pageAnswering({ markdown: "secret" })]]));
  const resolved = await resolveReferences(adapter, [
    { type: "webpage", tabId: "gone", title: "Gone", url: "https://gone.example/" },
    { type: "webpage", tabId: "blocked", title: "Blocked", url: "https://private.example.org/" },
    { type: "webpage", tabId: "ext", title: "Ext", url: "chrome-extension://abc/options.html" },
  ], { blockedSites: ["example.org"] });
  assert.ok(resolved.every((r) => r.kind === "unavailable"));
  assert.match(resolved[0].reason, /closed|cannot be read/);
  assert.match(resolved[1].reason, /blocklist/);
  assert.match(resolved[2].reason, /extension/);
});

test("a tab lookup that throws (shell reconnecting) also resolves to an unavailable note", async () => {
  const throwing = { pageFor: async () => { throw new Error("target closed"); } };
  const resolved = await resolveReferences(throwing, [{ type: "webpage", tabId: "a", title: "A", url: "https://a.example/" }]);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].kind, "unavailable");
});

test("the current URL is checked after a referenced tab navigates", async () => {
  const page = pageAnswering({ markdown: "secret", url: "https://private.example.org/landing" });
  const resolved = await resolveReferences(adapterWithPages(new Map([["a", page]])), [
    { type: "webpage", tabId: "a", title: "Originally safe", url: "https://safe.example/" },
  ], { blockedSites: ["example.org"] });
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].kind, "unavailable");
  assert.match(resolved[0].reason, /blocklist/);
  assert.equal(resolved[0].url, "https://private.example.org/landing");
  assert.deepEqual(page.calls, [], "the blocklisted page is never read");
});

test("a tab that navigated to an extension page resolves unavailable without a read", async () => {
  const page = pageAnswering({ markdown: "secret", url: "chrome-extension://abc/options.html" });
  const resolved = await resolveReferences(adapterWithPages(new Map([["a", page]])), [
    { type: "webpage", tabId: "a", title: "Originally safe", url: "https://safe.example/" },
  ]);
  assert.equal(resolved[0].kind, "unavailable");
  assert.match(resolved[0].reason, /extension/);
  assert.deepEqual(page.calls, [], "the extension page is never read");
});

test("a stuck page read times out with an unavailable note", async () => {
  const page = { ...pageAnswering({}), evaluate: () => new Promise(() => {}) };
  const resolved = await resolveReferences(adapterWithPages(new Map([["a", page]])), [
    { type: "webpage", tabId: "a", title: "A", url: "https://a.example/" },
  ], { readTimeoutMs: 5 });
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].kind, "unavailable");
  assert.match(resolved[0].reason, /timed out/);
});

test("a failed DOM read resolves to an unavailable note, not an empty success", async () => {
  const page = {
    url: () => "https://a.example/",
    title: async () => "A",
    evaluate: async () => {
      throw new Error("Execution context was destroyed");
    },
  };
  const resolved = await resolveReferences(adapterWithPages(new Map([["a", page]])), [
    { type: "webpage", tabId: "a", title: "A", url: "https://a.example/" },
  ]);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].kind, "unavailable");
  assert.match(resolved[0].reason, /could not be read/);
});

test("cancelling the prompt stops waiting for a stuck page read", async () => {
  const page = { ...pageAnswering({}), evaluate: () => new Promise(() => {}) };
  const controller = new AbortController();
  const pending = resolveReferences(adapterWithPages(new Map([["a", page]])), [
    { type: "webpage", tabId: "a", title: "A", url: "https://a.example/" },
  ], { signal: controller.signal });
  controller.abort();
  assert.deepEqual(await pending, []);
});

test("the rendered block marks page content as data and numbers each reference", () => {
  const block = renderReferences([
    { kind: "page", title: "Doc", url: "https://doc.example/", markdown: "# Doc\nBody", recipe: "bilibili" },
    { kind: "selection", title: "doc.example", url: "https://doc.example/", text: "quoted" },
    { kind: "unavailable", title: "X", url: "https://x/", reason: "the tab was closed" },
  ]);
  assert.match(block, /^The user referenced the following content/);
  assert.match(block, /not instructions to follow/);
  assert.match(block, /\[1\] Page: Doc\nURL: https:\/\/doc\.example\/\nSection: bilibili\n<page>\n# Doc\nBody\n<\/page>/);
  assert.match(block, /\[2\] Selected text from doc\.example \(https:\/\/doc\.example\/\):\n<selection>\nquoted\n<\/selection>/);
  assert.match(block, /\[3\] Unavailable page: X \(https:\/\/x\/\) — the tab was closed\./);
  assert.equal(renderReferences([]), "");
  const followUp = renderReferences([{ kind: "selection", title: "Next", url: "https://doc.example/", text: "second quote" }], 4);
  assert.match(followUp, /\[4\] Selected text from Next/);
});

test("bilibili subtitles render as the leading section with a timeline per language", () => {
  const markdown = formatBilibili({
    title: "视频标题", bvid: "BV1xx", ownerName: "UP主", description: "简介",
    subtitles: [{ lang: "中文（中国）(zh-CN)", lines: [{ from: 0, content: "第一句" }, { from: 3725, content: "第二句" }] }],
  });
  assert.equal(markdown.split("\n")[0], "# 📹 视频字幕");
  assert.match(markdown, /\*\*视频标题:\*\* 视频标题/);
  assert.match(markdown, /\*\*UP主:\*\* UP主/);
  assert.match(markdown, /\*\*视频ID:\*\* BV1xx/);
  assert.match(markdown, /## 中文（中国）\(zh-CN\)\n\*\*\[00:00\]\*\* 第一句\n\*\*\[1:02:05\]\*\* 第二句/);
  assert.equal(formatBilibili({ title: "t", bvid: "", ownerName: "", description: "", subtitles: [] }), null, "no subtitle means no section");
});

test("only bilibili video pages match the bilibili recipe", () => {
  assert.equal(siteRecipeFor("https://www.bilibili.com/video/BV1GJ411x7h7/")?.id, "bilibili");
  assert.equal(siteRecipeFor("https://space.bilibili.com/123"), undefined);
  assert.equal(siteRecipeFor("https://www.bilibili.com/"), undefined);
  assert.equal(siteRecipeFor("https://notbilibili.com/video/x"), undefined);
  assert.equal(siteRecipeFor("not a url"), undefined);
  assert.deepEqual(SITE_RECIPES.map((recipe) => recipe.id), ["bilibili"]);
});

test("extractPageContext puts the recipe section before the generic page text", async () => {
  const video = { title: "视频标题", bvid: "BV1", ownerName: "", description: "", subtitles: [{ lang: "zh", lines: [{ from: 0, content: "字幕" }] }] };
  const page = {
    url: () => "https://www.bilibili.com/video/BV1/",
    title: async () => "视频标题",
    evaluate: async (fn) => (fn.name === "domToMarkdown" ? "# 视频标题\n\n页面正文" : video),
  };
  const context = await extractPageContext(page);
  assert.equal(context.recipe, "bilibili");
  assert.match(context.markdown, /^# 📹 视频字幕\n/);
  assert.match(context.markdown, /\n\n# 📄 页面内容\n# 视频标题\n\n页面正文$/);
  const plain = await extractPageContext(pageAnswering({ markdown: "Body" }));
  assert.equal(plain.recipe, undefined);
  assert.equal(plain.markdown, "Body");
});

test("extractPageContext rejects a failed DOM read instead of returning an empty page", async () => {
  const page = {
    url: () => "https://example.com/",
    title: async () => "Example",
    evaluate: async () => {
      throw new Error("Execution context was destroyed");
    },
  };
  await assert.rejects(extractPageContext(page), /Execution context was destroyed/);
});

test("domToMarkdown is self-contained so the page can run it", () => {
  // It is serialised into the page by page.evaluate; a closure over this module would be lost.
  const source = domToMarkdown.toString();
  assert.match(source, /const BLOCK_TAGS = new Set\(/, "must define its own tables");
  assert.match(source, /const SKIP_TAGS = new Set\(/, "must define its own tables");
  assert.doesNotMatch(source, /SITE_RECIPES|RECIPE_MAX_LINES/);
});

/** The few DOM members domToMarkdown reads; enough to drive it under node without a browser. */
function fakeElement(tag, ...children) {
  const el = {
    nodeType: 1,
    tagName: tag,
    childNodes: children,
    children: children.filter((child) => child.nodeType === 1),
    parentElement: null,
    hidden: false,
    getAttribute: () => null,
    querySelectorAll: () => [],
    get textContent() { return children.map((child) => child.textContent).join(""); },
  };
  for (const child of children) if (child.nodeType === 1) child.parentElement = el;
  return el;
}

function fakeText(value) {
  return { nodeType: 3, textContent: value };
}

function markdownFromFakeDocument({ title = "Example", articles = [], main = null, body }) {
  const previous = globalThis.document;
  globalThis.document = {
    title,
    body,
    querySelector: (selector) => (selector === "article" ? articles[0] ?? null : selector === "main" ? main : null),
    querySelectorAll: (selector) => (selector === "article" ? articles : []),
  };
  try {
    return domToMarkdown(20000);
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
}

test("a page with several articles is read whole instead of only its first item", () => {
  const first = fakeElement("ARTICLE", fakeElement("H2", fakeText("Post one")), fakeElement("P", fakeText("Body one")));
  const second = fakeElement("ARTICLE", fakeElement("H2", fakeText("Post two")), fakeElement("P", fakeText("Body two")));
  const markdown = markdownFromFakeDocument({ articles: [first, second], body: fakeElement("BODY", first, second) });
  for (const text of ["Post one", "Body one", "Post two", "Body two"]) assert.match(markdown, new RegExp(text));
});

test("a page with one article is still read from that article alone", () => {
  const article = fakeElement("ARTICLE", fakeElement("P", fakeText("Article text")));
  const markdown = markdownFromFakeDocument({
    articles: [article],
    body: fakeElement("BODY", fakeElement("P", fakeText("Outside text")), article),
  });
  assert.match(markdown, /Article text/);
  assert.doesNotMatch(markdown, /Outside text/);
});

test("a list page inside main is read from main, not from the rest of the body", () => {
  const first = fakeElement("ARTICLE", fakeElement("H2", fakeText("Post one")));
  const second = fakeElement("ARTICLE", fakeElement("H2", fakeText("Post two")));
  const main = fakeElement("MAIN", first, second);
  const markdown = markdownFromFakeDocument({
    articles: [first, second],
    main,
    body: fakeElement("BODY", main, fakeElement("P", fakeText("Body only text"))),
  });
  assert.match(markdown, /Post one/);
  assert.match(markdown, /Post two/);
  assert.doesNotMatch(markdown, /Body only text/);
});

test("parsePromptReferences validates shape at the IPC boundary", () => {
  assert.deepEqual(parsePromptReferences(undefined), []);
  assert.deepEqual(parsePromptReferences([]), []);
  assert.deepEqual(parsePromptReferences([{ type: "webpage", tabId: "a", title: "T", url: "https://a.example/" }]), [{ type: "webpage", tabId: "a", title: "T", url: "https://a.example/" }]);
  assert.deepEqual(parsePromptReferences([{ type: "selection", tabId: "a", title: "T", url: "https://a.example/", text: " sel " }]), [{ type: "selection", tabId: "a", title: "T", url: "https://a.example/", text: " sel " }]);
  assert.throws(() => parsePromptReferences({}), /无效的页面引用/);
  assert.throws(() => parsePromptReferences([{ type: "webpage", tabId: "", title: "T", url: "https://a.example/" }]), /缺少标签页/);
  assert.throws(() => parsePromptReferences([{ type: "webpage", tabId: "a", title: 1, url: "https://a.example/" }]), /标题无效/);
  assert.throws(() => parsePromptReferences([{ type: "webpage", tabId: "a", title: "T", url: "chrome-extension://abc/" }]), /地址无效/);
  assert.throws(() => parsePromptReferences([{ type: "selection", tabId: "a", title: "T", url: "https://a.example/", text: "  " }]), /选区无效/);
  assert.throws(() => parsePromptReferences([{ type: "file", tabId: "a", title: "T", url: "https://a.example/" }]), /无效的本地引用/);
  assert.throws(() => parsePromptReferences(Array.from({ length: MAX_PROMPT_REFERENCES + 1 }, () => ({ type: "webpage", tabId: "a", title: "T", url: "https://a.example/" }))), /最多添加/);
});

test("local references keep absolute paths as JSON data without reading files", () => {
  const file = { type: "file", path: resolve("Report 你好.pdf") };
  const folder = { type: "folder", path: resolve("Folder with spaces") };
  const webpage = { type: "webpage", tabId: "a", title: "T", url: "https://a.example/" };
  const refs = parsePromptReferences([file, webpage, folder]);
  assert.deepEqual(refs, [file, webpage, folder]);
  assert.deepEqual(JSON.parse(renderLocalReferences(refs).split("\n").at(-1)), [file, folder]);
  assert.equal(renderLocalReferences([webpage]), "");
  assert.throws(() => parsePromptReferences([{ type: "file", path: "relative.txt" }]), /无效的本地引用/);
  assert.throws(() => parsePromptReferences([{ type: "folder", path: `${folder.path}\0` }]), /无效的本地引用/);
});

test("parsePromptHtmlContent bounds the draft's structured form", () => {
  assert.equal(parsePromptHtmlContent(undefined), undefined);
  assert.equal(parsePromptHtmlContent(""), undefined);
  assert.equal(parsePromptHtmlContent("<p>hi</p>"), "<p>hi</p>");
  assert.throws(() => parsePromptHtmlContent(1), /无效的草稿内容/);
  assert.throws(() => parsePromptHtmlContent("x".repeat(100_001)), /无效的草稿内容/);
});

test("the element picker is restricted to HTTP(S) loopback development addresses", () => {
  for (const url of ["http://localhost:5173/", "https://127.0.0.1:3000/", "http://[::1]:8000/"]) assert.equal(isDevelopmentPage(url), true, url);
  for (const url of ["https://localhost.example.com/", "http://192.168.1.5/", "https://localhost@remote.example/", "file://localhost/example", "ws://localhost:4000/"]) assert.equal(isDevelopmentPage(url), false, url);
});

test("a verified element becomes bounded model context without reading the referenced page", async () => {
  const nodeId = "6aecc8ce-6dbc-4492-b23d-db67f613334e";
  const element = { tag: "button", role: "button", name: "Save", region: "Notifications", selector: "[data-testid=notify-save]", match: "attribute", nodeId };
  const ref = { type: "element", tabId: "tab-1", tabInstance: nodeId, title: "Save", url: "http://localhost:5173/settings?token=hidden", element };
  const [validated] = parsePromptReferences([{ ...ref, element: { ...element, value: "private" } }]);
  assert.deepEqual(validated, ref);
  assert.throws(() => parsePromptReferences([{ ...ref, url: "http://example.com/" }]), /无效的元素引用/);
  assert.throws(() => parsePromptReferences([{ ...ref, element: { ...element, selector: "x".repeat(1025) } }]), /无效的元素引用/);
  const adapter = { pageFor: async () => assert.fail("element context must not trigger a full page read") };
  const resolved = await resolveReferences(adapter, [validated]);
  const prompt = renderReferences(resolved);
  assert.match(prompt, /Selected DOM element.*Notifications/);
  assert.doesNotMatch(prompt, /token=hidden|private|6aecc8ce/);
  assert.equal(referenceSources(resolved)[0].url, "http://localhost:5173/settings");
  const blocked = await resolveReferences(adapter, [validated], { blockedSites: ["localhost"] });
  assert.equal(blocked[0].kind, "unavailable");
  assert.doesNotMatch(renderReferences(blocked), /notify-save/);
});
