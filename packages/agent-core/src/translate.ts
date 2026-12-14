// Stateless page translation (ExecPlan 2026-12-14 page-translation §5, stage A). The shell sends a
// batch of paragraph texts and gets the translated strings back in the same order: one model
// completion per batch, retried once when the reply is not usable. No pi session, tool or file is
// involved. The model comes from the host's provider settings through the same resolution the
// conversation session uses, so the key never leaves this process and nothing is logged.

import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { resolveModelRuntime } from "./index.js";
import type { AgentSettings, AgentTranslateBatch, AgentTranslateBatchResult } from "./protocol.js";

/** Wall-clock limit for one batch, both attempts included; a slower model reports a timeout. */
export const TRANSLATE_TIMEOUT_MS = 60_000;
/** Longest provider error text kept for the user, after the key has been removed. */
const ERROR_TEXT_LIMIT = 300;
/** Longest excerpt of an unusable reply quoted back to the model in the repair prompt. */
const REPLY_EXCERPT_LIMIT = 300;

// pi-coding-agent's entry does not re-export the pi-ai types; they are derived from the runtime
// methods the call goes through, as model-catalog.ts does for the catalog DTOs.
type PiRuntime = Awaited<ReturnType<typeof ModelRuntime.create>>;
/** The prompt of one completion: system prompt plus messages. */
export type TranslateContext = Parameters<PiRuntime["completeSimple"]>[1];
/** The reply of one completion, whatever its stop reason. */
export type TranslateReply = Awaited<ReturnType<PiRuntime["completeSimple"]>>;
export type TranslateComplete = (context: TranslateContext, options: { signal?: AbortSignal; timeoutMs?: number }) => Promise<TranslateReply>;

export interface TranslateBatchOptions {
  /** Settings snapshot the model is resolved from; the worker passes its current settings. */
  settings: AgentSettings;
  /** Aborts the batch; the result is then `cancelled`, whether or not a model call is in flight. */
  signal?: AbortSignal;
  /** Overrides {@link TRANSLATE_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** Replaces the model call; tests script the replies with it instead of contacting a provider. */
  complete?: TranslateComplete;
}

/** One parsed `translate.batch` message. */
interface BatchRequest {
  requestId: string;
  providerId?: string;
  modelId?: string;
  targetLanguage: string;
  page: { title: string; url: string };
  items: string[];
}

/** Fixed rules; the target language and the page context travel in the user message. */
const SYSTEM_PROMPT = [
  "You translate paragraphs of a web page for a reader who cannot read the source language.",
  "The user message holds a JSON array of strings, one entry per paragraph. Translate every entry into the target language named in the user message.",
  "Rules for your reply:",
  "- Reply with the JSON array of translated strings and nothing else: no code fences, no commentary, no numbering.",
  "- Exactly one output entry per input entry, in the same order. Never merge, split, drop or add entries.",
  "- Keep names, numbers, URLs, code and inline symbols as they are. Write as a fluent page in the target language would read.",
  "- An empty input entry stays an empty string.",
].join("\n");

const CANCELLED = "cancelled";

/** Translates one batch of paragraphs. Never throws and answers exactly once, including for a
 * malformed message; `error` is user-readable and never contains the API key. */
export async function translateBatch(input: unknown, options: TranslateBatchOptions): Promise<AgentTranslateBatchResult> {
  const raw = input as Partial<AgentTranslateBatch> | null | undefined;
  const requestId = typeof raw?.requestId === "string" ? raw.requestId : "";
  const fail = (error: string): AgentTranslateBatchResult => ({ type: "translate.batch.result", requestId, ok: false, error });
  const request = readRequest(input);
  if (!request) return fail("翻译请求格式无效");
  if (request.items.length === 0) return { type: "translate.batch.result", requestId, ok: true, translations: [] };

  const limit = options.timeoutMs ?? TRANSLATE_TIMEOUT_MS;
  const timeout = AbortSignal.timeout(limit);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  // Which signal ended the call decides the message: the user cancelled, or the batch ran out of time.
  const aborted = (): string | null => (options.signal?.aborted ? CANCELLED : timeout.aborted ? timeoutError(limit) : null);
  const settings = options.settings;
  const secrets = settings?.apiKey ? [settings.apiKey] : [];

  try {
    if (!settings?.provider?.id) return fail("尚未配置模型：请先在设置页选择提供商并填写 API Key");
    // The host keeps one provider and one key; a batch may pick another model of that provider, not
    // another provider.
    if (request.providerId !== undefined && request.providerId !== settings.provider.id) {
      return fail(`提供商 ${request.providerId} 未配置 API Key：请先在设置页配置，或不指定提供商以使用默认模型`);
    }
    if (!settings.apiKey && !settings.provider.custom) return fail("尚未配置 API Key：请先在设置页填写");
    const complete = options.complete ?? (await defaultComplete(settings, request.modelId ?? settings.provider.model));
    return await translateWith(complete, request, { signal, timeoutMs: limit, aborted }, secrets);
  } catch (error) {
    return fail(aborted() ?? `翻译失败：${redact(errorText(error), secrets)}`);
  }
}

/** Runs the first attempt and, when the reply is not a usable array, one repair attempt. A reply that
 *  fails at the provider is reported at once; only the reply's content gets a second chance. */
async function translateWith(complete: TranslateComplete, request: BatchRequest, call: { signal: AbortSignal; timeoutMs: number; aborted(): string | null }, secrets: string[]): Promise<AgentTranslateBatchResult> {
  const done = (translations: string[]): AgentTranslateBatchResult => ({ type: "translate.batch.result", requestId: request.requestId, ok: true, translations });
  const fail = (error: string): AgentTranslateBatchResult => ({ type: "translate.batch.result", requestId: request.requestId, ok: false, error });
  const paragraphs = `Paragraphs to translate (JSON array):\n${JSON.stringify(request.items)}`;
  const page = `Page: ${JSON.stringify({ title: request.page.title, url: request.page.url })}`;
  const messages = [`Translate every paragraph below into ${request.targetLanguage}.\n${page}\n${paragraphs}`];
  let problem = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    let reply: TranslateReply;
    try {
      reply = await complete({ systemPrompt: SYSTEM_PROMPT, messages: userMessages(messages) }, { signal: call.signal, timeoutMs: call.timeoutMs });
    } catch (error) {
      return fail(call.aborted() ?? `模型请求失败：${redact(errorText(error), secrets)}`);
    }
    const text = replyText(reply);
    // pi reports an aborted request as its own error when the socket drops first; the cancel still wins.
    if (reply.stopReason === "error") return fail(call.aborted() ?? `模型请求失败：${redact(reply.errorMessage || "提供商返回错误", secrets)}`);
    if (reply.stopReason === "aborted") return fail(call.aborted() ?? "翻译已中止，请重试");
    const translations = reply.stopReason === "length" ? "the reply was cut off at the model's output limit before the array was complete" : parseTranslations(text);
    if (typeof translations !== "string" && translations.length === request.items.length) return done(translations);
    problem = typeof translations === "string" ? translations : `it has ${translations.length} entries but the input has ${request.items.length}`;
    if (attempt === 1) break;
    messages.push(
      `Your previous reply could not be used: ${problem}. It was:\n${excerpt(text)}\nReply again with only the JSON array: exactly ${request.items.length} strings, one per input paragraph, in input order.\n${paragraphs}`,
    );
  }
  return fail(`模型返回的译文无法使用（${problem}），请重试`);
}

/** The real model call: the host's provider and key resolved offline, strict on the model id. */
async function defaultComplete(settings: AgentSettings, modelId: string): Promise<TranslateComplete> {
  const resolved = await resolveModelRuntime({ ...settings.provider, model: modelId }, settings.apiKey);
  return (context, callOptions) => resolved.modelRuntime.completeSimple(resolved.model, context, callOptions);
}

/** Validates a wire message; null when any field is missing or of the wrong type. */
function readRequest(input: unknown): BatchRequest | null {
  if (typeof input !== "object" || input === null) return null;
  const raw = input as Record<string, unknown>;
  const { requestId, providerId, modelId, targetLanguage, page, items } = raw;
  if (typeof requestId !== "string" || !requestId) return null;
  if (providerId !== undefined && (typeof providerId !== "string" || !providerId)) return null;
  if (modelId !== undefined && (typeof modelId !== "string" || !modelId)) return null;
  if (typeof targetLanguage !== "string" || !targetLanguage.trim()) return null;
  if (typeof page !== "object" || page === null) return null;
  const { title, url } = page as Record<string, unknown>;
  if (typeof title !== "string" || typeof url !== "string") return null;
  if (!Array.isArray(items) || !items.every((item) => typeof item === "string")) return null;
  return {
    requestId,
    ...(providerId === undefined ? {} : { providerId }),
    ...(modelId === undefined ? {} : { modelId }),
    targetLanguage,
    page: { title, url },
    items: [...items] as string[],
  };
}

function userMessages(texts: string[]) {
  return texts.map((text) => ({ role: "user" as const, content: text, timestamp: Date.now() }));
}

/** The text blocks of a reply; thinking blocks are not the translation. */
function replyText(reply: TranslateReply): string {
  const texts: string[] = [];
  for (const block of reply.content) {
    if (block.type === "text") texts.push(block.text);
  }
  return texts.join("");
}

/** Parses the reply as a JSON array of strings. Returns the array, or the problem with the reply
 *  when it is not one. Accepts a code fence around the array and text before or after it. A
 *  candidate that parses but is not a string array still lets the sliced candidate run. */
function parseTranslations(text: string): string[] | string {
  const trimmed = text.trim();
  const fenced = /^```[^\n]*\n([\s\S]*?)\n?```\s*$/u.exec(trimmed)?.[1];
  const body = (fenced ?? trimmed).trim();
  for (const candidate of [body, sliceArray(body)]) {
    if (candidate === null) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (Array.isArray(parsed) && parsed.every((entry) => typeof entry === "string")) return parsed;
  }
  return "the reply is not a JSON array of strings";
}

/** The outermost bracketed part of a reply that has text around the array, or null when there is none. */
function sliceArray(body: string): string | null {
  const start = body.indexOf("[");
  const end = body.lastIndexOf("]");
  return start === -1 || end <= start ? null : body.slice(start, end + 1);
}

function excerpt(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > REPLY_EXCERPT_LIMIT ? `${trimmed.slice(0, REPLY_EXCERPT_LIMIT)}…` : trimmed;
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return message || "未知错误";
}

function timeoutError(limit: number): string {
  return `翻译超时（${Math.round(limit / 1000)} 秒内未返回），请重试`;
}

/** Removes every occurrence of the key from a message and caps its length. */
function redact(text: string, secrets: string[]): string {
  let safe = text;
  for (const secret of secrets) safe = safe.split(secret).join("[已隐藏]");
  return safe.length > ERROR_TEXT_LIMIT ? `${safe.slice(0, ERROR_TEXT_LIMIT)}…` : safe;
}
