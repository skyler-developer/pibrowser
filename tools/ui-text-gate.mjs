// UI text gate (ExecPlan 2026-12-14-ui-language): finds user-visible Chinese text in the renderer that is
// not written through t("中文", "English"). It reads the TypeScript syntax tree, so comments, identifiers
// and settings search keywords are never reported; a string the UI does not show is exempted by a
// "not-ui-text:" comment on its line. Used by tools/ui-language.test.mjs.
import { createRequire } from "node:module";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const ts = createRequire(join(root, "package.json"))("typescript");
const ZH = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;
/** The product name is the same in every language. */
const hasZh = (text) => ZH.test(text.replace(/PI 浏览器/g, ""));

/** Every renderer source file. */
function sources(dir = join(root, "apps/desktop/src/renderer/src")) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (/\.tsx?$/.test(entry) && !/\.d\.ts$/.test(entry) && !/ui-text\.ts$/.test(entry) && !/ui-locales\.ts$/.test(entry)) out.push(path);
  }
  return out;
}

/** The string-like nodes of a file that carry UI text: { key, start } each. */
function textNodes(sourceFile) {
  const found = [];
  const visit = (node) => {
    let inTextCall = false;
    for (let ancestor = node; ancestor.parent; ancestor = ancestor.parent) {
      const call = ancestor.parent;
      if (ts.isCallExpression(call) && call.expression.getText(sourceFile) === "t" && call.arguments.includes(ancestor)) inTextCall = true;
    }
    if (ts.isJsxText(node)) {
      const text = node.getText(sourceFile);
      if (hasZh(text.trim())) found.push({ kind: "jsx-text", key: text.trim(), start: node.getStart(sourceFile), end: node.getEnd(), node });
    } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const isKeywordList = ts.isPropertyAssignment(node.parent) && node.parent.name.getText(sourceFile) === "keywords";
      if (hasZh(node.text) && !inTextCall && !isKeywordList) {
        const attribute = ts.isJsxAttribute(node.parent);
        found.push({ kind: attribute ? "jsx-attribute" : "string", key: node.text, start: node.getStart(sourceFile), end: node.getEnd(), node });
      }
    } else if (ts.isTemplateExpression(node)) {
      const text = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join("");
      if (hasZh(text) && !inTextCall) found.push({ kind: "template", key: text, start: node.getStart(sourceFile), end: node.getEnd(), node });
    }
    // A JSX element whose children are only text and {expressions} reads as one sentence.
    if ((ts.isJsxElement(node) || ts.isJsxFragment(node)) && node.children.some((child) => ts.isJsxText(child) && hasZh(child.getText(sourceFile)))) {
      const children = node.children.filter((child) => !(ts.isJsxText(child) && !child.getText(sourceFile).trim()));
      if (children.every((child) => ts.isJsxText(child) || (ts.isJsxExpression(child) && child.expression))) {
        const key = children.map((child) => (ts.isJsxText(child) ? child.getText(sourceFile) : `\${${child.expression.getText(sourceFile)}}`)).join("").trim();
        const first = children[0];
        const last = children[children.length - 1];
        const texts = found.filter((entry) => entry.kind === "jsx-text" && entry.start >= first.getStart(sourceFile) && entry.end <= last.getEnd());
        if (texts.length && texts.every((entry) => entry.key === entry.node.getText(sourceFile).trim())) {
          for (const entry of texts) entry.kind = "merged-away";
          found.push({ kind: "jsx-sentence", key, start: first.getStart(sourceFile), end: last.getEnd(), node: first });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found.filter((entry) => entry.kind !== "merged-away").filter((entry) => !found.some((other) => other !== entry && other.kind !== "jsx-text" && other.start <= entry.start && other.end >= entry.end && (other.kind === "template" || other.kind === "jsx-sentence")));
}

/** The Chinese texts of the renderer that are not written through t(): "file:line text", for the files
 * not listed in `pending`. */
export function untranslated(pending = [], directories = [join(root, "apps/desktop/src/renderer/src")]) {
  const failures = [];
  for (const directory of directories) {
    for (const path of sources(directory)) {
      if (pending.some((name) => path.endsWith(name))) continue;
      const source = readFileSync(path, "utf8");
      const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const lines = source.split("\n");
      for (const entry of textNodes(file)) {
        const line = source.slice(0, entry.start).split("\n").length;
        if (!lines[line - 1].includes("not-ui-text:")) failures.push(`${relative(root, path)}:${line} ${entry.key}`);
      }
    }
  }
  return failures;
}

/** Bundled product plugins use the same source-pair contract through the SDK's t(language, zh, en). */
export function untranslatedProductText() {
  return untranslated([], ["plugin-sdk", "plugin-top-tabs", "plugin-vertical-tabs", "plugin-tab-groups"].map((name) => join(root, "packages", name, "src")));
}
