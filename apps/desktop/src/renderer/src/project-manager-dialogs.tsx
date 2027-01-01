// The project manager's own overlays: the sort menu, the remove confirmation, and the focus moves
// their keyboards share. Menus are anchored inside the page (panel layers never position against
// the viewport; tools/panel-layer-gate.test.mjs).

import { t } from "./ui-text";
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import type { ProjectSummary } from "../../shared/ipc";
import { PanelIcon } from "./PanelIcon";
import { trapTabFocus } from "./modal-focus";
import type { SortMode } from "./project-manager-sort";

export function walkFocus(container: HTMLElement | null, selector: string, key: string): void {
  const items = Array.from(container?.querySelectorAll<HTMLElement>(selector) ?? []);
  if (!items.length) return;
  const current = items.indexOf(document.activeElement as HTMLElement);
  const index = key === "Home" ? 0
    : key === "End" ? items.length - 1
    : key === "ArrowDown" ? (current < 0 ? 0 : (current + 1) % items.length)
    : (current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length);
  items[index]?.focus({ preventScroll: true });
}

export function trapTab(container: HTMLElement | null, event: ReactKeyboardEvent<HTMLElement>): void {
  trapTabFocus(container, event);
}

export function SortMenu({ options, mode, menuRef, onSelect, onKeyDown }: {
  options: ReadonlyArray<{ mode: SortMode; label: string }>;
  mode: SortMode;
  menuRef: RefObject<HTMLDivElement | null>;
  onSelect: (mode: SortMode) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
}) {
  return (
    <div className="project-menu project-sort-menu" role="menu" aria-label={t("项目排序方式", "Project sort order")} tabIndex={-1} ref={menuRef} onKeyDown={onKeyDown}>
      <div className="project-menu-label">{t("项目排序方式", "Project sort order")}</div>
      {options.map((option) => (
        <button
          key={option.mode}
          type="button"
          role="menuitemradio"
          aria-checked={mode === option.mode}
          tabIndex={-1}
          className="project-menu-item"
          onClick={() => onSelect(option.mode)}
        >
          <span>{option.label}</span>
          {mode === option.mode ? <PanelIcon name="check" /> : null}
        </button>
      ))}
    </div>
  );
}

export function RemoveProjectDialog({ project, error, busy, dialogRef, onCancel, onConfirm }: {
  project: ProjectSummary;
  /** The failure shown inside the dialog: the page-level alert sits under its backdrop. */
  error: string;
  busy: boolean;
  dialogRef: RefObject<HTMLDivElement | null>;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="project-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
      <div
        ref={dialogRef}
        className="project-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-remove-title"
        aria-describedby="project-remove-desc"
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
            return;
          }
          trapTab(dialogRef.current, event);
        }}
      >
        <div className="project-modal-body">
          <h2 id="project-remove-title">{t(`移除 ${project.name}？`, `Remove ${project.name}?`)}</h2>
          <p id="project-remove-desc">{t("项目和任务将从列表收起。电脑上的文件和已有任务都会保留，重新选择此文件夹后即可再次查看任务。", "The project and its tasks will be hidden from the lists. The files on this computer and existing tasks stay; pick this folder again to see its tasks again.")}</p>
          {error ? <p className="project-modal-error" role="alert">{error}</p> : null}
        </div>
        <div className="project-modal-actions">
          <button type="button" className="project-modal-cancel" disabled={busy} onClick={onCancel}>{t("取消", "Cancel")}</button>
          <button type="button" className="project-modal-confirm danger" disabled={busy} onClick={onConfirm}>
            {busy ? t("正在移除…", "Removing…") : t("移除项目", "Remove project")}
          </button>
        </div>
      </div>
    </div>
  );
}
