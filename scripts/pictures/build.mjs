// Packs the named pictures: node scripts/pictures/build.mjs <folder that holds @iconify-json/...>
//
// names.txt says which pictures are packed and what they are called, sources.json where each set comes from and under which
// licence, game-icons-authors.txt who drew each Game Icon (the folders of the original repository), facing-left.txt which
// pictures are mirrored so that everything looks to the right, heads.txt which ones show only a head or a bust. figures.mjs
// and own/ hold the drawings of this project. The packages are read as data; none of their code runs.
//
// data/graphics/pictures.bin is one Brotli stream: a 32-bit length, a JSON header, and the outlines as byte columns (see
// src/assets/pictures.ts, which reads it). The sprites and the tiles that are drawn in C64
// pixels go into files of their own (sprites.mjs, tiles.mjs).
import fs from "node:fs";
import path from "node:path";
import { brotliCompressSync, constants } from "node:zlib";
import { fileURLToPath } from "node:url";
import { flatten, grid } from "./svg-outline.mjs";
import { simplify } from "./simplify.mjs";
import { figures } from "./figures.mjs";
import { packSprites } from "./sprites.mjs";
import { packTiles } from "./tiles.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (name) => fs.readFileSync(path.join(here, name), "utf8");
const packages = process.argv[2];
if (!packages) throw new Error("Give the folder that holds @iconify-json.");

/** The longer side of a picture, in units: a signed byte holds every step. */
const SIZE = 127;
const sources = JSON.parse(read("sources.json"));
const icons = Object.fromEntries(Object.entries(sources).map(([key, source]) => {
  if (source.own) {
    const folder = path.join(here, "own");
    return [key, { ...figures, ...Object.fromEntries(fs.readdirSync(folder).map((file) => [file.replace(/\.svg$/, ""), { body: fs.readFileSync(path.join(folder, file), "utf8").replace(/<\/?svg[^>]*>/g, "") }])) }];
  }
  const [, name, version] = /^(.+)@([^@]+)$/.exec(source.package);
  const folder = path.join(packages, name);
  const found = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8")).version;
  if (found !== version) throw new Error(`${name} is ${found}; sources.json records ${version}.`);
  return [key, JSON.parse(fs.readFileSync(path.join(folder, "icons.json"), "utf8")).icons];
}));
const authorName = (folder) => folder.split("-").map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
const authors = new Map(read("game-icons-authors.txt").trim().split("\n").map((line) => { const [author, name] = line.split("/"); return [name, authorName(author)]; }));
// The main colour that a picture of one colour has beside coloured ones.
const natural = new Map(read("game-icons-colors.txt").trim().split("\n").map((line) => line.split(" ")));
// Pictures that show only a head or a bust: a movement with legs takes another version of the subject.
const heads = new Set(read("heads.txt").split(/\s+/).filter(Boolean));
const left = new Set(read("facing-left.txt").split(/\s+/).filter(Boolean));

/** The light skin of the emoji is nearly white; on the C64 skin is light red, so it gets the tone of the figures. */
const SKINS = [[[255, 222, 191], [238, 170, 153]], [[237, 204, 170], [221, 153, 136]], [[226, 188, 155], [221, 153, 136]], [[250, 220, 188], [238, 170, 153]]];
const skinOf = (fill) => (Array.isArray(fill) ? SKINS.find(([from]) => from.every((value, i) => Math.abs(value - fill[i]) < 14))?.[1] ?? fill : fill);

/** Strokes as areas: the line moved by half its width to each side. */
function filled(shapes) {
  return shapes.flatMap((shape) => {
    if (!shape.stroke) return [shape];
    const lines = [];
    let x = 0, y = 0;
    for (const [op, ...v] of shape.d) {
      const line = lines.at(-1);
      if (op === "M") lines.push({ points: [[v[0], v[1]]], closed: false });
      else if (op === "Z") line.closed = true;
      else if (op === "L") line.points.push([v[0], v[1]]);
      else for (let i = 1; i <= 8; i += 1) {
        const t = i / 8, u = 1 - t;
        line.points.push([0, 1].map((k) => u * u * u * [x, y][k] + 3 * u * u * t * v[k] + 3 * u * t * t * v[2 + k] + t * t * t * v[4 + k]));
      }
      if (op !== "Z") [x, y] = v.slice(-2);
    }
    const half = shape.stroke / 2;
    const d = lines.flatMap(({ points: all, closed }) => {
      const points = all.filter((p, i) => !i || Math.hypot(p[0] - all[i - 1][0], p[1] - all[i - 1][1]) > 1e-6);
      if (closed && points.length > 2 && Math.hypot(points[0][0] - points.at(-1)[0], points[0][1] - points.at(-1)[1]) < 1e-6) points.pop();
      const n = points.length;
      if (n < 2) return [];
      const side = (sign) => points.map((p, i) => {
        const a = points[closed ? (i + n - 1) % n : Math.max(0, i - 1)], b = points[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
        const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return [p[0] - (sign * half * (b[1] - a[1])) / long, p[1] + (sign * half * (b[0] - a[0])) / long];
      });
      const ring = (list) => [["M", ...list[0]], ...list.slice(1).map((p) => ["L", ...p]), ["Z"]];
      return closed ? [...ring(side(1)), ...ring(side(-1).reverse())] : ring([...side(1), ...side(-1).reverse()]);
    });
    return d.length ? [{ fill: shape.fill, d }] : [];
  });
}

const pictures = new Map();
const streams = { ops: [], endX: [], endY: [], controlX: [], controlY: [], colors: [], shapes: [] };

function pack(id) {
  if (pictures.has(id)) return pictures.get(id).index;
  const [set, name] = id.split(":");
  const icon = icons[set]?.[name];
  if (!icon) throw new Error(`${id} is not in its set.`);
  const author = set === "g" ? authors.get(name) : undefined;
  if (set === "g" && !author) throw new Error(`${id} has no known author.`);
  const areas = flatten(icon.body).map((shape) => (/-light(?:-skin-tone)?$/.test(id) ? { ...shape, fill: skinOf(shape.fill) } : shape));
  const fine = grid(filled(areas));
  const { w, h, shapes } = simplify(fine, SIZE, 2.5, 10);
  const scale = (fine.k * SIZE) / 255;
  // Shapes that one movement moves while the others stand still: movement, kind, place of the joint, amount, first shape, number.
  const parts = [...new Set(shapes.flatMap((shape) => shape.part ?? []))].map((part) => {
    const [on, how, px, py, by] = part.split(" "), first = shapes.findIndex((shape) => shape.part === part);
    const far = how === "rise" || how === "drop" ? by * scale : by;
    return [on, how, Math.round((px - fine.x0) * scale), Math.round((py - fine.y0) * scale), Math.round(far), first, shapes.filter((shape) => shape.part === part).length].join(",");
  }).join(";");
  if (parts && left.has(id)) throw new Error(`${id} is mirrored and has moving parts.`);
  const flip = left.has(id);
  const x = (value) => Math.max(0, Math.min(w, flip ? w - value : value)), y = (value) => Math.max(0, Math.min(h, value));
  const mono = shapes.every((shape) => shape.fill === "ink");
  let px = 0, py = 0;
  for (const shape of shapes) {
    if (!mono) streams.colors.push(...shape.fill.map((value) => Math.round(value / 17)));
    for (const [op, ...v] of shape.d) {
      streams.ops.push("ZMLC".indexOf(op));
      if (op === "Z") continue;
      const ex = x(v.at(-2)), ey = y(v.at(-1));
      if (op === "C") {
        streams.controlX.push((x(v[0]) - px) & 255, (ex - x(v[2])) & 255);
        streams.controlY.push((y(v[1]) - py) & 255, (ey - y(v[3])) & 255);
      }
      streams.endX.push((ex - px) & 255);
      streams.endY.push((ey - py) & 255);
      px = ex; py = ey;
    }
    streams.ops.push(4);
  }
  streams.shapes.push(shapes.length);
  const entry = { index: pictures.size, text: [id, w, h, mono ? natural.get(name) ?? "f" : "", shapes.some((shape) => shape.evenodd) ? 1 : 0, author ?? "", heads.has(id) ? 1 : "", parts].join("|").replace(/\|+$/, "") };
  pictures.set(id, entry);
  return entry.index;
}

const subjects = [];
const known = new Set();
for (const line of read("names.txt").split("\n")) {
  if (!line || line.startsWith("#")) continue;
  const [names, versions] = line.split(" = ");
  for (const name of names.split(", ")) {
    if (known.has(name)) throw new Error(`${name} stands twice.`);
    known.add(name);
  }
  const words = new Set();
  const list = versions.split("; ").map((text) => {
    const at = text.lastIndexOf(" ");
    const word = at < 0 ? "" : text.slice(0, at);
    if (words.has(word)) throw new Error(`${names}: "${word}" stands twice.`);
    if (word.includes(":")) throw new Error(`${names}: a ";" is missing in "${text}".`);
    words.add(word);
    return `${word}:${pack(text.slice(at + 1))}`;
  });
  if (!words.has("") || list.length > 6) throw new Error(`${names}: one default and at most 5 versions.`);
  subjects.push(`${names.replace(/, /g, ",")}|${list.join(",")}`);
}

const columns = Object.entries(streams);
const header = Buffer.from(JSON.stringify({
  size: SIZE, sources, pictures: [...pictures.values()].map((entry) => entry.text), subjects,
  columns: columns.map(([name, values]) => [name, values.length]),
}));
const length = Buffer.alloc(4);
length.writeUInt32LE(header.length);
const raw = Buffer.concat([length, header, ...columns.map(([, values]) => Buffer.from(values))]);
const options = { params: { [constants.BROTLI_PARAM_LGWIN]: 22, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } };
const packed = brotliCompressSync(raw, options);
fs.writeFileSync(path.join(here, "../../data/graphics/pictures.bin"), packed);
const bySet = Object.fromEntries(Object.keys(sources).map((key) => [key, [...pictures.keys()].filter((id) => id.startsWith(key)).length]));
console.log(JSON.stringify({ subjects: subjects.length, names: known.size, pictures: pictures.size, bySet, raw: raw.length, packed: packed.length, header: brotliCompressSync(header).length }));
console.log(JSON.stringify(packSprites()));
console.log(JSON.stringify(packTiles()));
