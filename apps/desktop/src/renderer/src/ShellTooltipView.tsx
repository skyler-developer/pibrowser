// The shell tooltip, drawn in a native view of its own that the main process places over the page views
// (main/shell-tooltip.ts). The shell measures the tooltip and sends its text, side and box; this
// component paints that box at the view's margin with the shell's `.tooltip` styles, so it looks the same
// as it would inside the shell.

import { useEffect, useState, type CSSProperties } from "react";
import { SHELL_TOOLTIP_FACING_MARGIN, SHELL_TOOLTIP_MARGIN, type ShellTooltipState } from "../../shared/ipc";

/** Shared with the ruler so the native view has room for the label and the shortcut. */
export function TooltipContent({ text, shortcut }: Pick<ShellTooltipState, "text" | "shortcut">) {
  return <><span>{text}</span>{shortcut ? <kbd aria-hidden="true">{shortcut}</kbd> : null}</>;
}

export function ShellTooltipView() {
  const bridge = window.piBrowserShellTooltip;
  const [state, setState] = useState<ShellTooltipState | null>(null);

  useEffect(() => {
    if (!bridge) return;
    const off = bridge.onState(setState);
    bridge.ready();
    return off;
  }, [bridge]);

  // The view covers a few pixels of the page area around the tooltip (the shadow margin). A press
  // there never reaches the shell document, so it is reported here and the main process hides the view,
  // like a press on the shell does.
  useEffect(() => {
    const press = () => window.piBrowserShellTooltip?.pointer();
    window.addEventListener("pointerdown", press);
    return () => window.removeEventListener("pointerdown", press);
  }, []);

  if (!state) return null;
  // On the side facing the described element the view leaves room for the arrow only (see
  // main/shell-tooltip.ts).
  const horizontal = state.side === "left" || state.side === "right";
  const style = {
    left: horizontal && state.side === "right" ? SHELL_TOOLTIP_FACING_MARGIN : SHELL_TOOLTIP_MARGIN,
    top: !horizontal && state.side === "bottom" ? SHELL_TOOLTIP_FACING_MARGIN : SHELL_TOOLTIP_MARGIN,
    width: state.width,
    height: state.height,
    "--tooltip-arrow": `${state.arrow}px`,
  } as CSSProperties;
  return (
    <div key={state.visit} role="tooltip" className={`tooltip tooltip-${state.side}`} style={style}>
      <TooltipContent text={state.text} shortcut={state.shortcut} />
      <span className="tooltip-arrow" aria-hidden="true" />
    </div>
  );
}
