// Focused tests for prompt images (ExecPlan 2026-12-06): the IPC-side validation of the images a
// prompt carries, and their life cycle in the task directory — stored beside task.json, read back
// as data URLs for the history replay, copied by a fork and removed with the task.
// Run: pnpm test

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { register } from "node:module";

// agent-core/desktop sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

const { MAX_PROMPT_IMAGES, parsePromptImages, parsePromptMarkup, attachmentFor } = await import("../apps/desktop/src/main/prompt-images.ts");
const { TaskStore } = await import("../apps/desktop/src/main/task-store.ts");

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const image = (over = {}) => ({ name: "image.png", mimeType: "image/png", data: PNG.toString("base64"), ...over });

test("parsePromptImages accepts well-formed images and leaves data untouched", () => {
  assert.deepEqual(parsePromptImages(undefined), [], "no images field means no images");
  assert.deepEqual(parsePromptImages([]), []);
  const parsed = parsePromptImages([image(), image({ mimeType: "image/jpeg", name: "  截图.JPG  " })]);
  assert.equal(parsed[0].data, PNG.toString("base64"));
  assert.equal(parsed[1].name, "截图.JPG", "display names are trimmed");
  assert.equal(parsed[1].mimeType, "image/jpeg", "MIME types are normalised to lower case");
  assert.equal(parsePromptImages([{ mimeType: "image/png", data: PNG.toString("base64") }])[0].name, "image.png", "an unnamed bitmap gets a display name");
});

test("parsePromptImages refuses malformed, non-image, oversized and too many images", () => {
  assert.throws(() => parsePromptImages("nope"), /无效的图片列表/);
  assert.throws(() => parsePromptImages([null]), /格式无效/);
  assert.throws(() => parsePromptImages([image({ mimeType: "text/plain" })]), /类型无效/);
  assert.throws(() => parsePromptImages([image({ mimeType: "image/png;foo" })]), /类型无效/);
  // Only the four types pi resizes for the model are accepted, even when they are image/*.
  assert.throws(() => parsePromptImages([image({ mimeType: "image/svg+xml" })]), /类型无效/);
  assert.throws(() => parsePromptImages([image({ mimeType: "image/avif" })]), /类型无效/);
  assert.throws(() => parsePromptImages([image({ data: "not base64!" })]), /数据无效/);
  assert.throws(() => parsePromptImages([image({ data: "" })]), /数据无效/);
  assert.throws(() => parsePromptImages([image({ data: "abc" })]), /数据无效/, "base64 length is a multiple of four");
  const tooBig = Buffer.alloc(20 * 1024 * 1024 + 1).toString("base64");
  assert.throws(() => parsePromptImages([image({ data: tooBig })]), /超过 20 MB/);
  assert.doesNotThrow(() => parsePromptImages([image({ data: Buffer.alloc(20 * 1024 * 1024).toString("base64") })]), "exactly the limit passes");
  assert.throws(() => parsePromptImages(Array.from({ length: MAX_PROMPT_IMAGES + 1 }, () => image())), /最多发送 9 张/);
  const large = image({ data: Buffer.alloc(20 * 1024 * 1024).toString("base64") });
  assert.doesNotThrow(() => parsePromptImages([large, image()]), "images within the per-image and total limits pass");
  assert.throws(() => parsePromptImages([large, large, large]), /总大小不能超过 50 MB/, "three 20 MB images exceed the 50 MB total");
});

test("parsePromptMarkup keeps a usable layout and drops anything else", () => {
  assert.equal(parsePromptMarkup(undefined), undefined);
  assert.equal(parsePromptMarkup(""), undefined);
  assert.equal(parsePromptMarkup(42), undefined, "not a string");
  assert.equal(parsePromptMarkup("@image.png看这张图"), "@image.png看这张图");
  assert.equal(parsePromptMarkup("x".repeat(64 * 1024 + 1)), undefined, "over the length bound");
});

test("attachmentFor names the file by position and MIME type", () => {
  assert.equal(attachmentFor(0, image()).file, "attachment-1.png");
  assert.equal(attachmentFor(2, image({ mimeType: "image/jpeg" })).file, "attachment-3.jpg");
  assert.equal(attachmentFor(0, image({ mimeType: "image/svg+xml" })).file, "attachment-1.bin", "an unknown type still gets a safe, extensionless-style name");
});

async function seededStore() {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-prompt-images-"));
  const store = new TaskStore(userData);
  const sessionFile = join(userData, "sessions", "chat", "a.jsonl");
  const first = store.begin({ text: "两张测试图片", mode: "chat", images: [image(), image({ mimeType: "image/jpeg" })], markup: "@image.png@image.png" });
  store.finish(first.id, "done");
  store.attachSession(first.id, sessionFile);
  await delay(2);
  const second = store.begin({ text: "第二轮", mode: "chat" });
  store.finish(second.id, "done");
  store.attachSession(second.id, sessionFile);
  return { userData, store, first, second, sessionFile };
}

test("a prompt's images are stored beside task.json and read back as data URLs in order", async () => {
  const { userData, store, first, second } = await seededStore();
  try {
    const dir = join(userData, "tasks", first.id);
    assert.deepEqual(readdirSync(dir).sort(), ["attachment-1.png", "attachment-2.jpg", "task.json"], "one file per image, named by position and type");
    assert.deepEqual(readFileSync(join(dir, "attachment-1.png")), PNG, "the stored bytes are the decoded base64");
    const meta = JSON.parse(readFileSync(join(dir, "task.json"), "utf8"));
    assert.deepEqual(meta.attachments, [
      { file: "attachment-1.png", name: "image.png", mimeType: "image/png" },
      { file: "attachment-2.jpg", name: "image.png", mimeType: "image/jpeg" },
    ]);
    assert.equal(readFileSync(join(dir, "task.json"), "utf8").includes(PNG.toString("base64")), false, "image bytes never go into task.json");
    assert.equal(meta.markup, "@image.png@image.png", "the layout is stored with the task, outside the images");
    assert.equal(JSON.parse(readFileSync(join(dir, "task.json"), "utf8")).markup, "@image.png@image.png");
    const conversation = store.readConversation(first.id);
    assert.deepEqual(conversation.turns[0].images, [`data:image/png;base64,${PNG.toString("base64")}`, `data:image/jpeg;base64,${PNG.toString("base64")}`]);
    assert.equal(conversation.turns[1].id, second.id);
    assert.equal(conversation.turns[1].images, undefined, "a turn without images has no images field");
    assert.equal(conversation.turns[1].markup, undefined, "a turn without images has no layout field");
    assert.deepEqual(conversation.turns[0].attachments.map((attachment) => attachment.name), ["image.png", "image.png"], "names come back with the turn for the echo");
    assert.equal(store.listConversations()[0].turnCount, 2, "listing still groups the turns");
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test("forkCopy brings the image files along, deleting the conversation removes them", async () => {
  const { userData, store, first, sessionFile } = await seededStore();
  try {
    const forkedFile = join(userData, "sessions", "chat", "fork.jsonl");
    const forkId = store.forkCopy(sessionFile, forkedFile, { taskId: first.id });
    assert.ok(forkId);
    const forkDir = join(userData, "tasks", forkId);
    assert.ok(existsSync(join(forkDir, "attachment-1.png")), "the forked turn has its image");
    assert.ok(existsSync(join(forkDir, "attachment-2.jpg")));
    assert.deepEqual(store.readConversation(forkId).turns[0].images, [`data:image/png;base64,${PNG.toString("base64")}`, `data:image/jpeg;base64,${PNG.toString("base64")}`], "the fork replays with its images");
    const taskDir = join(userData, "tasks", first.id);
    store.deleteConversation(first.id);
    assert.equal(existsSync(taskDir), false, "task record and image files go together");
    assert.deepEqual(store.readConversation(forkId).turns[0].images.length, 2, "the fork keeps its own copies");
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test("a record whose image file is missing replays without it instead of failing", async () => {
  const { userData, store, first } = await seededStore();
  try {
    rmSync(join(userData, "tasks", first.id, "attachment-1.png"));
    const { images, imageNames } = store.readConversation(first.id).turns[0];
    assert.deepEqual(images, [`data:image/jpeg;base64,${PNG.toString("base64")}`]);
    // The name goes with its image, so the remaining chip is not named after the missing one.
    assert.deepEqual(imageNames, ["image.png"]);
    assert.notEqual(imageNames, undefined);
    const [kept] = store.readConversation(first.id).turns[0].attachments;
    assert.equal(kept.file, "attachment-1.png", "the record itself still lists both attachments");
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});

test("an attachment entry that names a file outside the task directory is ignored", async () => {
  const { userData, store, first } = await seededStore();
  try {
    const metaFile = join(userData, "tasks", first.id, "task.json");
    const meta = JSON.parse(readFileSync(metaFile, "utf8"));
    writeFileSync(metaFile, JSON.stringify({ ...meta, attachments: [{ file: "../..\\..\\etc\\hosts", mimeType: "image/png", name: "x.png" }, { file: "task.json", mimeType: "image/png", name: "y.png" }, meta.attachments[1]] }));
    assert.deepEqual(store.readConversation(first.id).turns[0].images, [`data:image/jpeg;base64,${PNG.toString("base64")}`], "only the well-named attachment is read back");
  } finally {
    rmSync(userData, { recursive: true, force: true });
  }
});
