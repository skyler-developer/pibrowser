import { t } from "./ui-text";
// Tabbit's 「信任此文件夹吗？」 confirmation (2.1.39.0 live CDP): a centered glass modal naming the
// picked folder before the project is registered. The safe option (Cancel) takes the initial focus.
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { cancelProjectCreation, confirmProjectCreation, projectCreationSnapshot, subscribeProjectCreation } from "./project-creation";

export function ProjectTrustDialog({ scope }: { scope: "panel" | "full" }) {
  const pending = useSyncExternalStore(subscribeProjectCreation, projectCreationSnapshot, projectCreationSnapshot);
  const dialogRef = useRef<HTMLDivElement>(null);
  const open = pending !== null;
  useEffect(() => {
    if (open) dialogRef.current?.querySelector<HTMLElement>(".project-modal-cancel")?.focus({ preventScroll: true });
  }, [open]);
  // A panel-scoped modal disappears when the sidebar is hidden mid-flow; cancel instead of leaving
  // the creation flow pending behind an invisible backdrop.
  useEffect(() => {
    if (!open || scope !== "panel") return;
    return window.piBrowser.shell.onLayoutChanged((state) => {
      if (!state.panelVisible) cancelProjectCreation();
    });
  }, [open, scope]);
  if (!pending) return null;
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelProjectCreation();
    } else if (event.key === "Tab") {
      const focusables = [...(dialogRef.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? [])];
      if (!focusables.length) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };
  return (
    <div
      className={`project-modal-backdrop ${scope}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) cancelProjectCreation();
      }}
    >
      <div className="project-modal project-trust-modal" role="dialog" aria-modal="true" aria-labelledby="project-trust-title" aria-describedby="project-trust-desc" ref={dialogRef} onKeyDown={onKeyDown}>
        <div className="project-modal-body">
          <h2 id="project-trust-title">{t("信任此文件夹吗？", "Trust this folder?")}</h2>
          <p id="project-trust-desc">{t("允许 PI 浏览器读取、编辑和运行文件。", "Allow PI Browser to read, edit, and run files.")}</p>
          <p className="project-modal-path" dir="auto">{pending.path}</p>
          {pending.error ? <p className="project-modal-error" role="alert">{pending.error}</p> : null}
        </div>
        <div className="project-modal-actions">
          <button type="button" className="project-modal-cancel" disabled={pending.busy} onClick={cancelProjectCreation}>
            {t("取消", "Cancel")}
          </button>
          <button type="button" className="project-modal-confirm" disabled={pending.busy} onClick={() => void confirmProjectCreation()}>
            {pending.busy ? t("正在创建…", "Creating…") : t("信任文件夹", "Trust folder")}
          </button>
        </div>
      </div>
    </div>
  );
}
