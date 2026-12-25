// The images of a sent user message, echoed the way Tabbit does: not large previews but small inline
// chips (thumbnail + file name) among the words inside the bubble, each with the picture at its own
// size on hover. The chip positions come from the prompt's `markup`, which keeps each image as
// `@name` where the user pasted it. Without a layout the images lead and the text follows.
import { ImageChip } from "./ImageChip";
import { Markdown } from "./Markdown";
import { PanelIcon } from "./PanelIcon";

type Piece = { type: "text"; text: string } | { type: "image"; index: number };

// Whitespace-only text (the editor keeps a trailing line break after a chip) is not a text piece.
const textPiece = (text: string): Piece[] => (text.trim() ? [{ type: "text", text }] : []);

/** Splits a prompt into text and image pieces in display order. Without a layout the images lead and
 * the text follows; with one, each image sits where its `@name` stands, and an image whose name is not
 * found (a name the user also typed) is appended after the words instead of lost. */
export function splitPrompt(text: string, markup: string | undefined, names: string[]): Piece[] {
  if (!markup) return [...names.map((_, index) => ({ type: "image" as const, index })), ...textPiece(text)];
  const pieces: Piece[] = [];
  const placed: boolean[] = names.map(() => false);
  let cursor = 0;
  names.forEach((name, index) => {
    const at = markup.indexOf(`@${name}`, cursor);
    if (at === -1) return;
    pieces.push(...textPiece(markup.slice(cursor, at)));
    pieces.push({ type: "image", index });
    placed[index] = true;
    cursor = at + name.length + 1;
  });
  pieces.push(...textPiece(markup.slice(cursor)));
  return [...pieces, ...names.map((_, index) => index).filter((index) => !placed[index]).map((index) => ({ type: "image" as const, index }))];
}

export function UserImages({ text, markup, names, images }: { text: string; markup?: string; names: string[]; images: string[] }) {
  return (
    <div className="entry-user-flow">
      {splitPrompt(text, markup, names).map((piece, position) => (piece.type === "image"
        ? <ImageChip key={`image-${piece.index}`} name={names[piece.index] ?? ""} src={images[piece.index] ?? ""} preview="natural" thumbnail sent />
        : <div key={`text-${position}`} className="entry-user-text"><Markdown text={piece.text} /></div>))}
    </div>
  );
}

/** Echoes the exact positions of element and image chips from an explicitly structured draft. */
export function UserElementReferences({ html, names, images }: { html: string; names: string[]; images: string[] }) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const draft = doc.body.firstElementChild;
  let imageIndex = 0;
  return (
    <div className="entry-user-element-flow">
      {Array.from(draft?.childNodes ?? []).map((node, index) => {
        if (node instanceof Element && node.getAttribute("data-chip-type") === "image") {
          const at = imageIndex++;
          return images[at] ? <ImageChip key={index} name={names[at] ?? ""} src={images[at]} preview="natural" thumbnail sent /> : null;
        }
        if (node instanceof Element && node.getAttribute("data-type") === "element") {
          const title = node.getAttribute("data-title") ?? node.textContent;
          return <span key={index} className="user-element-chip" title={[title, node.getAttribute("data-url")].filter(Boolean).join("\n")}><PanelIcon name="element" /><span>{title}</span></span>;
        }
        // The stored markup is data. Render its plain text and typed chip labels through React.
        return <span key={index}>{node instanceof Element && node.getAttribute("data-type") === "capsule" ? node.getAttribute("data-title") : node.textContent}</span>;
      })}
    </div>
  );
}
