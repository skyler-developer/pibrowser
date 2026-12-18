// The shared project creation flow: native folder picker -> trust confirmation -> registration.
// Every surface that can add a project (the composer's project dialog, the sidebar project view,
// the project manager page) goes through this one flow, so the modal and its confirmation copy stay
// identical; the dialog itself is ProjectTrustDialog, mounted once at the shell root.
import { t } from "./ui-text";
import type { ProjectsView } from "../../shared/ipc";

export interface ProjectCreationState {
  /** Canonical folder chosen in the native picker. */
  path: string;
  /** Inline failure of the registration call; empty while healthy. */
  error: string;
  /** True while projects.create is in flight. */
  busy: boolean;
}

let snapshot: ProjectCreationState | null = null;
let resolveFlow: ((view: ProjectsView | null) => void) | null = null;
let picking = false;
let returnFocus: HTMLElement | null = null;
let restoreSeq = 0;
const listeners = new Set<() => void>();
/** The trust dialog only; the manager's remove confirmation shares `.project-modal`. */
const TRUST_MODAL = ".project-trust-modal";

function publish(next: ProjectCreationState | null): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

export function subscribeProjectCreation(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function projectCreationSnapshot(): ProjectCreationState | null {
  return snapshot;
}

/** Opens the folder picker, then waits for the user's trust decision. Resolves to the registered
 * view or null (cancelled); rejects when the picker itself fails. Only one flow runs at a time. */
export async function requestProjectCreation(): Promise<ProjectsView | null> {
  if (resolveFlow || picking) return null;
  const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  picking = true;
  let path: string | null;
  try {
    path = await window.piBrowser.projects.pickFolder();
  } finally {
    picking = false;
  }
  if (!path) return null;
  // A new flow takes over focus restoration; any previous flow's retry loop must stop.
  restoreSeq += 1;
  returnFocus = origin?.isConnected ? origin : null;
  return new Promise<ProjectsView | null>((resolve) => {
    resolveFlow = resolve;
    publish({ path, error: "", busy: false });
  });
}

function finish(view: ProjectsView | null): void {
  const resolve = resolveFlow;
  const restore = returnFocus;
  resolveFlow = null;
  returnFocus = null;
  publish(null);
  resolve?.(view);
  // Every surface disables its create trigger while the flow is pending and clears that state when
  // the returned promise settles; the modal itself unmounts a render after publish. Wait until both
  // have drained before handing focus back, otherwise a disabled trigger silently drops it onto the
  // page body. A caller that already moved focus deliberately (the composer refocus after selecting
  // a project) keeps it.
  let attempts = 0;
  const seq = ++restoreSeq;
  const restoreFocus = () => {
    if (seq !== restoreSeq || !restore?.isConnected) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected && !active.closest(TRUST_MODAL)) return;
    const closed = !document.querySelector(TRUST_MODAL);
    const enabled = !(restore instanceof HTMLButtonElement && restore.disabled);
    if (!closed || !enabled) {
      if (attempts++ < 30) requestAnimationFrame(restoreFocus);
      return;
    }
    restore.focus({ preventScroll: true });
  };
  requestAnimationFrame(restoreFocus);
}

/** Registers the picked folder after the trust confirmation and closes the modal. */
export async function confirmProjectCreation(): Promise<void> {
  if (!snapshot || snapshot.busy) return;
  const { path } = snapshot;
  publish({ path, error: "", busy: true });
  try {
    const view = await window.piBrowser.projects.create(path);
    finish(view);
  } catch {
    if (snapshot) {
      publish({
        path,
        error: t("无法创建项目，目录可能已被移除。请重试或重新选择文件夹。", "The project could not be created; its folder may have been removed. Try again or choose another folder."),
        busy: false,
      });
    }
  }
}

/** Dismisses the trust modal without registering the folder. */
export function cancelProjectCreation(): void {
  if (!snapshot || snapshot.busy) return;
  finish(null);
}
