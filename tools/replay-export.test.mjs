import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";

register("./ts-resolve.mjs", import.meta.url);

// The replay export renders a conversation the way the history replay shows it, as one self-contained
// HTML document (PRD §10 第 78 项). Node has no window, so t() answers in English here.
const { escapeHtml, inlineHtml, markdownHtml, renderReplayHtml } = await import("../apps/desktop/src/renderer/src/replay-export.ts");
const { replayFileName, replayHtml, REPLAY_HTML_MAX } = await import("../apps/desktop/src/main/replay-export-file.ts");

const image = "data:image/png;base64,iVBORw0KGgo=";
const startedAt = "2026-12-22T10:00:00.000Z";

function conversation(overrides = {}) {
  return {
    id: "c1",
    title: "Quarterly <report> & notes",
    mode: "local",
    sessionFile: "/tmp/sessions/c1.jsonl",
    project: { id: "p1", name: "Reports", path: "/tmp/reports" },
    turns: [
      {
        id: "t1", startedAt, endedAt: "2026-12-22T10:00:13.000Z", text: "Summarize the <table> & make a chart", mode: "local",
        providerName: "Fixture", modelId: "test", modelName: "Test Model", outcome: "done", sessionFile: "/tmp/sessions/c1.jsonl", projectName: "Reports",
        references: [{ type: "webpage", tabId: "a", title: "Sales Q4", url: "https://example.test/sales" }, { type: "folder", path: "/tmp/reports/raw" }],
        attachments: [{ file: "attachment-1.png", name: "shot.png", mimeType: "image/png" }], images: [image], imageNames: ["shot.png"],
        events: [
          { kind: "tool", id: 1, callId: "c1", phase: "start", tool: "bash", input: JSON.stringify({ command: "ls -la" }) },
          { kind: "tool", id: 2, callId: "c1", phase: "end", tool: "bash", output: "total 0\n<script>alert(1)</script>", durationMs: 3200, exitCode: 0, isError: false },
          { kind: "browser-receipt", id: 3, requestId: "r1", status: "ok", result: { status: "ok" }, issues: [], outcome: {} },
          { kind: "file", id: 4, path: "/tmp/reports/out/report.docx" },
          { kind: "thinking", id: 5, text: "Plan the summary first." },
          { kind: "sources", id: 6, sources: [{ title: "Sales Q4", url: "https://example.test/sales" }] },
          { kind: "message", id: 7, text: "## Result\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nDone. See [bad](javascript:alert(1)) and https://example.test/x." },
          { kind: "usage", id: 8, input: 1200, output: 345 },
          { kind: "done", id: 9, completion: "done", sessionFile: "/tmp/sessions/c1.jsonl" },
        ],
      },
    ],
    ...overrides,
  };
}

test("escapes every piece of user and model text", () => {
  assert.equal(escapeHtml(`<a href="x">'&`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;");
  assert.equal(inlineHtml("`<b>` *i* **b** ~~d~~"), "<code>&lt;b&gt;</code> <em>i</em> <strong>b</strong> <del>d</del>");
});

test("only web addresses become links", () => {
  assert.equal(inlineHtml("[bad](javascript:alert)"), "bad");
  assert.equal(inlineHtml("[ok](https://example.test/a?b=1&c=2)"), '<a href="https://example.test/a?b=1&amp;c=2" rel="noopener noreferrer">ok</a>');
  assert.equal(inlineHtml("see https://example.test/x."), 'see <a href="https://example.test/x" rel="noopener noreferrer">https://example.test/x</a>.');
  const detail = conversation();
  detail.turns[0].references = [{ type: "webpage", tabId: "a", title: "Bad page", url: "javascript:alert(1)" }, { type: "selection", tabId: "a", title: "Mail", url: "mailto:a@example.test", text: "t" }];
  detail.turns[0].events[5].sources = [{ title: "Bad source", url: "javascript:alert(1)" }];
  const html = renderReplayHtml(detail).html;
  assert.ok(!html.includes('href="javascript:'), "a javascript: address never becomes a link, not as a reference, a source or inline text");
  assert.match(html, /<li>Bad page<\/li>/, "a refused reference keeps its title as text");
  assert.match(html, /<li><a href="mailto:a@example\.test" rel="noopener noreferrer">Mail \(selection\)<\/a><\/li>/);
  assert.match(html, /<ul class="sources"><li>Bad source<\/li><\/ul>/);
});

test("a local file link stays its label: the export never carries a path on this machine", () => {
  assert.equal(inlineHtml("[report.png](</Users/me/Pictures/report.png>)"), "report.png");
  assert.equal(inlineHtml("[a](/tmp/a.png:12)"), "a");
  assert.equal(inlineHtml("![alt](/tmp/a.png)"), "!alt");
  assert.equal(inlineHtml("saved at /tmp/a.png"), "saved at /tmp/a.png");
});

test("renders the panel's Markdown blocks to HTML", () => {
  const html = markdownHtml("# Title\n\n- one\n- [x] two\n\n```js\n<b>()\n```\n\n> q\n\n---");
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<ul><li>one<\/li><li class="task"><input type="checkbox" disabled checked> two<\/li><\/ul>/);
  assert.match(html, /<pre><code>&lt;b&gt;\(\)<\/code><\/pre>/);
  assert.match(html, /<blockquote>q<\/blockquote>/);
  assert.ok(html.includes("<hr>"));
  assert.match(markdownHtml("| A | B |\n|---|---|\n| 1 | 2 |"), /<table><thead><tr><th>A<\/th><th>B<\/th><\/tr><\/thead><tbody><tr><td>1<\/td><td>2<\/td><\/tr><\/tbody><\/table>/);
});

test("the document is self-contained, escaped and carries the turn as the replay shows it", () => {
  const { name, html } = renderReplayHtml(conversation());
  assert.equal(name, "Quarterly -report- & notes-replay.html");
  assert.match(html, /^<!doctype html>/);
  assert.ok(html.startsWith("<!doctype html>"), "no leading whitespace");
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">/);
  assert.ok(!/<script[\s>]/i.test(html), "no script element survives");
  assert.match(html, /<title>Quarterly &lt;report&gt; &amp; notes<\/title>/);
  assert.match(html, /<p class="prompt">Summarize the &lt;table&gt; &amp; make a chart<\/p>/);
  assert.match(html, /<img src="data:image\/png;base64,iVBORw0KGgo=" alt="shot.png">/);
  assert.match(html, /<a href="https:\/\/example\.test\/sales" rel="noopener noreferrer">Sales Q4<\/a>/);
  assert.match(html, /<code>\/tmp\/reports\/raw<\/code>/);
  // The step's label comes from the panel's tool table, which is Chinese in every UI language for now;
  // the export's own words (state, duration) follow the UI language.
  assert.match(html, /<span class="label">Run terminal command<\/span><span class="status">Done<\/span><span class="duration">3\.2 s<\/span><span class="exit">exit 0<\/span>/);
  assert.match(html, /<pre class="cmd">ls -la<\/pre><pre class="out">total 0\n&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/pre>/);
  assert.match(html, /<code class="path">\/tmp\/reports\/out\/report\.docx<\/code>/);
  assert.match(html, /<details class="thinking"><summary>Thinking<\/summary><pre>Plan the summary first\.<\/pre><\/details>/);
  assert.match(html, /<h2>Result<\/h2>/);
  assert.match(html, /<table><thead><tr><th>A<\/th><th>B<\/th>/);
  assert.ok(html.includes("and <a href=\"https://example.test/x\" rel=\"noopener noreferrer\">https://example.test/x</a>"));
  assert.ok(!html.includes('href="javascript:'), "a javascript: address never becomes a link");
  assert.match(html, /<div class="footer">Local · Test Model · Done · .* · 13\.0 s · 1200 in \/ 345 out tokens · Reports<\/div>/);
  assert.match(html, /<div class="meta">Local · Reports · 1 turn · .* · Test Model · 1200 in \/ 345 out tokens in total · 1 tool calls · Exported .*<\/div>/);
  assert.match(html, /<details class="steps"><summary>Steps · 2 · 13\.0 s<\/summary>/);
  assert.ok(html.indexOf("class=\"steps\"") < html.indexOf("class=\"agent\""), "the steps come before the reply they led to");
});

test("a turn without an outcome reads as unfinished and an errored reply keeps its text", () => {
  const detail = conversation();
  detail.turns[0].outcome = undefined;
  detail.turns[0].endedAt = undefined;
  detail.turns[0].events = [{ kind: "error", id: 1, message: "model <failed>", sessionId: "" }];
  const { html } = renderReplayHtml(detail);
  assert.match(html, /<div class="footer">Local · Test Model · Unfinished · [^<]*<\/div>/);
  assert.match(html, /<div class="agent error"><p>model &lt;failed&gt;<\/p><\/div>/);
  assert.ok(!html.includes("class=\"result"), "the replay keeps outcome rows to the turn footer, as the history replay does");
});

test("browser receipts show their own status once in the export language", () => {
  const detail = conversation();
  const receipt = detail.turns[0].events[2];
  detail.turns[0].events.push(
    { ...receipt, id: 10, status: "uncertain" },
    { ...receipt, id: 11, requestId: "r2", status: "queued" },
  );
  const { html } = renderReplayHtml(detail);
  const receipts = [...html.matchAll(/<span class="label">Browser task<\/span><span class="status">([^<]+)<\/span>/g)];
  assert.deepEqual(receipts.map((match) => match[1]), ["Result unverified", "No completion result"]);
});

test("an image that is not a data URL is left out, a data URL with quotes cannot leave its attribute, and a huge output is cut with a marker", () => {
  const detail = conversation();
  detail.turns[0].events[1].output = "x".repeat(70_000);
  const { html } = renderReplayHtml(detail);
  assert.match(html, /\n… \[output truncated\]/);
  const quoted = conversation();
  quoted.turns[0].images = ['data:image/png;base64,iVBORw0KGgo=" onmouseover="alert(1)'];
  const escaped = renderReplayHtml(quoted).html;
  assert.match(escaped, /<img src="data:image\/png;base64,iVBORw0KGgo=&quot; onmouseover=&quot;alert\(1\)" alt="shot\.png">/);
  assert.ok(!escaped.includes('onmouseover="alert'), "the quote is escaped, so no second attribute is born");
  const remote = conversation();
  remote.turns[0].images = ["https://evil.test/x.png"];
  assert.ok(!renderReplayHtml(remote).html.includes("evil.test"), "only data URLs ride as images");
});

test("a conversation without a session file gets one footer per turn and no replay note", () => {
  const detail = conversation({ sessionFile: undefined });
  detail.turns[0].sessionFile = undefined;
  detail.turns[0].events[8].sessionFile = undefined;
  const { html } = renderReplayHtml(detail);
  assert.equal(html.split("class=\"footer\"").length - 1, 1, "exactly the export's own footer");
  assert.ok(!html.includes("class=\"goal\""), "the replay's own mode line and its no-session note are not repeated");
  assert.match(html, /<div class="footer">Local · Test Model · Done · /);
});

test("normalizes the file name the save dialog proposes", () => {
  assert.equal(replayFileName("Quarterly report", "replay"), "Quarterly report.html");
  assert.equal(replayFileName("../../etc/passwd", "replay"), "etc-passwd.html");
  assert.equal(replayFileName("a/b\\c:d*e?f\"g<h>i|j", "replay"), "a-b-c-d-e-f-g-h-i-j.html");
  assert.equal(replayFileName("  spaced   name  .HTML ", "replay"), "spaced name.html");
  assert.equal(replayFileName(".hidden", "replay"), "hidden.html");
  assert.equal(replayFileName("\u0000\u001f", "replay"), "replay.html");
  assert.equal(replayFileName(42, "replay"), "replay.html");
  assert.equal(replayFileName("x".repeat(500), "replay").length, 200 + ".html".length);
  // The cap counts UTF-8 bytes, so a long CJK title still fits the 255 bytes macOS allows a file name.
  const cjk = replayFileName("季".repeat(300), "replay");
  assert.equal(cjk, "季".repeat(66) + ".html");
  assert.ok(Buffer.byteLength(cjk) <= 255);
});

test("refuses a document that is not text or is too large", () => {
  assert.deepEqual(replayHtml("<!doctype html>"), { ok: true, html: "<!doctype html>" });
  assert.deepEqual(replayHtml(null), { ok: false, reason: "not-text" });
  assert.deepEqual(replayHtml({ html: "x" }), { ok: false, reason: "not-text" });
  assert.deepEqual(replayHtml("x".repeat(REPLAY_HTML_MAX + 1)), { ok: false, reason: "too-large" });
});
