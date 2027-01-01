// What the shell reads from the settings and bookmarks stores: the model selection the panel
// shows, the Agent backend the settings page chose, the import offer, the sites blocked from AI,
// and the bookmarks bar's rows. A snapshot that could not be read retries a few times before
// waiting for the next change, so a transient failure does not leave the window on defaults.

import { useCallback, useEffect, useState } from "react";
import type { BookmarkEntry, ModelSelectionUpdate } from "../../shared/ipc";
import type { ModelSelectionView } from "./ModelSwitcher";

export function useShellSettings() {
  const [bookmarks, setBookmarks] = useState<BookmarkEntry[]>([]);
  const [modelView, setModelView] = useState<ModelSelectionView | null>(null);
  /** Which Agent the settings page selected for the panel's next message (ADR 0040); null until the
   * first settings snapshot arrives, which the panel reads as the built-in agent. */
  const [agentBackend, setAgentBackend] = useState<{ id: string; model: string } | null>(null);
  // False until the first settings snapshot says whether the import offer is due, so nothing else
  // claims the new-tab surface first.
  const [importPrompt, setImportPrompt] = useState<{ known: boolean; pending: boolean }>({ known: false, pending: false });
  const [blockedSites, setBlockedSites] = useState<string[]>([]);

  // Settings can change with the tab in the background or in another window.
  useEffect(() => {
    let request = 0;
    let attempts = 0;
    let retry: number | null = null;
    const refresh = () => {
      // One read at a time: a retry another read superseded must not fire later.
      if (retry !== null) {
        window.clearTimeout(retry);
        retry = null;
      }
      const id = ++request;
      void window.piBrowser.settings.get().then((view) => {
        if (id !== request) return;
        attempts = 0;
        setModelView({
          selectedModel: view.selectedModel,
          modelByProvider: view.modelByProvider,
          customProviders: view.customProviders,
          hasApiKeys: view.hasApiKeys,
        });
        setAgentBackend({ id: view.agentBackend, model: view.agentBackendModel });
        setImportPrompt({ known: true, pending: view.chromeImportPrompt });
        setBlockedSites(view.blockedSites);
      }).catch(() => {
        // A snapshot that could not be read leaves the window on the built-in agent, which is not
        // what the settings say: retry a few times before waiting for the next settings change.
        if (id !== request || attempts >= 3) return;
        retry = window.setTimeout(refresh, 1000 * 2 ** attempts);
        attempts += 1;
      });
    };
    const off = window.piBrowser.settings.onChanged(() => { attempts = 0; refresh(); });
    refresh();
    return () => { ++request; if (retry !== null) window.clearTimeout(retry); off(); };
  }, []);

  // Saves a selection picked in the panel's model switcher; the switcher keeps its previous
  // selection on screen when this rejects (a failed save leaves nothing changed).
  const saveModelSelection = useCallback(async (patch: ModelSelectionUpdate) => {
    await window.piBrowser.settings.save(patch);
    setModelView((current) => current ? { ...current, ...patch } : current);
  }, []);

  useEffect(() => {
    void window.piBrowser.bookmarks.list().then(setBookmarks);
    return window.piBrowser.bookmarks.onChanged(setBookmarks);
  }, []);

  return { bookmarks, modelView, agentBackend, importPrompt, setImportPrompt, blockedSites, saveModelSelection };
}
