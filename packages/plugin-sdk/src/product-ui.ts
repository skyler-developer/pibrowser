import type { ComponentType } from "react";
import type { ProductTabs } from "./tabs.js";
import { UI_LOCALES } from "./ui-locales.js";

interface TabViewProps {
  tabs: ProductTabs;
}

export type ProductUiLanguage = "zh" | "zh-TW" | "en" | "es" | "hi" | "ar" | "pt" | "ru" | "ja" | "de" | "fr" | "ko" | "it" | "id";
type CatalogLanguage = Exclude<ProductUiLanguage, "zh" | "en">;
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
    return { translated, placeholders, pattern, zhPattern, score, zhScore };
  });
  compiledTemplates.set(language, compiled);
  return compiled;
}

/** A string in the host's UI language, with the source pair supplied by the product plugin. */
export function t(language: ProductUiLanguage | undefined, zh: string, en: string): string {
  if (language === undefined || language === "zh") return zh;
  if (language === "en") return en;
  const catalog = catalogs[language] as { messages: Record<string, string>; templates: Record<string, string> } | undefined;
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

export interface ProductUiRegions {
  "window.topTabs": TabViewProps & { orientation: "horizontal" };
  "window.verticalTabs": TabViewProps & { orientation: "vertical"; collapsed: boolean };
}

export type Region = keyof ProductUiRegions;

type ProductUiContribution = {
  [K in Region]: { region: K; View: ComponentType<ProductUiRegions[K]> };
}[Region];

export interface ProductUiPlugin {
  id: string;
  /** Optional providers can replace the default providers for their regions. */
  optional?: { label: string; description: string } | ((language: ProductUiLanguage) => { label: string; description: string });
  ui: readonly ProductUiContribution[];
}
