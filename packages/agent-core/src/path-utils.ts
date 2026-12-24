import { posix, win32 } from "node:path";

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/iu;

/** Makes one already-validated relative name segment usable on Windows. */
export function normalizePathSegment(segment: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") return segment;
  const cleaned = segment.replace(/[. ]+$/g, "");
  if (!cleaned || /[/\\:*?"<>|\u0000-\u001f]/u.test(cleaned)) {
    throw new Error(`Invalid Windows file name: ${JSON.stringify(segment)}`);
  }
  return WINDOWS_RESERVED.test(cleaned) ? `_${cleaned}` : cleaned;
}

/** Whether target is root or one of its descendants, using Windows' case-insensitive path rules. */
export function isPathInside(root: string, target: string, platform: NodeJS.Platform = process.platform): boolean {
  const paths = platform === "win32" ? win32 : posix;
  const local = paths.relative(paths.resolve(root), paths.resolve(target));
  return local === "" || (local !== ".." && !local.startsWith(`..${paths.sep}`) && !paths.isAbsolute(local));
}
