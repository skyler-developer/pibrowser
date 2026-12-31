import { useCallback, useEffect, useRef, useState } from "react";
import { SETTINGS_CHANGED_ELSEWHERE, type BackendInfo, type BackendModel } from "../../shared/ipc";
import { SettingRow } from "./SettingRow";
import { SettingsSelect } from "./SettingsSelect";
import { t } from "./ui-text";

// Settings → AI 与 Agent → Agent 后端 (ADR 0040): which brain answers the panel's next message, and
// what the probe found on this computer. This row is the only place that picks a backend — the
// panel's composer carries no Agent control. Connecting is an explicit action, so nothing is probed
// until this row is on screen, and nothing here installs a CLI or writes another agent's
// configuration.

/** The built-in pi backend; every other value is a provider id from the registry. */
const BUILTIN_BACKEND = "";

/** A backend the next message can actually run on: installed, new enough and signed in. */
function usableBackend(backend: BackendInfo): boolean {
  return backend.available && backend.versionSupported !== false && backend.authenticated !== false;
}

/** Why a backend is unusable, in the UI language; the provider reports a reason, not a sentence. */
function backendReason(backend: BackendInfo): string {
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

function stateText(backend: BackendInfo): string {
  if (usableBackend(backend)) return t("可用", "Available");
  return backendReason(backend);
}

/** The stored choice: the built-in agent (empty id) or a local CLI, plus the model that CLI runs. */
type BackendSelection = { id: string; model: string };

export function BackendSettings({ visible = true }: {
  /** The settings tab is on screen; showing it checks the installed CLIs again, unless a probe
   * started earlier is still running — that one answers for this showing too. */
  visible?: boolean;
}) {
  const [backends, setBackends] = useState<BackendInfo[] | null>(null);
  /** A probe is in flight and the row should say so; raised by the button and by showing the tab. */
  const [busy, setBusy] = useState(visible);
  /** The probe failed; the list on screen is an older one. */
  const [error, setError] = useState("");
  /** Reading or writing the stored choice failed; the choice itself is unchanged. */
  const [ioError, setIoError] = useState("");
  const [notice, setNotice] = useState("");
  const [selection, setSelection] = useState<BackendSelection | null>(null);
  const [models, setModels] = useState<{ backendId: string; models: BackendModel[] } | null>(null);
  const mounted = useRef(true);
  const probeRequest = useRef(0);
  const settingsRequest = useRef(0);
  const probing = useRef(false);
  /** How many click saves are in flight; nothing else may write the choice meanwhile. */
  const writing = useRef(0);
  const backendsRef = useRef<BackendInfo[] | null>(null);
  const selectionRef = useRef<BackendSelection | null>(null);
  /** Bumped by every change of the choice, here or in another window. */
  const changeSeq = useRef(0);
  /** The changeSeq the list on screen was probed for; an older list decides nothing. */
  const probedFor = useRef(-1);
  const fallbackTried = useRef<string | null>(null);
  /** A fallback write that failed is not retried on its own: a save that keeps failing would
   * otherwise re-probe and re-write in a loop. A click or a freshly shown row tries again. */
  const fallbackFailed = useRef<string | null>(null);
  const settleRef = useRef<() => void>(() => {});

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  /** Probes the installed CLIs and, with the stored choice, decides whether that choice can stay. */
  const load = useCallback(() => {
    const id = ++probeRequest.current;
    // Stamped with the choice as it stood when the probe was issued: a change that lands while it
    // runs (another window picking a backend) is not something this list can answer for.
    const issuedAt = changeSeq.current;
    probing.current = true;
    void window.piBrowser.agent.backends().then((list) => {
      if (!mounted.current || id !== probeRequest.current) return;
      probing.current = false;
      backendsRef.current = list;
      probedFor.current = issuedAt;
      fallbackTried.current = null;
      setBackends(list);
      setBusy(false);
      setError("");
      settleRef.current();
    }).catch(() => {
      if (!mounted.current || id !== probeRequest.current) return;
      probing.current = false;
      setBusy(false);
      setError(t("检测本地 Agent 失败，请重试。", "Could not check the local agents. Try again."));
    });
  }, []);

  /** Reads the stored choice; the disk is the truth, also when another window changed it. */
  const refreshSelection = useCallback(() => {
    const id = ++settingsRequest.current;
    void window.piBrowser.settings.get().then((view) => {
      if (!mounted.current || id !== settingsRequest.current) return;
      const next = { id: view.agentBackend, model: view.agentBackendModel };
      const previous = selectionRef.current;
      // The first read is not a change: the list on screen was probed for whatever was stored all
      // along. Only a choice that really moved — here or in another window — outdates the probe.
      const changed = previous !== null && (previous.id !== next.id || previous.model !== next.model);
      selectionRef.current = next;
      setSelection(next);
      setIoError("");
      if (changed) changeSeq.current++;
      settleRef.current();
    }).catch(() => {
      if (!mounted.current || id !== settingsRequest.current) return;
      setIoError(t("读取 Agent 后端设置失败，请重试。", "The agent backend setting could not be read. Try again."));
    });
  }, []);

  // A backend that stopped being usable (uninstalled, signed out, downgraded) must not be the brain
  // of the next message: this row is where the probe runs, so it is where the choice falls back to
  // the built-in agent, and it says so. Probe and stored choice arrive in either order, so whichever
  // lands last runs this — but only on a list probed for the choice as it stands now. A list that
  // was issued for an older choice proves nothing for the one on disk now (another window may have
  // re-probed and picked this very backend in between), so that case re-probes first instead of
  // writing the choice back.
  function settle() {
    const list = backendsRef.current;
    const current = selectionRef.current;
    if (!list || !current?.id || writing.current > 0) return;
    const selected = list.find((backend) => backend.id === current.id);
    if (selected && usableBackend(selected)) return;
    if (probedFor.current !== changeSeq.current) {
      if (!probing.current) {
        setBusy(true);
        load();
      }
      return;
    }
    if (fallbackTried.current === current.id || fallbackFailed.current === current.id) return;
    fallbackTried.current = current.id;
    const name = selected?.displayName ?? current.id;
    // Shown at once, like a click: the row's own write then reads back as no change, so the notice
    // below cannot be mistaken for someone else's decision.
    const issuedAt = ++changeSeq.current;
    const next = { id: BUILTIN_BACKEND, model: "" };
    selectionRef.current = next;
    setSelection(next);
    // The save names the backend it decided about: one another window changed since is refused
    // instead of overwritten.
    void window.piBrowser.settings.save({ agentBackend: BUILTIN_BACKEND, agentBackendModel: "" }, { agentBackend: current.id })
      .then(() => {
        if (!mounted.current) return;
        if (changeSeq.current !== issuedAt) {
          // A newer decision owns the row; show what is actually stored.
          refreshSelection();
          return;
        }
        setNotice(t(`${name} 当前不可用，已切回内置 Agent。`, `${name} is unavailable now; switched back to the built-in agent.`));
      })
      .catch((error: unknown) => {
        if (!mounted.current) return;
        fallbackFailed.current = current.id;
        // Another window saved first: that decision stands and the row shows it, without an error.
        if (!String((error as Error)?.message ?? error).includes(SETTINGS_CHANGED_ELSEWHERE)) {
          setIoError(t("保存 Agent 后端设置失败，请重试。", "The agent backend setting could not be saved. Try again."));
        }
        refreshSelection();
      });
  }

  useEffect(() => { settleRef.current = settle; });

  // Probing is an explicit action (ADR 0040 decision 7): the CLIs are checked when this row comes on
  // screen and again whenever the settings tab is shown, not by every window that opens. The
  // "checking" flag follows the tab during render; the effect below only starts the probe.
  const [shown, setShown] = useState(visible);
  if (visible !== shown) {
    setShown(visible);
    setBusy(visible);
  }
  useEffect(() => {
    fallbackFailed.current = null;
    if (!visible || probing.current) return;
    load();
  }, [visible, load]);

  useEffect(() => {
    const reads = settingsRequest;
    const off = window.piBrowser.settings.onChanged(refreshSelection);
    refreshSelection();
    return () => { ++reads.current; off(); };
  }, [refreshSelection]);

  const choose = useCallback((id: string, model: string) => {
    const next = { id, model };
    fallbackFailed.current = null;
    // The click is the decision: it shows at once, and a settings read or a fallback write that was
    // already in flight cannot take it back. The list it was made from is the evidence for it; a
    // probe that was already running was issued for the choice before this one, so the row
    // re-probes once rather than deciding on that older list.
    ++settingsRequest.current;
    changeSeq.current++;
    probedFor.current = changeSeq.current;
    selectionRef.current = next;
    setSelection(next);
    setNotice("");
    setError("");
    setIoError("");
    writing.current += 1;
    // A model belongs to the backend it was picked for, so a backend change always clears it.
    void window.piBrowser.settings.save({ agentBackend: id, agentBackendModel: model })
      .then(() => {
        writing.current -= 1;
        if (!mounted.current) return;
        refreshSelection();
        settleRef.current();
      })
      .catch(() => {
        writing.current -= 1;
        if (!mounted.current) return;
        setIoError(t("保存 Agent 后端设置失败，请重试。", "The agent backend setting could not be saved. Try again."));
        // Show what is actually stored, not what was clicked.
        refreshSelection();
      });
  }, [refreshSelection]);

  // The model list belongs to one backend: a list answered for another one is never shown here.
  useEffect(() => {
    const backendId = selection?.id;
    if (!backendId) return;
    let current = true;
    void window.piBrowser.agent.backendModels(backendId).then((list) => {
      if (current) setModels({ backendId, models: list });
    }).catch(() => {
      // Discovery failing leaves the backend's own default in place; there is nothing to offer.
      if (current) setModels({ backendId, models: [] });
    });
    return () => { current = false; };
  }, [selection?.id]);

  const selected = selection?.id ? backends?.find((backend) => backend.id === selection.id) : undefined;
  const modelOptions = models && models.backendId === selection?.id && models.models.length
    ? [
      { value: "", label: t("默认", "Default"), description: t("由该 Agent 自行决定", "Left to that agent") },
      // A saved model this CLI no longer reports stays visible as itself, so the row never shows
      // 「默认」 while another model is what the next message would run with.
      ...(selection?.model && !models.models.some((model) => model.id === selection.model)
        ? [{ value: selection.model, label: selection.model }]
        : []),
      ...models.models.map((model) => ({ value: model.id, label: model.name ?? model.id })),
    ]
    : null;

  return (
    <SettingRow
      id="settings-agent-backends"
      title={t("Agent 后端", "Agent backends")}
      description={t("面板会话可以改由本地已装的 Codex、Claude Code 等 Agent CLI 担任大脑：它们自带模型、工具与账号，PI 浏览器只提供浏览器上下文与执行面。在这里选择由谁回答面板里的下一条消息，切换只影响之后发送的消息；用量计入你自己的账号。PI 浏览器不会安装这些 CLI，也不会改写它们的配置。", "A panel conversation can be answered by a local agent CLI such as Codex or Claude Code: it brings its own models, tools and account, while PI Browser only provides browser context and the execution surface. Choose here which agent answers the panel's next message; a change only affects messages you send afterwards, and usage counts against your own account. PI Browser never installs these CLIs or changes their configuration.")}
      stacked
    >
      <div className="settings-agent-backends" id="settings-agent-backends">
        <div className="settings-backend-options" role="group" aria-labelledby="settings-agent-backends-label" aria-describedby="settings-agent-backends-description">
          <label className="settings-backend-option">
            <input
              type="radio"
              name="settings-agent-backend"
              value={BUILTIN_BACKEND}
              checked={selection !== null && selection.id === BUILTIN_BACKEND}
              disabled={selection === null}
              onChange={() => choose(BUILTIN_BACKEND, "")}
            />
            <span><strong>{t("PI 浏览器", "PI Browser")}</strong>{" · "}{t("内置 Agent，使用上方选定的模型", "The built-in agent, using the model chosen above")}</span>
          </label>
          {backends?.map((backend) => (
            <div className="settings-backend-entry" key={backend.id}>
              <label className="settings-backend-option">
                <input
                  type="radio"
                  name="settings-agent-backend"
                  value={backend.id}
                  checked={selection?.id === backend.id}
                  disabled={selection === null || !usableBackend(backend)}
                  aria-describedby={backend.path || backend.detail ? `settings-agent-backend-${backend.id}-detail` : undefined}
                  onChange={() => choose(backend.id, "")}
                />
                <span>
                  <strong>{backend.displayName}</strong>
                  {" · "}
                  {stateText(backend)}
                  {backend.version ? ` · ${backend.version}` : ""}
                </span>
              </label>
              {backend.path || backend.detail ? (
                <div className="settings-backend-detail" id={`settings-agent-backend-${backend.id}-detail`}>
                  {backend.path ? <p className="settings-status-line">{t("可执行文件：", "Command: ")}<code>{backend.path}</code></p> : null}
                  {backend.detail ? <p className="settings-status-line">{backend.detail}</p> : null}
                </div>
              ) : null}
            </div>
          ))}
        </div>
        {!backends?.length && !busy && !error ? <p className="settings-status-line">{t("没有检测到本地 Agent CLI。", "No local agent CLI was found.")}</p> : null}
        {busy ? <p className="settings-status-line" role="status">{t("正在检测本地 Agent…", "Checking local agents…")}</p> : null}
        {selected ? <p className="settings-status-line">{t(`用量计入你自己的 ${selected.displayName} 账号。`, `Usage counts against your own ${selected.displayName} account.`)}</p> : null}
        {modelOptions && selection ? (
          <div className="settings-backend-model">
            <label id="settings-agent-backend-model-label" htmlFor="settings-agent-backend-model">{t(`${selected?.displayName ?? selection.id} 的模型`, `Model for ${selected?.displayName ?? selection.id}`)}</label>
            <SettingsSelect
              id="settings-agent-backend-model"
              labelled
              disabled={!selected || !usableBackend(selected)}
              value={selection.model}
              options={modelOptions}
              onChange={(model) => choose(selection.id, model)}
            />
          </div>
        ) : null}
        {error ? <p className="settings-status-line error" role="alert">{error}</p> : null}
        {ioError ? <p className="settings-status-line error" role="alert">{ioError}</p> : null}
        {notice ? <p className="settings-status-line" role="status">{notice}</p> : null}
        <button
          className="settings-button"
          disabled={busy}
          onClick={() => { setBusy(true); setError(""); setNotice(""); fallbackFailed.current = null; load(); }}
        >
          {busy ? t("正在检测…", "Checking…") : t("重新检测", "Check again")}
        </button>
      </div>
    </SettingRow>
  );
}
