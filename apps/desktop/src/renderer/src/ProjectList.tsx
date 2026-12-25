import { t } from "./ui-text";
import { useEffect, useRef, useState } from "react";
import type { ProjectsView } from "../../shared/ipc";
import { PanelIcon } from "./PanelIcon";
import { requestProjectCreation } from "./project-creation";

/** The sidebar's project view (Tabbit's top-level 项目 entry): recent project folders, the one
 * selected for the next new chat, and a way to open another folder. Main owns directories and
 * persistence; this component only displays the view and forwards selects. */
export function ProjectList() {
  const [view, setView] = useState<ProjectsView | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [retrySeq, setRetrySeq] = useState(0);
  const mounted = useRef(true);
  const request = useRef(0);
  const openRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    let changed = false;
    const seq = ++request.current;
    const off = window.piBrowser.projects.onChanged((next) => {
      changed = true;
      if (!cancelled && mounted.current) {
        setView(next);
        setStatus("ready");
        setPending(null);
        setError("");
      }
    });
    void window.piBrowser.projects.list().then((next) => {
      if (cancelled || !mounted.current || changed || seq !== request.current) return;
      setView(next);
      setStatus("ready");
    }, () => {
      if (cancelled || !mounted.current || changed || seq !== request.current) return;
      setStatus("error");
      setError(t("项目列表读取失败，请重试。", "The project list could not be read. Try again."));
    });
    return () => {
      cancelled = true;
      mounted.current = false;
      off();
    };
  }, [retrySeq]);

  const reload = () => {
    if (status === "loading" || pending) return;
    setError("");
    setStatus("loading");
    setRetrySeq((seq) => seq + 1);
  };

  const select = (id: string | null, restoreFocus = false) => {
    if (pending) return;
    const seq = ++request.current;
    setPending(id ?? "__unlink__");
    setError("");
    void window.piBrowser.projects.select(id).then((next) => {
      if (!mounted.current || seq !== request.current) return;
      setView(next);
      setStatus("ready");
      // The 不关联项目 button unmounts with the selection; keyboard focus moves to the folder action.
      if (id === null && restoreFocus) requestAnimationFrame(() => openRef.current?.focus({ preventScroll: true }));
    }, () => {
      if (!mounted.current || seq !== request.current) return;
      setError(t("项目切换失败，目录可能已被移除。请重试或选择其他项目。", "The project could not be switched; its folder may have been removed. Try again or choose another project."));
    }).finally(() => {
      if (mounted.current && seq === request.current) setPending(null);
    });
  };

  const create = () => {
    if (pending) return;
    const seq = ++request.current;
    setPending("__create__");
    setError("");
    void requestProjectCreation().then((next) => {
      if (!mounted.current || seq !== request.current) return;
      if (next) {
        setView(next);
        setStatus("ready");
      }
    }, () => {
      if (!mounted.current || seq !== request.current) return;
      setError(t("无法创建项目，请重试。当前对话未变更。", "The project could not be created. Try again; the current chat is unchanged."));
    }).finally(() => {
      if (mounted.current && seq === request.current) setPending(null);
    });
  };

  const openManager = () => {
    if (pending) return;
    void window.piBrowser.projects.openManager().catch(() => {
      if (mounted.current) setError(t("无法打开项目管理，请重试。", "The project manager could not be opened. Try again."));
    });
  };

  const statusText = pending === "__create__"
    ? t("正在创建项目…", "Creating a project…")
    : pending
      ? t("正在切换项目…", "Switching project…")
      : status === "loading"
        ? t("正在读取项目…", "Reading projects…")
        : error || t(`${view?.projects.length ?? 0} 个项目`, `${view?.projects.length ?? 0} projects`);

  return (
    <div className="project-view">
      <p className="history-live" role="status" aria-atomic="true">{statusText}</p>
      {error && status !== "error" ? (
        <div className="history-error-row"><p className="history-error" role="alert">{error}</p></div>
      ) : null}
      {status === "loading" ? <div className="history-empty">{t("正在读取项目…", "Reading projects…")}</div> : null}
      {status === "error" ? (
        <div className="history-empty">
          <p>{error || t("项目列表读取失败。", "The project list could not be read.")}</p>
          <button type="button" className="chip" onClick={reload}>{t("重试", "Try again")}</button>
        </div>
      ) : null}
      {status === "ready" && view ? (
        <>
          <h2 className="project-group-title">{t("最近项目", "Recent projects")}</h2>
          {view.projects.length === 0 ? (
            <div className="history-empty">{t("还没有项目。创建项目后，它会出现在这里。", "No projects yet. Create a project and it will appear here.")}</div>
          ) : (
            <ul className="project-list">
              {view.projects.map((project) => {
                const selected = view.selectedProjectId === project.id;
                return (
                  <li key={project.id}>
                    <button
                      type="button"
                      className={`project-row${selected ? " selected" : ""}`}
                      data-tooltip-overflow={`${project.name}\n${project.path}`}
                      aria-label={t(`${project.name}，${project.path}${selected ? "，已选择" : ""}`, `${project.name}, ${project.path}${selected ? ", selected" : ""}`)}
                      aria-pressed={selected}
                      disabled={pending !== null}
                      onClick={() => { if (!selected) select(project.id); }}
                    >
                      <PanelIcon name={selected ? "check" : "folder"} />
                      <span className="project-row-text">
                        <span className="project-row-name" data-tooltip-label>{project.name}</span>
                        <span className="project-row-path" data-tooltip-label>{project.path}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {view.selectedProjectId ? (
            <button type="button" className="project-action" disabled={pending !== null} onClick={(event) => select(null, event.detail === 0)}>
              <PanelIcon name="close" />
              <span>{t("不关联项目", "No project")}</span>
            </button>
          ) : null}
          <button type="button" className="project-action" disabled={pending !== null} onClick={openManager}>
            <PanelIcon name="settings2" />
            <span>{t("管理项目", "Manage projects")}</span>
          </button>
          <button ref={openRef} type="button" className="project-action" disabled={pending !== null} onClick={create}>
            <PanelIcon name="folderPlus" />
            <span>{t("创建项目", "Create project")}</span>
          </button>
          <p className="project-note">{t("选择的项目会用于之后的新对话。", "The selected project is used for new chats from now on.")}</p>
        </>
      ) : null}
    </div>
  );
}
