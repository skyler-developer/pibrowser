// The replay export (PRD §5.3, §10 item 78): one conversation rendered as a self-contained HTML
// document. It walks the same entries the history replay shows (replayEntries) and the same Markdown
// blocks the panel renders (markdown-parse.ts), so the file reads like the conversation; everything from
// the user or the model is HTML-escaped, only http(s)/mailto addresses become links, images ride as
// data URLs, and the document carries no script. The shell only saves what this returns.
import { currentUiLanguage, t } from "./ui-text";
import { uiDirection } from "../../shared/ui-language";
import type { AgentMode, ConversationDetail, PromptReference, TaskDetail, TaskOutcome } from "../../shared/ipc";
import { conversationRows, replayEntries, toolCommand, type BrowserReceiptStatus, type Entry } from "./agent-entries";
import { parseBlocks, parseInlineTokens, type Block } from "./markdown-parse";

export interface ReplayExport {
  /** Suggested file name; the shell validates it again before saving. */
  name: string;
  html: string;
}

/** One tool output longer than this is cut with a marker, so a flooding command cannot swamp the file. */
const OUTPUT_MAX = 60_000;

const MODE: Record<AgentMode, string> = { chat: t("对话", "Chat"), local: t("本地", "Local") };
const OUTCOME: Record<TaskOutcome, string> = {
  done: t("完成", "Done"),
  "done-warnings": t("完成但有警告", "Done with warnings"),
  "needs-handoff": t("需要接管", "Needs handoff"),
  "needs-review": t("结果待核对", "Result unverified"),
  cancelled: t("已暂停生成", "Paused"),
  failed: t("失败", "Failed"),
};

/** HTML-escapes text for elements and attribute values alike. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

/** Only web and mail addresses become links; anything else (javascript:, data:, file:) stays text. */
const LINK = /^(https?:|mailto:)/i;

/** An address as a link, or its label as plain text when the address is not a web or mail one. */
function linkHtml(url: string, label: string): string {
  return LINK.test(url) ? `<a href="${escapeHtml(url)}" rel="noopener noreferrer">${escapeHtml(label)}</a>` : escapeHtml(label);
}

/** Inline Markdown as HTML: the panel's inline tokens, escaped, with only web addresses as links. */
export function inlineHtml(text: string): string {
  return parseInlineTokens(text).map((token): string => {
    switch (token.kind) {
      case "text": return escapeHtml(token.text);
      case "code": return `<code>${escapeHtml(token.text)}</code>`;
      case "link": return linkHtml(token.href, token.label);
      // A local file stays its label: the export never links to or embeds a path on this machine.
      case "file": return escapeHtml(token.label);
      case "strong": return `<strong>${inlineHtml(token.text)}</strong>`;
      case "em": return `<em>${inlineHtml(token.text)}</em>`;
      case "del": return `<del>${inlineHtml(token.text)}</del>`;
    }
  }).join("");
}

function blockHtml(block: Block): string {
  switch (block.type) {
    case "heading": return `<h${block.level}>${inlineHtml(block.text)}</h${block.level}>`;
    case "paragraph": return `<p>${block.lines.map(inlineHtml).join("<br>")}</p>`;
    case "code": return `<pre><code>${escapeHtml(block.code)}</code></pre>`;
    case "hr": return "<hr>";
    case "quote": return `<blockquote>${block.lines.map(inlineHtml).join("<br>")}</blockquote>`;
    case "list": {
      const items = block.items.map((item) => item.checked === undefined
        ? `<li>${inlineHtml(item.text)}</li>`
        : `<li class="task"><input type="checkbox" disabled${item.checked ? " checked" : ""}> ${inlineHtml(item.text)}</li>`).join("");
      return block.ordered ? `<ol>${items}</ol>` : `<ul>${items}</ul>`;
    }
    case "table": {
      const row = (cells: string[], tag: "th" | "td") => `<tr>${cells.map((cell) => `<${tag}>${inlineHtml(cell)}</${tag}>`).join("")}</tr>`;
      return `<table><thead>${row(block.header, "th")}</thead><tbody>${block.rows.map((cells) => row(cells, "td")).join("")}</tbody></table>`;
    }
  }
}

/** A model reply as HTML: the panel's Markdown blocks, or the error text when the reply failed. */
export function markdownHtml(text: string): string {
  return parseBlocks(text).map(blockHtml).join("");
}

/** A reference chip as the export shows it: a local path as code, a page as a link. */
function referenceHtml(reference: PromptReference): { label: string; url?: string } {
  switch (reference.type) {
    case "file":
    case "folder":
      return { label: reference.path };
    case "selection":
      return { label: t(`${reference.title}（选文）`, `${reference.title} (selection)`), url: reference.url };
    default:
      return { label: reference.title, url: reference.url };
  }
}

/** The user's row: the prompt, the pages or paths it referenced, and the images it carried. */
function userHtml(entry: Entry): string {
  const references = entry.prompt?.references ?? entry.followUpReferences ?? [];
  const images = (entry.images ?? []).flatMap((image, index) => {
    const name = entry.imageNames?.[index] ?? "image";
    return /^data:image\//i.test(image) ? [`<img src="${escapeHtml(image)}" alt="${escapeHtml(name)}">`] : [];
  });
  const chips = references.map((reference) => {
    const { label, url } = referenceHtml(reference);
    return `<li>${url ? linkHtml(url, label) : `<code>${escapeHtml(label)}</code>`}</li>`;
  }).join("");
  return `<div class="user">${images.length ? `<div class="images">${images.join("")}</div>` : ""}<p class="prompt">${escapeHtml(entry.text)}</p>${chips ? `<ul class="refs">${chips}</ul>` : ""}</div>`;
}

/** One execution step: a tool call with its command, return and exit code, a browser receipt, a
 * produced file or a refused request. */
function stepHtml(entry: Entry): string {
  const label = entry.kind === "browser" ? t("浏览器任务", "Browser task") : entry.text;
  const state = statusLabel(entry);
  const duration = entry.durationMs === undefined ? "" : `<span class="duration">${durationLabel(entry.durationMs)}</span>`;
  const exit = entry.exitCode === undefined ? "" : `<span class="exit">${exitLabel} ${entry.exitCode}</span>`;
  const head = `<div class="step-head"><span class="label">${escapeHtml(label)}</span><span class="status${entry.error ? " error" : ""}">${escapeHtml(state)}</span>${duration}${exit}</div>`;
  if (entry.kind === "tool") {
    const command = toolCommand(entry.input);
    const output = entry.output ?? "";
    const cut = output.length > OUTPUT_MAX ? `${output.slice(0, OUTPUT_MAX)}\n… [${truncatedLabel}]` : output;
    return `<li class="step tool${entry.error ? " error" : ""}">${head}${command ? `<pre class="cmd">${escapeHtml(command)}</pre>` : ""}${cut ? `<pre class="out">${escapeHtml(cut)}</pre>` : ""}</li>`;
  }
  if (entry.kind === "file") return `<li class="step file">${head}<code class="path">${escapeHtml(entry.path ?? entry.text)}</code></li>`;
  if (entry.kind === "blocked") return `<li class="step blocked">${head}</li>`;
  return `<li class="step browser${entry.error ? " error" : ""}">${head}</li>`;
}

const exitLabel = t("退出码", "exit");
const truncatedLabel = t("输出已截断", "output truncated");
const thinkingLabel = t("思考过程", "Thinking");
const chatLabel = t("会话", "chat");
const replayLabel = t("回放", "replay");
const receiptState: Record<BrowserReceiptStatus, () => string> = {
  queued: () => t("等待执行", "Queued"),
  running: () => t("运行中", "Running"),
  ok: () => t("完成", "Done"),
  error: () => t("失败", "Failed"),
  uncertain: () => t("结果待核对", "Result unverified"),
};

/** A step's state word, in the export's language (the panel's own label is Chinese-only for now). */
function statusLabel(entry: Pick<Entry, "running" | "incomplete" | "error" | "receiptStatus" | "receiptAttention">): string {
  if (entry.incomplete) return t("未收到完成结果", "No completion result");
  if (entry.receiptAttention === "handoff") return OUTCOME["needs-handoff"];
  if (entry.receiptAttention === "review") return t("结果待核对", "Result unverified");
  if (entry.receiptStatus) return receiptState[entry.receiptStatus]();
  if (entry.running) return t("执行中", "Running");
  if (entry.error) return t("失败", "Failed");
  return t("已完成", "Done");
}

/** Elapsed time the way the panel writes it: sub-second runs read as under a second, not as 0. */
function durationLabel(ms: number): string {
  if (ms < 1000) return t("<1 秒", "<1 s");
  if (ms < 60_000) return t(`${(ms / 1000).toFixed(1)} 秒`, `${(ms / 1000).toFixed(1)} s`);
  return t(`${Math.floor(ms / 60_000)} 分 ${Math.round((ms % 60_000) / 1000)} 秒`, `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);
}

/** Token use of one turn, summed from its usage events. */
function turnUsage(turn: TaskDetail): { input: number; output: number } {
  const total = { input: 0, output: 0 };
  for (const event of turn.events) if (event.kind === "usage") {
    total.input += event.input;
    total.output += event.output;
  }
  return total;
}

function formatTokens(count: number): string {
  return count >= 10_000 ? `${Math.round(count / 1000)}k` : String(count);
}

function clock(iso: string): string {
  const at = Date.parse(iso);
  return Number.isNaN(at) ? iso : new Date(at).toLocaleString();
}

/** The entries of one turn as the history replay shows them, without the footer line replayEntries
 * appends to every turn (the export writes its own footer from the turn's metadata) and, for a
 * conversation without a session file, without the note it adds after that footer. */
function turnEntries(conversation: ConversationDetail, turn: TaskDetail): Entry[] {
  const { entries } = replayEntries({ ...conversation, turns: [turn] });
  const list = [...entries];
  if (!conversation.sessionFile && list.at(-1)?.kind === "mode") list.pop();
  if (list.at(-1)?.kind === "mode") list.pop();
  return list;
}

function entryHtml(entry: Entry): string {
  switch (entry.kind) {
    case "user": return userHtml(entry);
    case "agent": return `<div class="agent${entry.error ? " error" : ""}">${entry.error ? `<p>${escapeHtml(entry.text)}</p>` : markdownHtml(entry.text)}${entry.sources?.length ? `<ul class="sources">${entry.sources.map((source) => `<li>${linkHtml(source.url, source.title || source.url)}</li>`).join("")}</ul>` : ""}</div>`;
    case "thinking": return `<details class="thinking"><summary>${thinkingLabel}</summary><pre>${escapeHtml(entry.text)}</pre></details>`;
    case "result": return `<div class="result${entry.error ? " error" : ""}">${escapeHtml(entry.text)}</div>`;
    case "mode": return `<div class="goal">${escapeHtml(entry.text)}</div>`;
    case "notice": return `<div class="result${entry.tone === "warning" ? " error" : ""}">${escapeHtml(entry.text)}</div>`;
    case "file":
    case "blocked": return `<ol class="step-list">${stepHtml(entry)}</ol>`;
    default: return "";
  }
}

/** Reuse the panel's turn boundaries and keep the full tool receipts in the exported replay. */
function bodyHtml(entries: Entry[]): string {
  const rows = conversationRows(entries, false);
  type Group = { html: string[]; steps: number; durationMs?: number; open: boolean };
  const groups = new Map<number, Group>();
  const parts: Array<string | Group> = [];
  for (const row of rows) {
    if (row.kind === "execution") {
      const group = { html: [], steps: 0, durationMs: row.durationMs, open: Boolean(row.chat) };
      groups.set(row.key, group);
      parts.push(group);
      continue;
    }
    const html = row.kind === "entry" ? entryHtml(row.entry) : `<ol class="step-list">${row.entries.map(stepHtml).join("")}</ol>`;
    const group = row.groupKey === undefined ? undefined : groups.get(row.groupKey);
    if (group) {
      group.html.push(html);
      if (row.kind === "stage") group.steps += row.entries.length;
    } else parts.push(html);
  }
  return parts.map((part) => {
    if (typeof part === "string") return part;
    const summary = part.steps ? t(`执行步骤 · ${part.steps} 步`, `Steps · ${part.steps}`) : t("执行步骤", "Steps");
    const time = part.durationMs === undefined ? "" : ` · ${durationLabel(part.durationMs)}`;
    return `<details class="steps"${part.open ? " open" : ""}><summary>${summary}${time}</summary><div class="steps-body">${part.html.join("")}</div></details>`;
  }).join("");
}

function turnHtml(conversation: ConversationDetail, turn: TaskDetail): string {
  const entries = turnEntries(conversation, turn);
  const body = bodyHtml(entries);
  const usage = turnUsage(turn);
  const elapsed = turn.endedAt ? Date.parse(turn.endedAt) - Date.parse(turn.startedAt) : Number.NaN;
  const footer = [
    MODE[turn.mode],
    turn.modelName ?? turn.modelId,
    turn.outcome ? OUTCOME[turn.outcome] : t("未完成", "Unfinished"),
    clock(turn.startedAt),
    Number.isNaN(elapsed) ? "" : durationLabel(elapsed),
    usage.input || usage.output ? t(`输入 ${formatTokens(usage.input)} / 输出 ${formatTokens(usage.output)} token`, `${formatTokens(usage.input)} in / ${formatTokens(usage.output)} out tokens`) : "",
    turn.projectName ?? "",
  ].filter((text): text is string => Boolean(text)).map(escapeHtml).join(" · ");
  return `<section class="turn">${body}<div class="footer">${footer}</div></section>`;
}

/** The document's style: the design system's tokens as a static sheet, light and dark by the reader's system. */
const STYLE = `
:root { color-scheme: light dark; --window: #f4f4f5; --content: #ffffff; --inset: #eeeef1; --text: #18181b; --muted: #62626b; --divider: #e4e4e7; --accent: #2563eb; --accent-soft: rgb(37 99 235 / 12%); --danger: #b91c1c; }
@media (prefers-color-scheme: dark) { :root { --window: #1f1f23; --content: #2c2c31; --inset: #323234; --text: #f4f4f5; --muted: #aaaab2; --divider: #414145; --accent: #60a5fa; --accent-soft: rgb(96 165 250 / 18%); --danger: #fca5a5; } }
* { box-sizing: border-box; }
body { margin: 0; padding: 32px 16px 64px; background: var(--window); color: var(--text); font: 14px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 860px; margin: 0 auto; }
header { margin-bottom: 24px; }
header h1 { margin: 0 0 8px; font-size: 20px; line-height: 28px; font-weight: 600; }
header .meta { color: var(--muted); font-size: 12px; line-height: 18px; }
.turn { background: var(--content); border: 1px solid var(--divider); border-radius: 12px; padding: 20px; margin: 0 0 16px; }
.user { background: var(--accent-soft); border-radius: 16px; padding: 12px 16px; margin: 0 0 12px auto; max-width: 720px; }
.user .prompt { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.user .images { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; }
.user img { max-width: 240px; max-height: 240px; border-radius: 8px; display: block; }
.refs { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
.refs li { background: var(--content); border-radius: 9999px; padding: 2px 10px; font-size: 12px; }
a { color: var(--accent); }
.steps { margin: 0 0 12px; border: 1px solid var(--divider); border-radius: 8px; background: var(--inset); }
.steps > summary { cursor: pointer; padding: 8px 12px; font-size: 13px; color: var(--muted); }
.steps-body { padding: 0 12px 12px; }
.step-list { list-style: none; margin: 0; padding: 0 0 8px; }
.step { margin: 8px 0 0; }
.step-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: baseline; font-size: 13px; }
.step-head .label { font-weight: 500; }
.step-head .status, .step-head .duration, .step-head .exit { color: var(--muted); font-size: 12px; }
.step-head .status.error, .step.error .label { color: var(--danger); }
pre { margin: 6px 0 0; padding: 8px 10px; border-radius: 6px; background: var(--window); border: 1px solid var(--divider); font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
code { font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
.step .path { display: block; margin-top: 4px; overflow-wrap: anywhere; }
.thinking { margin: 0 0 12px; color: var(--muted); }
.thinking pre { color: var(--text); max-height: 320px; overflow: auto; }
.agent { overflow-wrap: anywhere; }
.agent h1, .agent h2, .agent h3 { font-size: 15px; line-height: 22px; margin: 16px 0 6px; }
.agent h1 { font-size: 17px; }
.agent p { margin: 8px 0; }
.agent pre { overflow-x: auto; }
.agent table { border-collapse: collapse; margin: 8px 0; font-size: 13px; display: block; overflow-x: auto; }
.agent th, .agent td { border: 1px solid var(--divider); padding: 4px 8px; text-align: left; vertical-align: top; }
.agent blockquote { margin: 8px 0; padding: 4px 12px; border-left: 3px solid var(--divider); color: var(--muted); }
.agent.error p { color: var(--danger); }
.sources { list-style: none; margin: 8px 0 0; padding: 0; font-size: 12px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 6px 14px; }
.result { margin: 12px 0 0; color: var(--muted); font-size: 12px; }
.result.error { color: var(--danger); }
.goal { margin: 8px 0; color: var(--muted); font-size: 12px; }
.footer { margin-top: 16px; padding-top: 8px; border-top: 1px solid var(--divider); color: var(--muted); font-size: 12px; }
@media print { body { background: #fff; padding: 0; } .turn { break-inside: avoid-page; } }
`;

/** Renders one conversation as a self-contained HTML document. The name follows the title; the
 * shell validates it again before saving. */
export function renderReplayHtml(conversation: ConversationDetail): ReplayExport {
  const { entries, usage } = replayEntries(conversation);
  const turns = conversation.turns.length;
  const models = [...new Set(conversation.turns.map((turn) => turn.modelName ?? turn.modelId).filter((name): name is string => Boolean(name)))];
  const first = conversation.turns[0]?.startedAt;
  const last = conversation.turns.at(-1)?.endedAt ?? conversation.turns.at(-1)?.startedAt;
  const meta = [
    conversation.turns.at(-1) ? MODE[conversation.turns.at(-1)!.mode] : "",
    conversation.project?.name,
    turns === 1 ? t(`${turns} 轮`, `${turns} turn`) : t(`${turns} 轮`, `${turns} turns`),
    first ? `${clock(first)}${last && last !== first ? ` – ${clock(last)}` : ""}` : "",
    models.join(", "),
    usage.input || usage.output ? t(`累计输入 ${formatTokens(usage.input)} / 输出 ${formatTokens(usage.output)} token`, `${formatTokens(usage.input)} in / ${formatTokens(usage.output)} out tokens in total`) : "",
    t(`${entries.filter((entry) => entry.kind === "tool").length} 次工具调用`, `${entries.filter((entry) => entry.kind === "tool").length} tool calls`),
    t(`导出于 ${new Date().toLocaleString()}`, `Exported ${new Date().toLocaleString()}`),
  ].filter((text): text is string => Boolean(text)).map(escapeHtml).join(" · ");
  const title = conversation.title.trim() || t("未命名会话", "Untitled chat");
  const html = `<!doctype html>
<html lang="${currentUiLanguage()}" dir="${uiDirection(currentUiLanguage())}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<meta name="generator" content="${t("PI 浏览器", "PI Browser")}">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header>
<h1>${escapeHtml(title)}</h1>
<div class="meta">${meta}</div>
</header>
${conversation.turns.map((turn) => turnHtml(conversation, turn)).join("\n")}
</main>
</body>
</html>
`;
  return { name: `${title.replace(/[/\\:*?"<>|\u0000-\u001f]/g, "-").trim() || chatLabel}-${replayLabel}.html`, html };
}
