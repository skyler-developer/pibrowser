// The drawer's own overlays: the row action menu, the delete confirmation and the rename dialog.
// Each is mounted inside the panel box (never the viewport, which the native page view partly
// covers) and owns its keyboard trap; the drawer decides what the actions do.

import { createPortal } from "react-dom";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, RefObject } from "react";
import { CONVERSATION_TITLE_MAX, type ConversationSummary } from "../../shared/ipc";
import { t } from "./ui-text";
import { PanelIcon } from "./PanelIcon";

/** The row action menu, anchored to the row's 「…」 button and clamped inside the drawer. */
export function RowMenu({ menu, conversation, menuRef, onKeyDown, onPin, onRename, onFork, onExport, onDelete }: {
  menu: { id: string; top: number; left: number };
  conversation: ConversationSummary;
  menuRef: RefObject<HTMLDivElement | null>;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  /** `keyboard` is true when the menu was opened from the keyboard, so focus follows the row. */
  onPin: (keyboard: boolean) => void;
  onRename: (trigger: HTMLElement) => void;
  onFork: () => void;
  onExport: () => void;
  onDelete: (trigger: HTMLElement) => void;
}) {
  return (
    <div
      ref={menuRef}
      className="history-row-menu"
      role="menu"
      aria-label={t("会话操作", "Chat actions")}
      tabIndex={-1}
      style={{ top: menu.top, left: menu.left }}
      onKeyDown={onKeyDown}
    >
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="history-menu-item"
        onClick={(event) => onPin(event.detail === 0)}
      >
        <PanelIcon name={conversation.starred ? "pin-filled" : "pin"} />
        <span>{conversation.starred ? t("取消置顶", "Unpin") : t("置顶", "Pin")}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="history-menu-item"
        onClick={(event) => onRename(event.currentTarget)}
      >
        <PanelIcon name="edit" />
        <span>{t("重命名", "Rename")}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="history-menu-item"
        onClick={onFork}
      >
        <PanelIcon name="fork" />
        <span>{t("分叉", "Fork")}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="history-menu-item"
        title={t("导出为自包含 HTML 文件（含提问、执行步骤、回答与用量）", "Export as a self-contained HTML file (prompts, steps, replies and token use)")}
        onClick={onExport}
      >
        <PanelIcon name="download" />
        <span>{t("导出回放", "Export replay")}</span>
      </button>
      <div className="history-menu-sep" role="separator" />
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="history-menu-item danger"
        onClick={(event) => onDelete(event.currentTarget)}
      >
        <PanelIcon name="trash" />
        <span>{t("删除", "Delete")}</span>
      </button>
    </div>
  );
}

/** The delete confirmation: modal within the panel, focus on the safe option. */
export function DeleteConfirmDialog({ target, layer, titleId, error, deleting, confirmRef, cancelRef, onCancel, onConfirm }: {
  target: ConversationSummary;
  layer: Element;
  titleId: string;
  /** The failure shown inside the dialog: the list-level error row sits under the dialog's overlay. */
  error: string;
  deleting: boolean;
  confirmRef: RefObject<HTMLDivElement | null>;
  cancelRef: RefObject<HTMLButtonElement | null>;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return createPortal(
    <div
      className="history-confirm-layer"
      onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.target !== event.currentTarget) return;
        // Canceling the pointerdown suppresses the compatibility mousedown; without it the
        // native focus after the dialog unmounts lands on the body and overwrites the restore.
        event.preventDefault();
        onCancel();
      }}
    >
      <div
        ref={confirmRef}
        className="project-modal history-confirm"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
          // Only this layer answers Esc while it is open; the drawer's own Esc stays one level up.
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
            return;
          }
          if (event.key === "Tab") {
            const focusable = Array.from(confirmRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []).filter((element) => element.getClientRects().length > 0);
            const first = focusable[0];
            const last = focusable.at(-1);
            if (!first || !last) return;
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first.focus();
            }
          }
        }}
      >
        <div className="project-modal-body">
          <h2 id={titleId}>{t("删除会话", "Delete chat")}</h2>
          <p>{t(`「${target.title}」的 ${target.turnCount} 轮任务记录与会话文件将从本地删除，此操作不可恢复。`, `The ${target.turnCount} turns of task records and the chat file of “${target.title}” will be deleted from this computer. This cannot be undone.`)}</p>
          {error ? <p className="history-error" role="alert">{error}</p> : null}
        </div>
        <div className="project-modal-actions">
          <button ref={cancelRef} type="button" className="project-modal-cancel" onClick={onCancel} disabled={deleting}>{t("取消", "Cancel")}</button>
          <button type="button" className="project-modal-confirm danger" onClick={onConfirm} disabled={deleting} aria-busy={deleting}>{deleting ? t("删除中…", "Deleting…") : t("删除", "Delete")}</button>
        </div>
      </div>
    </div>,
    layer,
  );
}

/** Tabbit's 重命名会话 dialog, mounted on the panel like the expanded table dialog: a modal within
 * the panel box, centred on the panel rather than the viewport. */
export function RenameDialog({ edit, layer, titleId, inputRef, formRef, composingRef, onChange, onClose, onSubmit, onKeyDown }: {
  edit: { id: string; value: string };
  layer: Element;
  titleId: string;
  inputRef: RefObject<HTMLInputElement | null>;
  formRef: RefObject<HTMLFormElement | null>;
  /** True while an IME composition is active, so the Enter that confirms a candidate does not submit. */
  composingRef: RefObject<boolean>;
  onChange: (value: string) => void;
  onClose: () => void;
  onSubmit: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLFormElement>) => void;
}) {
  return createPortal(
    <div
      className="history-rename-layer"
      onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.target !== event.currentTarget) return;
        // Same as the delete confirm: cancel the compatibility mousedown so the effect's
        // focus restore below survives the dialog unmounting.
        event.preventDefault();
        onClose();
      }}
    >
      <form
        ref={formRef}
        className="history-rename-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onSubmit={(event) => {
          event.preventDefault();
          if (!composingRef.current) onSubmit();
        }}
        onCompositionStart={() => { composingRef.current = true; }}
        onCompositionEnd={() => { composingRef.current = false; }}
        onKeyDown={onKeyDown}
      >
        <div className="history-rename-head">
          <h3 id={titleId}>{t("重命名会话", "Rename chat")}</h3>
          <button type="button" className="history-rename-close" aria-label={t("取消", "Cancel")} onClick={onClose}>
            <PanelIcon name="close" />
          </button>
        </div>
        <div className="history-rename-field">
          <input
            ref={inputRef}
            aria-label={t("编辑标题", "Edit title")}
            type="text"
            maxLength={CONVERSATION_TITLE_MAX}
            value={edit.value}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => onChange(event.target.value)}
          />
        </div>
        <div className="history-rename-actions">
          <button type="button" className="history-rename-button" onClick={onClose}>{t("取消", "Cancel")}</button>
          <button type="submit" className="history-rename-button primary" disabled={!edit.value.trim()}>{t("保存", "Save")}</button>
        </div>
      </form>
    </div>,
    layer,
  );
}
