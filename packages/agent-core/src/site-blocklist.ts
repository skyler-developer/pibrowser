// The site blocklist: domains the user declared off-limits to the agent (settings page). Navigation and
// any tool call that carries a URL to such a host are withheld in both modes. Matching is by host
// suffix, so "example.com" covers "mail.example.com". Hosts compare without their port: a site is
// blocked on every port, and `URL.host` (unlike `URL.hostname`) keeps a non-default port attached.

import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

export interface SiteBlocklistOptions {
  /** Current list; read on every call so settings changes apply immediately. */
  blockedSites(): readonly string[];
  /** Called for every refused call so the host can show it. */
  onBlocked(info: { host: string }): void;
}

/** A host or host:port as the lowercase hostname without brackets, trailing dot or port. */
function normalizeHost(raw: string): string {
  const trimmed = raw.trim().toLowerCase().replace(/\.$/, "");
  if (!trimmed) return "";
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end > 1 ? trimmed.slice(0, end + 1) : "";
  }
  return trimmed.replace(/:\d+$/, "");
}

/** One blocklist entry as the hostname it names, without a scheme, `www.` prefix, path or port. */
function normalizeDomain(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "";
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    return new URL(candidate).hostname.replace(/^www\./, "").replace(/\.$/, "");
  } catch {
    // A hand-edited entry that does not parse as a URL host keeps the plain suffix rules.
    return trimmed.replace(/^www\./, "").replace(/\/.*$/, "").replace(/:\d+$/, "");
  }
}

/** True when `host` equals or is a subdomain of one of the blocked domains. */
export function isBlockedHost(host: string, blocked: readonly string[]): boolean {
  const h = normalizeHost(host);
  if (!h) return false;
  return blocked.some((raw) => {
    const domain = normalizeDomain(raw);
    if (!domain) return false;
    return h === domain || h.endsWith(`.${domain}`);
  });
}

/** Withholds tool calls whose `url` points at a blocked site. */
export function createSiteBlocklist(options: SiteBlocklistOptions): ExtensionFactory {
  return (pi) => {
    pi.on("tool_call", (event) => {
      const url = (event.input as { url?: unknown } | undefined)?.url;
      if (typeof url !== "string") return undefined;
      let host: string;
      try {
        host = new URL(url).hostname;
      } catch {
        return undefined;
      }
      if (!isBlockedHost(host, options.blockedSites())) return undefined;
      options.onBlocked({ host });
      return { block: true, reason: `${host} is on the user's list of sites the agent may not access. Tell the user and stop.` };
    });
  };
}
