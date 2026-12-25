import { useEffect, useRef } from "react";
import type { ShellApi } from "../../../shared/ipc";
import { PanelIcon } from "../PanelIcon";
import type { PageContextActionProps } from "../product-plugin-host/ProductUi";
import { t } from "../ui-text";

type PickerApi = Pick<ShellApi, "pickPageElement" | "cancelPageElementPick">;

export function PageElementAction({ api, tab, active, begin, finish, reportError }: PageContextActionProps & { api: PickerApi }) {
  const pending = useRef<string>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => () => {
    if (pending.current) api.cancelPageElementPick(pending.current);
    pending.current = null;
  }, [api]);

  useEffect(() => {
    if (!active) return;
    const outside = (event: PointerEvent) => {
      if (button.current && event.composedPath().includes(button.current)) return;
      if (pending.current) api.cancelPageElementPick(pending.current);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || !pending.current) return;
      event.preventDefault();
      event.stopPropagation();
      api.cancelPageElementPick(pending.current, true);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [active, api]);

  async function toggle() {
    if (pending.current) { api.cancelPageElementPick(pending.current, true); return; }
    if (!begin(t("点击网页元素 · Esc 取消", "Click an element · Esc to cancel"))) return;
    const requestId = crypto.randomUUID();
    pending.current = requestId;
    try {
      const result = await api.pickPageElement(tab.id, requestId);
      if (pending.current !== requestId) return;
      const reference = result.kind === "element" ? result.reference : undefined;
      finish(reference, result.kind !== "cancelled" || result.restoreFocus);
      if (result.kind !== "unavailable") return;
    } catch {
      if (pending.current !== requestId) return;
      finish(undefined, true);
    } finally {
      if (pending.current === requestId) pending.current = null;
    }
    reportError(t("暂时无法点选元素。请等待页面加载完成后重试。", "Element picking is unavailable. Wait for the page to load and try again."));
  }

  return (
    <button type="button" ref={button} className="agent-page-action" data-page-element-picker
      aria-label={t("点选元素", "Pick an element")} aria-pressed={active}
      aria-description={active ? t("Tab 移动焦点，Enter 或空格确认，上下方向键调整范围。", "Tab moves focus, Enter or Space confirms, and the up and down arrows adjust the selection.") : undefined}
      title={active ? t("取消点选元素", "Cancel element picking") : t("点选元素", "Pick an element")}
      onMouseDown={(event) => event.preventDefault()} onClick={() => void toggle()}>
      <PanelIcon name="element" />
    </button>
  );
}
