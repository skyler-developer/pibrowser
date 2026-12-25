import type { ProductUiPlugin } from "@pibrowser/plugin-sdk";
import { createElement } from "react";
import { tabGroupsPlugin } from "@pibrowser/plugin-tab-groups";
import { topTabsPlugin } from "@pibrowser/plugin-top-tabs";
import { verticalTabsPlugin } from "@pibrowser/plugin-vertical-tabs";
import "@pibrowser/plugin-tab-groups/styles.css";
import "@pibrowser/plugin-top-tabs/styles.css";
import "@pibrowser/plugin-vertical-tabs/styles.css";
import { ScheduledTasksPage } from "../ScheduledTasksPage";
import { TranslationPage } from "../TranslationPage";
import { t } from "../ui-text";
import type { PageContextActionContribution, WorkbenchPageContribution } from "../product-plugin-host/ProductUi";
import { isDevelopmentPage } from "../../../shared/address";
import { PageElementAction } from "./PageElementAction";

/** Explicit allowlist of PI 浏览器-bundled plugins; installed plugins do not enter this registry. */
export const productPlugins: readonly ProductUiPlugin[] = [topTabsPlugin, verticalTabsPlugin, tabGroupsPlugin];

export const pageContextActions: readonly PageContextActionContribution[] = [{
  id: "page-element-picker",
  matches: isDevelopmentPage,
  View: (props) => createElement(PageElementAction, { ...props, api: window.piBrowser.shell }),
}];

export const workbenchPages: readonly WorkbenchPageContribution[] = [{
  page: "scheduled-tasks",
  label: t("定时任务", "Scheduled tasks"),
  icon: "clock",
  open: () => window.piBrowser.scheduledTasks.open(),
  View: (props) => createElement(ScheduledTasksPage, { ...props, api: window.piBrowser.scheduledTasks }),
}, {
  page: "translation",
  aliases: ["quick-translate"],
  workspaceNavigation: false,
  View: ({ tabId, visible, url }) => createElement(TranslationPage, { tabId, visible, url, api: window.piBrowser.translation }),
}];
