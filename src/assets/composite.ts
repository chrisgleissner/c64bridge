// A figure of characters with sprites on it: a large body that becomes a charset and a map, and the parts of it that move
// as sprites. The source is one svg with groups of class "sprite", pixel text with "name at x,y:" headings, or a picture
// with a list of its parts.
import { ToolValidationError } from "../tools/errors.js";
import { TOKEN, parseTag } from "../svgPicture.js";
import type { ClashEntry } from "./clash.js";
import { parseSheet, type Block } from "./drawing.js";
import { planFigure, figureInclude, type FigureCode, type FigurePart, type FigurePlan, type Span } from "./figure.js";
import { TRANSPARENT, type IndexedImage } from "./model.js";
import { byteLines } from "./output.js";
import { PAL_HZ, durations, parseSequence, stepsOf, type Sequence } from "./playback.js";
import { SPRITE_HEIGHT, SPRITE_WIDTH, colorGrids, decodeSprite, gridWidth, overlayPair, type Grid } from "./sprites.js";
import { MAX_CHARS, convertTiles, renderTileSet, type ConvertTilesResult } from "./tiles.js";
import { SAMPLES, byMajority, darkest, isAnimatedSvg, svgMovement, svgSamples, svgSize } from "./svgAnimation.js";

type PartMode = "hires" | "multicolor" | "overlay";
const MODES: readonly string[] = ["hires", "multicolor", "overlay"];
const CELL = 8;
const SCREEN = { width: 320, height: 200 };
const PART_NAME = /^[A-Za-z]\w{0,15}$/;
/** Names that the routines use themselves. */
const TAKEN = new Set(["x", "y", "col", "row", "map", "init", "draw", "clear", "animate", "first", "event", "blank"]);

const fail = (message: string, path = "$.svg"): never => { throw new ToolValidationError(message, { path }); };

/** What a part shows: the picture and its place in the body, in pixels. */
interface PartPicture { readonly image: IndexedImage; readonly x: number; readonly y: number }
interface PartSource {
  readonly name: string;
  readonly mode: PartMode;
  readonly pictures: readonly PartPicture[];
  /** Their frames number the pictures. */
  readonly animations: readonly Sequence[];
}
interface Source {
  readonly body: IndexedImage;
  /** In the order of the drawing: a later one is in front. */
  readonly parts: readonly PartSource[];
  readonly warnings: readonly string[];
}

function checkedName(name: string, known: readonly string[], path: string): string {
  if (!PART_NAME.test(name) || TAKEN.has(name)) fail(`"${name}" cannot name a sprite part; write a word of at most 16 letters and digits that is none of ${[...TAKEN].join(", ")}.`, path);
  if (known.includes(name)) fail(`Two sprite parts are named "${name}".`, path);
  return name;
}

// SVG ------------------------------------------------------------------------------------------------------------------

const isPart = (classes: string | undefined): boolean => classes !== undefined && classes.split(/\s+/).includes("sprite");
/** Whether the drawing has groups that become sprites. */
export const hasSpriteGroups = (svg: string): boolean => separate(svg).parts.length > 0;

const SHARED_ELEMENTS = new Set(["defs", "style", "symbol", "linearGradient", "radialGradient", "clipPath", "mask", "pattern", "filter", "animate", "animateColor", "animateTransform", "animateMotion", "set"]);

interface Node { readonly start: number; end: number; readonly local: string; readonly classes: string | undefined; readonly id: string | undefined; readonly parent: Node | undefined; readonly children: Node[] }

/** The drawing without its sprite groups, and each of them alone at its place. */
function separate(source: string): { body: string; parts: Array<{ id: string | undefined; classes: readonly string[]; source: string }> } {
  const svg = source.replace(/<!--[\s\S]*?-->/g, "");
  const nodes: Node[] = [];
  const stack: Node[] = [];
  for (const match of svg.matchAll(TOKEN)) {
    const tag = parseTag(match[0]);
    if (!tag) continue;
    const end = match.index + match[0].length;
    if (tag.closing) { const open = stack.pop(); if (open) open.end = end; continue; }
    const parent = stack[stack.length - 1];
    const node: Node = { start: match.index, end, local: tag.name.slice(tag.name.indexOf(":") + 1), classes: tag.attributes.get("class"), id: tag.attributes.get("id"), parent, children: [] };
    nodes.push(node);
    parent?.children.push(node);
    if (!tag.empty) stack.push(node);
  }
  const without = (ranges: readonly Node[]): string => {
    let out = "", at = 0;
    for (const { start, end } of [...ranges].sort((a, b) => a.start - b.start)) {
      if (start < at) continue;
      out += svg.slice(at, start);
      at = end;
    }
    return out + svg.slice(at);
  };
  const found = nodes.filter((node) => node.parent && isPart(node.classes));
  return {
    body: without(found),
    parts: found.map((part) => {
      const removed: Node[] = found.filter((other) => { for (let up = other.parent; up; up = up.parent) if (up === part) return true; return false; });
      for (let node = part; node.parent; node = node.parent) removed.push(...node.parent.children.filter((other) => other !== node && !SHARED_ELEMENTS.has(other.local)));
      return { id: part.id, classes: part.classes!.split(/\s+/), source: without(removed) };
    }),
  };
}

/** What only moves needs places and no further pictures, so it can go in small steps. */
const SMOOTH = "@25fps";
const onlyMoves = (svg: string): boolean => [...svg.matchAll(/<(animate\w*|set)\b[^>]*>/g)].every(([tag, name]) => name === "animateMotion" || (name === "animateTransform" && /type\s*=\s*["']translate/.test(tag!)));

/** "arm: @12fps; @8fps once": the words of each part, and those of the parts that are not named. */
function ratesOf(anim: string | undefined): (name: string) => string {
  const named = new Map<string, string>();
  let others = "";
  for (const line of (anim ?? "").split(/[;\n]/)) {
    const match = /^\s*(?:anim\s+)?(?:([A-Za-z]\w*)\s*:)?\s*(.*?)\s*$/.exec(line)!;
    if (match[1]) named.set(match[1], match[2]!);
    if (match[2] && (!match[1] || !others)) others = match[2];
  }
  return (name) => named.get(name) ?? others;
}

async function fromSvg(svg: string, options: { anim?: string }): Promise<Source> {
  const size = svgSize(svg) ?? fail('A figure with sprites needs viewBox="0 0 W H", its size in pixels.');
  const width = Math.ceil(size.width / CELL) * CELL, height = Math.ceil(size.height / CELL) * CELL;
  if (size.width > SCREEN.width || size.height > SCREEN.height) fail(`The viewBox is ${size.width} x ${size.height} pixels; the screen has ${SCREEN.width} x ${SCREEN.height}.`);
  // The pixels of the drawing stay whole when it is not a multiple of 8.
  const framed = (source: string): string => source.replace(/viewBox\s*=\s*(["'])([^"']*)\1/, (_, __, box: string) => `viewBox="${box.trim().split(/[\s,]+/).slice(0, 2).join(" ")} ${width} ${height}"`);
  const { body, parts } = separate(svg);
  if (isAnimatedSvg(body)) fail('The body of the figure is characters and stands still. Put what moves into a <g class="sprite" id="name">, with its animation inside.');
  const rate = ratesOf(options.anim);
  const warnings: string[] = [];
  const names: string[] = [];
  const movements = parts.map((part, i) => {
    const name = checkedName(part.id ?? `part${i + 1}`, names, "$.svg");
    names.push(name);
    if (!isAnimatedSvg(part.source)) return { part, name, sources: [part.source] };
    const words = rate(name);
    let movement: ReturnType<typeof svgMovement> | undefined;
    if (!words.includes("@") && onlyMoves(part.source)) {
      // A long movement would have too many steps and keeps the usual rate.
      try { movement = svgMovement(part.source, `${name}: ${SMOOTH} ${words}`); } catch (error) { if (!(error instanceof ToolValidationError)) throw error; }
    }
    movement ??= svgMovement(part.source, `${name}: ${words}`);
    warnings.push(...movement.warnings);
    return { part, name, sources: movement.sources, movement };
  });
  const unique = [...new Set([body, ...movements.flatMap((movement) => movement.sources)].map(framed))];
  const drawn = await svgSamples(unique, width, height);
  warnings.push(...drawn.warnings);
  const imageOf = (source: string): IndexedImage => drawn.images[unique.indexOf(framed(source))]!;
  return {
    body: { width, height, pixels: byMajority(imageOf(body), { left: 0, top: 0, width, height }) },
    warnings,
    parts: movements.map(({ part, name, sources, movement }): PartSource => {
      const images = sources.map(imageOf);
      const mode = (part.classes.find((word) => MODES.includes(word)) ?? (new Set(images.flatMap((image) => [...new Set(image.pixels)]).filter((color) => color !== TRANSPARENT)).size > 1 ? "multicolor" : "hires")) as PartMode;
      const pictures = crop(images, mode, name);
      return { name, mode, pictures, animations: movement ? [{ name: "move", timing: movement.timing, mode: movement.mode, frames: pictures.map((_, i) => i) }] : [] };
    }),
  };
}

interface Box { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }
function boxOf({ width, pixels }: IndexedImage): Box | undefined {
  let left = Infinity, right = -1, top = -1, bottom = -1;
  pixels.forEach((color, p) => {
    if (color === TRANSPARENT) return;
    const x = p % width, y = Math.floor(p / width);
    left = Math.min(left, x);
    right = Math.max(right, x + 1);
    if (top < 0) top = y;
    bottom = y + 1;
  });
  return right < 0 ? undefined : { left, top, right, bottom };
}

/** The pictures of a part without what is empty around them, so that what only moves needs one picture and few sprites. */
function crop(images: readonly IndexedImage[], mode: PartMode, name: string): PartPicture[] {
  const scaleX = mode === "multicolor" ? 2 : 1;
  const outline = mode === "overlay" ? darkest(images) : undefined;
  const boxes = images.map(boxOf);
  if (boxes.every((box) => !box)) fail(`The sprite part "${name}" draws nothing.`);
  const unit = SAMPLES * scaleX;
  const first = Math.min(...boxes.map((box) => box?.left ?? Infinity));
  const origin = Math.floor(first / SAMPLES) * SAMPLES;
  const cut = (whole: boolean): PartPicture[] => images.map((image, i) => {
    const box = boxes[i];
    if (!box) return { image: { width: scaleX, height: 1, pixels: new Int8Array(scaleX).fill(TRANSPARENT) }, x: Math.floor(origin / SAMPLES), y: 0 };
    // A part that only moves looks the same when the grid of its pixels moves with it; else the grid stands still.
    const left = whole ? box.left : origin + Math.floor((box.left - origin) / unit) * unit;
    const top = whole ? box.top : Math.floor(box.top / SAMPLES) * SAMPLES;
    const width = Math.ceil((box.right - left) / unit) * scaleX, height = Math.ceil((box.bottom - top) / SAMPLES);
    return { image: { width, height, pixels: byMajority(image, { left, top, width, height, scaleX }, outline) }, x: Math.round(left / SAMPLES), y: Math.round(top / SAMPLES) };
  });
  const moved = cut(true);
  const looks = new Set(moved.map(({ image }) => `${image.width},${image.pixels.join()}`)).size;
  return images.length > 1 && looks === 1 ? moved : cut(false);
}

// Pixel text and pictures ----------------------------------------------------------------------------------------------

const PLACE = /^(\s*)([A-Za-z]\w*)((?:\s+(?:hires|multicolor|overlay))*)\s+at\s+(\d+)\s*,\s*(\d+)\s*:\s*$/;
/** Whether the text has a cell that stands on another one. */
export const hasPlacedCells = (pixels: string): boolean => pixels.split(/\r?\n/).some((line) => PLACE.test(line));

const colorsIn = (blocks: readonly Block[]): number => new Set(blocks.flatMap(({ data }) => [...data]).filter((color) => color !== TRANSPARENT)).size;

function fromPixels(pixels: string, options: { anim?: string; mode?: string; mirror?: string }): Source {
  const places = new Map<string, { x: number; y: number; mode?: string }>();
  const text = pixels.split(/\r?\n/).map((line) => {
    const match = PLACE.exec(line);
    if (!match) return line;
    places.set(checkedName(match[2]!, [...places.keys()], "$.pixels"), { x: Number(match[4]), y: Number(match[5]), mode: match[3]!.trim().split(/\s+/).pop() || undefined });
    return `${match[1]}${match[2]}:`;
  }).join("\n") + (options.anim ? `\n${options.anim.split(";").map((line) => `anim ${line.trim().replace(/^anim\s+/, "")}`).join("\n")}` : "");
  const { blocks, animations } = parseSheet(text, { mirror: options.mirror });
  const owner = new Map<number, string>();
  blocks.forEach((block, i) => { if (block.name !== undefined && places.has(block.name)) owner.set(i, block.name); });
  const played = animations.map((animation) => {
    const name = animation.frames.map((frame) => owner.get(frame)).find((one) => one !== undefined) ?? fail(`anim ${animation.name}: none of its cells stands on the body; write "arm at 12,8:" above the first one.`, "$.pixels");
    for (const frame of animation.frames) if (!owner.has(frame)) owner.set(frame, name);
    return { animation, name };
  });
  const rest = blocks.filter((_, i) => !owner.has(i));
  if (rest.length !== 1) fail(`The figure needs one cell for its body${rest.length ? `; ${rest.length} cells have no place: ${rest.map((block) => block.name ?? "(no name)").join(", ")}. Give sprites a place, "arm at 12,8:", or show them in an anim line with one that has it` : ""}.`, "$.pixels");
  // Several colours mean double-width pixels, and the whole text is drawn with the same ones.
  const plain = blocks.filter((_, i) => !places.get(owner.get(i) ?? "")?.mode);
  const scale = (options.mode === undefined ? plain.some((block) => colorsIn([block]) > 1) : options.mode === "multicolor") ? 2 : 1;
  const imageOf = (block: Block, scaleX: number): IndexedImage => ({
    width: block.width * scaleX, height: block.height,
    pixels: Int8Array.from({ length: block.width * scaleX * block.height }, (_, p) => block.data[Math.floor(p / (block.width * scaleX)) * block.width + Math.floor((p % (block.width * scaleX)) / scaleX)]!),
  });
  return {
    body: imageOf(rest[0]!, scale), warnings: [],
    parts: [...places].map(([name, place]): PartSource => {
      const mine = blocks.map((_, i) => i).filter((i) => owner.get(i) === name);
      const mode = (place.mode ?? (scale === 2 && colorsIn(mine.map((i) => blocks[i]!)) > 1 ? "multicolor" : "hires")) as PartMode;
      // The cells of a part are drawn like the body, unless its mode has single pixels.
      const scaleX = mode === "multicolor" ? 2 : place.mode ? 1 : scale;
      return {
        name, mode, pictures: mine.map((i) => ({ image: imageOf(blocks[i]!, scaleX), x: place.x * scale, y: place.y })),
        animations: played.filter((one) => one.name === name).map(({ animation }) => ({ ...animation, frames: animation.frames.map((frame) => mine.indexOf(frame)) })),
      };
    }),
  };
}

const PICTURE_PART = /^([A-Za-z]\w*)((?:\s+(?:hires|multicolor|overlay))*)\s+(\d+)\s*,\s*(\d+)\s+(\d+)x(\d+)(?:\s+x(\d+))?(?:\s+at\s+(\d+)\s*,\s*(\d+))?((?:\s+(?:@\w+|once|pingpong))*)$/;
const PARTS_FORM = 'parts is "body 0,0 96x120; arm 96,0 24x42 x4 at 60,30 @8fps": name, place and size in the picture, number of pictures side by side, place on the body, rate';

function fromPicture(image: IndexedImage, parts: string): Source {
  const areas = parts.split(/[;\n]/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const match = PICTURE_PART.exec(line) ?? fail(`"${line}": ${PARTS_FORM}.`, "$.parts");
    const [x, y, width, height, count] = [match[3], match[4], match[5], match[6], match[7] ?? "1"].map(Number) as [number, number, number, number, number];
    if (!width || !height || !count || x + width * count > image.width || y + height > image.height) fail(`"${line}" is not inside the picture of ${image.width} x ${image.height} pixels.`, "$.parts");
    return { name: match[1]!, mode: match[2]!.trim().split(/\s+/).pop() || undefined, x, y, width, height, count, at: match[8] === undefined ? undefined : { x: Number(match[8]), y: Number(match[9]) }, words: match[10]!.trim().split(/\s+/).filter(Boolean) };
  });
  const cut = (x0: number, y0: number, width: number, height: number): IndexedImage => ({ width, height, pixels: Int8Array.from({ length: width * height }, (_, p) => image.pixels[(y0 + Math.floor(p / width)) * image.width + x0 + (p % width)]!) });
  const frame = areas.find((area) => area.name === "body") ?? { x: 0, y: 0, width: image.width, height: image.height };
  const body = cut(frame.x, frame.y, frame.width, frame.height);
  const names: string[] = [];
  const sources = areas.filter((area) => area.name !== "body").map((area): PartSource => {
    names.push(checkedName(area.name, names, "$.parts"));
    const at = area.at ?? { x: area.x - frame.x, y: area.y - frame.y };
    if (at.x < 0 || at.y < 0 || at.x + area.width > frame.width || at.y + area.height > frame.height) fail(`${area.name} would stand outside of the body; give its place with "at X,Y".`, "$.parts");
    const pictures = Array.from({ length: area.count }, (_, i) => ({ image: cut(area.x + i * area.width, area.y, area.width, area.height), ...at }));
    // A part that is taken from the body leaves a hole there.
    if (!area.at) for (let y = 0; y < area.height; y += 1) body.pixels.fill(TRANSPARENT, (at.y + y) * frame.width + at.x, (at.y + y) * frame.width + at.x + area.width);
    const several = new Set(pictures.flatMap((picture) => [...picture.image.pixels]).filter((color) => color !== TRANSPARENT)).size > 1;
    let played: ReturnType<typeof parseSequence>;
    try { played = parseSequence(area.words); } catch (error) { return fail(`${area.name}: ${(error as Error).message}.`, "$.parts"); }
    return {
      name: area.name, mode: (area.mode ?? (several ? "multicolor" : "hires")) as PartMode, pictures,
      animations: area.count > 1 ? [{ name: "move", timing: played.timing, mode: played.mode, frames: pictures.map((_, i) => i) }] : [],
    };
  });
  return { body, parts: sources, warnings: [] };
}

// The figure -----------------------------------------------------------------------------------------------------------

export interface CompositeOptions {
  readonly svg?: string;
  readonly pixels?: string;
  readonly image?: IndexedImage;
  readonly parts?: string;
  readonly anim?: string;
  readonly mode?: "hires" | "multicolor";
  readonly mirror?: string;
  readonly background?: number;
  readonly sharedColors?: readonly [number, number];
}

export interface Composite {
  readonly body: ConvertTilesResult;
  /** Number of the character without a pixel. */
  readonly blank: number;
  readonly parts: readonly FigurePart[];
  readonly plan: FigurePlan;
  readonly shared: readonly [number, number];
  readonly clashes: readonly ClashEntry[];
  readonly warnings: readonly string[];
}

/** Adds rows and columns of paper up to whole characters. */
function wholeCharacters(image: IndexedImage): IndexedImage {
  const width = Math.ceil(image.width / CELL) * CELL, height = Math.ceil(image.height / CELL) * CELL;
  if (width > SCREEN.width || height > SCREEN.height) fail(`The body is ${image.width} x ${image.height} pixels; the screen has ${SCREEN.width} x ${SCREEN.height}.`, "$.pixels");
  const pixels = new Int8Array(width * height).fill(TRANSPARENT);
  for (let y = 0; y < image.height; y += 1) pixels.set(image.pixels.subarray(y * image.width, (y + 1) * image.width), y * width);
  return { width, height, pixels };
}

/** The body in the mode that changes fewer pixels, unless one is asked for. */
function bodyOf(image: IndexedImage, options: CompositeOptions, background: number): ConvertTilesResult {
  const wrong = (result: ConvertTilesResult): number => renderTileSet(result.set).pixels.reduce((sum, color, p) => sum + (color === (image.pixels[p] === TRANSPARENT ? background : image.pixels[p]) ? 0 : 1), 0);
  const modes = options.mode ? [options.mode] : ["hires", "multicolor"] as const;
  const results = modes.map((mode) => convertTiles(image, { colorMode: "char", mode, background }));
  return results.sort((a, b) => wrong(a) - wrong(b))[0]!;
}

export async function composite(options: CompositeOptions): Promise<Composite> {
  const source = options.svg !== undefined ? await fromSvg(options.svg, options) : options.pixels !== undefined ? fromPixels(options.pixels, options) : fromPicture(options.image!, options.parts ?? "");
  if (!source.parts.length) fail(`The figure has no sprite parts. ${PARTS_FORM}.`, "$.parts");
  const background = options.background ?? 0;
  const converted = bodyOf(wholeCharacters(source.body), options, background);
  const bytes = [...converted.set.charset.bytes];
  let blank = Array.from({ length: bytes.length / CELL }, (_, char) => char).find((char) => bytes.slice(char * CELL, (char + 1) * CELL).every((byte) => byte === 0)) ?? -1;
  if (blank < 0) {
    blank = bytes.length / CELL;
    if (blank >= MAX_CHARS) fail(`The body needs all ${MAX_CHARS} characters, and none is left for the empty place around it. Use larger flat areas.`);
    bytes.push(...new Array<number>(CELL).fill(0));
  }
  const body: ConvertTilesResult = { ...converted, charsUsed: bytes.length / CELL, set: { ...converted.set, charset: { glyphs: bytes.length / CELL, bytes: Uint8Array.from(bytes) } } };

  // The front part first, because the sprite with the lower number covers the others.
  const front = [...source.parts].reverse();
  const grids: Grid[] = [];
  const groups: number[] = [];
  const drafts = front.map((part, at) => {
    const wide = Math.max(...part.pictures.map(({ image }) => image.width)), high = Math.max(...part.pictures.map(({ image }) => image.height));
    const columns = Math.ceil(wide / SPRITE_WIDTH), rows = Math.ceil(high / SPRITE_HEIGHT);
    const outline = part.mode === "overlay" ? darkest(part.pictures.map(({ image }) => image)) : undefined;
    const pieces: Array<{ x: number; y: number; multicolor: boolean; grids: number[] }> = [];
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const layers = part.pictures.map(({ image }) => {
          const color = (x: number, y: number): number => {
            const sx = column * SPRITE_WIDTH + x, sy = row * SPRITE_HEIGHT + y;
            return sx < image.width && sy < image.height ? image.pixels[sy * image.width + sx]! : TRANSPARENT;
          };
          if (outline !== undefined) { const pair = overlayPair(color, outline); return [pair.outline, pair.fill]; }
          const width = gridWidth(part.mode === "multicolor"), step = SPRITE_WIDTH / width;
          return [Int8Array.from({ length: width * SPRITE_HEIGHT }, (_, p) => {
            const x = (p % width) * step, y = Math.floor(p / width);
            return step === 2 && color(x, y) === TRANSPARENT ? color(x + 1, y) : color(x, y);
          })];
        });
        layers[0]!.forEach((_, layer) => {
          // A place that is empty in every picture needs no sprite.
          if (layers.every((list) => list[layer]!.every((color) => color === TRANSPARENT))) return;
          const multicolor = part.mode === "multicolor" || (part.mode === "overlay" && layer === 1);
          const piece = { x: column * SPRITE_WIDTH, y: row * SPRITE_HEIGHT, multicolor, grids: [] as number[] };
          const group = at * 1000 + pieces.length;
          layers.forEach((list, frame) => {
            piece.grids.push(grids.length);
            groups.push(group);
            grids.push({ pixels: list[layer]!, multicolor, frame, layer: part.mode !== "overlay" ? "single" : layer ? "fill" : "outline", x: piece.x, y: piece.y });
          });
          pieces.push(piece);
        });
      }
    }
    return { part, pieces };
  });
  const { set, clashes } = colorGrids(grids, options.sharedColors, (index) => groups[index]!);

  const spans: Span[] = [];
  const parts = drafts.map(({ part, pieces }): FigurePart => {
    // A state is a picture at a place; equal ones are one.
    const keys = part.pictures.map(({ x, y }, i) => `${x},${y},${pieces.map((piece) => set.sprites[piece.grids[i]!]!.bytes.join()).join(";")}`);
    const states = [...new Set(keys)].map((key) => keys.indexOf(key));
    const places = states.map((i) => ({ x: part.pictures[i]!.x, y: part.pictures[i]!.y }));
    for (const piece of pieces) {
      const tops = places.map(({ y }) => y + piece.y);
      spans.push({ part: part.name, x: piece.x, top: Math.min(...tops), bottom: Math.max(...tops) + SPRITE_HEIGHT - 1, tops });
    }
    return {
      name: part.name, pictures: states.length, places,
      animations: states.length > 1 ? part.animations.map((animation) => ({ ...animation, frames: animation.frames.map((frame) => states.indexOf(keys.indexOf(keys[frame]!))) })) : [],
      pieces: pieces.map((piece) => ({ x: piece.x, y: piece.y, multicolor: piece.multicolor, bytes: states.map((i) => set.sprites[piece.grids[i]!]!.bytes), colors: states.map((i) => set.sprites[piece.grids[i]!]!.color) })),
    };
  });
  // A black outline on black paper is meant.
  const warnings = [...source.warnings, ...body.warnings.filter((text) => options.background !== undefined || !/^(Transparent pixels became paper|With background|\d+ multicolor pixel pair)/.test(text))];
  return { body, blank, parts, plan: planFigure(spans), shared: set.shared, clashes: [...body.clashes, ...clashes], warnings };
}

/** The whole figure as it shows when each part has the given picture. */
export function compositePicture({ body, parts, plan, shared }: Composite, pictureOf: (part: FigurePart) => number): IndexedImage {
  const { width, height, pixels } = renderTileSet(body.set);
  const pieces = parts.flatMap((part) => part.pieces.map((piece) => ({ part, piece }))).map((entry, i) => ({ ...entry, slot: plan.slots[i]! }));
  for (const { part, piece } of pieces.sort((a, b) => b.slot - a.slot)) {
    const state = pictureOf(part);
    const { x, y } = part.places![state]!;
    decodeSprite({ bytes: piece.bytes[state]!, color: piece.colors[state]!, multicolor: piece.multicolor, frame: 0, layer: "single", sourceX: 0, sourceY: 0 }, shared).forEach((color, p) => {
      const px = x + piece.x + (p % SPRITE_WIDTH), py = y + piece.y + Math.floor(p / SPRITE_WIDTH);
      if (color !== TRANSPARENT && px < width && py < height) pixels[py * width + px] = color;
    });
  }
  return { width, height, pixels };
}

/** The picture of each part at some moments, spread over the longest animation. */
export function compositeMoments(figure: Composite, most: number): Array<(part: FigurePart) => number> {
  const shownAt = (part: FigurePart, frame: number): number => {
    const animation = part.animations[0];
    if (!animation) return 0;
    const steps = stepsOf(animation), lasts = durations(animation.timing, PAL_HZ, steps.length);
    let left = animation.mode === "once" ? frame : frame % lasts.reduce((sum, one) => sum + one, 0);
    const step = lasts.findIndex((one) => (left -= one) < 0);
    return steps[step < 0 ? steps.length - 1 : step]!;
  };
  const length = Math.max(0, ...figure.parts.map((part) => (part.animations[0] ? durations(part.animations[0].timing, PAL_HZ, stepsOf(part.animations[0]).length).reduce((sum, one) => sum + one, 0) : 0)));
  const count = length ? most : 1;
  return Array.from({ length: count }, (_, i) => (part: FigurePart) => shownAt(part, Math.floor((i * length) / count)));
}

const ROW_CYCLES = 120;

/** Cycles of `<name>_draw` and `<name>_clear`. */
function bodyCycles(width: number, height: number): { draw: number; clear: number } {
  return { draw: 90 + height * (ROW_CYCLES + 26 * width), clear: 90 + height * (ROW_CYCLES / 2 + 11 * width) };
}

export const compositeUse = (name: string): string =>
  `jsr ${name}_init, set ${name}_col and ${name}_row (upper left character), jsr ${name}_draw; then jsr ${name}_animate once per video frame at raster line 251`;

export function compositeInclude(name: string, figure: Composite): { text: string; sprites: FigureCode; draw: number; bytes: number } {
  const p = `${name}_`;
  const { body, blank, parts, plan, shared } = figure;
  const { set } = body;
  const sprites = figureInclude(p, parts, plan, shared, true);
  const [width, height] = [set.mapColumns, set.mapRows];
  const { draw, clear } = bodyCycles(width, height);
  const chars = set.map.map((tile) => set.tiles[tile]!.chars[0]!), colors = set.map.map((tile) => set.tiles[tile]!.colors[0]!);
  const padding = (64 - (set.charset.bytes.length % 64)) % 64;
  const add = (label: string, offset: number, value: string): string[] => [`    lda ${label} + ${offset}`, "    clc", `    adc ${value}`, `    sta ${label} + ${offset}`, `    bcc *+5`, `    inc ${label} + ${offset + 1}`];
  const text = [
    `; ${name}: a figure of ${width} x ${height} characters with ${parts.length} sprite part(s): ${[...parts].reverse().map((part) => part.name).join(", ")}; from convert_tiles`,
    `; Set *= to a multiple of 2048 in the VIC bank before including this file; it begins with the charset and ${sprites.blocks} x 64 bytes of sprites.`,
    `; ${compositeUse(name)}.`,
    `; It must stand whole on the screen. To move it: jsr ${p}clear, change ${p}col or ${p}row, jsr ${p}draw.`,
    `; Cycles at most, and what the VIC takes: ${p}animate ${sprites.cycles}, ${p}draw ${draw}, ${p}clear ${clear}. All change A, X and Y.`,
    ...(plan.events.length ? [`; ${p}init turns on a raster interrupt and turns the timer interrupt of the KERNAL (keyboard, TI) off; ${plan.events.length} interrupt(s) a frame, each at most ${sprites.interruptCycles} cycles.`] : []),
    `; ${p}init shows this charset on the screen at $0400. Its characters are those of the figure; ${p}blank is empty: fill the screen with it.`,
    `${p}chars = ${body.charsUsed}`, `${p}blank = ${blank}`, `${p}width = ${width}`, `${p}height = ${height}`, `${p}screen = $0400`,
    `${p}charset:`, ...byteLines([...set.charset.bytes, ...new Array<number>(padding).fill(0)], 16),
    ...sprites.data,
    `${p}map:`, ...byteLines(chars, width), `${p}colors:`, ...byteLines(colors, width),
    `${p}col:    ; place of the upper left character`, "    .byte 0", `${p}row:`, "    .byte 0",
    ...sprites.code.map((line) => (line === `${p}init:` ? [
      line, "    lda $d018", "    and #$f0", `    ora #((${p}charset & $3800) >> 10)`, "    sta $d018",
      "    lda $d016", `    and #$ef`, ...(set.shared ? ["    ora #$10"] : []), "    sta $d016", `    lda #${set.background}`, "    sta $d021",
      ...(set.shared ? [`    lda #${set.shared[0]}`, "    sta $d022", `    lda #${set.shared[1]}`, "    sta $d023"] : []),
    ].join("\n") : line)),
    `${p}draw:`, `    jsr ${p}where`,
    `    sta ${p}to_screen + 2`, "    clc", `    adc #$d8 - >${p}screen`, `    sta ${p}to_color + 2`, `    sty ${p}to_screen + 1`, `    sty ${p}to_color + 1`,
    `    lda #<${p}map`, `    sta ${p}from_map + 1`, `    lda #>${p}map`, `    sta ${p}from_map + 2`,
    `    lda #<${p}colors`, `    sta ${p}from_color + 1`, `    lda #>${p}colors`, `    sta ${p}from_color + 2`, `    ldx #${height}`,
    `${p}draw_row:`, `    ldy #${width - 1}`,
    `${p}from_map:`, "    lda $ffff,y", `${p}to_screen:`, "    sta $ffff,y", `${p}from_color:`, "    lda $ffff,y", `${p}to_color:`, "    sta $ffff,y",
    "    dey", `    bpl ${p}from_map`,
    ...add(`${p}from_map`, 1, `#${width}`), ...add(`${p}from_color`, 1, `#${width}`), ...add(`${p}to_screen`, 1, "#40"), ...add(`${p}to_color`, 1, "#40"),
    "    dex", `    bne ${p}draw_row`, "    rts",
    `${p}clear:`, `    jsr ${p}where`, `    sta ${p}to_clear + 2`, `    sty ${p}to_clear + 1`, `    ldx #${height}`,
    `${p}clear_row:`, `    ldy #${width - 1}`, `    lda #${p}blank`, `${p}to_clear:`, "    sta $ffff,y", "    dey", `    bpl ${p}to_clear`,
    ...add(`${p}to_clear`, 1, "#40"), "    dex", `    bne ${p}clear_row`, "    rts",
    // 40 * row = 4 * (2 * (4 * row + row)).
    `${p}where:    ; A and Y: the address of the upper left character, high and low byte`,
    `    lda ${p}row`, "    asl a", "    asl a", "    clc", `    adc ${p}row`, "    asl a", `    sta ${p}where_lo`, "    lda #0", `    sta ${p}where_hi`,
    `    asl ${p}where_lo`, `    rol ${p}where_hi`, `    asl ${p}where_lo`, `    rol ${p}where_hi`,
    `    lda ${p}where_lo`, "    clc", `    adc ${p}col`, "    tay", `    lda ${p}where_hi`, `    adc #>${p}screen`, "    rts",
    `${p}where_lo:`, "    .byte 0", `${p}where_hi:`, "    .byte 0", "",
  ].join("\n");
  return { text, sprites, draw, bytes: set.charset.bytes.length + padding + 64 * sprites.blocks };
}

