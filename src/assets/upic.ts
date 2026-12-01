// Upic picture data (roadmap F5, convert_upic): 384 x 256 pixels, 16 colours, column-major nibbles.
// Layout: data/ultimate/converters.md and data/ultimate/upic.md.
import { Buffer } from "node:buffer";
import { ToolValidationError } from "../tools/errors.js";
import { VIC_PALETTE } from "../vicBitmap.js";
import { TRANSPARENT, getPixel, type IndexedImage } from "./model.js";
import { byteLines, indexedToPng } from "./output.js";

export const UPIC_WIDTH = 384;
export const UPIC_HEIGHT = 256;
export const UPIC_COLUMNS = UPIC_WIDTH / 2;
export const UPIC_BITMAP_BYTES = UPIC_COLUMNS * UPIC_HEIGHT;
export const UPIC_HEADER_BYTES = 0x100;
export const UPIC_TEXT_OFFSET = 0x30;
export const UPIC_PALETTE_OFFSET = 0xd0;
/** Largest compact bitmap written into the assembler include. */
export const UPIC_INCLUDE_LIMIT = 8192;

export interface UpicResult {
  /** Size of the source image; pixels outside it are background. */
  readonly width: number;
  readonly height: number;
  readonly background: number;
  /** 49,152 bytes: byte column c (pixels 2c and 2c+1) at offset c * 256, row y at + y; even pixel in the low nibble. */
  readonly bitmap: Buffer;
  /** 16 RGB triplets. */
  readonly palette: Buffer;
  /** Bitmap bytes in use: ceil(width / 2) columns of `height` bytes, column-major, without the 256-byte stride. */
  readonly compact: Buffer;
  readonly warnings: string[];
}

export function convertUpic(image: IndexedImage, options: { background?: number } = {}): UpicResult {
  if (image.width > UPIC_WIDTH || image.height > UPIC_HEIGHT) {
    throw new ToolValidationError(`The image is ${image.width} x ${image.height} pixels; Upic is ${UPIC_WIDTH} x ${UPIC_HEIGHT}. Scale or crop it first.`, { path: "$.inputPath" });
  }
  const background = options.background ?? 0;
  const warnings: string[] = [];
  const at = (x: number, y: number): number => {
    const color = getPixel(image, x, y);
    return color === TRANSPARENT ? background : color;
  };
  const bitmap = Buffer.alloc(UPIC_BITMAP_BYTES);
  for (let column = 0; column < UPIC_COLUMNS; column += 1) {
    for (let y = 0; y < UPIC_HEIGHT; y += 1) {
      const inside = y < image.height;
      const low = inside ? at(column * 2, y) : background;
      const high = inside ? at(column * 2 + 1, y) : background;
      bitmap[column * UPIC_HEIGHT + y] = low | (high << 4);
    }
  }
  const usedColumns = Math.ceil(image.width / 2);
  const compact = Buffer.alloc(usedColumns * image.height);
  for (let column = 0; column < usedColumns; column += 1) {
    bitmap.copy(compact, column * image.height, column * UPIC_HEIGHT, column * UPIC_HEIGHT + image.height);
  }
  if (image.width % 2 === 1) warnings.push("The image width is odd; the last byte column holds one picture pixel and one background pixel.");
  const palette = Buffer.alloc(48);
  VIC_PALETTE.slice(0, 16).forEach((rgb, index) => palette.set(rgb, index * 3));
  return { width: image.width, height: image.height, background, bitmap, palette, compact, warnings };
}

/**
 * The .upic v1.3 file: 256-byte header, then the bitmap. Header (public Upic manual and library of the 1541ultimate
 * ecosystem): "Upic1.3" and $AE at 0, 16-bit little-endian width, height, colour count and bitmap size at $08 to $0F,
 * option bytes at $10 to $15 (zero), reserved $16 to $17, a 24-byte time stamp at $18 (zero), four lines of 40
 * space-filled text characters at $30, the palette at $D0.
 */
export function upicFile(name: string, result: UpicResult): Buffer {
  const header = Buffer.alloc(UPIC_HEADER_BYTES);
  header.write("Upic1.3", 0, "latin1");
  header[7] = 0xae;
  header.writeUInt16LE(UPIC_WIDTH, 8);
  header.writeUInt16LE(UPIC_HEIGHT, 10);
  header.writeUInt16LE(16, 12);
  header.writeUInt16LE(UPIC_BITMAP_BYTES, 14);
  header.fill(0x20, UPIC_TEXT_OFFSET, UPIC_PALETTE_OFFSET);
  header.write(name.slice(0, 40), UPIC_TEXT_OFFSET, "latin1");
  result.palette.copy(header, UPIC_PALETTE_OFFSET);
  return Buffer.concat([header, result.bitmap]);
}

export function upicInclude(name: string, result: UpicResult): string {
  const lines = [
    `; ${name}: ${result.width} x ${result.height} pixel picture from convert_upic (data/ultimate/converters.md)`,
    `${name}_width = ${result.width}`,
    `${name}_height = ${result.height}`,
    `${name}_columns = ${Math.ceil(result.width / 2)}`,
    `; ${name}_bitmap holds ${name}_columns columns of ${name}_height bytes (compact, no 256-byte column stride)`,
    `${name}_palette:`,
    ...byteLines(result.palette, 16),
  ];
  if (result.compact.length <= UPIC_INCLUDE_LIMIT) {
    lines.push(`${name}_bitmap:`, ...byteLines(result.compact, 16));
  } else {
    lines.push(`; The bitmap (${result.compact.length} bytes) is not included; load ${name}.bin or ${name}.upic.`);
  }
  return `${lines.join("\n")}\n`;
}

/** Preview PNG of the whole picture in VIC colours. */
export function upicPreview(result: UpicResult): Buffer {
  const pixels = new Int8Array(UPIC_WIDTH * UPIC_HEIGHT);
  for (let x = 0; x < UPIC_WIDTH; x += 1) {
    for (let y = 0; y < UPIC_HEIGHT; y += 1) {
      const byte = result.bitmap[(x >> 1) * UPIC_HEIGHT + y]!;
      pixels[y * UPIC_WIDTH + x] = x & 1 ? byte >> 4 : byte & 15;
    }
  }
  return indexedToPng({ width: UPIC_WIDTH, height: UPIC_HEIGHT, pixels });
}
