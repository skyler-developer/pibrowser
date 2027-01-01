import type { TabsApi, AgentApi, AuthApi, BookmarksApi, BrowserHistoryApi, ChromeExtensionsApi, ChromeImportApi, DownloadsApi, FloatingPanelApi, HistoryApi, OmniboxApi, OmniboxPopupApi, PermissionPopupApi, PermissionsApi, ProjectsApi, SettingsApi, ShellApi, ShellTooltipApi, StatusBubbleApi, TranslateBubbleApi } from "../../shared/ipc";

import type { PluginsApi } from "../../shared/plugins";
import type { ScheduledTasksApi } from "../../shared/scheduled-tasks";
import type { AreaCaptureApi, BrowserMenuPopupApi } from "../../shared/ipc";
import type { UiLanguage } from "../../shared/ui-language";
import type { TranslationApi } from "../../shared/translation";
import type { CompanionSettingsApi } from "../../shared/companion";

declare global {
  interface Window {
    piBrowserAreaCapture?: AreaCaptureApi;
    piBrowserBrowserMenu?: BrowserMenuPopupApi;
    piBrowserSiteInfo?: { close(focusAddress?: boolean): void };
    piBrowserOmniboxPopup?: OmniboxPopupApi;
    piBrowserStatusBubble?: StatusBubbleApi;
    piBrowserShellTooltip?: ShellTooltipApi;
    piBrowserTranslateBubble?: TranslateBubbleApi;
    piBrowserPermissionPopup?: PermissionPopupApi;
    piBrowserFloatingPanel?: FloatingPanelApi;
    /** The language the UI is shown in, the browser's own (shared/ui-language.ts). */
    piBrowserUiLanguage: UiLanguage;
    piBrowser: {
      tabs: TabsApi;
      omnibox: OmniboxApi;
      agent: AgentApi;
      history: HistoryApi;
      browserHistory: BrowserHistoryApi;
      bookmarks: BookmarksApi;
      downloads: DownloadsApi;
      permissions: PermissionsApi;
      auth: AuthApi;
      settings: SettingsApi;
      companion: CompanionSettingsApi;
      projects: ProjectsApi;
      scheduledTasks: ScheduledTasksApi;
      shell: ShellApi;
      plugins: PluginsApi;
      chromeExtensions: ChromeExtensionsApi;
      chromeImport: ChromeImportApi;
      translation: TranslationApi;
    };
  }
}

export {};
