// How one conversation row is drawn. agent-entries.ts builds the entries and the rows of the
// conversation; this module owns what each kind of row looks like and which of the panel's actions
// a row can trigger. The panel hands its state and its actions in through EntryView and StepView, so
// a row's markup never reaches back into the panel.

import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import { t } from "./ui-text";
import { IS_MAC } from "./platform";
import { Markdown } from "./Markdown";
import { PanelIcon, type PanelIconName } from "./PanelIcon";
import { UserElementReferences, UserImages } from "./UserImages";
import {
  agentErrorText, formatClock, formatDuration, isVisibleStep, recentOutput, runLabel, runsOf,
  STAGE_LABEL, stageStatusLabel, stepKind, toolCommand, toolStatusLabel,
  type Entry, type StageRow, type StepKind, type TaskModelInfo,
} from "./agent-entries";

/** Where a deliverable card reveals its file: Finder on macOS, the folder manager elsewhere. */
const REVEAL_ACTION = IS_MAC ? t("在 Finder 中显示", "Show in Finder") : t("在文件夹中显示", "Show in folder");
const revealCardLabel = (name: string) => IS_MAC
  ? t(`在 Finder 中显示 ${name}`, `Show ${name} in Finder`)
  : t(`在文件夹中显示 ${name}`, `Show ${name} in folder`);
const revealFailedText = (name: string) => IS_MAC
  ? t(`无法在 Finder 中显示 ${name}，请检查文件是否仍存在。`, `Could not show ${name} in Finder. Check that the file still exists.`)
  : t(`无法在文件夹中显示 ${name}，请检查文件是否仍存在。`, `Could not show ${name} in folder. Check that the file still exists.`);

type UserChip = { kind: "capsule"; label: string; icon: PanelIconName; text: string } | { kind: "selection"; label: string; text: string };

/** The chips a user row shows for a capsule prompt: read from the row's `capsuleMarkup`, in order —
 * the capsule, then each selection quote sent beside it (Tabbit's user row shows both as chips,
 * never the prompt text). Rows without capsule chips render their text as before. */
function capsuleChips(markup: string | undefined): { chips: UserChip[]; text: string } | null {
  if (!markup) return null;
  const doc = new DOMParser().parseFromString(markup, "text/html");
  const chips: UserChip[] = [];
  for (const element of doc.querySelectorAll("pibrowser-reference")) {
    const type = element.getAttribute("data-type");
    const label = element.getAttribute("data-title") ?? "";
    const text = element.textContent ?? "";
    if (type === "capsule") chips.push({ kind: "capsule", label, icon: (element.getAttribute("data-icon") ?? "summary") as PanelIconName, text });
    else if (type === "selection") chips.push({ kind: "selection", label, text });
    else if (type === "file" || type === "folder") {
      element.replaceWith(text);
      continue;
    }
    element.remove();
  }
  if (!chips.length) return null;
  return { chips, text: (doc.body.textContent ?? "").trim() };
}

/** A user row's capsule prompt: the capsule chip, the quoted selections as truncated chips, then any
 * text typed beside them. */
function userCapsulesView(chips: UserChip[], text: string) {
  return (
    <>
      <div className="user-capsules">
        {chips.map((chip, index) => chip.kind === "capsule"
          ? <span key={index} className="user-capsule-chip" title={chip.text}><PanelIcon name={chip.icon} />{chip.label}</span>
          : <span key={index} className="user-capsule-chip user-capsule-selection" title={`${chip.label}\n${chip.text}`}>{chip.text}</span>)}
      </div>
      {text ? <Markdown text={text} /> : null}
    </>
  );
}

/** 11px file badge: the extension (or a generic glyph) instead of an emoji icon. */
function fileBadge(name: string): string {
  const ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1];
  return ext ? ext.toUpperCase().slice(0, 4) : t("文件", "FILE");
}

/** The glyph a node's toggle leads with, by what the call does; anything unknown reads as a page. */
const TOOL_ICON: Record<string, PanelIconName> = {
  bash: "terminal",
  powershell: "terminal",
  read: "file",
  write: "file",
  edit: "file",
  browser: "globe",
  browser_js: "globe",
  list_tabs: "globe",
  page_goto: "globe",
  page_click: "globe",
  page_click_link: "globe",
  page_fill: "globe",
  page_type: "globe",
  page_press: "globe",
  page_select_option: "globe",
  page_hover: "globe",
  page_scroll: "globe",
  page_scroll_into_view: "globe",
  page_keyboard_type: "globe",
  page_key_press: "globe",
  page_inner_text: "globe",
  page_read: "globe",
  page_markdown: "globe",
  page_wait_for: "globe",
  page_screenshot: "globe",
  page_evaluate: "globe",
  web_search: "search",
};

/** The glyph a stage row leads with, by what its steps did. */
const STAGE_ICON: Record<StepKind, PanelIconName> = {
  browse: "globe",
  command: "terminal",
  read: "file",
  write: "file",
  search: "search",
  other: "page",
};

/** Remembers the reader's own open/closed choice for one row of the step tree. */
export type OverrideSetter = (updater: (current: ReadonlyMap<number, boolean>) => ReadonlyMap<number, boolean>) => void;

/** What a message row needs from the panel: the state it draws and the actions it can trigger. */
export interface EntryView {
  /** The model the conversation last announced; a reply that recorded its own wins over it. */
  conversationModel: TaskModelInfo | null;
  /** The configured model's name, for a reply of a conversation that announced none. */
  defaultModelName: string;
  /** The reply whose answer was just copied, so its copy control reads as done. */
  copiedKey: number | null;
  /** The prompt each reply answers, keyed by the reply; the footer acts on that turn. */
  replyPrompts: ReadonlyMap<number, Entry>;
  /** The result row a reply's footer carries on its time line, keyed by the reply. */
  footerResults: ReadonlyMap<number, Entry>;
  footerResultKeys: ReadonlySet<number>;
  /** The prompt of each failed reply, so its error row can resend it. */
  errorTurns: ReadonlyMap<number, Entry>;
  /** The prompt of the turn still running; its reply shows no footer yet. */
  runningPrompt: Entry | undefined;
  /** Replies of turns that ran in local mode: only those turn a file link into a preview. */
  localAgentKeys: ReadonlySet<number>;
  /** The reader's own open/closed choice per thinking node. */
  nodeOverrides: ReadonlyMap<number, boolean>;
  running: boolean;
  busy: boolean;
  /** The regenerate menu: the reply it is open for, which of its two views, and how it sits. */
  regenMenuKey: number | null;
  regenMenuView: "main" | "models";
  regenMenuUp: boolean;
  regenMenuPointer: boolean;
  regenMenuMaxH: number | null;
  regenMenuRef: RefObject<HTMLDivElement | null>;
  regenTriggerRef: RefObject<HTMLButtonElement | null>;
  regenOptions: readonly { providerId: string; modelId: string; label: string }[];
  /** An external backend runs its own models, so the menu leaves the model list out. */
  backendSelection: { id: string; model?: string } | undefined;
  /** Still mounted, so a row's own action can still report a late failure. */
  mounted: RefObject<boolean>;
  copyAnswer(entry: Entry): void | Promise<void>;
  toggleNode(entryKey: number, open: boolean): void;
  canFork(prompt?: Entry["prompt"]): boolean;
  canRegenerate(prompt?: Entry["prompt"]): boolean;
  retryFailedTurn(turn: Entry): void | Promise<void>;
  forkFromReply(turn: Entry): void | Promise<void>;
  regenerateFromReply(turn: Entry, model?: { providerId: string; modelId: string }): void | Promise<void>;
  openLocalFile(path: string, trigger: HTMLElement): void;
  closeRegenMenu(restoreFocus: boolean): void;
  openRegenModels(): void;
  setRegenMenuKey(key: number | null): void;
  setRegenMenuView(view: "main" | "models"): void;
  setRegenMenuPointer(pointer: boolean): void;
  setActionError(message: string): void;
  onRegenMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void;
}

/** What a step of the task needs from the panel: the reader's own fold state and the clock. */
export interface StepView {
  nodeOverrides: ReadonlyMap<number, boolean>;
  fullOutputs: ReadonlySet<number>;
  runOverrides: ReadonlyMap<number, boolean>;
  stageOverrides: ReadonlyMap<number, boolean>;
  /** When the panel last ticked; a running command's elapsed time is measured against it. */
  now: number;
  toggleNode(entryKey: number, open: boolean): void;
  toggleFullOutput(entryKey: number): void;
  setRunOverrides: OverrideSetter;
  setStageOverrides: OverrideSetter;
}

/** Every level of the step tree flips the same way: remember the reader's choice for that row. */
export function flip(setter: OverrideSetter, key: number, open: boolean): void {
  setter((current) => new Map(current).set(key, !open));
}

/** One message row: the user's own, an agent reply with its footer, or a single notice row. */
export function renderConversationEntry(entry: Entry, view: EntryView, groupKey?: number) {
  const {
    conversationModel, defaultModelName, copiedKey, replyPrompts, footerResults, footerResultKeys, errorTurns,
    runningPrompt, localAgentKeys, nodeOverrides, running, busy, regenMenuKey, regenMenuView, regenMenuUp,
    regenMenuPointer, regenMenuMaxH, regenMenuRef, regenTriggerRef, regenOptions, backendSelection,
    mounted, copyAnswer, toggleNode, canFork, canRegenerate, retryFailedTurn, forkFromReply, regenerateFromReply,
    openLocalFile, closeRegenMenu, openRegenModels, setRegenMenuKey, setRegenMenuView,
    setRegenMenuPointer, setActionError, onRegenMenuKeyDown,
  } = view;
  switch (entry.kind) {
    case "user": {
      // The user row is a right-aligned column: the bubble, then its meta line (time + actions).
      // A capsule prompt renders as chips (the capsule, then its quoted selections) instead of its text.
      const chips = entry.images?.length ? null : capsuleChips(entry.capsuleMarkup);
      const elementMarkup = entry.followUpMarkup ?? entry.prompt?.htmlContent;
      return (
        <div key={entry.key} className="entry-row">
          <div className={`entry user ${entry.error ? "error" : ""}`}>
            <div className="user-bubble">
              {elementMarkup?.includes('data-type="element"')
                ? <UserElementReferences html={elementMarkup} names={entry.imageNames ?? []} images={entry.images ?? []} />
                : entry.images?.length
                ? <UserImages
                    text={entry.text}
                    markup={entry.markup}
                    names={entry.imageNames ?? []}
                    images={entry.images}
                  />
                : chips ? userCapsulesView(chips.chips, chips.text) : <Markdown text={entry.text} />}
            </div>
            <div className="user-meta">
              {entry.at ? <time className="message-time" dateTime={new Date(entry.at).toISOString()}>{formatClock(entry.at)}</time> : null}
              <button className="message-action" title={copiedKey === entry.key ? t("已复制", "Copied") : ""} aria-label={copiedKey === entry.key ? t("已复制", "Copied") : t("复制这条消息", "Copy this message")} onClick={() => void copyAnswer(entry)}>
                <PanelIcon name={copiedKey === entry.key ? "check" : "copy"} />
              </button>
            </div>
          </div>
        </div>
      );
    }
    case "agent": {
      const model = (entry.model ?? conversationModel)?.modelName ?? (defaultModelName || t("未配置模型", "No model configured"));
      const process = groupKey !== undefined || entry.phase === "commentary";
      const turn = groupKey === undefined ? replyPrompts.get(entry.key) : undefined;
      const canForkTurn = canFork(turn?.prompt);
      const canRegenerateTurn = canRegenerate(turn?.prompt);
      const footerResult = footerResults.get(entry.key);
      const retryTurn = entry.error ? errorTurns.get(entry.key) : undefined;
      return (
        <div key={entry.key} className={`entry agent ${process ? "process" : ""} ${entry.error ? "error" : ""} ${entry.streaming ? "streaming" : ""}`} aria-busy={entry.streaming || undefined}>
          {entry.error ? (
            <>
              <p className="agent-error-text" role="alert">{agentErrorText(entry.text, entry.providerError === true)}</p>
              {retryTurn ? (
                <button type="button" className="agent-retry" disabled={running || busy} onClick={() => void retryFailedTurn(retryTurn)}>
                  {t("重试", "Retry")}
                </button>
              ) : null}
            </>
          ) : <Markdown text={entry.text} onOpenLocalFile={localAgentKeys.has(entry.key) ? openLocalFile : undefined} />}
          {(() => {
            // Citation row (B-018/B-036): the pages this turn explicitly referenced.
            const sources = entry.sources;
            if (!sources?.length) return null;
            return (
              <div className="source-row" aria-label={t("来源", "Sources")}>
                {sources.map((source) => (
                  <a
                    key={source.url}
                    className="source-chip"
                    href={source.url}
                    title={source.url}
                    onClick={(event) => {
                      // Sources open in a new tab, like the message's own links.
                      event.preventDefault();
                      void window.piBrowser.tabs.create(source.url);
                    }}
                  >
                    {source.title || source.url}
                  </a>
                ))}
              </div>
            );
          })()}
          {turn && turn !== runningPrompt ? (
            <div className="message-footer">
              <button className="message-action" title={copiedKey === entry.key ? t("已复制", "Copied") : ""} aria-label={copiedKey === entry.key ? t("已复制", "Copied") : t("复制回答", "Copy answer")} onClick={() => void copyAnswer(entry)}>
                <PanelIcon name={copiedKey === entry.key ? "check" : "copy"} />
              </button>
              {/* The model lives in this control's accessible name and in the menu behind it, which
                  regenerates with the current model or another one; the tooltip names only the
                  action. A conversation that cannot be forked yet still names its model, so the
                  control stays and stays focusable; its tooltip only says it cannot regenerate. */}
              <button
                className={`message-action model-trigger ${regenMenuKey === entry.key ? "on" : ""}`}
                aria-haspopup={canRegenerateTurn ? "menu" : undefined}
                aria-expanded={canRegenerateTurn ? regenMenuKey === entry.key : undefined}
                aria-disabled={!canRegenerateTurn}
                title={canRegenerateTurn ? (backendSelection ? t("重新回答", "Regenerate") : t("重新或换模型回答", "Regenerate or use another model")) : t("会话保存后才能重新回答", "Save the conversation before regenerating")}
                aria-label={canRegenerateTurn ? t(`重新回答（当前模型：${model}）`, `Regenerate (current model: ${model})`) : t(`当前模型：${model}（会话保存后才能重新回答）`, `Current model: ${model} (save the conversation before regenerating)`)}
                onClick={(event) => {
                  if (!canRegenerateTurn) return;
                  regenTriggerRef.current = event.currentTarget;
                  setRegenMenuPointer(event.detail > 0);
                  if (regenMenuKey === entry.key) closeRegenMenu(false);
                  else {
                    setRegenMenuKey(entry.key);
                    setRegenMenuView("main");
                  }
                }}
              >
                <PanelIcon name="refresh" />
                <PanelIcon name="down" />
              </button>
              {canForkTurn ? (
                <button className="message-action" title={t("分叉新会话", "Fork into a new conversation")} aria-label={t(`从回复「${entry.text.slice(0, 30)}」后分叉新会话`, `Fork into a new conversation after the reply “${entry.text.slice(0, 30)}”`)} onClick={() => void forkFromReply(turn)}>
                  <PanelIcon name="fork" />
                </button>
              ) : null}
              {footerResult || entry.at ? (
                <span className="message-meta">
                  {footerResult ? (
                    <span className={`entry result${footerResult.error ? " error" : ""}`}>
                      <span className="result-dot" aria-hidden />
                      <span>{footerResult.text}</span>
                    </span>
                  ) : null}
                  {footerResult && entry.at ? <span className="message-sep" aria-hidden>;</span> : null}
                  {entry.at ? <time className="message-time" dateTime={new Date(entry.at).toISOString()}>{formatClock(entry.at)}</time> : null}
                </span>
              ) : null}
              {turn && canRegenerateTurn && regenMenuKey === entry.key ? (
                <div ref={regenMenuRef} className={`regen-menu${regenMenuView === "models" ? " models" : ""}${regenMenuUp ? " up" : ""}`} data-pointer-open={regenMenuPointer ? "" : undefined} style={regenMenuMaxH === null ? undefined : { maxHeight: regenMenuMaxH }} role="menu" aria-label={t("重新回答或切换模型", "Regenerate or switch models")} tabIndex={-1} onKeyDown={onRegenMenuKeyDown}>
                  {regenMenuView === "main" ? (
                    <>
                      <button type="button" role="menuitem" tabIndex={-1} className="regen-option" onClick={() => { closeRegenMenu(true); void regenerateFromReply(turn); }}>
                        {t("重新回答", "Regenerate")}
                      </button>
                      {/* An external backend runs its own models, so the pi model list would
                          change nothing here; the row is left out instead of pretending. */}
                      {backendSelection ? null : (
                        <button type="button" role="menuitem" tabIndex={-1} className="regen-option" disabled={regenOptions.length === 0} title={regenOptions.length === 0 ? t("没有可切换的模型，请先在设置中添加模型", "No alternative models. Add a model in Settings first.") : undefined} onClick={(event) => { setRegenMenuPointer(event.detail > 0); openRegenModels(); }}>
                          {t("切换模型", "Switch model")}
                        </button>
                      )}
                    </>
                  ) : (
                    regenOptions.map((option) => (
                      <button
                        key={`${option.providerId}\n${option.modelId}`}
                        type="button"
                        role="menuitem"
                        tabIndex={-1}
                        className="regen-option"
                        onClick={() => { closeRegenMenu(true); void regenerateFromReply(turn, { providerId: option.providerId, modelId: option.modelId }); }}
                      >
                        {option.label}
                      </button>
                    ))
                  )}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      );
    }
    case "thinking": {
      // A thinking (reasoning) node, Tabbit-aligned: one pill toggle over the raw text, opening
      // while it streams and closing itself when finished, like the tool nodes below.
      const open = nodeOverrides.get(entry.key) ?? Boolean(entry.streaming);
      return (
        <div key={entry.key} className={`entry thinking ${entry.streaming ? "streaming" : ""}`} aria-busy={entry.streaming || undefined}>
          <button type="button" className="tool-toggle" onClick={() => toggleNode(entry.key, open)} aria-expanded={open}>
            <span className="tool-toggle-main">
              <span className="thinking-title">{t("思考过程", "Thinking")}</span>
              {entry.streaming ? <span className="tool-state">{t("思考中…", "Thinking…")}</span> : null}
            </span>
            <PanelIcon name="down" />
          </button>
          {open ? (
            <div className="tool-node">
              <pre className="thinking-text" aria-label={t("思考过程", "Thinking")} tabIndex={0}>{entry.text}</pre>
            </div>
          ) : null}
        </div>
      );
    }
    case "file":
      return (
        <div key={entry.key} className="entry file">
          <button className="file-card" title={entry.path} aria-label={revealCardLabel(entry.text)} onClick={() => entry.path && void window.piBrowser.agent.reveal(entry.path).catch(() => {
            if (mounted.current) setActionError(revealFailedText(entry.text));
          })}>
            <span className="file-badge">{fileBadge(entry.text)}</span>
            <span className="file-name">{entry.text}</span>
            <span className="file-action">{REVEAL_ACTION}</span>
          </button>
        </div>
      );
    case "blocked":
      return (
        <div key={entry.key} className="entry blocked">
          <span className="entry-tag">{t("已拦截", "Blocked")}</span>
          <span>{entry.text}</span>
        </div>
      );
    case "notice":
      return (
        <div key={entry.key} className={`entry notice ${entry.tone ?? "info"}`}>
          <span className="entry-tag">{entry.tone === "warning" ? t("注意", "Warning") : t("提示", "Notice")}</span>
          <span>{entry.text}</span>
        </div>
      );
    case "result":
      // The row its reply's footer already carries on the time's line renders once, there.
      if (footerResultKeys.has(entry.key)) return null;
      return (
        <div key={entry.key} className={`entry result ${entry.error ? "error" : ""}`}>
          <span className="result-dot" aria-hidden />
          <span>{entry.text}</span>
        </div>
      );
    case "browser":
      return (
        <div key={entry.key} className={`entry browser ${entry.error ? "error" : ""}`} data-receipt-status={entry.receiptStatus}>
          <span className="browser-head">
            <span className={`dot ${entry.running ? "spin" : entry.error ? "fail" : entry.receiptStatus === "ok" && !entry.incomplete ? "ok" : entry.receiptStatus === "uncertain" || entry.incomplete ? "review" : ""}`} aria-hidden />
            <span className="browser-text">{t(`浏览器任务 · ${entry.incomplete ? t("已结束", "Ended") : entry.text}`, `Browser task · ${entry.incomplete ? t("已结束", "Ended") : entry.text}`)}</span>
          </span>
        </div>
      );
    case "mode":
      return (
        <div key={entry.key} className="entry mode">
          {entry.text}
        </div>
      );
    case "tool":
      return null;
  }
}

/** One step of the task: a browser receipt row, or an execution node with its three blocks. */
export function renderToolStep(entry: Entry, view: StepView, autoOpen: boolean) {
  const { nodeOverrides, fullOutputs, now, toggleNode, toggleFullOutput } = view;
  if (entry.kind === "browser") {
    // A browser receipt is a step of the task: one quiet pill row whose state text and dot carry
    // the outcome. Issue codes, outcome and recovery details stay in the task receipts in the
    // session log, not in the conversation UI (2026-12-12 user decision, ADR 0022).
    return (
      <div key={entry.key} className={`entry tool browser-step ${entry.error ? "error" : ""} ${entry.running ? "running" : ""}`} data-receipt-status={entry.receiptStatus}>
        <div className="tool-block browser-step-head">
          <span className={`dot ${entry.running ? "spin" : entry.error ? "fail" : entry.receiptAttention || entry.receiptStatus === "uncertain" || entry.incomplete ? "review" : "ok"}`} aria-hidden />
          <span className="tool-text">{t(`浏览器任务 · ${entry.incomplete ? t("已结束", "Ended") : entry.text}`, `Browser task · ${entry.incomplete ? t("已结束", "Ended") : entry.text}`)}</span>
        </div>
      </div>
    );
  }
  // The chat stream opens a running command. Local tasks keep the command details on demand.
  const open = nodeOverrides.get(entry.key) ?? (autoOpen && Boolean(entry.running));
  const command = toolCommand(entry.input);
  const returned = entry.running ? t("等待命令返回…", "Waiting for the command to return…") : entry.output || (entry.incomplete ? t("（未收到返回）", "(No result received)") : t("（无返回）", "(No output)"));
  const elapsed = entry.running ? now - (entry.startedAt ?? now) : entry.durationMs ?? 0;
  const recent = recentOutput(returned);
  const trimmed = recent !== returned;
  const showFull = !trimmed || fullOutputs.has(entry.key);
  return (
    <div key={entry.key} className={`entry tool node ${entry.error ? "error" : ""} ${entry.running ? "running" : ""}`} data-tool={entry.tool}>
      <button type="button" className="tool-toggle" onClick={() => toggleNode(entry.key, open)} aria-expanded={open}>
        <span className="tool-toggle-main">
          <PanelIcon name={TOOL_ICON[entry.tool ?? ""] ?? "page"} />
          <span className="tool-title">{entry.text}</span>
          {entry.tool && entry.text !== entry.tool ? <span className="tool-name">{entry.tool}</span> : null}
          <span className="tool-state">{toolStatusLabel(entry)}</span>
          <span className="tool-time" aria-live="off">{formatDuration(elapsed)}</span>
        </span>
        <PanelIcon name="down" />
      </button>
      {open ? (
        <div className="tool-node">
          <pre className="tool-command" aria-label={t("命令内容", "Command")} tabIndex={0}>{command || t("（无参数）", "(No arguments)")}</pre>
          <pre className="tool-output" aria-label={t("命令返回", "Command output")} tabIndex={0}>{showFull ? returned : recent}</pre>
          {trimmed ? (
            <button type="button" className="tool-more" aria-expanded={showFull} onClick={() => toggleFullOutput(entry.key)}>
              {showFull ? t("仅显示最近输出", "Show recent output only") : t("展开更多输出", "Show more output")}
            </button>
          ) : null}
          {entry.exitCode === undefined ? null : <p className="tool-exit">{t(`退出码 ${entry.exitCode}`, `Exit code ${entry.exitCode}`)}</p>}
        </div>
      ) : null}
    </div>
  );
}

/** One stage of the task: its summary toggle, or its runs when it has none to show. */
export function renderToolStage(stage: StageRow, view: StepView) {
  const { runOverrides, stageOverrides, setRunOverrides, setStageOverrides } = view;
  const autoOpen = Boolean(stage.chat);
  const steps = stage.entries.filter(isVisibleStep);
  const runs = runsOf(steps, (entry) => entry.kind === "browser" ? `receipt:${entry.key}` : entry.tool ?? "");
  const renderRuns = () => runs.map((run) => {
    if (run.entries.length === 1) return renderToolStep(run.entries[0]!, view, autoOpen);
    const open = runOverrides.get(run.key) ?? (autoOpen && run.entries.some((entry) => entry.running));
    return (
      <div key={run.key} className="tool-run">
        <button type="button" className="tool-toggle tool-run-head" onClick={() => flip(setRunOverrides, run.key, open)} aria-expanded={open}>
          <span className="tool-toggle-main">
            <PanelIcon name={TOOL_ICON[run.bucket] ?? "page"} />
            <span className="tool-title">{runLabel(run.bucket, run.entries.length)}</span>
          </span>
          <PanelIcon name="down" />
        </button>
        {open ? <div className="tool-run-body">{run.entries.map((entry) => renderToolStep(entry, view, autoOpen))}</div> : null}
      </div>
    );
  });
  const open = stageOverrides.get(stage.key) ?? (autoOpen && stage.entries.some((entry) => entry.running));
  const kinds = [...new Set(stage.entries.map(stepKind))];
  const title = kinds.map((kind) => STAGE_LABEL[kind]).join(t("、", ", "));
  const state = stageStatusLabel(stage.entries);
  return (
    <div key={`stage-${stage.key}`} className="tool-stage">
      {stage.showSummary && steps.length ? (
        <>
          <button type="button" className="tool-toggle tool-stage-head" onClick={() => flip(setStageOverrides, stage.key, open)} aria-expanded={open}>
            <span className="tool-toggle-main">
              <PanelIcon name={STAGE_ICON[kinds[0] ?? "other"]} />
              <span className="tool-title">{title}</span>
              {state ? <span className="tool-state">{state}</span> : null}
            </span>
            <PanelIcon name="down" />
          </button>
          {open ? <div className="tool-stage-body">{renderRuns()}</div> : null}
        </>
      ) : stage.showSummary ? (
        <div className="tool-block tool-stage-label">
          <PanelIcon name={STAGE_ICON[kinds[0] ?? "other"]} />
          <span className="tool-title">{title}</span>
          {state ? <span className="tool-state">{state}</span> : null}
        </div>
      ) : renderRuns()}
    </div>
  );
}
