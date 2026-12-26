import { join } from "node:path";
import { WebContentsView, type View } from "electron";
import { IPC, type PermissionPopupState } from "../shared/ipc";

export const PERMISSION_BUBBLE_WIDTH = 320;

/** The native view under the omnibox chip that draws a permission request (E4). The page views cover whatever
 * the shell renderer draws below the address bar, so the bubble lives in its own view stacked above them, as
 * the site-info popup does. The shell places it from the chip's position; the view reports the size its
 * content needs, its close button, and the decisions the user clicks (the main process resolves the request
 * and closes the view). Escape and the close button close it without a decision, which leaves the request
 * pending behind the chip, as Chrome's bubble does; clicking the page leaves it open, as Chrome's does too. */
export class PermissionPromptView {
  private view: WebContentsView | null = null;
  private ready = false;
  private state: PermissionPopupState | null = null;
  private anchor = { x: 0, y: 0 };
  private size = { width: PERMISSION_BUBBLE_WIDTH, height: 0 };

  constructor(private readonly options: {
    contentView: View;
    /** The shell renderer, which learns when the user or the page closed the bubble (given the request id) so
     * its chip can follow. */
    onClose: (id: number) => void;
  }) {}

  get isOpen(): boolean {
    return this.view !== null;
  }

  /** Shows the bubble for `state` with its top-left corner at the chip's bottom-left (`x`, `y`, content
   * coordinates), or updates the request and position of the bubble already showing. */
  async show(state: PermissionPopupState, x: number, y: number): Promise<void> {
    this.state = state;
    this.anchor = { x, y };
    if (this.view) {
      this.applyBounds();
      this.sendState();
      return;
    }
    const view = new WebContentsView({ webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.js"), sandbox: true,
      additionalArguments: ["--pibrowser-permission"],
    } });
    this.view = view;
    view.setBorderRadius(12);
    view.setBackgroundColor("#00000000");
    this.applyBounds();
    const contents = view.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-frame-navigate", (event) => event.preventDefault());
    // Only this view's own loss closes the bubble: the destroyed event of a view closed earlier arrives after a
    // newer one may have taken its place.
    contents.on("render-process-gone", () => {
      if (this.view === view) this.close();
    });
    contents.on("destroyed", () => {
      if (this.view === view) this.close();
    });
    contents.ipc.on(IPC.PERMISSION_POPUP_READY, () => {
      if (this.view !== view) return;
      this.ready = true;
      this.sendState();
    });
    contents.ipc.on(IPC.PERMISSION_POPUP_RESIZE, (_event, size: unknown) => {
      if (this.view !== view || !size || typeof size !== "object") return;
      const { width, height } = size as { width?: unknown; height?: unknown };
      if (typeof width !== "number" || typeof height !== "number" || !Number.isFinite(width) || !Number.isFinite(height)) return;
      this.size = { width: Math.max(PERMISSION_BUBBLE_WIDTH, Math.round(width)), height: Math.round(height) };
      this.applyBounds();
    });
    contents.ipc.on(IPC.PERMISSION_POPUP_CLOSE, () => {
      if (this.view === view) this.close();
    });
    contents.on("before-input-event", (event, input) => {
      if (input.key !== "Escape" || input.type !== "keyDown" || input.isAutoRepeat || input.isComposing || input.control || input.meta || input.alt) return;
      event.preventDefault();
      if (this.view === view) this.close();
    });
    const rendererUrl = process.env.ELECTRON_RENDERER_URL;
    try {
      if (rendererUrl) {
        const target = new URL(rendererUrl);
        target.searchParams.set("view", "permission");
        await contents.loadURL(target.href);
      } else await contents.loadFile(join(import.meta.dirname, "../renderer/index.html"), { query: { view: "permission" } });
    } catch {
      if (this.view === view) this.close();
      return;
    }
    if (this.view !== view) return;
    this.options.contentView.addChildView(view);
    // The bubble takes keyboard focus when it opens, so Escape closes it and Tab reaches its buttons.
    contents.focus();
  }

  /** Moves the bubble to a new chip position; the main process re-places it when the window layout changes. */
  move(x: number, y: number): void {
    this.anchor = { x, y };
    if (this.view) this.applyBounds();
  }

  /** Removes the bubble. The request stays pending; the shell keeps its chip until the request resolves.
   * `notify` is false when the main process resolves the request itself and tells the shell about that instead;
   * `onlyForId` limits the close to a bubble that shows that request. */
  close(notify = true, onlyForId?: number): void {
    const view = this.view;
    if (!view) return;
    if (onlyForId !== undefined && this.state?.id !== onlyForId) return;
    const id = this.state?.id;
    this.view = null;
    this.ready = false;
    this.state = null;
    this.size = { width: PERMISSION_BUBBLE_WIDTH, height: 0 };
    try {
      this.options.contentView.removeChildView(view);
    } catch {
      // The window's content view went with the window; the view is destroyed with it.
    }
    if (!view.webContents.isDestroyed()) view.webContents.close();
    if (notify && id !== undefined) this.options.onClose(id);
  }

  private applyBounds(): void {
    if (!this.view) return;
    const { width, height } = this.options.contentView.getBounds();
    this.view.setBounds({
      x: Math.max(0, Math.min(width - this.size.width, Math.round(this.anchor.x))),
      y: Math.max(0, Math.min(height - this.size.height, Math.round(this.anchor.y))),
      width: this.size.width,
      height: this.size.height,
    });
  }

  private sendState(): void {
    const contents = this.view?.webContents;
    if (!contents || contents.isDestroyed() || !this.ready) return;
    contents.send(IPC.PERMISSION_POPUP_STATE, this.state);
  }
}
