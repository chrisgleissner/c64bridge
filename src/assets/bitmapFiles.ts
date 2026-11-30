// Koala Painter and Art Studio bitmap files (roadmap T3, render_bitmap `outputPath`). The layouts follow the public
// format descriptions; no third-party code was used and no third-party tool was run against the output.
//
//   Koala (multicolour), 10003 bytes: load address $6000 (00 60), bitmap 8000, screen RAM 1000, colour RAM 1000,
//     background colour 1 (value $D021).
//   Art Studio (hires), 9009 bytes: load address $2000 (00 20), bitmap 8000, screen RAM 1000, border colour 1,
//     6 unused bytes (zero). The reader also accepts the 9002 byte form without the trailing border and padding.
//
// Screen RAM: hires, high nibble = colour of set bits, low nibble = colour of clear bits. Multicolour, high nibble =
// colour of bit pair %01, low nibble = %10; colour RAM low nibble = %11; the background holds %00.
import { ToolValidationError } from "../tools/errors.js";
import type { PreparedVicBitmap } from "../vicBitmap.js";
import type { IndexedImage } from "./model.js";

export type BitmapFileFormat = "koala" | "artstudio";

export const KOALA_LOAD_ADDRESS = 0x6000;
export const ARTSTUDIO_LOAD_ADDRESS = 0x2000;
export const KOALA_FILE_BYTES = 10003;
export const ARTSTUDIO_FILE_BYTES = 9009;
const ARTSTUDIO_SHORT_BYTES = 9002;

export const bitmapFileExtension = (format: BitmapFileFormat): string => (format === "koala" ? ".koa" : ".art");
export const bitmapFileMode = (format: BitmapFileFormat): "hires" | "multicolor" => (format === "koala" ? "multicolor" : "hires");

/** Serialises a prepared bitmap. The mode must match the format: Koala is multicolour, Art Studio is hires. */
export function encodeBitmapFile(prepared: PreparedVicBitmap, format: BitmapFileFormat): Uint8Array {
  if (prepared.mode !== bitmapFileMode(format)) {
    throw new ToolValidationError(`fileFormat ${format} stores a ${bitmapFileMode(format)} bitmap, but format is ${prepared.mode}.`, { path: "$.fileFormat" });
  }
  if (format === "koala") {
    const out = new Uint8Array(KOALA_FILE_BYTES);
    out[0] = KOALA_LOAD_ADDRESS & 0xff;
    out[1] = KOALA_LOAD_ADDRESS >> 8;
    out.set(prepared.bitmapData, 2);
    out.set(prepared.screenRam, 2 + 8000);
    out.set(prepared.colorRam, 2 + 9000);
    out[2 + 10000] = prepared.backgroundColor & 0x0f;
    return out;
  }
  const out = new Uint8Array(ARTSTUDIO_FILE_BYTES);
  out[0] = ARTSTUDIO_LOAD_ADDRESS & 0xff;
  out[1] = ARTSTUDIO_LOAD_ADDRESS >> 8;
  out.set(prepared.bitmapData, 2);
  out.set(prepared.screenRam, 2 + 8000);
  out[2 + 9000] = prepared.borderColor & 0x0f;
  return out;
}

/**
 * Reads a Koala or Art Studio file into the bitmap model. Art Studio has no background colour (read as 0) and the
 * colour RAM of a hires bitmap is not stored (read as 0). Koala has no border colour (read as the background).
 */
export function decodeBitmapFile(data: Uint8Array, format: BitmapFileFormat): PreparedVicBitmap {
  const loadAddress = (data[0] ?? 0) | ((data[1] ?? 0) << 8);
  const expected = format === "koala" ? KOALA_LOAD_ADDRESS : ARTSTUDIO_LOAD_ADDRESS;
  const sizes = format === "koala" ? [KOALA_FILE_BYTES] : [ARTSTUDIO_FILE_BYTES, ARTSTUDIO_SHORT_BYTES];
  if (!sizes.includes(data.length) || loadAddress !== expected) {
    throw new ToolValidationError(`Not a ${format} file: expected ${sizes.join(" or ")} bytes with load address $${expected.toString(16)}, got ${data.length} bytes with load address $${loadAddress.toString(16)}.`);
  }
  const bitmapData = data.slice(2, 2 + 8000);
  const screenRam = data.slice(2 + 8000, 2 + 9000);
  if (format === "koala") {
    const background = data[2 + 10000]! & 0x0f;
    return {
      mode: "multicolor", sourceWidth: 160, sourceHeight: 200, logicalWidth: 160, logicalHeight: 200,
      displayWidth: 320, displayHeight: 200, backgroundColor: background, borderColor: background,
      bitmapData, screenRam, colorRam: data.slice(2 + 9000, 2 + 10000).map((value) => value & 0x0f),
    };
  }
  return {
    mode: "hires", sourceWidth: 320, sourceHeight: 200, logicalWidth: 320, logicalHeight: 200,
    displayWidth: 320, displayHeight: 200, backgroundColor: 0, borderColor: data.length > 2 + 9000 ? data[2 + 9000]! & 0x0f : 0,
    bitmapData, screenRam, colorRam: new Uint8Array(1000),
  };
}

/** The 320x200 picture a bitmap shows. Multicolour pixels are doubled horizontally. */
export function bitmapToIndexed(prepared: PreparedVicBitmap): IndexedImage {
  const pixels = new Int8Array(320 * 200);
  for (let cell = 0; cell < 1000; cell += 1) {
    const cx = cell % 40;
    const cy = Math.floor(cell / 40);
    const screen = prepared.screenRam[cell]!;
    for (let row = 0; row < 8; row += 1) {
      const byte = prepared.bitmapData[cell * 8 + row]!;
      for (let x = 0; x < 8; x += 1) {
        let color: number;
        if (prepared.mode === "hires") {
          color = byte & (0x80 >> x) ? screen >> 4 : screen & 0x0f;
        } else {
          const pair = (byte >> (6 - (x & ~1))) & 3;
          color = pair === 0 ? prepared.backgroundColor : pair === 1 ? screen >> 4 : pair === 2 ? screen & 0x0f : prepared.colorRam[cell]! & 0x0f;
        }
        pixels[(cy * 8 + row) * 320 + cx * 8 + x] = color;
      }
    }
  }
  return { width: 320, height: 200, pixels };
}
