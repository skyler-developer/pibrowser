import { randomBytes } from "node:crypto";
import { WebSocket } from "ws";
import { createRelayHandshake, publicKeyFromHello, relayKeyPair, keyToHex } from "@pibrowser/companion-protocol/relay-crypto";
import { RELAY_FRAME_LIMIT, RELAY_HANDSHAKE_MS, RELAY_HEARTBEAT_MS, RELAY_ID, RELAY_MAX_PEERS, RELAY_PEER_HEADROOM, RELAY_REQUEST_LIMIT, relaySocketUrl, type RelayMessage, type RelayTarget } from "@pibrowser/companion-protocol/relay";
import type { CompanionRelayState } from "../shared/companion";

type Channel = ReturnType<ReturnType<typeof createRelayHandshake>["finish"]>;
export interface RelayPeer {
  readonly closed: boolean;
  verifyDevice(publicKey: string, signature: string): boolean;
  send(message: RelayMessage): void;
  close(): void;
}

interface RelayOptions {
  target: RelayTarget;
  privateKey: string;
  accessKey: string;
  onState(state: CompanionRelayState): void;
  onMessage(peer: RelayPeer, message: unknown): Promise<boolean>;
  onClose(peer: RelayPeer): void;
}

interface Slot {
  peer: RelayPeer;
  channel: Channel;
  timeout?: NodeJS.Timeout;
  received: boolean;
  streaming: boolean;
  finish(): void;
}

export function newRelayIdentity() {
  const keys = relayKeyPair(randomBytes(32));
  return { desktopId: randomBytes(24).toString("hex"), publicKey: keyToHex(keys.publicKey), privateKey: keyToHex(keys.secretKey) };
}

export class CompanionRelay {
  private socket?: WebSocket;
  private retry?: NodeJS.Timeout;
  private connectionTimeout?: NodeJS.Timeout;
  private heartbeatTimeout?: NodeJS.Timeout;
  private peerHeartbeat?: NodeJS.Timeout;
  private delay = 1000;
  private stopped = false;
  private readonly slots = new Map<string, Slot>();

  constructor(private readonly options: RelayOptions) {}

  start(): void {
    this.options.onState("connecting");
    this.peerHeartbeat = setInterval(() => {
      for (const { peer, streaming } of this.slots.values()) if (streaming) peer.send({ kind: "heartbeat" });
    }, RELAY_HEARTBEAT_MS);
    this.peerHeartbeat.unref();
    this.open();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retry);
    clearInterval(this.peerHeartbeat);
    this.clearConnectionTimers();
    const socket = this.socket;
    this.socket = undefined;
    this.clearPeers();
    socket?.terminate();
  }

  private clearConnectionTimers(): void {
    clearTimeout(this.connectionTimeout);
    clearTimeout(this.heartbeatTimeout);
  }

  private clearPeers(): void {
    for (const slot of this.slots.keys()) this.closePeer(slot, false);
  }

  private open(): void {
    if (this.stopped) return;
    const { target, accessKey } = this.options;
    const socket = new WebSocket(relaySocketUrl(target.endpoint, "desktop", target.desktopId), {
      headers: { Authorization: "Bearer " + accessKey },
      handshakeTimeout: 8000,
      maxPayload: RELAY_REQUEST_LIMIT + 49,
      perMessageDeflate: false,
    });
    this.socket = socket;
    let ready = false;
    let unauthorized = false;
    this.connectionTimeout = setTimeout(() => socket.terminate(), 10_000);
    this.connectionTimeout.unref();
    const expectPing = () => {
      clearTimeout(this.heartbeatTimeout);
      this.heartbeatTimeout = setTimeout(() => socket.terminate(), 50_000);
      this.heartbeatTimeout.unref();
    };
    socket.on("ping", expectPing);
    socket.on("unexpected-response", (_request, response) => {
      unauthorized = response.statusCode === 401;
      response.destroy();
      socket.terminate();
    });
    socket.on("error", () => socket.terminate());
    socket.once("close", () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.clearConnectionTimers();
      this.clearPeers();
      if (this.stopped) return;
      this.options.onState(unauthorized ? "unauthorized" : "offline");
      if (unauthorized) return;
      this.retry = setTimeout(() => this.open(), this.delay);
      this.retry.unref();
      this.delay = Math.min(this.delay * 2, 15_000);
    });
    socket.on("message", (raw, binary) => {
      if (this.socket !== socket) return;
      if (binary) { socket.terminate(); return; }
      const frame = raw.toString();
      if (!ready) {
        if (frame !== "R") { socket.terminate(); return; }
        ready = true;
        clearTimeout(this.connectionTimeout);
        expectPing();
        this.delay = 1000;
        this.options.onState("online");
        return;
      }
      const kind = frame[0];
      const slot = frame.slice(1, 49);
      if (!RELAY_ID.test(slot)) { socket.terminate(); return; }
      if (kind === "X" && frame.length === 49) this.closePeer(slot, false);
      else if (kind === "D" && frame.length > 49) this.receive(slot, frame.slice(49));
      else socket.terminate();
    });
  }

  private send(frame: string): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount + frame.length > RELAY_FRAME_LIMIT + 49) socket.terminate();
    else socket.send(frame, (error) => { if (error) socket.terminate(); });
  }

  private closePeer(slot: string, notify: boolean): void {
    const state = this.slots.get(slot);
    if (state) {
      this.slots.delete(slot);
      clearTimeout(state.timeout);
      state.finish();
    }
    if (notify) this.send("X" + slot);
  }

  private receive(slot: string, frame: string): void {
    try {
      const state = this.slots.get(slot);
      if (state) {
        if (state.received || frame.length > RELAY_REQUEST_LIMIT) return this.closePeer(slot, true);
        const message = state.channel.open(frame);
        state.received = true;
        clearTimeout(state.timeout);
        void this.options.onMessage(state.peer, message).then((streaming) => { state.streaming = streaming; }, () => state.peer.close());
        return;
      }
      if (!publicKeyFromHello(frame) || this.slots.size >= RELAY_MAX_PEERS + RELAY_PEER_HEADROOM) return this.closePeer(slot, true);
      const { desktopId, endpoint } = this.options.target;
      const handshake = createRelayHandshake("desktop", desktopId, randomBytes, this.options.privateKey, endpoint);
      const channel = handshake.finish(frame);
      let closed = false;
      const peer: RelayPeer = {
        get closed() { return closed; },
        verifyDevice: channel.verifyDevice,
        send: (message) => {
          if (closed) return;
          try { this.send("D" + slot + channel.seal(message)); }
          catch { this.closePeer(slot, true); }
        },
        close: () => { if (!closed) this.closePeer(slot, true); },
      };
      // Mark the peer closed before reporting it so late task completions can't send to this slot.
      const stateWithClose = { channel, peer, received: false, streaming: false, timeout: setTimeout(() => this.closePeer(slot, true), RELAY_HANDSHAKE_MS),
        finish: () => { closed = true; this.options.onClose(peer); } };
      stateWithClose.timeout.unref();
      this.slots.set(slot, stateWithClose);
      this.send("D" + slot + handshake.hello);
    } catch { this.closePeer(slot, true); }
  }
}
