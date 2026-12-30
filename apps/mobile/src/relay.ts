import { getRandomBytesAsync } from "expo-crypto";
import { createRelayHandshake, relayDevicePublicKey } from "@pibrowser/companion-protocol/relay-crypto";
import { RELAY_FRAME_LIMIT, RELAY_HEARTBEAT_MS, RELAY_REQUEST_LIMIT, RELAY_TIMEOUT_MS, relaySocketUrl, type RelayRequest, type RelayTarget } from "@pibrowser/companion-protocol/relay";

/** The relay sees the route and encrypted frames. Only the desktop can establish this channel. */
export function openRelay(target: RelayTarget, seed: string, request: RelayRequest, receive: (value: unknown) => void, disconnected: () => void) {
  let socket: WebSocket | undefined;
  let heartbeat: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const close = (unexpected = false) => {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    clearTimeout(heartbeat);
    if (socket) {
      socket.onclose = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onopen = null;
      socket.close();
    }
    if (unexpected) disconnected();
  };
  const timeout = setTimeout(() => close(true), RELAY_TIMEOUT_MS);
  void getRandomBytesAsync(32).then((secret) => {
    if (closed) return;
    const handshake = createRelayHandshake("phone", target.desktopId, () => secret, target.publicKey, target.endpoint);
    const stream = new WebSocket(relaySocketUrl(target.endpoint, "phone", target.desktopId));
    socket = stream;
    let channel: ReturnType<typeof handshake.finish> | undefined;
    stream.onopen = () => stream.send(handshake.hello);
    stream.onclose = stream.onerror = () => close(true);
    stream.onmessage = ({ data }) => {
      try {
        if (typeof data !== "string" || data.length > RELAY_FRAME_LIMIT) throw new Error("Invalid relay frame");
        if (!channel) {
          channel = handshake.finish(data);
          const frame = channel.seal({ ...request, deviceKey: relayDevicePublicKey(seed), signature: channel.signDevice(seed) });
          if (frame.length > RELAY_REQUEST_LIMIT) throw new Error("Relay request is too large");
          stream.send(frame);
          return;
        }
        const value = channel.open(data);
        clearTimeout(timeout);
        clearTimeout(heartbeat);
        heartbeat = setTimeout(() => close(true), RELAY_HEARTBEAT_MS * 2 + 5000);
        receive(value);
      } catch { close(true); }
    };
  }).catch(() => close(true));
  return () => close();
}
