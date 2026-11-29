import test from "node:test";
import assert from "node:assert/strict";
import { columns, parseWav, peak, windowStart } from "../web/lib/wav.js";

/** A 16-bit PCM file with two channels; `declared` is the data size the header announces. */
function wav(frames, { rate = 1000, declared } = {}) {
  const data = Buffer.alloc(frames.length * 4);
  frames.forEach(([left, right], i) => {
    data.writeInt16LE(left, i * 4);
    data.writeInt16LE(right, i * 4 + 2);
  });
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(2, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 4, 28);
  head.writeUInt16LE(4, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(declared ?? data.length, 40);
  const file = Buffer.concat([head, data]);
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
}

// A square wave with a period of 10 samples that starts in its high half.
const square = Array.from({ length: 100 }, (_, i) => [i % 10 < 5 ? 100 : -100, 7]);

test("the first channel is read, also from a file that is shorter than its header says", () => {
  const parsed = parseWav(wav(square, { declared: 100000 }));
  assert.equal(parsed.rate, 1000);
  assert.equal(parsed.samples.length, 100);
  assert.deepEqual([...parsed.samples.slice(4, 7)], [100, -100, -100]);
  assert.equal(parsed.mean, 0);
  assert.equal(peak(parsed), 100);
  assert.throws(() => parseWav(new ArrayBuffer(64)), /not a WAV/);
});

test("a window starts at a rising crossing and fails when the recording ends before it", () => {
  const parsed = parseWav(wav(square));
  for (const at of [0.001, 0.003, 0.008]) assert.equal(windowStart(parsed, at, 0.04) % 10, 0);
  assert.equal(windowStart(parseWav(wav(Array(100).fill([0, 0]))), 0.013, 0.04), 13);
  assert.throws(() => windowStart(parsed, 0.07, 0.04), /no 0.04 s window/);
});

test("each pixel column holds the range of its samples", () => {
  const parsed = parseWav(wav(square));
  assert.deepEqual(columns(parsed, 0, 0.02, 2), [[-100, 100], [-100, 100]]);
  assert.equal(columns(parsed, 0, 0.04, 80).length, 80);
});
