// Thin client for the two standard "list models" endpoints (ExecPlan 2026-12-04 §5.2). pi has no
// generic model discovery, so this is deliberately a small, guarded HTTP client: http(s) only, no URL
// userinfo, response and entry caps, a request timeout, and caller cancellation. Error text is built
// from status codes and fixed phrases only, so the key, Authorization headers and URL userinfo never
// reach a message. Statuses map to the UX contract: ok / unsupported / unauthorized / invalid / network.

import type { CustomApi, DiscoverModelsRequest, DiscoverModelsResult } from "./protocol.js";

/** Request timeout; a models endpoint that needs longer is treated as unreachable. */
export const DISCOVER_TIMEOUT_MS = 15_000;
/** Response body cap; anything larger is refused before parsing. */
export const DISCOVER_MAX_BYTES = 2 * 1024 * 1024;
/** Model entry cap; catalogs beyond this are refused rather than truncated silently. */
export const DISCOVER_MAX_MODELS = 1_000;
/** The only error message readCapped throws for the byte cap; the catch below tells it apart from
 * connection failures, which must not be reported as an oversized response. */
const RESPONSE_TOO_LARGE = "response too large";

export interface DiscoverOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxModels?: number;
  signal?: AbortSignal;
}

/** Validates the base URL: http(s) only, no userinfo, bounded length. Returns null when unusable. */
function parseBaseUrl(baseUrl: string): URL | null {
  if (typeof baseUrl !== "string" || baseUrl.length > 2_000) return null;
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  return url;
}

/** The models path for an API family: OpenAI expects the version already in the base URL,
 * Anthropic's own endpoints take it without, so a base ending in /v1 is not given a second one. */
function modelsUrl(base: URL, api: CustomApi): string {
  const path = base.pathname.replace(/\/+$/u, "");
  if (api === "openai-completions") return `${base.origin}${path}/models`;
  return `${base.origin}${path.endsWith("/v1") ? `${path}/models` : `${path}/v1/models`}`;
}

function authHeaders(request: DiscoverModelsRequest): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (request.api === "anthropic-messages") {
    headers["anthropic-version"] = "2023-06-01";
    if (request.apiKey) {
      if (request.authStyle === "bearer") headers.authorization = `Bearer ${request.apiKey}`;
      else headers["x-api-key"] = request.apiKey;
    }
    return headers;
  }
  if (request.apiKey) headers.authorization = `Bearer ${request.apiKey}`;
  return headers;
}

/** Fetches the model list of a custom endpoint. Never throws; every failure is a tagged result. */
export async function discoverModels(request: DiscoverModelsRequest, options: DiscoverOptions = {}): Promise<DiscoverModelsResult> {
  if (request.api !== "openai-completions" && request.api !== "anthropic-messages") {
    return { status: "invalid", message: "未知的 API 格式" };
  }
  const base = parseBaseUrl(request.baseUrl);
  if (!base) return { status: "invalid", message: "Base URL 必须是 http(s) 地址，且不能包含用户名或密码" };
  if (request.apiKey !== undefined && !/^[\x21-\x7e]{1,4096}$/.test(request.apiKey)) {
    return { status: "invalid", message: "API Key 含有空格或非 ASCII 字符" };
  }

  const timeoutMs = options.timeoutMs ?? DISCOVER_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DISCOVER_MAX_BYTES;
  const maxModels = options.maxModels ?? DISCOVER_MAX_MODELS;
  const signals = [AbortSignal.timeout(timeoutMs)];
  if (options.signal) signals.push(options.signal);

  let response: Response;
  try {
    response = await fetch(modelsUrl(base, request.api), {
      method: "GET",
      headers: authHeaders(request),
      signal: AbortSignal.any(signals),
      redirect: "error",
    });
  } catch (error) {
    if (options.signal?.aborted) return { status: "network", message: "请求已取消" };
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      return { status: "network", message: "请求超时" };
    }
    return { status: "network", message: "无法连接到端点" };
  }

  if (response.status === 401 || response.status === 403) {
    return { status: "unauthorized", message: `鉴权失败（HTTP ${response.status}）：请检查 API Key` };
  }
  if (response.status === 404 || response.status === 405) {
    return { status: "unsupported", message: `端点未实现模型列表接口（HTTP ${response.status}）：请手动添加模型` };
  }
  if (!response.ok) return { status: "network", message: `请求失败（HTTP ${response.status}）` };

  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return { status: "invalid", message: "响应过大，已中止" };

  let body: string;
  try {
    body = await readCapped(response, maxBytes);
  } catch (error) {
    if (options.signal?.aborted) return { status: "network", message: "请求已取消" };
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      return { status: "network", message: "请求超时" };
    }
    if (error instanceof Error && error.message === RESPONSE_TOO_LARGE) {
      return { status: "invalid", message: "响应过大，已中止" };
    }
    return { status: "network", message: "响应读取中断" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { status: "invalid", message: "响应不是有效的 JSON" };
  }
  const data = (parsed as { data?: unknown }).data;
  if (!Array.isArray(data)) return { status: "invalid", message: "响应缺少模型数组" };
  if (data.length > maxModels) return { status: "invalid", message: "响应中的模型条目过多" };

  const ids: string[] = [];
  const seen = new Set<string>();
  for (const entry of data) {
    const id = (entry as { id?: unknown }).id;
    if (typeof id !== "string" || !id || id.length > 256 || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  if (ids.length === 0) return { status: "invalid", message: "响应中没有可用的模型 ID" };
  return { status: "ok", models: ids };
}

/** Reads the body up to `maxBytes` and aborts the response when the cap is exceeded. */
async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return await response.text();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(RESPONSE_TOO_LARGE);
      }
      chunks.push(value);
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}
