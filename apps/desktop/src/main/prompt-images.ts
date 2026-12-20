// Validation of the images a prompt carries from the renderer, and the file names they are stored
// under in the task directory. The renderer is outside the trust boundary, so shape, MIME type,
// encoding and size are checked here before anything reaches the task store or the agent.

import type { PromptImage, TaskAttachment } from "../shared/ipc";

/** Images one prompt may carry; more are refused so a paste cannot flood the model context. */
export const MAX_PROMPT_IMAGES = 9;
/** Decoded byte limit per image. pi resizes oversized images for the model, but the original bytes
 * cross IPC and land on disk, so an extreme paste is refused up front. */
const MAX_PROMPT_IMAGE_BYTES = 20 * 1024 * 1024;
/** Decoded byte limit for one prompt's images together: they are read back as data URLs by every
 * history replay of the conversation. */
const MAX_PROMPT_TOTAL_BYTES = 50 * 1024 * 1024;
/** Display names are shown in tooltips and history only; longer ones are cut. */
const MAX_NAME_LENGTH = 255;

const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

/** Validates the `images` field of a prompt IPC call. Absent or empty means no images. Only the
 * four types pi resizes for the model are accepted; anything else `image/*` (SVG, AVIF) is refused. */
export function parsePromptImages(input: unknown): PromptImage[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error("无效的图片列表");
  if (input.length > MAX_PROMPT_IMAGES) throw new Error(`一次最多发送 ${MAX_PROMPT_IMAGES} 张图片`);
  const images = input.map((entry, index) => {
    const n = index + 1;
    if (!entry || typeof entry !== "object") throw new Error(`第 ${n} 张图片格式无效`);
    const { name, mimeType, data } = entry as Record<string, unknown>;
    if (typeof mimeType !== "string" || EXTENSIONS[mimeType.toLowerCase()] === undefined) throw new Error(`第 ${n} 张图片的类型无效`);
    if (typeof data !== "string" || data.length === 0 || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error(`第 ${n} 张图片的数据无效`);
    const bytes = data.length / 4 * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
    if (bytes > MAX_PROMPT_IMAGE_BYTES) throw new Error(`第 ${n} 张图片超过 ${MAX_PROMPT_IMAGE_BYTES / 1024 / 1024} MB`);
    const label = typeof name === "string" && name.trim() ? name.trim() : "image.png";
    return { name: label.slice(0, MAX_NAME_LENGTH), mimeType: mimeType.toLowerCase(), data };
  });
  const total = images.reduce((sum, image) => sum + image.data.length / 4 * 3, 0);
  if (total > MAX_PROMPT_TOTAL_BYTES) throw new Error(`一次发送的图片总大小不能超过 ${MAX_PROMPT_TOTAL_BYTES / 1024 / 1024} MB`);
  return images;
}

/** Upper bound for the draft's text form; it is typed text and file names, never a payload. */
const MAX_MARKUP_LENGTH = 64 * 1024;

/** Validates the `markup` field of a prompt IPC call (see `TaskMeta.markup`); absent or unusable means none. */
export function parsePromptMarkup(input: unknown): string | undefined {
  if (typeof input !== "string" || input.length > MAX_MARKUP_LENGTH) return undefined;
  return input || undefined;
}

/** The task-directory record of a prompt image: `attachment-<n>.<ext>`, extension by MIME type. */
export function attachmentFor(index: number, image: PromptImage): TaskAttachment {
  return { file: `attachment-${index + 1}.${EXTENSIONS[image.mimeType] ?? "bin"}`, name: image.name, mimeType: image.mimeType };
}
