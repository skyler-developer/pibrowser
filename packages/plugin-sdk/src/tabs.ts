import type { ProductUiLanguage } from "./product-ui.js";

/** Display-only snapshot of one tab in the current window, in canonical tab order. */
export interface ProductTab {
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly active: boolean;
  readonly pinned: boolean;
  readonly loading: boolean;
  /** The tab's icon as an address a shell view can load. The host serves it from bytes it fetched
   * with the tab's own session, so it is not necessarily the address the page announced; null when
   * the tab has no icon. Render it with `TabFavicon`, so an icon that fails to load falls back
   * instead of leaving a broken image in the slot. */
  readonly favicon: string | null;
  readonly audible: boolean;
  readonly muted: boolean;
  /** Role the shell's task browser assigned this tab, when any: scratch is a temporary working
   * tab, result carries the task's deliverable, login-handoff waits for the user to finish a
   * terminal action, user-original is the page the user was on when the task started. Absent on
   * plain tabs and on snapshots recorded before task roles existed. */
  readonly taskRole?: "scratch" | "result" | "login-handoff" | "user-original";
  /** The task group (one per conversation) this tab belongs to, Tabbit-parity (B-034): strips
   * render one collapsible chip per group instead of per-tab badges. Absent on user tabs. */
  readonly taskGroup?: { id: string; name: string };
  /** True while the agent is operating this tab right now (a task-owned page, the borrowed
   * original tab, a claimed user tab or an adopted popup). Present only while a running task
   * holds the tab; a strip names it in that tab's hover tooltip for the duration. */
  readonly taskOperating?: boolean;
}

/** Capabilities injected by the host into trusted product UI providers. */
export interface ProductTabs {
  readonly language?: ProductUiLanguage;
  readonly items: readonly ProductTab[];
  /** Opens a new tab; with an address (a link dropped on the strip) it opens after the active tab. */
  create(url?: string): Promise<ProductTab>;
  /** A drag of tab `id` ended at this screen point. Off every window the tab gets its own window
   * there; on another window it joins that window. */
  dragEnd(id: string, screenX: number, screenY: number): Promise<void>;
  activate(id: string): Promise<void>;
  /** Opens (or focuses) the home page of the task group `id` (Tabbit's group home, B-034). The
   * strip chip no longer links it — its click toggles the group like Tabbit's upgraded strip —
   * so hosts surface this through their tab menu instead. */
  openGroup(id: string): Promise<void>;
  close(id: string): Promise<void>;
  move(id: string, toIndex: number): Promise<void>;
  /** Opens the host tab menu with optional bounded provider items after New Tab to the Right.
   * Resolves the selected provider item id, or null for dismissal and host-owned actions. */
  openContextMenu(id: string, items?: readonly ProductMenuItem[]): Promise<string | null>;
  /** Shows a bounded native menu in window coordinates and returns the chosen item id. */
  openMenu(request: ProductMenuRequest): Promise<string | null>;
}

/** The address a drag carries, as from a link dragged out of a page, or null when it carries none.
 * While the pointer is only over the strip the data is still hidden: an empty string then means
 * "an address, readable once dropped". */
export function draggedAddress(data: DataTransfer): string | null {
  // A tab dragged from another window's strip carries its id, not an address to open.
  if (data.types.includes(TAB_DRAG_TYPE)) return null;
  if (!data.types.includes("text/uri-list") && !data.types.includes("text/plain")) return null;
  const text = (data.getData("text/uri-list") || data.getData("text/plain")).split("\r\n").join("\n").split("\n")[0]?.trim();
  return text || "";
}

/** The clipboard type a tab strip drag carries: the dragged tab's id. */
export const TAB_DRAG_TYPE = "application/x-pibrowser-tab";

/** A tab drag becomes a move to another window only once the pointer has clearly left where it began. */
export const TAB_TEAR_OFF_DISTANCE = 24;

export interface ProductMenuRequest {
  readonly x: number;
  readonly y: number;
  readonly items: readonly ProductMenuItem[];
}

export type ProductMenuItem = {
  readonly id: string;
  readonly label: string;
  readonly enabled?: boolean;
  readonly checked?: boolean;
  readonly kind?: "checkbox" | "radio";
  readonly submenu?: readonly ProductMenuItem[];
} | {
  readonly type: "separator";
};
