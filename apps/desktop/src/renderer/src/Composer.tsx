import { t } from "./ui-text";
import { MAX_PROMPT_IMAGE_BYTES, MAX_PROMPT_IMAGES, type PromptImage, type PromptReference } from "../../shared/ipc";
// The composer: a plain-text editor (Lexical) that holds selection quotes, tab references and pasted
// images as inline chips, the way Tabbit's input does (B-003: a pasted image is a mention chip in the
// text flow, not a card above it). A chip is an atomic inline node: the caret steps over it, Backspace
// removes it whole, and it copies as its text form.
//
// The typed text and the images are read from the editor state and reported through `onChange`, so
// the panel never keeps a second copy of the draft. The structured form (`segmentsHtml`) is built
// from the same state when the prompt is sent.
import { Component, forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type JSX, type ReactElement, type ReactNode, type Ref } from "react";
import {
  $addUpdateTag, $getNodeByKey, $getRoot, $getSelection, $isElementNode, $isLineBreakNode, $isRangeSelection, $isTextNode, $setSelection,
  BLUR_COMMAND, COMMAND_PRIORITY_HIGH, DecoratorNode, FOCUS_COMMAND, KEY_DOWN_COMMAND, KEY_ENTER_COMMAND,
  CLEAR_HISTORY_COMMAND, LineBreakNode, PASTE_COMMAND, PASTE_TAG, ParagraphNode, SKIP_DOM_SELECTION_TAG, SKIP_SELECTION_FOCUS_TAG, TextNode, mergeRegister,
  type EditorState, type LexicalEditor, type NodeKey, type PasteCommandType, type SerializedLexicalNode, type Spread,
} from "lexical";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ImageChip } from "./ImageChip";
import { PanelIcon, type PanelIconName } from "./PanelIcon";

/** Most selected text one quote chip carries; longer selections are cut and marked. */
const MAX_QUOTE_CHARS = 2000;

const PLACEHOLDER_CYCLE_MS = 3000;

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

const readDataUrl = (file: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("image could not be read"));
    reader.readAsDataURL(file);
  });

const isComposing = (event: KeyboardEvent | null) => event !== null && (event.isComposing || event.keyCode === 229);

// ---------------------------------------------------------------- node and chip

interface SerializedQuoteChipNode extends Spread<{ quote: ComposerQuote }, SerializedLexicalNode> {
  type: "composer-quote-chip";
  version: 1;
}

/** An inline atomic chip for text selected on a page (F1); it decorates into a quoted excerpt with
 * its origin, and its text form is the excerpt itself so a plain copy still reads. */
class QuoteChipNode extends DecoratorNode<ReactElement> {
  __quote: ComposerQuote;

  constructor(quote: ComposerQuote, key?: NodeKey) {
    super(key);
    this.__quote = quote;
  }

  static override getType(): string {
    return "composer-quote-chip";
  }

  static override clone(node: QuoteChipNode): QuoteChipNode {
    return new QuoteChipNode(node.__quote, node.__key);
  }

  // Explicit restatement of the DecoratorNode default, so readers do not have to look it up.
  override isInline(): boolean {
    return true;
  }

  override createDOM(): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "composer-chip-node";
    return dom;
  }

  override updateDOM(): boolean {
    return false;
  }

  override getTextContent(): string {
    return this.__quote.text;
  }

  override exportDOM(): { element: HTMLElement } {
    const element = document.createElement("blockquote");
    element.textContent = this.getTextContent();
    return { element };
  }

  override decorate(): ReactElement {
    return <QuoteChip node={this} />;
  }

  override exportJSON(): SerializedQuoteChipNode {
    return { type: "composer-quote-chip", version: 1, quote: this.__quote };
  }

  static override importJSON(json: SerializedLexicalNode): QuoteChipNode {
    return new QuoteChipNode((json as SerializedQuoteChipNode).quote);
  }
}

function $createQuoteChipNode(quote: ComposerQuote): QuoteChipNode {
  return new QuoteChipNode(quote);
}

interface SerializedCapsuleChipNode extends Spread<{ capsule: ComposerCapsule }, SerializedLexicalNode> {
  type: "composer-capsule-chip";
  version: 1;
}

/** An inline atomic chip for a suggestion capsule; its text form is the capsule's prompt. */
class CapsuleChipNode extends DecoratorNode<ReactElement> {
  __capsule: ComposerCapsule;

  constructor(capsule: ComposerCapsule, key?: NodeKey) {
    super(key);
    this.__capsule = capsule;
  }

  static override getType(): string {
    return "composer-capsule-chip";
  }

  static override clone(node: CapsuleChipNode): CapsuleChipNode {
    return new CapsuleChipNode(node.__capsule, node.__key);
  }

  override isInline(): boolean {
    return true;
  }

  override createDOM(): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "composer-chip-node";
    return dom;
  }

  override updateDOM(): boolean {
    return false;
  }

  override getTextContent(): string {
    return this.__capsule.prompt;
  }

  override exportDOM(): { element: HTMLElement } {
    const element = document.createElement("span");
    element.textContent = this.getTextContent();
    return { element };
  }

  override decorate(): ReactElement {
    return <CapsuleChip node={this} />;
  }

  override exportJSON(): SerializedCapsuleChipNode {
    return { type: "composer-capsule-chip", version: 1, capsule: this.__capsule };
  }

  static override importJSON(json: SerializedLexicalNode): CapsuleChipNode {
    return new CapsuleChipNode((json as SerializedCapsuleChipNode).capsule);
  }
}

function $createCapsuleChipNode(capsule: ComposerCapsule): CapsuleChipNode {
  return new CapsuleChipNode(capsule);
}

/** Decorates a capsule chip: icon, label and a Remove control; the full prompt is the tooltip. */
function CapsuleChip({ node }: { node: CapsuleChipNode }) {
  const [editor] = useLexicalComposerContext();
  const capsule = node.__capsule;
  const remove = () => {
    editor.update(() => {
      node.selectPrevious();
      node.remove();
    });
    editor.focus();
  };
  return (
    <span className="composer-capsule-chip" title={capsule.prompt}>
      <PanelIcon name={capsule.icon} />
      <span className="composer-capsule-label">{capsule.label}</span>
      <button type="button" className="composer-capsule-remove" aria-label={t(`移除建议 ${capsule.label}`, `Remove the ${capsule.label} suggestion`)} onMouseDown={(event) => event.preventDefault()} onClick={remove}>×</button>
    </span>
  );
}

interface SerializedReferenceChipNode extends Spread<{ reference: ComposerReference }, SerializedLexicalNode> {
  type: "composer-reference-chip";
  version: 1;
}

/** An inline atomic chip for a tab the user referenced with `@`; its text form is `@title`. */
class ReferenceChipNode extends DecoratorNode<ReactElement> {
  __reference: ComposerReference;

  constructor(reference: ComposerReference, key?: NodeKey) {
    super(key);
    this.__reference = reference;
  }

  static override getType(): string {
    return "composer-reference-chip";
  }

  static override clone(node: ReferenceChipNode): ReferenceChipNode {
    return new ReferenceChipNode(node.__reference, node.__key);
  }

  // Explicit restatement of the DecoratorNode default, so readers do not have to look it up.
  override isInline(): boolean {
    return true;
  }

  override createDOM(): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "composer-chip-node";
    return dom;
  }

  override updateDOM(): boolean {
    return false;
  }

  override getTextContent(): string {
    return `@${this.__reference.title}`;
  }

  override exportDOM(): { element: HTMLElement } {
    const element = document.createElement("span");
    element.textContent = this.getTextContent();
    return { element };
  }

  override decorate(): ReactElement {
    return <ReferenceChip node={this} />;
  }

  override exportJSON(): SerializedReferenceChipNode {
    return { type: "composer-reference-chip", version: 1, reference: this.__reference };
  }

  static override importJSON(json: SerializedLexicalNode): ReferenceChipNode {
    return new ReferenceChipNode((json as SerializedReferenceChipNode).reference);
  }
}

function $createReferenceChipNode(reference: ComposerReference): ReferenceChipNode {
  return new ReferenceChipNode(reference);
}

interface SerializedImageChipNode extends Spread<{ image: ComposerImage }, SerializedLexicalNode> {
  type: "composer-image-chip";
  version: 1;
}

/** An inline atomic chip for a pasted image (B-003, Tabbit's mention-chip form); its text form is
 * `@name`, which is also how a copy and the task record read. */
class ImageChipNode extends DecoratorNode<ReactElement> {
  __image: ComposerImage;

  constructor(image: ComposerImage, key?: NodeKey) {
    super(key);
    this.__image = image;
  }

  static override getType(): string {
    return "composer-image-chip";
  }

  static override clone(node: ImageChipNode): ImageChipNode {
    return new ImageChipNode(node.__image, node.__key);
  }

  // Explicit restatement of the DecoratorNode default, so readers do not have to look it up.
  override isInline(): boolean {
    return true;
  }

  override createDOM(): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "composer-chip-node";
    return dom;
  }

  override updateDOM(): boolean {
    return false;
  }

  override getTextContent(): string {
    return `@${this.__image.name}`;
  }

  override exportDOM(): { element: HTMLElement } {
    const element = document.createElement("span");
    element.setAttribute("data-chip-type", "image");
    element.setAttribute("data-name", this.__image.name);
    element.textContent = this.getTextContent();
    return { element };
  }

  override decorate(): ReactElement {
    return <ImageChipView node={this} />;
  }

  override exportJSON(): SerializedImageChipNode {
    return { type: "composer-image-chip", version: 1, image: this.__image };
  }

  static override importJSON(json: SerializedLexicalNode): ImageChipNode {
    return new ImageChipNode((json as SerializedImageChipNode).image);
  }
}

function $createImageChipNode(image: ComposerImage): ImageChipNode {
  return new ImageChipNode(image);
}

/** Decorates a quote chip the way Tabbit does: a list glyph and the full excerpt in the DOM,
 * visually truncated to one line; the shell tooltip exposes the full text on hover or focus. */
function QuoteChip({ node }: { node: QuoteChipNode }) {
  const [editor] = useLexicalComposerContext();
  const quote = node.__quote;
  const remove = () => {
    editor.update(() => {
      node.selectPrevious();
      node.remove();
    });
    editor.focus();
  };
  return (
    <span className="quote-chip" title={quote.text}>
      <PanelIcon name="list" />
      <span className="quote-chip-text">{quote.text}</span>
      <button type="button" className="quote-chip-remove" aria-label={t("移除选中文本引用", "Remove selected text quote")} onMouseDown={(event) => event.preventDefault()} onClick={remove}>
        <PanelIcon name="close" />
      </button>
    </span>
  );
}

/** Decorates a pasted-image chip: the shared image chip (thumbnail, name, Remove) in its inline
 * mention-chip look; removing it hands focus back to the editor like the other chips do. */
function ImageChipView({ node }: { node: ImageChipNode }) {
  const [editor] = useLexicalComposerContext();
  const image = node.__image;
  return (
    <ImageChip
      name={image.name}
      src={image.dataUrl}
      preview="square"
      thumbnail
      sent={false}
      className="composer-chip-image"
      onRemove={() => {
        editor.update(() => {
          node.selectPrevious();
          node.remove();
        });
        editor.focus();
      }}
    />
  );
}

/** Decorates a reference chip with its kind, title and keyboard-accessible remove control. */
function ReferenceChip({ node }: { node: ReferenceChipNode }) {
  const [editor] = useLexicalComposerContext();
  const reference = node.__reference;
  const remove = () => {
    editor.update(() => {
      node.selectPrevious();
      node.remove();
    });
    editor.focus();
  };
  const label = reference.title;
  const path = "path" in reference ? reference.path : reference.url;
  const region = reference.type === "element" ? reference.element.region : "";
  const stale = reference.type === "element" && reference.stale;
  const details = [label, region, path, stale ? t("引用已失效，请移除并重新点选。", "This reference is stale. Remove it and pick the element again.") : ""].filter(Boolean).join("\n");
  const icon = reference.type === "folder" ? "folder" : reference.type === "file" ? "file" : reference.type === "element" ? "element" : "globe";
  const extensionStart = reference.type === "file" ? label.lastIndexOf(".") : -1;
  const extension = extensionStart > 0 ? label.slice(extensionStart) : "";
  return (
    <span className="composer-chip composer-chip-reference" data-reference-kind={reference.type} data-stale={stale || undefined} title={details}>
      <PanelIcon name={icon} />
      <span className="composer-chip-label">
        <span className="composer-reference-name">{extension ? label.slice(0, extensionStart) : label}</span>
        {extension ? <span className="composer-reference-extension">{extension}</span> : null}
      </span>
      {stale ? <span className="composer-reference-stale">{t("需重选", "Repick")}</span> : null}
      <button
        type="button"
        className="composer-chip-remove"
        aria-label={t(`移除对 ${label} 的引用`, `Remove the reference to ${label}`)}
        title={t(`移除对 ${label} 的引用`, `Remove the reference to ${label}`)}
        onMouseDown={(event) => event.preventDefault()}
        onClick={remove}
      >
        <PanelIcon name="close" />
      </button>
    </span>
  );
}

/** The text form of the draft: typed text, new lines, each selection quote as its excerpt in quotes
 * and each image or tab reference chip as its `@name` at the place it stands. The shell keeps it
 * with the task so a replay can put the chips back among the words. */
export function segmentsMarkup(segments: ComposerSegment[]): string {
  const quote = (segment: Extract<ComposerSegment, { type: "quote" }>) => `“${segment.quote.text}”（选自 ${segment.quote.origin}）`; // not-ui-text: sent to the model and stored with the task
  return segments.map((segment) => (segment.type === "text" ? segment.text : segment.type === "linebreak" ? "\n" : segment.type === "image" ? `@${segment.image.name}` : segment.type === "reference" ? `@${segment.reference.title}` : segment.type === "capsule" ? segment.capsule.prompt : quote(segment))).join("");
}

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The draft's structured form for the task record: typed text and line breaks as they are, each
 * reference as an `<pibrowser-reference>` element whose data-* attributes carry the tab and page it names,
 * and each selection quote as one of type `selection`. A replay restores chips from these attributes. */
export function segmentsHtml(segments: ComposerSegment[]): string {
  const reference = (type: "webpage" | "element" | "selection" | "capsule", tabId: string | undefined, url: string | undefined, title: string, text: string, icon = "") => {
    const attributes = [`data-type="${type}"`, `data-tab-id="${escapeHtml(tabId ?? "")}"`, `data-url="${escapeHtml(url ?? "")}"`, `data-title="${escapeHtml(title)}"`, ...(icon ? [`data-icon="${escapeHtml(icon)}"`] : [])].join(" ");
    return `<pibrowser-reference ${attributes}>${escapeHtml(text)}</pibrowser-reference>`;
  };
  const body = segments.map((segment) => {
    if (segment.type === "text") return escapeHtml(segment.text);
    if (segment.type === "linebreak") return "\n";
    if (segment.type === "image") return `<span data-chip-type="image" data-name="${escapeHtml(segment.image.name)}">@${escapeHtml(segment.image.name)}</span>`;
    if (segment.type === "reference") {
      const item = segment.reference;
      if ("path" in item) return `<pibrowser-reference data-type="${item.type}" data-title="${escapeHtml(item.title)}">@${escapeHtml(item.title)}</pibrowser-reference>`;
      return reference(item.type, item.tabId, item.url, item.title, `@${item.title}`);
    }
    if (segment.type === "capsule") return reference("capsule", undefined, undefined, segment.capsule.label, segment.capsule.prompt, segment.capsule.icon);
    return reference("selection", segment.quote.tabId, segment.quote.url, segment.quote.origin, segment.quote.text);
  }).join("");
  return `<p>${body}</p>`;
}

// ---------------------------------------------------------------- reading and writing content

/** The typed text of the editor: text nodes, line breaks, quotes as their excerpts and references
 * as `@title`. Image chips are not text (the image travels as its own prompt block), so they read
 * as nothing — the same rule the verify's composer text reader applies. */
function readValue(editorState: EditorState): ComposerValue {
  const segments = readSegments(editorState);
  return {
    text: segments.flatMap((segment) => (segment.type === "text" ? [segment.text] : segment.type === "linebreak" ? ["\n"] : segment.type === "quote" ? [segment.quote.text] : segment.type === "reference" ? [`@${segment.reference.title}`] : segment.type === "capsule" ? [segment.capsule.prompt] : [])).join(""),
    images: segments.flatMap((segment) => (segment.type === "image" ? [segment.image] : [])),
    hasReferences: segments.some((segment) => segment.type === "reference"),
  };
}

/** The editor content in order. Plain text keeps one paragraph; Shift+Enter is a line break inside it. */
function readSegments(editorState: EditorState): ComposerSegment[] {
  return editorState.read(() => {
    const segments: ComposerSegment[] = [];
    for (const paragraph of $getRoot().getChildren()) {
      if (!$isElementNode(paragraph)) continue;
      const before = segments.length;
      for (const child of paragraph.getChildren()) {
        if ($isTextNode(child)) segments.push({ type: "text", text: child.getTextContent() });
        else if ($isLineBreakNode(child)) segments.push({ type: "linebreak" });
        else if (child instanceof QuoteChipNode) segments.push({ type: "quote", quote: child.__quote });
        else if (child instanceof CapsuleChipNode) segments.push({ type: "capsule", capsule: child.__capsule });
        else if (child instanceof ReferenceChipNode) segments.push({ type: "reference", reference: child.__reference });
        else if (child instanceof ImageChipNode) segments.push({ type: "image", image: child.__image });
      }
      // A line break only separates content: a paragraph that holds nothing else (a new or cleared
      // editor) is empty text, not one new line per break node.
      if (segments.slice(before).every((segment) => segment.type === "linebreak")) segments.length = before;
      if (segments.length > before && before) segments.splice(before, 0, { type: "linebreak" });
    }
    return segments;
  });
}

/** Replaces the whole editor content with `segments`. `select` places the caret at the end; a
 * restore while the editor is unfocused (a tab switch, B-032) passes false — and then drops the
 * selection entirely. Without that, Lexical syncs a repaired pending selection into the DOM, and
 * applying a DOM selection to an unfocused contenteditable makes Chromium focus it (no .focus()
 * call involved), stealing the caret from whoever holds it (the omnibox). */
function $writeSegments(segments: ComposerSegment[], select: boolean) {
  const paragraph = new ParagraphNode();
  // A new line in text is a line break node, as Shift+Enter makes one; it never sits inside a text node.
  const appendText = (text: string) => {
    const lines = text.split("\n");
    lines.forEach((line, index) => {
      if (index) paragraph.append(new LineBreakNode());
      if (line) paragraph.append(new TextNode(line));
    });
  };
  for (const segment of segments) {
    if (segment.type === "text") appendText(segment.text);
    else if (segment.type === "linebreak") paragraph.append(new LineBreakNode());
    else if (segment.type === "reference") paragraph.append($createReferenceChipNode(segment.reference));
    else if (segment.type === "image") paragraph.append($createImageChipNode(segment.image));
    else if (segment.type === "capsule") paragraph.append($createCapsuleChipNode(segment.capsule));
    else paragraph.append($createQuoteChipNode(segment.quote));
  }
  const root = $getRoot();
  root.clear();
  root.append(paragraph);
  // An empty element-point selection is enough to focus and edit an empty paragraph. A placeholder
  // LineBreakNode would remain after real input and become an unintended trailing empty line.
  if (select) root.selectEnd();
  else $setSelection(null);
}

function $isCaretAtEnd(): boolean {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false;
  const last = $getRoot().getLastDescendant();
  if (!last) return false;
  const { anchor } = selection;
  // The caret sits at a text offset, at the far edge (1) of a chip or line break, or, after either
  // of those, on their paragraph with an offset past its last child.
  if (anchor.getNode() === last) return anchor.offset === ($isTextNode(last) ? last.getTextContentSize() : 1);
  const parent = last.getParent();
  return parent !== null && anchor.getNode() === parent && anchor.offset === parent.getChildrenSize();
}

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
