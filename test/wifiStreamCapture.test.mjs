// Every operation that uses a stream, against a mock device with Wi-Fi streams: link choice, loss, screenshots, other receivers.
import dgram from "node:dgram";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "#test/runner";
import assert from "#test/assert";
import { C64Client } from "../src/c64Client.js";
import { forgetUserStream } from "../src/streamTargets.js";
import { VideoFrameAssembler, parseVideoPacket } from "../src/streamCapture.js";
import { VideoListener } from "../src/videoListener.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { startMockC64Server } from "../scripts/mockC64Server.mjs";
import { PICTURE_LINES, encodePicture, mockPicture, picturePackets } from "../scripts/mockWifiStreams.mjs";

const noop = () => {};
const logger = { debug: noop, info: noop, warn: noop, error: noop };

/** Runs `body` with a mock device and a client. `wifi`: fields of createWifiState, or false for firmware without Wi-Fi streams. */
async function withDevice(wifi, body, clientOptions = {}) {
  const mock = await startMockC64Server(wifi === false ? {} : { wifiStreams: wifi });
  const client = new C64Client(mock.baseUrl, clientOptions);
  const ctx = { client, rag: {}, logger, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform: noop };
  const call = async (tool, args) => {
    const result = await toolRegistry.invoke(tool, args, ctx);
    return { error: result.isError ? result.content.map((part) => part.text ?? "").join(" ") : null, data: result.structuredContent?.data, text: result.content[0]?.text, content: result.content, meta: result.structuredContent ?? result.metadata };
  };
  try {
    return await body({ mock, client, call, state: mock.state, actions: () => mock.state.streamActionLog.map((entry) => entry.action) });
  } finally {
    await client.releaseVideoCapture();
    await mock.close();
    for (const stream of ["video", "audio", "debug"]) for (const link of ["ethernet", "wifi"]) forgetUserStream(stream, link);
  }
}
const WIFI_ONLY = { ethernet: false };
const isMockPicture = (frame, lines = PICTURE_LINES) => [0, 1, 2, 3].some((n) => Buffer.compare(Buffer.from(frame.pixels), Buffer.from(mockPicture(n, lines))) === 0);

async function closedPort() {
  const socket = dgram.createSocket("udp4");
  await new Promise((resolve) => socket.bind(0, "127.0.0.1", resolve));
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

// ------------------------------------------------------------------- pictures --

test("[A:TOOL-764b A:TOOL-764c] frames come over Ethernet when it works, and over Wi-Fi without a cable, with no change by the caller", () => withDevice({}, async ({ client, state, actions }) => {
  const wired = await client.captureFrames({ count: 2 });
  assert.deepEqual([wired.source, wired.interface, wired.format], ["started", "ethernet", "uncompressed"]);
  state.wifiStreams.ethernet = false;
  const packed = await client.captureFrames({ count: 3 });
  assert.deepEqual([packed.source, packed.interface, packed.format, packed.warnings], ["started", "wifi", "packed, every pixel exact", undefined]);
  assert.equal(packed.frames.length, 3);
  assert.ok(packed.frames.every((frame) => frame.complete && isMockPicture(frame)));
  assert.deepEqual(actions(), ["start", "stop", "start_wifi", "stop_wifi"]);
  assert.equal(state.wifiStreams.streams.video, null, "the stream does not run on");
}));

test("an NTSC picture has 240 lines over Wi-Fi", () => withDevice({ ...WIFI_ONLY, lines: 240 }, async ({ client }) => {
  const { frames } = await client.captureFrames({ count: 2 });
  assert.deepEqual([frames[0].width, frames[0].height], [384, 240]);
  assert.ok(frames.every((frame) => isMockPicture(frame, 240)));
}));

test("[A:TOOL-764b] a wired stream that does not arrive leads to Wi-Fi", () => withDevice({ wiredArrives: false }, async ({ client, actions }) => {
  const capture = await client.captureFrames({ count: 2 });
  assert.equal(capture.interface, "wifi");
  assert.match(capture.warnings[0], /No packet arrived over Ethernet/);
  assert.deepEqual(actions(), ["start", "stop", "start_wifi", "stop_wifi"]);
}));

test("lost packets cost pictures, are counted, and the pictures that come are whole", () => withDevice({ ...WIFI_ONLY, drop: (_stream, number) => number % 7 === 1 }, async ({ client }) => {
  const capture = await client.captureFrames({ count: 3 });
  assert.ok(capture.frames.every((frame) => isMockPicture(frame)));
  assert.match(capture.warnings.join(" "), /video packet\(s\) were lost over Wi-Fi.*Wi-Fi module/);
}));

test("a stream that loses every picture ends with an error that says what to do", () => withDevice({ ...WIFI_ONLY, mangle: (stream, packet) => { const copy = Buffer.from(packet); if (stream === "video") copy[4] |= 1; return copy; } }, async ({ client, state }) => {
  await assert.rejects(() => client.captureFrames({ count: 2 }), /over Wi-Fi: 0 complete frame\(s\) arrived.*update the firmware of the Wi-Fi module.*Ethernet cable/);
  assert.equal(state.wifiStreams.streams.video, null);
}));

// ----------------------------------------------------------------- screenshots --

test("[A:TOOL-763b] capture_frame takes one picture with the screenshot call, without a stream, and returns it as an image", () => withDevice({}, async ({ call, client, actions, state }) => {
  const shot = await call("c64_graphics", { op: "capture_frame", format: "png" });
  assert.equal(shot.error, null);
  assert.equal(shot.data.source, "screenshot");
  assert.equal(shot.data.interface, undefined);
  assert.equal(shot.content.at(-1).type, "image");
  assert.equal(shot.content.at(-1).mimeType, "image/png");
  assert.deepEqual(actions(), []);
  assert.equal(state.screenshots, 1);
  assert.ok(isMockPicture((await client.captureFrames({ count: 1 })).frames[0]));
  state.wifiStreams.lines = 240;
  assert.equal((await client.captureFrames({ count: 1 })).frames[0].height, 240);
}));

test("[A:TOOL-763b] firmware without the screenshot call gives the same result from a stream, without a word", async () => {
  for (const wifi of [false, { fpga: false }]) {
    await withDevice(wifi, async ({ call }) => {
      const shot = await call("c64_graphics", { op: "capture_frame" });
      assert.deepEqual([shot.data.source, shot.data.interface, shot.data.warnings], ["started", "ethernet", undefined]);
      assert.deepEqual([shot.data.frames[0].width, shot.data.frames[0].height], [384, 272]);
    });
  }
});

test("a screenshot that fails or has a wrong size falls back to a stream", async () => {
  for (const screenshot of [false, Buffer.alloc(1000), Buffer.alloc(192 * 400)]) {
    await withDevice({ screenshot }, async ({ client }) => {
      const capture = await client.captureFrames({ count: 1 });
      assert.deepEqual([capture.source, capture.interface], ["started", "ethernet"]);
    });
  }
});

test("naming an interface asks for its stream, also for one frame", () => withDevice({}, async ({ call, state }) => {
  const frame = await call("c64_graphics", { op: "capture_frame", interface: "wifi", includePixels: true });
  assert.deepEqual([frame.data.source, frame.data.interface, frame.data.streamFormat], ["started", "wifi", "packed, every pixel exact"]);
  assert.equal(state.screenshots, undefined);
  assert.ok(isMockPicture({ pixels: Buffer.from(frame.data.frames[0].pixels.data, "base64") }));
}));

test("[A:TOOL-763b] read-only access takes a screenshot and starts no stream", async () => {
  const before = process.env.C64BRIDGE_ACCESS;
  process.env.C64BRIDGE_ACCESS = "read-only";
  try {
    await withDevice({}, async ({ client, state, actions }) => {
      assert.equal((await client.captureFrames({ count: 1 })).source, "screenshot");
      await assert.rejects(() => client.captureFrames({ count: 2 }), /does not allow starting one/);
      state.wifiStreams.screenshot = false;
      await assert.rejects(() => client.captureFrames({ count: 1 }), /screenshot call failed: The screenshot did not complete in time/);
      assert.deepEqual(actions(), []);
    });
  } finally {
    if (before === undefined) delete process.env.C64BRIDGE_ACCESS;
    else process.env.C64BRIDGE_ACCESS = before;
  }
});

// ------------------------------------------------- sequences, recordings, others --

test("capture_sequence, record, analyze_motion and profile_border work over Wi-Fi", () => withDevice(WIFI_ONLY, async ({ call, state }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64-wifi-"));
  try {
    const sequence = await call("c64_graphics", { op: "capture_sequence", frames: 5, outputDir: path.join(dir, "frames") });
    assert.equal(sequence.error, null);
    assert.deepEqual([sequence.data.frames, sequence.data.interface, sequence.data.streamFormat, sequence.data.framesMissingInStream], [5, "wifi", "packed, every pixel exact", 0]);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "frames", sequence.data.manifest), "utf8"));
    assert.equal(manifest.interface, "wifi");
    const motion = await call("c64_graphics", { op: "analyze_motion", sequenceDir: path.join(dir, "frames") });
    assert.equal(motion.error, null, motion.error);
    const recording = await call("c64_graphics", { op: "record", durationMs: 400, fps: 10, outputPath: path.join(dir, "a.gif") });
    assert.equal(recording.error, null);
    assert.deepEqual([recording.data.source, recording.data.interface, recording.data.width, recording.data.height], ["started", "wifi", 384, 272]);
    assert.ok(recording.data.frames >= 3);
    const border = await call("c64_debug", { op: "profile_border", frames: 3, idleColor: 14, markers: [{ name: "irq", color: 2 }] });
    assert.equal(border.error, null, border.error);
    assert.deepEqual([border.data.source, border.data.interface, border.data.framesCaptured], ["video-stream", "wifi", 3]);
    assert.equal(state.wifiStreams.streams.video, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test("a prepared session is reused over Wi-Fi, and another interface opens another one", () => withDevice(WIFI_ONLY, async ({ client, state, actions }) => {
  await client.prepareVideoCapture({ keepAliveMs: 10_000 });
  const first = await client.captureFrames({ count: 2, reuseSession: true, keepAliveMs: 10_000 });
  assert.equal(first.interface, "wifi");
  assert.deepEqual(actions(), ["start_wifi"]);
  state.wifiStreams.ethernet = true;
  const wired = await client.captureFrames({ count: 1, reuseSession: true, stream: { interface: "ethernet" } });
  assert.equal(wired.interface, "ethernet");
}));

test("a session delivers more frames than it keeps between captures", () => withDevice(WIFI_ONLY, async ({ client }) => {
  await client.prepareVideoCapture({ keepAliveMs: 2_000 });
  const { frames } = await client.captureFrames({ count: 70, sequence: true, reuseSession: true });
  assert.equal(frames.length, 70);
  assert.ok(frames.every((frame, index) => frame.frameNumber === frames[0].frameNumber + index));
}));

test("a listener delivers more frames than it keeps between captures", async () => {
  let send;
  const listener = await VideoListener.open({ group: "239.0.1.64", port: 11000, interfaceAddress: "127.0.0.1", acceptsSource: () => true, open: async (request) => { send = request.onDatagram; return { close: noop }; } });
  const pending = listener.waitForFrames(100, 2_000);
  const code = encodePicture(mockPicture(0));
  for (let frame = 0; frame < 100; frame += 1) send(picturePackets(code, frame, frame)[0], "127.0.0.1");
  assert.equal((await pending).length, 100);
  for (let frame = 100; frame < 400; frame += 1) send(picturePackets(code, frame, frame)[0], "127.0.0.1");
  assert.equal(listener.frames.length, 64);
  listener.close();
});

// ----------------------------------------------------------------------- sound --

test("[A:TOOL-764c] sound is the same over Ethernet and over Wi-Fi, sample by sample", () => withDevice({}, async ({ call, state }) => {
  const samplesOf = (data) => { const raw = Buffer.from(data.samples.data, "base64"); return new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)); };
  const wired = await call("c64_sound", { op: "capture_samples", count: 1024 });
  assert.deepEqual([wired.data.interface, wired.data.streamFormat, wired.data.packetsLost], ["ethernet", "48 kHz stereo, uncompressed", undefined]);
  state.wifiStreams.ethernet = false;
  const packed = await call("c64_sound", { op: "capture_samples", count: 1024 });
  assert.deepEqual([packed.data.interface, packed.data.streamFormat, packed.data.packetsLost, packed.data.channels], ["wifi", "48 kHz, channel mode auto, packed without loss", 0, 2]);
  assert.equal(packed.data.sampleRateHz, wired.data.sampleRateHz);
  assert.deepEqual(samplesOf(packed.data), samplesOf(wired.data));
}));

test("24 kHz and mono are named in the result and halve the rate", () => withDevice(WIFI_ONLY, async ({ call, state }) => {
  const half = await call("c64_sound", { op: "capture_samples", count: 600, sampleRate: 24000, channelMode: "mono" });
  assert.equal(half.error, null, half.error);
  assert.equal(half.data.streamFormat, "24 kHz, channel mode mono, packed without loss");
  assert.ok(half.data.sampleRateHz > 23_900 && half.data.sampleRateHz < 24_000);
  assert.equal(half.data.samplePairs, 600);
  assert.match(state.streamActionLog.find((entry) => entry.action === "start_wifi").query, /channel_mode=mono&sample_rate=24000/);
  assert.match((await call("c64_sound", { op: "capture_samples", sampleRate: 44100 })).error, /48000 or 24000/);
}));

const dropBlocks = (...blocks) => (stream, number) => stream === "audio" && blocks.includes(number);

test("[A:TOOL-766b] lost sound keeps its time, and the result has the packets, the length and the place", () => withDevice({ ...WIFI_ONLY, drop: dropBlocks(5, 6) }, async ({ call }) => {
  const { data } = await call("c64_sound", { op: "capture_samples", count: 384 * 12 });
  assert.equal(data.samplePairs, 384 * 12);
  assert.deepEqual([data.packetsLost, data.filledMs, data.filled], [2, 16, [{ atMs: 40, ms: 16 }]]);
  assert.match(data.warnings[0], /2 sound packet\(s\) were lost over Wi-Fi.*did not play/);
}));

test("[A:TOOL-766b] exact refuses a capture with lost sound, and asks for stereo at 48 kHz", () => withDevice({ ...WIFI_ONLY, drop: dropBlocks(3) }, async ({ call, state }) => {
  assert.match((await call("c64_sound", { op: "capture_samples", count: 384 * 6, exact: true })).error, /lost over Wi-Fi, so the capture is not exact/);
  state.wifiStreams.drop = () => false;
  const exact = await call("c64_sound", { op: "capture_samples", count: 384, exact: true });
  assert.equal(exact.data.streamFormat, "48 kHz, channel mode stereo, packed without loss");
  assert.match((await call("c64_sound", { op: "capture_samples", exact: true, channelMode: "mono" })).error, /exact needs channelMode stereo/);
}, { streamDefaults: { channelMode: "mono", sampleRate: 24000 } }));

test("the analysis of sound over Wi-Fi finds the note and says how the sound came", () => withDevice({ ...WIFI_ONLY, drop: dropBlocks(20) }, async ({ call, state }) => {
  state.audioSignal = { frequency: 440, sampleRate: 48000, amplitude: 9000, leftOffset: 0, rightOffset: 0, rightGain: 1 };
  for (const sampleRate of [48000, 24000]) {
    const { data, error } = await call("c64_sound", { op: "record_analyze", durationSeconds: 1, sampleRate });
    assert.equal(error, null, error);
    assert.deepEqual([data.capture.interface, data.capture.packetsLost, data.capture.filledMs], ["wifi", 1, 8]);
    const notes = data.analysis.voices.flatMap((voice) => voice.detected_notes).filter((note) => note.frequency);
    assert.ok(notes.length > 0 && notes.every((note) => Math.abs(note.frequency - 440) < 6), JSON.stringify(notes));
  }
}));

test("a Wi-Fi sound stream that sends only damaged packets ends with an error that says what to do", () => withDevice({ ...WIFI_ONLY, mangle: (_stream, packet) => packet.subarray(0, 40) }, async ({ client }) => {
  await assert.rejects(() => client.captureSamples({ count: 1000 }), /over Wi-Fi; 0 arrived.*Wi-Fi module/);
}));

test("an unknown sound format is named", () => withDevice({ ...WIFI_ONLY, mangle: (_stream, packet) => { const copy = Buffer.from(packet); copy[2] = 0x20; return copy; } }, async ({ client, state }) => {
  await assert.rejects(() => client.captureSamples({ count: 1000 }), /sound in format 2.*Update C64 Bridge/);
  assert.equal(state.wifiStreams.streams.audio, null);
}));

// ------------------------------------------------------------- c64_stream --

test("c64_stream starts, lists and stops a Wi-Fi stream with its options", () => withDevice({}, async ({ call, state }) => {
  const port = await closedPort();
  const started = await call("c64_stream", { op: "start", stream: "video", target: `127.0.0.1:${port}`, interface: "wifi", frameInterval: 3, palette: true });
  assert.equal(started.error, null, started.error);
  assert.match(started.text, /over Wi-Fi \(packed, every pixel exact, 1 of 3 frames\)/);
  assert.match(state.streamActionLog[0].query, /frame_interval=3&palette=1/);
  const status = await call("c64_stream", { op: "status", listenMs: 100 });
  assert.deepEqual(status.data.streams.map((entry) => [entry.stream, entry.interface, entry.receiver, entry.frameInterval, entry.palette]), [["video", "wifi", `127.0.0.1:${port}`, 3, true]]);
  const stopped = await call("c64_stream", { op: "stop", stream: "video" });
  assert.equal(stopped.error, null);
  assert.equal(state.wifiStreams.streams.video, null, "stop without an interface stops the stream that this server started");
}));

test("stop without an interface names a stream of somebody else that runs on", () => withDevice({}, async ({ call, state }) => {
  state.wifiStreams.streams.audio = { receiver: "127.0.0.2:9", sampleRate: 48000, channelMode: "auto" };
  const stopped = await call("c64_stream", { op: "stop", stream: "audio" });
  assert.match(stopped.text, /audio stream over Wi-Fi toward 127\.0\.0\.2:9 still runs; interface "wifi" stops it/);
  assert.equal((await call("c64_stream", { op: "stop", stream: "audio", interface: "wifi" })).error, null);
  assert.equal(state.wifiStreams.streams.audio, null);
}));

test("[A:TOOL-766c] a Wi-Fi stream of another receiver is kept, or taken over and given back", () => withDevice(WIFI_ONLY, async ({ call, client, state }) => {
  const port = await closedPort();
  const other = { receiver: `127.0.0.2:${port}`, sampleRate: 24000, channelMode: "mono" };
  state.wifiStreams.streams.audio = { ...other };
  const refused = await call("c64_sound", { op: "capture_samples", count: 384 });
  assert.match(refused.error, new RegExp(`goes to 127\\.0\\.0\\.2:${port}.*takeOver: true`));
  assert.equal(state.wifiStreams.streams.audio.receiver, other.receiver);
  const taken = await call("c64_sound", { op: "capture_samples", count: 384, takeOver: true });
  assert.equal(taken.error, null, taken.error);
  assert.match(taken.data.warnings.join(" "), /was redirected here.*was restarted toward/);
  const now = state.wifiStreams.streams.audio;
  assert.deepEqual([now.receiver, now.sampleRate, now.channelMode], [other.receiver, 24000, "mono"]);
  state.wifiStreams.streams.video = { receiver: `127.0.0.2:${port}`, frameInterval: 2, palette: 0 };
  await assert.rejects(() => client.captureFrames({ count: 2 }), /takeOver/);
}));

test("a capture gives a stream that c64_stream started back, on its interface and with its options", () => withDevice(WIFI_ONLY, async ({ call, state }) => {
  const port = await closedPort();
  await call("c64_stream", { op: "start", stream: "video", target: `127.0.0.1:${port}`, frameInterval: 5 });
  const frames = await call("c64_graphics", { op: "capture_frame", count: 2 });
  assert.equal(frames.error, null, frames.error);
  assert.match(frames.data.warnings.join(" "), /started with c64_stream was restarted/);
  const kept = () => [state.wifiStreams.streams.video.receiver, state.wifiStreams.streams.video.frameInterval];
  assert.deepEqual(kept(), [`127.0.0.1:${port}`, 5]);
  state.wifiStreams.drop = () => true;
  assert.match((await call("c64_graphics", { op: "capture_frame", count: 2 })).error, /no packet arrives here/);
  assert.deepEqual(kept(), [`127.0.0.1:${port}`, 5], "also after a capture that failed");
}));

test("the debug stream needs Ethernet, and both links down give both reasons", () => withDevice(WIFI_ONLY, async ({ call, state }) => {
  assert.match((await call("c64_stream", { op: "start", stream: "debug", target: "127.0.0.2:9" })).error, /debug stream is sent over Ethernet only; connect an Ethernet cable/);
  assert.match((await call("c64_stream", { op: "start", stream: "debug", target: "127.0.0.2:9", interface: "wifi" })).error, /debug stream is sent over Ethernet only/);
  state.wifiStreams.wifi = false;
  assert.match((await call("c64_stream", { op: "start", stream: "video", target: "127.0.0.2:9" })).error, /Over Ethernet: Wired Ethernet link is down.*Over Wi-Fi: WiFi link is down/);
  assert.match((await call("c64_stream", { op: "start", stream: "video", target: "127.0.0.2:9", interface: "ethernet" })).error, /Connect an Ethernet cable/);
}));

test("firmware without Wi-Fi streams: a request for Wi-Fi names the firmware it needs", () => withDevice(false, async ({ call }) => {
  assert.match((await call("c64_stream", { op: "start", stream: "video", target: "127.0.0.2:9", interface: "wifi" })).error, /cannot stream over Wi-Fi: it needs firmware .*1541ultimate#1223/);
  assert.match((await call("c64_stream", { op: "stop", stream: "video", interface: "wifi" })).error, /no streams over Wi-Fi/);
  assert.equal((await call("c64_stream", { op: "status", listenMs: 100 })).data.streams, undefined);
}));

test("the configuration selects Wi-Fi for every capture, and the call can go back to Ethernet", () => withDevice({}, async ({ client, call }) => {
  assert.equal((await client.captureFrames({ count: 2 })).interface, "wifi");
  assert.equal((await client.captureFrames({ count: 2, stream: { interface: "ethernet" } })).interface, "ethernet");
  assert.equal((await call("c64_sound", { op: "capture_samples" })).data.interface, "wifi");
}, { streamDefaults: { interface: "wifi", frameInterval: 200 } }));

test("packets from the address in the stream list are accepted next to those of the configured host", async () => {
  const client = new C64Client("http://192.0.2.10");
  const { acceptsSource, addSource } = await client.resolveCaptureEndpoint("192.0.2.10", ["192.0.2.11"]);
  addSource("192.0.2.12");
  assert.deepEqual(["192.0.2.10", "192.0.2.11", "::ffff:192.0.2.12", "192.0.2.13"].map(acceptsSource), [true, true, true, false]);
});

// ------------------------------------------------------- packets of a picture --

test("[A:TOOL-728b] malformed packets of a packed picture are refused", () => {
  const good = picturePackets(Buffer.alloc(2000, 1), 1);
  assert.equal(parseVideoPacket(good[0]).payload.length, 1440);
  const change = (packet, edit) => { const copy = Buffer.from(packet); edit(copy); return copy; };
  for (const [name, packet] of [
    ["width", change(good[0], (p) => p.writeUInt16LE(320, 6))],
    ["bits per pixel", change(good[0], (p) => { p[9] = 8; })],
    ["packet number", change(good[0], (p) => p.writeUInt16LE(328, 4))],
    ["short packet in the middle", good[0].subarray(0, 100)],
    ["no code", good[1].subarray(0, 12)],
    ["too long", Buffer.concat([good[1], Buffer.alloc(1440)])],
    ["too many lines", change(good[1], (p) => { p[8] = 137; })],
  ]) assert.throws(() => parseVideoPacket(packet), /packed/i, name);
});

// 12,000 pixels of noise take 5 packets.
let seed = 5;
const noiseCode = encodePicture(Uint8Array.from({ length: 12_000 }, () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16 & 15));

test("the assembler takes packets in any order, once, and drops short pictures of a PAL stream", () => {
  const assembler = new VideoFrameAssembler(4096);
  const add = (packets) => packets.map((packet) => assembler.add(parseVideoPacket(packet))).filter(Boolean);
  let sequence = 100;
  const picture = (frame, height) => { const packets = picturePackets(noiseCode, frame, sequence, height); sequence += packets.length; return packets; };
  const first = picture(1);
  assert.equal(first.length, 5);
  assert.equal(add([...first].reverse()).length, 1);
  assert.equal(add(first).length, 0, "repeated packets do not give the picture again");
  assert.equal(add(picture(2, 240)).length, 0, "240 lines in PAL is a picture that the device did not finish");
  assert.equal(add(picture(3, 200)).length, 0);
  assert.equal(add(picture(4, 240)).length, 0);
  assert.equal(add(picture(5, 240)).length, 0);
  assert.equal(add(picture(6, 240)).length, 1, "three in a row are NTSC");
  const lost = picture(7);
  assert.equal(add(lost.slice(1)).length, 0);
});

test("the assembler counts lost packets, starts again with the stream and keeps a bounded number of packets", () => {
  const assembler = new VideoFrameAssembler(50);
  const add = (packets) => packets.map((packet) => assembler.add(parseVideoPacket(packet))).filter(Boolean);
  const count = picturePackets(noiseCode, 0).length;
  for (let n = 0; n < 40; n += 1) add(picturePackets(noiseCode, n, n * count).filter((_, index) => index !== 1));
  assert.equal(assembler.packedPacketsLost, 40);
  assert.ok(assembler.retainedPackets <= 50, String(assembler.retainedPackets));
  assert.equal(add(picturePackets(noiseCode, 90, 0, 240)).length, 1, "packet 0 begins a new stream, which can be NTSC");
});
