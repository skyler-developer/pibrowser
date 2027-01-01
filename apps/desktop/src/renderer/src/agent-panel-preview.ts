// The local file a reply's link opened as a preview, and the link that opened it, so closing the
// preview hands focus back to that link (or to the composer once the link is gone with its reply).

import { useCallback, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { ComposerHandle } from "./Composer";

export interface LocalPreview {
  localPreviewPath: string | null;
  setLocalPreviewPath: Dispatch<SetStateAction<string | null>>;
  openLocalFile: (path: string, trigger: HTMLElement) => void;
  closeLocalFile: () => void;
}

export function useLocalPreview({ inert, composerRef }: {
  inert: boolean;
  composerRef: RefObject<ComposerHandle | null>;
}): LocalPreview {
  const [localPreviewPath, setLocalPreviewPath] = useState<string | null>(null);
  const localPreviewTrigger = useRef<HTMLElement | null>(null);

  // An inert panel cannot be clicked: the preview goes with it instead of staying on top of the
  // overlay that made the panel inert.
  const [seenInert, setSeenInert] = useState(inert);
  if (seenInert !== inert) {
    setSeenInert(inert);
    if (inert) setLocalPreviewPath(null);
  }

  const openLocalFile = useCallback((path: string, trigger: HTMLElement) => {
    localPreviewTrigger.current = trigger;
    setLocalPreviewPath(path);
  }, []);

  const closeLocalFile = useCallback(() => {
    setLocalPreviewPath(null);
    const trigger = localPreviewTrigger.current;
    if (trigger?.isConnected) { trigger.focus({ preventScroll: true }); return; }
    // The link is gone with its reply (the conversation moved on): the composer is the nearest
    // logical place, so focus does not fall back to the document body.
    composerRef.current?.focus({ preventScroll: true });
  }, [composerRef]);

  return { localPreviewPath, setLocalPreviewPath, openLocalFile, closeLocalFile };
}
