// The shell's view of the tab strip, and the conversation binding that follows it: which tabs
// exist, which tab still shows each internal page, and which conversation belongs to the tab on
// screen (ADR 0020).

import { useEffect, useRef, useState } from "react";
import { INTERNAL_PAGES, type InternalPage, type TabSummary } from "../../shared/ipc";
import { conversations } from "./conversations";

/** Each internal page's tab: the active one, else the tracked one while it still shows that page. */
function retainedInternalTabIds(next: TabSummary[], current: Partial<Record<InternalPage, string>>): Partial<Record<InternalPage, string>> {
  const result: Partial<Record<InternalPage, string>> = {};
  for (const page of Object.keys(INTERNAL_PAGES) as InternalPage[]) {
    const id = next.find((tab) => tab.active && tab.internalPage === page)?.id
      ?? next.find((tab) => tab.id === current[page] && tab.internalPage === page)?.id;
    if (id) result[page] = id;
  }
  return result;
}

export function useShellTabs() {
  const [{ tabs, internalTabIds }, setTabState] = useState<{ tabs: TabSummary[]; internalTabIds: Partial<Record<InternalPage, string>> }>({ tabs: [], internalTabIds: {} });

  useEffect(() => {
    let useInitial = true;
    const setTabs = (next: TabSummary[]) => setTabState((current) => ({
      tabs: next,
      // Keep a page's surface mounted when switching to a website, but only mount one copy of its form.
      internalTabIds: retainedInternalTabIds(next, current.internalTabIds),
    }));
    const off = window.piBrowser.tabs.onChanged((next) => { useInitial = false; setTabs(next); });
    void window.piBrowser.tabs.list().then((initial) => { if (useInitial) setTabs(initial); }).catch(() => undefined);
    return () => { useInitial = false; off(); };
  }, []);

  return { tabs, internalTabIds };
}

/** Conversations belong to tabs (ADR 0020): switching tabs puts that tab's conversation on
 * screen; a tab that never sent one shows its default state, and a closed tab releases its
 * binding while the conversation stays reachable from history. */
export function useTabConversationBinding({ tabs, activeTabId }: {
  tabs: TabSummary[];
  activeTabId: string | null;
}) {
  useEffect(() => {
    if (activeTabId) conversations.switchTab(activeTabId);
  }, [activeTabId]);

  const knownTabs = useRef<Set<string>>(new Set());
  useEffect(() => {
    const live = new Set(tabs.map((tab) => tab.id));
    for (const id of knownTabs.current) if (!live.has(id)) conversations.forgetTab(id);
    knownTabs.current = live;
  }, [tabs]);
}
