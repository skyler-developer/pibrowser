import { t } from "./ui-text";
// The panel's Agent backend switcher (ADR 0040): which brain answers the next message — PI 浏览器's
// own pi session or a local Agent CLI the user connected (Codex, Claude Code, …). Only backends the
// probe found usable are offered as rows; an unusable one is named in the menu's note with its
// reason, never as a pickable row. The control shares the model switcher's quiet panel styling.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BackendInfo, BackendModel } from "../../shared/ipc";
import modelIconsUrl from "./assets/model-icons.svg?no-inline";
import productLogo from "./assets/product-logo.png";
import { modelIconId } from "./ModelSwitcher";
import { SearchableSelect, type SearchableOption } from "./SearchableSelect";

/** The built-in pi backend; every other value is a provider id from the registry. */
export const BUILTIN_BACKEND = "";

/** How long a probe stays fresh; opening the menu after that re-checks the installed CLIs. */
const PROBE_STALE_MS = 10_000;

/** Provider ids whose brand icon ships in the model sprite; anything else uses the generic one. */
const BACKEND_ICONS: ReadonlyMap<string, string> = new Map([
  ["codex", "openai"],
  ["claude", "claude"],
  ["claude-code", "claude"],
  ["dsh", "deepseek"],
  ["deepseek-harness", "deepseek"],
]);

/** A backend the next message can actually run on: installed, new enough and signed in. */
export function usableBackend(backend: BackendInfo): boolean {
  return backend.available && backend.versionSupported !== false && backend.authenticated !== false;
}

/** Why a backend is unusable, in the UI language; the provider reports a reason, not a sentence. */
export function backendReason(backend: BackendInfo): string {
  switch (backend.reason) {
    case "missing":
      return t("未安装", "Not installed");
    case "unreadable":
      return t("无法读取版本", "Could not read its version");
    case "too-old":
      return backend.requiredVersion
        ? t(`版本过低（需要 ${backend.requiredVersion} 或更新）`, `Too old (needs ${backend.requiredVersion} or newer)`)
        : t("版本过低", "Too old");
    case "signed-out":
      return t("尚未登录，请先在终端完成登录", "Not signed in; sign in to it in a terminal first");
    default:
      return t("不可用", "Unavailable");
  }
}

export function BackendSwitcher({ id, value, onChange, disabled, disabledReason, onOpenSettings, onError }: {
  /** Stable id for the trigger and its menu. */
  id: string;
  /** The built-in backend, or a provider id. */
  value: string;
  onChange: (backendId: string) => void;
  disabled: boolean;
  /** Why the trigger is disabled; the running-task reason is the default. */
  disabledReason?: string;
  /** Opens the settings tab on the Agent backend section. */
  onOpenSettings: () => void;
  /** Reports probe failures (and clears a report of its own after a successful retry). */
  onError: (message: string) => void;
}) {
  const [backends, setBackends] = useState<BackendInfo[] | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const probedAt = useRef(0);
  const mounted = useRef(true);
  // A probe settles long after the render that started it, so it answers with the selection and
  // the callbacks of the latest render, and a parent re-render never re-runs the probe.
  const latest = useRef({ value, onChange, onError });
  useEffect(() => { latest.current = { value, onChange, onError }; });

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const refresh = useCallback(() => {
    void window.piBrowser.agent.backends().then((list) => {
      if (!mounted.current) return;
      probedAt.current = Date.now();
      setBackends(list);
      setStatus("ready");
      const { value: current, onChange: change, onError: report } = latest.current;
      // A backend that stopped being usable (uninstalled, signed out, downgraded) must not be the
      // brain of the next message: fall back to the built-in one and say so where errors show.
      const selected = list.find((backend) => backend.id === current);
      if (current && !(selected && usableBackend(selected))) {
        change(BUILTIN_BACKEND);
        report(t(`${selected?.displayName ?? current} 当前不可用，已切回内置 Agent。`, `${selected?.displayName ?? current} is unavailable now; switched back to the built-in agent.`));
      }
    }).catch((error: unknown) => {
      if (!mounted.current) return;
      probedAt.current = Date.now();
      setStatus("error");
      const failure = t("读取本机 Agent 后端失败，可在下拉菜单中重试：", "Could not read the local agent backends; retry from the menu: ");
      latest.current.onError(`${failure}${error instanceof Error ? error.message : String(error)}`);
    });
  }, []);

  // Connecting a backend is an explicit action (ADR 0040 decision 7): nothing is probed until the
  // menu is opened, so opening a window does not start the agent process or run the CLIs' probes.
  const onOpen = useCallback(() => {
    if (Date.now() - probedAt.current > PROBE_STALE_MS) refresh();
  }, [refresh]);

  const options = useMemo<SearchableOption[]>(() => {
    const list: SearchableOption[] = [{
      value: BUILTIN_BACKEND,
      label: t("PI 浏览器", "PI Browser"),
      description: t("内置 Agent，使用旁边的模型", "The built-in agent, using the model beside it"),
      keywords: "pi builtin",
      section: t("内置", "Built-in"),
    }];
    for (const backend of backends ?? []) {
      if (!usableBackend(backend)) continue;
      list.push({
        value: backend.id,
        label: backend.displayName,
        ...(backend.path ? { description: backend.path } : {}),
        ...(backend.version ? { meta: backend.version } : {}),
        keywords: backend.id,
        section: t("本机 Agent", "Local agents"),
      });
    }
    return list;
  }, [backends]);

  /** Usage attribution plus every backend that is installed but not usable, with its reason. */
  const note = useMemo(() => {
    if (status !== "ready" || !backends) return undefined;
    const parts: string[] = [];
    const selected = backends.find((backend) => backend.id === value);
    if (selected) parts.push(t(`用量计入你自己的 ${selected.displayName} 账号。`, `Usage counts against your own ${selected.displayName} account.`));
    for (const backend of backends) {
      if (usableBackend(backend)) continue;
      const why = backendReason(backend);
      parts.push(t(`${backend.displayName} 未连接：${why}`, `${backend.displayName} is not connected: ${why}`));
    }
    return parts.length ? parts.join(" ") : undefined;
  }, [backends, status, value]);

  const selected = backends?.find((backend) => backend.id === value);
  const selectedLabel = value ? (selected?.displayName ?? value) : t("PI 浏览器", "PI Browser");
  const reason = disabledReason ?? t("任务运行中，结束后可切换 Agent", "A task is running; you can switch agents once it finishes");

  return (
    <SearchableSelect
      id={id}
      className="model-switcher backend-switcher"
      disabled={disabled}
      disabledReason={`${selectedLabel}\n${reason}`}
      forceUp
      searchable={false}
      listLabel={t("可选 Agent 后端", "Available agent backends")}
      value={value}
      selectedLabel={selectedLabel}
      triggerIcon={value
        ? <img className="model-switcher-icon" src={`${modelIconsUrl}#${BACKEND_ICONS.get(value) ?? "model"}`} alt="" width={16} height={16} draggable={false} />
        : <img className="model-switcher-icon" src={productLogo} alt="" width={16} height={16} draggable={false} />}
      options={options}
      onChange={onChange}
      onOpen={onOpen}
      status={status}
      onRetry={() => { setStatus("loading"); refresh(); }}
      emptyText={t("没有可用的 Agent 后端", "No agent backend is available")}
      loadingText={t("正在检测本机 Agent…", "Checking local agents…")}
      note={note}
      footerActions={[{ label: t("Agent 后端设置…", "Agent backend settings…"), onSelect: onOpenSettings }]}
    />
  );
}

/** The model an external backend runs its next turn with. It renders nothing until the provider
 * reports a model list: a menu without real choices would be a control that does nothing. */
export function BackendModelSwitcher({ id, backendId, value, onChange, disabled, disabledReason }: {
  id: string;
  backendId: string;
  /** The chosen model id, or empty for the backend's own default. */
  value: string;
  onChange: (modelId: string) => void;
  disabled: boolean;
  disabledReason?: string;
}) {
  // Keyed by backend: a list answered for another backend is never shown for this one, and a
  // backend change needs no state reset.
  const [loaded, setLoaded] = useState<{ backendId: string; models: BackendModel[] } | null>(null);

  useEffect(() => {
    let current = true;
    void window.piBrowser.agent.backendModels(backendId).then((list) => {
      if (current) setLoaded({ backendId, models: list });
    }).catch(() => {
      // Discovery failing leaves the backend's own default in place; there is nothing to offer.
      if (current) setLoaded({ backendId, models: [] });
    });
    return () => { current = false; };
  }, [backendId]);

  const models = loaded?.backendId === backendId ? loaded.models : null;

  const options = useMemo<SearchableOption[]>(() => [
    { value: "", label: t("默认", "Default"), description: t("由该 Agent 自行决定", "Left to that agent"), keywords: "default" },
    ...(models ?? []).map((model) => ({ value: model.id, label: model.name ?? model.id, keywords: model.id })),
  ], [models]);

  if (!models?.length) return null;

  const selectedLabel = value ? (models.find((model) => model.id === value)?.name ?? value) : t("默认模型", "Default model");
  const reason = disabledReason ?? t("任务运行中，结束后可切换模型", "A task is running; you can switch models once it finishes");

  return (
    <SearchableSelect
      id={id}
      className="model-switcher backend-model-switcher"
      disabled={disabled}
      disabledReason={`${selectedLabel}\n${reason}`}
      forceUp
      searchable={false}
      listLabel={t("该 Agent 可用的模型", "Models this agent can run")}
      value={value}
      selectedLabel={selectedLabel}
      triggerIcon={<img className="model-switcher-icon" src={`${modelIconsUrl}#${modelIconId({ providerId: backendId, modelId: value || (models[0]?.id ?? "") }, selectedLabel)}`} alt="" width={16} height={16} draggable={false} />}
      options={options}
      onChange={onChange}
      note={t("用于之后发送的消息", "Used for messages you send from now on")}
    />
  );
}
