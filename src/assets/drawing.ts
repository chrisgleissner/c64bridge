// The drawing that a caller writes itself: SVG, or text with one character per pixel. Every drawing operation of
// c64_graphics takes its source from here, and its small preview picture is made here.
import path from "node:path";
import { readHostFile } from "../hostPaths.js";
import { ToolValidationError } from "../tools/errors.js";
import { VIC_PALETTE } from "../vicBitmap.js";
import { encodeIndexedPng } from "./framePng.js";
import { TRANSPARENT, rgbaToIndexed, type IndexedImage } from "./model.js";

const MAX_TEXT_BYTES = 256 * 1024;
export const MAX_CELLS = 256;
/** Largest side of an SVG that is drawn at its own size, for sheets. */
const MAX_SHEET_SIDE = 1024;

export interface Drawing {
  readonly svg?: string;
  readonly pixels?: string;
  /** A picture file other than SVG and pixel text. */
  readonly image?: string;
  /** The file that was read, whatever it holds. */
  readonly path?: string;
}

/**
 * The one source of a call, of `svg`, `pixels` and the path argument; a `.svg` or `.txt` file of the path argument is
 * read as such. Undefined when there is none and `optional` allows that.
 */
export async function pickDrawing(
  args: { readonly svg?: string; readonly pixels?: string; readonly path?: string }, argument: "inputPath" | "imagePath", optional = false,
): Promise<Drawing | undefined> {
  const given = [args.path !== undefined && argument, args.svg !== undefined && "svg", args.pixels !== undefined && "pixels"].filter(Boolean);
  if (given.length !== 1 && !(given.length === 0 && optional)) {
    throw new ToolValidationError(`Give exactly one of ${argument} (a file), svg and pixels${given.length ? `, not ${given.join(" and ")}` : ""}.`, { path: `$.${given[1] ?? argument}` });
  }
  if (args.svg !== undefined) return { svg: args.svg };
  if (args.pixels !== undefined) return { pixels: args.pixels };
  if (args.path === undefined) return undefined;
  const extension = path.extname(args.path).toLowerCase();
  if (extension !== ".txt" && extension !== ".svg") return { image: args.path, path: args.path };
  const text = (await readHostFile(args.path, { maxBytes: 1024 * 1024 })).toString("utf8");
  return extension === ".svg" ? { svg: text, path: args.path } : { pixels: text, path: args.path };
}

export interface Block {
  /** The heading line "name:" without the colon. */
  readonly name?: string;
  readonly width: number;
  readonly height: number;
  /** Colour indexes, -1 for ".". */
  readonly data: Int8Array;
}

export interface PixelLayout {
  /** Characters of one row; without it the longest row of the block. */
  readonly width?: number;
  readonly height?: number;
  readonly mirror?: string;
  readonly maxWidth?: number;
  readonly maxHeight?: number;
}

/**
 * Rows of 0-9, a-f (the colours) and "." (transparent or paper). An empty line or a heading "name:" starts the next
 * cell. Missing characters at the end of a row and missing rows are transparent. With mirror "x" a row is the left half.
 */
export function parsePixels(text: string, layout: PixelLayout = {}): Block[] {
  if (text.length > MAX_TEXT_BYTES) throw new ToolValidationError(`pixels has ${text.length} characters; the limit is ${MAX_TEXT_BYTES}.`, { path: "$.pixels" });
  if (layout.mirror !== undefined && layout.mirror !== "x") throw new ToolValidationError('mirror can only be "x".', { path: "$.mirror" });
  const halves = layout.mirror === "x" ? 2 : 1;
  const found: Array<{ name?: string; rows: Array<{ row: string; line: number }> }> = [];
  let current: (typeof found)[number] | undefined;
  text.split("\n").forEach((raw, index) => {
    const row = raw.trim();
    const line = index + 1;
    const heading = /^(.+):$/.exec(row);
    if (row === "") {
      if (current?.rows.length) current = undefined;
    } else if (heading) {
      if (current && !current.rows.length) throw new ToolValidationError(`pixels line ${line}: the cell "${current.name}:" above has no rows.`, { path: "$.pixels" });
      current = { name: heading[1]!, rows: [] };
      found.push(current);
    } else {
      const bad = row.search(/[^0-9a-f.]/i);
      if (!current) found.push(current = { rows: [] });
      if (bad >= 0) {
        throw new ToolValidationError(`pixels line ${line}, column ${bad + 1} (row ${current.rows.length + 1} of cell ${found.length}): "${row[bad]}" is not 0-9, a-f or ".".`, { path: "$.pixels" });
      }
      current.rows.push({ row, line });
    }
  });
  if (!found.length || found.some((cell) => !cell.rows.length)) throw new ToolValidationError("pixels has no rows of pixels, or a heading without rows.", { path: "$.pixels" });
  if (found.length > MAX_CELLS) throw new ToolValidationError(`pixels has ${found.length} cells; the limit is ${MAX_CELLS}.`, { path: "$.pixels" });

  return found.map(({ name, rows }, cell) => {
    const width = layout.width ?? Math.max(...rows.map(({ row }) => row.length)) * halves;
    const height = layout.height ?? rows.length;
    if (width > (layout.maxWidth ?? width) || height > (layout.maxHeight ?? height)) {
      throw new ToolValidationError(`pixels is ${width} x ${height}; the largest picture is ${layout.maxWidth} x ${layout.maxHeight}.`, { path: "$.pixels" });
    }
    const limit = width / halves;
    if (rows.length > height) throw new ToolValidationError(`pixels line ${rows[height]!.line}: cell ${cell + 1} has ${rows.length} rows; a cell has ${height}.`, { path: "$.pixels" });
    const data = new Int8Array(width * height).fill(TRANSPARENT);
    rows.forEach(({ row, line }, y) => {
      if (row.length > limit) {
        throw new ToolValidationError(`pixels line ${line}: row ${y + 1} of cell ${cell + 1} has ${row.length} characters; ${halves === 2 ? `with mirror a row has at most ${limit}` : `a row has at most ${limit}`}.`, { path: "$.pixels" });
      }
      [...row].forEach((character, x) => {
        const color = character === "." ? TRANSPARENT : parseInt(character, 16);
        data[y * width + x] = color;
        if (halves === 2) data[y * width + width - 1 - x] = color;
      });
    });
    return { ...(name !== undefined ? { name } : {}), width, height, data };
  });
}

/** The cells side by side, in order; `scaleX` 2 makes each character a multicolor pixel. */
export function sheetOf(blocks: readonly Block[], scaleX = 1): IndexedImage {
  const cellWidth = blocks[0]!.width * scaleX;
  const height = blocks[0]!.height;
  const width = cellWidth * blocks.length;
  const pixels = new Int8Array(width * height);
  blocks.forEach((block, i) => {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < cellWidth; x += 1) pixels[y * width + i * cellWidth + x] = block.data[y * block.width + Math.floor(x / scaleX)]!;
    }
  });
  return { width, height, pixels };
}

/** An SVG sheet at its own size, without antialiasing, so that its colours stay colours of the C64. */
export async function svgSheet(svg: string): Promise<IndexedImage & { readonly warnings: readonly string[] }> {
  const { rasteriseSvg } = await import("../svgPicture.js");
  const raster = await rasteriseSvg(svg, { natural: MAX_SHEET_SIDE, preserveAspect: true });
  return { ...rgbaToIndexed(raster.width, raster.height, raster.data), warnings: raster.warnings };
}

/** Widest preview picture, and the most that a pixel is enlarged. */
const PREVIEW_WIDTH = 400;
const MAX_SCALE = 8;

/**
 * Cells of a sheet in rows, one line of another colour between them, each pixel enlarged by a whole factor.
 * Transparent pixels show `paper`, or a grey that the cells do not use.
 */
export async function previewCells(cells: readonly Int8Array[], cellWidth: number, cellHeight: number, options: { paper?: number; columns?: number } = {}): Promise<{ type: "image"; data: string; mimeType: "image/png" }> {
  const used = new Set<number>(cells.flatMap((cell) => [...new Set(cell)]));
  if (options.paper !== undefined) used.add(options.paper);
  const free = [11, 12, 15, 6, 9, 2, 0, 1].filter((color) => !used.has(color));
  const paper = options.paper ?? free.shift() ?? 11;
  const line = free[0] ?? 12;
  // Rows short enough that the pixels can be doubled at least.
  const columns = Math.max(1, Math.min(cells.length, options.columns ?? Math.floor(PREVIEW_WIDTH / 2 / (cellWidth + 1))));
  const width = columns * (cellWidth + 1) - 1;
  const height = Math.ceil(cells.length / columns) * (cellHeight + 1) - 1;
  const pixels = new Uint8Array(width * height).fill(line);
  cells.forEach((cell, i) => {
    const left = (i % columns) * (cellWidth + 1);
    const top = Math.floor(i / columns) * (cellHeight + 1);
    for (let y = 0; y < cellHeight; y += 1) {
      for (let x = 0; x < cellWidth; x += 1) {
        const color = cell[y * cellWidth + x]!;
        pixels[(top + y) * width + left + x] = color === TRANSPARENT ? paper : color;
      }
    }
  });
  const scale = Math.max(1, Math.min(MAX_SCALE, Math.floor(PREVIEW_WIDTH / width)));
  const scaled = new Uint8Array(width * height * scale * scale);
  for (let y = 0; y < height * scale; y += 1) {
    for (let x = 0; x < width * scale; x += 1) scaled[y * width * scale + x] = pixels[Math.floor(y / scale) * width + Math.floor(x / scale)]!;
  }
  const png = await encodeIndexedPng(width * scale, height * scale, scaled, 9);
  return { type: "image", data: png.toString("base64"), mimeType: "image/png" };
}

/** The cells of an image in reading order. */
export function cellsOf(image: IndexedImage, cellWidth: number, cellHeight: number): Int8Array[] {
  const cells: Int8Array[] = [];
  for (let top = 0; top + cellHeight <= image.height; top += cellHeight) {
    for (let left = 0; left + cellWidth <= image.width; left += cellWidth) {
      const cell = new Int8Array(cellWidth * cellHeight);
      for (let y = 0; y < cellHeight; y += 1) cell.set(image.pixels.subarray((top + y) * image.width + left, (top + y) * image.width + left + cellWidth), y * cellWidth);
      cells.push(cell);
    }
  }
  return cells;
}

/** RGBA of an indexed image, transparent pixels with alpha 0. */
export function rgbaOf(image: IndexedImage): Uint8Array {
  const out = new Uint8Array(image.width * image.height * 4);
  image.pixels.forEach((color, p) => {
    if (color !== TRANSPARENT) out.set([...VIC_PALETTE[color]!, 255], p * 4);
  });
  return out;
}
