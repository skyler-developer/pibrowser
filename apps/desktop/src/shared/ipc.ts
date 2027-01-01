// The shell's IPC surface: the channel names, the payload shapes and the API types. Split by domain
// into ./ipc/; this entry re-exports everything, so existing imports keep working (including the
// plain-Node tests that import this file by path).

export * from "./ipc/index";
