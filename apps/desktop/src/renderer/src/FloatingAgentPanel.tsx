import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { internalPageForUrl, type AgentPanelTransfer, type FloatingPanelApi } from "../../shared/ipc";
import { blockedTaskHost } from "../../shared/blocked-host";
import { AgentPanel, type AgentPanelHandle } from "./AgentPanel";
import { AuthPrompt } from "./AuthPrompt";
import { conversations } from "./conversations";
import { HistoryDrawer } from "./HistoryDrawer";
import { useShellOverlay } from "./shell-overlay";
import { useShellSettings } from "./shell-settings";
import { useShellTabs, useTabConversationBinding } from "./shell-tabs";
import { TooltipLayer } from "./TooltipLayer";
import { t } from "./ui-text";
import type { PageContextActionContribution, WorkbenchPageContribution } from "./product-plugin-host/ProductUi";

/** The second renderer surface of one shell. All privileged calls resolve to the same owning Shell
 * in the main process; this component only composes the existing panel and its history overlay. */
export function FloatingAgentPanel({ api, workbenchPages, pageContextActions }: {
  api: FloatingPanelApi;
  workbenchPages: readonly WorkbenchPageContribution[];
  pageContextActions: readonly PageContextActionContribution[];
}) {
  const panel = useRef<AgentPanelHandle>(null);
  const restored = useRef(false);
  const [error, setError] = useState("");
  const { tabs } = useShellTabs();
  const { modelView, agentBackend, blockedSites, saveModelSelection } = useShellSettings();
  const { overlay, overlayRef, historyLeaving, openOverlay, closeOverlay } = useShellOverlay();
  const liveConversations = useSyncExternalStore(conversations.subscribe, conversations.running);
  const activeSessionFile = useSyncExternalStore(conversations.subscribe, conversations.activeSessionFile);
  const active = tabs.find((tab) => tab.active);
  const activePage = active?.internalPage;
  const activeWorkbenchPage = activePage ?? internalPageForUrl(active?.url ?? "");
  const workbenchPageActive = workbenchPages.some(({ page, workspaceNavigation }) => workspaceNavigation !== false && page === activeWorkbenchPage);
  const activeTabId = active?.id ?? null;
  useTabConversationBinding({ tabs, activeTabId });

  useEffect(() => {
    let mounted = true;
    void api.state().then((transfer: AgentPanelTransfer | null) => {
      if (!mounted || !transfer || restored.current) return;
      restored.current = true;
      panel.current?.restoreTransfer(transfer);
    }).catch(() => {
      if (mounted) setError(t("无法恢复会话，请切回侧边栏后重试。", "The conversation could not be restored. Return to the sidebar and try again."));
    });
    return () => { mounted = false; };
  }, [api]);

  const settle = useCallback((attach: boolean) => {
    const transfer = panel.current?.transferState();
    if (!transfer) return;
    setError("");
    const action = attach ? api.attach(transfer) : api.close(transfer);
    void action.catch(() => setError(attach
      ? t("无法切回侧边栏，请重试。", "The panel could not return to the sidebar. Try again.")
      : t("无法关闭浮窗，请重试。", "The floating panel could not be closed. Try again.")));
  }, [api]);

  useEffect(() => api.onCloseRequested(() => settle(false)), [api, settle]);

  return (
    <>
      <aside id="agent-floating-panel" className="sidebar floating-panel-window" aria-label={t("AI 助手", "AI assistant")}>
        <AgentPanel
          ref={panel}
          variant="sidebar"
          floating
          activeTab={activePage && !workbenchPageActive ? undefined : active}
          modelView={modelView}
          agentBackend={agentBackend}
          onModelSave={saveModelSelection}
          onOpenSettings={() => { closeOverlay(false); void window.piBrowser.settings.open(); }}
          historyOpen={overlay === "taskHistory"}
          onToggleHistory={(trigger) => {
            if (overlayRef.current === "taskHistory") closeOverlay();
            else openOverlay("taskHistory", trigger);
          }}
          onPromptSent={() => { if (overlayRef.current === "taskHistory") closeOverlay(false); }}
          onSwitchFloating={() => settle(true)}
          onCloseFloating={() => settle(false)}
          inert={overlay === "taskHistory"}
          pageContextActions={blockedTaskHost(active?.url ?? "", blockedSites) ? undefined : pageContextActions}
        />
        {(overlay === "taskHistory" || historyLeaving) ? <HistoryDrawer
          variant="overlay"
          currentPageUrl={active?.url}
          closing={historyLeaving}
          width={288}
          onResize={() => undefined}
          live={liveConversations}
          onSwitchLive={(id) => {
            closeOverlay(false);
            panel.current?.showConversation(id);
          }}
          onClose={() => closeOverlay()}
          onOpenConversation={(conversation) => {
            panel.current?.continueConversation(conversation);
            closeOverlay(false);
          }}
          onDeleted={(sessionFile) => panel.current?.dropSession(sessionFile)}
          onRenamed={(conversation, title) => panel.current?.retitle(conversation.sessionFile, title)}
          activeSessionFile={activeSessionFile}
        /> : null}
      </aside>
      {error ? <div className="floating-panel-error" role="alert">{error}</div> : null}
      <AuthPrompt railWidth={0} top={0} />
      <TooltipLayer />
    </>
  );
}
