// The panel's own surfaces, drawn from the state the panel passes in: the head with its actions, the
// in-conversation search, the blank-chat suggestions, the queued follow-ups and the page-attachment
// chip. AgentPanel decides what each surface shows; what it looks like lives here.

import type { RefObject } from "react";
import { TabFavicon } from "@pibrowser/plugin-sdk";
import type { AgentMode, TabSummary } from "../../shared/ipc";
import { t } from "./ui-text";
import { PanelIcon } from "./PanelIcon";
import type { ComposerReference } from "./Composer";
import type { QueuedPrompt } from "./conversations";
import type { PageContextActionContribution } from "./product-plugin-host/ProductUi";

// Tabbit 2.1.39 侧栏推荐胶囊的原文（2026-12-19 CDP 实测，推荐接口与内置文案）；换行保留，单行预览里按空白折叠。
const CHAT_SUGGESTIONS = [
{ label: t("总结", "Summarize"), icon: "summary", description: t("阅读当前网页，提炼核心主旨、3–5 个关键要点与结论或建议。", "Read the current page and summarize its main idea, 3–5 key points, and any conclusions or recommendations."), prompt: "请阅读当前网页内容，扮演一位高效的信息分析师进行总结。\n请输出：\n1. 核心主旨：用一句话概括这篇文章/页面讲了什么。\n2. 关键要点：提取 3-5 个最重要的信息点，使用无序列表展示。\n3. 结论/建议：如果有，简述作者的结论或对读者的建议。\n要求：语言精炼、客观中立，便于我快速获取信息。" }, // not-ui-text: the suggestion prompt is model input and stored with the task
{ label: t("解释", "Explain"), icon: "explain", description: t("用通俗语言解释当前选区或页面，拆解术语、举例并补充背景。", "Explain the current selection or page in plain language, clarify its terms, give examples, and add useful background."), prompt: "请用通俗易懂、简单直白的语言解释当前选中的内容（如果未选中文本，则解释当前页面的核心概念）。\n要求：\n1. 拆解术语：避免堆砌专业词汇，将复杂概念转化为大白话。\n2. 举例说明：如果概念抽象，请使用生活中的类比或具体例子辅助说明。\n3. 背景补充：简要说明这个概念通常用在什么场景下。" }, // not-ui-text: the suggestion prompt is model input and stored with the task
{ label: t("润色", "Polish"), icon: "polish", description: t("纠正错别字、标点和语法，优化结构与表达，同时保持原意。", "Correct typos, punctuation, and grammar, improve structure and readability, and preserve the original meaning."), prompt: "你是一位专业的文字编辑。请对我输入的这段文本进行润色和优化。\n请执行以下操作：\n1. 纠错：修正错别字、标点符号及语法错误。\n2. 优化：调整句子结构，使其朗朗上口，逻辑更通顺，表达更清晰。\n3. 风格：保持原意不变，提升文字的专业感和可读性。请直接输出润色后的最终版本。" }, // not-ui-text: the suggestion prompt is model input and stored with the task
] as const;

export type ChatSuggestion = (typeof CHAT_SUGGESTIONS)[number];

/** The panel's head: the sidebar toggle of the session surface, then the actions and the title. */
export function PanelHead({ variant, newTabEmpty, historyOpen, onToggleHistory, hasConversation, onNewConversation, searchOpen, onOpenSearch, onCloseSearch, searchTriggerRef, conversationTitle, floating, transferDisabled, onSwitchFloating, onCloseFloating }: {
  variant: "sidebar" | "newTab";
  newTabEmpty: boolean;
  historyOpen: boolean;
  onToggleHistory(trigger: HTMLButtonElement): void;
  hasConversation: boolean;
  onNewConversation(): void;
  searchOpen: boolean;
  onOpenSearch(): void;
  onCloseSearch(): void;
  searchTriggerRef: RefObject<HTMLButtonElement | null>;
  conversationTitle: string;
  floating: boolean;
  transferDisabled: boolean;
  onSwitchFloating?(): void;
  onCloseFloating?(): void;
}) {
  return (
    <>
      {variant === "newTab" && !newTabEmpty && !historyOpen ? (
        // The session surface has no page header: one control in the corner reveals the sidebar,
        // and the conversation's own actions live inside it.
        <button className="sidebar-toggle" aria-label={t("展开侧边栏", "Expand sidebar")} aria-expanded={historyOpen} onClick={(event) => onToggleHistory(event.currentTarget)}>
          <PanelIcon name="panelLeft" />
        </button>
      ) : null}
      {variant === "sidebar" || newTabEmpty ? (
        <div className={`agent-head ${floating ? "floating-head" : ""}`}>
          {/* The new-tab surface keeps its actions in the top-left corner in every state, so they come
              before the conversation title rather than being pushed to the right. */}
          <span className="head-actions">
            {variant === "newTab" ? (
              // Tabbit-shaped: the new-tab surface keeps history in a left column behind one toggle.
              <button className={`nav ${historyOpen ? "on" : ""}`} aria-label={historyOpen ? t("收起历史会话", "Collapse conversation history") : t("展开历史会话", "Expand conversation history")} aria-expanded={historyOpen} aria-pressed={historyOpen} onClick={(event) => onToggleHistory(event.currentTarget)}>
                <PanelIcon name="panelLeft" />
              </button>
            ) : null}
            {variant === "sidebar" && !floating && hasConversation ? (
              // Tabbit's right panel shows 新对话 in the top bar only once a session exists; the
              // new-tab surface keeps its conversation actions in the sidebar lists instead.
              <button className="nav" aria-label={t("新对话", "New chat")} onClick={() => onNewConversation()}>
                <PanelIcon name="new" />
              </button>
            ) : null}
            {variant === "sidebar" ? <button className="nav" title={t("历史会话", "Conversation history")} aria-label={t("历史会话", "Conversation history")} onClick={(event) => onToggleHistory(event.currentTarget)}>
              <PanelIcon name="history" />
            </button> : null}
            {!newTabEmpty ? <button ref={searchTriggerRef} className={`nav ${searchOpen ? "on" : ""}`} aria-label={t("搜索对话", "Search conversation")} aria-expanded={searchOpen} onClick={() => {
              if (searchOpen) onCloseSearch();
              else onOpenSearch();
            }}>
              <PanelIcon name="search" />
            </button> : null}
            {!floating && onSwitchFloating ? <button className="nav" title={t("切换到浮窗模式", "Switch to floating mode")} aria-label={t("切换到浮窗模式", "Switch to floating mode")} disabled={transferDisabled} onClick={onSwitchFloating}>
              <PanelIcon name="float" />
            </button> : null}
          </span>
          {variant === "newTab" && !newTabEmpty ? <h1 className="new-tab-title" data-tooltip-overflow={conversationTitle}>{conversationTitle}</h1> : null}
          {floating ? <span className="floating-window-actions">
            {onSwitchFloating ? <button className="nav" title={t("切换到侧边栏模式", "Switch to sidebar mode")} aria-label={t("切换到侧边栏模式", "Switch to sidebar mode")} disabled={transferDisabled} onClick={onSwitchFloating}>
              <PanelIcon name="panelRight" />
            </button> : null}
            {onCloseFloating ? <button className="nav" title={t("关闭", "Close")} aria-label={t("关闭", "Close")} disabled={transferDisabled} onClick={onCloseFloating}>
              <PanelIcon name="close" />
            </button> : null}
          </span> : null}
        </div>
      ) : null}
    </>
  );
}

/** The in-conversation search: its pill, and the live count of matching rows. */
export function PanelSearch({ query, onQueryChange, matchCount, inputRef, onClose }: {
  query: string;
  onQueryChange(query: string): void;
  matchCount: number | null;
  inputRef: RefObject<HTMLInputElement | null>;
  onClose(): void;
}) {
  return (
    <div className="agent-search" onKeyDown={(event) => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    }}>
      <label className="search-pill">
        <PanelIcon name="search" />
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={t("搜索对话内容", "Search conversation content")}
          aria-label={t("搜索对话内容", "Search conversation content")}
          spellCheck={false}
        />
      </label>
      <span className="hint" aria-live="polite">
        {matchCount === null ? "" : t(`${matchCount} 条匹配`, `${matchCount} matches`)}
      </span>
    </div>
  );
}

/** A blank chat's suggested page actions; choosing one sends its prompt as a capsule. */
export function ChatSuggestions({ onChoose }: { onChoose(suggestion: ChatSuggestion): void }) {
  return (
    <div className="agent-suggestions" aria-label={t("页面操作建议", "Page action suggestions")}>
      {CHAT_SUGGESTIONS.map((suggestion) => (
        <button
          key={suggestion.label}
          type="button"
          className="agent-suggestion"
          data-capsule={suggestion.icon}
          aria-label={suggestion.label}
          aria-describedby={`suggestion-${suggestion.icon}`}
          onClick={() => onChoose(suggestion)}
        >
          <PanelIcon name={suggestion.icon} />
          <span className="agent-suggestion-label">{suggestion.label}</span>
          <span className="agent-suggestion-prompt">{suggestion.description}</span>
          <span className="agent-suggestion-badge" aria-hidden="true">{t("荐", "AI")}</span>
          {/* Tabbit's hover card: the full prompt above the row after a 500ms dwell. */}
          <span className="agent-suggestion-card" id={`suggestion-${suggestion.icon}`} role="tooltip">
            <span className="agent-suggestion-card-title">{suggestion.label}</span>
            <span className="agent-suggestion-card-prompt">{suggestion.description}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

/** Queued follow-ups (Tabbit 2.0.50 local mode, 2026-12-17 CDP): a section above the composer,
 * outside the transcript, so a waiting message never sits among the running task's rows. Each row
 * can be added to the current turn (立即追问) or withdrawn. */
export function QueuedFollowUps({ queue, onSteer, onRemove }: {
  queue: readonly QueuedPrompt[];
  onSteer(item: QueuedPrompt): void;
  onRemove(item: QueuedPrompt): void;
}) {
  if (!queue.length) return null;
  return (
    <section className="agent-queue" aria-label={t("待发送消息", "Messages to send")}>
      <div className="agent-queue-head" role="status">
        <PanelIcon name="listEnd" />
        <span>{t("将在本轮结束后发送", "Will be sent after this turn")}</span>
      </div>
      {queue.map((item) => (
        <div key={item.id} className="agent-queue-item" data-queued-message-id={item.id}>
          <div className="agent-queue-row">
            {item.images?.length ? (
              <span className="agent-queue-thumbs" aria-hidden="true">
                {item.images.map((src, index) => <img key={index} src={src} alt="" />)}
              </span>
            ) : null}
            <div className="agent-queue-text" title={item.text}>{item.text}</div>
            <button
              type="button"
              className="agent-queue-advance"
              title={t("立即追加到当前轮次", "Add to the current turn now")}
              aria-busy={item.steering || undefined}
              disabled={item.steering || item.submitting}
              onClick={() => onSteer(item)}
            >
              <PanelIcon name="spinner" />
              <span>{t("立即追问", "Ask now")}</span>
            </button>
            <button
              type="button"
              className="agent-queue-remove"
              aria-label={t("删除待发送消息", "Delete queued message")}
              title={t("删除待发送消息", "Delete queued message")}
              disabled={item.steering || item.submitting}
              onClick={() => onRemove(item)}
            >
              <PanelIcon name="trash" />
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}

/** Page-attachment chip inside the card top (Tabbit side-panel CDP, 2026-12-12): the site favicon
 * (glyph when absent) plus the page title only — no label or URL text, the URL stays in the tooltip.
 * Renders in every mode. The link button toggles the implicit page grant (B-020, aligned with
 * Tabbit's connected/disconnected row): detaching dims the row and flips the button to 恢复引用; the
 * next prompt then carries no page context. Only a local task borrows the source tab, so the button
 * renders in local mode only. */
export function PageAttachment({ page, title, detached, onToggleDetached, status, actions, activeActionId, activeScope, scope, mode, onBegin, onFinish, onReportError }: {
  page: TabSummary;
  title: string;
  detached: boolean;
  onToggleDetached(): void;
  status: string | undefined;
  actions: readonly PageContextActionContribution[] | undefined;
  activeActionId: string | undefined;
  activeScope: string | undefined;
  scope: string;
  mode: AgentMode;
  onBegin(id: string, status: string): boolean;
  onFinish(id: string, reference?: ComposerReference, restoreFocus?: boolean): void;
  onReportError(message: string): void;
}) {
  return (
    <div className={`agent-page${detached ? " agent-page-detached" : ""}`} title={page.title && page.title !== page.url ? `${title}\n${page.url}` : page.url}>
      {page.favicon ? <TabFavicon className="agent-page-favicon" src={page.favicon} fallback={<PanelIcon name="page" />} /> : <PanelIcon name="page" />}
      <span className="agent-page-title" role="status" aria-live="polite">{status ?? title}</span>
      {actions?.map(({ id, View }) => (
        <View key={id + ":" + scope} tab={page} active={activeActionId === id && activeScope === scope}
          begin={(next) => onBegin(id, next)}
          finish={(reference, restoreFocus) => onFinish(id, reference, restoreFocus)}
          reportError={onReportError} />
      ))}
      {mode === "local" ? (
        <button
          type="button"
          className="agent-page-link"
          aria-label={detached ? t("恢复引用", "Restore reference") : t("取消引用", "Remove reference")}
          title={detached ? t("恢复引用", "Restore reference") : t("取消引用", "Remove reference")}
          onClick={(event) => { event.stopPropagation(); onToggleDetached(); }}
        >
          <PanelIcon name="link" />
        </button>
      ) : null}
    </div>
  );
}
