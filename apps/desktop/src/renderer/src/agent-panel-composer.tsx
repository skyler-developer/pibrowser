// The composer card's toolbar and the new-tab draft actions under it. One toolbar language on the
// blank tab, the session page and the sidebar: the same reference, mode, model and primary-action
// positions at every width. AgentPanel decides what each control does; what the bar looks like
// lives here.

import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import type { AgentMode, ModelSelectionUpdate } from "../../shared/ipc";
import { t } from "./ui-text";
import { MODE_LABEL } from "./agent-entries";
import { PanelIcon } from "./PanelIcon";
import { ModelSwitcher, type ModelSelectionView } from "./ModelSwitcher";
import type { ReferencePickerSource } from "./agent-panel-references";

export function ComposerBar({ companion, tabPicker, referenceLabel, referencePanelId, referenceTriggerRef, onToggleReferencePicker, busy, running, mode, onChooseMode, promptModeNow, backendSelection, goalMode, onToggleGoalMode, modelView, onOpenSettings, onModelSave, onModelError, tokenUsage, screenshot, stopPending, onStop, send }: {
  /** A phone conversation: its mode pills stay, its reference trigger and model list do not. */
  companion: boolean;
  tabPicker: ReferencePickerSource | null;
  referenceLabel: string;
  referencePanelId: string;
  referenceTriggerRef: RefObject<HTMLButtonElement | null>;
  onToggleReferencePicker: () => void;
  busy: boolean;
  running: boolean;
  /** The mode this conversation runs in next: its sticky mode, or the switch's position. */
  mode: AgentMode;
  onChooseMode: (mode: AgentMode) => void;
  promptModeNow: AgentMode;
  backendSelection: { id: string; model?: string } | undefined;
  goalMode: boolean;
  onToggleGoalMode: () => void;
  modelView: ModelSelectionView | null;
  onOpenSettings: () => void;
  onModelSave: (patch: ModelSelectionUpdate) => Promise<void>;
  onModelError: (message: string) => void;
  tokenUsage: { visible: boolean; text: string; fill: number; key: string };
  screenshot: { available: boolean; label: string; ariaKeyshortcuts: string; shortcut: string; busy: boolean; onCapture: () => void };
  stopPending: boolean;
  onStop: () => void;
  send: { enabled: boolean; ariaKeyshortcuts: string | undefined; onSubmit: () => void };
}) {
  return (
    <div className="agent-bar session-bar">
      <div className="bar-left">
        {!companion ? <button
          ref={referenceTriggerRef}
          type="button"
          className="bar-pill session-reference"
          title={referenceLabel}
          aria-label={referenceLabel}
          aria-haspopup="dialog"
          aria-expanded={Boolean(tabPicker)}
          aria-controls={tabPicker ? referencePanelId : undefined}
          disabled={busy && !tabPicker}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onToggleReferencePicker}
        >
          {tabPicker ? <PanelIcon name="close" /> : <span className="bar-at" aria-hidden>@</span>}
        </button> : null}
        <div className="mode-pills" role="group" aria-label={companion ? t("手机会话模式", "Mobile chat mode") : t("权限模式", "Permission mode")} data-mode={mode}>
          {(["local", "chat"] as const).map((value) => {
            // The pills say which mode this conversation runs in next. While a task runs (or the
            // state is still loading) they are truly disabled — no focus, no click; the running
            // status line explains why without hovering a dead control.
            const locked = busy || running;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={mode === value}
                disabled={locked}
                className="bar-pill"
                title={running ? t("任务运行中不能切换模式", "You can't switch modes while a task is running") : busy ? t("正在读取状态或切换项目，稍后再切换模式", "Wait while the state loads or the project changes, then switch modes") : companion && value === "chat" ? t("手机会话的对话模式仅支持纯文本", "Chat mode in mobile conversations uses text only") : value === "chat" ? t("对话", "Chat") : t("本地任务", "Local task")}
                aria-label={MODE_LABEL[value]}
                onClick={() => { if (!locked) onChooseMode(value); }}
              >
                <PanelIcon name={value} />
              </button>
            );
          })}
        </div>
        {promptModeNow === "local" && !companion && !backendSelection ? (
          // Goal mode is a local-mode switch beside the mode pills (ADR 0029): on for the next
          // prompt only, so a goal is never started by accident. Off in chat mode, where it hides.
          <button
            type="button"
            className="bar-pill goal-pill"
            aria-pressed={goalMode}
            disabled={busy}
            aria-label={t("目标模式", "Goal mode")}
            title={t("目标模式", "Goal mode")}
            onClick={() => { if (!busy) onToggleGoalMode(); }}
          >
            <PanelIcon name="target" />
          </button>
        ) : null}
      </div>
      <div className="bar-right">
        {/* The Agent that answers is chosen on the settings page, never here (2026-12-28): an
            external backend runs its own models, so the built-in model list would mislead and
            is left out while one answers. */}
        {backendSelection ? null : (
          <ModelSwitcher
            id="agent-model-switcher"
            view={modelView}
            disabled={running}
            onOpenSettings={onOpenSettings}
            onSave={onModelSave}
            onError={onModelError}
          />
        )}
        {tokenUsage.visible ? (
          <span className="bar-pill static" role="img" tabIndex={0} title={tokenUsage.text} aria-label={tokenUsage.text}>
            <span className="token-meter" aria-hidden="true" key={tokenUsage.key}>
              <span className="token-meter-fill" style={{ transform: `scaleY(${Math.min(1, tokenUsage.fill)})` }} />
            </span>
          </span>
        ) : null}
      </div>
      {screenshot.available ? (
        <button
          type="button"
          className="bar-pill session-screenshot"
          aria-label={screenshot.label}
          aria-keyshortcuts={screenshot.ariaKeyshortcuts}
          title={screenshot.label}
          data-tooltip-shortcut={screenshot.shortcut}
          aria-busy={screenshot.busy}
          aria-disabled={screenshot.busy}
          onMouseDown={(event) => event.preventDefault()}
          onClick={screenshot.onCapture}
        >
          <PanelIcon name="screenshot" />
        </button>
      ) : null}
      {running ? (
        <button className="stop" title={stopPending ? t("等待 Agent 确认停止", "Waiting for the Agent to confirm it stopped") : t("停止当前任务", "Stop current task")} aria-label={stopPending ? t("正在停止，等待确认", "Stopping; waiting for confirmation") : t("停止当前任务", "Stop current task")} aria-disabled={stopPending} onClick={onStop}>
          <PanelIcon name="stop" />
        </button>
      ) : (
        <button className="send" aria-label={t("发送", "Send")} aria-keyshortcuts={send.ariaKeyshortcuts} onClick={send.onSubmit} disabled={!send.enabled}>
          <PanelIcon name="send" />
        </button>
      )}
    </div>
  );
}

/** The blank new tab's draft actions: open the typed URL, send the draft as a chat, or search it. */
export function ComposerActions({ draft, draftIsUrl, suggestions, busy, actionPending, urlActionRef, bingActionRef, searchModifier, onKeyDown, onOpenUrl, onSubmit, onSearch, onFocusComposer }: {
  draft: string;
  draftIsUrl: boolean;
  suggestions: readonly string[];
  busy: boolean;
  /** Another action owns the draft (submitting, searching, opening); the URL and search rows wait. */
  actionPending: boolean;
  urlActionRef: RefObject<HTMLButtonElement | null>;
  bingActionRef: RefObject<HTMLButtonElement | null>;
  /** The platform's search modifier, as the keycap shows it. */
  searchModifier: string;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onOpenUrl: () => void;
  onSubmit: () => void;
  onSearch: (term?: string) => void;
  onFocusComposer: () => void;
}) {
  return (
    <div className="composer-actions" role="group" aria-label={t("输入操作", "Input actions")} onKeyDown={onKeyDown}>
      {draftIsUrl ? (
        <button type="button" className="composer-action" ref={urlActionRef} disabled={actionPending} onClick={() => { onFocusComposer(); onOpenUrl(); }}>
          <PanelIcon name="globe" />
          <span className="composer-action-query">{draft}</span>
          <span className="composer-action-label">{t("打开网址", "Open URL")}</span>
          <kbd aria-hidden="true">↵</kbd>
        </button>
      ) : null}
      <button type="button" className="composer-action" disabled={busy} onClick={() => { onFocusComposer(); onSubmit(); }}>
        <PanelIcon name="chat" />
        <span className="composer-action-query">{draft}</span>
        <span className="composer-action-label">{t("发送对话", "Send chat")}</span>
        {draftIsUrl ? null : <kbd aria-hidden="true">↵</kbd>}
      </button>
      <button type="button" className="composer-action" ref={bingActionRef} disabled={actionPending} onClick={() => { onFocusComposer(); onSearch(); }}>
        <PanelIcon name="search" />
        <span className="composer-action-query">{draft}</span>
        <span className="composer-action-label">{t("Microsoft Bing 搜索", "Microsoft Bing Search")}</span>
        <kbd aria-hidden="true">{searchModifier === "Meta" ? "⌘ + ↵" : "Ctrl + ↵"}</kbd>
      </button>
      {suggestions.map((term) => (
        <button key={term} type="button" className="composer-action composer-suggestion" disabled={actionPending} onClick={() => { onFocusComposer(); onSearch(term); }}>
          <PanelIcon name="search" />
          <span className="composer-action-query">{term}</span>
          <span className="composer-action-label">{t("Microsoft Bing 搜索", "Microsoft Bing Search")}</span>
        </button>
      ))}
    </div>
  );
}
