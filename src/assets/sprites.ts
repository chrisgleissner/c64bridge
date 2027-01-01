// Sprite sheet conversion (roadmap T3, convert_sprites). A sheet is cut into cells of cellWidth x cellHeight source
// pixels; each cell is one frame. A cell larger than 24x21 becomes several sprites (row-major), a smaller one is padded
// with transparency. In multicolor mode the sheet is drawn at hires resolution: two neighbouring pixels form one
// multicolor pixel (the left one is used unless it is transparent, then the right one; pairs whose pixels differ, transparent against opaque included, are counted in the report).
import { Buffer } from "node:buffer";
import { ToolValidationError } from "../tools/errors.js";
import { enforceColors, rankColors, type ClashEntry } from "./clash.js";
import {
  TRANSPARENT, getPixel, luminance,
  type IndexedImage, type SpriteData, type SpriteMode, type SpriteSet,
} from "./model.js";
import { byteLines, hexByte, indexedToPng } from "./output.js";
import { sequenceInclude } from "./playback.js";
import type { Animation } from "./drawing.js";

export const SPRITE_WIDTH = 24;
export const SPRITE_HEIGHT = 21;
export const SPRITE_BYTES = 63;
/** Stride of sprite data in memory: 63 bytes plus one padding byte, so every sprite starts on a 64-byte boundary. */
export const SPRITE_STRIDE = 64;
export const MAX_SPRITES = 256;

export interface ConvertSpritesOptions {
  readonly image: IndexedImage;
  readonly mode: SpriteMode;
  readonly cellWidth?: number;
  readonly cellHeight?: number;
  readonly sharedColors?: readonly [number, number];
  /** Split each sprite into a hires outline sprite and a multicolor fill sprite (multicolor mode only). */
  readonly overlay?: boolean;
  /** One colour of its own for each sprite of the frame, the same in all frames, as an animation needs it. */
  readonly sameColors?: boolean;
}

export interface ConvertSpritesResult {
  readonly set: SpriteSet;
  readonly columns: number;
  readonly rows: number;
  /** Number of frames (sheet cells) converted. */
  readonly frames: number;
  /** Sprites per frame: 1, or more for large cells and overlay pairs. */
  readonly spritesPerFrame: number;
  /** Colour of the hires outline sprites when overlay is set. */
  readonly outlineColor?: number;
  readonly clashes: readonly ClashEntry[];
  readonly warnings: readonly string[];
}

interface Grid {
  /** Colours, `width` per row; width is 24 (hires) or 12 (multicolor pixels). */
  pixels: Int8Array;
  readonly multicolor: boolean;
  readonly frame: number;
  readonly layer: SpriteData["layer"];
  readonly x: number;
  readonly y: number;
}

function gridWidth(multicolor: boolean): number {
  return multicolor ? SPRITE_WIDTH / 2 : SPRITE_WIDTH;
}

/** Encodes a grid whose colours already fit the sprite: returns the 63 bytes. */
export function encodeSpriteBytes(pixels: ArrayLike<number>, multicolor: boolean, shared: readonly [number, number]): Uint8Array {
  const out = new Uint8Array(SPRITE_BYTES);
  const width = gridWidth(multicolor);
  for (let y = 0; y < SPRITE_HEIGHT; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const color = pixels[y * width + x]!;
      if (color === TRANSPARENT) continue;
      if (multicolor) {
        const bits = color === shared[0] ? 1 : color === shared[1] ? 3 : 2;
        out[y * 3 + (x >> 2)]! |= bits << (6 - 2 * (x & 3));
      } else {
        out[y * 3 + (x >> 3)]! |= 0x80 >> (x & 7);
      }
    }
  }
  return out;
}

/** Decodes sprite bytes to 24x21 colours for previews and round trips; multicolor pixels are doubled. */
export function decodeSprite(sprite: SpriteData, shared: readonly [number, number]): Int8Array {
  const out = new Int8Array(SPRITE_WIDTH * SPRITE_HEIGHT).fill(TRANSPARENT);
  for (let y = 0; y < SPRITE_HEIGHT; y += 1) {
    for (let x = 0; x < SPRITE_WIDTH; x += 1) {
      if (sprite.multicolor) {
        const pixel = x >> 1;
        const bits = (sprite.bytes[y * 3 + (pixel >> 2)]! >> (6 - 2 * (pixel & 3))) & 3;
        out[y * SPRITE_WIDTH + x] = bits === 0 ? TRANSPARENT : bits === 1 ? shared[0] : bits === 3 ? shared[1] : sprite.color;
      } else {
        const set = (sprite.bytes[y * 3 + (x >> 3)]! >> (7 - (x & 7))) & 1;
        out[y * SPRITE_WIDTH + x] = set ? sprite.color : TRANSPARENT;
      }
    }
  }
  return out;
}

export function convertSprites(options: ConvertSpritesOptions): ConvertSpritesResult {
  const { image, mode } = options;
  const cellWidth = options.cellWidth ?? SPRITE_WIDTH;
  const cellHeight = options.cellHeight ?? SPRITE_HEIGHT;
  const multicolor = mode === "multicolor";
  if (options.overlay && !multicolor) {
    throw new ToolValidationError("overlay needs mode multicolor: it splits each sprite into a hires outline and a multicolor fill.", { path: "$.overlay" });
  }
  if (multicolor && cellWidth % 2 !== 0) {
    throw new ToolValidationError("cellWidth must be even in multicolor mode (24 is the usual value): a multicolor sprite is drawn 24 pixels wide, two source pixels per multicolor pixel.", { path: "$.cellWidth" });
  }
  const columns = Math.floor(image.width / cellWidth);
  const rows = Math.floor(image.height / cellHeight);
  if (columns < 1 || rows < 1) {
    throw new ToolValidationError(`The image is ${image.width} x ${image.height} pixels, smaller than one ${cellWidth} x ${cellHeight} cell.`, { path: "$.inputPath" });
  }
  const subColumns = Math.ceil(cellWidth / SPRITE_WIDTH);
  const subRows = Math.ceil(cellHeight / SPRITE_HEIGHT);
  const warnings: string[] = [];
  if (image.width % cellWidth !== 0 || image.height % cellHeight !== 0) {
    warnings.push(`The image is ${image.width} x ${image.height} pixels; the part right of column ${columns * cellWidth} or below row ${rows * cellHeight} is ignored.`);
  }
  const frames = columns * rows;
  const spritesPerFrame = subColumns * subRows * (options.overlay ? 2 : 1);
  if (frames * spritesPerFrame > MAX_SPRITES) {
    throw new ToolValidationError(`The sheet gives ${frames * spritesPerFrame} sprites; the limit is ${MAX_SPRITES}. Use a smaller sheet or cell; for a picture from an image generator pass fit "auto".`, { path: "$.inputPath" });
  }

  let outlineColor: number | undefined;
  if (options.overlay) {
    const used = rankColors(image.pixels);
    if (used.length === 0) throw new ToolValidationError("The sheet has no opaque pixels.", { path: "$.inputPath" });
    outlineColor = used.map((entry) => entry.color).sort((a, b) => luminance(a) - luminance(b) || a - b)[0]!;
  }

  const grids: Grid[] = [];
  let pairMismatches = 0;
  let firstMismatch: string | undefined;
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const frame = row * columns + column;
      for (let sj = 0; sj < subRows; sj += 1) {
        for (let si = 0; si < subColumns; si += 1) {
          const ox = column * cellWidth + si * SPRITE_WIDTH;
          const oy = row * cellHeight + sj * SPRITE_HEIGHT;
          const source = (x: number, y: number): number => {
            const sx = ox + x;
            const sy = oy + y;
            return sx >= (column + 1) * cellWidth || sy >= (row + 1) * cellHeight ? TRANSPARENT : getPixel(image, sx, sy);
          };
          if (options.overlay) {
            const outline = new Int8Array(SPRITE_WIDTH * SPRITE_HEIGHT).fill(TRANSPARENT);
            const fill = new Int8Array(gridWidth(true) * SPRITE_HEIGHT).fill(TRANSPARENT);
            for (let y = 0; y < SPRITE_HEIGHT; y += 1) {
              for (let x = 0; x < SPRITE_WIDTH; x += 1) {
                if (source(x, y) === outlineColor) outline[y * SPRITE_WIDTH + x] = outlineColor;
              }
              for (let x = 0; x < gridWidth(true); x += 1) {
                const a = source(2 * x, y);
                const b = source(2 * x + 1, y);
                const fa = a === outlineColor ? TRANSPARENT : a;
                const fb = b === outlineColor ? TRANSPARENT : b;
                if (a !== b && a !== outlineColor && b !== outlineColor) {
                  pairMismatches += 1;
                  firstMismatch ??= `(${ox + 2 * x}, ${oy + y})`;
                }
                fill[y * gridWidth(true) + x] = fa !== TRANSPARENT ? fa : fb;
              }
            }
            grids.push({ pixels: outline, multicolor: false, frame, layer: "outline", x: ox, y: oy });
            grids.push({ pixels: fill, multicolor: true, frame, layer: "fill", x: ox, y: oy });
          } else {
            const width = gridWidth(multicolor);
            const pixels = new Int8Array(width * SPRITE_HEIGHT);
            for (let y = 0; y < SPRITE_HEIGHT; y += 1) {
              for (let x = 0; x < width; x += 1) {
                if (!multicolor) {
                  pixels[y * width + x] = source(x, y);
                } else {
                  const a = source(2 * x, y);
                  const b = source(2 * x + 1, y);
                  if (a !== b) {
                    pairMismatches += 1;
                    firstMismatch ??= `(${ox + 2 * x}, ${oy + y})`;
                  }
                  pixels[y * width + x] = a !== TRANSPARENT ? a : b;
                }
              }
            }
            grids.push({ pixels, multicolor, frame, layer: "single", x: ox, y: oy });
          }
        }
      }
    }
  }
  if (pairMismatches > 0) {
    warnings.push(`${pairMismatches} multicolor pixel pair(s) differ (two colours, or one transparent pixel); the opaque pixel is used, the left one if both are opaque (first at ${firstMismatch}).`);
  }

  // Shared multicolor colours: given, or the pair for which the fewest pixels change colour. Among equal pairs the
  // colours used by the most sprites win (then more pixels, then the lower index).
  let shared: readonly [number, number] = options.sharedColors ?? [0, 0];
  const mcGrids = grids.filter((grid) => grid.multicolor);
  if (!options.sharedColors && mcGrids.length > 0) {
    const sprites = new Array<number>(16).fill(0);
    const pixels = new Array<number>(16).fill(0);
    const found = mcGrids.map((grid) => rankColors(grid.pixels));
    for (const entries of found) {
      for (const entry of entries) {
        sprites[entry.color]! += 1;
        pixels[entry.color]! += entry.count;
      }
    }
    const ranked = sprites.map((count, color) => ({ color, count, pixels: pixels[color]! }))
      .filter((entry) => entry.count > 0)
      .sort((a, b) => b.count - a.count || b.pixels - a.pixels || a.color - b.color)
      .map((entry) => entry.color);
    for (let color = 0; ranked.length < 2 && color < 16; color += 1) if (!ranked.includes(color)) ranked.push(color);
    // A sprite keeps the two shared colours and its most frequent other colour.
    const replaced = (a: number, b: number): number => found.reduce((sum, entries) =>
      sum + entries.filter((entry) => entry.color !== a && entry.color !== b).slice(1).reduce((rest, entry) => rest + entry.count, 0), 0);
    let fewest = Infinity;
    for (let i = 0; i < ranked.length; i += 1) {
      for (let j = i + 1; j < ranked.length; j += 1) {
        const count = replaced(ranked[i]!, ranked[j]!);
        if (count < fewest) {
          fewest = count;
          shared = [ranked[i]!, ranked[j]!];
        }
      }
    }
  }

  const clashes: ClashEntry[] = [];
  const sprites: SpriteData[] = [];
  grids.forEach((grid, index) => {
    const found = rankColors(grid.pixels);
    const sharedHere = grid.multicolor ? shared : ([-1, -1] as const);
    // The grids of one place in the frame come every spritesPerFrame-th.
    const ranked = options.sameColors ? rankColors(grids.filter((_, i) => i % spritesPerFrame === index % spritesPerFrame).flatMap((other) => Array.from(other.pixels))) : found;
    const own = ranked.find((entry) => !sharedHere.includes(entry.color))?.color ?? 1;
    const allowed = grid.multicolor ? [...new Set([sharedHere[0], sharedHere[1], own])] : [own];
    const checked = found.length === 0
      ? { pixels: grid.pixels }
      : enforceColors(grid.pixels, allowed, { x: grid.x, y: grid.y, width: SPRITE_WIDTH, height: SPRITE_HEIGHT, index, frame: grid.frame });
    if (checked.clash) clashes.push(checked.clash);
    sprites.push({
      bytes: encodeSpriteBytes(checked.pixels, grid.multicolor, shared),
      color: own,
      multicolor: grid.multicolor,
      frame: grid.frame,
      layer: grid.layer,
      sourceX: grid.x,
      sourceY: grid.y,
    });
  });

  return {
    set: { sprites, shared },
    columns, rows, frames, spritesPerFrame,
    ...(outlineColor !== undefined ? { outlineColor } : {}),
    clashes, warnings,
  };
}

/** Sprite data as it goes into memory: 64 bytes per sprite (63 data bytes and one zero). */
export function spriteSetBin(set: SpriteSet): Uint8Array {
  const out = new Uint8Array(set.sprites.length * SPRITE_STRIDE);
  set.sprites.forEach((sprite, index) => out.set(sprite.bytes, index * SPRITE_STRIDE));
  return out;
}

/**
 * Assembler include in the portable subset. The includer sets `*=` to an address that is a multiple of 64 before the
 * include. `<name>_frame_table` holds the sprite pointer value of each sprite relative to its VIC bank.
 */
export function spriteSetInclude(name: string, result: ConvertSpritesResult, animations: readonly Animation[] = []): string {
  const { set } = result;
  const lines: string[] = [
    `; ${name}: ${set.sprites.length} sprite(s) from convert_sprites`,
    "; Set *= to a multiple of 64 before including this file; each sprite is 64 bytes.",
    "; The same data is in the .bin file next to it.",
    `${name}_sprites = ${set.sprites.length}`,
    `${name}_frames = ${result.frames}`,
    `${name}_per_frame = ${result.spritesPerFrame}`,
    `${name}_mc1 = ${set.shared[0]}`,
    `${name}_mc2 = ${set.shared[1]}`,
    `${name}_data:`,
  ];
  set.sprites.forEach((sprite, index) => {
    lines.push(`${name}_sprite${index}:`);
    for (let row = 0; row < SPRITE_HEIGHT; row += 1) {
      lines.push(`    .byte ${[0, 1, 2].map((i) => hexByte(sprite.bytes[row * 3 + i]!)).join(",")}`);
    }
    lines.push("    .byte $00");
  });
  lines.push(`${name}_frame_table:`);
  lines.push(...wrapList(set.sprites.map((_, index) => `(${name}_sprite${index} & $3fff) / 64`), 4));
  lines.push(`${name}_color:`);
  lines.push(...byteLines(set.sprites.map((sprite) => sprite.color), 16));
  lines.push(`${name}_multicolor:`);
  lines.push(...byteLines(set.sprites.map((sprite) => (sprite.multicolor ? 1 : 0)), 16));
  // A frame of several sprites is named by its first one; the others follow it.
  if (animations.length) lines.push(...sequenceInclude(`${name}_`, animations, (frame) => `(${name}_sprite${frame * result.spritesPerFrame} & $3fff) / 64`));
  return `${lines.join("\n")}\n`;
}

function wrapList(items: string[], perLine: number): string[] {
  const lines: string[] = [];
  for (let i = 0; i < items.length; i += perLine) lines.push(`    .byte ${items.slice(i, i + perLine).join(", ")}`);
  return lines;
}

/** The sprites as they show, 24x21 colours each and in order; an overlay pair is one cell, its outline on top. */
export function spriteCells(result: ConvertSpritesResult): Int8Array[] {
  const { set } = result;
  // Sprites of one tile are consecutive (outline then fill for overlay); the outline is drawn last, so it ends up on top.
  const layers = set.sprites.some((s) => s.layer !== "single") ? 2 : 1;
  return Array.from({ length: set.sprites.length / layers }, (_, tile) => {
    const cell = new Int8Array(SPRITE_WIDTH * SPRITE_HEIGHT).fill(TRANSPARENT);
    for (let layer = layers - 1; layer >= 0; layer -= 1) {
      decodeSprite(set.sprites[tile * layers + layer]!, set.shared).forEach((color, p) => { if (color !== TRANSPARENT) cell[p] = color; });
    }
    return cell;
  });
}

/** Preview sheet: sprites in order, `columns` per row, multicolor pixels doubled; overlay pairs are drawn on top of each other. */
export function spriteSetPreview(result: ConvertSpritesResult): Buffer {
  const cells = spriteCells(result);
  const perCell = cells.length / result.frames;
  const columns = Math.min(cells.length, Math.max(1, result.columns * Math.ceil(perCell)));
  const width = columns * SPRITE_WIDTH;
  const height = Math.ceil(cells.length / columns) * SPRITE_HEIGHT;
  const pixels = new Int8Array(width * height).fill(TRANSPARENT);
  cells.forEach((cell, tile) => {
    for (let y = 0; y < SPRITE_HEIGHT; y += 1) {
      const row = (Math.floor(tile / columns) * SPRITE_HEIGHT + y) * width + (tile % columns) * SPRITE_WIDTH;
      pixels.set(cell.subarray(y * SPRITE_WIDTH, (y + 1) * SPRITE_WIDTH), row);
    }
  });
  return indexedToPng({ width, height, pixels });
}
