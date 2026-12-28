import type { UiLanguage } from "./ui-language";

export const TRANSLATION_LIMIT = 10_000;

// BCP 47 ids distinguish the two written Chinese variants, which language detection cannot infer.
export const TRANSLATION_LANGUAGES = [
  "en", "zh-CN", "zh-TW", "yue", "es", "ru", "ar", "bn", "hi", "pt", "id", "ja", "fr", "de", "jv", "ko", "te", "vi", "mr", "it", "ta", "tr", "ur", "gu", "pl", "uk",
  "kn", "mai", "ml", "fa", "my", "sw", "su", "ro", "pa", "bho", "am", "ha", "fuv", "bs", "hr", "nl", "sr", "th", "ckb", "yo", "uz", "ms", "ig", "ne", "ceb", "skr",
  "fil", "hu", "az", "si", "koi", "el", "cs", "mag", "rn", "be", "plt", "qug", "mad", "ny", "zyb", "ps", "rw", "zu", "bg", "sv", "ln", "so", "hms", "hnj", "ilo", "kk", "bo",
] as const;

// Keep reading the earlier language values from saved preferences and system locales.
const legacyTranslationLanguages = [
  "ca", "da", "et", "fi", "he", "lt", "lv", "no", "sk", "sl", "af", "cy", "eo", "eu", "ga", "gl", "hy", "is", "ka", "km", "ku", "ky", "lo", "mk", "mn", "mt", "or", "sq", "xh",
] as const;
const supportedLanguages: readonly string[] = [...TRANSLATION_LANGUAGES, ...legacyTranslationLanguages];

export type TranslationLanguage = typeof TRANSLATION_LANGUAGES[number] | typeof legacyTranslationLanguages[number];
export type TranslationSource = TranslationLanguage | "auto";
export type TranslationDisplay = "bilingual" | "translation-only";
export type TranslationHoverKey = "Control" | "Alt" | "Shift" | "Backquote" | "Meta";
export type TranslationSiteRule = "default" | "always" | "never" | "disabled";
export type TranslationPreset = "default" | "blur" | "quote" | "muted" | "dashed" | "border" | "color" | "background";
export type TranslationSection = "general" | "automatic" | "selection" | "web" | "quick";
const SECTION_ROUTE: Record<TranslationSection, string> = { general: "/", automatic: "/auto-translation", selection: "/selection-toolbar", web: "/translation", quick: "/quick-translate" };

export function isTranslationSection(value: unknown): value is TranslationSection {
  return typeof value === "string" && Object.hasOwn(SECTION_ROUTE, value);
}

export function translationSectionForUrl(url: string): TranslationSection | undefined {
  const parsed = URL.parse(url);
  if (parsed?.protocol !== "pibrowser:" || parsed.hostname !== "translation" || !["", "/"].includes(parsed.pathname)) return undefined;
  const route = parsed.hash.slice(1).split("?")[0] || "/";
  return (Object.keys(SECTION_ROUTE) as TranslationSection[]).find((section) => SECTION_ROUTE[section] === route);
}

export function translationSectionUrl(section: TranslationSection): string {
  return `pibrowser://translation#${SECTION_ROUTE[section]}`;
}

export const TRANSLATION_PRESETS: readonly TranslationPreset[] = ["default", "blur", "quote", "muted", "dashed", "border", "color", "background"];

export function isTranslationSiteRule(value: unknown): value is TranslationSiteRule {
  return value === "default" || value === "always" || value === "never" || value === "disabled";
}

export function isTranslationHoverKey(value: unknown): value is TranslationHoverKey {
  return value === "Control" || value === "Alt" || value === "Shift" || value === "Backquote" || value === "Meta";
}

export function isTranslationLanguage(value: unknown): value is TranslationLanguage {
  return typeof value === "string" && supportedLanguages.includes(value);
}

export function isTranslationSource(value: unknown): value is TranslationSource {
  return value === "auto" || isTranslationLanguage(value);
}

export function isTranslationDisplay(value: unknown): value is TranslationDisplay {
  return value === "bilingual" || value === "translation-only";
}

export function translationLanguageForLocale(value: string): TranslationLanguage {
  try {
    const { language, script, region } = new Intl.Locale(value.replaceAll("_", "-"));
    if (language === "zh") return script === "Hant" || region === "TW" || region === "HK" || region === "MO" ? "zh-TW" : "zh-CN";
    return isTranslationLanguage(language) ? language : "en";
  } catch {
    return "en";
  }
}

const englishLanguageNames = new Intl.DisplayNames(["en"], { type: "language", languageDisplay: "standard" });
const chineseLanguageNames = new Intl.DisplayNames(["zh"], { type: "language", languageDisplay: "standard" });
// Use the reference UI's names where they differ from the Intl display names.
const translationLanguageNames: Partial<Record<TranslationLanguage, readonly [english: string, native: string]>> = {
  "zh-CN": ["Simplified Chinese", "简体中文"], "zh-TW": ["Traditional Chinese", "繁體中文"],
  yue: ["Cantonese", "粵語"], ar: ["Standard Arabic", "العربية"], bn: ["Bengali", "বাংলা"],
  hi: ["Hindi", "हिन्दी"], id: ["Indonesian", "Bahasa Indonesia"], jv: ["Javanese (Javanese)", "Basa Jawa"],
  fa: ["Iranian Persian", "فارسی"], my: ["Burmese", "မြန်မာစာ"], sw: ["Swahili (individual language)", "Kiswahili"],
  pa: ["Panjabi", "ਪੰਜਾਬੀ"], bho: ["Bhojpuri", "भोजपुरी"], fuv: ["Nigerian Fulfulde", "Fulfulde"],
  bs: ["Bosnian (Cyrillic)", "Босански"], sr: ["Serbian (Cyrillic)", "Српски"], yo: ["Yoruba", "Yorùbá"],
  uz: ["Northern Uzbek (Cyrillic)", "Ўзбекча"], ms: ["Malay (individual language) (Arabic)", "بهاس ملايو"],
  ig: ["Igbo", "Asụsụ Igbo"], ne: ["Nepali (individual language)", "नेपाली"], skr: ["Saraiki", "سرائیکی"],
  fil: ["Tagalog", "Tagalog"], az: ["North Azerbaijani (Cyrillic)", "Азәрбајҹан дили"],
  koi: ["Komi-Permyak", "Перем Коми кыв"], el: ["Modern Greek (1453-)", "Ελληνικά"], mag: ["Magahi", "मगही"],
  plt: ["Plateau Malagasy", "Fiteny Malagasy"], qug: ["Chimborazo Highland Quichua", "Kichwa"],
  mad: ["Madurese", "Madhurâ"], ny: ["Nyanja", "Chinyanja"], zyb: ["Yongbei Zhuang", "Yongbei Bouxcuengh"],
  ps: ["Northern Pashto", "پښتو"], so: ["Somali", "Af Soomaali"], hms: ["Southern Qiandong Miao", "Hmongb Shuad"],
  ilo: ["Iloko", "Ilokano"], bo: ["Tibetan", "བོད་ཡིག"],
};

export function translationLanguageName(language: TranslationLanguage, locale: UiLanguage = "en"): string {
  const display = locale === "zh" ? chineseLanguageNames : englishLanguageNames;
  const code = language === "zh-CN" ? "zh-Hans" : language === "zh-TW" ? "zh-Hant" : language;
  const english = translationLanguageNames[language]?.[0];
  const name = display.of(code) ?? language;
  return locale === "en" || name === language ? english ?? name : name;
}

export function translationLanguageLabel(language: TranslationLanguage, nativeFirst = false): string {
  const [english, native] = translationLanguageNames[language] ?? [translationLanguageName(language), new Intl.DisplayNames([language], { type: "language" }).of(language) ?? language];
  const name = native[0]!.toLocaleUpperCase(language) + native.slice(1);
  return nativeFirst ? `${name} / ${english}` : `${english} (${name})`;
}

export interface TranslationGlossaryEntry {
  target: TranslationLanguage;
  source: string;
  translation: string;
  note: string;
}

export interface TranslationPreferences {
  target: TranslationLanguage | null;
  quickSource: TranslationSource;
  quickTarget: TranslationLanguage | null;
  display: TranslationDisplay;
  selectionToolbar: boolean;
  automaticSelection: boolean;
  hover: boolean;
  hoverKey: TranslationHoverKey;
  selectionExcludedSites: string[];
  autoTranslate: boolean;
  alwaysSites: string[];
  neverSites: string[];
  excludedSites: string[];
  alwaysLanguages: TranslationLanguage[];
  neverLanguages: TranslationLanguage[];
  scope: "main" | "all";
  shortcut: string;
  minimumLength: number;
  preloadDistance: number;
  visibilityThreshold: number;
  preset: TranslationPreset;
  customStyle: boolean;
  styleText: string;
  glossaryEnabled: boolean;
  glossary: TranslationGlossaryEntry[];
}

export type TranslationSiteList = "alwaysSites" | "neverSites" | "excludedSites" | "selectionExcludedSites";
export type TranslationLanguageList = "alwaysLanguages" | "neverLanguages";
export type TranslationListEdit = { add: boolean } & (
  { list: TranslationSiteList | TranslationLanguageList; values: string[] } |
  { list: "glossary"; values: TranslationGlossaryEntry[] }
);

export function editTranslationList(value: unknown, prefs: TranslationPreferences): Partial<TranslationPreferences> {
  if (!value || typeof value !== "object") throw new Error("invalid translation list edit");
  const { list, values, add } = value as Record<string, unknown>;
  if (typeof add !== "boolean" || !Array.isArray(values)) throw new Error("invalid translation list edit");
  if (list === "alwaysSites" || list === "neverSites" || list === "excludedSites" || list === "selectionExcludedSites") {
    const entries = stringList(values);
    return { [list]: add ? [...prefs[list], ...entries] : prefs[list].filter((entry) => !entries.includes(entry)) };
  }
  if (list === "alwaysLanguages" || list === "neverLanguages") {
    const entries = languageList(values);
    return { [list]: add ? [...prefs[list], ...entries] : prefs[list].filter((entry) => !entries.includes(entry)) };
  }
  if (list === "glossary") {
    const entries = glossaryList(values);
    const key = ({ target, source }: TranslationGlossaryEntry) => target + ":" + source;
    const glossary = new Map(prefs.glossary.map((entry) => [key(entry), entry]));
    for (const entry of entries) {
      if (add) glossary.set(key(entry), entry);
      else glossary.delete(key(entry));
    }
    return { glossary: [...glossary.values()] };
  }
  throw new Error("unknown translation list");
}

function stringList(value: unknown, fallback: string[] = []): string[] {
  if (!Array.isArray(value)) return fallback;
  return [...new Set(value.slice(0, 200).filter((item): item is string => typeof item === "string")
    .map((item) => item.trim()).filter((item) => item.length > 0 && item.length <= 253))].slice(0, 100);
}

function languageList(value: unknown, fallback: TranslationLanguage[] = []): TranslationLanguage[] {
  return Array.isArray(value) ? [...new Set(value.slice(0, 200).filter(isTranslationLanguage))] : fallback;
}

export function isTranslationShortcut(value: unknown): value is string {
  return typeof value === "string" && (value === "" || /^(?:(?:Meta|Control|Alt|Shift)\+)+(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-9]|2[0-4]))$/.test(value) &&
    value.length <= 40 && new Set(value.split("+")).size === value.split("+").length && /(?:Meta|Control|Alt)\+/.test(value));
}

function glossaryList(value: unknown, fallback: TranslationGlossaryEntry[] = []): TranslationGlossaryEntry[] {
  if (!Array.isArray(value)) return fallback;
  const result = new Map<string, TranslationGlossaryEntry>();
  for (const item of value.slice(0, 300)) {
    if (!item || typeof item !== "object" || !isTranslationLanguage(item.target) || typeof item.source !== "string" || typeof item.translation !== "string") continue;
    const source = item.source.trim().slice(0, 150);
    const translation = item.translation.trim().slice(0, 150);
    if (!source || !translation) continue;
    result.set(item.target + ":" + source, { target: item.target, source, translation, note: typeof item.note === "string" ? item.note.trim().slice(0, 200) : "" });
  }
  return [...result.values()];
}


export function readTranslationPreferences(value: unknown, current?: TranslationPreferences): TranslationPreferences {
  const item: Record<string, unknown> = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const numberIn = (value: unknown, fallback: number, max: number) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max ? value : fallback;
  return {
    target: item.target === null || isTranslationLanguage(item.target) ? item.target : current?.target ?? null,
    quickSource: isTranslationSource(item.quickSource) ? item.quickSource : current?.quickSource ?? "auto",
    quickTarget: item.quickTarget === null || isTranslationLanguage(item.quickTarget) ? item.quickTarget : current?.quickTarget ?? null,
    display: isTranslationDisplay(item.display) ? item.display : current?.display ?? "bilingual",
    selectionToolbar: typeof item.selectionToolbar === "boolean" ? item.selectionToolbar : current?.selectionToolbar ?? false,
    automaticSelection: typeof item.automaticSelection === "boolean" ? item.automaticSelection : current?.automaticSelection ?? false,
    hover: typeof item.hover === "boolean" ? item.hover : current?.hover ?? false,
    hoverKey: isTranslationHoverKey(item.hoverKey) ? item.hoverKey : current?.hoverKey ?? "Control",
    selectionExcludedSites: stringList(item.selectionExcludedSites, current?.selectionExcludedSites),
    autoTranslate: typeof item.autoTranslate === "boolean" ? item.autoTranslate : current?.autoTranslate ?? true,
    alwaysSites: stringList(item.alwaysSites, current?.alwaysSites),
    neverSites: stringList(item.neverSites, current?.neverSites),
    excludedSites: stringList(item.excludedSites, current?.excludedSites),
    alwaysLanguages: languageList(item.alwaysLanguages, current?.alwaysLanguages),
    neverLanguages: languageList(item.neverLanguages, current?.neverLanguages),
    scope: item.scope === "main" || item.scope === "all" ? item.scope : current?.scope ?? "main",
    shortcut: isTranslationShortcut(item.shortcut) ? item.shortcut : current?.shortcut ?? "",
    minimumLength: Math.round(numberIn(item.minimumLength, current?.minimumLength ?? 0, 200)),
    preloadDistance: Math.round(numberIn(item.preloadDistance, current?.preloadDistance ?? 1000, 5000)),
    visibilityThreshold: numberIn(item.visibilityThreshold, current?.visibilityThreshold ?? 0, 1),
    preset: (TRANSLATION_PRESETS as readonly unknown[]).includes(item.preset) ? item.preset as TranslationPreset : current?.preset ?? "default",
    customStyle: typeof item.customStyle === "boolean" ? item.customStyle : current?.customStyle ?? false,
    styleText: typeof item.styleText === "string" ? item.styleText.slice(0, 2000) : current?.styleText ?? "",
    glossaryEnabled: typeof item.glossaryEnabled === "boolean" ? item.glossaryEnabled : current?.glossaryEnabled ?? true,
    glossary: glossaryList(item.glossary, current?.glossary),
  };
}

export function translationMatchesSite(url: string, pattern: string): boolean {
  const address = URL.parse(url);
  if (!address || !/^https?:$/.test(address.protocol) || !pattern) return false;
  const host = address.hostname.toLowerCase();
  const rule = pattern.toLowerCase();
  if (!/[/*?:]/.test(rule)) {
    const domain = URL.parse("https://" + rule)?.hostname.toLowerCase();
    return Boolean(domain && (host === domain || host.endsWith("." + domain)));
  }
  const value = (/^[a-z*]+:\/\//.test(rule) ? address.href : address.host + address.pathname + address.search).toLowerCase();
  const parts = rule.split("*");
  if (parts.length === 1) return value === rule || value === rule + "/";
  const first = parts.shift()!;
  const last = parts.pop()!;
  if (!value.startsWith(first) || !value.endsWith(last)) return false;
  let offset = first.length;
  const end = value.length - last.length;
  for (const part of parts) {
    const found = value.indexOf(part, offset);
    if (found === -1 || found + part.length > end) return false;
    offset = found + part.length;
  }
  return offset <= end;
}

export function parseTranslationExplanation(text: string): { translation: string; meaning: string; notes: string[] } | null {
  try {
    const value = JSON.parse(text) as Record<string, unknown> | null;
    if (!value || typeof value.translation !== "string" || typeof value.meaning !== "string") return null;
    const notes = Array.isArray(value.notes) ? value.notes.filter((note): note is string => typeof note === "string").slice(0, 3) : [];
    return { translation: value.translation, meaning: value.meaning, notes };
  } catch { return null; }
}

export function translationSiteRule(url: string, preferences: TranslationPreferences): TranslationSiteRule {
  if (preferences.excludedSites.some((pattern) => translationMatchesSite(url, pattern))) return "disabled";
  if (preferences.neverSites.some((pattern) => translationMatchesSite(url, pattern))) return "never";
  if (preferences.alwaysSites.some((pattern) => translationMatchesSite(url, pattern))) return "always";
  return "default";
}

export interface PageTranslationOptions {
  source: TranslationSource;
  target: TranslationLanguage;
  display: TranslationDisplay;
}

export interface TranslationTextRequest {
  id: number;
  source: TranslationSource;
  target: TranslationLanguage;
  text: string;
}

export interface TranslationSegment {
  start: number;
  end: number;
  text: string;
}

/** Source offsets are UTF-16, matching textarea selections and DOM text ranges. */
export function translationSegments(text: string, source: TranslationSource): TranslationSegment[] {
  const segmenter = new Intl.Segmenter(source === "auto" ? undefined : source, { granularity: "sentence" });
  return [...segmenter.segment(text)].flatMap(({ segment, index }) => {
    const value = segment.trim();
    if (!value) return [];
    const start = index + segment.length - segment.trimStart().length;
    return [{ start, end: start + value.length, text: value }];
  });
}

export function translationSeparator(text: string, segments: readonly TranslationSegment[], index: number, target: TranslationLanguage): string {
  if (index === 0) return "";
  const gap = text.slice(segments[index - 1]?.end, segments[index]?.start);
  if (gap.includes("\n")) return gap.replace(/[^\n]/g, "");
  return /^(?:zh-|ja$|yue$)/u.test(target) ? "" : " ";
}

export interface TranslationTextProgress {
  tabId: string;
  id: number;
  offset: number;
  translations: string[];
}

export type TranslationPage = "translation" | "quick-translate";

export interface TranslateState {
  phase: "extracting" | "translating" | "translated" | "failed";
  /** Paragraphs already inserted in the page. */
  done: number;
  error?: string;
}

export type TranslationOverlayState =
  | { kind: "page"; tabId: string; token: number; options: PageTranslationOptions; canTranslatePage: boolean; pending: boolean; hover: boolean; hoverKey: TranslationHoverKey; autoTranslate: boolean; siteRule: TranslationSiteRule; hasSite: boolean; hasHover: boolean; job: TranslateState | null; detected: TranslationLanguage | null }
  | { kind: "selection-tool"; tabId: string; token: number }
  | { kind: "selection-card"; tabId: string; token: number; text: string; sourceLanguage: TranslationLanguage | null; target: TranslationLanguage; view: "translation" | "context"; phase: "translating" | "translated" | "failed"; translation: string; error?: string };

export type TranslationOverlayAction = "start" | "cancel" | "restore" | "retry" | "close" | "selection" | "copy" | "source" | "target" | "display" | "hover" | "hover-key" | "auto-translate" | "site-rule" | "selection-view" | "disable-selection-toolbar" | TranslationPage;

export interface TranslationApi {
  togglePanel(tabId: string, right: number, bottom: number): Promise<void>;
  closePanel(): Promise<void>;
  onPanel(listener: (tabId: string | null, focusTrigger: boolean) => void): () => void;
  open(page: TranslationPage): Promise<string>;
  navigate(tabId: string, section: TranslationSection): Promise<void>;
  recordShortcut(active: boolean): void;
  preferences(): Promise<TranslationPreferences & { defaultTarget: TranslationLanguage }>;
  updatePreferences(update: Partial<TranslationPreferences>): Promise<TranslationPreferences>;
  editList(change: TranslationListEdit): Promise<TranslationPreferences>;
  onPreferences(listener: (settings: TranslationPreferences) => void): () => void;
  onReload(listener: (tabId: string) => void): () => void;
  clearCache(): Promise<void>;
  detect(text: string): Promise<TranslationLanguage | null>;
  quickTranslate(tabId: string, request: TranslationTextRequest): Promise<{ ok: true } | { ok: false; error: string }>;
  cancelQuick(tabId: string, id: number): Promise<void>;
  onQuickProgress(listener: (update: TranslationTextProgress) => void): () => void;
  copy(text: string): Promise<void>;
}
