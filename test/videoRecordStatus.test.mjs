import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { C64Client } from "../src/c64Client.js";
import { encodeGif } from "../src/gifEncode.js";
import { VIC_PALETTE } from "../src/vicBitmap.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { forgetUserStream, rememberStream } from "../src/streamTargets.js";

// Issue #206: c64_graphics record writes an animated GIF from the video stream, and
// c64_stream status reports whether a stream runs. Both listen first, like capture_frame.

/** A GIF decoder written for this test (LZW, blocks, extensions), independent of omggif's own reader. */
function decodeGif(bytes) {
  let pos = 0;
  const u8 = () => bytes[pos++];
  const u16 = () => { const value = bytes[pos] | (bytes[pos + 1] << 8); pos += 2; return value; };
  assert.equal(bytes.subarray(0, 6).toString("latin1"), "GIF89a");
  pos = 6;
  const width = u16();
  const height = u16();
  const packed = u8();
  pos += 2; // background colour index, pixel aspect ratio
  const readTable = (flag, sizeBits) => {
    if (!(flag)) return null;
    const entries = 1 << (sizeBits + 1);
    const table = [];
    for (let i = 0; i < entries; i += 1) { table.push([bytes[pos], bytes[pos + 1], bytes[pos + 2]]); pos += 3; }
    return table;
  };
  const globalTable = readTable(packed & 0x80, packed & 7);
  const frames = [];
  let loop = null;
  let delayCs = 0;
  const subBlocks = () => {
    const parts = [];
    for (let size = u8(); size !== 0; size = u8()) { parts.push(bytes.subarray(pos, pos + size)); pos += size; }
    return Buffer.concat(parts);
  };
  for (;;) {
    const marker = u8();
    if (marker === 0x3b) break;
    if (marker === 0x21) {
      const label = u8();
      if (label === 0xf9) { pos += 2; delayCs = u16(); pos += 2; } // block size and packed byte, delay, transparent index and terminator
      else if (label === 0xff) {
        const size = u8();
        const name = bytes.subarray(pos, pos + size).toString("latin1");
        pos += size;
        const data = subBlocks();
        if (name === "NETSCAPE2.0") loop = data[1] | (data[2] << 8);
      } else subBlocks();
      continue;
    }
    assert.equal(marker, 0x2c, `unexpected block ${marker}`);
    const left = u16(); const top = u16(); const w = u16(); const h = u16();
    const imagePacked = u8();
    assert.equal(imagePacked & 0x40, 0, "interlaced frames are not expected");
    const table = readTable(imagePacked & 0x80, imagePacked & 7) ?? globalTable;
    const minCodeSize = u8();
    const data = subBlocks();
    // LZW
    const clear = 1 << minCodeSize;
    const end = clear + 1;
    let codeSize = minCodeSize + 1;
    let dictionary = [];
    const reset = () => { dictionary = []; for (let i = 0; i < clear; i += 1) dictionary.push([i]); dictionary.push(null, null); codeSize = minCodeSize + 1; };
    reset();
    const out = [];
    let bitPos = 0;
    let previous = null;
    for (;;) {
      let code = 0;
      for (let b = 0; b < codeSize; b += 1) {
        const bit = (data[bitPos >> 3] >> (bitPos & 7)) & 1;
        code |= bit << b;
        bitPos += 1;
      }
      if (code === clear) { reset(); previous = null; continue; }
      if (code === end) break;
      let entry;
      if (code < dictionary.length) entry = dictionary[code];
      else { assert.ok(previous, "bad LZW stream"); entry = [...previous, previous[0]]; }
      out.push(...entry);
      if (previous) dictionary.push([...previous, entry[0]]);
      previous = entry;
      if (dictionary.length === (1 << codeSize) && codeSize < 12) codeSize += 1;
    }
    frames.push({ left, top, width: w, height: h, indices: Uint8Array.from(out), table, delayCs });
  }
  return { width, height, globalTable, frames, loop };
}

function pattern(seed, width, height) {
  const pixels = new Uint8Array(width * height);
  for (let i = 0; i < pixels.length; i += 1) pixels[i] = ((i * 7) ^ (i >> 3) ^ seed) & 0x0f;
  return pixels;
}

test("a GIF decodes with an independent decoder to the exact frames, palette, delays and loop count", () => {
  const width = 384;
  const height = 272;
  const frames = [0, 1, 2].map((seed) => pattern(seed * 5, width, height));
  const gif = encodeGif(frames.map((pixels, index) => ({ pixels, durationMs: 100 + index * 40 })), width, height);
  const decoded = decodeGif(gif);
  assert.equal(decoded.width, width);
  assert.equal(decoded.height, height);
  assert.equal(decoded.loop, 0);
  assert.deepEqual(decoded.globalTable, VIC_PALETTE.map((color) => [...color]));
  assert.equal(decoded.frames.length, 3);
  decoded.frames.forEach((frame, index) => {
    assert.equal(frame.width, width);
    assert.equal(frame.height, height);
    assert.deepEqual(Array.from(frame.indices), Array.from(frames[index]), `frame ${index} pixels`);
    assert.equal(frame.delayCs, 10 + index * 4);
  });
});

function videoPacket(frame, line, last) {
  const header = Buffer.alloc(12);
  header.writeUInt16LE(frame & 0xffff, 2);
  header.writeUInt16LE(line | (last ? 0x8000 : 0), 4);
  header.writeUInt16LE(384, 6);
  header.writeUInt8(4, 8);
  header.writeUInt8(4, 9);
  return Buffer.concat([header, Buffer.alloc(192 * 4, (frame & 0x0f) * 0x11)]);
}

function framePackets(frame) {
  const packets = [];
  for (let line = 0; line < 272; line += 4) packets.push(videoPacket(frame, line, line === 268));
  return packets;
}

/**
 * A listener source driven by a fake clock. After it opens, it delivers `frames` frames one
 * millisecond apart in real time, 20 ms apart on the fake clock, then leaves the clock at `finalMs`.
 */
function fakeStream({ frames, finalMs, clock, immediate = false, only, stepMs = 20 }) {
  const open = async (request) => {
    let timer;
    // `only` limits the stream to the multicast listener (port 11000) or to the unicast fallback (port 0).
    if ((only === "unicast" && request.port !== 0) || (only === "multicast" && request.port === 0)) return { close() {} };
    if (immediate) {
      // Everything arrives before open() returns, so the result does not depend on timers or machine load.
      for (let frame = 0; frame < frames; frame += 1) {
        clock.now = frame * 20;
        for (const packet of framePackets(frame)) request.onDatagram(packet, "127.0.0.1");
      }
      clock.now = finalMs ?? clock.now;
      return { close() {} };
    }
    const deliver = (frame) => {
      if (frame >= frames) { clock.now = finalMs ?? clock.now; return; }
      clock.now = frame * stepMs;
      for (const packet of framePackets(frame)) request.onDatagram(packet, "127.0.0.1");
      timer = setTimeout(() => deliver(frame + 1), 1);
    };
    timer = setTimeout(() => deliver(0), 5);
    return { close: () => clearTimeout(timer) };
  };
  return { open };
}

function clientFor(events, options) {
  const client = new C64Client("http://127.0.0.1:1", options);
  client.facadePromise = Promise.resolve({
    type: "c64u",
    async streamStart(stream, target) { events.push(`start ${stream} ${target}`); return { success: true }; },
    async streamStop(stream) { events.push(`stop ${stream}`); return { success: true }; },
    async configGet() { throw new Error("no config"); },
  });
  return client;
}

async function withAccess(mode, fn) {
  const previous = process.env.C64BRIDGE_ACCESS;
  process.env.C64BRIDGE_ACCESS = mode;
  try { return await fn(); }
  finally {
    if (previous === undefined) delete process.env.C64BRIDGE_ACCESS;
    else process.env.C64BRIDGE_ACCESS = previous;
  }
}

test("recording samples a running stream at the requested rate without any stream call", async () => {
  const clock = { now: 0 };
  const events = [];
  const progress = [];
  const client = clientFor(events, { openVideoSource: fakeStream({ frames: 60, clock }).open, clock: () => clock.now });
  const recording = await withAccess("full", () => client.recordVideo({ durationMs: 1000, fps: 10, onProgress: (elapsed, total) => progress.push([elapsed, total]) }));
  assert.equal(recording.source, "stream");
  assert.equal(recording.stream, "239.0.1.64:11000");
  assert.deepEqual(recording.frames.map((entry) => entry.atMs), [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]);
  assert.equal(recording.durationMs, 1000);
  assert.deepEqual(events, []);
  assert.deepEqual(progress.at(-1), [1000, 1000]);
});

test("record writes a GIF file whose frames and timing match the recording", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "c64-record-"));
  try {
    const clock = { now: 0 };
    const client = clientFor([], { openVideoSource: fakeStream({ frames: 40, clock }).open, clock: () => clock.now });
    const target = path.join(directory, "capture.gif");
    const ctx = {
      client,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    };
    const result = await withAccess("full", () => toolRegistry.invoke("c64_graphics", { op: "record", durationMs: 600, fps: 10, outputPath: target }, ctx));
    assert.ok(!result.isError, JSON.stringify(result.structuredContent));
    const data = result.structuredContent.data;
    assert.equal(data.path, fs.realpathSync(target));
    assert.equal(data.source, "stream");
    assert.equal(data.frames, 7);
    assert.equal(data.width, 384);
    assert.equal(data.height, 272);
    const decoded = decodeGif(fs.readFileSync(target));
    assert.equal(decoded.frames.length, 7);
    assert.deepEqual(decoded.frames.map((frame) => frame.delayCs), [10, 10, 10, 10, 10, 10, 10]);
    // The test frames are filled with their frame number (modulo 16); every 5th frame is sampled, starting with frame 1 because the first frame arrives while the capture is still deciding that a stream runs.
    assert.deepEqual(decoded.frames.map((frame) => frame.indices[0]), [1, 6, 11, 16, 21, 26, 31].map((n) => n & 0x0f));
    assert.ok(decoded.frames.every((frame) => frame.indices.every((value) => value === frame.indices[0])));
    // An existing file is not replaced without overwrite.
    const second = await withAccess("full", () => toolRegistry.invoke("c64_graphics", { op: "record", durationMs: 600, fps: 10, outputPath: target }, ctx));
    assert.equal(second.isError, true);
    assert.match(JSON.stringify(second.structuredContent), /overwrite/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("record rejects a recording of more than 300 frames and a path outside the allowed directories", async () => {
  const client = clientFor([], { clock: () => 0 });
  const ctx = { client, logger: { debug() {}, info() {}, warn() {}, error() {} } };
  const tooMany = await toolRegistry.invoke("c64_graphics", { op: "record", durationMs: 30000, fps: 25 }, ctx);
  assert.equal(tooMany.isError, true);
  assert.match(JSON.stringify(tooMany.structuredContent), /300 frames/);
  // Sampling includes both end points, so 30 s at 10 fps would be 301 frames, and so would 12 s at 25 fps.
  for (const args of [{ durationMs: 30000, fps: 10 }, { durationMs: 12000, fps: 25 }]) {
    const boundary = await toolRegistry.invoke("c64_graphics", { op: "record", ...args }, ctx);
    assert.equal(boundary.isError, true, JSON.stringify(args));
    assert.match(JSON.stringify(boundary.structuredContent), /more than 300 frames/);
  }
  const outside = await toolRegistry.invoke("c64_graphics", { op: "record", durationMs: 1000, outputPath: "/etc/c64bridge-test.gif" }, ctx);
  assert.equal(outside.isError, true);
  assert.match(JSON.stringify(outside.structuredContent), /outside the allowed directories/);
});

test("with no stream running, read-only mode refuses to record and starts nothing", async () => {
  const clock = { now: 0 };
  const events = [];
  const client = clientFor(events, { openVideoSource: fakeStream({ frames: 0, clock, immediate: true }).open, clock: () => clock.now });
  await withAccess("read-only", async () => {
    await assert.rejects(() => client.recordVideo({ durationMs: 500, fps: 10 }), /No running video stream was found.*read-only/s);
    assert.deepEqual(events, []);
  });
});

test("with no stream running, full mode starts a stream, records it, stops it and restores the user's stream", async () => {
  const clock = { now: 0 };
  const events = [];
  rememberStream({ stream: "video", interface: "ethernet", target: "192.168.1.10:11000", receiver: "192.168.1.10:11000", options: {}, user: true, state: "running" });
  try {
    const client = clientFor(events, { openVideoSource: fakeStream({ frames: 20, clock, only: "unicast" }).open, clock: () => clock.now });
    const recording = await withAccess("full", () => client.recordVideo({ durationMs: 200, fps: 10 }));
    assert.equal(recording.source, "started");
    assert.ok(recording.frames.length >= 2);
    assert.deepEqual(events, ["start video 127.0.0.1:0", "stop video", "start video 192.168.1.10:11000"]);
    assert.match(recording.warnings.join(" "), /restarted toward 192\.168\.1\.10:11000/);
  } finally {
    forgetUserStream("video", "ethernet");
  }
});

test("a cancel during the listen window starts no stream", async () => {
  const clock = { now: 0 };
  const events = [];
  const client = clientFor(events, { openVideoSource: fakeStream({ frames: 0, clock, immediate: true }).open, clock: () => clock.now });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 50);
  await withAccess("full", async () => {
    await assert.rejects(() => client.recordVideo({ durationMs: 5000, fps: 10, signal: controller.signal }), /abort|cancel/i);
  });
  assert.deepEqual(events, []);
});

test("cancelling a started recording stops the stream and writes no file", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "c64-record-"));
  try {
    const clock = { now: 0 };
    const events = [];
    const client = clientFor(events, { openVideoSource: fakeStream({ frames: 400, clock, only: "unicast" }).open, clock: () => clock.now });
    const controller = new AbortController();
    const facade = await client.facadePromise;
    facade.streamStart = async (stream, target) => { events.push(`start ${stream} ${target}`); controller.abort(); return { success: true }; };
    const target = path.join(directory, "cancelled.gif");
    const ctx = { client, signal: controller.signal, logger: { debug() {}, info() {}, warn() {}, error() {} } };
    const result = await withAccess("full", () => toolRegistry.invoke("c64_graphics", { op: "record", durationMs: 5000, outputPath: target }, ctx));
    assert.equal(result.isError, true);
    assert.equal(result.metadata.cancelled, true);
    assert.deepEqual(events, ["start video 127.0.0.1:0", "stop video"]);
    assert.equal(fs.existsSync(target), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a stream that stops delivering ends the recording with the frames received and a warning", async () => {
  const clock = { now: 0 };
  const client = clientFor([], { openVideoSource: fakeStream({ frames: 3, clock }).open, clock: () => clock.now });
  const recording = await client.recordVideo({ durationMs: 5000, fps: 10, stallMs: 50 });
  assert.ok(recording.frames.length >= 1);
  assert.match(recording.warnings.join(" "), /stopped delivering frames after \d+ ms; the recording is shorter than requested/);
});

test("a recording stops at the frame limit even when the duration allows more", async () => {
  const clock = { now: 0 };
  // One frame every 100 ms of stream time: 30 s at 10 fps would hold 301 frames with both end points.
  const client = clientFor([], { openVideoSource: fakeStream({ frames: 400, clock, stepMs: 100 }).open, clock: () => clock.now });
  const recording = await client.recordVideo({ durationMs: 30000, fps: 10, maxFrames: 300 });
  assert.equal(recording.frames.length, 300);
  assert.match(recording.warnings.join(" "), /limit of 300 frames/);
});

test("cancelling a recording of a running stream stops it", async () => {
  const clock = { now: 0 };
  const client = clientFor([], { openVideoSource: fakeStream({ frames: 1, clock }).open, clock: () => clock.now });
  const controller = new AbortController();
  const pending = client.recordVideo({ durationMs: 5000, fps: 10, signal: controller.signal });
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(() => pending, /abort|cancel/i);
});

test("stream status reports a running stream with its frame rate, age and source address", async () => {
  const clock = { now: 0 };
  const client = clientFor([], { openVideoSource: fakeStream({ frames: 11, finalMs: 230, clock, immediate: true }).open, clock: () => clock.now });
  const status = await client.videoStreamStatus({ listenMs: 100 });
  assert.equal(status.running, true);
  assert.equal(status.stream, "239.0.1.64:11000");
  assert.equal(status.sourceAddress, "127.0.0.1");
  assert.equal(status.framesPerSecond, 50);
  assert.equal(status.newestPacketAgeMs, 30);
});

test("stream status reports a stream whose newest packet is older than 200 ms as stopped", async () => {
  const clock = { now: 0 };
  const client = clientFor([], { openVideoSource: fakeStream({ frames: 5, finalMs: 1000, clock, immediate: true }).open, clock: () => clock.now });
  const status = await client.videoStreamStatus({ listenMs: 100 });
  assert.equal(status.running, false);
  assert.equal(status.newestPacketAgeMs, 920);
  assert.match(status.note, /stopped/);
});

test("stream status reports no stream when no packet arrives", async () => {
  const clock = { now: 0 };
  const events = [];
  const client = clientFor(events, { openVideoSource: fakeStream({ frames: 0, clock, immediate: true }).open, clock: () => clock.now });
  const status = await client.videoStreamStatus({ listenMs: 100 });
  assert.equal(status.running, false);
  assert.equal(status.newestPacketAgeMs, null);
  assert.match(status.note, /c64_stream start/);
  assert.deepEqual(events, []);
});

test("the c64_stream status tool call is a read and works in read-only mode", async () => {
  const clock = { now: 0 };
  const client = clientFor([], { openVideoSource: fakeStream({ frames: 11, finalMs: 230, clock, immediate: true }).open, clock: () => clock.now });
  const ctx = { client, logger: { debug() {}, info() {}, warn() {}, error() {} } };
  const result = await withAccess("read-only", () => toolRegistry.invoke("c64_stream", { op: "status", listenMs: 100 }, ctx));
  assert.ok(!result.isError, JSON.stringify(result.structuredContent));
  assert.equal(result.structuredContent.data.running, true);
});

test("cancelling a status check returns a cancelled result", async () => {
  const clock = { now: 0 };
  const client = clientFor([], { openVideoSource: fakeStream({ frames: 0, clock, immediate: true }).open, clock: () => clock.now });
  const controller = new AbortController();
  const ctx = { client, signal: controller.signal, logger: { debug() {}, info() {}, warn() {}, error() {} } };
  setTimeout(() => controller.abort(), 20);
  const result = await toolRegistry.invoke("c64_stream", { op: "status", listenMs: 2000 }, ctx);
  assert.equal(result.isError, true);
  assert.equal(result.metadata.cancelled, true);
});
