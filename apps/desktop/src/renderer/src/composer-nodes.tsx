// The chips the composer shows: the Lexical nodes that hold them, and the React views that draw
// them. Each chip owns its own remove button and its accessible name.

import type { ReactElement } from "react";
import { ImageChip } from "./ImageChip";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { DecoratorNode, type NodeKey, type SerializedLexicalNode, type Spread } from "lexical";
import { t } from "./ui-text";
import { PanelIcon } from "./PanelIcon";
import type { ComposerCapsule, ComposerImage, ComposerQuote, ComposerReference } from "./composer-types";


/** An inline atomic chip for text selected on a page (F1); it decorates into a quoted excerpt with
 * its origin, and its text form is the excerpt itself so a plain copy still reads. */
interface SerializedQuoteChipNode extends Spread<{ quote: ComposerQuote }, SerializedLexicalNode> {
  type: "composer-quote-chip";
  version: 1;
}

export class QuoteChipNode extends DecoratorNode<ReactElement> {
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

export function $createQuoteChipNode(quote: ComposerQuote): QuoteChipNode {
  return new QuoteChipNode(quote);
}

interface SerializedCapsuleChipNode extends Spread<{ capsule: ComposerCapsule }, SerializedLexicalNode> {
  type: "composer-capsule-chip";
  version: 1;
}

/** An inline atomic chip for a suggestion capsule; its text form is the capsule's prompt. */
export class CapsuleChipNode extends DecoratorNode<ReactElement> {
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

export function $createCapsuleChipNode(capsule: ComposerCapsule): CapsuleChipNode {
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
export class ReferenceChipNode extends DecoratorNode<ReactElement> {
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

export function $createReferenceChipNode(reference: ComposerReference): ReferenceChipNode {
  return new ReferenceChipNode(reference);
}

interface SerializedImageChipNode extends Spread<{ image: ComposerImage }, SerializedLexicalNode> {
  type: "composer-image-chip";
  version: 1;
}

/** An inline atomic chip for a pasted image (B-003, Tabbit's mention-chip form); its text form is
 * `@name`, which is also how a copy and the task record read. */
export class ImageChipNode extends DecoratorNode<ReactElement> {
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

export function $createImageChipNode(image: ComposerImage): ImageChipNode {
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
