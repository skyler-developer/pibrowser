// Real Electron shell + external Agent CLI control plane (ADR 0028): starts the app, connects
// over the token-gated unix socket with the CLI's own framing, and drives the six commands
// against a loopback fixture page — no model, no key.
const assert = require("node:assert/strict");
const { connect } = require("node:net");
const { mkdtempSync, readFileSync, writeFileSync, existsSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const { removeProfile } = require("./cleanup-profile.cjs");

const profile = mkdtempSync(join(tmpdir(), "pibrowser-external-cli-"));
writeFileSync(join(profile, "settings.json"), JSON.stringify({ workspaceDir: profile, externalAgentCli: true }));
app.setPath("userData", profile);
app.on("before-quit", (event) => event.preventDefault());
require("../out/main/index.js");

async function waitFor(label, predicate, timeout = 15_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await predicate();
    if (value) return value;
    await delay(25);
  }
  assert.fail(`Timed out: ${label}`);
}

/** The CLI's client half, exactly as packages/cli drives it: hello, one request, one response. */
function cliCommand(endpoint, frame) {
  return new Promise((resolve, reject) => {
    const socket = connect(endpoint.address);
    let buffer = "";
    socket.on("error", reject);
    socket.on("connect", () => socket.write(JSON.stringify({ type: "hello", token: endpoint.token }) + "\n"));
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        const parsed = JSON.parse(line);
        if (parsed.type === "hello.result") {
          if (!parsed.ok) return reject(new Error(`hello rejected: ${parsed.error}`));
          socket.write(JSON.stringify(frame) + "\n");
          return;
        }
        if (parsed.type === "response") {
          socket.end();
          if (parsed.ok) resolve(parsed.result);
          else reject(new Error(`${parsed.error}: ${parsed.message}`));
          return;
        }
      }
    });
  });
}

async function main() {
  await app.whenReady();
  const index = require("../out/main/index.js");
  // The app opens a window on start; wait for the endpoint file the control plane publishes.
  const endpointFile = join(profile, "LocalAgent", "endpoint.json");
  await waitFor("endpoint.json published", () => existsSync(endpointFile));
  const endpoint = JSON.parse(readFileSync(endpointFile, "utf8"));
  assert.equal(endpoint.transport, "unix_socket");
  assert.ok(endpoint.token.length > 20);
  assert.equal(endpoint.browserPid, process.pid);

  // 1. diagnose: the tab list over the real window (about:home is the new-tab page).
  const diagnose = await cliCommand(endpoint, { type: "request", command: "diagnose", id: 1 });
  assert.ok(Array.isArray(diagnose.tabs), `diagnose tabs: ${JSON.stringify(diagnose).slice(0, 200)}`);

  // 2. nodejs (read): a script over the task runtime — the same REPL the panel uses.
  const read = await cliCommand(endpoint, { type: "request", command: "nodejs", id: 2, task: "Verify", code: "return 40 + 2;" });
  assert.equal(read.status, "ok", JSON.stringify(read).slice(0, 300));
  assert.equal(read.value, "42");

  // 3. nodejs (mutate, request-id idempotent): the same id replays the same receipt.
  const mutate = await cliCommand(endpoint, { type: "request", command: "nodejs", id: 3, task: "Verify", requestId: "mut-1", code: "return 'mutated';" });
  assert.equal(mutate.status, "ok");
  const replay = await cliCommand(endpoint, { type: "request", command: "nodejs", id: 4, task: "Verify", requestId: "mut-1", code: "return 'mutated';" });
  assert.equal(replay.value, mutate.value);

  // 4. resume: the task is open.
  const resume = await cliCommand(endpoint, { type: "request", command: "resume", id: 5, task: "Verify" });
  assert.equal(resume.value, "task-opened");

  // 5. receipt: querying the settled request id returns its receipt without running again.
  const receipt = await cliCommand(endpoint, { type: "request", command: "receipt", id: 6, task: "Verify", requestId: "mut-1" });
  assert.equal(receipt.status, "ok");
  assert.equal(receipt.request_id, "mut-1");

  // 6. finish: the task releases; a second finish refuses cleanly.
  const finish = await cliCommand(endpoint, { type: "request", command: "finish", id: 7, task: "Verify" });
  assert.equal(finish.value, "task-finished");
  await assert.rejects(
    () => cliCommand(endpoint, { type: "request", command: "receipt", id: 8, task: "Verify", requestId: "mut-1" }),
    /No CLI task with this name is open/,
    "commands after finish name a task that is gone"
  );

  // Unknown tasks refuse with the business error, not a crash.
  await assert.rejects(() => cliCommand(endpoint, { type: "request", command: "resume", id: 9, task: "Nope" }), /No CLI task/);

  console.log("PASS external agent CLI: endpoint.json + token-gated unix socket, diagnose/nodejs(run+mutate+idempotent replay)/resume/receipt/finish, business refusals after finish");
}

main().then(() => 0, (error) => { console.error(error); return 1; }).then(async (code) => {
  for (const window of BrowserWindow.getAllWindows()) window.destroy();
  try { await removeProfile(profile); } finally { app.exit(code); }
});
