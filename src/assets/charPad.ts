// CharPad project files (roadmap T16): .ctm version 5 to and from the TileSet model. Version 5 is the single
// layout this server writes. Reads accept version 5 hires projects with a tile system and no extended characters.
import { Buffer } from "node:buffer";
import { ToolValidationError } from "../tools/errors.js";
import type { TileSet } from "./model.js";
import { MAX_CHARS } from "./tiles.js";

export const CTM_VERSION = 5;
/** Identifier, version and the 16 byte header of version 5. */
const HEADER_BYTES = 4 + 16;
const FLAG_TILES = 0x01;
const FLAG_CHAR_EX = 0x02;
const FLAG_MULTICOLOR = 0x04;
const METHOD_GLOBAL = 0;
const METHOD_PER_TILE = 1;
const METHOD_PER_CHAR = 2;

export interface CtmWriteResult {
  readonly data: Uint8Array;
  readonly chars: number;
  readonly warnings: string[];
}

/**
 * Writes a TileSet as .ctm version 5. In "tile" colour mode the file uses one colour per tile. In "char" mode the
 * file stores the ink colour with the character, so a character that the set uses with two different inks is
 * stored twice (one copy per ink); the warning names how many characters were added.
 */
export function writeCtm(set: TileSet): CtmWriteResult {
  if (set.charset.glyphs < 1 || set.tiles.length < 1 || set.map.length < 1) {
    throw new ToolValidationError("A .ctm file needs at least one character, one tile and one map cell.", { path: "$.editor" });
  }
  if (set.shared) throw new ToolValidationError("editor ctm writes hires tile sets only; leave editor out in mode multicolor.", { path: "$.editor" });
  const perTile = (set.tileWidth / 8) * (set.tileHeight / 8);
  const warnings: string[] = [];
  const bitmaps = set.charset.bytes;
  let charBytes: number[] = Array.from(bitmaps);
  let charInk: number[] = new Array<number>(set.charset.glyphs).fill(0);
  let tiles = set.tiles.map((tile) => ({ chars: [...tile.chars], colors: [...tile.colors] }));
  if (set.colorMode === "char") {
    const variants = new Map<string, number>();
    charBytes = [];
    charInk = [];
    const addVariant = (char: number, ink: number): number => {
      const key = `${char}:${ink}`;
      let index = variants.get(key);
      if (index === undefined) {
        index = charInk.length;
        variants.set(key, index);
        charInk.push(ink);
        charBytes.push(...bitmaps.subarray(char * 8, char * 8 + 8));
      }
      return index;
    };
    // Keep the original character numbers where possible: first copy of every character, in order.
    const firstInk = new Map<number, number>();
    for (const tile of set.tiles) tile.chars.forEach((char, i) => { if (!firstInk.has(char)) firstInk.set(char, tile.colors[i]!); });
    for (let char = 0; char < set.charset.glyphs; char += 1) addVariant(char, firstInk.get(char) ?? set.background);
    tiles = set.tiles.map((tile) => ({ chars: tile.chars.map((char, i) => addVariant(char, tile.colors[i]!)), colors: [...tile.colors] }));
    if (charInk.length > set.charset.glyphs) {
      warnings.push(`${charInk.length - set.charset.glyphs} character(s) were stored twice because the set uses them with two ink colours; a .ctm file keeps the colour with the character.`);
    }
  }
  const chars = charInk.length;
  if (chars > MAX_CHARS) {
    throw new ToolValidationError(`The .ctm file would need ${chars} characters; a charset holds ${MAX_CHARS}. Use colorMode "tile", or reduce the number of ink colours per character.`, { path: "$.editor" });
  }
  const size = HEADER_BYTES + chars * 9 + tiles.length * perTile * 2 + (set.colorMode === "tile" ? tiles.length : 0) + set.map.length * 2;
  const out = Buffer.alloc(size);
  let p = 0;
  out.write("CTM", p, "latin1"); p += 3;
  out[p++] = CTM_VERSION;
  out[p++] = set.background;
  out[p++] = 0;
  out[p++] = 0;
  out[p++] = 1; // global character colour; unused with per-tile or per-character colours
  out[p++] = set.colorMode === "tile" ? METHOD_PER_TILE : METHOD_PER_CHAR;
  out[p++] = FLAG_TILES;
  const word = (value: number): void => { out.writeUInt16LE(value, p); p += 2; };
  word(chars - 1);
  word(tiles.length - 1);
  out[p++] = set.tileWidth / 8;
  out[p++] = set.tileHeight / 8;
  word(set.mapColumns);
  word(set.mapRows);
  out.set(charBytes, p); p += charBytes.length;
  for (let i = 0; i < chars; i += 1) out[p++] = charInk[i]! & 0x0f; // low nibble colour, high nibble material 0
  for (const tile of tiles) for (const char of tile.chars) word(char);
  if (set.colorMode === "tile") for (const tile of tiles) out[p++] = tile.colors[0]! & 0x0f;
  for (const tile of set.map) word(tile);
  return { data: out.subarray(0, p), chars, warnings };
}

export function readCtm(data: Uint8Array): { set: TileSet; warnings: string[] } {
  if (data.length < 4 || String.fromCharCode(data[0]!, data[1]!, data[2]!) !== "CTM") {
    throw new ToolValidationError("inputPath is not a CharPad .ctm file: the CTM header is missing.", { path: "$.inputPath" });
  }
  if (data[3] !== CTM_VERSION) {
    throw new ToolValidationError(`Unsupported CharPad .ctm version ${data[3]}; this server reads version ${CTM_VERSION}. Export the project as CTM version 5 from CharPad.`, { path: "$.inputPath", details: { version: data[3] } });
  }
  if (data.length < HEADER_BYTES) throw new ToolValidationError("The .ctm file is shorter than its header.", { path: "$.inputPath" });
  const view = Buffer.from(data.buffer, data.byteOffset, data.length);
  let p = 4;
  const background = data[p++]! & 0x0f;
  p += 2;
  const charColor = data[p++]! & 0x0f;
  const method = data[p++]!;
  const flags = data[p++]!;
  const chars = view.readUInt16LE(p) + 1; p += 2;
  const tileCount = view.readUInt16LE(p) + 1; p += 2;
  const tileChars = data[p++]!;
  const tileRows = data[p++]!;
  const mapColumns = view.readUInt16LE(p); p += 2;
  const mapRows = view.readUInt16LE(p); p += 2;
  if (flags & FLAG_MULTICOLOR) throw new ToolValidationError("This .ctm project uses multicolor characters; only hires projects are imported. Switch the project to hires mode in CharPad.", { path: "$.inputPath" });
  if (flags & FLAG_CHAR_EX) throw new ToolValidationError("This .ctm project uses extended characters, which are not imported.", { path: "$.inputPath" });
  if (![METHOD_GLOBAL, METHOD_PER_TILE, METHOD_PER_CHAR].includes(method)) throw new ToolValidationError(`Unknown .ctm colouring method ${method}.`, { path: "$.inputPath" });
  if (chars > MAX_CHARS) throw new ToolValidationError(`The .ctm project has ${chars} characters; a charset holds ${MAX_CHARS}.`, { path: "$.inputPath" });
  const useTiles = (flags & FLAG_TILES) !== 0;
  if (useTiles && (tileChars < 1 || tileChars > 8 || tileRows < 1 || tileRows > 8)) throw new ToolValidationError(`Tile size ${tileChars} x ${tileRows} characters is outside 1 to 8.`, { path: "$.inputPath" });
  if (mapColumns < 1 || mapRows < 1 || mapColumns * mapRows > 1 << 20) throw new ToolValidationError(`Map size ${mapColumns} x ${mapRows} is outside the supported range.`, { path: "$.inputPath" });
  const need = (count: number, what: string): void => {
    if (p + count > data.length) throw new ToolValidationError(`The .ctm file ends inside the ${what}.`, { path: "$.inputPath" });
  };
  need(chars * 9, "character data");
  const charset = Uint8Array.from(data.subarray(p, p + chars * 8)); p += chars * 8;
  const attrs = data.subarray(p, p + chars); p += chars;
  const warnings: string[] = [];
  const perTile = useTiles ? tileChars * tileRows : 1;
  let tiles: Array<{ chars: number[]; colors: number[] }>;
  let tileColorMode: "char" | "tile";
  const mapBytes = mapColumns * mapRows * 2;
  if (useTiles) {
    need(tileCount * perTile * 2, "tile data");
    const tileData: number[][] = [];
    for (let t = 0; t < tileCount; t += 1) {
      const list: number[] = [];
      for (let c = 0; c < perTile; c += 1) {
        const char = view.readUInt16LE(p); p += 2;
        if (char >= chars) throw new ToolValidationError(`Tile ${t} uses character ${char}, but the project has ${chars}.`, { path: "$.inputPath" });
        list.push(char);
      }
      tileData.push(list);
    }
    if (method === METHOD_PER_TILE) {
      need(tileCount, "tile colours");
      tileColorMode = "tile";
      tiles = tileData.map((list, t) => ({ chars: list, colors: [data[p + t]! & 0x0f] }));
      p += tileCount;
    } else if (method === METHOD_PER_CHAR) {
      tileColorMode = "char";
      tiles = tileData.map((list) => ({ chars: list, colors: list.map((char) => attrs[char]! & 0x0f) }));
    } else {
      tileColorMode = "tile";
      tiles = tileData.map((list) => ({ chars: list, colors: [charColor] }));
    }
  } else {
    // No tile system: the map holds character numbers. Each character becomes a one-character tile.
    tileColorMode = method === METHOD_PER_CHAR ? "char" : "tile";
    tiles = Array.from({ length: chars }, (_, char) => ({
      chars: [char],
      colors: [method === METHOD_PER_CHAR ? attrs[char]! & 0x0f : charColor],
    }));
    warnings.push("The project has no tile system; each character is a tile of 8 x 8 pixels.");
  }
  need(mapBytes, "map");
  const map: number[] = [];
  for (let i = 0; i < mapColumns * mapRows; i += 1) {
    const tile = view.readUInt16LE(p); p += 2;
    if (tile >= tiles.length) throw new ToolValidationError(`Map cell ${i} uses tile ${tile}, but the project has ${tiles.length}.`, { path: "$.inputPath" });
    map.push(tile);
  }
  return {
    set: {
      charset: { glyphs: chars, bytes: charset },
      tileWidth: useTiles ? tileChars * 8 : 8, tileHeight: useTiles ? tileRows * 8 : 8,
      colorMode: tileColorMode, background, tiles, map, mapColumns, mapRows,
    },
    warnings,
  };
}
