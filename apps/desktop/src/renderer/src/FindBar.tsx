import { t } from "./ui-text";
import { MOD_KEY, SHIFT_MOD_KEY } from "./platform";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FindResult } from "../../shared/ipc";
import { PanelIcon } from "./PanelIcon";

// Find in page bar (matrix E2): Enter steps forward, Shift-Enter backward, Esc closes.
// Menu ⌘G / ⇧⌘G use the same query; composition never submits or closes the bar.
export function FindBar({ top, onClose }: { top: number; onClose(): void }) {
  const [text, setText] = useState("");
  const [result, setResult] = useState<FindResult | null>(null);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const query = useRef("");
  const request = useRef(0);

  const search = useCallback((value: string, forward: boolean) => {
    const current = ++request.current;
    query.current = value;
    setError("");
    const operation = value ? window.piBrowser.tabs.find(value, forward) : window.piBrowser.tabs.stopFind();
    void operation.catch(() => {
      if (current === request.current) {
        setResult(null);
        setError(value ? t("查找失败，请按 Enter 重试。", "Find failed. Press Enter to try again.") : t("清除查找失败，请重试或关闭查找栏。", "Find could not be cleared. Try again or close the find bar."));
      }
    });
  }, []);

  useEffect(() => {
    input.current?.focus();
    const off = window.piBrowser.tabs.onFindResult((next) => {
      if (query.current && !composing.current) setResult(next);
    });
    const invalidate = () => { request.current++; query.current = ""; };
    return () => {
      invalidate();
      off();
      void window.piBrowser.tabs.stopFind().catch(() => { /* The closed bar no longer owns a status surface. */ });
    };
  }, []);

  const step = useCallback((forward: boolean) => {
    if (text && !composing.current) search(text, forward);
  }, [text, search]);

  useEffect(() => window.piBrowser.shell.onFindStep(step), [step]);

  return (
    <div
      className="findbar"
      style={{ top }}
      role="search"
      aria-label={t("页内查找", "Find in page")}
      onKeyDown={(event) => {
        if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <label className="search-pill">
        <PanelIcon name="search" />
        <input
          ref={input}
          value={text}
          aria-label={t("页内查找", "Find in page")}
          aria-describedby="findbar-status"
          placeholder={t("页内查找", "Find in page")}
          spellCheck={false}
          onCompositionStart={() => {
            composing.current = true;
            request.current++;
            query.current = "";
            setResult(null);
            setError("");
          }}
          onCompositionEnd={(event) => {
            composing.current = false;
            const value = event.currentTarget.value;
            setText(value);
            search(value, true);
          }}
          onChange={(event) => {
            const value = event.target.value;
            setText(value);
            // React may emit a final change after compositionend; do not search twice.
            if (!composing.current && value === query.current) return;
            setResult(null);
            if (!composing.current) search(value, true);
          }}
          onKeyDown={(event) => {
            if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              step(!event.shiftKey);
            }
          }}
        />
      </label>
      <span id="findbar-status" className="findbar-count" role="status" aria-live="polite" aria-atomic="true">
        {error || (text ? result ? result.matches === 0 ? t("无匹配", "No matches") : `${result.activeMatch}/${result.matches}` : t("查找中…", "Finding…") : t("输入要查找的文字", "Enter text to find"))}
      </span>
      <button className="nav" aria-label={t("上一个匹配", "Previous match")} title={t(`上一个匹配（Shift+Enter / ${SHIFT_MOD_KEY}G）`, `Previous match (Shift+Enter / ${SHIFT_MOD_KEY}G)`)} onClick={() => step(false)} disabled={!text}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 14 6-6 6 6" /></svg>
      </button>
      <button className="nav" aria-label={t("下一个匹配", "Next match")} title={t(`下一个匹配（Enter / ${MOD_KEY}G）`, `Next match (Enter / ${MOD_KEY}G)`)} onClick={() => step(true)} disabled={!text}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 10 6 6 6-6" /></svg>
      </button>
      <button className="nav" aria-label={t("关闭查找", "Close find")} title={t("关闭查找（Esc）", "Close find (Esc)")} onClick={onClose}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </button>
    </div>
  );
}
