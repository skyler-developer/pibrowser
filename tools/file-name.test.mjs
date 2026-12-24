import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);
const { downloadFileName, safeFileName } = await import("../apps/desktop/src/main/file-name.ts");
const { replayFileName } = await import("../apps/desktop/src/main/replay-export-file.ts");

test("download and save names avoid Windows device names and trailing dots or spaces", () => {
  assert.equal(safeFileName("CON"), "_CON");
  assert.equal(safeFileName("COM1.txt"), "_COM1.txt");
  assert.equal(safeFileName("LPT².txt"), "_LPT².txt");
  assert.equal(safeFileName("AUX .txt"), "_AUX .txt");
  assert.equal(safeFileName("report. "), "report");
  assert.equal(safeFileName("a/b\\c:d*e?f\"g<h>i|j"), "a-b-c-d-e-f-g-h-i-j");
  assert.equal(safeFileName(".."), "download");
  assert.equal(downloadFileName("https://example.test/NUL"), "_NUL");
  assert.equal(downloadFileName("https://example.test/report. "), "report");
});

test("replay exports keep their extension after Windows name normalization", () => {
  assert.equal(replayFileName("CON", "replay"), "_CON.html");
  assert.equal(replayFileName("NUL.html", "replay"), "_NUL.html");
  assert.equal(replayFileName("report. ", "replay"), "report.html");
});
