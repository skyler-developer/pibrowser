// Executable resolution, version gates and bounded command runs for provider probes.

import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

export interface Version {
  major: number;
  minor: number;
  patch: number;
}

const VERSION = /(\d+)\.(\d+)\.(\d+)/u;

export function parseVersion(text: string): Version | null {
  const match = VERSION.exec(text);
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

export function compareVersions(left: Version, right: Version): number {
  return left.major - right.major || left.minor - right.minor || left.patch - right.patch;
}

/** True when `text` carries a version at or above `floor`; false when it carries none. */
export function versionAtLeast(text: string, floor: string): boolean {
  const found = parseVersion(text);
  const required = parseVersion(floor);
  if (!found || !required) return false;
  return compareVersions(found, required) >= 0;
}

export function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (process.platform === "win32") return true;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function firstExecutable(candidates: readonly string[]): string | undefined {
  return candidates.find((candidate) => isExecutableFile(candidate));
}

/** Resolves a bare command name against PATH, honouring PATHEXT on Windows. */
export function resolveOnPath(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (isAbsolute(name)) return isExecutableFile(name) ? name : undefined;
  const pathValue = env.PATH ?? env.Path ?? "";
  const extensions = process.platform === "win32"
    ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
    : [""];
  for (const directory of pathValue.split(delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = join(directory, `${name}${extension}`);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return undefined;
}

/** Directories a desktop app has to look in when its own PATH is not the user's shell PATH: a
 * window launched from Finder or Explorer inherits a minimal environment, while agent CLIs live
 * in version managers and user-local bin directories. */
function wellKnownDirectories(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME ?? env.USERPROFILE ?? "";
  if (process.platform === "win32") {
    const local = env.LOCALAPPDATA ?? "";
    const roaming = env.APPDATA ?? "";
    const programFiles = env.ProgramFiles ?? "C:\\Program Files";
    return [
      join(home, ".local", "bin"),
      join(roaming, "npm"),
      join(local, "Programs", "claude"),
      join(local, "Programs", "nodejs"),
      join(programFiles, "nodejs"),
      join(home, ".bun", "bin"),
      join(home, ".volta", "bin"),
    ];
  }
  const directories = [
    join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(home, ".bun", "bin"),
    join(home, ".volta", "bin"),
    join(home, ".npm-global", "bin"),
    "/usr/bin",
  ];
  // nvm keeps one bin directory per installed Node version.
  const nvm = join(home, ".nvm", "versions", "node");
  try {
    for (const version of readdirSync(nvm)) directories.push(join(nvm, version, "bin"));
  } catch {
    // No nvm here.
  }
  return directories;
}

/** PATH first, then the well-known install directories, so a CLI the user's shell would find is
 * never shadowed by another copy. */
export function resolveAgentCommand(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const onPath = resolveOnPath(name, env);
  if (onPath) return onPath;
  const extensions = process.platform === "win32"
    ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
    : [""];
  const candidates: string[] = [];
  for (const directory of wellKnownDirectories(env)) {
    for (const extension of extensions) candidates.push(join(directory, `${name}${extension}`));
  }
  return firstExecutable(candidates);
}

/** How a spawned CLI is started so its whole tree can be ended: on POSIX it leads its own process
 * group, which is what `terminateProcessTree` kills. */
export const detachedSpawn = process.platform !== "win32";

/** Every CLI this process started and has not yet lost, so a dying process can end them all. */
const liveChildren = new Set<ChildProcess>();

/** Why a CLI could not be started at all, by child; a spawn failure is reported once and then kept. */
const spawnFailures = new WeakMap<ChildProcess, Error>();

/** Ends the process group a detached CLI leads, so what it started dies with it. */
function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (pid === undefined || process.platform === "win32") return;
  try {
    process.kill(-pid, signal);
  } catch {
    // The group is gone.
  }
}

/** Tracks a spawned CLI; `killTrackedChildren` ends what is still running when this process exits. */
export function trackChild<T extends ChildProcess>(child: T): T {
  liveChildren.add(child);
  // A CLI that cannot be started (it was replaced or removed between the probe and the start, its
  // interpreter is gone, the descriptor table is full) reports that as an 'error' event on the
  // child. Node turns an unhandled 'error' into an uncaught exception, which would take this
  // process down with every other session in it; the pipes end at once, so the session's own
  // handshake fails and names the reason through `spawnFailure`.
  child.on("error", (error: Error) => { spawnFailures.set(child, error); });
  // What a CLI started can outlive it (a helper, a shell, a language server). Its group is ended the
  // moment the CLI exits, while the pid is still the one this process spawned: waiting for a later
  // dispose would leave the tree running and could kill a group whose pid has been reused since.
  child.once("exit", () => killGroup(child, "SIGKILL"));
  child.once("close", () => liveChildren.delete(child));
  return child;
}

/** Why a tracked CLI could not be started, when it could not. */
export function spawnFailure(child: ChildProcess): string | undefined {
  return spawnFailures.get(child)?.message;
}

/** Ends every tracked CLI at once; safe to call from an exit handler, where nothing can be awaited. */
export function killTrackedChildren(): void {
  for (const child of liveChildren) {
    const pid = child.pid;
    if (pid !== undefined) {
      if (process.platform === "win32") {
        try {
          spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => undefined);
        } catch {
          // The tree is already gone.
        }
      } else {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // The group is gone.
        }
      }
    }
    try {
      child.kill("SIGKILL");
    } catch {
      // Already dead.
    }
  }
  liveChildren.clear();
}

/** Ends a spawned CLI and everything it started, and stops waiting after a bounded time: a
 * grandchild that still holds the pipes must not make disposal hang. */
export async function terminateProcessTree(child: ChildProcess, graceMs = 2_000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    // `trackChild` ended the group when the CLI exited; nothing is left to wait for here.
    return;
  }
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const pid = child.pid;
  const kill = (signal: "SIGTERM" | "SIGKILL") => {
    if (pid === undefined) return;
    if (process.platform === "win32") {
      // taskkill ends the whole tree; /F is required for a console process that ignores WM_CLOSE.
      try {
        spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => undefined);
      } catch {
        // Nothing to do: the process is already gone.
      }
      return;
    }
    try {
      process.kill(-pid, signal);
    } catch {
      // The group is gone; the direct child is handled below.
    }
    try {
      child.kill(signal);
    } catch {
      // Already dead.
    }
  };
  kill("SIGTERM");
  const hard = setTimeout(() => kill("SIGKILL"), graceMs);
  hard.unref();
  let fallback: NodeJS.Timeout | undefined;
  await Promise.race([
    exited,
    new Promise<void>((resolve) => {
      fallback = setTimeout(resolve, graceMs + 3_000);
    }),
  ]);
  if (fallback) clearTimeout(fallback);
  clearTimeout(hard);
}

/** Characters that cannot be passed through `cmd.exe` at all, quoted or not: a quote would end the
 * quoting, `%` and `!` are expanded by the shell (a shim may enable delayed expansion) and a line
 * break ends the command. A value carrying one is refused instead of being silently rewritten. */
const UNSAFE_FOR_CMD = /["%!\r\n]/u;

/** Characters `cmd.exe` acts on unless the value is quoted; inside quotes they are literal. */
const NEEDS_QUOTES = /[\s()&|<>^]/u;

/** Quotes one argument for `cmd.exe`, which is how a `.cmd` shim has to be started on Windows.
 * An empty argument has to survive as `""`: a shell joins the arguments with spaces and would
 * otherwise drop it, turning `--tools ""` into a flag that swallows the option after it. */
export function quoteForCmd(value: string): string {
  if (UNSAFE_FOR_CMD.test(value)) throw new Error(`The argument ${JSON.stringify(value)} cannot be passed through a Windows shell.`);
  if (value === "") return '""';
  if (!NEEDS_QUOTES.test(value)) return value;
  // A trailing backslash would escape the closing quote in the child's own argument parsing.
  return `"${value.replace(/\\+$/u, (slashes) => `${slashes}${slashes}`)}"`;
}

export interface SpawnAgentOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

/** Starts an agent CLI the way its platform needs. A `.cmd`/`.bat` shim — how npm installs Codex
 * and Claude Code on Windows — cannot be spawned directly (Node refuses it since 18.20), so it goes
 * through the shell with every argument quoted; nothing this package passes is model text. */
export function spawnAgent(command: string, args: readonly string[], options: SpawnAgentOptions = {}): ChildProcess {
  const needsShell = process.platform === "win32" && /\.(?:cmd|bat)$/iu.test(command);
  const commandLine = needsShell ? [quoteForCmd(command), ...args.map(quoteForCmd)] : [command, ...args];
  return trackChild(spawn(commandLine[0]!, commandLine.slice(1), {
    stdio: ["pipe", "pipe", "pipe"],
    env: options.env ?? process.env,
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(needsShell ? { shell: true } : {}),
    detached: detachedSpawn,
  }));
}

export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

const OUTPUT_CAP = 1_000_000;

/** Runs one short-lived command and collects its output; a timeout kills it and reports code null. */
export function runCommand(command: string, args: readonly string[], options: RunOptions = {}): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const needsShell = process.platform === "win32" && /\.(cmd|bat)$/iu.test(command);
    const child = spawn(needsShell ? quoteForCmd(command) : command, needsShell ? args.map(quoteForCmd) : [...args], {
      stdio: ["ignore", "pipe", "pipe"],
      env: options.env ?? process.env,
      ...(options.cwd ? { cwd: options.cwd } : {}),
      ...(needsShell ? { shell: true } : {}),
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let killFallback: NodeJS.Timeout | undefined;
    const killTree = () => {
      // A shim started through the shell leaves the real command running when the shell is killed.
      if (process.platform === "win32" && child.pid !== undefined) {
        try {
          spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => undefined);
        } catch {
          // Fall through to the direct kill below.
        }
      }
      child.kill("SIGKILL");
      // A grandchild that still holds the pipes can keep `close` from firing; settle anyway after a
      // bounded wait, like terminateProcessTree, so a probe never hangs on a stuck command.
      killFallback = setTimeout(() => finish({ code: null, stdout, stderr }), 3_000);
      killFallback.unref();
    };
    const timer = options.timeoutMs ? setTimeout(killTree, options.timeoutMs) : undefined;
    timer?.unref();
    const finish = (result: CommandResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killFallback) clearTimeout(killFallback);
      resolve(result);
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    // A chunk can split a multi-byte character: decoding per chunk would corrupt it, while the
    // stream's own decoder keeps the bytes until the character is complete.
    child.stdout?.on("data", (chunk: string) => { if (stdout.length < OUTPUT_CAP) stdout += chunk; });
    child.stderr?.on("data", (chunk: string) => { if (stderr.length < OUTPUT_CAP) stderr += chunk; });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => finish({ code, stdout, stderr }));
  });
}
