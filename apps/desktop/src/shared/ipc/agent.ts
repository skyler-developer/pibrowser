// Shapes shared by the main process, the preload and the renderer (the shell's own IPC).
// Agent event shapes come from the agent package as types only.

import type { AgentElementReference, AgentEvent, AgentMode } from "@pibrowser/agent-core";
import type { AgentState } from "./tabs";

/** An image attached to a prompt; data is the base64 of the original bytes. */
export interface PromptImage {
  name: string;
  mimeType: string;
  data: string;
}

export const MAX_PROMPT_IMAGES = 9;

export const MAX_PROMPT_IMAGE_BYTES = 20 * 1024 * 1024;

/** Explicit composer context: a page, a DOM element, selected text, or a local path. */
export type PromptReference =
  | { type: "webpage"; tabId: string; title: string; url: string }
  | { type: "selection"; tabId: string; title: string; url: string; text: string }
  | AgentElementReference
  | { type: "file" | "folder"; path: string };

export type PageElementReference = AgentElementReference;

export const ELEMENT_REFERENCE_STALE = "element_reference_stale";

export const ELEMENT_REFERENCE_DETACHED = "element_reference_detached";

export const MAX_PROMPT_REFERENCES = 10;

/** The provider/model/key selection one prompt runs with when the user regenerates a reply with
 * another model: the ids the renderer picked plus the resolved provider settings and key from main. */
export interface PromptModelSelection {
  providerId: string;
  modelId: string;
}

/** External Agent backend for one prompt (ADR 0040); ids only, the agent process owns the CLI. */
export interface PromptBackendSelection {
  id: string;
  model?: string;
  effort?: string;
}

/** One installed external Agent backend and what its probe reported. */
export interface BackendInfo {
  id: string;
  displayName: string;
  available: boolean;
  path?: string;
  version?: string;
  authenticated?: boolean;
  versionSupported?: boolean;
  /** Why an unusable backend is unusable; the UI turns it into its own language. */
  reason?: "missing" | "unreadable" | "too-old" | "signed-out";
  /** The version a too-old backend needs. */
  requiredVersion?: string;
  /** A diagnostic detail for the settings page, never a sentence the UI renders as copy. */
  detail?: string;
}

export interface BackendModel {
  id: string;
  name?: string;
}

/** One image read for the panel's preview: its bytes as a data URL, or why there is none. */
export type LocalFilePreview =
  | { ok: true; path: string; name: string; mime: string; bytes: number; dataUrl: string }
  | { ok: false; reason: "invalid" | "outside" | "missing" | "not-file" | "too-large" | "too-many-pixels" | "not-image" | "denied" | "unreadable" };

export interface AgentApi {
  state(): Promise<AgentState>;
  mode(): Promise<AgentMode>;
  setMode(mode: AgentMode): Promise<void>;
  /** Sends a prompt and resolves to its task id, or "queued" when the conversation's task is
   * still running — the prompt then fires when it ends, and a "queued" event carries its new
   * task id to the conversation that owns the session file (F5). Without `conversation` a new
   * conversation starts; `continued` appends the continuation note for a conversation loaded from
   * history (ADR 0020). `projectId` is resolved to a canonical cwd by main; null keeps the
   * unassociated fallback. `images` are the pasted images of this prompt, validated by main before
   * they reach the agent. `markup` is the draft's text form with each image as `@name` where it
   * sat, kept for the replay. `model` picks the provider+model this prompt runs with (regenerate
   * with another model); main resolves it to full provider settings and the stored key. `mode` is
   * the conversation's sticky mode; it overrides the global switch for this prompt (F5). `references`
   * name the pages the composer referenced; the worker reads them and inlines their content.
   * `htmlContent` is the draft's structured form (reference chips keep their data-* attributes), kept
   * for the replay. `sourceDetached` revokes the implicit page grant for this prompt (取消引用，B-020):
   * main skips the source-tab capture, so the model sees no sourcePage metadata and a local task
   * borrows no user tab. `queueId` is the renderer's id of a queued follow-up: when the prompt goes
   * behind a running task, the item stays out of the log and its `queued`/`steered` events name it. */
  prompt(text: string, options?: { conversation?: string; companionId?: string; continued?: boolean; projectId?: string | null; images?: PromptImage[]; markup?: string; references?: PromptReference[]; matchReferenceUrls?: boolean; htmlContent?: string; model?: PromptModelSelection; backend?: PromptBackendSelection; mode?: AgentMode; sourceDetached?: boolean; goal?: boolean; queueId?: string; afterTaskId?: string }): Promise<string>;
  /** The installed external Agent backends and their probe state (ADR 0040). */
  backends(): Promise<BackendInfo[]>;
  /** One backend's models, discovered through that provider's own channel. */
  backendModels(backendId: string): Promise<BackendModel[]>;
  /** Releases conversations that are not running. */
  reset(): Promise<void>;
  /** Stops the task with this id; other conversations keep running. */
  cancel(taskId: string): Promise<void>;
  /** Withdraws one queued follow-up of the conversation's running task (`conversation` is the
   * session file, `queueId` the renderer's item id). A no-op once it already fired or was dropped. */
  dequeue(conversation: string, queueId: string): Promise<boolean>;
  /** Adds one queued follow-up to the running task's current turn (立即追问). Rejects when the task
   * already ended or pi refused; the message then stays in the queue. */
  steer(conversation: string, queueId: string): Promise<void>;
  /** `taskId` is null only for events raised outside any prompt. */
  onEvent(listener: (taskId: string | null, event: AgentEvent, sequence?: number) => void): () => void;
  onState(listener: (state: AgentState) => void): () => void;
  onMode(listener: (mode: AgentMode) => void): () => void;
  /** Reveals a produced file in the system file manager. */
  reveal(path: string): Promise<void>;
  /** Reads one image inside the deliverables or project directories, for the panel's preview. */
  previewFile(path: string): Promise<LocalFilePreview>;
}

export interface SequencedAgentEvent {
  sequence: number;
  taskId: string | null;
  event: AgentEvent;
}
