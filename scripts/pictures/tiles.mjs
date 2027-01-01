// Packs the background tiles that are drawn in C64 pixels: node scripts/pictures/tiles.mjs (scripts/pictures/build.mjs does it too).
//
// The drawings in tiles/*.txt are this project's own work, made pixel by pixel for it; no other picture was copied or traced.
// Each has 16 rows of 8 double-width pixels.
//   "~ wet sand 897 ground"   a surface that continues at all four sides, and its best colours for the signs of its rows:
//                 "." the first one, "1" to "3" the others; "_" is a hole. A name of src/assets/materials.ts draws that
//                 material or version, any other name adds a material. "ground" after the colours: things stand on it.
//   "= palm tree"  a thing, or a part of a building: "." the ground behind it, "0" to "f" a colour of the C64
//   "| a, b"      at the end of both lines adds synonyms, and for a thing "& wooden, old" words that are true of it
//   "+ drift"     a surface moves as a whole: drift (each half to its own side), fall or rise
//   "+ flow"      key pictures of a surface follow; for a thing the name is a movement of src/assets/pictureMotion.ts:
//   "- 9"         the still picture with other rows from row 9 on (the first row is 0)
//   "- still"     the still picture, "- f2" the second key picture again
//   "#"           a comment
// data/graphics/tiles.bin is one Brotli stream of JSON; src/assets/tilePack.ts describes it.
import fs from "node:fs";
import path from "node:path";
import { brotliCompressSync, constants } from "node:zlib";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const WIDTH = 8;
const HEIGHT = 16;
const WHOLE = ["drift", "fall", "rise"];
const HEAD = /^(?:~ ([a-z ]+) ([0-9a-f]{2,4})( ground)?|= ([a-z ]+?))(?: \| ([a-z]+(?:,? [a-z]+)*))?(?: & ([a-z]+(?:, [a-z]+)*))?$/;

/** The tiles of one source file: { name, colors?, ground, still, moves, also, facts }. */
export function readTiles(text, file = "") {
  const tiles = [];
  let tile, rows, keys;
  const lines = text.split("\n");
  const fail = (line, message) => { throw new Error(`${file}:${line + 1}: ${message}`); };
  const close = (line) => {
    if (!rows) return;
    const { from, list } = rows;
    if (from === undefined ? list.length !== HEIGHT : !list.length || from + list.length > HEIGHT) fail(line, `${list.length} rows before this line`);
    if (from === undefined) tile.still = list.join("");
    else keys.push(tile.still.slice(0, from * WIDTH) + list.join("") + tile.still.slice((from + list.length) * WIDTH));
    rows = undefined;
  };
  lines.forEach((line, i) => {
    if (rows && /^[._0-9a-f]+$/.test(line)) {
      if (line.length !== WIDTH) fail(i, `${line.length} pixels`);
      if (tile.colors ? [...line].some((sign) => sign !== "_" && sign !== "." && !(Number(sign) >= 1 && Number(sign) < tile.colors.length)) : line.includes("_")) fail(i, `"${line}" has a sign without a colour`);
      rows.list.push(line);
      return;
    }
    close(i);
    if (!line || line.startsWith("#")) return;
    const [, mark, word] = /^([+-]) (\w+)$/.exec(line) ?? [];
    if (!mark) {
      const [, surface, colors, ground, thing, also, facts] = HEAD.exec(line) ?? fail(i, `"${line}" is not understood`);
      if (surface && facts) fail(i, "words that are true belong to a thing");
      tile = { name: surface ?? thing, ...(surface ? { colors, ground: ground !== undefined } : {}), still: "", moves: {}, also: also?.split(", ") ?? [], facts: facts?.split(", ") ?? [] };
      tiles.push(tile);
      rows = { list: [] };
      keys = undefined;
    } else if (mark === "+" && tile) {
      tile.moves[word] = keys = [];
      if (tile.colors && WHOLE.includes(word)) keys = undefined;
    } else if (!keys) fail(i, `"${line}" stands in no movement`);
    else if (word === "still") keys.push(tile.still);
    else if (/^f\d+$/.test(word) && keys[Number(word.slice(1)) - 1]) keys.push(keys[Number(word.slice(1)) - 1]);
    else if (/^\d+$/.test(word)) rows = { from: Number(word), list: [] };
    else fail(i, `"${line}" is not understood`);
  });
  close(lines.length);
  return tiles;
}

/** All tiles of the folder. */
export function allTiles() {
  const folder = path.join(here, "tiles");
  const tiles = fs.readdirSync(folder).filter((file) => file.endsWith(".txt")).sort().flatMap((file) => readTiles(fs.readFileSync(path.join(folder, file), "utf8"), file));
  const names = tiles.flatMap(({ name, also }) => [name, ...also]);
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice) throw new Error(`${twice} stands twice.`);
  return tiles;
}

/** As the server reads them. */
export function packedTiles() {
  const tiles = allTiles();
  const short = (still, keys) => keys.map((key, i) => (key === still ? 0 : keys.indexOf(key) < i ? keys.indexOf(key) + 1 : key));
  return {
    surfaces: tiles.filter(({ colors }) => colors).map(({ name, colors, ground, still, moves, also }) => {
      const [move] = Object.entries(moves);
      return [name, colors, ground ? 1 : 0, still, !move ? 0 : move[1].length ? short(still, move[1]) : move[0], also];
    }),
    things: tiles.filter(({ colors }) => !colors).map(({ name, still, moves, also, facts }) => [name, still, Object.fromEntries(Object.entries(moves).map(([move, keys]) => [move, short(still, keys)])), also, facts]),
  };
}

export function packTiles() {
  const pack = packedTiles(), raw = Buffer.from(JSON.stringify(pack));
  const packed = brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_LGWIN]: 22, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });
  fs.writeFileSync(path.join(here, "../../data/graphics/tiles.bin"), packed);
  return { surfaces: pack.surfaces.length, things: pack.things.length, raw: raw.length, packed: packed.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(JSON.stringify(packTiles()));
