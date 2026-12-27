// Joins the shell's per-target ids to the scoped REPL's Playwright pages over the CDP wire they share.

import { randomUUID } from "node:crypto";
import type { Page } from "@pibrowser/browser-adapter";

/** A CDP message crossing the REPL transport: commands carry an id and a top-level session id,
 * events a method whose payload carries the affected session. */
export interface WireMessage {
  id?: number;
  method?: string;
  sessionId?: string;
  params?: { expression?: unknown; functionDeclaration?: unknown; arguments?: unknown; sessionId?: unknown; targetInfo?: { targetId?: unknown } };
}

/** Resolves which Playwright page is which shell target in the scoped REPL connection. Both ends
 * of the transport are in this process: the shell's attachment events pair every session id with
 * its target id, and a command the page issues answers on that session. So asking a page for a
 * no-op expression containing a fresh token names the page's session — and through it the target —
 * once and for all: the page's address may drift afterwards (hash routes, redirects) without
 * ambiguity. No private Playwright state is read and no CDP surface is added; a page that does
 * not answer in time simply stays unidentified and callers fall back to address matching. */
export class PageIdentity {
  private readonly targetIdsBySession = new Map<string, string>();
  private readonly targetIdsByPage = new WeakMap<Page, string>();
  private readonly inFlight = new WeakMap<Page, Promise<string | undefined>>();
  private readonly tokens = new Map<string, (sessionId: string | undefined) => void>();

  /** Records a wire event from the shell: attachments name the target behind a session id,
   * detachments drop the pairing. */
  observeEvent(message: WireMessage): void {
    if (message.method === "Target.attachedToTarget") {
      const sessionId = message.params?.sessionId;
      const targetId = message.params?.targetInfo?.targetId;
      if (typeof sessionId === "string" && typeof targetId === "string") this.targetIdsBySession.set(sessionId, targetId);
    } else if (message.method === "Target.detachedFromTarget") {
      const sessionId = message.params?.sessionId;
      if (typeof sessionId === "string") this.targetIdsBySession.delete(sessionId);
    }
  }

  /** Records an outgoing command from Playwright: the response to a pending token expression
   * travels on the claimed page's own session. Playwright sends a user expression as the
   * evaluation itself (Runtime.evaluate) or, through its utility script, as an argument to a
   * fixed wrapper (Runtime.callFunctionOn); the token is matched in both shapes. */
  observeCommand(command: WireMessage): void {
    if (command.method !== "Runtime.evaluate" && command.method !== "Runtime.callFunctionOn") return;
    if (this.tokens.size === 0) return;
    const pieces: unknown[] = [command.params?.expression, command.params?.functionDeclaration];
    if (Array.isArray(command.params?.arguments)) {
      for (const argument of command.params.arguments) if (argument && typeof (argument as { value?: unknown }).value === "string") pieces.push((argument as { value: string }).value);
    }
    for (const [token, settle] of this.tokens) {
      if (pieces.some((piece) => typeof piece === "string" && piece.includes(token))) {
        this.tokens.delete(token);
        settle(typeof command.sessionId === "string" ? command.sessionId : undefined);
        return;
      }
    }
  }

  /** The shell's target id for a page the wire already named, without probing. */
  cachedTargetId(page: Page): string | undefined {
    return this.targetIdsByPage.get(page);
  }

  /** The shell's target id for `page`, asking the page once over the wire. Resolves to undefined
   * when the page cannot answer within `waitMs` (busy, closing, or a detached wire); never
   * rejects. The result is cached per page for its lifetime in this connection. */
  targetIdOf(page: Page, waitMs = 1_000): Promise<string | undefined> {
    const cached = this.targetIdsByPage.get(page);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = this.inFlight.get(page);
    if (pending) return pending;
    const probing = this.probe(page, waitMs).then((targetId) => {
      if (targetId !== undefined) this.targetIdsByPage.set(page, targetId);
      return targetId;
    }).finally(() => this.inFlight.delete(page));
    this.inFlight.set(page, probing);
    return probing;
  }

  private probe(page: Page, waitMs: number): Promise<string | undefined> {
    const token = `pibrowser page identity ${randomUUID()}`;
    let settle!: (sessionId: string | undefined) => void;
    const seen = new Promise<string | undefined>((resolve) => { settle = resolve; });
    this.tokens.set(token, settle);
    const silence = setTimeout(() => {
      if (this.tokens.delete(token)) settle(undefined);
    }, waitMs);
    // A probe timeout must not keep the process alive by itself (same rule as the REPL timers).
    silence.unref();
    // Fire and forget: a page that never answers must not hold this promise (or its in-flight
    // slot) open past the wait, and a synchronous throw must not escape the "never rejects"
    // contract either. A string literal has no side effects in the page, and the token crosses
    // the wire verbatim inside the evaluate.
    void Promise.resolve().then(() => page.evaluate(`"${token}"`)).catch(() => {}).finally(() => {
      if (this.tokens.delete(token)) settle(undefined); // The page answered; the wire never named it.
    });
    return seen.finally(() => clearTimeout(silence)).then((sessionId) =>
      sessionId === undefined ? undefined : this.targetIdsBySession.get(sessionId));
  }
}
