// Map and screen editor files (roadmap T16): Tiled .tmx and Petmate .petmate are read into an IndexedImage.
import path from "node:path";
import zlib from "node:zlib";
import { Buffer } from "node:buffer";
import { readHostFile } from "../hostPaths.js";
import { ToolValidationError } from "../tools/errors.js";
import { getChargenGlyphs } from "../chargen.js";
import { MAX_ASSET_FILE_BYTES, MAX_ASSET_IMAGE_PIXELS, TRANSPARENT, getPixel, loadIndexedImage, type IndexedImage } from "./model.js";

const fail = (message: string, details?: Record<string, unknown>): never => {
  throw new ToolValidationError(message, { path: "$.inputPath", ...(details ? { details } : {}) });
};

function attrs(source: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const match of source.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/g)) out[match[1]!] = match[2]!;
  return out;
}

const int = (value: string | undefined, key: string, min: number, max: number): number => {
  const n = Number(value);
  if (value === undefined || !Number.isInteger(n) || n < min || n > max) fail(`Tiled attribute ${key} must be an integer from ${min} to ${max}.`);
  return n;
};

interface Tileset {
  firstgid: number;
  tileWidth: number;
  tileHeight: number;
  spacing: number;
  margin: number;
  image: IndexedImage;
  columns: number;
}

async function loadTileset(openTag: string, body: string, tmxDir: string): Promise<Tileset> {
  let a = attrs(openTag);
  const firstgid = int(a.firstgid, "firstgid", 1, 0x1fffffff);
  let inner = body;
  let baseDir = tmxDir;
  if (a.source !== undefined) {
    const tsxPath = path.join(tmxDir, a.source);
    const text = (await readHostFile(tsxPath, { maxBytes: MAX_ASSET_FILE_BYTES })).toString("utf8");
    const tag = /<tileset\b([^>]*)>/.exec(text);
    if (!tag) fail(`The tileset file ${a.source} has no tileset element.`);
    a = attrs(tag![1]!);
    inner = text;
    baseDir = path.dirname(tsxPath);
  }
  const image = /<image\b([^>]*)>/.exec(inner);
  if (!image || attrs(image[1]!).source === undefined) fail("Only tilesets that use one image are supported (no collection of images).");
  const tileWidth = int(a.tilewidth, "tilewidth", 1, 1024);
  const tileHeight = int(a.tileheight, "tileheight", 1, 1024);
  const spacing = a.spacing ? int(a.spacing, "spacing", 0, 1024) : 0;
  const margin = a.margin ? int(a.margin, "margin", 0, 1024) : 0;
  const picture = await loadIndexedImage(path.join(baseDir, attrs(image![1]!).source!));
  const columns = Math.floor((picture.width - 2 * margin + spacing) / (tileWidth + spacing));
  if (columns < 1) fail("The tileset image is narrower than one tile.");
  return { firstgid, tileWidth, tileHeight, spacing, margin, image: picture, columns };
}

function decodeLayer(dataTag: string, text: string, count: number): number[] {
  const a = attrs(dataTag);
  let values: number[];
  if (a.encoding === "csv") {
    values = text.split(",").map((v) => Number(v.trim()));
  } else if (a.encoding === "base64") {
    let raw = Buffer.from(text.replace(/\s+/g, ""), "base64");
    if (a.compression === "zlib") raw = zlib.inflateSync(raw, { maxOutputLength: count * 4 + 4 });
    else if (a.compression === "gzip") raw = zlib.gunzipSync(raw, { maxOutputLength: count * 4 + 4 });
    else if (a.compression !== undefined && a.compression !== "") fail(`Tiled layer compression "${a.compression}" is not supported (zlib, gzip and none are).`);
    if (raw.length < count * 4) fail("The layer data is shorter than the map.");
    values = Array.from({ length: count }, (_, i) => raw.readUInt32LE(i * 4));
  } else if (a.encoding === undefined) {
    values = [...text.matchAll(/<tile\b([^>]*)\/?>/g)].map((m) => Number(attrs(m[1]!).gid ?? 0));
  } else {
    return fail(`Tiled layer encoding "${a.encoding}" is not supported.`);
  }
  if (values.length < count || values.some((v) => !Number.isInteger(v) || v < 0)) fail("The layer data does not match the map size.");
  return values.slice(0, count);
}

/** Renders the visible tile layers of an orthogonal map, bottom layer first; empty cells stay transparent. */
export async function readTmx(text: string, inputPath: string): Promise<{ image: IndexedImage; warnings: string[] }> {
  const mapTag = /<map\b([^>]*)>/.exec(text);
  if (!mapTag) return fail("inputPath is not a Tiled .tmx file: it has no map element.");
  const m = attrs(mapTag[1]!);
  if (!m.version || !/^1\.\d+$/.test(m.version)) fail(`Unsupported Tiled .tmx version ${m.version === undefined ? "(none)" : m.version}; this server reads 1.x files.`, { version: m.version });
  if ((m.orientation ?? "orthogonal") !== "orthogonal") fail(`Tiled map orientation "${m.orientation}" is not supported; only orthogonal maps are imported.`);
  if (m.infinite === "1") fail("Infinite Tiled maps are not supported.");
  const width = int(m.width, "width", 1, 4096);
  const height = int(m.height, "height", 1, 4096);
  const tileWidth = int(m.tilewidth, "tilewidth", 1, 1024);
  const tileHeight = int(m.tileheight, "tileheight", 1, 1024);
  if (width * tileWidth > MAX_ASSET_IMAGE_PIXELS || height * tileHeight > MAX_ASSET_IMAGE_PIXELS) {
    fail(`The map is ${width * tileWidth} x ${height * tileHeight} pixels; the limit is ${MAX_ASSET_IMAGE_PIXELS} in each direction.`);
  }
  const dir = path.dirname(inputPath);
  const tilesets: Tileset[] = [];
  for (const match of text.matchAll(/<tileset\b([^>]*?)(?:\/>|>([\s\S]*?)<\/tileset>)/g)) {
    tilesets.push(await loadTileset(match[1]!, match[2] ?? "", dir));
  }
  if (tilesets.length === 0) fail("The map has no tileset.");
  tilesets.sort((x, y) => y.firstgid - x.firstgid);
  const pixels = new Int8Array(width * tileWidth * height * tileHeight).fill(TRANSPARENT);
  const image: IndexedImage = { width: width * tileWidth, height: height * tileHeight, pixels };
  const warnings: string[] = [];
  let layers = 0;
  for (const match of text.matchAll(/<layer\b([^>]*)>([\s\S]*?)<\/layer>/g)) {
    if (attrs(match[1]!).visible === "0") continue;
    const data = /<data\b([^>]*)>([\s\S]*?)<\/data>/.exec(match[2]!);
    if (!data) continue;
    layers += 1;
    const gids = decodeLayer(data[1]!, data[2]!, width * height);
    gids.forEach((raw, cell) => {
      const gid = raw & 0x1fffffff;
      if (gid === 0) return;
      if (raw & 0x20000000) fail("The map uses diagonally flipped tiles, which are not supported.");
      const set = tilesets.find((s) => gid >= s.firstgid);
      if (!set) return fail(`Tile ${gid} belongs to no tileset.`);
      const local = gid - set!.firstgid;
      const sx = set!.margin + (local % set!.columns) * (set!.tileWidth + set!.spacing);
      const sy = set!.margin + Math.floor(local / set!.columns) * (set!.tileHeight + set!.spacing);
      const dx = (cell % width) * tileWidth;
      const dy = Math.floor(cell / width) * tileHeight;
      for (let y = 0; y < Math.min(tileHeight, set!.tileHeight); y += 1) {
        for (let x = 0; x < Math.min(tileWidth, set!.tileWidth); x += 1) {
          const sxx = raw & 0x80000000 ? set!.tileWidth - 1 - x : x;
          const syy = raw & 0x40000000 ? set!.tileHeight - 1 - y : y;
          const color = getPixel(set!.image, sx + sxx, sy + syy);
          if (color !== TRANSPARENT) pixels[(dy + y) * image.width + dx + x] = color;
        }
      }
    });
  }
  if (layers === 0) fail("The map has no visible tile layer.");
  if (layers > 1) warnings.push(`${layers} tile layers were drawn on top of each other.`);
  return { image, warnings };
}

export const PETMATE_VERSIONS = [1, 2, 3];

/** Renders the first screen of a Petmate workspace with the upper case character set. */
export function readPetmate(text: string): { image: IndexedImage; warnings: string[] } {
  let doc: any;
  try {
    doc = JSON.parse(text);
  } catch (error) {
    return fail(`inputPath is not a Petmate file: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (doc === null || typeof doc !== "object" || !Array.isArray(doc.framebufs)) fail("inputPath is not a Petmate file: it has no framebufs.");
  if (!PETMATE_VERSIONS.includes(doc.version)) fail(`Unsupported Petmate workspace version ${JSON.stringify(doc.version)}; this server reads versions ${PETMATE_VERSIONS.join(", ")}.`, { version: doc.version });
  const screens: number[] = Array.isArray(doc.screens) && doc.screens.length > 0 ? doc.screens : doc.framebufs.map((_: unknown, i: number) => i);
  const fb = doc.framebufs[screens[0]!];
  if (!fb) fail("The first screen of the workspace is missing.");
  const columns = fb.width;
  const rows = fb.height;
  if (!Number.isInteger(columns) || !Number.isInteger(rows) || columns < 1 || rows < 1 || columns > 512 || rows > 512 || !Array.isArray(fb.framebuf) || fb.framebuf.length !== rows) {
    fail("The Petmate screen size does not match its cell data.");
  }
  const charset = fb.charset ?? "upper";
  if (charset !== "upper") fail(`Petmate character set "${charset}" is not supported; only "upper" is imported.`);
  const background = fb.backgroundColor;
  if (!Number.isInteger(background) || background < 0 || background > 15) fail("The Petmate background colour must be 0 to 15.");
  const glyphs = new Map<number, Uint8Array>();
  for (const glyph of getChargenGlyphs()) if (!glyphs.has(glyph.screenCode)) glyphs.set(glyph.screenCode, glyph.bitmap);
  const width = columns * 8;
  const pixels = new Int8Array(width * rows * 8);
  fb.framebuf.forEach((row: any, y: number) => {
    if (!Array.isArray(row) || row.length !== columns) fail("The Petmate screen size does not match its cell data.");
    row.forEach((cell: any, x: number) => {
      const code = cell?.code;
      const color = cell?.color;
      if (!Number.isInteger(code) || code < 0 || code > 255 || !Number.isInteger(color) || color < 0 || color > 15) fail(`Petmate cell (${x}, ${y}) has an invalid code or colour.`);
      const base = glyphs.get(code) ?? (code >= 128 && glyphs.get(code - 128) ? glyphs.get(code - 128)!.map((b) => b ^ 0xff) : new Uint8Array(8));
      for (let r = 0; r < 8; r += 1) {
        for (let b = 0; b < 8; b += 1) pixels[(y * 8 + r) * width + x * 8 + b] = base[r]! & (0x80 >> b) ? color : background;
      }
    });
  });
  const warnings = screens.length > 1 ? [`The workspace has ${screens.length} screens; only the first is imported.`] : [];
  return { image: { width, height: rows * 8, pixels }, warnings };
}
