// One project card: its name and folder, the local-task count, the two quick actions and the menu
// the third opens. The page decides what each action does.

import { t } from "./ui-text";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, RefObject } from "react";
import type { ProjectSummary } from "../../shared/ipc";
import { PanelIcon } from "./PanelIcon";

export function ProjectCard({ project, busy, menuOpen, menuUp, menuRef, onOpen, onToggleMenu, onOpenMenuFromKey, onMenuKeyDown, onReveal, onTogglePinned, onRemove }: {
  project: ProjectSummary;
  /** This project's own action is in flight. */
  busy: boolean;
  menuOpen: boolean;
  /** The card sits near the scroll box bottom, so its menu opens upward. */
  menuUp: boolean;
  menuRef: RefObject<HTMLDivElement | null>;
  onOpen: () => void;
  onToggleMenu: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  onOpenMenuFromKey: (anchor: HTMLElement) => void;
  onMenuKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onReveal: () => void;
  onTogglePinned: () => void;
  onRemove: () => void;
}) {
  return (
  <li className="project-card" data-project-card={project.id}>
      <button
        type="button"
        className="project-card-open"
        aria-label={t(`打开项目 ${project.name}`, `Open project ${project.name}`)}
        data-tooltip-overflow={`${project.name}\n${project.path}`}
        disabled={busy}
        onClick={onOpen}
      >
        <span className="project-card-icon" aria-hidden="true"><PanelIcon name="folder" /></span>
        <span className="project-card-name" data-tooltip-label>{project.name}</span>
        <span className="project-card-path" data-tooltip-label>{project.path}</span>
      </button>
      <div className="project-card-foot">
        <span className="project-card-count">{project.localTaskCount === 1 ? t(`${project.localTaskCount} 个本地任务`, `${project.localTaskCount} local task`) : t(`${project.localTaskCount} 个本地任务`, `${project.localTaskCount} local tasks`)}</span>
        <button
          type="button"
          className="project-card-action"
          aria-label={t(`在 ${project.name} 中新建本地任务`, `New local task in ${project.name}`)}
          title={t("新建本地任务", "New local task")}
          disabled={busy}
          onClick={onOpen}
        >
          <PanelIcon name="plus" />
        </button>
        <button
          type="button"
          className="project-card-action"
          data-project-menu-for={project.id}
          aria-label={t(`项目操作 ${project.name}`, `Project actions for ${project.name}`)}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={onToggleMenu}
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            onOpenMenuFromKey(event.currentTarget);
          }}
        >
          <PanelIcon name="more" />
        </button>
      </div>
      {menuOpen ? (
        <div className={`project-menu project-card-menu${menuUp ? " up" : ""}`} role="menu" aria-label={t("项目操作", "Project actions")} tabIndex={-1} ref={menuRef} onKeyDown={onMenuKeyDown}>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="project-menu-item"
            aria-label={t(`打开项目文件夹 ${project.name}`, `Reveal project folder ${project.name}`)}
            onClick={onReveal}
          >
            <PanelIcon name="folder" />
            <span>{t("打开文件夹", "Open folder")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="project-menu-item"
            aria-label={project.pinned ? t(`取消置顶 ${project.name}`, `Unpin ${project.name}`) : t(`置顶 ${project.name}`, `Pin ${project.name}`)}
            onClick={onTogglePinned}
          >
            <PanelIcon name={project.pinned ? "pin-filled" : "pin"} />
            <span>{project.pinned ? t("取消置顶", "Unpin") : t("置顶", "Pin")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="project-menu-item danger"
            aria-label={t(`移除项目 ${project.name}`, `Remove project ${project.name}`)}
            onClick={onRemove}
          >
            <PanelIcon name="trash" />
            <span>{t("移除项目", "Remove project")}</span>
          </button>
        </div>
      ) : null}
    </li>
  );
}
