// Search-engine suggestions for the omnibox dropdown (matrix D4), fetched in the main process so
// the renderer never talks to third parties (no CORS, and requests stay off the page's network).

import { session } from "electron";
import type { SearchEngine } from "../shared/ipc";

const TIMEOUT_MS = 1500;
const BING_TIMEOUT_MS = 3500;

/** The engine's name as Chrome's omnibox shows it next to the first suggestion. */
export const ENGINE_SEARCH_NAMES: Record<SearchEngine, string> = {
  google: "Google",
  duckduckgo: "DuckDuckGo",
  bing: "Microsoft Bing",
};

const SUGGEST_URL: Record<SearchEngine, (query: string) => string> = {
  google: (query) => `https://suggestqueries.google.com/complete/search?client=firefox&q=${encodeURIComponent(query)}`,
  duckduckgo: (query) => `https://duckduckgo.com/ac/?type=list&q=${encodeURIComponent(query)}`,
  bing: (query) => `https://api.bing.com/osjson.aspx?query=${encodeURIComponent(query)}`,
};

/** Returns up to `limit` suggestions; network failure degrades to an empty list (the dropdown
 * still shows history rows). `includeQuery` keeps a suggestion equal to the query, which the omnibox
 * shows as Chrome does (first row, with the engine's name); the new-tab composer drops it. */
export async function fetchSuggestions(query: string, engine: SearchEngine, limit = 5, includeQuery = false): Promise<string[]> {
  const text = query.trim();
  if (!text) return [];
  try {
    // Bing's browser autocomplete endpoint can return 204 for Node's default user agent.
    // Keep the actual Chromium version and platform, without Electron/app branding.
    const headers = engine === "bing" ? {
      "User-Agent": session.defaultSession.getUserAgent().replace(/(\(KHTML, like Gecko\)).*?( Chrome\/[\d.]+).*?( Safari\/[\d.]+).*$/, "$1$2$3"),
    } : undefined;
    const timeout = engine === "bing" ? BING_TIMEOUT_MS : TIMEOUT_MS;
    const response = await fetch(SUGGEST_URL[engine](text), { headers, signal: AbortSignal.timeout(timeout) });
    if (!response.ok || response.status === 204) return [];
    const body = (await response.json()) as unknown;
    return parseSuggestions(body, text, limit, includeQuery);
  } catch {
    return [];
  }
}

/** Google (client=firefox) and Bing return [query, [suggestions]]; DuckDuckGo returns [{phrase}]. */
function parseSuggestions(body: unknown, query: string, limit: number, includeQuery: boolean): string[] {
  let items: unknown[] = [];
  if (Array.isArray(body) && Array.isArray(body[1])) items = body[1];
  else if (Array.isArray(body)) items = body;
  const typed = query.toLowerCase();
  const out: string[] = [];
  for (const item of items) {
    const text = typeof item === "string" ? item : item && typeof item === "object" && "phrase" in item ? String((item as { phrase: unknown }).phrase) : "";
    if (text && (includeQuery || text.toLowerCase() !== typed) && !out.includes(text)) out.push(text);
    if (out.length >= limit) break;
  }
  return out;
}
