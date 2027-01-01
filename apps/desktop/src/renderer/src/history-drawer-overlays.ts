// The drawer's overlays and the focus they hand back: the row action menu, the rename dialog and
// the delete confirmation. Each owns its state, its keyboard model and where focus lands when it
// closes; the drawer decides what the actions themselves do.

import { useEffect, useId, useLayoutEffect, useRef, useState, type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type RefObject, type SetStateAction } from "react";
import { CONVERSATION_TITLE_MAX, type ConversationSummary } from "../../shared/ipc";
import { t } from "./ui-text";

export interface RowMenuState { id: string; top: number; left: number; focusFirst: boolean }

/** The row action menu: anchored inside the drawer so it never scrolls or clips with the row. */
export function useRowMenu({ dialogRef, bodyRef, rowMenuTriggerRef, moreButtonFor }: {
  dialogRef: RefObject<HTMLDivElement | null>;
  bodyRef: RefObject<HTMLDivElement | null>;
  /** The 「…」 button the open menu came from, so focus goes back to that copy of the row. */
  rowMenuTriggerRef: RefObject<HTMLButtonElement | null>;
  /** The row's 「…」 button: the copy the action came from while it is still mounted, else the
   * first row with that id. */
  moreButtonFor: (id: string) => HTMLButtonElement | null;
}) {
  const [rowMenu, setRowMenu] = useState<RowMenuState | null>(null);
  const rowMenuRef = useRef<HTMLDivElement>(null);

  // Focus the row menu container for pointer opens (no row highlighted until hovered), or its first
  // item for keyboard opens so Enter/arrow keys continue working immediately.
  useLayoutEffect(() => {
    if (!rowMenu) return;
    const menu = rowMenuRef.current;
    if (!menu) return;
    const first = menu.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled):not([aria-disabled="true"])');
    (rowMenu.focusFirst && first ? first : menu).focus({ preventScroll: true });
  }, [rowMenu]);

  // Menu dismissal outside its trigger, and whenever the list moves under the anchored panel.
  useEffect(() => {
    if (!rowMenu) return;
    const body = bodyRef.current;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (rowMenuRef.current?.contains(target) || target.closest(`[data-more-for="${CSS.escape(rowMenu.id)}"]`)) return;
      setRowMenu(null);
    };
    const closeOnMove = () => setRowMenu(null);
    window.addEventListener("pointerdown", closeOutside, true);
    window.addEventListener("resize", closeOnMove);
    body?.addEventListener("scroll", closeOnMove, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", closeOutside, true);
      window.removeEventListener("resize", closeOnMove);
      body?.removeEventListener("scroll", closeOnMove);
    };
  }, [bodyRef, rowMenu]);

  const closeRowMenu = (restoreFocus = false) => {
    const id = rowMenu?.id;
    setRowMenu(null);
    if (!restoreFocus || !id) return;
    moreButtonFor(id)?.focus({ preventScroll: true });
  };

  /** Anchors the menu to the row's 24px trigger, clamped inside the drawer so it never clips. */
  const openRowMenu = (conversation: ConversationSummary, trigger: HTMLButtonElement, keyboard: boolean) => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    rowMenuTriggerRef.current = trigger;
    const dialogRect = dialog.getBoundingClientRect();
    const rect = trigger.getBoundingClientRect();
    const MENU_WIDTH = 120;
    // 8px padding + five 32px rows + five 2px gaps + the 4.5px separator box (2px margins + .5px hairline).
    const MENU_HEIGHT = 183;
    const left = Math.min(Math.max(4, rect.left - dialogRect.left), Math.max(4, dialogRect.width - MENU_WIDTH - 4));
    const below = rect.bottom - dialogRect.top + 4;
    const above = rect.top - dialogRect.top - 4 - MENU_HEIGHT;
    const top = below + MENU_HEIGHT <= dialogRect.height - 4 ? below : Math.max(4, above);
    setRowMenu({ id: conversation.id, top, left, focusFirst: keyboard });
  };

  const onRowMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      closeRowMenu(true);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    const items = Array.from(rowMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled):not([aria-disabled="true"])') ?? [])
      .filter((element) => element.getClientRects().length > 0);
    if (!items.length) return;
    event.preventDefault();
    event.stopPropagation();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const index = event.key === "Home" ? 0
      : event.key === "End" ? items.length - 1
      : event.key === "ArrowDown" ? (current < 0 ? 0 : (current + 1) % items.length)
      : (current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length);
    items[index]?.focus({ preventScroll: true });
  };

  return { rowMenu, rowMenuRef, closeRowMenu, openRowMenu, onRowMenuKeyDown };
}

/** Tabbit's 重命名会话 dialog: the field holds the current title, and every way it closes hands
 * focus back to the row's more button. */
export function useRenameDialog({ conversations, setConversations, onRenamed, setError, moreButtonFor, bodyRef, mountedRef, dismissedRef, messageOf }: {
  conversations: ConversationSummary[] | null;
  setConversations: Dispatch<SetStateAction<ConversationSummary[] | null>>;
  onRenamed: (conversation: ConversationSummary, title: string) => void;
  setError: (message: string) => void;
  moreButtonFor: (id: string) => HTMLButtonElement | null;
  bodyRef: RefObject<HTMLDivElement | null>;
  mountedRef: RefObject<boolean>;
  dismissedRef: RefObject<boolean>;
  /** The handler's own message, without the IPC wrapper. */
  messageOf: (reason: unknown) => string;
}) {
  /** The conversation being renamed in the dialog, with the field's current text. */
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const renameDialogRef = useRef<HTMLFormElement>(null);
  const renameTitleId = useId();
  /** The panel the rename dialog is mounted in: a modal within the panel box, never the viewport. */
  const [renameLayer, setRenameLayer] = useState<Element | null>(null);
  /** Set while an IME composition is active in the field, so the Enter that confirms a candidate
   * does not submit the form. */
  const renameComposing = useRef(false);
  /** The row whose more button regains focus once the rename dialog has closed. */
  const renameFocus = useRef<string | null>(null);

  // The dialog opens on its field with the caret after the current title; Tabbit does not select it.
  const renamingId = renaming?.id;
  useLayoutEffect(() => {
    if (!renamingId) return;
    const input = renameInputRef.current;
    input?.focus({ preventScroll: true });
    input?.setSelectionRange(input.value.length, input.value.length);
  }, [renamingId]);

  // Every way the dialog closes hands focus back to the row's more button, or to the list when the
  // new title no longer matches the search.
  useEffect(() => {
    if (renaming) return;
    const id = renameFocus.current;
    if (!id) return;
    renameFocus.current = null;
    (moreButtonFor(id) ?? bodyRef.current)?.focus({ preventScroll: true });
  }, [bodyRef, moreButtonFor, renaming]);

  /** Opens the rename dialog on one row with the field holding the current title. The layer mounts
   * on the sidebar root, the box that holds the panel and, on the new tab, the history column. */
  const openRename = (conversation: ConversationSummary, trigger: HTMLElement) => {
    setError("");
    setRenameLayer(trigger.closest(".sidebar") ?? trigger.closest(".agent-panel"));
    setRenaming({ id: conversation.id, value: conversation.title.slice(0, CONVERSATION_TITLE_MAX) });
  };

  /** Closes the rename dialog without saving; focus follows to the row once the dialog is gone. */
  const closeRename = () => {
    if (renaming) renameFocus.current = renaming.id;
    setRenaming(null);
    setRenameLayer(null);
  };

  /** Saves the dialog's title: the list updates optimistically and reverts on a failed save. Like
   * Tabbit, a real rename moves the row to the top of its group; an unchanged title only closes. */
  const submitRename = () => {
    const edit = renaming;
    if (!edit) return;
    renameFocus.current = edit.id;
    setRenaming(null);
    setRenameLayer(null);
    const conversation = conversations?.find((item) => item.id === edit.id);
    const title = edit.value.trim();
    if (!conversation || !title || title === conversation.title) return;
    setError("");
    const titled = (items: ConversationSummary[] | null, next: string) => items?.map((item) => item.id === edit.id ? { ...item, title: next } : item) ?? items;
    // The row goes to the front of the pinned or the recent rows, whichever it belongs to.
    const moved = (items: ConversationSummary[] | null) => {
      if (!items) return items;
      const row = items.find((item) => item.id === edit.id);
      if (!row) return items;
      const rest = items.filter((item) => item !== row);
      const groupStart = row.starred ? 0 : Math.max(rest.findIndex((item) => !item.starred), 0);
      rest.splice(groupStart, 0, { ...row, title });
      return rest;
    };
    setConversations(moved);
    onRenamed(conversation, title);
    void window.piBrowser.history.rename(edit.id, title).catch((error: unknown) => {
      if (!mountedRef.current || dismissedRef.current) return;
      setConversations((items) => titled(items, conversation.title));
      onRenamed(conversation, conversation.title);
      setError(messageOf(error) || t("名称保存失败，请重试。", "The name could not be saved. Try again."));
    });
  };

  /** Keeps keyboard focus inside the rename dialog (Tabbit cycles field → 取消 → 保存 → close)
   * and lets Esc close it; the drawer's own Esc and Tab handling stays one level up. */
  const onRenameDialogKeyDown = (event: ReactKeyboardEvent<HTMLFormElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeRename();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = Array.from(renameDialogRef.current?.querySelectorAll<HTMLElement>("input:not(:disabled), button:not(:disabled)") ?? []).filter((element) => element.getClientRects().length > 0);
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first || !last) return;
    event.preventDefault();
    const index = focusable.indexOf(document.activeElement as HTMLElement);
    if (event.shiftKey) (index <= 0 ? last : focusable[index - 1])?.focus();
    else (index < 0 || index === focusable.length - 1 ? first : focusable[index + 1])?.focus();
  };

  return {
    renaming, setRenaming, renameLayer, renameInputRef, renameDialogRef, renameTitleId, renameComposing,
    openRename, closeRename, submitRename, onRenameDialogKeyDown,
  };
}

/** The delete confirmation: modal within the drawer, focus on the safe option, and the failure
 * shown inside the dialog because the list-level error row sits under the dialog's overlay. */
export function useDeleteConfirm({ setConversations, onDeleted, setError, bodyRef, mountedRef, dismissedRef, messageOf }: {
  setConversations: Dispatch<SetStateAction<ConversationSummary[] | null>>;
  onDeleted: (sessionFile: string) => void;
  setError: (message: string) => void;
  bodyRef: RefObject<HTMLDivElement | null>;
  mountedRef: RefObject<boolean>;
  dismissedRef: RefObject<boolean>;
  messageOf: (reason: unknown) => string;
}) {
  /** The conversation whose deletion is awaiting confirmation; its row keeps the actions visible. */
  const [confirmDelete, setConfirmDelete] = useState<ConversationSummary | null>(null);
  /** The panel the delete confirmation is mounted on, the same box the rename dialog uses: a modal
   * within the panel, never the viewport, which the native page view partly covers. */
  const [confirmLayer, setConfirmLayer] = useState<Element | null>(null);
  const [deleting, setDeleting] = useState(false);
  /** Delete failure surfaced inside the confirm dialog (B-068). */
  const [deleteError, setDeleteError] = useState("");
  const deleteLock = useRef(false);
  const confirmRef = useRef<HTMLDivElement>(null);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement | null>(null);
  const confirmTitleId = useId();

  // The confirm dialog is modal within the drawer: focus starts on the safe option (UI 规范 §4).
  useEffect(() => {
    if (confirmDelete) confirmCancelRef.current?.focus({ preventScroll: true });
  }, [confirmDelete]);

  const cancelDelete = () => {
    setConfirmDelete(null);
    setConfirmLayer(null);
    // The trigger row stays mounted, so focus can go straight back to where the confirm came from.
    deleteTriggerRef.current?.focus({ preventScroll: true });
  };

  const performDelete = async () => {
    const target = confirmDelete;
    if (!target || deleteLock.current) return;
    deleteLock.current = true;
    setDeleting(true);
    setError("");
    setDeleteError("");
    try {
      const removed = await window.piBrowser.history.delete(target.id);
      if (!mountedRef.current || dismissedRef.current) return;
      if (removed === null) {
        setConversations((items) => items?.filter((item) => item.id !== target.id) ?? items);
        setError(t("该会话已不在历史记录中。", "This chat is no longer in history."));
      } else {
        if (removed.sessionFile) onDeleted(removed.sessionFile);
        setConversations((items) => items?.filter((item) => item.id !== target.id) ?? items);
      }
      setConfirmDelete(null);
      setConfirmLayer(null);
      // The confirming row is gone with the conversation; land focus on the list, not the page body.
      bodyRef.current?.focus({ preventScroll: true });
    } catch (error) {
      const message = messageOf(error) || t("删除会话失败，请重试。", "The chat could not be deleted. Try again.");
      if (mountedRef.current && !dismissedRef.current) {
        setError(message);
        setDeleteError(message);
      }
    } finally {
      deleteLock.current = false;
      if (mountedRef.current) setDeleting(false);
    }
  };

  return {
    confirmDelete, setConfirmDelete, confirmLayer, setConfirmLayer, deleting, deleteError, setDeleteError,
    confirmRef, confirmCancelRef, deleteTriggerRef, confirmTitleId, cancelDelete, performDelete,
  };
}
