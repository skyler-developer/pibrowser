// Positions the shell tooltip beside the element it describes, inside the window. The tooltip is a
// native view that the main process places over the page area as well, so the page does not limit it;
// when not even the window holds it on any side, the caller leaves the native `title` tooltip in place.

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type TooltipSide = "bottom" | "top" | "right" | "left";

export interface TooltipPlacement {
  side: TooltipSide;
  left: number;
  top: number;
  /** Where the arrow sits on the tooltip's long axis, measured from its left or top edge. */
  arrow: number;
}

/** Space between the element and the tooltip box; the arrow tip reaches across it. */
export const TOOLTIP_GAP = 9;
/** Space kept between the tooltip and the window edges. */
const EDGE = 8;
/** The arrow never comes closer than this to either end of the tooltip. */
const ARROW_INSET = 12;

function fits(rect: Rect, width: number, height: number): boolean {
  return rect.left >= EDGE && rect.top >= EDGE && rect.left + rect.width <= width - EDGE && rect.top + rect.height <= height - EDGE;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Places a tooltip of the given size beside a rectangle. Along the tooltip's long axis it is centred
 * on the rectangle and then shifted to keep the window margin; across that axis an unfitted position
 * moves to the next side instead. Returns null when no side fits.
 */
export function placeTooltip(
  anchor: Rect,
  tip: { width: number; height: number },
  viewport: { width: number; height: number },
  preferredSide: "top" | "bottom" = "bottom",
): TooltipPlacement | null {
  const centerX = anchor.left + anchor.width / 2;
  const centerY = anchor.top + anchor.height / 2;
  const boxes: Record<TooltipSide, Rect> = {
    bottom: { left: centerX - tip.width / 2, top: anchor.top + anchor.height + TOOLTIP_GAP, ...tip },
    top: { left: centerX - tip.width / 2, top: anchor.top - TOOLTIP_GAP - tip.height, ...tip },
    right: { left: anchor.left + anchor.width + TOOLTIP_GAP, top: centerY - tip.height / 2, ...tip },
    left: { left: anchor.left - TOOLTIP_GAP - tip.width, top: centerY - tip.height / 2, ...tip },
  };
  const sides: readonly TooltipSide[] = preferredSide === "top"
    ? ["top", "bottom", "right", "left"]
    : ["bottom", "top", "right", "left"];
  for (const side of sides) {
    const box = boxes[side];
    const horizontal = side === "bottom" || side === "top";
    const span = horizontal ? viewport.width : viewport.height;
    const length = horizontal ? tip.width : tip.height;
    const latest = span - EDGE - length;
    if (latest < EDGE) continue;
    const offset = clamp(horizontal ? box.left : box.top, EDGE, latest);
    const left = horizontal ? offset : box.left;
    const top = horizontal ? box.top : offset;
    const placed = { left, top, width: tip.width, height: tip.height };
    if (!fits(placed, viewport.width, viewport.height)) continue;
    return { side, left, top, arrow: clamp(horizontal ? centerX - left : centerY - top, ARROW_INSET, length - ARROW_INSET) };
  }
  return null;
}
