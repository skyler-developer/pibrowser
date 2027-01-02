// The language the UI is shown in: the one the OS gives the browser, as with Chrome's own UI language.
// Chinese and English stay at each call site; the other complete catalogs are generated local data.

import { UI_LOCALES } from "./ui-locales";

export const UI_LANGUAGES = ["zh", "zh-TW", "en", "es", "hi", "ar", "pt", "ru", "ja", "de", "fr", "ko", "it", "id"] as const;
export type UiLanguage = typeof UI_LANGUAGES[number];
type CatalogLanguage = Exclude<UiLanguage, "zh" | "en">;
type Catalog = { messages: Record<string, string>; templates: Record<string, string> };
type CompiledTemplate = { source: string; translated: string; placeholders: string[]; pattern: RegExp; zhPattern: RegExp; score: number; zhScore: number };

const catalogs = UI_LOCALES as Record<CatalogLanguage, Catalog>;
const compiledTemplates = new Map<CatalogLanguage, CompiledTemplate[]>();
const regexSpecial = /[\\^$.*+?()[\]{}|]/g;

function placeholderSpans(text: string): Array<{ token: string; index: number }> {
  const spans = [];
  let offset = 0;
  while (offset < text.length) {
    const start = text.indexOf("${", offset);
    if (start < 0) break;
    let depth = 1;
    let index = start + 2;
    let quote = "";
    for (; index < text.length && depth; index++) {
      const char = text[index]!;
      if (quote) {
        if (char === "\\") index++;
        else if (char === quote) quote = "";
      } else if (char === '"' || char === "'" || char === "`") quote = char;
      else if (char === "{") depth++;
      else if (char === "}") depth--;
    }
    if (depth) break;
    spans.push({ token: text.slice(start, index), index: start });
    offset = index;
  }
  return spans;
}

function replacePlaceholders(text: string, replace: (placeholder: string) => string): string {
  let result = "";
  let offset = 0;
  for (const span of placeholderSpans(text)) {
    result += text.slice(offset, span.index) + replace(span.token);
    offset = span.index + span.token.length;
  }
  return result + text.slice(offset);
}

function messageKey(zh: string, en: string): string {
  return `${zh.length}:${zh}${en}`;
}

function compilePattern(source: string): { spans: Array<{ token: string; index: number }>; pattern: RegExp } {
  const spans = placeholderSpans(source);
  let pattern = "^";
  let offset = 0;
  for (const span of spans) {
    pattern += source.slice(offset, span.index).replace(regexSpecial, "\\$&") + "(.*?)";
    offset = span.index + span.token.length;
  }
  pattern += source.slice(offset).replace(regexSpecial, "\\$&") + "$";
  return { spans, pattern: new RegExp(pattern, "s") };
}

function templates(language: CatalogLanguage): CompiledTemplate[] {
  const cached = compiledTemplates.get(language);
  if (cached) return cached;
  const compiled = Object.entries(catalogs[language].templates).map(([key, translated]) => {
    const separator = key.indexOf(":");
    const zhLength = Number(key.slice(0, separator));
    const zh = key.slice(separator + 1, separator + 1 + zhLength);
    const source = key.slice(separator + 1 + zhLength);
    const { spans, pattern } = compilePattern(source);
    const { spans: zhSpans, pattern: zhPattern } = compilePattern(zh);
    const placeholders = spans.map((span) => span.token);
    const score = source.length - spans.reduce((total, span) => total + span.token.length, 0);
    const zhScore = zh.length - zhSpans.reduce((total, span) => total + span.token.length, 0);
    return { source, translated, placeholders, pattern, zhPattern, score, zhScore };
  });
  compiledTemplates.set(language, compiled);
  return compiled;
}

/** Maps a system locale to one of the complete UI catalogs; unknown locales use English. */
export function uiLanguageOf(locale: string): UiLanguage {
  try {
    const { language, script, region } = new Intl.Locale(locale.replaceAll("_", "-"));
    if (language === "zh" || language === "yue") {
      if (script === "Hans") return "zh";
      return script === "Hant" || ["TW", "HK", "MO"].includes(region ?? "") ? "zh-TW" : "zh";
    }
    return (UI_LANGUAGES as readonly string[]).includes(language) ? language as UiLanguage : "en";
  } catch {
    return "en";
  }
}

export function isUiLanguage(value: unknown): value is UiLanguage {
  return typeof value === "string" && (UI_LANGUAGES as readonly string[]).includes(value);
}

export function uiDirection(language: UiLanguage): "ltr" | "rtl" {
  return language === "ar" ? "rtl" : "ltr";
}

/** A user-visible string in the UI language. Every source pair has a local catalog entry; an older
 * host or a non-literal call keeps the original Chinese / English fallback. */
export function uiText(language: UiLanguage, zh: string, en: string): string {
  if (language === "zh") return zh;
  if (language === "en") return en;
  const catalog = catalogs[language] as Catalog | undefined;
  if (!catalog) return en;
  const direct = catalog.messages[messageKey(zh, en)];
  if (direct !== undefined) return direct;
  let best: { template: CompiledTemplate; match: RegExpExecArray; zhMatch: boolean } | undefined;
  for (const template of templates(language)) {
    const match = template.pattern.exec(en);
    if (!match) continue;
    const zhMatch = template.zhPattern.test(zh);
    if (!best || template.score > best.template.score || template.score === best.template.score && (zhMatch && !best.zhMatch || zhMatch && best.zhMatch && template.zhScore > best.template.zhScore)) best = { template, match, zhMatch };
  }
  if (best) {
    return replacePlaceholders(best.template.translated, (placeholder) => {
      const sourceIndex = best.template.placeholders.indexOf(placeholder);
      return sourceIndex < 0 ? "" : best.match[sourceIndex + 1] ?? "";
    });
  }
  return en;
}
