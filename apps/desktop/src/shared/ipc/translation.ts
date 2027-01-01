// Shapes shared by the main process, the preload and the renderer (the shell's own IPC).
// Agent event shapes come from the agent package as types only.

import type { AgentTranslateBatch, AgentTranslateBatchResult } from "@pibrowser/agent-core";
import { type TranslationOverlayAction, type TranslationOverlayState } from "../translation";

/** One answered translate batch, the shell-facing form of the wire result: either the translations
 * (one per input, by index) or a user-readable error (`error` contains "cancelled" when the batch
 * was cancelled). */
export type TranslateBatchOutcome = { ok: true; translations: string[] } | { ok: false; error: string };

/** The shell -> agent translate.batch message; the wire definition lives in agent-core (`AgentTranslateBatch`)
 * and is aliased here for the shell-facing name used across main/preload. Without `providerId`/`modelId`
 * the request runs on the settings' default model. */
export type TranslateBatchRequest = AgentTranslateBatch;

/** The agent -> shell translate.batch.result message, aliased from agent-core's `AgentTranslateBatchResult`. */
export type TranslateBatchResult = AgentTranslateBatchResult;

/** The translate bubble view's bridge: the main process sends the active tab's translation state
 * (null hides the bubble); the view measures its card and reports the size the view needs, and
 * forwards the card's actions. The bubble takes focus for its buttons and nothing else. */
export interface TranslateBubbleApi {
  /** Asks for the current state once subscribed, since it may have arrived before that. */
  ready(): void;
  onState(listener: (state: TranslationOverlayState | null) => void): () => void;
  /** Sets the view to this size (CSS px) so it covers only what the card paints. */
  resize(token: number, width: number, height: number): void;
  move(token: number, deltaX: number, deltaY: number): void;
  action(token: number, kind: TranslationOverlayAction, value?: string | boolean): Promise<void>;
}
