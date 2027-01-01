// Packs the sprites that are drawn in C64 pixels: node scripts/pictures/sprites.mjs (scripts/pictures/build.mjs does it too).
//
// The drawings in sprites/*.txt are this project's own work, made pixel by pixel for it; no other picture was copied or traced.
// Some of them start from the same subject in scripts/pictures/own, which this project drew too.
//   "= cow a"   a picture, named by a name of names.txt whose usual picture it replaces, and its own colour (0 to f);
//               "| bull, ox" after it adds synonyms. A name that names.txt does not have becomes a new one, whose
//               pictures in other sizes and modes are made from these pixels.
//               21 rows of 12 double-width pixels follow: "." transparent, "0" black, "1" white, "c" the own colour
//   "+ walk"    a movement of it, by the names of src/assets/pictureMotion.ts; its key pictures follow:
//   "- 14"      the still picture with other rows from row 14 on (the first row is 0)
//   "- still"   the still picture, "- f2" the second key picture again
//   "#"         a comment
// data/graphics/sprites.bin is one Brotli stream of JSON: [[name, colour, still, {movement: [keys]}, [synonyms]]], where a picture is
// its 252 pixels in one text and a key a picture or, for one that came before in the movement, its number.
import fs from "node:fs";
import path from "node:path";
import { brotliCompressSync, constants } from "node:zlib";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const WIDTH = 12;
export const HEIGHT = 21;

/** The pictures of one source file. */
export function readSprites(text, file = "") {
  const sprites = [];
  let sprite, rows, keys;
  const fail = (line, message) => { throw new Error(`${file}:${line + 1}: ${message}`); };
  const close = (line) => {
    if (!rows) return;
    const { from, list } = rows;
    if (from === undefined ? list.length !== HEIGHT : !list.length || from + list.length > HEIGHT) fail(line, `${list.length} rows before this line`);
    if (from === undefined) sprite[2] = list.join("");
    else keys.push(sprite[2].slice(0, from * WIDTH) + list.join("") + sprite[2].slice((from + list.length) * WIDTH));
    rows = undefined;
  };
  text.split("\n").forEach((line, i) => {
    if (/^[.01c]+$/.test(line) && rows) {
      if (line.length !== WIDTH) fail(i, `${line.length} pixels`);
      rows.list.push(line);
      return;
    }
    close(i);
    if (!line || line.startsWith("#")) return;
    const [, named, name, color, also, mark, word] = /^(?:(=) ([a-z ]+) ([0-9a-f])(?: \| ([a-z]+(?:,? [a-z]+)*))?|([+-]) (\w+))$/.exec(line) ?? fail(i, `"${line}" is not understood`);
    if (named) { sprite = [name, parseInt(color, 16), "", {}, also ? also.split(", ") : []]; sprites.push(sprite); rows = { list: [] }; }
    else if (mark === "+") sprite[3][word] = keys = [];
    else if (word === "still") keys.push(sprite[2]);
    else if (/^f\d+$/.test(word) && keys[Number(word.slice(1)) - 1]) keys.push(keys[Number(word.slice(1)) - 1]);
    else if (/^\d+$/.test(word)) rows = { from: Number(word), list: [] };
    else fail(i, `"${line}" is not understood`);
  });
  close(text.split("\n").length);
  return sprites;
}

/** All pictures of the folder, as the server reads them. */
export function allSprites() {
  const folder = path.join(here, "sprites");
  const sprites = fs.readdirSync(folder).filter((file) => file.endsWith(".txt")).sort().flatMap((file) => readSprites(fs.readFileSync(path.join(folder, file), "utf8"), file));
  const names = sprites.flatMap(([name, , , , also]) => [name, ...also]);
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice) throw new Error(`${twice} stands twice.`);
  return sprites.map(([name, color, still, moves, also]) => [name, color, still, Object.fromEntries(Object.entries(moves).map(([move, keys]) => [move, keys.map((key, i) => (key === still ? 0 : keys.indexOf(key) < i ? keys.indexOf(key) + 1 : key))])), ...(also.length ? [also] : [])]);
}

export function packSprites() {
  const raw = Buffer.from(JSON.stringify(allSprites()));
  const packed = brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_LGWIN]: 22, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });
  fs.writeFileSync(path.join(here, "../../data/graphics/sprites.bin"), packed);
  return { sprites: allSprites().length, raw: raw.length, packed: packed.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(JSON.stringify(packSprites()));
