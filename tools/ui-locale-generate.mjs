import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const ts = createRequire(join(root, "package.json"))("typescript");
const TRANSLATED_LANGUAGES = ["zh-TW", "es", "hi", "ar", "pt", "ru", "ja", "de", "fr", "ko", "it", "id"];
const BRANDS = ["PI Browser", "PI 浏览器", "Claude Code", "DeepSeek", "ChatGPT", "Chromium", "Chrome", "Playwright", "Codex", "CatPaw", "Electron", "Ollama", "MCP", "BYOK"];
const cachePath = process.env.PI_BROWSER_UI_LOCALE_CACHE;
let translationCache = {};
if (cachePath) {
  try { translationCache = JSON.parse(readFileSync(cachePath, "utf8")); } catch { translationCache = {}; }
}

function saveCache() {
  if (cachePath) writeFileSync(cachePath, JSON.stringify(translationCache));
}

function sources(directory) {
  if (statSync(directory).isFile()) return [directory];
  const result = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) result.push(...sources(path));
    else if (/\.tsx?$/.test(entry) && !entry.endsWith(".d.ts") && !entry.endsWith("ui-locales.ts")) result.push(path);
  }
  return result;
}

function literal(node, sourceFile) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return { text: node.text, template: false };
  if (!ts.isTemplateExpression(node)) return null;
  let text = node.head.text;
  for (const span of node.templateSpans) text += `\${${span.expression.getText(sourceFile)}}${span.literal.text}`;
  return { text, template: true };
}

export function messageKey(zh, en) {
  return `${zh.length}:${zh}${en}`;
}

const reviewedTranslations = [
  ["ar", "设置", "Settings", "الإعدادات"],
  ["ar", "历史记录", "History", "السجل"],
  ["ar", "发送", "Send", "إرسال"],
  ["ar", "权限模式", "Permission mode", "وضع الأذونات"],
  ["ar", "Ollama（本地）", "Ollama (local)", "Ollama (محلي)"],
  ["ar", "次", "runs", "عمليات التشغيل"],
  ["de", "历史记录", "History", "Verlauf"],
  ["de", "对话", "Chat", "Chat"],
  ["de", "发送", "Send", "Senden"],
  ["de", "次", "runs", "Ausführungen"],
  ["de", "${turns} 轮", "${turns} turns", "Durchgänge: ${turns}"],
  ["es", "历史记录", "History", "Historial"],
  ["es", "对话", "Chat", "Chat"],
  ["es", "目标模式", "Goal mode", "Modo de objetivo"],
  ["es", "权限模式", "Permission mode", "Modo de permisos"],
  ["es", "次", "runs", "ejecuciones"],
  ["es", "${turns} 轮", "${turns} turns", "${turns} turnos"],
  ["fr", "历史记录", "History", "Historique"],
  ["fr", "权限模式", "Permission mode", "Mode d’autorisation"],
  ["fr", "次", "runs", "exécutions"],
  ["hi", "Ollama（本地）", "Ollama (local)", "Ollama (स्थानीय)"],
  ["hi", "对话", "Chat", "चैट"],
  ["hi", "发送", "Send", "भेजें"],
  ["hi", "次", "runs", "रन"],
  ["hi", "${turns} 轮", "${turns} turns", "${turns} टर्न"],
  ["id", "历史记录", "History", "Histori"],
  ["id", "对话", "Chat", "Chat"],
  ["id", "目标模式", "Goal mode", "Mode tujuan"],
  ["id", "发送", "Send", "Kirim"],
  ["id", "权限模式", "Permission mode", "Mode izin"],
  ["id", "次", "runs", "eksekusi"],
  ["id", "${turns} 轮", "${turns} turns", "Giliran: ${turns}"],
  ["it", "历史记录", "History", "Cronologia"],
  ["it", "对话", "Chat", "Chat"],
  ["it", "发送", "Send", "Invia"],
  ["it", "次", "runs", "esecuzioni"],
  ["ja", "Ollama（本地）", "Ollama (local)", "Ollama（ローカル）"],
  ["ja", "历史记录", "History", "履歴"],
  ["ja", "本地", "Local", "ローカル"],
  ["ja", "目标模式", "Goal mode", "目標モード"],
  ["ja", "权限模式", "Permission mode", "権限モード"],
  ["ja", "次", "runs", "実行"],
  ["ko", "Ollama（本地）", "Ollama (local)", "Ollama (로컬)"],
  ["ko", "历史记录", "History", "방문 기록"],
  ["ko", "本地", "Local", "로컬"],
  ["ko", "发送", "Send", "보내기"],
  ["ko", "次", "runs", "실행"],
  ["pt", "对话", "Chat", "Chat"],
  ["pt", "历史记录", "History", "Histórico"],
  ["pt", "目标模式", "Goal mode", "Modo de meta"],
  ["pt", "次", "runs", "execuções"],
  ["pt", "${turns} 轮", "${turns} turns", "${turns} turnos"],
  ["ru", "Ollama（本地）", "Ollama (local)", "Ollama (локальный)"],
  ["ru", "本地", "Local", "Локальный"],
  ["ru", "${turns} 轮", "${turns} turns", "Раунды: ${turns}"],
  ["ru", "发送", "Send", "Отправить"],
  ["ru", "次", "runs", "запуски"],
];
for (const [language, zh, en, translated] of reviewedTranslations) translationCache[`${language}:${messageKey(zh, en)}`] = translated;

export function collectTextPairs(directories, plugin = false, additionalFunctions = []) {
  const pairs = new Map();
  for (const path of directories.flatMap(sources)) {
    const source = readFileSync(path, "utf8");
    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const name = node.expression.getText(file);
        const args = name === "t" && plugin && node.arguments.length === 3 ? [...node.arguments].slice(1)
          : (name === "t" && !plugin || additionalFunctions.includes(name)) && node.arguments.length === 2 ? [...node.arguments] : [];
        if (args.length === 2) {
          const zh = literal(args[0], file);
          const en = literal(args[1], file);
          if (args[0].getText(file) === "zh" && args[1].getText(file) === "en") {
            ts.forEachChild(node, visit);
            return;
          }
          if (!zh || !en || zh.template !== en.template) throw new Error(`Non-literal UI text at ${path}:${source.slice(0, node.getStart(file)).split("\n").length}`);
          pairs.set(messageKey(zh.text, en.text), { zh: zh.text, en: en.text, template: en.template });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return [...pairs.values()];
}

export function collectAgentTextPairs() {
  const pairs = collectTextPairs([join(root, "packages/agent-core/src")], true);
  const wrapped = collectTextPairs([join(root, "packages/agent-core/src/translate.ts")], true, ["text", "localize"]);
  return [...new Map([...pairs, ...wrapped].map((pair) => [messageKey(pair.zh, pair.en), pair])).values()];
}

export function placeholderSpans(text) {
  const spans = [];
  let offset = 0;
  while (offset < text.length) {
    const start = text.indexOf("${", offset);
    if (start < 0) break;
    let depth = 1;
    let index = start + 2;
    let quote = "";
    for (; index < text.length && depth; index++) {
      const char = text[index];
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

export function placeholders(text) {
  return placeholderSpans(text).map((span) => span.token);
}

function protect(text, sourcePlaceholders = placeholders(text)) {
  const values = [];
  let result = text;
  for (const [index, placeholder] of placeholders(text).entries()) {
    const token = `{__PIB_BRAND_${values.length}__}`;
    values.push({ token, value: sourcePlaceholders[index] ?? placeholder });
    result = result.replace(placeholder, token);
  }
  for (const brand of BRANDS) {
    result = result.replaceAll(brand, () => {
      const token = `{__PIB_BRAND_${values.length}__}`;
      values.push({ token, value: brand });
      return token;
    });
  }
  return { text: result, values };
}

function restore(text, values) {
  let result = text;
  for (const { token, value } of values) result = result.replaceAll(token, value);
  return result;
}

function batches(pairs, language) {
  const result = [];
  let batch = [];
  let length = 0;
  for (const pair of pairs) {
    const source = language === "zh-TW" ? pair.zh : pair.en;
    if (batch.length && (batch.length >= 20 || length + source.length > 3000)) {
      result.push(batch);
      batch = [];
      length = 0;
    }
    batch.push(pair);
    length += source.length;
  }
  if (batch.length) result.push(batch);
  return result;
}

async function translateBatch(batch, language) {
  const sourceLanguage = language === "zh-TW" ? "zh-CN" : "en";
  const protectedPairs = batch.map((pair) => protect(sourceLanguage === "en" ? pair.en : pair.zh, placeholders(pair.en)));
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const url = new URL("https://translate.googleapis.com/translate_a/t");
      url.searchParams.set("client", "gtx");
      url.searchParams.set("sl", sourceLanguage);
      url.searchParams.set("tl", language);
      url.searchParams.set("dt", "t");
      for (const pair of protectedPairs) url.searchParams.append("q", pair.text);
      const response = await fetch(url, { signal: AbortSignal.timeout(45_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const translated = await response.json();
      if (!Array.isArray(translated) || translated.length !== batch.length || translated.some((text) => typeof text !== "string")) throw new Error("Unexpected translation response");
      return translated.map((text, index) => {
        const restored = restore(text, protectedPairs[index].values);
        const before = placeholders(batch[index].en);
        const after = placeholders(restored).filter((token) => !token.includes("__PIB_BRAND_"));
        if (JSON.stringify(before.sort()) !== JSON.stringify(after.sort())) throw new Error(`Placeholder mismatch for ${language}: ${batch[index].en}\n${restored}`);
        return restored;
      });
    } catch (error) {
      if (attempt === 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
    }
  }
  throw new Error("unreachable");
}

async function mapLimit(items, limit, fn) {
  const result = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      result[index] = await fn(items[index], index);
    }
  }));
  return result;
}

function moduleText(catalogs) {
  return `// Generated by tools/ui-locale-generate.mjs. Runtime translation is entirely offline.\nexport const UI_LOCALES = ${JSON.stringify(catalogs, null, 2)};\n`;
}

function templateShape(text) {
  let result = "";
  let offset = 0;
  for (const span of placeholderSpans(text)) {
    result += text.slice(offset, span.index) + "${}";
    offset = span.index + span.token.length;
  }
  return result + text.slice(offset);
}

function rebindTranslation(sourcePair, translated, targetPair) {
  const sourcePlaceholders = placeholders(sourcePair.en);
  const targetPlaceholders = placeholders(targetPair.en);
  let result = "";
  let offset = 0;
  for (const span of placeholderSpans(translated)) {
    const sourceIndex = sourcePlaceholders.indexOf(span.token);
    result += translated.slice(offset, span.index) + (targetPlaceholders[sourceIndex] ?? span.token);
    offset = span.index + span.token.length;
  }
  return result + translated.slice(offset);
}

function canonicalizeTemplates(catalogs, pairs) {
  const groups = new Map();
  for (const pair of pairs.filter((pair) => pair.template)) {
    const shape = JSON.stringify([templateShape(pair.en), templateShape(pair.zh)]);
    if (!groups.has(shape)) groups.set(shape, []);
    groups.get(shape).push(pair);
  }
  for (const language of TRANSLATED_LANGUAGES) {
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const candidates = group.map((pair) => {
        const key = messageKey(pair.zh, pair.en);
        const translated = catalogs[language].templates[key];
        const leadingMismatch = /^\s/u.test(pair.en) !== /^\s/u.test(translated);
        const trailingMismatch = /\s$/u.test(pair.en) !== /\s$/u.test(translated);
        const reviewed = reviewedTranslations.some(([reviewedLanguage, zh, en]) => reviewedLanguage === language && zh === pair.zh && en === pair.en);
        return { pair, translated, rank: `${reviewed ? 0 : 1}${leadingMismatch || trailingMismatch ? 1 : 0}`, key };
      });
      candidates.sort((left, right) => left.rank.localeCompare(right.rank) || left.key.localeCompare(right.key));
      const canonical = candidates[0];
      for (const pair of group) {
        const key = messageKey(pair.zh, pair.en);
        const translated = rebindTranslation(canonical.pair, canonical.translated, pair);
        catalogs[language].templates[key] = translated;
        translationCache[`${language}:${key}`] = translated;
      }
    }
  }
}

export async function generate(pairs, output) {
  const catalogs = Object.fromEntries(TRANSLATED_LANGUAGES.map((language) => [language, { messages: {}, templates: {} }]));
  for (const language of TRANSLATED_LANGUAGES) {
    for (const pair of pairs) {
      const key = messageKey(pair.zh, pair.en);
      const cached = translationCache[`${language}:${key}`];
      if (cached) catalogs[language][pair.template ? "templates" : "messages"][key] = cached;
    }
  }
  const jobs = TRANSLATED_LANGUAGES.flatMap((language) => {
    const missing = pairs.filter((pair) => !translationCache[`${language}:${messageKey(pair.zh, pair.en)}`]);
    return batches(missing, language).map((batch, index) => ({ language, batch, index }));
  });
  let completed = 0;
  await mapLimit(jobs, 4, async ({ language, batch }) => {
    const translated = await translateBatch(batch, language);
    batch.forEach((pair, index) => {
      const key = messageKey(pair.zh, pair.en);
      catalogs[language][pair.template ? "templates" : "messages"][key] = translated[index];
      translationCache[`${language}:${key}`] = translated[index];
    });
    saveCache();
    completed++;
    if (completed % 20 === 0 || completed === jobs.length) console.log(`Translated ${completed}/${jobs.length} batches`);
  });
  canonicalizeTemplates(catalogs, pairs);
  for (const language of TRANSLATED_LANGUAGES) {
    for (const kind of ["messages", "templates"]) {
      catalogs[language][kind] = Object.fromEntries(Object.entries(catalogs[language][kind]).sort(([left], [right]) => left.localeCompare(right)));
    }
  }
  saveCache();
  writeFileSync(output, moduleText(catalogs));
  console.log(`Wrote ${pairs.length} messages in ${TRANSLATED_LANGUAGES.length} languages to ${output}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const desktopPairs = collectTextPairs([join(root, "apps/desktop/src/main"), join(root, "apps/desktop/src/renderer/src"), join(root, "apps/desktop/src/shared")]);
  const pluginPairs = collectTextPairs(["plugin-sdk", "plugin-top-tabs", "plugin-vertical-tabs", "plugin-tab-groups"].map((name) => join(root, "packages", name, "src")), true);
  const agentPairs = collectAgentTextPairs();
  console.log(`Collected ${desktopPairs.length} desktop, ${pluginPairs.length} plugin and ${agentPairs.length} agent messages`);
  await generate(desktopPairs, join(root, "apps/desktop/src/shared/ui-locales.ts"));
  await generate(pluginPairs, join(root, "packages/plugin-sdk/src/ui-locales.ts"));
  await generate(agentPairs, join(root, "packages/agent-core/src/ui-locales.ts"));
}
