// The translation panel and selection surfaces are browser-owned views above the native page.
import { WebContentsView, type BrowserWindow, type Rectangle, type View, type WebContents } from "electron";
import { IPC } from "../shared/ipc";
import type { TranslationOverlayState } from "../shared/translation";
import type { TranslationAnchor } from "./translate";

interface Options {
  win: BrowserWindow;
  contentView: View;
  preload: string;
  contentBounds: () => Rectangle;
  load: (contents: WebContents) => Promise<void>;
  onAction: (token: unknown, kind: unknown, value: unknown) => Promise<void>;
}

/** Width each overlay surface asks for before clamping to the window; the renderer lays its
 * surface out at this width unless the window is narrower. */
function nominalWidth(kind: TranslationOverlayState["kind"]): number {
  return kind === "selection-tool" ? 42 : kind === "page" ? 320 : 420;
}

export class TranslateBubble {
  private view: WebContentsView | null = null;
  private ready = false;
  private state: TranslationOverlayState | null = null;
  private anchor?: TranslationAnchor;
  private size = { width: 320, height: 210 };
  private position?: { x: number; y: number };
  private placed?: Rectangle;

  constructor(private readonly options: Options) {}

  private load(): void {
    const view = new WebContentsView({ webPreferences: {
      preload: this.options.preload, sandbox: true, additionalArguments: ["--pibrowser-translate-bubble"],
    } });
    view.setBackgroundColor("#00000000");
    view.setBorderRadius(16);
    view.setVisible(false);
    const contents = view.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-frame-navigate", (event) => event.preventDefault());
    const unavailable = () => {
      if (this.view !== view) return;
      const token = this.state?.token;
      this.destroy();
      if (token !== undefined) void this.options.onAction(token, "close", undefined);
    };
    contents.on("render-process-gone", unavailable);
    contents.ipc.on(IPC.TRANSLATE_BUBBLE_READY, (event) => {
      if (event.senderFrame !== contents.mainFrame) return;
      this.ready = true;
      this.sendState();
    });
    contents.ipc.on(IPC.TRANSLATE_BUBBLE_RESIZE, (event, token: unknown, width: unknown, height: unknown) => {
      if (event.senderFrame !== contents.mainFrame || !this.state || token !== this.state.token ||
          typeof width !== "number" || typeof height !== "number" || !Number.isFinite(width) || !Number.isFinite(height)) return;
      // The renderer lays the incoming state out against its current viewport, which can still be
      // the previous surface's size (a selection toolbar is 42px wide) before the native resize
      // lands; a report narrower than the surface's nominal width is that stale layout, so keep
      // the nominal size and resize the view to it rather than adopting the clamped width. Wider
      // reports (such as the selection toolbar with its options menu open) are legitimate.
      const expected = Math.min(nominalWidth(this.state.kind), this.area(this.state.kind).width);
      if (Math.ceil(width) < expected - 1) {
        this.layout();
        return;
      }
      this.size = { width: Math.max(1, Math.ceil(width)), height: Math.max(1, Math.ceil(height)) };
      this.layout();
    });
    contents.ipc.on(IPC.TRANSLATE_BUBBLE_MOVE, (event, token: unknown, dx: unknown, dy: unknown) => {
      const placed = this.placed;
      if (event.senderFrame !== contents.mainFrame || this.state?.kind !== "selection-card" || token !== this.state.token || !placed ||
          typeof dx !== "number" || typeof dy !== "number" || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
      this.position = { x: placed.x + dx, y: placed.y + dy };
      this.layout();
    });
    contents.ipc.handle(IPC.TRANSLATE_BUBBLE_ACTION, (event, token: unknown, kind: unknown, value: unknown) => {
      if (event.senderFrame !== contents.mainFrame || !this.state || token !== this.state.token) return;
      return this.options.onAction(token, kind, value);
    });
    this.view = view;
    this.options.contentView.addChildView(view);
    void this.options.load(contents).catch(unavailable);
  }

  setState(state: TranslationOverlayState | null, anchor?: TranslationAnchor): void {
    const opening = state && (state.token !== this.state?.token || state.kind !== this.state.kind);
    this.state = state;
    this.anchor = anchor;
    if (opening) {
      this.position = undefined;
      this.size = { width: nominalWidth(state.kind), height: state.kind === "selection-tool" ? 42 : state.kind === "page" ? 328 : 266 };
    }
    if (state && !this.view) this.load();
    if (opening) this.view?.setBorderRadius(state.kind === "selection-tool" ? 0 : state.kind === "page" ? 16 : 14);
    this.sendState();
    this.layout();
    if (opening && this.ready && state.kind === "page" && this.options.win.isFocused()) this.view?.webContents.focus();
  }

  private layout(): void {
    const view = this.view;
    if (!view || view.webContents.isDestroyed() || this.options.win.isDestroyed()) return;
    const state = this.state;
    if (!state || !this.ready) { view.setVisible(false); return; }
    const content = this.options.contentBounds();
    const area = this.area(state.kind);
    const width = Math.max(1, Math.min(this.size.width, area.width));
    const height = Math.max(1, Math.min(this.size.height, area.height));
    const right = this.anchor?.right ?? content.x + content.width - 12;
    const bottom = area.y + area.height;
    const top = this.position?.y ?? this.anchor?.top ?? content.y + 4;
    const left = this.position?.x ?? this.anchor?.left ?? right - width;
    const x = Math.round(Math.max(area.x, Math.min(area.x + area.width - width, left)));
    const above = this.position ? undefined : this.anchor?.above;
    const y = Math.round(Math.max(area.y, Math.min(bottom - height, top + height <= bottom || above === undefined ? top : above - height)));
    this.placed = { x, y, width, height };
    view.setBounds(this.placed);
    if (!view.getVisible()) {
      this.options.contentView.addChildView(view);
      view.setVisible(true);
      if (state.kind === "page" && this.options.win.isFocused()) view.webContents.focus();
    }
  }

  /** Visible area the overlay may occupy: the whole window for the page panel, the page area
   * beside the sidebar for selection surfaces. */
  private area(kind: TranslationOverlayState["kind"]): Rectangle {
    if (kind !== "page") return this.options.contentBounds();
    const window = this.options.win.getContentBounds();
    return { x: 0, y: 0, width: window.width, height: window.height };
  }

  destroy(): void {
    const view = this.view;
    this.view = null;
    this.ready = false;
    if (!view) return;
    if (!this.options.win.isDestroyed()) this.options.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  private sendState(): void {
    const view = this.view;
    if (!this.ready || !view || view.webContents.isDestroyed()) return;
    view.webContents.send(IPC.TRANSLATE_BUBBLE_STATE, this.state);
    this.layout();
  }
}
