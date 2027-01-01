// Parsers for what the renderer hands the main process at the IPC boundary: a coordinate pair, the
// permission bubble's placement and a product plugin's native menu. They are pure, so the IPC
// modules and the shell's own methods share one reading of a message.

import type { ProductMenuItem, ProductMenuRequest } from "@pibrowser/plugin-sdk";

/** A finite pair of window coordinates from an IPC call, or null. */
export function finitePoint(x: unknown, y: unknown): [number, number] | null {
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
}

/** The shell's request to draw the permission bubble for request `id` below its chip at content coordinates
 * (`x`, `y`), or null when the message is not that. */
export function parsePermissionBubbleOpen(value: unknown): { id: number; x: number; y: number } | null {
  if (!value || typeof value !== "object") return null;
  const { id, x, y } = value as { id?: unknown; x?: unknown; y?: unknown };
  if (typeof id !== "number" || !Number.isInteger(id) || typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { id, x, y };
}

export function parseProductMenuItems(input: unknown): ProductMenuItem[] {
  const parseItems = (entries: unknown, depth: number): ProductMenuItem[] => {
    if (!Array.isArray(entries) || entries.length > 64 || depth > 4) throw new Error("Invalid product menu items");
    return entries.map((raw): ProductMenuItem => {
      if (!raw || typeof raw !== "object") throw new Error("Invalid product menu item");
      const item = raw as Record<string, unknown>;
      if (item.type === "separator") return { type: "separator" };
      if (typeof item.id !== "string" || !item.id || item.id.length > 100 ||
        typeof item.label !== "string" || !item.label.trim() || item.label.length > 200 ||
        (item.enabled !== undefined && typeof item.enabled !== "boolean") ||
        (item.checked !== undefined && typeof item.checked !== "boolean") ||
        (item.kind !== undefined && item.kind !== "checkbox" && item.kind !== "radio")) {
        throw new Error("Invalid product menu item");
      }
      return {
        id: item.id,
        label: item.label,
        enabled: item.enabled as boolean | undefined,
        checked: item.checked as boolean | undefined,
        kind: item.kind as "checkbox" | "radio" | undefined,
        submenu: item.submenu === undefined ? undefined : parseItems(item.submenu, depth + 1),
      };
    });
  };
  return parseItems(input, 0);
}

export function parseProductMenu(value: unknown): ProductMenuRequest {
  if (!value || typeof value !== "object") throw new Error("Invalid product menu");
  const { x, y, items } = value as { x?: unknown; y?: unknown; items?: unknown };
  if (typeof x !== "number" || !Number.isFinite(x) || typeof y !== "number" || !Number.isFinite(y)) {
    throw new Error("Invalid product menu position");
  }
  return {
    x: Math.max(-10_000, Math.min(10_000, Math.round(x))),
    y: Math.max(-10_000, Math.min(10_000, Math.round(y))),
    items: parseProductMenuItems(items),
  };
}
