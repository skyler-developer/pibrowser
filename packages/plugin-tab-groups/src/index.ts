import { t, type ProductUiPlugin } from "@pibrowser/plugin-sdk";
import { GroupedTabs } from "./GroupedTabs.js";

export const tabGroupsPlugin = {
  id: "pibrowser.tab-groups",
  optional: (language) => ({ label: t(language, "标签页分组", "Tab Groups"), description: t(language, "使用分组视图替换横向和竖向标签栏", "Replace the horizontal and vertical tab strips with grouped views") }),
  ui: [
    { region: "window.topTabs", View: GroupedTabs },
    { region: "window.verticalTabs", View: GroupedTabs },
  ],
} satisfies ProductUiPlugin;
