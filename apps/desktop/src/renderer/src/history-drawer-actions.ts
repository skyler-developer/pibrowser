// What a row's own actions do to a conversation: open it, fork it into a new one, and export it as
// a self-contained HTML replay. Each action holds a lock while it runs, so a second click cannot
// race the first, and each reports its failure through the list's error row.

import { useRef, useState, type RefObject } from "react";
import { t } from "./ui-text";
import type { ConversationDetail, ConversationSummary } from "../../shared/ipc";
import { renderReplayHtml } from "./replay-export";

export function useConversationActions({ loading, dismissedRef, mountedRef, openingLockRef, moreButtonFor, onOpenConversation, setError, messageOf }: {
  loading: boolean;
  dismissedRef: RefObject<boolean>;
  mountedRef: RefObject<boolean>;
  /** Held while a conversation is being opened; fork and refresh wait for it. */
  openingLockRef: RefObject<boolean>;
  /** The row's 「…」 button, so an export hands focus back to it once the save dialog is gone. */
  moreButtonFor: (id: string) => HTMLButtonElement | null;
  onOpenConversation: (conversation: ConversationDetail) => void;
  setError: (message: string) => void;
  /** The handler's own message, without the IPC wrapper. */
  messageOf: (reason: unknown) => string;
}) {
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [forkingId, setForkingId] = useState<string | null>(null);
  const forkLock = useRef(false);
  const exportLock = useRef(false);

  const open = async (id: string) => {
    if (openingLockRef.current || loading || dismissedRef.current) return;
    openingLockRef.current = true;
    setOpeningId(id);
    setError("");
    try {
      const detail = await window.piBrowser.history.get(id);
      if (!mountedRef.current || dismissedRef.current) return;
      if (detail) {
        dismissedRef.current = true;
        onOpenConversation(detail);
      } else setError(t("该会话已不在历史记录中，请刷新列表后选择其他会话。", "This chat is no longer in history. Refresh the list and choose another chat."));
    } catch {
      if (mountedRef.current && !dismissedRef.current) setError(t("读取会话失败，请再次选择该会话，或刷新列表。", "The chat could not be read. Select it again or refresh the list."));
    } finally {
      openingLockRef.current = false;
      if (mountedRef.current && !dismissedRef.current) setOpeningId(null);
    }
  };

  /** Forks a whole conversation; the fork opens as a new conversation, like `open`. */
  const fork = async (conversation: ConversationSummary) => {
    if (forkLock.current || openingLockRef.current || loading || dismissedRef.current) return;
    if (!conversation.sessionFile) {
      // No file-backed session to fork: the reason surfaces on click instead of a bare disabled button.
      setError(t("该会话未保存到会话文件，无法分叉。", "This chat is not saved to a chat file, so it cannot be forked."));
      return;
    }
    forkLock.current = true;
    setForkingId(conversation.id);
    setError("");
    try {
      const forked = await window.piBrowser.history.fork(conversation.sessionFile);
      if (!mountedRef.current || dismissedRef.current) return;
      if (forked) {
        dismissedRef.current = true;
        onOpenConversation(forked);
      } else setError(t("分叉失败：找不到该会话的记录，请刷新列表后重试。", "Fork failed: the chat's record was not found. Refresh the list and try again."));
    } catch (error) {
      if (mountedRef.current && !dismissedRef.current) setError(messageOf(error) || t("分叉会话失败，请重试。", "The chat could not be forked. Try again."));
    } finally {
      forkLock.current = false;
      if (mountedRef.current && !dismissedRef.current) setForkingId(null);
    }
  };

  /** Exports one conversation as a self-contained HTML replay (PRD §10 第 78 项): the history's
   * record is rendered here and saved where the user chooses; once the save dialog is gone, focus
   * returns to the row's trigger, whether or not a file was written. A second click while one export
   * is running is ignored, as with fork. */
  const exportReplay = async (conversation: ConversationSummary) => {
    if (exportLock.current || dismissedRef.current) return;
    exportLock.current = true;
    setError("");
    try {
      const detail = await window.piBrowser.history.get(conversation.id);
      if (!detail) throw new Error(t("找不到该会话的记录，请刷新列表后重试。", "The chat's record was not found. Refresh the list and try again."));
      const { name, html } = renderReplayHtml(detail);
      await window.piBrowser.shell.saveReplay(name, html);
    } catch (error) {
      if (mountedRef.current && !dismissedRef.current) setError(messageOf(error) || t("导出回放失败，请重试。", "The replay could not be exported. Try again."));
    } finally {
      exportLock.current = false;
      if (mountedRef.current && !dismissedRef.current) moreButtonFor(conversation.id)?.focus({ preventScroll: true });
    }
  };

  return { openingId, forkingId, open, fork, exportReplay };
}
