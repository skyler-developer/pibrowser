// The image chip shared by the composer's inline draft chips and the user's sent messages, and a
// hover preview portalled to the body (a popup inside the editor or the transcript would be clipped
// by their scrolling). Both show the thumbnail; a sent message chip has the tight sent-message
// padding, and only draft chips carry a Remove control.
import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { PanelIcon } from "./PanelIcon";

/** How the preview is sized: a fixed square or the image at its own size, scaled to fit. */
export type ChipPreview = "square" | "natural";

export interface ImageChipProps {
  name: string;
  src: string;
  preview: ChipPreview;
  /** Show the picture itself as the thumbnail (draft chips and sent messages); the paperclip
   * remains for a broken or missing preview. */
  thumbnail: boolean;
  /** The sent-message chip look (tight padding around the thumbnail); the composer's draft chips
   * pass false for their inline mention-chip look. */
  sent?: boolean;
  /** Only chips in the draft can be removed. */
  onRemove?: () => void;
  /** Extra class on the chip root, e.g. the composer's inline mention-chip look. */
  className?: string;
}

const SQUARE = 256;
/** A sent image's preview shows the image at its own size, scaled down to fit this box. */
const NATURAL_MAX = { width: 320, height: 240 };

function fitted(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, NATURAL_MAX.width / width, NATURAL_MAX.height / height);
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/** Positions the popup on its preferred side of the chip, switching to the other side when that one
 * has no room: a draft chip previews above the composer, an echoed chip below the message. */
function placeChipPopup(chip: DOMRect, width: number, height: number, prefer: "above" | "below"): { top: number; left: number } {
  const left = Math.min(Math.max(8, chip.left + chip.width / 2 - width / 2), window.innerWidth - width - 8);
  const below = chip.bottom + 8;
  const above = chip.top - height - 8;
  const roomAbove = chip.top >= height + 16;
  const roomBelow = below + height <= window.innerHeight - 8;
  const top = prefer === "above" ? (roomAbove ? above : below) : (roomBelow ? below : above);
  return { top, left };
}

export function ImageChip({ name, src, preview, thumbnail, sent, onRemove, className }: ImageChipProps) {
  const label = `@${name}`;
  const chipRef = useRef<HTMLSpanElement>(null);
  const [popup, setPopup] = useState<{ top: number; left: number } | null>(null);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  // A thumbnail that cannot be shown (no bytes, or a decode failure) gives way to the paperclip.
  const [broken, setBroken] = useState(false);
  // The popup is placed before it is first rendered, so it never flashes at the viewport corner.
  const open = () => {
    const rect = chipRef.current?.getBoundingClientRect();
    if (rect) setPopup(placeChipPopup(rect, size.width, size.height, side));
  };
  const reportSize = (event: SyntheticEvent<HTMLImageElement>) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight });
  const square = preview === "square";
  const showThumbnail = thumbnail && Boolean(src) && !broken;
  // A picture that cannot be shown has no preview either.
  const canPreview = Boolean(src) && !(thumbnail && broken);
  const side = square ? "above" : "below";
  const size = square ? { width: SQUARE, height: SQUARE } : natural ? fitted(natural.width, natural.height) : NATURAL_MAX;

  useEffect(() => {
    if (!popup) return;
    // The chip moves with scrolling and typing; keep the popup attached while it is shown.
    const place = () => {
      const rect = chipRef.current?.getBoundingClientRect();
      if (!rect) return;
      const next = placeChipPopup(rect, size.width, size.height, side);
      // Keep the same state object when the position did not change, so this effect does not
      // schedule itself again.
      setPopup((current) => (current?.top === next.top && current.left === next.left ? current : next));
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [popup, size.width, size.height, side]);

  return (
    <span
      ref={chipRef}
      className={`composer-chip ${sent ? "composer-chip-sent" : ""} ${className ?? ""}`}
      title={label}
      // Over/out with a relatedTarget check is the reliable enter/leave pair for a chip whose
      // remove button and preview are separate hover targets.
      onMouseOver={(event) => {
        if (canPreview && !event.currentTarget.contains(event.relatedTarget as Node | null)) open();
      }}
      onMouseOut={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPopup(null);
      }}
    >
      {/* The preview is sized from the picture itself: whichever image is shown reports its size, and a
          draft chip loads the picture out of sight for that purpose. */}
      {showThumbnail
        ? <img className="composer-chip-thumb" src={src} alt="" draggable={false} onLoad={reportSize} onError={() => setBroken(true)} />
        : <PanelIcon name="attach" />}
      {thumbnail ? null : <img src={src} alt="" hidden onLoad={reportSize} />}
      <span className="composer-chip-label" role="img" aria-label={label}>{name}</span>
      {onRemove ? (
        <button
          type="button"
          className="composer-chip-remove"
          aria-label={`Remove ${label}`}
          title={`Remove ${label}`}
          // Keep the caret in the editor: the button is only a pointer for the removal.
          onMouseDown={(event) => event.preventDefault()}
          onClick={onRemove}
        >
          <PanelIcon name="close" />
        </button>
      ) : null}
      {popup && createPortal(
        <div
          className={`composer-chip-preview ${square ? "" : "composer-chip-preview-natural"}`}
          style={{ top: popup.top, left: popup.left, width: size.width, height: size.height }}
          aria-hidden="true"
        >
          <img src={src} alt="" />
        </div>,
        document.body,
      )}
    </span>
  );
}
