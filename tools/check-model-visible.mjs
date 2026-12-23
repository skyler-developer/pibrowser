// model-visible ⟺ UI-shown check for click-test rounds.
//
// For each recent task: take the assistant messages pi recorded in the session file (the layer
// closest to the model) within the task's time window, collect the content-block types that
// carry displayable content, and require every type to have a UI landing in the task record
// (task.jsonl event kinds). A missing landing is NOT auto-fail: it fails only when Tabbit also
// renders such a node; if Tabbit does not render it either, the round passes (product choice,
// not a defect). Unknown block types are NEEDS-REVIEW (drive Tabbit once to extend the parity
// table).
//
// Usage: node tools/check-model-visible.mjs [rounds=N] [all]
//   rounds=N (default 1) checks the N newest tasks; all checks every task on disk.
//   PI_BROWSER_USERDATA overrides the default user-data directory.
// Exit codes: 0 no FAIL, 1 at least one FAIL, 2 NEEDS-REVIEW without FAIL.
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, basename, dirname } from "node:path";

/** Electron derives the userData directory from the app name; Windows and Linux use their own roots. */
function defaultUserData() {
  if (process.platform === "win32") return join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "PI 浏览器");
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "PI 浏览器");
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "PI 浏览器");
}

const userData = process.env.PI_BROWSER_USERDATA ?? defaultUserData();
const tasksDir = join(userData, "tasks");

/** One entry per pi content-block type: the task.jsonl event kind that proves its UI landing,
 *  and whether Tabbit renders a node for it (from the two-way node enumeration behind the UI
 *  parity matrix, docs/reference/ui-parity-matrix.md message-flow node row).
 *  Single table so a new type cannot gain a parity entry without its landing (or vice versa). */
const BLOCK_LANDING = {
  text: { landing: "message", tabbit: true }, // 回答正文
  thinking: { landing: "thinking", tabbit: true }, // 思考过程折叠节点
  toolCall: { landing: "tool", tabbit: true }, // 执行步骤 / 工具节点（Tabbit「沙箱： 执行命令」语义等价）
};

/** A block counts as model-visible only when it carries displayable content; the worker emits
 *  events for empty text/thinking blocks never, so an empty block must not demand a landing. */
function carriesContent(block) {
  if (block.type === "text" || block.type === "thinking") return Boolean(block[block.type]?.trim());
  return true;
}

const arg = process.argv[2] ?? "";
const rounds = arg === "all" ? Infinity : Math.max(1, Number(arg.match(/rounds=(\d+)/)?.[1] ?? 1));

const taskFiles = readdirSync(tasksDir)
  .map((name) => join(tasksDir, name, "task.jsonl"))
  .filter((p) => existsSync(p))
  .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  .slice(0, rounds);

let failCount = 0;
let reviewCount = 0;
for (const taskFile of taskFiles) {
  const label = basename(dirname(taskFile));
  let brokenLines = 0;
  const events = readFileSync(taskFile, "utf8")
    .split("\n")
    .flatMap((line) => {
      if (!line.trim()) return [];
      try {
        const parsed = JSON.parse(line);
        return [parsed.event ?? parsed];
      } catch {
        brokenLines += 1;
        return [];
      }
    });
  const stamps = events.map((e) => new Date(e.at ?? 0).getTime()).filter((ms) => ms > 0);
  if (brokenLines || stamps.length === 0) {
    // An unreadable or event-less record cannot prove anything either way.
    console.log(`SKIP ${label}: ${brokenLines} unreadable line(s), ${stamps.length} timestamped event(s)`);
    continue;
  }
  // Session assistant timestamps are the model's own wall clock, so they sit inside the task's
  // span. The window closes (almost) at the last event: a session shared with a later task must
  // not leak its messages into this one, so the tail tolerance stays minimal — session writes
  // can only lag milliseconds behind the terminal event, never a minute.
  const start = Math.min(...stamps);
  const end = Math.max(...stamps) + 2_000;
  const sessionFile = events.find((e) => e.kind === "session")?.sessionFile;
  if (!sessionFile || !existsSync(sessionFile)) {
    console.log(`SKIP ${label}: no session file (task without a conversation)`);
    continue;
  }
  // Assistant messages pi recorded inside the task's window = what the model actually produced.
  const blockTypes = new Set();
  for (const line of readFileSync(sessionFile, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.type !== "message" || entry.message?.role !== "assistant") continue;
    if (new Date(entry.timestamp).getTime() < start || new Date(entry.timestamp).getTime() > end) continue;
    for (const block of entry.message.content ?? []) if (block.type && carriesContent(block)) blockTypes.add(block.type);
  }
  const kinds = new Set(events.map((e) => e.kind).filter(Boolean));
  const report = (type, verdict) => {
    if (verdict === "review") reviewCount += 1;
    if (verdict === "fail") return `FAIL: ${type} (Tabbit renders it, PI 浏览器 UI has no landing)`;
    if (verdict === "pass") return `PASS: ${type} (Tabbit does not render it either — product choice, not a defect)`;
    return `NEEDS-REVIEW: ${type} (no Tabbit parity entry — drive Tabbit once, then extend BLOCK_LANDING)`;
  };
  const verdicts = [...blockTypes].map((type) => {
    const landing = BLOCK_LANDING[type];
    if (landing === undefined) return report(type, "review");
    if (kinds.has(landing.landing)) return null;
    return report(type, landing.tabbit ? "fail" : "pass");
  });
  if (verdicts.some((v) => v?.startsWith("FAIL"))) failCount += 1;
  console.log(`${label}\n  session block types: [${[...blockTypes].join(", ") || "none"}] | task kinds: [${[...kinds].filter((k) => Object.values(BLOCK_LANDING).some((b) => b.landing === k)).join(", ")}]`);
  const shown = verdicts.filter(Boolean);
  if (shown.length === 0) console.log("  OK: every model-visible block has a UI landing");
  for (const v of shown) console.log("  " + v);
}
const result = failCount ? `RESULT: ${failCount} task(s) FAIL` : reviewCount ? "RESULT: no failures, NEEDS-REVIEW present" : "RESULT: no failures";
console.log(`\n${result}`);
process.exit(failCount ? 1 : reviewCount ? 2 : 0);
