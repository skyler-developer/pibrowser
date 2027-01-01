import { t } from "./ui-text";
import { MAX_PROMPT_IMAGE_BYTES, MAX_PROMPT_IMAGES } from "../../shared/ipc";
// The composer: a plain-text editor (Lexical) that holds selection quotes, tab references and pasted
// images as inline chips, the way Tabbit's input does (B-003: a pasted image is a mention chip in the
// text flow, not a card above it). A chip is an atomic inline node: the caret steps over it, Backspace
// removes it whole, and it copies as its text form.
//
// The typed text and the images are read from the editor state and reported through `onChange`, so
// the panel never keeps a second copy of the draft. The structured form (`segmentsHtml`) is built
// from the same state when the prompt is sent.
import { Component, forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type JSX, type ReactNode, type Ref } from "react";
import {
  $addUpdateTag, $getNodeByKey, $getRoot, $getSelection, $isElementNode, $isRangeSelection, $isTextNode, $setSelection,
  BLUR_COMMAND, COMMAND_PRIORITY_HIGH, FOCUS_COMMAND, KEY_DOWN_COMMAND, KEY_ENTER_COMMAND,
  CLEAR_HISTORY_COMMAND, PASTE_COMMAND, PASTE_TAG, ParagraphNode, SKIP_DOM_SELECTION_TAG, SKIP_SELECTION_FOCUS_TAG, mergeRegister,
  type LexicalEditor, type PasteCommandType,
} from "lexical";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";

/** Most selected text one quote chip carries; longer selections are cut and marked. */
const MAX_QUOTE_CHARS = 2000;

const PLACEHOLDER_CYCLE_MS = 3000;

import { $createImageChipNode, $createQuoteChipNode, $createReferenceChipNode, CapsuleChipNode, ImageChipNode, QuoteChipNode, ReferenceChipNode } from "./composer-nodes";
import { readValue, readSegments, $writeSegments, $isCaretAtEnd } from "./composer-serialize";
import type { ComposerHandle, ComposerImage, ComposerProps, ComposerQuote, ComposerSegment, ComposerValue } from "./composer-types";

export type { ComposerCapsule, ComposerHandle, ComposerImage, ComposerKeyContext, ComposerProps, ComposerQuote, ComposerReference, ComposerSegment, ComposerValue } from "./composer-types";
export { segmentsHtml, segmentsMarkup } from "./composer-serialize";


function sameImages(a: ComposerImage[], b: ComposerImage[]): boolean {
  return a.length === b.length && a.every((image, index) => {
    const other = b[index];
    return other !== undefined && image.id === other.id && image.mimeType === other.mimeType && image.dataUrl === other.dataUrl;
  });
}

let nextImageId = 1;
let liveQuoteId = 0;

/** The editor's live quote chip, if any: the one mirroring the page's current selection (F1). */
function findLiveQuoteNode(editor: LexicalEditor): QuoteChipNode | null {
  let found: QuoteChipNode | null = null;
  editor.getEditorState().read(() => {
    const root = $getRoot();
    for (const paragraph of root.getChildren()) {
      if (!$isElementNode(paragraph)) continue;
      for (const child of paragraph.getChildren()) {
        if (child instanceof QuoteChipNode && child.__quote.live) {
          found = child;
          return;
        }
      }
    }
  });
  return found;
}

/** Removes a chip together with the space that follows it, so replacing one leaves no gap. */
function removeChip(node: QuoteChipNode): void {
  const next = node.getNextSibling();
  if (next && $isTextNode(next) && next.getTextContent().startsWith(" ")) {
    const rest = next.getTextContent().slice(1);
    if (rest === "") next.remove();
    else next.setTextContent(rest);
  }
  node.remove();
}

/** Appends a quote chip at the end, placing the caret only when the editor is focused. */
function rootAppendQuote(quote: ComposerQuote, select: boolean): void {
  const root = $getRoot();
  const last = root.getLastChild();
  if ($isElementNode(last)) {
    last.append($createQuoteChipNode(quote));
  } else {
    const paragraph = new ParagraphNode();
    paragraph.append($createQuoteChipNode(quote));
    root.append(paragraph);
  }
  if (select) root.selectEnd();
}

/** Appends image chips at the end when the editor has no caret (the panel is not focused); the
 * selection follows the same focused rule as `$writeSegments` (B-032). */
function rootAppendImages(images: ComposerImage[], select: boolean): void {
  const root = $getRoot();
  const existing = root.getLastChild();
  const last = $isElementNode(existing) ? existing : root.append(new ParagraphNode());
  for (const image of images) last.append($createImageChipNode(image));
  if (select) root.selectEnd();
  else $setSelection(null);
}

function $canStartReference(): boolean {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return true;
  const { anchor } = selection;
  const node = anchor.getNode();
  if ($isTextNode(node) && anchor.offset > 0) return /\s/.test(node.getTextContent().charAt(anchor.offset - 1));
  const previous = $isElementNode(node) ? node.getChildAtIndex(anchor.offset - 1) : node.getPreviousSibling();
  return !$isTextNode(previous) || /\s$/.test(previous.getTextContent());
}

// ---------------------------------------------------------------- plugins

/** All editor behaviour that is not Lexical's own: Enter submits, pasted images become inline
 * chips, Tab leaves the editor, and the draft is reported to the panel. */
const readDataUrl = (file: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("image could not be read"));
    reader.readAsDataURL(file);
  });

const isComposing = (event: KeyboardEvent | null) => event !== null && (event.isComposing || event.keyCode === 229);

function Editor({ props, handleRef }: { props: ComposerProps; handleRef: Ref<ComposerHandle> }) {
  const [editor] = useLexicalComposerContext();
  const [empty, setEmpty] = useState(true);
  const cycle = props.placeholderCycle;
  const cycleKey = cycle ? cycle.join("\n") : "";
  const cycleLength = cycle?.length ?? 0;
  const [cycleStep, setCycleStep] = useState({ key: cycleKey, index: 0 });
  const cycleIndex = cycleStep.key === cycleKey ? cycleStep.index : 0;
  const [hidden, setHidden] = useState(() => document.hidden);
  const lastReported = useRef<ComposerValue>({ text: "", images: [], hasReferences: false });
  const referenceCaret = useRef<ReturnType<typeof $getSelection>>(null);
  // Commands are registered once; the callbacks are read through a ref so they stay current.
  const propsRef = useRef(props);
  useEffect(() => {
    propsRef.current = props;
  });

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    if (cycleLength < 2 || !empty || hidden) return;
    const timer = window.setTimeout(() => setCycleStep((step) => ({ key: cycleKey, index: (step.key === cycleKey ? step.index : 0) + 1 })), PLACEHOLDER_CYCLE_MS);
    return () => window.clearTimeout(timer);
  }, [cycleKey, cycleLength, cycleIndex, empty, hidden]);

  /** Reports the draft (typed text + inline image chips) to the panel; the editor's update listener
   * is the only trigger, so text and images can never stale against each other. */
  const report = useCallback(() => {
    const value = readValue(editor.getEditorState());
    const { text, images, hasReferences } = value;
    setEmpty(text === "" && images.length === 0);
    const last = lastReported.current;
    if (last.text === text && last.hasReferences === hasReferences && sameImages(last.images, images)) return;
    lastReported.current = value;
    propsRef.current.onChange(value);
  }, [editor]);

  /** Whether the editor (and only it) holds focus right now; the write paths keep the caret only
   * when it does, so a background write cannot pull focus into the editor (B-032). */
  const editorFocused = useCallback(() => document.activeElement === editor.getRootElement(), [editor]);

  /** Runs a programmatic rewrite of the whole editor state, telling the callback whether the
   * editor holds focus. On an unfocused editor (a background draft restore during a tab switch,
   * B-032) the update carries skip-selection-focus so Lexical's $updateDOMSelection does not pull
   * focus out of the omnibox into the editor. */
  const rewrite = useCallback((fn: (focused: boolean) => void) => {
    const focused = editorFocused();
    editor.update(() => fn(focused), focused ? undefined : { tag: SKIP_SELECTION_FOCUS_TAG });
  }, [editor, editorFocused]);

  const restoreReferenceSelection = useCallback(() => {
    const saved = referenceCaret.current;
    referenceCaret.current = null;
    const selection = $isRangeSelection(saved) && $getNodeByKey(saved.anchor.key)?.isAttached() && $getNodeByKey(saved.focus.key)?.isAttached()
      ? saved : $getRoot().selectEnd();
    selection.dirty = true;
    $setSelection(selection);
    return selection;
  }, []);

  /** Returns focus to the editing surface. Lexical's own `focus()` restores its selection and
   * leaves focusing the root element to its DOM reconciliation, which does not guarantee the root
   * keeps focus after a popup (picker, mention list) unmounts; the root element is focused here
   * first. Scroll options belong to the root element as well. */
  const focusRoot = useCallback((preventScroll?: boolean) => {
    editor.getRootElement()?.focus({ preventScroll });
    editor.focus();
  }, [editor]);

  useImperativeHandle(handleRef, () => ({
    focus: (options) => focusRoot(options?.preventScroll),
    // Clearing is the shell's own act (a sent prompt), so it leaves no undo entry that would bring
    // the sent draft back.
    clear: () => {
      rewrite((focused) => $writeSegments([], focused));
      editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined);
    },
    setText: (text) => {
      rewrite((focused) => {
        // Chips are the user's context, not typed text: replacing the text keeps images (the way the
        // attachment cards above the text survived a setText, B-003), page selections and references,
        // so a suggestion picked after a page selection still quotes the selection (F1).
        const chips: ComposerSegment[] = [];
        for (const segment of readSegments(editor.getEditorState())) {
          if (segment.type === "image" || segment.type === "quote" || segment.type === "reference" || segment.type === "capsule") chips.push(segment);
        }
        $writeSegments([...chips, { type: "text", text }], focused);
      });
    },
    insertCapsule: (capsule) => {
      rewrite((focused) => {
        const chips: ComposerSegment[] = [];
        for (const segment of readSegments(editor.getEditorState())) {
          if (segment.type === "capsule") continue;
          if (segment.type === "image" || segment.type === "quote" || segment.type === "reference") chips.push(segment);
        }
        // The capsule leads, the way Tabbit orders its chips, so the prompt precedes the quoted
        // selection in what is sent and the user row.
        $writeSegments([{ type: "capsule", capsule }, ...chips], focused);
      });
    },
    snapshot: () => readSegments(editor.getEditorState()),
    // A restored draft is the shell's doing, like a clear: it leaves no undo entry. Unfocused
    // restores (a tab switch) keep no selection and skip selection-focus (B-032).
    restore: (segments) => {
      rewrite((focused) => $writeSegments(segments, focused));
      editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined);
    },
    rememberReferenceCaret: () => {
      referenceCaret.current = editor.getEditorState().read(() => $getSelection()?.clone() ?? null);
    },
    restoreReferenceCaret: (text) => {
      editor.update(() => {
        const selection = restoreReferenceSelection();
        if (text) selection.insertText(text);
      });
      focusRoot(true);
    },
    insertReferences: (references, options) => {
      editor.update(() => {
        const nodes = references.map($createReferenceChipNode);
        const selection = restoreReferenceSelection();
        if (options?.preserveSelectionText && !selection.isCollapsed()) selection.anchor.set(selection.focus.key, selection.focus.offset, selection.focus.type);
        selection.insertNodes(nodes);
        nodes.at(-1)?.selectEnd();
      });
      focusRoot(true);
    },
    prepareImageInsertion: () => {
      const caret = editorFocused() ? editor.getEditorState().read(() => $getSelection()?.clone() ?? null) : null;
      return ({ name, mimeType, data }) => insertImages(editor, propsRef.current, [{
        id: nextImageId++, name, mimeType, dataUrl: `data:${mimeType};base64,${data}`,
      }], caret);
    },
    updateLiveQuote: (origin, text, url, tabId) => {
      const live = findLiveQuoteNode(editor);
      const clipped = text !== null && text.length > MAX_QUOTE_CHARS ? `${text.slice(0, MAX_QUOTE_CHARS)}…` : text;
      if (clipped === null ? !live : live?.__quote.text === clipped && live.__quote.origin === origin) return false;

      // The shell can retain its active element while the native page has keyboard focus.
      const focused = document.hasFocus() && editorFocused();
      editor.update(() => {
        if (!focused) $setSelection(null);
        if (live) removeChip(live);
        if (clipped === null) return;
        const quote: ComposerQuote = { id: ++liveQuoteId, origin, text: clipped, live: true, ...(url ? { url } : {}), ...(tabId ? { tabId } : {}) };
        const selection = $getSelection();
        if ($isRangeSelection(selection)) selection.insertNodes([$createQuoteChipNode(quote)]);
        else rootAppendQuote(quote, focused);
      }, focused ? undefined : { tag: SKIP_DOM_SELECTION_TAG });
      return true;
    },
  }), [editor, editorFocused, focusRoot, restoreReferenceSelection, rewrite]);

  useEffect(() => mergeRegister(
    editor.registerUpdateListener(() => {
      report();
    }),
    editor.registerCommand(KEY_ENTER_COMMAND, (event) => {
      if (event === null || event.shiftKey || isComposing(event)) return false;
      event.preventDefault();
      if (!event.repeat) propsRef.current.onEnter(event);
      return true;
    }, COMMAND_PRIORITY_HIGH),
    editor.registerCommand(KEY_DOWN_COMMAND, (event) => {
      if (isComposing(event)) return false;
      const { onKeyDown } = propsRef.current;
      if (!onKeyDown) return false;
      return onKeyDown(event, {
        isEmpty: lastReported.current.text === "" && lastReported.current.images.length === 0,
        isAtEnd: editor.getEditorState().read($isCaretAtEnd),
        canStartReference: editor.getEditorState().read($canStartReference),
      });
    }, COMMAND_PRIORITY_HIGH),
    editor.registerCommand(PASTE_COMMAND, (event: PasteCommandType) => {
      if (!(event instanceof ClipboardEvent) || !event.clipboardData) return false;
      const files = Array.from(event.clipboardData.files);
      // Finder items have on-disk paths, including image files. Pasted bitmaps have no path.
      const paths = files.map((file) => window.piBrowser.shell.getPathForFile(file)).filter(Boolean);
      const selection = $getSelection();
      if (paths.length) {
        if (!$isRangeSelection(selection)) return false;
        event.preventDefault();
        propsRef.current.onPasteFilePaths(paths);
        $addUpdateTag(PASTE_TAG);
        selection.insertRawText(paths.join("\n"));
        return true;
      }
      const images = files.filter((file) => file.type.startsWith("image/"));
      if (!images.length) return false;
      event.preventDefault();
      void insertImageChips(images, editor, propsRef.current);
      return true;
    }, COMMAND_PRIORITY_HIGH),
    editor.registerCommand(FOCUS_COMMAND, () => {
      propsRef.current.onFocus();
      return false;
    }, COMMAND_PRIORITY_HIGH),
    editor.registerCommand(BLUR_COMMAND, () => {
      propsRef.current.onBlur();
      return false;
    }, COMMAND_PRIORITY_HIGH),
    // Tab moves focus like it does in a plain text field; Lexical would otherwise insert a tab.
    editor.registerRootListener((root) => {
      if (!root) return;
      const release = (event: KeyboardEvent) => {
        if (event.key === "Tab") event.stopImmediatePropagation();
      };
      root.addEventListener("keydown", release, { capture: true });
      // Lexical already keeps its selection in sync with IME compositions; the panel only needs to
      // know that one is under way, to hold suggestions back until it ends.
      const start = () => propsRef.current.onCompositionStart();
      const end = () => propsRef.current.onCompositionEnd();
      root.addEventListener("compositionstart", start);
      root.addEventListener("compositionend", end);
      return () => {
        root.removeEventListener("keydown", release, { capture: true });
        root.removeEventListener("compositionstart", start);
        root.removeEventListener("compositionend", end);
      };
    }),
  ), [editor, report]);

  return (
    <>
      <PlainTextPlugin
        contentEditable={<ContentEditable className="composer-editor" aria-label={t("输入任务", "Enter a task")} aria-keyshortcuts={props.ariaKeyshortcuts} aria-multiline="true" spellCheck={false} />}
        ErrorBoundary={ComposerErrorBoundary}
      />
      <HistoryPlugin />
      {empty && (cycle && cycleLength > 1
        ? <PlaceholderCycle key={cycleKey} texts={cycle} index={cycleIndex} />
        : <span className="composer-placeholder" aria-hidden="true">{props.placeholder}</span>)}
    </>
  );
}

function PlaceholderCycle({ texts, index }: { texts: readonly string[]; index: number }) {
  const [firstIndex] = useState(index);
  const count = texts.length;
  return (
    <span className="composer-placeholder composer-placeholder-cycle" aria-hidden="true">
      {[0, 1].map((slot) => {
        const current = slot === index % 2;
        if (!current && index === firstIndex) return null;
        return <span key={slot} className={current ? "in" : "out"}>{texts[(current ? index : index - 1 + count) % count]}</span>;
      })}
    </span>
  );
}

/** Reads the pasted bitmaps and inserts them as inline chips at the caret — or at the end when the
 * editor has no caret — within the overall image limit. */
async function insertImageChips(files: File[], editor: LexicalEditor, props: ComposerProps) {
  const sized = files.filter((file) => {
    const fits = file.size <= MAX_PROMPT_IMAGE_BYTES;
    if (!fits) props.onTooLarge(MAX_PROMPT_IMAGE_BYTES / 1024 / 1024);
    return fits;
  });
  try {
    const images = await Promise.all(sized.map(async (file) => ({
      id: nextImageId++,
      name: file.name || "image.png",
      mimeType: file.type,
      dataUrl: await readDataUrl(file),
    })));
    insertImages(editor, props, images);
  } catch {
    props.onReadFailure();
  }
}

function insertImages(editor: LexicalEditor, props: ComposerProps, images: ComposerImage[], saved?: ReturnType<typeof $getSelection>): void {
  const focused = document.activeElement === editor.getRootElement();
  editor.update(() => {
    const room = Math.max(0, MAX_PROMPT_IMAGES - readValue(editor.getEditorState()).images.length);
    const accepted = images.slice(0, room);
    if (images.length > accepted.length) props.onOverflow(images.length - accepted.length);
    if (!accepted.length) return;
    const selection = saved === undefined ? (focused ? $getSelection() : null) : saved;
    // A root-level or detached selection would leave Lexical to wrap the chip in a stray paragraph.
    if ($isRangeSelection(selection) && selection.anchor.key !== "root" && selection.focus.key !== "root" &&
        $getNodeByKey(selection.anchor.key)?.isAttached() && $getNodeByKey(selection.focus.key)?.isAttached()) {
      if (saved) {
        const { key, offset, type } = selection.focus;
        selection.anchor.set(key, offset, type);
        $setSelection(selection);
      }
      selection.insertNodes(accepted.map($createImageChipNode));
    } else rootAppendImages(accepted, focused || saved !== undefined);
  // An unfocused editor must hand its caret back only when the shell can give it focus.
  }, focused ? undefined : { tag: SKIP_SELECTION_FOCUS_TAG });
}

// ---------------------------------------------------------------- component

/** Chips render through React portals inside the editor; a failing chip must not take the panel
 * down. A failed subtree renders nothing and reports through onError, and the rest of the editor
 * keeps rendering. */
class ComposerErrorBoundary extends Component<{ onError: (error: Error) => void; children: JSX.Element }, { failed: boolean }> {
  override state: { failed: boolean } = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override componentDidCatch(error: Error): void {
    this.props.onError(error);
  }
  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(props, ref) {
  return (
    <div className="composer">
      <LexicalComposer initialConfig={{ namespace: "pibrowser-composer", nodes: [QuoteChipNode, ReferenceChipNode, ImageChipNode, CapsuleChipNode], editable: true, onError: (error: Error) => { throw error; } }}>
        <Editor props={props} handleRef={ref} />
      </LexicalComposer>
    </div>
  );
});
