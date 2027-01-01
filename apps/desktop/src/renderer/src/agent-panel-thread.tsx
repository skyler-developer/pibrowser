// The conversation's message log: the rows the panel has on screen (search-filtered or not), the
// blank-chat suggestions, and the control that jumps back to the tail. AgentPanel decides what is
// on screen; what a row looks like lives in agent-panel-entry-view.tsx.

import type { RefObject } from "react";
import { formatDuration, type ConversationRow } from "./agent-entries";
import { ChatSuggestions, type ChatSuggestion } from "./agent-panel-parts";
import { flip, renderConversationEntry, renderToolStage, type EntryView, type OverrideSetter, type StepView } from "./agent-panel-entry-view";
import { PanelIcon } from "./PanelIcon";
import { t } from "./ui-text";

export function AgentThread({ taskId, listRef, onScroll, matches, hasEntries, showSuggestions, onChooseSuggestion, rows, groupIsOpen, entryView, stepView, now, setGroupOverrides, searchOpen, atBottom, onJumpToBottom, onClearSearch }: {
  taskId: string | undefined;
  listRef: RefObject<HTMLDivElement | null>;
  onScroll: () => void;
  /** The keys a search matches; null while no search is running. */
  matches: ReadonlySet<number> | null;
  hasEntries: boolean;
  showSuggestions: boolean;
  onChooseSuggestion: (suggestion: ChatSuggestion) => void;
  rows: readonly ConversationRow[];
  groupIsOpen: (key: number) => boolean;
  entryView: EntryView;
  stepView: StepView;
  now: number;
  setGroupOverrides: OverrideSetter;
  searchOpen: boolean;
  atBottom: boolean;
  onJumpToBottom: () => void;
  onClearSearch: () => void;
}) {
  return (
    <div className="agent-thread" data-task-id={taskId}>
      <div className="agent-log" role="region" aria-label={t("对话内容", "Conversation")} tabIndex={0} ref={listRef} onScroll={onScroll}>
        {matches?.size === 0 ? (
          <div className="agent-no-match">
            <p>{t("没有匹配的对话内容", "No matching conversation content")}</p>
            <button className="chip" onClick={onClearSearch}>{t("清除搜索", "Clear search")}</button>
          </div>
        ) : null}
        {showSuggestions ? <ChatSuggestions onChoose={onChooseSuggestion} /> : null}
        {rows.map((row) => {
          if (row.kind !== "execution") {
            if (!matches && row.groupKey !== undefined && !groupIsOpen(row.groupKey)) return null;
            return row.kind === "stage" ? renderToolStage(row, stepView) : renderConversationEntry(row.entry, entryView, row.groupKey);
          }
          const open = groupIsOpen(row.key);
          const elapsed = row.running ? Math.max(0, now - (row.startedAt ?? now)) : row.durationMs;
          return (
            <div key={`group-${row.key}`} className="tool-group">
              <button type="button" className="tool-toggle tool-group-head" onClick={() => flip(setGroupOverrides, row.key, open)} aria-expanded={open}>
                <span className="tool-group-title">{t("执行步骤", "Execution steps")}</span>
                {row.running ? <span className="tool-state">{t("执行中", "Running")}</span> : null}
                <PanelIcon name="down" />
                {elapsed === undefined ? null : <span className="tool-group-duration" aria-live="off">{t(`用时 ${formatDuration(elapsed)}`, `Duration: ${formatDuration(elapsed)}`)}</span>}
              </button>
            </div>
          );
        })}
        {/* Scrollable blank tail: reaching the true end is visually obvious. */}
        {hasEntries ? <div className="agent-tail" aria-hidden /> : null}
      </div>
      {!searchOpen && !atBottom && hasEntries ? (
        <button className="jump-bottom" aria-label={t("回到底部", "Back to bottom")} onClick={onJumpToBottom}>
          <PanelIcon name="down" />
        </button>
      ) : null}
    </div>
  );
}
