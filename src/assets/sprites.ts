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
import { canShare, figureInclude, planFigure, type FigureCode, type FigurePart, type FigurePlan, type Span } from "./figure.js";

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
  /** The drawing has single pixels on purpose, so a pair of two colours is not worth a warning. */
  readonly singlePixels?: boolean;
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
  /** For more than one sprite in a frame: how those at `places` of the frame are shown. */
  readonly figure?: { readonly plan: FigurePlan; readonly places: readonly number[] };
}

export interface Grid {
  /** Colours, `width` per row; width is 24 (hires) or 12 (multicolor pixels). */
  pixels: Int8Array;
  readonly multicolor: boolean;
  readonly frame: number;
  readonly layer: SpriteData["layer"];
  readonly x: number;
  readonly y: number;
}

export function gridWidth(multicolor: boolean): number {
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

/** An outline in single pixels, and what is left in double-width pixels, which go on under the outline so that no gap shows. */
export function overlayPair(source: (x: number, y: number) => number, outlineColor: number): { outline: Int8Array; fill: Int8Array } {
  const half = gridWidth(true);
  const inside = (x: number, y: number): number => { const color = source(x, y); return color === outlineColor ? TRANSPARENT : color; };
  return {
    outline: Int8Array.from({ length: SPRITE_WIDTH * SPRITE_HEIGHT }, (_, p) => (source(p % SPRITE_WIDTH, Math.floor(p / SPRITE_WIDTH)) === outlineColor ? outlineColor : TRANSPARENT)),
    fill: Int8Array.from({ length: half * SPRITE_HEIGHT }, (_, p) => {
      const x = 2 * (p % half), y = Math.floor(p / half);
      return inside(x, y) !== TRANSPARENT ? inside(x, y) : inside(x + 1, y);
    }),
  };
}

/** The sprites of a frame that are drawn in any frame, and how they are shown; a figure that slides needs its whole grid. */
function figurePlan(grids: readonly Grid[], perFrame: number, rows: number, height: number): NonNullable<ConvertSpritesResult["figure"]> {
  const spans = (places: readonly number[]): Span[] => places.map((place) => {
    const top = grids[place]!.y - grids[0]!.y;
    return { x: grids[place]!.x - grids[0]!.x, top, bottom: top + SPRITE_HEIGHT - 1 };
  });
  const all = Array.from({ length: perFrame }, (_, place) => place);
  const drawn = all.filter((place) => grids.some((grid, i) => i % perFrame === place && grid.pixels.some((color) => color !== TRANSPARENT)));
  const places = canShare(spans(drawn)) ? drawn : all;
  return { places, plan: planFigure(spans(places), { rows, height }) };
}

/**
 * The colours of the sprites: the two shared ones and one of its own for each, or for each group of grids (`groupOf`).
 */
export function colorGrids(grids: readonly Grid[], sharedColors: readonly [number, number] | undefined, groupOf?: (index: number) => number): { set: SpriteSet; clashes: ClashEntry[] } {
  // Shared multicolor colours: given, or the pair for which the fewest pixels change colour. Among equal pairs the
  // colours used by the most sprites win (then more pixels, then the lower index).
  let shared: readonly [number, number] = sharedColors ?? [0, 0];
  const mcGrids = grids.filter((grid) => grid.multicolor);
  if (!sharedColors && mcGrids.length > 0) {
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
  const together = new Map<number, number[]>();
  if (groupOf) grids.forEach((grid, i) => { const list = together.get(groupOf(i)) ?? []; together.set(groupOf(i), list); for (const color of grid.pixels) list.push(color); });
  grids.forEach((grid, index) => {
    const found = rankColors(grid.pixels);
    const sharedHere = grid.multicolor ? shared : ([-1, -1] as const);
    const ranked = groupOf ? rankColors(together.get(groupOf(index))!) : found;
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
  return { set: { sprites, shared }, clashes };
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
  // A figure stores equal sprites once, so `figureOf` counts them.
  if (spritesPerFrame === (options.overlay ? 2 : 1) && frames * spritesPerFrame > MAX_SPRITES) {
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
            const { outline, fill } = overlayPair(source, outlineColor!);
            for (let y = 0; y < SPRITE_HEIGHT; y += 1) {
              for (let x = 0; x < SPRITE_WIDTH; x += 2) {
                const a = source(x, y), b = source(x + 1, y);
                if (a === b || a === outlineColor || b === outlineColor) continue;
                pairMismatches += 1;
                firstMismatch ??= `(${ox + x}, ${oy + y})`;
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
  if (pairMismatches > 0 && !options.singlePixels) {
    warnings.push(`${pairMismatches} multicolor pixel pair(s) differ (two colours, or one transparent pixel); the opaque pixel is used, the left one if both are opaque (first at ${firstMismatch}).`);
  }

  // A figure whose hardware sprites start again below themselves keeps one colour in each of them.
  const perRow = subColumns * (options.overlay ? 2 : 1);
  const figure = spritesPerFrame > 1 ? figurePlan(grids, spritesPerFrame, subRows, cellHeight) : undefined;
  const slides = figure?.plan.kind === "sliding";
  const groupOf = !options.sameColors && !slides ? undefined
    : (index: number): number => (slides ? index % perRow : index % spritesPerFrame) + (options.sameColors ? 0 : Math.floor(index / spritesPerFrame) * spritesPerFrame);
  const { set, clashes } = colorGrids(grids, options.sharedColors, groupOf);

  return {
    set, ...(figure ? { figure } : {}),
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

/** The code of a figure of several sprites. */
export function figureOf(name: string, result: ConvertSpritesResult, animations: readonly Animation[] = []): FigureCode {
  const { set, spritesPerFrame: perFrame, frames } = result;
  const { plan, places } = result.figure!;
  const part: FigurePart = {
    name: "", pictures: frames, animations: frames > 1 ? animations : [],
    pieces: places.map((place) => {
      const all = Array.from({ length: frames }, (_, frame) => set.sprites[frame * perFrame + place]!);
      return { x: all[0]!.sourceX - set.sprites[0]!.sourceX, y: all[0]!.sourceY - set.sprites[0]!.sourceY, multicolor: all[0]!.multicolor, bytes: all.map((sprite) => sprite.bytes), colors: all.map((sprite) => sprite.color) };
    }),
  };
  const code = figureInclude(`${name}_`, [part], plan, set.shared);
  if (code.blocks > MAX_SPRITES) {
    throw new ToolValidationError(`The ${frames} pictures of the figure need ${code.blocks} different sprites; the ${MAX_SPRITES} of a 16 KB VIC bank are the limit. Use fewer pictures, a smaller figure, or convert_tiles with the parts that move as sprites.`, { path: "$.anim" });
  }
  return code;
}

/** What the include file of plain sprites gives a program, for the answer: without it a model opens the whole file to find the labels. */
export function spriteUse(name: string, sprites: number, animations: readonly Animation[]): string {
  return `64tass: *= a multiple of 64, .include "${name}.inc"; has ${name}_sprite0${sprites > 1 ? ` to ${sprites - 1}` : ""}, ${name}_frame_table (sprite pointers), ${name}_color`
    + (animations.length ? `. Each video frame: ldx #${name}_anim_${animations[0]!.name}, jsr ${name}_step gives A = index for ${name}_frame_table` : "");
}

/** How a program uses the routines of a figure, for the answer and the head of the include file. */
export function figureUse(name: string, frames: number, animations: readonly Animation[]): string {
  const x = frames < 2 ? "" : animations.length ? `ldx #${name}_anim_${animations[0]!.name}, ` : "ldx #picture, ";
  return `jsr ${name}_init once; once per video frame at raster line 251: ${x}jsr ${name}_animate. Place: ${name}_x (2 bytes), ${name}_y`;
}

/**
 * Assembler include in the portable subset. The includer sets `*=` to an address that is a multiple of 64 before the
 * include. `<name>_frame_table` holds the sprite pointer value of each sprite relative to its VIC bank. A figure of
 * several sprites has the routines that show it instead of tables of its sprites.
 */
export function spriteSetInclude(name: string, result: ConvertSpritesResult, animations: readonly Animation[] = []): string {
  const { set } = result;
  const constants = [
    `${name}_frames = ${result.frames}`,
    `${name}_mc1 = ${set.shared[0]}`,
    `${name}_mc2 = ${set.shared[1]}`,
  ];
  if (result.figure) {
    const figure = figureOf(name, result, animations);
    const { plan } = result.figure;
    return [
      `; ${name}: a figure of ${result.spritesPerFrame} sprites, ${result.frames} picture(s), from convert_sprites`,
      `; Set *= to a multiple of 64 in the VIC bank before including this file; it begins with ${figure.blocks} x 64 bytes of sprites.`,
      `; ${figureUse(name, result.frames, animations)}.`,
      `; The place is that of the upper left corner: X 24, Y 50 is the corner of the picture; X can be below 0, which hides what is left of it.`,
      `; ${name}_animate takes at most ${figure.cycles} cycles, and what the VIC takes. It changes A, X and Y.`,
      ...(plan.events.length ? [`; ${name}_init turns on a raster interrupt and turns the timer interrupt of the KERNAL (keyboard, TI) off; ${plan.events.length} interrupt(s) a frame, each at most ${figure.interruptCycles} cycles.`] : []),
      ...constants, ...figure.data, ...figure.code, "",
    ].join("\n");
  }
  const lines: string[] = [
    `; ${name}: ${set.sprites.length} sprite(s) from convert_sprites`,
    "; Set *= to a multiple of 64 before including this file; each sprite is 64 bytes.",
    "; The same data is in the .bin file next to it.",
    `${name}_sprites = ${set.sprites.length}`,
    `${name}_per_frame = ${result.spritesPerFrame}`,
    ...constants,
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
  if (animations.length) lines.push(...sequenceInclude(`${name}_`, animations, (frame) => `(${name}_sprite${frame} & $3fff) / 64`));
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
