import { t } from "./ui-text";
// Project selection for the Agent composer. Main owns directories and persistence; this component
// only chooses ids and binds the returned project to an empty or new conversation.

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ProjectRef, ProjectsView } from "../../shared/ipc";
import { conversations } from "./conversations";
import { PanelIcon } from "./PanelIcon";
import { SearchableSelect, type SearchableOption, type SearchableSelectHandle } from "./SearchableSelect";
import { requestProjectCreation } from "./project-creation";

const NO_PROJECT = "__no_project__";
/** Trigger value when no project is bound: deliberately not among the options, so the trigger falls
 * back to `selectedLabel` ("选择项目", Tabbit's unselected header) — the menu is the recent list only,
 * like Tabbit 2.1.39.0, which clears through the chip's × and offers no unbind row. */
const TRIGGER_EMPTY = "__trigger_empty__";

function selectedProject(view: ProjectsView): ProjectRef | null {
  const project = view.projects.find((entry) => entry.id === view.selectedProjectId);
  return project ? { id: project.id, name: project.name, path: project.path } : null;
}

export function ProjectPicker({ project, disabled, locked, surface = "sidebar", onSelected, onPendingChange, onError }: {
  /** Project fixed to the conversation currently on screen. */
  project: ProjectRef | null;
  disabled: boolean;
  /** True once the conversation's first prompt has been sent: its project is fixed to what that
   * send carried, so neither the menu nor the unbind button can change it. */
  locked: boolean;
  /** Which composer hosts the picker: the new-tab card offers three recent projects inline, the
   * sidebar two (Tabbit slices its 最近项目 chips by surface). */
  surface?: "sidebar" | "newTab";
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
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const focusTriggerOnSettle = useRef(false);
  const mounted = useRef(true);
  const operation = useRef(0);
  const selectRef = useRef<SearchableSelectHandle>(null);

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

  const options = useMemo<SearchableOption[]>(() => [...(view?.projects ?? []).map((entry) => ({
    // Single-line rows (Tabbit 2.1.39.0 dialog): the path never renders, but stays in the search
    // text so typing a directory still finds the project.
    value: entry.id,
    label: entry.name,
    icon: <PanelIcon name="folder" />,
    keywords: entry.path,
    section: t("最近项目", "Recent projects"),
  }))], [view]);

  // Tabbit's inline 最近项目 chips: shown while no project is bound and nothing is in flight. How
  // many fit is a width question (the container query in agent-panel.css), not a count here.
  const recommendations = useMemo(
    () => (!project && !locked && !pending && status === "ready" ? (view?.projects ?? []).slice(0, surface === "newTab" ? 3 : 2) : []),
    [view, project, locked, pending, status, surface],
  );

  // A cancelled creation hands focus back to the trigger once the flow has settled and the trigger
  // re-enabled: focusing a disabled trigger is a no-op, so the hand-back waits for that state.
  useEffect(() => {
    if (pending || !focusTriggerOnSettle.current) return;
    focusTriggerOnSettle.current = false;
    selectRef.current?.focusTrigger();
  }, [pending]);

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

  // Tabbit 2.2.29.0's 创建项目 row (live CDP 2026-12-30): the dialog stays open behind the native
  // folder picker and the 信任此文件夹吗？ confirmation, and closes when the flow ends — cancelled
  // or registered. A picker failure keeps it open with its own 无法选择项目目录 line.
  const create = () => {
    if (pending || creating) return;
    const seq = ++operation.current;
    setCreating(true);
    setPending(true);
    onPendingChange(true);
    setCreateError("");
    onError("");
    void requestProjectCreation().then((next) => {
      if (!mounted.current || seq !== operation.current) return;
      // The dialog closes as the flow ends, so the focus origin it captured (the search field) is
      // already gone by the time the shared flow tries to hand focus back.
      selectRef.current?.close(false);
      if (next) applySelection(next);
      else focusTriggerOnSettle.current = true;
    }, () => {
      if (!mounted.current || seq !== operation.current) return;
      setCreateError(t("无法选择项目目录", "The project folder could not be chosen."));
    }).finally(() => {
      if (mounted.current && seq === operation.current) {
        setCreating(false);
        setPending(false);
        onPendingChange(false);
      }
    });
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

  // Tabbit 2.2.29.0's composer task bar (live CDP 2026-12-30): the picker is the input card's top
  // row, unselected as a "选择项目" pill and selected as the same pill in the accent color, with the
  // most recent projects as inline chips while nothing is bound. Hovering the pill swaps the folder
  // icon for a clear × at its left edge (agent-panel.css overlays the button there); clicking it
  // unbinds the project, and the × is tab-reachable because the menu offers no unbind row. The
  // menu's footer offers 管理项目 (opens the 我的项目 page in a new foreground tab right after the
  // current one, like Tabbit's `target="_blank"` link, and closes the menu) and 创建项目 (folder
  // picker + trust confirmation behind the still-open menu), matching Tabbit's two rows. Once the
  // conversation has sent its first prompt (locked) the menu, the × and the chips go away: the
  // project is fixed, and a dead unbind entry would only suggest it can still be changed.
  return (
    <>
      <span className={`project-chip${project ? " has-project" : ""}`}>
        <SearchableSelect
          ref={selectRef}
          id={id}
          className={`project-switcher${project ? " has-project" : ""}`}
          leading={<PanelIcon name="folder" />}
          // The chip already shows the project name (or 选择项目): no hover or focus tooltip on the
          // trigger itself (2026-12-28 user request). The clear × keeps its own 清除选择 name and
          // tooltip, which is what the interaction guidelines ask of it.
          triggerTooltip={false}
          value={project?.id ?? TRIGGER_EMPTY}
          selectedLabel={pending ? t("正在选择项目…", "Choosing a project…") : locked && !project ? t("不关联项目", "No project") : project?.name ?? t("选择项目", "Choose a project")}
          options={options}
          onChange={choose}
          onOpen={() => setCreateError("")}
          pinned={creating}
          alert={createError}
          // Tabbit 2.2.29.0 (live CDP 2026-12-30): 最近项目 sits above the 192px scroll box, so it stays
          // put while the list scrolls and still shows above 暂无最近项目 / 没有找到匹配的项目.
          pinnedSectionLabel={t("最近项目", "Recent projects")}
          searchClearable
          // The menu opens below the chip with a 搜索项目 pill; placement flips up on the sidebar
          // where the card hugs the panel bottom (SearchableSelect's own flip check).
          searchable
          highlightOnOpen={false}
          searchPlaceholder={t("搜索项目", "Search projects")}
          listLabel={t("项目", "Projects")}
          disabled={disabled || pending || locked}
          // 创建项目 keeps the dialog behind the native folder picker and the trust confirmation with
          // its list still on screen (Tabbit 2.2.29.0): swapping the body for the loading state here
          // would unmount the focused search field and dismiss the dialog mid-flow.
          status={pending && !creating ? "loading" : status}
          onRetry={retry}
          emptyText={t("暂无最近项目", "No recent projects")}
          emptyQueryText={t("没有找到匹配的项目", "No matching projects")}
          loadingText={t("正在读取项目…", "Reading projects…")}
          footerActions={[
            {
              label: t("管理项目", "Manage projects"),
              icon: <PanelIcon name="settings2" />,
              onSelect: () => {
                void window.piBrowser.projects.openManager().catch(() => onError(t("无法打开项目管理，请重试。", "The project manager could not be opened. Try again.")));
              },
            },
            // Tabbit keeps the dialog open behind the folder picker and the trust confirmation.
            { label: t("创建项目", "Create project"), icon: <PanelIcon name="folderPlus" />, keepOpen: true, onSelect: create },
          ]}
        />
        {project && !locked ? (
          <button
            type="button"
            className="composer-project-clear"
            aria-label={t("清除选择", "Clear selection")}
            title={t("清除选择", "Clear selection")}
            disabled={disabled || pending}
            onClick={() => choose(NO_PROJECT)}
          >
            <PanelIcon name="close" />
          </button>
        ) : null}
      </span>
      {recommendations.length ? (
        <span className="project-recommendations" role="group" aria-label={t("最近项目", "Recent projects")}>
          {recommendations.map((entry) => (
            <button key={entry.id} type="button" className="project-candidate" title={entry.path} disabled={disabled || pending} onClick={() => choose(entry.id)}>
              <PanelIcon name="folder" />
              <span>{entry.name}</span>
            </button>
          ))}
        </span>
      ) : null}
    </>
  );
}
