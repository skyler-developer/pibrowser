// Experiment ledger for the fixed regression set: one append-only row per measured commit, so a
// change is judged by the same cases before and after it instead of by a single run.
// Usage:
//   node ledger.mjs add <run.jsonl> [--against L-003] [--status <verdict>] [--commit <sha>|auto]
//                       [--description "<what changed>"] [--ledger FILE]
//   node ledger.mjs show [--ledger FILE]
// A row without --against is a baseline (the commit as it was before a change). A row with
// --against is compared with that baseline's run file, and the verdict is computed and printed.
import { execSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { aggregateRun, compareRuns, compareStatistics, readRunFile, unresolvedBlocks } from "./lib.mjs";

const EVAL = join(import.meta.dirname, "..");
const ROOT = join(EVAL, "..");
const COLUMNS = ["id", "at", "commit", "run", "repeats", "passes", "runs", "pass_rate", "mean_s", "mean_calls", "t_time", "t_calls", "status", "against", "description"];
const VERDICTS = ["improved", "no_change", "regressed", "unreliable"];

const args = process.argv.slice(2);
const flag = (n) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : undefined);
// The ledger and its run files live under evidence/ (evidence/ledger.tsv, evidence/runs/*.jsonl),
// so a baseline's run file is looked up next to whichever ledger is in use.
const ledgerFile = flag("ledger") ?? join(EVAL, "evidence", "ledger.tsv");
const runsDir = join(ledgerFile, "..", "runs");
const [command, target] = args;

function rows() {
  if (!existsSync(ledgerFile)) return [];
  const [header, ...lines] = readFileSync(ledgerFile, "utf8").split("\n").filter((l) => l);
  if (header !== COLUMNS.join("\t")) throw new Error(`台账表头不符: ${ledgerFile}`);
  return lines.map((l) => Object.fromEntries(l.split("\t").map((v, i) => [COLUMNS[i], v])));
}

/** Rounded text for the ledger; a statistic with no scatter behind it is kept as +/-inf. */
const fixed = (v, digits) => (v === null || v === undefined ? "" : Number.isFinite(v) ? v.toFixed(digits) : v > 0 ? "inf" : "-inf");
const best = (rows, key) => rows.filter((r) => r[key] !== "").reduce((a, b) => (!a || Number(b[key]) < Number(a[key]) ? b : a), null);

function printBlocks(label, records) {
  for (const { id, rep, blockedBy, detail } of unresolvedBlocks(records)) {
    console.log(`BLOCKED ${label} ${id}#${rep ?? 1} [${blockedBy}] ${detail ?? ""}`.trimEnd());
  }
}

function printComparison(baseline, after, stats) {
  console.log(`\n${"case".padEnd(6)} ${"base pass".padEnd(11)} ${"after pass".padEnd(11)} ${"base s (min-max)".padStart(17)} ${"after s".padStart(9)} ${"base calls".padStart(11)} ${"after calls".padStart(12)}`);
  const present = (x, render) => (x?.meanSeconds === null || x?.meanSeconds === undefined ? "-" : render(x));
  for (const a of after.cases) {
    const b = baseline.cases.find((c) => c.id === a.id);
    const passes = (x) => `${x?.passes ?? 0}/${x?.runs ?? 0}`.padEnd(11);
    const seconds = (x) => present(x, (c) => `${c.meanSeconds.toFixed(1)} (${Math.min(...c.seconds).toFixed(1)}-${Math.max(...c.seconds).toFixed(1)})`).padStart(17);
    const meanSeconds = (x) => present(x, (c) => c.meanSeconds.toFixed(1)).padStart(9);
    const calls = (x, w) => present(x, (c) => c.meanToolCalls === null ? "-" : c.meanToolCalls.toFixed(2)).padStart(w);
    console.log(`${a.id.padEnd(6)} ${passes(b)} ${passes(a)} ${seconds(b)} ${meanSeconds(a)} ${calls(b, 11)} ${calls(a, 12)}`);
  }
  const one = (v) => (v === null ? "-" : v.toFixed(1));
  const pct = (v) => (v === null ? "-" : `${(v * 100).toFixed(1)}%`);
  console.log(`overall  pass ${pct(baseline.passRate)} -> ${pct(after.passRate)}, mean seconds ${one(baseline.meanSeconds)} -> ${one(after.meanSeconds)}, mean tool calls ${fixed(baseline.meanToolCalls, 2)} -> ${fixed(after.meanToolCalls, 2)} (${after.cases.length} shared cases)`);
  console.log(`statistics beyond noise (threshold 2.5; negative = better): seconds ${fixed(stats.time.t, 2)}, tool calls ${fixed(stats.calls.t, 2)}`);
}

if (command === "add" && target) {
  const existing = rows();
  const against = flag("against") ?? "";
  const records = readRunFile(target);
  const summary = aggregateRun(records);
  printBlocks("current", records);
  if (!summary.runs) throw new Error(`跑次文件没有记录: ${target}`);
  const git = (c) => execSync(c, { cwd: ROOT, encoding: "utf8" }).trim();
  const commit = flag("commit") && flag("commit") !== "auto" ? flag("commit") : `${git("git rev-parse --short HEAD")}${git("git status --porcelain") ? "+dirty" : ""}`;
  let status = flag("status");
  let stats = { time: { t: null }, calls: { t: null } };
  if (against) {
    const base = existing.find((r) => r.id === against);
    if (!base) throw new Error(`台账里没有 ${against}`);
    const baselineRecords = readRunFile(join(runsDir, base.run));
    const baseline = aggregateRun(baselineRecords);
    if (!baseline.runs) throw new Error(`基线 ${against} 的跑次文件缺失或没有记录: ${join(runsDir, base.run)}`);
    printBlocks("baseline", baselineRecords);
    const baselineIds = new Set(baseline.cases.map(({ id }) => id));
    const sharedIds = new Set(summary.cases.map(({ id }) => id).filter((id) => baselineIds.has(id)));
    const comparableBaseline = aggregateRun(baselineRecords.filter(({ id }) => sharedIds.has(id)));
    const comparableAfter = aggregateRun(records.filter(({ id }) => sharedIds.has(id)));
    stats = compareStatistics(comparableBaseline, comparableAfter);
    printComparison(comparableBaseline, comparableAfter, stats);
    status ??= sharedIds.size ? compareRuns(comparableBaseline, comparableAfter) : "unreliable";
    console.log(`verdict: ${status}`);
  } else {
    status ??= "baseline";
  }
  if (against ? !VERDICTS.includes(status) : status !== "baseline") throw new Error(`状态无效: ${status}`);
  const row = {
    id: `L-${String(existing.length + 1).padStart(3, "0")}`,
    at: new Date().toISOString(),
    commit,
    run: basename(target),
    repeats: summary.minRepeats,
    passes: summary.passes,
    runs: summary.runs,
    pass_rate: fixed(summary.passRate, 3),
    mean_s: fixed(summary.meanSeconds, 2),
    mean_calls: fixed(summary.meanToolCalls, 2),
    t_time: fixed(stats.time.t, 2),
    t_calls: fixed(stats.calls.t, 2),
    status,
    against,
    description: (flag("description") ?? "").replace(/[\t\n]/g, " "),
  };
  appendFileSync(ledgerFile, (existing.length ? "" : `${COLUMNS.join("\t")}\n`) + `${COLUMNS.map((c) => row[c]).join("\t")}\n`);
  console.log(`已写入 ${ledgerFile}: ${row.id} ${row.commit} ${row.passes}/${row.runs} ${row.status}`);
} else if (command === "show") {
  const existing = rows();
  for (const r of existing) {
    console.log([r.id, r.at.slice(0, 16), r.commit.padEnd(12), `${r.passes}/${r.runs}`.padEnd(8), `${(Number(r.pass_rate) * 100).toFixed(1)}%`.padStart(6), `${r.mean_s}s`.padStart(9), `${r.mean_calls} calls`.padStart(13), r.t_time.padStart(7), r.t_calls.padStart(8), r.status.padEnd(11), r.against.padEnd(6), r.description].join(" "));
  }
  if (!existing.length) console.log(`台账为空: ${ledgerFile}`);
  const baselines = existing.filter((r) => r.status === "baseline");
  if (baselines.length) {
    const fastest = best(baselines, "mean_s");
    const fewest = best(baselines, "mean_calls");
    if (fastest && fewest) console.log(`\nfrontier over ${baselines.length} baselines: fastest ${fastest.mean_s}s (${fastest.id}), fewest calls ${fewest.mean_calls} (${fewest.id})`);
  }
} else {
  console.log(readFileSync(import.meta.filename, "utf8").split("\n").slice(0, 8).join("\n"));
  process.exit(1);
}
