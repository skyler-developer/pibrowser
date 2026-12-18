// Placement of the image chip's hover preview. The preview is portalled to the document and
// positioned in viewport coordinates, so its left edge is clamped to the panel the chip sits in:
// the page beside the panel is a native view that covers anything the renderer draws there.

/** The popup's viewport position on its preferred side of the chip, switching to the other side
 * when that one has no room (a draft chip previews above the composer, an echoed chip below the
 * message). `bounds` is the panel's rect, or null for a chip outside every panel. */
export function placeChipPopup(
  chip: DOMRect,
  width: number,
  height: number,
  prefer: "above" | "below",
  bounds: DOMRect | null,
  viewport: { width: number; height: number },
): { top: number; left: number } {
  const minLeft = (bounds?.left ?? 0) + 8;
  const left = Math.min(Math.max(minLeft, chip.left + chip.width / 2 - width / 2), viewport.width - width - 8);
  const below = chip.bottom + 8;
  const above = chip.top - height - 8;
  const roomAbove = chip.top >= height + 16;
  const roomBelow = below + height <= viewport.height - 8;
  const top = prefer === "above" ? (roomAbove ? above : below) : (roomBelow ? below : above);
  return { top, left };
}

/** The rect of the panel containing an element, or null outside every panel. */
export function panelBounds(element: Element): DOMRect | null {
  const panel = element.closest(".sidebar") ?? element.closest(".agent-panel");
  return panel?.getBoundingClientRect() ?? null;
}

/** The popup's position for a chip element at the current viewport size. */
export function placeChipPopupFor(chip: Element, width: number, height: number, prefer: "above" | "below"): { top: number; left: number } {
  return placeChipPopup(chip.getBoundingClientRect(), width, height, prefer, panelBounds(chip), { width: window.innerWidth, height: window.innerHeight });
}
