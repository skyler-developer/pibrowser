// The panel's preview of one local image an agent reply linked to: a modal inside the panel, opened
// from a file link in a local-mode reply (Tabbit 2.2.29's reference-preview dialog). The main
// process reads the file behind the same roots the reveal action accepts and answers with a data
// URL or a reason, so the renderer never touches file:// and a path outside those roots shows a note
// instead of bytes. Nothing here enters the model context or a replay export.

import { useEffect, useRef, useState } from "react";
import type { LocalFilePreview } from "../../shared/ipc";
import { PanelIcon } from "./PanelIcon";
import { IS_MAC } from "./platform";
import { t } from "./ui-text";

/** Zoom steps as a multiple of the fitted size; 1 shows the whole image fitted into the dialog. */
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3;
const ZOOM_STEPS = [ZOOM_MIN, 0.75, 1, 1.5, 2, ZOOM_MAX] as const;
/** How long the read may take before the dialog stops waiting for it (a stalled volume, say); a result
 * that arrives later still replaces the note, so a slow read heals itself. A read that answers in
 * time stops the clock: an open preview must not be replaced by the note half a minute later. */
const READ_TIMEOUT_MS = 30_000;

const REVEAL_ACTION = IS_MAC ? t("在 Finder 中显示", "Show in Finder") : t("在文件夹中显示", "Show in folder");
const RESET_ZOOM = t("恢复原比例", "Reset zoom");
const REVEAL_FAILED = IS_MAC
  ? t("无法在 Finder 中显示这个文件，请检查文件是否仍存在。", "Could not show this file in Finder. Check that the file still exists.")
  : t("无法在文件夹中显示这个文件，请检查文件是否仍存在。", "Could not show this file in the folder. Check that the file still exists.");

type PreviewFailure = Extract<LocalFilePreview, { ok: false }>["reason"];

/** Why a file has no preview, in the user's words. */
function failureText(reason: PreviewFailure): string {
  switch (reason) {
    case "invalid": return t("无法识别这个文件路径。", "This file path could not be read.");
    case "outside": return t("这个文件不在交付目录或项目目录内，无法预览。", "This file is outside the deliverables and project folders, so it cannot be previewed.");
    case "missing": return t("文件已不存在，可能已被移动或删除。", "The file no longer exists; it may have been moved or deleted.");
    case "not-file": return t("这不是一个文件，无法预览。", "This is not a file, so it cannot be previewed.");
    case "too-large": return t("图片超过 16 MB，无法预览。", "The image is larger than 16 MB, so it cannot be previewed.");
    case "too-many-pixels": return t("图片像素过多（超过 3200 万像素），无法预览。", "The image has more than 32 megapixels, so it cannot be previewed.");
    case "not-image": return t("当前文件不支持预览（仅支持图片）。", "This file cannot be previewed (images only).");
    case "denied": return t("没有读取这个文件的权限。", "This file cannot be read with the current permissions.");
    case "unreadable": return t("读取文件失败。", "The file could not be read.");
  }
}

/** The last segment of a path, for the header before the main process answers with the real name. */
function fileNameOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function LocalFilePreview({ path, onClose }: { path: string; onClose: () => void }) {
  const dialog = useRef<HTMLDivElement | null>(null);
  const closeButton = useRef<HTMLButtonElement | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  const [result, setResult] = useState<LocalFilePreview | null>(null);
  const [revealError, setRevealError] = useState("");
  const [zoom, setZoom] = useState(1);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    let current = true;
    let settled = false;
    const timer = window.setTimeout(() => { if (current && !settled) setResult({ ok: false, reason: "unreadable" }); }, READ_TIMEOUT_MS);
    const settle = (value: LocalFilePreview) => {
      settled = true;
      window.clearTimeout(timer);
      if (current) setResult(value);
    };
    void window.piBrowser.agent.previewFile(path).then(settle, () => settle({ ok: false, reason: "unreadable" }));
    return () => { current = false; window.clearTimeout(timer); };
  }, [path]);

  // The area the image fits into: the scroller's content box, which already excludes its padding.
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[entries.length - 1]?.contentRect;
      if (rect) setBox({ width: rect.width, height: rect.height });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // A preview can sit on top of the expanded-table dialog, so it takes these keys in the capture
      // phase and stops them there: one Escape closes the top layer only.
      if (event.key === "Escape") {
        event.stopImmediatePropagation();
        onClose();
        return;
      }
      // Ctrl/⌘/Alt + Tab belongs to the shell's own tab switching, which stays available.
      if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey) return;
      event.stopImmediatePropagation();
      // The dialog is modal for the panel: Tab cycles its buttons instead of reaching the panel behind it.
      const focusable = Array.from(dialog.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? []);
      if (!focusable.length) return;
      const current = focusable.indexOf(document.activeElement as HTMLElement);
      const next = event.shiftKey ? (current <= 0 ? focusable.length - 1 : current - 1) : (current + 1) % focusable.length;
      event.preventDefault();
      focusable[next]?.focus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const step = (direction: -1 | 1) => {
    setZoom((value) => {
      const index = ZOOM_STEPS.indexOf(value as (typeof ZOOM_STEPS)[number]);
      const from = index === -1 ? ZOOM_STEPS.indexOf(1) : index;
      return ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, from + direction))] ?? value;
    });
  };

  // Fit the whole image into the dialog without enlarging a small one; zoom multiplies that size.
  // An image that reports no intrinsic size (an SVG that declares neither width nor height) has
  // nothing to fit: it takes the dialog's width instead, so it stays visible and the zoom steps
  // still scale it. Until the image reports anything, the stylesheet does the fitting.
  const size = natural && box && natural.width > 0 && natural.height > 0 ? { natural, box } : null;
  const fit = size ? Math.min(1, size.box.width / size.natural.width, size.box.height / size.natural.height) : 1;
  const width = size
    ? Math.max(1, Math.round(size.natural.width * fit * zoom))
    : natural && box ? Math.max(1, Math.round(box.width * zoom)) : undefined;

  const reveal = () => {
    const target = result?.ok ? result.path : path;
    void window.piBrowser.agent.reveal(target).then(() => setRevealError(""), () => setRevealError(REVEAL_FAILED));
  };

  return (
    <div
      ref={dialog}
      // The expanded table's dialog classes give the same panel-modal surface (backdrop, glass body,
      // header); `.local-preview` is what tells the two apart.
      className="md-table-dialog local-preview"
      role="dialog"
      aria-modal="true"
      aria-label={t("预览本地文件", "Preview local file")}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="md-table-dialog-body local-preview-body">
        <div className="md-table-dialog-head">
          <span className="md-table-dialog-title" title={result?.ok ? result.path : path}>{result?.ok ? result.name : fileNameOf(path)}</span>
          <div className="md-code-actions">
            <button type="button" className="md-code-action local-preview-reveal" title={REVEAL_ACTION} aria-label={REVEAL_ACTION} onClick={reveal}>
              <PanelIcon name="folder" />
              <span className="local-preview-reveal-label">{REVEAL_ACTION}</span>
            </button>
            <button ref={closeButton} type="button" className="md-code-action" aria-label={t("关闭", "Close")} onClick={onClose}>
              <PanelIcon name="close" />
            </button>
          </div>
        </div>
        <div ref={scroller} className="local-preview-scroll">
          {!result ? (
            <p className="local-preview-note" role="status">
              <PanelIcon name="spinner" />
              {t("正在读取文件…", "Reading the file…")}
            </p>
          ) : !result.ok ? (
            <p className="local-preview-note" role="status">{failureText(result.reason)}</p>
          ) : (
            <img
              className="local-preview-image"
              src={result.dataUrl}
              alt={result.name}
              // Before the image reports its size the stylesheet fits it; afterwards the width is
              // computed, so the fit clamps have to step aside for the zoomed size.
              style={width ? { width: `${width}px`, maxWidth: "none", maxHeight: "none" } : undefined}
              onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
              onError={() => setResult({ ok: false, reason: "unreadable" })}
            />
          )}
        </div>
        {result?.ok ? (
          <div className="local-preview-zoom" role="group" aria-label={t("缩放", "Zoom")}>
            <button type="button" className="md-code-action local-preview-step" aria-label={t("缩小", "Zoom out")} disabled={zoom <= ZOOM_MIN} onClick={() => step(-1)}>−</button>
            {/* Stays reachable at the fitted size (aria-disabled, not disabled) and names the current
                zoom, so keyboard and screen-reader users can read it. */}
            <button type="button" className="md-code-action local-preview-reset" title={RESET_ZOOM} aria-label={RESET_ZOOM + " " + Math.round(zoom * 100) + "%"} aria-disabled={zoom === 1} onClick={() => { if (zoom !== 1) setZoom(1); }}>{Math.round(zoom * 100)}%</button>
            <button type="button" className="md-code-action local-preview-step" aria-label={t("放大", "Zoom in")} disabled={zoom >= ZOOM_MAX} onClick={() => step(1)}>+</button>
          </div>
        ) : null}
        {revealError ? <p className="local-preview-note local-preview-reveal-error" role="alert">{revealError}</p> : null}
      </div>
    </div>
  );
}
