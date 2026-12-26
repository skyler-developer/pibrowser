// Page context extraction: a generic DOM -> markdown renderer plus per-site recipes that put
// site-specific content (e.g. bilibili subtitles) before the generic page text. Everything runs in
// the page through Playwright, so site data is read with the user's own login state and nothing is
// fetched outside the browser.

/// <reference lib="dom" />
import type { Page } from "playwright";

/** The content of one page, ready to be inlined into a model message. */
export interface PageContext {
  url: string;
  title: string;
  /** Markdown of the page; a matching recipe's section comes first. */
  markdown: string;
  /** Id of the recipe whose section leads the markdown. */
  recipe?: string;
}

/** A site-specific enrichment for pages under one domain. */
export interface SiteRecipe {
  id: string;
  matches(url: URL): boolean;
  /** The markdown section to put before the generic page text, or null when the page has nothing to add. */
  enrich(page: Page, base: { url: string; title: string }): Promise<string | null>;
}

/** Ceiling for the generic page text; longer pages are cut with a marker. */
export const DEFAULT_MAX_CHARS = 20_000;
/** Ceiling for a recipe section, so one long transcript cannot crowd out the prompt. */
export const RECIPE_MAX_LINES = 2_000;

// ---------------------------------------------------------------- generic DOM -> markdown

/** Serialised into the page by `page.evaluate`, so it must reference nothing from this module. */
export function domToMarkdown(maxChars: number): string {
  const BLOCK_TAGS = new Set(["ADDRESS", "ARTICLE", "BLOCKQUOTE", "DETAILS", "DIV", "DL", "DT", "DD", "FIELDSET", "FIGCAPTION", "FIGURE", "H1", "H2", "H3", "H4", "H5", "H6", "HR", "LI", "MAIN", "OL", "P", "PRE", "SECTION", "TABLE", "TBODY", "THEAD", "TR", "UL"]);
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "NAV", "ASIDE", "FOOTER", "SVG", "CANVAS", "IFRAME", "TEMPLATE", "FORM", "INPUT", "TEXTAREA", "SELECT", "BUTTON", "OPTION", "IMG", "VIDEO", "AUDIO"]);
  // One article is the page's content (a post, a story); several articles are a list page, where
  // reading only the first would silently drop every other item, so fall back to main or body.
  const articles = document.querySelectorAll("article");
  const root = (articles.length === 1 ? articles[0] : document.querySelector("main") || document.body) as HTMLElement | null;
  if (!root) return "";
  const out: string[] = [];
  const heading = (level: number, text: string) => out.push("", `${"#".repeat(level)} ${text}`);
  const hidden = (el: HTMLElement) => el.hidden || el.getAttribute("aria-hidden") === "true";
  const inline = (node: Node): string => {
    if (node.nodeType === 3) return (node.textContent || "").replace(/\s+/g, " ");
    if (node.nodeType !== 1) return "";
    const el = node as HTMLElement;
    if (SKIP_TAGS.has(el.tagName) || hidden(el)) return "";
    const inner = () => Array.from(el.childNodes).map(inline).join("");
    if (el.tagName === "A") {
      const href = el.getAttribute("href") || "";
      const text = inner().trim();
      return text && /^https?:\/\//.test(href) && text !== href ? `[${text}](${href})` : text;
    }
    if (el.tagName === "BR") return "\n";
    if (el.tagName === "CODE" && el.parentElement?.tagName !== "PRE") return `\`${el.textContent || ""}\``;
    return inner();
  };
  const list = (el: HTMLElement, indent: string): void => {
    let index = 0;
    for (const item of Array.from(el.children)) {
      if (item.tagName !== "LI") continue;
      index++;
      const own = Array.from(item.childNodes).filter((child) => !(child.nodeType === 1 && ((child as HTMLElement).tagName === "UL" || (child as HTMLElement).tagName === "OL"))).map(inline).join("").trim();
      out.push(`${indent}${el.tagName === "OL" ? `${index}. ` : "- "}${own}`);
      for (const nested of Array.from(item.children)) if (nested.tagName === "UL" || nested.tagName === "OL") list(nested as HTMLElement, `${indent}  `);
    }
  };
  const table = (el: HTMLElement): void => {
    const rows = Array.from(el.querySelectorAll("tr")).map((row) => Array.from(row.children).map((cell) => (cell.textContent || "").replace(/\s+/g, " ").trim()));
    const [head, ...body] = rows;
    if (!head) return;
    out.push("", `| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`);
    for (const row of body) out.push(`| ${row.join(" | ")} |`);
  };
  const quote = (el: HTMLElement): void => {
    const start = out.length;
    container(el, "");
    for (let i = start; i < out.length; i++) out[i] = out[i] ? `> ${out[i]}` : ">";
  };
  const container = (el: HTMLElement, indent: string): void => {
    let buffer = "";
    const flush = () => {
      if (buffer.trim()) out.push("", buffer.trim());
      buffer = "";
    };
    for (const child of Array.from(el.childNodes)) {
      const childTag = child.nodeType === 1 ? (child as HTMLElement).tagName : "";
      if (child.nodeType === 3 || !BLOCK_TAGS.has(childTag)) {
        buffer += inline(child);
        continue;
      }
      flush();
      block(child as HTMLElement, indent);
    }
    flush();
  };
  const block = (el: HTMLElement, indent: string): void => {
    if (SKIP_TAGS.has(el.tagName) || hidden(el)) return;
    const tag = el.tagName;
    if (/^H[1-6]$/.test(tag)) {
      const text = inline(el).replace(/\s+/g, " ").trim();
      if (text) heading(Number(tag[1]), text);
    } else if (tag === "P") {
      const text = inline(el).trim();
      if (text) out.push("", text);
    } else if (tag === "PRE") out.push("", "```\n" + (el.textContent || "").replace(/\n$/, "") + "\n```");
    else if (tag === "UL" || tag === "OL") list(el, indent);
    else if (tag === "TABLE") table(el);
    else if (tag === "BLOCKQUOTE") quote(el);
    else if (tag === "HR") out.push("", "---");
    else container(el, indent);
  };
  container(root, "");
  const title = document.title.trim();
  const markdown = (title ? `# ${title}\n` : "") + out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return markdown.length > maxChars ? `${markdown.slice(0, maxChars)}\n\n… [页面内容已截断，共 ${markdown.length} 字符]` : markdown;
}

/** Trims a string to a length, with a marker so the reader knows it was cut. */
export function clip(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n\n… [已截断，共 ${text.length} 字符]` : text;
}

// ---------------------------------------------------------------- bilibili

interface BilibiliSubtitle {
  lang: string;
  lines: { from: number; content: string }[];
}

interface BilibiliVideo {
  title: string;
  bvid: string;
  ownerName: string;
  description: string;
  subtitles: BilibiliSubtitle[];
}

/** Runs in the page: reads the video's state the player already loaded, asks the site's own API when
 * that state carries no subtitle URLs, then fetches each subtitle document. Nothing leaves the browser. */
async function readBilibiliVideo(maxLines: number): Promise<BilibiliVideo | null> {
  type State = { videoData?: { title?: string; bvid?: string; desc?: string; owner?: { name?: string }; aid?: number; pages?: { cid?: number }[] } };
  type Play = { data?: { subtitle?: { subtitles?: { lan_doc?: string; lan?: string; subtitle_url?: string }[] } } };
  const scope = window as unknown as { __INITIAL_STATE__?: State; __playinfo__?: Play };
  const video = scope.__INITIAL_STATE__?.videoData;
  if (!video) return null;
  const absolute = (url: string) => (url.startsWith("//") ? `https:${url}` : url);
  let tracks = (scope.__playinfo__?.data?.subtitle?.subtitles ?? []).map((track) => ({ lang: track.lan_doc || track.lan || "", url: absolute(track.subtitle_url || "") }));
  if (!tracks.length && video.aid && video.pages?.[0]?.cid) {
    try {
      const response = await fetch(`https://api.bilibili.com/x/player/wbi/v2?aid=${video.aid}&cid=${video.pages[0].cid}`, { credentials: "include" });
      const json = (await response.json()) as { data?: { subtitle?: { subtitles?: { lan_doc?: string; lan?: string; subtitle_url?: string }[] } } };
      tracks = (json.data?.subtitle?.subtitles ?? []).map((track) => ({ lang: track.lan_doc || track.lan || "", url: absolute(track.subtitle_url || "") }));
    } catch {
      tracks = [];
    }
  }
  const subtitles: BilibiliSubtitle[] = [];
  for (const track of tracks) {
    if (!track.url) continue;
    try {
      const response = await fetch(track.url);
      const json = (await response.json()) as { body?: { from?: number; content?: string }[] };
      const lines = (json.body ?? []).flatMap((line) => (typeof line.content === "string" && line.content.trim() ? [{ from: Number(line.from) || 0, content: line.content.trim() }] : []));
      subtitles.push({ lang: track.lang, lines: lines.slice(0, maxLines) });
    } catch {
      // A subtitle document that cannot be read is skipped; the page text is still sent.
    }
  }
  return { title: video.title || "", bvid: video.bvid || "", ownerName: video.owner?.name || "", description: video.desc || "", subtitles };
}

const timestamp = (seconds: number): string => {
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secondsText = String(total % 60).padStart(2, "0");
  return `${hours ? `${hours}:` : ""}${String(minutes).padStart(2, "0")}:${secondsText}`;
};

/** Renders the video's subtitles as the leading section of the page markdown. */
export function formatBilibili(video: BilibiliVideo): string | null {
  if (!video.subtitles.some((subtitle) => subtitle.lines.length)) return null;
  const lines = ["# 📹 视频字幕"];
  if (video.title) lines.push(`**视频标题:** ${video.title}`);
  if (video.ownerName) lines.push(`**UP主:** ${video.ownerName}`);
  if (video.bvid) lines.push(`**视频ID:** ${video.bvid}`);
  lines.push("**平台:** bilibili.com/video");
  if (video.description) lines.push("", "**简介:**", video.description);
  for (const subtitle of video.subtitles) {
    if (!subtitle.lines.length) continue;
    lines.push("", `## ${subtitle.lang || "字幕"}`);
    for (const line of subtitle.lines) lines.push(`**[${timestamp(line.from)}]** ${line.content}`);
  }
  return lines.join("\n");
}

const bilibili: SiteRecipe = {
  id: "bilibili",
  matches: (url) => /(^|\.)bilibili\.com$/.test(url.hostname) && /^\/video\//.test(url.pathname),
  async enrich(page) {
    const video = await page.evaluate(readBilibiliVideo, RECIPE_MAX_LINES).catch(() => null);
    return video ? formatBilibili(video) : null;
  },
};

/** Built-in recipes, tried in order; the first match wins. */
export const SITE_RECIPES: readonly SiteRecipe[] = [bilibili];

export function siteRecipeFor(url: string): SiteRecipe | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  return SITE_RECIPES.find((recipe) => recipe.matches(parsed));
}

// ---------------------------------------------------------------- entry point

/** Reads a page into markdown: the site recipe's section (when the page is under one) followed by the
 * generic text of the page. A DOM read that fails rejects instead of returning an empty page, so
 * callers can surface the failure (a reference becomes an unavailable note). */
export async function extractPageContext(page: Page, { maxChars = DEFAULT_MAX_CHARS }: { maxChars?: number } = {}): Promise<PageContext> {
  const url = page.url();
  const title = await page.title().catch(() => "");
  const recipe = siteRecipeFor(url);
  const section = recipe ? await recipe.enrich(page, { url, title }).catch(() => null) : null;
  const generic = await page.evaluate(domToMarkdown, maxChars);
  const markdown = section && generic ? `${section}\n\n# 📄 页面内容\n${generic}` : section || generic;
  return { url, title, markdown, ...(recipe && section ? { recipe: recipe.id } : {}) };
}
