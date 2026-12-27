// Node's net.Server cannot set PIPE_REJECT_REMOTE_CLIENTS. The Windows-only helper
// owns the pipe handles; each connection still gets its own CliService parser and token check.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { dirname, join } from "node:path";
import { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";

const CHUNK = 65536;

// Electron provides the CLI directory. Source-level unit tests use a separate executable.
export class WindowsCliPipe extends EventEmitter {
  private child?: ChildProcessWithoutNullStreams;
  private startupTimer?: NodeJS.Timeout;
  private readonly clients = new Map<number, Duplex>();

  private readonly accept: (socket: Duplex) => void;
  private readonly cliDir?: string;

  constructor(accept: (socket: Duplex) => void, cliDir?: string) {
    super();
    this.accept = accept;
    this.cliDir = cliDir;
  }

  listen(address: string, ready: () => void): void {
    const dir = this.cliDir ?? join(dirname(fileURLToPath(import.meta.url)), "../..", "out", "test-cli");
    const id = address.slice("\\\\.\\pipe\\pibrowser-".length);
    const child = spawn(join(dir, "local-cli-pipe.exe"), [id], { windowsHide: true });
    this.child = child;
    const fail = (error: Error) => {
      if (this.child !== child) return;
      this.close();
      this.emit("error", error);
    };
    this.startupTimer = setTimeout(() => fail(new Error("Local CLI pipe helper did not start")), 10_000);
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.stdout.on("error", fail);
    child.stderr.on("error", fail);
    child.stderr.resume();
    child.once("exit", (code) => fail(new Error("Local CLI pipe helper exited: " + code)));

    // A read may split either the header or a UTF-8 character. Push bytes into
    // the per-client Duplex so its existing UTF-8 decoder handles the latter.
    let pending = Buffer.alloc(0);
    child.stdout.on("data", (data: Buffer) => {
      if (this.child !== child) return;
      pending = Buffer.concat([pending, data]);
      while (pending.length >= 8) {
        const channel = pending.readInt32LE();
        const size = pending.readInt32LE(4);
        if (size < -1 || size > CHUNK) return fail(new Error("Invalid CLI pipe frame length"));
        const end = 8 + Math.max(0, size);
        if (pending.length < end) return;
        if (channel === 0 && size === 0) {
          clearTimeout(this.startupTimer);
          ready();
        } else if (size === -1) this.open(channel, child);
        else if (size === 0) this.clients.get(channel)?.destroy();
        else this.clients.get(channel)?.push(pending.subarray(8, end));
        pending = pending.subarray(end);
      }
    });
  }

  private open(channel: number, child: ChildProcessWithoutNullStreams): void {
    const send = (bytes: Buffer, done?: (error?: Error | null) => void) => {
      const header = Buffer.alloc(8);
      header.writeInt32LE(channel);
      header.writeInt32LE(bytes.length, 4);
      child.stdin.write(Buffer.concat([header, bytes]), done);
    };
    const stream = new Duplex({
      read() {},
      write(data: Buffer, _encoding, done) {
        if (!data.length) return done();
        // Every chunk reports to the one callback, so a failed write on an earlier chunk settles
        // this stream instead of surfacing only through the helper process's stdin error.
        let remaining = Math.ceil(data.length / CHUNK);
        let settled = false;
        const settle = (error?: Error | null) => {
          if (settled) return;
          if (error) {
            settled = true;
            done(error);
            return;
          }
          remaining -= 1;
          if (remaining === 0) {
            settled = true;
            done();
          }
        };
        for (let offset = 0; offset < data.length; offset += CHUNK) send(data.subarray(offset, offset + CHUNK), settle);
      },
    });
    this.clients.set(channel, stream);
    stream.once("close", () => {
      this.clients.delete(channel);
      if (this.child === child) send(Buffer.alloc(0));
    });
    this.accept(stream);
  }

  close(): void {
    clearTimeout(this.startupTimer);
    const child = this.child;
    this.child = undefined;
    child?.kill();
    for (const stream of this.clients.values()) stream.destroy();
    this.clients.clear();
  }
}
