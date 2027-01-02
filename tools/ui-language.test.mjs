import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { untranslated, untranslatedProductText } from "./ui-text-gate.mjs";
import { collectAgentTextPairs, collectTextPairs, messageKey, placeholderSpans, placeholders } from "./ui-locale-generate.mjs";

register("./ts-resolve.mjs", import.meta.url);
const { t: productText } = await import("../packages/plugin-sdk/src/product-ui.ts");
const { UI_LOCALES: pluginLocales } = await import("../packages/plugin-sdk/src/ui-locales.ts");
const { UI_LOCALES: agentLocales } = await import("../packages/agent-core/src/ui-locales.ts");
const { t: agentText } = await import("../packages/agent-core/src/ui-text.ts");
const { UI_LOCALES: desktopLocales } = await import("../apps/desktop/src/shared/ui-locales.ts");
const { UI_LANGUAGES, uiDirection, uiLanguageOf, uiText } = await import("../apps/desktop/src/shared/ui-language.ts");
const root = fileURLToPath(new URL("../", import.meta.url));
const translatedLanguages = UI_LANGUAGES.filter((language) => language !== "zh" && language !== "en");
const desktopPairs = collectTextPairs(["apps/desktop/src/main", "apps/desktop/src/renderer/src", "apps/desktop/src/shared"].map((path) => join(root, path)));
const pluginPairs = collectTextPairs(["plugin-sdk", "plugin-top-tabs", "plugin-vertical-tabs", "plugin-tab-groups"].map((name) => join(root, "packages", name, "src")), true);
const agentPairs = collectAgentTextPairs();

test("renderer UI text has Chinese and English source pairs", () => {
  assert.deepEqual(untranslated(), []);
});

test("bundled product plugin UI text has Chinese and English source pairs", () => {
  assert.deepEqual(untranslatedProductText(), []);
});

test("product plugins use one consistent fallback when an older host omits the language", () => {
  assert.equal(productText(undefined, "新标签页", "New Tab"), "新标签页");
  assert.equal(productText("zh", "新标签页", "New Tab"), "新标签页");
  assert.equal(productText("en", "新标签页", "New Tab"), "New Tab");
});

function checkCatalog(pairs, catalogs) {
  for (const language of translatedLanguages) {
    const catalog = catalogs[language];
    assert.equal(Object.keys(catalog.messages).length + Object.keys(catalog.templates).length, pairs.length, `${language} catalog is current`);
    for (const pair of pairs) {
      const translated = catalog[pair.template ? "templates" : "messages"][messageKey(pair.zh, pair.en)];
      assert.equal(typeof translated, "string", `${language}: ${pair.en}`);
      assert.ok(translated.trim(), `${language}: ${pair.en} is not empty`);
      assert.ok(!translated.includes("__PIB_BRAND_"), `${language}: ${pair.en} has no protected token`);
      if (pair.template) assert.deepEqual(placeholders(translated).sort(), placeholders(pair.en).sort(), `${language}: ${pair.en} preserves placeholders`);
    }
  }
}

test("every source pair has a complete offline catalog in all major UI languages", () => {
  checkCatalog(desktopPairs, desktopLocales);
  checkCatalog(pluginPairs, pluginLocales);
  checkCatalog(agentPairs, agentLocales);
});

test("runtime catalogs localize static and variable messages", () => {
  const templateKey = messageKey("移除“${name}”？", "Remove ${name}?");
  for (const language of translatedLanguages) {
    assert.equal(uiText(language, "设置", "Settings"), desktopLocales[language].messages[messageKey("设置", "Settings")]);
    const expected = desktopLocales[language].templates[templateKey].replace("${name}", "Example");
    assert.equal(uiText(language, "移除“Example”？", "Remove Example?"), expected);
    assert.equal(productText(language, "新标签页", "New Tab"), pluginLocales[language].messages[messageKey("新标签页", "New Tab")]);
  }
  assert.equal(uiText("fr", "中文", "A runtime-only fallback"), "A runtime-only fallback");
});

function fillPlaceholders(text, replace) {
  let result = "";
  let offset = 0;
  for (const [index, span] of placeholderSpans(text).entries()) {
    result += text.slice(offset, span.index) + replace(span.token, index);
    offset = span.index + span.token.length;
  }
  return result + text.slice(offset);
}

function checkRoundTrips(pairs, catalogs, localize) {
  for (const language of translatedLanguages) {
    for (const pair of pairs) {
      const translated = catalogs[language][pair.template ? "templates" : "messages"][messageKey(pair.zh, pair.en)];
      if (!pair.template) {
        assert.equal(localize(language, pair.zh, pair.en), translated, `${language}: ${pair.en}`);
        continue;
      }
      const sourcePlaceholders = placeholders(pair.en);
      const unique = [...new Set(sourcePlaceholders)];
      const values = sourcePlaceholders.map((placeholder) => `Value${unique.indexOf(placeholder) + 1}`);
      const en = fillPlaceholders(pair.en, (_placeholder, index) => values[index]);
      const zh = fillPlaceholders(pair.zh, (_placeholder, index) => values[index]);
      const expected = fillPlaceholders(translated, (placeholder) => {
        const sourceIndex = sourcePlaceholders.indexOf(placeholder);
        return sourceIndex < 0 ? "" : values[sourceIndex];
      });
      assert.equal(localize(language, zh, en), expected, `${language}: ${pair.en}`);
    }
  }
}

test("every static and template catalog entry round-trips through its runtime", () => {
  checkRoundTrips(desktopPairs, desktopLocales, uiText);
  checkRoundTrips(pluginPairs, pluginLocales, productText);
  checkRoundTrips(agentPairs, agentLocales, agentText);
});

test("major locales and text direction are mapped explicitly", () => {
  assert.equal(uiLanguageOf("zh-Hant-TW"), "zh-TW");
  assert.equal(uiLanguageOf("zh-Hans-HK"), "zh");
  assert.equal(uiLanguageOf("pt-BR"), "pt");
  assert.equal(uiLanguageOf("es-419"), "es");
  assert.equal(uiLanguageOf("id-ID"), "id");
  assert.equal(uiLanguageOf("ar-EG"), "ar");
  assert.equal(uiLanguageOf("hi-IN"), "hi");
  assert.equal(uiLanguageOf("nl-NL"), "en");
  assert.equal(uiDirection("ar"), "rtl");
  assert.equal(uiDirection("ja"), "ltr");
});
