const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/iu;

/** A portable local file name: no path/control characters, Windows device names or trailing dots. */
export function safeFileName(raw: string, fallback = "download"): string {
  const cleaned = raw.normalize("NFC").replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, "-").trim().replace(/[. ]+$/g, "");
  const name = cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : fallback;
  return WINDOWS_RESERVED.test(name) ? `_${name}` : name;
}

/** The name a save dialog offers for a web address: its last path segment, or "download". */
export function downloadFileName(url: string): string {
  let name = "";
  if (/^https?:/i.test(url)) {
    try {
      name = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
    } catch {
      name = (url.split(/[?#]/)[0] ?? "").split("/").pop() ?? "";
    }
  }
  return safeFileName(name);
}
