// The site-info panel the address bar's site button opens: a modal within the panel box, drawn by
// the shell's own view because the page view beside it is native.

import { useLayoutEffect, useRef } from "react";
import { t } from "./ui-text";
import { Icon } from "./address-bar-icons";

export function SiteInfoPanel({ host, secure, onClose }: { host: string; secure: boolean; onClose(focusAddress?: boolean): void }) {
  const panel = useRef<HTMLElement>(null);
  // Focus the dialog for keyboard input and announcement, not the close button on open.
  useLayoutEffect(() => { panel.current?.focus({ preventScroll: true }); }, []);
  return (
    <section
      ref={panel}
      className="site-panel"
      role="dialog"
      aria-labelledby="site-info-host"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== "Tab" || event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return;
        if (!event.shiftKey && event.target === event.currentTarget) return;
        event.preventDefault();
        onClose(!event.shiftKey);
      }}
    >
      <header>
        <strong id="site-info-host" title={host}>{host}</strong>
        <button type="button" className="nav" aria-label={t("关闭站点信息", "Close site info")} onClick={() => onClose()}><Icon name="close" /></button>
      </header>
      <p className={secure ? "ok" : "warn"}>{secure ? t("连接安全", "Connection is secure") : t("此页面不安全（不是 HTTPS）", "This page is not secure (not HTTPS)")}</p>
      <hr />
      <button type="button" disabled title={t("随书签批次提供", "Provided with the bookmarks batch")}>{t("网站设置", "Site settings")}</button>
      <button type="button" disabled title={t("随权限批次提供", "Provided with the permissions batch")}>{t("Cookie 与网站数据", "Cookies and site data")}</button>
    </section>
  );
}
