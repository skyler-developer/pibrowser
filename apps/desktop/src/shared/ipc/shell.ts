// Shapes shared by the main process, the preload and the renderer (the shell's own IPC).
// Agent event shapes come from the agent package as types only.

import type { ProductMenuItem, ProductMenuRequest } from "@pibrowser/plugin-sdk";
import type { NavigateDisposition, TabLayout } from "./tabs";
import type { OmniboxPopupState } from "./omnibox";
import type { PageElementReference, PromptImage, SequencedAgentEvent } from "./agent";
import type { ReplaySaveResult } from "./conversations";

/** How the status bubble sits against the window edge: docked, slid down with every corner rounded,
 * or slid fully below the page area (shown as nothing). */
export type StatusBubbleStyle = "standard" | "floating" | "bottom";

/** The widths (CSS px) the status bubble may take: unexpanded and after the hover expansion. */
export interface StatusBubbleLimits {
  standard: number;
  max: number;
}

/** Space (CSS px) around the tooltip inside its native view, for the drop shadow. */
export const SHELL_TOOLTIP_MARGIN = 28;

/** Space on the side facing the described element: enough for the arrow, which reaches about 5 px out
 * of the tooltip box, and less than the gap to that element, which the view must not cover or the
 * pointer would leave it. */
export const SHELL_TOOLTIP_FACING_MARGIN = 7;

export type ShellTooltipSide = "bottom" | "top" | "right" | "left";

/** A tooltip the shell placed, in viewport (CSS px) coordinates; `width` and `height` are the tooltip
 * box's, without the arrow or the shadow. */
export interface ShellTooltipState {
  /** Changes for each element the tooltip describes, so the view's entrance animation plays afresh. */
  visit: number;
  text: string;
  shortcut?: string;
  side: ShellTooltipSide;
  /** Where the arrow sits on the tooltip's long axis, from its left or top edge. */
  arrow: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The shell tooltip view's bridge: the view asks for the current tooltip once subscribed, since it
 * may have arrived before that. The view receives no keyboard input and keeps no focus; it reports a
 * pointer press that landed on it, since the shell document cannot see presses inside the view. */
export interface ShellTooltipApi {
  ready(): void;
  onState(listener: (state: ShellTooltipState | null) => void): () => void;
  pointer(): void;
}

const SHELL_TOOLTIP_SIDES: readonly ShellTooltipSide[] = ["bottom", "top", "right", "left"];

/** Validates a tooltip state as it arrives from the shell renderer; null when a field is missing or
 * not a finite number. */
export function parseShellTooltipState(input: unknown): ShellTooltipState | null {
  if (typeof input !== "object" || input === null) return null;
  const record = input as Record<string, unknown>;
  const numbers = [record.visit, record.arrow, record.left, record.top, record.width, record.height];
  if (typeof record.text !== "string" || !record.text.trim()) return null;
  const { shortcut } = record;
  if (shortcut !== undefined && (typeof shortcut !== "string" || !shortcut.trim())) return null;
  if (!SHELL_TOOLTIP_SIDES.includes(record.side as ShellTooltipSide)) return null;
  if (!numbers.every((value) => typeof value === "number" && Number.isFinite(value))) return null;
  if ((record.width as number) <= 0 || (record.height as number) <= 0) return null;
  return {
    visit: record.visit as number, text: record.text, ...(shortcut === undefined ? {} : { shortcut }),
    side: record.side as ShellTooltipSide, arrow: record.arrow as number,
    left: record.left as number, top: record.top as number, width: record.width as number, height: record.height as number,
  };
}

/** The status bubble view's bridge: the main process sends the link under the pointer and where the
 * bubble sits; the view measures its text and reports the size to give the view, and when it has faded
 * out. The view receives no keyboard input and keeps no focus. */
export interface StatusBubbleApi {
  /** Asks for the link under the pointer once subscribed, since it may have arrived before that. */
  ready(): void;
  onUrl(listener: (url: string, limits: StatusBubbleLimits) => void): () => void;
  onStyle(listener: (style: StatusBubbleStyle) => void): () => void;
  onHide(listener: () => void): () => void;
  /** Sets the view to this size (CSS px); `expand` animates the width from the current size. */
  resize(width: number, height: number, expand: boolean): void;
  hidden(): void;
  /** The pointer entered the view itself at this position (view coordinates): the bubble slides away. */
  pointer(x: number, y: number): void;
}

/** Window layout shared by the main process (native page views) and the renderer (CSS).
 * The renderer's CSS values must match; both sides import these numbers. */
export const LAYOUT = {
  /** Height of the top bar (address bar row); page views start below it. */
  stripHeight: 44,
  /** Height of the horizontal tab strip above the address bar row (traffic lights live here). */
  tabStripHeight: 40,
  /** Width of the vertical tab rail. */
  railWidth: 220,
  /** Width of the collapsed rail (favicon icons only). */
  railCollapsedWidth: 44,
  /** Default width of the agent sidebar; page views end left of it. */
  sidebarWidth: 360,
  sidebarMinWidth: 280,
  sidebarMaxRatio: 0.6,
} as const;

export function maxPanelWidth(windowWidth: number, railWidth: number): number {
  // The cap uses the whole content width; at extreme sizes, also leave room for the tab rail.
  return Math.max(0, Math.min(Math.floor(windowWidth * LAYOUT.sidebarMaxRatio), windowWidth - railWidth));
}

export function clampPanelWidth(width: number, maxWidth: number): number {
  const requested = Number.isFinite(width) ? Math.round(width) : LAYOUT.sidebarWidth;
  return Math.min(maxWidth, Math.max(LAYOUT.sidebarMinWidth, requested));
}

/** Per-window shell layout state the renderer must mirror (main process is the source of truth). */
export interface LayoutState {
  /** Whether this window belongs to an ephemeral browser session. */
  temporary: boolean;
  /** Where the tab strip lives; decides the header height and the page area's left edge. */
  tabLayout: TabLayout;
  /** The tab rail is collapsed to a favicon column (Shift-Cmd-L; vertical layout only). */
  railCollapsed: boolean;
  /** Views, not layout: the View menu's Always Show Full URLs checkbox (D8). */
  showFullUrls: boolean;
  /** The bookmarks bar band (H5) is visible; page views start below it. */
  showBookmarksBar: boolean;
  /** Native macOS fullscreen: the system hides the real traffic lights, so the strip draws stand-ins. Never set elsewhere. */
  fullScreen: boolean;
  /** Windows hides the native frame and keeps the system caption buttons as a Window Controls Overlay at the top right; the top row leaves that box clear. */
  windowControlsOverlay: boolean;
  /** New-tab history column width in CSS pixels, clamped to the platform limits by the main process. */
  historyColumnWidth: number;
  /** The agent sidebar (A1/A6) is visible; hidden means the page area widens. */
  panelVisible: boolean;
  /** The same panel currently lives in an independent native floating window. */
  panelFloating: boolean;
  /** Effective Agent sidebar width for this window, in CSS pixels; mirrors contentBounds. */
  panelWidth: number;
  /** Sidebar width applied right now: equals `panelWidth` when shown and 0 when hidden, and moves
   * between the two while a show/hide transition runs. */
  panelSidebarWidth: number;
  /** Current drag limit, derived from this window's content width. */
  panelMaxWidth: number;
}

/** Opaque handoff between the docked and floating renderers of one trusted shell. The main process
 * only transports it; each renderer validates the snapshot and editor segments it produced. */
export interface AgentPanelTransfer {
  snapshot: unknown;
  draft: unknown[];
  /** Stable renderer-local conversation id, reused when the same conversation comes back. */
  conversationId?: string;
  /** Last main-process event sequence applied by the source store when the snapshot was captured. */
  eventCursor?: number;
  /** Main-process events after that cursor, including events emitted while the new surface loaded. */
  eventsAfterCursor?: SequencedAgentEvent[];
  pageDetached: boolean;
  goalMode: boolean;
  sourceTabId?: string;
  /** Screen-space left/bottom of the toolbar's chat trigger, used for the first float position. */
  anchor?: { x: number; y: number };
}

export interface FloatingPanelApi {
  /** The conversation and composer state carried from the docked surface. */
  state(): Promise<AgentPanelTransfer | null>;
  /** Native close (Cmd+W / the window frame) asks the surface to hand off before closing. */
  onCloseRequested(listener: () => void): () => void;
  /** Returns this surface to the source tab and closes the floating window. */
  attach(transfer: AgentPanelTransfer): Promise<void>;
  /** Closes only the floating surface; the source tab stays open. */
  close(transfer: AgentPanelTransfer): Promise<void>;
}

export interface SiteInfoPopupState {
  open: boolean;
  focus?: "trigger" | "address";
}

export type BrowserMenuPageAction = "history" | "downloads" | "manage-extensions" | "find" | "settings";

export type BrowserMenuAction = BrowserMenuPageAction | "new-tab" | "new-window" | "temporary-window" | "bookmarks-bar";

export interface BrowserMenuState {
  mac: boolean;
  bookmarksBar: boolean;
  canFindInPage: boolean;
  extensions: { tabId: number; x: number; y: number } | null;
  pluginCommands: { label: string; enabled: boolean }[];
  focusLast: boolean;
  /** The trigger was clicked with a pointer: the menu keeps its focused first row ringless until a key moves the focus. */
  pointerOpen: boolean;
  maxHeight: number;
  /** Changes for each open, so the list mounts afresh even when the close and the next open reach the
   * renderer in one render; the fresh mount is what reports the menu's size. */
  visit: number;
}

export interface BrowserMenuPopupApi {
  /** The state to draw, or null while no menu is open: the view outlives the menu, so it is emptied between opens. */
  onState(listener: (state: BrowserMenuState | null) => void): () => void;
  ready(): void;
  resize(height: number): void;
  select(action: BrowserMenuAction | number): Promise<void>;
  close(restoreFocus?: boolean): void;
}

/** Native screen capture reports only the user-confirmed crop to the shell. */
export type AreaCaptureResult =
  | { kind: "image"; image: PromptImage }
  | { kind: "cancelled" }
  | { kind: "permission" | "unavailable" | "blocked" };

export type PageElementPickResult =
  | { kind: "element"; reference: PageElementReference }
  | { kind: "cancelled"; restoreFocus?: true }
  | { kind: "unavailable" };

export interface AreaCaptureApi {
  snapshot(): Promise<{ dataUrl: string; cursor: { x: number; y: number } } | null>;
  ready(): void;
  complete(action: "attach" | "copy" | "save", png: Uint8Array): Promise<"done" | "cancelled" | "failed">;
  copyColor(color: string): void;
  cancel(): void;
}

export interface ShellApi {
  captureArea(tabId: string): Promise<AreaCaptureResult>;
  onCaptureShortcut(listener: () => void): () => void;
  pickPageElement(tabId: string, requestId: string): Promise<PageElementPickResult>;
  cancelPageElementPick(requestId: string, restoreFocus?: boolean): void;
  /** Opens a native picker and returns the chosen paths for this draft. */
  pickReferencePaths(kind: "file" | "folder"): Promise<string[]>;
  /** Saves a replay export (replay-export.ts) where the user chooses: the shell proposes the
   * deliverables directory, writes the document and reveals it; `saved` is false when the user
   * cancelled. The name and the HTML are validated in the shell before anything is written. */
  saveReplay(name: string, html: string): Promise<ReplaySaveResult>;
  /** Resolves a native File from a paste or drop. In-memory files have no path. */
  getPathForFile(file: File): string;
  /** Shows the hosted conversation's title as the new-tab tab's display title (Tabbit parity:
   * a session is a tab). Targets the tab by id; null restores its plain new-tab title. */
  setTabTitle(tabId: string, title: string | null): Promise<void>;
  newTemporaryWindow(): Promise<void>;
  /** Opens the toolbar menu. Only shell-rendered actions are returned to the trigger. */
  popupBrowserMenu(right: number, bottom: number, focusLast: boolean, canFindInPage: boolean, pointerOpen: boolean): Promise<BrowserMenuPageAction | "restore-focus" | null>;
  dismissBrowserMenu(restoreFocus?: boolean): Promise<void>;
  /** Reports whether the toolbar menu is on screen; the trigger's expanded state and its
   * click-outside dismissal follow it, so a press during the short opening window cannot cancel a
   * menu the user has not seen. */
  onBrowserMenuShown(listener: (shown: boolean) => void): () => void;
  /** Opens the native tab context menu, optionally including bounded product-provider items. */
  popupTabMenu(id: string, items?: readonly ProductMenuItem[]): Promise<string | null>;
  /** A bounded native menu for trusted product UI providers; no plugin-specific interpretation. */
  popupProductMenu(request: ProductMenuRequest): Promise<string | null>;
  layout(): Promise<LayoutState>;
  /** Draws the shell tooltip in its native view at the placed box; resolves to whether the view was
 * ready to show it (false right after a window opens, when the native `title` tooltip stays). */
  showTooltip(state: ShellTooltipState): Promise<boolean>;
  /** Removes the shell tooltip. */
  hideTooltip(): void;
  /** Calls `listener` when the tooltip view itself took a pointer press; the tooltip is hidden by then,
   * and the shell drops its shown state so the tooltip can return on the next hover or focus. */
  onTooltipConcealed(listener: () => void): () => void;
  /** Close, minimize or toggle native fullscreen for the focused window (the fullscreen stand-in lights). */
  performWindowControl(action: "close" | "minimize" | "toggleFullScreen"): Promise<void>;
  setRailCollapsed(collapsed: boolean): Promise<void>;
  onLayoutChanged(listener: (state: LayoutState) => void): () => void;
  /** Cmd-L from the menu: focuses the address bar in the focused window's renderer. */
  onFocusAddressBar(listener: () => void): () => void;
  /** Opens the clipboard's address or search in the active tab (Shift-Cmd-V). */
  pasteAndGo(): Promise<void>;
  /** The omnibox context menu (D5): Paste and Go / Paste and Search, handled in the main process. */
  popupOmniboxMenu(): Promise<void>;
  /** Bing completions for a draft in the active new tab, independent of the address-bar engine. */
  newTabSearchSuggest(tabId: string, draft: string): Promise<string[]>;
  /** The reload button's menu (D6): Normal / Hard / Empty Cache and Hard Reload. */
  popupReloadMenu(): Promise<void>;
  toggleSiteInfo(tabId: string, url: string, x: number, y: number): Promise<void>;
  dismissSiteInfo(): Promise<void>;
  onSiteInfoChanged(listener: (state: SiteInfoPopupState) => void): () => void;
  /** Shows, moves or updates the omnibox suggestions view stacked above the page; null hides it. */
  setOmniboxPopup(state: OmniboxPopupState | null): Promise<void>;
  /** The suggestions view reports pointer intent by row index of the rows it was given, with their version;
   * the shell drops a report whose version is no longer the current rows. */
  onOmniboxPopupHover(listener: (version: number, index: number) => void): () => void;
  onOmniboxPopupChoose(listener: (version: number, index: number, disposition: NavigateDisposition | undefined) => void): () => void;
  onOmniboxPopupRemove(listener: (version: number, index: number) => void): () => void;
  onOmniboxPopupSwitch(listener: (version: number, index: number) => void): () => void;
  /** Called when the address bar loses focus to no other element: "popup" means keyboard focus moved
   * to the suggestions view and the main process has returned it to the shell; "background" means the
   * same for the view of a background tab the address bar just opened; "other" means elsewhere. */
  resolveOmniboxBlur(): Promise<"popup" | "background" | "other">;
  /** The main process dismissed the suggestions or the user pressed the active native page. */
  onOmniboxPopupDismiss(listener: () => void): () => void;
  /** ⌘,: open the settings tab. */
  onOpenSettings(listener: () => void): () => void;
  /** ⌘Y: open the history tab. */
  onOpenHistory(listener: () => void): () => void;
  /** ⌘⇧J: open the downloads tab. */
  onOpenDownloads(listener: () => void): () => void;
  /** ⌘D: toggle a bookmark for the active page. */
  onToggleBookmark(listener: () => void): () => void;
  /** ⌘F: open the find bar. */
  onOpenFind(listener: () => void): () => void;
  /** ⌘G / ⇧⌘G from the menu: step through matches in the open find bar. */
  onFindStep(listener: (forward: boolean) => void): () => void;
  /** Drag the sidebar's left edge (A1): resize and remember the width. */
  setPanelWidth(width: number): Promise<void>;
  /** Resizes the new-tab history column; the main process clamps and persists it. */
  setHistoryColumnWidth(width: number): Promise<void>;
  /** Cmd-\ or the View menu: show/hide the agent sidebar (A6). `animate: false` snaps (reduced motion). */
  togglePanel(animate?: boolean): Promise<void>;
  /** Moves the panel into an independent native window, preserving the live conversation. */
  openFloatingPanel(transfer: AgentPanelTransfer): Promise<void>;
  /** Applies the floating surface's state before it attaches or closes. */
  onFloatingPanelTransfer(listener: (transfer: AgentPanelTransfer, attach: boolean) => void): () => void;
}
