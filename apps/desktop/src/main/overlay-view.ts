import { join } from "node:path";
import type { WebContents } from "electron";

/** Loads the renderer bundle into one of the shell's hidden views. `query` names the view: the
 * renderer mounts what it names, and a harness finds the target by the same marker in CDP. Every
 * overlay resolves the dev server the same way, so one view cannot drift from the others.
 *
 * `import.meta.dirname` is the main bundle's directory: like every other main-process module this
 * one is bundled into `out/main/index.js`, and the renderer sits beside it under `out/renderer`. */
export function loadOverlayView(contents: WebContents, query: Record<string, string>): Promise<void> {
  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  if (rendererUrl) {
    const target = new URL(rendererUrl);
    for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value);
    return contents.loadURL(target.href);
  }
  return contents.loadFile(join(import.meta.dirname, "../renderer/index.html"), { query });
}
