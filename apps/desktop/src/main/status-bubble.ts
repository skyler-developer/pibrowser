// The link under the pointer, as Chrome's status bubble: a small view docked at the bottom-left of the
// page area. Page content is a native view that nothing in the shell renderer can cover, so the bubble
// is its own native view stacked above the pages. The view runs the show/hide timing and the text
// elision (status-bubble.tsx); this class places it, keeps it on top of the page views and keeps it
// clear of the pointer, which the page under it reports.

import { WebContentsView, type BrowserWindow, type Rectangle, type View } from "electron";
import { IPC, type StatusBubbleLimits, type StatusBubbleStyle } from "../shared/ipc";

/** How close (CSS px) the pointer may get to the bubble before it slides down out of the page. */
const MOUSE_PADDING = 20;
/** The bubble's ring and padding around its text on each side (status-bubble.tsx mirrors this). */
export const STATUS_BUBBLE_CHROME = 13;
/** Step of the width animation on expansion, and the range Chrome keeps it within. */
const EXPAND_STEP_MS = 16;
const EXPAND_MIN_MS = 20;
const EXPAND_MAX_MS = 150;

/**
 * The status bubble of one window. The view is created once, attached to the window hidden and kept;
 * it is moved on top of the page views each time it is shown, so a page view created meanwhile never
 * covers it.
 */
export class StatusBubble {
  private view: WebContentsView | null = null;
  /** Set once the view's renderer loaded; a URL that arrived earlier is sent then. */
  private ready = false;
  private url = "";
  private limits: StatusBubbleLimits = { standard: 0, max: 0 };
  /** The view's size, as its renderer measured it. */
  private size = { width: 0, height: 0 };
  /** How far the bubble is slid down from its docked position. */
  private offset = 0;
  private style: StatusBubbleStyle = "standard";
  /** The view has text to show and has not faded out. */
  private showing = false;
  /** A shell page covers the page area (browser history, downloads). */
  private overlayHidden = false;
  /** The pointer's last position over the page in window coordinates, null once it left the page. */
  private pointer: { x: number; y: number } | null = null;
  private expandTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: {
    win: BrowserWindow;
    contentView: View;
    preload: string;
    /** The page area in window content coordinates; the bubble docks to its bottom-left corner. */
    contentBounds: () => Rectangle;
    load: (contents: WebContentsView["webContents"]) => Promise<void>;
  }) {}

  /** Creates and loads the view. Nothing is shown until a link is hovered. */
  load(): void {
    const view = new WebContentsView({ webPreferences: {
      preload: this.options.preload,
      sandbox: true,
      additionalArguments: ["--pibrowser-status-bubble"],
    } });
    // Only the bubble itself is painted; the rest of the view lets the page show through.
    view.setBackgroundColor("#00000000");
    view.setVisible(false);
    const contents = view.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-frame-navigate", (event) => event.preventDefault());
    contents.on("render-process-gone", () => this.destroy());
    // Messages arrive only from this view's renderer, since they are registered on its own contents.
    contents.ipc.on(IPC.STATUS_BUBBLE_READY, () => {
      if (this.url) this.sendUrl();
    });
    contents.ipc.on(IPC.STATUS_BUBBLE_RESIZE, (event, width: unknown, height: unknown, expand: unknown) => {
      if (typeof width === "number" && typeof height === "number" && Number.isFinite(width) && Number.isFinite(height)) {
        this.resize(width, height, expand === true);
      }
    });
    contents.ipc.on(IPC.STATUS_BUBBLE_HIDDEN, () => this.hidden());
    contents.ipc.on(IPC.STATUS_BUBBLE_POINTER, (event, x: unknown, y: unknown) => {
      if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return;
      // The pointer is over the view itself, which the page therefore cannot report: place the bubble
      // from where that is, which slides it away as if the pointer had approached from the page.
      this.pointer = { x: this.dock().x + x, y: this.dock().y + this.offset + y };
      this.avoid();
    });
    this.view = view;
    // Attached from the start, hidden: attaching a view makes the page in front report that nothing is
    // hovered, which must not happen on the first link the user points at.
    this.options.contentView.addChildView(view);
    void this.options.load(contents).then(() => {
      this.ready = true;
      if (this.url) this.sendUrl();
    }, () => this.destroy());
  }

  /** The link under the pointer of the active page, "" when there is none. An empty URL fades the
   * bubble out; a new URL while it is shown replaces the text. */
  setUrl(url: string): void {
    if (url === this.url) return;
    this.url = url;
    if (this.ready) this.sendUrl();
  }

  /** Hides the bubble at once, as Chrome does on a tab switch: no fade, and the text is dropped. */
  hide(): void {
    this.url = "";
    this.showing = false;
    this.stopExpanding();
    // A WebContentsView exposes no webContents once its page is destroyed; the window's blur
    // handler still reaches here while the window is being torn down.
    this.view?.webContents?.send(IPC.STATUS_BUBBLE_HIDE);
    this.applyBounds();
  }

  /** The page area moved or changed size: re-anchor the bubble and re-elide its text to the new width. */
  layout(): void {
    if (this.url) this.sendUrl();
    this.applyBounds();
  }

  /** The pointer moved over the active page, at `x`/`y` in page coordinates. */
  pointerMoved(x: number, y: number): void {
    const content = this.options.contentBounds();
    this.pointer = { x: content.x + x, y: content.y + y };
    if (this.showing) this.avoid();
  }

  /** The pointer left the page: the bubble returns to its docked position. */
  pointerLeft(): void {
    this.pointer = null;
    this.offset = 0;
    this.setStyle("standard");
    this.applyBounds();
  }

  /** Shell pages cover the page area; the bubble goes with them and forgets its link, so it cannot
   * reappear with a stale one when the page area is uncovered. */
  setOverlayHidden(hidden: boolean): void {
    this.overlayHidden = hidden;
    if (hidden) this.hide();
    this.applyBounds();
  }

  destroy(): void {
    this.stopExpanding();
    const view = this.view;
    this.view = null;
    if (!view) return;
    if (!this.options.win.isDestroyed()) this.options.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  private sendUrl(): void {
    const { width } = this.options.contentBounds();
    this.limits = { standard: Math.floor(width / 3), max: Math.max(0, width - STATUS_BUBBLE_CHROME) };
    this.view?.webContents?.send(IPC.STATUS_BUBBLE_URL, this.url, this.limits);
  }

  /** The view's renderer measured its text: give the view that size, on top of the page views. */
  private resize(width: number, height: number, expand: boolean): void {
    if (!this.view) return;
    this.stopExpanding();
    const content = this.options.contentBounds();
    height = Math.max(1, Math.min(Math.round(height), 48));
    const target = Math.max(1, Math.min(Math.round(width), content.width));
    const start = this.showing ? this.size.width : target;
    this.size = { width: target, height };
    this.showing = true;
    this.avoid();
    if (expand && target !== start) {
      // Chrome grows the bubble in proportion to the distance, within a short fixed range.
      const duration = Math.min(EXPAND_MAX_MS, Math.max(EXPAND_MIN_MS, EXPAND_MAX_MS * Math.abs(target - start) / 100));
      const began = performance.now();
      this.expandTimer = setInterval(() => {
        const progress = Math.min(1, (performance.now() - began) / duration);
        this.size.width = Math.round(start + (target - start) * progress);
        this.applyBounds();
        if (progress === 1) this.stopExpanding();
      }, EXPAND_STEP_MS);
      this.size.width = start;
    }
    this.applyBounds();
  }

  /** The bubble's fade-out finished: it stops covering the page until the next link. */
  private hidden(): void {
    this.showing = false;
    this.stopExpanding();
    this.applyBounds();
  }

  /** Where the bubble sits when docked: snug with the bottom-left corner of the page area, its ring
   * overlapping the window edge by a pixel as in Chrome. */
  private dock(): Rectangle {
    const content = this.options.contentBounds();
    return {
      x: content.x - 1,
      y: content.y + content.height - this.size.height + 1,
      width: this.size.width,
      height: this.size.height,
    };
  }

  /** Keeps the bubble out from under the pointer, as Chrome's AvoidMouse: once the pointer is within
   * MOUSE_PADDING of the bubble, the bubble slides down, further the closer the pointer gets, until it
   * has left the page area. The pointer's position is the last one the page (or the view) reported. */
  private avoid(): void {
    const pointer = this.pointer;
    if (!pointer) return;
    const dock = this.dock();
    const relativeX = pointer.x - dock.x;
    const relativeY = pointer.y - dock.y;
    if (relativeY <= -MOUSE_PADDING || relativeX >= this.size.width + MOUSE_PADDING) {
      // Out of reach again: back to the docked position.
      this.offset = 0;
      this.setStyle("standard");
      this.applyBounds();
      return;
    }
    let offset = MOUSE_PADDING + relativeY;
    offset = offset * offset / MOUSE_PADDING;
    // Entering from the right: the further the pointer still is, the less the bubble moves.
    if (relativeX > this.size.width) offset *= (MOUSE_PADDING - (relativeX - this.size.width)) / MOUSE_PADDING;
    const sunk = this.size.height - 2;
    if (offset >= sunk) {
      offset = sunk;
      this.setStyle("bottom");
    } else if (offset > 2) {
      this.setStyle("floating");
    } else {
      offset = 0;
      this.setStyle("standard");
    }
    this.offset = Math.round(offset);
    this.applyBounds();
  }

  private setStyle(style: StatusBubbleStyle): void {
    if (style === this.style) return;
    this.style = style;
    this.view?.webContents?.send(IPC.STATUS_BUBBLE_STYLE, style);
  }

  private applyBounds(): void {
    const view = this.view;
    if (!view || this.size.height === 0) return;
    // Fully sunk means out of the page area: the view covers nothing then.
    const visible = this.showing && !this.overlayHidden && this.offset < this.size.height - 2;
    if (!visible) {
      view.setVisible(false);
      return;
    }
    const dock = this.dock();
    view.setBounds({ x: dock.x, y: dock.y + this.offset, width: this.size.width, height: this.size.height });
    if (!view.getVisible()) {
      // Page views created since the last show stack above it; re-attach so the bubble stays on top.
      this.options.contentView.removeChildView(view);
      this.options.contentView.addChildView(view);
      view.setVisible(true);
    }
  }

  private stopExpanding(): void {
    if (this.expandTimer === null) return;
    clearInterval(this.expandTimer);
    this.expandTimer = null;
  }
}
