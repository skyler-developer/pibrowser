// The permission prompt's state (E4), shared by the omnibox chip (AddressBar) and the controller that talks to
// the main process (PermissionPrompt). It follows Chrome's chip lifecycle: the request bubble opens with the
// request; closing it without deciding leaves the request pending behind the chip, which loses its text after
// 12 s and expires 6 s later; a decision turns the chip into a four-second confirmation that opens the site info.

import { useSyncExternalStore } from "react";
import type { PermissionDecision, PermissionRequest } from "../../shared/ipc";

export interface PermissionPromptState {
  request: PermissionRequest | null;
  /** The tab shown; the prompt belongs to `request.tabId` and shows only while that tab is active. */
  activeTabId: string | null;
  /** The request bubble is showing under the chip. */
  bubbleOpen: boolean;
  /** The chip shows only its icon, as Chrome's does after 12 s without the bubble. */
  collapsed: boolean;
  /** The decision made; the chip confirms it and then goes away. */
  confirmation: PermissionDecision | null;
  /** Counts chip hovers; each one restarts the collapse timer, as in Chrome. */
  hoverCount: number;
  /** The user has typed in the address bar and not yet submitted or cancelled (Chrome's `user_input_in_progress`). */
  addressEditing: boolean;
}

const initial: PermissionPromptState = { request: null, activeTabId: null, bubbleOpen: false, collapsed: false, confirmation: null, hoverCount: 0, addressEditing: false };
let state: PermissionPromptState = initial;
const listeners = new Set<() => void>();

function set(patch: Partial<PermissionPromptState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export const permissionPromptStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getSnapshot(): PermissionPromptState {
    return state;
  },
  setActiveTab(tabId: string | null): void {
    if (state.activeTabId !== tabId) set({ activeTabId: tabId });
  },
  /** The address bar's edit state: a draft exists from the first typed character until it is submitted or cancelled. */
  setAddressEditing(editing: boolean): void {
    if (state.addressEditing !== editing) set({ addressEditing: editing });
  },
  /** A page asked: the chip appears and the bubble opens, unless the user is typing in the address bar (the
   * bubble would take the keyboard away). Only one prompt shows at a time, so a request still waiting is
   * dropped first, as an expired one is. */
  receive(request: PermissionRequest): void {
    const previous = state.request;
    if (previous && previous.id !== request.id) void window.piBrowser.permissions.dismiss(previous.id, "superseded");
    set({ request, bubbleOpen: !state.addressEditing, collapsed: false, confirmation: null });
  },
  /** The request is over without the prompt showing a decision to confirm: everything goes away. */
  cancelled(id: number): void {
    if (state.request?.id !== id) return;
    set({ request: null, bubbleOpen: false, collapsed: false, confirmation: null });
  },
  /** The bubble went away, with a decision (the chip now confirms it) or without one (the request stays pending). */
  bubbleClosed(id: number, decision?: PermissionDecision): void {
    if (state.request?.id !== id) return;
    if (decision) set({ bubbleOpen: false, collapsed: false, confirmation: decision });
    else set({ bubbleOpen: false });
  },
  /** The chip was clicked while the request waits: the bubble toggles. */
  toggleBubble(): void {
    if (!state.request || state.confirmation) return;
    set({ bubbleOpen: !state.bubbleOpen, collapsed: false });
  },
  /** The address bar took focus: the bubble makes room for typing, as Chrome's does when the omnibox is focused.
   * Ignored while another tab is active: removing the hidden bubble's view hands the shell the keyboard back,
   * and Chromium re-fires focus on the address bar, which is not the user's doing. */
  dismissBubble(): void {
    if (state.request && state.bubbleOpen && permissionPromptVisible(state)) set({ bubbleOpen: false });
  },
  collapse(): void {
    if (state.request && !state.collapsed) set({ collapsed: true });
  },
  hover(): void {
    if (state.request && !state.confirmation) set({ hoverCount: state.hoverCount + 1 });
  },
};

/** Whether the prompt's chip and bubble are shown now: only for the tab whose page asked. */
export function permissionPromptVisible(state: PermissionPromptState): boolean {
  return state.request !== null && state.request.tabId === state.activeTabId;
}

export function usePermissionPrompt(): PermissionPromptState {
  return useSyncExternalStore(permissionPromptStore.subscribe, permissionPromptStore.getSnapshot);
}
