// Named pictures as the cells of a sheet: svg:"snail, owl" or markup with <use href="snail"/>, still or in the steps of a
// movement. The result has the form of a sheet of pixel text, so that files, sequences and previews are the same.
import { ToolValidationError } from "../tools/errors.js";
import { rasteriseSvgFrames } from "../svgPicture.js";
import { MAX_CELLS, parseSheet, sheetOf, storedOnce, type Block } from "./drawing.js";
import { MOTION_NAMES, motionOf, movementOf, stepsAt } from "./pictureMotion.js";
import { reduceTogether, type ReduceOptions, type Samples } from "./pictureReduce.js";
import { MATERIAL_STEPS, materialPicture, moves, paintMaterial } from "./materials.js";
import { cellSvg, expandPictures, markupCell, usesPictures, warped, wholeOf, type PictureItem } from "./pictures.js";
import { toned } from "./pictureTone.js";
import { TRANSPARENT, type IndexedImage } from "./model.js";
import type { Sequence } from "./playback.js";

export interface PictureSheetOptions {
  readonly width: number;
  readonly height: number;
  readonly kind: ReduceOptions["kind"];
  readonly anim?: string;
  readonly shared?: readonly [number, number];
  readonly ownColors?: number;
  readonly paper?: number;
}
export interface PictureSheet extends IndexedImage { readonly blocks: Block[]; readonly animations: Sequence[]; readonly shared?: readonly [number, number]; /** The background that was chosen, for tiles without holes. */ readonly paper?: number; readonly warnings: string[] }

const fail = (message: string): never => { throw new ToolValidationError(message, { path: "$.anim" }); };

/** Samples of a pixel in each direction: fewer for large figures, where a pixel is a small part of the picture. */
const samplesFor = (width: number, height: number): number => (width * height <= 2304 ? 8 : width * height <= 9216 ? 6 : 4);

/** The pictures of a `width` x `height` viewBox, sampled, and reduced together. */
async function reduced(sources: readonly string[], options: PictureSheetOptions & Pick<ReduceOptions, "groupOf" | "symmetric"> & { readonly tone?: (index: number) => number | undefined } & Pick<ReduceOptions, "exact">): Promise<{ pictures: Int8Array[]; tiles: Int8Array[]; paper?: number; shared?: readonly [number, number]; warnings: string[] }> {
  const { width, height } = options;
  const samples = samplesFor(width, height);
  const unique = [...new Set(sources)];
  const sized = unique.map((source) => {
    const end = source.indexOf(">", source.search(/<svg[\s>]/));
    const root = source.slice(0, end).replace(/\s(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*')/g, "");
    return `${root} width="${width * samples}" height="${height * samples}"${source.slice(end)}`;
  });
  const rasters = !sized.length ? [] : await rasteriseSvgFrames(sized, { natural: Math.max(width, height) * samples, preserveAspect: true });
  const { groupOf } = options;
  const firstOf = unique.map((source) => sources.indexOf(source));
  const { pictures, tiles, paper, shared } = reduceTogether(rasters.map((raster, i): Samples => { const tone = options.kind === "hires" ? undefined : options.tone?.(firstOf[i]!); return tone === undefined ? raster : toned(raster, tone, samples); }), {
    width, height, samples, kind: options.kind, shared: options.shared, ownColors: options.ownColors, paper: options.paper, symmetric: options.symmetric, exact: options.exact,
    ...(groupOf ? { groupOf: (index: number) => groupOf(firstOf[index]!) } : {}),
  });
  return { pictures: sources.map((source) => pictures[unique.indexOf(source)]!), tiles, ...(paper === undefined ? {} : { paper }), shared, warnings: [...new Set(rasters.flatMap((raster) => raster.warnings))] };
}

/** The drawing function for an animated svg that holds named pictures: its steps keep their colours. */
export const reduceMoments = (kind: ReduceOptions["kind"], shared?: readonly [number, number]) => (sources: readonly string[], { width, height }: { width: number; height: number }): Promise<{ pictures: Int8Array[]; warnings: string[] }> =>
  reduced(sources, { width, height, kind, shared, groupOf: () => 0, symmetric: false });

interface Part { readonly name?: string; readonly words: string[] }
const partsOf = (anim: string): Part[] => anim.split(/[;\n]/).map((part) => part.trim().replace(/^anim\s+/, "")).filter(Boolean).map((part) => {
  const [, name, rest] = /^(?:([A-Za-z]\w*)\s*:)?(.*)$/s.exec(part)!;
  return { ...(name !== undefined ? { name } : {}), words: rest!.trim().split(/[\s,]+/).filter(Boolean) };
});

/** Whether `anim` names a movement, such as "walk: walk @8fps". */
export const namesMotion = (anim: string | undefined): boolean => anim !== undefined && partsOf(anim).some(({ words }, i, parts) => {
  // "left: walk flip" after "walk: 1-3" mirrors that sequence.
  const mirrors = words.length === 2 && words[1] === "flip" && parts.slice(0, i).some(({ name }) => name === words[0]);
  return !mirrors && words.some((word) => motionOf(word.toLowerCase()) !== undefined);
});

const isTiming = (word: string): boolean => /^@/.test(word) || word === "once" || word === "pingpong";
/** Pictures per second when the call names no rate. */
const RATE = 8;
function rateOf(words: readonly string[]): number {
  const [, value, unit] = words.map((word) => /^@(\d+)(fps)?$/.exec(word)).find(Boolean) ?? [];
  return value === undefined ? RATE : unit ? Number(value) : 50 / Math.max(1, Number(value));
}

const labelOf = (text: string): string => text.replace(/[^A-Za-z0-9]+(.)?/g, (_, next: string | undefined) => (next ?? "").toUpperCase()).replace(/^(\d)/, "p$1");

interface Cell { readonly source: string; readonly group: string; /** One ink that a hires character can have. */ readonly single?: boolean; /** The colour of a picture of one ink. */ readonly tone?: number; /** A material, drawn in colours of the C64. */ readonly pixels?: Int8Array }

/** Cells and sequences before they are drawn: for each part a movement of every picture, or the words as they are. */
class Plan {
  readonly cells: Cell[] = [];
  readonly lines: string[] = [];
  add(sources: readonly string[], group: string, item?: PictureItem): number[] {
    const tone = item?.picture.mono ? item.color ?? item.picture.natural : undefined;
    return sources.map((source) => this.cells.push({ source, group, ...(tone === undefined ? {} : { tone, single: item!.color !== undefined && tone < 8 && !item!.picture.winged }) }));
  }
  paint(steps: readonly Int8Array[], group: string): number[] { return steps.map((pixels) => this.cells.push({ source: "", group, pixels })); }
}

/** svg:"snail, owl": one cell for each name, or the steps of its movements. */
function planNames(items: readonly PictureItem[], options: PictureSheetOptions): Plan {
  const { width, height } = options;
  // "animated water" moves without a word in anim.
  const flowing = options.anim === undefined && items.some((item) => item.animated);
  const anim = options.anim ?? (flowing ? "flow: flow @6fps" : undefined);
  const plan = new Plan();
  /** A tile of a material; `t` is the time of its movement. */
  const painted = ({ material, color }: PictureItem, t: number): Int8Array => paintMaterial(material!.kind, material!.version, width, height, options.kind === "hires" ? 1 : 2, t, color);
  const asTile = (item: PictureItem): boolean => item.material !== undefined && options.ownColors === 8 && options.kind === "multicolor";
  const flows = (item: PictureItem): boolean => item.material !== undefined && moves(item.material.kind, item.material.version);
  const parts = anim === undefined ? [] : partsOf(anim);
  const labels = items.map((item, i) => { const label = labelOf(item.subject); return items.findIndex((other) => other.subject === item.subject) === i ? label : `${label}${i + 1}`; });
  const moving = parts.map(({ words }) => words.find((word) => motionOf(word.toLowerCase())));
  const ofItem = (words: readonly string[], item: PictureItem): boolean => words.every((word) => item.subject.split(" ").includes(word.toLowerCase()));
  const chosen = parts.map(({ words }, i) => {
    const named = words.filter((word) => !isTiming(word) && word !== moving[i] && word !== "flip");
    // What the caller drew, and a material that does not flow, stand still.
    if (!moving[i] || !named.length) return items.flatMap((item, index) => (moving[i] && ((flowing && !item.animated) || item.markup !== undefined || (item.material && !flows(item))) ? [] : [index]));
    const found = items.flatMap((item, index) => (ofItem(named, item) ? [index] : []));
    return found.length ? found : fail(`anim "${words.join(" ")}": write "name: movement @rate", with a movement of ${MOTION_NAMES.join(", ")}.`);
  });
  const pass = parts.some(({ words }, i) => !moving[i] && !(words.includes("flip") && words.length <= 2));
  const still = items.map((item, index) => {
    if (!pass && parts.some((_, i) => moving[i] && chosen[i]!.includes(index))) return undefined;
    if (item.markup !== undefined) return plan.add([markupCell(item.markup, width, height)], `${index}`)[0]!;
    if (asTile(item)) return plan.paint([painted(item, 0)], `${index}`)[0]!;
    const shapes = warped(item.picture, undefined, item.flip);
    return plan.add([cellSvg(item, shapes, wholeOf(item.picture), width, height)], `${index}`, item)[0]!;
  });
  const known = new Set<string>();
  parts.forEach(({ name, words }, i) => {
    const timing = words.filter(isTiming);
    const motion = moving[i] ? motionOf(moving[i]!.toLowerCase())! : undefined;
    const given = name ?? motion ?? `anim${i + 1}`;
    const full = (index: number): string => (chosen[i]!.length > 1 ? `${labels[index]}${given[0]!.toUpperCase()}${given.slice(1)}` : given);
    // "left: walk flip" mirrors the sequence walk; its pictures are the same ones, mirrored.
    const base = words[0]!;
    if (words.includes("flip") && known.has(base) && words.length <= 2) {
      for (const index of chosen[i]!) plan.lines.push(`anim ${full(index)}: ${items.length > 1 ? `${labels[index]}${base[0]!.toUpperCase()}${base.slice(1)}` : base} flip`);
      return;
    }
    if (motion) {
      for (const index of chosen[i]!) {
        const item = items[index]!;
        const pose = (): number[] => {
          const { steps, box } = movementOf(item.picture, motion, stepsAt(rateOf(words)), item.flip !== words.includes("flip"));
          return plan.add(steps.map((shapes) => cellSvg(item, shapes, box, width, height)), `${index}`, item);
        };
        const times = Array.from({ length: MATERIAL_STEPS }, (_, step) => step / MATERIAL_STEPS);
        const numbers = !flows(item) ? pose() : asTile(item) ? plan.paint(times.map((t) => painted(item, t)), `${index}`)
          : plan.add(times.map((t) => { const picture = materialPicture(item.material!.kind, item.material!.version, t); return cellSvg({ ...item, picture }, picture.shapes, wholeOf(picture), width, height); }), `${index}`);
        plan.lines.push(`anim ${full(index)}: ${numbers.join(" ")} ${timing.length && timing.some((word) => word.startsWith("@")) ? timing.join(" ") : [`@${RATE}fps`, ...timing].join(" ")}`);
      }
      known.add(given);
      return;
    }
    if (!words.length || (words.every(isTiming) && items.length === 1)) fail(`anim needs a movement for a named picture: "walk: walk @8fps; left: walk flip". Movements: ${MOTION_NAMES.join(", ")}.`);
    const refs = words.map((word) => {
      if (isTiming(word) || /^\d+(?:-\d+)?$/.test(word) || word === "flip") return word;
      const index = labels.findIndex((label) => label.toLowerCase() === word.toLowerCase());
      return index >= 0 ? String(still[index]) : fail(`anim "${word}" is no movement and no picture of svg. Movements: ${MOTION_NAMES.join(", ")}.`);
    });
    plan.lines.push(`anim ${given}: ${refs.every(isTiming) ? `1-${items.length} ` : ""}${refs.join(" ")}`);
    known.add(given);
  });
  return plan;
}

/** Markup with named pictures and a movement: they move and what the caller drew stands still. */
function planMarkup(svg: string, { anim }: PictureSheetOptions): { plan: Plan; items: PictureItem[] } {
  const plan = new Plan();
  let items: PictureItem[] = [];
  const known = new Set<string>();
  partsOf(anim!).forEach(({ name, words }) => {
    const word = words.find((text) => motionOf(text.toLowerCase()));
    const motion = word && motionOf(word.toLowerCase())!;
    const given = name ?? motion ?? "left";
    if (words.includes("flip") && known.has(words[0]!)) { plan.lines.push(`anim ${given}: ${words[0]} flip`); return; }
    if (!motion) return fail(`anim "${words.join(" ")}": a movement of the named pictures is one of ${MOTION_NAMES.join(", ")}.`);
    const count = stepsAt(rateOf(words));
    const sources = Array.from({ length: count }, (_, step) => {
      const placed = expandPictures(svg, (item) => { const { steps, box } = movementOf(item.picture, motion, count, item.flip); return { shapes: steps[step]!, box }; });
      items = placed.items;
      return placed.svg;
    });
    const timing = words.filter(isTiming);
    plan.lines.push(`anim ${given}: ${plan.add(sources, "0").join(" ")}${words.includes("flip") ? "" : ""} ${timing.some((text) => text.startsWith("@")) ? timing.join(" ") : [`@${RATE}fps`, ...timing].join(" ")}`);
    known.add(given);
  });
  return { plan, items };
}

async function drawn(plan: Plan, options: PictureSheetOptions, symmetric: boolean): Promise<PictureSheet> {
  const { width, height, kind } = options;
  if (plan.cells.length > MAX_CELLS) fail(`The movements give ${plan.cells.length} pictures; the limit is ${MAX_CELLS}. Use a lower rate or fewer names.`);
  const groups = [...new Set(plan.cells.map((cell) => cell.group))];
  const moving = plan.lines.length > 0 && plan.cells.length > groups.length;
  const draw = (cells: readonly Cell[], more: Partial<PictureSheetOptions & Pick<ReduceOptions, "exact">> = {}) => reduced(cells.map((cell) => cell.source), {
    ...options, ...more, symmetric, tone: (index: number) => cells[index]!.tone, ...(moving ? { groupOf: (index: number) => groups.indexOf(cells[index]!.group) } : {}),
  });
  // Beside multicolor characters, a picture of one colour keeps its single pixels: its characters are hires.
  const fine = kind === "multicolor" && options.ownColors === 8 && plan.cells.some((cell) => cell.single);
  const painted = plan.cells.filter((cell) => cell.pixels), pictured = plan.cells.filter((cell) => !cell.pixels);
  const sharp = pictured.filter((cell) => fine && cell.single), coarse = pictured.filter((cell) => !sharp.includes(cell));
  const main = coarse.length || painted.length ? await draw(coarse, { ...(sharp.length ? { paper: options.paper ?? 0 } : {}), exact: painted.map(({ pixels, group }) => ({ pixels: pixels!, group: groups.indexOf(group) })) }) : undefined;
  const other = sharp.length ? await draw(sharp, { kind: "hires" }) : undefined;
  const pictures = plan.cells.map((cell) => (cell.pixels ? main!.tiles[painted.indexOf(cell)]! : sharp.includes(cell) ? other!.pictures[sharp.indexOf(cell)]! : main!.pictures[coarse.indexOf(cell)]!));
  const shared = main?.shared, warnings = [...new Set([...(main?.warnings ?? []), ...(other?.warnings ?? [])])];
  const scaleX = kind === "multicolor" && !fine ? 2 : 1;
  const text = pictures.map((picture, i) => `p${i + 1}:\n${Array.from({ length: height }, (_, y) => Array.from({ length: Math.ceil(width / scaleX) }, (__, x) => {
    const color = picture[y * width + x * scaleX]!;
    return color === TRANSPARENT ? "." : color.toString(16);
  }).join("")).join("\n")}`);
  const { blocks, animations } = storedOnce(parseSheet([...text, plan.lines.join("\n")].join("\n\n"), { width: Math.ceil(width / scaleX), height }));
  return { ...sheetOf(blocks, scaleX), blocks, animations, warnings, ...(main?.paper === undefined ? {} : { paper: main.paper }), ...(shared ? { shared } : {}) };
}

/** The cells of named pictures. */
export const nameSheet = (items: readonly PictureItem[], options: PictureSheetOptions): Promise<PictureSheet> => drawn(planNames(items, options), options, true);

/** The steps of a movement of the named pictures in markup. */
export const markupSheet = (svg: string, options: PictureSheetOptions): Promise<PictureSheet> => {
  if (!usesPictures(svg)) fail(`A movement such as "walk" bends a named picture: svg:"snail", or <use href="snail"/> in the markup.`);
  return drawn(planMarkup(svg, options).plan, options, false);
};

/** Still markup that holds named pictures, cut into cells. */
export async function cellSheet(svg: string, size: { width: number; height: number }, options: PictureSheetOptions): Promise<PictureSheet> {
  const columns = Math.max(1, Math.floor(size.width / options.width)), rows = Math.max(1, Math.floor(size.height / options.height));
  const plan = new Plan();
  for (let y = 0; y < rows; y += 1) for (let x = 0; x < columns; x += 1) {
    plan.add([columns * rows === 1 ? svg : `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${options.width} ${options.height}"><svg x="${-x * options.width}" y="${-y * options.height}" width="${size.width}" height="${size.height}" viewBox="0 0 ${size.width} ${size.height}">${svg.slice(svg.indexOf(">", svg.search(/<svg[\s>]/)) + 1)}</svg>`], `${y * columns + x}`);
  }
  return drawn(plan, options, false);
}
