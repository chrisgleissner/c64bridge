// The drawing that a caller writes itself: SVG, or text with one character per pixel. Every drawing operation of
// c64_graphics takes its source from here, and its small preview picture is made here.
import { Buffer } from "node:buffer";
import path from "node:path";
import { MAX_STEPS, parseSequence, stepsOf, type Sequence } from "./playback.js";
import { readHostFile } from "../hostPaths.js";
import { ToolValidationError } from "../tools/errors.js";
import { VIC_PALETTE } from "../vicBitmap.js";
import { encodeIndexedPng } from "./framePng.js";
import type { Missing, Named, PictureItem } from "./pictures.js";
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
  /** svg that is names: the pictures, one for each cell. On a screen operation `svg` is set as well. */
  readonly names?: readonly PictureItem[];
  /** Markup with named pictures as it was written; `svg` has them drawn out. */
  readonly placed?: string;
  /** The named pictures of the drawing, for the answer. */
  readonly pictures?: readonly Named[];
  /** Names of the list that nothing has. */
  readonly missing?: readonly Missing[];
  /** Text of the list that was read as a description or an order, not as a name. */
  readonly ignored?: readonly string[];
  /** The file that was read, whatever it holds. */
  readonly path?: string;
}

/** svg as the caller wrote it: names, markup that places named pictures, or markup. The pack is read only for names. */
async function named(svg: string, argument: "inputPath" | "imagePath", tiles: boolean): Promise<Drawing> {
  const outside = svg.replace(/<!--[\s\S]*?-->/g, "").replace(/<([a-z][\w:-]*)\b[\s\S]*<\/\1\s*>|<[^>]*>/gi, "");
  if (!/[a-z]/i.test(outside) && !/<(?:\w+:)?use\b/.test(svg) && !/<\/svg\s*>[\s,;]*<svg\b/i.test(svg)) return { svg };
  const { expandPictures, isPictureList, readPictureList, screenSvg, usesPictures } = await import("./pictures.js");
  if (isPictureList(svg)) {
    const { items: names, missing, ignored } = readPictureList(svg, { tiles });
    const pictures = names.flatMap((item): Named[] => (item.markup === undefined ? [item] : expandPictures(item.markup).items));
    return { names, pictures, ...(missing.length ? { missing } : {}), ...(ignored.length ? { ignored } : {}), ...(argument === "imagePath" ? { svg: screenSvg(names) } : {}) };
  }
  if (!usesPictures(svg)) return { svg };
  const { svg: drawn, items } = expandPictures(svg);
  return { svg: drawn, placed: svg, pictures: items };
}

/**
 * The one source of a call, of `svg`, `pixels` and the path argument; a `.svg` or `.txt` file of the path argument is
 * read as such. Undefined when there is none and `optional` allows that.
 */
export async function pickDrawing(
  args: { readonly svg?: string; readonly pixels?: string; readonly path?: string }, argument: "inputPath" | "imagePath", optional = false, tiles = false,
): Promise<Drawing | undefined> {
  // Some clients send an empty text for an argument that they do not use.
  const sources = [args.path, args.svg, args.pixels].filter((value) => value !== undefined);
  if (sources.length > 1 && sources.some((value) => value !== "")) args = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== ""));
  const given = [args.path !== undefined && argument, args.svg !== undefined && "svg", args.pixels !== undefined && "pixels"].filter(Boolean);
  if (given.length !== 1 && !(given.length === 0 && optional)) {
    throw new ToolValidationError(`Give exactly one of ${argument} (a file), svg and pixels${given.length ? `, not ${given.join(" and ")}` : ""}.`, { path: `$.${given[1] ?? argument}` });
  }
  // Some clients escape the markup.
  if (args.svg !== undefined) return named(/^\s*&lt;(?:\?xml|svg)/.test(args.svg) ? args.svg.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&") : args.svg, argument, tiles);
  if (args.pixels !== undefined) return { pixels: args.pixels };
  if (args.path === undefined) return undefined;
  const extension = path.extname(args.path).toLowerCase();
  if (extension !== ".txt" && extension !== ".svg") return { image: args.path, path: args.path };
  const text = (await readHostFile(args.path, { maxBytes: 1024 * 1024 })).toString("utf8");
  return extension === ".svg" ? { ...await named(text, argument, tiles), path: args.path } : { pixels: text, path: args.path };
}

export interface Block {
  /** The heading line "name:" without the colon. */
  readonly name?: string;
  readonly width: number;
  readonly height: number;
  /** Colour indexes, -1 for ".". */
  readonly data: Int8Array;
}

export type Animation = Sequence;

export interface Sheet {
  /** Names the rows that were cut. */
  readonly cut?: string;
  readonly blocks: Block[];
  readonly animations: Animation[];
}

export interface PixelLayout {
  /** Cut rows that are one or two characters too long, and report them in `cut`. Clients miscount, and a refusal costs the whole drawing again. */
  readonly cutLongRows?: boolean;
  /** Characters of one row; without it the longest row of the block. */
  readonly width?: number;
  readonly height?: number;
  readonly mirror?: string;
  readonly maxWidth?: number;
  readonly maxHeight?: number;
  /** Put a drawing that is smaller than the cell in its middle, by the same offset in every cell. */
  readonly center?: boolean;
}

const ROLLS: Readonly<Record<string, readonly [number, number]>> = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };

const fail = (message: string): never => { throw new ToolValidationError(message, { path: "$.pixels" }); };

/** A cell changed by the words of "name = base words:": flip, flipy, left, right, up, down (with wrap-around), swap. */
function derive(base: Block, words: readonly string[], line: number): Int8Array {
  const { width, height } = base;
  let data: Int8Array = Int8Array.from(base.data);
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!;
    const from = data;
    const moved = (map: (x: number, y: number) => readonly [number, number]): Int8Array => Int8Array.from({ length: width * height }, (_, p) => {
      const [x, y] = map(p % width, Math.floor(p / width));
      return from[(((y % height) + height) % height) * width + (((x % width) + width) % width)]!;
    });
    const roll = ROLLS[word];
    if (word === "flip") data = moved((x, y) => [width - 1 - x, y]);
    else if (word === "flipy") data = moved((x, y) => [x, height - 1 - y]);
    else if (roll && /^\d+$/.test(words[i + 1] ?? "")) {
      const by = Number(words[i += 1]);
      data = moved((x, y) => [x - roll[0] * by, y - roll[1] * by]);
    } else if (word === "swap" && /^[0-9a-f]$/i.test(words[i + 1] ?? "") && /^[0-9a-f]$/i.test(words[i + 2] ?? "")) {
      const a = parseInt(words[i += 1]!, 16);
      const b = parseInt(words[i += 1]!, 16);
      data = from.map((color) => (color === a ? b : color === b ? a : color));
    } else fail(`pixels line ${line}: "${word}" is not a change; write flip, flipy, left N, right N, up N, down N or swap A B.`);
  }
  return data;
}

/**
 * Rows of 0-9, a-f (the colours); "." and spaces are transparent or paper. An empty line or a heading "name:" starts the
 * next cell; "name = base flip:" copies a cell and changes it, and lines "7: pixels" below replace its rows. With mirror
 * "x" a row is the left half. "anim name: a b c @6" shows cells in that order, 6 video frames each; "anim name: a left 2"
 * rolls a cell until it is itself again; "anim name: other flip" mirrors another animation.
 */
export function parseSheet(text: string, layout: PixelLayout = {}): Sheet {
  if (text.length > MAX_TEXT_BYTES) fail(`pixels has ${text.length} characters; the limit is ${MAX_TEXT_BYTES}.`);
  if (layout.mirror !== undefined && layout.mirror !== "x") throw new ToolValidationError('mirror can only be "x".', { path: "$.mirror" });
  const halves = layout.mirror === "x" ? 2 : 1;
  interface Row { row: string; line: number; at?: number }
  interface Found { name?: string; base?: string; words: string[]; line: number; rows: Row[] }
  const found: Found[] = [];
  const animLines: Array<{ name: string; words: string[]; line: number }> = [];
  let current: Found | undefined;
  const lines = text.split("\n").map((raw) => (/^\s*```/.test(raw) ? "" : raw.replace(/\s+$/, "")));
  // Spaces are paper, so only the indentation that all rows share is dropped.
  const indent = Math.min(...lines.filter(Boolean).map((line) => line.length - line.trimStart().length), Infinity);
  lines.forEach((raw, index) => {
    const line = index + 1;
    const row = raw.slice(indent);
    // A rate shows that a line is a sequence, also without the word anim; no row of pixels has one.
    const anim = /^\s*anim\s+([A-Za-z]\w*)\s*:(.+)$/.exec(row) ?? /^\s*([A-Za-z]\w*)\s*:(.*@\d.*)$/.exec(row);
    const replaced = /^\s*(\d+)\s*:\s*([0-9a-f. ]+)$/i.exec(row);
    const heading = /^\s*(.+?):$/.exec(row);
    if (row === "") {
      if (current && (current.rows.length || current.base !== undefined)) current = undefined;
    } else if (anim) {
      // Several sequences may stand in one line: "walk: a b @8fps; left: walk flip".
      for (const part of row.replace(/^\s*anim\s+/, "").split(";").map((text) => text.trim()).filter(Boolean)) {
        const [, name, words] = /^(?:anim\s+)?([A-Za-z]\w*)\s*:(.+)$/.exec(part) ?? fail(`pixels line ${line}: "${part}" is not "name: pictures @rate".`);
        animLines.push({ name: name!, words: words!.trim().split(/[\s,]+/), line });
      }
      current = undefined;
    } else if (replaced && current?.base !== undefined) {
      current.rows.push({ row: replaced[2]!, line, at: Number(replaced[1]) - 1 });
    } else if (heading) {
      if (current && !current.rows.length && current.base === undefined) fail(`pixels line ${line}: the cell "${current.name}:" above has no rows.`);
      const derived = /^(\S+)\s*=\s*(\S+)\s*(.*)$/.exec(heading[1]!);
      current = derived
        ? { name: derived[1]!, base: derived[2]!, words: derived[3]!.split(/\s+/).filter(Boolean), line, rows: [] }
        : { name: heading[1]!, words: [], line, rows: [] };
      found.push(current);
    } else {
      const bad = row.search(/[^0-9a-f. ]/i);
      if (!current) found.push(current = { words: [], line, rows: [] });
      if (bad >= 0) fail(`pixels line ${line}, column ${bad + 1} (row ${current.rows.length + 1} of cell ${found.length}): "${row[bad]}" is not 0-9, a-f or ".".`);
      current.rows.push({ row, line });
    }
  });
  if (!found.length || found.some((cell) => !cell.rows.length && cell.base === undefined)) fail("pixels has no rows of pixels, or a heading without rows.");
  if (found.length > MAX_CELLS) fail(`pixels has ${found.length} cells; the limit is ${MAX_CELLS}.`);

  const cut: string[] = [];
  if (layout.cutLongRows && layout.width !== undefined) {
    const limit = layout.width / halves;
    for (const row of found.flatMap((cell) => cell.rows)) {
      const { length } = row.row.replace(/[. ]+$/, "");
      if (length <= limit || length > limit + 2) continue;
      cut.push(`line ${row.line} has ${length} characters`);
      row.row = row.row.slice(0, limit);
    }
  }
  // Trailing paper beyond the cell does no harm, so it counts neither as width nor as height.
  const drawn = found.filter((cell) => cell.base === undefined).map((cell) => {
    const rows = [...cell.rows];
    while (layout.height !== undefined && rows.length > layout.height && /^[. ]*$/.test(rows[rows.length - 1]!.row)) rows.pop();
    const longest = Math.max(...rows.map(({ row }) => row.length));
    return { cell, rows, longest: layout.width === undefined ? longest : Math.min(longest, Math.max(layout.width / halves, ...rows.map(({ row }) => row.replace(/[. ]+$/, "").length))) };
  });
  // One offset for all cells, so that frames of an animation stay in place against each other.
  const spare = (size: number | undefined, used: number): number => (layout.center && size !== undefined ? Math.max(0, Math.floor((size - used) / 2)) : 0);
  const left = halves === 2 || !drawn.length ? 0 : spare(layout.width, Math.max(...drawn.map((entry) => entry.longest)));
  const top = drawn.length ? spare(layout.height, Math.max(...drawn.map((entry) => entry.rows.length))) : 0;
  // With mirror a short row is the left part of the left half; centred, it keeps its place against the other rows.
  const inner = halves === 2 && layout.center && layout.width !== undefined && drawn.length ? Math.max(0, layout.width / 2 - Math.max(...drawn.map((entry) => entry.longest))) : 0;

  const blocks: Block[] = [];
  const byName = (name: string, line: number): number => {
    const index = /^\d+$/.test(name) && !blocks.some((block) => block.name === name) ? Number(name) - 1 : blocks.findIndex((block) => block.name === name);
    return blocks[index] ? index : fail(`pixels line ${line}: there is no cell "${name}" above.`);
  };
  const paint = (data: Int8Array, width: number, y: number, row: string, line: number, cell: number, x0: number): void => {
    const limit = width / halves;
    const content = row.replace(/[. ]+$/, "");
    if (content.length + x0 > limit) fail(`pixels line ${line}: row ${y + 1} of cell ${cell} has ${content.length} characters; ${halves === 2 ? "with mirror " : ""}a row has at most ${limit}.`);
    for (let x = 0; x < limit; x += 1) {
      const character = x >= x0 ? row[x - x0] : undefined;
      const color = character === undefined || character === "." || character === " " ? TRANSPARENT : parseInt(character, 16);
      data[y * width + x] = color;
      if (halves === 2) data[y * width + width - 1 - x] = color;
    }
  };
  let next = 0;
  found.forEach((cell, number) => {
    if (cell.base !== undefined) {
      const base = blocks[byName(cell.base, cell.line)]!;
      const data = derive(base, cell.words, cell.line);
      for (const { row, line, at } of cell.rows) {
        const y = at! + top;
        // Paper below the last row does no harm, as in a cell that is drawn.
        if (y >= base.height && /^[. ]*$/.test(row)) continue;
        if (at! < 0 || y >= base.height) fail(`pixels line ${line}: there is no row ${at! + 1}.`);
        paint(data, base.width, y, row, line, number + 1, halves === 2 ? inner : left);
      }
      blocks.push({ ...(cell.name !== undefined ? { name: cell.name } : {}), width: base.width, height: base.height, data });
      return;
    }
    const { rows, longest } = drawn[next++]!;
    const width = layout.width ?? longest * halves;
    const height = layout.height ?? rows.length;
    if (width > (layout.maxWidth ?? width) || height > (layout.maxHeight ?? height)) fail(`pixels is ${width} x ${height}; the largest picture is ${layout.maxWidth} x ${layout.maxHeight}.`);
    if (rows.length > height) fail(`pixels line ${rows[height]!.line}: cell ${number + 1} has ${rows.length} rows; a cell has ${height}.`);
    const data = new Int8Array(width * height).fill(TRANSPARENT);
    rows.forEach(({ row, line }, y) => paint(data, width, y + top, row, line, number + 1, halves === 2 ? inner : left));
    blocks.push({ ...(cell.name !== undefined ? { name: cell.name } : {}), width, height, data });
  });

  const animations: Animation[] = [];
  const same = (data: Int8Array): number => blocks.findIndex((block) => Buffer.compare(Buffer.from(block.data.buffer), Buffer.from(data.buffer)) === 0);
  const frameOf = (base: Block, data: Int8Array): number => {
    const known = same(data);
    if (known >= 0) return known;
    if (blocks.length >= MAX_CELLS) fail(`pixels gives more than ${MAX_CELLS} cells.`);
    return blocks.push({ width: base.width, height: base.height, data }) - 1;
  };
  for (const { name, words: written, line } of animLines) {
    let parsed: ReturnType<typeof parseSequence>;
    try { parsed = parseSequence(written); }
    catch (error) { return fail(`pixels line ${line}: ${(error as Error).message}.`); }
    const { refs: words } = parsed;
    let { timing, mode } = parsed;
    const other = animations.find((animation) => animation.name === words[0]);
    let frames: number[];
    if (words.length === 2 && words[1] === "flip" && other) {
      frames = other.frames.map((index) => frameOf(blocks[index]!, derive(blocks[index]!, ["flip"], line)));
      // The mirrored sequence runs as the one that it mirrors, unless it says otherwise.
      if (written.length === words.length) ({ timing, mode } = other);
    } else if (words.length === 3 && ROLLS[words[1]!]) {
      const base = blocks[byName(words[0]!, line)]!;
      const by = Number(words[2]);
      const size = ROLLS[words[1]!]![0] ? base.width : base.height;
      if (!Number.isInteger(by) || by < 1 || size % by !== 0) fail(`pixels line ${line}: ${words[1]} needs a step that divides ${size}.`);
      frames = Array.from({ length: size / by }, (_, step) => frameOf(base, derive(base, [words[1]!, String(step * by)], line)));
    } else {
      frames = words.map((word) => byName(word, line));
    }
    if (!frames.length) fail(`pixels line ${line}: the animation has no frames.`);
    if (stepsOf({ frames, mode }).length > MAX_STEPS) fail(`pixels line ${line}: the animation has more than ${MAX_STEPS} steps.`);
    animations.push({ name, frames, timing, mode });
  }
  const warning = cut.length ? { cut: `pixels: a row has at most ${layout.width! / halves} characters; cut at the right: ${cut.slice(0, 4).join(", ")}${cut.length > 4 ? ` and ${cut.length - 4} more` : ""}.` } : {};
  return { blocks, animations, ...warning };
}

export const parsePixels = (text: string, layout: PixelLayout = {}): Block[] => parseSheet(text, layout).blocks;

/** With animations, cells that were drawn alike are one picture; the animations show that one. */
export function storedOnce(sheet: Sheet): Sheet {
  if (!sheet.animations.length) return sheet;
  const blocks: Block[] = [];
  const index = sheet.blocks.map((block) => {
    const known = blocks.findIndex((other) => other.width === block.width && other.height === block.height && other.data.join() === block.data.join());
    return known >= 0 ? known : blocks.push(block) - 1;
  });
  return { blocks, animations: sheet.animations.map((animation) => ({ ...animation, frames: animation.frames.map((frame) => index[frame]!) })) };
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

/** At most this many pictures of a long animation are in a preview. */
export const PREVIEW_PICTURES = 12;
/** `most` entries spread evenly over the list, from its first. */
export const evenly = <T>(list: readonly T[], most = PREVIEW_PICTURES): T[] =>
  (list.length <= most ? [...list] : Array.from({ length: most }, (_, i) => list[Math.floor((i * list.length) / most)]!));

/** Widest preview picture, and the most that a pixel is enlarged. */
const PREVIEW_WIDTH = 400;
const MAX_SCALE = 8;

export interface PreviewOptions {
  /** The colour behind the cells. */
  readonly paper?: number;
  /** Colours for the paper when it is not given, the first that no cell has. */
  readonly papers?: readonly number[];
  readonly columns?: number;
  /** Widest picture; a file can be larger than the picture of an answer. */
  readonly width?: number;
  /** Free pixels around each cell. */
  readonly space?: number;
}
/** Behind sprites: greys and blues on which a black line around them is seen. */
export const SPRITE_PAPERS = [12, 15, 14, 11, 6, 5];
/** Widest preview that is saved as a file. */
export const FILE_WIDTH = 800;

/**
 * Cells of a sheet in rows, one line of another colour between them, each pixel enlarged by a whole factor.
 * Transparent pixels show `paper`, or a grey that the cells do not use.
 */
export async function previewCells(cells: readonly Int8Array[], cellWidth: number, cellHeight: number, options: PreviewOptions = {}): Promise<{ type: "image"; data: string; mimeType: "image/png" }> {
  const used = new Set<number>(cells.flatMap((cell) => [...new Set(cell)]));
  if (options.paper !== undefined) used.add(options.paper);
  const free = [...new Set([...(options.papers ?? []), 11, 12, 15, 6, 9, 2, 0, 1])].filter((color) => !used.has(color));
  const paper = options.paper ?? free.shift() ?? 11;
  const line = free[0] ?? 12;
  // Rows short enough that the pixels can be doubled at least.
  const widest = options.width ?? PREVIEW_WIDTH, space = options.space ?? 0;
  const across = cellWidth + 2 * space + 1, down = cellHeight + 2 * space + 1;
  const columns = Math.max(1, Math.min(cells.length, options.columns ?? Math.floor(PREVIEW_WIDTH / 2 / (cellWidth + 1))));
  const width = columns * across - 1;
  const height = Math.ceil(cells.length / columns) * down - 1;
  const pixels = new Uint8Array(width * height).fill(line);
  cells.forEach((cell, i) => {
    const left = (i % columns) * across + space;
    const top = Math.floor(i / columns) * down + space;
    for (let y = -space; y < cellHeight + space; y += 1) pixels.fill(paper, (top + y) * width + left - space, (top + y) * width + left + cellWidth + space);
    for (let y = 0; y < cellHeight; y += 1) {
      for (let x = 0; x < cellWidth; x += 1) {
        const color = cell[y * cellWidth + x]!;
        pixels[(top + y) * width + left + x] = color === TRANSPARENT ? paper : color;
      }
    }
  });
  const scale = Math.max(1, Math.min(MAX_SCALE, Math.floor(widest / width)));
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
