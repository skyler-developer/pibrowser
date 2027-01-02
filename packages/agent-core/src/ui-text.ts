import { UI_LOCALES } from "./ui-locales.js";

export const UI_LANGUAGES = ["zh", "zh-TW", "en", "es", "hi", "ar", "pt", "ru", "ja", "de", "fr", "ko", "it", "id"] as const;
export type UiLanguage = typeof UI_LANGUAGES[number];
type CatalogLanguage = Exclude<UiLanguage, "zh" | "en">;
type CompiledTemplate = { translated: string; placeholders: string[]; pattern: RegExp; zhPattern: RegExp; score: number; zhScore: number };
const catalogs = UI_LOCALES as Record<CatalogLanguage, { messages: Record<string, string>; templates: Record<string, string> }>;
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

export function isUiLanguage(value: unknown): value is UiLanguage {
  return typeof value === "string" && (UI_LANGUAGES as readonly string[]).includes(value);
}

export function t(language: UiLanguage, zh: string, en: string): string {
  if (language === "zh") return zh;
  if (language === "en") return en;
  const key = `${zh.length}:${zh}${en}`;
  const direct = catalogs[language].messages[key];
  if (direct !== undefined) return direct;
  let entries = compiledTemplates.get(language);
  if (!entries) {
    entries = Object.entries(catalogs[language].templates).map(([templateKey, translated]) => {
      const separator = templateKey.indexOf(":");
      const zhLength = Number(templateKey.slice(0, separator));
      const zh = templateKey.slice(separator + 1, separator + 1 + zhLength);
      const source = templateKey.slice(separator + 1 + zhLength);
      const { spans, pattern } = compilePattern(source);
      const { spans: zhSpans, pattern: zhPattern } = compilePattern(zh);
      const placeholders = spans.map((span) => span.token);
      const score = source.length - spans.reduce((total, span) => total + span.token.length, 0);
      const zhScore = zh.length - zhSpans.reduce((total, span) => total + span.token.length, 0);
      return { translated, placeholders, pattern, zhPattern, score, zhScore };
    });
    compiledTemplates.set(language, entries);
  }
  let best: { entry: CompiledTemplate; match: RegExpExecArray; zhMatch: boolean } | undefined;
  for (const entry of entries) {
    const match = entry.pattern.exec(en);
    if (!match) continue;
    const zhMatch = entry.zhPattern.test(zh);
    if (!best || entry.score > best.entry.score || entry.score === best.entry.score && (zhMatch && !best.zhMatch || zhMatch && best.zhMatch && entry.zhScore > best.entry.zhScore)) best = { entry, match, zhMatch };
  }
  if (best) {
    return replacePlaceholders(best.entry.translated, (placeholder) => {
      const sourceIndex = best.entry.placeholders.indexOf(placeholder);
      return sourceIndex < 0 ? "" : best.match[sourceIndex + 1] ?? "";
    });
  }
  return en;
}
