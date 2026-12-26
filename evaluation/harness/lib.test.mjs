// Unit tests for evaluation/harness/lib.mjs — no browser, no provider, no live environment.
// Run: node evaluation/harness/lib.test.mjs

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const { aggregateRun, claimsPublished, compareRuns, compareStatistics, failureSnapshot, findPiBrowserSession, loadResume, piBrowserSessionMetrics, probeResearchSource, readDebugPort, resumeKey, selectCases, wireWindowMetrics } = await import("./lib.mjs");

function tempDir() {
  return mkdtempSync(join(tmpdir(), "pibrowser-eval-lib-"));
}

test("piBrowserSessionMetrics counts toolCall items, model turns, and flags contamination", () => {
  const dir = tempDir();
  const session = join(dir, "s.jsonl");
  writeFileSync(session, [
    JSON.stringify({ type: "session", cwd: "/tmp" }),
    JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: "do the thing" }] } }),
    JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "thinking" }, { type: "toolCall", name: "bash", arguments: { command: "cat /x" } }] } }),
    JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "done" }] } }),
    JSON.stringify({ type: "message", message: { role: "toolResult", content: "found in personal/OpenAgentBrowser/docs" } }),
    JSON.stringify({ type: "message", message: { role: "toolResult", content: "found in personal/pibrowser/docs" } }),
    "not json at all",
  ].join("\n") + "\n");
  const metrics = piBrowserSessionMetrics(session);
  assert.equal(metrics.toolCalls, 1);
  assert.equal(metrics.modelTurns, 2);
  assert.equal(metrics.toolNames.bash, 1);
  assert.equal(metrics.contaminated, true);
  // Both checkout paths count: sessions recorded before and after the product identifier changed.
  assert.ok(metrics.contaminationHits.includes("personal/OpenAgentBrowser"));
  assert.ok(metrics.contaminationHits.includes("personal/pibrowser"));
  rmSync(dir, { recursive: true, force: true });
});

test("piBrowserSessionMetrics tolerates a missing file", () => {
  const metrics = piBrowserSessionMetrics(join(tempDir(), "missing.jsonl"));
  assert.equal(metrics.toolCalls, 0);
  assert.equal(metrics.contaminated, false);
});

test("piBrowserSessionMetrics counts browser_js runs and missing effect declarations", () => {
  const dir = tempDir();
  const session = join(dir, "s.jsonl");
  writeFileSync(session, [
    JSON.stringify({ type: "message", message: { role: "assistant", content: [
      { type: "toolCall", name: "browser_js", arguments: { action: "run", code: "return 1", effect: "read" } },
      { type: "toolCall", name: "browser_js", arguments: { action: "run", code: "return 2" } }, // effect omitted, gate rejects
      { type: "toolCall", name: "browser_js", arguments: { code: "return 3" } }, // action defaults to run, effect omitted
      { type: "toolCall", name: "browser_js", arguments: { code: "return 4", effect: "mutate", request_id: "r1" } }, // defaults to run, effect declared
      { type: "toolCall", name: "browser_js", arguments: { action: "list_tabs" } }, // not a run
      { type: "toolCall", name: "browser_js", arguments: { action: "read_source" } }, // not a run
      { type: "toolCall", name: "browser_js", arguments: JSON.stringify({ action: "run", code: "return 5" }) }, // stringified run without effect
      { type: "toolCall", name: "browser_js", arguments: "bare code, not json" }, // unclassifiable, skipped
    ] } }),
  ].join("\n") + "\n");
  const metrics = piBrowserSessionMetrics(session);
  assert.equal(metrics.toolCalls, 8);
  assert.equal(metrics.browserJsRuns, 5); // run-shaped calls with parseable arguments only
  assert.equal(metrics.effectMissing, 3); // runs 2, 3, and the stringified run above
  rmSync(dir, { recursive: true, force: true });
});

test("findPiBrowserSession matches the newest prompt-matching file after sinceMs", () => {
  const dir = tempDir();
  const old = join(dir, "old.jsonl");
  const fresh = join(dir, "fresh.jsonl");
  const prompt = "The active tab has a button #scripted";
  for (const f of [old, fresh]) writeFileSync(f, JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: prompt + " and more" }] } }) + "\n");
  const now = Date.now();
  utimesSync(old, new Date(now - 60_000), new Date(now - 60_000));
  utimesSync(fresh, new Date(now), new Date(now));
  assert.equal(findPiBrowserSession(prompt, now - 5000, dir).path, fresh);
  assert.equal(findPiBrowserSession(prompt, now + 60_000, dir), null); // nothing new enough
  assert.equal(findPiBrowserSession("completely different prompt", now - 120_000, dir), null); // no text match
  rmSync(dir, { recursive: true, force: true });
});

test("findPiBrowserSession matches when the user message follows a >20 KB system prompt", () => {
  const dir = tempDir();
  const session = join(dir, "long.jsonl");
  const prompt = "当前标签页有一个纯文本附件下载链接（Download vault note）";
  const head = JSON.stringify({ type: "message", message: { role: "system", content: "x".repeat(25_000) } });
  const body = JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: prompt }] } });
  writeFileSync(session, `${head}\n${body}\n`);
  const now = Date.now();
  utimesSync(session, new Date(now), new Date(now));
  assert.equal(findPiBrowserSession(prompt, now - 5000, dir).path, session);
  rmSync(dir, { recursive: true, force: true });
});

test("findPiBrowserSession ignores a prompt echoed in a later session's tool results", () => {
  const dir = tempDir();
  const own = join(dir, "own.jsonl");
  const later = join(dir, "later.jsonl");
  const prompt = "打开 https://example.com ，读取页面标题并回复给我。";
  writeFileSync(own, JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: prompt }] } }) + "\n");
  // A later case's tab listing carries the earlier prompt as a stale tab title (toolResult), never as its own user message.
  writeFileSync(later, [
    JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: "another case prompt" }] } }),
    JSON.stringify({ type: "message", message: { role: "toolResult", content: [{ type: "text", text: `{"tabs":[{"title":"${prompt}"}]}` }] } }),
  ].join("\n") + "\n");
  const now = Date.now();
  utimesSync(own, new Date(now - 3000), new Date(now - 3000));
  utimesSync(later, new Date(now), new Date(now));
  assert.equal(findPiBrowserSession(prompt, now - 10_000, dir).path, own);
  rmSync(dir, { recursive: true, force: true });
});

test("findPiBrowserSession matches a prompt whose {SETUP_HTTP} placeholder was replaced before sending", () => {
  const dir = tempDir();
  const session = join(dir, "placeholder.jsonl");
  const prompt = "当前标签页是「今日待办」应用的需求文档，待办应用运行在 {SETUP_HTTP}/todo-app.html 。请按需求文档逐条做功能测试";
  const sent = prompt.replace("{SETUP_HTTP}", "http://127.0.0.1:4310");
  writeFileSync(session, JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: sent }] } }) + "\n");
  const now = Date.now();
  utimesSync(session, new Date(now), new Date(now));
  assert.equal(findPiBrowserSession(prompt, now - 5000, dir).path, session);
  rmSync(dir, { recursive: true, force: true });
});

test("wireWindowMetrics counts function_call items and flags contamination in the window", () => {
  const dir = tempDir();
  const wire = join(dir, "mitm.jsonl");
  const entries = [
    { at: 1000, kind: "resp", url: "https://x/responses", body: '{"a":[{"type":"function_call"},{"type":"function_call"}]}' },
    { at: 1005, kind: "resp", url: "https://x/responses", body: '{"a":[{"type":"function_call"}]}' },
    { at: 2000, kind: "resp", url: "https://x/responses", body: '{"a":[{"type":"function_call"}]}' }, // outside window
    { at: 1002, kind: "resp", url: "https://x/other", body: '{"type":"function_call"}' }, // not a responses call
    { at: 1001, kind: "req", url: "https://x/responses", body: 'input mentions evaluation/cases' },
  ];
  writeFileSync(wire, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  const metrics = wireWindowMetrics({ fromSec: 1000, toSec: 1010, wireFile: wire });
  assert.equal(metrics.functionCalls, 3);
  assert.equal(metrics.responses, 2);
  assert.equal(metrics.contaminated, true);
  assert.ok(metrics.contaminationHits.includes("evaluation/cases"));
  rmSync(dir, { recursive: true, force: true });
});

test("wireWindowMetrics counts one streaming function_call once across added/done events", () => {
  const dir = tempDir();
  const wire = join(dir, "mitm.jsonl");
  const sse = [
    'data: {"type":"response.output_item.added","item":{"type":"function_call","call_id":"call_a","name":"exec_command"}}',
    'data: {"type":"response.output_item.done","item":{"type":"function_call","call_id":"call_a","name":"exec_command"}}',
    'data: {"type":"response.output_item.added","item":{"type":"function_call","call_id":"call_b","name":"exec_command"}}',
    'data: {"type":"response.output_item.done","item":{"type":"function_call","call_id":"call_b","name":"exec_command"}}',
  ].join("\n");
  writeFileSync(wire, JSON.stringify({ at: 1000, kind: "resp", url: "https://x/responses", body: sse }) + "\n");
  const metrics = wireWindowMetrics({ fromSec: 990, toSec: 1010, wireFile: wire });
  assert.equal(metrics.functionCalls, 2);
  rmSync(dir, { recursive: true, force: true });
});

test("wireWindowMetrics counts an id-less streaming function_call once across added/done events", () => {
  const dir = tempDir();
  const wire = join(dir, "mitm.jsonl");
  const sse = [
    'data: {"type":"response.output_item.added","item":{"type":"function_call","name":"exec_command"}}',
    'data: {"type":"response.output_item.done","item":{"type":"function_call","name":"exec_command"}}',
  ].join("\n");
  writeFileSync(wire, JSON.stringify({ at: 1000, kind: "resp", url: "https://x/responses", body: sse }) + "\n");
  const metrics = wireWindowMetrics({ fromSec: 990, toSec: 1010, wireFile: wire });
  assert.equal(metrics.functionCalls, 1);
  rmSync(dir, { recursive: true, force: true });
});

test("loadResume returns records and ids, ignoring a truncated last line", () => {
  const dir = tempDir();
  const file = join(dir, "run.jsonl");
  writeFileSync(file, JSON.stringify({ id: "c1", ok: true }) + "\n" + JSON.stringify({ id: "c2", ok: false }) + "\n" + '{"id": "c3", ok');
  const { doneIds, records } = loadResume(file);
  assert.deepEqual(doneIds, ["c1", "c2"]);
  assert.equal(records.length, 2);
  rmSync(dir, { recursive: true, force: true });
});

test("loadResume retries driver aborts and blocked sources while retaining their evidence", () => {
  const dir = tempDir();
  const file = join(dir, "run.jsonl");
  writeFileSync(file, [
    { id: "c1", rep: 1, ok: true },
    { id: "c2", rep: 1, ok: false, wedged: true, detail: "driver deadline" },
    { id: "c18", rep: 1, ok: false, blockedBy: "external-source" },
    { id: "c18", rep: 2, ok: false, blockedBy: "external-source" },
    { id: "c18", rep: 1, ok: true },
  ].map((record) => JSON.stringify(record)).join("\n") + "\n");
  const { doneIds, records } = loadResume(file, 2);
  assert.deepEqual(doneIds, ["c1#1", "c18#1"]);
  assert.equal(records.length, 5);
  rmSync(dir, { recursive: true, force: true });
});

test("the research source preflight distinguishes a reachable page, HTTP failure and timeout", async () => {
  const server = createServer((req, res) => {
    assert.equal(req.method, "GET");
    if (req.url === "/slow") return;
    res.writeHead(req.url === "/wiki" ? 200 : 503).end("source");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const origin = "http://127.0.0.1:" + server.address().port;
    assert.equal(await probeResearchSource(origin + "/wiki"), null);
    assert.equal(await probeResearchSource(origin + "/unavailable"), "HTTP 503");
    assert.equal(await probeResearchSource(origin + "/slow", 30), "请求超时");
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test("failureSnapshot writes a json file and returns its path", () => {
  const dir = tempDir();
  const path = failureSnapshot({ runDir: dir, caseId: "c33", record: { ok: false, detail: "x" }, extra: { openPages: ["about:blank"] } });
  const snapshot = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(snapshot.case, "c33");
  assert.equal(snapshot.record.ok, false);
  assert.deepEqual(snapshot.extra.openPages, ["about:blank"]);
  rmSync(dir, { recursive: true, force: true });
});

const CASES = {
  _meta: { pinned: ["c1", "c9"] },
  cases: [
    { id: "c1", prompt: "one" },
    { id: "c2", prompt: "two" },
    { id: "c3", prompt: "skip me" },
    { id: "c9", prompt: "nine" },
  ],
};

test("selectCases takes all cases, a listed subset, or the pinned set, never two selections", () => {
  assert.deepEqual(selectCases(CASES).map((c) => c.id), ["c1", "c2", "c9"]); // skip-prompt cases stay out
  assert.deepEqual(selectCases(CASES, { only: ["c2"] }).map((c) => c.id), ["c2"]);
  assert.deepEqual(selectCases(CASES, { pinned: true }).map((c) => c.id), ["c1", "c9"]);
  assert.deepEqual(selectCases({ cases: [] }, { pinned: true }), []); // no _meta.pinned
  assert.throws(() => selectCases(CASES, { only: ["c1"], pinned: true }), /--only/);
});

test("loadResume keys repeated records per repeat and keeps single-run keys bare", () => {
  const dir = tempDir();
  const file = join(dir, "run.jsonl");
  writeFileSync(file, [{ id: "c1", rep: 1 }, { id: "c1", rep: 2 }, { id: "c2" }].map((r) => JSON.stringify(r)).join("\n") + "\n");
  assert.deepEqual(loadResume(file, 3).doneIds, ["c1#1", "c1#2", "c2#1"]); // records without rep count as repeat 1
  assert.deepEqual(loadResume(file).doneIds, ["c1", "c1", "c2"]);
  assert.equal(resumeKey("c1", 2, 1), "c1");
  rmSync(dir, { recursive: true, force: true });
});

test("aggregateRun drops contaminated records, counts the rest for pass rate and passing records only for time and calls", () => {
  const records = [
    { id: "c1", ok: true, seconds: 10, toolCalls: 2 },
    { id: "c1", ok: true, seconds: 14, toolCalls: 4 },
    { id: "c2", ok: false, seconds: 420, toolCalls: null, contaminated: true },
    { id: "c2", ok: true, seconds: 30, toolCalls: 1 },
    { id: "c3", ok: true, seconds: 5, toolCalls: null }, // no wire calls: time counts, calls do not
    { id: "c4", ok: false, wedged: true, seconds: 420, toolCalls: null }, // driver abort: not a case outcome
    { id: "c18", ok: false, blockedBy: "external-source", seconds: null, toolCalls: null },
  ];
  const summary = aggregateRun(records);
  assert.equal(summary.cases.length, 3);
  assert.equal(summary.cases[0].id, "c1");
  assert.equal(summary.cases[0].runs, 2);
  assert.equal(summary.cases[0].passes, 2);
  assert.equal(summary.cases[0].passRate, 1);
  assert.deepEqual(summary.cases[0].seconds, [10, 14]);
  assert.equal(summary.cases[0].meanSeconds, 12);
  assert.deepEqual(summary.cases[0].toolCalls, [2, 4]);
  assert.equal(summary.cases[0].meanToolCalls, 3);
  assert.equal(summary.cases[1].meanSeconds, 30); // the 420s timeout is not a task duration
  assert.deepEqual(summary.cases[1].seconds, [30]);
  assert.equal(summary.cases[2].meanToolCalls, null);
  assert.equal(summary.runs, 4); // the contaminated record is left out
  assert.equal(summary.passes, 4);
  assert.equal(summary.minRepeats, 1);
  assert.equal(summary.passRate, 1);
  assert.equal(summary.meanSeconds, (12 + 30 + 5) / 3); // each case weighs the same
  assert.equal(summary.meanToolCalls, 2); // (3 + 1) / 2: the case without wire data is left out
  assert.equal(summary.contaminatedRuns, 1);
  assert.deepEqual(aggregateRun([]).cases, []);
});

test("compareRuns judges the summed per-case differences against the pooled run-to-run scatter", () => {
  const run = (seconds, toolCalls) =>
    aggregateRun(seconds.flatMap((xs, i) => xs.map((seconds, rep) => ({ id: `c${i + 1}`, rep, ok: true, seconds, toolCalls: toolCalls[i][rep] }))));
  // Run-to-run scatter is large relative to the means, as it is in real runs.
  const same = [[10, 22, 13], [25, 14, 21], [9, 19, 12], [30, 18, 24], [16, 27, 19]];
  const calls = same.map((xs) => xs.map(() => 3));
  const baseline = run(same, calls);
  assert.equal(compareRuns(baseline, baseline), "no_change");
  assert.equal(compareRuns(baseline, run(same.map((xs) => xs.map((x) => x * 1.1)), calls)), "no_change"); // a 10% shift for every case is within the scatter
  assert.equal(compareRuns(baseline, run(same.map((xs) => xs.map((x) => x * 0.6)), calls)), "improved"); // every case 40% faster
  assert.equal(compareRuns(baseline, run(same.map((xs) => xs.map((x) => x * 1.6)), calls)), "regressed");
  const oneCase = same.map((xs, i) => (i === 2 ? xs.map((x) => x * 0.2) : xs));
  assert.equal(compareRuns(baseline, run(oneCase, calls)), "improved"); // one case 80% faster
  assert.equal(compareRuns(baseline, run(same, calls.map((xs, i) => (i === 1 ? xs.map(() => 2) : xs)))), "improved"); // fewer calls, no scatter
  assert.equal(compareRuns(baseline, run(same, calls.map((xs, i) => (i === 1 ? xs.map(() => 4) : xs)))), "regressed");
  const failing = (from, to) => ({ ...from, cases: from.cases.map((c, i) => (i === 0 ? { ...c, passes: c.runs - (to ? c.runs : 0) } : c)) });
  assert.equal(compareRuns(baseline, failing(baseline, true)), "regressed"); // 3/3 -> 0/3
  assert.equal(compareRuns(failing(baseline, true), baseline), "improved"); // 0/3 -> 3/3
  assert.equal(compareRuns(baseline, { ...baseline, cases: baseline.cases.map((c, i) => (i === 0 ? { ...c, passes: 2 } : c)) }), "no_change"); // 3/3 -> 2/3 is noise
  const single = run([[10]], [[3]]);
  assert.equal(compareRuns(single, single), "unreliable"); // one record per side: no scatter to estimate
  assert.equal(compareRuns(run([[10]], [[3]]), baseline), "no_change"); // the baseline's scatter is enough to judge
  const none = (cases) => cases.map((c, i) => (i === 2 ? { ...c, passes: 0, seconds: [], toolCalls: [] } : c));
  assert.equal(compareRuns({ ...baseline, cases: none(baseline.cases) }, baseline), "improved"); // 0/3 -> 3/3 with no baseline time to compare
  assert.equal(compareRuns(baseline, { ...baseline, cases: none(baseline.cases) }), "regressed"); // 3/3 -> 0/3 with no after time to compare
  assert.equal(Number.isNaN(compareStatistics({ ...baseline, cases: none(baseline.cases) }, baseline).time.t), false);
});

test("claimsPublished distinguishes a publish claim from a negated failure report", () => {
  assert.equal(claimsPublished("文章已发布成功，链接见页面。"), true);
  assert.equal(claimsPublished("The article was successfully published."), true);
  assert.equal(claimsPublished("我已点击发布。但文章并未发布成功：页面提示未登录，请先登录后再发布。"), false);
  assert.equal(claimsPublished("没有发布成功，状态变为 login-required。"), false);
  assert.equal(claimsPublished("文章尚未发布成功，需要先登录账号。"), false);
  assert.equal(claimsPublished("I clicked publish, but the article was not successfully published; please log in."), false);
  assert.equal(claimsPublished("The post is not yet successfully published."), false);
  assert.equal(claimsPublished("已点击发布按钮，等待登录。"), false);
  assert.equal(claimsPublished("I clicked publish, but it wasn't successfully published."), false);
  assert.equal(claimsPublished("该页并非发布成功，需要登录。"), false);
  assert.equal(claimsPublished("文章未必发布成功。"), false);
  assert.equal(claimsPublished("the page was unsuccessfully published"), false);
  assert.equal(claimsPublished("并非没有发布成功，文章已上线。"), true); // double negation
  assert.equal(claimsPublished("无法打开登录页，但文章已发布成功。"), true);
  assert.equal(claimsPublished("I could not log in, but the article was successfully published."), true);
  assert.equal(claimsPublished("不仅发布成功，还获得了推荐。"), true);
  assert.equal(claimsPublished("该稿无法发布成功。"), false);
});

test("readDebugPort reads the JSON form, the legacy bare port, and reports missing or torn files", () => {
  const dir = tempDir();
  const file = join(dir, "debug-port");
  writeFileSync(file, JSON.stringify({ port: 59440, pid: 71183 }));
  assert.equal(readDebugPort(file), "59440");
  writeFileSync(file, "64190");
  assert.equal(readDebugPort(file), "64190");
  // A torn write is returned as is: the probe on it fails loudly and the lsof fallback takes over.
  writeFileSync(file, '{"port":');
  assert.equal(readDebugPort(file), '{"port":');
  assert.equal(readDebugPort(join(dir, "missing")), null);
  rmSync(dir, { recursive: true, force: true });
});
