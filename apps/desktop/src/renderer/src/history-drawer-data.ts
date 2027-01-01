// What the drawer reads from the main process: the saved conversations, and (in the column) the
// project registry it follows for later changes. The drawer decides what a failed read says; the
// reads and their retry state live here.

import { useEffect, useState, type RefObject } from "react";
import { t } from "./ui-text";
import type { ConversationSummary, ProjectSummary } from "../../shared/ipc";

/** Removes the ipcRenderer wrapper so users see the handler's own Chinese message. */
export function messageOf(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : String(reason);
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "").slice(0, 300);
}

export function useHistoryData({ variant, dismissedRef, openingLockRef }: {
  variant: "overlay" | "column";
  /** Set once the drawer handed a conversation over; a late read must not repaint the list. */
  dismissedRef: RefObject<boolean>;
  /** Held while a conversation is being opened, so a refresh cannot race it. */
  openingLockRef: RefObject<boolean>;
}) {
  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retrySeq, setRetrySeq] = useState(0);
  /** Registered projects for the column's 项目 group (Tabbit's 本地 history); null until read. */
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [projectsError, setProjectsError] = useState("");
  const [projectsSeq, setProjectsSeq] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void window.piBrowser.history.list().then(
      (items) => {
        if (cancelled || dismissedRef.current) return;
        setConversations(items);
        setLoading(false);
      },
      () => {
        if (cancelled || dismissedRef.current) return;
        setError(t("加载历史会话失败。请点击刷新重试。", "Chats could not be loaded. Click refresh to try again."));
        setLoading(false);
      },
    );
    return () => { cancelled = true; };
  }, [dismissedRef, retrySeq]);

  useEffect(() => window.piBrowser.history.onCompanionTask(() => {
    setRetrySeq((seq) => seq + 1);
  }), []);

  // The 项目 group lists every registered project, so the column reads the registry itself and
  // follows later changes (a project added from the dialog or the manager shows up here too).
  useEffect(() => {
    if (variant !== "column") return;
    let cancelled = false;
    let changed = false;
    const off = window.piBrowser.projects.onChanged((view) => {
      changed = true;
      if (!cancelled) {
        setProjects(view.projects);
        setProjectsError("");
      }
    });
    void window.piBrowser.projects.list().then((view) => {
      if (!cancelled && !changed) {
        setProjects(view.projects);
        setProjectsError("");
      }
    }, () => {
      if (!cancelled) setProjectsError(t("项目列表读取失败，请重试。", "The project list could not be read. Try again."));
    });
    return () => { cancelled = true; off(); };
  }, [variant, projectsSeq]);

  const refresh = () => {
    if (loading || openingLockRef.current) return;
    setError("");
    setLoading(true);
    setRetrySeq((seq) => seq + 1);
  };

  const retryProjects = () => {
    setProjectsError("");
    setProjectsSeq((seq) => seq + 1);
  };

  return {
    conversations, setConversations, loading, error, setError, refresh,
    projects, setProjects, projectsError, retryProjects,
  };
}
