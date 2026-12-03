import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import { createSocket } from "node:dgram";
import { C64Client } from "../src/c64Client.js";
import { multicastBindAddress, openMulticastSource } from "../src/videoListener.js";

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
function fakeSource({ frames = 0, from = "127.0.0.1", failWith, onlyGroup } = {}) {
  const requests = [];
  const state = { opened: 0, closed: 0 };
  const open = async (request) => {
    requests.push({ group: request.group, port: request.port, interfaceAddress: request.interfaceAddress });
    if (failWith) throw new Error(failWith);
    state.opened += 1;
    const timer = setTimeout(() => {
      if (onlyGroup && request.group !== onlyGroup) return;
      for (let frame = 0; frame < frames; frame += 1) {
        for (const packet of framePackets(frame)) request.onDatagram(packet, from);
      }
    }, 5);
    return { close: () => { state.closed += 1; clearTimeout(timer); } };
  };
  return { open, requests, state };
}

function clientWithFacade(events, options = {}, configValue = undefined) {
  const client = new C64Client("http://127.0.0.1:1", options);
  client.facadePromise = Promise.resolve({
    type: "c64u",
    async streamStart(stream, target) { events.push(`start ${stream} ${target}`); return { success: true }; },
    async streamStop(stream) { events.push(`stop ${stream}`); return { success: true }; },
    async configGet(category, item) {
      events.push(`config ${category}/${item}`);
      const value = typeof configValue === "function" ? await configValue() : configValue;
      if (value === undefined) throw new Error("no config");
      return value;
    },
    async configSet() { return { success: true }; },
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

test("[A:TOOL-051] read-only mode refuses an audio capture, which always starts a stream", async () => {
  await withAccess("read-only", async () => {
    const events = [];
    const client = clientWithFacade(events);
    await assert.rejects(() => client.captureSamples({ count: 16 }), /Audio capture always starts the audio stream.*read-only.*full or no-destructive/s);
    await assert.rejects(() => client.captureSamples({ count: 16 }), (error) => !/c64_stream/.test(error.message));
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

test("the listener closes on every outcome", async () => {
  await withAccess("full", async () => {
    // A stream is running and the capture succeeds.
    const running = fakeSource({ frames: 2 });
    await clientWithFacade([], { openVideoSource: running.open }).captureFrames({ count: 1 });
    assert.deepEqual(running.state, { opened: 1, closed: 1 });

    // Nothing arrives; the fallback runs.
    const idle = fakeSource({ frames: 0 });
    const client = clientWithFacade([], { openVideoSource: idle.open });
    const facade = await client.facadePromise;
    const sender = createSocket("udp4");
    facade.streamStart = async (_stream, target) => {
      setImmediate(() => { for (const packet of framePackets(0)) sender.send(packet, Number(target.split(":")[1]), "127.0.0.1"); });
      return { success: true };
    };
    try { await client.captureFrames({ count: 1 }); } finally { sender.close(); }
    assert.deepEqual(idle.state, { opened: 1, closed: 1 });
  });
  await withAccess("read-only", async () => {
    const refused = fakeSource({ frames: 0 });
    await assert.rejects(() => clientWithFacade([], { openVideoSource: refused.open }).captureFrames({ count: 1 }), /No running video stream/);
    assert.deepEqual(refused.state, { opened: 1, closed: 1 });
  });
});

test("a stream that stops before the requested frames arrive ends in a timeout, not a fallback", async () => {
  await withAccess("full", async () => {
    const events = [];
    const source = fakeSource({ frames: 1 });
    const client = clientWithFacade(events, { openVideoSource: source.open });
    await assert.rejects(() => client.captureFrames({ count: 3 }), /Timed out after \d+ms while capturing 3 video frame\(s\) from the running stream \(1 complete frame/);
    assert.deepEqual(restEvents(events), [], events.join("|"));
    assert.deepEqual(source.state, { opened: 1, closed: 1 });
  });
});

test("a failure to listen is part of the read-only refusal", async () => {
  await withAccess("read-only", async () => {
    const source = fakeSource({ failWith: "addMembership EADDRNOTAVAIL" });
    const client = clientWithFacade([], { openVideoSource: source.open });
    await assert.rejects(() => client.captureFrames({ count: 1 }), /Listening for one failed: addMembership EADDRNOTAVAIL/);
  });
});

test("prepareVideoCapture listens first and starts no session while a stream runs", async () => {
  await withAccess("full", async () => {
    const events = [];
    const source = fakeSource({ frames: 2 });
    const client = clientWithFacade(events, { openVideoSource: source.open });
    await client.prepareVideoCapture({ keepAliveMs: 1000 });
    assert.deepEqual(restEvents(events), [], events.join("|"));
    assert.deepEqual(source.state, { opened: 1, closed: 1 });
    const result = await client.captureFrames({ count: 1, reuseSession: true });
    assert.equal(result.source, "stream");
    assert.deepEqual(restEvents(events), []);
  });
});

test("prepareVideoCapture starts a session in full mode when no stream runs, and refuses in read-only mode", async () => {
  const events = [];
  const client = clientWithFacade(events, { openVideoSource: fakeSource({ frames: 0 }).open });
  await withAccess("full", async () => {
    await client.prepareVideoCapture({ keepAliveMs: 10_000 });
    assert.match(events.find((event) => event.startsWith("start")), /^start video 127\.0\.0\.1:\d+$/);
    await client.releaseVideoCapture();
  });
  const readOnlyEvents = [];
  await withAccess("read-only", async () => {
    const other = clientWithFacade(readOnlyEvents, { openVideoSource: fakeSource({ frames: 0 }).open });
    await assert.rejects(() => other.prepareVideoCapture(), /No running video stream was found/);
    assert.deepEqual(restEvents(readOnlyEvents), []);
  });
});

test("the group is read from the device once and again after a configuration write", async () => {
  const events = [];
  const configured = { "Data Streams": { "Stream VIC to": { current: "239.1.2.3:5000", default: "239.0.1.64:11000" } } };
  const source = fakeSource({ frames: 1 });
  const client = clientWithFacade(events, { openVideoSource: source.open }, configured);
  await client.captureFrames({ count: 1 });
  await client.captureFrames({ count: 1 });
  assert.equal(events.filter((event) => event.startsWith("config ")).length, 1);
  await client.configSet("Data Streams", "Stream VIC to", "239.9.9.9:6000");
  await client.captureFrames({ count: 1 });
  assert.equal(events.filter((event) => event.startsWith("config ")).length, 2);
});

test("only the Stream VIC to item selects the group", async () => {
  const configured = { "Data Streams": { "Stream VIC to": { current: "192.168.1.5:11000" }, "Stream Audio to": "239.9.9.9:1" } };
  const result = await clientWithFacade([], { openVideoSource: fakeSource({ frames: 1 }).open }, configured).captureFrames({ count: 1 });
  assert.equal(result.stream, "239.0.1.64:11000");
});

test("the listening socket binds to the group address, except on Windows", () => {
  assert.equal(multicastBindAddress("239.0.1.64", "linux"), "239.0.1.64");
  assert.equal(multicastBindAddress("239.0.1.64", "darwin"), "239.0.1.64");
  assert.equal(multicastBindAddress("239.0.1.64", "win32"), "0.0.0.0");
});

test("a real listening socket does not take the unicast datagrams of another receiver on the port", async (t) => {
  if (process.platform === "win32") return t.skip("binds to 0.0.0.0 on Windows");
  const probe = createSocket("udp4");
  await new Promise((resolve) => probe.bind(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  probe.close();
  // The viewer binds first, as 0.0.0.0 with SO_REUSEADDR; on Linux the socket that binds last gets the unicast datagrams.
  const viewer = createSocket({ type: "udp4", reuseAddr: true });
  const viewerGot = [];
  viewer.on("message", (message) => viewerGot.push(message));
  await new Promise((resolve) => viewer.bind(port, "0.0.0.0", resolve));
  let source;
  const received = [];
  try {
    source = await openMulticastSource({
      group: "239.0.1.64", port, interfaceAddress: "127.0.0.1",
      onDatagram: (payload) => received.push(payload), onError: () => {},
    });
  } catch (error) {
    viewer.close();
    return t.skip(`cannot join a multicast group here: ${error.message}`);
  }
  try {
    const sender = createSocket("udp4");
    await new Promise((resolve) => sender.send(Buffer.from("unicast"), port, "127.0.0.1", resolve));
    await new Promise((resolve) => setTimeout(resolve, 100));
    sender.close();
    assert.equal(received.length, 0, "the capture socket received unicast datagrams");
    assert.equal(viewerGot.length, 1);
  } finally {
    viewer.close();
    source.close();
  }
});

const streamsConfig = (value) => ({ "Data Streams": { "Stream VIC to": { current: value } } });
const configReads = (events) => events.filter((event) => event.startsWith("config ")).length;

test("a failed lookup of the group is not cached", async () => {
  const events = [];
  let fail = true;
  const client = clientWithFacade(events, { openVideoSource: fakeSource({ frames: 1 }).open }, () => {
    if (fail) throw new Error("device busy");
    return streamsConfig("239.1.2.3:5000");
  });
  assert.equal((await client.captureFrames({ count: 1 })).stream, "239.0.1.64:11000");
  fail = false;
  assert.equal((await client.captureFrames({ count: 1 })).stream, "239.1.2.3:5000");
  assert.equal(configReads(events), 2);
});

test("a group changed outside this client is found by reading the setting again after a miss", async () => {
  await withAccess("read-only", async () => {
    const events = [];
    let configured = "239.0.1.64:11000";
    const source = fakeSource({ frames: 1, onlyGroup: "239.1.2.3" });
    const client = clientWithFacade(events, { openVideoSource: source.open }, () => streamsConfig(configured));
    // The stream is on 239.0.1.64 first, so only the new group delivers nothing: refused, and the setting is cached.
    await assert.rejects(() => client.captureFrames({ count: 1 }), /No running video stream/);
    assert.equal(configReads(events), 1);
    configured = "239.1.2.3:5000";
    const result = await client.captureFrames({ count: 1 });
    assert.equal(result.source, "stream");
    assert.equal(result.stream, "239.1.2.3:5000");
    assert.deepEqual(restEvents(events), []);
    assert.equal(configReads(events), 2, "one cached read, one read after the miss");
    assert.deepEqual(source.requests.map((request) => request.group), ["239.0.1.64", "239.0.1.64", "239.1.2.3"]);
    assert.deepEqual(source.state, { opened: 3, closed: 3 });
    // The new group is cached now: no further read.
    await client.captureFrames({ count: 1 });
    assert.equal(configReads(events), 2);
  });
});

test("a lookup that was in flight during a configuration write is not cached", async () => {
  const events = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  const client = clientWithFacade(events, { openVideoSource: fakeSource({ frames: 1 }).open }, async () => {
    calls += 1;
    if (calls === 1) await gate;
    return streamsConfig(calls === 1 ? "239.9.9.9:1" : "239.1.2.3:5000");
  });
  const first = client.captureFrames({ count: 1 });
  while (calls < 1) await new Promise((resolve) => setTimeout(resolve, 1));
  await client.configSet("Data Streams", "Stream VIC to", "239.1.2.3:5000");
  release();
  await first;
  const second = await client.captureFrames({ count: 1 });
  assert.equal(calls, 2, "the stale result of the first lookup was not cached");
  assert.equal(second.stream, "239.1.2.3:5000");
});

test("prepareVideoCapture skips the listen window while its own session is live", async () => {
  await withAccess("full", async () => {
    const events = [];
    const source = fakeSource({ frames: 0 });
    const client = clientWithFacade(events, { openVideoSource: source.open });
    await client.prepareVideoCapture({ keepAliveMs: 10_000 });
    assert.equal(source.state.opened, 1);
    await client.prepareVideoCapture({ keepAliveMs: 10_000 });
    assert.equal(source.state.opened, 1, "no second listen");
    assert.equal(events.filter((event) => event.startsWith("start")).length, 1);
    await client.releaseVideoCapture();
  });
});
