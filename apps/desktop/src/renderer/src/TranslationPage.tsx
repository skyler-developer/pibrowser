import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useId, type FormEvent, type MouseEvent, type ReactNode } from "react";
import {
  isTranslationShortcut, TRANSLATION_LANGUAGES, TRANSLATION_LIMIT, TRANSLATION_PRESETS, translationLanguageLabel, translationSectionForUrl, translationSectionUrl,
  translationSegments, translationSeparator, type TranslationApi, type TranslationLanguage, type TranslationLanguageList, type TranslationListEdit,
  type TranslationPreferences, type TranslationSection, type TranslationSegment, type TranslationSiteList, type TranslationSource,
} from "../../shared/translation";
import { SourceLanguageSelect, TargetLanguageSelect, TranslationActionIcon, TranslationIcon, TranslationSelect, TranslationSwitch, translationDisplayChoices, translationHoverKeys, translationHoverKeyName } from "./TranslateBubble";
import { t } from "./ui-text";

const TRANSLATE_IDLE_MS = 500;
let nextQuickRequestId = 0;

type Preferences = TranslationPreferences & { defaultTarget: TranslationLanguage };
type EditList = (change: TranslationListEdit) => Promise<boolean>;

function useTranslationPreferences(api: TranslationApi) {
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    let pending: TranslationPreferences | undefined;
    const off = api.onPreferences((next) => {
      pending = next;
      setPreferences((previous) => previous ? { ...previous, ...next } : null);
    });
    void api.preferences().then((value) => {
      if (live) setPreferences({ ...value, ...pending });
    }, () => { if (live) setError(t("无法读取翻译设置", "Could not load translation settings")); });
    return () => { live = false; off(); };
  }, [api]);
  const save = async (operation: () => Promise<TranslationPreferences>) => {
    setError("");
    try { await operation(); return true; } catch {
      setError(t("无法保存翻译设置，请重试", "Could not save translation settings. Try again."));
      return false;
    }
  };
  return { preferences, error, update: (change: Partial<TranslationPreferences>) => save(() => api.updatePreferences(change)),
    edit: (change: TranslationListEdit) => save(() => api.editList(change)) };
}

const sectionLabels: Record<TranslationSection, string> = {
  general: t("通用设置", "General"), automatic: t("自动翻译", "Auto translate"), selection: t("划词翻译", "Selection translation"),
  web: t("翻译网页", "Web page translation"), quick: t("快速翻译", "Quick translate"),
};

export function TranslationPage({ tabId, url, visible, api }: { tabId: string; url: string; visible: boolean; api: TranslationApi }) {
  const { preferences, error, update, edit } = useTranslationPreferences(api);
  const [navigationError, setNavigationError] = useState("");
  const [quickReload, setQuickReload] = useState(0);
  const section = translationSectionForUrl(url) ?? (url.startsWith("pibrowser://quick-translate") ? "quick" : "general");
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => api.onReload((id) => { if (id === tabId) setQuickReload((current) => current + 1); }), [api, tabId]);
  useEffect(() => { body.current?.scrollTo(0, 0); }, [section, quickReload]);
  const navigate = (event: MouseEvent<HTMLAnchorElement>, section: TranslationSection) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setNavigationError("");
    void api.navigate(tabId, section).catch(() => setNavigationError(t("无法打开翻译设置", "Could not open translation settings")));
  };
  const link = (sectionKey: TranslationSection, icon: Parameters<typeof TranslationActionIcon>[0]["kind"]) => <a
    key={sectionKey} href={translationSectionUrl(sectionKey)} aria-current={section === sectionKey ? "page" : undefined} onClick={(event) => navigate(event, sectionKey)}>
    <TranslationActionIcon kind={icon} /><span>{sectionLabels[sectionKey]}</span>
  </a>;
  return <main className="translation-page" hidden={!visible}>
    <nav aria-label={t("翻译功能", "Translation")}>
      <a className="translation-navigation-title" href={translationSectionUrl("general")} onClick={(event) => navigate(event, "general")}>
        <TranslationIcon /><span>{t("翻译", "Translation")}</span>
      </a>
      <div className="translation-nav-group">
        <span>{t("选项", "Options")}</span>
        {link("general", "settings")}{link("automatic", "globe")}{link("selection", "selection")}{link("web", "globe")}
      </div>
      <div className="translation-nav-group">
        <span>{t("更多功能", "More features")}</span>
        {link("quick", "spark")}
      </div>
    </nav>
    <div className="translation-page-body" data-select-scroll ref={body}>
      {error || navigationError ? <p className="translation-error" role="alert">{error || navigationError}</p> : null}
      {preferences ? <>
        {section === "quick" ? <QuickTranslation key={quickReload} tabId={tabId} visible={visible} api={api}
          initialSource={preferences.quickSource} initialTarget={preferences.quickTarget ?? preferences.target ?? preferences.defaultTarget} saveLanguages={update} /> : null}
        {section !== "quick" ? <>
          <header className="translation-page-header"><div><h1>{sectionLabels[section]}</h1></div></header>
          <div className="translation-page-content"><TranslationSettings section={section} preferences={preferences} update={update} edit={edit} api={api} /></div>
        </> : null}
      </> : null}
    </div>
  </main>;
}

function SettingsGroup({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return <section className="translation-settings-group">
    <div><h2>{title}</h2><p>{description}</p></div>
    <div className="translation-settings-controls">{children}</div>
  </section>;
}

function SiteList({ title, description, entries, list, edit, automatic = false }: {
  title: string; description: string; entries: string[]; list: TranslationSiteList; edit: EditList; automatic?: boolean;
}) {
  const [draft, setDraft] = useState("");
  const placeholder = automatic ? t("输入 URL 模式", "Enter a URL pattern") : t("输入网址模式", "Enter a website pattern");
  const add = (event: FormEvent) => {
    event.preventDefault();
    const next = draft.trim();
    if (!next || entries.includes(next) || entries.length >= 100) return;
    void edit({ list, add: true, values: [next] }).then((saved) => { if (saved) setDraft((current) => current === draft ? "" : current); });
  };
  return <SettingsGroup title={title} description={description}>
    <form className="translation-add-site" onSubmit={add}>
      <input aria-label={title} placeholder={placeholder} value={draft} maxLength={253} onChange={(event) => setDraft(event.currentTarget.value)} />
      <button type="submit" aria-label={t("添加网址", "Add website")} disabled={!draft.trim() || entries.length >= 100}><TranslationActionIcon kind="plus" /></button>
    </form>
    <table className="translation-rule-table"><thead><tr><th>{automatic ? t("URL 模式", "URL pattern") : t("网址模式", "Website pattern")}</th><th /></tr></thead>
      <tbody>{entries.map((value) => <tr key={value}><td>{value}</td><td>
        <button type="button" aria-label={t(`移除 ${value}`, `Remove ${value}`)} onClick={() => void edit({ list, add: false, values: [value] })}><TranslationActionIcon kind="trash" /></button>
      </td></tr>)}</tbody>
    </table>
  </SettingsGroup>;
}

function LanguageRuleList({ title, description, values, list, edit }: { title: string; description: string; values: TranslationLanguage[]; list: TranslationLanguageList; edit: EditList }) {
  const placeholder = t("选择语言", "Select languages");
  return <SettingsGroup title={title} description={description}>
    <div className="translation-settings-right translation-language-rule">
      {values.map((language) => <button type="button" key={language} onClick={() => void edit({ list, add: false, values: [language] })}
        aria-label={t(`移除 ${translationLanguageLabel(language, true)}`, `Remove ${translationLanguageLabel(language, true)}`)}>{translationLanguageLabel(language, true)}<TranslationActionIcon kind="close" /></button>)}
      <TranslationSelect<TranslationLanguage | "none"> label={title} value="none" options={[
        { value: "none", label: placeholder }, ...TRANSLATION_LANGUAGES.filter((language) => !values.includes(language)).map((value) => ({ value, label: translationLanguageLabel(value, true) })),
      ]} onChange={(value) => { if (value !== "none") void edit({ list, add: true, values: [value] }); }} />
    </div>
  </SettingsGroup>;
}

const presets = [
  t("无", "None"), t("模糊效果", "Blur"), t("引用", "Quote"), t("弱化", "Muted"),
  t("虚线", "Dashed"), t("边框", "Border"), t("文字颜色", "Text color"), t("背景", "Background"),
];

function ChoiceCards<V extends string>({ label, value, choices, onChange }: { label: string; value: V; choices: readonly { value: V; label: string }[]; onChange(value: V): void }) {
  const id = useId();
  return <div className="translation-choice-cards" role="radiogroup" aria-label={label}>{choices.map((choice) =>
    <label key={choice.value}><span>{choice.label}</span><input type="radio" name={id} checked={choice.value === value} onChange={() => onChange(choice.value)} /></label>
  )}</div>;
}

function NumericPreference({ value, max, step, label, update }: { value: number; max: number; step: number; label: string; update(value: number): void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <input type="number" aria-label={label} value={draft ?? value} min={0} max={max} step={step}
    onChange={(event) => { const text = event.currentTarget.value; setDraft(text); const number = event.currentTarget.valueAsNumber; if (Number.isFinite(number) && number >= 0 && number <= max) update(number); }}
    onBlur={() => setDraft(null)} />;
}

function ShortcutField({ value, update, api }: { value: string; update(value: string): void; api: TranslationApi }) {
  const [recording, setRecording] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const label = t("网页翻译快捷键", "Page translation shortcut");
  useEffect(() => () => api.recordShortcut(false), [api]);
  return <div className="translation-shortcut-field">
    <input readOnly aria-label={label} data-translation-shortcut-recorder value={recording ? "" : value.replace(/(?:Key|Digit)/g, "")}
      placeholder={t("按下按键以录制快捷键", "Press keys to record a shortcut")} onFocus={() => { api.recordShortcut(true); setRecording(true); }}
      onBlur={() => { api.recordShortcut(false); setRecording(false); setInvalid(false); }}
      onKeyDown={(event) => {
        if (event.key === "Tab" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") { event.currentTarget.blur(); return; }
        if (event.key === "Backspace" || event.key === "Delete") { update(""); event.currentTarget.blur(); return; }
        if (["Control", "Meta", "Alt", "Shift"].includes(event.key)) return;
        const keys = [event.metaKey && "Meta", event.ctrlKey && "Control", event.altKey && "Alt", event.shiftKey && "Shift", event.code].filter(Boolean).join("+");
        if (!isTranslationShortcut(keys)) { setInvalid(true); return; }
        update(keys);
        event.currentTarget.blur();
      }} />
    {invalid ? <p role="status">{t("请使用带修饰键的组合键。", "Use a key combination with a modifier.")}</p> : null}
  </div>;
}

function Glossary({ preferences: prefs, update, edit }: { preferences: Preferences; update(value: Partial<TranslationPreferences>): Promise<boolean>; edit: EditList }) {
  const [target, setTarget] = useState(prefs.target ?? prefs.defaultTarget);
  const [term, setTerm] = useState({ source: "", translation: "", note: "" });
  const [bulk, setBulk] = useState<string | null>(null);
  const add = (terms: typeof term[]) => edit({ list: "glossary", add: true, values: terms.map((item) => ({ ...item, target })) });
  return <SettingsGroup title={t("术语表", "Glossary")} description={t("为术语指定固定译名。每条术语只对一种目标语言生效。", "Set a preferred translation for each term and target language.")}>
    <div className="translation-settings-split"><span>{t("启用术语表", "Enable glossary")}</span><TranslationSwitch label={t("启用术语表", "Enable glossary")} checked={prefs.glossaryEnabled} onChange={(value) => void update({ glossaryEnabled: value })} /></div>
    <div className="translation-settings-field"><span>{t("适用的目标语言", "Target language for terms")}</span><TargetLanguageSelect value={target} onChange={setTarget} nativeFirst nativeControl /></div>
    <form className="translation-glossary-form" onSubmit={(event) => { event.preventDefault(); void add([term]).then((saved) => {
      if (saved) setTerm((current) => current === term ? { source: "", translation: "", note: "" } : current);
    }); }}>
      <input placeholder={t("原文术语", "Source term")} aria-label={t("原文术语", "Source term")} value={term.source} maxLength={150} onChange={(event) => setTerm({ ...term, source: event.currentTarget.value })} />
      <input placeholder={t("指定译名", "Preferred translation")} aria-label={t("指定译名", "Preferred translation")} value={term.translation} maxLength={150} onChange={(event) => setTerm({ ...term, translation: event.currentTarget.value })} />
      <input placeholder={t("备注（可选，给翻译模型的说明）", "Notes for the model (optional)")} aria-label={t("备注", "Note")} value={term.note} maxLength={200} onChange={(event) => setTerm({ ...term, note: event.currentTarget.value })} />
      <button type="submit" aria-label={t("添加术语", "Add term")} disabled={!term.source.trim() || !term.translation.trim()}><TranslationActionIcon kind="plus" /></button>
    </form>
    {bulk === null ? <button type="button" className="translation-outline" onClick={() => setBulk("")}>{t("批量添加", "Add in bulk")}</button> :
      <div className="translation-settings-field"><textarea aria-label={t("批量术语", "Terms to add")} value={bulk} maxLength={12_000} placeholder={t("每行一条，原文与译名用制表符或逗号分隔", "One term per line, with source and translation separated by a tab or comma")}
        onChange={(event) => setBulk(event.currentTarget.value)} />
        <div className="translation-settings-split"><button type="button" onClick={() => setBulk(null)}>{t("取消", "Cancel")}</button><button type="button" className="translation-outline" onClick={() => {
          const rows = bulk.split(/\r?\n/).map((line) => line.split(line.includes("\t") ? "\t" : ","));
          void add(rows.map(([source = "", translation = "", note = ""]) => ({ source, translation, note }))).then((saved) => { if (saved) setBulk((current) => current === bulk ? null : current); });
        }}>{t("添加", "Add")}</button></div>
      </div>}
    <table className="translation-rule-table"><thead><tr><th>{t("原文术语", "Source term")}</th><th>{t("指定译名", "Preferred translation")}</th><th>{t("备注", "Note")}</th><th /></tr></thead>
      <tbody>{prefs.glossary.filter((entry) => entry.target === target).map((entry) => <tr key={entry.source}><td>{entry.source}</td><td>{entry.translation}</td><td>{entry.note}</td><td>
        <button type="button" aria-label={t(`移除 ${entry.source}`, `Remove ${entry.source}`)} onClick={() => void edit({ list: "glossary", add: false, values: [entry] })}><TranslationActionIcon kind="trash" /></button>
      </td></tr>)}</tbody>
    </table>
  </SettingsGroup>;
}

function TranslationSettings({ section, preferences: prefs, update, edit, api }: {
  section: Exclude<TranslationSection, "quick">; preferences: Preferences; update(change: Partial<TranslationPreferences>): Promise<boolean>; edit: EditList; api: TranslationApi;
}) {
  const [cacheMessage, setCacheMessage] = useState("");
  const toggle = (title: string, value: boolean, onChange: (value: boolean) => void) => <div className="translation-settings-right"><TranslationSwitch label={title} checked={value} onChange={onChange} /></div>;
  return <div className="translation-settings">
    {section === "general" ? <>
      <SettingsGroup title={t("语言", "Language")} description={t("翻译网页与划词翻译共用的目标语言，面板里修改的是同一项。源语言由网页内容自动判断。", "Web pages and selection translation share the target language set here or in the toolbar. The source is detected automatically.")}>
        <div className="translation-settings-right"><TargetLanguageSelect value={prefs.target ?? prefs.defaultTarget} onChange={(target) => void update({ target })} /></div>
      </SettingsGroup>
      <SiteList title={t("完全禁用翻译的网站", "Sites with translation disabled")} description={t("在这些网站上完全停用翻译，优先级高于自动与手动翻译规则。", "Translation is disabled on these sites regardless of their automatic or manual rules.")}
        entries={prefs.excludedSites} list="excludedSites" edit={edit} />
      <SettingsGroup title={t("清理缓存", "Clear cache")} description={t("清理浏览器中的所有翻译缓存", "Clear all saved translations in this browser")}>
        <div className="translation-settings-right"><span role="status">{cacheMessage}</span><button type="button" className="translation-outline" onClick={() => {
          void api.clearCache().then(() => setCacheMessage(t("缓存已清理", "Cache cleared")), () => setCacheMessage(t("无法清理缓存", "Could not clear the cache")));
        }}>{t("清理缓存", "Clear cache")}</button></div>
      </SettingsGroup>
    </> : null}
    {section === "automatic" ? <>
      <SettingsGroup title={t("自动翻译", "Auto translate")} description={t("自动翻译总开关。关闭后仅在你手动触发时翻译页面，下方的站点与语言规则都不再自动生效。", "When disabled, translation only starts manually. The site and language rules below no longer start it automatically.")}>
        {toggle(t("自动翻译", "Auto translate"), prefs.autoTranslate, (autoTranslate) => void update({ autoTranslate }))}
      </SettingsGroup>
      <SiteList automatic title={t("总是自动翻译的网站", "Always auto translate these sites")} description={t("总是翻译这个网站", "Translate these sites automatically")} entries={prefs.alwaysSites} list="alwaysSites" edit={edit} />
      <SiteList automatic title={t("永不自动翻译的网站", "Never auto translate these sites")} description={t("这些网站永远不会被自动翻译，即使命中语言规则或总是翻译规则。", "These sites never translate automatically, even when a language or always-translate rule matches.")} entries={prefs.neverSites} list="neverSites" edit={edit} />
      <LanguageRuleList title={t("总是自动翻译的语言", "Always auto translate these languages")} description={t("当检测到指定语言时自动翻译页面内容", "Translate the page automatically when these languages are detected")} values={prefs.alwaysLanguages} list="alwaysLanguages" edit={edit} />
      <LanguageRuleList title={t("永不翻译的语言", "Never translate these languages")} description={t("这些语言的网页不会自动翻译，整页翻译时这些语言的段落也保持原文。", "Pages in these languages are not translated automatically and their paragraphs stay in the original.")} values={prefs.neverLanguages} list="neverLanguages" edit={edit} />
    </> : null}
    {section === "selection" ? <>
      <SettingsGroup title={t("启用选择工具栏", "Enable selection toolbar")} description={t("在网页上选择文本时显示工具栏，快速翻译和阅读", "Show the toolbar when you select text on a web page")}>
        {toggle(t("启用选择工具栏", "Enable selection toolbar"), prefs.selectionToolbar, (selectionToolbar) => void update({ selectionToolbar }))}
      </SettingsGroup>
      <SettingsGroup title={t("选中后自动翻译", "Translate on selection")} description={t("选中文本后直接弹出译文，无需再点击工具条图标。输入框内的选区仍只显示工具条。", "Show the translation as soon as you select text. Text fields still show the toolbar first.")}>
        {toggle(t("选中后自动翻译", "Translate on selection"), prefs.automaticSelection, (automaticSelection) => void update({ automaticSelection }))}
      </SettingsGroup>
      <SiteList title={t("选择工具栏禁用网站", "Sites excluded from the selection toolbar")} description={t("配置需要禁用选择工具栏的网站", "Choose the sites that should not show the selection toolbar")}
        entries={prefs.selectionExcludedSites} list="selectionExcludedSites" edit={edit} />
    </> : null}
    {section === "web" ? <>
      <SettingsGroup title={t("翻译模式", "Translation mode")} description={t("选择翻译文本的显示方式：双语对照或仅显示翻译", "Show both the original and translation, or the translation only")}>
        <ChoiceCards label={t("翻译模式", "Translation mode")} choices={translationDisplayChoices} value={prefs.display} onChange={(display) => void update({ display })} />
      </SettingsGroup>
      <SettingsGroup title={t("翻译范围", "Translation scope")} description={t("只翻译正文，或包括导航、侧栏在内的全部内容。", "Translate the main content or include navigation and sidebars.")}>
        <ChoiceCards label={t("翻译范围", "Translation scope")} choices={[{ value: "main", label: t("主要内容", "Main content") }, { value: "all", label: t("所有内容", "All content") }]}
          value={prefs.scope} onChange={(scope) => void update({ scope })} />
      </SettingsGroup>
      <SettingsGroup title={t("网页翻译快捷键", "Page translation shortcut")} description={t("自定义翻译整个网页的快捷键", "Record a keyboard shortcut for page translation")}><ShortcutField api={api} value={prefs.shortcut} update={(shortcut) => void update({ shortcut })} /></SettingsGroup>
      <SettingsGroup title={t("悬停翻译", "Hover translation")} description={t("按住修饰键并把鼠标悬停在段落上，只翻译该段落。", "Hold the modifier while hovering over a paragraph to translate it.")}>
        <div className="translation-settings-split"><span>{t("启用悬停翻译", "Enable hover translation")}</span><TranslationSwitch label={t("启用悬停翻译", "Enable hover translation")} checked={prefs.hover} onChange={(hover) => void update({ hover })} /></div>
        <div className="translation-settings-field"><span>{t("修饰键", "Modifier")}</span><TranslationSelect label={t("悬停翻译修饰键", "Hover translation key")} value={prefs.hoverKey} options={(prefs.hoverKey === "Meta" ? [...translationHoverKeys, "Meta" as const] : translationHoverKeys).map((value) => ({ value, label: translationHoverKeyName(value) }))} onChange={(hoverKey) => void update({ hoverKey })} /></div>
      </SettingsGroup>
      <Glossary preferences={prefs} update={update} edit={edit} />
      <h2 className="translation-settings-advanced">{t("高级设置", "Advanced settings")}</h2>
      <SettingsGroup title={t("最小段落长度", "Minimum paragraph length")} description={t("单词数（中文、日文按字数）少于该值的段落不翻译，用于保留短的界面标签、菜单项与专有名词。0 表示不过滤。", "Skip paragraphs below this count to preserve short labels, menu items and proper nouns. Chinese and Japanese use character counts. Set 0 to translate all lengths.")}>
        <div className="translation-settings-right"><NumericPreference label={t("最小段落长度", "Minimum paragraph length")} value={prefs.minimumLength} max={200} step={1} update={(minimumLength) => void update({ minimumLength })} /></div>
      </SettingsGroup>
      <SettingsGroup title={t("预翻译范围", "Pretranslation range")} description={t("控制视口下方多少内容会被预先翻译，以节省 API 费用", "Choose how far below the viewport to translate ahead")}>
        <div className="translation-settings-split"><span>{t("预加载距离（像素）", "Preload distance (pixels)")}</span><NumericPreference label={t("预加载距离（像素）", "Preload distance (pixels)")} value={prefs.preloadDistance} max={5000} step={100} update={(preloadDistance) => void update({ preloadDistance })} /></div>
        <div className="translation-settings-split"><span>{t("可见度阈值", "Visibility threshold")}</span><NumericPreference label={t("可见度阈值", "Visibility threshold")} value={prefs.visibilityThreshold} max={1} step={0.1} update={(visibilityThreshold) => void update({ visibilityThreshold })} /></div>
      </SettingsGroup>
      <SettingsGroup title={t("翻译显示样式", "Translation styling")} description={t("设置样式以区分翻译结果和原文", "Style the translation to distinguish it from the original")}>
        <div className="translation-settings-split"><span>{t("使用自定义 CSS 样式", "Use custom CSS")}</span><TranslationSwitch label={t("使用自定义 CSS 样式", "Use custom CSS")} checked={prefs.customStyle} onChange={(customStyle) => void update({ customStyle })} /></div>
        {prefs.customStyle ? <textarea aria-label={t("自定义 CSS 样式", "Custom CSS")} placeholder="font-style: italic;" value={prefs.styleText} maxLength={2000} onChange={(event) => void update({ styleText: event.currentTarget.value })} /> : null}
        <div className="translation-settings-field"><span>{t("预设样式", "Preset")}</span><TranslationSelect label={t("预设样式", "Preset")} value={prefs.preset} options={TRANSLATION_PRESETS.map((value, index) => ({ value, label: presets[index]! }))} onChange={(preset) => void update({ preset })} /></div>
        <div className="translation-settings-field"><span>{t("预览", "Preview")}</span><div className="translation-style-preview"><p>Every page starts with a sentence.</p><p data-preset={prefs.preset}>{t("每个页面都从一句话开始。", "The translation appears here.")}</p></div></div>
      </SettingsGroup>
    </> : null}
  </div>;
}

interface QuickRequest {
  id: number;
  config: string;
  text: string;
  target: TranslationLanguage;
  segments: TranslationSegment[];
}

type QuickResult = QuickRequest & { translations: string[]; complete: boolean };

function QuickTranslation({ tabId, visible, api, initialSource, initialTarget, saveLanguages }: {
  tabId: string; visible: boolean; api: TranslationApi; initialSource: TranslationSource; initialTarget: TranslationLanguage;
  saveLanguages(update: Pick<Partial<TranslationPreferences>, "quickSource" | "quickTarget">): Promise<boolean>;
}) {
  const [source, setSource] = useState(initialSource);
  const [target, setTarget] = useState(initialTarget);
  const [text, setText] = useState("");
  const [detected, setDetected] = useState<TranslationLanguage | null>(null);
  const [result, setResult] = useState<QuickResult | null>(null);
  const [phase, setPhase] = useState<"idle" | "translating" | "translated" | "failed">("idle");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [composing, setComposing] = useState(false);
  const [sourceHighlight, setSourceHighlight] = useState<number[]>([]);
  const [translationHighlight, setTranslationHighlight] = useState<number[]>([]);
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const input = useRef<HTMLTextAreaElement>(null);
  const translatedText = useRef<HTMLDivElement>(null);
  const sourceBackdrop = useRef<HTMLDivElement>(null);
  const activeRequest = useRef<QuickRequest | null>(null);
  const completedResult = useRef<QuickResult | null>(null);
  const lastStarted = useRef("");
  const segments = useMemo(() => translationSegments(text, source), [text, source]);
  const config = JSON.stringify([text, source, target]);
  const swappableSource = source === "auto" ? detected : source;
  const canSwap = swappableSource !== null && phase !== "translating";
  const resultText = result?.translations.map((line, index) => translationSeparator(result.text, result.segments, index, result.target) + line).join("") ?? "";
  const mac = navigator.platform.startsWith("Mac");
  const shortcut = mac ? "⌘ + ↵" : "Ctrl + ↵";

  const cancel = useCallback(() => {
    const request = activeRequest.current;
    activeRequest.current = null;
    if (request) void api.cancelQuick(tabId, request.id).catch(() => undefined);
  }, [api, tabId]);

  const resetRequest = () => {
    cancel();
    setResult(completedResult.current);
    lastStarted.current = "";
    setPhase("idle");
    setSourceHighlight([]);
    setTranslationHighlight([]);
    setError("");
    setCopied(false);
  };

  useEffect(() => {
    const off = api.onQuickProgress((update) => {
      const request = activeRequest.current;
      if (update.tabId !== tabId || !request || update.id !== request.id) return;
      setResult((previous) => {
        // Keep the previous result until the new stream yields text. An empty retry update can
        // still clear an invalid partial batch from the current request.
        if (previous?.id !== request.id && !update.translations.length) return previous;
        const finished = previous?.id === request.id ? previous.translations.slice(0, update.offset) : [];
        return { ...request, translations: [...finished, ...update.translations], complete: false };
      });
    });
    return () => { off(); cancel(); };
  }, [api, cancel, tabId]);

  const start = useCallback((force = false) => {
    if (!text.trim() || composing || (!force && lastStarted.current === config)) return;
    if (activeRequest.current?.config === config) return;
    cancel();
    lastStarted.current = config;
    const id = ++nextQuickRequestId;
    activeRequest.current = { id, config, text, target, segments };
    setPhase("translating");
    setError("");
    setCopied(false);
    void api.quickTranslate(tabId, { id, source, target, text }).then((outcome) => {
      if (activeRequest.current?.id !== id) return;
      activeRequest.current = null;
      if (outcome.ok) {
        setResult((previous) => previous?.id === id ? { ...previous, complete: true } : previous);
        setPhase("translated");
      } else { setResult(completedResult.current); setError(outcome.error); setPhase("failed"); }
    }, () => {
      if (activeRequest.current?.id !== id) return;
      activeRequest.current = null;
      setResult(completedResult.current);
      setError(t("翻译失败，请重试", "Translation failed. Try again."));
      setPhase("failed");
    });
  }, [api, cancel, composing, config, segments, source, tabId, target, text]);

  useLayoutEffect(() => {
    if (result?.complete) completedResult.current = result;
  }, [result]);

  useEffect(() => {
    if (!text.trim() || composing || !visible) return;
    const timer = setTimeout(() => start(), TRANSLATE_IDLE_MS);
    return () => clearTimeout(timer);
  }, [start, text, composing, visible]);

  useEffect(() => {
    if (source !== "auto" || !text.trim() || composing) return;
    let live = true;
    const timer = setTimeout(() => void api.detect(text).then((result) => { if (live) setDetected(result); }, () => undefined), 180);
    return () => { live = false; clearTimeout(timer); };
  }, [api, composing, source, text]);

  useEffect(() => { if (visible) input.current?.focus({ preventScroll: true }); }, [visible]);

  useEffect(() => {
    const onSelection = () => {
      const output = translatedText.current;
      const selection = window.getSelection();
      if (result?.config !== config || !output || !selection?.rangeCount || selection.isCollapsed || !output.contains(selection.anchorNode) || !output.contains(selection.focusNode)) {
        setSourceHighlight((previous) => previous.length ? [] : previous);
        return;
      }
      const range = selection.getRangeAt(0);
      const matches = [...output.querySelectorAll<HTMLElement>("[data-sentence]")].filter((element) => {
        const node = element.firstChild;
        if (!node || !range.intersectsNode(node)) return false;
        return (range.startContainer !== node || range.startOffset < (node.textContent?.length ?? 0)) && (range.endContainer !== node || range.endOffset > 0);
      }).map((element) => Number(element.dataset.sentence));
      setSourceHighlight(matches);
      setTranslationHighlight([]);
      const first = matches.length ? sourceBackdrop.current?.querySelector<HTMLElement>(`[data-source-sentence="${matches[0]}"]`) : null;
      const field = input.current;
      if (first && field && (first.offsetTop < field.scrollTop || first.offsetTop > field.scrollTop + field.clientHeight - 32)) {
        field.scrollTop = first.offsetTop - field.clientHeight / 3;
        setScroll({ top: field.scrollTop, left: field.scrollLeft });
      }
    };
    if (!visible) return;
    document.addEventListener("selectionchange", onSelection);
    return () => document.removeEventListener("selectionchange", onSelection);
  }, [config, result?.config, visible]);

  const sourceSelection = () => {
    const field = input.current;
    if (!field || result?.config !== config) return;
    const { selectionStart, selectionEnd } = field;
    const matches = selectionStart === selectionEnd ? [] : segments.flatMap(({ start, end }, index) => start < selectionEnd && end > selectionStart ? [index] : []);
    setTranslationHighlight(matches);
    setSourceHighlight([]);
    const first = matches.length ? translatedText.current?.querySelector<HTMLElement>(`[data-sentence="${matches[0]}"]`) : null;
    first?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  const swap = () => {
    if (!canSwap || (source === target && swappableSource === target)) return;
    if (phase === "translated" && resultText) {
      setText(resultText.slice(0, TRANSLATION_LIMIT));
      setDetected(null);
    }
    resetRequest();
    setSource(target);
    setTarget(swappableSource);
    void saveLanguages({ quickSource: target, quickTarget: swappableSource });
  };
  const changeText = (value: string) => {
    resetRequest();
    setDetected(null);
    if (!value.trim()) {
      completedResult.current = null;
      setResult(null);
    }
    setText(value.slice(0, TRANSLATION_LIMIT));
  };
  const changeSource = (value: TranslationSource) => {
    if (source === value) return;
    resetRequest();
    setSource(value);
    void saveLanguages({ quickSource: value });
  };
  const changeTarget = (value: TranslationLanguage) => {
    if (target === value) return;
    resetRequest();
    setTarget(value);
    void saveLanguages({ quickTarget: value });
  };

  return <section className="quick-translation" hidden={!visible} onKeyDown={(event) => {
    if (event.key !== "Enter" || !(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) || event.altKey || event.shiftKey ||
        event.nativeEvent.isComposing || event.keyCode === 229 || composing) return;
    event.preventDefault();
    start(true);
  }}>
    <header className="translation-page-header quick-translation-header"><div>
      <h1>{t("快速翻译", "Quick translate")}</h1>
      <div className="translation-language-pair">
        <SourceLanguageSelect nativeFirst value={source} detected={detected} onChange={changeSource} />
        <button type="button" className="quick-translation-swap" aria-label={t("互换语言", "Swap languages")} title={t("互换语言", "Swap languages")}
          disabled={!canSwap} onClick={swap}><TranslationActionIcon kind="swap" /></button>
        <TargetLanguageSelect nativeFirst value={target} onChange={changeTarget} />
      </div>
    </div></header>
    <div className="translation-page-content"><div className="quick-translation-columns">
      <section className="quick-translation-pane"><div className="quick-translation-input">
        <div className="quick-translation-source-backdrop" aria-hidden="true" ref={sourceBackdrop} style={{ transform: `translate(${-scroll.left}px, ${-scroll.top}px)` }}>
          {segments.map(({ start, end }, index) => <span key={start}>{text.slice(index ? segments[index - 1]!.end : 0, start)}<span data-source-sentence={index} className={sourceHighlight.includes(index) ? "translation-highlight" : undefined}>{text.slice(start, end)}</span></span>)}
          {text.slice(segments.at(-1)?.end ?? 0)}
        </div>
        <textarea ref={input} spellCheck={false} aria-label={t("原文", "Source text")} aria-describedby="quick-translation-help" aria-keyshortcuts={mac ? "Meta+Enter" : "Control+Enter"}
          placeholder={t("输入或粘贴要翻译的文字", "Enter or paste text to translate")} value={text} maxLength={TRANSLATION_LIMIT}
          onChange={(event) => changeText(event.currentTarget.value)} onSelect={sourceSelection}
          onScroll={(event) => setScroll({ top: event.currentTarget.scrollTop, left: event.currentTarget.scrollLeft })}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)} />
      </div><footer className="quick-translation-meta">
        <span>{t(`${text.length} / ${TRANSLATION_LIMIT} 字`, `${text.length} / ${TRANSLATION_LIMIT} characters`)}</span>
        <button type="button" className="quick-translation-clear" title={t("清空", "Clear")} aria-label={t("清空", "Clear")} disabled={!text} onClick={() => { changeText(""); input.current?.focus(); }}><TranslationActionIcon kind="trash" /></button>
      </footer></section>
      <section className="quick-translation-pane"><div className="quick-translation-output" dir="auto" ref={translatedText} role="region" aria-label={t("译文", "Translation")} tabIndex={0} lang={result?.target ?? target} aria-busy={phase === "translating"}>
        {result?.translations.length ? result.translations.map((line, index) => <span key={index}>
          {translationSeparator(result.text, result.segments, index, result.target)}
          <span data-sentence={index} className={translationHighlight.includes(index) ? "translation-highlight" : undefined}>{line}</span>
        </span>) : phase !== "translating" && !error ? <span className="quick-translation-placeholder">{t("译文将显示在这里", "Translation will appear here")}</span> : null}
        {phase === "translating" ? <span className="quick-translation-caret" role="status" aria-label={t("正在翻译", "Translating")} /> : null}
        {error ? <p role="alert" className="translation-error">{error}{phase === "failed" ? <button type="button" onClick={() => start(true)}>{t("重试", "Try again")}</button> : null}</p> : null}
      </div><footer className="quick-translation-meta quick-translation-copy">
        <button type="button" title={copied ? t("已复制", "Copied") : t("复制译文", "Copy translation")} aria-label={t("复制译文", "Copy translation")} disabled={!result?.complete || !resultText || phase === "translating"} onClick={() => {
          void api.copy(resultText).then(() => setCopied(true), () => setError(t("无法复制译文", "Could not copy the translation")));
        }}><TranslationActionIcon kind="copy" /></button>
      </footer></section>
    </div>
    <p id="quick-translation-help">{t(`停止输入后自动翻译，也可按 ${shortcut} 立即翻译。在任意一侧选中文字，另一侧会同步高亮对应内容。`,
      `Translation starts after you stop typing. Press ${shortcut} to translate immediately. Select text on either side to highlight the corresponding text on the other.`)}</p></div>
  </section>;
}
