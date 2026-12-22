import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { app, BrowserWindow, clipboard, ClipboardItem, desktopCapturer, dialog, screen, systemPreferences, webContents } from "electron";
import { IPC, MAX_PROMPT_IMAGE_BYTES, type AreaCaptureApi, type AreaCaptureResult } from "../shared/ipc";
import { t } from "./ui-text";

export const CAPTURE_ACCELERATOR = "Alt+CmdOrCtrl+E";

export function isCaptureShortcut(input: Electron.Input): boolean {
  const mac = process.platform === "darwin";
  return input.type === "keyDown" && input.code === "KeyE" && input.alt && !input.shift &&
    input.meta === mac && input.control !== mac && !input.isComposing && !input.isAutoRepeat;
}

const MAX_CAPTURE_EDGE = 4096;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function capturePermissionDenied(): boolean {
  if (process.platform !== "darwin") return false;
  const access = systemPreferences.getMediaAccessStatus("screen");
  return access === "denied" || access === "restricted";
}

function pngBytes(input: unknown): Buffer<ArrayBuffer> | null {
  if (!(input instanceof Uint8Array) || input.length < 24 || input.length > MAX_PROMPT_IMAGE_BYTES) return null;
  const png = Buffer.from(input);
  if (!png.subarray(0, 8).equals(PNG_SIGNATURE) || png.toString("ascii", 12, 16) !== "IHDR") return null;
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  return width > 0 && height > 0 && width <= MAX_CAPTURE_EDGE && height <= MAX_CAPTURE_EDGE ? png : null;
}

function captureName(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `SelectedImage_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.png`;
}

/** Owns one display snapshot at a time. A dedicated window covers native page views and keeps the
 * uncropped frame out of the browser renderer and the Agent. It is destroyed as soon as it settles. */
export class AreaCapture {
  private active?: { owner: BrowserWindow; finish: (result: AreaCaptureResult, restoreFocus?: boolean) => void };

  cancel(owner: BrowserWindow): void {
    if (this.active?.owner === owner) this.active.finish({ kind: "cancelled" }, false);
  }

  get isOpen(): boolean {
    return this.active !== undefined;
  }

  open(owner: BrowserWindow): Promise<AreaCaptureResult> {
    if (this.active || owner.isDestroyed()) return Promise.resolve({ kind: "cancelled" });

    const ownerWasFocused = owner.isFocused();
    const previousContents = ownerWasFocused ? webContents.getFocusedWebContents() : null;
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const { bounds, scaleFactor } = display;
    const scale = Math.min(scaleFactor, MAX_CAPTURE_EDGE / Math.max(bounds.width, bounds.height));
    let overlay: BrowserWindow | undefined;
    let snapshot = "";
    let completing = false;
    let showing = false;

    return new Promise((resolve) => {
      const cancel = () => finish({ kind: "cancelled" });
      const finish = (result: AreaCaptureResult, restoreFocus = true) => {
        if (this.active?.finish !== finish) return;
        this.active = undefined;
        snapshot = "";
        clearTimeout(startupTimeout);
        owner.off("closed", cancel);
        screen.off("display-removed", cancel);
        screen.off("display-metrics-changed", cancel);
        if (overlay && !overlay.isDestroyed()) overlay.destroy();
        if (!owner.isDestroyed()) {
          if (result.kind === "image") {
            if (owner.isMinimized()) owner.restore();
            owner.focus();
            owner.webContents.focus();
          } else if (restoreFocus && ownerWasFocused && !owner.isMinimized()) {
            owner.focus();
            if (previousContents && !previousContents.isDestroyed()) previousContents.focus();
          }
        }
        resolve(result);
      };
      const startupTimeout = setTimeout(() => finish({ kind: capturePermissionDenied() ? "permission" : "unavailable" }), 8000);
      this.active = { owner, finish };
      owner.once("closed", cancel);
      screen.on("display-removed", cancel);
      screen.on("display-metrics-changed", cancel);

      const begin = async () => {
        const sources = await desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: { width: Math.round(bounds.width * scale), height: Math.round(bounds.height * scale) },
        });
        if (this.active?.finish !== finish) return;
        const source = sources.find((entry) => entry.display_id === String(display.id))
          ?? (sources.length === 1 && screen.getAllDisplays().length === 1 ? sources[0] : undefined);
        if (!source || source.thumbnail.isEmpty() || capturePermissionDenied()) {
          finish({ kind: capturePermissionDenied() ? "permission" : "unavailable" });
          return;
        }
        snapshot = source.thumbnail.toDataURL();
        const window = new BrowserWindow({
          ...bounds, title: t("截图对话", "Screenshot Chat"), show: false, frame: false,
          autoHideMenuBar: true, resizable: false, movable: false, skipTaskbar: true,
          fullscreenable: false, hasShadow: false, enableLargerThanScreen: true, backgroundColor: "#2e2e2e",
          webPreferences: {
            preload: join(import.meta.dirname, "../preload/index.js"), sandbox: true,
            partition: "pibrowser-area-capture", additionalArguments: ["--pibrowser-area-capture"],
          },
        });
        overlay = window;
        window.setAlwaysOnTop(true, "screen-saver");
        if (process.platform === "darwin") window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
        const contents = window.webContents;
        contents.setIgnoreMenuShortcuts(true);
        contents.setWindowOpenHandler(() => ({ action: "deny" }));
        contents.on("will-frame-navigate", (event) => event.preventDefault());
        window.on("closed", cancel);
        contents.on("render-process-gone", () => finish({ kind: "unavailable" }));
        contents.ipc.handle(IPC.AREA_CAPTURE_SNAPSHOT, (event) => event.senderFrame === contents.mainFrame && snapshot ? {
          dataUrl: snapshot, cursor: { x: cursor.x - bounds.x, y: cursor.y - bounds.y },
        } : null);
        contents.ipc.on(IPC.AREA_CAPTURE_READY, (event) => {
          if (this.active?.finish !== finish || event.senderFrame !== contents.mainFrame || showing) return;
          clearTimeout(startupTimeout);
          window.show();
          window.focus();
          showing = true;
        });
        contents.ipc.on(IPC.AREA_CAPTURE_CANCEL, (event) => {
          if (event.senderFrame === contents.mainFrame && !completing) cancel();
        });
        contents.ipc.on(IPC.AREA_CAPTURE_COPY_COLOR, (event, color: unknown) => {
          if (this.active?.finish === finish && event.senderFrame === contents.mainFrame && typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)) {
            void clipboard.writeText(color).catch(() => undefined);
          }
        });
        contents.ipc.handle(IPC.AREA_CAPTURE_COMPLETE, async (event, action: unknown, payload: unknown): ReturnType<AreaCaptureApi["complete"]> => {
          if (this.active?.finish !== finish || event.senderFrame !== contents.mainFrame || completing) return "cancelled";
          const png = pngBytes(payload);
          if (!png) return "failed";
          completing = true;
          try {
            if (action === "attach") {
              finish({ kind: "image", image: { name: captureName(), mimeType: "image/png", data: png.toString("base64") } });
            } else if (action === "copy") {
              await clipboard.write([new ClipboardItem({ "image/png": new Blob([png], { type: "image/png" }) })]);
              cancel();
            } else if (action === "save") {
              const path = join(app.getPath("downloads"), captureName());
              const choice = await dialog.showSaveDialog(window, { defaultPath: path, filters: [{ name: "PNG", extensions: ["png"] }] });
              if (this.active?.finish !== finish || choice.canceled || !choice.filePath) return "cancelled";
              await writeFile(choice.filePath, png);
              cancel();
            } else return "failed";
            return "done";
          } catch {
            return "failed";
          } finally {
            completing = false;
          }
        });
        const rendererUrl = process.env.ELECTRON_RENDERER_URL;
        if (rendererUrl) await window.loadURL(new URL("?view=area-capture", rendererUrl).href);
        else await window.loadFile(join(import.meta.dirname, "../renderer/index.html"), { query: { view: "area-capture" } });
      };
      void begin().catch(() => finish({ kind: capturePermissionDenied() ? "permission" : "unavailable" }));
    });
  }
}
