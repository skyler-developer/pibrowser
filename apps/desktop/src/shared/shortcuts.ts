export interface BrowserPageShortcut {
  accelerator: string;
  aria: string;
  text: string;
}

/** Platform-native browser shortcuts. Windows avoids Ctrl+Y (redo) and Ctrl+Alt (AltGr). */
export function platformShortcuts(mac: boolean): Record<"history" | "downloads" | "back" | "forward" | "nextTab" | "previousTab" | "devTools" | "capture", BrowserPageShortcut> {
  return mac ? {
    history: { accelerator: "Cmd+Y", aria: "Meta+Y", text: "⌘Y" },
    downloads: { accelerator: "Cmd+Shift+J", aria: "Meta+Shift+J", text: "⇧⌘J" },
    back: { accelerator: "Cmd+Left", aria: "Meta+ArrowLeft", text: "⌘←" },
    forward: { accelerator: "Cmd+Right", aria: "Meta+ArrowRight", text: "⌘→" },
    nextTab: { accelerator: "Alt+Cmd+Right", aria: "Alt+Meta+ArrowRight", text: "⌥⌘→" },
    previousTab: { accelerator: "Alt+Cmd+Left", aria: "Alt+Meta+ArrowLeft", text: "⌥⌘←" },
    devTools: { accelerator: "Alt+Cmd+I", aria: "Alt+Meta+I", text: "⌥⌘I" },
    capture: { accelerator: "Alt+Cmd+E", aria: "Alt+Meta+E", text: "⌥⌘E" },
  } : {
    history: { accelerator: "Ctrl+H", aria: "Control+H", text: "Ctrl+H" },
    downloads: { accelerator: "Ctrl+J", aria: "Control+J", text: "Ctrl+J" },
    back: { accelerator: "Alt+Left", aria: "Alt+ArrowLeft", text: "Alt+←" },
    forward: { accelerator: "Alt+Right", aria: "Alt+ArrowRight", text: "Alt+→" },
    nextTab: { accelerator: "Ctrl+PageDown", aria: "Control+PageDown", text: "Ctrl+PageDown" },
    previousTab: { accelerator: "Ctrl+PageUp", aria: "Control+PageUp", text: "Ctrl+PageUp" },
    devTools: { accelerator: "Ctrl+Shift+I", aria: "Control+Shift+I", text: "Ctrl+Shift+I" },
    capture: { accelerator: "Ctrl+Shift+E", aria: "Control+Shift+E", text: "Ctrl+Shift+E" },
  };
}

export interface CaptureShortcutInput {
  type: string;
  code: string;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  control: boolean;
  isComposing: boolean;
  isAutoRepeat: boolean;
}

export function matchesCaptureShortcut(input: CaptureShortcutInput, mac: boolean): boolean {
  return input.type === "keyDown" && input.code === "KeyE" && !input.isComposing && !input.isAutoRepeat &&
    (mac ? input.alt && !input.shift && input.meta && !input.control : !input.alt && input.shift && !input.meta && input.control);
}
