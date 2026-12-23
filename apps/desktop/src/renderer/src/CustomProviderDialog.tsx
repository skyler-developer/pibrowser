import { t } from "./ui-text";
import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { CustomApi, CustomAuthStyle, CustomModelConfig, CustomProviderConfig, DiscoverModelsRequest, DiscoverModelsResult } from "../../shared/ipc";

import { PROVIDER_PRESETS } from "./provider-presets";
import { SettingsSelect } from "./SettingsSelect";

/** What the dialog hands back on save; the id is assigned by the parent (add) or kept (edit). */
export type CustomProviderDraft = {
  name: string;
  baseUrl: string;
  api: CustomApi;
  authStyle?: CustomAuthStyle;
  models: CustomModelConfig[];
  /** Key typed in the dialog; empty means "leave the stored key alone". */
  key: string;
};

const DEFAULT_CONTEXT_WINDOW = "128000";
const DEFAULT_MAX_TOKENS = "16384";

/** Parses a positive-integer field; "" keeps the provider default (agent-core applies 128000/16384). */
function optionalPositiveInteger(text: string): number | undefined | "invalid" {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 1 || value > 100_000_000) return "invalid";
  return value;
}

function validHttpUrl(text: string): { ok: true; url: URL } | { ok: false } {
  try {
    const url = new URL(text);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return { ok: false };
    return { ok: true, url };
  } catch {
    return { ok: false };
  }
}

type DiscoverState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ok"; count: number }
  | { status: "failed"; tone: "unsupported" | "error"; message: string };

/** Add/edit modal for a custom provider (ExecPlan §5.1): base fields, explicit model-list fetch with
 * manual fallback, and per-model advanced metadata. Discover is the only network action and it is
 * always user-initiated here. */
export function CustomProviderDialog({ provider, hasKey, openerLabel, onDiscover, onCancel, onSave, returnFocusRef }: {
  /** null = create a new provider. */
  provider: CustomProviderConfig | null;
  /** Whether this provider has a stored key (edit mode hint); the saved key itself never returns. */
  hasKey: boolean;
  /** Shown in the dialog title, e.g. 添加自定义供应商 / 编辑自定义供应商. */
  openerLabel: string;
  onDiscover: (request: DiscoverModelsRequest) => Promise<DiscoverModelsResult>;
  onCancel: () => void;
  onSave: (draft: CustomProviderDraft) => void;
  /** Focus returns here after close (the button that opened the dialog). */
  returnFocusRef: React.RefObject<HTMLElement | null>;
}) {
  const [name, setName] = useState(provider?.name ?? "");
  const [api, setApi] = useState<CustomApi>(provider?.api ?? "openai-completions");
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
  const [authStyle, setAuthStyle] = useState<CustomAuthStyle>(provider?.authStyle ?? "x-api-key");
  const [key, setKey] = useState("");
  const [keyVisible, setKeyVisible] = useState(false);
  // Form-local model rows; number fields stay strings so "empty = default" survives editing.
  const [models, setModels] = useState<Array<CustomModelConfig & { contextWindowText?: string; maxTokensText?: string; inputKind: "text" | "text-image" }>>(
    () => (provider?.models ?? []).map((model) => ({
      ...model,
      input: model.input ?? ["text"],
      contextWindowText: model.contextWindow === undefined ? "" : String(model.contextWindow),
      maxTokensText: model.maxTokens === undefined ? "" : String(model.maxTokens),
      inputKind: (model.input ?? ["text"]).includes("image") ? "text-image" : "text",
    })),
  );
  const [discover, setDiscover] = useState<DiscoverState>({ status: "idle" });
  const [error, setError] = useState("");
  const dialogRef = useRef<HTMLDivElement>(null);

  /** Preset prefill only applies when creating; edit mode keeps the stored fields untouched. */
  const applyPreset = (presetId: string) => {
    const preset = PROVIDER_PRESETS.find((candidate) => candidate.id === presetId);
    if (!preset) return;
    setName(preset.name);
    setApi(preset.api);
    setBaseUrl(preset.baseUrl);
    setAuthStyle(preset.authStyle ?? "x-api-key");
    setModels(preset.models.map((id) => ({ id, inputKind: "text" as const, input: ["text"], contextWindowText: "", maxTokensText: "" })));
    setDiscover({ status: "idle" });
    setError("");
  };

  const trimmedName = name.trim();
  const trimmedBaseUrl = baseUrl.trim();

  useEffect(() => {
    // Initial focus on the first field; closing returns focus to the opener (the parent ref).
    const first = dialogRef.current?.querySelector<HTMLElement>("input, button");
    first?.focus({ preventScroll: true });
  }, []);

  useEffect(() => () => { returnFocusRef.current?.focus({ preventScroll: true }); }, [returnFocusRef]);

  const onDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      // Consume Escape so the settings surface behind does not also close.
      event.stopPropagation();
      onCancel();
    } else if (event.key === "Tab") {
      // Focus trap: the dialog is modal while open.
      const focusables = dialogRef.current?.querySelectorAll<HTMLElement>("button:not([disabled]), input, select, textarea, summary");
      if (!focusables || focusables.length === 0) return;
      const list = [...focusables].filter((element) => element.offsetParent !== null);
      const first = list[0]!;
      const last = list[list.length - 1]!;
      const activeElement = document.activeElement;
      if (event.shiftKey && (activeElement === first || !dialogRef.current?.contains(activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (activeElement === last || !dialogRef.current?.contains(activeElement))) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  const updateModel = (index: number, patch: Partial<typeof models[number]>) => {
    setModels((current) => current.map((model, i) => i === index ? { ...model, ...patch } : model));
  };

  const addModel = () => {
    setModels((current) => [...current, { id: "", inputKind: "text", input: ["text"], contextWindowText: "", maxTokensText: "" }]);
    setDiscover((state) => state.status === "ok" ? { status: "idle" } : state);
    requestAnimationFrame(() => {
      const rows = dialogRef.current?.querySelectorAll<HTMLInputElement>(".custom-model-id");
      rows?.[rows.length - 1]?.focus({ preventScroll: true });
    });
  };

  const removeModel = (index: number) => {
    setModels((current) => current.filter((_, i) => i !== index));
    setDiscover((state) => state.status === "ok" ? { status: "idle" } : state);
  };

  const fetchModels = async () => {
    setError("");
    if (!trimmedName) { setError(t("请先填写显示名称。", "Enter a display name first.")); return; }
    if (!validHttpUrl(trimmedBaseUrl).ok) { setError(t("Base URL 必须是 http(s) 地址，且不能包含用户名密码。", "The base URL must be an http(s) address without a username or password.")); return; }
    setDiscover({ status: "loading" });
    let result: DiscoverModelsResult;
    try {
      result = await onDiscover({
        api,
        baseUrl: trimmedBaseUrl,
        ...(key.trim() ? { apiKey: key.trim() } : {}),
        // With no newly typed key, the main process may reuse this saved provider's key only when
        // the endpoint and auth style still match the persisted configuration.
        ...(provider ? { providerId: provider.id } : {}),
        ...(api === "anthropic-messages" ? { authStyle } : {}),
      });
    } catch {
      setDiscover({ status: "failed", tone: "error", message: t("请求无法发出，请检查地址后重试。", "The request could not be sent. Check the address and try again.") });
      return;
    }
    if (result.status === "ok") {
      // Keep user-typed metadata for ids that still exist; new ids arrive as bare models.
      const previous = new Map(models.map((model) => [model.id, model]));
      setModels(result.models.map((id) => previous.get(id) ? { ...previous.get(id)!, id } : { id, inputKind: "text", input: ["text"], contextWindowText: "", maxTokensText: "" }));
      setDiscover({ status: "ok", count: result.models.length });
    } else {
      // Failure keeps the current list and inputs untouched; manual editing stays a first-class path.
      setDiscover({ status: "failed", tone: result.status === "unsupported" ? "unsupported" : "error", message: result.message });
    }
  };

  const save = () => {
    setError("");
    if (!trimmedName) { setError(t("请填写显示名称。", "Enter a display name.")); return; }
    if (trimmedName.length > 64) { setError(t("显示名称过长（最多 64 个字符）。", "The display name is too long (64 characters at most).")); return; }
    if (!trimmedBaseUrl) { setError(t("请填写 Base URL。", "Enter a base URL.")); return; }
    if (!validHttpUrl(trimmedBaseUrl).ok) { setError(t("Base URL 必须是 http(s) 地址，且不能包含用户名密码。", "The base URL must be an http(s) address without a username or password.")); return; }
    const seen = new Set<string>();
    const parsedModels: CustomModelConfig[] = [];
    for (const [index, model] of models.entries()) {
      const id = model.id.trim();
      if (!id) { setError(t(`第 ${index + 1} 个模型缺少模型 ID。`, `Model ${index + 1} has no model ID.`)); return; }
      if (id.length > 256) { setError(t(`第 ${index + 1} 个模型的 ID 过长。`, `Model ${index + 1} has an ID that is too long.`)); return; }
      if (seen.has(id)) { setError(t(`模型 ID 重复：${id}。`, `Duplicate model ID: ${id}.`)); return; }
      seen.add(id);
      const contextWindow = optionalPositiveInteger(model.contextWindowText ?? "");
      const maxTokens = optionalPositiveInteger(model.maxTokensText ?? "");
      if (contextWindow === "invalid" || maxTokens === "invalid") { setError(t(`模型 ${id} 的上下文窗口与最大输出必须是正整数。`, `The context window and max output of model ${id} must be positive integers.`)); return; }
      const trimmedModelName = model.name?.trim();
      parsedModels.push({
        id,
        ...(trimmedModelName ? { name: trimmedModelName } : {}),
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        ...(maxTokens !== undefined ? { maxTokens } : {}),
        input: model.inputKind === "text-image" ? ["text", "image"] : ["text"],
      });
    }
    if (parsedModels.length === 0) { setError(t("请至少添加一个模型：获取模型列表或手动添加。", "Add at least one model: fetch the model list or add one manually.")); return; }
    onSave({
      name: trimmedName,
      baseUrl: trimmedBaseUrl,
      api,
      // Only anthropic-messages distinguishes header styles; openai-completions always uses Bearer.
      ...(api === "anthropic-messages" ? { authStyle } : {}),
      models: parsedModels,
      key: key.trim(),
    });
  };

  const discoverText = useMemo(() => {
    switch (discover.status) {
      case "idle": return "";
      case "loading": return t("正在获取模型列表…", "Fetching model list…");
      case "ok": return t(`已获取 ${discover.count} 个模型（仅代表列表获取成功，未验证模型请求）。`, `Fetched ${discover.count} models (the list was fetched; model requests were not verified).`);
      case "failed":
        return discover.tone === "unsupported"
          ? t(`该端点不支持自动获取模型列表（${discover.message}）。可手动添加模型。`, `This endpoint does not support fetching the model list (${discover.message}). Add models manually.`)
          : t(`获取模型列表失败：${discover.message}。当前列表已保留，可重试或手动添加。`, `Fetching the model list failed: ${discover.message}. The current list is kept; try again or add models manually.`);
    }
  }, [discover]);

  return (
    <div className="settings-modal-backdrop">
      <div
        className="settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="custom-provider-dialog-title"
        ref={dialogRef}
        onKeyDown={onDialogKeyDown}
      >
        <div className="settings-modal-head">
          <h4 id="custom-provider-dialog-title">{openerLabel}</h4>
          <button type="button" className="nav settings-close" aria-label={t("取消并关闭", "Cancel and close")} onClick={onCancel}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </div>
        <div className="settings-modal-body" data-select-scroll>
          {provider === null ? (
            <div className="settings-field">
              <label htmlFor="custom-provider-preset">{t("从预设选择", "Choose from presets")}</label>
              <SettingsSelect
                id="custom-provider-preset"
                value=""
                options={[
                  { value: "", label: t("选择供应商预设（可选）", "Choose a provider preset (optional)") },
                  ...PROVIDER_PRESETS.map((preset) => ({ value: preset.id, label: preset.name })),
                ]}
                onChange={applyPreset}
              />
              <p className="settings-field-hint">{t("选择后自动填入名称、地址与常见模型，仍可修改；填入地址后也可用「获取模型列表」覆盖为该端点当前提供的模型。", "Fills in the name, address and common models, which you can still change. Once an address is filled in, “Fetch model list” replaces them with the models the endpoint currently offers.")}</p>
            </div>
          ) : null}
          <div className="settings-field">
            <label htmlFor="custom-provider-name">{t("显示名称", "Display name")}</label>
            <input id="custom-provider-name" type="text" value={name} autoComplete="off" spellCheck={false} onChange={(event) => setName(event.target.value)} placeholder={t("例如 本地 Ollama", "For example, Local Ollama")} />
          </div>
          <div className="settings-field">
            <label htmlFor="custom-provider-api">{t("API 格式", "API format")}</label>
            <SettingsSelect
              id="custom-provider-api"
              value={api}
              options={[
                { value: "openai-completions", label: "OpenAI Chat Completions" },
                { value: "anthropic-messages", label: "Anthropic Messages" },
              ]}
              onChange={(next) => setApi(next)}
            />
            <p className="settings-field-hint">{api === "openai-completions" ? t("请求使用 Authorization: Bearer 头（如有 Key）。", "Requests use the Authorization: Bearer header (if a key is set).") : t("默认使用 x-api-key 头；部分网关需要 Bearer，可在高级选项中切换。", "Uses the x-api-key header by default; some gateways need Bearer, which you can switch to in the advanced options.")}</p>
          </div>
          <div className="settings-field">
            <label htmlFor="custom-provider-base-url">Base URL</label>
            <input id="custom-provider-base-url" type="url" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="http://127.0.0.1:11434/v1" />
            <p className="settings-field-hint">{t("模型请求直接发往该地址，允许本地端点，不经过项目服务器。", "Model requests go straight to this address; local endpoints are allowed and no project server is involved.")}</p>
          </div>
          <div className="settings-field">
            <label htmlFor="custom-provider-key">{t("API Key（可选）", "API key (optional)")}</label>
            <div className="settings-secret-field">
              <input
                id="custom-provider-key"
                type={keyVisible ? "text" : "password"}
                autoComplete="off"
                value={key}
                onChange={(event) => setKey(event.target.value)}
                placeholder={provider && hasKey ? t("已保存，输入新 Key 以替换", "Saved; enter a new key to replace it") : t("本地端点可不填", "Optional for local endpoints")}
              />
              <button type="button" className="settings-icon-button" aria-label={keyVisible ? t("隐藏 API Key", "Hide API key") : t("显示 API Key", "Show API key")} aria-pressed={keyVisible} onClick={() => setKeyVisible((visible) => !visible)}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  {keyVisible
                    ? <><path d="m4 4 16 16M10 6.2c.6-.1 1.3-.2 2-.2 6 0 9.5 6 9.5 6a17 17 0 0 1-2.2 2.8M6.2 7.3A16 16 0 0 0 2.5 12s3.5 6 9.5 6c1.4 0 2.6-.3 3.7-.8M9.8 9.8a3 3 0 0 0 4.4 4.4" /></>
                    : <><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" /><circle cx="12" cy="12" r="2.5" /></>}
                </svg>
              </button>
            </div>
            <p className="settings-field-hint">{provider ? t("保存配置后，此处填写的新 Key 才会替换已保存的 Key；留空表示不修改。获取模型列表会使用此处填写的 Key。", "The key entered here replaces the saved one only after you save; leave it empty to keep the saved key. Fetching the model list uses the key entered here.") : t("保存配置时会一并加密保存此处填写的 Key；本地端点可不填。获取模型列表会使用此处填写的 Key。", "The key entered here is encrypted and saved with the configuration; it is optional for local endpoints. Fetching the model list uses the key entered here.")}</p>
          </div>

          {api === "anthropic-messages" ? (
            <div className="settings-field">
              <label htmlFor="custom-provider-auth">{t("鉴权方式（高级）", "Authentication (advanced)")}</label>
              <SettingsSelect
                id="custom-provider-auth"
                value={authStyle}
                options={[
                  { value: "x-api-key", label: t("x-api-key（默认）", "x-api-key (default)") },
                  { value: "bearer", label: "Authorization: Bearer" },
                ]}
                onChange={(next) => setAuthStyle(next)}
              />
            </div>
          ) : null}

          <div className="settings-field">
            <div className="settings-field-heading">
              <label>{t(`模型（${models.length} 个）`, `Models (${models.length})`)}</label>
              <div className="custom-model-actions">
                <button type="button" className="settings-button" onClick={() => void fetchModels()} disabled={discover.status === "loading"}>
                  {discover.status === "loading" ? t("获取中…", "Fetching…") : t("获取模型列表", "Fetch model list")}
                </button>
                <button type="button" className="settings-button" onClick={addModel}>{t("手动添加模型", "Add a model manually")}</button>
              </div>
            </div>
            {discoverText ? <p className={`settings-status-line${discover.status === "failed" && discover.tone === "error" ? " error" : ""}`} role="status">{discoverText}</p> : null}
            <div className="custom-model-list">
              {models.length ? models.map((model, index) => (
                <div key={index} className="custom-model-row">
                  <div className="custom-model-row-line">
                    <input
                      className="custom-model-id"
                      type="text"
                      autoComplete="off"
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck={false}
                      value={model.id}
                      onChange={(event) => updateModel(index, { id: event.target.value })}
                      placeholder={t("模型 ID，例如 gpt-4o 或 claude-sonnet-4", "Model ID, for example gpt-4o or claude-sonnet-4")}
                      aria-label={t(`模型 ${index + 1} 的 ID`, `Model ${index + 1} ID`)}
                    />
                    <button type="button" className="settings-button danger" onClick={() => removeModel(index)} aria-label={t(`删除模型 ${index + 1}`, `Remove model ${index + 1}`)}>{t("删除", "Remove")}</button>
                  </div>
                  <details className="custom-model-advanced">
                    <summary>{t("高级（名称、上下文窗口、输出上限、输入模态）", "Advanced (name, context window, output limit, input modalities)")}</summary>
                    <div className="custom-model-advanced-grid">
                      <div className="settings-field">
                        <label htmlFor={`custom-model-${index}-name`}>{t("显示名称", "Display name")}</label>
                        <input id={`custom-model-${index}-name`} type="text" value={model.name ?? ""} autoComplete="off" spellCheck={false} onChange={(event) => updateModel(index, { name: event.target.value })} placeholder={model.id || t("与模型 ID 相同", "Same as the model ID")} />
                      </div>
                      <div className="settings-field">
                        <label htmlFor={`custom-model-${index}-context`}>{t("上下文窗口", "Context window")}</label>
                        <input id={`custom-model-${index}-context`} type="number" min={1} step={1} value={model.contextWindowText ?? ""} onChange={(event) => updateModel(index, { contextWindowText: event.target.value })} placeholder={DEFAULT_CONTEXT_WINDOW} />
                      </div>
                      <div className="settings-field">
                        <label htmlFor={`custom-model-${index}-max-tokens`}>{t("最大输出 tokens", "Max output tokens")}</label>
                        <input id={`custom-model-${index}-max-tokens`} type="number" min={1} step={1} value={model.maxTokensText ?? ""} onChange={(event) => updateModel(index, { maxTokensText: event.target.value })} placeholder={DEFAULT_MAX_TOKENS} />
                      </div>
                      <div className="settings-field">
                        <label htmlFor={`custom-model-${index}-input`}>{t("输入模态", "Input modalities")}</label>
                        <SettingsSelect
                          id={`custom-model-${index}-input`}
                          value={model.inputKind}
                          options={[
                            { value: "text", label: t("文本", "Text") },
                            { value: "text-image", label: t("文本与图像", "Text and images") },
                          ]}
                          onChange={(inputKind) => updateModel(index, { inputKind })}
                        />
                      </div>
                    </div>
                  </details>
                </div>
              )) : <p className="settings-status-line">{t("还没有模型。点击「获取模型列表」，或手动添加。", "No models yet. Click “Fetch model list” or add one manually.")}</p>}
            </div>
          </div>
          {error ? <p className="settings-modal-error" role="alert">{error}</p> : null}
        </div>
        <div className="settings-modal-foot">
          <button type="button" className="settings-button" onClick={onCancel}>{t("取消", "Cancel")}</button>
          <button type="button" className="settings-button primary" onClick={save}>{t("保存供应商", "Save provider")}</button>
        </div>
      </div>
    </div>
  );
}
