// The panel's local image preview: images only, by content, inside the roots the reveal action
// accepts, read through the main process. Run with: pnpm test

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { register } from "node:module";

// Main-process sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

const { previewLocalImage, PREVIEW_MAX_BYTES } = await import("../apps/desktop/src/main/local-file-preview.ts");

const root = mkdtempSync(join(tmpdir(), "pibrowser-preview-root-"));
const second = mkdtempSync(join(tmpdir(), "pibrowser-preview-second-"));
const outside = mkdtempSync(join(tmpdir(), "pibrowser-preview-outside-"));
after(() => {
  for (const directory of [root, second, outside]) rmSync(directory, { recursive: true, force: true });
});

/** A BMP file header: "BM", the file size, an empty reserved field and the pixel offset. */
function bmpHeader(size, offset) {
  const header = Buffer.alloc(14);
  header.write("BM", 0, "latin1");
  header.writeUInt32LE(size, 2);
  header.writeUInt32LE(0, 6);
  header.writeUInt32LE(offset, 10);
  return header;
}

/** A PNG signature and IHDR chunk announcing `width` x `height`; the pixels themselves are not built. */
function pngHeader(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  const length = Buffer.alloc(4);
  length.writeUInt32BE(ihdr.length);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), length, Buffer.from("IHDR", "latin1"), ihdr]);
}

/** A GIF header announcing `width` x `height`. */
function gifHeader(width, height) {
  const size = Buffer.alloc(4);
  size.writeUInt16LE(width, 0);
  size.writeUInt16LE(height, 2);
  return Buffer.concat([Buffer.from("GIF89a", "latin1"), size]);
}

/** A JPEG whose first start-of-frame segment announces `width` x `height`. */
function jpegHeader(width, height) {
  const app0 = Buffer.alloc(16);
  app0.writeUInt16BE(16, 0);
  app0.write("JFIF\0", 2, "latin1");
  const sof = Buffer.alloc(17);
  sof.writeUInt16BE(17, 0);
  sof[2] = 8; // sample precision
  sof.writeUInt16BE(height, 3);
  sof.writeUInt16BE(width, 5);
  sof[7] = 1; // one component
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), app0, Buffer.from([0xff, 0xc0]), sof]);
}

/** A WebP container announcing `width` x `height` in its lossy, lossless or extended chunk. */
function webpHeader(kind, width, height) {
  const head = Buffer.concat([Buffer.from("RIFF", "latin1"), Buffer.alloc(4), Buffer.from("WEBP", "latin1"), Buffer.from(kind, "latin1"), Buffer.alloc(4)]);
  if (kind === "VP8 ") {
    const frame = Buffer.alloc(10);
    frame.writeUInt16LE(width & 0x3fff, 6);
    frame.writeUInt16LE(height & 0x3fff, 8);
    return Buffer.concat([head, frame]);
  }
  if (kind === "VP8L") {
    const bits = Buffer.alloc(5);
    bits[0] = 0x2f;
    bits.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 1);
    return Buffer.concat([head, bits]);
  }
  const extended = Buffer.alloc(10);
  extended.writeUIntLE(width - 1, 4, 3);
  extended.writeUIntLE(height - 1, 7, 3);
  return Buffer.concat([head, extended]);
}

/** A bitmap with the 40-byte header announcing `width` x `height`; a negative height is top-down. */
function bmpInfoHeader(width, height) {
  const dib = Buffer.alloc(40);
  dib.writeUInt32LE(40, 0);
  dib.writeInt32LE(width, 4);
  dib.writeInt32LE(height, 8);
  return Buffer.concat([bmpHeader(14 + 40, 54), dib]);
}

const FIXTURES = {
  "a.png": [pngHeader(2, 2), Buffer.from(" and the rest")],
  "b.jpg": [Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("JFIF and the rest")],
  "c.gif": [gifHeader(2, 2), Buffer.from(" and the rest")],
  "d.webp": [Buffer.from("RIFF"), Buffer.from([0x1a, 0x00, 0x00, 0x00]), Buffer.from("WEBPVP8 ")],
  "e.bmp": [bmpHeader(14 + 40 + 12, 54), Buffer.alloc(40), Buffer.alloc(12)],
  "f.svg": [Buffer.from('<?xml version="1.0"?>\n<!-- drawn -->\n<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
};
const MIME = { "a.png": "image/png", "b.jpg": "image/jpeg", "c.gif": "image/gif", "d.webp": "image/webp", "e.bmp": "image/bmp", "f.svg": "image/svg+xml" };

/** Writes a fixture inside `directory` and returns its path. */
function write(directory, name, parts) {
  const path = join(directory, name);
  writeFileSync(path, Buffer.concat(parts));
  return path;
}

/** A file symlink, or null where the platform refuses to make one (Windows without developer mode). */
function fileLink(target, link) {
  try {
    symlinkSync(target, link);
    return link;
  } catch (error) {
    if (process.platform === "win32") return null;
    throw error;
  }
}

for (const [name, parts] of Object.entries(FIXTURES)) write(root, name, parts);

test("every supported image type is read as a data URL of its own bytes", async () => {
  for (const [name, parts] of Object.entries(FIXTURES)) {
    const path = join(root, name);
    const result = await previewLocalImage(path, [root]);
    assert.equal(result.ok, true, `${name}: ${JSON.stringify(result)}`);
    assert.equal(result.mime, MIME[name]);
    assert.equal(result.name, name);
    assert.equal(result.path, realpathSync(path));
    const bytes = Buffer.concat(parts);
    assert.equal(result.bytes, bytes.length);
    assert.equal(result.dataUrl, `data:${MIME[name]};base64,${bytes.toString("base64")}`);
  }
});

test("content decides, not the extension", async () => {
  const text = write(root, "not-an-image.png", [Buffer.from("just text, not an image")]);
  assert.deepEqual(await previewLocalImage(text, [root]), { ok: false, reason: "not-image" });
  const html = write(root, "page.html", [Buffer.from("<!DOCTYPE html><html><body><svg></svg></body></html>")]);
  assert.deepEqual(await previewLocalImage(html, [root]), { ok: false, reason: "not-image" });
  // Two bytes of "BM" are not a bitmap: its reserved field and pixel offset have to make sense too.
  const fakeBmp = write(root, "fake.bmp", [Buffer.from("BM"), Buffer.from(" not a bitmap header at all")]);
  assert.deepEqual(await previewLocalImage(fakeBmp, [root]), { ok: false, reason: "not-image" });
  const empty = write(root, "empty.png", [Buffer.alloc(0)]);
  assert.deepEqual(await previewLocalImage(empty, [root]), { ok: false, reason: "not-image" });
});

test("an SVG whose preamble is longer than a short header is still recognised", async () => {
  const preamble = `<!-- ${"x".repeat(8000)} -->`;
  const path = write(root, "long-preamble.svg", [Buffer.from(`<?xml version="1.0"?>\n${preamble}\n<svg xmlns="http://www.w3.org/2000/svg"></svg>`)]);
  const result = await previewLocalImage(path, [root]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.mime, "image/svg+xml");
});

test("a missing file, a directory and an oversized file each report their own reason", async () => {
  assert.deepEqual(await previewLocalImage(join(root, "absent.png"), [root]), { ok: false, reason: "missing" });
  const directory = join(root, "folder");
  mkdirSync(directory);
  assert.deepEqual(await previewLocalImage(directory, [root]), { ok: false, reason: "not-file" });
  const huge = write(root, "huge.png", [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])]);
  truncateSync(huge, PREVIEW_MAX_BYTES + 1);
  assert.deepEqual(await previewLocalImage(huge, [root]), { ok: false, reason: "too-large" });
});

test("a picture that would decode to more pixels than the panel can hold is refused", async () => {
  const wide = write(root, "wide.png", [pngHeader(20_000, 20_000), Buffer.from(" and the rest")]);
  assert.deepEqual(await previewLocalImage(wide, [root]), { ok: false, reason: "too-many-pixels" });
  // One side alone is enough: this one is narrow enough to fit the area cap.
  const tall = write(root, "tall.gif", [gifHeader(1, 40_000), Buffer.from(" and the rest")]);
  assert.deepEqual(await previewLocalImage(tall, [root]), { ok: false, reason: "too-many-pixels" });
  const photo = write(root, "photo.jpg", [jpegHeader(12_000, 9_000)]);
  assert.deepEqual(await previewLocalImage(photo, [root]), { ok: false, reason: "too-many-pixels" });
  // A large picture that still fits the cap is read, and one whose size cannot be measured is
  // never refused for its size.
  const big = write(root, "big.png", [pngHeader(8_000, 4_000), Buffer.from(" and the rest")]);
  assert.equal((await previewLocalImage(big, [root])).ok, true);
  assert.equal((await previewLocalImage(join(root, "b.jpg"), [root])).ok, true);
});

test("the pixel cap reads the size a WebP or a bitmap announces", async () => {
  // A lossy WebP caps each side at 16383, which is still far past the area the panel can decode.
  const lossy = write(root, "lossy.webp", [webpHeader("VP8 ", 16_000, 16_000)]);
  assert.deepEqual(await previewLocalImage(lossy, [root]), { ok: false, reason: "too-many-pixels" });
  const lossless = write(root, "lossless.webp", [webpHeader("VP8L", 6_000, 6_000)]);
  assert.deepEqual(await previewLocalImage(lossless, [root]), { ok: false, reason: "too-many-pixels" });
  const extended = write(root, "extended.webp", [webpHeader("VP8X", 1_000, 33_000)]);
  assert.deepEqual(await previewLocalImage(extended, [root]), { ok: false, reason: "too-many-pixels" });
  const bitmap = write(root, "wide.bmp", [bmpInfoHeader(9_000, -4_000)]);
  assert.deepEqual(await previewLocalImage(bitmap, [root]), { ok: false, reason: "too-many-pixels" });
  // The same readers let a picture that fits through.
  const small = write(root, "small.webp", [webpHeader("VP8 ", 640, 480)]);
  assert.equal((await previewLocalImage(small, [root])).ok, true);
  const smallBitmap = write(root, "small.bmp", [bmpInfoHeader(640, -480)]);
  assert.equal((await previewLocalImage(smallBitmap, [root])).ok, true);
});

test("only the given roots are readable", async () => {
  const foreign = write(outside, "a.png", FIXTURES["a.png"]);
  assert.deepEqual(await previewLocalImage(foreign, [root]), { ok: false, reason: "outside" });
  assert.deepEqual(await previewLocalImage(join(root, "..", "..", "etc", "passwd"), [root]), { ok: false, reason: "outside" });
  // A symlink inside a root cannot read through to a file outside it.
  const link = fileLink(foreign, join(root, "link.png"));
  if (link) assert.deepEqual(await previewLocalImage(link, [root]), { ok: false, reason: "outside" });
  // A second root is read like the first.
  const inSecond = write(second, "b.jpg", FIXTURES["b.jpg"]);
  const result = await previewLocalImage(inSecond, [root, second]);
  assert.equal(result.ok, true);
  assert.equal(result.mime, "image/jpeg");
});

test("a symlink to an image inside the same root stays readable", async (t) => {
  const link = fileLink(join(root, "a.png"), join(root, "inside-link.png"));
  if (!link) return t.skip("this platform refuses to create a file symlink");
  const result = await previewLocalImage(link, [root]);
  assert.equal(result.ok, true);
  assert.equal(result.path, realpathSync(join(root, "a.png")));
});

test("paths that are not usable on this machine are refused before any read", async () => {
  assert.deepEqual(await previewLocalImage("", [root]), { ok: false, reason: "invalid" });
  assert.deepEqual(await previewLocalImage(join(root, "a\u0000.png"), [root]), { ok: false, reason: "invalid" });
  assert.deepEqual(await previewLocalImage("relative/a.png", [root]), { ok: false, reason: "outside" });
  assert.deepEqual(await previewLocalImage("//server/share/a.png", [root]), { ok: false, reason: "outside" });
  assert.deepEqual(await previewLocalImage("\\\\server\\share\\a.png", [root]), { ok: false, reason: "outside" });
});
