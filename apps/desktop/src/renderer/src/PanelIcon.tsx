// The panel's stroke icons: Lucide (ISC license, https://lucide.dev) paths on a 24x24 grid with
// the current text colour, matching Tabbit which ships the same set (B-029). Rect and circle
// primitives are flattened into arc paths so every icon stays a list of `d` strings.
import type { ReactNode } from "react";

const RECT_18 = "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z";

export const ICON_PATH = {
  /** Lucide `square-plus`. */
  new: [RECT_18, "M8 12h8", "M12 8v8"],
  /** Lucide `history`. */
  history: ["M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5", "M12 7v5l4 2"],
  /** Lucide clock and layout-grid. */
  clock: ["M22 12a10 10 0 1 0-20 0 10 10 0 0 0 20 0Z", "M12 6v6l4 2"],
  grid: ["M3 4a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z", "M14 4a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1Z", "M3 15a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z", "M14 15a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1Z"],
  /** Lucide `panel-left`. */
  panelLeft: [RECT_18, "M9 3v18"],
  /** Lucide `panel-right`, used when a floating panel returns to the sidebar. */
  panelRight: [RECT_18, "M15 3v18"],
  /** Tabbit's detach glyph: a small window inside the full page's lower-right corner. */
  float: [RECT_18, "M12 12h6a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-6a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2Z"],
  /** Lucide `search`. */
  search: ["m21 21-4.34-4.34", "M19 11a8 8 0 1 0-16 0 8 8 0 0 0 16 0Z"],
  /** Lucide `maximize-2`. */
  expand: ["M15 3h6v6", "m21 3-7 7", "m3 21 7-7", "M9 21H3v-6"],
  /** Lucide `copy`. */
  copy: ["M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2Z", "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"],
  /** Lucide `check`. */
  check: ["M20 6 9 17l-5-5"],
  /** PIB's conversation-fork corner arrow; Lucide's `git-fork` reads as a different gesture. */
  fork: ["M6 4v10a5 5 0 0 0 5 5h7m-3-3 3 3-3 3"],
  /** Lucide `link-2`, the icon Tabbit uses for detaching a citation (B-029). */
  link: ["M9 17H7A5 5 0 0 1 7 7h2", "M15 7h2a5 5 0 1 1 0 10h-2", "M8 12h8"],
  /** Lucide `panel-top`. */
  page: [RECT_18, "M3 9h18"],
  /** Lucide `blocks`, Tabbit's summary capsule glyph. */
  summary: ["M10 22V7a1 1 0 0 0-1-1H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5a1 1 0 0 0-1-1H2", "M15 2h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z"],
  /** Lucide `circle-question-mark`. */
  explain: ["M12 22a10 10 0 1 0-10-10 10 10 0 0 0 10 10Z", "M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2-3 4", "M12 18h.01"],
  /** Lucide `wand`, Tabbit's polish capsule glyph. */
  polish: ["M15 4V2", "M15 16v-2", "M8 9h2", "M20 9h2", "m17.8 11.8 1.2 1.2", "M15 9h.01", "m17.8 6.2 1.2-1.2", "m3 21 9-9", "M12.2 6.2 11 5"],
  /** Lucide `message-square`. */
  chat: ["M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"],
  /** Lucide `monitor`. */
  local: ["M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z", "M8 21h8", "M12 17v4"],
  /** Lucide `chevron-down`. */
  down: ["m6 9 6 6 6-6"],
  /** Lucide `chevron-up`. */
  up: ["m18 15-6-6-6 6"],
  /** Lucide `terminal`. */
  terminal: ["M12 19h8", "m4 17 6-6-6-6"],
  /** Lucide `file`. */
  file: ["M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z", "M14 2v5a1 1 0 0 0 1 1h5"],
  /** Lucide `globe`. */
  globe: ["M22 12a10 10 0 1 0-20 0 10 10 0 0 0 20 0Z", "M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20", "M2 12h20"],
  /** Lucide `download`. */
  download: ["M12 15V3", "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m7 10 5 5 5-5"],
  upload: ["M12 16V3", "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m7 8 5-5 5 5"],
  window: [RECT_18, "M3 8h18"],
  windows: ["M8 8h11a1 1 0 0 1 1 1v11H8z", "M16 5V4H4v12h1"],
  puzzle: ["M9 4.5a2 2 0 0 1 4 0V6h3.5A1.5 1.5 0 0 1 18 7.5V11h-1.5a2 2 0 0 0 0 4H18v3.5a1.5 1.5 0 0 1-1.5 1.5H13v-1.5a2 2 0 0 0-4 0V20H5.5A1.5 1.5 0 0 1 4 18.5V15h1.5a2 2 0 0 0 0-4H4V7.5A1.5 1.5 0 0 1 5.5 6H9Z"],
  bookmark: ["M6 4h12v16l-6-4-6 4Z"],
  settings: ["m9 3-.7 2.4-2 .9L4 5.8l-2 3.4 1.7 1.8v2L2 14.8l2 3.4 2.3-.5 2 .9L9 21h6l.7-2.4 2-.9 2.3.5 2-3.4-1.7-1.8v-2L22 9.2l-2-3.4-2.3.5-2-.9L15 3Z", "M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z"],
  right: ["m9 6 6 6-6 6"],
  /** Lucide `x`. */
  close: ["M18 6 6 18", "m6 6 12 12"],
  /** Lucide `arrow-up`, the icon Tabbit uses for its send button (B-029). */
  send: ["m5 12 7-7 7 7", "M12 19V5"],
  /** Lucide scan-line, for selecting a screen region. */
  screenshot: ["M4 7V5a1 1 0 0 1 1-1h2", "M17 4h2a1 1 0 0 1 1 1v2", "M20 17v2a1 1 0 0 1-1 1h-2", "M7 20H5a1 1 0 0 1-1-1v-2", "M4 12h16"],
  rectangle: ["M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Z"],
  ellipse: ["M21 12c0 4.42-4.03 8-9 8s-9-3.58-9-8 4.03-8 9-8 9 3.58 9 8Z"],
  arrow: ["M7 17 17 7", "M7 7h10v10"],
  line: ["M5 19 19 5"],
  mosaic: ["M3 3h5v5H3zM10 3h4v5h-4zM16 3h5v5h-5zM3 10h5v4H3zM10 10h4v4h-4zM16 10h5v4h-5zM3 16h5v5H3zM10 16h4v5h-4zM16 16h5v5h-5z"],
  text: ["M4 7V4h16v3", "M12 4v16", "M9 20h6"],
  undo: ["M9 14 4 9l5-5", "M4 9h10a6 6 0 0 1 0 12h-1"],
  /** Lucide `paperclip`. */
  attach: ["m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551"],
  /** Lucide `rotate-cw`. */
  refresh: ["M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8", "M21 3v5h-5"],
  /** Lucide `folder`; the project header chip in the composer (Tabbit parity). */
  folder: ["M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"],
  /** Lucide `arrow-left`. */
  back: ["m12 19-7-7 7-7", "M19 12H5"],
  /** Lucide `trash-2`. */
  trash: ["M10 11v6", "M14 11v6", "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6", "M3 6h18", "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"],
  /** Lucide `pin`; the history row's pin-to-top action (B-051). */
  pin: ["M12 17v5", "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"],
  /** Lucide `ellipsis` circles flattened to arcs; the history row's more-actions trigger. */
  more: ["M12 11a1 1 0 1 0 0 2 1 1 0 1 0 0-2", "M19 11a1 1 0 1 0 0 2 1 1 0 1 0 0-2", "M5 11a1 1 0 1 0 0 2 1 1 0 1 0 0-2"],
  /** Lucide `pencil`; the history row's rename action. */
  edit: ["M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z", "m15 5 4 4"],
  /** Lucide `target`, the composer's goal-mode switch. */
  target: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z", "M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12Z", "M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z"],
  element: ["M13 3H5a2 2 0 0 0-2 2v8", "M3 17v2a2 2 0 0 0 2 2h4", "M17 3h2a2 2 0 0 1 2 2v4", "m11 11 10 4-4 2-2 4-4-10Z"],
  /** Lucide `list`, the selected-text quote chip glyph. */
  list: ["M8 6h13", "M8 12h13", "M8 18h13", "M3 6h.01", "M3 12h.01", "M3 18h.01"],
  /** Lucide `list-end`, the queued-messages header (Tabbit's queue section, 2026-12-17 CDP). */
  listEnd: ["M16 12H3", "M16 6H3", "M10 18H3", "M21 6v10a2 2 0 0 1-2 2h-5", "m16 16-2 2 2 2"],
  /** Lucide `loader-circle`; the 立即追问 button's spinner, also Tabbit's queue row glyph. */
  spinner: ["M21 12a9 9 0 1 1-6.219-8.56"],
  /** Lucide `folder-plus`; the project dialog's 创建项目 row (Tabbit 2.1.39.0). */
  folderPlus: ["M12 10v6", "M9 13h6", "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"],
  /** Lucide `settings-2` arcs; the project dialog's 管理项目 row (Tabbit 2.1.39.0). */
  settings2: ["M14 17H5", "M19 7h-9", "M17 20a3 3 0 1 0 0-6a3 3 0 1 0 0 6Z", "M7 10a3 3 0 1 0 0-6a3 3 0 1 0 0 6Z"],
  /** Lucide `plus`; the project card's new-local-task button (Tabbit project manager). */
  plus: ["M5 12h14", "M12 5v14"],
  /** Lucide `arrow-up-down`; the project manager's sort trigger. */
  sort: ["m21 16-4 4-4-4", "M17 20V4", "m3 8 4-4 4 4", "M7 4v16"],
} as const;

export type PanelIconName = keyof typeof ICON_PATH;

/** One stroke icon; `stop` and `pin-filled` are the only filled ones. */
export function PanelIcon({ name, children, className }: { name: PanelIconName | "stop" | "pin-filled"; children?: ReactNode; className?: string }) {
  return (
    <svg className={className ? `panel-icon ${className}` : "panel-icon"} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {name === "stop" ? <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />
        : name === "pin-filled" ? <><path d={ICON_PATH.pin[0]} /><path d={ICON_PATH.pin[1]} fill="currentColor" /></>
        : ICON_PATH[name].map((d) => <path key={d} d={d} />)}
      {children}
    </svg>
  );
}
