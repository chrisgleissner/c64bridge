import test from "node:test";
import assert from "node:assert/strict";
import { frameFailures, groupFrames, parseVideoHeader, slope, unwrap16 } from "../scripts/hil/knowledge/streams.mjs";
import { parseStreamText } from "../scripts/hil/knowledge/cases/stream-packets.mjs";

const GEOMETRY = { pixels: 384, height: 272, bpp: 4, packets: 68, lpp: 4, bytes: 780, enc: 0 };

function header({ seq, frame, line, last = false, pixels = 384, lpp = 4, bpp = 4, enc = 0 }, length = 780) {
  const b = Buffer.alloc(length);
  b.writeUInt16LE(seq, 0); b.writeUInt16LE(frame, 2); b.writeUInt16LE(line | (last ? 0x8000 : 0), 4);
  b.writeUInt16LE(pixels, 6); b[8] = lpp; b[9] = bpp; b.writeUInt16LE(enc, 10);
  return b;
}
const frame = (n, seq0, mutate = () => {}) => ({
  frame: n,
  packets: Array.from({ length: 68 }, (_, i) => { const f = { seq: (seq0 + i) & 0xffff, frame: n, line: i * 4, last: i === 67 }; mutate(f, i); const msg = header(f); return { h: parseVideoHeader(msg), msg, t: 0, port: 1 }; }),
});

test("parseVideoHeader reads the fields of the documented 12-byte header, little-endian, with the last-packet bit 15 of the line", () => {
  const h = parseVideoHeader(header({ seq: 0x1234, frame: 0x0102, line: 268, last: true }));
  assert.deepEqual(h, { seq: 0x1234, frame: 0x0102, line: 268, last: true, pixels: 384, lpp: 4, bpp: 4, enc: 0, length: 780 });
  assert.equal(parseVideoHeader(Buffer.alloc(2)), null);
});

test("frameFailures accepts a frame of 68 packets and reports a wrong line, last bit, geometry, size and sequence", () => {
  assert.deepEqual(frameFailures(frame(7, 100), GEOMETRY), []);
  assert.equal(frameFailures(frame(7, 100, (f, i) => { if (i === 5) f.line = 24; }), GEOMETRY).length, 1);
  assert.equal(frameFailures(frame(7, 100, (f, i) => { if (i === 67) f.last = false; }), GEOMETRY).length, 1);
  assert.equal(frameFailures(frame(7, 100, (f, i) => { if (i === 0) f.last = true; }), GEOMETRY).length, 1);
  assert.equal(frameFailures(frame(7, 100, (f, i) => { if (i === 9) f.bpp = 8; }), GEOMETRY).length, 1);
  assert.equal(frameFailures(frame(7, 100, (f, i) => { if (i === 30) f.seq = 999; }), GEOMETRY).length, 2); // the packet and its successor
  assert.equal(frameFailures({ frame: 1, packets: frame(1, 0).packets.slice(1) }, GEOMETRY).length > 0, true);
  assert.deepEqual(frameFailures(frame(7, 65530), GEOMETRY), []); // the sequence number wraps within a frame
});

test("groupFrames splits datagrams at a change of the frame number; slope and unwrap16 recover a rate across a wrap", () => {
  const a = frame(1, 0).packets, b = frame(2, 68).packets;
  assert.deepEqual(groupFrames([...a, ...b]).map((f) => [f.frame, f.packets.length]), [[1, 68], [2, 68]]);
  assert.deepEqual(unwrap16([65534, 65535, 0, 1]), [65534, 65535, 65536, 65537]);
  const xs = [0, 1, 2, 3], ys = unwrap16([65535, 0, 1, 2]).map((y) => y);
  assert.equal(slope(xs, ys), 1);
  assert.ok(Math.abs(slope([0, 1, 2], [0, 2.5, 5]) - 2.5) < 1e-12);
});

test("parseStreamText reads the stream statements of the served text", () => {
  const text = [
    "- Video header (12 bytes, little-endian): sequence u16. <!-- A:STRM-014 -->",
    "  Measured U64: 384x272 pixels, 4 bpp, 68 packets of 4 lines (780 bytes), 50.1 frames per second (to within 0.02 percent), encoding 0. <!-- A:STRM-015 -->",
    "- Audio packet: 2-byte sequence, then 192 stereo frames of signed 16-bit samples, 47,983 Hz on PAL (to within 0.02 percent). <!-- A:STRM-016 -->",
    "- After each video or audio start the device sends one 2-byte datagram `00 00` from another source port (measured U64). <!-- A:STRM-017 -->",
  ].join("\n");
  const d = parseStreamText(text);
  assert.deepEqual(d.geometry, GEOMETRY);
  assert.equal(d.fps, 50.1);
  assert.deepEqual(d.audio, { seqBytes: 2, frames: 192, bits: 16, hz: 47983 });
  assert.deepEqual(d.hello, { bytes: 2, payload: [0, 0] });
  assert.throws(() => parseStreamText(text.replace("4 bpp", "4 bits")), /geometry/);
});
