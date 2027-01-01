// Which window an IPC event belongs to, and the guards a channel group puts on it. Every handler
// resolves its window from the sender, so the rules live here instead of being restated per group.

import type { IpcMainInvokeEvent } from "electron";
import type { Shell } from "../shell";

/** Whatever resolves the window an IPC event comes from, by the sender's webContents id. The host is
 * passed rather than its method so the call keeps the host's own `this`. */
export interface ShellHost {
  shellFor(senderId: number): Shell;
}

/** A handler that receives its window instead of the event, with the event's own arguments. */
export type PerWindow = <T>(fn: (shell: Shell, ...args: unknown[]) => T | Promise<T>) =>
  (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>;

/** Per-window handlers: the window comes from the sender, whatever frame sent the event. */
export function perWindowFor(host: ShellHost): PerWindow {
  return (fn) => (event, ...args) => fn(host.shellFor(event.sender.id), ...args);
}

/** The window of an event that only the shell's own main frame may send: a page frame must never
 * reach a channel that manages the app. */
export function mainFrameShell(host: ShellHost, event: IpcMainInvokeEvent): Shell {
  const owner = host.shellFor(event.sender.id);
  if (event.senderFrame !== event.sender.mainFrame) throw new Error("plugins require the shell's main frame");
  return owner;
}

/** The window of an event only a regular window's main frame may send; `refusal` is what the caller
 * is told when a temporary window or a page frame tries. */
export function regularWindow(host: ShellHost, event: IpcMainInvokeEvent, refusal: string): Shell {
  const owner = host.shellFor(event.sender.id);
  if (owner.temporary || event.senderFrame !== event.sender.mainFrame) throw new Error(refusal);
  return owner;
}
