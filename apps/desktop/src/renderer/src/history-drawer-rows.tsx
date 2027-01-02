// One row of the history list: a conversation (with its 「…」 menu trigger) or a conversation still
// running in memory. The drawer decides what opening a row and its menu do; what a row looks like
// and says lives here.

import { t } from "./ui-text";
import type { AgentMode, ConversationSummary, TaskOutcome } from "../../shared/ipc";
import { PanelIcon } from "./PanelIcon";

const OUTCOME: Record<TaskOutcome, string> = {
  done: t("完成", "Done"),
  "done-warnings": t("完成但有警告", "Done with warnings"),
  "needs-handoff": t("需要接管", "Needs handoff"),
  "needs-review": t("结果待核对", "Result unverified"),
  cancelled: t("已暂停生成", "Paused"),
  failed: t("失败", "Failed"),
};

const MODE_LABEL: Record<AgentMode, string> = {
  chat: t("对话", "Chat"),
  local: t("本地", "Local"),
};

/** The row's mode line: the current mode's label, or the whole trajectory when the conversation
 * switched modes mid-way (ADR 0020 决策 2 修订), e.g. 本地（对话 → 本地）. */
function modeText(conversation: Pick<ConversationSummary, "mode" | "modes">): string {
  const trajectory = conversation.modes?.map((mode) => MODE_LABEL[mode]);
  if (!trajectory || trajectory.length <= 1) return MODE_LABEL[conversation.mode];
  return t(
    `${MODE_LABEL[conversation.mode]}（${trajectory.join(" → ")}）`,
    `${MODE_LABEL[conversation.mode]} (${trajectory.join(" -> ")})`,
  );
}

const DAY_MS = 86_400_000;

export function formatTime(iso: string, now: number): string {
  const time = new Date(iso).getTime();
  const elapsed = Math.max(0, now - time);
  if (elapsed < 60_000) return t("刚刚", "Just now");
  if (elapsed < 3_600_000) return t(`${Math.floor(elapsed / 60_000)} 分钟前`, `${Math.floor(elapsed / 60_000)} min ago`);
  if (elapsed < DAY_MS) return t(`${Math.floor(elapsed / 3_600_000)} 小时前`, `${Math.floor(elapsed / 3_600_000)} h ago`);
  if (elapsed < 2 * DAY_MS) return t("昨天", "Yesterday");
  if (elapsed < 7 * DAY_MS) return t(`${Math.floor(elapsed / DAY_MS)} 天前`, `${Math.floor(elapsed / DAY_MS)} d ago`);
  const date = new Date(time);
  return date.getFullYear() === new Date(now).getFullYear()
    ? t(`${date.getMonth() + 1} 月 ${date.getDate()} 日`, `${date.getMonth() + 1}/${date.getDate()}`)
    : t(`${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`, `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`);
}

export function outcomeLabel(outcome?: TaskOutcome): string {
  return outcome ? OUTCOME[outcome] : t("未完成", "Unfinished");
}

/** One conversation row, shared by 置顶 / 最近 and by a project's own list. A row inside a
 * project leaves the project name to the group heading above it. */
export function HistoryRow({ conversation, nested = false, now, opening, forking, confirming, menuOpen, disabled, mainDisabled, onOpen, onMore }: {
  conversation: ConversationSummary;
  /** A row inside a project leaves the project name to the group heading above it. */
  nested?: boolean;
  now: number;
  opening: boolean;
  forking: boolean;
  /** The row's deletion is awaiting confirmation; its actions stay visible. */
  confirming: boolean;
  menuOpen: boolean;
  /** Another row action is in flight: the row's own menu trigger waits. */
  disabled: boolean;
  /** The same, or a delete confirmation is open anywhere in the list. */
  mainDisabled: boolean;
  onOpen: () => void;
  onMore: (trigger: HTMLButtonElement, keyboard: boolean) => void;
}) {
  const outcome = outcomeLabel(conversation.latestOutcome);
  const time = formatTime(conversation.updatedAt, now);
  const model = conversation.modelName ? `${conversation.providerName ? `${conversation.providerName} · ` : ""}${conversation.modelName}` : "";
  // The row carries only its title and time: the mode is already layered by the filter
  // above, and the only tooltip is the full title while it is clipped. The rest of the
  // trajectory stays in the accessible name, not in extra row text (ui-interaction-guidelines).
  const mode = modeText(conversation);
  const busyRow = opening || forking;
  const pendingText = forking ? t("分叉中…", "Forking…") : t("打开中…", "Opening…");
  return (
    <div className={`history-item ${busyRow ? "opening" : ""} ${confirming ? "confirming" : ""} ${menuOpen ? "menu-open" : ""}`}>
      <button
        type="button"
        className="history-item-main"
        data-tooltip-overflow={conversation.title || undefined}
        aria-label={t(`${conversation.title}${conversation.projectName ? t(`，项目 ${conversation.projectName}`, `, project ${conversation.projectName}`) : ""}${model ? `，${model}` : ""}，模式 ${mode}，${outcome}，${conversation.turnCount} 轮，${time}`, `${conversation.title}${conversation.projectName ? t(`，项目 ${conversation.projectName}`, `, project ${conversation.projectName}`) : ""}${model ? `, ${model}` : ""}, mode ${mode}, ${outcome}, ${conversation.turnCount} turns, ${time}`)}
        aria-disabled={mainDisabled}
        aria-busy={opening}
        onClick={onOpen}
      >
        <span className="history-text" data-tooltip-label>{conversation.title}</span>
        {conversation.projectName && !nested ? <span className="history-project">{conversation.projectName}</span> : null}
        <span className="history-time">{busyRow ? pendingText : time}</span>
      </button>
      <button
        type="button"
        className="history-more"
        aria-label={t(`更多操作 ${conversation.title}`, `More actions for ${conversation.title}`)}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        data-more-for={conversation.id}
        disabled={disabled}
        onClick={(event) => onMore(event.currentTarget, event.detail === 0)}
      >
        <PanelIcon name="more" />
      </button>
    </div>
  );
}

/** A conversation still running in memory (ADR 0020): switched to, not resumed. */
export function LiveRow({ item, onSwitch }: {
  item: { id: string; title: string; active: boolean; mode: AgentMode };
  onSwitch: (id: string) => void;
}) {
  const liveTitle = item.title || t("新对话", "New chat");
  return (
    <button
      type="button"
      className={`history-item live ${item.active ? "opening" : ""}`}
      data-tooltip-overflow={liveTitle}
      aria-label={t(`${liveTitle}，回复中${item.active ? t("，当前显示", ", shown") : ""}`, `${liveTitle}, replying${item.active ? t("，当前显示", ", shown") : ""}`)}
      aria-current={item.active ? "true" : undefined}
      onClick={() => onSwitch(item.id)}
    >
      <span className="history-text" data-tooltip-label>{liveTitle}</span>
      <span className="history-time">{item.active ? t("当前", "Current") : t("回复中", "Replying")}</span>
    </button>
  );
}
