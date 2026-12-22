// Map and screen editor files (roadmap T16): Tiled .tmx and Petmate .petmate are read into an IndexedImage.
import path from "node:path";
import zlib from "node:zlib";
import { Buffer } from "node:buffer";
import { readHostFile } from "../hostPaths.js";
import { ToolValidationError } from "../tools/errors.js";
import { getChargenGlyphs } from "../chargen.js";
import { MAX_ASSET_FILE_BYTES, MAX_ASSET_IMAGE_PIXELS, TRANSPARENT, getPixel, loadIndexedImage, type IndexedImage, type LoadedImage } from "./model.js";

const fail = (message: string, details?: Record<string, unknown>): never => {
  throw new ToolValidationError(message, { path: "$.inputPath", ...(details ? { details } : {}) });
};

export const MAX_XML_BYTES = 2 * 1024 * 1024;
export const MAX_TILESETS = 16;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodeEntities = (value: string): string => value.replace(/&(?:(amp|lt|gt|quot|apos)|#(\d{1,7})|#x([0-9a-fA-F]{1,6}));/g, (match, name, decimal, hex) => {
  if (name) return ENTITIES[name]!;
  const code = decimal ? Number(decimal) : parseInt(hex, 16);
  return code <= 0x10ffff ? String.fromCodePoint(code) : match;
});

/** Attributes of one tag, scanned with indexOf so that an unterminated quote costs no more than one pass. */
function attrs(source: string): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  while (i < source.length) {
    const eq = source.indexOf("=", i);
    if (eq < 0) break;
    const open = source.indexOf('"', eq);
    if (open < 0) break;
    const close = source.indexOf('"', open + 1);
    if (close < 0) break;
    const key = source.slice(i, eq).trim().split(/\s+/).pop() ?? "";
    if (key && source.slice(eq + 1, open).trim() === "") out[key] = decodeEntities(source.slice(open + 1, close));
    i = close + 1;
  }
  return out;
}

interface Element {
  readonly attr: string;
  readonly body: string;
}

/** Elements called `name` in document order (not nested in each other), found with indexOf. */
function elements(text: string, name: string): Element[] {
  const found: Element[] = [];
  let pos = 0;
  for (;;) {
    pos = text.indexOf(`<${name}`, pos);
    if (pos < 0) return found;
    const after = text.charAt(pos + name.length + 1);
    if (!(after === " " || after === "\t" || after === "\r" || after === "\n" || after === "/" || after === ">")) {
      pos += 1;
      continue;
    }
    const end = text.indexOf(">", pos);
    if (end < 0) return fail(`The XML has an unterminated <${name}> tag.`);
    const attr = text.slice(pos + name.length + 1, end);
    if (attr.endsWith("/")) {
      found.push({ attr, body: "" });
      pos = end + 1;
    } else {
      const close = text.indexOf(`</${name}>`, end + 1);
      if (close < 0) return fail(`The XML has no closing </${name}> tag.`);
      found.push({ attr, body: text.slice(end + 1, close) });
      pos = close + name.length + 3;
    }
  }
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
  offsetX: number;
  offsetY: number;
  /** Tiles are scaled to the map grid instead of being drawn in their own size (Tiled 1.9 and later). */
  gridSize: boolean;
}

/** Most tile pixels, all layers together, that one map may draw. */
const MAX_DRAWN_PIXELS = 256 * 1024 * 1024;

/** A drawing offset in pixels; 0 when the attribute is missing. */
const offset = (value: string | undefined, key: string): number => {
  if (value === undefined) return 0;
  const n = Number(value);
  if (!Number.isFinite(n)) fail(`Tiled attribute ${key} must be a number.`);
  return Math.round(n);
};

interface TileLayer {
  readonly attributes: Record<string, string>;
  readonly body: string;
  /** The layer or a group around it has an opacity below 1. */
  readonly faded: boolean;
  readonly offsetX: number;
  readonly offsetY: number;
}

/** The visible tile layers in drawing order. A layer inside a hidden group is hidden, and group offsets add up. */
function visibleTileLayers(text: string): TileLayer[] {
  const layers = elements(text, "layer");
  const found: TileLayer[] = [];
  const groups: Array<{ visible: boolean; faded: boolean; offsetX: number; offsetY: number }> = [{ visible: true, faded: false, offsetX: 0, offsetY: 0 }];
  let next = 0;
  const tag = /<(\/?)(layer|group)(?=[\s/>])/g;
  for (let match = tag.exec(text); match; match = tag.exec(text)) {
    const [, closing, name] = match;
    const end = text.indexOf(">", tag.lastIndex);
    if (end < 0) return fail(`The XML has an unterminated <${name}> tag.`);
    const attributeText = text.slice(tag.lastIndex, end);
    tag.lastIndex = end;
    if (closing) {
      if (name === "group" && groups.length > 1) groups.pop();
      continue;
    }
    const attributes = attrs(attributeText);
    const parent = groups[groups.length - 1]!;
    const here = {
      visible: parent.visible && attributes.visible !== "0" && Number(attributes.opacity ?? 1) > 0,
      faded: parent.faded || Number(attributes.opacity ?? 1) < 1,
      offsetX: parent.offsetX + offset(attributes.offsetx, "offsetx"),
      offsetY: parent.offsetY + offset(attributes.offsety, "offsety"),
    };
    if (name === "group") {
      if (!attributeText.endsWith("/")) groups.push(here);
      continue;
    }
    const layer = layers[next++];
    if (layer && here.visible) found.push({ attributes, body: layer.body, faded: here.faded, offsetX: here.offsetX, offsetY: here.offsetY });
  }
  return found;
}

type ImageCache = Map<string, LoadedImage>;

async function loadTileset(tag: Element, tmxDir: string, cache: ImageCache, files: Set<string>): Promise<Tileset> {
  let a = attrs(tag.attr);
  const firstgid = int(a.firstgid, "firstgid", 1, 0x1fffffff);
  let inner = tag.body;
  let baseDir = tmxDir;
  if (a.source !== undefined) {
    const tsxPath = path.join(tmxDir, a.source);
    files.add(tsxPath);
    const text = (await readHostFile(tsxPath, { maxBytes: MAX_XML_BYTES })).toString("utf8");
    const set = elements(text, "tileset")[0];
    if (!set) fail(`The tileset file ${a.source} has no tileset element.`);
    a = attrs(set!.attr);
    inner = set!.body;
    baseDir = path.dirname(tsxPath);
  }
  if (elements(inner, "tile").some((tile) => tile.body.includes("<image"))) {
    fail("Image-collection tilesets (tiles with their own image) are not supported; use a tileset that cuts one image into tiles.");
  }
  const image = elements(inner, "image")[0];
  if (!image || attrs(image.attr).source === undefined) fail("Only tilesets that use one image are supported (no collection of images).");
  const tileWidth = int(a.tilewidth, "tilewidth", 1, 1024);
  const tileHeight = int(a.tileheight, "tileheight", 1, 1024);
  const spacing = a.spacing ? int(a.spacing, "spacing", 0, 1024) : 0;
  const margin = a.margin ? int(a.margin, "margin", 0, 1024) : 0;
  const { source, trans } = attrs(image!.attr);
  // The colour that Tiled draws as transparent, "ff00ff" or "#ff00ff".
  const rgb = trans === undefined ? undefined : /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(trans)?.slice(1).map((value) => parseInt(value, 16));
  if (trans !== undefined && !rgb) fail(`Tiled attribute trans must be a colour such as ff00ff; it is "${trans}".`);
  const imagePath = path.resolve(baseDir, source!);
  const key = `${imagePath}\0${rgb ?? ""}`;
  let picture = cache.get(key);
  if (!picture) {
    picture = await loadIndexedImage(imagePath, rgb);
    cache.set(key, picture);
    files.add(imagePath);
  }
  // `columns` as Tiled wrote it; without it Tiled's own formula, which counts the margin on the left only.
  const columns = a.columns && a.columns !== "0"
    ? int(a.columns, "columns", 1, MAX_ASSET_IMAGE_PIXELS)
    : Math.floor((picture.width - margin + spacing) / (tileWidth + spacing));
  if (columns < 1) fail("The tileset image is narrower than one tile.");
  const tileOffset = attrs(elements(inner, "tileoffset")[0]?.attr ?? "");
  return {
    firstgid, tileWidth, tileHeight, spacing, margin, image: picture, columns,
    offsetX: offset(tileOffset.x, "x"), offsetY: offset(tileOffset.y, "y"), gridSize: a.tilerendersize === "grid",
  };
}

function decodeLayer(layer: string, dataTag: string, text: string, count: number): number[] {
  const a = attrs(dataTag);
  let values: number[];
  if (a.encoding === "csv") {
    values = text.split(",").map((v) => Number(v.trim()));
  } else if (a.encoding === "base64") {
    let raw = Buffer.from(text.replace(/\s+/g, ""), "base64");
    try {
      if (a.compression === "zlib") raw = zlib.inflateSync(raw, { maxOutputLength: count * 4 + 4 });
      else if (a.compression === "gzip") raw = zlib.gunzipSync(raw, { maxOutputLength: count * 4 + 4 });
    } catch (error) {
      fail(`Layer "${layer}": the ${a.compression} data is corrupt or larger than the ${count} cells of the map (${error instanceof Error ? error.message : String(error)}).`);
    }
    if (a.compression !== undefined && !["", "zlib", "gzip"].includes(a.compression)) fail(`Tiled layer compression "${a.compression}" is not supported (zlib, gzip and none are).`);
    if (raw.length < count * 4) fail(`Layer "${layer}": the data is shorter than the map.`);
    values = Array.from({ length: count }, (_, i) => raw.readUInt32LE(i * 4));
  } else if (a.encoding === undefined) {
    values = elements(text, "tile").map((tile) => Number(attrs(tile.attr).gid ?? 0));
  } else {
    return fail(`Tiled layer encoding "${a.encoding}" is not supported.`);
  }
  if (values.length < count || values.some((v) => !Number.isInteger(v) || v < 0)) fail(`Layer "${layer}": the data does not match the map size.`);
  return values.slice(0, count);
}

/**
 * Renders the visible tile layers of an orthogonal map, bottom layer first; empty cells stay transparent. `files` are
 * the tileset files and images that were read besides the map.
 */
export async function readTmx(text: string, inputPath: string): Promise<{ image: IndexedImage; warnings: string[]; files: string[] }> {
  if (text.length > MAX_XML_BYTES) fail(`The .tmx file is larger than ${MAX_XML_BYTES} bytes.`);
  const mapTag = text.indexOf("<map") >= 0 ? text.slice(text.indexOf("<map"), text.indexOf(">", text.indexOf("<map")) + 1) : "";
  if (mapTag.length < 5 || !mapTag.endsWith(">")) return fail("inputPath is not a Tiled .tmx file: it has no map element.");
  const m = attrs(mapTag);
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
  const cache: ImageCache = new Map();
  const files = new Set<string>();
  for (const tag of elements(text, "tileset")) {
    if (tilesets.length >= MAX_TILESETS) fail(`The map has more than ${MAX_TILESETS} tilesets.`);
    tilesets.push(await loadTileset(tag, dir, cache, files));
  }
  if (tilesets.length === 0) fail("The map has no tileset.");
  const warnings: string[] = [...cache].flatMap(([file, picture]) => picture.colors.warnings.map((warning) => `Tileset image ${path.basename(file.split("\0")[0]!)}: ${warning}`));
  tilesets.sort((x, y) => y.firstgid - x.firstgid);
  const pixels = new Int8Array(width * tileWidth * height * tileHeight).fill(TRANSPARENT);
  const image: IndexedImage = { width: width * tileWidth, height: height * tileHeight, pixels };
  // Tiles larger than the grid overlap their neighbours, so the drawing order of the map matters.
  const order = Array.from({ length: width * height }, (_, cell) => cell);
  const [horizontal, vertical] = (m.renderorder ?? "right-down").split("-");
  if (horizontal === "left" || vertical === "up") {
    order.sort((p, q) => {
      const rows = Math.floor(p / width) - Math.floor(q / width);
      const columns = (p % width) - (q % width);
      return (vertical === "up" ? -rows : rows) || (horizontal === "left" ? -columns : columns);
    });
  }
  let layers = 0;
  let drawn = 0;
  const visible = visibleTileLayers(text);
  if (visible.some((layer) => layer.faded)) warnings.push("Layers with an opacity below 1 are drawn opaque: a C64 picture has no mixed colours.");
  for (const layer of visible) {
    const data = elements(layer.body, "data")[0];
    if (!data) continue;
    layers += 1;
    const gids = decodeLayer(layer.attributes.name ?? String(layers), data.attr, data.body, width * height);
    for (const cell of order) {
      const raw = gids[cell]!;
      const gid = raw & 0x1fffffff;
      if (gid === 0) continue;
      if (raw & 0x20000000) fail("The map uses diagonally flipped tiles, which are not supported.");
      const set = tilesets.find((s) => gid >= s.firstgid);
      if (!set) return fail(`Tile ${gid} belongs to no tileset.`);
      if (set.gridSize && (set.tileWidth !== tileWidth || set.tileHeight !== tileHeight)) {
        fail("The map uses a tileset that is scaled to the map grid (tilerendersize \"grid\"), which is not supported.");
      }
      drawn += set.tileWidth * set.tileHeight;
      if (drawn > MAX_DRAWN_PIXELS) fail(`The layers of the map draw more than ${MAX_DRAWN_PIXELS} tile pixels.`);
      const local = gid - set.firstgid;
      const sx = set.margin + (local % set.columns) * (set.tileWidth + set.spacing);
      const sy = set.margin + Math.floor(local / set.columns) * (set.tileHeight + set.spacing);
      // Tiled anchors a tile at the bottom left of its cell; a larger tile extends to the top and right.
      const dx = (cell % width) * tileWidth + set.offsetX + layer.offsetX;
      const dy = (Math.floor(cell / width) + 1) * tileHeight - set.tileHeight + set.offsetY + layer.offsetY;
      for (let y = Math.max(0, -dy); y < Math.min(set.tileHeight, image.height - dy); y += 1) {
        for (let x = Math.max(0, -dx); x < Math.min(set.tileWidth, image.width - dx); x += 1) {
          const sxx = raw & 0x80000000 ? set.tileWidth - 1 - x : x;
          const syy = raw & 0x40000000 ? set.tileHeight - 1 - y : y;
          const color = getPixel(set.image, sx + sxx, sy + syy);
          if (color !== TRANSPARENT) pixels[(dy + y) * image.width + dx + x] = color;
        }
      }
    }
  }
  if (layers === 0) fail("The map has no visible tile layer.");
  if (layers > 1) warnings.push(`${layers} tile layers were drawn on top of each other.`);
  return { image, warnings, files: [...files] };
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
