// Redaction helpers for everything the network log stores: secret-looking keys and URL userinfo
// never reach a log file. Headers are never recorded; these helpers cover query parameters, JSON
// bodies, plain text bodies and form bodies.

/** Key names whose values are secrets wherever they appear (compared without punctuation). */
const SENSITIVE_KEYS = ["password", "passwd", "passcode", "token", "secret", "apikey", "accesskey", "privatekey", "authorization", "credential", "credentials", "assertion", "signature", "session", "sessionid", "otp"];
/** Names that are secrets only as the whole key: suffix matching would also hide ordinary fields
 * such as `zipcode`, `statusCode` or `design`. `code` is deliberately not here: a JSON API body's
 * `code` field is commonly a status code, so it is masked only in URLs and plain text below. */
const EXACT_SENSITIVE_KEYS = ["sig", "authcode", "oauthcode", "authorizationcode"];
/** The same names as they appear in raw text, where punctuation and case have not been normalised;
 * the ambiguous exact names also match after their common prefixes (`auth_code`, `oauth_code`). */
const SECRET_KEY_PATTERN = ["password", "passwd", "passcode", "token", "secret", "api[_-]?key", "access[_-]?key", "private[_-]?key", "authorization", "credential", "assertion", "signature", "session(?:[_-]?id)?", "otp", "(?:auth|oauth|authorization)[_-]?code", "code", "sig"].join("|");
export const MASK = "***";
/** Single string values inside JSON bodies are cut here so that every line of a detail file stays short. */
const MAX_VALUE_CHARS = 16 * 1024;

export function isSensitive(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return EXACT_SENSITIVE_KEYS.includes(normalized) || SENSITIVE_KEYS.some((candidate) => normalized === candidate || normalized.endsWith(candidate));
}

/** Query parameters and form fields: a bare `code` is an OAuth authorization code there, so it is
 * masked in URLs and plain text even though JSON bodies keep their response status field. */
function isSensitiveField(key: string): boolean {
  return isSensitive(key) || key.toLowerCase().replace(/[^a-z0-9]/g, "") === "code";
}

/** Masks the values of secret-looking query parameters and strips authority userinfo
 * (`user:pass@host` never reaches the log); keeps everything else as sent. */
export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.username = "";
    parsed.password = "";
    for (const key of [...parsed.searchParams.keys()]) {
      if (isSensitiveField(key)) parsed.searchParams.set(key, MASK);
    }
    return parsed.toString();
  } catch {
    // An unparseable string has no reliable authority to strip userinfo from; only the
    // secret-looking parameter values are masked here.
    return url.replace(new RegExp(`([?&][^=&#]*(?:${SECRET_KEY_PATTERN})[^=&#]*=)[^&#]*`, "gi"), `$1${MASK}`);
  }
}

export function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactValue);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      // A secret-looking key hides its whole value: a credential sent as a list or a nested
      // object (`{"token": ["…"]}`, `{"password": {"value": "…"}}`) is as secret as a string one.
      out[key] = isSensitive(key) && inner !== null && inner !== undefined ? MASK : redactValue(inner);
    }
    return out;
  }
  if (typeof value === "string" && value.length > MAX_VALUE_CHARS) return `${value.slice(0, MAX_VALUE_CHARS)}…[truncated]`;
  return value;
}

/** Masks the value of secret-looking keys in plain text: `key: "v"`, `key='v'`, `key=v`, `<key>v</key>`. */
export function redactText(text: string): string {
  const pairs = text.replace(new RegExp(`(["']?[\\w-]*(?:${SECRET_KEY_PATTERN})["']?\\s*[:=]\\s*)(?:"([^"]*)"|'([^']*)'|([^\\s&,;}\\]]+))`, "gi"), (_match: string, lead: string, double: string | undefined, single: string | undefined, bare: string | undefined) => {
    if (bare !== undefined) return `${lead}${MASK}`;
    return `${lead}${double !== undefined ? `"${MASK}"` : `'${MASK}'`}`;
  });
  return pairs.replace(new RegExp(`(<[\\w-]*(?:${SECRET_KEY_PATTERN})>)[^<]*(<\\/[\\w-]+>)`, "gi"), `$1${MASK}$2`);
}
