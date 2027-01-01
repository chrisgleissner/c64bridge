// The named pictures: a caller writes svg:"snail" or <use href="snail"/> and the server draws. data/graphics/pictures.bin
// holds their outlines (packed by scripts/pictures/build.mjs, which also says where they come from); it is read at the first
// name. A picture is a list of areas in one colour each, in a box of its own size with the ground at the lower edge.
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { ToolValidationError } from "../tools/errors.js";
import { VIC_PALETTE } from "../vicBitmap.js";
import { TOKEN, parseTag, writeTag } from "../svgPicture.js";
import { labOf } from "./pictureReduce.js";

export interface PictureSource {
  readonly name: string; readonly by: string; readonly source: string; readonly commit: string; readonly package: string;
  readonly licence: string; readonly licenceUrl: string; readonly licenceFile: string; readonly creditDuty: boolean; readonly withoutDuty?: readonly string[];
}

/** M x y, L x y, C x1 y1 x2 y2 x y, Z, as numbers after the letter. */
export type Command = readonly [op: "M" | "L" | "C" | "Z", ...values: number[]];
export interface Shape { readonly color: number; readonly commands: readonly Command[] }
export interface Picture {
  /** Set and name in it, "g:snail". */
  readonly id: string;
  readonly width: number;
  readonly height: number;
  /** Has no colours of its own: one ink. */
  readonly mono: boolean;
  /** The C64 colour that a picture of one ink has beside coloured ones. */
  readonly natural: number;
  readonly evenOdd: boolean;
  readonly author: string;
  readonly shapes: readonly Shape[];
}

interface Subject { readonly name: string; readonly versions: ReadonlyArray<{ readonly word: string; readonly picture: number }> }
interface Library { readonly sources: Readonly<Record<string, PictureSource>>; readonly pictures: readonly Picture[]; readonly subjects: readonly Subject[]; readonly byName: ReadonlyMap<string, Subject>;
  /** The names without their spaces: "hotdog", "space ship". */
  readonly squeezed: ReadonlyMap<string, Subject> }

const WHITE = 0xffffff;
const fail = (message: string): never => { throw new ToolValidationError(message, { path: "$.svg" }); };

let library: Library | undefined;
export function pictureLibrary(): Library {
  if (library) return library;
  const raw = brotliDecompressSync(readFileSync(new URL("../../data/graphics/pictures.bin", import.meta.url)));
  const start = 4 + raw.readUInt32LE(0);
  const header = JSON.parse(raw.toString("utf8", 4, start)) as { sources: Record<string, PictureSource>; pictures: string[]; subjects: string[]; columns: Array<[string, number]> };
  let at = start;
  const column: Record<string, { bytes: Uint8Array; at: number }> = {};
  for (const [name, length] of header.columns) { column[name] = { bytes: raw.subarray(at, at + length), at: 0 }; at += length; }
  const byte = (name: string): number => { const one = column[name]!; return one.bytes[one.at++]!; };
  const step = (name: string): number => (byte(name) << 24) >> 24;
  const pictures = header.pictures.map((text): Picture => {
    const [id, width, height, mono, evenOdd, author] = text.split("|");
    let x = 0, y = 0;
    const shapes = Array.from({ length: byte("shapes") }, (): Shape => {
      const color = mono ? WHITE : ((byte("colors") * 17) << 16) | ((byte("colors") * 17) << 8) | (byte("colors") * 17);
      const commands: Command[] = [];
      for (let op = byte("ops"); op !== 4; op = byte("ops")) {
        if (op === 0) { commands.push(["Z"]); continue; }
        const endX = x + step("endX"), endY = y + step("endY");
        if (op === 3) {
          const x1 = x + step("controlX"), x2 = endX - step("controlX"), y1 = y + step("controlY"), y2 = endY - step("controlY");
          commands.push(["C", x1, y1, x2, y2, endX, endY]);
        } else commands.push([op === 1 ? "M" : "L", endX, endY]);
        x = endX; y = endY;
      }
      return { color, commands };
    });
    return { id: id!, width: Number(width), height: Number(height), mono: mono !== "", natural: parseInt(mono || "1", 16), evenOdd: evenOdd === "1", author: author!, shapes };
  });
  const byName = new Map<string, Subject>();
  const subjects = header.subjects.map((text): Subject => {
    const [names, versions] = text.split("|");
    const all = names!.split(",");
    const subject = { name: all[0]!, versions: versions!.split(",").map((version) => { const [word, picture] = version.split(":"); return { word: word!, picture: Number(picture) }; }) };
    for (const name of all) byName.set(plain(name), subject);
    return subject;
  });
  return (library = { sources: header.sources, pictures, subjects, byName, squeezed: new Map([...byName].map(([name, subject]) => [name.replace(/ /g, ""), subject])) });
}

// Names ----------------------------------------------------------------------------------------------------------------

/** Lower case, single spaces; hyphens and underscores are spaces. */
const plain = (text: string): string => text.toLowerCase().replace(/['’]/g, "").replace(/[\s_-]+/g, " ").trim();

/** The forms of a name that a plural may stand for, the name itself first. */
function singulars(name: string): string[] {
  const forms = [name];
  if (/ies$/.test(name)) forms.push(name.replace(/ies$/, "y"));
  if (/ves$/.test(name)) forms.push(name.replace(/ves$/, "f"), name.replace(/ves$/, "fe"));
  if (/men$/.test(name)) forms.push(name.replace(/men$/, "man"));
  if (/(?:s|x|z|ch|sh|o)es$/.test(name)) forms.push(name.slice(0, -2));
  if (/mice$/.test(name)) forms.push(name.replace(/mice$/, "mouse"));
  if (/geese$/.test(name)) forms.push(name.replace(/geese$/, "goose"));
  if (/[^s]s$/.test(name)) forms.push(name.slice(0, -1));
  return forms;
}

const subjectOf = (name: string): Subject | undefined => {
  const { byName, squeezed } = pictureLibrary();
  for (const form of singulars(name)) { const found = byName.get(form) ?? squeezed.get(form.replace(/ /g, "")); if (found) return found; }
  return undefined;
};

/** Steps to turn one word into the other. */
function edits(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}

function nearest(name: string): string[] {
  const words = name.split(" ");
  const scored = [...pictureLibrary().byName.keys()].map((known) => {
    const shared = known.split(" ").some((word) => words.includes(word)) ? -2 : 0;
    const part = name.length >= 3 && known.length >= 3 && (known.includes(name) || name.includes(known)) ? -2 : 0;
    return { known, score: Math.min(...words.map((word) => edits(word, known) / Math.max(word.length, known.length)), edits(name, known) / Math.max(name.length, known.length)) * 4 + shared + part };
  });
  return scored.sort((a, b) => a.score - b.score || (a.known < b.known ? -1 : 1)).slice(0, 5).map(({ known }) => known);
}

const wordsOf = (subject: Subject): string[] => subject.versions.map(({ word }) => word).filter(Boolean);

export interface Named {
  readonly subject: string;
  readonly picture: Picture;
  /** The other versions by their word, for the answer. */
  readonly words: readonly string[];
  /** Words that no version has. */
  readonly unknown?: string;
}

/** The picture that words such as "angry dragon" name. The longest name at the end is the subject ("hot dog" is no dog). */
export function findPicture(text: string): Named {
  const { pictures } = pictureLibrary();
  const name = plain(text);
  const words = name.split(" ");
  const named = (subject: Subject, adjectives: readonly string[]): Named => {
    const fits = (word: string): boolean => { const own = word.split(/[ -]/); return own.every((part) => adjectives.includes(part)); };
    const version = adjectives.length ? subject.versions.filter(({ word }) => word && fits(word)).sort((a, b) => b.word.length - a.word.length)[0] : subject.versions[0]!;
    const used = version?.word.split(/[ -]/) ?? [];
    const unknown = adjectives.filter((word) => !used.includes(word)).join(" ");
    return { subject: subject.name, picture: pictures[(version ?? subject.versions[0]!).picture]!, words: wordsOf(subject).filter((word) => word !== version?.word), ...(unknown ? { unknown } : {}) };
  };
  for (let from = 0; from < words.length; from += 1) {
    const subject = subjectOf(words.slice(from).join(" "));
    if (subject) return named(subject, words.slice(0, from).filter((word) => !/^(?:a|an|the)$/.test(word)));
  }
  // "dragon head": the version behind its subject.
  for (let to = words.length - 1; to > 0; to -= 1) {
    const subject = subjectOf(words.slice(0, to).join(" "));
    const found = subject && named(subject, words.slice(to));
    if (found && !found.unknown) return found;
  }
  return fail(`There is no picture "${text.trim()}". Nearest names: ${nearest(name).join(", ")}. Or draw it as SVG markup.`);
}

/** One entry of a list such as "angry dragon #6 flip 48x42". */
export interface PictureItem extends Named { readonly color?: number; readonly flip: boolean; readonly size?: { readonly width: number; readonly height: number } }

export function parsePictureList(text: string): PictureItem[] {
  const items = text.split(/[,;\n]/).map((part) => part.trim()).filter(Boolean);
  if (!items.length) fail('svg is empty; write a name such as "snail", or markup.');
  return items.map((item) => {
    let color: number | undefined, flip = false, size: PictureItem["size"];
    const rest: string[] = [];
    for (const word of item.split(/\s+/)) {
      const dimensions = /^(\d+)x(\d+)$/i.exec(word);
      if (/^#[0-9a-f]$/i.test(word)) color = parseInt(word.slice(1), 16);
      else if (/^#1[0-5]$/.test(word)) color = Number(word.slice(1));
      else if (word.startsWith("#")) fail(`"${word}" is not a colour of the C64; write #0 to #f after the name.`);
      else if (dimensions) size = { width: Number(dimensions[1]), height: Number(dimensions[2]) };
      else if (word.toLowerCase() === "flip") flip = true;
      else rest.push(word);
    }
    return { ...findPicture(rest.join(" ")), flip, ...(color !== undefined ? { color } : {}), ...(size ? { size } : {}) };
  });
}

/** Whether `svg` holds names instead of markup. */
export const isPictureList = (svg: string): boolean => !svg.includes("<") && /[a-z]/i.test(svg);

// Colours --------------------------------------------------------------------------------------------------------------

const hex = (rgb: number): string => `#${rgb.toString(16).padStart(6, "0")}`;
const c64 = (color: number): number => { const [r, g, b] = VIC_PALETTE[color]!; return (r << 16) | (g << 8) | b; };
const labOfRgb = (rgb: number): readonly [number, number, number] => labOf(rgb >> 16, (rgb >> 8) & 255, rgb & 255);

function rgbOfLab(l: number, a: number, b: number): number {
  const [x, y, z] = [l + 0.3963377774 * a + 0.2158037573 * b, l - 0.1055613458 * a - 0.0638541728 * b, l - 0.0894841775 * a - 1.291485548 * b].map((v) => v ** 3) as [number, number, number];
  const part = (v: number): number => Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)));
  return (part(4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z) << 16) | (part(-1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z) << 8) | part(-0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z);
}

const sizeOf = (shape: Shape): number => {
  let x = 0, y = 0, twice = 0;
  for (const [op, ...v] of shape.commands) {
    if (op === "Z") continue;
    const ex = v[v.length - 2]!, ey = v[v.length - 1]!;
    if (op !== "M") twice += x * ey - ex * y;
    x = ex; y = ey;
  }
  return Math.abs(twice) / 2;
};

/** The colours of the shapes, or shades of one colour: what is lighter stays lighter; near black and white stay, as eyes and teeth. */
function colorsOf(picture: Picture, to: number | undefined): number[] {
  if (to === undefined) return picture.shapes.map((shape) => shape.color);
  if (picture.mono) return picture.shapes.map(() => to);
  const neutral = ([l, a, b]: readonly [number, number, number]): boolean => Math.hypot(a, b) < 0.04 && (l < 0.35 || l > 0.93);
  let weight = 0, sum = 0;
  const largest = Math.max(...picture.shapes.map(sizeOf));
  for (const shape of picture.shapes) {
    const lab = labOfRgb(shape.color), size = sizeOf(shape);
    if (neutral(lab) && size < largest / 2) continue;
    weight += size; sum += size * lab[0];
  }
  const middle = weight ? sum / weight : 0.6, [l, a, b] = labOfRgb(to);
  return picture.shapes.map((shape) => {
    const lab = labOfRgb(shape.color);
    if (neutral(lab) && sizeOf(shape) < largest / 2) return shape.color;
    const shift = lab[0] - middle;
    return Math.abs(shift) < 0.07 ? to : rgbOfLab(Math.min(0.97, Math.max(0.15, l + shift)), a, b);
  });
}

// Drawing --------------------------------------------------------------------------------------------------------------

export type Warp = (x: number, y: number) => readonly [number, number];
export interface Box { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }

/** The outlines after a warp; long lines and curves are divided, so that they bend. */
export function warped(picture: Picture, warp: Warp | undefined, flip = false): Shape[] {
  if (!warp && !flip) return [...picture.shapes];
  const at = (x: number, y: number): [number, number] => {
    const [u, v] = warp ? warp(x / picture.width, y / picture.height) : [x / picture.width, y / picture.height];
    return [(flip ? 1 - u : u) * picture.width, v * picture.height];
  };
  return picture.shapes.map(({ color, commands }) => {
    const out: Command[] = [];
    let x = 0, y = 0;
    for (const command of commands) {
      const [op, ...v] = command;
      if (op === "Z") { out.push(command); continue; }
      if (op === "M" || !warp) out.push([op, ...Array.from({ length: v.length / 2 }, (_, i) => at(v[i * 2]!, v[i * 2 + 1]!)).flat()]);
      else {
        const ex = v[v.length - 2]!, ey = v[v.length - 1]!;
        const parts = Math.max(1, Math.ceil(Math.hypot(ex - x, ey - y) / 10), op === "C" ? 3 : 1);
        for (let i = 1; i <= parts; i += 1) {
          const t = i / parts, u = 1 - t;
          const on = (k: number, from: number): number => (op === "L" ? u * from + t * v[k]! : u * u * u * from + 3 * u * u * t * v[k]! + 3 * u * t * t * v[2 + k]! + t * t * t * v[4 + k]!);
          out.push(["L", ...at(on(0, x), on(1, y))]);
        }
      }
      x = v[v.length - 2]!; y = v[v.length - 1]!;
    }
    return { color, commands: out };
  });
}

/** The box of a picture as it is; curves go beyond their end points, which is all that boxOf sees. */
export const wholeOf = ({ width, height }: Picture): Box => ({ left: 0, top: 0, right: width, bottom: height });

/** The box of outlines that are divided into short lines. */
export function boxOf(shapes: readonly Shape[]): Box {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { commands } of shapes) for (const [, ...v] of commands) {
    for (let i = Math.max(0, v.length - 2); i < v.length; i += 2) {
      left = Math.min(left, v[i]!); right = Math.max(right, v[i]!); top = Math.min(top, v[i + 1]!); bottom = Math.max(bottom, v[i + 1]!);
    }
  }
  return { left, top, right, bottom };
}

const shown = (value: number): string => String(Math.round(value * 100) / 100);

/** The shapes as <path> elements; `color` is an RGB value. */
export function pathsOf(picture: Picture, shapes: readonly Shape[], color?: number): string {
  const colors = colorsOf(picture, color);
  return shapes.map((shape, i) => `<path fill="${hex(colors[i]!)}"${picture.evenOdd ? ' fill-rule="evenodd"' : ""} d="${shape.commands.map(([op, ...v]) => op + v.map(shown).join(" ")).join("")}"/>`).join("");
}

/** How far one direction may be stretched more than the other to fill a cell. */
const STRETCH = 1.15;

/** A picture that fills a cell, standing on its lower edge. All steps of a movement get the box of the movement. */
export function cellSvg(item: Pick<PictureItem, "picture" | "color">, shapes: readonly Shape[], box: Box, width: number, height: number): string {
  const w = Math.max(1, box.right - box.left), h = Math.max(1, box.bottom - box.top);
  const scale = Math.min(width / w, height / h);
  const wide = Math.min(width, w * scale * STRETCH), high = Math.min(height, h * scale * STRETCH);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><svg x="${shown((width - wide) / 2)}" y="${shown(height - high)}" width="${shown(wide)}" height="${shown(high)}" viewBox="${[box.left, box.top, w, h].map(shown).join(" ")}" preserveAspectRatio="none">${pathsOf(item.picture, shapes, item.color === undefined ? undefined : c64(item.color))}</svg></svg>`;
}

/** The pictures of a list side by side on a screen, each as large as its share allows. */
export function screenSvg(items: readonly PictureItem[], width = 320, height = 200): string {
  const columns = Math.min(items.length, Math.ceil(Math.sqrt((items.length * width) / height)));
  const rows = Math.ceil(items.length / columns);
  const cellWidth = width / columns, cellHeight = height / rows;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${items.map((item, i) => {
    const w = item.size?.width ?? cellWidth * 0.9, h = item.size?.height ?? cellHeight * 0.9;
    const x = (i % columns) * cellWidth + (cellWidth - w) / 2, y = Math.floor(i / columns) * cellHeight + (cellHeight - h) / 2;
    return useSvg(item, item.color === undefined ? undefined : c64(item.color), { x, y, width: w, height: h });
  }).join("")}</svg>`;
}

function useSvg(item: Pick<PictureItem, "picture" | "flip">, color: number | undefined, place: { x: number | string; y: number | string; width: number | string; height: number | string }, warp?: { shapes: readonly Shape[]; box: Box }, inside = ""): string {
  const shapes = warp?.shapes ?? warped(item.picture, undefined, item.flip);
  const box = warp?.box ?? wholeOf(item.picture);
  const attributes = new Map(Object.entries(place).map(([key, value]) => [key, typeof value === "number" ? shown(value) : value]));
  attributes.set("viewBox", [box.left, box.top, Math.max(1, box.right - box.left), Math.max(1, box.bottom - box.top)].map(shown).join(" "));
  attributes.set("preserveAspectRatio", "xMidYMax meet");
  return `${writeTag("svg", attributes, false)}${inside}${pathsOf(item.picture, shapes, color)}</svg>`;
}

// Names in markup ------------------------------------------------------------------------------------------------------

/** A name, not "#id", an address or a file. */
const isName = (href: string): boolean => /^[a-z][a-z' -]*$/i.test(href.trim());
const hrefOf = (attributes: ReadonlyMap<string, string>): string | undefined => attributes.get("href") ?? attributes.get("xlink:href");

/** What a <use> of a named picture becomes: `shapes` gives the outlines of the moment. */
export type PoseOf = (item: PictureItem) => { shapes: readonly Shape[]; box: Box } | undefined;

/** The markup with every <use href="name"> drawn out, and the pictures that it names. */
export function expandPictures(svg: string, poseOf?: PoseOf): { svg: string; items: PictureItem[] } {
  const items: PictureItem[] = [];
  let out = "", copied = 0;
  let open: { start: number; attributes: Map<string, string>; inner: number } | undefined;
  const write = (attributes: Map<string, string>, inside: string): string => {
    const [item] = parsePictureList(hrefOf(attributes)!.replace(/[,;]/g, " ")) as [PictureItem];
    items.push(item);
    const fill = /(?:^|;)\s*fill\s*:\s*([^;]+)/.exec(attributes.get("style") ?? "")?.[1]?.trim() ?? attributes.get("fill");
    const color = fill === undefined ? undefined
      : /^#[0-9a-f]$/i.test(fill) ? c64(parseInt(fill.slice(1), 16))
      : /^#1[0-5]$/.test(fill) ? c64(Number(fill.slice(1)))
      : /^#[0-9a-f]{3}$/i.test(fill) ? parseInt(fill.slice(1).replace(/./g, "$&$&"), 16)
      : /^#[0-9a-f]{6}$/i.test(fill) ? parseInt(fill.slice(1), 16)
      : fail(`fill="${fill}" of <use href="${item.subject}">: write #0 to #f or #rrggbb.`);
    const width = attributes.get("width") ?? attributes.get("height") ?? "24", height = attributes.get("height") ?? attributes.get("width") ?? "21";
    const place = { x: attributes.get("x") ?? "0", y: attributes.get("y") ?? "0", width, height };
    const group = new Map([...attributes].filter(([key]) => !/^(?:x|y|width|height|fill|style|href|xlink:href)$/.test(key)));
    // An animation of x, y or the size belongs to the placed box, any other to the group around it.
    const own = [...inside.matchAll(/<animate\b[^>]*>(?:\s*<\/animate>)?/g)].map(([tag]) => tag).filter((tag) => /attributeName\s*=\s*["'](?:x|y|width|height)["']/.test(tag));
    const rest = own.reduce((text, tag) => text.replace(tag, ""), inside);
    const drawn = useSvg(item, color, place, poseOf?.(item), own.join(""));
    return group.size || rest.trim() ? `${writeTag("g", group, false)}${rest}${drawn}</g>` : drawn;
  };
  for (const match of svg.matchAll(TOKEN)) {
    const tag = parseTag(match[0]);
    if (!tag || tag.name.slice(tag.name.indexOf(":") + 1) !== "use") continue;
    const end = match.index + match[0].length;
    if (tag.closing) {
      if (!open) continue;
      out += svg.slice(copied, open.start) + write(open.attributes, svg.slice(open.inner, match.index));
      copied = end;
      open = undefined;
    } else if (isName(hrefOf(tag.attributes) ?? "")) {
      if (tag.empty) { out += svg.slice(copied, match.index) + write(tag.attributes, ""); copied = end; } else open = { start: match.index, attributes: tag.attributes, inner: end };
    }
  }
  return { svg: out + svg.slice(copied), items };
}

/** Whether markup places a named picture. */
export const usesPictures = (svg: string): boolean => [...svg.matchAll(/<(?:\w+:)?use\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].some((match) => isName(match[1] ?? match[2]!));

// The answer -----------------------------------------------------------------------------------------------------------

/** The credit line that the licence of these pictures demands in the product; undefined when none does. */
export function creditOf(items: readonly Named[]): string | undefined {
  const { sources } = pictureLibrary();
  const byAuthor = new Map<string, Set<string>>();
  for (const { picture, subject } of items) {
    const source = sources[picture.id[0]!]!;
    if (!source.creditDuty || source.withoutDuty?.includes(picture.author)) continue;
    byAuthor.set(picture.author, (byAuthor.get(picture.author) ?? new Set()).add(subject));
  }
  if (!byAuthor.size) return undefined;
  return `Icons made by ${[...byAuthor].map(([author, subjects]) => `${author} (${[...subjects].join(", ")})`).join(", ")}, game-icons.net, CC BY 3.0, changed`;
}

/** Subjects whose versions an answer lists, when several are drawn. */
const LISTED = 3;

/** What the answer says about the pictures: unknown words first, then which versions exist. */
export function pictureReport(items: readonly Named[]): { versions?: string; credit?: string } {
  const notes: string[] = [];
  const seen = new Set<string>();
  const colors = ["black", "white", "red", "cyan", "purple", "green", "blue", "yellow", "orange", "brown", "pink", "grey", "gray"];
  for (const { subject, words, unknown } of items) {
    if (unknown === undefined) continue;
    seen.add(subject);
    const color = unknown.split(" ").some((word) => colors.includes(word));
    notes.push(`${subject}: no version "${unknown}"${words.length ? `; has ${words.slice(0, 5).join(", ")}` : ""}${color ? "; for a colour write #0-#f after the name" : ""}`);
  }
  for (const { subject, words } of items) {
    if (seen.has(subject) || !words.length || seen.size >= LISTED) continue;
    seen.add(subject);
    notes.push(`${subject}: also ${words.slice(0, 5).join(", ")}`);
  }
  const credit = creditOf(items);
  return { ...(notes.length ? { versions: notes.join(". ") } : {}), ...(credit ? { credit } : {}) };
}

/** The comment line for the .inc file: the pictures, their set and licence, and the credit. */
export function pictureComment(items: readonly Named[]): string {
  const { sources } = pictureLibrary();
  const bySet = new Map<string, Set<string>>();
  for (const { picture, subject } of items) bySet.set(picture.id[0]!, (bySet.get(picture.id[0]!) ?? new Set()).add(subject));
  const sets = [...bySet].map(([key, subjects]) => `${[...subjects].join(", ")} (${sources[key]!.name} by ${sources[key]!.by}, ${sources[key]!.licence}, changed)`);
  const credit = creditOf(items);
  return `; Pictures: ${sets.join("; ")}.${credit ? ` ${credit}.` : ""}\n`;
}
