// One window of the shell: the record the main process keeps per BrowserWindow, and the constants
// every window shares. The window's own lifecycle lives in index.ts; the IPC modules and the window
// helpers read the record through this type instead of reaching into ShellApp.

import type { BrowserWindow, WebContents, WebContentsView } from "electron";
import type { BrowserMenuPageAction, BrowserMenuState, OmniboxPopupState, SiteInfoPopupState, TabSummary } from "../shared/ipc";
import type { AgentProcess } from "./agent";
import type { PageElementPicker } from "./page-element-picker";
import type { PermissionPromptView } from "./permission-prompt-view";
import type { ShellTooltip } from "./shell-tooltip";
import type { StatusBubble } from "./status-bubble";
import type { TabManager } from "./tabs";
import type { TranslateBubble } from "./translate-bubble";
import type { TranslateManager } from "./translate";
import type { PluginToolbarItem } from "../shared/plugins";

/** The persistent partition every normal window's tabs share; temporary windows use their own. */
export const MAIN_PARTITION = "persist:pibrowser-main";

/** What an open toolbar menu settles with: a page it opens, a focus it restores, or nothing. */
export type BrowserMenuResult = BrowserMenuPageAction | "restore-focus" | null;

/** The window's browser menu view, created with the window and kept loaded. A menu that builds a
 * renderer process and parses the shell bundle on every click needs hundreds of milliseconds to
 * appear, and whatever happens in that window (a second press, the window losing focus) cancels a
 * menu the user never saw. One view per window makes an open a state push, a size report and a show. */
export interface BrowserMenuView {
  view: WebContentsView;
  contents: WebContents;
  /** The renderer subscribed to its state; a state pushed before that is sent when it arrives. */
  ready: boolean;
  /** Whether the view is in the window's content view. */
  attached: boolean;
  /** The state the open menu draws; null while no menu is open. */
  state: BrowserMenuState | null;
  /** The open menu's size report; null while no menu is open. */
  measure: ((height: number) => void) | null;
  /** Reports that the view itself is gone (it crashed, was destroyed or failed to load). */
  fail: ((error: Error) => void) | null;
  /** What the open menu's rows act on: the plugin commands and the active tab when it opened. */
  toolbar: PluginToolbarItem[];
  active: TabSummary | undefined;
}

export interface Shell {
  win: BrowserWindow;
  recordingTranslationShortcut?: boolean;
  tabs: TabManager;
  agent: AgentProcess;
  elementPicker?: PageElementPicker;
  /** Rail collapse is per-window state, mirrored to the renderer. */
  railCollapsed: boolean;
  /** Agent sidebar visibility (A6); the user's own switch (Cmd-\, the View menu, the toolbar button).
   * Task tabs never change it: nothing closes it for a task page and nothing reopens it afterwards. */
  panelVisible: boolean;
  /** Last native floating-window bounds, reused by the next detach in this browser session. */
  floatingBounds?: Electron.Rectangle;
  /** In-flight show/hide transition of the sidebar: the width currently applied and its timer. */
  panelAnim?: { from: number; to: number; current: number; start: number; timer: NodeJS.Timeout } | null;
  /** Native fullscreen is published only once the title and traffic-light state have been updated. */
  fullScreen: boolean;
  temporary: boolean;
  /** Session partition of the window's tabs; a window opened from it keeps the same login state. */
  partition: string;
  siteInfo?: { context: string; close(focus?: SiteInfoPopupState["focus"]): void };
  /** The permission bubble under the omnibox chip (E4), created on first use and reused per window. */
  permissionPrompt?: PermissionPromptView;
  /** The open toolbar menu; `action` runs after it is taken off the window and settles its promise. */
  browserMenu?: { close(result?: BrowserMenuResult, action?: () => Promise<unknown>): void };
  /** The menu view the open menu lives in; it outlives the menu and is replaced when it fails. */
  browserMenuView?: BrowserMenuView;
  /** The omnibox suggestions view (D4), kept per window and shown while the shell has rows for it.
   * `request` numbers the latest show or hide so a load finishing late cannot show rows the shell closed;
   * `attached` says whether the view is in the window's content view (it is attached only once loaded). */
  omniboxPopup?: { view: WebContentsView; state: OmniboxPopupState | null; request: number; attached: boolean };
  /** The background tab last opened from the address bar, and whether its view has taken the
   * native focus since that open (the shell returns it right back); see resolveOmniboxBlur. */
  backgroundOpen?: { tabId: string; bounced: boolean };
  /** The link-under-pointer bubble (main/status-bubble.ts), one per window, shown above the page views. */
  statusBubble?: StatusBubble;
  /** The page-translation bubble (main/translate-bubble.ts), one per window, shown above the page views. */
  translateBubble?: TranslateBubble;
  /** The shell tooltip (main/shell-tooltip.ts), one per window, shown above the page views. */
  tooltip?: ShellTooltip;
  /** Page translation state machine (main/translate.ts): one entry per tab, driven by the page menu. */
  translate?: TranslateManager;
  /** Identifies the latest page context menu request while its translation entry is prepared. */
  pageMenuRequest?: symbol;
  /** The canonical folder this window's native project picker just returned. `projects.create` may
   * register only this path, so the renderer cannot turn an arbitrary directory into a project cwd
   * (ADR 0016 decision 2: the renderer names projects by id, never by filesystem path). */
  pickedProjectPath?: string;
  /** The folder this window's native deliverables picker just returned; a settings save may switch
   * the deliverables directory to it even when it did not exist before. A one-time token: the next
   * successful save from this window clears it, whether or not that save carried the directory. */
  pickedWorkspaceDir?: string;
}
