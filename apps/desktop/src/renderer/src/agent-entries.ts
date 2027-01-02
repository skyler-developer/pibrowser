import { currentUiLanguage, t } from "./ui-text";
import type { AgentEvent, AgentMode, ConversationDetail, TaskMeta, TaskOutcome } from "../../shared/ipc";
import type { BrowserSource, ContextUsage } from "@pibrowser/agent-core";

/** The goal-mode agent event, as a type alias so the renderer speaks the contract's shape. */
export type GoalEvent = Extract<AgentEvent, { kind: "goal" }>;

// Pure entry model for the Agent panel: one entry per user message, mode line, tool call, agent
// reply or result, built from agent events. Shared by the panel and the conversation store, so
// background conversations record the same rows the live panel would show (ADR 0020).
export interface Entry {
  key: number;
  kind: "user" | "agent" | "thinking" | "tool" | "mode" | "file" | "result" | "blocked" | "browser" | "notice";
  text: string;
  /** Only the user row that started a task owns its replay context and fork boundaries. */
  prompt?: Pick<TaskMeta, "sessionStartId" | "sessionEndId" | "references" | "htmlContent" | "sourceDetached" | "outcome" | "endedAt"> & { taskId?: string; mode?: AgentMode };
  /** User rows: data URLs of the images pasted with the prompt, in attachment order. */
  images?: string[];
  /** User rows: the prompt's text form with each image as `@name` where it sat; present only on rows with images. */
  markup?: string;
  /** User rows: a reference-capsule prompt's serialized chips (`<pibrowser-reference>` elements),
   * the same string the task record keeps as `htmlContent`; present only on rows without images. */
  capsuleMarkup?: string;
  /** Serialized chips in a user follow-up within the current task. */
  followUpMarkup?: string;
  /** Verified element references carried by a user follow-up within the current task. */
  followUpReferences?: TaskMeta["references"];
  /** User rows: file names of the pasted images, in the same order as `images`. */
  imageNames?: string[];
  running?: boolean;
  incomplete?: boolean;
  error?: boolean;
  /** Agent rows: the failure came from the built-in provider's model request, so the panel shows
   *  its message in the error block; external Agent backends and host failures omit it. */
  providerError?: true;
  /** For file entries: the path to reveal. */
  path?: string;
  /** Tool entries: raw tool name + arguments for the expanded detail (A3). */
  tool?: string;
  input?: string;
  output?: string;
  /** Tool rows: the process exit code the tool reported, when it has one (shell tools). */
  exitCode?: number;
  /** Wall-clock time of the turn this row belongs to; the meta rows under a message show it. */
  at?: number;
  /** Tool rows: finished duration (ms) for group totals. */
  durationMs?: number;
  /** Tool rows: start timestamp for the live elapsed timer while running. */
  startedAt?: number;
  /** Agent rows: text is still streaming in; the caret shows and the final `message` replaces it.
   *  Thinking rows stream the same way, into a 思考过程 node. */
  streaming?: boolean;
  /** A model message's role in the execution timeline, once the provider response ends. */
  phase?: Extract<AgentEvent, { kind: "message" }>["phase"];
  /** Agent rows: model that produced this reply, retained when a later turn switches models. */
  model?: TaskModelInfo;
  /** Browser rows: the request id this row tracks; browser-receipt events update the row in place. */
  requestId?: string;
  /** Browser rows: the receipt's status; queued/running keep the row's live dot spinning. */
  receiptStatus?: BrowserReceiptStatus;
  /** A receipt reported a condition the user may need to act on. */
  receiptAttention?: "handoff" | "review";
  /** Agent rows: pages this turn explicitly referenced, inlined into the model context; rendered
   *  as the reply's citation row (B-018/B-036, citation-driven). */
  sources?: BrowserSource[];
  /** Notice rows: how loud the line is (a backend's own diagnostic). */
  tone?: "info" | "warning";
}

/** The closing reply of each task is paired with the prompt that started it. Steered messages
 * stay inside that task, alongside its intermediate model replies and tool calls. */
export function taskReplies(entries: readonly Entry[]): Map<number, Entry> {
  const replies = new Map<number, Entry>();
  let prompt: Entry | undefined;
  let lastReply: Entry | undefined;
  for (const entry of entries) {
    if (entry.prompt) {
      if (lastReply && prompt) replies.set(lastReply.key, prompt);
      prompt = entry;
      lastReply = undefined;
    } else {
      const outcome = prompt?.prompt?.outcome;
      // A stopped or failed turn still offers the existing answer actions on its last visible text.
      const interrupted = outcome === "cancelled" || outcome === "failed";
      if (prompt?.prompt?.mode === "local" && !interrupted && replyBoundary(entry)) lastReply = undefined;
      if (interrupted ? isAssistantText(entry) : isReply(entry)) lastReply = entry;
    }
  }
  if (lastReply && prompt) replies.set(lastReply.key, prompt);
  return replies;
}

/** The result row that closes each task, paired with the prompt that started it: the turn's last
 * result row, which the closing reply's footer carries on the same line as its time. */
export function taskResults(entries: readonly Entry[]): Map<number, Entry> {
  const results = new Map<number, Entry>();
  let prompt: Entry | undefined;
  for (const entry of entries) {
    if (entry.prompt) prompt = entry;
    else if (entry.kind === "result" && prompt) results.set(prompt.key, entry);
  }
  return results;
}

/** Prompts of failed turns, keyed by their error row. An error row keeps pointing at the prompt
 * that failed even after later turns, so its 重试 action resends that prompt. */
export function errorPrompts(entries: readonly Entry[]): Map<number, Entry> {
  const prompts = new Map<number, Entry>();
  let prompt: Entry | undefined;
  for (const entry of entries) {
    if (entry.prompt) prompt = entry;
    else if (prompt && entry.kind === "agent" && entry.error) prompts.set(entry.key, prompt);
  }
  return prompts;
}

export const MODE_LABEL: Record<AgentMode, string> = { chat: t("对话", "Chat"), local: t("本地", "Local") };
export const OUTCOME_LABEL: Record<TaskOutcome, string> = {
  done: t("完成", "Done"),
  "done-warnings": t("完成但有警告", "Done with warnings"),
  "needs-handoff": t("需要接管", "Needs handoff"),
  "needs-review": t("结果待核对", "Review needed"),
  cancelled: t("已暂停生成", "Stopped"),
  failed: t("失败", "Failed"),
};

/** The browser-receipt agent event, as a type alias so the renderer speaks the contract's shape. */
export type BrowserReceiptEvent = Extract<AgentEvent, { kind: "browser-receipt" }>;
export type BrowserReceiptStatus = BrowserReceiptEvent["status"];

/** Localized status labels for the browser step rows. */
export const RECEIPT_STATUS_LABEL: Record<BrowserReceiptStatus, string> = {
  queued: t("等待执行", "Queued"),
  running: t("运行中", "Running"),
  ok: t("完成", "Done"),
  error: t("失败", "Failed"),
  uncertain: t("结果待核对", "Review needed"),
};

export const BROWSER_RUNNING_LABEL = t("进行中", "In progress");
export const TASK_RUNNING_LABEL = t("执行中", "Running");

/** The server's message inside a provider error body: `message` first (the field Tabbit shows),
 * then the OpenAI SDK's `error.message` / `error` string. A hint appended on a later line (the
 * openai-responses usage limits) is ignored. Empty when the body carries none. */
function providerErrorDetail(body: string): string {
  for (const candidateText of [body, body.split("\n")[0] ?? ""]) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidateText);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const record = parsed as Record<string, unknown>;
    const nested = record.error && typeof record.error === "object" && !Array.isArray(record.error)
      ? (record.error as Record<string, unknown>).message
      : record.error;
    for (const candidate of [record.message, nested]) {
      if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    }
  }
  return "";
}

const statusFailure = (status: string) => t(`接口异常：${status}，请重试`, `API error: ${status}, please retry`);

/** The line the panel shows for a failed reply, shaped like Tabbit's error block. A built-in
 * provider failure (`provider`) shows the provider's own message when its JSON body has one,
 * otherwise a status line, or a network hint for connection failures. Failures without the
 * provider mark (external Agent backends, host failures) keep their text unless they carry a
 * JSON error body (older history rows predate the mark). */
export function agentErrorText(raw: string, provider = false): string {
  const text = raw.trim();
  if (!text) return provider ? t("发生错误，请重试", "Something went wrong. Please try again.") : raw;
  const statusBody = (status: string, body: string): string | null => {
    const trimmed = body.trim();
    const detail = trimmed.startsWith("{") ? providerErrorDetail(trimmed) : "";
    if (detail) return detail;
    return provider ? statusFailure(status) : null;
  };
  if (text.startsWith("{")) {
    const detail = providerErrorDetail(text);
    if (detail) return detail;
  }
  // Google's SDK prefixes stream errors with "got status: <status>. <json>".
  const google = /^got status:\s*(\d{3})\.\s*([\s\S]*)$/iu.exec(text);
  if (google) {
    const message = statusBody(google[1] ?? "", google[2] ?? "");
    if (message !== null) return message;
  }
  // pi-ai formats HTTP failures as "<status>: <body>" or "<label> (<status>): <body>".
  const colon = /^(?:[A-Za-z][A-Za-z0-9 .-]*\((\d{3})\):\s*|(\d{3}):\s*)([\s\S]*)$/u.exec(text);
  if (colon) {
    const message = statusBody(colon[1] ?? colon[2] ?? "", colon[3] ?? "");
    if (message !== null) return message;
  }
  // The Anthropic SDK formats its failures as "<status> <text or json body>" with a space.
  const spaced = (provider ? /^(\d{3})\s+([\s\S]*)$/u : /^(\d{3})\s+(\{[\s\S]*)$/u).exec(text);
  if (spaced) {
    const message = statusBody(spaced[1] ?? "", spaced[2] ?? "");
    if (message !== null) return message;
  }
  if (!provider) return text;
  if (/^(?:Connection error|fetch failed|Request timed out)/iu.test(text)
    || /\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN)\b/u.test(text)) {
    return t("网络连接失败，请检查网络设置后重试", "Network connection failed. Check your network and retry.");
  }
  if (/^(?:model request failed|Provider returned an error stop reason|Request was aborted|An unknown error occurred)$/iu.test(text)) {
    return t("发生错误，请重试", "Something went wrong. Please try again.");
  }
  return text;
}

/** Composer status for the running turn. An unconfirmed result is shown on its step row. */
export function runningStatusLabel(statuses: Iterable<BrowserReceiptStatus>): string {
  const current = new Set(statuses);
  if (current.has("running")) return BROWSER_RUNNING_LABEL;
  if (current.has("queued")) return t("浏览器任务等待执行", "Browser task queued");
  return TASK_RUNNING_LABEL;
}

/** Friendly one-line titles for the execution nodes: the node header reads as a sentence, so a raw
 * tool name only shows when it has no title yet. */
export const TOOL_LABEL: Record<string, string> = {
  bash: t("运行终端命令", "Run terminal command"),
  powershell: t("运行 PowerShell 命令", "Run PowerShell command"),
  read: t("读取文件", "Read file"),
  write: t("写入文件", "Write file"),
  edit: t("修改文件", "Edit file"),
  browser: t("浏览网页", "Browse web"),
  browser_js: t("执行浏览器脚本", "Run browser script"),
  list_tabs: t("查看标签页", "List tabs"),
  page_goto: t("打开网页", "Open page"),
  page_click: t("点击页面元素", "Click page element"),
  page_click_link: t("点击链接", "Click link"),
  page_fill: t("填写内容", "Fill content"),
  page_type: t("输入内容", "Enter text"),
  page_press: t("按键", "Press key"),
  page_select_option: t("选择选项", "Select option"),
  page_hover: t("悬停元素", "Hover over element"),
  page_scroll: t("滚动页面", "Scroll page"),
  page_scroll_into_view: t("滚动到元素", "Scroll element into view"),
  page_keyboard_type: t("键盘输入", "Type on keyboard"),
  page_key_press: t("键盘按键", "Press keyboard key"),
  page_inner_text: t("读取元素文本", "Read element text"),
  page_read: t("读取页面内容", "Read page"),
  page_markdown: t("读取页面 Markdown", "Read page Markdown"),
  page_wait_for: t("等待页面状态", "Wait for page state"),
  page_screenshot: t("网页截图", "Take page screenshot"),
  page_evaluate: t("执行页面脚本", "Run page script"),
  web_search: t("网页搜索", "Search web"),
  browser_navigate: t("打开网页", "Open page"),
  browser_click: t("点击页面元素", "Click page element"),
  browser_type: t("填写内容", "Enter text"),
  browser_extract_text: t("读取网页内容", "Read page content"),
  browser_screenshot: t("网页截图", "Take page screenshot"),
  update_goal: t("更新目标状态", "Update goal status"),
};

/** The goal row's text: progress while the goal runs, and how it ended when it stops. */
export function goalLabel(event: GoalEvent): string {
  const { status, turns, maxTurns, reason } = event;
  switch (status) {
    case "active":
      return t(`目标模式 · 第 ${turns}/${maxTurns} 轮`, `Goal mode · run ${turns}/${maxTurns}`);
    case "complete":
      if (event.evidence?.length === 1 && event.evidence[0] === "self") {
        return t(`目标已完成（${turns} 轮，模型自检）${reason ? `：${reason}` : ""}`, `Goal complete (${turns} runs, model self-check)${reason ? `: ${reason}` : ""}`);
      }
      return reason ? t(`目标已完成（${turns} 轮）：${reason}`, `Goal complete (${turns} runs): ${reason}`) : t(`目标已完成（${turns} 轮）`, `Goal complete (${turns} runs)`);
    case "blocked":
      return reason ? t(`目标受阻，已停止（${turns} 轮）：${reason}`, `Goal blocked, stopped (${turns} runs): ${reason}`) : t(`目标受阻，已停止（${turns} 轮）`, `Goal blocked, stopped (${turns} runs)`);
    case "budget":
      return t(`目标未完成：已达 ${maxTurns} 轮上限`, `Goal not met: the ${maxTurns}-run limit was reached`);
    case "stalled":
      return t(
        `目标未完成：连续两轮没有新进展，已停止${reason ? `（${reason}）` : ""}`,
        `Goal not met: stopped after two runs without progress${reason ? ` (${reason})` : ""}`,
      );
    case "handoff":
      return t("目标已暂停：有一步需要你亲手完成，做完后可再次发送继续", "Goal paused: a step needs you; send again to continue");
    case "unmarked":
      return t("目标未完成：最后一轮出错", "Goal not met: the last model run failed");
  }
}

/** The node's 命令内容: a shell call's command verbatim, any other call's arguments as readable
 * JSON. Empty when the call carried no arguments at all. */
export function toolCommand(input: string | undefined): string {
  if (!input) return "";
  let args: unknown;
  try {
    args = JSON.parse(input);
  } catch {
    return input;
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) return typeof args === "string" ? args : input;
  const record = args as Record<string, unknown>;
  if (typeof record.command === "string") return record.command;
  return Object.keys(record).length ? JSON.stringify(record, null, 2) : "";
}

/** The node header's state word; the dot and the colours stay the panel's business. */
export function toolStatusLabel(entry: Pick<Entry, "running" | "incomplete" | "error">): string {
  if (entry.running) return t("执行中", "Running");
  if (entry.incomplete) return t("未收到完成结果", "No completion result received");
  if (entry.error) return t("失败", "Failed");
  return t("已完成", "Done");
}

/** Elapsed time as the node header shows it: sub-second runs read as "<1 秒" instead of "0.0 秒". */
export function formatDuration(ms: number): string {
  if (ms < 1000) return t("<1 秒", "<1s");
  if (ms < 60_000) return t(`${(ms / 1000).toFixed(1)} 秒`, `${(ms / 1000).toFixed(1)}s`);
  return t(`${Math.floor(ms / 60_000)} 分 ${Math.round((ms % 60_000) / 1000)} 秒`, `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`);
}

/** The time under a message, as the reference panel writes it: 今天 21:38 / 昨天 09:05 / 3月2日 21:38. */
export function formatClock(at: number): string {
  const date = new Date(at);
  const clock = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  if (sameDay) return t(`今天 ${clock}`, `Today ${clock}`);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return t(`昨天 ${clock}`, `Yesterday ${clock}`);
  const language = currentUiLanguage();
  if (language === "zh") return t(`${date.getMonth() + 1}月${date.getDate()}日 ${clock}`, `${date.getMonth() + 1}/${date.getDate()} ${clock}`);
  const day = date.toLocaleDateString(language, { month: "short", day: "numeric" });
  return `${day} ${clock}`;
}

/** How much of a return a node shows before the reader asks for more: its last lines, capped by
 * characters as well, so a huge output opens on its outcome instead of a wall of text. */
export const RECENT_OUTPUT_LINES = 12;
export const RECENT_OUTPUT_CHARS = 2000;

/** The recent tail of a return; the whole text when it is already short, so a caller can compare
 * the two to decide whether the node needs a "展开更多输出" control at all. */
export function recentOutput(text: string): string {
  const tail = text.split("\n").slice(-RECENT_OUTPUT_LINES).join("\n");
  return tail.length > RECENT_OUTPUT_CHARS ? tail.slice(-RECENT_OUTPUT_CHARS) : tail;
}

/** What a step did, in the few buckets a stage summary is written from. */
export type StepKind = "browse" | "command" | "read" | "write" | "search" | "other";

export function stepKind(entry: Pick<Entry, "kind" | "tool">): StepKind {
  if (entry.kind === "browser") return "browse";
  const tool = entry.tool ?? "";
  if (tool === "bash" || tool === "powershell") return "command";
  if (tool === "read") return "read";
  if (tool === "write" || tool === "edit") return "write";
  if (tool === "web_search") return "search";
  if (tool === "browser" || tool.startsWith("page_") || tool === "browser_js" || tool === "list_tabs") return "browse";
  return "other";
}

/** A stage's one-line summary, written only from what its steps actually did. */
export const STAGE_LABEL: Record<StepKind, string> = {
  browse: t("浏览了网页", "Browsed the web"),
  command: t("运行了命令", "Ran commands"),
  read: t("读取了文件", "Read files"),
  write: t("修改了文件", "Modified files"),
  search: t("搜索了网页", "Searched the web"),
  other: t("执行了操作", "Performed actions"),
};

/** A stage's state word from its steps. A failed, unconfirmed or unended step states that on its own
 * row only, so a stage holding one gets no state word; a stage whose steps all ended well reads 已完成. */
export function stageStatusLabel(entries: readonly Entry[]): string {
  if (entries.some((entry) => entry.running)) return t("执行中", "Running");
  if (entries.some((entry) => entry.error || entry.incomplete || entry.receiptAttention || entry.receiptStatus === "uncertain")) return "";
  return t("已完成", "Done");
}

/** Consecutive entries that share a bucket form one run, so repeated calls read as one line. */
export function runsOf<T extends { key: number }>(entries: readonly T[], bucket: (entry: T) => string): Array<{ key: number; bucket: string; entries: T[] }> {
  const runs: Array<{ key: number; bucket: string; entries: T[] }> = [];
  for (const entry of entries) {
    const value = bucket(entry);
    const last = runs.at(-1);
    if (last && last.bucket === value) last.entries.push(entry);
    else runs.push({ key: entry.key, bucket: value, entries: [entry] });
  }
  return runs;
}

function isToolStep(entry: Entry): boolean {
  return entry.kind === "tool" || entry.kind === "browser";
}

function isAssistantText(entry: Entry): boolean {
  return entry.kind === "agent" && !entry.error && Boolean(entry.text.trim());
}

function isReply(entry: Entry): boolean {
  return isAssistantText(entry) && entry.phase !== "commentary";
}

function replyBoundary(entry: Entry): boolean {
  return entry.kind === "user" || entry.kind === "tool" || (entry.kind === "browser" && Boolean(entry.running)) ||
    (entry.kind === "agent" && Boolean(entry.text.trim())) || (entry.kind === "thinking" && Boolean(entry.streaming));
}

type MessageRow = { kind: "entry"; entry: Entry; groupKey?: number };
export type StageRow = { kind: "stage"; key: number; entries: Entry[]; groupKey?: number; chat?: boolean; showSummary: boolean };
type ExecutionRow = { kind: "execution"; key: number; running?: boolean; startedAt?: number; durationMs?: number; chat?: boolean };
export type ConversationRow = MessageRow | StageRow | ExecutionRow;

function activityRuns(entries: readonly Entry[]) {
  return runsOf(entries, (entry) => isToolStep(entry) ? "tools" : String(entry.key));
}

function chatRows(entries: readonly Entry[]): ConversationRow[] {
  return activityRuns(entries).flatMap<ConversationRow>((run) => {
    if (run.bucket !== "tools") return [{ kind: "entry", entry: run.entries[0]! }];
    const running = run.entries.some((entry) => entry.running);
    const durationMs = running ? undefined : run.entries.reduce((sum, entry) => sum + (entry.durationMs ?? 0), 0);
    const startedAt = run.entries.reduce((first, entry) => Math.min(first, entry.startedAt ?? Infinity), Infinity);
    const stages = runsOf(run.entries, stepKind).map<StageRow>((stage) => ({
      kind: "stage", key: stage.key, entries: stage.entries, groupKey: run.key, chat: true, showSummary: true,
    }));
    return [{ kind: "execution", key: run.key, running, startedAt: Number.isFinite(startedAt) ? startedAt : undefined, durationMs, chat: true }, ...stages];
  });
}

function needsReview(entry: Entry): boolean {
  return Boolean(entry.incomplete || entry.receiptAttention === "review" || entry.receiptStatus === "uncertain");
}

/** Receipts already represented by their command stay in the log and export. A receipt that needs
 * inspection has its own step row, including while it is still running. */
export function isVisibleStep(entry: Entry): boolean {
  return entry.kind === "tool" || (entry.kind === "browser" && Boolean(entry.running || entry.error || entry.receiptAttention || needsReview(entry)));
}

/** The answer covers the whole task. A steer cuts the display at its user row, with the process
 * on each side keeping its own disclosure. Until an answer arrives, the timeline reads inline. */
function localRows(prompt: Entry, entries: readonly Entry[], running: boolean): ConversationRow[] {
  const outcome = prompt.prompt?.outcome;
  const tail = entries.findLast(replyBoundary);
  const canFold = tail && isReply(tail) && !entries.some((entry) => entry.receiptAttention === "handoff") && (running
    ? tail.streaming || tail.phase === "final_answer"
    : outcome === "done" || outcome === "done-warnings" || (outcome === "needs-review" && entries.some(needsReview)));
  const elapsed = prompt.prompt?.endedAt && prompt.at !== undefined ? Date.parse(prompt.prompt.endedAt) - prompt.at : NaN;
  let durationMs = Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : undefined;
  const rows: ConversationRow[] = [];
  const sources = new Map<string, BrowserSource>();
  let segmentKey = prompt.key;
  let segment: Entry[] = [];

  const appendSegment = (live: boolean) => {
    const runs = activityRuns(segment.filter((entry) => entry.kind !== "agent" || entry.text.trim()));
    const items = runs.map<MessageRow | StageRow>((run, index) => run.bucket === "tools"
      ? { kind: "stage", key: run.key, entries: run.entries, showSummary: canFold || !live || index < runs.length - 1 || !run.entries.some(isVisibleStep) }
      : { kind: "entry", entry: run.entries[0]! });
    const foldable = (row: MessageRow | StageRow) => row.kind === "stage"
      ? row.entries.every((entry) => !entry.running && !needsReview(entry))
      : row.entry.kind === "agent" && row.entry !== tail && !row.entry.error;
    // Keep reasoning as a standalone disclosure in a text-only turn. With execution, it lives
    // alongside the commentary and command stages that it led to.
    if (canFold && items.some(foldable)) {
      rows.push({ kind: "execution", key: segmentKey, durationMs });
      durationMs = undefined;
      for (const item of items) {
        if (!foldable(item) && !(item.kind === "entry" && item.entry.kind === "thinking" && !item.entry.streaming)) continue;
        item.groupKey = segmentKey;
        if (item.kind === "entry" && item.entry.sources?.length) {
          for (const source of item.entry.sources) sources.set(source.url, source);
          item.entry = { ...item.entry, sources: undefined };
        }
      }
    }
    rows.push(...items);
  };

  for (const entry of entries) {
    if (entry.kind !== "user") {
      segment.push(entry);
      continue;
    }
    appendSegment(false);
    rows.push({ kind: "entry", entry });
    segmentKey = entry.key;
    segment = [];
  }
  appendSegment(running);
  if (sources.size) {
    const answer = rows.find((row): row is MessageRow => row.kind === "entry" && row.entry === tail);
    if (answer) {
      for (const source of answer.entry.sources ?? []) sources.set(source.url, source);
      answer.entry = { ...answer.entry, sources: [...sources.values()] };
    }
  }
  return rows;
}

/** Projects the complete log before applying search, so matches cannot change turn boundaries. */
export function conversationRows(entries: readonly Entry[], running: boolean): ConversationRow[] {
  const rows: ConversationRow[] = [];
  let prompt: Entry | undefined;
  let body: Entry[] = [];
  const appendTurn = (live: boolean) => {
    if (prompt) rows.push({ kind: "entry", entry: prompt });
    rows.push(...(prompt?.prompt?.mode === "local" ? localRows(prompt, body, live) : chatRows(body)));
  };
  for (const entry of entries) {
    if (entry.prompt) {
      appendTurn(false);
      prompt = entry;
      body = [];
    } else {
      body.push(entry);
    }
  }
  appendTurn(running);
  return rows;
}

/** A run's title: what the repeated call is, plus how many times it ran. */
export function runLabel(bucket: string, count: number): string {
  const name = bucket === "browser" ? t("浏览器任务", "Browser task") : TOOL_LABEL[bucket] ?? bucket;
  return count > 1 ? `${name} ×${count}` : name;
}

/** Exact token counts with digit grouping, for surfaces that show precise usage (B-071 tooltip).
 * Grouping is fixed to en-US so both UI languages render identical, regex-assertable strings. */
export function formatTokensExact(count: number): string {
  return count.toLocaleString("en-US");
}

/** The wall clock of the turn a result row closes; `startedAt` stays 0 for prompts sent outside the
 * panel (e.g. straight through the agent API). */
export interface TaskClock {
  startedAt: number;
}

/** The model one task actually ran with (the `model` event / turn metadata; never a key). */
export interface TaskModelInfo {
  providerId: string;
  providerName: string;
  modelId: string;
  modelName: string;
}

/** The label of a result row: 完成 (also for a turn that ended with warnings), 已暂停生成 or 失败.
 * A turn that ended waiting for the user (hand-off, review) gets no result row; the hand-off row and
 * the stage state carry it. */
export function resultLabel(outcome: TaskOutcome): string | null {
  switch (outcome) {
    case "done":
    case "done-warnings":
      return OUTCOME_LABEL.done;
    case "cancelled":
    case "failed":
      return OUTCOME_LABEL[outcome];
    case "needs-handoff":
    case "needs-review":
      return null;
  }
}

/** Wall-clock elapsed time as the result row writes it: <1s, 13s, 6m 05s. */
export function formatElapsed(ms: number): string {
  if (ms < 1000) return "<1s";
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes}m ${String(seconds - minutes * 60).padStart(2, "0")}s` : `${seconds}s`;
}

/** One line per task: its state word and elapsed time (when known), e.g. `完成 · 13s`. */
export function outcomeLine(label: string, task: TaskClock): string {
  return task.startedAt > 0 ? `${label} · ${formatElapsed(Date.now() - task.startedAt)}` : label;
}

/** Base name of an agent file path; Windows paths use `\`, POSIX paths use `/`. */
export function fileBaseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** Turns an agent event into panel entries. */
export function entriesFor(event: AgentEvent, key: { current: number }, task: TaskClock): Entry[] {
  switch (event.kind) {
    case "blocked":
      return [{ key: ++key.current, kind: "blocked", text: t(`${event.host} 在「AI 不可访问的网站」名单里，已拒绝。`, `${event.host} is on the AI blocked-sites list and was refused.`) }];
    case "notice":
      return [{ key: ++key.current, kind: "notice", text: event.text, tone: event.tone }];
    case "file":
      return [{ key: ++key.current, kind: "file", text: fileBaseName(event.path), path: event.path }];
    case "tool": {
      // The display label stays short. The expanded details use the original input and output.
      if (event.phase === "start") {
        return [{ key: ++key.current, kind: "tool", text: TOOL_LABEL[event.tool] ?? event.tool, running: true, tool: event.tool, input: event.input, startedAt: Date.now() }];
      }
      return [
        {
          key: ++key.current,
          kind: "tool",
          // The header builds its own state and duration from the fields below, so the row text
          // stays the plain title (it is also what conversation search matches).
          text: TOOL_LABEL[event.tool] ?? event.tool,
          error: Boolean(event.isError || (event.exitCode !== undefined && event.exitCode !== 0)),
          tool: event.tool,
          output: event.output,
          durationMs: event.durationMs,
          ...(event.exitCode === undefined ? {} : { exitCode: event.exitCode }),
        },
      ];
    }
    case "message":
      return [{ key: ++key.current, kind: "agent", text: event.text.trim(), at: Date.now(), phase: event.phase }];
    case "thinking":
      return event.text.trim() ? [{ key: ++key.current, kind: "thinking", text: event.text, at: Date.now() }] : [];
    case "error":
      return [
        { key: ++key.current, kind: "agent", text: event.message, error: true, ...(event.provider ? { providerError: true as const } : {}), at: Date.now() },
        { key: ++key.current, kind: "result", text: outcomeLine(OUTCOME_LABEL.failed, task), error: true },
      ];
    case "browser-receipt": {
      const handoff = event.issues.some((issue) => issue.code === "AUTHENTICATION_REQUIRED" || issue.code === "SITE_ACCESS_BLOCKED");
      const running = event.status === "queued" || event.status === "running";
      const review = event.issues.some((issue) => issue.code === "TARGET_NOT_READY");
      const receiptAttention = handoff ? "handoff" : review ? "review" : undefined;
      return [{
        key: ++key.current,
        kind: "browser",
        text: receiptLabel(event.status, receiptAttention),
        requestId: event.requestId,
        receiptStatus: event.status,
        running,
        error: event.status === "error" && !receiptAttention,
        receiptAttention,
      }];
    }
    case "done": {
      // A goal that did not end complete never reads as a plain 完成; a turn waiting for the user
      // still gets no result row, as before.
      const settled = resultLabel(event.completion ?? "done");
      const label = !settled ? null : event.goal && event.goal.status !== "complete" ? t("目标未完成", "Goal not met") : settled;
      return label ? [{ key: ++key.current, kind: "result", text: outcomeLine(label, task) }] : [];
    }
    case "goal":
      return [{ key: ++key.current, kind: "mode", text: goalLabel(event) }];
    case "cancelled":
      return [{ key: ++key.current, kind: "result", text: outcomeLine(OUTCOME_LABEL.cancelled, task) }];
    case "steered":
      // A queued follow-up the user added to the running turn (立即追问): its user row lands mid-turn.
      return [{
        key: ++key.current,
        kind: "user",
        text: event.text,
        at: Date.now(),
        ...(event.htmlContent ? { followUpMarkup: event.htmlContent } : {}),
        ...(event.references?.length ? { followUpReferences: event.references } : {}),
        ...(event.images?.length ? { images: event.images, ...(event.imageNames?.length ? { imageNames: event.imageNames } : {}), ...(event.markup ? { markup: event.markup } : {}) } : {}),
      }];
    case "text_delta":
    case "thinking_delta":
    case "thinking_end":
    case "usage":
    case "context-usage":
    case "session":
    case "model":
    case "sources":
    case "queued":
    case "queued-dropped":
    case "queued-element-stale":
    case "browser-trace":
      return [];
  }
}

/** Tool completion keeps the place, start time and input of the original call. */
export function finishToolEntry(entry: Entry, ended: Entry): Entry {
  return { ...entry, running: false, text: ended.text, error: ended.error, output: ended.output, durationMs: ended.durationMs, exitCode: ended.exitCode };
}

export function settleEntry(entry: Entry): Entry {
  if (entry.running) return { ...entry, running: false, incomplete: true };
  return entry.streaming ? { ...entry, streaming: false } : entry;
}

function receiptLabel(status: BrowserReceiptStatus, attention: Entry["receiptAttention"]): string {
  if (status === "queued" || status === "running") return RECEIPT_STATUS_LABEL[status];
  if (attention === "handoff") return OUTCOME_LABEL["needs-handoff"];
  return RECEIPT_STATUS_LABEL[attention === "review" ? "uncertain" : status];
}

/** Folds a browser-receipt event into an entry list: the row of the same request id updates in
 * place (queued → running → a terminal status), the first event for a request id starts its row.
 * The live store and the history replay both go through here, so a row is one line per request. */
export function applyBrowserReceipt(entries: readonly Entry[], event: BrowserReceiptEvent, key: { current: number }, turnStart = entries.findLastIndex((entry) => Boolean(entry.prompt))): Entry[] {
  const index = entries.findIndex((entry, position) => position > turnStart && entry.kind === "browser" && entry.requestId === event.requestId);
  const fresh = entriesFor(event, key, { startedAt: 0 })[0]!;
  if (index === -1) return [...entries, fresh];
  const previous = entries[index]!;
  const attention = previous.receiptAttention === "handoff" ? "handoff" : fresh.receiptAttention;
  const updated: Entry = {
    ...previous,
    text: receiptLabel(event.status, attention),
    running: fresh.running,
    error: fresh.error && !attention,
    receiptStatus: fresh.receiptStatus,
    receiptAttention: attention,
  };
  return entries.map((entry, position) => position === index ? updated : entry);
}

/** Replay retained turns in order. Each turn already shows its outcome, so omit closing result rows.
 * The last turn with recorded model metadata supplies the conversation's model. */
export function replayEntries(conversation: ConversationDetail) {
  const key = { current: 0 };
  const usage = { input: 0, output: 0 };
  let contextUsage: ContextUsage | null = null;
  let entries: Entry[] = [];
  let model: TaskModelInfo | null = null;
  for (const turn of conversation.turns) {
    const clock: TaskClock = { startedAt: 0 };
    const starts = new Map<string, number>();
    // The turn's citation row (B-018/B-036): the sources event precedes the reply it annotates.
    let sources: BrowserSource[] = [];
    const turnModel: TaskModelInfo | null = turn.modelId ? {
      providerId: turn.providerId ?? "",
      providerName: turn.providerName ?? turn.providerId ?? "",
      modelId: turn.modelId,
      modelName: turn.modelName ?? turn.modelId,
    } : null;
    const { id: taskId, sessionStartId, sessionEndId, references, htmlContent, sourceDetached, endedAt } = turn;
    const terminal = turn.events.findLast((event) => event.kind === "done" || event.kind === "cancelled" || event.kind === "error");
    const outcome = turn.outcome ?? (terminal?.kind === "done" ? terminal.completion ?? "done"
      : terminal?.kind === "cancelled" ? "cancelled" : terminal?.kind === "error" ? "failed" : undefined);
    const turnStart = entries.length;
    entries.push({ key: ++key.current, kind: "user", text: turn.text, at: Date.parse(turn.startedAt),
      prompt: { taskId, sessionStartId, sessionEndId, references, htmlContent, sourceDetached, mode: turn.mode, outcome, endedAt }, ...(turn.images?.length
      ? { images: turn.images, ...(turn.imageNames ? { imageNames: turn.imageNames } : {}), ...(turn.markup ? { markup: turn.markup } : {}) }
      // The persisted form marks a capsule turn by its capsule element: a quote-only turn keeps
      // plain text in both live and replayed rows.
      : turn.htmlContent?.includes('data-type="capsule"') ? { capsuleMarkup: turn.htmlContent } : {}) });
    for (const event of turn.events) {
      if (event.kind === "usage") {
        usage.input += event.input;
        usage.output += event.output;
        continue;
      }
      if (event.kind === "context-usage") {
        contextUsage = event.usage;
        continue;
      }
      if (event.kind === "session" || event.kind === "model" || event.kind === "done" || event.kind === "cancelled") continue;
      if (event.kind === "browser-receipt") {
        // Receipts of one request id fold into one row, exactly as the live store does.
        entries = applyBrowserReceipt(entries, event, key, turnStart);
        continue;
      }
      if (event.kind === "sources") {
        sources = event.sources;
        continue;
      }
      if (event.kind === "tool") {
        if (event.phase === "start") {
          starts.set(event.callId, entries.length);
          entries.push(...entriesFor(event, key, clock));
        } else {
          const index = starts.get(event.callId);
          if (index === undefined) entries.push(...entriesFor(event, key, clock));
          else {
            const ended = entriesFor(event, { current: 0 }, clock)[0]!;
            entries[index] = finishToolEntry(entries[index]!, ended);
            starts.delete(event.callId);
          }
        }
        continue;
      }
      const produced = entriesFor(event, key, clock)
        .filter((entry) => entry.kind !== "result")
        .map((entry) => ({ ...entry, at: Date.parse(turn.startedAt), ...(entry.kind === "agent" && turnModel ? { model: turnModel } : {}), ...(entry.kind === "agent" && !entry.error && sources.length ? { sources } : {}) }));
      entries.push(...produced);
      // The live store attaches the citation row to the turn's first agent entry and clears it when
      // the message closes; an error turn clears it without a reply, so replay skips error entries too.
      if (sources.length && produced.some((entry) => entry.kind === "agent" && !entry.error)) sources = [];
    }
    for (let index = turnStart + 1; index < entries.length; index++) entries[index] = settleEntry(entries[index]!);
    if (taskId === conversation.runningTaskId) {
      if (turnModel) model = turnModel;
      continue;
    }
    // The turn's mode, model, outcome and time close the turn, below everything it produced, as the
    // live result line does; showing them above the reply read as a caption on the user's message.
    entries.push({
      key: ++key.current,
      kind: "mode",
      text: [
        MODE_LABEL[turn.mode],
        turn.modelName,
        outcome ? OUTCOME_LABEL[outcome] : t("未完成", "Unfinished"),
        new Date(turn.startedAt).toLocaleString(),
      ].filter(Boolean).join(" · "),
    });
    if (turnModel) model = turnModel;
  }
  if (!conversation.sessionFile && !conversation.runningTaskId) {
    entries.push({ key: ++key.current, kind: "mode", text: t("该任务没有保存会话记录，新的提问会开启新对话。", "This task has no saved conversation. A new message will start a new chat.") });
  }
  return { entries, usage, contextUsage, lastKey: key.current, model };
}
