import nacl from "tweetnacl";
import { hkdf } from "@noble/hashes/hkdf.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { hex, base64urlnopad } from "@scure/base";
import { RELAY_BODY_LIMIT, RELAY_FRAME_LIMIT, RELAY_SECRET } from "./relay.js";

export type SecureRandom = (length: number) => Uint8Array;
export const keyToHex = hex.encode;
const CONTEXT = Uint8Array.from("PI Browser companion relay v1", (character) => character.charCodeAt(0));
const DEVICE_PROOF = Uint8Array.from("PI Browser companion device proof v1", (character) => character.charCodeAt(0));
const PAIRING_COMPARISON = Uint8Array.from("PI Browser companion pairing v1", (character) => character.charCodeAt(0));

export function relayKeyPair(secret: string | Uint8Array) {
  return nacl.box.keyPair.fromSecretKey(typeof secret === "string" ? hex.decode(secret) : secret);
}

export function relayDevicePublicKey(seed: string): string {
  const key = nacl.sign.keyPair.fromSeed(hex.decode(seed));
  key.secretKey.fill(0);
  return keyToHex(key.publicKey);
}

export function relayComparison(desktopId: string, desktopKey: string, invite: string, phoneKey: string): string {
  const digest = sha256(concatBytes(PAIRING_COMPARISON, hex.decode(desktopId + desktopKey + invite + phoneKey)));
  const number = new DataView(digest.buffer, digest.byteOffset, digest.byteLength).getUint32(0) % 1_000_000;
  return String(number).padStart(6, "0");
}

export function publicKeyFromHello(hello: string): string | undefined {
  if (hello.length !== 65 || hello[0] !== "H" || !RELAY_SECRET.test(hello.slice(1))) return undefined;
  return hello.slice(1);
}

/** A fresh, server-authenticated channel. The phone pins the desktop key from the QR code;
 * the desktop checks the phone's signed proof of possession inside the encrypted channel. */
export function createRelayHandshake(
  role: "desktop" | "phone", desktopId: string, random: SecureRandom, desktopKey: string, endpoint: string,
) {
  const ephemeral = relayKeyPair(random(32));
  const identity = role === "desktop" ? relayKeyPair(desktopKey) : null;
  const desktopPublic = identity ? keyToHex(identity.publicKey) : desktopKey;
  const local = keyToHex(ephemeral.publicKey);
  let finished = false;
  return {
    hello: "H" + local,
    finish(remote: string) {
      if (finished) throw new Error("Relay handshake is already complete");
      const remotePublic = publicKeyFromHello(remote);
      if (!remotePublic) throw new Error("Invalid relay handshake");
      finished = true;
      // Bind fresh keys to the pinned desktop identity and both ephemeral public keys. Only the
      // phone speaks first with authenticated data; require that proof before handling requests.
      const transcript = concatBytes(
        hex.decode(desktopId + desktopPublic + (identity ? remotePublic + local : local + remotePublic)),
        Uint8Array.from(endpoint, (character) => character.charCodeAt(0)),
      );
      const input = new Uint8Array(64);
      let keys: Uint8Array;
      try {
        const peer = hex.decode(remotePublic);
        const es = identity ? shared(identity.secretKey, peer) : shared(ephemeral.secretKey, hex.decode(desktopPublic));
        input.set(es);
        es.fill(0);
        const ee = shared(ephemeral.secretKey, peer);
        input.set(ee, 32);
        ee.fill(0);
        keys = hkdf(sha256, input, transcript, CONTEXT, 64);
      } finally {
        input.fill(0);
        ephemeral.secretKey.fill(0);
        identity?.secretKey.fill(0);
      }
      const phoneToDesktop = keys.subarray(0, 32);
      const desktopToPhone = keys.subarray(32);
      const sent = identity ? desktopToPhone : phoneToDesktop;
      const received = identity ? phoneToDesktop : desktopToPhone;
      const proof = concatBytes(DEVICE_PROOF, transcript);
      let outputSequence = 0;
      let inputSequence = 0;
      return {
        signDevice(seed: string): string {
          const key = nacl.sign.keyPair.fromSeed(hex.decode(seed));
          try { return keyToHex(nacl.sign.detached(proof, key.secretKey)); }
          finally { key.secretKey.fill(0); }
        },
        verifyDevice(publicKey: string, signature: string): boolean {
          return nacl.sign.detached.verify(proof, hex.decode(signature), hex.decode(publicKey));
        },
        seal(message: unknown): string {
          // JSON is encoded as UTF-16LE using code units to work on both Hermes and Node.
          const text = JSON.stringify(message);
          if (text.length > RELAY_BODY_LIMIT / 2) throw new Error("Relay message exceeds its size limit");
          const plain = new Uint8Array(text.length * 2);
          for (let i = 0; i < text.length; i++) {
            const char = text.charCodeAt(i);
            plain[i * 2] = char & 255;
            plain[i * 2 + 1] = char >>> 8;
          }
          return base64urlnopad.encode(nacl.secretbox(plain, nonce(outputSequence++), sent));
        },
        open(frame: string): unknown {
          if (frame.length > RELAY_FRAME_LIMIT) throw new Error("Relay frame exceeds its size limit");
          const plain = nacl.secretbox.open(base64urlnopad.decode(frame), nonce(inputSequence++), received);
          if (!plain || plain.length % 2) throw new Error("Invalid encrypted relay frame");
          const text: string[] = [];
          const chars = new Uint16Array(8192);
          for (let offset = 0; offset < plain.length; offset += chars.length * 2) {
            const length = Math.min(chars.length, (plain.length - offset) / 2);
            for (let i = 0; i < length; i++) chars[i] = plain[offset + i * 2]! | (plain[offset + i * 2 + 1]! << 8);
            text.push(String.fromCharCode(...chars.subarray(0, length)));
          }
          return JSON.parse(text.join(""));
        },
      };
    },
  };
}

function nonce(sequence: number): Uint8Array {
  if (!Number.isSafeInteger(sequence)) throw new Error("Relay nonce limit reached");
  const bytes = new Uint8Array(nacl.secretbox.nonceLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, sequence, true);
  view.setUint32(4, Math.floor(sequence / 2 ** 32), true);
  return bytes;
}

function shared(secret: Uint8Array, publicKey: Uint8Array): Uint8Array {
  const result = nacl.scalarMult(secret, publicKey);
  if (!result.some((value) => value !== 0)) throw new Error("Invalid relay public key");
  return result;
}
