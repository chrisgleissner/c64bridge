import test from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { crc32 } from "node:zlib";
import { cropPixels, encodeIndexedPng } from "../lib/png.mjs";

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function readChunks(png) {
  assert.deepEqual(png.subarray(0, 8), SIGNATURE);
  const chunks = [];
  let offset = 8;
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    const storedCrc = png.readUInt32BE(offset + 8 + length);
    assert.equal(storedCrc, crc32(png.subarray(offset + 4, offset + 8 + length)));
    chunks.push({ type, data });
    offset += 12 + length;
  }
  assert.equal(offset, png.length);
  return chunks;
}

test("encodeIndexedPng writes valid indexed PNG chunks and unfiltered rows", () => {
  const png = encodeIndexedPng(
    3,
    2,
    new Uint8Array([0, 1, 2, 2, 1, 0]),
    [[0, 0, 0], [255, 0, 0], [0, 255, 0]],
  );
  const chunks = readChunks(png);

  assert.deepEqual(chunks.map(({ type }) => type), ["IHDR", "PLTE", "IDAT", "IEND"]);
  assert.equal(chunks.filter(({ type }) => type === "IDAT").length, 1);
  assert.equal(chunks[0].data.readUInt32BE(0), 3);
  assert.equal(chunks[0].data.readUInt32BE(4), 2);
  assert.deepEqual([...chunks[0].data.subarray(8)], [8, 3, 0, 0, 0]);
  assert.deepEqual([...chunks[1].data], [0, 0, 0, 255, 0, 0, 0, 255, 0]);
  assert.deepEqual([...inflateSync(chunks[2].data)], [0, 0, 1, 2, 0, 2, 1, 0]);
  assert.equal(chunks[3].data.length, 0);
});

test("encodeIndexedPng rejects invalid pixel data and palettes", () => {
  assert.throws(() => encodeIndexedPng(2, 2, new Uint8Array(3), [[0, 0, 0]]), /pixels/);
  assert.throws(() => encodeIndexedPng(1, 1, new Uint8Array([1]), [[0, 0, 0]]), /outside the palette/);
  assert.throws(() => encodeIndexedPng(1, 1, new Uint8Array([0]), []), /palette/);
  assert.throws(() => encodeIndexedPng(1, 1, new Uint8Array([0]), [[0, 0, 256]]), /palette/);
});

test("cropPixels returns a copied rectangle from a row-major source", () => {
  const source = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  const cropped = cropPixels(source, 4, 1, 1, 2, 2);

  assert.deepEqual([...cropped], [5, 6, 9, 10]);
  assert.notEqual(cropped, source);
  cropped[0] = 99;
  assert.equal(source[5], 5);
});

test("cropPixels rejects rectangles that leave the source", () => {
  assert.throws(() => cropPixels(new Uint8Array(12), 4, 3, 0, 2, 1), /crop rectangle/);
  assert.throws(() => cropPixels(new Uint8Array(12), 4, 0, 2, 1, 2), /crop rectangle/);
});
