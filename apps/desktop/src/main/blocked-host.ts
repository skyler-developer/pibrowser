// Shell-side site blocklist matching for task and popup navigation checks. The rules mirror
// agent-core's site-blocklist (the shell cannot import agent-core values), so both layers agree
// on hand-edited entries that do not parse as a URL.

/** One blocklist entry as the hostname it names, without a scheme, `www.` prefix, path or port. */
function normalizeBlockedDomain(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "";
  // A bare IPv6 literal (`::1`, `2001:db8::1`) is not a URL host until bracketed; `URL.hostname`
  // keeps the brackets on an IPv6 host, so the entry is compared in that form (mirrors agent-core).
  const ipv6Literal = trimmed.includes(":") && !trimmed.startsWith("[") && /^[0-9a-f:]+$/i.test(trimmed);
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${ipv6Literal ? `[${trimmed}]` : trimmed}`;
  try {
    return new URL(candidate).hostname.replace(/^www\./, "").replace(/\.$/, "");
  } catch {
    // A hand-edited entry that does not parse as a URL host keeps the plain suffix rules.
    return trimmed.replace(/^www\./, "").replace(/\/.*$/, "").replace(/:\d+$/, "");
  }
}

/** The navigating host when it equals or is a subdomain of a blocked entry, else undefined. */
export function blockedTaskHost(url: string, domains: readonly string[]): string | undefined {
  const host = URL.parse(url)?.hostname.replace(/\.$/, "");
  if (!host) return;
  return domains.some((entry) => {
    const domain = normalizeBlockedDomain(entry);
    return domain && (host === domain || host.endsWith(`.${domain}`));
  }) ? host : undefined;
}
