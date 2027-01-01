// Named pictures as the cells of a sheet: svg:"snail, owl" or markup with <use href="snail"/>, still or in the steps of a
// movement. The result has the form of a sheet of pixel text, so that files, sequences and previews are the same.
import { ToolValidationError } from "../tools/errors.js";
import { TOKEN, parseTag, rasteriseSvgFrames, writeTag, type SvgRaster } from "../svgPicture.js";
import { svgSize } from "./svgAnimation.js";
import { MAX_CELLS, parseSheet, sheetOf, storedOnce, type Block, type Drawing } from "./drawing.js";
import { MOTION_NAMES, motionOf, movedSamples, movementOf, stepsAt } from "./pictureMotion.js";
import { reduceTogether, type ReduceOptions, type Samples } from "./pictureReduce.js";
import { HOLE, MATERIAL_STEPS, colorsOf, materialParts, materialPicture, moves } from "./materials.js";
import { tileColoring } from "./tileColors.js";
import { chooseTileSet } from "./tileSet.js";
import { cellSvg, expandPictures, markupCell, markupItem, usesPictures, warped, wholeOf, withBody, type PictureItem } from "./pictures.js";
import { movingPixels, paintedPixels, stillPixels } from "./pixelSprites.js";
import { movingTile, stillTile } from "./pixelTiles.js";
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
  /** For sprites: named pictures in the colours that people expect, and in multicolor with a black line around them. */
  readonly sprites?: boolean;
  /** Tiles with one own colour for the whole tile. */
  readonly whole?: boolean;
}
export interface PictureSheet extends IndexedImage { readonly blocks: Block[]; readonly animations: Sequence[]; readonly shared?: readonly [number, number]; /** The background that was chosen. */ readonly paper?: number; /** The ground in the list whose colour it is. */ readonly ground?: string; readonly warnings: string[]; /** For each block the number of its picture: the steps of one movement have one. */ readonly groups: number[] }

const fail = (message: string): never => { throw new ToolValidationError(message, { path: "$.anim" }); };

/** Samples of a pixel in each direction: fewer for large figures, where a pixel is a small part of the picture. */
const samplesFor = (width: number, height: number): number => (width * height <= 2304 ? 8 : width * height <= 9216 ? 6 : 4);

/** Whether the cells are a set of multicolor tiles, where each character has an own colour. */
const isTileSet = ({ kind, ownColors }: PictureSheetOptions): boolean => kind === "multicolor" && ownColors === 8;
/** Whether named pictures get a black line around them: in multicolor tiles, and in sprites unless the two shared colours are given without black. */
const inks = (options: PictureSheetOptions): boolean => isTileSet(options) || (options.sprites === true && options.kind === "multicolor" && (options.shared === undefined || options.shared.includes(0)));
/** The pixels that the line takes: one of double width at each side, one above and below. */
const RIM = { x: 2, y: 1 };

/** Drawings of a cell as `width` x `height` samples. */
function sampled(sources: readonly string[], width: number, height: number): Promise<SvgRaster[]> {
  const sized = sources.map((source) => {
    const end = source.indexOf(">", source.search(/<svg[\s>]/));
    const root = source.slice(0, end).replace(/\s(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*')/g, "");
    return `${root} width="${width}" height="${height}"${source.slice(end)}`;
  });
  return sized.length ? rasteriseSvgFrames(sized, { natural: Math.max(width, height), preserveAspect: true }) : Promise.resolve([]);
}

/** The pictures of a `width` x `height` viewBox, sampled unless they are already, and reduced together. */
async function reduced(sources: ReadonlyArray<string | SvgRaster>, options: PictureSheetOptions & Pick<ReduceOptions, "groupOf" | "symmetric"> & { readonly tone?: (index: number) => number | undefined; readonly rim?: (index: number) => boolean }): Promise<{ pictures: Int8Array[]; shared?: readonly [number, number]; warnings: string[] }> {
  const { width, height } = options;
  const samples = samplesFor(width, height);
  const unique = [...new Set(sources)];
  const written = unique.filter((source) => typeof source === "string");
  const drawings = await sampled(written, width * samples, height * samples);
  const rasters = unique.map((source) => (typeof source === "string" ? drawings[written.indexOf(source)]! : source));
  const { groupOf } = options;
  const firstOf = unique.map((source) => sources.indexOf(source));
  const inked = inks(options) && options.rim;
  const { pictures, shared } = reduceTogether(rasters.map((raster, i): Samples => { const tone = options.kind === "hires" ? undefined : options.tone?.(firstOf[i]!); return tone === undefined ? raster : toned(raster, tone, samples, 2, inked ? 0 : undefined); }), {
    width, height, samples, kind: options.kind, shared: options.shared, ownColors: options.ownColors, paper: options.paper, symmetric: options.symmetric, moved: (index) => typeof unique[index] !== "string", free: isTileSet(options), expected: options.sprites || isTileSet(options),
    ...(inked ? { inked: (index: number) => inked(firstOf[index]!), flat: (index: number) => options.tone?.(firstOf[index]!) !== undefined } : {}),
    ...(groupOf ? { groupOf: (index: number) => groupOf(firstOf[index]!) } : {}),
  });
  return { pictures: sources.map((source) => pictures[unique.indexOf(source)]!), shared, warnings: [...new Set(rasters.flatMap((raster) => raster.warnings))] };
}

/** The drawing function for an animated svg that holds named pictures: its steps keep their colours. */
export const reduceMoments = (kind: ReduceOptions["kind"], shared?: readonly [number, number]) => (sources: readonly string[], { width, height }: { width: number; height: number }): Promise<{ pictures: Int8Array[]; warnings: string[] }> =>
  reduced(sources, { width, height, kind, shared, groupOf: () => 0, symmetric: false });

interface Part { readonly name?: string; readonly words: string[]; /** The words of its name as they were written: "tiger left" is the sequence of the tiger. */ readonly about?: readonly string[] }
const partsOf = (anim: string): Part[] => anim.split(/[;\n]/).map((part) => part.trim().replace(/^anim\s+/, "")).filter(Boolean).map((part) => {
  const [, name, rest] = /^(?:([A-Za-z][\w -]*?)\s*:)?(.*)$/s.exec(part)!;
  const words = rest!.trim().split(/[\s,]+/).filter(Boolean);
  // "right walk @12fps" without the colon.
  if (name === undefined && /^(?:left|right|up|down)$/i.test(words[0] ?? "") && motionOf((words[1] ?? "").toLowerCase())) return { name: words[0]!, words: words.slice(1) };
  return { ...(name !== undefined ? { name: /^\w+$/.test(name) ? name : labelOf(name), about: name.toLowerCase().split(/[ _-]+/) } : {}), words };
});

/** Whether `anim` names a movement, such as "walk: walk @8fps". */
export const namesMotion = (anim: string | undefined): boolean => anim !== undefined && partsOf(anim).some(({ words }, i, parts) => {
  // "left: walk flip" after "walk: 1-3" mirrors that sequence.
  const mirrors = words.length === 2 && words[1] === "flip" && parts.slice(0, i).some(({ name }) => name === words[0]);
  return !mirrors && words.some((word) => motionOf(word.toLowerCase()) !== undefined);
});

/** Movements that bend legs or a body, which a head does not have. */
const WITH_BODY = new Set(["walk", "run", "swim"]);
/** Who flaps and who swims, when one call moves several pictures in several ways. */
const FLIERS = /\b(?:bird|raven|crow|owl|eagle|hawk|falcon|parrot|duck|goose|swan|seagull|pigeon|dove|bat|butterfly|moth|bee|wasp|fly|dragonfly|mosquito|phoenix|fairy|angel|vulture|toucan|stork|flamingo)\b/;
const SWIMMERS = /\b(?:fish|shark|whale|dolphin|eel|ray|seahorse|squid|octopus|jellyfish|mermaid|tadpole|salmon|piranha)\b/;
const fitsMotion = (motion: string, { subject }: PictureItem): boolean => (motion === "flap" ? FLIERS.test(subject) : motion === "swim" ? SWIMMERS.test(subject) : motion === "walk" || motion === "run" ? !FLIERS.test(subject) && !SWIMMERS.test(subject) : true);
const ofItem = (words: readonly string[], item: PictureItem): boolean => words.every((word) => item.subject.split(" ").includes(word.toLowerCase()));
/** The movement with legs that `anim` gives to a picture; without an item, to any. */
const stepOf = (anim: string | undefined, item?: PictureItem): string | undefined => {
  for (const { words } of anim === undefined ? [] : partsOf(anim)) {
    const motion = words.find((word) => WITH_BODY.has(motionOf(word.toLowerCase()) ?? ""));
    const named = words.filter((word) => !isTiming(word) && word !== motion && word !== "flip");
    if (motion && (!item || !named.length || ofItem(named, item))) return motion.toLowerCase();
  }
  return undefined;
};

/** The drawing with every picture that walks, runs or swims as a version with a whole body, and a note for each that has none. */
export function withBodies<T extends Drawing>(drawing: T, anim: string | undefined): { drawing: T; notes: string[] } {
  const notes = new Set<string>();
  const change = (item: PictureItem): PictureItem => {
    const motion = item.markup === undefined ? stepOf(anim, item) : undefined;
    if (!motion) return item;
    const whole = withBody(item);
    if (!whole) notes.add(`"${motion}" needs a body, and the server has only the head of "${item.subject}": use hop or bob, or draw the body as <svg>.`);
    return whole ?? item;
  };
  if (stepOf(anim) === undefined || !drawing.pictures) return { drawing, notes: [] };
  const names = drawing.names?.map(change);
  const pictures = names ? names.flatMap((item) => (item.markup === undefined ? [item] : expandPictures(item.markup, undefined, true).items)) : drawing.pictures.map((item) => change(item as PictureItem));
  return { drawing: { ...drawing, ...(names ? { names } : {}), pictures }, notes: [...notes] };
}

/** "tiger left: right flip" after "tiger right: run" mirrors the run of the tiger. */
const withBases = (parts: readonly Part[]): Part[] => parts.map((part, i) => {
  const [base, ...rest] = part.words, earlier = parts.slice(0, i);
  if (!rest.includes("flip") || !part.about || earlier.some(({ name }) => name === base)) return part;
  const from = earlier.find(({ about }) => about?.includes(base!.toLowerCase()) && about.some((word) => word !== base!.toLowerCase() && part.about!.includes(word)));
  if (from) return { ...part, words: [from.name!, ...rest] };
  // "skeleton: walk right; left: right flip": the sequence that goes right has the name of its picture.
  const going = /^(?:left|right)$/i.test(base!) ? earlier.find(({ name, words }) => name && words.some((word) => motionOf(word.toLowerCase()))) : undefined;
  return going ? { ...part, words: [going.name!, ...rest] } : part;
});
/** "walk right" is "walk", and "walk left" the mirrored movement. */
const withoutDirection = (part: Part): Part => {
  if (!part.words.some((word) => motionOf(word.toLowerCase()))) return part;
  const words = part.words.filter((word) => !/^(?:left|right)$/i.test(word));
  return { ...part, words: part.words.some((word) => /^left$/i.test(word)) && !words.includes("flip") ? [...words, "flip"] : words };
};
/** "flag @8fps": a picture with nothing but a rate makes the movement that is drawn for it. */
const withOwnMovement = (part: Part, items: readonly PictureItem[]): Part => {
  const named = part.words.filter((word) => !isTiming(word));
  const meant = named.length ? items.filter((item) => ofItem(named, item)) : [];
  const motion = meant.length === 1 ? (meant[0]!.sprite ?? meant[0]!.drawnTile)?.moves.keys().next().value : undefined;
  return motion && named.every((word) => !motionOf(word.toLowerCase())) ? { name: part.name ?? labelOf(meant[0]!.subject), about: part.about ?? meant[0]!.subject.split(" "), words: [motion, ...part.words.filter(isTiming)] } : part;
};
const isTiming = (word: string): boolean => /^@/.test(word) || word === "once" || word === "pingpong";
/** Pictures per second when the call names no rate. */
const RATE = 8;
function rateOf(words: readonly string[]): number {
  const [, value, unit] = words.map((word) => /^@(\d+)(fps)?$/.exec(word)).find(Boolean) ?? [];
  return value === undefined ? RATE : unit ? Number(value) : 50 / Math.max(1, Number(value));
}

const labelOf = (text: string): string => text.replace(/[^A-Za-z0-9]+(.)?/g, (_, next: string | undefined) => (next ?? "").toUpperCase()).replace(/^(\d)/, "p$1");

interface Cell { readonly source: string | SvgRaster; readonly group: string; /** One ink that a hires character can have. */ readonly single?: boolean; /** The colour of a picture of one ink. */ readonly tone?: number; /** A material: the numbers of its rule and the best colour for each, and the same for its other look. */ readonly looks?: readonly Look[]; /** A named picture that left room for a line around it. */ readonly rim?: boolean; /** A tile that is drawn in pixels, in the colours that it would have alone. */ readonly art?: Int8Array; /** Drawn in pixels, in the three colours of its sprite. */ readonly pixels?: { readonly item: PictureItem; readonly roles: Int8Array } }
interface Look { readonly parts: Int8Array; readonly wanted: readonly number[]; /** Its marks must be seen: they move, or are all that one ink can show. */ readonly moves: boolean }

const hasHoles = ({ looks }: Cell): boolean => looks !== undefined && looks.some(({ parts }) => parts.includes(HOLE));

/** Cells and sequences before they are drawn: for each part a movement of every picture, or the words as they are. */
class Plan {
  readonly cells: Cell[] = [];
  readonly lines: string[] = [];
  add(sources: ReadonlyArray<string | SvgRaster>, group: string, item?: PictureItem): number[] {
    const named = item !== undefined && item.markup === undefined;
    const tone = item?.picture.mono ? item.color ?? item.picture.natural : undefined;
    return sources.map((source) => this.cells.push({ source, group, ...(named ? { rim: true } : {}), ...(tone === undefined ? {} : { tone, single: item!.color !== undefined && tone < 8 && !item!.picture.winged }) }));
  }
  /** A picture that is drawn in pixels, or its steps. */
  draw(steps: readonly Int8Array[], group: string, item: PictureItem): number[] { return steps.map((roles) => this.cells.push({ source: "", group, pixels: { item, roles } })); }
  /** A tile that is drawn in pixels, or its steps. */
  tile(steps: readonly Int8Array[], group: string): number[] { return steps.map((art) => this.cells.push({ source: "", group, art })); }
  /** The colours that the background may have, the first the best, and the names of the grounds among them. */
  papers: number[] = [];
  readonly grounds = new Map<number, string>();
  paint(steps: ReadonlyArray<readonly Look[]>, group: string): number[] { return steps.map((looks) => this.cells.push({ source: "", group, looks })); }
  /** Puts the cells of each group together, in the order of the list, so that an animated tile keeps its place. */
  sort(): void {
    const order = this.cells.map((cell, i) => ({ cell, i })).sort((a, b) => Number(a.cell.group) - Number(b.cell.group) || a.i - b.i);
    const to = new Map(order.map(({ i }, at) => [i + 1, at + 1]));
    this.cells.splice(0, this.cells.length, ...order.map(({ cell }) => cell));
    this.lines.forEach((line, i) => { this.lines[i] = line.replace(/^(anim \w+: )(\d+(?: \d+)*)(?= )/, (_, head: string, numbers: string) => head + numbers.split(" ").map((number) => to.get(Number(number))!).join(" ")); });
  }
}

/** svg:"snail, owl": one cell for each name, or the steps of its movements. */
async function planNames(items: readonly PictureItem[], options: PictureSheetOptions): Promise<Plan> {
  const { width, height } = options;
  // "animated water" moves without a word in anim.
  const flowing = options.anim === undefined && items.some((item) => item.animated);
  const anim = options.anim ?? (flowing ? "flow: flow @6fps" : undefined);
  const plan = new Plan();
  /** On black no line is seen. */
  const onBlack = isTileSet(options) && (options.paper === 0 || (options.paper === undefined && !items.some((item) => item.material?.kind.ground && colorsOf(item.material.kind.versions[item.material.version]!, item.color)[0] !== 0)));
  const rim = inks(options) && !onBlack ? RIM : undefined;
  /** A tile of a material; `t` is the time of its movement. */
  const versionOf = ({ material }: PictureItem) => material!.kind.versions[material!.version]!;
  const painted = (item: PictureItem, t: number): Look[] => {
    const version = versionOf(item);
    return [version, ...(version.instead ? [version.instead] : [])].map((look) => ({ parts: materialParts(look, width, height, 2, t), wanted: colorsOf(look, item.color), moves: options.kind === "hires" || flows(item) }));
  };
  const asTile = (item: PictureItem): boolean => item.material !== undefined && options.ownColors === 8;
  const flows = (item: PictureItem): boolean => item.material !== undefined && moves(item.material.kind, item.material.version);
  // "open: 1-4 @8fps" of one picture means the movement, in as many steps as its rate needs.
  const parts = anim === undefined ? [] : withBases(partsOf(anim).map((part) => withOwnMovement(withoutDirection(part), items))).map((part) => (items.length === 1 && part.name !== undefined && motionOf(part.name.toLowerCase()) && part.words.every((word) => isTiming(word) || /^\d+(?:-\d+)?$/.test(word)) ? { ...part, words: [part.name, ...part.words.filter(isTiming)] } : part));
  const labels = items.map((item, i) => { const label = labelOf(item.subject); return items.findIndex((other) => other.subject === item.subject) === i ? label : `${label}${i + 1}`; });
  const moving = parts.map(({ words }) => words.find((word) => motionOf(word.toLowerCase())));
  const chosen = parts.map(({ words }, i) => {
    const named = words.filter((word) => !isTiming(word) && word !== moving[i] && word !== "flip");
    // A material that does not flow stands still.
    if (!moving[i] || !named.length) return items.flatMap((item, index) => (moving[i] && ((flowing && !item.animated) || (item.material && !flows(item))) ? [] : [index]));
    const found = items.flatMap((item, index) => (ofItem(named, item) ? [index] : []));
    return found.length ? found : fail(`anim "${words.join(" ")}": write "name: movement @rate", with a movement of ${MOTION_NAMES.join(", ")}.`);
  });
  // "tiger right: run; parrot: flap": the name of a sequence names its picture.
  const byName = parts.map(({ about, words }, i) => {
    if (!about || items.length < 2 || words.some((word) => !isTiming(word) && word !== moving[i] && word !== "flip" && !parts.some(({ name }) => name === word))) return false;
    const meant = items.flatMap((item, index) => (item.subject.split(" ").every((word) => about.includes(word)) ? [index] : []));
    if (meant.length) chosen[i] = meant;
    return meant.length > 0;
  });
  // "right: walk; campfire: flicker" of a viking and a campfire: the fire does not walk.
  const taken = new Set(byName.flatMap((named, i) => (named ? chosen[i]! : [])));
  if (taken.size < items.length) parts.forEach(({ words }, i) => { if (!byName[i] && chosen[i]!.length === items.length && words.every((word) => isTiming(word) || word === "flip" || word === moving[i] || parts.some(({ name }) => name === word))) chosen[i] = chosen[i]!.filter((index) => !taken.has(index)); });
  // "wolf, raven" with "right: walk; left: right flip; flap: flap": the wolf walks and the raven flaps.
  const motionsOf = (i: number): string | undefined => { const word = moving[i] ?? parts.find(({ name }) => name !== undefined && name === parts[i]!.words[0])?.words.find((other) => motionOf(other.toLowerCase())); return word && motionOf(word.toLowerCase()); };
  if (new Set(parts.map((_, i) => motionsOf(i))).size > 1) parts.forEach((part, i) => {
    const motion = motionsOf(i), fitting = motion ? chosen[i]!.filter((index) => fitsMotion(motion, items[index]!)) : [];
    const free = part.words.every((word) => isTiming(word) || word === "flip" || word === moving[i] || parts.some(({ name }) => name === word));
    if (free && fitting.length && !byName[i]) chosen[i] = fitting;
  });
  const pass = parts.some(({ words }, i) => !moving[i] && !(words.includes("flip") && words.length <= 2));
  const still = items.map((item, index) => {
    if (!pass && parts.some((_, i) => moving[i] && chosen[i]!.includes(index))) return undefined;
    if (item.markup !== undefined) return plan.add([markupCell(item.markup, width, height)], `${index}`)[0]!;
    if (asTile(item)) return plan.paint([painted(item, 0)], `${index}`)[0]!;
    if (item.drawnTile) return plan.tile([stillTile(item.drawnTile, item.flip, item.color)], `${index}`)[0]!;
    if (item.sprite) return plan.draw([stillPixels(item.sprite, item.flip)], `${index}`, item)[0]!;
    const shapes = warped(item.picture, undefined, item.flip);
    return plan.add([cellSvg(item, shapes, wholeOf(item.picture), width, height, rim)], `${index}`, item)[0]!;
  });
  // What the caller drew is moved by its samples; markup that places named pictures stands still around them.
  const own = items.filter(({ markup }, index) => markup !== undefined && !usesPictures(markup) && chosen.some((indexes, i) => moving[i] && indexes.includes(index)));
  const samples = samplesFor(width, height), cell = { width: width * samples, height: height * samples, samples };
  const rasters = await sampled(own.map(({ markup }) => markupCell(markup!, width, height)), cell.width * 2, cell.height * 2);
  const known = new Set<string>();
  parts.forEach(({ name, words }, i) => {
    const timing = words.filter(isTiming);
    const motion = moving[i] ? motionOf(moving[i]!.toLowerCase())! : undefined;
    const given = name ?? motion ?? `anim${i + 1}`;
    const full = (index: number): string => (chosen[i]!.length > 1 ? `${labels[index]}${given[0]!.toUpperCase()}${given.slice(1)}` : given);
    // "left: walk flip" mirrors the sequence walk; its pictures are the same ones, mirrored.
    const base = words[0]!;
    if (words.includes("flip") && known.has(base) && words.length - timing.length <= 2) {
      const from = parts.findIndex((part, k) => (part.name ?? (moving[k] && motionOf(moving[k]!.toLowerCase()))) === base);
      for (const index of chosen[i]!) plan.lines.push(`anim ${full(index)}: ${(chosen[from] ?? items).length > 1 ? `${labels[index]}${base[0]!.toUpperCase()}${base.slice(1)}` : base} flip${timing.length ? ` ${timing.join(" ")}` : ""}`);
      return;
    }
    if (motion) {
      for (const index of chosen[i]!) {
        const item = items[index]!;
        const pose = (): number[] => {
          const raster = rasters[own.indexOf(item)], count = stepsAt(rateOf(words)), { markup } = item;
          if (raster) return plan.add(movedSamples(raster, motion, count, cell, words.includes("flip")).map((step) => ({ ...step, warnings: raster.warnings })), `${index}`);
          if (markup !== undefined) return plan.add(Array.from({ length: count }, (_, step) => markupCell(expandPictures(markup, (named) => { const { steps, box } = movementOf(named.picture, motion, count, named.flip); return { shapes: steps[step]!, box }; }, WITH_BODY.has(motion)).svg, width, height)), `${index}`);
          if (item.drawnTile) return plan.tile(movingTile(item.drawnTile, motion, count, item.flip !== words.includes("flip"), item.color), `${index}`);
          if (item.sprite) return plan.draw(movingPixels(item.sprite, motion, count, item.flip !== words.includes("flip")), `${index}`, item);
          const { steps, box } = movementOf(item.picture, motion, count, item.flip !== words.includes("flip"));
          return plan.add(steps.map((shapes) => cellSvg(item, shapes, box, width, height, rim)), `${index}`, item);
        };
        const times = Array.from({ length: MATERIAL_STEPS }, (_, step) => step / MATERIAL_STEPS);
        const numbers = !flows(item) ? pose() : asTile(item) ? plan.paint(times.map((t) => painted(item, t)), `${index}`)
          : plan.add(times.map((t) => { const picture = materialPicture(item.material!.kind, item.material!.version, t); return cellSvg({ ...item, picture }, picture.shapes, wholeOf(picture), width, height, rim); }), `${index}`, item);
        plan.lines.push(`anim ${full(index)}: ${numbers.join(" ")} ${timing.length && timing.some((word) => word.startsWith("@")) ? timing.join(" ") : [`@${RATE}fps`, ...timing].join(" ")}`);
      }
      known.add(given);
      return;
    }
    if (!words.length || (words.every(isTiming) && items.length === 1)) fail(`anim needs a movement for a named picture: "walk: walk @8fps; left: walk flip". Movements: ${MOTION_NAMES.join(", ")}.`);
    const refs = words.map((word) => {
      if (isTiming(word) || /^\d+(?:-\d+)?$/.test(word) || word === "flip") return word;
      const index = labels.findIndex((label) => label.toLowerCase() === word.toLowerCase());
      return index >= 0 ? String(still[index]) : fail(`anim "${word}" is no movement and no picture of svg; write "${name ?? labelOf(word)}: walk @8fps". Movements: ${MOTION_NAMES.join(", ")}.`);
    });
    plan.lines.push(`anim ${given}: ${refs.every(isTiming) ? `1-${items.length} ` : ""}${refs.join(" ")}`);
    known.add(given);
  });
  const tiles = items.filter(asTile);
  if (tiles.length) {
    if (!pass) plan.sort();
    // Pictures stand on the ground of the list; a list of surfaces only can have each of their colours behind it.
    for (const item of tiles) if (item.material!.kind.ground) { const [color] = colorsOf(versionOf(item), item.color); if (!plan.grounds.has(color!)) plan.grounds.set(color!, item.subject); }
    const open = tiles.length < items.length || plan.cells.some(hasHoles);
    plan.papers = [...new Set(open ? [...plan.grounds.keys()] : tiles.flatMap((item) => colorsOf(versionOf(item), item.color)))];
  }
  return plan;
}

/** How much better the colours must be with the next ground of the list. */
const GROUND_ORDER = 3;
/** How much better the other look of a material must be. */
const OTHER_LOOK = 0.1;

async function drawn(plan: Plan, given: PictureSheetOptions, symmetric: boolean): Promise<PictureSheet> {
  // What is drawn in pixels is black, white and one more colour, and the other pictures of the list share these two.
  const options: PictureSheetOptions = plan.cells.some((cell) => cell.pixels) ? { ...given, shared: given.shared ?? [0, 1] } : given;
  const { width, height, kind } = options;
  if (plan.cells.length > MAX_CELLS) fail(`The movements give ${plan.cells.length} pictures; the limit is ${MAX_CELLS}. Use a lower rate or fewer names.`);
  const groups = [...new Set(plan.cells.map((cell) => cell.group))];
  const moving = plan.lines.length > 0 && plan.cells.length > groups.length;
  const draw = (cells: readonly Cell[], more: Partial<PictureSheetOptions> = {}) => reduced(cells.map((cell) => cell.source), {
    ...options, ...more, symmetric, tone: (index: number) => cells[index]!.tone, rim: (index: number) => cells[index]!.rim === true, ...(moving ? { groupOf: (index: number) => groups.indexOf(cells[index]!.group) } : {}),
  });
  // Beside multicolor characters, a picture of one colour keeps its single pixels: its characters are hires.
  const fine = kind === "multicolor" && options.ownColors === 8 && plan.cells.some((cell) => cell.single);
  const painted = plan.cells.filter((cell) => cell.looks), pictured = plan.cells.filter((cell) => !cell.looks && !cell.pixels);
  const sharp = pictured.filter((cell) => fine && cell.single), coarse = pictured.filter((cell) => !sharp.includes(cell));
  // The steps of a movement have the same colours, and a tile that is there twice counts once.
  const surfaces = [...new Set(painted.map((cell) => cell.group))].map((group) => {
    const cells = painted.filter((cell) => cell.group === group);
    const looks = cells[0]!.looks!.map(({ wanted, moves }, look) => tileColoring(wanted, wanted.map((_, part) => cells.reduce((sum, { looks }) => sum + looks![look]!.parts.reduce((count, one) => count + (one === part ? 1 : 0), 0), 0) / (cells.length * width * height)), moves));
    return { group, coloring: (colors: readonly number[]) => looks.map((coloring, look) => { const found = coloring(colors); return { ...found, look, cost: found.cost + look * OTHER_LOOK }; }).reduce((best, one) => (one.cost < best.cost ? one : best)) };
  });
  // Without a ground the pictures stand on black, as on most screens.
  const papers = options.paper !== undefined || !isTileSet(options) ? undefined : plan.papers.length ? plan.papers.map((color, i) => ({ color, cost: i * GROUND_ORDER })) : [{ color: 0, cost: 0 }];
  const outlined = coarse.filter((cell) => !cell.art);
  const main = outlined.length ? await draw(outlined, isTileSet(options) ? { paper: undefined } : {}) : undefined;
  const coarseGroups = [...new Set(coarse.map((cell) => cell.group))];
  const set = isTileSet(options) && (coarse.length || painted.length)
    ? chooseTileSet(surfaces, coarseGroups.map((group) => coarse.filter((cell) => cell.group === group).map((cell) => cell.art ?? main!.pictures[outlined.indexOf(cell)]!)), { width, height, papers: papers ?? [{ color: options.paper!, cost: 0 }], shared: options.shared, whole: options.whole })
    : undefined;
  const inSet = coarseGroups.flatMap((group) => coarse.filter((cell) => cell.group === group));
  const paper = set?.paper ?? options.paper;
  const other = sharp.length ? await draw(sharp, { kind: "hires", paper: paper ?? 0 }) : undefined;
  /** A hires character has one ink on the background. */
  const inkOf = (coloring: (colors: readonly number[]) => { cost: number }): number[] => Array.from({ length: 16 }, (_, ink) => [paper ?? 0, ink]).reduce((best, one) => (coloring(one).cost < coloring(best).cost ? one : best));
  const pictures = plan.cells.map((cell) => {
    if (cell.pixels) { const { item, roles } = cell.pixels; return paintedPixels(item.sprite!, roles, options.shared!, item.color); }
    if (!cell.looks) return sharp.includes(cell) ? other!.pictures[sharp.indexOf(cell)]! : set ? set.pictures[inSet.indexOf(cell)]! : main!.pictures[outlined.indexOf(cell)]!;
    const at = surfaces.findIndex(({ group }) => group === cell.group), { colors, look } = surfaces[at]!.coloring(kind === "hires" ? inkOf(surfaces[at]!.coloring) : set!.surfaces[at]!);
    return cell.looks[look]!.parts.map((part) => (part === HOLE ? TRANSPARENT : colors[part]!));
  });
  const shared = set?.shared ?? main?.shared ?? options.shared, warnings = [...new Set([...(main?.warnings ?? []), ...(other?.warnings ?? [])])];
  const scaleX = kind === "multicolor" && !fine ? 2 : 1;
  const text = pictures.map((picture, i) => `p${i + 1}:\n${Array.from({ length: height }, (_, y) => Array.from({ length: Math.ceil(width / scaleX) }, (__, x) => {
    const color = picture[y * width + x * scaleX]!;
    return color === TRANSPARENT ? "." : color.toString(16);
  }).join("")).join("\n")}`);
  const sheet = parseSheet([...text, plan.lines.join("\n")].join("\n\n"), { width: Math.ceil(width / scaleX), height });
  const { blocks, animations } = storedOnce(sheet);
  const groupOf = new Map(sheet.blocks.slice(0, plan.cells.length).map((block, i) => [block, groups.indexOf(plan.cells[i]!.group)]));
  // "left: walk flip" has its mirrored pictures behind the cells, in the order of the sequence that it mirrors.
  for (const line of plan.lines) {
    const [, name, base] = /^anim (\w+): (\w+) flip/.exec(line) ?? [];
    const [to, from] = [name, base].map((one) => sheet.animations.find((animation) => animation.name === one)?.frames);
    to?.forEach((frame, i) => { const block = sheet.blocks[frame]!, group = from && groupOf.get(sheet.blocks[from[i]!]!); if (group !== undefined && !groupOf.has(block)) groupOf.set(block, group); });
  }
  return { ...sheetOf(blocks, scaleX), blocks, animations, warnings, groups: blocks.map((block, i) => groupOf.get(block) ?? groups.length + i), ...(paper === undefined ? {} : { paper }), ...(papers && pictured.length + painted.filter(hasHoles).length && plan.grounds.has(paper!) ? { ground: plan.grounds.get(paper!)! } : {}), ...(shared ? { shared } : {}) };
}

/** The cells of named pictures. */
export const nameSheet = async (items: readonly PictureItem[], options: PictureSheetOptions): Promise<PictureSheet> => drawn(await planNames(items, options), options, true);

/** Markup as its cells: one when the viewBox is no sheet of them. */
export function cutCells(svg: string, { width, height }: { readonly width: number; readonly height: number }): string[] {
  const size = svgSize(svg);
  const root = [...svg.matchAll(TOKEN)].find((match) => parseTag(match[0]));
  if (!size || !root || size.width % width || size.height % height || (size.width === width && size.height === height)) return [svg];
  const { name, attributes } = parseTag(root[0])!;
  const [left = 0, top = 0] = attributes.get("viewBox")?.trim().split(/[\s,]+/).map(Number) ?? [];
  const columns = size.width / width;
  return Array.from({ length: columns * (size.height / height) }, (_, i) =>
    svg.slice(0, root.index) + writeTag(name, new Map([...attributes, ["viewBox", `${left + (i % columns) * width} ${top + Math.floor(i / columns) * height} ${width} ${height}`]]), false) + svg.slice(root.index + root[0].length));
}

/** The steps of a movement of markup: each cell moves, or only the named pictures in it. */
export const markupSheet = async (svg: string, options: PictureSheetOptions): Promise<PictureSheet> =>
  drawn(await planNames(cutCells(svg, options).map((markup, i) => markupItem(markup, `cell ${i + 1}`)), options), options, false);

/** Still markup that holds named pictures, cut into cells. */
export function cellSheet(svg: string, options: PictureSheetOptions): Promise<PictureSheet> {
  const plan = new Plan();
  cutCells(svg, options).forEach((cell, i) => plan.add([cell], `${i}`));
  return drawn(plan, options, false);
}
