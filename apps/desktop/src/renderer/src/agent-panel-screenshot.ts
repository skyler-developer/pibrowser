// Screenshot Chat: an area captured on the active tab's page becomes an image chip in the draft.
// The capture belongs to the draft it was started for, so a tab or conversation switch discards it.

import { useRef, useState, type RefObject } from "react";
import { MAX_PROMPT_IMAGES, type AreaCaptureResult } from "../../shared/ipc";
import { t } from "./ui-text";
import { conversations } from "./conversations";
import type { ComposerHandle } from "./Composer";

export interface ScreenshotCapture {
  /** An area capture is in flight; the toolbar button reads as busy. */
  capturingScreenshot: boolean;
  captureScreenshot: (onError?: (message: string) => void, onAttached?: () => void) => Promise<void>;
}

export function useScreenshotCapture({ activeTabId, attachmentCount, composerRef, mountedRef, activeTabIdRef, setActionError, requestComposerFocus }: {
  activeTabId: string | undefined;
  /** How many images the draft already carries; a message holds a fixed number. */
  attachmentCount: number;
  composerRef: RefObject<ComposerHandle | null>;
  mountedRef: RefObject<boolean>;
  activeTabIdRef: RefObject<string | undefined>;
  setActionError: (message: string) => void;
  requestComposerFocus: () => void;
}): ScreenshotCapture {
  const screenshotPending = useRef(false);
  const [capturingScreenshot, setCapturingScreenshot] = useState(false);

  const captureScreenshot = async (onError: (message: string) => void = setActionError, onAttached?: () => void): Promise<void> => {
    if (screenshotPending.current) return;
    if (attachmentCount >= MAX_PROMPT_IMAGES) {
      onError(t("一次最多发送 9 张图片，请先移除一张再截图。", "A message can contain up to 9 images. Remove one to attach a screenshot."));
      return;
    }
    const tabId = activeTabId;
    const conversationId = conversations.activeId();
    const insert = composerRef.current?.prepareImageInsertion();
    if (!tabId || !insert) return;
    const belongsToDraft = () => mountedRef.current && activeTabIdRef.current === tabId && conversations.activeId() === conversationId;
    const previousFocus = document.activeElement;
    screenshotPending.current = true;
    setCapturingScreenshot(true);
    setActionError("");
    try {
      let result: AreaCaptureResult;
      try {
        result = await window.piBrowser.shell.captureArea(tabId);
      } catch {
        result = { kind: "unavailable" };
      }
      if (!belongsToDraft()) return;
      if (result.kind === "image") {
        insert(result.image);
        onAttached?.();
        requestComposerFocus();
      } else if (result.kind !== "cancelled") {
        const message = result.kind === "permission"
          ? t("请在系统设置的「屏幕与系统音频录制」中允许 PI 浏览器录制屏幕，然后重试。", "Allow PI Browser in Screen & System Audio Recording in System Settings, then try again.")
          : result.kind === "blocked"
            ? t("此网站已加入「AI 不可访问的网站」名单，无法使用截图对话。", "Screenshot Chat is unavailable on sites blocked from AI access.")
            : t("无法打开截图对话，请重试。", "Could not open Screenshot Chat. Try again.");
        onError(message);
      }
    } finally {
      screenshotPending.current = false;
      if (mountedRef.current) setCapturingScreenshot(false);
      if (belongsToDraft() && document.hasFocus() && previousFocus instanceof HTMLElement && previousFocus.isConnected && document.activeElement === document.body) {
        previousFocus.focus({ preventScroll: true });
      }
    }
  };

  return { capturingScreenshot, captureScreenshot };
}
