// Shared data model of the offline asset converters (roadmap T3). convert_sprites and convert_font use it now;
// convert_tiles, render_bitmap file output (B10) and the editor formats of T16 (B11) read and write the same types.
import { VIC_PALETTE, peekImageDimensions } from "../vicBitmap.js";
import { readHostFile } from "../hostPaths.js";
import { translateSourceColors, type SourceColors } from "./palettes.js";
import { ToolValidationError } from "../tools/errors.js";

/** Transparent pixel in an IndexedImage. Every other value is a VIC-II colour index 0..15. */
export const TRANSPARENT = -1;

/** An image reduced to the 16 VIC-II colours. Row-major, one entry per pixel. */
export interface IndexedImage {
  readonly width: number;
  readonly height: number;
  readonly pixels: Int8Array;
}

export type SpriteMode = "hires" | "multicolor";

/** One 24x21 sprite as stored in memory: 63 data bytes plus the colour it needs. */
export interface SpriteData {
  /** 63 bytes, three per row. */
  readonly bytes: Uint8Array;
  /** Sprite colour register value (hires: the only colour; multicolor: the 10 bit pair). */
  readonly color: number;
  readonly multicolor: boolean;
  /** Frame (sheet cell) this sprite belongs to. */
  readonly frame: number;
  /** Role within the frame: "single", or "outline" / "fill" when an overlay pair was made. */
  readonly layer: "single" | "outline" | "fill";
  /** Top-left corner of the sprite in the source image. */
  readonly sourceX: number;
  readonly sourceY: number;
}

export interface SpriteSet {
  readonly sprites: readonly SpriteData[];
  /** Multicolor registers $D025 and $D026. */
  readonly shared: readonly [number, number];
}

/** A character set: 8 bytes per glyph, in screen-code order. */
export interface Charset {
  readonly glyphs: number;
  readonly bytes: Uint8Array;
}

/** Characters, tiles built from them, and a map of tiles (convert_tiles). Hires characters with one ink colour each, or multicolor text mode. */
export interface TileSet {
  readonly charset: Charset;
  /** Tile size in pixels; both are multiples of 8. */
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly colorMode: "char" | "tile";
  /** Paper colour of every character (also the value of VIC-II background colour 0). */
  readonly background: number;
  /** $D022 and $D023, for a multicolor set only. The colours of its tiles are colour RAM values: bit 3 selects a multicolor character. */
  readonly shared?: readonly [number, number];
  /** One entry per distinct tile: character numbers row by row, and the ink colour of each (one for a tile in "tile" mode). */
  readonly tiles: ReadonlyArray<{ readonly chars: readonly number[]; readonly colors: readonly number[] }>;
  /** Tile number per map cell, row by row. */
  readonly map: readonly number[];
  readonly mapColumns: number;
  readonly mapRows: number;
}

export const MAX_ASSET_IMAGE_PIXELS = 4096;
export const MAX_ASSET_FILE_BYTES = 16 * 1024 * 1024;

export function rgbDistance(a: number, b: number): number {
  const [ar, ag, ab] = VIC_PALETTE[a]!;
  const [br, bg, bb] = VIC_PALETTE[b]!;
  return (ar - br) ** 2 + (ag - bg) ** 2 + (ab - bb) ** 2;
}

/** Perceptual brightness of a palette colour (Rec. 601 weights). */
export function luminance(color: number): number {
  const [r, g, b] = VIC_PALETTE[color]!;
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/** Closest of `candidates` to `color` by RGB distance; ties go to the earlier candidate. */
export function nearestOf(color: number, candidates: readonly number[]): number {
  let best = candidates[0]!;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    const distance = rgbDistance(color, candidate);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

const ALL_COLORS = Array.from({ length: 16 }, (_, index) => index);

/** Maps RGBA to the nearest palette colour; alpha below 128 is transparent. */
export function rgbaToIndexed(width: number, height: number, rgba: Uint8Array): IndexedImage {
  const pixels = new Int8Array(width * height);
  const cache = new Map<number, number>();
  for (let i = 0; i < width * height; i += 1) {
    if (rgba[i * 4 + 3]! < 128) {
      pixels[i] = TRANSPARENT;
      continue;
    }
    const key = (rgba[i * 4]! << 16) | (rgba[i * 4 + 1]! << 8) | rgba[i * 4 + 2]!;
    let color = cache.get(key);
    if (color === undefined) {
      let best = 0;
      let bestDistance = Infinity;
      for (const candidate of ALL_COLORS) {
        const [r, g, b] = VIC_PALETTE[candidate]!;
        const distance = (rgba[i * 4]! - r) ** 2 + (rgba[i * 4 + 1]! - g) ** 2 + (rgba[i * 4 + 2]! - b) ** 2;
        if (distance < bestDistance) {
          best = candidate;
          bestDistance = distance;
        }
      }
      color = best;
      cache.set(key, color);
    }
    pixels[i] = color;
  }
  return { width, height, pixels };
}

/** An image read from a file, and what happened to its colours. */
export interface LoadedImage extends IndexedImage {
  readonly colors: SourceColors;
}

/** Reads a PNG, GIF, BMP or JPEG from an allowed host path and reduces it to VIC-II colours. Pixels of the colour `transparent` (RGB) are transparent. */
export async function loadIndexedImage(inputPath: string, transparent?: readonly number[]): Promise<LoadedImage> {
  const { width, height, data } = await loadRgbaImage(inputPath, "inputPath");
  if (transparent) {
    for (let i = 0; i < data.length; i += 4) if (transparent.every((value, channel) => data[i + channel] === value)) data[i + 3] = 0;
  }
  const colors = translateSourceColors(data, VIC_PALETTE);
  return { ...rgbaToIndexed(width, height, data), colors };
}

/** Reads a PNG, GIF, BMP or JPEG from an allowed host path as RGBA. `argument` names the tool argument in errors. */
export async function loadRgbaImage(inputPath: string, argument = "inputPath"): Promise<{ width: number; height: number; data: Uint8Array }> {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(inputPath)) {
    throw new ToolValidationError(`${argument} must be a local file path; URLs are not fetched.`, { path: `$.${argument}` });
  }
  const buffer = await readHostFile(inputPath, { maxBytes: MAX_ASSET_FILE_BYTES });
  const header = peekImageDimensions(buffer);
  if (!header) {
    throw new ToolValidationError(`${argument} is not a PNG, GIF, BMP or JPEG image: its header cannot be read.`, { path: `$.${argument}` });
  }
  if (header.width > MAX_ASSET_IMAGE_PIXELS || header.height > MAX_ASSET_IMAGE_PIXELS) {
    throw new ToolValidationError(`Image is ${header.width} x ${header.height} pixels; the limit is ${MAX_ASSET_IMAGE_PIXELS} in each direction.`, { path: `$.${argument}` });
  }
  const { Jimp } = await import("jimp");
  let image;
  try {
    image = await Jimp.fromBuffer(buffer);
  } catch (error) {
    throw new ToolValidationError(`${argument} is not a readable image: ${error instanceof Error ? error.message : String(error)}`, { path: `$.${argument}` });
  }
  const { width, height, data } = image.bitmap;
  if (width > MAX_ASSET_IMAGE_PIXELS || height > MAX_ASSET_IMAGE_PIXELS) {
    throw new ToolValidationError(`Image is ${width} x ${height} pixels; the limit is ${MAX_ASSET_IMAGE_PIXELS} in each direction.`, { path: `$.${argument}` });
  }
  return { width, height, data };
}

export function getPixel(image: IndexedImage, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return TRANSPARENT;
  return image.pixels[y * image.width + x]!;
}
