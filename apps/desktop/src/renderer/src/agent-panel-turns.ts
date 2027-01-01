// What a finished turn can be asked for again: forking the conversation after it, regenerating it
// with the current or another model, and retrying a turn that failed. The panel hands the result to
// its rows through EntryView; nothing here reaches back into the panel.

import { useMemo, type Dispatch, type RefObject, type SetStateAction } from "react";
import { ELEMENT_REFERENCE_STALE, type AgentMode, type ModelCatalogProvider, type PromptImage } from "../../shared/ipc";
import { t } from "./ui-text";
import { conversations, type Snapshot } from "./conversations";
import type { Entry } from "./agent-entries";
import type { ModelSelectionView } from "./ModelSwitcher";

export interface TurnActions {
  canFork: (prompt?: Entry["prompt"]) => boolean;
  canRegenerate: (prompt?: Entry["prompt"]) => boolean;
  forkFromReply: (turn: Entry) => Promise<void>;
  regenerateFromReply: (turn: Entry, model?: { providerId: string; modelId: string }) => Promise<void>;
  retryFailedTurn: (turn: Entry) => Promise<void>;
  /** The model list a regeneration may pick, as provider/model id pairs. */
  regenOptions: readonly { providerId: string; modelId: string; label: string }[];
}

export function useTurnActions({ active, activeId, mode, backendSelection, mounted, forkLockRef, actionLockRef, modelView, providers, setActionError, switchDraft, focusComposer, onPromptSent, atBottomRef, setAtBottom }: {
  active: Snapshot;
  activeId: string;
  mode: AgentMode;
  backendSelection: { id: string; model?: string } | undefined;
  mounted: RefObject<boolean>;
  forkLockRef: RefObject<boolean>;
  actionLockRef: RefObject<boolean>;
  modelView: ModelSelectionView | null;
  providers: readonly ModelCatalogProvider[];
  setActionError: (message: string) => void;
  switchDraft: (id: string, status: string) => void;
  focusComposer: () => void;
  onPromptSent: () => void;
  atBottomRef: RefObject<boolean>;
  setAtBottom: Dispatch<SetStateAction<boolean>>;
}): TurnActions {
  const canFork = (prompt?: Entry["prompt"]) => Boolean(active.sessionFile && !active.running && prompt?.taskId && prompt.sessionEndId);
  const canRegenerate = (prompt?: Entry["prompt"]) => canFork(prompt) && prompt?.sessionStartId !== undefined;

  /** The pasted images a turn carries, as composer draft sources and as prompt payloads. */
  const turnImages = (turn: Entry) => {
    const draftImages = (turn.images ?? []).map((src, index) => ({ name: turn.imageNames?.[index] ?? `image-${index + 1}`, src }));
    const images = draftImages.flatMap(({ name, src }): PromptImage[] => {
      const match = /^data:([^;]+);base64,(.+)$/u.exec(src);
      return match?.[1] && match[2] ? [{ name, mimeType: match[1], data: match[2] }] : [];
    });
    return { draftImages, images };
  };

  /** Forks the conversation after the turn this reply closes; the fork opens as a new conversation. */
  const forkFromReply = async (turn: Entry) => {
    const sessionFile = active.sessionFile;
    const taskId = turn.prompt?.taskId;
    if (!sessionFile || !taskId || !canFork(turn.prompt) || forkLockRef.current) return;
    forkLockRef.current = true;
    setActionError("");
    try {
      const forked = await window.piBrowser.history.fork(sessionFile, { taskId });
      if (!mounted.current || conversations.activeId() !== activeId) return;
      if (!forked) throw new Error(t("找不到会话记录。", "The conversation record could not be found."));
      switchDraft(conversations.loadFromHistory(forked), t("已从此处分叉为新会话", "Forked into a new conversation from here"));
      focusComposer();
    } catch {
      if (mounted.current && conversations.activeId() === activeId) setActionError(t("分叉会话失败，请刷新历史后重试。", "Couldn't fork the conversation. Refresh history and try again."));
    } finally {
      forkLockRef.current = false;
    }
  };

  /** Reruns the original prompt in a fork of the context preceding its task. */
  const regenerateFromReply = async (turn: Entry, model?: { providerId: string; modelId: string }) => {
    const sessionFile = active.sessionFile;
    const prompt = turn.prompt;
    if (!sessionFile || !prompt?.taskId || !canRegenerate(prompt) || forkLockRef.current || actionLockRef.current) return;
    const { draftImages, images } = turnImages(turn);
    if (!turn.text.trim() && !images.length && !prompt.references?.length) {
      setActionError(t("无法重新回答：这一轮没有可重发的内容。", "Can't answer again: this turn has no content to resend."));
      return;
    }
    // An external Agent reads its images from a task directory, which only Local mode has.
    if (backendSelection && (prompt.mode ?? mode) !== "local" && images.length) {
      setActionError(t("外部 Agent 在对话模式下收不到图片，这一轮无法重新回答。", "An external agent cannot receive images in Chat mode, so this turn cannot be answered again."));
      return;
    }
    forkLockRef.current = true;
    setActionError("");
    let conversationId: string | undefined;
    try {
      const forked = prompt.sessionStartId === null ? null : await window.piBrowser.history.fork(sessionFile, { taskId: prompt.taskId, before: true });
      if (!mounted.current || conversations.activeId() !== activeId) return;
      if (prompt.sessionStartId !== null && !forked?.sessionFile) throw new Error(t("找不到会话记录。", "The conversation record could not be found."));
      conversationId = forked ? conversations.loadFromHistory(forked) : conversations.startDraft(active.project);
      switchDraft(conversationId, t("正在重新回答…", "Regenerating…"));
      focusComposer();
      const promptMode = prompt.mode ?? mode;
      const { references, htmlContent, sourceDetached } = prompt;
      const markup = images.length ? turn.markup : undefined;
      conversations.beginPrompt(turn.text, draftImages, markup, promptMode, turn.capsuleMarkup, { references, htmlContent, sourceDetached });
      const taskId = await window.piBrowser.agent.prompt(turn.text, {
        ...(forked ? { conversation: forked.sessionFile, continued: true } : {}),
        projectId: (forked ? forked.project : active.project)?.id ?? null,
        mode: promptMode,
        // An external backend brings its own model, so a regeneration only carries a pi model
        // override while the built-in agent is the one answering.
        ...(backendSelection ? { backend: backendSelection } : model ? { model } : {}),
        images,
        markup,
        references,
        matchReferenceUrls: true,
        htmlContent,
        sourceDetached,
      });
      if (taskId !== "queued") conversations.attach(conversationId, taskId);
    } catch (error) {
      if (conversationId) conversations.failPrompt(conversationId);
      if (mounted.current && conversations.activeId() === (conversationId ?? activeId)) {
        setActionError(error instanceof Error && error.message.includes(ELEMENT_REFERENCE_STALE)
          ? t("原来引用的元素已失效。请回到原网页，重新点选后发送。", "The original element is stale. Return to its page, pick it again, and send a new message.")
          : t("重新回答失败，请重试。", "Couldn't regenerate the answer. Try again."));
      }
    } finally {
      forkLockRef.current = false;
    }
  };

  /** Resends a failed turn's prompt in the same conversation, like Tabbit's error-block 重试: the
   * old error row stays and the new turn lands below it. */
  const retryFailedTurn = async (turn: Entry) => {
    const prompt = turn.prompt;
    if (!prompt || active.running || actionLockRef.current || forkLockRef.current) return;
    const { draftImages, images } = turnImages(turn);
    if (!turn.text.trim() && !images.length && !prompt.references?.length) {
      setActionError(t("无法重试：这一轮没有可重发的内容。", "There is nothing to resend for this turn."));
      return;
    }
    const promptMode = prompt.mode ?? mode;
    // An external Agent reads its images from a task directory, which only Local mode has.
    if (backendSelection && promptMode !== "local" && images.length) {
      setActionError(t("外部 Agent 在对话模式下收不到图片，这一轮无法重试。", "An external agent cannot receive images in Chat mode, so this turn cannot be retried."));
      return;
    }
    actionLockRef.current = true;
    setActionError("");
    const { sessionFile, continued, project } = active;
    const markup = images.length ? turn.markup : undefined;
    const conversationId = conversations.beginPrompt(turn.text, draftImages, markup, promptMode, turn.capsuleMarkup, {
      references: prompt.references, htmlContent: prompt.htmlContent, sourceDetached: prompt.sourceDetached,
    });
    atBottomRef.current = true;
    setAtBottom(true);
    onPromptSent();
    try {
      const taskId = await window.piBrowser.agent.prompt(turn.text, {
        ...(sessionFile ? { conversation: sessionFile, ...(continued ? { continued: true } : {}) } : {}),
        projectId: project?.id ?? null,
        mode: promptMode,
        ...(backendSelection ? { backend: backendSelection } : {}),
        images,
        markup,
        references: prompt.references,
        matchReferenceUrls: true,
        htmlContent: prompt.htmlContent,
        sourceDetached: prompt.sourceDetached,
      });
      if (taskId !== "queued") conversations.attach(conversationId, taskId);
    } catch (error) {
      conversations.failPrompt(conversationId);
      if (mounted.current && conversations.activeId() === conversationId) {
        setActionError(error instanceof Error && error.message.includes(ELEMENT_REFERENCE_STALE)
          ? t("原来引用的元素已失效。请回到原网页，重新点选后发送。", "The original element is stale. Return to its page, pick it again, and send a new message.")
          : t("重试失败，请重试。", "Retry failed. Please try again."));
      }
    } finally {
      actionLockRef.current = false;
    }
  };

  // The model list a regeneration may pick: the same options the quick switcher offers (built-ins
  // with a stored key plus custom endpoints), as provider/model id pairs.
  const regenOptions = useMemo(() => {
    if (!modelView) return [];
    const list: { providerId: string; modelId: string; label: string }[] = [];
    const seen = new Set<string>();
    for (const provider of providers) {
      if (modelView.hasApiKeys[provider.id] !== true) continue;
      for (const model of provider.models) {
        const value = `${provider.id}\n${model.id}`;
        if (seen.has(value)) continue;
        seen.add(value);
        list.push({ providerId: provider.id, modelId: model.id, label: model.name });
      }
    }
    for (const provider of modelView.customProviders) {
      for (const model of provider.models) {
        const value = `${provider.id}\n${model.id}`;
        if (seen.has(value)) continue;
        seen.add(value);
        list.push({ providerId: provider.id, modelId: model.id, label: model.name || model.id });
      }
    }
    return list;
  }, [modelView, providers]);

  return { canFork, canRegenerate, forkFromReply, regenerateFromReply, retryFailedTurn, regenOptions };
}
