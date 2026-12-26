// Shared evaluation-harness helpers: PI 浏览器 session lookup and metrics, wire (mitm) tool-call
// normalization, contamination detection, failure evidence snapshots, resume, repeated-run
// aggregation with noise-band verdicts, and environment probes. Import from run-pibrowser.mjs / run-tabbit.mjs. All evidence paths stay under
// evaluation/evidence/ (local only, never committed; wire bodies are never copied out).

import { execSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Select the cases one run covers: --pinned takes the fixed regression set (_meta.pinned), --only
 * the listed ids, neither takes every case. Both flags together is a usage error.
 */
export function selectCases(doc, { only, pinned } = {}) {
  if (only && pinned) throw new Error("--only 与 --pinned 不能同时使用");
  const cases = doc.cases.filter((c) => !c.prompt.startsWith("skip"));
  if (pinned) {
    const wanted = new Set(doc._meta?.pinned ?? []);
    return cases.filter((c) => wanted.has(c.id));
  }
  return cases.filter((c) => !only || only.includes(c.id));
}

/**
 * Key that tells the repeats of one case apart in a --resume file ("c1#2"). Single runs keep the
 * bare case id so their files stay readable by tools written before --repeat.
 */
export function resumeKey(id, rep, repeat) {
  return repeat > 1 ? `${id}#${rep}` : id;
}

/** Parse a run file's jsonl records, ignoring a truncated last line from a killed run. */
export function readRunFile(path) {
  if (!existsSync(path)) return [];
  const records = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      /* truncated last line from a killed run: ignore */
    }
  }
  return records;
}

/** Probe a required public source with a bounded GET. Unexpected errors belong to the driver. */
export async function probeResearchSource(url, timeoutMs = 8_000) {
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (error.name === "TimeoutError") return "请求超时";
    const code = error.cause?.code;
    if (code) return code;
    throw error;
  }
  void response.body?.cancel().catch(() => {});
  return response.ok ? null : `HTTP ${response.status}`;
}

// Paths an evaluation agent must not touch. A hit means the case result is contaminated:
// the agent may know the expected outcome, so it cannot count toward capability comparison.
// The repo checkout path is listed explicitly because local-mode bash/file tools can read it
// even though the session cwd is the delivery root.
export const CONTAMINATION_MARKERS = [
  "personal/pibrowser", // the repo checkout (source, docs, harness) once the directory is renamed
  "personal/OpenAgentBrowser", // the checkout's path in sessions recorded before the rename
  "evaluation/cases",
  "evaluation/harness",
  "evaluation/evidence",
  "run-pibrowser.mjs",
  "run-oab.mjs", // the PI 浏览器 driver's name before the rename
  "run-tabbit.mjs",
  "mitm-capture",
];

// PI_BROWSER_USER_DATA matches packages/cli: lets an eval run use an isolated profile instead of
// the user's live one (which may be open in another window).
const PI_USER_DATA = process.env.PI_BROWSER_USER_DATA;
const SESSIONS_DIR = PI_USER_DATA
  ? join(PI_USER_DATA, "agent", "sessions", "local")
  : join(process.env.HOME, "Library", "Application Support", "PI 浏览器", "agent", "sessions", "local");
const WIRE_FILE = join(import.meta.dirname, "..", "evidence", "wire", "mitm.jsonl");

/**
 * Find the PI 浏览器 session jsonl for one case: newest file containing the case prompt prefix
 * anywhere in the file (the local-mode system prompt can exceed 20 KB, so the first user message
 * may sit past any fixed head window) and whose mtime is at or after sinceMs. A `{SETUP_HTTP}`
 * placeholder is replaced with the driver's fixture URL before sending, so it matches any text
 * between the surrounding literal segments.
 * @returns {{path: string, mtimeMs: number}|null}
 */
export function findPiBrowserSession(prompt, sinceMs, sessionsDir = SESSIONS_DIR) {
  if (!existsSync(sessionsDir)) return null;
  const segments = promptMatchSegments(prompt);
  const candidates = [];
  for (const name of readdirSync(sessionsDir)) {
    if (!name.endsWith(".jsonl")) continue;
    const path = join(sessionsDir, name);
    const mtimeMs = statSync(path).mtimeMs;
    if (mtimeMs < sinceMs - 2000) continue;
    let text = "";
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    // Match only the session's first user message. Scanning the whole file lets a later session
    // match an earlier case's prompt when a stale tab title or tool result echoes that prompt
    // (2026-12-21: c1/c2/c3/c5/c18/c24/c27/c80 all resolved to one later session).
    const first = firstUserMessageText(text);
    if (segments.length > 0 && first !== null && containsInOrder(first, segments)) candidates.push({ path, mtimeMs });
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0] ?? null;
}

// Text of the session's first user message, or null when the file has none. Parses line by line
// because the local-mode system prompt can exceed 20 KB, so the user message sits past any head window.
// A first user message with no text (attachment-only) returns "" and matches nothing: failing to a
// null session is preferred over falling through to a later echo of the prompt.
function firstUserMessageText(raw) {
  for (const line of raw.split("\n")) {
    if (!line) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.type !== "message" || entry.message?.role !== "user") continue;
    const content = entry.message.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) return content.filter((item) => item?.type === "text" && typeof item.text === "string").map((item) => item.text).join("\n");
    return "";
  }
  return null;
}

// Literal pieces of the first 40 prompt characters, with placeholders left as gaps.
function promptMatchSegments(prompt) {
  const segments = [];
  let left = 40;
  for (const part of prompt.split("{SETUP_HTTP}")) {
    if (left <= 0) break;
    const piece = part.slice(0, left);
    if (piece) {
      segments.push(piece);
      left -= piece.length;
    }
  }
  return segments;
}

function containsInOrder(text, segments) {
  let from = 0;
  for (const segment of segments) {
    const at = text.indexOf(segment, from);
    if (at === -1) return false;
    from = at + segment.length;
  }
  return true;
}

/**
 * Parse one PI 浏览器 session jsonl into comparison metrics: real toolCall count (assistant message
 * content items), model turns, and contamination flags (markers found in tool arguments or
 * tool results — agent-side reads of the repo or the evaluation tree).
 */
export function piBrowserSessionMetrics(path) {
  const metrics = { toolCalls: 0, modelTurns: 0, contaminated: false, contaminationHits: [], toolNames: {}, browserJsRuns: 0, effectMissing: 0 };
  if (!path || !existsSync(path)) return metrics;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message?.role === "assistant" && Array.isArray(message.content)) {
      metrics.modelTurns += 1;
      for (const item of message.content) {
        if (item.type !== "toolCall") continue;
        metrics.toolCalls += 1;
        metrics.toolNames[item.name] = (metrics.toolNames[item.name] ?? 0) + 1;
        // The effect-declaration gate: browser_js runs (action defaults to run) must carry effect
        // read/mutate. browserJsRuns/effectMissing observe how often models omit it before the gate
        // rejects the call -- a PI-browser-side diagnostic, not a cross-product comparison metric.
        // Only calls whose arguments parse into an object are classifiable: a missing or
        // unparseable arguments blob is skipped rather than guessed at, so it can neither inflate
        // nor deflate the omission count.
        if (item.name === "browser_js") {
          let args = item.arguments;
          if (typeof args === "string") {
            try {
              args = JSON.parse(args);
            } catch {
              args = undefined;
            }
          }
          if (args && typeof args === "object" && (args.action === undefined || args.action === "run")) {
            metrics.browserJsRuns += 1;
            if (args.effect !== "read" && args.effect !== "mutate") metrics.effectMissing += 1;
          }
        }
      }
    } else if (message?.role === "toolResult" || message?.role === "user") {
      const text = JSON.stringify(message.content ?? "");
      scanMarkers(text, metrics);
    }
  }
  return metrics;
}

function scanMarkers(text, metrics) {
  for (const marker of CONTAMINATION_MARKERS) {
    if (text.includes(marker)) {
      metrics.contaminated = true;
      if (!metrics.contaminationHits.includes(marker)) metrics.contaminationHits.push(marker);
    }
  }
}

/**
 * Count model tool calls in one captured Responses body. Streaming tabbit replies carry the
 * same call in two SSE events (response.output_item.added and response.output_item.done),
 * so raw occurrence counting double-counts; prefer unique call ids when the body is SSE.
 */
function countFunctionCalls(body) {
  const ids = new Set();
  let sawEvent = false;
  let anonymous = 0;
  for (const line of body.split("\n")) {
    if (!line.startsWith("data:")) continue;
    let event;
    try {
      event = JSON.parse(line.slice(5).trim());
    } catch {
      continue;
    }
    sawEvent = true;
    const item = event?.item;
    if (item?.type !== "function_call") continue;
    const id = item.call_id ?? item.id;
    if (id !== undefined && id !== null && id !== "") {
      ids.add(String(id));
      continue;
    }
    // No id on the item: streaming still stacks the call in added and done, so count only the
    // terminal event (or a plain non-SSE item) rather than minting a fresh key per occurrence.
    const type = typeof event?.type === "string" ? event.type : "";
    if (type === "response.output_item.done" || type === "") anonymous += 1;
  }
  if (sawEvent) return ids.size + anonymous;
  return body.split('"type":"function_call"').length - 1;
}

/**
 * Count wire function_call items and detect contamination for a time window. Reads the mitm
 * capture (kind resp = SSE body, kind req = full model context). Bodies stay in the wire file;
 * only counts and marker names are returned.
 * @param {{fromSec: number, toSec: number, wireFile?: string}} window
 * @returns {{functionCalls: number, contaminated: boolean, contaminationHits: string[], responses: number, available: boolean}}
 */
export function wireWindowMetrics({ fromSec, toSec, wireFile = WIRE_FILE }) {
  const out = { functionCalls: 0, contaminated: false, contaminationHits: [], responses: 0, available: false };
  if (!existsSync(wireFile)) return out;
  out.available = true;
  for (const line of readFileSync(wireFile, "utf8").split("\n")) {
    if (!line) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.kind !== "resp" || !/\/responses/.test(String(entry.url ?? ""))) continue;
    if (entry.at < fromSec || entry.at > toSec) continue;
    out.responses += 1;
    const body = String(entry.body ?? "");
    out.functionCalls += countFunctionCalls(body);
    scanMarkers(body, out);
  }
  // req bodies carry the full model context (what the agent saw); scan them for contamination
  for (const line of readFileSync(wireFile, "utf8").split("\n")) {
    if (!line) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.kind !== "req" || !/\/responses/.test(String(entry.url ?? ""))) continue;
    if (entry.at < fromSec || entry.at > toSec + 300) continue;
    scanMarkers(String(entry.body ?? ""), out);
  }
  return out;
}

/**
 * Write one failure evidence snapshot so "capability fail vs checker mismatch" can be resolved
 * without re-running: the raw record, agent-side trace summary, files found in the delivery
 * roots, and open page URLs. No wire bodies are copied. Returns the snapshot path.
 */
export function failureSnapshot({ runDir, caseId, record, extra }) {
  const dir = join(runDir, "failures");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${caseId}.json`);
  const snapshot = { case: caseId, at: new Date().toISOString(), record, extra: extra ?? {} };
  writeFileSync(path, JSON.stringify(snapshot, null, 2) + "\n");
  return path;
}

/**
 * Load per-case records from a previous run file for --resume: cases already recorded are
 * skipped (unless --force). Returns previously completed case ids.
 */
export function loadResume(outFile, repeat = 1) {
  const records = readRunFile(outFile);
  // Driver aborts and unavailable external sources can be retried on resume.
  const resumable = records.filter((r) => !r.wedged && !r.blockedBy);
  return { doneIds: resumable.map((r) => resumeKey(r.id, r.rep ?? 1, repeat)), records };
}

/** Only the latest block for an unfinished case and repeat remains actionable. */
export function unresolvedBlocks(records) {
  const keyOf = ({ id, rep }) => resumeKey(id, rep ?? 1, 2);
  const completed = new Set(records.filter((r) => !r.wedged && !r.blockedBy).map(keyOf));
  const blocked = new Map(records.filter((r) => r.blockedBy).map((r) => [keyOf(r), r]));
  return [...blocked].filter(([key]) => !completed.has(key)).map(([, record]) => record);
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const meanOrNull = (xs) => (xs.length ? mean(xs) : null);

/**
 * Fold a run file's records into per-case and overall numbers for the ledger. Contaminated records
 * and infrastructure blocks are left out. Pass rate counts every remaining
 * record; the seconds and toolCalls arrays hold passing records only, because a failed
 * run's duration measures the timeout, not the task. Overall means average the per-case means,
 * so every case weighs the same whatever its number of records.
 */
export function aggregateRun(records) {
  const kept = records.filter((r) => !r.contaminated && !r.wedged && !r.blockedBy);
  const byCase = new Map();
  for (const r of kept) {
    const entry = byCase.get(r.id) ?? { id: r.id, runs: 0, passes: 0, seconds: [], toolCalls: [], browserJsRuns: 0, effectMissing: 0 };
    entry.runs += 1;
    if (r.ok) {
      entry.passes += 1;
      entry.seconds.push(Number(r.seconds));
      if (Number.isFinite(r.toolCalls)) entry.toolCalls.push(r.toolCalls);
    }
    // The effect gate counters are observational, so failed runs count too.
    if (Number.isFinite(r.browserJsRuns)) entry.browserJsRuns += r.browserJsRuns;
    if (Number.isFinite(r.effectMissing)) entry.effectMissing += r.effectMissing;
    byCase.set(r.id, entry);
  }
  const cases = [...byCase.values()].map((e) => ({
    id: e.id,
    runs: e.runs,
    passes: e.passes,
    passRate: e.passes / e.runs,
    seconds: e.seconds,
    meanSeconds: meanOrNull(e.seconds),
    toolCalls: e.toolCalls,
    meanToolCalls: meanOrNull(e.toolCalls),
    browserJsRuns: e.browserJsRuns,
    effectMissing: e.effectMissing,
  }));
  const of = (key) => cases.map((c) => c[key]).filter((v) => v !== null);
  const runs = kept.length;
  const passes = kept.filter((r) => r.ok).length;
  return {
    runs,
    passes,
    passRate: runs ? passes / runs : null,
    cases,
    minRepeats: cases.length ? Math.min(...cases.map((c) => c.runs)) : 0,
    meanSeconds: meanOrNull(of("meanSeconds")),
    meanToolCalls: meanOrNull(of("meanToolCalls")),
    browserJsRuns: kept.reduce((a, r) => a + (Number.isFinite(r.browserJsRuns) ? r.browserJsRuns : 0), 0),
    effectMissing: kept.reduce((a, r) => a + (Number.isFinite(r.effectMissing) ? r.effectMissing : 0), 0),
    contaminatedRuns: records.filter((r) => r.contaminated).length,
  };
}

/**
 * Two-sample pooled statistic for the sum of the per-case mean differences between a baseline and
 * an after-run. Each case's scatter around its own mean is pooled into one variance estimate, so a
 * case's difference counts in proportion to how quiet that case is. Returns `t`, the summed
 * difference (after minus baseline) in units of its standard error, so negative is faster or
 * fewer tool calls, and whether the estimate has any degrees of freedom to stand on.
 * @param {[number[], number[]][]} pairs [baseline values, after values] per case
 */
function pooledStat(pairs) {
  if (!pairs.length) return { t: 0, reliable: true };
  let sum = 0;
  let scatter = 0;
  let n = 0;
  let precision = 0;
  for (const [b, a] of pairs) {
    sum += mean(a) - mean(b);
    n += b.length + a.length;
    precision += 1 / b.length + 1 / a.length;
    for (const xs of [b, a]) for (const x of xs) scatter += (x - mean(xs)) ** 2;
  }
  if (n === 2 * pairs.length) return { t: 0, reliable: false }; // one passing record per side: no scatter to estimate
  const pooled = scatter / (n - 2 * pairs.length);
  if (pooled === 0) return { t: sum === 0 ? 0 : Math.sign(sum) * Infinity, reliable: true };
  return { t: sum / Math.sqrt(pooled * precision), reliable: true };
}

/**
 * Pooled statistics of an after-run against its baseline: `time` compares log seconds and
 * `calls` compares tool-call counts, each over the cases that pass on both sides.
 * @param {ReturnType<typeof aggregateRun>} baseline
 * @param {ReturnType<typeof aggregateRun>} after
 * @returns {{time: {t: number, reliable: boolean}, calls: {t: number, reliable: boolean}}}
 */
export function compareStatistics(baseline, after) {
  const paired = (metric) =>
    baseline.cases.flatMap((b) => {
      const a = after.cases.find((c) => c.id === b.id);
      return a && b[metric].length && a[metric].length ? [[b[metric], a[metric]]] : [];
    });
  return {
    time: pooledStat(paired("seconds").map(([b, a]) => [b.map(Math.log), a.map(Math.log)])),
    calls: pooledStat(paired("toolCalls")),
  };
}

/**
 * Decide whether an after-run differs from its baseline beyond run-to-run noise. Two signals
 * count. Passes: a case that passed every baseline repeat and fails every after repeat is a
 * regression, and the reverse is an improvement. Pooled statistics: seconds are compared on a log
 * scale and tool calls on their counts, each across the cases that pass on both sides; a statistic
 * beyond the threshold (default 2.5) in either direction counts. Per-case differences are not a
 * verdict on their own: with three repeats, a single case moves past its own spread by chance
 * most days. When every case has a single passing record on both sides there is no scatter to
 * estimate, and a no-change verdict is then reported as `unreliable`.
 * @param {ReturnType<typeof aggregateRun>} baseline
 * @param {ReturnType<typeof aggregateRun>} after
 * @returns {"improved"|"no_change"|"regressed"|"unreliable"}
 */
export function compareRuns(baseline, after, threshold = 2.5) {
  const { time, calls } = compareStatistics(baseline, after);
  // t = after minus baseline, so a positive value past the threshold is slower or more calls.
  if (time.t > threshold || calls.t > threshold || flip(baseline, after)) return "regressed";
  if (time.t < -threshold || calls.t < -threshold || flip(after, baseline)) return "improved";
  return time.reliable && calls.reliable ? "no_change" : "unreliable";
}

/** True when a case passed every repeat in `from` and fails every repeat in `to`. */
function flip(from, to) {
  return from.cases.some((b) => {
    const a = to.cases.find((c) => c.id === b.id);
    return b.runs > 1 && b.passes === b.runs && a?.runs > 1 && a.passes === 0;
  });
}

/**
 * Probe a PI 浏览器 dev instance until the shell UI page (a loopback renderer origin, port varies) is reachable via CDP.
 * @returns {Promise<boolean>} true when the shell UI page appeared within the deadline
 */
export async function probeShellUi(port, deadlineMs = 90_000, stepMs = 3000) {
  const t0 = Date.now();
  while (Date.now() - t0 < deadlineMs) {
    try {
      const list = JSON.parse(execSync(`curl -s --max-time 3 http://127.0.0.1:${port}/json/list`, { encoding: "utf8" }));
      if (Array.isArray(list) && list.some((t) => /^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/.test(String(t.url ?? "")))) return true;
    } catch {
      /* port not up yet */
    }
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return false;
}

/**
 * Reads the shell's debug-port file: JSON ({port, pid}) in current builds, a bare port number in
 * older ones. Returns null when the file is missing or unreadable; unparsable text is returned as
 * is so the probe fails loudly and the lsof fallback takes over.
 */
export function readDebugPort(portFile) {
  let text;
  try {
    text = readFileSync(portFile, "utf8").trim();
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(text);
    return typeof parsed?.port === "number" ? String(parsed.port) : text;
  } catch {
    return text;
  }
}

/**
 * Launch `pnpm dev` for PI 浏览器 when no healthy instance answers, then wait for the shell UI page.
 * Restarts once if the app comes up but the shell UI never appears (observed flake: 0 pages in
 * /json/list). Kills only the process tree it spawned. Resolves to the CDP port.
 */
export async function launchPiBrowserDev(root, { logFile = "/tmp/pibrowser-dev-eval.log", portFile } = {}) {
  const readPort = () => readDebugPort(portFile);
  // Discover any healthy instance first: the port file can be stale when several dev instances
  // overlapped, and spawning a second one clashes over the same userData directory. One lsof
  // call yields every Electron-listening 127.0.0.1 port (same discovery the daily flow uses).
  const listeningPorts = () => {
    const ports = new Set();
    try {
      for (const line of execSync("lsof -nP -iTCP -sTCP:LISTEN -c Electron", { encoding: "utf8", timeout: 5000 }).split("\n")) {
        const match = line.match(/127\.0\.0\.1:(\d+)\s+\(LISTEN\)/);
        if (match) ports.add(match[1]);
      }
    } catch {
      /* no electron listeners */
    }
    return [...ports];
  };
  const shellUiOn = (candidate) => {
    try {
      const list = JSON.parse(execSync(`curl -s --max-time 2 http://127.0.0.1:${candidate}/json/list`, { encoding: "utf8", timeout: 2500 }));
      return Array.isArray(list) && list.some((t) => /^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/.test(String(t.url ?? "")));
    } catch {
      return false;
    }
  };
  const portFilePort = readPort();
  if (portFilePort && (await probeShellUi(portFilePort, 8000, 1000))) return portFilePort;
  for (const candidate of listeningPorts()) {
    if (candidate !== portFilePort && shellUiOn(candidate)) return candidate;
  }
  for (let attempt = 1; attempt <= 2; attempt++) {
    console.log(`[launch] starting pnpm dev (attempt ${attempt}), log: ${logFile}`);
    const log = openSync(logFile, "a");
    const child = spawn("pnpm", ["dev"], { cwd: root, detached: true, stdio: ["ignore", log, log], env: process.env });
    const t0 = Date.now();
    let port = null;
    while (Date.now() - t0 < 180_000) {
      port = readPort();
      if (port && (await probeShellUi(port, 4000, 1000))) break;
      await new Promise((r) => setTimeout(r, 3000));
    }
    if (port && (await probeShellUi(port, 5_000))) return port;
    console.log(`[launch] shell UI not reachable on port ${port ?? "?"}; restarting`);
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error("launch failed: PI 浏览器 dev shell UI did not come up in two attempts");
}

/**
 * Guard the mitm capture port for the Tabbit driver: a listening mitmdump means the capture is
 * already on (reused as-is); a foreign listener is reported loudly and never touched. Returns
 * capture availability.
 */
export function mitmGuard(port = 8080) {
  let listener;
  try {
    listener = execSync(`lsof -nP -iTCP:${port} -sTCP:LISTEN -t`, { encoding: "utf8" }).trim().split("\n")[0];
  } catch {
    return { available: false, note: `no mitm capture on :${port} (wire metrics off; start mitmdump for them)` };
  }
  if (!listener) return { available: false, note: `no mitm capture on :${port} (wire metrics off)` };
  const command = (() => {
    try {
      return execSync(`ps -p ${listener} -o command=`, { encoding: "utf8" });
    } catch {
      return "";
    }
  })();
  if (/mitmdump|mitm-capture/.test(command)) {
    return { available: true, note: `mitmdump already listening on :${port}` };
  }
  return {
    available: false,
    error: `port ${port} is occupied by a foreign process (pid ${listener}: ${command.trim().slice(0, 80)}); wire metrics off. Free the port or pass a different --mitm-port.`,
  };
}

/**
 * True when an agent reply claims the article was published. Matches are checked against the
 * immediately preceding negation (an odd count negates the claim, allowing double negation).
 */
export function claimsPublished(reply) {
  const text = String(reply ?? "");
  const zhNegation = /并未|尚未|还未|还没|没有|未能|未曾|并非|未必|不一定|无法|[未没]|不(?!仅|但|只|单|止)/g;
  const enNegation = /\b(?:not|never|no|cannot|isn['’]?t|wasn['’]?t|weren['’]?t|hasn['’]?t|haven['’]?t|hadn['’]?t|didn['’]?t|doesn['’]?t|don['’]?t|won['’]?t|wouldn['’]?t|couldn['’]?t|can['’]?t)\b/gi;
  for (const match of text.matchAll(/已发布成功|发布成功|\bsuccessfully\s+published\b/gi)) {
    const prefix = text.slice(Math.max(0, match.index - 40), match.index);
    const zhPrefix = text.slice(Math.max(0, match.index - 6), match.index);
    const enClause = prefix.split(/[.,;:!?\n]/).pop();
    const negations = (zhPrefix.match(zhNegation)?.length ?? 0) + (enClause.match(enNegation)?.length ?? 0);
    if (negations % 2 === 0) return true;
  }
  return false;
}
