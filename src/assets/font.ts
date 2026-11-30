// Font conversion (roadmap T3, convert_font): an image of 8x8 glyphs becomes a charset in screen-code order, that is,
// glyph number = row * glyphsPerRow + column, reading the image left to right and top to bottom.
import { Buffer } from "node:buffer";
import { ToolValidationError } from "../tools/errors.js";
import { enforceColors, rankColors, type ClashEntry } from "./clash.js";
import { TRANSPARENT, getPixel, type Charset, type IndexedImage } from "./model.js";
import { byteLines, indexedToPng } from "./output.js";

export const GLYPH_SIZE = 8;
export const MAX_GLYPHS = 256;

export interface ConvertFontResult {
  readonly charset: Charset;
  readonly columns: number;
  readonly rows: number;
  /** Colour treated as paper; every other opaque colour is ink. */
  readonly background: number | "transparent";
  readonly clashes: readonly ClashEntry[];
  readonly warnings: readonly string[];
}

export function convertFont(image: IndexedImage, options: { background?: number | "transparent" } = {}): ConvertFontResult {
  const columns = Math.floor(image.width / GLYPH_SIZE);
  const rows = Math.floor(image.height / GLYPH_SIZE);
  if (columns < 1 || rows < 1) {
    throw new ToolValidationError(`The image is ${image.width} x ${image.height} pixels, smaller than one 8 x 8 glyph.`, { path: "$.inputPath" });
  }
  const glyphs = columns * rows;
  if (glyphs > MAX_GLYPHS) {
    throw new ToolValidationError(`The image holds ${glyphs} glyphs; a charset has at most ${MAX_GLYPHS}.`, { path: "$.inputPath" });
  }
  const warnings: string[] = [];
  if (image.width % GLYPH_SIZE !== 0 || image.height % GLYPH_SIZE !== 0) {
    warnings.push(`The image is ${image.width} x ${image.height} pixels; the part right of column ${columns * GLYPH_SIZE} or below row ${rows * GLYPH_SIZE} is ignored.`);
  }
  // Paper is transparency when the image has any, otherwise the most frequent colour of the glyph area.
  const area = new Int8Array(columns * GLYPH_SIZE * rows * GLYPH_SIZE);
  for (let y = 0; y < rows * GLYPH_SIZE; y += 1) {
    for (let x = 0; x < columns * GLYPH_SIZE; x += 1) area[y * columns * GLYPH_SIZE + x] = getPixel(image, x, y);
  }
  const hasTransparency = area.includes(TRANSPARENT);
  const ranked = rankColors(area);
  const guessed: number | "transparent" = hasTransparency || ranked.length === 0 ? "transparent" : ranked[0]!.color;
  const background = options.background ?? guessed;
  if (options.background === undefined) {
    const opaque = ranked.reduce((sum, entry) => sum + entry.count, 0);
    const paper = guessed === "transparent" ? area.length - opaque : ranked[0]!.count;
    const ink = area.length - paper;
    const ambiguous = (hasTransparency && ranked.length > 0) || ink > paper;
    if (ambiguous) {
      warnings.push(`The background was guessed as ${background === "transparent" ? "transparent" : `colour ${background}`}${hasTransparency && ranked.length > 0 ? " (the image has transparent and opaque pixels)" : " (ink pixels outnumber paper pixels)"}; pass background to choose it.`);
    }
  }

  const bytes = new Uint8Array(glyphs * GLYPH_SIZE);
  const clashes: ClashEntry[] = [];
  for (let glyph = 0; glyph < glyphs; glyph += 1) {
    const gx = (glyph % columns) * GLYPH_SIZE;
    const gy = Math.floor(glyph / columns) * GLYPH_SIZE;
    const cell = new Int8Array(GLYPH_SIZE * GLYPH_SIZE);
    for (let y = 0; y < GLYPH_SIZE; y += 1) {
      for (let x = 0; x < GLYPH_SIZE; x += 1) cell[y * GLYPH_SIZE + x] = getPixel(image, gx + x, gy + y);
    }
    const inks = rankColors(cell).filter((entry) => entry.color !== background);
    // A hires glyph has one ink colour: the most frequent non-paper colour. Others are reported and drawn as ink.
    const ink = inks[0]?.color;
    if (inks.length > 1) {
      const checked = enforceColors(cell, [...(background === "transparent" ? [] : [background]), ink!], {
        x: gx, y: gy, width: GLYPH_SIZE, height: GLYPH_SIZE, index: glyph,
      });
      if (checked.clash) clashes.push(checked.clash);
    }
    for (let y = 0; y < GLYPH_SIZE; y += 1) {
      let byte = 0;
      for (let x = 0; x < GLYPH_SIZE; x += 1) {
        const color = cell[y * GLYPH_SIZE + x]!;
        if (color !== TRANSPARENT && color !== background) byte |= 0x80 >> x;
      }
      bytes[glyph * GLYPH_SIZE + y] = byte;
    }
  }
  return { charset: { glyphs, bytes }, columns, rows, background, clashes, warnings };
}

export function charsetInclude(name: string, charset: Charset): string {
  const lines = [
    `; ${name}: ${charset.glyphs} glyph(s) from convert_font, screen-code order, 8 bytes each`,
    `${name}_glyphs = ${charset.glyphs}`,
    `${name}_charset:`,
  ];
  for (let glyph = 0; glyph < charset.glyphs; glyph += 1) {
    lines.push(`    ; screen code ${glyph}`);
    lines.push(...byteLines(charset.bytes.subarray(glyph * GLYPH_SIZE, (glyph + 1) * GLYPH_SIZE), 8));
  }
  return `${lines.join("\n")}\n`;
}

/** Preview of the charset in 16 columns, ink white on blue. */
export function charsetPreview(charset: Charset): Buffer {
  const columns = Math.min(16, charset.glyphs);
  const rows = Math.ceil(charset.glyphs / columns);
  const width = columns * GLYPH_SIZE;
  const height = rows * GLYPH_SIZE;
  const pixels = new Int8Array(width * height).fill(6);
  for (let glyph = 0; glyph < charset.glyphs; glyph += 1) {
    for (let y = 0; y < GLYPH_SIZE; y += 1) {
      const byte = charset.bytes[glyph * GLYPH_SIZE + y]!;
      for (let x = 0; x < GLYPH_SIZE; x += 1) {
        if (byte & (0x80 >> x)) pixels[(Math.floor(glyph / columns) * GLYPH_SIZE + y) * width + (glyph % columns) * GLYPH_SIZE + x] = 1;
      }
    }
  }
  return indexedToPng({ width, height, pixels });
}
