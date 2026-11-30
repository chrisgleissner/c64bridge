// Tile conversion (roadmap T3, convert_tiles): an image becomes a deduplicated hires charset, a set of tiles made of
// characters, and a map of tile numbers. Every character has one ink colour on a common paper colour (the most
// frequent colour of the image). Characters are numbered in order of first appearance, reading the map left to
// right and top to bottom, so the same input always gives the same files.
import { Buffer } from "node:buffer";
import { ToolValidationError } from "../tools/errors.js";
import { enforceColors, rankColors, type ClashEntry } from "./clash.js";
import { TRANSPARENT, getPixel, type IndexedImage, type TileSet } from "./model.js";
import { byteLines, indexedToPng } from "./output.js";

export const MAX_CHARS = 256;
const CELL = 8;

export interface ConvertTilesResult {
  readonly set: TileSet;
  readonly charsUsed: number;
  readonly charsMax: number;
  readonly clashes: readonly ClashEntry[];
  readonly warnings: readonly string[];
}

export function convertTiles(
  image: IndexedImage,
  options: { tileWidth?: number; tileHeight?: number; colorMode: "char" | "tile" },
): ConvertTilesResult {
  const tileWidth = options.tileWidth ?? CELL;
  const tileHeight = options.tileHeight ?? CELL;
  for (const [key, value] of [["tileWidth", tileWidth], ["tileHeight", tileHeight]] as const) {
    if (!Number.isInteger(value) || value < CELL || value > 64 || value % CELL !== 0) {
      throw new ToolValidationError(`${key} must be a multiple of 8 from 8 to 64.`, { path: `$.${key}` });
    }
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
  const background = rankColors(area)[0]?.color ?? 0;
  const region = (x0: number, y0: number, width: number, height: number): Int8Array => {
    const out = new Int8Array(width * height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const color = area[(y0 + y) * areaWidth + x0 + x]!;
        out[y * width + x] = color === TRANSPARENT ? background : color;
      }
    }
    return out;
  };
  /** Most frequent colour other than the paper, or the paper when the region has none (it then draws nothing). */
  const inkOf = (pixels: Int8Array): number => rankColors(pixels).find((entry) => entry.color !== background)?.color ?? background;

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
      let tilePixels: Int8Array = region(x0, y0, tileWidth, tileHeight);
      const tileInk = inkOf(tilePixels);
      if (options.colorMode === "tile") {
        const checked = enforceColors(tilePixels, [background, tileInk], { x: x0, y: y0, width: tileWidth, height: tileHeight, index: my * mapColumns + mx });
        tilePixels = checked.pixels;
        if (checked.clash) clashes.push(checked.clash);
      }
      const chars: number[] = [];
      const colors: number[] = options.colorMode === "tile" ? [tileInk] : [];
      for (let cy = 0; cy < rowsPerTile; cy += 1) {
        for (let cx = 0; cx < cols; cx += 1) {
          let cell: Int8Array = new Int8Array(CELL * CELL);
          for (let y = 0; y < CELL; y += 1) {
            for (let x = 0; x < CELL; x += 1) cell[y * CELL + x] = tilePixels[(cy * CELL + y) * tileWidth + cx * CELL + x]!;
          }
          let ink = tileInk;
          if (options.colorMode === "char") {
            ink = inkOf(cell);
            const checked = enforceColors(cell, [background, ink], {
              x: x0 + cx * CELL, y: y0 + cy * CELL, width: CELL, height: CELL,
              index: (my * rowsPerTile + cy) * mapColumns * cols + mx * cols + cx,
            });
            cell = checked.pixels;
            if (checked.clash) clashes.push(checked.clash);
            colors.push(ink);
          }
          const bytes: number[] = [];
          for (let y = 0; y < CELL; y += 1) {
            let byte = 0;
            for (let x = 0; x < CELL; x += 1) if (cell[y * CELL + x] !== background) byte |= 0x80 >> x;
            bytes.push(byte);
          }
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
  return {
    set: {
      charset: { glyphs: charKeys.size, bytes: Uint8Array.from(charBytes) },
      tileWidth, tileHeight, colorMode: options.colorMode, background, tiles, map, mapColumns, mapRows,
    },
    charsUsed: charKeys.size, charsMax: MAX_CHARS, clashes, warnings,
  };
}

/** The picture the map shows: each tile's characters drawn in their ink on the paper colour. */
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
          pixels[(y0 + Math.floor(position / cols) * CELL + y) * width + x0 + (position % cols) * CELL + x] = byte & (0x80 >> x) ? ink : set.background;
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

export function tilesInclude(name: string, result: ConvertTilesResult): string {
  const { set } = result;
  const perTile = (set.tileWidth / CELL) * (set.tileHeight / CELL);
  const wordMap = set.tiles.length > 256;
  const lines = [
    `; ${name}: ${result.charsUsed} of ${result.charsMax} characters, ${set.tiles.length} tile(s) of ${set.tileWidth} x ${set.tileHeight} pixels, map ${set.mapColumns} x ${set.mapRows}`,
    `; Characters are hires (one ink colour on background colour ${set.background}); colour mode: ${set.colorMode}.`,
    `${name}_chars = ${result.charsUsed}`,
    `${name}_tiles = ${set.tiles.length}`,
    `${name}_tile_width = ${set.tileWidth / CELL}`,
    `${name}_tile_height = ${set.tileHeight / CELL}`,
    `${name}_chars_per_tile = ${perTile}`,
    `${name}_map_width = ${set.mapColumns}`,
    `${name}_map_height = ${set.mapRows}`,
    `${name}_background = ${set.background}`,
    `${name}_charset:`,
    ...byteLines(set.charset.bytes, 8),
    `${name}_tile_chars:    ; ${perTile} character number(s) per tile, row by row`,
    ...byteLines(tileDataBin(set), perTile),
    `${name}_tile_colors:   ; ${set.colorMode === "tile" ? "1 ink colour per tile" : `${perTile} ink colour(s) per tile`}`,
    ...byteLines(tileColorBin(set), set.colorMode === "tile" ? 8 : perTile),
    `${name}_map:           ; ${wordMap ? "16-bit little-endian" : "one byte"} tile number per map cell, row by row`,
    ...byteLines(tileMapBin(set), set.mapColumns * (wordMap ? 2 : 1)),
  ];
  return `${lines.join("\n")}\n`;
}

export const tilesPreview = (set: TileSet): Buffer => indexedToPng(renderTileSet(set));
