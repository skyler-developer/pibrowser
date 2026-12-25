// Validate composer references at the IPC boundary. Page contents and local file contents are
// read by the agent rather than by the picker.

import { isAbsolute } from "node:path";
import { ELEMENT_REFERENCE_STALE, MAX_PROMPT_REFERENCES, type PageElementReference, type PromptReference } from "../shared/ipc";
import { isDevelopmentPage } from "../shared/address";

export { MAX_PROMPT_REFERENCES };
const MAX_REFERENCE_TITLE_CHARS = 300;
const MAX_REFERENCE_URL_CHARS = 2_000;
const MAX_REFERENCE_TEXT_CHARS = 20_000;
export const MAX_HTML_CONTENT_LENGTH = 100_000;

const record = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null);

export function isElementPickId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

export class StaleElementReferenceError extends Error {
  readonly nodeIds: readonly string[];

  constructor(nodeIds: readonly string[]) {
    super(ELEMENT_REFERENCE_STALE + "[" + nodeIds.join(",") + "]");
    this.nodeIds = nodeIds;
  }
}

export function parseElementTarget(input: unknown): PageElementReference["element"] | null {
  const value = record(input);
  if (!value) return null;
  const { tag, role, name, region, selector, match, nodeId } = value;
  if (typeof tag !== "string" || !/^[a-z][a-z0-9-]{0,79}$/.test(tag)
    || typeof role !== "string" || role.length > 40 || typeof name !== "string" || name.length > 120
    || typeof region !== "string" || region.length > 120
    || typeof selector !== "string" || !selector || selector.length > 1024 || selector.includes("\0")
    || (match !== "attribute" && match !== "semantic" && match !== "node") || !isElementPickId(nodeId)) return null;
  return { tag, role, name, region, selector, match, nodeId };
}

/** Returns the well-formed references in order; a malformed entry makes the whole list invalid. */
export function parsePromptReferences(input: unknown): PromptReference[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error("无效的页面引用");
  if (input.length > MAX_PROMPT_REFERENCES) throw new Error(`最多添加 ${MAX_PROMPT_REFERENCES} 条引用`);
  return input.map((entry, index) => {
    const ref = record(entry);
    if (!ref) throw new Error(`无效的页面引用 #${index + 1}`);
    if (ref.type === "file" || ref.type === "folder") {
      if (typeof ref.path !== "string" || ref.path.length > 32_767 || ref.path.includes("\0") || !isAbsolute(ref.path)) {
        throw new Error(`无效的本地引用 #${index + 1}`);
      }
      return { type: ref.type, path: ref.path };
    }
    const tabId = ref.tabId;
    const title = ref.title;
    const url = ref.url;
    if (typeof tabId !== "string" || !tabId) throw new Error(`无效的页面引用 #${index + 1}：缺少标签页`);
    if (typeof title !== "string" || title.length > MAX_REFERENCE_TITLE_CHARS) throw new Error(`无效的页面引用 #${index + 1}：标题无效`);
    if (typeof url !== "string" || url.length > MAX_REFERENCE_URL_CHARS || URL.parse(url)?.protocol === "chrome-extension:") throw new Error(`无效的页面引用 #${index + 1}：地址无效`);
    if (ref.type === "webpage") return { type: "webpage", tabId, title, url };
    if (ref.type === "element") {
      const element = parseElementTarget(ref.element);
      if (!element || !isDevelopmentPage(url) || !isElementPickId(ref.tabInstance)) throw new Error(`无效的元素引用 #${index + 1}`);
      return { type: "element", tabId, tabInstance: ref.tabInstance, url, title, element };
    }
    if (ref.type === "selection") {
      const text = ref.text;
      if (typeof text !== "string" || !text.trim() || text.length > MAX_REFERENCE_TEXT_CHARS) throw new Error(`无效的页面引用 #${index + 1}：选区无效`);
      return { type: "selection", tabId, title, url, text };
    }
    throw new Error(`无效的页面引用 #${index + 1}：类型无效`);
  });
}

/** The draft's structured form; only its length is bounded, the agent never interprets it. */
export function parsePromptHtmlContent(input: unknown): string | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== "string" || input.length > MAX_HTML_CONTENT_LENGTH) throw new Error("无效的草稿内容");
  return input || undefined;
}
