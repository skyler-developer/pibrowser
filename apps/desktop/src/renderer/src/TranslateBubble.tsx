import { t } from "./ui-text";
// The page-translation bubble's card (ExecPlan 2026-12-14 P1): one line of state and one button —
// cancel while a translation runs, show the original text once it is done, retry once it failed.
// The main process owns the view and its placement (main/translate-bubble.ts); this component only
// renders what the state says, keeps the card accessible (a status region and a real button), and
// reports the size the card needs so the view covers only what it paints.

import { useEffect, useRef, useState } from "react";
import type { TranslateState } from "../../shared/ipc";

export function TranslateBubble() {
  const bubble = window.piBrowserTranslateBubble;
  if (!bubble) throw new Error("missing translate bubble bridge");
  const [state, setState] = useState<TranslateState | null>(null);
  const card = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const offState = bubble.onState((next) => setState(next));
    bubble.ready();
    return offState;
    // The handlers close over refs only; the bridge is fixed for the view's lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Report the card's size after each state change, so the view matches what the card paints.
  useEffect(() => {
    const node = card.current;
    if (node && state) bubble.resize(node.offsetWidth, node.offsetHeight);
  }, [state, bubble]);

  if (!state) return null;
  const translating = state.phase === "extracting" || state.phase === "translating";
  const line =
    translating
      ? state.total > 0 ? t(`正在翻译…已翻译 ${state.done}/${state.total} 段`, `Translating… ${state.done}/${state.total} paragraphs`) : t("正在翻译…", "Translating…")
      : state.phase === "translated"
        ? t(`翻译完成，共 ${state.done} 段`, `Translation finished, ${state.done} paragraphs`)
        : t(`翻译失败：${state.error ?? "未知错误"}`, `Translation failed: ${state.error ?? "unknown error"}`);
  return (
    <div className="translate-bubble" ref={card}>
      {/* The status line is what a screen reader announces; the button below it stays reachable. */}
      <p role="status">{line}</p>
      {translating
        ? <div className="row"><button type="button" onClick={() => bubble.action("cancel")}>{t("取消", "Cancel")}</button></div>
        : state.phase === "translated"
          ? <div className="row"><button type="button" className="primary" onClick={() => bubble.action("restore")}>{t("显示原文", "Show original")}</button></div>
          : <div className="row"><button type="button" className="primary" onClick={() => bubble.action("retry")}>{t("重试", "Try again")}</button></div>}
    </div>
  );
}
