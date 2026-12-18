import { t } from "./ui-text";
// Project selection for the Agent composer. Main owns directories and persistence; this component
// only chooses ids and binds the returned project to an empty or new conversation.

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ProjectRef, ProjectsView } from "../../shared/ipc";
import { conversations } from "./conversations";
import { PanelIcon } from "./PanelIcon";
import { SearchableSelect, type SearchableOption } from "./SearchableSelect";

const NO_PROJECT = "__no_project__";
/** Trigger value when no project is bound: deliberately not among the options, so the trigger falls
 * back to `selectedLabel` ("选择项目", Tabbit's unselected header) while the menu keeps 不关联项目. */
const TRIGGER_EMPTY = "__trigger_empty__";

function selectedProject(view: ProjectsView): ProjectRef | null {
  const project = view.projects.find((entry) => entry.id === view.selectedProjectId);
  return project ? { id: project.id, name: project.name, path: project.path } : null;
}

export function ProjectPicker({ project, disabled, locked, onSelected, onPendingChange, onError }: {
  /** Project fixed to the conversation currently on screen. */
  project: ProjectRef | null;
  disabled: boolean;
  /** True once the conversation's first prompt has been sent: its project is fixed to what that
   * send carried, so neither the menu nor the unbind button can change it. */
  locked: boolean;
  /** Called after an explicit selection changes the visible conversation. */
  onSelected: () => void;
  /** Prevents submit from using the old project while a selection is in flight. */
  onPendingChange: (pending: boolean) => void;
  onError: (message: string) => void;
}) {
  const id = `agent-project-${useId().replace(/:/g, "")}`;
  const [view, setView] = useState<ProjectsView | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [pending, setPending] = useState(false);
  const mounted = useRef(true);
  const operation = useRef(0);

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    let changed = false;
    const applyDefault = (next: ProjectsView) => {
      setView(next);
      setStatus("ready");
      conversations.setDefaultProject(selectedProject(next));
    };
    const off = window.piBrowser.projects.onChanged((next) => {
      changed = true;
      if (!cancelled) applyDefault(next);
    });
    void window.piBrowser.projects.list().then((next) => {
      if (!cancelled && !changed && mounted.current) applyDefault(next);
    }, () => {
      if (cancelled || changed || !mounted.current) return;
      setStatus("error");
      // A registry failure must not block unrelated chat; the explicit fallback remains retryable.
      conversations.setDefaultProject(null);
      onError(t("项目列表读取失败，请打开项目菜单重试。", "The project list could not be read. Open the project menu to try again."));
    });
    return () => {
      cancelled = true;
      mounted.current = false;
      operation.current += 1;
      off();
      onPendingChange(false);
    };
  }, [onError, onPendingChange]);

  const options = useMemo<SearchableOption[]>(() => [
    { value: NO_PROJECT, label: t("不关联项目", "No project"), description: t("使用默认工作目录与交付目录", "Use the default working folder and deliverables folder") },
    ...(view?.projects ?? []).map((entry) => ({
      value: entry.id,
      label: entry.name,
      description: entry.path,
      section: t("最近项目", "Recent projects"),
    })),
  ], [view]);

  const applySelection = (next: ProjectsView) => {
    if (!mounted.current) return;
    setView(next);
    setStatus("ready");
    conversations.selectProject(selectedProject(next));
    onSelected();
  };

  const run = (request: () => Promise<ProjectsView | null>, failure: string) => {
    if (pending) return;
    const seq = ++operation.current;
    setPending(true);
    onPendingChange(true);
    onError("");
    void request().then((next) => {
      if (!mounted.current || seq !== operation.current || !next) return;
      applySelection(next);
    }, () => {
      if (mounted.current && seq === operation.current) onError(failure);
    }).finally(() => {
      if (mounted.current && seq === operation.current) {
        setPending(false);
        onPendingChange(false);
      }
    });
  };

  const choose = (value: string) => {
    const nextId = value === NO_PROJECT ? null : value;
    if (nextId === (project?.id ?? null)) return;
    run(() => window.piBrowser.projects.select(nextId), t("项目切换失败，目录可能已被移除。请重试或选择其他项目。", "The project could not be switched; its folder may have been removed. Try again or choose another project."));
  };

  const retry = () => {
    const seq = ++operation.current;
    setStatus("loading");
    onError("");
    void window.piBrowser.projects.list().then((next) => {
      if (!mounted.current || seq !== operation.current) return;
      setView(next);
      setStatus("ready");
      conversations.setDefaultProject(selectedProject(next));
    }, () => {
      if (!mounted.current || seq !== operation.current) return;
      setStatus("error");
      onError(t("项目列表读取失败，请重试。", "The project list could not be read. Try again."));
    });
  };

  // Tabbit's composer header form (matrix C-composer-project-*): the picker sits in its own strip
  // above the card, unselected as a "选择项目" entry and selected as a pill chip. Hovering the chip
  // swaps the folder icon for a clear × at its left edge (agent-panel.css overlays the button
  // there); clicking it unbinds the project (the same path as picking 不关联项目 in the menu).
  // Once the conversation has sent its first prompt (locked) both the menu and the × go away: the
  // project is fixed, and a dead unbind entry would only suggest it can still be changed.
  return (
    <>
      <SearchableSelect
        id={id}
        className={`project-switcher${project ? " has-project" : ""}`}
        forceUp
        leading={<PanelIcon name="folder" />}
        value={project?.id ?? TRIGGER_EMPTY}
        selectedLabel={pending ? t("正在选择项目…", "Choosing a project…") : locked && !project ? t("不关联项目", "No project") : project?.name ?? t("选择项目", "Choose a project")}
        options={options}
        onChange={choose}
        // No search field: the menu lists the recent projects as they are, and the trigger keeps
        // focus for arrow-key navigation (the quick model switcher's form).
        searchable={false}
        listLabel={t("项目", "Projects")}
        disabled={disabled || pending || locked}
        status={pending ? "loading" : status}
        onRetry={retry}
        emptyText={t("没有可选的项目", "No projects to choose")}
        loadingText={t("正在读取项目…", "Reading projects…")}
        note={project ? t("此目录固定到当前对话，交付物也写入这里", "This folder is pinned to the current chat, and deliverables are written here") : t("选择项目会用于之后的新对话", "The chosen project is used for new chats from now on")}
        footerLabel={t("打开文件夹…", "Open folder…")}
        onFooterSelect={() => run(() => window.piBrowser.projects.pick(), t("无法打开项目文件夹，请重试。当前对话未变更。", "The project folder could not be opened. Try again; the current chat is unchanged."))}
      />
      {project && !locked ? (
        <button
          type="button"
          className="composer-project-clear"
          title={t("取消关联项目", "Unlink project")}
          aria-label={t(`取消关联项目 ${project.name}`, `Unlink project ${project.name}`)}
          tabIndex={-1}
          disabled={disabled || pending}
          onClick={() => choose(NO_PROJECT)}
        >
          <PanelIcon name="close" />
        </button>
      ) : null}
    </>
  );
}
