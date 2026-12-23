import { t } from "./ui-text";
import { useEffect, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";

/** The first-launch offer to import from Chrome: a modal over the new-tab surface with one way
 * forward (open settings on the import section) and a safe way out. Shown once per profile. */
export function ImportPrompt({ onImport, onDismiss }: { onImport: () => void; onDismiss: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // The forward action is safe, so it takes the initial focus; the shell behind has none to return to.
    dialogRef.current?.querySelector<HTMLElement>(".settings-button.primary")?.focus({ preventScroll: true });
  }, []);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onDismiss();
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
    <div className="settings-modal-backdrop">
      <div className="settings-modal settings-import-prompt" role="dialog" aria-modal="true" aria-labelledby="import-prompt-title" aria-describedby="import-prompt-body" ref={dialogRef} onKeyDown={onKeyDown}>
        <div className="settings-modal-head">
          <h4 id="import-prompt-title">{t("从 Chrome 导入", "Import from Chrome")}</h4>
        </div>
        <div className="settings-modal-body">
          <p id="import-prompt-body" className="settings-status-line">
            {t("检测到本机安装了 Chrome。可以把它的书签、历史记录、扩展和登录状态导入 PI 浏览器；Chrome 的数据不会被修改，密码不在导入范围内。", "Chrome is installed on this computer. You can import its bookmarks, history, extensions and logins into PI Browser; Chrome's data is not changed and passwords are not imported.")}</p>
        </div>
        <div className="settings-modal-foot">
          <button type="button" className="settings-button" onClick={onDismiss}>{t("暂不", "Not now")}</button>
          <button type="button" className="settings-button primary" onClick={onImport}>{t("去导入…", "Import…")}</button>
        </div>
      </div>
    </div>
  );
}
