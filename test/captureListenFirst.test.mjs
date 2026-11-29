import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import { createSocket } from "node:dgram";
import { C64Client } from "../src/c64Client.js";

// Issue #213: capture_frame is a read operation, so it must not redirect or stop a video stream.
// It listens on the video multicast group first and starts a stream only when none is running,
// and that fallback is a write that read-only mode refuses.

function videoPacket(frame, line, last) {
  const header = Buffer.alloc(12);
  header.writeUInt16LE(frame & 0xffff, 2);
  header.writeUInt16LE(line | (last ? 0x8000 : 0), 4);
  header.writeUInt16LE(384, 6);
  header.writeUInt8(4, 8);
  header.writeUInt8(4, 9);
  return Buffer.concat([header, Buffer.alloc(192 * 4, frame & 0xff)]);
}

function framePackets(frame) {
  const packets = [];
  for (let line = 0; line < 272; line += 4) packets.push(videoPacket(frame, line, line === 268));
  return packets;
}

/** A listener source that records the requested group and delivers the given frames after it opens. */
function fakeSource({ frames = 0, from = "127.0.0.1" } = {}) {
  const requests = [];
  const open = async (request) => {
    requests.push({ group: request.group, port: request.port, interfaceAddress: request.interfaceAddress });
    const timer = setTimeout(() => {
      for (let frame = 0; frame < frames; frame += 1) {
        for (const packet of framePackets(frame)) request.onDatagram(packet, from);
      }
    }, 5);
    return { close: () => clearTimeout(timer) };
  };
  return { open, requests };
}

function clientWithFacade(events, options = {}, configValue = undefined) {
  const client = new C64Client("http://127.0.0.1:1", options);
  client.facadePromise = Promise.resolve({
    type: "c64u",
    async streamStart(stream, target) { events.push(`start ${stream} ${target}`); return { success: true }; },
    async streamStop(stream) { events.push(`stop ${stream}`); return { success: true }; },
    async configGet(category, item) {
      events.push(`config ${category}/${item}`);
      if (configValue === undefined) throw new Error("no config");
      return configValue;
    },
  });
  return client;
}

async function withAccess(mode, fn) {
  const previous = process.env.C64BRIDGE_ACCESS;
  if (mode === undefined) delete process.env.C64BRIDGE_ACCESS;
  else process.env.C64BRIDGE_ACCESS = mode;
  try { return await fn(); }
  finally {
    if (previous === undefined) delete process.env.C64BRIDGE_ACCESS;
    else process.env.C64BRIDGE_ACCESS = previous;
  }
}

const restEvents = (events) => events.filter((event) => !event.startsWith("config "));

test("read-only mode refuses a capture when no stream is running and starts nothing", async () => {
  await withAccess("read-only", async () => {
    const events = [];
    const source = fakeSource({ frames: 0 });
    const client = clientWithFacade(events, { openVideoSource: source.open });
    await assert.rejects(
      () => client.captureFrames({ count: 1 }),
      (error) => /No running video stream was found/.test(error.message)
        && /read-only/.test(error.message)
        && /239\.0\.1\.64:11000/.test(error.message)
        && /c64_stream/.test(error.message),
    );
    await assert.rejects(() => client.captureFrames({ count: 1, reuseSession: true }), /No running video stream/);
    await assert.rejects(() => client.prepareVideoCapture(), /No running video stream/);
    assert.deepEqual(restEvents(events), [], events.join("|"));
  });
});

test("read-only mode refuses an audio capture, which always starts a stream", async () => {
  await withAccess("read-only", async () => {
    const events = [];
    const client = clientWithFacade(events);
    await assert.rejects(() => client.captureSamples({ count: 16 }), /No running audio stream was found.*read-only/s);
    assert.deepEqual(restEvents(events), []);
  });
});

test("frames from a running stream are captured passively without any stream call", async () => {
  await withAccess("read-only", async () => {
    const events = [];
    const source = fakeSource({ frames: 3 });
    const client = clientWithFacade(events, { openVideoSource: source.open });
    const result = await client.captureFrames({ count: 2 });
    assert.equal(result.source, "stream");
    assert.equal(result.stream, "239.0.1.64:11000");
    assert.equal(result.frames.length, 2);
    assert.ok(result.frames.every((frame) => frame.complete && frame.width === 384 && frame.height === 272));
    assert.equal(result.frameAgesMs.length, 2);
    assert.ok(result.frameAgesMs.every((age) => Number.isInteger(age) && age >= 0));
    assert.deepEqual(restEvents(events), [], events.join("|"));
    assert.deepEqual(source.requests.map((request) => request.group), ["239.0.1.64"]);
  });
});

test("the reusable-session capture path also listens first", async () => {
  await withAccess("read-only", async () => {
    const events = [];
    const client = clientWithFacade(events, { openVideoSource: fakeSource({ frames: 1 }).open });
    const result = await client.captureFrames({ count: 1, reuseSession: true, keepAliveMs: 1000 });
    assert.equal(result.source, "stream");
    assert.deepEqual(restEvents(events), []);
  });
});

test("packets from an address other than the device are ignored", async () => {
  await withAccess("read-only", async () => {
    const events = [];
    const client = clientWithFacade(events, { openVideoSource: fakeSource({ frames: 1, from: "10.9.9.9" }).open });
    await assert.rejects(() => client.captureFrames({ count: 1 }), /No running video stream/);
  });
});

test("a multicast address in the Data Streams configuration selects the group", async () => {
  const configured = { "Data Streams": { "Stream VIC to": "239.1.2.3:5000" } };
  const source = fakeSource({ frames: 1 });
  const client = clientWithFacade([], { openVideoSource: source.open }, configured);
  const result = await client.captureFrames({ count: 1 });
  assert.equal(result.stream, "239.1.2.3:5000");
  assert.deepEqual(source.requests.map((request) => `${request.group}:${request.port}`), ["239.1.2.3:5000"]);

  const unicast = { "Data Streams": { "Stream VIC to": "192.168.1.50:11000" } };
  const other = fakeSource({ frames: 1 });
  const result2 = await clientWithFacade([], { openVideoSource: other.open }, unicast).captureFrames({ count: 1 });
  assert.equal(result2.stream, "239.0.1.64:11000");
});

test("full mode starts and stops a stream when none is running", async () => {
  await withAccess("full", async () => {
    const sender = createSocket("udp4");
    const events = [];
    const client = clientWithFacade(events, { openVideoSource: fakeSource({ frames: 0 }).open });
    const facade = await client.facadePromise;
    facade.streamStart = async (stream, target) => {
      events.push(`start ${stream} ${target}`);
      const port = Number(target.split(":")[1]);
      setImmediate(() => { for (const packet of framePackets(0)) sender.send(packet, port, "127.0.0.1"); });
      return { success: true };
    };
    try {
      const result = await client.captureFrames({ count: 1 });
      assert.equal(result.source, "started");
      assert.equal(result.frames.length, 1);
      assert.equal(restEvents(events).length, 2, events.join("|"));
      assert.match(events.find((event) => event.startsWith("start")), /^start video 127\.0\.0\.1:\d+$/);
      assert.ok(events.includes("stop video"));
    } finally {
      sender.close();
    }
  });
});
