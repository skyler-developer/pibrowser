// The shell's tooltip, in a native view of its own. Page content is a native view stacked over the shell
// renderer, so a tooltip that reaches into the page area has to be native as well; every shell tooltip
// goes through this view, so they all look the same. The shell places and measures the tooltip
// (renderer/TooltipLayer.tsx); this class sizes the view around that box, keeps the view on top of the
// page views and relays the state to the view's renderer (renderer/ShellTooltipView.tsx).

import { WebContentsView, type View } from "electron";
import { IPC, SHELL_TOOLTIP_FACING_MARGIN, SHELL_TOOLTIP_MARGIN, type ShellTooltipState } from "../shared/ipc";

export class ShellTooltip {
  private view: WebContentsView | null = null;
  /** Set once the view's renderer loaded; a tooltip asked for earlier is refused. */
  private ready = false;

  constructor(private readonly options: {
    contentView: View;
    preload: string;
    load: (contents: WebContentsView["webContents"]) => Promise<void>;
    /** Called after a press inside the view hid the tooltip; the shell then drops its shown state. */
    concealed: () => void;
  }) {}

  /** Creates, attaches and loads the view. Nothing is shown until the shell places a tooltip. */
  load(): Promise<boolean> {
    const view = new WebContentsView({ webPreferences: {
      preload: this.options.preload,
      sandbox: true,
      additionalArguments: ["--pibrowser-shell-tooltip"],
    } });
    // Only the tooltip and its shadow are painted; the rest of the view lets what is below show through.
    view.setBackgroundColor("#00000000");
    view.setVisible(false);
    // The view takes the pointer across its whole bounds, margins included. In the margin the pointer has
    // left the described element, so the shell hides the view before anything under the margins could be
    // clicked. A tooltip shown by keyboard focus has no such pointer, so a press inside the view is also
    // reported by the view (SHELL_TOOLTIP_POINTER) and hides it; the press itself is lost.
    const contents = view.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-frame-navigate", (event) => event.preventDefault());
    contents.on("render-process-gone", () => this.destroy());
    contents.ipc.on(IPC.SHELL_TOOLTIP_READY, (event) => {
      // The shell asks again for the tooltip it is holding; nothing is kept here to resend.
      if (!event.sender.isDestroyed()) event.sender.send(IPC.SHELL_TOOLTIP_STATE, null);
    });
    contents.ipc.on(IPC.SHELL_TOOLTIP_POINTER, () => {
      this.hide();
      this.options.concealed();
    });
    this.view = view;
    this.options.contentView.addChildView(view);
    return this.options.load(contents).then(() => {
      this.ready = true;
      return true;
    }, (error: unknown) => {
      // Closing a window while its tooltip is still loading rejects the load with ERR_FAILED. That
      // is ordinary teardown, not a tooltip failure worth surfacing over the user's current task.
      if (this.view && !this.view.webContents.isDestroyed()) console.error("shell tooltip view failed to load; tooltips fall back to the native title", error);
      this.destroy();
      return false;
    });
  }

  /** Shows the tooltip; false when the view is not loaded yet, and nothing is shown then. */
  show(state: ShellTooltipState): boolean {
    const view = this.view;
    if (!view || !this.ready) return false;
    const margin = SHELL_TOOLTIP_MARGIN;
    const facing = SHELL_TOOLTIP_FACING_MARGIN;
    // The side facing the described element gets only room for the arrow: covering that element would
    // make the pointer leave it, which hides the tooltip, which uncovers it again.
    const [left, top, right, bottom] = [state.side === "right" ? facing : margin, state.side === "bottom" ? facing : margin, state.side === "left" ? facing : margin, state.side === "top" ? facing : margin];
    view.setBounds({
      x: Math.round(state.left) - left,
      y: Math.round(state.top) - top,
      width: Math.ceil(state.width) + left + right,
      height: Math.ceil(state.height) + top + bottom,
    });
    // The view keeps its last frame while hidden: empty it first, so a tooltip shown over another one
    // never paints the previous text at the new position.
    if (view.getVisible()) view.webContents.send(IPC.SHELL_TOOLTIP_STATE, null);
    view.webContents.send(IPC.SHELL_TOOLTIP_STATE, state);
    if (!view.getVisible()) {
      // Page views created since the last show stack above it; re-attach so the tooltip stays on top.
      this.options.contentView.removeChildView(view);
      this.options.contentView.addChildView(view);
      view.setVisible(true);
    }
    return true;
  }

  /** Removes the tooltip. The view is also emptied, so a later show never flashes the previous one. */
  hide(): void {
    const view = this.view;
    if (!view) return;
    if (!view.webContents.isDestroyed()) view.webContents.send(IPC.SHELL_TOOLTIP_STATE, null);
    view.setVisible(false);
  }

  destroy(): void {
    const view = this.view;
    this.view = null;
    this.ready = false;
    if (!view) return;
    this.options.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }
}
