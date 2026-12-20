// Discovery-request resolution, split from the shell's Electron main process so node:test can drive
// it directly. Validates the renderer's request shape and decides whether a stored key may be
// attached: only for the exact saved custom endpoint, so a crafted request (a changed baseUrl, api
// or authStyle) can never redirect a stored key to another endpoint. `providerId` is an addressing
// aid for the key lookup only and never crosses into the request sent to the agent process.

import type { CustomProviderConfig, DiscoverModelsRequest } from "@pibrowser/agent-core";

/** Custom provider ids: `custom-…` keeps them from colliding with pi's built-in ids. */
export const CUSTOM_PROVIDER_ID = /^custom-[a-z0-9][a-z0-9-]{0,38}$/;

/** Where the resolver reads the saved provider list and (only after a full match) a stored key. */
export interface DiscoverKeySource {
  customProviders: readonly CustomProviderConfig[];
  loadApiKey(providerId: string): Promise<string | null>;
}

/** Validates one discovery request from the renderer. Throws on malformed input; a present
 * `apiKey` (the user just typed a new one) always wins over the stored one. */
export function parseDiscoverRequest(value: unknown): DiscoverModelsRequest {
  if (!value || typeof value !== "object") throw new Error("无效的模型发现请求");
  const raw = value as Record<string, unknown>;
  const api = raw.api === "anthropic-messages" ? "anthropic-messages" : raw.api === "openai-completions" ? "openai-completions" : null;
  if (!api) throw new Error("无效的 API 格式");
  if (typeof raw.baseUrl !== "string" || !raw.baseUrl || raw.baseUrl.length > 2000) throw new Error("无效的 Base URL");
  let url: URL;
  try {
    url = new URL(raw.baseUrl);
  } catch {
    throw new Error("Base URL 不是合法地址，请检查拼写后重试");
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
    throw new Error("Base URL 必须是 http(s) 地址且不能包含用户名密码");
  }
  const request: DiscoverModelsRequest = { api, baseUrl: raw.baseUrl };
  if (raw.apiKey !== undefined) {
    if (typeof raw.apiKey !== "string" || raw.apiKey.length > 4096) throw new Error("无效的 API Key");
    request.apiKey = raw.apiKey;
  }
  if (raw.providerId !== undefined) {
    if (typeof raw.providerId !== "string" || !CUSTOM_PROVIDER_ID.test(raw.providerId)) throw new Error("无效的自定义供应商 ID");
    request.providerId = raw.providerId;
  }
  if (raw.authStyle !== undefined) {
    if (raw.authStyle !== "x-api-key" && raw.authStyle !== "bearer") throw new Error("无效的鉴权方式");
    request.authStyle = raw.authStyle;
  }
  return request;
}

/** Resolves the request the agent process should run: the renderer's own key wins; a stored key is
 * attached only when the request matches the saved provider (id, api, baseUrl, authStyle) exactly.
 * The returned request never carries `providerId`. */
export async function resolveDiscoverRequest(value: unknown, source: DiscoverKeySource): Promise<DiscoverModelsRequest> {
  const { providerId, ...request } = parseDiscoverRequest(value);
  if (!providerId || request.apiKey !== undefined) return request;
  const provider = source.customProviders.find((entry) => entry.id === providerId);
  const authStyle = request.authStyle ?? "x-api-key";
  if (!provider || provider.api !== request.api || provider.baseUrl !== request.baseUrl ||
      (provider.authStyle ?? "x-api-key") !== authStyle) {
    throw new Error("供应商配置已变化，请保存后再获取模型列表");
  }
  return { ...request, apiKey: (await source.loadApiKey(providerId)) ?? "" };
}
