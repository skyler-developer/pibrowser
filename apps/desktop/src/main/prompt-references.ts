// Validation of the pages a prompt references, at the IPC boundary (ExecPlan 2026-12-07-references-inline-context).
// The renderer names tabs and may send the text of a selection; everything else about a page is read by
// the agent itself, so only the shape is checked here.

import type { PromptReference } from "../shared/ipc";

export const MAX_PROMPT_REFERENCES = 10;
const MAX_REFERENCE_TITLE_CHARS = 300;
const MAX_REFERENCE_URL_CHARS = 2_000;
const MAX_REFERENCE_TEXT_CHARS = 20_000;
export const MAX_HTML_CONTENT_LENGTH = 100_000;

const record = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null);

/** Returns the well-formed references in order; a malformed entry makes the whole list invalid. */
export function parsePromptReferences(input: unknown): PromptReference[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error("无效的页面引用");
  if (input.length > MAX_PROMPT_REFERENCES) throw new Error(`最多引用 ${MAX_PROMPT_REFERENCES} 个页面`);
  return input.map((entry, index) => {
    const ref = record(entry);
    if (!ref) throw new Error(`无效的页面引用 #${index + 1}`);
    const tabId = ref.tabId;
    const title = ref.title;
    const url = ref.url;
    if (typeof tabId !== "string" || !tabId) throw new Error(`无效的页面引用 #${index + 1}：缺少标签页`);
    if (typeof title !== "string" || title.length > MAX_REFERENCE_TITLE_CHARS) throw new Error(`无效的页面引用 #${index + 1}：标题无效`);
    if (typeof url !== "string" || url.length > MAX_REFERENCE_URL_CHARS || URL.parse(url)?.protocol === "chrome-extension:") throw new Error(`无效的页面引用 #${index + 1}：地址无效`);
    if (ref.type === "webpage") return { type: "webpage", tabId, title, url };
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
