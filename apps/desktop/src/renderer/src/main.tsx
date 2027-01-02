import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./app.css";
import "./agent-panel.css";
import { App } from "./App";
import { AreaCaptureView } from "./AreaCaptureView";
import { BrowserMenu } from "./BrowserMenu";
import { SiteInfoPanel } from "./address-bar-site-info";
import { OmniboxSuggestions } from "./address-bar-suggestions";
import { PermissionPromptView } from "./PermissionPromptView";
import { ShellTooltipView } from "./ShellTooltipView";
import { StatusBubble } from "./StatusBubble";
import { TranslateBubble } from "./TranslateBubble";
import { FloatingAgentPanel } from "./FloatingAgentPanel";
import { pageContextActions, productPlugins, workbenchPages } from "./product-plugins";
import { uiDirection } from "../../shared/ui-language";

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
document.documentElement.lang = window.piBrowserUiLanguage;
document.documentElement.dir = uiDirection(window.piBrowserUiLanguage);
const areaCapture = window.piBrowserAreaCapture;
const siteInfo = window.piBrowserSiteInfo;
const browserMenu = window.piBrowserBrowserMenu;
const omniboxPopup = window.piBrowserOmniboxPopup;
const statusBubble = window.piBrowserStatusBubble;
const shellTooltip = window.piBrowserShellTooltip;
const translateBubble = window.piBrowserTranslateBubble;
const permissionPopup = window.piBrowserPermissionPopup;
const floatingPanel = window.piBrowserFloatingPanel;
const params = new URLSearchParams(window.location.search);
if (browserMenu) document.body.classList.add("browser-menu-view");
// The status bubble is painted over the page, so its view must stay transparent wherever the bubble is not.
if (statusBubble) document.body.classList.add("status-bubble-view");
// Same for the translate bubble's card.
if (translateBubble) document.body.classList.add("translate-bubble-view");
// Same for the shell tooltip, whose view shows only the tooltip and its shadow.
if (shellTooltip) document.body.classList.add("shell-tooltip-view");
// And for the permission bubble, whose view shows only the bubble's card.
if (permissionPopup) document.body.classList.add("permission-popup-view");
if (floatingPanel) document.body.classList.add("agent-floating-view");
createRoot(root).render(
  <StrictMode>
    {areaCapture ? <AreaCaptureView api={areaCapture} />
      : siteInfo ? <SiteInfoPanel host={params.get("host") ?? ""} secure={params.get("secure") === "true"} onClose={siteInfo.close} />
      : browserMenu ? <BrowserMenu api={browserMenu} />
      : omniboxPopup ? <OmniboxSuggestions />
      : statusBubble ? <StatusBubble />
      : shellTooltip ? <ShellTooltipView />
      : translateBubble ? <TranslateBubble />
      : permissionPopup ? <PermissionPromptView />
      : floatingPanel ? <FloatingAgentPanel api={floatingPanel} workbenchPages={workbenchPages} pageContextActions={pageContextActions} />
      : <App productPlugins={productPlugins} workbenchPages={workbenchPages} pageContextActions={pageContextActions} />}
  </StrictMode>,
);
