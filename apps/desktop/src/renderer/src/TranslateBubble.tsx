import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { TRANSLATION_LANGUAGES, parseTranslationExplanation, translationLanguageName, translationLanguageLabel, type TranslationHoverKey, type TranslationLanguage, type TranslationOverlayAction, type TranslationOverlayState, type TranslationSource } from "../../shared/translation";
import { SettingsSelect, type SettingsSelectOption } from "./SettingsSelect";
import { t } from "./ui-text";

const languages = TRANSLATION_LANGUAGES.map((value) => ({ value, label: translationLanguageLabel(value) }));
const nativeLanguages = TRANSLATION_LANGUAGES.map((value) => ({ value, label: translationLanguageLabel(value, true) }));
export const translationHoverKeys = ["Control", "Alt", "Shift", "Backquote"] as const;

function languageOptions(value: TranslationSource, nativeFirst: boolean): readonly SettingsSelectOption<TranslationLanguage>[] {
  const options = nativeFirst ? nativeLanguages : languages;
  if (value === "auto" || options.some((option) => option.value === value)) return options;
  return [...options, { value, label: translationLanguageLabel(value, nativeFirst) }];
}

export function translationHoverKeyName(key: TranslationHoverKey): string {
  const mac = navigator.platform.startsWith("Mac");
  return { Control: "Ctrl", Alt: mac ? "Option" : "Alt", Shift: "Shift", Backquote: "Backtick", Meta: mac ? "⌘" : "Meta" }[key];
}

export function TranslationIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M2.5 5.5h11m-5.5-3v3m3.3 0c-.8 4.6-3.7 7.8-8 9.8m2-7.5c.9 2.4 2.7 4.4 5 5.8m2.7 7L17.5 10l4.5 10.6m-7.8-3.2h6.5" />
  </svg>;
}

export function TranslationActionIcon({ kind }: { kind: "arrow" | "swap" | "close" | "copy" | "settings" | "sound" | "retry" | "plus" | "trash" | "globe" | "selection" | "spark" }) {
  const paths = { arrow: "M4 12h15m-5-5 5 5-5 5", swap: "M7 10h14l-4-4m0 8H3l4 4", close: "m6 6 12 12M18 6 6 18", copy: "M8 8h12v12H8zM16 4H4v12", settings: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm0-5 2 2 3-.2.9 2.8 2.6 1.6-.5 3 .5 2.8-2.6 1.7-.9 2.8-3-.2-2 2-2-2-3 .2-.9-2.8-2.6-1.7.5-2.8-.5-3 2.6-1.6.9-2.8 3 .2Z", sound: "M3 9v6h4l5 4V5L7 9H3Zm13-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14", retry: "M20 8a8 8 0 1 0 .5 7M20 4v5h-5", plus: "M12 5v14M5 12h14", trash: "M4 7h16m-2 0-1 13H7L6 7m3 0V4h6v3m-5 4v5m4-5v5", globe: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM3 12h18m-9-9c4 4 4 14 0 18-4-4-4-14 0-18", selection: "M4 4h16M8 8h8m-4-4v15m-8 1h4m8 0h4", spark: "M12 3c1 5 4 8 9 9-5 1-8 4-9 9-1-5-4-8-9-9 5-1 8-4 9-9Z" };
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[kind]} /></svg>;
}

export function TranslationSelect<V extends string>({ label, title, value, options, onChange, align, className, disabled }: {
  label: string; title?: string; value: V; options: readonly SettingsSelectOption<V>[]; onChange(value: V): void;
  align?: "left" | "right"; className?: string; disabled?: boolean;
}) {
  const id = useId();
  return <SettingsSelect id={id} label={label} menuTitle={title} options={options} value={value} onChange={onChange}
    align={align} className={`translation-select ${className ?? ""}`} disabled={disabled} />;
}

export function SourceLanguageSelect({ value, detected, nativeFirst = false, onChange }: {
  value: TranslationSource; detected?: TranslationLanguage | null; nativeFirst?: boolean; onChange(value: TranslationSource): void;
}) {
  const auto = t("自动检测", "Auto detect");
  const label = t("来源语言", "Source language");
  const autoOption: SettingsSelectOption<TranslationSource> = { value: "auto", label: auto };
  if (detected && nativeFirst) autoOption.label = `${auto} / ${translationLanguageName(detected)}`;
  else if (detected) {
    autoOption.label = translationLanguageLabel(detected);
    autoOption.tag = "auto";
  }
  const options = [autoOption, ...languageOptions(value, nativeFirst)];
  return <TranslationSelect label={label} title={nativeFirst ? undefined : label} value={value} options={options} onChange={onChange} align="left" className="translation-language-select" />;
}

export function TargetLanguageSelect({ value, onChange, nativeFirst = false, nativeControl = false }: {
  value: TranslationLanguage; onChange(value: TranslationLanguage): void; nativeFirst?: boolean; nativeControl?: boolean;
}) {
  const label = t("目标语言", "Target language");
  const options = languageOptions(value, nativeFirst);
  if (nativeControl) return <select aria-label={label} value={value} onChange={(event) => onChange(event.currentTarget.value as TranslationLanguage)}>
    {options.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
  </select>;
  return <TranslationSelect label={label} title={nativeFirst ? undefined : label} options={options} value={value} onChange={onChange} className="translation-language-select" />;
}

export function TranslationSwitch({ label, checked, onChange, children }: { label: string; checked: boolean; onChange(value: boolean): void; children?: ReactNode }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className="translation-toggle" onClick={() => onChange(!checked)}><span />{children}</button>;
}

type OverlayAction = (kind: TranslationOverlayAction, value?: string | boolean) => Promise<boolean>;

export function TranslateBubble() {
  const bubble = window.piBrowserTranslateBubble;
  if (!bubble) throw new Error("missing translate bubble bridge");
  const [state, setState] = useState<TranslationOverlayState | null>(null);
  const [error, setError] = useState<{ token: number; text: string } | null>(null);
  const card = useRef<HTMLElement>(null);

  useEffect(() => {
    const off = bubble.onState(setState);
    bubble.ready();
    return off;
  }, [bubble]);

  const token = state?.token;
  const kind = state?.kind;
  useLayoutEffect(() => {
    const node = card.current;
    if (!node || token === undefined) return;
    const resize = () => bubble.resize(token, node.offsetWidth, node.offsetHeight);
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    resize();
    if (kind === "page" || (kind === "selection-card" && document.hasFocus())) node.focus({ preventScroll: true });
    return () => observer.disconnect();
  }, [token, kind, bubble]);

  if (!state) return null;
  const act: OverlayAction = (action, value) => {
    setError(null);
    return bubble.action(state.token, action, value).then(() => true, () => {
      setError({ token: state.token, text: t("操作失败，请重试", "The action failed. Try again.") });
      return false;
    });
  };
  if (state.kind === "selection-tool") {
    return <SelectionTool key={state.token} measure={(node) => { card.current = node; }} act={act} error={error?.token === state.token ? error.text : undefined} />;
  }
  return <section ref={card} tabIndex={-1} role="dialog" className={`translate-bubble ${state.kind === "page" ? "translation-popup" : "translation-selection-card"}`}
    onKeyDown={(event) => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
      event.preventDefault();
      act("close");
    }}
    aria-label={state.kind === "page" ? t("网页翻译", "Page translation") : t("划词翻译", "Selection translation")}>
    {state.kind === "page" ? <PagePanel state={state} act={act} /> :
      <SelectionCard key={state.token} state={state} act={act} move={(x, y) => bubble.move(state.token, x, y)} />}
    {error?.token === state.token ? <p className="translation-error" role="alert">{error.text}</p> : null}
  </section>;
}

function SelectionTool({ measure, act, error }: { measure(node: HTMLDivElement | null): void; act: OverlayAction; error?: string }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (menuOpen) menu.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [menuOpen]);
  return <div ref={measure} className={`translation-selection-float${menuOpen ? " menu-open" : ""}`} onKeyDown={(event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    if (!menuOpen) void act("close");
    else { setMenuOpen(false); trigger.current?.focus({ preventScroll: true }); }
  }}>
    <div className="translation-selection-tool">
      <button type="button" aria-label={t("翻译", "Translate")} title={t("翻译", "Translate")} onClick={() => act("selection")}><TranslationIcon /></button>
    </div>
    <button type="button" ref={trigger} className="translation-selection-options" aria-expanded={menuOpen} aria-controls={menuOpen ? menuId : undefined}
      aria-label={t("关闭", "Close")} title={t("关闭", "Close")} onClick={() => setMenuOpen(!menuOpen)}><TranslationActionIcon kind="close" /></button>
    {menuOpen ? <div id={menuId} ref={menu} className="translation-selection-menu" role="group" aria-label={t("禁用选择工具栏", "Disable the selection toolbar")}>
      <button type="button" onClick={() => act("disable-selection-toolbar", "site")}>{t("在此网站禁用", "Disable on this site")}</button>
      <button type="button" onClick={() => act("disable-selection-toolbar", "all")}>{t("在所有网站禁用", "Disable on all sites")}</button>
      {error ? <p className="translation-error" role="alert">{error}</p> : null}
    </div> : null}
  </div>;
}

export const translationDisplayChoices = [
  { value: "bilingual", label: t("双语对照", "Bilingual") },
  { value: "translation-only", label: t("仅显示翻译", "Translation only") },
] as const;

function PagePanel({ state, act }: { state: Extract<TranslationOverlayState, { kind: "page" }>; act: OverlayAction }) {
  const { options, canTranslatePage, pending, job, detected, hasHover, hover, hoverKey, autoTranslate, siteRule, hasSite } = state;
  const hoverOptions = (hoverKey === "Meta" ? [...translationHoverKeys, "Meta" as const] : translationHoverKeys).map((value) => ({
    value, label: t(`鼠标悬停 + ${translationHoverKeyName(value)} 来翻译段落`, `Hover + ${translationHoverKeyName(value)} to translate a paragraph`),
  }));
  const translating = job?.phase === "extracting" || job?.phase === "translating";
  const translated = translating || job?.phase === "translated" || hasHover;
  const sameLanguage = options.source !== "auto" && options.source === options.target;
  // A page that cannot be translated says so instead of offering a button that does nothing, and a
  // pending navigation holds the command back: the document on screen is about to be replaced.
  const unavailable = !canTranslatePage && siteRule !== "disabled";
  const siteDisabled = siteRule === "disabled";
  const loading = pending && !unavailable && !siteDisabled;
  const disabled = siteRule === "disabled" || unavailable || loading || (sameLanguage && !translated);
  const hasProgress = job && (translating || job.done > 0) && job.phase !== "failed";
  return <>
    <div className="translation-language-pair translation-popup-row">
      <SourceLanguageSelect value={options.source} detected={detected} onChange={(value) => act("source", value)} />
      <TranslationActionIcon kind="arrow" />
      <TargetLanguageSelect value={options.target} onChange={(value) => act("target", value)} />
    </div>
    <div className="translation-popup-row">
      <span>{t("翻译模式", "Translation mode")}</span>
      <TranslationSelect label={t("翻译模式", "Translation mode")} value={options.display} options={translationDisplayChoices} onChange={(value) => act("display", value)} />
    </div>
    <div className="translation-popup-row translation-command-row">
      <button type="button" className="translation-primary" disabled={disabled} onClick={() => act(job?.phase === "failed" ? "retry" : translated ? "restore" : "start")}>
        {job?.phase === "failed" ? t("重试", "Try again") : translated ? t("显示原文", "Show original") : t("翻译", "Translate")}
      </button>
    </div>
    {hasProgress ? <div className="translation-popup-row translation-progress-row">
      <p className="translation-status" role="status">
        {translating && job.done === 0 ? t("正在翻译…", "Translating…") : t(`已翻译 ${job.done} 段`, `${job.done} paragraphs translated`)}
      </p>
    </div> : null}
    {job?.phase === "failed" || unavailable || loading || siteDisabled || (sameLanguage && !translated) ? <div className="translation-popup-row translation-message-row">
      {job?.phase === "failed" ? <p role="alert" className="translation-error">{job.error}</p> : null}
      {unavailable ? <p className="translation-status" role="status">{t("当前页面不支持整页翻译", "Page translation is unavailable here")}</p> : null}
      {loading ? <p className="translation-status" role="status">{t("页面即将跳转，新页面打开后可翻译", "This page is navigating. You can translate the new page once it opens.")}</p> : null}
      {siteDisabled ? <p className="translation-status" role="status">{t("此站点已设为完全禁用翻译", "Translation is disabled for this site")}</p> : null}
      {sameLanguage && !translated ? <p className="translation-status" role="status">{t("来源语言和目标语言相同", "Source and target languages are the same")}</p> : null}
    </div> : null}
    <div className="translation-popup-row">
      <span>{t("自动翻译", "Auto translate")}</span>
      <TranslationSwitch label={t("自动翻译", "Auto translate")} checked={autoTranslate} onChange={(value) => act("auto-translate", value)} />
    </div>
    <div className="translation-popup-row translation-hover-row">
      <TranslationSelect label={t("悬停翻译修饰键", "Hover translation key")} value={hoverKey} options={hoverOptions} onChange={(value) => act("hover-key", value)} align="left" />
      <TranslationSwitch label={t("启用悬停翻译", "Enable hover translation")} checked={hover} onChange={(value) => act("hover", value)} />
    </div>
    <div className="translation-popup-row translation-site-row">
      <span>{t("站点规则", "Site rule")}</span>
      <TranslationSelect label={t("站点规则", "Site rule")} value={siteRule} disabled={!hasSite} onChange={(value) => act("site-rule", value)} options={[
        { value: "default", label: t("默认", "Default") },
        { value: "always", label: t("总是自动翻译", "Always auto translate") },
        { value: "never", label: t("永不自动翻译", "Never auto translate") },
        { value: "disabled", label: t("完全禁用翻译", "Disable translation entirely") },
      ]} />
    </div>
    <footer className="translation-popup-row translation-panel-footer">
      <button type="button" onClick={() => act("quick-translate")}><TranslationIcon />{t("快速翻译", "Quick translate")}</button>
      <button type="button" onClick={() => act("translation")}><TranslationActionIcon kind="settings" />{t("选项", "Options")}</button>
    </footer>
  </>;
}
function SelectionCard({ state, act, move }: { state: Extract<TranslationOverlayState, { kind: "selection-card" }>; act: OverlayAction; move(x: number, y: number): void }) {
  const [copied, setCopied] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const drag = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => () => window.speechSynthesis?.cancel(), []);
  const translated = state.phase === "translated";
  const view = state.view;
  const output = state.view === "context" && translated ? parseTranslationExplanation(state.translation) : null;
  const setView = (mode: "translation" | "context") => { setCopied(false); void act("selection-view", mode); };
  const moveCard = (event: PointerEvent<HTMLElement>) => {
    if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const { screenX: x, screenY: y } = event;
    move(x - drag.current.x, y - drag.current.y);
    drag.current = { x, y };
  };
  const read = () => {
    const speech = window.speechSynthesis;
    if (!speech) return;
    speech.cancel();
    if (speaking) { setSpeaking(false); return; }
    const utterance = new SpeechSynthesisUtterance(state.text);
    if (state.sourceLanguage) utterance.lang = state.sourceLanguage;
    utterance.onend = utterance.onerror = () => setSpeaking(false);
    setSpeaking(true);
    speech.speak(utterance);
  };
  return <>
    <header className="translation-selection-header" onPointerDown={(event) => {
      if (event.button !== 0 || (event.target as Element).closest("button")) return;
      drag.current = { x: event.screenX, y: event.screenY };
      event.currentTarget.setPointerCapture(event.pointerId);
    }} onPointerMove={moveCard} onLostPointerCapture={() => { drag.current = null; }}>
      <strong>{t("翻译", "Translation")}</strong>
      <button type="button" className="translation-close" aria-label={t("关闭", "Close")} onClick={() => act("close")}><TranslationActionIcon kind="close" /></button>
    </header>
    <div className="translation-selection-content">
      <div className="translation-selection-tabs">
        <div role="tablist" aria-label={t("划词结果", "Selection result")} onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === "Home" ? "translation" : event.key === "End" ? "context" : view === "translation" ? "context" : "translation";
          setView(next);
          event.currentTarget.querySelector<HTMLButtonElement>(`[data-view="${next}"]`)?.focus();
        }}>
          <button type="button" role="tab" data-view="translation" aria-selected={view === "translation"} tabIndex={view === "translation" ? 0 : -1} onClick={() => setView("translation")}>{t("译文", "Translation")}</button>
          <button type="button" role="tab" data-view="context" aria-selected={view === "context"} tabIndex={view === "context" ? 0 : -1} onClick={() => setView("context")}>{t("语境解释", "Context")}</button>
        </div>
        <button type="button" disabled={state.phase === "translating"} onClick={() => { setCopied(false); void act("retry"); }}><TranslationActionIcon kind="retry" />{t("重新生成", "Regenerate")}</button>
      </div>
      <div className="translation-selection-audio">
        <button type="button" onClick={read}><TranslationActionIcon kind="sound" />{speaking ? t("停止朗读", "Stop reading") : t("朗读原文", "Read source aloud")}</button>
      </div>
      <div className="translation-selection-output" dir="auto" role="tabpanel">
        {state.phase === "translating" && (!state.translation || view === "context") ? <p role="status">{t("正在加载…", "Loading…")}</p> :
          state.phase === "failed" ? <p role="alert" className="translation-error">{state.error}</p> :
          output ? <div className="translation-explanation" lang={state.target}>
            <p>{output.translation}</p>
            <div><strong>{t("在这里的意思", "Meaning here")}</strong><p>{output.meaning}</p></div>
            {output.notes.length ? <div><strong>{t("值得注意", "Notes")}</strong><ul>{output.notes.map((note, index) => <li key={index}>{note}</li>)}</ul></div> : null}
          </div> : <p lang={state.target}>{state.translation}</p>}
      </div>
    </div>
    <footer className="translation-selection-footer">
      <TargetLanguageSelect nativeControl nativeFirst value={state.target} onChange={(value) => { setCopied(false); void act("target", value); }} />
      <button type="button" disabled={!translated} onClick={() => { void act("copy").then((ok) => { if (ok) setCopied(true); }); }}><TranslationActionIcon kind="copy" />{copied ? t("已复制", "Copied") : t("复制译文", "Copy translation")}</button>
    </footer>
  </>;
}
