import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { register } from "node:module";
import { test } from "node:test";
import { WebSocket } from "ws";
import { createCompanionRelay } from "./companion-relay.mjs";

register("./ts-resolve.mjs", import.meta.url);
const { createRelayHandshake, keyToHex, relayComparison, relayDevicePublicKey, relayKeyPair } = await import("../packages/companion-protocol/src/relay-crypto.ts");
const { RELAY_BODY_LIMIT, RELAY_FRAME_LIMIT } = await import("../packages/companion-protocol/src/relay.ts");
const { COMPANION_VERSION, pairingLink, readPairingLink } = await import("../packages/companion-protocol/src/index.ts");

const desktopId = "a".repeat(48);
const identity = relayKeyPair(randomBytes(32));
const privateKey = keyToHex(identity.secretKey);
const publicKey = keyToHex(identity.publicKey);
const target = { desktopId, publicKey, endpoint: "https://relay.example.com" };

test("pairing links require a relay identity, the current version, and HTTPS in production", () => {
  const code = "b".repeat(48);
  const link = pairingLink(target, code);
  assert.deepEqual(readPairingLink(link), { ...target, code });
  const plaintext = pairingLink({ ...target, endpoint: "http://127.0.0.1:8787" }, code);
  assert.equal(readPairingLink(plaintext), null);
  assert.equal(readPairingLink(plaintext, true)?.endpoint, "http://127.0.0.1:8787");
  assert.equal(readPairingLink(pairingLink({ ...target, publicKey: "bad-key" }, code)), null);
  assert.equal(readPairingLink(link.replace("v=" + COMPANION_VERSION, "v=1")), null);
  assert.equal(readPairingLink(link.replace("v=" + COMPANION_VERSION, "v=2")), null);
  const missingKey = new URL(link);
  missingKey.searchParams.delete("key");
  assert.equal(readPairingLink(missingKey.href), null);
});

test("relay encryption authenticates the desktop key and rejects replay, tampering, and cross-session frames", () => {
  const make = (key = publicKey, endpoint = target.endpoint) => {
    const phone = createRelayHandshake("phone", desktopId, randomBytes, key, endpoint);
    const desktop = createRelayHandshake("desktop", desktopId, randomBytes, privateKey, target.endpoint);
    const sender = phone.finish(desktop.hello);
    const receiver = desktop.finish(phone.hello);
    assert.throws(() => phone.finish(desktop.hello));
    return { sender, receiver };
  };
  const request = { text: "跨网连接 🌐", token: "c".repeat(64) };
  const { sender, receiver } = make();
  const sealed = sender.seal(request);
  assert.equal(sealed.includes(request.token), false);
  assert.deepEqual(receiver.open(sealed), request);
  assert.deepEqual(sender.open(receiver.seal({ ok: true })), { ok: true });
  const seed = randomBytes(32).toString("hex");
  const device = relayDevicePublicKey(seed);
  const signature = sender.signDevice(seed);
  assert.equal(receiver.verifyDevice(device, signature), true);
  assert.equal(make().receiver.verifyDevice(device, signature), false);
  assert.equal(receiver.verifyDevice(relayDevicePublicKey("e".repeat(64)), signature), false);
  assert.match(relayComparison(desktopId, publicKey, "b".repeat(48), device), /^\d{6}$/);
  assert.throws(() => receiver.open(sealed));
  assert.throws(() => make().receiver.open(sealed));
  assert.throws(() => make().receiver.open((sealed[0] === "A" ? "B" : "A") + sealed.slice(1)));
  const wrong = make(keyToHex(relayKeyPair(randomBytes(32)).publicKey));
  assert.throws(() => wrong.receiver.open(wrong.sender.seal(request)));
  const wrongOrigin = make(publicKey, "https://other.example.com");
  assert.throws(() => wrongOrigin.receiver.open(wrongOrigin.sender.seal(request)));
  const lowOrder = createRelayHandshake("desktop", desktopId, randomBytes, privateKey, target.endpoint);
  assert.throws(() => lowOrder.finish("H" + "0".repeat(64)));
});

test("the frame limit admits the largest body seal accepts", () => {
  const phone = createRelayHandshake("phone", desktopId, randomBytes, publicKey, target.endpoint);
  const desktop = createRelayHandshake("desktop", desktopId, randomBytes, privateKey, target.endpoint);
  const sender = phone.finish(desktop.hello);
  const receiver = desktop.finish(phone.hello);
  // seal accepts at most RELAY_BODY_LIMIT/2 UTF-16 code units of JSON text; that body's frame is
  // exactly the limit (ceil(4n/3) is the exact unpadded base64url length), so the largest message
  // must still open on the other side.
  const message = { pad: "x".repeat(RELAY_BODY_LIMIT / 2 - 10) };
  assert.equal(JSON.stringify(message).length, RELAY_BODY_LIMIT / 2);
  const sealed = sender.seal(message);
  assert.equal(sealed.length, RELAY_FRAME_LIMIT);
  assert.deepEqual(receiver.open(sealed), message);
  assert.throws(() => sender.seal({ pad: "x".repeat(RELAY_BODY_LIMIT / 2 - 9) }));
});

test("relay only registers authorized desktops, isolates routes, and forwards opaque frames", { timeout: 7000 }, async () => {
  const key = "d".repeat(64);
  const relay = createCompanionRelay(key);
  relay.server.listen(0, "127.0.0.1");
  await once(relay.server, "listening");
  const base = "ws://127.0.0.1:" + relay.server.address().port + "/companion/relay/v1/";
  const opened = new Set();
  const connect = (path, headers) => {
    const socket = new WebSocket(base + path, { headers });
    opened.add(socket);
    socket.on("error", () => {});
    return socket;
  };
  try {
    const unauthorized = connect("desktop/" + desktopId, { Authorization: "Bearer " + "e".repeat(64) });
    assert.match((await once(unauthorized, "error").catch((error) => [error]))[0].message, /401/);
    const desktop = connect("desktop/" + desktopId, { Authorization: "Bearer " + key });
    assert.equal((await once(desktop, "message"))[0].toString(), "R");
    const missing = connect("phone/" + "e".repeat(48));
    assert.equal((await once(missing, "close"))[0], 4412);
    const phone = connect("phone/" + desktopId);
    await once(phone, "open");
    const readOnDesktop = once(desktop, "message");
    phone.send("opaque-phone-data");
    const frame = (await readOnDesktop)[0].toString();
    assert.match(frame, /^D[0-9a-f]{48}opaque-phone-data$/);
    const readOnPhone = once(phone, "message");
    desktop.send(frame.slice(0, 49) + "opaque-desktop-data");
    assert.equal((await readOnPhone)[0].toString(), "opaque-desktop-data");
    const closed = once(phone, "close");
    desktop.terminate();
    assert.equal((await closed)[0], 4412);
  } finally {
    for (const socket of opened) socket.terminate();
    await relay.close();
  }
});

test("a full route evicts its oldest idle slot, never a subscription, and routes stay isolated", { timeout: 15_000 }, async () => {
  const key = "f".repeat(64);
  const relay = createCompanionRelay(key);
  relay.server.listen(0, "127.0.0.1");
  await once(relay.server, "listening");
  const base = "ws://127.0.0.1:" + relay.server.address().port + "/companion/relay/v1/";
  const opened = new Set();
  const connect = (path, headers) => {
    const socket = new WebSocket(base + path, { headers });
    opened.add(socket);
    socket.on("error", () => {});
    return socket;
  };
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (check) => {
    for (let attempt = 0; attempt < 250 && !check(); attempt++) await delay(20);
    assert.ok(check(), "the relay never reached the expected state");
  };
  const frames = (socket) => { const seen = []; socket.on("message", (raw) => seen.push(raw.toString())); return seen; };
  const otherId = "b".repeat(48);
  try {
    const desktop = connect("desktop/" + desktopId, { Authorization: "Bearer " + key });
    const desktopFrames = frames(desktop);
    const other = connect("desktop/" + otherId, { Authorization: "Bearer " + key });
    const otherFrames = frames(other);
    await until(() => desktopFrames.length === 1 && otherFrames.length === 1);
    assert.deepEqual([desktopFrames[0], otherFrames[0]], ["R", "R"]);

    // 32 phones that open a slot and never send a request fill the route.
    const idle = [];
    for (let index = 0; index < 32; index++) {
      const socket = connect("phone/" + desktopId);
      idle.push(socket);
      await once(socket, "open");
    }
    // A new phone evicts the oldest idle slot instead of being refused.
    const evicted = once(idle[0], "close");
    const newcomer = connect("phone/" + desktopId);
    await once(newcomer, "open");
    assert.equal((await evicted)[0], 4413);
    await until(() => desktopFrames.length === 2);
    assert.match(desktopFrames[1], /^X[0-9a-f]{48}$/);

    // A slot that sent its request is a subscription: it is never evicted.
    const subscriber = connect("phone/" + otherId);
    const subscriberFrames = frames(subscriber);
    await once(subscriber, "open");
    subscriber.send("hello");
    subscriber.send("request");
    await until(() => otherFrames.length === 3);
    const slot = otherFrames[2].slice(1, 49);
    assert.equal(otherFrames[2], "D" + slot + "request");
    // Another route cannot reach this phone, and a third frame ends the socket.
    desktop.send("D" + slot + "leak");
    await delay(300);
    assert.deepEqual(subscriberFrames, []);
    other.send("D" + slot + "delivered");
    await until(() => subscriberFrames.length === 1);
    assert.equal(subscriberFrames[0], "delivered");
    const third = once(subscriber, "close");
    subscriber.send("again");
    assert.equal((await third)[0], 1008);

    // A route whose slots are all subscriptions is full: the next phone is refused, not served by eviction.
    for (let index = 0; index < 32; index++) {
      const socket = connect("phone/" + otherId);
      await once(socket, "open");
      socket.send("hello");
      socket.send("request");
    }
    // The closed subscriber already notified its desktop, so the route saw one more frame than it forwarded.
    await until(() => otherFrames.length >= 4 + 64);
    assert.equal(otherFrames.filter((frame) => frame.startsWith("X")).length, 1);
    const refused = connect("phone/" + otherId);
    assert.equal((await once(refused, "close"))[0], 1013);
  } finally {
    for (const socket of opened) socket.terminate();
    await relay.close();
  }
});
