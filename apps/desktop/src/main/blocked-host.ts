// Shell-side site blocklist matching for task and popup navigation checks. The rules mirror
// agent-core's site-blocklist (the shell cannot import agent-core values), so both layers agree
// on hand-edited entries that do not parse as a URL.

/** One blocklist entry as the hostname it names, without a scheme, `www.` prefix, path or port. */
function normalizeBlockedDomain(raw: string): string {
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

/** The navigating host when it equals or is a subdomain of a blocked entry, else undefined. */
export function blockedTaskHost(url: string, domains: readonly string[]): string | undefined {
  const host = URL.parse(url)?.hostname.replace(/\.$/, "");
  if (!host) return;
  return domains.some((entry) => {
    const domain = normalizeBlockedDomain(entry);
    return domain && (host === domain || host.endsWith(`.${domain}`));
  }) ? host : undefined;
}
