// Decoders of the Wi-Fi streams: the vectors that the firmware's own decoders are tested with, malformed packets and lost sound.
import { createHash } from "node:crypto";
import fs from "node:fs";
import test from "#test/runner";
import assert from "#test/assert";
import {
  PacketCounter, WIFI_PICTURE_LINES, WIFI_PICTURE_WIDTH, WifiSoundReceiver, WifiSoundRecorder, decodeWifiPicture, decodeWifiSoundPacket,
  fillSoundGap, soundLossReport, wifiSoundFormat,
} from "../src/wifiStream.js";
import { encodePicture, encodeSound as encodeSoundBytes, encodeSoundBlock, mockPicture } from "../scripts/mockWifiStreams.mjs";

/** Encoded and read again: what the recorder takes. */
const encodeSound = (...args) => encodeSoundBytes(...args).map((packet) => decodeWifiSoundPacket(packet));

const vectors = [];
for (const line of fs.readFileSync(new URL("./fixtures/wifi-stream-vectors.txt", import.meta.url), "utf8").split("\n")) {
  const words = line.trim().split(/\s+/);
  if (words[0] === "picture") vectors.push({ kind: words[0], name: words[1], bytes: Number(words[2]), sha: words[3], data: [] });
  else if (words[0] === "sound") vectors.push({ kind: words[0], name: words[1], mode: words[2], rate: Number(words[3]), sha: words[4], data: [] });
  else if (words[0] && words[0] !== "#") vectors.at(-1).data.push(words[0]);
}
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const bytesOf = (samples) => Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);

test("the vector file has every kind of picture and sound", () => {
  assert.equal(vectors.filter((v) => v.kind === "picture").length, 3);
  assert.equal(vectors.filter((v) => v.kind === "sound").length, 7);
});

for (const vector of vectors) {
  test(`firmware vector: ${vector.kind} ${vector.name}`, () => {
    if (vector.kind === "picture") {
      const code = Buffer.from(vector.data.join(""), "hex");
      assert.equal(code.length, vector.bytes);
      assert.equal(sha256(decodeWifiPicture(code)), vector.sha);
      return;
    }
    const receiver = new WifiSoundReceiver();
    const pieces = vector.data.map((line) => receiver.push(decodeWifiSoundPacket(Buffer.from(line, "hex"))));
    assert.equal(sha256(Buffer.concat(pieces.map((piece) => bytesOf(piece.samples)))), vector.sha);
    assert.ok(pieces.every((piece) => piece.filledPairs === 0 && piece.sampleRate === vector.rate));
    assert.equal(receiver.packetsLost, 0);
  });
}

test("[A:STRM-041] a picture of random colours and an NTSC picture come back exactly", () => {
  let seed = 7;
  const noise = Uint8Array.from({ length: WIFI_PICTURE_WIDTH * WIFI_PICTURE_LINES }, () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16 & 15);
  assert.equal(sha256(decodeWifiPicture(encodePicture(noise))), sha256(noise));
  const ntsc = mockPicture(1, 240);
  assert.deepEqual(decodeWifiPicture(encodePicture(ntsc), 240), ntsc);
});

test("damaged picture code gives a picture of the right size and colours, whatever it holds", () => {
  for (const code of [Buffer.alloc(0), Buffer.alloc(1, 255), Buffer.alloc(4000, 0), Buffer.from("deadbeef", "hex")]) {
    const pixels = decodeWifiPicture(code);
    assert.equal(pixels.length, WIFI_PICTURE_WIDTH * WIFI_PICTURE_LINES);
    assert.ok(pixels.every((pixel) => pixel < 16));
  }
});

const sine = (n, { period = 109, height = 9000, side = 1 } = {}) => {
  const value = Math.round(height * Math.sin((2 * Math.PI * n) / period));
  return [value + 0, Math.round(value * side) + 0]; // + 0: no negative zero
};
const pairsOf = (count, options, from = 0) => Array.from({ length: count }, (_, n) => sine(from + n, options));

test("[A:STRM-042] every channel mode and both rates decode to what was sent", () => {
  const source = pairsOf(1536, { side: 0.5 });
  for (const half of [false, true]) {
    for (const mode of ["auto", "stereo", "mono"]) {
      const receiver = new WifiSoundReceiver();
      const pieces = encodeSound(source, { mode, half }).map((packet) => receiver.push(packet));
      const got = pieces.flatMap((piece) => [...piece.samples]);
      const expected = source.flatMap(([l, r]) => (mode === "mono" ? [(l + r) >> 1, (l + r) >> 1] : [l, r]));
      assert.deepEqual(got, expected, `${mode} ${half}`);
      assert.ok(pieces.every((piece) => piece.mono === (mode === "mono") && piece.sampleRate === (half ? 24000 : 48000)));
    }
  }
});

test("a sound packet has one more byte of 0 where it would have the 770 bytes of an Ethernet packet", () => {
  const packet = Buffer.from(vectors.find((v) => v.name === "reserved").data[0], "hex");
  assert.equal(packet.length, 771);
  assert.equal(decodeWifiSoundPacket(packet).samples.length, 768);
  assert.throws(() => decodeWifiSoundPacket(packet.subarray(0, 770)), /770 bytes/);
  assert.throws(() => decodeWifiSoundPacket(Buffer.concat([packet.subarray(0, 770), Buffer.from([1])])), /after its last sample/);
});

test("malformed sound packets are refused", () => {
  const good = encodeSoundBytes(pairsOf(384))[0];
  assert.equal(decodeWifiSoundPacket(good).samples.length, 768);
  for (const bad of [Buffer.alloc(0), Buffer.alloc(2), good.subarray(0, 3), good.subarray(0, 4), good.subarray(0, good.length - 20), Buffer.concat([good.subarray(0, 3), Buffer.from([255]), good.subarray(4)])]) {
    assert.throws(() => { wifiSoundFormat(bad); decodeWifiSoundPacket(bad); }, Error, bad.toString("hex").slice(0, 12));
  }
  let seed = 3;
  for (let round = 0; round < 300; round += 1) {
    const noise = Buffer.from(Array.from({ length: 4 + (round * 7) % 1500 }, () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16 & 255));
    noise[2] &= 0x0f;
    try {
      const packet = decodeWifiSoundPacket(noise);
      assert.ok(packet.firstPair + packet.samples.length / 2 <= packet.blockPairs);
    } catch (error) {
      assert.ok(error instanceof Error && !(error instanceof RangeError), String(error));
    }
  }
});

// ------------------------------------------------------------------ lost sound --

const largestStep = (samples, from = 0, to = samples.length / 2) => {
  let step = 0;
  for (let i = Math.max(1, from); i < to; i += 1) step = Math.max(step, Math.abs(samples[2 * i] - samples[2 * i - 2]));
  return step;
};

/** Sends 25 blocks before the gap and 5 after it, and returns everything that the receiver gives. */
function receiveWithGap(lostBlocks, { half = false, options = {} } = {}) {
  const size = half ? 192 : 384;
  const packets = encodeSound(pairsOf(size * (30 + lostBlocks), options), { half, mode: "stereo" });
  assert.equal(packets.length, 30 + lostBlocks);
  const recorder = new WifiSoundRecorder(size * (30 + lostBlocks), half ? 24000 : 48000);
  packets.forEach((packet, block) => { if (block < 25 || block >= 25 + lostBlocks) recorder.add(packet); });
  return { recorder, size, samples: recorder.samples() };
}

for (const half of [false, true]) {
  for (const ms of [8, 16, 24, 40, 136]) {
    test(`a gap of ${ms} ms at ${half ? 24 : 48} kHz keeps its length, has no click and fades out`, () => {
      const lost = ms / 8;
      const { recorder, size, samples } = receiveWithGap(lost, { half });
      assert.equal(recorder.pairs, size * (30 + lost));
      assert.ok(recorder.complete);
      assert.deepEqual(recorder.loss, { packetsReceived: 30, packetsLost: lost, filledPairs: size * lost, restarts: 0, positions: [{ pair: 25 * size, pairs: size * lost }] });
      const natural = largestStep(samples, 0, 25 * size);
      assert.ok(largestStep(samples) <= 1.25 * natural, `step ${largestStep(samples)} against ${natural} in the sound itself`);
      const peak = (from, to) => Math.max(...Array.from(samples.subarray(2 * from, 2 * to), Math.abs));
      const start = 25 * size;
      assert.ok(peak(start, start + size / 2) > 7000, "the fill begins with sound, not with silence");
      const rate = half ? 24000 : 48000;
      if (ms > 50) assert.equal(peak(start + rate * 0.041, start + lost * size), 0, "silence after 40 ms");
      // From 2 ms after the gap the sound is untouched.
      const after = start + lost * size + rate / 500;
      assert.deepEqual([...samples.subarray(2 * after, 2 * after + 40)], pairsOf(20, {}, after).flat());
    });
  }
}

test("both sides of a fill come from the same place, so the stereo picture stays", () => {
  const { samples, size } = receiveWithGap(1, { options: { side: -0.5 } });
  for (let i = 25 * size; i < 26 * size; i += 1) assert.ok(Math.abs(samples[2 * i + 1] + samples[2 * i] / 2) <= 1.01, `pair ${i}`);
});

test("a gap after the first block fills with a short fade, as no 20 ms of sound are there to continue", () => {
  const packets = encodeSound(pairsOf(384 * 3), { mode: "stereo" });
  const recorder = new WifiSoundRecorder(384 * 3, 48000);
  recorder.add(packets[0]);
  recorder.add(packets[2]);
  const samples = recorder.samples();
  assert.equal(recorder.pairs, 384 * 3);
  assert.ok(samples.subarray(2 * (384 + 48), 2 * 768).every((value) => value === 0));
  assert.ok(largestStep(samples) <= 1100, String(largestStep(samples)));
});

test("sound that is lost before the first packet is not counted: the capture starts with what arrives", () => {
  const packets = encodeSound(pairsOf(384 * 4), { mode: "stereo" });
  const recorder = new WifiSoundRecorder(384 * 2, 48000);
  packets.slice(2).forEach((packet) => recorder.add(packet));
  assert.deepEqual([...recorder.samples()], pairsOf(384 * 2, {}, 768).flat());
  assert.equal(recorder.loss.packetsLost, 0);
});

function noisePairs(count) {
  let seed = 11;
  const next = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8 & 0xffff) - 32768;
  return Array.from({ length: count }, () => [next(), next()]);
}

test("the lost half of a divided block is filled, whichever half it is", () => {
  const source = noisePairs(384 * 14);
  const packets = encodeSound(source, { mode: "stereo" });
  const halves = packets.map((packet, index) => ({ packet, index, block: packet.block, first: packet.firstPair }));
  const divided = halves.filter(({ block }) => block === 12);
  assert.equal(divided.length, 2, "noise needs two packets a block");
  for (const lost of divided) {
    const recorder = new WifiSoundRecorder(source.length, 48000);
    halves.filter(({ index }) => index !== lost.index).forEach(({ packet }) => recorder.add(packet));
    const from = 12 * 384 + lost.first;
    const pairs = lost.first === 0 ? divided[1].first : 384 - lost.first;
    assert.equal(recorder.pairs, source.length);
    assert.equal(recorder.loss.packetsLost, 1);
    assert.deepEqual(recorder.loss.positions, [{ pair: from, pairs }]);
    assert.deepEqual([...recorder.samples().subarray(0, 2 * from)], source.slice(0, from).flat());
    const after = from + pairs + 96;
    assert.deepEqual([...recorder.samples().subarray(2 * after)], source.slice(after).flat());
  }
});

test("a gap between mono and stereo blocks is filled like any other", () => {
  const before = encodeSound(pairsOf(384 * 20), { mode: "mono" });
  const after = encodeSound(pairsOf(384 * 5, { side: 0.5 }, 384 * 22), { mode: "stereo", block: 22 });
  const recorder = new WifiSoundRecorder(384 * 27, 48000);
  [...before, ...after].forEach((packet) => recorder.add(packet));
  assert.equal(recorder.pairs, 384 * 27);
  assert.equal(recorder.loss.packetsLost, 2);
  assert.ok(largestStep(recorder.samples()) <= 1.25 * largestStep(recorder.samples(), 0, 384 * 20));
});

test("late and repeated packets are left out, and a stream that starts again is not filled", () => {
  const packets = encodeSound(pairsOf(384 * 6), { mode: "stereo" });
  const receiver = new WifiSoundReceiver();
  assert.ok(receiver.push(packets[3]));
  assert.equal(receiver.push(packets[3]), null);
  assert.equal(receiver.push(packets[2]), null);
  assert.equal(receiver.packetsLost, 0);
  const far = encodeSound(pairsOf(384), { mode: "stereo", block: 5000 })[0];
  const piece = receiver.push(far);
  assert.deepEqual([piece.restarted, piece.filledPairs], [true, 0]);
  // The block number wraps at 65536.
  const last = encodeSound(pairsOf(384), { mode: "stereo", block: 65535 })[0];
  const wrapping = new WifiSoundReceiver();
  wrapping.push(last);
  assert.equal(wrapping.push(encodeSound(pairsOf(384), { mode: "stereo", block: 0 })[0]).filledPairs, 0);
});

test("fillSoundGap without history gives silence, and nothing for no gap", () => {
  const next = Int16Array.from(pairsOf(384).flat());
  assert.ok(fillSoundGap(new Int16Array(0), 100, next, 48000).fill.every((value) => value === 0));
  const none = fillSoundGap(next, 0, next, 48000);
  assert.equal(none.fill.length, 0);
  assert.deepEqual(none.next, next);
});

test("the recorder refuses changes of the rate, and stops when full", () => {
  const packets = encodeSound(pairsOf(384 * 4), { mode: "stereo" });
  const recorder = new WifiSoundRecorder(384 * 3, 48000);
  recorder.add(packets[0]);
  recorder.add(packets[2]);
  assert.equal(recorder.loss.packetsLost, 1);
  recorder.add(packets[3]);
  assert.equal(recorder.pairs, 384 * 3);

  assert.throws(() => new WifiSoundRecorder(384, 24000).add(packets[0]), /changed to 48000 Hz/);

  const restarted = new WifiSoundRecorder(768, 48000);
  restarted.add(packets[0]);
  restarted.add(encodeSound(pairsOf(384), { mode: "stereo", block: 9000 })[0]);
  assert.deepEqual(soundLossReport(restarted.loss, 48000), { packetsLost: 0, filledMs: 0, restarts: 1 });
});

test("the loss report has the positions in milliseconds, at most 20 of them", () => {
  assert.deepEqual(soundLossReport({ packetsReceived: 5, packetsLost: 0, filledPairs: 0, restarts: 0, positions: [] }, 48000), { packetsLost: 0 });
  const { recorder } = receiveWithGap(2);
  assert.deepEqual(soundLossReport(recorder.loss, 48000), { packetsLost: 2, filledMs: 16, filled: [{ atMs: 200, ms: 16 }] });
  const many = new WifiSoundRecorder(384 * 100, 48000);
  encodeSound(pairsOf(384 * 100), { mode: "stereo" }).forEach((packet, block) => { if (block % 3) many.add(packet); });
  assert.equal(many.loss.positions.length, 20);
  assert.ok(many.loss.packetsLost > 30);
});

test("PacketCounter counts gaps, ignores late packets and notices a new start", () => {
  const counter = new PacketCounter();
  assert.deepEqual([65534, 65535, 1, 0, 1, 5].map((sequence) => counter.note(sequence)), [false, false, false, false, false, false]);
  assert.equal(counter.lost, 4);
  assert.equal(counter.note(4000), true);
  assert.equal(counter.lost, 4);
  assert.equal(counter.received, 7);
});

test("encodeSoundBlock of the mock changes to mono by itself", () => {
  assert.equal(encodeSoundBlock(pairsOf(384)).packets[0][2] & 4, 4);
  assert.equal(encodeSoundBlock(pairsOf(384, { side: 0.5 })).packets[0][2] & 4, 0);
});
