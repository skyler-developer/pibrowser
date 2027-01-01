// Reading and writing the editor's content: the draft as text (what the model sees), as markup
// (what the task record keeps), and as the chips the editor shows.

import { $getRoot, $getSelection, $isElementNode, $isLineBreakNode, $isRangeSelection, $isTextNode, $setSelection, LineBreakNode, ParagraphNode, TextNode, type EditorState } from "lexical";
import { $createCapsuleChipNode, $createImageChipNode, $createQuoteChipNode, $createReferenceChipNode, CapsuleChipNode, ImageChipNode, QuoteChipNode, ReferenceChipNode } from "./composer-nodes";
import type { ComposerSegment, ComposerValue } from "./composer-types";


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
export function readValue(editorState: EditorState): ComposerValue {
  const segments = readSegments(editorState);
  return {
    text: segments.flatMap((segment) => (segment.type === "text" ? [segment.text] : segment.type === "linebreak" ? ["\n"] : segment.type === "quote" ? [segment.quote.text] : segment.type === "reference" ? [`@${segment.reference.title}`] : segment.type === "capsule" ? [segment.capsule.prompt] : [])).join(""),
    images: segments.flatMap((segment) => (segment.type === "image" ? [segment.image] : [])),
    hasReferences: segments.some((segment) => segment.type === "reference"),
  };
}

/** The editor content in order. Plain text keeps one paragraph; Shift+Enter is a line break inside it. */
export function readSegments(editorState: EditorState): ComposerSegment[] {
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
export function $writeSegments(segments: ComposerSegment[], select: boolean) {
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

export function $isCaretAtEnd(): boolean {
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
