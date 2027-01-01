// What happens when the reader sends: the prompt itself, the queue behind a running task, stopping
// that task, and the new-tab draft actions that navigate instead of sending. The panel keeps the
// state these actions report through; everything that decides what a send does lives here.

import type { Dispatch, RefObject, SetStateAction } from "react";
import { ELEMENT_REFERENCE_DETACHED, ELEMENT_REFERENCE_STALE, type AgentMode, type ModelCatalogProvider, type ProjectRef, type PromptImage, type PromptReference } from "../../shared/ipc";
import { t } from "./ui-text";
import { segmentsHtml, segmentsMarkup, type ComposerHandle } from "./Composer";
import { conversations, type QueuedPrompt, type Snapshot } from "./conversations";
import { imageOnlyText } from "./image-only-text";
import { modelAcceptsImages } from "./ModelCatalogClient";
import type { ModelSelectionView } from "./ModelSwitcher";
import type { ComposerDraft, DraftSegments } from "./agent-panel-draft";

export const staleElementText = () => t("无法确认引用的元素。请移除失效引用，再重新点选。", "Couldn't verify the referenced element. Remove the stale reference and pick it again.");
export const detachedElementText = () => t("请恢复当前页引用，或移除元素引用后再发送。", "Restore the current page reference or remove the element references before sending.");

export function markStaleReferences(segments: DraftSegments, nodeIds: readonly string[]) {
  return segments.map((segment) => segment.type === "reference" && segment.reference.type === "element" && nodeIds.includes(segment.reference.element.nodeId)
    ? { ...segment, reference: { ...segment.reference, stale: true as const } } : segment);
}

/** Chips become references the agent reads before the prompt runs: a tab chip names a page, a
 * selection quote names its text and the page it came from. The structured form travels whenever
 * any chip does (a capsule prompt has no references but still replays as chips). */
function draftContext(snapshot: DraftSegments) {
  const markup = segmentsMarkup(snapshot);
  const references: PromptReference[] = snapshot.flatMap((segment): PromptReference[] => {
    if (segment.type === "reference") {
      const item = segment.reference;
      if (item.type === "element") {
        const { tabId, tabInstance, url, title, element } = item;
        return [{ type: "element", tabId, tabInstance, url, title, element }];
      }
      return ["path" in item ? { type: item.type, path: item.path } : item];
    }
    if (segment.type === "quote" && segment.quote.tabId && segment.quote.url) return [{ type: "selection", tabId: segment.quote.tabId, title: segment.quote.origin, url: segment.quote.url, text: segment.quote.text }];
    return [];
  });
  const chips = references.length > 0 || snapshot.some((segment) => segment.type === "capsule");
  return { markup, references, htmlContent: chips ? segmentsHtml(snapshot) : undefined };
}

export type ActionPending = "submit" | "reset" | "mode" | "search" | "open" | null;

export interface PromptSender {
  submit: () => void;
  stop: () => Promise<void>;
  /** Withdraws one queued follow-up (Tabbit's trash action). */
  removeQueued: (item: QueuedPrompt) => void;
  /** Adds one queued follow-up to the running turn (立即追问). */
  steerQueued: (item: QueuedPrompt) => void;
  /** Opens a typed URL in this tab, replacing the new-tab page (Tabbit navigates in place). */
  openUrl: (url: string) => void;
  searchBing: (term?: string) => void;
}

export function usePromptSender({ active, activeId, mode, variant, backendSelection, modelView, providers, busy, running, actionPending, goalMode, setGoalMode, pageDetached, composer, composerRef, actionLockRef, stopLockRef, pageActionRef, mountedRef, atBottomRef, setAtBottom, queuedElementDrafts, showBusyHint, setActionPending, setActionError, setStatus, setStopPending, setQuery, setSearchOpen, onPromptSent }: {
  active: Snapshot;
  activeId: string;
  /** The switch's current position; a conversation with a sticky mode ignores it. */
  mode: AgentMode;
  variant: "sidebar" | "newTab";
  backendSelection: { id: string; model?: string } | undefined;
  modelView: ModelSelectionView | null;
  providers: readonly ModelCatalogProvider[];
  busy: boolean;
  running: boolean;
  actionPending: ActionPending;
  goalMode: boolean;
  setGoalMode: Dispatch<SetStateAction<boolean>>;
  pageDetached: boolean;
  composer: ComposerDraft;
  composerRef: RefObject<ComposerHandle | null>;
  actionLockRef: RefObject<boolean>;
  stopLockRef: RefObject<boolean>;
  pageActionRef: RefObject<{ id: string; scope: string; status: string } | null>;
  mountedRef: RefObject<boolean>;
  atBottomRef: RefObject<boolean>;
  setAtBottom: Dispatch<SetStateAction<boolean>>;
  /** Drafts of queued prompts whose element references may go stale before they run. */
  queuedElementDrafts: RefObject<Map<string, { conversationId: string; segments: DraftSegments }>>;
  /** Tabbit's chat-mode busy hint: the draft stays in the editor and the status row says to try later. */
  showBusyHint: () => void;
  setActionPending: Dispatch<SetStateAction<ActionPending>>;
  setActionError: (message: string) => void;
  setStatus: Dispatch<SetStateAction<string>>;
  setStopPending: Dispatch<SetStateAction<boolean>>;
  setQuery: Dispatch<SetStateAction<string>>;
  setSearchOpen: Dispatch<SetStateAction<boolean>>;
  onPromptSent: () => void;
}): PromptSender {
  const draft = composer.input.trim();

  const stop = async () => {
    if (!running || stopLockRef.current) return;
    const taskId = active.taskId;
    if (!taskId) return;
    stopLockRef.current = true;
    setStopPending(true);
    setActionError("");
    try { await window.piBrowser.agent.cancel(taskId); }
    catch {
      stopLockRef.current = false;
      if (mountedRef.current) {
        setStopPending(false);
        setActionError(t("停止请求发送失败，请再次点击停止。任务可能仍在运行。", "Couldn't send the stop request. Click Stop again; the task may still be running."));
      }
    }
    // Resolution is only an IPC acknowledgement. Terminal events/state clear pending.
  };

  /** Restore the actual editor nodes, including local paths, without replacing new input. */
  const restoreFailedDraft = (conversationId: string, snapshot: DraftSegments, project: ProjectRef | null, error: unknown, fallback: string) => {
    const reason = error instanceof Error ? error.message : "";
    if (mountedRef.current && (reason.includes(ELEMENT_REFERENCE_STALE) || reason.includes(ELEMENT_REFERENCE_DETACHED))) {
      const match = /element_reference_stale\[([0-9a-f,-]*)\]/i.exec(reason);
      composer.restoreDraft(conversationId, match ? markStaleReferences(snapshot, match[1]?.split(",") ?? []) : snapshot,
        reason.includes(ELEMENT_REFERENCE_STALE) ? staleElementText() : detachedElementText());
      return;
    }
    if (mountedRef.current && reason.includes("上一轮任务已停止")) { // not-ui-text: matches the host's error sentinel
      composer.restoreDraft(conversationId, snapshot, t("上一轮任务已停止，输入已保留。", "The previous task stopped. Your draft was kept."));
      return;
    }
    if (!mountedRef.current || conversations.activeId() !== conversationId) return;
    const editor = composerRef.current;
    if (editor) {
      const kept = editor.snapshot();
      const sent = kept.some((segment) => segment.type === "image")
        ? snapshot.filter((segment) => segment.type !== "image") : snapshot;
      const separator = sent.length && kept.length ? [{ type: "linebreak" as const }, { type: "linebreak" as const }] : [];
      editor.restore([...sent, ...separator, ...kept]);
    }
    const projectFailed = project && error instanceof Error && error.message.includes("项目"); // not-ui-text: matches the host's error reason
    // The cross-window refusal names its cause; the generic text would hide it.
    const elsewhere = error instanceof Error && error.message.includes("另一个窗口"); // not-ui-text: matches the host's error reason
    const mobileChanged = error instanceof Error && (error.message.includes("手机会话已更新") || error.message.includes("mobile chat has changed")); // not-ui-text: matches host error reasons in both languages
    const mobileBusy = error instanceof Error && (error.message.includes("手机会话正在回复") || error.message.includes("mobile chat is replying")); // not-ui-text: matches host error reasons in both languages
    setActionError(mobileChanged ? t("手机会话已更新，请从历史记录重新打开。输入已保留。", "The mobile chat has changed. Reopen it from history. Your draft was kept.")
      : mobileBusy ? t("该手机会话正在回复，请稍候。输入已保留。", "The mobile chat is replying. Try again shortly. Your draft was kept.")
      : projectFailed
      ? t("项目目录不可用，输入已保留。请重新选择项目或不关联项目后再发送。", "The project folder is unavailable. Your input was kept. Select the project again or detach it before sending.")
      : elsewhere
        ? t("该会话已在另一个窗口中打开。请在那个窗口继续使用它；要在这里使用，请在那边关闭该窗口或删除该会话后再试。", "This conversation is open in another window. Continue there; to use it here, close that window or delete the conversation there, then try again.")
        : fallback);
  };

  /** Sends a prompt, or queues it behind the conversation's running task (Tabbit's 待发送消息,
   * local mode only). The user row is recorded when the queued prompt actually starts — the queue
   * itself lives above the composer so it can never overwrite the reply still streaming in. */
  const submit = () => {
    const { input, attachments } = composer;
    // A capsule chip is the prompt: its text goes first and the quoted selection beside it travels as a
    // reference after it (Tabbit sends content plus selected_text), never inline ahead of the prompt.
    const snapshot = composerRef.current?.snapshot() ?? [];
    const capsule = snapshot.find((segment) => segment.type === "capsule");
    const typedText = snapshot.flatMap((segment) => (segment.type === "text" ? [segment.text] : segment.type === "linebreak" ? ["\n"] : [])).join("").trim();
    const typed = capsule ? `${capsule.capsule.prompt}${typedText ? `\n\n${typedText}` : ""}` : input.trim();
    // Images alone are a valid prompt; their chips serialize as `@name`, which the model, the task
    // record and the conversation's title all see (Tabbit parity).
    const text = typed || (attachments.length ? imageOnlyText(attachments.map((image) => image.name)) : "");
    if (!text || busy || actionLockRef.current || pageActionRef.current) return;
    if (conversations.sessionRunningElsewhere(active.sessionFile)) {
      setActionError(t("该会话正在另一个标签中执行任务，请等待完成或先停止后再发送。输入已保留。", "This conversation is running a task in another tab. Wait for it to finish or stop it before sending. Your input was kept."));
      return;
    }
    if (!backendSelection && attachments.length && modelView && modelAcceptsImages(providers, modelView.customProviders, modelView.selectedModel) === false) {
      setActionError(t("当前模型不支持图片输入，请切换到支持图片的模型，或移除图片后再发送。输入已保留。", "The current model does not accept images. Switch to a model that does or remove the images before sending. Your input was kept."));
      return;
    }
    // A conversation with a file continues it (with the history note only on its first prompt after
    // being loaded from the task list); anything else starts a new conversation.
    const { sessionFile, continued, project } = active;
    // The conversation's sticky mode (F5): a running task's mode carries to follow-up prompts; a
    // fresh conversation starts with the switch's current position.
    const promptMode = active.mode ?? mode;
    // An external Agent reads its images from a task directory, which only Local mode has: in Chat
    // mode they would be dropped without the user noticing.
    if (backendSelection && promptMode !== "local" && attachments.length) {
      setActionError(t("外部 Agent 在对话模式下收不到图片，请切换到本地模式或移除图片后再发送。输入已保留。", "An external agent cannot receive images in Chat mode. Switch to Local mode or remove the images to send. Your input was kept."));
      return;
    }
    const { markup, references, htmlContent } = draftContext(snapshot);
    if (active.companionId && (references.length || attachments.length)) {
      setActionError(t("手机会话仅支持文本，请移除附件或引用后发送。", "Mobile chats support text only. Remove attachments and references to send."));
      return;
    }
    const hasElement = references.some((reference) => reference.type === "element");
    if (snapshot.some((segment) => segment.type === "reference" && segment.reference.type === "element" && segment.reference.stale)) {
      setActionError(staleElementText());
      return;
    }
    if (promptMode !== "local" && (hasElement || references.some((reference) => "path" in reference))) {
      setActionError(t("请切换到本地模式后发送本地引用。", "Switch to Local mode to send local references."));
      return;
    }
    if (pageDetached && hasElement) { setActionError(detachedElementText()); return; }
    const detached = pageDetached || Boolean(active.companionId);
    const promptContext = { references, htmlContent, ...(detached ? { sourceDetached: true as const } : {}) };
    const capsuleMarkup = capsule ? htmlContent : undefined;
    const images: PromptImage[] = attachments.map((image) => ({ name: image.name, mimeType: image.mimeType, data: image.dataUrl.slice(image.dataUrl.indexOf(",") + 1) }));
    const draftImages = attachments.map((image) => ({ src: image.dataUrl, name: image.name }));
    // 取消引用 (B-020, Tabbit side-panel alignment): the detached chip revokes the implicit page
    // grant for this prompt — no sourcePage metadata and no borrowed source tab.
    const sharedOptions = {
      projectId: project?.id ?? null,
      mode: promptMode,
      ...(backendSelection ? { backend: backendSelection } : {}),
      ...(detached ? { sourceDetached: true } : {}),
      ...(images.length ? { images, markup } : {}),
      ...(references.length ? { references } : {}),
      ...(htmlContent ? { htmlContent } : {}),
    };
    if (running) {
      // Tabbit parity (2026-12-17 CDP): a running task takes follow-ups only in local mode, as a
      // queue section above the composer; chat mode keeps the draft and asks the user to try later.
      if (active.companionId || promptMode !== "local" || !sessionFile) {
        showBusyHint();
        return;
      }
      actionLockRef.current = true;
      const queueId = crypto.randomUUID();
      const conversationId = conversations.enqueuePrompt(queueId, text, draftImages, markup, promptMode, capsuleMarkup, promptContext, true);
      if (hasElement) queuedElementDrafts.current.set(queueId, { conversationId, segments: snapshot });
      composer.clearDraft();
      atBottomRef.current = true;
      setAtBottom(true);
      onPromptSent();
      void window.piBrowser.agent.prompt(text, {
        conversation: sessionFile,
        ...(continued ? { continued: true } : {}),
        ...(goalMode && promptMode === "local" && !backendSelection ? { goal: true } : {}),
        ...sharedOptions,
        queueId,
        ...(active.taskId ? { afterTaskId: active.taskId } : {}),
      })
        .then((taskId) => {
          setGoalMode(false);
          if (taskId === "queued") conversations.finishQueueSubmission(conversationId, queueId);
          else {
            queuedElementDrafts.current.delete(queueId);
            conversations.startQueuedPrompt(conversationId, queueId, taskId);
          }
        })
        .catch((error) => {
          queuedElementDrafts.current.delete(queueId);
          conversations.dropQueueItem(conversationId, queueId);
          restoreFailedDraft(conversationId, snapshot, project, error, t("消息未能加入待发送列表，输入已保留，请重试。", "Couldn't add the message to the queue. Your input was kept; try again."));
        })
        .finally(() => { actionLockRef.current = false; });
      return;
    }
    actionLockRef.current = true;
    setActionPending("submit");
    setActionError("");
    setStatus("");
    setQuery("");
    setSearchOpen(false);
    const conversationId = conversations.beginPrompt(text, draftImages, images.length ? markup : undefined, promptMode, capsuleMarkup, promptContext);
    composer.clearDraft();
    atBottomRef.current = true;
    setAtBottom(true);
    // The history drawer covers the panel; it must not hide the running task or its Stop button.
    onPromptSent();
    void window.piBrowser.agent.prompt(text, {
      ...(sessionFile ? { conversation: sessionFile, ...(continued ? { continued: true } : {}) } : {}),
      ...(active.companionId ? { companionId: active.companionId } : {}),
      ...(goalMode && promptMode === "local" && !backendSelection ? { goal: true } : {}),
      ...sharedOptions,
    })
      .then((taskId) => { setGoalMode(false); if (taskId !== "queued") conversations.attach(conversationId, taskId); })
      .catch((error) => {
        conversations.failPrompt(conversationId);
        restoreFailedDraft(conversationId, snapshot, project, error, t("任务提交失败，输入已保留，请重试。", "Couldn't submit the task. Your input was kept; try again."));
      })
      .finally(() => {
        actionLockRef.current = false;
        if (mountedRef.current) setActionPending(null);
      });
  };

  /** Withdraws one queued follow-up (Tabbit's trash action): the main-process queue drops it first so
   * it can never fire; the draft stays empty, exactly like Tabbit. */
  const removeQueued = (item: QueuedPrompt) => {
    const sessionFile = active.sessionFile;
    const conversationId = activeId;
    if (!sessionFile || item.steering || item.submitting) return;
    setActionError("");
    void window.piBrowser.agent.dequeue(sessionFile, item.id).then((deleted) => {
      if (!deleted) return;
      queuedElementDrafts.current.delete(item.id);
      conversations.dropQueueItem(conversationId, item.id);
    }).catch(() => {
      if (mountedRef.current) setActionError(t("删除待发送消息失败，请重试。", "Couldn't delete the queued message. Try again."));
    });
  };

  /** Adds one queued follow-up to the running turn (立即追问): pi injects it after the current
   * assistant turn, and the worker's `steered` event moves the row from the queue into the log. */
  const steerQueued = (item: QueuedPrompt) => {
    const sessionFile = active.sessionFile;
    const conversationId = activeId;
    if (!sessionFile || item.steering || item.submitting) return;
    setActionError("");
    conversations.setQueueSteering(conversationId, item.id, true);
    void window.piBrowser.agent.steer(sessionFile, item.id).catch((error) => {
      const snapshot = conversations.get(conversationId);
      if (!mountedRef.current || !snapshot?.queue.some((candidate) => candidate.id === item.id)) return;
      const message = error instanceof Error ? error.message : "";
      if (message.includes(ELEMENT_REFERENCE_STALE)) return;
      // A second click while the first request is in flight tells the user nothing new; the
      // spinner belongs to that request and must stay until it settles.
      if (message.includes("请稍候")) return; // not-ui-text: matches the host's in-flight error reason
      conversations.setQueueSteering(conversationId, item.id, false);
      setActionError(message.includes("任务已结束") // not-ui-text: matches the host's completed-task error reason
        ? t("任务已结束，无法追加到当前轮次；消息仍在待发送列表。", "The task has ended, so the message can't join this turn. It is still in the queue.")
        : t("立即追问失败，消息仍在待发送列表，请重试。", "Couldn't ask the follow-up now. The message is still in the queue; try again."));
    });
  };

  /** Opens a typed URL in this tab, replacing the new-tab page (Tabbit navigates in place). */
  const openUrl = (url: string) => {
    if (variant !== "newTab" || !url || actionPending || actionLockRef.current) return;
    actionLockRef.current = true;
    setActionPending("open");
    setActionError("");
    void window.piBrowser.tabs.navigate(url).then(() => {
      if (mountedRef.current && composer.inputRef.current.trim() === draft) composer.setDraftText("");
    }).catch(() => {
      if (mountedRef.current) setActionError(t("无法打开该网址，输入已保留，请重试。", "Couldn't open the URL. Your input was kept; try again."));
    }).finally(() => {
      actionLockRef.current = false;
      if (mountedRef.current) setActionPending(null);
    });
  };

  const searchBing = (term = draft) => {
    if (variant !== "newTab" || !term || actionPending || actionLockRef.current) return;
    const url = new URL("https://www.bing.com/search");
    url.searchParams.set("q", term);
    actionLockRef.current = true;
    setActionPending("search");
    setActionError("");
    void window.piBrowser.tabs.navigate(url.href).then(() => {
      if (mountedRef.current && composer.inputRef.current.trim() === draft) composer.setDraftText("");
    }).catch(() => {
      if (mountedRef.current) setActionError(t("无法打开搜索结果，输入已保留，请重试。", "Couldn't open the search results. Your input was kept; try again."));
    }).finally(() => {
      actionLockRef.current = false;
      if (mountedRef.current) setActionPending(null);
    });
  };

  return { submit, stop, removeQueued, steerQueued, openUrl, searchBing };
}
