// Shapes shared by the main process, the preload and the renderer (the shell's own IPC).
// Agent event shapes come from the agent package as types only.

/** A pending permission prompt (E4): the renderer shows a chip in the omnibox plus a bubble under it, as
 * Chrome does, and answers with one of the decisions below. */
export type PermissionKind = "geolocation" | "camera" | "microphone" | "notifications" | "clipboard-read" | "midi" | "other";

export type PermissionDecision = "allow-once" | "allow-always" | "deny";

export interface PermissionRequest {
  id: number;
  /** The site's host as Chrome's prompt names it (no scheme); a local file is named by its file name. */
  host: string;
  /** Every permission this request asks for, one bubble line each. Camera and microphone count separately. */
  kinds: readonly PermissionKind[];
  /** Chromium's name for the request; selects the generic line when `kinds` is `other`. */
  permission: string;
  /** The tab whose page asked. The prompt shows only while that tab is active. */
  tabId: string;
}

/** What the native permission bubble draws. */
export interface PermissionPopupState {
  id: number;
  host: string;
  kinds: readonly PermissionKind[];
  permission: string;
}

export interface PermissionsApi {
  respond(id: number, decision: PermissionDecision): Promise<void>;
  /** The request ended without a user decision: the prompt expired (`ignored`, as Chrome's does) or a newer
   * request replaced it (`superseded`). The page is refused and nothing is recorded. */
  dismiss(id: number, reason: "ignored" | "superseded"): Promise<void>;
  onRequest(listener: (request: PermissionRequest) => void): () => void;
  /** The page that asked navigated or closed, or the main process dropped the request: the prompt is gone. */
  onCancel(listener: (id: number) => void): () => void;
  /** Draws the request bubble in its native view, below the omnibox chip at the given content coordinates. */
  openBubble(id: number, x: number, y: number): Promise<void>;
  /** Removes the bubble; the request stays pending behind the chip. The shell closed it itself, so the main
   * process does not report it back; hiding it while another tab is active keeps the request's bubble marked
   * open, so it reopens when the tab returns (as Chrome's does). */
  closeBubble(): void;
  /** Follows the chip when the window layout changes. */
  moveBubble(x: number, y: number): void;
  /** The bubble went away: its close button, Escape, or the main process removed it. `decision` is set when a
   * button closed it, so the chip can confirm it. */
  onBubbleClosed(listener: (state: { id: number; decision?: PermissionDecision }) => void): () => void;
}

/** The bubble's own view: it receives the state to draw and reports its size, closing and decisions. */
export interface PermissionPopupApi {
  onState(listener: (state: PermissionPopupState | null) => void): () => void;
  ready(): void;
  resize(width: number, height: number): void;
  close(): void;
  respond(id: number, decision: PermissionDecision): Promise<void>;
}

/** A server asking for a username and password before it shows a page. */
export interface AuthRequest {
  id: number;
  title: string;
  message: string;
}

export interface AuthApi {
  /** `null` cancels; otherwise `[username, password]`. */
  respond(id: number, credentials: string[] | null): Promise<void>;
  onRequest(listener: (request: AuthRequest) => void): () => void;
  /** The page that asked closed before the form was answered. */
  onCancel(listener: (id: number) => void): () => void;
}
