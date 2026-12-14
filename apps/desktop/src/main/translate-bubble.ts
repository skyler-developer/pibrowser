// The page-translation bubble: a small card the main process docks at the bottom-right of the page
// area (ExecPlan 2026-12-14 P1). Like the status bubble it is its own WebContentsView stacked above
// the page views, because nothing in the shell renderer can cover a page; unlike it, the card takes
// clicks (its buttons) and only appears while the active tab has translation activity. This class
// owns the view, its size (the renderer measures its card and reports it) and its placement; the
// TranslateManager owns what the state is.

import { WebContentsView, type BrowserWindow, type Rectangle, type View } from "electron";
import { IPC, type TranslateState } from "../shared/ipc";

/** Gap between the card and the page area's bottom-right corner (CSS px). */
const MARGIN = 12;

/**
 * The translate bubble of one window. The view is created once, attached to the window hidden and
 * kept; it is moved on top of the page views each time it is shown, so a page view created meanwhile
 * never covers it.
 */
export class TranslateBubble {
  private view: WebContentsView | null = null;
  private ready = false;
  private state: TranslateState | null = null;
  /** The card's size, as its renderer measured it. */
  private size = { width: 0, height: 0 };
  /** A shell page covers the page area (browser history, downloads). */
  private overlayHidden = false;

  constructor(private readonly options: {
    win: BrowserWindow;
    contentView: View;
    preload: string;
    /** The page area in window content coordinates; the card docks to its bottom-right corner. */
    contentBounds: () => Rectangle;
    load: (contents: WebContentsView["webContents"]) => Promise<void>;
    /** The card's button: cancel while translating, restore when done, retry when failed. */
    onAction: (kind: "cancel" | "restore" | "retry") => void;
  }) {}

  /** Creates and loads the view. Nothing is shown until a translation state arrives. */
  load(): void {
    const view = new WebContentsView({ webPreferences: {
      preload: this.options.preload,
      sandbox: true,
      additionalArguments: ["--pibrowser-translate-bubble"],
    } });
    // Only the card itself is painted; the rest of the view lets the page show through.
    view.setBackgroundColor("#00000000");
    view.setVisible(false);
    const contents = view.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-frame-navigate", (event) => event.preventDefault());
    contents.on("render-process-gone", () => this.destroy());
    // Messages arrive only from this view's renderer, since they are registered on its own contents.
    contents.ipc.on(IPC.TRANSLATE_BUBBLE_READY, () => {
      this.ready = true;
      this.sendState();
    });
    contents.ipc.on(IPC.TRANSLATE_BUBBLE_RESIZE, (_event, width: unknown, height: unknown) => {
      if (typeof width === "number" && typeof height === "number" && Number.isFinite(width) && Number.isFinite(height)) {
        this.size = { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
        this.applyBounds();
      }
    });
    contents.ipc.on(IPC.TRANSLATE_BUBBLE_ACTION, (_event, kind: unknown) => {
      if (kind === "cancel" || kind === "restore" || kind === "retry") this.options.onAction(kind);
    });
    this.view = view;
    // Attached from the start, hidden, so the first state does not have to attach before showing.
    this.options.contentView.addChildView(view);
    void this.options.load(contents).then(() => {
      this.ready = true;
      this.sendState();
    }, () => this.destroy());
  }

  /** The active tab's translation state; null hides the bubble. */
  setState(state: TranslateState | null): void {
    this.state = state;
    if (this.ready) this.sendState();
    this.applyBounds();
  }

  /** The page area moved or changed size: re-anchor the card. */
  layout(): void {
    this.applyBounds();
  }

  /** Shell pages cover the page area; the bubble goes with them and does not come back until a real
   * state is published for the tab that shows then. */
  setOverlayHidden(hidden: boolean): void {
    this.overlayHidden = hidden;
    this.applyBounds();
  }

  destroy(): void {
    const view = this.view;
    this.view = null;
    if (!view) return;
    if (!this.options.win.isDestroyed()) this.options.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  private sendState(): void {
    this.view?.webContents.send(IPC.TRANSLATE_BUBBLE_STATE, this.state);
  }

  private applyBounds(): void {
    const view = this.view;
    if (!view || this.size.height === 0) return;
    const visible = this.state !== null && !this.overlayHidden;
    if (!visible) {
      if (view.getVisible()) {
        view.setVisible(false);
        // The card's buttons had the view's focus; give it back to the shell.
        if (!this.options.win.isDestroyed() && !this.options.win.webContents.isDestroyed()) this.options.win.webContents.focus();
      }
      return;
    }
    const content = this.options.contentBounds();
    const width = Math.min(this.size.width, Math.max(1, content.width - MARGIN * 2));
    const height = Math.min(this.size.height, Math.max(1, content.height));
    view.setBounds({ x: content.x + content.width - width - MARGIN, y: content.y + content.height - height - MARGIN, width, height });
    if (!view.getVisible()) {
      // Page views created since the last show stack above it; re-attach so the card stays on top.
      this.options.contentView.removeChildView(view);
      this.options.contentView.addChildView(view);
      view.setVisible(true);
    }
  }
}
