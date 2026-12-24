import { t } from "./ui-text";
// The Agent composer's quick model switcher (ExecPlan 模型供应商目录 §5.1): a SearchableSelect
// restyled as a quiet panel control, without the search field — the menu only lists models the
// user can actually run (built-in providers with a stored key plus custom endpoints, whose key is
// optional), never the full pi catalog, so the list stays short enough to scan (the reference
// browser's form; full-catalog browsing lives in the settings page behind the pinned footer action).

import { useMemo, useRef } from "react";
import type { CustomProviderConfig, ModelSelectionUpdate } from "../../shared/ipc";
import { resolveModelName, useModelCatalog } from "./ModelCatalogClient";
import { SearchableSelect, type SearchableOption } from "./SearchableSelect";

/** The model-selection slice of AppSettingsView the switcher reads and writes. */
export interface ModelSelectionView {
  selectedModel: { providerId: string; modelId: string };
  modelByProvider: Record<string, string>;
  customProviders: CustomProviderConfig[];
  hasApiKeys: Record<string, boolean>;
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
  // A catalog failure still leaves custom endpoints pickable; only a missing settings view blocks.
  const status = !view ? "loading" : catalog.status === "error" && view.customProviders.length > 0 ? "ready" : catalog.status;

  return (
    <SearchableSelect
      id={id}
      className="model-switcher"
      disabled={disabled}
      disabledReason={t("任务运行中，结束后可切换模型", "A task is running; you can switch models once it finishes")}
      forceUp
      searchable={false}
      listLabel={t("可选模型", "Available models")}
      value={view ? optionValue(view.selectedModel.providerId, view.selectedModel.modelId) : ""}
      selectedLabel={selectedLabel}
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
