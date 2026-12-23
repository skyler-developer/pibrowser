// Offline model catalog from the locked pi version (ExecPlan 2026-12-04 §5.2). The ModelRuntime is
// created with modelsPath: null, refreshOnCreate: false, allowModelNetwork: false and an empty
// in-memory credential store, so listing never touches ~/.pi, the network, or user keys. Providers
// that need more than a single API key are held out by the explicit exclusion list below; the list
// is audited against pi's provider sources, not guessed from names. DTO fields are whitelisted, so
// no key, header, price or function ever crosses to the shell.

import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { ModelCatalogModel, ModelCatalogProvider } from "./protocol.js";

// pi's package entry does not export the Provider/Model types, so they are derived from the
// ModelRuntime methods instead of importing a dist subpath.
type PiRuntime = Awaited<ReturnType<typeof ModelRuntime.create>>;
type PiProvider = ReturnType<PiRuntime["getProviders"]>[number];
type PiModel = ReturnType<PiRuntime["getModels"]>[number];

/**
 * Built-in providers excluded from the catalog, with the audited reason. Adding or removing entries
 * requires re-auditing the provider's auth against pi's source (single-key vs OAuth / cloud
 * credentials / extra account parameters). Typesafe is listed although it declares API-key auth: its
 * catalog carries no chat models, so the generic check would drop it anyway; the entry keeps the
 * audit explicit for future pi versions that add chat models.
 */
export const EXCLUDED_PROVIDERS: Readonly<Record<string, string>> = {
  "amazon-bedrock": "需要 AWS 账户凭证、配置文件或 bearer 令牌，不是单一 API Key 即可使用的供应商",
  azure: "模型没有固定 Base URL，还需要 Azure 资源名与部署名等额外账号参数",
  "cloudflare-ai-gateway": "需要 API Key 之外的 Cloudflare 账户 ID 与网关 ID",
  "cloudflare-workers-ai": "需要 API Key 之外的 Cloudflare 账户 ID",
  "google-ai-ultra": "需要通过 OAuth 登录 Google AI Ultra 订阅，没有 API Key 通道",
  "google-vertex": "依赖 ADC/服务账号/项目与位置等云凭据，不是单一 API Key",
  "openai-codex": "只有 OAuth 登录（ChatGPT 订阅），没有 API Key 通道",
  radius: "pi 运营的托管网关（radius.pi.dev），主登录方式为 OAuth 且请求经第三方网关中转，不符合直连供应商的 BYOK 边界",
  typesafe: "目录里没有聊天模型，只提供 decision/classifier 模型",
};

/** Empty credential store: the catalog reads no credentials and must not touch any auth file. */
function emptyCredentialStore() {
  return {
    async read() {
      return undefined;
    },
    async list() {
      return [];
    },
    async modify(_providerId: string, update: (current: undefined) => Promise<undefined>) {
      return await update(undefined);
    },
    async delete() {},
  };
}

/** Admissible: declares API-key auth, has chat models, and is not on the audited exclusion list. */
function isAdmissible(provider: PiProvider): boolean {
  if (provider.id in EXCLUDED_PROVIDERS) return false;
  if (!provider.auth.apiKey) return false;
  return provider.getModels().length > 0;
}

function toModelDto(model: PiModel): ModelCatalogModel {
  // Field whitelist: id/name/api/input/reasoning/contextWindow/maxTokens only. Cost, headers and
  // anything function-shaped stay behind.
  return {
    id: model.id,
    name: model.name,
    api: model.api,
    input: [...model.input],
    reasoning: model.reasoning,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
  };
}

function toProviderDto(provider: PiProvider): ModelCatalogProvider {
  return { id: provider.id, name: provider.name, models: provider.getModels().map(toModelDto) };
}

let cached: Promise<ModelCatalogProvider[]> | null = null;

/** The built-in catalog, cached per process. Fails loudly on an empty or unserializable catalog. */
export function listModelCatalog(): Promise<ModelCatalogProvider[]> {
  cached ??= build();
  return cached;
}

async function build(): Promise<ModelCatalogProvider[]> {
  const runtime = await ModelRuntime.create({
    credentials: emptyCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  const providers = runtime
    .getProviders()
    .filter(isAdmissible)
    .map(toProviderDto)
    .filter((provider) => provider.models.length > 0);
  if (providers.length === 0) throw new Error("pi 模型目录为空：拒绝回退到硬编码目录");
  try {
    // The catalog crosses a MessagePort later; fail here if it is not plain cloneable data.
    JSON.parse(JSON.stringify(providers));
  } catch {
    throw new Error("pi 模型目录无法序列化为可跨进程传递的数据");
  }
  return providers;
}
