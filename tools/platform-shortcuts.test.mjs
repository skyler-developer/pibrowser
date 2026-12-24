import assert from "node:assert/strict";
import { test } from "node:test";

const { matchesCaptureShortcut, platformShortcuts } = await import("../apps/desktop/src/shared/shortcuts.ts");
const { isManagedSessionFilePath } = await import("../apps/desktop/src/main/session-file.ts");

test("macOS keeps Chrome's Command history and download shortcuts", () => {
  const shortcuts = platformShortcuts(true);
  assert.equal(shortcuts.history.accelerator, "Cmd+Y");
  assert.equal(shortcuts.history.aria, "Meta+Y");
  assert.equal(shortcuts.downloads.accelerator, "Cmd+Shift+J");
  assert.equal(shortcuts.downloads.aria, "Meta+Shift+J");
  assert.equal(shortcuts.back.accelerator, "Cmd+Left");
  assert.equal(shortcuts.capture.accelerator, "Alt+Cmd+E");
});

test("Windows and Linux avoid Ctrl+Y's redo conflict and use Chrome's native keys", () => {
  const shortcuts = platformShortcuts(false);
  assert.equal(shortcuts.history.accelerator, "Ctrl+H");
  assert.equal(shortcuts.history.text, "Ctrl+H");
  assert.equal(shortcuts.downloads.accelerator, "Ctrl+J");
  assert.equal(shortcuts.downloads.text, "Ctrl+J");
  assert.equal(shortcuts.back.accelerator, "Alt+Left");
  assert.equal(shortcuts.forward.accelerator, "Alt+Right");
  assert.equal(shortcuts.nextTab.accelerator, "Ctrl+PageDown");
  assert.equal(shortcuts.previousTab.accelerator, "Ctrl+PageUp");
  assert.equal(shortcuts.devTools.accelerator, "Ctrl+Shift+I");
  assert.equal(shortcuts.capture.accelerator, "Ctrl+Shift+E");
});

test("managed session paths use Windows case, separator and drive rules", () => {
  const agentDir = String.raw`C:\Users\me\AppData\Roaming\PI Browser\agent`;
  assert.equal(isManagedSessionFilePath(agentDir, String.raw`c:\users\me\appdata\roaming\pi browser\agent\sessions\local\chat.JSONL`, "win32"), true);
  assert.equal(isManagedSessionFilePath(agentDir, String.raw`C:\Users\me\AppData\Roaming\PI Browser\agent\sessions`, "win32"), false);
  assert.equal(isManagedSessionFilePath(agentDir, String.raw`C:\Users\me\AppData\Roaming\PI Browser\agent\sessions-sibling\chat.jsonl`, "win32"), false);
  assert.equal(isManagedSessionFilePath(agentDir, String.raw`D:\agent\sessions\local\chat.jsonl`, "win32"), false);
  assert.equal(isManagedSessionFilePath("/app/agent", "/app/agent/sessions/local/chat.jsonl", "darwin"), true);
  assert.equal(isManagedSessionFilePath("/app/agent", "/App/agent/sessions/local/chat.jsonl", "darwin"), false);
});

test("Windows capture accepts Ctrl+Shift+E without treating AltGr as the shortcut", () => {
  const input = { type: "keyDown", code: "KeyE", alt: false, shift: true, meta: false, control: true, isComposing: false, isAutoRepeat: false };
  assert.equal(matchesCaptureShortcut(input, false), true);
  assert.equal(matchesCaptureShortcut({ ...input, alt: true }, false), false);
  assert.equal(matchesCaptureShortcut({ ...input, shift: false, alt: true }, false), false, "the old Ctrl+Alt+E combination no longer fires");
  assert.equal(matchesCaptureShortcut({ ...input, isComposing: true }, false), false);
  assert.equal(matchesCaptureShortcut({ alt: true, shift: false, meta: true, control: false, type: "keyDown", code: "KeyE", isComposing: false, isAutoRepeat: false }, true), true);
});
