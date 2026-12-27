// The agent cursor (ADR 0038): the shell's side of the in-page cursor that shows where the task's
// pointer and keyboard actions land. TaskBrowser hands it every Input.* command it forwards to a
// page session, with the label CursorLabelState resolved; this module queues the events per page and
// runs them in the page's isolated world through agent-cursor-script.js. The overlay is host UI: the
// agent never injects it, the page's CSP does not govern it and the page cannot click it.

import type { WebContents } from "electron";
import { CursorLabelState, type CursorEvent, type CursorInput } from "./agent-cursor-event";
import OVERLAY from "./agent-cursor-script.js?raw";
import { t } from "./ui-text";

/** The isolated world of the cursor overlay; separate from the source read's (1001), so neither sees the other's globals. */
export const AGENT_CURSOR_WORLD = 1002;
/** Events waiting for one page; beyond it the oldest pointer move is dropped, since a later one supersedes it. */
const QUEUE_LIMIT = 16;

type Item = { kind: "event"; event: CursorEvent } | { kind: "hide" };

interface Entry {
  contents: WebContents;
  queue: Item[];
  draining: boolean;
}

/** Runs cursor events for every page the task drives. Events are serialized per page so the overlay
 * never sees a release before its press, and a page that cannot run the overlay is left alone. */
export class AgentCursor implements CursorInput {
  private readonly entries = new Map<number, Entry>();

  /** Shows the cursor for one forwarded input command. `command` is the classification of that
   * command; `labels` is the session's label state, which decides between the model's label and a verb. */
  input(contents: WebContents, command: Omit<CursorEvent, "label">, labels: CursorLabelState): void {
    const verbs = { click: t("点击", "Click"), scroll: t("滚动", "Scroll"), drag: t("拖拽", "Drag"), type: t("输入", "Type") };
    this.push(contents, { kind: "event", event: { ...command, label: labels.resolve(command, verbs) } });
  }

  /** Fades the cursor out on one page: the task let go of it. */
  hide(contents: WebContents): void {
    this.push(contents, { kind: "hide" });
  }

  /** Fades the cursor out everywhere the task has shown it (the turn or task ended). */
  hideAll(): void {
    for (const [id, entry] of this.entries) {
      if (entry.contents.isDestroyed()) this.entries.delete(id);
      else this.hide(entry.contents);
    }
  }

  private push(contents: WebContents, item: Item): void {
    if (contents.isDestroyed()) return;
    let entry = this.entries.get(contents.id);
    if (!entry) {
      entry = { contents, queue: [], draining: false };
      this.entries.set(contents.id, entry);
    }
    entry.queue.push(item);
    while (entry.queue.length > QUEUE_LIMIT) {
      const move = entry.queue.findIndex((queued) => queued.kind === "event" && (queued.event.kind === "move" || queued.event.kind === "drag"));
      // A dropped hide leaves the overlay on the page: drop the oldest event instead, and only a
      // queue of hides (identical, the newest suffices) drops its oldest hide.
      const event = entry.queue.findIndex((queued) => queued.kind === "event");
      entry.queue.splice(move >= 0 ? move : event >= 0 ? event : 0, 1);
    }
    if (entry.draining) return;
    entry.draining = true;
    void this.drain(entry);
  }

  private async drain(entry: Entry): Promise<void> {
    const { contents } = entry;
    try {
      while (entry.queue.length > 0 && !contents.isDestroyed()) {
        const item = entry.queue.shift();
        if (!item) break;
        if (item.kind === "hide") await run(contents, "window.__piAgentCursor ? (window.__piAgentCursor.hide(), true) : false");
        else {
          const event = JSON.stringify(item.event);
          await run(contents, `window.__piAgentCursor ? window.__piAgentCursor.update(${event}) : false`, `${OVERLAY}\nwindow.__piAgentCursor.update(${event})`);
        }
      }
    } catch {
      // The page navigated, crashed or closed under the overlay; its pending events are not worth retrying.
      entry.queue.length = 0;
    } finally {
      entry.draining = false;
      if (contents.isDestroyed()) this.entries.delete(contents.id);
    }
  }
}

/** Runs `code` in the overlay's isolated world. The expression answers false when the document has no
 * overlay yet (a new document after navigation); `install` then runs the overlay source as a
 * statement and applies the same event. A page that cannot run scripts rejects, which the caller
 * treats as gone. */
async function run(contents: WebContents, code: string, install?: string): Promise<void> {
  const installed = await contents.executeJavaScriptInIsolatedWorld(AGENT_CURSOR_WORLD, [{ code }]);
  if (installed !== false || !install || contents.isDestroyed()) return;
  await contents.executeJavaScriptInIsolatedWorld(AGENT_CURSOR_WORLD, [{ code: install }]);
}
