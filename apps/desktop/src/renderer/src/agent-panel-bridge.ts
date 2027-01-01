// What the agent process tells the panel, and the switch that answers it: the state and permission
// mode the panel reads on mount and follows afterwards, the task events it reacts to, and the page
// selection that mirrors into the composer. The panel owns the state these subscriptions write to.

import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { AgentMode, AgentState } from "../../shared/ipc";
import { conversations, type Snapshot } from "./conversations";
import type { ComposerHandle } from "./Composer";
import type { DraftSegments } from "./agent-panel-draft";
import { markStaleReferences, staleElementText } from "./agent-panel-send";
import { t } from "./ui-text";

/** The page a selection came from, as the quote chip's origin label. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

export function useAgentBridge({ composerRef, mountedRef, inertRef, activeTabIdRef, pageActionRef, stopLockRef, queuedElementDrafts, restoreDraft, clearBusyHint, initialRetry, setState, setModeState, setModeReady, setStatus, setActionError, setStopPending }: {
  composerRef: RefObject<ComposerHandle | null>;
  mountedRef: RefObject<boolean>;
  /** The panel's own `inert` and active tab, read through refs so the listeners register once. */
  inertRef: RefObject<boolean>;
  activeTabIdRef: RefObject<string | undefined>;
  pageActionRef: RefObject<{ id: string; scope: string; status: string } | null>;
  stopLockRef: RefObject<boolean>;
  /** Drafts of queued prompts whose element references may go stale before they run. */
  queuedElementDrafts: RefObject<Map<string, { conversationId: string; segments: DraftSegments }>>;
  restoreDraft: (id: string, segments: DraftSegments, message: string) => void;
  clearBusyHint: () => void;
  /** Bumped to read the state and mode again after a failed read. */
  initialRetry: number;
  setState: Dispatch<SetStateAction<AgentState | null>>;
  setModeState: Dispatch<SetStateAction<AgentMode>>;
  setModeReady: Dispatch<SetStateAction<boolean>>;
  setStatus: Dispatch<SetStateAction<string>>;
  setActionError: (message: string) => void;
  setStopPending: Dispatch<SetStateAction<boolean>>;
}): void {
  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    let stateReceived = false;
    let modeReceived = false;
    const offState = window.piBrowser.agent.onState((next) => {
      stateReceived = true;
      setState(next);
      if (next !== "running") {
        stopLockRef.current = false;
        setStopPending(false);
      } else {
        setStatus("");
      }
    });
    const offMode = window.piBrowser.agent.onMode((next) => {
      modeReceived = true;
      setModeState(next);
      setModeReady(true);
    });
    void window.piBrowser.agent.state().then(
      (next) => { if (!cancelled && !stateReceived) setState(next); },
      () => { if (!cancelled) setActionError(t("无法读取 Agent 状态，请重试读取。", "Couldn't read the Agent state. Try reading it again.")); },
    );
    void window.piBrowser.agent.mode().then(
      (next) => {
        if (!cancelled && !modeReceived) {
          setModeState(next);
          setModeReady(true);
        }
      },
      () => { if (!cancelled) setActionError(t("无法读取权限模式，请重试读取。", "Couldn't read the permission mode. Try reading it again.")); },
    );
    // Entries are recorded by the conversation store for every conversation; the panel only reacts
    // to the conversation on screen (ADR 0020).
    const offEvent = window.piBrowser.agent.onEvent((taskId, event) => {
      if (event.kind === "queued-element-stale") {
        const draft = queuedElementDrafts.current.get(event.queueId);
        queuedElementDrafts.current.delete(event.queueId);
        if (draft) restoreDraft(draft.conversationId, markStaleReferences(draft.segments, event.nodeIds), staleElementText());
        return;
      }
      if (event.kind === "queued" || event.kind === "steered") queuedElementDrafts.current.delete(event.queueId);
      // The queued message just fired ("queued"), joined the running turn ("steered") or was
      // dropped with a cancelled task ("queued-dropped"): the previous task's browser phase no
      // longer describes the status line.
      if (event.kind === "queued" || event.kind === "steered" || event.kind === "queued-dropped") {
        setStatus("");
      }
      if (event.kind === "queued-dropped") {
        for (const [id, draft] of queuedElementDrafts.current) {
          const snapshot = conversations.get(draft.conversationId);
          if (snapshot?.sessionFile === event.sessionFile && !snapshot.queue.some((item) => item.id === id)) queuedElementDrafts.current.delete(id);
        }
        if (conversations.owns(taskId)) setActionError(t("任务已停止，排队中的消息未发送。", "The task stopped. Queued messages were not sent."));
      }
    });
    // Selection on the active tab's page mirrors into the composer's one live quote chip (F1): a
    // new selection replaces it, a cleared selection removes it, nothing is ever sent by itself.
    const offSelection = window.piBrowser.tabs.onSelection((tabId, text, url) => {
      if (inertRef.current || tabId !== activeTabIdRef.current || pageActionRef.current) return;
      composerRef.current?.updateLiveQuote(hostOf(url) || url, text || null, url, tabId);
    });
    return () => {
      cancelled = true;
      mountedRef.current = false;
      clearBusyHint();
      offState();
      offMode();
      offEvent();
      offSelection();
    };
  }, [activeTabIdRef, clearBusyHint, composerRef, inertRef, initialRetry, mountedRef, pageActionRef, queuedElementDrafts, restoreDraft, setActionError, setModeReady, setModeState, setState, setStatus, setStopPending, stopLockRef]);
}

export interface ModeSwitch {
  switchMode: (next: AgentMode) => Promise<void>;
  /** Switching from the pills: the draft takes the focus back once the preference is saved. */
  chooseMode: (next: AgentMode) => void;
}

export function useModeSwitch({ active, activeId, mode, busy, running, actionLockRef, mountedRef, inert, composerRef, setActionPending, setActionError }: {
  active: Snapshot;
  activeId: string;
  /** The switch's current position; a conversation with a sticky mode ignores it. */
  mode: AgentMode;
  busy: boolean;
  running: boolean;
  actionLockRef: RefObject<boolean>;
  mountedRef: RefObject<boolean>;
  inert: boolean;
  composerRef: RefObject<ComposerHandle | null>;
  setActionPending: (pending: "submit" | "reset" | "mode" | "search" | "open" | null) => void;
  setActionError: (message: string) => void;
}): ModeSwitch {
  const switchMode = async (next: AgentMode) => {
    if (next === (active.mode ?? mode) || busy || running || actionLockRef.current) return;
    if (active.companionId) {
      conversations.switchMode(activeId, next);
      return;
    }
    // Captured before the IPC round-trip: the store re-points this conversation, not whichever
    // one is active when the await settles.
    const conversationId = activeId;
    actionLockRef.current = true;
    setActionPending("mode");
    setActionError("");
    try {
      await window.piBrowser.agent.setMode(next);
      // The window default covers future conversations; the conversation on screen keeps running in
      // its sticky mode unless it is re-pointed here (ADR 0020 决策 2 修订).
      conversations.switchMode(conversationId, next);
    }
    catch { if (mountedRef.current) setActionError(t("切换模式失败，请重试。当前模式未变更。", "Couldn't switch modes. Try again. The current mode is unchanged.")); }
    finally {
      actionLockRef.current = false;
      if (mountedRef.current) setActionPending(null);
    }
  };

  const chooseMode = (next: AgentMode) => {
    // Like the reference composer, choosing a mode returns to the draft instead of leaving focus
    // on a control that becomes temporarily disabled while the preference is saved.
    void switchMode(next).finally(() => {
      if (mountedRef.current && !inert) composerRef.current?.focus({ preventScroll: true });
    });
  };

  return { switchMode, chooseMode };
}
