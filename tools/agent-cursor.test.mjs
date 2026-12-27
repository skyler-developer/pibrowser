import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "node:module";

register("./ts-resolve.mjs", import.meta.url);

const { classifyCursorCommand, cursorLabel, CURSOR_LABEL_MAX, CursorLabelState } = await import("../apps/desktop/src/main/agent-cursor-event.ts");

const VERBS = { click: "Click", scroll: "Scroll", drag: "Drag", type: "Type" };

/** Drives one session through a Playwright gesture and returns the label shown after each event. */
function gesture(state, events) {
  return events.map((event) => state.resolve(event, VERBS));
}

test("classifies the pointer, touch, drag and keyboard input commands Playwright sends", () => {
  assert.deepEqual(classifyCursorCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 20 }), { kind: "move", x: 10, y: 20 });
  assert.deepEqual(classifyCursorCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 20, buttons: 1 }), { kind: "drag", x: 10, y: 20 });
  assert.deepEqual(classifyCursorCommand("Input.dispatchMouseEvent", { type: "mousePressed", x: 10, y: 20, button: "left", clickCount: 1 }), { kind: "press", x: 10, y: 20 });
  assert.deepEqual(classifyCursorCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x: 10, y: 20, button: "left", clickCount: 1 }), { kind: "release", x: 10, y: 20 });
  assert.deepEqual(classifyCursorCommand("Input.dispatchMouseEvent", { type: "mouseWheel", x: 10, y: 20, deltaX: 0, deltaY: 600 }), { kind: "wheel", x: 10, y: 20 });
  assert.deepEqual(classifyCursorCommand("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 3, y: 4 }] }), { kind: "press", x: 3, y: 4 });
  assert.deepEqual(classifyCursorCommand("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }), { kind: "release" });
  assert.deepEqual(classifyCursorCommand("Input.dispatchDragEvent", { type: "dragEnter", x: 5, y: 6 }), { kind: "drag", x: 5, y: 6 });
  assert.deepEqual(classifyCursorCommand("Input.dispatchDragEvent", { type: "dragCancel", x: 5, y: 6 }), { kind: "release", x: 5, y: 6 });
  assert.deepEqual(classifyCursorCommand("Input.insertText", { text: "hello" }), { kind: "text" });
  assert.deepEqual(classifyCursorCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter" }), { kind: "key", key: "Enter" });
  assert.deepEqual(classifyCursorCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter" }), { kind: "key", key: "Enter", up: true });
});

test("every other command stays away from the cursor", () => {
  for (const [method, params] of [
    ["Runtime.evaluate", { expression: "1" }],
    ["DOM.scrollIntoViewIfNeeded", { nodeId: 1 }],
    ["Emulation.setFocusEmulationEnabled", { enabled: true }],
    ["Input.dispatchMouseEvent", { type: "mouseMoved" }],
    ["Input.dispatchMouseEvent", { type: "mouseMoved", x: Number.NaN, y: 1 }],
    ["Input.dispatchKeyEvent", { type: "queue", text: "a" }],
    ["Input.setIgnoreInputEvents", { ignore: true }],
  ]) {
    assert.equal(classifyCursorCommand(method, params), undefined, method);
  }
});

test("normalizes the label the model sent", () => {
  assert.equal(cursorLabel("  open   spreadsheet\ncell "), "open spreadsheet cell");
  assert.equal(cursorLabel(""), undefined);
  assert.equal(cursorLabel("   "), undefined);
  assert.equal(cursorLabel(42), undefined);
  assert.equal(cursorLabel(undefined), undefined);
  const long = cursorLabel("x".repeat(CURSOR_LABEL_MAX + 10));
  assert.equal(long.length, CURSOR_LABEL_MAX);
  assert.ok(long.endsWith("…"));
});

test("an unlabelled click shows the click verb on press and release, and nothing on the approach", () => {
  const state = new CursorLabelState();
  assert.deepEqual(gesture(state, [{ kind: "move", x: 1, y: 1 }, { kind: "press", x: 1, y: 1 }, { kind: "release", x: 1, y: 1 }]), [undefined, "Click", "Click"]);
  assert.equal(state.resolve({ kind: "move", x: 2, y: 2 }, VERBS), undefined, "the next hover carries no chip");
});

test("a label sent before a click describes the whole click and then gives way to verbs", () => {
  const state = new CursorLabelState();
  state.set("open spreadsheet cell");
  assert.deepEqual(gesture(state, [{ kind: "move", x: 1, y: 1 }, { kind: "press", x: 1, y: 1 }, { kind: "release", x: 1, y: 1 }]), ["open spreadsheet cell", "open spreadsheet cell", "open spreadsheet cell"]);
  assert.deepEqual(gesture(state, [{ kind: "move", x: 2, y: 2 }, { kind: "press", x: 2, y: 2 }]), [undefined, "Click"]);
});

test("a label holds through a drag, an unlabelled drag becomes the drag verb", () => {
  const labelled = new CursorLabelState();
  labelled.set("drag card to list B");
  assert.deepEqual(gesture(labelled, [{ kind: "press", x: 0, y: 0 }, { kind: "drag", x: 5, y: 5 }, { kind: "release", x: 9, y: 9 }]), ["drag card to list B", "drag card to list B", "drag card to list B"]);
  const plain = new CursorLabelState();
  assert.deepEqual(gesture(plain, [{ kind: "press", x: 0, y: 0 }, { kind: "drag", x: 5, y: 5 }, { kind: "release", x: 9, y: 9 }]), ["Click", "Drag", "Drag"]);
});

test("typing, keys and wheel events are one gesture each", () => {
  const state = new CursorLabelState();
  assert.deepEqual(gesture(state, [{ kind: "text" }, { kind: "key", key: "Enter" }, { kind: "key", key: "Enter", up: true }, { kind: "wheel", x: 3, y: 3 }]), ["Type", "Enter", "Enter", "Scroll"]);
  state.set("search flights");
  assert.deepEqual(gesture(state, [{ kind: "key", key: "Enter" }, { kind: "key", key: "Enter", up: true }, { kind: "text" }]), ["search flights", "search flights", "Type"]);
});

test("a label is consumed exactly once", () => {
  const state = new CursorLabelState();
  state.set("a");
  state.set("b");
  assert.equal(state.resolve({ kind: "press", x: 0, y: 0 }, VERBS), "b");
  assert.equal(state.resolve({ kind: "text" }, VERBS), "Type");
});

test("wheel and text labels, and a label on a standalone mouse move, end with that action", () => {
  const state = new CursorLabelState();
  for (const event of [{ kind: "wheel", x: 3, y: 3 }, { kind: "text" }, { kind: "move", x: 3, y: 3 }]) {
    state.set("previous action", event.kind !== "move");
    assert.equal(state.resolve(event, VERBS), "previous action");
    assert.deepEqual(gesture(state, [{ kind: "move", x: 4, y: 4 }, { kind: "press", x: 4, y: 4 }, { kind: "release", x: 4, y: 4 }]), [undefined, "Click", "Click"]);
  }
});

test("a queued hide survives queue overflow instead of being trimmed", { timeout: 10_000 }, async () => {
  const { AgentCursor } = await import("../apps/desktop/src/main/agent-cursor.ts");
  let release;
  const stalled = new Promise((resolve) => { release = resolve; });
  const calls = [];
  const contents = {
    id: 1,
    isDestroyed: () => false,
    executeJavaScriptInIsolatedWorld: async (_world, [{ code }]) => {
      calls.push(code);
      if (calls.length === 1) await stalled;
      return true;
    },
  };
  const cursor = new AgentCursor();
  const labels = new CursorLabelState();
  cursor.input(contents, { kind: "press", x: 1, y: 1 }, labels); // starts draining; the first page call stalls
  cursor.hide(contents); // queued behind it
  for (let i = 0; i < 16; i++) cursor.input(contents, { kind: "press", x: 2, y: 2 }, labels); // overflows the 16-item queue
  release();
  while (calls.length < 17) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls[1], "window.__piAgentCursor ? (window.__piAgentCursor.hide(), true) : false");
});
