// The composer's unsubmitted content: what the editor holds right now, and the draft each
// conversation keeps while another one is on screen. The panel hands the editor's reports in and
// reads the rest; nothing here reaches back into the panel.

import { useCallback, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { conversations } from "./conversations";
import type { ComposerHandle, ComposerImage, ComposerValue } from "./Composer";

export type DraftSegments = ReturnType<ComposerHandle["snapshot"]>;

export interface ComposerDraft {
  /** The draft's text, as the editor reports it. */
  input: string;
  setInput: Dispatch<SetStateAction<string>>;
  /** The same text for callbacks that must not read a stale render. */
  inputRef: RefObject<string>;
  /** The draft's pasted images; the draft lives in the composer, these mirror what it reports. */
  attachments: ComposerImage[];
  hasReferences: boolean;
  setHasReferences: Dispatch<SetStateAction<boolean>>;
  /** Full paths pasted as files: local context that must stay out of remote search suggestions,
   *  including after editing the surrounding text or restoring a draft from another tab. */
  pastedFilePaths: ReadonlySet<string>;
  setPastedFilePaths: Dispatch<SetStateAction<ReadonlySet<string>>>;
  /** The new-tab search rows for the current draft, with the tab and draft they were fetched for. */
  completions: { tabId: string; draft: string; rows: string[] } | null;
  setCompletions: Dispatch<SetStateAction<{ tabId: string; draft: string; rows: string[] } | null>>;
  composerActionsDismissed: boolean;
  setComposerActionsDismissed: Dispatch<SetStateAction<boolean>>;
  /** An IME composition is in flight; keys and suggestions wait for it. */
  composerComposing: boolean;
  setComposerComposing: Dispatch<SetStateAction<boolean>>;
  /** Puts a draft back into the conversation it belongs to, with the reason it came back. */
  restoreDraft: (id: string, segments: DraftSegments, message: string) => void;
  /** Keeps a conversation's draft for when it comes back on screen. */
  saveDraft: (id: string, segments: DraftSegments) => void;
  draftFor: (id: string) => DraftSegments | undefined;
  /** The message a restored draft came back with; reading it takes it off the conversation. */
  takeDraftError: (id: string) => string | undefined;
  setDraftText: (text: string) => void;
  clearDraft: () => void;
  composerChange: (value: ComposerValue) => void;
}

export function useComposerDraft({ composerRef, shownId, setActionError }: {
  composerRef: RefObject<ComposerHandle | null>;
  /** The conversation on screen; a draft restored for another one waits in the store. */
  shownId: RefObject<string>;
  setActionError: (message: string) => void;
}): ComposerDraft {
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<ComposerImage[]>([]);
  const [hasReferences, setHasReferences] = useState(false);
  const [pastedFilePaths, setPastedFilePaths] = useState<ReadonlySet<string>>(new Set());
  const [completions, setCompletions] = useState<{ tabId: string; draft: string; rows: string[] } | null>(null);
  const [composerActionsDismissed, setComposerActionsDismissed] = useState(false);
  const [composerComposing, setComposerComposing] = useState(false);
  /** Each conversation owns its unsubmitted editor content; switching tabs never leaks a draft. */
  const drafts = useRef(new Map<string, DraftSegments>());
  const draftErrors = useRef(new Map<string, string>());
  // Programmatic text changes go to the editor, which reports the draft back through its onChange.
  const inputRef = useRef("");

  const restoreDraft = useCallback((id: string, segments: DraftSegments, message: string) => {
    const visible = shownId.current === id && conversations.activeId() === id;
    const kept = (visible ? composerRef.current?.snapshot() : drafts.current.get(id)) ?? [];
    const restored = [...segments, ...(segments.length && kept.length ? [{ type: "linebreak" as const }] : []), ...kept];
    if (visible) {
      composerRef.current?.restore(restored);
      setActionError(message);
    } else {
      drafts.current.set(id, restored);
      draftErrors.current.set(id, message);
    }
  }, [composerRef, setActionError, shownId]);

  const saveDraft = useCallback((id: string, segments: DraftSegments) => {
    drafts.current.set(id, segments);
  }, []);

  const draftFor = useCallback((id: string) => drafts.current.get(id), []);

  const takeDraftError = useCallback((id: string) => {
    const error = draftErrors.current.get(id);
    if (error) draftErrors.current.delete(id);
    return error;
  }, []);

  const setDraftText = (text: string) => {
    inputRef.current = text;
    setInput(text);
    composerRef.current?.setText(text);
  };

  const clearDraft = useCallback(() => {
    inputRef.current = "";
    setInput("");
    setAttachments([]);
    setHasReferences(false);
    composerRef.current?.clear();
  }, [composerRef]);

  const composerChange = (value: ComposerValue) => {
    inputRef.current = value.text;
    if (value.text.trim() !== input.trim()) setCompletions(null);
    setInput(value.text);
    setAttachments(value.images);
    setHasReferences(value.hasReferences);
    setComposerActionsDismissed(false);
  };

  return {
    input, setInput, inputRef, attachments, hasReferences, setHasReferences,
    pastedFilePaths, setPastedFilePaths, completions, setCompletions,
    composerActionsDismissed, setComposerActionsDismissed, composerComposing, setComposerComposing,
    restoreDraft, saveDraft, draftFor, takeDraftError, setDraftText, clearDraft, composerChange,
  };
}
