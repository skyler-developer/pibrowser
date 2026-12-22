/** Turns the page-session CDP input commands the host forwards into agent-cursor events, and keeps
 * the label state machine behind the in-page cursor overlay (ADR 0038). Electron-free so tools/agent-cursor.test.mjs
 * can exercise it; agent-cursor.ts injects the resulting events into the page's isolated world. */

import type { WebContents } from "electron";

type Json = Record<string, unknown>;

export type CursorKind = "move" | "press" | "release" | "wheel" | "drag" | "key" | "text";

/** One input action as the cursor overlay renders it. `x`/`y` are viewport CSS pixels; key and text
 * events carry none and the overlay places them at the focused element or the last pointer position. */
export interface CursorEvent {
  kind: CursorKind;
  x?: number;
  y?: number;
  /** The key a key event names (CDP `key`), shown as the label of an unlabelled key press. */
  key?: string;
  /** A key event that releases the key: it ends the gesture like a mouse release does. */
  up?: boolean;
  /** Shown beside the cursor; undefined hides the chip (a plain move between gestures). */
  label?: string;
}

/** Verbs for actions the model gave no label; the shell fills them in the UI language. */
export interface CursorVerbs {
  click: string;
  scroll: string;
  drag: string;
  type: string;
}

/** What TaskBrowser drives with every input command it forwards. The shell injects the page overlay
 * (agent-cursor.ts); TaskBrowser itself stays free of Electron runtime imports, so unit tests that
 * import it get the silent default. */
export interface CursorInput {
  input(contents: WebContents, command: Omit<CursorEvent, "label">, labels: CursorLabelState): void;
  hide(contents: WebContents): void;
  hideAll(): void;
}

export const SILENT_CURSOR: CursorInput = { input: () => {}, hide: () => {}, hideAll: () => {} };

/** Labels are short action descriptions (ego-browser asks for 3–6 words); longer text is cut. */
export const CURSOR_LABEL_MAX = 120;

/** Normalizes a label the model sent: whitespace collapsed, trimmed, cut to CURSOR_LABEL_MAX.
 * Returns undefined for anything that is not a non-empty string. */
export function cursorLabel(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.length > CURSOR_LABEL_MAX ? `${text.slice(0, CURSOR_LABEL_MAX - 1)}…` : text;
}

function point(params: Json, list?: unknown): { x?: number; y?: number } {
  const first = Array.isArray(list) && list.length > 0 ? list[0] : undefined;
  const source = first && typeof first === "object" ? (first as Json) : params;
  const x = source.x;
  const y = source.y;
  return typeof x === "number" && Number.isFinite(x) && typeof y === "number" && Number.isFinite(y) ? { x, y } : {};
}

/** Classifies one command the host is about to forward to a page session. Returns undefined for
 * anything that is not a pointer, touch, drag or keyboard input, so nothing else reaches the overlay. */
export function classifyCursorCommand(method: string, params: Json): Omit<CursorEvent, "label"> | undefined {
  if (!method.startsWith("Input.")) return undefined;
  const type = params.type;
  switch (method) {
    case "Input.dispatchMouseEvent": {
      const { x, y } = point(params);
      if (x === undefined) return undefined;
      if (type === "mousePressed") return { kind: "press", x, y };
      if (type === "mouseReleased") return { kind: "release", x, y };
      if (type === "mouseWheel") return { kind: "wheel", x, y };
      if (type === "mouseMoved") return { kind: params.buttons === 0 || params.buttons === undefined ? "move" : "drag", x, y };
      return undefined;
    }
    case "Input.dispatchTouchEvent": {
      if (type === "touchEnd" || type === "touchCancel") return { kind: "release", ...point(params, params.touchPoints) };
      const { x, y } = point(params, params.touchPoints);
      if (x === undefined) return undefined;
      if (type === "touchStart") return { kind: "press", x, y };
      if (type === "touchMove") return { kind: "drag", x, y };
      return undefined;
    }
    case "Input.dispatchDragEvent":
      if (type === "drop" || type === "dragCancel") return { kind: "release", ...point(params) };
      return { kind: "drag", ...point(params) };
    case "Input.synthesizeScrollGesture":
      return { kind: "wheel", ...point(params) };
    case "Input.insertText":
    case "Input.imeSetComposition":
      return { kind: "text" };
    case "Input.dispatchKeyEvent": {
      if (type !== "keyDown" && type !== "rawKeyDown" && type !== "char" && type !== "keyUp") return undefined;
      // Raw CDP may send any text as `key`; the chip shows the name, not a paragraph.
      const key = typeof params.key === "string" ? params.key.slice(0, 40) : undefined;
      return { kind: "key", ...(key !== undefined ? { key } : {}), ...(type === "keyUp" ? { up: true } : {}) };
    }
    default:
      return undefined;
  }
}

/** The label shown for each input action of one page session. A label supplied for an entire gesture
 * carries through its input events. Other gestures get a verb, and a move between gestures shows no chip. */
export class CursorLabelState {
  private pending?: { label: string; wholeGesture: boolean };
  private pointer?: { label: string; modelLabel: boolean; approaching: boolean };
  private keyboard?: { key?: string; label: string };

  /** Queues the model's label for the next input event on this session. */
  set(label: string, wholeGesture = true): void {
    this.pending = { label, wholeGesture };
  }

  /** Resolves the label for one input event. */
  resolve(event: Omit<CursorEvent, "label">, verbs: CursorVerbs): string | undefined {
    const pending = this.pending;
    this.pending = undefined;
    const pointer = this.pointer;
    if (event.kind !== "key") this.keyboard = undefined;
    switch (event.kind) {
      case "move":
        this.pointer = pending?.wholeGesture ? { label: pending.label, modelLabel: true, approaching: true } : undefined;
        return pending?.label;
      case "press":
      case "drag": {
        const inherited = pointer?.modelLabel && (event.kind === "drag" || pointer.approaching) ? pointer.label : undefined;
        const modelLabel = pending?.wholeGesture ? pending.label : inherited;
        const label = modelLabel ?? (event.kind === "press" ? verbs.click : verbs.drag);
        this.pointer = { label, modelLabel: modelLabel !== undefined, approaching: false };
        return pending?.label ?? label;
      }
      case "release":
        this.pointer = undefined;
        return pending?.label ?? pointer?.label ?? verbs.click;
      case "key": {
        this.pointer = undefined;
        const previous = this.keyboard?.key === event.key ? this.keyboard?.label : undefined;
        const label = pending?.label ?? previous ?? (event.key || verbs.type);
        this.keyboard = event.up ? undefined : { key: event.key, label };
        return label;
      }
      case "text":
      case "wheel":
        this.pointer = undefined;
        return pending?.label ?? (event.kind === "text" ? verbs.type : verbs.scroll);
    }
  }
}
