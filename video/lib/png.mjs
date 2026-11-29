import { deflateSync, crc32 } from "node:zlib";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function makeChunk(type, data = Buffer.alloc(0)) {
  const typeBytes = Buffer.from(type, "ascii");
  const chunk = Buffer.allocUnsafe(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  typeBytes.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 8 + data.length);
  return chunk;
}

export function encodeIndexedPng(width, height, pixels, palette) {
  if (!Number.isInteger(width) || width < 1 || width > 0xffffffff ||
      !Number.isInteger(height) || height < 1 || height > 0xffffffff) {
    throw new RangeError("width and height must be positive PNG dimensions");
  }
  if (!(pixels instanceof Uint8Array) || pixels.length !== width * height) {
    throw new RangeError("pixels must contain exactly width * height indices");
  }
  if (!Array.isArray(palette) || palette.length < 1 || palette.length > 256 ||
      palette.some((color) => !Array.isArray(color) || color.length !== 3 ||
        color.some((channel) => !Number.isInteger(channel) || channel < 0 || channel > 255))) {
    throw new RangeError("palette must contain 1 to 256 RGB colors");
  }
  for (const index of pixels) {
    if (index >= palette.length) {
      throw new RangeError(`pixel index ${index} is outside the palette`);
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 3;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;

  const paletteData = Buffer.from(palette.flat());
  const rows = Buffer.alloc(height * (width + 1));
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * (width + 1);
    rows[rowOffset] = 0;
    Buffer.from(pixels.buffer, pixels.byteOffset + y * width, width).copy(rows, rowOffset + 1);
  }

  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk("IHDR", header),
    makeChunk("PLTE", paletteData),
    makeChunk("IDAT", deflateSync(rows)),
    makeChunk("IEND"),
  ]);
}

export function cropPixels(pixels, sourceWidth, x, y, width, height) {
  if (!(pixels instanceof Uint8Array) || !Number.isInteger(sourceWidth) || sourceWidth < 1 ||
      pixels.length % sourceWidth !== 0 || !Number.isInteger(x) || !Number.isInteger(y) ||
      !Number.isInteger(width) || !Number.isInteger(height) || x < 0 || y < 0 ||
      width < 1 || height < 1 || x + width > sourceWidth || y + height > pixels.length / sourceWidth) {
    throw new RangeError("crop rectangle leaves the source pixels");
  }

  const cropped = new Uint8Array(width * height);
  for (let row = 0; row < height; row += 1) {
    const sourceStart = (y + row) * sourceWidth + x;
    cropped.set(pixels.subarray(sourceStart, sourceStart + width), row * width);
  }
  return cropped;
}
