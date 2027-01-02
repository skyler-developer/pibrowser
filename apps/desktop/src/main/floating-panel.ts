import { BrowserWindow, nativeTheme, screen } from "electron";
import { join } from "node:path";
import type { AgentPanelTransfer } from "../shared/ipc";
import { loadOverlayView } from "./overlay-view";
import { ShellTooltip } from "./shell-tooltip";
import { isCaptureShortcut } from "./area-capture";
import { t } from "./ui-text";
import { IPC } from "../shared/ipc";

export const FLOATING_PANEL_SIZE = { width: 320, height: 480 } as const;
const FLOATING_PANEL_MARGIN = 4;
const FLOATING_PANEL_FALLBACK_MARGIN = 48;
const FLOATING_PANEL_MAX_SIZE = 16_384;

export interface FloatingPanelRecord {
  id: number;
  win: BrowserWindow;
  tooltip: ShellTooltip;
  transfer: AgentPanelTransfer;
  bounds: Electron.Rectangle;
  settling: boolean;
  ready: Promise<boolean>;
}

export function parseAgentPanelTransfer(input: unknown): AgentPanelTransfer | null {
  if (typeof input !== "object" || input === null) return null;
  const value = input as Record<string, unknown>;
  if (typeof value.snapshot !== "object" || value.snapshot === null || !Array.isArray(value.draft)) return null;
  const transfer: AgentPanelTransfer = {
    snapshot: value.snapshot,
    draft: value.draft,
    ...(typeof value.conversationId === "string" && value.conversationId ? { conversationId: value.conversationId } : {}),
    ...(typeof value.eventCursor === "number" && Number.isSafeInteger(value.eventCursor) && value.eventCursor >= 0 ? { eventCursor: value.eventCursor } : {}),
    pageDetached: value.pageDetached === true,
    goalMode: value.goalMode === true,
  };
  if (typeof value.sourceTabId === "string" && value.sourceTabId) transfer.sourceTabId = value.sourceTabId;
  if (typeof value.anchor === "object" && value.anchor !== null) {
    const { x, y } = value.anchor as Record<string, unknown>;
    if (typeof x === "number" && Number.isFinite(x) && typeof y === "number" && Number.isFinite(y)) transfer.anchor = { x, y };
  }
  return transfer;
}

/** Chromium's Glic float opens just below and left of the chat button. Keep at least 60% of its
 * width and 30% of its height on a display, matching the reference's allowed off-screen margin. */
export function floatingPanelBounds(anchor?: { x: number; y: number }, previous?: Electron.Rectangle): Electron.Rectangle {
  const size = previous
    ? {
        width: Math.min(FLOATING_PANEL_MAX_SIZE, Math.max(FLOATING_PANEL_SIZE.width, Math.round(previous.width))),
        height: Math.min(FLOATING_PANEL_MAX_SIZE, Math.max(FLOATING_PANEL_SIZE.height, Math.round(previous.height))),
      }
    : { ...FLOATING_PANEL_SIZE };
  const point = previous ?? anchor ?? { x: screen.getPrimaryDisplay().workArea.x + screen.getPrimaryDisplay().workArea.width, y: screen.getPrimaryDisplay().workArea.y };
  const display = screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) });
  const area = display.workArea;
  const preferred = previous
    ? { x: previous.x, y: previous.y }
    : anchor
      ? { x: anchor.x - size.width - FLOATING_PANEL_MARGIN, y: anchor.y + FLOATING_PANEL_MARGIN }
      : { x: area.x + area.width - size.width - FLOATING_PANEL_FALLBACK_MARGIN, y: area.y + FLOATING_PANEL_FALLBACK_MARGIN };
  const minX = area.x - size.width * 0.4;
  const maxX = area.x + area.width - size.width * 0.6;
  const minY = area.y - FLOATING_PANEL_MARGIN;
  const maxY = area.y + area.height - size.height * 0.3;
  return {
    ...size,
    x: Math.round(Math.min(maxX, Math.max(minX, preferred.x))),
    y: Math.round(Math.min(maxY, Math.max(minY, preferred.y))),
  };
}

export function createFloatingPanel({ transfer, bounds, onBounds, onClosed }: {
  transfer: AgentPanelTransfer;
  bounds: Electron.Rectangle;
  onBounds(bounds: Electron.Rectangle): void;
  onClosed(): void;
}): FloatingPanelRecord {
  const win = new BrowserWindow({
    ...bounds,
    title: t("AI 助手", "AI assistant"),
    show: false,
    frame: false,
    // Windows cannot reliably resize a transparent frameless window. Keep the shadowed transparent
    // path on macOS and use an opaque native frame there; the 9px content inset stays the same.
    transparent: process.platform === "darwin",
    roundedCorners: true,
    backgroundColor: process.platform === "darwin" ? "#00000000" : nativeTheme.shouldUseDarkColors ? "#232324" : "#f4f4f6",
    hasShadow: true,
    resizable: true,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    autoHideMenuBar: true,
    acceptFirstMouse: true,
    useContentSize: true,
    minWidth: FLOATING_PANEL_SIZE.width,
    minHeight: FLOATING_PANEL_SIZE.height,
    maxWidth: FLOATING_PANEL_MAX_SIZE,
    maxHeight: FLOATING_PANEL_MAX_SIZE,
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.js"),
      sandbox: true,
      additionalArguments: ["--pibrowser-agent-floating"],
    },
  });
  win.setAlwaysOnTop(true, "floating");
  win.setMinimumSize(FLOATING_PANEL_SIZE.width, FLOATING_PANEL_SIZE.height);
  if (process.platform === "darwin") win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  const updateBackground = () => {
    if (process.platform !== "darwin" && !win.isDestroyed()) win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? "#232324" : "#f4f4f6");
  };
  nativeTheme.on("updated", updateBackground);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-frame-navigate", (event) => event.preventDefault());
  win.webContents.on("page-title-updated", (event) => event.preventDefault());
  win.webContents.on("before-input-event", (event, input) => {
    if (!isCaptureShortcut(input)) return;
    event.preventDefault();
    win.webContents.send(IPC.SHELL_CAPTURE_SHORTCUT);
  });
  const tooltip = new ShellTooltip({
    contentView: win.contentView,
    preload: join(import.meta.dirname, "../preload/index.js"),
    load: (contents) => loadOverlayView(contents, { view: "shell-tooltip" }),
    concealed: () => {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(IPC.SHELL_TOOLTIP_CONCEALED);
    },
  });
  tooltip.load();
  const record: FloatingPanelRecord = { id: win.webContents.id, win, tooltip, transfer, bounds, settling: false, ready: Promise.resolve(false) };
  const publishBounds = () => {
    if (win.isDestroyed()) return;
    record.bounds = win.getContentBounds();
    onBounds(record.bounds);
  };
  win.on("move", publishBounds);
  win.on("moved", publishBounds);
  win.on("resize", publishBounds);
  win.on("closed", () => {
    nativeTheme.off("updated", updateBackground);
    tooltip.destroy();
    onClosed();
  });
  win.on("close", (event) => {
    if (record.settling || !win.isVisible()) return;
    // Native close goes through the renderer handoff too, so Cmd+W cannot strand the conversation
    // and draft that the user moved into the float after the initial detach.
    event.preventDefault();
    win.webContents.send(IPC.SHELL_FLOATING_PANEL_CLOSE_REQUEST);
  });
  win.webContents.on("render-process-gone", () => {
    // The renderer that answers CLOSE_REQUEST is gone, so the close handoff can never settle.
    record.settling = true;
    if (!win.isDestroyed()) win.close();
  });
  record.ready = loadOverlayView(win.webContents, { view: "agent-floating" }).then(() => {
    if (win.isDestroyed()) return false;
    win.show();
    win.focus();
    publishBounds();
    return true;
  }, (error: unknown) => {
    console.error("floating agent panel failed to load:", error);
    if (!win.isDestroyed()) win.close();
    return false;
  });
  return record;
}
