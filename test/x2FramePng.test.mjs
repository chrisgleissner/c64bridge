import test from "#test/runner";
import assert from "#test/assert";
import { Jimp } from "jimp";
import { encodeFrames, encodeIndexedPng } from "../src/assets/framePng.js";
import { encodePng } from "../src/assets/output.js";
import { indexedToRgba } from "../src/assets/sequence.js";

/** A picture with every colour, which does not repeat from line to line. */
function busy(width, height, seed) {
  const pixels = new Uint8Array(width * height);
  let value = seed;
  for (let i = 0; i < pixels.length; i += 1) { value = (value * 1103515245 + 12345) >>> 0; pixels[i] = (value >> 16) & 0x0f; }
  return { width, height, pixels };
}

const decoded = async (png) => { const { bitmap } = await Jimp.read(png); return { width: bitmap.width, height: bitmap.height, data: Buffer.from(bitmap.data) }; };

test("the PNG of a frame shows the same pixels as the one of the slow encoder", async () => {
  const { width, height, pixels } = busy(37, 11, 1);
  pixels[3] = 0x1e; // only the low four bits name the colour
  const fast = await decoded(await encodeIndexedPng(width, height, pixels));
  assert.deepEqual(fast, await decoded(encodePng(width, height, indexedToRgba(pixels, width, height))));
  assert.deepEqual([fast.width, fast.height], [37, 11]);
});

test("frames keep their order, and a picture that stands still is encoded once", async () => {
  const pictures = [1, 1, 2, 3, 3, 3, 1, 4, 5].map((seed) => busy(16, 8, seed));
  const counts = [];
  const files = await encodeFrames(pictures, (count) => counts.push(count));
  for (const [index, { width, height, pixels }] of pictures.entries()) assert.ok(files[index].equals(await encodeIndexedPng(width, height, pixels)), `frame ${index}`);
  assert.equal(files[1], files[0]);
  assert.equal(files[5], files[3]);
  assert.notEqual(files[6], files[0]);
  assert.deepEqual(counts, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(await encodeFrames([]), []);
});

test("the callback can end the encoding", async () => {
  const pictures = Array.from({ length: 40 }, (_, seed) => busy(16, 8, seed + 1));
  let calls = 0;
  await assert.rejects(encodeFrames(pictures, () => { calls += 1; if (calls === 3) throw new Error("enough"); }), /enough/);
  assert.ok(calls < 12);
});
