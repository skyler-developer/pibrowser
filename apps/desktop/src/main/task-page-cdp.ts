/** Page-session CDP commands as the host passes them to the target's Chromium. */

type Json = Record<string, unknown>;

/** A page session's emulated viewport (page.setViewportSize) makes Chromium resize the target's
 * native view — a task page or a lent user tab — to the emulated size, and that view then paints
 * past its bounds over neighbouring tabs and the shell's sidebar. Told not to resize, Chromium
 * lays the page out at the emulated size and clips it to the view's bounds; screenshots still
 * cover the emulated viewport. `Emulation.setVisibleSize` resizes the visible area the same way
 * (Playwright never sends it; a model script may), so it is refused instead of rewritten. */
export function taskPageCommand(method: string, params: Json): Json {
  if (method === "Emulation.setVisibleSize") throw new Error("Task page emulation cannot resize the native view");
  if (method === "Emulation.setDeviceMetricsOverride") return { ...params, dontSetVisibleSize: true };
  return params;
}
