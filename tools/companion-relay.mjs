import { createServer } from "node:http";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";

const PATH = /^\/companion\/relay\/v1\/(desktop|phone)\/([0-9a-f]{48})$/;
const FRAME_LIMIT = 6 * 1024 * 1024;
const PHONE_FRAME_LIMIT = 256 * 1024;
const MAX_ROUTES = 16;
// Mirrors RELAY_MAX_PEERS in packages/companion-protocol/src/relay.ts.
const MAX_PHONES = 32;
const MAX_CONNECTIONS = 256;

export function createCompanionRelay(accessKey) {
  if (typeof accessKey !== "string" || !/^[0-9a-f]{64}$/.test(accessKey)) {
    throw new Error("PI_BROWSER_RELAY_ACCESS_KEY must be 64 lowercase hex characters.");
  }
  const allowedKey = Buffer.from(accessKey, "hex");
  const desktops = new Map();
  const desktopSockets = new WebSocketServer({ noServer: true, maxPayload: FRAME_LIMIT, perMessageDeflate: false });
  const phoneSockets = new WebSocketServer({ noServer: true, maxPayload: PHONE_FRAME_LIMIT, perMessageDeflate: false });
  const server = createServer({ headersTimeout: 5000, requestTimeout: 5000, maxHeaderSize: 4096 }, (_req, res) => {
    res.writeHead(404).end();
  });
  server.maxConnections = MAX_CONNECTIONS;

  function send(socket, frame) {
    if (socket.readyState !== WebSocket.OPEN) return false;
    if (socket.bufferedAmount + frame.length > FRAME_LIMIT) { socket.terminate(); return false; }
    socket.send(frame, (error) => { if (error) socket.terminate(); });
    return true;
  }

  function attachDesktop(socket, id) {
    const old = desktops.get(id);
    const desktop = { socket, phones: new Map() };
    desktops.set(id, desktop);
    old?.socket.terminate();
    socket.once("close", () => {
      if (desktops.get(id) === desktop) desktops.delete(id);
    for (const phone of desktop.phones.values()) phone.socket.close(4412);
    });
    socket.on("message", (raw, binary) => {
      if (binary || raw.length < 49) { socket.close(1002); return; }
      const kind = raw.toString("ascii", 0, 1);
      const slot = raw.toString("ascii", 1, 49);
      const phone = desktop.phones.get(slot);
      if (!phone) return;
      if (kind === "D" && raw.length > 49) {
      if (!send(phone.socket, raw.toString("utf8", 49))) phone.socket.terminate();
    } else if (kind === "X" && raw.length === 49) phone.socket.close(4413);
      else socket.close(1002);
    });
    send(socket, "R");
  }

  function attachPhone(socket, desktop) {
    if (!desktop || desktop.socket.readyState !== WebSocket.OPEN) { socket.close(4412); return; }
  if (desktop.phones.size >= MAX_PHONES) {
    // Phones are not authenticated here, so a full route evicts its oldest slot that never sent a
    // request: a squatter cannot keep a real phone out, and a subscription is never evicted.
    const idle = [...desktop.phones].find(([, phone]) => phone.frames < 2);
    if (!idle) { socket.close(1013); return; }
    desktop.phones.delete(idle[0]);
    idle[1].socket.close(4413);
  }
    const slot = randomBytes(24).toString("hex");
  const phone = { socket, frames: 0 };
  desktop.phones.set(slot, phone);
  const timeout = setTimeout(() => { if (phone.frames < 2) socket.close(1008); }, 15_000);
    socket.once("close", () => {
      clearTimeout(timeout);
    if (desktop.phones.get(slot) === phone) desktop.phones.delete(slot);
      send(desktop.socket, "X" + slot);
    });
    socket.on("message", (raw, binary) => {
      // Each phone socket can serve one bounded request or one event subscription.
    if (binary || raw.length === 0 || ++phone.frames > 2) { socket.close(1008); return; }
      if (!send(desktop.socket, "D" + slot + raw.toString("utf8"))) socket.close(4412);
    });
  }

  server.on("upgrade", (req, socket, head) => {
    const route = PATH.exec(req.url ?? "");
    const role = route?.[1];
    const id = route?.[2];
    if (!id || desktopSockets.clients.size + phoneSockets.clients.size >= MAX_CONNECTIONS) { socket.destroy(); return; }
    if (role === "desktop") {
      const supplied = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization ?? "")?.[1];
      if (!supplied || !timingSafeEqual(allowedKey, Buffer.from(supplied, "hex"))) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      if (!desktops.has(id) && desktops.size >= MAX_ROUTES) { socket.destroy(); return; }
    }
    const sockets = role === "desktop" ? desktopSockets : phoneSockets;
    sockets.handleUpgrade(req, socket, head, (stream) => {
      stream.isResponsive = true;
      stream.on("pong", () => { stream.isResponsive = true; });
      stream.on("error", () => stream.terminate());
      if (role === "desktop") attachDesktop(stream, id);
      else attachPhone(stream, desktops.get(id));
    });
  });

  const heartbeat = setInterval(() => {
    for (const server of [desktopSockets, phoneSockets]) {
      for (const socket of server.clients) {
        if (socket.readyState !== WebSocket.OPEN) continue;
        if (!socket.isResponsive) socket.terminate();
        else { socket.isResponsive = false; socket.ping(); }
      }
    }
  }, 20_000);
  heartbeat.unref();
  return {
    server,
    close() {
      clearInterval(heartbeat);
      for (const sockets of [desktopSockets, phoneSockets]) {
        for (const socket of sockets.clients) socket.terminate();
        sockets.close();
      }
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

function startedDirectly() {
  if (!process.argv[1]) return false;
  // The module URL is the real path, which on Windows may differ from argv in drive-letter case.
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
  catch { return false; }
}

if (startedDirectly()) {
  const port = Number(process.env.PI_BROWSER_RELAY_PORT ?? "8787");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PI_BROWSER_RELAY_PORT");
  const relay = createCompanionRelay(process.env.PI_BROWSER_RELAY_ACCESS_KEY);
  relay.server.listen(port, "127.0.0.1", () => console.log("PI Browser relay listening on 127.0.0.1:" + port));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { void relay.close(); });
}
