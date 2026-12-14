import { t } from "./ui-text";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { AppSettingsUpdate, AppSettingsView, CustomProviderConfig, DiscoverModelsRequest, ModelCatalogProvider } from "../../shared/ipc";

import { CustomProviderDialog, type CustomProviderDraft } from "./CustomProviderDialog";
import { useModelCatalog } from "./ModelCatalogClient";
import { SearchableSelect, type SearchableOption } from "./SearchableSelect";
import { SettingRow } from "./SettingRow";

/** The draft the reworked page always fills in: the model-selection fields are required locally even
 * though the wire type keeps them optional (saves that omit them keep the stored selection). */
export type ModelSettingsDraft = AppSettingsUpdate & Required<Pick<AppSettingsUpdate, "selectedModel" | "modelByProvider" | "customProviders">>;

/** One model row in a provider's list, normalized across built-in catalog and custom config. */
type ModelOption = {
  id: string;
  name: string;
  reasoning: boolean;
  image: boolean;
  contextWindow: number;
};

// Popular providers are only an ordering hint inside the searchable dropdown; the full catalog is
// never filtered by it.
const COMMON_PROVIDER_IDS = ["deepseek", "openai", "anthropic", "google", "openrouter", "xai", "moonshotai", "zai", "minimax", "qwen-token-plan"];

function formatContext(windowTokens: number): string {
  if (windowTokens >= 1_000_000 && windowTokens % 1_000_000 === 0) return t(`${windowTokens / 1_000_000}M 上下文`, `${windowTokens / 1_000_000}M context`);
  if (windowTokens >= 1_000) return t(`${Math.round(windowTokens / 1000)}K 上下文`, `${Math.round(windowTokens / 1000)}K context`);
  return t(`${windowTokens} 上下文`, `${windowTokens} context`);
}

function customModels(provider: CustomProviderConfig): ModelOption[] {
  // Defaults mirror agent-core's registration fallbacks (128000 / 16384 / text-only).
  return provider.models.map((model) => ({
    id: model.id,
    name: model.name || model.id,
    reasoning: false,
    image: (model.input ?? ["text"]).includes("image"),
    contextWindow: model.contextWindow ?? 128000,
  }));
}

/** Fresh ids for new custom providers: custom-<slug>, deduplicated against existing ids. Must match
 * the main process's ^custom(-[a-z0-9][a-z0-9-]{0,38})?$ check. */
function nextCustomProviderId(name: string, existing: ReadonlySet<string>): string {
  const base = name.trim().toLocaleLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "provider";
  let candidate = `custom-${base}`;
  let suffix = 2;
  while (existing.has(candidate)) {
    const tail = `-${suffix++}`;
    candidate = `custom-${base.slice(0, 39 - tail.length)}${tail}`;
  }
  return candidate;
}

export function ModelSettings({ view, draft, updateDraft, onViewPatch }: {
  view: AppSettingsView;
  draft: ModelSettingsDraft;
  updateDraft: (patch: Partial<AppSettingsUpdate>, saveImmediately?: boolean) => void;
  /** Reflects key storage changes made here into the page-level view state. */
  onViewPatch: (patch: Partial<AppSettingsView>) => void;
}) {
  const catalog = useModelCatalog();
  const providerId = draft.selectedModel.providerId;
  const customProvider = draft.customProviders.find((provider) => provider.id === providerId) ?? null;
  const catalogProvider = catalog.providers.find((provider) => provider.id === providerId) ?? null;
  const models: ModelOption[] = customProvider
    ? customModels(customProvider)
    : catalogProvider
      ? catalogProvider.models.map((model) => ({ id: model.id, name: model.name, reasoning: model.reasoning, image: model.input.includes("image"), contextWindow: model.contextWindow }))
      : [];

  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [keyVisible, setKeyVisible] = useState(false);
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyNotice, setKeyNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [dialog, setDialog] = useState<{ mode: "add" } | { mode: "edit"; providerId: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [providerNotice, setProviderNotice] = useState("");
  const dialogRefReturn = useRef<HTMLElement | null>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement>(null);

  const keyValue = keyDrafts[providerId] ?? "";
  const hasKey = view.hasApiKeys[providerId] === true;
  const keyChainUnavailable = !view.keyStorageAvailable;

  useEffect(() => {
    if (confirmDelete) cancelDeleteRef.current?.focus({ preventScroll: true });
  }, [confirmDelete]);

  const setKeyValue = (value: string) => setKeyDrafts((current) => ({ ...current, [providerId]: value }));

  const providerOptions = (): SearchableOption[] => {
    const withKey = catalog.providers.filter((provider) => view.hasApiKeys[provider.id] === true);
    const withKeyIds = new Set(withKey.map((provider) => provider.id));
    const common = COMMON_PROVIDER_IDS
      .map((id) => catalog.providers.find((provider) => provider.id === id))
      .filter((provider): provider is ModelCatalogProvider => provider !== undefined && !withKeyIds.has(provider.id));
    const commonIds = new Set(common.map((provider) => provider.id));
    const rest = catalog.providers.filter((provider) => !withKeyIds.has(provider.id) && !commonIds.has(provider.id));
    const options: SearchableOption[] = [];
    if (withKey.length) {
      for (const provider of withKey) options.push({ value: provider.id, label: provider.name, description: t("已保存 Key", "Key saved"), keywords: provider.id, badge: t("已配置", "Configured"), section: t("已配置", "Configured") });
    }
    if (common.length) {
      for (const provider of common) options.push({ value: provider.id, label: provider.name, description: t(`${provider.models.length} 个模型`, `${provider.models.length} models`), keywords: provider.id, badge: t("常用", "Popular"), section: t("常用", "Popular") });
    }
    if (rest.length) {
      for (const provider of rest) options.push({ value: provider.id, label: provider.name, description: t(`${provider.models.length} 个模型`, `${provider.models.length} models`), keywords: provider.id, section: t("全部", "All") });
    }
    for (const provider of draft.customProviders) {
      options.push({
        value: provider.id,
        label: provider.name,
        description: t(`${provider.models.length} 个模型`, `${provider.models.length} models`),
        keywords: t(`${provider.id} ${provider.baseUrl} custom 自定义`, `${provider.id} ${provider.baseUrl} custom`),
        badge: view.hasApiKeys[provider.id] === true ? t("自定义 · 已配置", "Custom · configured") : t("自定义", "Custom"),
        section: t("自定义", "Custom"),
      });
    }
    return options;
  };

  const modelOptions = (): SearchableOption[] => models.map((model) => {
    const tags = [model.reasoning ? t("推理", "Reasoning") : "", model.image ? t("图像输入", "Image input") : ""].filter(Boolean).join(" · ");
    return {
      value: model.id,
      label: model.name,
      description: tags ? `${model.id} · ${tags}` : model.id,
      keywords: `${model.id} ${tags}`,
      meta: formatContext(model.contextWindow),
    };
  });

  const modelsForProvider = (id: string): ModelOption[] => {
    const custom = draft.customProviders.find((provider) => provider.id === id);
    if (custom) return customModels(custom);
    const builtIn = catalog.providers.find((provider) => provider.id === id);
    return builtIn
      ? builtIn.models.map((model) => ({ id: model.id, name: model.name, reasoning: model.reasoning, image: model.input.includes("image"), contextWindow: model.contextWindow }))
      : [];
  };

  // Switching providers restores the last model chosen there (modelByProvider) or falls back to the
  // first model; the selection is only complete once provider and model are both valid.
  const changeProvider = (nextProviderId: string) => {
    setProviderNotice("");
    const candidates = modelsForProvider(nextProviderId);
    if (candidates.length === 0) {
      setProviderNotice(t("该供应商暂无可用模型，请先在自定义供应商设置中添加模型。", "This provider has no models yet. Add models in the custom provider settings first."));
      return;
    }
    const remembered = draft.modelByProvider[nextProviderId];
    const modelId = remembered !== undefined && candidates.some((model) => model.id === remembered) ? remembered : candidates[0]!.id;
    updateDraft({
      selectedModel: { providerId: nextProviderId, modelId },
      modelByProvider: { ...draft.modelByProvider, [nextProviderId]: modelId },
    }, true);
  };

  const changeModel = (modelId: string) => {
    setProviderNotice("");
    updateDraft({
      selectedModel: { providerId, modelId },
      modelByProvider: { ...draft.modelByProvider, [providerId]: modelId },
    }, true);
  };

  const applyKeyState = (id: string, stored: boolean) => {
    const hasApiKeys = { ...view.hasApiKeys };
    if (stored) hasApiKeys[id] = true;
    else delete hasApiKeys[id];
    onViewPatch({
      hasApiKeys,
      hasApiKey: draft.selectedModel.providerId === id ? stored : view.hasApiKey,
    });
  };

  const saveKey = async (id: string, value: string) => {
    setKeyBusy(true);
    setKeyNotice(null);
    let stored = false;
    try {
      ({ stored } = await window.piBrowser.settings.setApiKey(id, value));
    } catch {
      setKeyNotice({ tone: "error", text: t("保存 Key 失败，请重试。输入已保留。", "The key could not be saved. Try again; what you entered is kept.") });
      setKeyBusy(false);
      return;
    }
    if (stored) {
      setKeyDrafts((current) => { const next = { ...current }; delete next[id]; return next; });
      setKeyVisible(false);
      // Saving a key never verifies it against the provider; only an actual task does.
      setKeyNotice({ tone: "success", text: t("Key 已加密保存（尚未向提供商验证）。", "The key is encrypted and saved (not yet verified with the provider).") });
      applyKeyState(id, true);
    } else {
      setKeyNotice({ tone: "error", text: t("系统钥匙串不可用，Key 未保存。", "The system keychain is unavailable; the key was not saved.") });
    }
    setKeyBusy(false);
  };

  const clearKey = async (id: string) => {
    setKeyBusy(true);
    setKeyNotice(null);
    try {
      await window.piBrowser.settings.clearApiKey(id);
      setKeyDrafts((current) => { const next = { ...current }; delete next[id]; return next; });
      setKeyNotice({ tone: "success", text: t("Key 已清除。使用该供应商前需要重新填写。", "The key was cleared. Enter it again before using this provider.") });
      applyKeyState(id, false);
    } catch {
      setKeyNotice({ tone: "error", text: t("清除 Key 失败，请重试。", "The key could not be cleared. Try again.") });
    }
    setKeyBusy(false);
  };

  const openAddDialog = (returnFocus: HTMLElement | null) => {
    dialogRefReturn.current = returnFocus;
    setDialog({ mode: "add" });
  };

  const openEditDialog = (returnFocus: HTMLElement | null, id: string) => {
    dialogRefReturn.current = returnFocus;
    setDialog({ mode: "edit", providerId: id });
  };

  const closeDialog = () => setDialog(null);

  const saveDialog = (input: CustomProviderDraft) => {
    const providers = draft.customProviders.map((provider) => ({ ...provider, models: provider.models.map((model) => ({ ...model })) }));
    let id: string;
    if (dialog?.mode === "edit") {
      id = dialog.providerId;
      const index = providers.findIndex((provider) => provider.id === id);
      if (index < 0) return;
      providers[index] = { ...providers[index]!, name: input.name, baseUrl: input.baseUrl, api: input.api, ...(input.authStyle ? { authStyle: input.authStyle } : {}), models: input.models };
    } else {
      id = nextCustomProviderId(input.name, new Set(providers.map((provider) => provider.id)));
      providers.push({ id, name: input.name, baseUrl: input.baseUrl, api: input.api, ...(input.authStyle ? { authStyle: input.authStyle } : {}), models: input.models });
    }
    const patch: Partial<AppSettingsUpdate> = { customProviders: providers };
    if (dialog?.mode === "add") {
      // A freshly added provider becomes the selection so the next step (model/key) is on screen.
      patch.selectedModel = { providerId: id, modelId: input.models[0]!.id };
      patch.modelByProvider = { ...draft.modelByProvider, [id]: input.models[0]!.id };
    } else if (draft.selectedModel.providerId === id) {
      const modelId = draft.selectedModel.modelId;
      if (!input.models.some((model) => model.id === modelId)) {
        patch.selectedModel = { providerId: id, modelId: input.models[0]!.id };
        patch.modelByProvider = { ...draft.modelByProvider, [id]: input.models[0]!.id };
      }
    }
    updateDraft(patch, true);
    setDialog(null);
    if (input.key) void saveKey(id, input.key);
  };

  const requestDeleteProvider = (id: string) => {
    // Deleting the default would leave an invalid selection; the user must switch away first.
    if (draft.selectedModel.providerId === id) {
      setProviderNotice(t("该供应商是当前默认模型，请先切换到其他供应商再删除。", "This provider is the current default model. Switch to another provider before deleting it."));
      return;
    }
    setProviderNotice("");
    setConfirmDelete(id);
  };

  const deleteProvider = async (id: string) => {
    const modelByProvider = { ...draft.modelByProvider };
    delete modelByProvider[id];
    updateDraft({
      customProviders: draft.customProviders.filter((provider) => provider.id !== id),
      modelByProvider,
    }, true);
    setConfirmDelete(null);
    // The provider's key slot goes away with it; keeping a stale secret would be misleading.
    try {
      await window.piBrowser.settings.clearApiKey(id);
      const hasApiKeys = { ...view.hasApiKeys };
      delete hasApiKeys[id];
      onViewPatch({ hasApiKeys });
    } catch {
      setProviderNotice(t("供应商已删除，但其 Key 清除失败。可重新添加供应商后再次清除。", "The provider was deleted, but its key could not be cleared. Add the provider again and clear it."));
    }
    setKeyDrafts((current) => { const next = { ...current }; delete next[id]; return next; });
  };

  const onKeyInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && keyValue.trim() && !keyBusy && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void saveKey(providerId, keyValue.trim());
    }
  };

  const keyDescription = keyChainUnavailable
    ? t("系统钥匙串不可用：Key 无法加密保存。仅 DeepSeek 支持开发环境变量回退，其他供应商需先恢复钥匙串。", "The system keychain is unavailable: keys cannot be encrypted and saved. Only DeepSeek can fall back to a development environment variable; other providers need the keychain restored first.")
    : customProvider
      ? t("Key 只用于该自定义端点，本地服务可以不填。保存不会向端点发起验证请求。", "The key is used only for this custom endpoint and is optional for local services. Saving does not send a verification request to the endpoint.")
      : t("Key 由系统钥匙串加密保存，只用于该供应商。输入新 Key 会替换已有 Key；保存不会向供应商发起验证请求。", "The key is encrypted in the system keychain and used only for this provider. A new key replaces the existing one; saving does not send a verification request to the provider.");

  const selectedModelLabel = models.find((model) => model.id === draft.selectedModel.modelId)?.name ?? draft.selectedModel.modelId;
  const selectedProviderLabel = customProvider?.name ?? catalogProvider?.name ?? providerId;

  return (
    <section className="settings-group" aria-labelledby="settings-model-group">
      <div className="settings-group-heading"><h4 id="settings-model-group">{t("模型与 API", "Models and API")}</h4><p>{t("模型请求直接从本机发往所选供应商，不经过项目服务器。供应商和模型共同构成新对话的默认模型。", "Model requests go from this Mac straight to the chosen provider; no project server is involved. The provider and model together form the default model for new chats.")}</p></div>
      <SettingRow id="settings-provider" title={t("供应商", "Provider")} description={t("从内置目录选择（可搜索），或接入 OpenAI / Anthropic 兼容的自定义端点。", "Choose from the built-in catalog (searchable), or connect a custom OpenAI / Anthropic compatible endpoint.")}>
        <SearchableSelect
          id="settings-provider"
          describedBy="settings-provider-description"
          value={providerId}
          selectedLabel={selectedProviderLabel}
          options={providerOptions()}
          onChange={changeProvider}
          searchPlaceholder={t("搜索供应商", "Search providers")}
          emptyText={t("没有匹配的供应商", "No matching providers")}
          loadingText={t("正在加载供应商目录…", "Loading the provider catalog…")}
          status={catalog.status}
          onRetry={catalog.retry}
          footerLabel={t("添加自定义供应商…", "Add a custom provider…")}
          onFooterSelect={() => openAddDialog(document.getElementById("settings-provider"))}
        />
      </SettingRow>
      <SettingRow id="settings-model" title={t("模型", "Model")} description={customProvider ? t("该供应商的模型列表，在下方「自定义供应商」中维护。", "This provider's model list is managed under “Custom providers” below.") : t("支持按名称或 ID 搜索；行内显示推理、图像输入与上下文长度。", "Search by name or ID; reasoning, image input and context length are shown in each row.")}>
        <SearchableSelect
          id="settings-model"
          describedBy="settings-model-description"
          value={draft.selectedModel.modelId}
          selectedLabel={selectedModelLabel}
          options={modelOptions()}
          onChange={changeModel}
          searchPlaceholder={t("搜索模型", "Search models")}
          emptyText={t("无匹配模型（已保存的选择不变）", "No matching models (your saved choice is unchanged)")}
          loadingText={t("正在加载模型列表…", "Loading models…")}
          status={catalog.status === "ready" || customProvider ? "ready" : catalog.status}
          onRetry={catalog.retry}
          disabled={models.length === 0}
        />
      </SettingRow>
      <SettingRow
        id="settings-api-key"
        title={t("API Key", "API key")}
        badge={<span className={`settings-badge ${keyChainUnavailable ? "warn" : hasKey ? "ok" : "warn"}`}>{keyChainUnavailable ? t("钥匙串不可用", "Keychain unavailable") : hasKey ? t("已设置", "Set") : t("未设置", "Not set")}</span>}
        description={keyDescription}
        stacked
      >
        <div className="settings-key-editor">
          <div className="settings-secret-field">
            <input
              id="settings-api-key"
              aria-describedby="settings-api-key-description"
              type={keyVisible ? "text" : "password"}
              autoComplete="off"
              value={keyValue}
              onChange={(event) => setKeyValue(event.target.value)}
              onKeyDown={onKeyInputKeyDown}
              placeholder={hasKey ? t("输入新 Key 以替换（已保存的 Key 不会回显）", "Enter a new key to replace it (the saved key is not shown)") : customProvider ? t("可选，本地端点可留空", "Optional; leave empty for local endpoints") : "sk-…"}
            />
            <button type="button" className="settings-icon-button" aria-label={keyVisible ? t("隐藏 API Key", "Hide API key") : t("显示 API Key", "Show API key")} aria-pressed={keyVisible} title={keyVisible ? t("隐藏 Key", "Hide key") : t("显示 Key", "Show key")} onClick={() => setKeyVisible((visible) => !visible)}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {keyVisible
                  ? <><path d="m4 4 16 16M10 6.2c.6-.1 1.3-.2 2-.2 6 0 9.5 6 9.5 6a17 17 0 0 1-2.2 2.8M6.2 7.3A16 16 0 0 0 2.5 12s3.5 6 9.5 6c1.4 0 2.6-.3 3.7-.8M9.8 9.8a3 3 0 0 0 4.4 4.4" /></>
                  : <><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" /><circle cx="12" cy="12" r="2.5" /></>}
              </svg>
            </button>
          </div>
          <button type="button" className="settings-button primary" onClick={() => void saveKey(providerId, keyValue.trim())} disabled={!keyValue.trim() || keyBusy}>{keyBusy ? t("正在保存…", "Saving…") : t("保存 Key", "Save key")}</button>
          {hasKey ? <button type="button" className="settings-button danger" onClick={() => void clearKey(providerId)} disabled={keyBusy}>{t("清除 Key", "Clear key")}</button> : null}
        </div>
        {keyNotice ? <p className={`settings-notice ${keyNotice.tone}`} role={keyNotice.tone === "error" ? "alert" : "status"}>{keyNotice.text}</p> : null}
      </SettingRow>

      <div className="settings-subsection" data-setting-row="settings-custom-providers" id="settings-custom-providers" tabIndex={-1}>
        <div className="settings-subsection-heading">
          <h5 id="settings-custom-providers-heading">{t("自定义供应商", "Custom providers")}</h5>
          <button type="button" className="settings-button" onClick={(event) => openAddDialog(event.currentTarget)}>{t("添加自定义供应商…", "Add a custom provider…")}</button>
        </div>
        <p className="setting-description">{t("接入任意 OpenAI Chat Completions 或 Anthropic Messages 兼容端点；可自动获取模型列表，也可手动维护。", "Connect any OpenAI Chat Completions or Anthropic Messages compatible endpoint; fetch the model list automatically or maintain it by hand.")}</p>
        {draft.customProviders.length ? (
          <div className="settings-custom-provider-list">
            {draft.customProviders.map((provider) => (
              <div key={provider.id} className="settings-custom-provider-row">
                <div className="settings-custom-provider-copy">
                  <strong>{provider.name}{draft.selectedModel.providerId === provider.id ? <span className="settings-chip">{t("当前默认", "Default")}</span> : null}</strong>
                  <span>{provider.baseUrl} · {provider.api === "anthropic-messages" ? "Anthropic Messages" : "OpenAI Completions"} · {t(`${provider.models.length} 个模型`, `${provider.models.length} models`)}{view.hasApiKeys[provider.id] === true ? t(" · Key 已设置", " · key set") : t(" · 未设置 Key", " · no key set")}</span>
                </div>
                <div className="settings-custom-provider-actions">
                  <button type="button" className="settings-button" onClick={(event) => openEditDialog(event.currentTarget, provider.id)} aria-label={t(`编辑自定义供应商 ${provider.name}`, `Edit custom provider ${provider.name}`)}>{t("编辑", "Edit")}</button>
                  <button type="button" className="settings-button danger" onClick={() => requestDeleteProvider(provider.id)} aria-label={t(`删除自定义供应商 ${provider.name}`, `Delete custom provider ${provider.name}`)}>{t("删除", "Remove")}</button>
                </div>
                {confirmDelete === provider.id ? (
                  <div
                    className="settings-confirm"
                    role="group"
                    aria-labelledby="settings-delete-provider-title"
                    onKeyDown={(event) => {
                      // Consume Escape so the settings surface behind does not close with the dialog.
                      if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        event.stopPropagation();
                        setConfirmDelete(null);
                        (event.currentTarget as HTMLDivElement).closest(".settings-custom-provider-row")?.querySelector<HTMLElement>(".settings-custom-provider-actions .danger")?.focus({ preventScroll: true });
                      }
                    }}
                  >
                    <p id="settings-delete-provider-title"><strong>{t(`确定删除「${provider.name}」？`, `Delete “${provider.name}”?`)}</strong><br />{t("其 API Key 会一并删除；正在运行的任务不受影响，但历史对话将无法继续使用该供应商的模型。此操作无法撤销。", "Its API key is deleted with it. Running tasks are not affected, but past chats can no longer use this provider's models. This cannot be undone.")}</p>
                    <div className="settings-confirm-actions">
                      <button ref={cancelDeleteRef} type="button" className="settings-button" onClick={() => setConfirmDelete(null)}>{t("取消", "Cancel")}</button>
                      <button type="button" className="settings-button danger-filled" onClick={() => void deleteProvider(provider.id)}>{t("确认删除", "Delete")}</button>
                    </div>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : <p className="setting-description">{t("还没有自定义供应商。", "No custom providers yet.")}</p>}
        {providerNotice ? <p className="settings-notice error" role="alert">{providerNotice}</p> : null}
      </div>

      {dialog ? (
        <CustomProviderDialog
          provider={dialog.mode === "edit" ? draft.customProviders.find((provider) => provider.id === dialog.providerId) ?? null : null}
          hasKey={dialog.mode === "edit" ? view.hasApiKeys[dialog.providerId] === true : false}
          openerLabel={dialog.mode === "edit" ? t("编辑自定义供应商", "Edit custom provider") : t("添加自定义供应商", "Add a custom provider")}
          returnFocusRef={dialogRefReturn}
          onDiscover={(request: DiscoverModelsRequest) => window.piBrowser.settings.discoverModels(request)}
          onCancel={closeDialog}
          onSave={saveDialog}
        />
      ) : null}
    </section>
  );
}
