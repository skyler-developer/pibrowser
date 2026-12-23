// Tests for evaluation/harness/ledger.mjs — runs the CLI against a temporary ledger and run files.
// Run: node evaluation/harness/ledger.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const CLI = join(import.meta.dirname, "ledger.mjs");

// A ledger looks for baseline run files in the runs folder next to itself.
function evidenceDir() {
  const dir = mkdtempSync(join(tmpdir(), "pibrowser-eval-ledger-"));
  mkdirSync(join(dir, "runs"));
  return { ledger: join(dir, "ledger.tsv"), dir };
}

function writeRun(dir, name, records) {
  const file = join(dir, "runs", name);
  writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  return file;
}

function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
}

function ledgerRows(ledger) {
  const [header, ...lines] = readFileSync(ledger, "utf8").trimEnd().split("\n").map((l) => l.split("\t"));
  return { header, rows: lines.map((l) => Object.fromEntries(header.map((h, i) => [h, l[i]]))) };
}

const repeats = (id, seconds, toolCalls) => seconds.map((s, i) => ({ id, rep: i + 1, ok: true, seconds: s, toolCalls }));

test("add records a baseline and an after row, and computes the verdict from the pooled scatter", () => {
  const { ledger, dir } = evidenceDir();
  const baseline = writeRun(dir, "pinned-base.jsonl", [...repeats("c1", [10, 22, 13], 3), ...repeats("c2", [25, 14, 21], 1)]);
  const after = writeRun(dir, "pinned-after.jsonl", [...repeats("c1", [5, 11, 6], 2), ...repeats("c2", [25, 14, 21], 1)]);

  const first = run(["add", baseline, "--ledger", ledger, "--commit", "abc1234", "--description", "baseline\tbefore the change"]);
  assert.equal(first.status, 0, first.stderr);
  const second = run(["add", after, "--ledger", ledger, "--against", "L-001", "--commit", "def5678+dirty", "--description", "fewer waits"]);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /c1\s+3\/3\s+3\/3\s+15\.0 \(10\.0-22\.0\)\s+7\.3\s+3\.00\s+2\.00/);
  assert.match(second.stdout, /overall {2}pass 100\.0% -> 100\.0%, mean seconds 17\.5 -> 13\.7, mean tool calls 2\.00 -> 1\.50/);
  assert.match(second.stdout, /verdict: improved/);

  const { header, rows } = ledgerRows(ledger);
  assert.equal(header.length, 15);
  assert.deepEqual(
    rows.map((r) => [r.id, r.commit, r.run, r.repeats, r.passes, r.runs, r.pass_rate, r.mean_s, r.mean_calls, r.status, r.against, r.description]),
    [
      ["L-001", "abc1234", "pinned-base.jsonl", "3", "6", "6", "1.000", "17.50", "2.00", "baseline", "", "baseline before the change"], // a tab is stripped
      ["L-002", "def5678+dirty", "pinned-after.jsonl", "3", "6", "6", "1.000", "13.67", "1.50", "improved", "L-001", "fewer waits"],
    ],
  );
  assert.equal(rows[0].t_time, ""); // a baseline is compared with nothing
  assert.ok(Number(rows[1].t_time) < 0, rows[1].t_time);
  assert.equal(rows[1].t_calls, "-inf"); // fewer calls with no scatter at all

  const shown = run(["show", "--ledger", ledger]);
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /L-001\s.+\s+6\/6\s+100\.0%\s+17\.50s\s+2\.00 calls\s+baseline\s+baseline before the change/);
  assert.match(shown.stdout, /L-002\s.+\s+6\/6\s+100\.0%\s+13\.67s\s+1\.50 calls\s+-\d+\.\d\d\s+-inf\s+improved\s+L-001\s+fewer waits/);
  assert.match(shown.stdout, /frontier over 1 baselines: fastest 17\.50s \(L-001\), fewest calls 2\.00 \(L-001\)/);
  rmSync(dir, { recursive: true, force: true });
});

test("a case that stops passing is a regression even when the rest got faster", () => {
  const { ledger, dir } = evidenceDir();
  writeRun(dir, "base.jsonl", [...repeats("c1", [10, 22, 13], 3), ...repeats("c2", [25, 14, 21], 1)]);
  assert.equal(run(["add", join(dir, "runs", "base.jsonl"), "--ledger", ledger, "--commit", "base123"]).status, 0);
  const flaky = [...repeats("c1", [5, 5, 5], 3), ...repeats("c2", [5, 5, 5], 1).map((r) => ({ ...r, ok: false, toolCalls: null }))];
  const result = run(["add", writeRun(dir, "after.jsonl", flaky), "--ledger", ledger, "--against", "L-001", "--commit", "abc1234"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /c2\s+3\/3\s+0\/3\s+20\.0 \(14\.0-25\.0\)\s+-\s+1\.00\s+-/); // the failed case has no after time or calls
  assert.match(result.stdout, /verdict: regressed/);
  rmSync(dir, { recursive: true, force: true });
});

test("comparisons report outstanding blocks and aggregate only shared cases", () => {
  const { ledger, dir } = evidenceDir();
  const shared = repeats("c1", [8, 12, 10], 2);
  const base = writeRun(dir, "base.jsonl", [...shared, ...repeats("c18", [90, 100, 110], 10)]);
  const after = writeRun(dir, "after.jsonl", [
    { id: "c1", rep: 1, ok: false, blockedBy: "external-source", detail: "recovered" },
    ...shared,
    { id: "c18", rep: 1, ok: false, blockedBy: "external-source", detail: "old probe" },
    { id: "c18", rep: 1, ok: false, blockedBy: "external-source", detail: "HTTP 503" },
  ]);
  try {
    assert.equal(run(["add", base, "--ledger", ledger, "--commit", "base123"]).status, 0);
    const compared = run(["add", after, "--ledger", ledger, "--against", "L-001", "--commit", "abc1234"]);
    assert.equal(compared.status, 0, compared.stderr);
    assert.ok(compared.stdout.includes("BLOCKED current c18#1 [external-source] HTTP 503"));
    assert.doesNotMatch(compared.stdout, /recovered|old probe/);
    assert.ok(compared.stdout.includes("mean seconds 10.0 -> 10.0, mean tool calls 2.00 -> 2.00 (1 shared cases)"));
    assert.match(compared.stdout, /verdict: no_change/);
    assert.equal(ledgerRows(ledger).rows[1].runs, "3");

    const disjoint = writeRun(dir, "disjoint.jsonl", repeats("c29", [4, 5, 6], 4));
    const incomparable = run(["add", disjoint, "--ledger", ledger, "--against", "L-001", "--commit", "abc1234"]);
    assert.equal(incomparable.status, 0, incomparable.stderr);
    assert.match(incomparable.stdout, /verdict: unreliable/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("without --commit the row records the checked-out head", () => {
  const { ledger, dir } = evidenceDir();
  const result = run(["add", writeRun(dir, "base.jsonl", repeats("c1", [10, 22, 13], 3)), "--ledger", ledger]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(ledgerRows(ledger).rows[0].commit, /^[0-9a-f]{7,40}(\+dirty)?$/);
  rmSync(dir, { recursive: true, force: true });
});

test("add rejects an unknown baseline, a wrong status and an empty run file without writing a row", () => {
  const { ledger, dir } = evidenceDir();
  const single = writeRun(dir, "run.jsonl", [{ id: "c1", ok: true, seconds: 5, toolCalls: 1 }]);
  const invalid = [
    [["add", join(dir, "runs", "empty.jsonl"), "--ledger", ledger]], // no records
    [["add", single, "--ledger", ledger, "--against", "L-009", "--commit", "abc1234"]], // no such baseline
    [["add", single, "--ledger", ledger, "--status", "improved", "--commit", "abc1234"]], // a baseline has no verdict
    [["add", single, "--ledger", ledger, "--status", "made-up", "--commit", "abc1234"]],
    [[]], // usage
  ];
  for (const args of invalid) {
    const result = run(args[0]);
    assert.notEqual(result.status, 0, args[0].join(" "));
    assert.equal(existsSync(ledger), false);
  }
  rmSync(dir, { recursive: true, force: true });
});

test("add refuses an after-run whose baseline run file is missing instead of writing a no-change row", () => {
  const { ledger, dir } = evidenceDir();
  const base = writeRun(dir, "base.jsonl", repeats("c1", [10, 22, 13], 3));
  assert.equal(run(["add", base, "--ledger", ledger, "--commit", "abc1234"]).status, 0);
  rmSync(base);
  const after = writeRun(dir, "after.jsonl", repeats("c1", [5, 11, 6], 2));
  const result = run(["add", after, "--ledger", ledger, "--against", "L-001", "--commit", "def5678"]);
  assert.notEqual(result.status, 0);
  assert.equal(ledgerRows(ledger).rows.length, 1);
  rmSync(dir, { recursive: true, force: true });
});
