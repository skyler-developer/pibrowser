// Chromium reads --remote-debugging-port once, during browser startup, and silently ignores the
// switch once "ready" has fired. An in-process harness lets "ready" fire while the app module graph
// evaluates (or has awaited before importing it), so the app's own appendSwitch inside main() would
// lose that race and every agent-side browser tool would lose its CDP server for the whole run.
// Pinning the port during synchronous evaluation — always before browser startup finishes — and
// handing it to the app through the environment is the embedder contract `PI_BROWSER_DEBUG_PORT`
// describes in ARCHITECTURE.md; every harness that imports the built app in-process goes through
// here, so the contract cannot drift from one script to the next.
const { app } = require("electron");

/** Pins this launch's CDP port and hands it to the app. Call it synchronously, before the app module
 * is imported; the app reuses the pinned port and skips its own appendSwitch. */
function pinDebugPort() {
  const port = 20000 + Math.floor(Math.random() * 20000);
  process.env.PI_BROWSER_DEBUG_PORT = String(port);
  app.commandLine.appendSwitch("remote-debugging-port", String(port));
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
  return port;
}

module.exports = { pinDebugPort };
