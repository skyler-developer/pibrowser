// The composer's own vocabulary: what a draft is made of (text, images, quotes, references,
// capsules), what the editor reports back, and what the panel can ask it to do.

import type { PromptImage, PromptReference } from "../../shared/ipc";
import type { PanelIconName } from "./PanelIcon";

/** An image pasted into the composer. The data URL is both the preview and what the prompt sends. */
export interface ComposerImage {
  id: number;
  name: string;
  mimeType: string;
  dataUrl: string;
}

/** Text selected on a page (F1): quoted into the composer as a chip, never sent by itself.
 * `live` marks the one chip mirroring the page's current selection: a new selection replaces it
 * and a cleared selection removes it. It is never part of the saved draft until it is sent. */
export interface ComposerQuote {
  id: number;
  /** The page it was selected on, for display. */
  origin: string;
  /** The selected text, already trimmed by the shell. */
  text: string;
  live?: boolean;
  /** The page's URL and shell tab, so the prompt can reference the page the text came from. */
  url?: string;
  tabId?: string;
}

export type ComposerReference = Extract<PromptReference, { type: "webpage" }>
  | (Extract<PromptReference, { type: "element" }> & { stale?: true })
  | (Extract<PromptReference, { path: string }> & { title: string });

/** The draft's plain-text labels and pasted images, plus whether any reference chips are present. */
export interface ComposerValue {
  text: string;
  images: ComposerImage[];
  hasReferences: boolean;
}

/** One piece of the editor content in order, for snapshot and restore. Images are editor content
 * (inline chips), so a snapshot carries them at the position they were pasted at. */
export type ComposerSegment = { type: "text"; text: string } | { type: "linebreak" } | { type: "image"; image: ComposerImage } | { type: "quote"; quote: ComposerQuote } | { type: "reference"; reference: ComposerReference } | { type: "capsule"; capsule: ComposerCapsule };

/** A suggestion capsule picked from the empty-chat row (Tabbit's sidebar capsules): the chip shows
 * the icon and label only, and its text form is the prompt, so the prompt never floods the editor
 * and a page selection quoted beside it stays in view. */
export interface ComposerCapsule {
  id: number;
  label: string;
  icon: PanelIconName;
  prompt: string;
}

/** What the panel may ask of the editor. */
export interface ComposerHandle {
  focus(options?: FocusOptions): void;
  clear(): void;
  /** Replaces the draft with the current image chips (kept, as the attachment cards above the
   * text used to be) followed by `text`. */
  setText(text: string): void;
  /** Puts a suggestion capsule in front of the draft as a chip: typed text goes, the other chips
   * (page selection, references, images) stay, and any earlier capsule is replaced. */
  insertCapsule(capsule: ComposerCapsule): void;
  /** The content in order; `restore` puts exactly that back. */
  snapshot(): ComposerSegment[];
  restore(segments: ComposerSegment[]): void;
  /** Keep the insertion point while the search or system picker holds focus. */
  rememberReferenceCaret(): void;
  restoreReferenceCaret(text?: string): void;
  insertReferences(references: ComposerReference[], options?: { preserveSelectionText: boolean }): void;
  /** Keep the draft's insertion point while the screenshot window takes focus. */
  prepareImageInsertion(): (image: PromptImage) => void;
  /** Mirrors the page's live selection as the composer's one live quote chip (F1): a different
   * selection replaces it, the same text keeps it, and `null` (selection cleared) removes it.
   * Returns false when the incoming text is unchanged and the chip stays where it was. */
  updateLiveQuote(origin: string, text: string | null, url?: string, tabId?: string): boolean;
}

/** Facts about the caret that key handling needs; read from the committed editor state. */
export interface ComposerKeyContext {
  isEmpty: boolean;
  isAtEnd: boolean;
  canStartReference: boolean;
}

export interface ComposerProps {
  placeholder: string;
  placeholderCycle?: readonly string[];
  ariaKeyshortcuts: string;
  onChange(value: ComposerValue): void;
  onPasteFilePaths(paths: readonly string[]): void;
  /** Enter without Shift. The browser's line break is suppressed for it. */
  onEnter(event: KeyboardEvent): void;
  /** Sees every key down before the editor acts on it; return true to keep the key from the editor. */
  onKeyDown?(event: KeyboardEvent, context: ComposerKeyContext): boolean;
  onFocus(): void;
  onBlur(): void;
  onCompositionStart(): void;
  onCompositionEnd(): void;
  /** More images were pasted than the limit allows; `count` were dropped. */
  onOverflow(count: number): void;
  /** An image could not be read from the clipboard. */
  onReadFailure(): void;
  /** A pasted image exceeds the per-image size limit and was not added. */
  onTooLarge(limitMb: number): void;
}
