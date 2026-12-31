import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { BrowserMenuAction, BrowserMenuPopupApi, BrowserMenuState } from "../../shared/ipc";
import { ChromeExtensionActions } from "./ChromeExtensions";
import { PanelIcon, type PanelIconName } from "./PanelIcon";
import { t } from "./ui-text";
import { platformShortcuts } from "../../shared/shortcuts";

export function BrowserMenu({ api }: { api: BrowserMenuPopupApi }) {
  // The view outlives the menu: null empties it between opens, so every open starts from a fresh list.
  const [state, setState] = useState<BrowserMenuState | null>(null);
  useEffect(() => {
    const off = api.onState(setState);
    api.ready();
    return off;
  }, [api]);
  return state ? <BrowserMenuList key={state.visit} api={api} state={state} /> : null;
}

function BrowserMenuList({ api, state }: { api: BrowserMenuPopupApi; state: BrowserMenuState }) {
  const [extensionsOpen, setExtensionsOpen] = useState(false);
  /** Set while the menu was opened by a click: the focused first row shows no ring until a key moves the focus. */
  const [pointerOpen, setPointerOpen] = useState(state.pointerOpen);
  const surface = useRef<HTMLDivElement>(null);
  const extensionsTrigger = useRef<HTMLButtonElement>(null);
  const previousPanel = useRef(false);
  const activating = useRef(false);
  const shortcuts = state.mac ? { plain: "⌘", shift: "⇧⌘" } : { plain: "Ctrl+", shift: "Ctrl+Shift+" };
  const pageShortcuts = platformShortcuts(state.mac);

  useLayoutEffect(() => {
    const element = surface.current;
    if (!element) return;
    const measure = () => api.resize(element.getBoundingClientRect().height);
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !element.contains(event.target)) api.close(true);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    document.addEventListener("pointerdown", outside);
    measure();
    return () => {
      observer.disconnect();
      document.removeEventListener("pointerdown", outside);
    };
  }, [api]);

  useLayoutEffect(() => {
    if (!extensionsOpen && previousPanel.current) extensionsTrigger.current?.focus();
    else {
      const items = surface.current?.querySelectorAll<HTMLButtonElement>("button[role^=menuitem]:not(:disabled)");
      const index = extensionsOpen || !state.focusLast ? 0 : (items?.length ?? 1) - 1;
      items?.item(index)?.focus();
    }
    previousPanel.current = extensionsOpen;
  }, [extensionsOpen, state.focusLast]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    // From the first navigation key on, the ring marks the keyboard position again.
    if (["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) setPointerOpen(false);
    if (event.key === "Escape" || (event.key === "ArrowLeft" && extensionsOpen)) {
      event.preventDefault();
      if (extensionsOpen) setExtensionsOpen(false);
      else api.close(true);
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      api.close(true);
      return;
    }
    if (!extensionsOpen && event.key === "ArrowRight" && document.activeElement === extensionsTrigger.current) {
      event.preventDefault();
      setExtensionsOpen(true);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!event.repeat && event.target instanceof HTMLButtonElement) event.target.click();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button[role^=menuitem]:not(:disabled)"));
    const current = items.findIndex((item) => item === document.activeElement);
    let next: number;
    switch (event.key) {
      case "Home": next = 0; break;
      case "End": next = items.length - 1; break;
      case "ArrowDown": next = (current + 1) % items.length; break;
      default: next = current <= 0 ? items.length - 1 : current - 1;
    }
    items[next]?.focus();
  };

  const select = (action: BrowserMenuAction | number) => {
    if (activating.current) return;
    activating.current = true;
    void api.select(action).catch(() => api.close(true));
  };
  const item = (action: BrowserMenuAction, icon: PanelIconName, label: string, shortcut?: string, description?: string) => (
    <button className="browser-menu-row" type="button" role="menuitem" tabIndex={-1} data-menu-action={action} aria-description={description} title={description} onClick={() => select(action)}>
      <PanelIcon name={icon} /><span className="browser-menu-label">{label}</span>
      {shortcut ? <span className="browser-menu-shortcut" aria-hidden="true">{shortcut}</span> : null}
    </button>
  );
  const extensions = state.extensions;

  return (
    <div className="browser-menu" ref={surface} role="menu" aria-label={extensionsOpen ? t("扩展", "Extensions") : t("浏览器菜单", "Browser menu")} data-pointer-open={pointerOpen ? "" : undefined}
      style={{ maxHeight: state.maxHeight }} onKeyDown={onKeyDown}>
      {extensionsOpen && extensions ? <>
        <button className="browser-menu-row" type="button" role="menuitem" tabIndex={-1} data-menu-action="back" onClick={() => setExtensionsOpen(false)}>
          <PanelIcon name="back" /><span className="browser-menu-label">{t("返回浏览器菜单", "Back to browser menu")}</span>
        </button>
        <div className="browser-menu-divider" role="separator" />
        <ChromeExtensionActions {...extensions} onActivate={() => api.close(true)} />
        <div className="browser-menu-divider" role="separator" />
        {item("manage-extensions", "puzzle", t("管理 Chrome 扩展", "Manage Chrome extensions"))}
      </> : <>
        {item("new-tab", "new", t("新建标签页", "New tab"), shortcuts.plain + "T")}
        {item("new-window", "window", t("新建窗口", "New window"), shortcuts.plain + "N")}
        {item("temporary-window", "windows", t("新建临时窗口", "New temporary window"), shortcuts.shift + "N",
          t("关闭后不保留登录状态", "Logins are not kept after it closes"))}
        <div className="browser-menu-divider" role="separator" />
        {item("history", "history", t("历史记录", "History"), pageShortcuts.history.text)}
        {item("downloads", "download", t("下载记录", "Downloads"), pageShortcuts.downloads.text)}
        {extensions ? <button ref={extensionsTrigger} className="browser-menu-row" type="button" role="menuitem" tabIndex={-1} data-menu-action="extensions"
          onClick={() => setExtensionsOpen(true)}>
          <PanelIcon name="puzzle" /><span className="browser-menu-label">{t("扩展", "Extensions")}</span><PanelIcon name="right" />
        </button> : null}
        <button className="browser-menu-row" type="button" role="menuitemcheckbox" aria-checked={state.bookmarksBar} tabIndex={-1} data-menu-action="bookmarks-bar"
          onClick={() => select("bookmarks-bar")}>
          <PanelIcon name="bookmark" /><span className="browser-menu-label">{t("显示书签栏", "Show bookmarks bar")}</span>
          {state.bookmarksBar ? <PanelIcon name="check" /> : null}
          <span className="browser-menu-shortcut" aria-hidden="true">{shortcuts.shift}B</span>
        </button>
        {state.pluginCommands.length > 0 ? <>
          <div className="browser-menu-divider" role="separator" />
          {state.pluginCommands.map(({ label, enabled }, index) => (
            <button className="browser-menu-row plugin-toolbar" key={index} type="button" role="menuitem" tabIndex={-1} disabled={!enabled} onClick={() => select(index)}>
              <PanelIcon name="summary" /><span className="browser-menu-label" title={label}>{label}</span>
            </button>
          ))}
        </> : null}
        <div className="browser-menu-divider" role="separator" />
        {state.canFindInPage ? item("find", "search", t("在页面中查找", "Find in page"), shortcuts.plain + "F") : null}
        {item("settings", "settings", t("设置", "Settings"), shortcuts.plain + ",")}
      </>}
    </div>
  );
}
