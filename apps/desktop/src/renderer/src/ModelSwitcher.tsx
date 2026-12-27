import { t } from "./ui-text";
// The Agent composer's quick model switcher (ExecPlan 模型供应商目录 §5.1): a SearchableSelect
// restyled as a quiet panel control, without the search field — the menu only lists models the
// user can actually run (built-in providers with a stored key plus custom endpoints, whose key is
// optional), never the full pi catalog, so the list stays short enough to scan (the reference
// browser's form; full-catalog browsing lives in the settings page behind the pinned footer action).

import { useMemo, useRef } from "react";
import type { CustomProviderConfig, ModelSelectionUpdate } from "../../shared/ipc";
import modelIconsUrl from "./assets/model-icons.svg?no-inline";
import { resolveModelName, useModelCatalog } from "./ModelCatalogClient";
import { SearchableSelect, type SearchableOption } from "./SearchableSelect";

/** The model-selection slice of AppSettingsView the switcher reads and writes. */
export interface ModelSelectionView {
  selectedModel: { providerId: string; modelId: string };
  modelByProvider: Record<string, string>;
  customProviders: CustomProviderConfig[];
  hasApiKeys: Record<string, boolean>;
}

const MODEL_ICONS: ReadonlyMap<string, string> = new Map([
  ["claude", "claude"],
  ["deepseek", "deepseek"],
  ["doubao", "doubao"],
  ["gemini", "gemini"],
  ["gemma", "gemma"],
  ["glm", "zai"],
  ["gpt", "openai"],
  ["grok", "grok"],
  ["hunyuan", "hunyuan"],
  ["kimi", "kimi"],
  ["ling", "ling"],
  ["llama", "meta"],
  ["minimax", "minimax"],
  ["mimo", "xiaomimimo"],
  ["mistral", "mistral"],
  ["ministral", "mistral"],
  ["codestral", "mistral"],
  ["magistral", "mistral"],
  ["muse", "meta"],
  ["nemotron", "nvidia"],
  ["o1", "openai"],
  ["o3", "openai"],
  ["o4", "openai"],
  ["qwen", "qwen"],
  ["qwq", "qwen"],
]);

const PROVIDER_ICONS: ReadonlyMap<string, string> = new Map([
  ["ant-ling", "ling"],
  ["anthropic", "claude"],
  ["baseten", "baseten"],
  ["cerebras", "cerebras"],
  ["dashscope", "qwen"],
  ["deepseek", "deepseek"],
  ["fireworks", "fireworks"],
  ["gemini-openai", "gemini"],
  ["github-copilot", "copilot"],
  ["google", "gemini"],
  ["groq", "groq"],
  ["huggingface", "huggingface"],
  ["kimi-coding", "kimi"],
  ["lmstudio", "lmstudio"],
  ["meta", "meta"],
  ["minimax", "minimax"],
  ["minimax-cn", "minimax"],
  ["mistral", "mistral"],
  ["moonshot", "kimi"],
  ["moonshotai", "kimi"],
  ["moonshotai-cn", "kimi"],
  ["nvidia", "nvidia"],
  ["ollama", "ollama"],
  ["openai", "openai"],
  ["opencode", "opencode"],
  ["opencode-go", "opencode"],
  ["openrouter", "openrouter"],
  ["perplexity", "perplexity"],
  ["qwen-token-plan", "qwen"],
  ["qwen-token-plan-cn", "qwen"],
  ["qwen-token-plan-individual", "qwen"],
  ["qwen-token-plan-individual-cn", "qwen"],
  ["siliconflow", "siliconcloud"],
  ["together", "together"],
  ["vercel-ai-gateway", "vercel"],
  ["volcengine-ark", "doubao"],
  ["xai", "grok"],
  ["xiaomi", "xiaomimimo"],
  ["xiaomi-token-plan-ams", "xiaomimimo"],
  ["xiaomi-token-plan-cn", "xiaomimimo"],
  ["xiaomi-token-plan-sgp", "xiaomimimo"],
  ["zai", "zai"],
  ["zai-coding-cn", "zai"],
  ["zhipu", "zai"],
]);

export function modelIconId(selection: ModelSelectionView["selectedModel"] | undefined, label: string): string {
  if (!selection) return "model";
  // Gateways and local runtimes can expose several vendors. Match the model's family first, even
  // when the ID is namespaced (e.g. anthropic/claude-sonnet-4) or an alias has a recognizable label.
  const model = selection.modelId.toLowerCase().split("/").at(-1) ?? "";
  const family = /^(o[134](?![\da-z])|[a-z]+)/.exec(model)?.[0] ?? "";
  const labelFamily = /^(o[134](?![\da-z])|[a-z]+)/.exec(label.trim().toLowerCase())?.[0] ?? "";
  return MODEL_ICONS.get(family) ?? MODEL_ICONS.get(labelFamily) ?? PROVIDER_ICONS.get(selection.providerId) ?? "model";
}

/** Option values pair provider and model ids; a newline separator never appears in either id. */
function optionValue(providerId: string, modelId: string): string {
  return `${providerId}\n${modelId}`;
}

export function ModelSwitcher({ id, view, disabled, onOpenSettings, onSave, onError }: {
  /** Stable id for the trigger and its menu. */
  id: string;
  view: ModelSelectionView | null;
  disabled: boolean;
  /** Opens the settings tab. */
  onOpenSettings: () => void;
  /** Persists a new default selection; rejecting keeps the previous selection on screen. */
  onSave: (patch: ModelSelectionUpdate) => Promise<void>;
  /** Reports save failures (and clears a report of its own after a successful retry). */
  onError: (message: string) => void;
}) {
  const catalog = useModelCatalog();
  const reportedError = useRef(false);

  const options = useMemo<SearchableOption[]>(() => {
    if (!view) return [];
    const list: SearchableOption[] = [];
    const seen = new Set<string>();
    const push = (providerId: string, providerName: string, modelId: string, modelName: string, badge?: string) => {
      const value = optionValue(providerId, modelId);
      if (seen.has(value)) return;
      seen.add(value);
      list.push({
        value,
        label: modelName,
        description: providerName,
        keywords: `${providerId} ${providerName} ${modelId}`,
        ...(badge ? { badge } : {}),
        section: providerName,
      });
    };
    // Built-ins appear once the user has a key for them; the quick menu is not a catalog browser.
    for (const provider of catalog.providers) {
      if (view.hasApiKeys[provider.id] !== true) continue;
      for (const model of provider.models) push(provider.id, provider.name, model.id, model.name);
    }
    // Custom endpoints run without a key; their configured models are always listed.
    for (const provider of view.customProviders) {
      for (const model of provider.models) push(provider.id, provider.name, model.id, model.name || model.id, t("自定义", "Custom"));
    }
    // The current default stays pickable even without a key, so the selection is never a mystery.
    const { providerId, modelId } = view.selectedModel;
    if (!seen.has(optionValue(providerId, modelId))) {
      const provider = catalog.providers.find((entry) => entry.id === providerId);
      const model = provider?.models.find((entry) => entry.id === modelId);
      if (provider && model) push(providerId, provider.name, modelId, model.name, t("未设置 Key", "No key set"));
    }
    return list;
  }, [view, catalog.providers]);

  const choose = (value: string) => {
    if (!view) return;
    const split = value.indexOf("\n");
    const providerId = value.slice(0, split);
    const modelId = value.slice(split + 1);
    void onSave({
      selectedModel: { providerId, modelId },
      modelByProvider: { ...view.modelByProvider, [providerId]: modelId },
    }).then(() => {
      if (reportedError.current) {
        reportedError.current = false;
        onError("");
      }
    }, () => {
      // The saved selection never changed, so the old model stays on the trigger; retry = pick again.
      reportedError.current = true;
      onError(t("模型切换保存失败，当前模型未变更，请重试。", "The model switch could not be saved; the current model is unchanged. Try again."));
    });
  };

  const selectedLabel = view ? resolveModelName(catalog.providers, view.customProviders, view.selectedModel) || t("选择模型", "Choose a model") : t("选择模型", "Choose a model");
  const icon = modelIconId(view?.selectedModel, selectedLabel);
  const disabledReason = t("任务运行中，结束后可切换模型", "A task is running; you can switch models once it finishes");
  // A catalog failure still leaves custom endpoints pickable; only a missing settings view blocks.
  const status = !view ? "loading" : catalog.status === "error" && view.customProviders.length > 0 ? "ready" : catalog.status;

  return (
    <SearchableSelect
      id={id}
      className="model-switcher"
      disabled={disabled}
      disabledReason={`${selectedLabel}\n${disabledReason}`}
      forceUp
      searchable={false}
      listLabel={t("可选模型", "Available models")}
      value={view ? optionValue(view.selectedModel.providerId, view.selectedModel.modelId) : ""}
      selectedLabel={selectedLabel}
      triggerIcon={<img className="model-switcher-icon" src={`${modelIconsUrl}#${icon}`} alt="" width={16} height={16} draggable={false} />}
      options={options}
      onChange={choose}
      status={status}
      onRetry={catalog.retry}
      emptyText={t("还没有可选模型，可先在设置中配置供应商 Key 或添加自定义端点", "No models to choose from yet. Set a provider key or add a custom endpoint in settings first.")}
      loadingText={t("正在读取模型…", "Reading models…")}
      note={t("用于之后发送的消息", "Used for messages you send from now on")}
      footerActions={[{ label: t("管理供应商与 Key…", "Manage providers and keys…"), onSelect: onOpenSettings }]}
    />
  );
}
