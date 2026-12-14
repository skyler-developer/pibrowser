import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./app.css";
import "./agent-panel.css";
import { App } from "./App";
import { SiteInfoPanel, OmniboxSuggestions } from "./AddressBar";
import { StatusBubble } from "./StatusBubble";
import { TranslateBubble } from "./TranslateBubble";
import { productPlugins } from "./product-plugins";

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
const siteInfo = window.piBrowserSiteInfo;
const omniboxPopup = window.piBrowserOmniboxPopup;
const statusBubble = window.piBrowserStatusBubble;
const translateBubble = window.piBrowserTranslateBubble;
const params = new URLSearchParams(window.location.search);
// The status bubble is painted over the page, so its view must stay transparent wherever the bubble is not.
if (statusBubble) document.body.classList.add("status-bubble-view");
// Same for the translate bubble's card.
if (translateBubble) document.body.classList.add("translate-bubble-view");
createRoot(root).render(
  <StrictMode>
    {siteInfo ? <SiteInfoPanel host={params.get("host") ?? ""} secure={params.get("secure") === "true"} onClose={siteInfo.close} />
      : omniboxPopup ? <OmniboxSuggestions />
      : statusBubble ? <StatusBubble />
      : translateBubble ? <TranslateBubble />
      : <App productPlugins={productPlugins} />}
  </StrictMode>,
);
