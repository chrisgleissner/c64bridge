// c64_graphics asset converters (roadmap T3): offline operations that read an image and write game data files.
import * as fs from "node:fs";
import path from "node:path";
import { Buffer } from "node:buffer";
import { arraySchema, literalSchema, numberSchema, objectSchema, optionalSchema, booleanSchema, stringSchema, type Schema } from "./schema.js";
import { jsonResult } from "./responses.js";
import { ToolError, ToolValidationError, toolErrorResult, unknownErrorResult } from "./errors.js";
import type { ToolRunResult } from "./types.js";
import type { GroupedOperationConfig } from "./registry/utils.js";
import { loadIndexedImage, type LoadedImage } from "../assets/model.js";
import { indexedToPng, validateAssetName, writeOutputFiles, type OutputFile } from "../assets/output.js";
import { shownClashes } from "../assets/clash.js";
import { importEditorFile } from "../assets/editorImport.js";
import { writeSpd, writeSpm } from "../assets/spriteFormats.js";
import { writeCtm } from "../assets/charPad.js";
import { MAX_SPRITES, SPRITE_HEIGHT, SPRITE_STRIDE, SPRITE_WIDTH, convertSprites, figureOf, figureUse, spriteUse, spriteCells, type ConvertSpritesResult, spriteSetBin, spriteSetInclude } from "../assets/sprites.js";
import { planFigure, type FigurePlan } from "../assets/figure.js";
import { loadTileSheet } from "../assets/generatedTiles.js";
import { SPRITE_FITS, loadGenerated, readPictures, wantsGenerated } from "../assets/generatedImage.js";
import { MAX_CHARS, convertTiles, renderTileSet, type ConvertTilesResult, tileColorBin, tileDataBin, tileMapBin, tilesInclude, tilesUse, tilesPreview } from "../assets/tiles.js";
import { convertUpic, upicFile, upicInclude, upicPreview } from "../assets/upic.js";
import { DEFAULT_INTENSITY, convertLed, ledInclude, parseColor, type LedEffect } from "../assets/led.js";
import { charsetInclude, charsetPreview, convertFont, type ConvertFontResult } from "../assets/font.js";
import { animateTiles, rewriteCycles, tileAnimationInclude, tileFrameBytes, type AnimatedTiles } from "../assets/tileAnimation.js";
import { animationFaults } from "../assets/animation.js";
import { cellsOf, evenly, parsePixels, parseSheet, storedOnce, PREVIEW_PICTURES, type Animation, pickDrawing, previewCells, FILE_WIDTH, SPRITE_PAPERS, sheetOf, svgSheet, type Block, type Drawing, type PixelLayout } from "../assets/drawing.js";
import { CHAR_STYLES, buildCharset } from "../assets/charStyles.js";
import type { ClashEntry } from "../assets/clash.js";
import { TRANSPARENT, type IndexedImage } from "../assets/model.js";

const inputPath = stringSchema({ description: "Source file." });
const outputDir = stringSchema({});
const assetName = stringSchema({ description: "File and label name." });
const color = numberSchema({ integer: true });
const colorIndex = (value: readonly number[] | undefined): void => {
  if (value && value.length !== 2) throw new ToolValidationError("sharedColors needs exactly two colour indexes.", { path: "$.sharedColors" });
  if (value?.some((entry) => entry < 0 || entry > 15)) throw new ToolValidationError("sharedColors must be colour indexes 0 to 15.", { path: "$.sharedColors" });
};
/** The paper colour, a number or its digits; "transparent" only where `transparent` is set. */
function paperSchema(transparent: boolean): Schema<string> {
  const range = `background must be a colour index 0 to 15${transparent ? ' or "transparent"' : ""}.`;
  return {
    jsonSchema: { type: ["string", "integer"], description: transparent ? "0-15 or transparent." : "0-15." },
    parse: (value, path) => {
      if ((transparent && value === "transparent") || (/^\d{1,2}$/.test(String(value)) && Number(value) <= 15)) return String(value);
      throw new ToolValidationError(range, { path });
    },
  };
}
const cellLimit = (value: number | undefined, key: string, max: number): void => {
  if (value !== undefined && (value < 1 || value > max)) throw new ToolValidationError(`${key} must be 1 to ${max}.`, { path: `$.${key}` });
};

/** The arguments of a drawing that the caller writes, and of its preview; shared with the render operations. */
export const drawingProperties = {
  svg: optionalSchema(stringSchema({ description: 'Names of finished pictures that the server has, one sprite or tile each; a name is enough: "snail, angry dragon, key #7 48x42" (a word before it picks a version, #0-#f a colour); tiles also "sand, animated water, mossy brick". Or SVG source, also between names; <use href="owl" x y width height fill> places a picture in it. A sheet is drawn at its viewBox size.' })),
  pixels: optionalSchema(stringSchema({ description: 'Rows of text, one character per pixel: 0-9, a-f are the C64 colours, "." is transparent; a multicolor pixel is one character. An empty line or a line "name:" starts the next cell; short rows are filled with ".".' })),
  mirror: optionalSchema(stringSchema({ enum: ["x"], description: "Each row of pixels is the left half; the right half mirrors it." })),
  preview: optionalSchema(booleanSchema({ description: "Return a small PNG. Default: true for svg and pixels, and without outputDir." })),
};
const source = { inputPath: optionalSchema(inputPath), ...drawingProperties };
/** The rate of an svg that moves: convert_sprites and convert_tiles. */
const ANIM_SVG = 'For named pictures a movement: "walk: walk @8fps; left: walk flip"; walk, run, swim, wave, flicker, hop, bob, sway, flap, pulse, spin, turn. For an svg with <animate> elements, one picture per viewBox, or one with poses side by side: "@10fps", or as a pixels anim line "walk: @60fps pingpong".';
/** "walk@8fps" is read as "walk @8fps". */
function animSchema(description: string): Schema<string | undefined> {
  const text = stringSchema({ description });
  return optionalSchema({ jsonSchema: text.jsonSchema, parse: (value, path) => text.parse(value, path).replace(/(?<=[^\s@])@/g, " @") });
}
const anim = animSchema(ANIM_SVG);

/** Without outputDir nothing is written, and the answer says so. */
/** An argument that is called svg is filled with svg, whatever its description says about names: names have an argument of their own. */
const draw = optionalSchema(stringSchema({ description: 'Names of finished pictures that the server has, one sprite or tile each: "snail, angry dragon, key #7 48x42" (a word before it picks a version, #0-#f a colour); tiles also "sand, animated water, mossy brick". A name that is missing can be SVG source in the list.', minLength: 1 }));
/** The arguments with the names of draw in front of the shapes of svg. */
function withDraw<T extends { readonly svg?: string; readonly draw?: string }>(schema: Schema<T>): Schema<T> {
  return { jsonSchema: schema.jsonSchema, parse: (value, path) => {
    const { draw: names, ...args } = schema.parse(value, path);
    return (names === undefined ? args : { ...args, svg: args.svg === undefined ? names : `${names}, ${args.svg}` }) as T;
  } };
}
const target = { outputDir: optionalSchema(outputDir), name: optionalSchema(assetName) };
function outputTarget(args: { outputDir?: string; name?: string }, kind: string): { dir: string; name: string } | undefined {
  return args.outputDir === undefined ? undefined : { dir: args.outputDir, name: validateAssetName(args.name ?? kind) };
}

interface Source {
  readonly drawing: Drawing;
  readonly out: { dir: string; name: string } | undefined;
  readonly written: boolean;
  readonly preview: boolean;
  /** What the caller should know about the chosen pictures. */
  readonly notes: readonly string[];
}

async function readSource(args: { inputPath?: string; svg?: string; pixels?: string; anim?: string; preview?: boolean; outputDir?: string; name?: string }, kind: string, optional = false): Promise<Source & { drawing: Drawing | undefined }> {
  const picked = await pickDrawing({ path: args.inputPath, svg: args.svg, pixels: args.pixels }, "inputPath", optional, kind === "tiles");
  // What walks needs a body: the version of a name that has one.
  const moved = picked?.pictures && args.anim !== undefined ? (await import("../assets/pictureSheet.js")).withBodies(picked, args.anim) : undefined;
  const drawing = moved?.drawing ?? picked;
  const out = outputTarget(args, kind);
  const written = drawing?.image === undefined;
  const preview = args.preview ?? (written || out === undefined);
  if (!preview && !out) throw new ToolValidationError("preview false needs outputDir; there would be nothing to do.", { path: "$.preview" });
  return { drawing: drawing!, out, written, preview, notes: moved?.notes ?? [] };
}

/** The largest figure: 8 sprites side by side, and as many rows as the screen has lines for. */
const MAX_FIGURE = { width: 8 * SPRITE_WIDTH, height: 10 * SPRITE_HEIGHT };
type CellSize = { cellWidth?: number; cellHeight?: number };
const wholeSprites = (size: number, sprite: number): number => Math.ceil(size / sprite) * sprite;

/** Pixel rows that are clearly longer or more than those of one sprite: the size of the figure. A few more are a miscount, which the parser names. */
function drawnFigure(pixels: string, mirror: string | undefined, scaleX: number): CellSize {
  let wide = 0, high = 0;
  for (const { width, data } of parsePixels(pixels, { height: MAX_FIGURE.height })) {
    data.forEach((color, p) => {
      if (color === TRANSPARENT) return;
      wide = Math.max(wide, (p % width) + 1);
      high = Math.max(high, Math.floor(p / width) + 1);
    });
  }
  if (mirror) wide *= 2;
  if (wide <= 1.25 * SPRITE_WIDTH && high <= 1.25 * SPRITE_HEIGHT) return {};
  const over = (size: number, sprite: number): number => (size % sprite <= 2 && size > sprite ? size - (size % sprite) : size);
  return { cellWidth: wholeSprites(over(wide, SPRITE_WIDTH / scaleX) * scaleX, SPRITE_WIDTH), cellHeight: wholeSprites(high, SPRITE_HEIGHT) };
}

const isColored = async (svg: string): Promise<boolean> => new Set((await svgSheet(svg)).pixels.filter((color) => color !== TRANSPARENT)).size > 1;

/** An svg of several sprites is one figure when it moves, or when its shapes go on over the edges of the sprites; else it is a sheet. */
async function svgFigure(svg: string, poses: boolean): Promise<CellSize> {
  const { isAnimatedSvg, svgSize } = await import("../assets/svgAnimation.js");
  const { width = 0, height = 0 } = svgSize(svg) ?? {};
  if (width % SPRITE_WIDTH || height % SPRITE_HEIGHT || width * height <= SPRITE_WIDTH * SPRITE_HEIGHT || width > MAX_FIGURE.width || height > MAX_FIGURE.height) return {};
  const figure = { cellWidth: width, cellHeight: height };
  if (isAnimatedSvg(svg)) return figure;
  // With an `anim` a still svg holds poses side by side, which may touch.
  if (poses) return {};
  const { pixels } = await svgSheet(svg);
  let joined = 0;
  pixels.forEach((color, p) => {
    if (color === TRANSPARENT) return;
    const x = p % width, y = Math.floor(p / width);
    if (x && x % SPRITE_WIDTH === 0 && pixels[p - 1] !== TRANSPARENT) joined += 1;
    if (y && y % SPRITE_HEIGHT === 0 && pixels[p - width] !== TRANSPARENT) joined += 1;
  });
  return joined >= 4 ? figure : {};
}

/** A picture that would give more sprites than there are is not a sheet of cells; it is read as the picture of an image generator. */
async function isLargePicture(args: { inputPath?: string; cellWidth?: number; cellHeight?: number; overlay?: boolean }): Promise<boolean> {
  if (args.inputPath === undefined || args.cellWidth !== undefined || args.cellHeight !== undefined || args.overlay || /\.(svg|txt)$/i.test(args.inputPath)) return false;
  const { images } = await readPictures([args.inputPath]);
  return Math.floor(images[0]!.width / SPRITE_WIDTH) * Math.floor(images[0]!.height / SPRITE_HEIGHT) > MAX_SPRITES;
}

/** Rows of at most half the cell are drawn in the double-width pixels of multicolor. */
const halfWidthRows = (pixels: string, half: number): boolean =>
  pixels.split("\n").every((line) => { const row = /^\s*(?:\d+\s*:)?\s*([0-9a-f. ]*)$/i.exec(line)?.[1]; return row === undefined || row.replace(/[. ]+$/, "").trim().length <= half; });

/** The tile size that the pixels show when it is not given: whole characters. One or two pixels more than that are a miscount, which the parser names. */
function drawnTileSize(pixels: string, given: { tileWidth?: number; tileHeight?: number; mirror?: string }, scaleX: number): { tileWidth: number; tileHeight: number } {
  const blocks = parsePixels(pixels);
  const width = Math.max(...blocks.map((block) => block.width));
  const height = Math.max(...blocks.map((block) => block.height));
  const size = (pixelsUsed: number): number => Math.min(64, Math.max(8, pixelsUsed % 8 <= 2 ? pixelsUsed - (pixelsUsed % 8) : pixelsUsed + 8 - (pixelsUsed % 8)));
  const halves = given.mirror ? 2 : 1;
  return {
    // As many characters in a row as rows: a multicolor tile drawn with single pixels.
    tileWidth: given.tileWidth ?? size(width * (scaleX === 2 && width * halves >= 16 && width * halves === height ? 1 : scaleX) * halves),
    tileHeight: given.tileHeight ?? size(height),
  };
}

const PIXEL_ROW = /^(\s*\d+\s*:)?([0-9a-f. ]+)$/i;

/** Multicolor rows that are drawn with single pixels, twice as many as a row has: each pair becomes one pixel, its left colour or else its right one. */
function doubleWidth(pixels: string, limit: number): string {
  const lines = pixels.split(/\r?\n/);
  const longest = Math.max(0, ...lines.map((line) => PIXEL_ROW.exec(line)?.[2]!.replace(/[. ]+$/, "").length ?? 0));
  if (longest <= 1.5 * limit || longest > 2 * limit) return pixels;
  return lines.map((line) => {
    const row = PIXEL_ROW.exec(line);
    return row ? `${row[1] ?? ""}${row[2]!.replace(/(.)(.?)/g, (_, left: string, right: string) => (/[. ]/.test(left) && right ? right : left))}` : line;
  }).join("\n");
}

/** The argument `anim` as the last line of the pixels: "walk: a b @10fps" as it is, "@10fps" or "walk @10fps" for all pictures in their order. */
function withAnimation(pixels: string, anim: string): string {
  const text = anim.trim().replace(/^anim\s+/, "");
  const named = /^[A-Za-z]\w*\s*:\s*[^@\s]/.test(text);
  if (/^\s*anim\s/m.test(pixels)) {
    // The line in the drawing says more than a rate alone.
    const parts = (written: string): string[] => written.split(/[;\n]/).map((part) => part.trim().replace(/^anim\s+/, "").replace(/\s+/g, " ")).filter(Boolean);
    const inPixels = parts(pixels.split("\n").filter((line) => /^\s*anim\s/.test(line)).join("\n"));
    const given = parts(text);
    if (!named || given.every((part) => inPixels.includes(part))) return pixels;
    // The argument repeats the lines and has more of them.
    if (inPixels.every((part) => given.includes(part))) return `${pixels.replace(/^\s*anim\s.*$/gm, "")}\nanim ${text}`;
    throw new ToolValidationError("Give the animation once: in the anim line of pixels or in anim.", { path: "$.anim" });
  }
  if (/^[A-Za-z]\w*\s*:\s*[^@\s]/.test(text)) return `${pixels}\nanim ${text}`;
  const [, name = "anim1", timing = ""] = /^([A-Za-z]\w*)?\s*:?\s*(@.*)?$/s.exec(text) ?? [];
  const headings = [...pixels.matchAll(/^\s*([A-Za-z]\w*)\s*:/gm)].map((match) => match[1]!);
  if (!timing || headings.length === 0) throw new ToolValidationError('anim takes "walk: a b c @10fps" with the names of pictures, or "@10fps" for all named pictures of pixels.', { path: "$.anim" });
  return `${pixels}\nanim ${name}: ${headings.join(" ")} ${timing}`;
}

/** The pixels in pairs of one colour: the left one, or the right one where the left is transparent. */
function inPairs({ pixels, width }: IndexedImage): Int8Array {
  const out = Int8Array.from(pixels);
  for (let i = 0; i < out.length; i += 1) {
    if ((i % width) % 2 !== 0 || (i % width) + 1 >= width) continue;
    if (out[i] === TRANSPARENT) out[i] = out[i + 1]!;
    else out[i + 1] = out[i]!;
  }
  return out;
}

/** The cells of a sheet as pixel text, row by row; a part of a cell at the right or lower edge is left out. */
function cellsAsPixels(image: IndexedImage, width: number, height: number): string[] {
  const cells: string[] = [];
  for (let top = 0; top + height <= image.height; top += height) {
    for (let left = 0; left + width <= image.width; left += width) {
      cells.push(Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => {
        const color = image.pixels[(top + y) * image.width + left + x]!;
        return color === TRANSPARENT ? "." : color.toString(16);
      }).join("")).join("\n"));
    }
  }
  return cells;
}

interface Moving { anim?: string; width: number; height: number; outlined?: boolean; shared?: readonly [number, number]; ownColors?: number; paper?: number; sprites?: boolean; whole?: boolean }
type Sheet = LoadedImage & { paper?: number; blocks?: Block[]; animations?: readonly Animation[]; moves?: boolean; /** All pictures have the same colours, or those with one number. */ sameColors?: boolean | readonly number[]; shared?: readonly [number, number] };

const namesMovement = async (anim: string | undefined): Promise<boolean> => anim !== undefined && (await import("../assets/pictureSheet.js")).namesMotion(anim);

/** Named pictures as cells, still or moving (assets/pictureSheet.ts); undefined when the svg is for the other ways. */
async function pictureSheet(drawing: Drawing, moving: Moving, scaleX: number): Promise<Sheet | undefined> {
  const { cellSheet, markupSheet, nameSheet, namesMotion, reduceMoments } = await import("../assets/pictureSheet.js");
  const options = { ...moving, kind: moving.outlined ? "outlined" as const : scaleX === 2 ? "multicolor" as const : "hires" as const };
  const sheet = ({ warnings, groups, ...image }: Awaited<ReturnType<typeof nameSheet>>): Sheet => ({ ...image, colors: { warnings }, moves: image.animations.length > 0 && moving.anim !== undefined, sameColors: image.animations.length > 0 && groups });
  const moves = namesMotion(moving.anim);
  if (drawing.names) return sheet(await nameSheet(drawing.names, options));
  if (drawing.svg === undefined) return undefined;
  const { isAnimatedSvg, svgAnimation, svgSize } = await import("../assets/svgAnimation.js");
  const animated = isAnimatedSvg(drawing.svg);
  if (animated && moves) throw new ToolValidationError('The svg moves by its <animate> elements; give anim only a rate, such as "@10fps", or take the elements out.', { path: "$.anim" });
  if (moves) return sheet(await markupSheet(drawing.placed ?? drawing.svg, options));
  if (animated) {
    const { warnings, ...image } = await svgAnimation(drawing.svg, { ...moving, scaleX, draw: reduceMoments(options.kind, moving.shared) });
    return { ...image, colors: { warnings }, moves: true, sameColors: true };
  }
  const size = svgSize(drawing.svg);
  if (moving.anim !== undefined || !size || size.width % moving.width || size.height % moving.height) return undefined;
  return sheet(await cellSheet(drawing.svg, options));
}

/** Names drawn in the order of the call: several colours need multicolor, and a size stands beside a name. */
function nameLayout(names: NonNullable<Drawing["names"]>, limit: { width: number; height: number }): { colored: boolean; width?: number; height?: number } {
  const sizes = names.flatMap((item) => (item.size ? [item.size] : []));
  const [width, height] = [Math.max(0, ...sizes.map((size) => size.width)), Math.max(0, ...sizes.map((size) => size.height))];
  if (sizes.length && (width > limit.width || height > limit.height || !width || !height)) throw new ToolValidationError(`${width}x${height}: the largest size is ${limit.width}x${limit.height}.`, { path: "$.svg" });
  return { colored: names.some((item) => !item.picture.mono || item.picture.winged || item.tile !== undefined), ...(sizes.length ? { width, height } : {}) };
}

/** A name for the number of each picture of a list, so that a program need not count: "sea_octopus = 1". */
function namedIndexes(name: string, result: ConvertSpritesResult, { names }: Drawing, animations: readonly Animation[] = []): string {
  if (!names || names.length < 2 || animations.length || result.spritesPerFrame !== 1 || result.frames !== names.length) return "";
  const labels = names.map(({ subject }, i) => `${name}_${subject.toLowerCase().replace(/[^a-z0-9]+/g, "_")}${names.findIndex((other) => other.subject === subject) === i ? "" : i + 1}`);
  const taken = /_(?:sprites|sprite\d+|per_frame|frames|mc1|mc2|data|frame_table|color|multicolor)$/;
  return ["; Numbers in the tables above.", ...labels.map((label, i) => `${taken.test(label) ? `${label}_picture` : label} = ${i}`), ""].join("\n");
}

/** The files with the origin of the named pictures at the top of the include file. */
async function withOrigin(files: OutputFile[], { pictures }: Drawing): Promise<OutputFile[]> {
  if (!pictures?.length) return files;
  const { pictureComment } = await import("../assets/pictures.js");
  return files.map((file) => (file.name.endsWith(".inc") ? { ...file, data: pictureComment(pictures) + String(file.data) } : file));
}

/** The drawing as a sheet of colours: pixel text cell by cell, SVG and pictures as they are. */
async function loadSheet(drawing: Drawing, layout: PixelLayout, scaleX = 1, moving?: Moving, once = false): Promise<Sheet> {
  const none = { warnings: [] };
  if (moving && (drawing.names || drawing.placed !== undefined || await namesMovement(moving.anim))) {
    const sheet = await pictureSheet(drawing, moving, scaleX);
    if (sheet) return sheet;
  }
  if (moving && drawing.svg !== undefined) {
    const { isAnimatedSvg, svgAnimation, svgPictures, svgSize } = await import("../assets/svgAnimation.js");
    const moves = isAnimatedSvg(drawing.svg);
    if (!moves && moving.anim !== undefined) {
      // Poses side by side: the cells are numbered from 1 and played like the pictures of pixels.
      const { warnings, ...image } = await svgSheet(drawing.svg);
      const cells = cellsAsPixels(image, moving.width, moving.height);
      if (cells.length > 1) {
        const text = moving.anim.split(";").map((part) => part.trim()).filter(Boolean)
          .map((part, i) => `anim ${/^(?:anim\s+)?([A-Za-z]\w*)\s*:/.exec(part) ? part.replace(/^anim\s+/, "") : `anim${i + 1}: ${/^@|^$/.test(part) ? `1-${cells.length} ${part}` : part}`}`);
        const parsed = parseSheet([...cells, text.join("\n")].join("\n\n"), { width: moving.width, height: moving.height });
        const { blocks, animations } = once ? storedOnce(parsed) : parsed;
        return { ...sheetOf(blocks, 1), colors: { warnings }, blocks, animations };
      }
    }
    if (moving.anim !== undefined || moves) {
      const { warnings, ...image } = await svgAnimation(drawing.svg, { ...moving, scaleX });
      return { ...image, colors: { warnings }, moves: true };
    }
    // One figure, and not a sheet: thin lines and double-width pixels are weighed as in an animation.
    const size = svgSize(drawing.svg);
    if (size?.width === moving.width && size.height === moving.height && (moving.outlined || moving.width > SPRITE_WIDTH || moving.height > SPRITE_HEIGHT)) {
      const { pictures, warnings } = await svgPictures([drawing.svg], { ...moving, scaleX });
      return { width: moving.width, height: moving.height, pixels: pictures[0]!, colors: { warnings } };
    }
  } else if (moving?.anim !== undefined && drawing.pixels === undefined) {
    throw new ToolValidationError("anim goes with an animated svg or with pixels.", { path: "$.anim" });
  }
  if (drawing.pixels !== undefined) {
    const text = scaleX === 2 && layout.width !== undefined ? doubleWidth(drawing.pixels, layout.width / (layout.mirror ? 2 : 1)) : drawing.pixels;
    const parsed = parseSheet(moving?.anim === undefined ? text : withAnimation(text, moving.anim), { ...layout, cutLongRows: once });
    const { blocks, animations } = once ? storedOnce(parsed) : parsed;
    return { ...sheetOf(blocks, scaleX), colors: parsed.cut ? { warnings: [parsed.cut] } : none, blocks, animations };
  }
  if (drawing.svg !== undefined) {
    const { warnings, ...image } = await svgSheet(drawing.svg);
    return { ...image, colors: { warnings } };
  }
  return loadIndexedImage(drawing.image!);
}

/** The first pixel of each of a few cells that lost a colour, as the drawing counts them: cell, row and column from 1. */
function lostColors(image: IndexedImage, clashes: readonly ClashEntry[], cell: { label: string; width: number; height: number; scaleX: number }): { cells: number; first: string[] } | undefined {
  const first = clashes.slice(0, 3).map((clash) => {
    for (let y = clash.y; y < clash.y + clash.height && y < image.height; y += 1) {
      for (let x = clash.x; x < clash.x + clash.width && x < image.width; x += 1) {
        const color = image.pixels[y * image.width + x]!;
        if (color === TRANSPARENT || clash.kept.includes(color)) continue;
        const number = Math.floor(clash.y / cell.height) * Math.floor(image.width / cell.width) + Math.floor(clash.x / cell.width) + 1;
        return `${cell.label} ${number}: colour ${color} at row ${(y % cell.height) + 1}, column ${Math.floor((x % cell.width) / cell.scaleX) + 1} is one colour too many`;
      }
    }
    return `${cell.label} at ${clash.x},${clash.y} has too many colours`;
  });
  return first.length ? { cells: clashes.length, first } : undefined;
}

/** "dir/name.{bin,inc}" says what a list of full paths with sizes says. */
const fileNames = (out: { dir: string; name: string }, files: ReadonlyArray<{ path: string }>): string =>
  `${files[0]!.path.slice(0, files[0]!.path.lastIndexOf(out.name))}${out.name}.{${files.map((f) => f.path.slice(f.path.lastIndexOf(".") + 1)).join(",")}}`;

/** Assembles the written include file, which a careful caller would do next with a program of its own. */
async function assembledAs({ dir, name }: { dir: string; name: string }, data: "bin" | "chr" = "bin"): Promise<string | undefined> {
  const { assembleSource } = await import("./sourceAssembly.js");
  const include = fs.readFileSync(path.join(dir, `${name}.inc`), "utf8"), bytes = fs.readFileSync(path.join(dir, `${name}.${data}`));
  const result = await assembleSource(`*= $2000\n${include}`);
  if (!result.ok || !result.prg || !Buffer.from(result.prg.subarray(2)).includes(bytes)) return undefined;
  return `${name}.inc was assembled and gives the bytes of ${name}.${data}; ${name}.png is the picture below`;
}

/** The result of a converter, with its preview picture. */
async function converted(
  op: string, src: Source, data: Record<string, unknown>, metadata: Record<string, unknown>, shown: Record<string, unknown>,
  files: ReadonlyArray<{ path: string }> | undefined, preview: () => ReturnType<typeof previewCells>,
): Promise<ToolRunResult> {
  const { pictures = [], missing, ignored } = src.drawing ?? {};
  const shared = data.sharedColors as readonly number[] | undefined;
  if (pictures.length || missing) {
    const { missingReport, pictureReport } = await import("../assets/pictures.js");
    data = { ...data, ...(missing ? { missing: missingReport(missing, { op, name: src.out?.name, sharedColors: shared, background: data.background as number | undefined }) } : {}), ...pictureReport(pictures) };
  }
  if (ignored) data = { ...data, ignored: `not read as names of pictures: ${ignored.map((text) => `"${text}"`).join(", ")}` };
  // The next call would draw the same things again, for fewer lost colours.
  const sprites = op === "convert_sprites";
  const own = src.drawing && !pictures.length && (shown.clashes || (sprites && src.written)) ? (await import("../assets/pictures.js")).finishedNames(src.drawing, { tiles: op === "convert_tiles" }, sprites ? src.out?.name : undefined) : [];
  if (own.length) data = { ...data, finished: `the server has these drawn: draw:"${own.join(", ")}", one call for a whole list` };
  if (shared && src.written) data = { ...data, more: `in the same colours: ${data.background === undefined ? "" : `background:"${data.background as number}", `}sharedColors:[${shared.join(",")}]` };
  const result = jsonResult(data, metadata, {
    shown: { ...shown, ...(src.out ? {} : { saved: "nothing was saved; outputDir and name save it" }), ...(src.written && files && src.out ? { files: fileNames(src.out, files) } : {}) },
  });
  return src.preview ? { ...result, content: [...result.content, await preview()] } : result;
}

const overwrite = optionalSchema(booleanSchema());
const editor = optionalSchema(stringSchema({ enum: ["spd", "spm", "ctm"] }));
const convertSpritesArgs = withDraw(objectSchema({
  description: "Sprite sheet to files.",
  properties: {
    op: literalSchema("convert_sprites"),
    draw, ...source, ...target, overwrite,
    anim: animSchema(`${ANIM_SVG} For the figures of a picture: "1-8 @10fps pingpong".`),
    mode: optionalSchema(stringSchema({ enum: ["hires", "multicolor"], description: "Default: multicolor for several colours or rows of half the width, else hires." })),
    cellWidth: optionalSchema(numberSchema({ integer: true })),
    cellHeight: optionalSchema(numberSchema({ integer: true })),
    background: optionalSchema(paperSchema(false)),
    sharedColors: optionalSchema(arraySchema(color, {})),
    overlay: optionalSchema(booleanSchema()),
    editor,
    // Pictures of an image generator (assets/generatedImage.ts).
    fit: optionalSchema(stringSchema({ enum: [...SPRITE_FITS], description: "For a picture from an image generator: finds figures on a plain background; sprites per figure." })),
    frames: optionalSchema(numberSchema({ integer: true, description: "Figures expected." })),
    count: optionalSchema(numberSchema({ integer: true, description: "Figures to keep, evenly." })),
    movement: optionalSchema(stringSchema({ enum: ["keep", "table"] })),
    inputPaths: optionalSchema(arraySchema(stringSchema({}), { description: "Pictures in order." })),
  },
  required: ["op"],
  additionalProperties: false,
}));

const convertFontArgs = objectSchema({
  description: "8x8 glyphs to a charset, screen-code order. Offline.",
  properties: {
    op: literalSchema("convert_font"), ...source, ...target, overwrite,
    style: optionalSchema(stringSchema({ enum: Object.keys(CHAR_STYLES), description: "The C64 font changed as a whole, as the base of the charset; glyphs of pixels headed by their character replace its glyphs." })),
    background: optionalSchema(paperSchema(true)),
  },
  required: ["op"],
  additionalProperties: false,
});

const convertUpicArgs = objectSchema({
  description: "Image to Upic data. Offline.",
  properties: {
    op: literalSchema("convert_upic"), inputPath, outputDir, name: assetName, overwrite,
    padColor: optionalSchema(numberSchema({ integer: true })),
  },
  required: ["op", "inputPath", "outputDir", "name"],
  additionalProperties: false,
});

const convertLedArgs = objectSchema({
  description: "C64U LED table. Offline; unverified.",
  properties: {
    op: literalSchema("convert_led"), outputDir, name: assetName, overwrite,
    target: stringSchema({ enum: ["case", "keyboard"] }),
    effect: stringSchema({ enum: ["fixed", "gradient", "rainbow", "chase", "pulse"] }),
    colors: optionalSchema(arraySchema(stringSchema({}), {})),
    frames: optionalSchema(numberSchema({ integer: true })),
  },
  required: ["op", "outputDir", "name", "target", "effect"],
  additionalProperties: false,
});

const convertTilesArgs = withDraw(objectSchema({
  description: "Image to charset, tiles, map.",
  properties: {
    op: literalSchema("convert_tiles"), draw, ...source, ...target, overwrite, anim,
    colorMode: optionalSchema(stringSchema({ enum: ["char", "tile"], description: "Ink per char (default) or tile." })),
    animation: optionalSchema(stringSchema({ enum: ["chars", "sets"], description: "Animated chars are rewritten (default) or whole sets switched." })),
    tileWidth: optionalSchema(numberSchema({ integer: true, description: "Multiple of 8. Default: as the pixels show, else 8." })),
    tileHeight: optionalSchema(numberSchema({ integer: true })),
    mode: optionalSchema(stringSchema({ enum: ["hires", "multicolor"] })),
    background: optionalSchema(paperSchema(false)),
    sharedColors: optionalSchema(arraySchema(color, {})),
    parts: optionalSchema(stringSchema({ description: 'Areas of a picture file that become sprites on a body of characters: "body 0,0 96x120; arm 96,0 24x42 x4 at 60,30 @8fps" (place and size in the picture, pictures side by side, place on the body, rate).' })),
    editor,
    fit: optionalSchema(stringSchema({ enum: ["auto"], description: "For a picture from an image generator: finds the tiles of a sheet." })),
    frames: optionalSchema(numberSchema({ integer: true, description: "Tiles expected." })),
  },
  required: ["op"],
  additionalProperties: false,
}));

const importArgs = objectSchema({
  description: "Editor file to the asset files, offline: SpritePad .spd v1, Spritemate .spm, CharPad .ctm v5 hires, Tiled .tmx 1.x, Petmate v1-3, Koala, Art Studio. Maps and screens give a PNG. Checked against public format docs and Spritemate, not against files from the editors.",
  properties: {
    op: literalSchema("import"), inputPath, outputDir, name: assetName, overwrite,
  },
  required: ["op", "inputPath", "outputDir", "name"],
  additionalProperties: false,
});

interface CompositeArgs { anim?: string; mode?: string; mirror?: string; background?: string; sharedColors?: readonly number[]; parts?: string; overwrite?: boolean }

/** A figure of characters with sprites on it, when the drawing says so. */
async function compositeAnswer(args: CompositeArgs, src: Source): Promise<ToolRunResult | undefined> {
  const { svg, pixels, image } = src.drawing;
  if (args.parts !== undefined && image === undefined) throw new ToolValidationError('parts goes with a picture file. In svg put each moving part into <g class="sprite" id="name">, in pixels head it "name at x,y:".', { path: "$.parts" });
  if (!(args.parts !== undefined || (svg !== undefined && /\bsprite\b/.test(svg)) || pixels !== undefined)) return undefined;
  const { composite, compositeInclude, compositeMoments, compositePicture, compositeUse, hasPlacedCells, hasSpriteGroups } = await import("../assets/composite.js");
  if (args.parts === undefined && !(svg !== undefined ? hasSpriteGroups(svg) : hasPlacedCells(pixels!))) return undefined;
  const loaded = image === undefined ? undefined : await loadIndexedImage(image);
  const figure = await composite({
    svg, pixels, image: loaded, parts: args.parts, anim: args.anim, mode: args.mode as "hires" | "multicolor" | undefined, mirror: args.mirror,
    background: args.background === undefined ? undefined : Number(args.background), sharedColors: args.sharedColors as readonly [number, number] | undefined,
  });
  const name = src.out?.name ?? "tiles";
  const built = compositeInclude(name, figure);
  const { set } = figure.body;
  const moments = compositeMoments(figure, 4).map((pictureOf) => compositePicture(figure, pictureOf));
  const files = src.out && writeOutputFiles(src.out.dir, [
    ...await withOrigin([{ name: `${name}.inc`, data: built.text }], src.drawing), { name: `${name}.png`, data: indexedToPng(moments[0]!) },
  ], { overwrite: args.overwrite, inputs: src.drawing.path ? [src.drawing.path] : [] });
  const sprites = figure.plan.slots.length;
  const warnings = [...(loaded?.colors.warnings ?? []), ...figure.warnings];
  const data = {
    body: `${set.mapColumns} x ${set.mapRows} characters, ${figure.body.charsUsed} different`, background: set.background, ...(set.shared ? { charColors: set.shared } : {}),
    sprites: `${sprites}, ${figure.plan.busiest} on the busiest line; uses ${figure.plan.used} of the 8 hardware sprites${figure.plan.events.length ? ` and ${figure.plan.events.length} raster interrupt(s) a frame` : ""}`,
    parts: Object.fromEntries([...figure.parts].reverse().map((part) => [part.name, `${part.pieces.length} sprite(s)${part.pictures > 1 ? `, ${part.pictures} pictures` : ""}`])),
    ...(figure.parts.some((part) => part.pieces.some((piece) => piece.multicolor)) ? { sharedColors: figure.shared } : {}),
    bytes: built.bytes, cycles: built.sprites.cycles, drawCycles: built.draw, ...(src.out ? { use: compositeUse(name) } : {}),
    ...(files ? { files } : {}), ...(warnings.length ? { warnings } : {}), clashes: figure.clashes,
  };
  // Cells of the body that lost a colour are counted; their places say little in a drawing of shapes.
  const lost = figure.clashes.reduce((sum, clash) => sum + clash.replacedPixels, 0);
  return converted("convert_tiles", { ...src, written: true }, data, { success: true, sprites }, { clashes: lost ? `${lost} pixels changed colour in ${figure.clashes.length} characters or sprites` : undefined }, files,
    () => previewCells(moments.map((moment) => moment.pixels), moments[0]!.width, moments[0]!.height, { paper: set.background, columns: Math.max(1, Math.floor(400 / (moments[0]!.width + 1))) }));
}

const figureText = (plan: FigurePlan, width: number, height: number): string =>
  `${width} x ${height} pixels, ${plan.slots.length} sprites, ${plan.busiest} on the busiest line; uses ${plan.used} of the 8 hardware sprites${plan.events.length ? ` and ${plan.events.length} raster interrupt(s) a frame` : ""}`;

/** One picture per frame, its sprites side by side. */
function framePictures(result: ConvertSpritesResult, cellWidth = SPRITE_WIDTH): { pictures: Int8Array[]; width: number; height: number } {
  const parts = spriteCells(result);
  const across = Math.ceil(cellWidth / SPRITE_WIDTH);
  const down = parts.length / result.frames / across;
  const width = across * SPRITE_WIDTH, height = down * SPRITE_HEIGHT;
  const pictures = Array.from({ length: result.frames }, (_, frame) => {
    const picture = new Int8Array(width * height);
    for (let part = 0; part < across * down; part += 1) {
      const cell = parts[frame * across * down + part]!;
      for (let y = 0; y < SPRITE_HEIGHT; y += 1) {
        picture.set(cell.subarray(y * SPRITE_WIDTH, (y + 1) * SPRITE_WIDTH), (Math.floor(part / across) * SPRITE_HEIGHT + y) * width + (part % across) * SPRITE_WIDTH);
      }
    }
    return picture;
  });
  return { pictures, width, height };
}

/** Steps in a row of the saved preview. */
const FILE_COLUMNS = 8;
/** The most pictures of a sheet that the answer shows as it was saved. */
const SHOWN_WHOLE = 40;
/** The saved preview: every frame, or every step of each animation from the start of a row, enlarged and apart on a neutral colour. */
async function savedPreview({ pictures, width, height }: ReturnType<typeof framePictures>, animations: readonly Animation[] = [], papers: readonly number[] = SPRITE_PAPERS): Promise<Buffer> {
  const columns = Math.max(1, Math.min(FILE_COLUMNS, Math.floor(FILE_WIDTH / 2 / (width + 5)), Math.max(...(animations.length ? animations.map(({ frames }) => frames.length) : [pictures.length]))));
  const blank = new Int8Array(width * height).fill(TRANSPARENT);
  // The pictures that no animation shows stand in the first row.
  const moving = new Set(animations.flatMap(({ frames }) => frames));
  const still = pictures.flatMap((_, i) => (moving.has(i) ? [] : [i]));
  const cells = animations.length
    ? [...(still.length ? [still] : []), ...animations.map(({ frames }) => frames)].flatMap((frames) => Array.from({ length: Math.ceil(frames.length / columns) * columns }, (_, step) => (step < frames.length ? pictures[frames[step]!]! : blank)))
    : pictures;
  return Buffer.from((await previewCells(cells, width, height, { columns, width: FILE_WIDTH, space: 2, papers })).data, "base64");
}

function spriteFiles(name: string, result: ConvertSpritesResult, png: Buffer, editor?: string, animations: readonly Animation[] = [], tables = ""): OutputFile[] {
  return [
    { name: `${name}.bin`, data: spriteSetBin(result.set) },
    { name: `${name}.inc`, data: spriteSetInclude(name, result, animations) + tables },
    { name: `${name}.png`, data: png },
    ...(editor === "spd" ? [{ name: `${name}.spd`, data: writeSpd(result.set) }] : []),
    ...(editor === "spm" ? [{ name: `${name}.spm`, data: writeSpm(result.set) }] : []),
  ];
}

function tileFiles(name: string, result: ConvertTilesResult, editor?: string, animated?: AnimatedTiles): { files: OutputFile[]; warnings: string[] } {
  const { set } = result;
  const ctm = editor === "ctm" ? writeCtm(set) : undefined;
  return {
    files: [
      { name: `${name}.chr`, data: set.charset.bytes },
      { name: `${name}.tiles`, data: tileDataBin(set) },
      { name: `${name}.col`, data: tileColorBin(set) },
      { name: `${name}.map`, data: tileMapBin(set) },
      { name: `${name}.inc`, data: tilesInclude(name, result, animated?.sets) + (animated ? tileAnimationInclude(name, animated) : "") },
      ...(animated?.runs.length ? [{ name: `${name}.${animated.kind === "sets" ? "sets" : "anim"}`, data: tileFrameBytes(animated) }] : []),
      { name: `${name}.png`, data: tilesPreview(set) },
      ...(ctm ? [{ name: `${name}.ctm`, data: ctm.data }] : []),
    ],
    warnings: ctm?.warnings ?? [],
  };
}

/** `sourcePalette` and `warnings` of a result: what the converter reports, after what happened to the source colours. */
function colorReport(image: LoadedImage, ...warnings: ReadonlyArray<readonly string[]>): Record<string, unknown> {
  const all = [...image.colors.warnings, ...warnings.flat()];
  return {
    ...(image.colors.sourcePalette !== undefined ? { sourcePalette: image.colors.sourcePalette } : {}),
    ...(all.length ? { warnings: all } : {}),
  };
}

function guard(run: () => Promise<ToolRunResult>): Promise<ToolRunResult> {
  return run().catch((error: unknown) => (error instanceof ToolError ? toolErrorResult(error) : unknownErrorResult(error)));
}

export const graphicsConvertOperations: GroupedOperationConfig[] = [
  {
    op: "convert_sprites",
    schema: convertSpritesArgs.jsonSchema,
    handler: (rawArgs) => guard(async () => {
      let args = convertSpritesArgs.parse(rawArgs);
      colorIndex(args.sharedColors);
      cellLimit(args.cellWidth, "cellWidth", MAX_FIGURE.width);
      cellLimit(args.cellHeight, "cellHeight", MAX_FIGURE.height);
      if (args.editor === "ctm") throw new ToolValidationError("editor for convert_sprites is spd or spm.", { path: "$.editor" });
      const generated = wantsGenerated(args) || await isLargePicture(args) ? await loadGenerated(args) : undefined;
      if (generated) args = { ...args, ...generated.args };
      let src: Source = generated ? { drawing: {} as Drawing, out: outputTarget(args, "sprites"), written: false, preview: args.preview ?? true, notes: [] } : await readSource(args, "sprites");
      let mode: "hires" | "multicolor" = args.mode === "multicolor" || (args.overlay === true && args.mode === undefined) || (args.mode === undefined && src.drawing.pixels !== undefined && halfWidthRows(src.drawing.pixels, (args.cellWidth ?? SPRITE_WIDTH) / (args.mirror ? 4 : 2))) ? "multicolor" : "hires";
      const { names } = src.drawing;
      const layout = names && nameLayout(names, MAX_FIGURE);
      const movement = src.drawing.svg !== undefined && await namesMovement(args.anim);
      if (layout) {
        if (args.mode === undefined && !args.overlay) mode = "multicolor";
        args = { ...args, cellWidth: args.cellWidth ?? layout.width, cellHeight: args.cellHeight ?? layout.height };
      } else if ((src.drawing.placed !== undefined || movement) && args.mode === undefined && !args.overlay) {
        if (await isColored(src.drawing.svg!)) mode = "multicolor";
      }
      // The outline needs single pixels, so the whole drawing has them.
      let scaleX = mode === "multicolor" && !args.overlay ? 2 : 1;
      if (args.cellWidth === undefined && args.cellHeight === undefined) {
        if (src.drawing.svg !== undefined) args = { ...args, ...await svgFigure(src.drawing.svg, args.anim !== undefined && !movement) };
        else if (src.drawing.pixels !== undefined) {
          let size = drawnFigure(src.drawing.pixels, args.mirror, scaleX);
          if (size.cellWidth !== undefined && args.mode === undefined && scaleX === 1 && !args.overlay && new Set(src.drawing.pixels.match(/^(?:\s*\d+\s*:)?[0-9a-f. ]+$/gim)?.join("").replace(/\d+\s*:|[.\s]/g, "")).size > 1) {
            mode = "multicolor";
            scaleX = 2;
            size = drawnFigure(src.drawing.pixels, args.mirror, scaleX);
          }
          args = { ...args, ...size };
        }
      }
      const cellWidth = args.cellWidth ?? SPRITE_WIDTH;
      const cellHeight = args.cellHeight ?? SPRITE_HEIGHT;
      if (names && mode === "multicolor" && !args.overlay && cellWidth === SPRITE_WIDTH && cellHeight === SPRITE_HEIGHT) src = { ...src, drawing: (await import("../assets/pixelSprites.js")).withPixelSprites(src.drawing) };
      const load = () => loadSheet(src.drawing, { width: Math.ceil(cellWidth / scaleX), height: cellHeight, mirror: args.mirror, center: true }, scaleX, { anim: args.anim, width: cellWidth, height: cellHeight, outlined: args.overlay, shared: args.sharedColors as [number, number] | undefined, sprites: true }, true);
      let image: Awaited<ReturnType<typeof loadSheet>> = generated?.image ?? await load();
      // A drawing or picture with several colours would lose all but one of them in a hires sprite.
      if (args.mode === undefined && mode === "hires" && !args.overlay && !generated && !names && src.drawing.pixels === undefined && new Set(image.pixels).size - (image.pixels.includes(TRANSPARENT) ? 1 : 0) > 1) {
        mode = "multicolor";
        scaleX = 2;
        image = await load();
      }
      // An svg is drawn in single pixels: each pair becomes one multicolor pixel, which its author cannot see or change.
      if (mode === "multicolor" && !args.overlay && src.drawing.svg !== undefined) image = { ...image, pixels: inPairs(image) };
      const result = convertSprites({
        image, mode, cellWidth: args.cellWidth, cellHeight: args.cellHeight,
        sharedColors: args.sharedColors ? [args.sharedColors[0]!, args.sharedColors[1]!] : mode === "multicolor" ? image.shared : undefined,
        overlay: args.overlay, singlePixels: args.overlay === true && (src.drawing.svg !== undefined || names !== undefined), sameColors: (image.sameColors ?? image.moves) || (generated !== undefined && args.anim !== undefined),
      });
      const figure = result.figure && figureOf(src.out?.name ?? "sprites", result, image.animations);
      const plan = result.figure?.plan;
      const shownFrames = framePictures(result, cellWidth);
      // The colour behind the sprites in the game; the data does not depend on it.
      const papers = args.background === undefined ? SPRITE_PAPERS : [Number(args.background)];
      const saved = src.out || src.written ? await savedPreview(shownFrames, image.animations, papers) : Buffer.alloc(0);
      const files = src.out && writeOutputFiles(src.out.dir, await withOrigin(spriteFiles(src.out.name, result, saved, args.editor, image.animations, generated?.include(src.out.name) ?? namedIndexes(src.out.name, result, src.drawing, image.animations)), src.drawing), { overwrite: args.overwrite, inputs: generated?.inputs ?? (src.drawing.path ? [src.drawing.path] : []) });
      const data: Record<string, unknown> = {
        mode, frames: result.frames, sprites: result.set.sprites.length,
        spritesPerFrame: result.spritesPerFrame, ...(mode === "multicolor" ? { sharedColors: result.set.shared } : {}),
        ...(figure && plan ? {
          figure: figureText(plan, cellWidth, cellHeight), bytes: figure.blocks * SPRITE_STRIDE, cycles: figure.cycles, ...(plan.events.length ? { interruptCycles: figure.interruptCycles } : {}),
          ...(src.out ? { use: figureUse(src.out.name, result.frames, image.animations ?? []) } : {}),
        } : src.out && src.written && result.spritesPerFrame === 1 ? { use: spriteUse(src.out.name, result.set.sprites.length, image.animations ?? []) + (namedIndexes(src.out.name, result, src.drawing, image.animations).match(/^(\w+ = 0)$/m)?.[1]?.replace(/^(.*)$/, "; $1 and so on are the numbers in both tables") ?? "") } : {}),
        colors: result.set.sprites.map((sprite) => sprite.color),
        ...(image.animations?.length ? { animations: Object.fromEntries(image.animations.map((a) => [a.name, a.frames.length])) } : {}),
        ...(result.outlineColor !== undefined ? { outlineColor: result.outlineColor } : {}),
        ...(files ? { files } : {}), ...(files && src.out && src.written && !figure ? { checked: await assembledAs(src.out) } : {}), clashes: result.clashes, ...colorReport(image, result.warnings, src.notes), ...generated?.report,
      };
      const shown = src.written
        ? { clashes: lostColors(image, result.clashes, { label: "frame", width: SPRITE_WIDTH * (cellWidth > SPRITE_WIDTH ? Math.ceil(cellWidth / SPRITE_WIDTH) : 1), height: cellHeight, scaleX }), spritesPerFrame: undefined, frames: figure && result.frames > 1 ? result.frames : undefined, sprites: figure ? undefined : result.set.sprites.length }
        : { ...shownClashes(result.clashes), ...generated?.report };
      const { pictures, width: frameWidth, height: frameHeight } = shownFrames;
      const animations = image.animations ?? [];
      // A computed movement repeats pictures and changes colours by design; only a seam is worth a note.
      const faults = animationFaults(animations, (frame) => pictures[frame]!, frameWidth).filter((fault) => !image.moves || fault.includes("jumps"));
      // The step routine sets the pointer; a colour of its own per frame is the program's to set.
      for (const { name, frames } of figure ? [] : animations) {
        const colorOf = (frame: number): string => result.set.sprites.slice(frame * result.spritesPerFrame, (frame + 1) * result.spritesPerFrame).map((sprite) => sprite.color).join(" and ");
        const step = frames.findIndex((frame) => colorOf(frame) !== colorOf(frames[0]!));
        if (step > 0) faults.push(`anim ${name}: the sprite colour changes from ${colorOf(frames[0]!)} to ${colorOf(frames[step]!)} at step ${step + 1}; draw all frames in the same colours, or set $D027 from ${src.out?.name ?? "sprites"}_color yourself.`);
      }
      if (faults.length) data.warnings = [...(data.warnings as string[] | undefined ?? []), ...faults];
      // A contact sheet: one row for each animation, its steps in order.
      const shownSteps = animations.map((a) => evenly(a.frames));
      const longest = Math.max(0, ...shownSteps.map((steps) => steps.length));
      const empty = new Int8Array(frameWidth * frameHeight).fill(TRANSPARENT);
      const sheet = animations.length
        ? shownSteps.flatMap((steps) => Array.from({ length: longest }, (_, step) => (step < steps.length ? pictures[steps[step]!]! : empty)))
        : pictures;
      const colors = data.colors as number[];
      return converted("convert_sprites", src, data, { success: true, sprites: result.set.sprites.length, clashes: result.clashes.length },
        { ...shown, ...(figure ? { colors: undefined } : (src.written || generated) && new Set(colors).size === 1 ? { colors: colors[0] } : {}) }, files,
        // Many computed pictures wrap earlier, so that their pixels stay doubled.
        src.written && animations.every(({ frames }) => frames.length <= PREVIEW_PICTURES) && Math.max(pictures.length, animations.reduce((sum, { frames }) => sum + frames.length, 0)) <= SHOWN_WHOLE ? async () => ({ type: "image" as const, data: saved.toString("base64"), mimeType: "image/png" as const })
        : () => previewCells(sheet, frameWidth, frameHeight, { papers, ...(animations.length ? { columns: Math.min(longest, Math.floor((image.moves ? 200 : 400) / (frameWidth + 1))) || 1 } : {}) }));
    }),
  },
  {
    op: "convert_font",
    schema: convertFontArgs.jsonSchema,
    handler: (rawArgs) => guard(async () => {
      const args = convertFontArgs.parse(rawArgs);
      const background = args.background === undefined || args.background === "transparent" ? args.background : Number(args.background);
      const src = await readSource(args, "charset", args.style !== undefined);
      const drawing = src.drawing as Drawing | undefined;
      let result: ConvertFontResult & { changed?: readonly number[] };
      let image: LoadedImage | undefined;
      if (drawing === undefined || drawing.pixels !== undefined) {
        const blocks = drawing ? parsePixels(drawing.pixels!.replace(/^[#*xX@. ]{2,}$/gm, (row) => row.replace(/[#*xX@]/g, "1")), { width: 8, height: 8, mirror: args.mirror }) : [];
        const built = buildCharset(blocks, args.style, typeof background === "number" ? background : undefined);
        result = { charset: built, changed: built.changed, columns: 16, rows: Math.ceil(built.glyphs / 16), background: background ?? "transparent", clashes: [], warnings: [] };
      } else {
        if (args.style !== undefined) throw new ToolValidationError("style goes with pixels or stands alone; an image gives every glyph itself.", { path: "$.style" });
        image = await loadSheet(drawing, {}, 1, drawing.names && { width: 8, height: 8 });
        result = convertFont(image, { background });
      }
      const files = src.out && writeOutputFiles(src.out.dir, await withOrigin([
        { name: `${src.out.name}.bin`, data: result.charset.bytes },
        { name: `${src.out.name}.inc`, data: charsetInclude(src.out.name, result.charset) },
        { name: `${src.out.name}.png`, data: Buffer.from(charsetPreview(result.charset)) },
      ], drawing ?? {}), { overwrite: args.overwrite, inputs: drawing?.path ? [drawing.path] : [] });
      const derived = result.changed !== undefined && result.charset.glyphs === 256 && (drawing === undefined || result.changed.length < 256);
      const data = {
        glyphs: result.charset.glyphs, columns: result.columns, rows: result.rows, background: result.background,
        ...(files ? { files } : {}), clashes: result.clashes, ...(image ? colorReport(image, result.warnings) : {}),
      };
      // The reversed half of a derived set shows nothing new.
      const shownGlyphs = derived ? 128 : result.charset.glyphs;
      const cells = (): Int8Array[] => Array.from({ length: shownGlyphs }, (_, glyph) => Int8Array.from({ length: 64 }, (__, p) =>
        (result.charset.bytes[glyph * 8 + (p >> 3)]! & (0x80 >> (p & 7)) ? 1 : TRANSPARENT)));
      const shown = src.written ? { clashes: undefined, columns: undefined, rows: undefined, background: undefined } : shownClashes(result.clashes);
      return converted("convert_font", src, data, { success: true, glyphs: data.glyphs, clashes: result.clashes.length }, shown, files,
        () => previewCells(cells(), 8, 8, { paper: 6, columns: 16 }));
    }),
  },
  {
    op: "convert_upic",
    schema: convertUpicArgs.jsonSchema,
    handler: (rawArgs) => guard(async () => {
      const args = convertUpicArgs.parse(rawArgs);
      const name = validateAssetName(args.name);
      const background = args.padColor ?? 0;
      if (!(Number.isInteger(background) && background >= 0 && background <= 15)) throw new ToolValidationError("padColor must be a colour index 0 to 15.", { path: "$.padColor" });
      const image = await loadIndexedImage(args.inputPath);
      const result = convertUpic(image, { background });
      const files = writeOutputFiles(args.outputDir, [
        { name: `${name}.upic`, data: upicFile(name, result) },
        { name: `${name}.bin`, data: result.bitmap },
        { name: `${name}.pal`, data: result.palette },
        { name: `${name}.inc`, data: upicInclude(name, result) },
        { name: `${name}.png`, data: upicPreview(result) },
      ], { overwrite: args.overwrite, inputs: [args.inputPath] });
      return jsonResult({
        width: result.width, height: result.height, background: result.background, files, verifiedOnHardware: false,
        ...colorReport(image, result.warnings),
      }, { success: true });
    }),
  },
  {
    op: "convert_led",
    schema: convertLedArgs.jsonSchema,
    handler: (rawArgs) => guard(async () => {
      const args = convertLedArgs.parse(rawArgs);
      const name = validateAssetName(args.name);
      const target = args.target === "keyboard" ? "keyboard" : "case";
      const result = convertLed({
        target, effect: args.effect as LedEffect,
        colors: (args.colors ?? []).map(parseColor), frames: args.frames ?? 1, intensity: DEFAULT_INTENSITY,
      });
      const files = writeOutputFiles(args.outputDir, [
        { name: `${name}.bin`, data: result.data },
        { name: `${name}.inc`, data: ledInclude(name, result, target) },
      ], { overwrite: args.overwrite });
      return jsonResult({
        target, effect: args.effect, leds: result.leds, window: result.window, frames: result.frames, frameBytes: result.frameBytes,
        intensity: result.intensity, byteOrder: result.order, files, verifiedOnHardware: false,
      }, { success: true });
    }),
  },
  {
    op: "convert_tiles",
    schema: convertTilesArgs.jsonSchema,
    handler: (rawArgs) => guard(async () => {
      let args = convertTilesArgs.parse(rawArgs);
      cellLimit(args.tileWidth, "tileWidth", 64);
      cellLimit(args.tileHeight, "tileHeight", 64);
      if (args.editor !== undefined && args.editor !== "ctm") throw new ToolValidationError("editor for convert_tiles is ctm.", { path: "$.editor" });
      colorIndex(args.sharedColors);
      // A drawing takes the mode that its colours need; the mode of an image file is the caller's choice.
      if (args.sharedColors && args.mode === undefined && (args.svg !== undefined || args.pixels !== undefined)) args = { ...args, mode: "multicolor" };
      // A tile sheet of an image generator (assets/generatedTiles.ts); its tiles are 16 x 16 and multicolor unless asked.
      const sheet = args.fit !== undefined || args.frames !== undefined
        ? await loadTileSheet({ ...args, mode: args.mode as "hires" | "multicolor" | undefined, colorMode: args.colorMode as "char" | "tile" | undefined, background: args.background === undefined ? undefined : Number(args.background), sharedColors: args.sharedColors as [number, number] | undefined })
        : undefined;
      if (sheet) args = { ...args, tileWidth: sheet.tileWidth, tileHeight: sheet.tileHeight, mode: sheet.mode, background: String(sheet.background), sharedColors: sheet.sharedColors ? [...sheet.sharedColors] : undefined };
      if (sheet && args.parts !== undefined) throw new ToolValidationError("parts does not go with fit or frames.", { path: "$.parts" });
      const src = sheet ? { drawing: {} as Drawing, out: outputTarget(args, "tiles"), written: false, preview: args.preview ?? true, notes: [] } : await readSource(args, "tiles");
      const layout = src.drawing.names && nameLayout(src.drawing.names, { width: 64, height: 64 });
      if (layout) args = { ...args, tileWidth: args.tileWidth ?? layout.width ?? 16, tileHeight: args.tileHeight ?? layout.height ?? args.tileWidth ?? 16, mode: args.mode ?? (layout.colored ? "multicolor" : "hires") };
      else if (src.drawing.svg !== undefined && await namesMovement(args.anim)) {
        // A drawing that moves is one tile.
        const { svgSize } = await import("../assets/svgAnimation.js");
        const { width = 0, height = 0 } = svgSize(src.drawing.svg) ?? {};
        const whole = width <= 64 && height <= 64 && width % 8 === 0 && height % 8 === 0 && width > 0;
        args = { ...args, tileWidth: args.tileWidth ?? (whole ? width : 16), tileHeight: args.tileHeight ?? (whole ? height : args.tileWidth ?? 16), mode: args.mode ?? (await isColored(src.drawing.svg) ? "multicolor" : "hires") };
      }
      // In multicolor the background is chosen with the other colours: the ground of the list, else black.
      if (layout && args.mode !== "multicolor") args = { ...args, background: args.background ?? "0" };
      const multicolor = args.mode === "multicolor";
      const scaleX = multicolor ? 2 : 1;
      const { sharedColors } = args;
      const withSprites = sheet ? undefined : await compositeAnswer(args, src);
      if (withSprites) return withSprites;
      if (src.drawing.pixels !== undefined) args = { ...args, ...drawnTileSize(src.drawing.pixels, args, scaleX) };
      const tileWidth = args.tileWidth ?? 8;
      const tileHeight = args.tileHeight ?? 8;
      if (layout && multicolor && tileWidth === 16 && tileHeight === 16) src.drawing = (await import("../assets/pixelTiles.js")).withPixelTiles(src.drawing);
      const image: Awaited<ReturnType<typeof loadSheet>> = sheet ? { ...sheet.image, colors: { warnings: [] } } : await loadSheet(src.drawing, { width: Math.ceil(tileWidth / scaleX), height: tileHeight, mirror: args.mirror }, scaleX, { anim: args.anim, width: tileWidth, height: tileHeight, shared: sharedColors as [number, number] | undefined, ownColors: 8, whole: args.colorMode === "tile", paper: layout && args.background === undefined ? undefined : Number(args.background ?? 0) });
      let background = args.background === undefined ? image.paper : Number(args.background);
      // "." in a drawing means the paper of a C64 screen, black unless the drawing uses black itself.
      if (background === undefined && src.written && image.pixels.includes(TRANSPARENT) && !image.pixels.includes(0)) background = 0;
      const converted1 = convertTiles(image, {
        tileWidth: args.tileWidth, tileHeight: args.tileHeight, colorMode: args.colorMode === "tile" ? "tile" : "char",
        mode: multicolor ? "multicolor" : "hires", background, sharedColors: sharedColors ? [sharedColors[0]!, sharedColors[1]!] : multicolor ? image.shared : undefined,
      });
      const animations = image.animations ?? [];
      const animated = animations.length ? animateTiles(converted1, animations, args.animation === "sets" ? "sets" : "chars") : undefined;
      if (args.animation !== undefined && !animated) throw new ToolValidationError('animation needs an "anim name: ..." line in pixels.', { path: "$.animation" });
      const result = animated?.result ?? converted1;
      const { set } = result;
      // One tile for each cell of a drawing, so the sheet of frames is the conversion before the animated characters.
      const frames = animated ? cellsOf(renderTileSet(converted1.set), set.tileWidth, set.tileHeight) : [];
      // The tiles, then one row for each animation with its steps in order.
      const frameSheet = (rows: ReadonlyArray<readonly number[]>, width?: number): ReturnType<typeof previewCells> => {
        const longest = Math.max(...rows.map((row) => row.length));
        const blank = new Int8Array(set.tileWidth * set.tileHeight).fill(TRANSPARENT);
        const cells = rows.flatMap((row) => Array.from({ length: longest }, (_, i) => (i < row.length ? frames[row[i]!]! : blank)));
        return previewCells(cells, set.tileWidth, set.tileHeight, { columns: Math.min(longest, Math.floor((image.moves ? 200 : 400) / (set.tileWidth + 1))), ...(width ? { width } : {}) });
      };
      const rows = animated ? [animated.tileCells, ...animations.map((a) => a.frames)] : [];
      const built = tileFiles(src.out?.name ?? "tiles", result, args.editor, animated);
      // Tiles that were drawn cell by cell are saved as the answer shows them, enlarged and apart.
      if (src.out && src.written && image.blocks) {
        const png = await previewCells(cellsOf(renderTileSet(set), set.tileWidth, set.tileHeight), set.tileWidth, set.tileHeight, { width: FILE_WIDTH });
        built.files = built.files.map((file) => (file.name === `${src.out!.name}.png` ? { ...file, data: Buffer.from(png.data, "base64") } : file));
      }
      // The preview has only some frames of a long animation; the file has all.
      if (src.out && animations.some((a) => a.frames.length > PREVIEW_PICTURES)) {
        built.files.push({ name: `${src.out.name}.frames.png`, data: Buffer.from((await frameSheet(rows, FILE_WIDTH)).data, "base64") });
      }
      const files = src.out && writeOutputFiles(src.out.dir, await withOrigin(built.files, src.drawing), { overwrite: args.overwrite, inputs: sheet ? [sheet.file] : src.drawing.path ? [src.drawing.path] : [] });
      const data = {
        charsUsed: result.charsUsed, charsMax: result.charsMax, tiles: set.tiles.length,
        tileWidth: set.tileWidth, tileHeight: set.tileHeight, mapColumns: set.mapColumns, mapRows: set.mapRows,
        background: set.background, ...(set.shared ? { sharedColors: set.shared } : {}), mapEntryBytes: set.tiles.length > 256 ? 2 : 1,
        ...(animated ? { animatedChars: animated.runs.reduce((sum, run) => sum + run.chars, 0), ...(animated.kind === "chars" ? { cycles: rewriteCycles(animated.runs) } : { charsets: animated.sets!.length / 2048 }) } : {}),
        ...(files && src.written ? { use: tilesUse(src.out!.name, String(built.files.find((file) => file.name.endsWith(".inc"))!.data)) } : {}),
        ...(files ? { files } : {}), ...(files && src.out && src.written ? { checked: await assembledAs(src.out, "chr") } : {}), clashes: result.clashes,
        ...("ground" in image && image.ground && set.background ? { ground: `pictures stand on ${String(image.ground)}, background ${set.background}; background:"0" puts them on black` } : {}),
        // The colours of named things are chosen with the background, so one of them may have its colour.
        ...colorReport(image, layout ? result.warnings.filter((text) => !/^(?:Transparent pixels became paper in colour|With background)/.test(text)) : result.warnings, built.warnings, src.notes), ...sheet?.report,
      };
      const shown = src.written ? {
        clashes: lostColors(image, result.clashes, { label: "tile", width: tileWidth, height: tileHeight, scaleX }),
        charsMax: undefined, tileWidth: undefined, tileHeight: undefined, mapEntryBytes: undefined,
      } : { ...shownClashes(result.clashes), ...sheet?.report };
      const faults = animationFaults(animations, (frame) => frames[frame]!, set.tileWidth, true);
      if (faults.length) (data as Record<string, unknown>).warnings = [...((data as { warnings?: string[] }).warnings ?? []), ...faults];
      const preview = () => {
        if (animated) return frameSheet(rows.map((row, i) => (i ? evenly(row) : row)), src.written && rows.every((row) => row.length <= PREVIEW_PICTURES) ? FILE_WIDTH : undefined);
        const map = renderTileSet(set);
        // Cells of pixel text stand apart; a drawn map stays one picture.
        return image.blocks || sheet
          ? previewCells(cellsOf(map, set.tileWidth, set.tileHeight), set.tileWidth, set.tileHeight, src.written ? { width: FILE_WIDTH } : {})
          : previewCells(cellsOf(map, map.width, map.height), map.width, map.height);
      };
      return converted("convert_tiles", src, data, { success: true, charsUsed: data.charsUsed, tiles: data.tiles, clashes: result.clashes.length }, shown, files, preview);
    }),
  },
  {
    op: "import",
    schema: importArgs.jsonSchema,
    handler: (rawArgs) => guard(async () => {
      const args = importArgs.parse(rawArgs);
      const name = validateAssetName(args.name);
      const asset = await importEditorFile(args.inputPath);
      if (asset.kind === "sprites") {
        const count = asset.set.sprites.length;
        const paired = asset.set.sprites.some((sprite) => sprite.layer !== "single");
        const frames = paired ? count / 2 : count;
        const columns = Math.min(frames, 8);
        const result: ConvertSpritesResult = {
          set: asset.set, columns, rows: Math.ceil(frames / columns), frames, spritesPerFrame: paired ? 2 : 1,
          clashes: [], warnings: asset.warnings,
          ...(paired ? { figure: { places: [0, 1], plan: planFigure([0, 1].map(() => ({ x: 0, top: 0, bottom: SPRITE_HEIGHT - 1 }))) } } : {}),
        };
        const files = writeOutputFiles(args.outputDir, spriteFiles(name, result, await savedPreview(framePictures(result))), { overwrite: args.overwrite, inputs: [args.inputPath] });
        return jsonResult({ format: asset.format, kind: "sprites", sprites: count, frames, sharedColors: asset.set.shared, files, ...(asset.warnings.length ? { warnings: asset.warnings } : {}) }, { success: true, kind: "sprites", sprites: count });
      }
      if (asset.kind === "tiles") {
        const result: ConvertTilesResult = { set: asset.set, charsUsed: asset.set.charset.glyphs, charsMax: MAX_CHARS, clashes: [], warnings: asset.warnings };
        const files = writeOutputFiles(args.outputDir, tileFiles(name, result).files, { overwrite: args.overwrite, inputs: [args.inputPath] });
        return jsonResult({
          format: asset.format, kind: "tiles", charsUsed: result.charsUsed, tiles: asset.set.tiles.length,
          tileWidth: asset.set.tileWidth, tileHeight: asset.set.tileHeight, mapColumns: asset.set.mapColumns, mapRows: asset.set.mapRows,
          background: asset.set.background, colorMode: asset.set.colorMode, files, ...(asset.warnings.length ? { warnings: asset.warnings } : {}),
        }, { success: true, kind: "tiles", tiles: asset.set.tiles.length });
      }
      const files = writeOutputFiles(args.outputDir, [{ name: `${name}.png`, data: indexedToPng(asset.image) }], { overwrite: args.overwrite, inputs: [args.inputPath, ...(asset.files ?? [])] });
      return jsonResult({
        format: asset.format, kind: "image", width: asset.image.width, height: asset.image.height,
        next: "Convert the PNG with convert_sprites, convert_tiles or convert_font.", files, ...(asset.warnings.length ? { warnings: asset.warnings } : {}),
      }, { success: true, kind: "image" });
    }),
  },
];
