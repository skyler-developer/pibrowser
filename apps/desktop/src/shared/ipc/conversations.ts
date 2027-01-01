// Shapes shared by the main process, the preload and the renderer (the shell's own IPC).
// Agent event shapes come from the agent package as types only.

import type { AgentEvent, AgentMode } from "@pibrowser/agent-core";
import type { ProjectRef } from "./projects";
import type { PromptReference } from "./agent";

export type TaskOutcome = "done" | "done-warnings" | "needs-handoff" | "needs-review" | "cancelled" | "failed";

/** Longest conversation title the user can set (Tabbit's own limit on its 编辑标题 field); longer
 * input is refused, never truncated on disk. */
export const CONVERSATION_TITLE_MAX = 500;

export interface TaskMeta {
  id: string;
  startedAt: string;
  text: string;
  mode: AgentMode;
  /** Model the task actually ran with; recorded when the task begins from the then-current settings. */
  providerId?: string;
  providerName?: string;
  modelId?: string;
  modelName?: string;
  outcome?: TaskOutcome;
  endedAt?: string;
  /** Conversation file the task ran in, if one was recorded. */
  sessionFile?: string;
  /** pi entry just before the prompt. Null means the conversation had no prior context. */
  sessionStartId?: string | null;
  /** pi entry at settlement, when the task wrote to the session. */
  sessionEndId?: string;
  /** Project directory snapshot, when the conversation chose a project. */
  projectId?: string;
  projectName?: string;
  projectPath?: string;
  /** Source page granted at send time, for current-page history matching. */
  sourceUrl?: string;
  sourceDetached?: true;
  references?: PromptReference[];
  /** Images pasted into the prompt. The named files live beside task.json. */
  attachments?: TaskAttachment[];
  /** The prompt as the user laid it out: the text with each attached image standing as `@name` where
   * it was pasted. The replay puts the image chips back between the words. */
  markup?: string;
  /** The draft's structured form: reference chips as `<pibrowser-reference data-*>` elements, so the
   * replay can restore them. */
  htmlContent?: string;
}

/** One image attached to a task's prompt. */
export interface TaskAttachment {
  /** File name inside the task directory. */
  file: string;
  /** Display name: the paste's file name or `image.png`. */
  name: string;
  mimeType: string;
}

export interface TaskDetail extends TaskMeta {
  events: AgentEvent[];
  /** Data URLs of the prompt's attached images, read from the task directory; in attachment order,
   * skipping an attachment whose file is gone. `imageNames` names them in the same order. */
  images?: string[];
  imageNames?: string[];
}

export interface ConversationSummary {
  /** Durable conversation ID, independent of task retention. */
  id: string;
  /** The user's title when one was set, otherwise the first prompt. */
  title: string;
  updatedAt: string;
  turnCount: number;
  companion?: true;
  running?: true;
  /** Mode of the most recent turn, used to filter history by 对话 / 本地. */
  mode: AgentMode;
  /** Consecutive mode runs of retained turns, oldest first (adjacent repeats collapsed); present
   * only when the conversation switched modes mid-way, for the history row's accessible name
   * (e.g. 对话 → 本地); its last entry always matches `mode`. */
  modes?: AgentMode[];
  latestOutcome?: TaskOutcome;
  /** Starred conversations surface in their own top group of the history list. */
  starred: boolean;
  /** Conversation file the tasks run in; undefined for single tasks that never got a session. */
  sessionFile?: string;
  /** Model the most recent turn actually ran with, for the history rows (never a key). */
  providerName?: string;
  modelName?: string;
  /** Project of the most recent turn, used to identify and resume the conversation. */
  projectId?: string;
  projectName?: string;
  projectPath?: string;
  /** Unique source pages of retained turns, most recent first. */
  sourceUrls?: string[];
}

export interface ConversationDetail {
  id: string;
  title: string;
  mode: AgentMode;
  project?: ProjectRef;
  sessionFile?: string;
  companion?: true;
  runningTaskId?: string;
  /** Retained turns, oldest first. */
  turns: TaskDetail[];
}

export interface HistoryForkBoundary {
  taskId: string;
  /** Stop before this task's prompt, to rerun it against the preceding model context. */
  before?: boolean;
}

export interface HistoryApi {
  list(): Promise<ConversationSummary[]>;
  get(id: string): Promise<ConversationDetail | null>;
  onCompanionTask(listener: (conversationId: string, task: TaskMeta, startedRemotely: boolean) => void): () => void;
  /** Stars or unstars one conversation by its durable ID. */
  setStarred(id: string, starred: boolean): Promise<void>;
  /** Sets the title of one conversation by its durable ID. Resolves to the
   * title that was saved; rejects when it is blank or longer than `CONVERSATION_TITLE_MAX`. */
  rename(id: string, title: string): Promise<string>;
  /** Deletes one conversation's task records and its session file; refuses while a turn runs.
   * Resolves to the removed conversation's session file (null when it had none) so open views can
   * drop it, or null when the conversation no longer exists. */
  delete(id: string): Promise<{ sessionFile: string | null } | null>;
  /** Forks the whole session or at a retained task boundary, returning the new conversation. */
  fork(sessionFile: string, boundary?: HistoryForkBoundary): Promise<ConversationDetail | null>;
}

/** Result of ShellApi.saveReplay: the chosen path once written, or a cancelled dialog. */
export type ReplaySaveResult = { saved: false } | { saved: true; path: string };
