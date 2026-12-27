import { useCallback, useEffect, useRef, useState } from "react";
import type { BackendInfo } from "../../shared/ipc";
import { backendReason, usableBackend } from "./BackendSwitcher";
import { SettingRow } from "./SettingRow";
import { t } from "./ui-text";

// Settings → AI 与 Agent → Agent 后端 (ADR 0040 decision 7): what the probe found on this computer.
// Connecting is an explicit action, so this row only reports and re-checks; the panel's switcher
// picks the backend of the next message. Nothing here installs a CLI or writes another agent's
// configuration.

function stateText(backend: BackendInfo): string {
  if (usableBackend(backend)) return t("可用", "Available");
  return backendReason(backend);
}

export function BackendSettings() {
  const [backends, setBackends] = useState<BackendInfo[] | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  const request = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(() => {
    const id = ++request.current;
    void window.piBrowser.agent.backends().then((list) => {
      if (!mounted.current || id !== request.current) return;
      setBackends(list);
      setBusy(false);
      setError("");
    }).catch(() => {
      if (!mounted.current || id !== request.current) return;
      setBusy(false);
      setError(t("检测本机 Agent 失败，请重试。", "Could not check the local agents. Try again."));
    });
  }, []);

  useEffect(() => { load(); }, [load]);

  return (
    <SettingRow
      id="settings-agent-backends"
      title={t("Agent 后端", "Agent backends")}
      description={t("面板会话可以改由本机已装的 Codex、Claude Code 等 Agent CLI 担任大脑：它们自带模型、工具与账号，PI 浏览器只提供浏览器上下文与执行面。检测到可用后端后，可在面板输入框右下角切换；用量计入你自己的账号。PI 浏览器不会安装这些 CLI，也不会改写它们的配置。", "A panel conversation can be answered by a local agent CLI such as Codex or Claude Code: it brings its own models, tools and account, while PI Browser only provides browser context and the execution surface. Once one is available, pick it at the bottom right of the panel's composer; usage counts against your own account. PI Browser never installs these CLIs or changes their configuration.")}
      stacked
    >
      <div className="settings-agent-backends" id="settings-agent-backends" role="group" aria-labelledby="settings-agent-backends-label" aria-describedby="settings-agent-backends-description">
        {backends?.length ? (
          <ul className="settings-backend-list">
            {backends.map((backend) => (
              <li key={backend.id}>
                <p className="settings-status-line">
                  <strong>{backend.displayName}</strong>
                  {" · "}
                  {stateText(backend)}
                  {backend.version ? ` · ${backend.version}` : ""}
                </p>
                {backend.path ? <p className="settings-status-line">{t("可执行文件：", "Command: ")}<code>{backend.path}</code></p> : null}
                {backend.detail ? <p className="settings-status-line">{backend.detail}</p> : null}
              </li>
            ))}
          </ul>
        ) : busy ? (
          <p className="settings-status-line" role="status">{t("正在检测本机 Agent…", "Checking local agents…")}</p>
        ) : error ? null : (
          <p className="settings-status-line">{t("没有检测到本机 Agent CLI。", "No local agent CLI was found.")}</p>
        )}
        {error ? <p className="settings-status-line error" role="alert">{error}</p> : null}
        <button
          className="settings-button"
          disabled={busy}
          onClick={() => { setBusy(true); setError(""); load(); }}
        >
          {busy ? t("正在检测…", "Checking…") : t("重新检测", "Check again")}
        </button>
      </div>
    </SettingRow>
  );
}
