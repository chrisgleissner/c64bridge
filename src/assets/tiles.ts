// Tile conversion (roadmap T3, convert_tiles): an image becomes a deduplicated charset, a set of tiles made of
// characters, and a map of tile numbers. A hires character has one ink colour on the common paper colour. In
// multicolor mode a character has two more colours that all characters share, and pixels of double width; a character
// that fits better in hires stays hires, which the VIC-II allows per character. The common colours are those that
// change the fewest pixels (see choosePalette). Characters are numbered in order of first appearance, reading the map
// left to right and top to bottom, so the same input always gives the same files.
import { Buffer } from "node:buffer";
import { ToolValidationError } from "../tools/errors.js";
import { enforceColors, rankColors, type ClashEntry } from "./clash.js";
import { TRANSPARENT, getPixel, type IndexedImage, type TileSet } from "./model.js";
import { byteLines, indexedToPng } from "./output.js";

export const MAX_CHARS = 256;
const CELL = 8;
/** Bit 3 of a colour RAM value: in multicolor text mode it selects a multicolor character. */
const MULTICOLOR_BIT = 8;
/** A multicolor character that shows none of its own colour gets this colour RAM value. */
const NO_OWN_COLOR = MULTICOLOR_BIT;
/** A charset holds at most 256 characters in 8 colours, so an image with more different cells than this cannot be converted anyway. */
const MAX_COMPARED_CELLS = 4096;

export interface ConvertTilesOptions {
  readonly tileWidth?: number;
  readonly tileHeight?: number;
  readonly colorMode: "char" | "tile";
  readonly mode?: "hires" | "multicolor";
  /** Paper colour ($D021); chosen when it is left out. */
  readonly background?: number;
  /** Multicolor mode: $D022 and $D023; chosen when they are left out. */
  readonly sharedColors?: readonly [number, number];
}

export interface ConvertTilesResult {
  readonly set: TileSet;
  readonly charsUsed: number;
  readonly charsMax: number;
  readonly clashes: readonly ClashEntry[];
  readonly warnings: readonly string[];
}

/** The colours that all characters share: the paper, and in multicolor mode $D022 and $D023. */
interface Palette { readonly background: number; readonly shared?: readonly [number, number] }

/** Pixels by colour, and the colours that can be a cell's own colour, most frequent first. */
interface Counts { readonly byColor: readonly number[]; readonly total: number; readonly own: readonly number[] }

/** A colour cell as the palette search sees it, and how often the image has such a cell. */
interface CellCounts {
  readonly pixels: Counts;
  readonly transparent: boolean;
  /** Counts after two neighbours became one multicolor pixel; `split` counts the pairs that this changed. */
  readonly pairs: Counts;
  readonly split: number;
  weight: number;
}

/** The colour of a multicolor pixel: the left source pixel, or the right one when the left one is transparent. */
const pairColor = (left: number, right: number): number => (left !== TRANSPARENT ? left : right);

function countColors(pixels: ArrayLike<number>, ownLimit: number): Counts {
  const ranked = rankColors(pixels);
  const byColor = new Array<number>(16).fill(0);
  let total = 0;
  for (const { color, count } of ranked) {
    byColor[color] = count;
    total += count;
  }
  return { byColor, total, own: ranked.map((entry) => entry.color).filter((color) => color < ownLimit) };
}

function countCell(cell: Int8Array, multicolor: boolean): Omit<CellCounts, "weight"> {
  // In multicolor text mode a character has its own colour 0 to 7, because bit 3 of the colour RAM selects multicolor.
  const limit = multicolor ? 8 : 16;
  // The cell width is a multiple of 8, so pairs never cross a row.
  const paired = multicolor ? cell.map((_, i) => pairColor(cell[i & ~1]!, cell[i | 1]!)) : new Int8Array(0);
  let split = 0;
  for (let i = 0; i < paired.length; i += 2) if (cell[i] !== cell[i + 1]) split += 1;
  return { pixels: countColors(cell, limit), transparent: cell.includes(TRANSPARENT), pairs: countColors(paired, limit), split };
}

/** Pixels in colours other than the common ones and the most frequent own colour. */
function outside({ byColor, total, own }: Counts, common: readonly number[]): number {
  let left = total;
  for (const color of common) left -= byColor[color]!;
  for (const color of own) if (!common.includes(color)) return left - byColor[color]!;
  return left;
}

const commonColors = ({ background, shared }: Palette): number[] => [...new Set([background, ...(shared ?? [])])];

/** Pixels of a cell that change with a palette, for a hires character and for a multicolor character. */
function cellLoss(cell: Omit<CellCounts, "weight">, background: number, common: readonly number[], multicolor: boolean): { hires: number; multicolor: number } {
  const merged = cell.transparent ? cell.pixels.byColor[background]! : 0;
  return {
    hires: merged + outside(cell.pixels, [background]),
    multicolor: multicolor ? merged + cell.split + outside(cell.pairs, common) : Infinity,
  };
}

/**
 * The palette that changes the fewest pixels: those whose colour a cell cannot hold, and opaque pixels that merge with
 * transparent ones, which become paper. Among equal palettes the colours with the most pixels win. An image with
 * transparent pixels first tries a paper colour that it does not use, which keeps every opaque pixel visible.
 */
function choosePalette(cells: readonly CellCounts[], used: readonly number[], options: ConvertTilesOptions, transparent: boolean): { palette: Palette; loss: number; free?: number } {
  let best: { palette: Palette; loss: number } | undefined;
  const consider = (palette: Palette): void => {
    const common = commonColors(palette);
    let loss = 0;
    for (const cell of cells) {
      if (best && loss >= best.loss) return;
      const { hires, multicolor } = cellLoss(cell, palette.background, common, palette.shared !== undefined);
      loss += cell.weight * Math.min(hires, multicolor);
    }
    if (!best || loss < best.loss) best = { palette, loss };
  };
  const free = transparent ? Array.from({ length: 16 }, (_, color) => color).find((color) => !used.includes(color)) : undefined;
  const papers = options.background !== undefined ? [options.background] : free === undefined ? used : [free, ...used];
  for (const background of papers) {
    if (options.mode !== "multicolor") consider({ background });
    else if (options.sharedColors) consider({ background, shared: options.sharedColors });
    else {
      const others = used.filter((color) => color !== background);
      for (let color = 0; others.length < 2; color += 1) if (color !== background && !others.includes(color)) others.push(color);
      for (let i = 0; i < others.length; i += 1) for (let j = i + 1; j < others.length; j += 1) consider({ background, shared: [others[i]!, others[j]!] });
    }
  }
  return { ...best!, ...(free !== undefined ? { free } : {}) };
}

export function convertTiles(image: IndexedImage, options: ConvertTilesOptions): ConvertTilesResult {
  const tileWidth = options.tileWidth ?? CELL;
  const tileHeight = options.tileHeight ?? CELL;
  const multicolor = options.mode === "multicolor";
  for (const [key, value] of [["tileWidth", tileWidth], ["tileHeight", tileHeight]] as const) {
    if (!Number.isInteger(value) || value < CELL || value > 64 || value % CELL !== 0) {
      throw new ToolValidationError(`${key} must be a multiple of 8 from 8 to 64.`, { path: `$.${key}` });
    }
  }
  if (options.sharedColors && !multicolor) {
    throw new ToolValidationError("sharedColors ($D022 and $D023) needs mode multicolor.", { path: "$.sharedColors" });
  }
  const mapColumns = Math.floor(image.width / tileWidth);
  const mapRows = Math.floor(image.height / tileHeight);
  if (mapColumns < 1 || mapRows < 1) {
    throw new ToolValidationError(`The image is ${image.width} x ${image.height} pixels, smaller than one ${tileWidth} x ${tileHeight} tile.`, { path: "$.inputPath" });
  }
  const warnings: string[] = [];
  if (image.width % tileWidth !== 0 || image.height % tileHeight !== 0) {
    warnings.push(`The image is ${image.width} x ${image.height} pixels; the part right of column ${mapColumns * tileWidth} or below row ${mapRows * tileHeight} is ignored.`);
  }
  const areaWidth = mapColumns * tileWidth;
  const areaHeight = mapRows * tileHeight;
  const area = new Int8Array(areaWidth * areaHeight);
  for (let y = 0; y < areaHeight; y += 1) {
    for (let x = 0; x < areaWidth; x += 1) area[y * areaWidth + x] = getPixel(image, x, y);
  }
  // A colour cell has one colour of its own: a character, or a whole tile when colorMode is "tile".
  const cellWidth = options.colorMode === "tile" ? tileWidth : CELL;
  const cellHeight = options.colorMode === "tile" ? tileHeight : CELL;
  const region = (x0: number, y0: number): Int8Array => {
    const out = new Int8Array(cellWidth * cellHeight);
    for (let y = 0; y < cellHeight; y += 1) out.set(area.subarray((y0 + y) * areaWidth + x0, (y0 + y) * areaWidth + x0 + cellWidth), y * cellWidth);
    return out;
  };

  const found = new Map<string, CellCounts>();
  for (let y = 0; y < areaHeight; y += cellHeight) {
    for (let x = 0; x < areaWidth; x += cellWidth) {
      const counts = countCell(region(x, y), multicolor);
      const key = `${counts.pixels.byColor.join()}|${counts.transparent}|${counts.pairs.byColor.join()}|${counts.split}`;
      const known = found.get(key);
      if (known) known.weight += 1;
      else found.set(key, { ...counts, weight: 1 });
    }
  }
  const compared = [...found.values()].sort((a, b) => b.weight - a.weight).slice(0, MAX_COMPARED_CELLS);
  const transparent = area.includes(TRANSPARENT);
  const used = rankColors(area).map((entry) => entry.color);
  const choose = (background?: number) => choosePalette(compared, used, { ...options, background }, transparent);
  const { palette, loss, free } = choose(options.background);
  const { background, shared } = palette;
  if (transparent && options.background === undefined && background === free) {
    warnings.push(`Transparent pixels became paper. Background ${background} was chosen because the image does not use it; any other $D021 value also works with these files.`);
  } else if (transparent && used.includes(background)) {
    warnings.push(`Transparent pixels became paper in colour ${background}, which the image also uses, so opaque pixels of that colour are paper too. Draw them in another colour if they must stay visible.`);
  }
  if (options.background !== undefined) {
    const other = choose();
    if (other.loss < loss) warnings.push(`With background ${other.palette.background} ${other.loss} pixel(s) would change colour instead of ${loss}.`);
  } else if (!transparent && background !== used[0]) {
    warnings.push(`Background ${background} was chosen, not the most frequent colour ${used[0]}, because fewer pixels change colour (${loss} instead of ${choose(used[0]).loss}).`);
  }

  const paper = (color: number): number => (color === TRANSPARENT ? background : color);
  let splitPairs = 0;
  let firstSplit: string | undefined;
  /** Reduces a colour cell to the colours that the character mode allows and returns its colour RAM value. */
  const fit = (x0: number, y0: number, index: number, clashes: ClashEntry[]): { pixels: Int8Array; color: number } => {
    const source = region(x0, y0);
    const counts = countCell(source, multicolor);
    const lost = cellLoss(counts, background, commonColors(palette), shared !== undefined);
    const asPairs = shared !== undefined && lost.multicolor <= lost.hires;
    const pixels = asPairs
      ? source.map((_, i) => paper(pairColor(source[i & ~1]!, source[i | 1]!)))
      : source.map(paper);
    if (asPairs && counts.split > 0) {
      splitPairs += counts.split;
      const at = source.findIndex((color, i) => i % 2 === 0 && color !== source[i + 1]);
      firstSplit ??= `(${x0 + (at % cellWidth)}, ${y0 + Math.floor(at / cellWidth)})`;
    }
    const common = asPairs ? [background, ...shared] : [background];
    const own = rankColors(pixels).find((entry) => !common.includes(entry.color) && (shared === undefined || entry.color < 8))?.color;
    const checked = enforceColors(pixels, [...new Set([...common, ...(own === undefined ? [] : [own])])], { x: x0, y: y0, width: cellWidth, height: cellHeight, index });
    if (checked.clash) clashes.push(checked.clash);
    // Without a pixel in its own colour a hires character draws nothing, so any colour does.
    return { pixels: checked.pixels, color: asPairs ? (own === undefined ? NO_OWN_COLOR : own | MULTICOLOR_BIT) : own ?? (shared ? background & 7 : background) };
  };
  /** The eight bytes of the character at (cx, cy) of a cell. */
  const encode = (pixels: Int8Array, color: number, cx: number, cy: number): number[] => Array.from({ length: CELL }, (_, y) => {
    const row = (cy * CELL + y) * cellWidth + cx * CELL;
    let byte = 0;
    for (let x = 0; x < CELL; x += 1) {
      const pixel = pixels[row + x]!;
      if (pixel === background) continue;
      if (shared === undefined || (color & MULTICOLOR_BIT) === 0) byte |= 0x80 >> x;
      else if (x % 2 === 0) byte |= (pixel === shared[0] ? 1 : pixel === shared[1] ? 2 : 3) << (6 - x);
    }
    return byte;
  });

  const cols = tileWidth / CELL;
  const rowsPerTile = tileHeight / CELL;
  const charKeys = new Map<string, number>();
  const charBytes: number[] = [];
  const tileKeys = new Map<string, number>();
  const tiles: Array<{ chars: number[]; colors: number[] }> = [];
  const map: number[] = [];
  const clashes: ClashEntry[] = [];

  for (let my = 0; my < mapRows; my += 1) {
    for (let mx = 0; mx < mapColumns; mx += 1) {
      const x0 = mx * tileWidth;
      const y0 = my * tileHeight;
      const whole = options.colorMode === "tile" ? fit(x0, y0, my * mapColumns + mx, clashes) : undefined;
      const chars: number[] = [];
      const colors: number[] = whole ? [whole.color] : [];
      for (let cy = 0; cy < rowsPerTile; cy += 1) {
        for (let cx = 0; cx < cols; cx += 1) {
          const cell = whole ?? fit(x0 + cx * CELL, y0 + cy * CELL, (my * rowsPerTile + cy) * mapColumns * cols + mx * cols + cx, clashes);
          if (!whole) colors.push(cell.color);
          const bytes = whole ? encode(cell.pixels, cell.color, cx, cy) : encode(cell.pixels, cell.color, 0, 0);
          const key = bytes.join(",");
          let index = charKeys.get(key);
          if (index === undefined) {
            index = charKeys.size;
            if (index >= MAX_CHARS) {
              throw new ToolValidationError(`The image needs more than ${MAX_CHARS} distinct characters; a charset holds ${MAX_CHARS}. Reduce detail, use larger repeated areas, or convert a smaller part of the image.`, { path: "$.inputPath", details: { charsMax: MAX_CHARS } });
            }
            charKeys.set(key, index);
            charBytes.push(...bytes);
          }
          chars.push(index);
        }
      }
      const tileKey = `${chars.join(",")}|${colors.join(",")}`;
      let tile = tileKeys.get(tileKey);
      if (tile === undefined) {
        tile = tiles.length;
        tileKeys.set(tileKey, tile);
        tiles.push({ chars, colors });
      }
      map.push(tile);
    }
  }
  if (splitPairs > 0) {
    warnings.push(`${splitPairs} multicolor pixel pair(s) differ; the left pixel is used, or the opaque one (first at ${firstSplit}). Draw multicolor characters with pixels two source pixels wide.`);
  }
  return {
    set: {
      charset: { glyphs: charKeys.size, bytes: Uint8Array.from(charBytes) },
      tileWidth, tileHeight, colorMode: options.colorMode, background, ...(shared ? { shared } : {}), tiles, map, mapColumns, mapRows,
    },
    charsUsed: charKeys.size, charsMax: MAX_CHARS, clashes, warnings,
  };
}

/** The picture the map shows: each tile's characters drawn in their colours on the paper colour. */
export function renderTileSet(set: TileSet): IndexedImage {
  const width = set.mapColumns * set.tileWidth;
  const height = set.mapRows * set.tileHeight;
  const pixels = new Int8Array(width * height);
  const cols = set.tileWidth / CELL;
  set.map.forEach((tileIndex, cell) => {
    const tile = set.tiles[tileIndex]!;
    const x0 = (cell % set.mapColumns) * set.tileWidth;
    const y0 = Math.floor(cell / set.mapColumns) * set.tileHeight;
    tile.chars.forEach((char, position) => {
      const ink = tile.colors[set.colorMode === "tile" ? 0 : position]!;
      for (let y = 0; y < CELL; y += 1) {
        const byte = set.charset.bytes[char * CELL + y]!;
        for (let x = 0; x < CELL; x += 1) {
          pixels[(y0 + Math.floor(position / cols) * CELL + y) * width + x0 + (position % cols) * CELL + x] = set.shared && ink & MULTICOLOR_BIT
            ? [set.background, set.shared[0], set.shared[1], ink & 7][(byte >> (6 - (x & 6))) & 3]!
            : byte & (0x80 >> x) ? ink : set.background;
        }
      }
    });
  });
  return { width, height, pixels };
}

/** Map as bytes, or as 16-bit little-endian words when there are more than 256 tiles. */
export function tileMapBin(set: TileSet): Uint8Array {
  if (set.tiles.length <= 256) return Uint8Array.from(set.map);
  const out = new Uint8Array(set.map.length * 2);
  set.map.forEach((tile, i) => { out[i * 2] = tile & 0xff; out[i * 2 + 1] = tile >> 8; });
  return out;
}

export const tileDataBin = (set: TileSet): Uint8Array => Uint8Array.from(set.tiles.flatMap((tile) => tile.chars));
export const tileColorBin = (set: TileSet): Uint8Array => Uint8Array.from(set.tiles.flatMap((tile) => tile.colors));

/** What the include file of tiles gives a program, for the answer: without it a model opens the whole file to find the labels. */
export function tilesUse(name: string, include: string): string {
  return `64tass: .include "${name}.inc"; has ${name}_charset, ${name}_tile_chars, ${name}_tile_colors, ${name}_map`
    + (include.includes(`\n${name}_animate:`) ? `. Once per video frame: jsr ${name}_animate` : "");
}

/** `charset` replaces the bytes of the include, for animations that hold several sets. */
export function tilesInclude(name: string, result: ConvertTilesResult, charset: Uint8Array = result.set.charset.bytes): string {
  const { set } = result;
  const perTile = (set.tileWidth / CELL) * (set.tileHeight / CELL);
  const wordMap = set.tiles.length > 256;
  const ink = set.shared ? "colour RAM value" : "ink colour";
  const lines = [
    `; ${name}: ${result.charsUsed} of ${result.charsMax} characters, ${set.tiles.length} tile(s) of ${set.tileWidth} x ${set.tileHeight} pixels, map ${set.mapColumns} x ${set.mapRows}`,
    ...(set.shared ? [
      `; Multicolor text mode: set bit 4 of $D016, $D021 = ${set.background}, $D022 = ${set.shared[0]}, $D023 = ${set.shared[1]}; colour mode: ${set.colorMode}.`,
      "; The colours are colour RAM values: 8 to 15 shows a multicolor character in colour 0 to 7, 0 to 7 a hires character.",
    ] : [`; Characters are hires (one ink colour on background colour ${set.background}); colour mode: ${set.colorMode}.`]),
    `${name}_chars = ${result.charsUsed}`,
    `${name}_tiles = ${set.tiles.length}`,
    `${name}_tile_width = ${set.tileWidth / CELL}`,
    `${name}_tile_height = ${set.tileHeight / CELL}`,
    `${name}_chars_per_tile = ${perTile}`,
    `${name}_map_width = ${set.mapColumns}`,
    `${name}_map_height = ${set.mapRows}`,
    `${name}_background = ${set.background}`,
    ...(set.shared ? [`${name}_mc1 = ${set.shared[0]}`, `${name}_mc2 = ${set.shared[1]}`] : []),
    `${name}_charset:`,
    ...byteLines(charset, 8),
    `${name}_tile_chars:    ; ${perTile} character number(s) per tile, row by row`,
    ...byteLines(tileDataBin(set), perTile),
    `${name}_tile_colors:   ; ${set.colorMode === "tile" ? `1 ${ink} per tile` : `${perTile} ${ink}(s) per tile`}`,
    ...byteLines(tileColorBin(set), set.colorMode === "tile" ? 8 : perTile),
    `${name}_map:           ; ${wordMap ? "16-bit little-endian" : "one byte"} tile number per map cell, row by row`,
    ...byteLines(tileMapBin(set), set.mapColumns * (wordMap ? 2 : 1)),
  ];
  return `${lines.join("\n")}\n`;
}

export const tilesPreview = (set: TileSet): Buffer => indexedToPng(renderTileSet(set));
