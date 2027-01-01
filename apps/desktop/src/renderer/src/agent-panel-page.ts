// The page-attachment actions a product plugin contributes (summarize, extract, …): which of them
// the attached page offers, and the one in flight while its reference is being built. The panel
// owns the chip and the detach state; the action lifecycle lives here.

import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { MAX_PROMPT_REFERENCES, type AgentMode, type TabSummary } from "../../shared/ipc";
import { t } from "./ui-text";
import { conversations } from "./conversations";
import type { ComposerHandle, ComposerReference } from "./Composer";
import type { PageContextActionContribution } from "./product-plugin-host/ProductUi";

interface PageActionState { id: string; scope: string; status: string }

export interface PageActions {
  /** The action in flight, or null; the chip shows its status while it runs. */
  pageAction: PageActionState | null;
  pageActionEnabled: boolean;
  /** What the action in flight is bound to: the conversation, the tab and its address. */
  pageActionScope: string;
  pageActionStatus: string | undefined;
  beginPageAction: (id: string, status: string) => boolean;
  finishPageAction: (id: string, reference?: ComposerReference, restoreFocus?: boolean) => void;
  /** Reports an action's failure, unless the action no longer belongs to this page. */
  reportError: (message: string) => void;
  /** Drops an action that belongs to the conversation that just left the screen. */
  resetPageActions: () => void;
}

export function usePageActions({ activeId, activeTab, pageContextActions, variant, inert, running, busy, pageDetached, promptModeNow, composerComposing, composerRef, actionLockRef, pageActionRef, referenceCount, addReferences, setActionError, setTabPicker }: {
  activeId: string;
  activeTab: TabSummary | undefined;
  pageContextActions: readonly PageContextActionContribution[] | undefined;
  variant: "sidebar" | "newTab";
  inert: boolean;
  running: boolean;
  busy: boolean;
  pageDetached: boolean;
  promptModeNow: AgentMode;
  composerComposing: boolean;
  composerRef: RefObject<ComposerHandle | null>;
  actionLockRef: RefObject<boolean>;
  /** The action in flight, shared with the send path and the page-selection listener. */
  pageActionRef: RefObject<PageActionState | null>;
  referenceCount: (editor: ComposerHandle) => number;
  addReferences: (items: ComposerReference[], preserveSelectionText?: boolean) => void;
  setActionError: (message: string) => void;
  setTabPicker: (source: "toolbar" | "mention" | null) => void;
}): PageActions {
  const [pageAction, setPageAction] = useState<PageActionState | null>(null);
  const pageActionEnabled = Boolean(pageContextActions?.length && activeTab && !activeTab.navigationError && !activeTab.loading && !activeTab.taskOperating
    && variant === "sidebar" && !inert && !running && !busy && !pageDetached && promptModeNow === "local");
  const pageActionScope = pageActionEnabled ? JSON.stringify([activeId, activeTab?.id, activeTab?.url]) : "";
  // The scope as of the last commit, for callbacks that must not act on a scope that has moved on.
  const pageActionScopeRef = useRef(pageActionScope);
  useLayoutEffect(() => { pageActionScopeRef.current = pageActionScope; }, [pageActionScope]);
  useLayoutEffect(() => {
    if (pageActionRef.current && pageActionRef.current.scope !== pageActionScope) {
      pageActionRef.current = null;
      setPageAction(null);
    }
  }, [pageActionRef, pageActionScope]);

  const beginPageAction = (id: string, status: string): boolean => {
    const editor = composerRef.current;
    if (!pageActionEnabled || !editor || pageActionRef.current || actionLockRef.current || composerComposing) return false;
    if (referenceCount(editor) >= MAX_PROMPT_REFERENCES) {
      setActionError(t(
        "引用已达到上限，请先移除一项。", "The reference limit is reached. Remove a reference first.",
      ));
      return false;
    }
    editor.rememberReferenceCaret();
    setTabPicker(null);
    setActionError("");
    const action = { id, scope: pageActionScope, status };
    pageActionRef.current = action;
    setPageAction(action);
    return true;
  };

  const finishPageAction = (id: string, reference?: ComposerReference, restoreFocus = false) => {
    const action = pageActionRef.current;
    if (!action || action.id !== id || action.scope !== pageActionScope || pageActionScopeRef.current !== action.scope
      || conversations.activeId() !== activeId) return;
    pageActionRef.current = null;
    setPageAction(null);
    if (reference) addReferences([reference], true);
    else if (restoreFocus) composerRef.current?.restoreReferenceCaret();
  };

  const reportError = (message: string) => {
    if (pageActionScopeRef.current === pageActionScope) setActionError(message);
  };

  const resetPageActions = useCallback(() => {
    pageActionRef.current = null;
    setPageAction(null);
  }, [pageActionRef]);

  return {
    pageAction,
    pageActionEnabled,
    pageActionScope,
    pageActionStatus: pageAction?.scope === pageActionScope ? pageAction.status : undefined,
    beginPageAction, finishPageAction, reportError, resetPageActions,
  };
}
