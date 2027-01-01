// The named pictures: a caller writes svg:"snail" or <use href="snail"/> and the server draws. data/graphics/pictures.bin
// holds their outlines (packed by scripts/pictures/build.mjs, which also says where they come from); it is read at the first
// name. A picture is a list of areas in one colour each, in a box of its own size with the ground at the lower edge.
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { ToolValidationError } from "../tools/errors.js";
import { materialNames, materialOf, materialPicture, moves, type Material } from "./materials.js";
import { VIC_PALETTE } from "../vicBitmap.js";
import { TOKEN, parseTag, writeTag } from "../svgPicture.js";
import { labOf } from "./pictureReduce.js";
import { SPRITE_COLUMNS, spritePack } from "./spritePack.js";
import { TILE_COLUMNS, tilePack } from "./tilePack.js";
import type { PixelSprite } from "./pixelSprites.js";
import type { PixelTile } from "./pixelTiles.js";

export interface PictureSource {
  readonly name: string; readonly by: string; readonly source: string; readonly commit: string; readonly package: string;
  readonly licence: string; readonly licenceUrl: string; readonly licenceFile: string; readonly creditDuty: boolean; readonly withoutDuty?: readonly string[];
}

/** M x y, L x y, C x1 y1 x2 y2 x y, Z, as numbers after the letter. */
export type Command = readonly [op: "M" | "L" | "C" | "Z", ...values: number[]];
export interface Shape { readonly color: number; readonly commands: readonly Command[] }
/** The shapes `first` to `first + count - 1`: on the movement `on` they move in the way `how` by `by` units or degrees; the joint is at x, y. */
export interface Part { readonly on: string; readonly how: string; readonly x: number; readonly y: number; readonly by: number; readonly first: number; readonly count: number }
export interface Picture {
  /** Set and name in it, "g:snail". */
  readonly id: string;
  readonly width: number;
  readonly height: number;
  /** Has no colours of its own: one ink. */
  readonly mono: boolean;
  /** The C64 colour that a picture of one ink has beside coloured ones. */
  readonly natural: number;
  /** Has wings that the server added; they keep their own colours. */
  readonly winged?: boolean;
  /** Shows only a head or a bust, which has no legs to walk on. */
  readonly head?: boolean;
  /** Groups of shapes that a movement moves while the others stand still. */
  readonly parts?: readonly Part[];
  readonly evenOdd: boolean;
  readonly author: string;
  readonly shapes: readonly Shape[];
}

interface Subject { readonly name: string; readonly versions: ReadonlyArray<{ readonly word: string; readonly picture: number }> }
interface Library { readonly sources: Readonly<Record<string, PictureSource>>; readonly pictures: readonly Picture[]; readonly subjects: readonly Subject[]; readonly byName: ReadonlyMap<string, Subject>;
  /** The names without their spaces: "hotdog", "space ship". */
  readonly squeezed: ReadonlyMap<string, Subject>;
  /** What is drawn as a tile, by its names, with the words that are true of it. */
  readonly tiles: ReadonlyMap<string, { readonly name: string; readonly facts: readonly string[] }> }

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
    const [id, width, height, mono, evenOdd, author, head, moving] = text.split("|");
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
    return { id: id!, width: Number(width), height: Number(height), mono: mono !== "", natural: parseInt(mono || "1", 16), evenOdd: evenOdd === "1", author: author!, ...(head ? { head: true } : {}), ...(moving ? { parts: moving.split(";").map((text) => { const [on, how, ...v] = text.split(","), [px, py, by, first, count] = v.map(Number); return { on: on!, how: how!, x: px!, y: py!, by: by!, first: first!, count: count! }; }) } : {}), shapes };
  });
  const byName = new Map<string, Subject>();
  const subjects = header.subjects.map((text): Subject => {
    const [names, versions] = text.split("|");
    const all = names!.split(",");
    const subject = { name: all[0]!, versions: versions!.split(",").map((version) => { const [word, picture] = version.split(":"); return { word: word!, picture: Number(picture) }; }) };
    for (const name of all) byName.set(plain(name), subject);
    return subject;
  });
  // The names that only the sprites drawn in pixels have, and their synonyms.
  const addDrawn = (name: string, also: readonly string[], draw: () => Picture): void => {
    let subject = byName.get(name);
    if (!subject) {
      pictures.push(draw());
      subject = { name, versions: [{ word: "", picture: pictures.length - 1 }] };
      subjects.push(subject);
      byName.set(name, subject);
    }
    for (const word of also) if (!byName.has(word)) byName.set(word, subject);
  };
  for (const [name, color, still, , also = []] of spritePack()) addDrawn(name, also, () => pictureOfPixels(name, color, still, SPRITE_COLUMNS, [["0", 0], ["c", color], ["1", 1]]));
  const tiles = new Map<string, { name: string; facts: readonly string[] }>();
  for (const [name, still, , also, facts] of tilePack().things) {
    const signs = [...new Set(still)].filter((sign) => sign !== ".").sort();
    addDrawn(name, also, () => pictureOfPixels(name, 1, still, TILE_COLUMNS, signs.map((sign) => [sign, parseInt(sign, 16)])));
    for (const word of [name, ...also]) tiles.set(word, { name, facts });
  }
  return (library = { sources: header.sources, pictures, subjects, byName, squeezed: new Map([...byName].map(([name, subject]) => [name.replace(/ /g, ""), subject])), tiles });
}

/** A sprite or a tile as outlines, for the sizes and modes that its pixels do not fit: a shape for each colour, a box for each run of pixels. */
function pictureOfPixels(name: string, color: number, still: string, columns: number, inks: ReadonlyArray<readonly [sign: string, ink: number]>): Picture {
  const at = (p: number): readonly [number, number] => [p % columns, Math.floor(p / columns)];
  const drawn = [...still].flatMap((one, p) => (one === "." ? [] : [at(p)]));
  const left = Math.min(...drawn.map(([x]) => x)), top = Math.min(...drawn.map(([, y]) => y));
  const width = 2 * (Math.max(...drawn.map(([x]) => x)) + 1 - left), height = Math.max(...drawn.map(([, y]) => y)) + 1 - top;
  const shapes = inks.flatMap(([role, ink]): Shape[] => {
    const commands = [...still.matchAll(new RegExp(role, "g"))].flatMap((match): Command[] => {
      const [column, row] = at(match.index);
      if (column && still[match.index - 1] === role) return [];
      let end = column + 1;
      while (end < columns && still[match.index + end - column] === role) end += 1;
      const [x0, x1, y] = [2 * (column - left), 2 * (end - left), row - top];
      return [["M", x0, y], ["L", x1, y], ["L", x1, y + 1], ["L", x0, y + 1], ["Z"]];
    });
    return commands.length ? [{ color: c64(ink), commands }] : [];
  });
  return { id: `o:${name}`, width, height, mono: false, natural: color, evenOdd: false, author: "", shapes };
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
  const scored = [...new Set([...pictureLibrary().byName.keys(), ...materialNames()])].map((known) => {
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
  /** The end of a phrase that the picture does not show, such as "with a throwing arm". */
  readonly without?: string;
  /** A terrain or building material instead of a picture of the pack. */
  readonly material?: { readonly kind: Material; readonly version: number };
  /** The tile that is drawn in C64 pixels for it, when the name is read as a tile. */
  readonly tile?: string;
  /** Set by a word of the name, such as "red" or "left". */
  readonly color?: number;
  readonly flip?: boolean;
  /** Markup that stands in a list of names. */
  readonly markup?: string;
}

/** The same subject as a version with a whole body, for a movement that needs legs; undefined when it has none. */
export function withBody(item: PictureItem): PictureItem | undefined {
  if (!item.picture.head) return item;
  const subject = pictureLibrary().byName.get(plain(item.subject));
  const version = subject?.versions.find(({ picture }) => !pictureLibrary().pictures[picture]!.head);
  if (!version) return undefined;
  const picture = pictureLibrary().pictures[version.picture]!;
  return { ...item, picture: item.picture.winged ? withWings(picture) : picture, words: wordsOf(subject!).filter((word) => word !== version.word) };
}

/** Words that change any picture, where it has no version of that name. */
const COLOR_WORDS: Readonly<Record<string, number>> = {
  black: 11, white: 1, red: 2, cyan: 3, turquoise: 3, purple: 4, violet: 4, magenta: 4, green: 5, blue: 6, yellow: 7, golden: 7, gold: 7, orange: 8,
  brown: 9, pink: 10, grey: 12, gray: 12, silver: 15,
};
const FILLERS = /^(?:a|an|the|animated|moving|seamless|tileable|texture|pattern|terrain|tile|right|facing|multicolou?r|hires|sprites?|pixel|art|c64|image|picture|icon|simple|cute|typical|medieval|animation|animations|walking|running|flying|flapping|swimming|hopping|jumping|striking|attacking|spinning|opening|waving|rolling|burning|glowing)$/;
/** A sentence of a request that says what to do with the pictures: "Save the data as an include file". */
const ORDER = /^(?:arrange|save|each|create|make|draw|use|keep|deliver|write|place|export|put|all|every)\s/i;
/** What a request says about the look of all pictures, and not a picture. */
const LOOK = /^no\s|\b(?:backgrounds?|palettes?|contrast|silhouettes?|outlines?|pixels?|labels?|style|readable|consistent)\b/i;
/** What follows the subject in a phrase: "catapult with throwing arm", "gate that opens". */
const CLAUSE = /\s+(?:with|that|which|whose|made of|made from|in|on|for)\s+.*$/i;

const splitWords = (word: string): string[] => word.split(/[ -]/);
/** The version whose words are all among the adjectives, the longest first. */
function versionOf<T extends { readonly word: string }>(versions: readonly T[], adjectives: readonly string[]): { version: T; left: string[] } {
  const version = versions.filter(({ word }) => word && splitWords(word).every((part) => adjectives.includes(part))).sort((a, b) => b.word.length - a.word.length)[0] ?? versions[0]!;
  const used = splitWords(version.word);
  return { version, left: adjectives.filter((word) => !used.includes(word)) };
}

const pictureNamed = (subject: Subject, adjectives: readonly string[]): Named & { left: string[] } => {
  const { version, left } = versionOf(subject.versions, adjectives);
  return { subject: subject.name, picture: pictureLibrary().pictures[version.picture]!, words: wordsOf(subject).filter((word) => word !== version.word), left };
};

/** What is drawn as a tile; "dead tree" is a version of the subject and another picture. */
function tileNamed(name: string, adjectives: readonly string[]): (Named & { left: string[] }) | undefined {
  const tile = singulars(name).map((form) => pictureLibrary().tiles.get(form)).find(Boolean);
  if (!tile) return undefined;
  const usual = pictureNamed(subjectOf(tile.name)!, []), other = pictureNamed(subjectOf(name) ?? subjectOf(tile.name)!, adjectives);
  const left = adjectives.filter((word) => !tile.facts.includes(word));
  return other.left.length < left.length ? undefined : { ...usual, subject: tile.name, tile: tile.name, left };
}

function materialNamed(words: readonly string[]): (Named & { left: string[] }) | undefined {
  for (let from = 0; from < words.length; from += 1) {
    const name = words.slice(from).join(" ");
    const kind = singulars(name).map(materialOf).find(Boolean);
    if (!kind) continue;
    const { version, left } = versionOf(kind.versions, words.slice(0, from));
    return { subject: kind.names[0]!, picture: materialPicture(kind, kind.versions.indexOf(version)), material: { kind, version: kind.versions.indexOf(version) }, words: kind.versions.map(({ word }) => word).filter((word) => word && word !== version.word), left };
  }
  return undefined;
}

/** The wings are the first shapes. */
export const WING_SHAPES = 4;

/** The picture with a pair of wings behind it, in the same frame: the picture takes its lower middle. */
function withWings(picture: Picture): Picture {
  const width = 127, height = 111, scale = Math.min(70 / picture.width, 84 / picture.height);
  const left = (width - picture.width * scale) / 2, top = height - picture.height * scale;
  const wing = (mirrored: boolean, color: number, points: readonly number[]): Shape => {
    const p = points.map((value, i) => (i % 2 || !mirrored ? value : width - value));
    const [mx, my, a, b, c, d, e, f, g, h, k, l, m, n, x, y] = p as [number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number];
    return { color, commands: [["M", mx, my], ["C", a, b, c, d, e, f], ["C", g, h, k, l, m, n], ["L", x, y], ["Z"]] };
  };
  const wings = [false, true].flatMap((mirrored) => [
    wing(mirrored, c64(15), [46, 78, 30, 80, 8, 62, 0, 14, 14, 22, 36, 30, 50, 50, 50, 78]),
    wing(mirrored, c64(12), [46, 78, 34, 86, 16, 82, 5, 52, 14, 62, 26, 68, 46, 66, 46, 78]),
  ]);
  const body = picture.shapes.map((shape): Shape => ({ ...shape, commands: shape.commands.map(([op, ...v]) => [op, ...v.map((value, i) => (i % 2 ? top : left) + value * scale)] as Command) }));
  return { ...picture, width, height, winged: true, shapes: [...wings, ...body] };
}

/** How a name is read: as a tile, "stone" and "water" are materials; as a sprite they are a boulder and a drop. */
export interface Reading { readonly tiles?: boolean }

/** What words such as "angry dragon" name, or undefined. The longest name at the end is the subject ("hot dog" is no dog). */
function namedBy(text: string, { tiles = false }: Reading): Named | undefined {
  const words = plain(text).split(" ");
  let picture: (Named & { left: string[] }) | undefined;
  const find = (): void => {
    for (let from = 0; from < words.length && !picture; from += 1) {
      const name = words.slice(from).join(" ");
      picture = tiles ? tileNamed(name, words.slice(0, from)) : undefined;
      const subject = picture ? undefined : subjectOf(name);
      if (subject) picture = pictureNamed(subject, words.slice(0, from));
    }
  };
  find();
  // "knight walking", "explosion animation": the subject is before the words that name nothing.
  while (!picture && words.length > 1 && FILLERS.test(words[words.length - 1]!) && !(tiles && materialNamed(words))) { words.pop(); find(); }
  // "dragon head": the version behind its subject.
  for (let to = words.length - 1; to > 0 && !picture; to -= 1) {
    const subject = subjectOf(words.slice(0, to).join(" "));
    const found = subject && pictureNamed(subject, words.slice(to));
    if (found && !found.left.length) picture = found;
  }
  const bare = words.filter((word, i) => !FILLERS.test(word) && !(i === words.length - 1 && /^tiles?$/.test(word)));
  const material = materialNamed(words) ?? materialNamed(bare);
  const count = (found: { left: string[] }): number => found.left.filter((word) => !FILLERS.test(word)).length;
  const first = tiles ? material : picture, second = tiles ? picture : material;
  const found = first && second ? (count(first) <= count(second) ? first : second) : first ?? second;
  if (!found) return undefined;
  const { left, ...named } = found;
  const color = left.find((word) => word in COLOR_WORDS);
  const wings = !named.material && left.find((word) => /^(?:flying|winged)$/.test(word));
  const unknown = left.filter((word) => word !== color && word !== wings && word !== "left" && !FILLERS.test(word)).join(" ");
  return {
    ...named, ...(wings ? { picture: withWings(named.picture) } : {}), ...(color ? { color: COLOR_WORDS[color]! } : {}),
    ...(left.includes("left") ? { flip: true } : {}), ...(unknown ? { unknown } : {}),
  };
}

const unknownName = (text: string): never => fail(`There is no picture "${text.trim()}". Nearest names: ${nearest(plain(text)).join(", ")}. Or draw it as SVG markup.`);
/** As `namedBy`, for phrases: in "stream with moving water" the subject stands in front. */
function phraseNamed(text: string, reading: Reading): Named | undefined {
  const head = text.replace(CLAUSE, ""), whole = namedBy(text, reading);
  if (head === text || (whole && whole.unknown === undefined)) return whole;
  const short = namedBy(head, reading);
  if (!short) return whole;
  const without = plain(text.slice(head.length));
  return /^(?:with|that|which) (?:moves|moving|animated|flows|flowing)\b/.test(without) ? short : { ...short, without };
}
export const findPicture = (text: string, reading: Reading = {}): Named => namedBy(text, reading) ?? unknownName(text);

/** One entry of a list such as "angry dragon #6 flip 48x42", or a drawing in markup. */
export interface PictureItem extends Named { readonly flip: boolean; readonly size?: { readonly width: number; readonly height: number }; /** "animated water" */ readonly animated?: boolean; /** Drawn in the pixels of a sprite, instead of the picture. */ readonly sprite?: PixelSprite; /** The same as a tile. */ readonly drawnTile?: PixelTile }
/** A name of a list that nothing has, and the nearest names. */
export interface Missing { readonly name: string; readonly nearest: readonly string[]; /** Differs from the nearest name by a typing error only. */ readonly typo: boolean }

/** The text of a list and the markup in it: each run of elements is one drawing. */
function listParts(text: string, ignored: string[] = []): Array<{ text: string; markup: boolean }> {
  const parts: Array<{ text: string; markup: boolean }> = [];
  let depth = 0, start = 0, end = 0;
  const words = (to: number): void => { for (const sentence of text.slice(end, to).split(/\.(?=\s|$)/)) {
    // "Create six sprites: a chef, a mouse": the names are behind the colon.
    const names = sentence.replace(/^[^:,;\n]*:(?=\s)/, "");
    if (names !== sentence) ignored.push(sentence.slice(0, sentence.length - names.length).replace(/:$/, "").trim());
    if (names === sentence && parts.length && ORDER.test(sentence.trim())) { ignored.push(sentence.trim()); continue; }
    for (const part of names.split(/[,;\n]/)) if (part.trim()) parts.push({ text: part.trim(), markup: false });
  } };
  for (const match of text.matchAll(TOKEN)) {
    const tag = parseTag(match[0]);
    if (!tag) { if (!depth) { words(match.index); end = match.index + match[0].length; } continue; }
    if (!depth && !tag.closing) {
      const between = text.slice(end, match.index);
      const joined = parts.length > 0 && parts[parts.length - 1]!.markup && !between.trim() && !/^\s*<svg/.test(parts[parts.length - 1]!.text);
      words(match.index);
      start = match.index;
      if (joined) start -= between.length + parts.pop()!.text.length;
    }
    depth = Math.max(0, depth + (tag.closing ? -1 : tag.empty ? 0 : 1));
    if (!depth) { end = match.index + match[0].length; parts.push({ text: text.slice(start, end), markup: true }); }
  }
  if (depth) { end = text.length; parts.push({ text: text.slice(start), markup: true }); }
  words(text.length);
  return parts;
}

const NO_PICTURE: Picture = { id: "x:", width: 24, height: 21, mono: false, natural: 1, evenOdd: false, author: "", shapes: [] };
export const markupItem = (markup: string, subject = "drawing"): PictureItem => ({ subject, picture: NO_PICTURE, words: [], flip: false, markup });

/** The entries of a list that are known, and the names that are not. */
export function readPictureList(text: string, reading: Reading = {}): { items: PictureItem[]; missing: Missing[]; /** Text that was read as a description or an order, not as a name. */ ignored: string[] } {
  const ignored: string[] = [];
  const parts = listParts(text, ignored);
  if (!parts.length) fail('svg is empty; write a name such as "snail", or markup.');
  const missing: Missing[] = [];
  const said = (word: string): boolean => FILLERS.test(word) || /^(?:\d+x\d+|#[0-9a-f]|flip)$/i.test(word);
  // "catapult, multicolor sprite 24x21": the second entry names nothing.
  const naming = parts.filter((part) => part.markup || !plain(part.text).split(" ").every(said));
  if (naming.length) ignored.push(...parts.filter((part) => !naming.includes(part)).map(({ text: words }) => words));
  const items = (naming.length ? naming : parts).flatMap((part): PictureItem[] => {
    if (part.markup) return [markupItem(part.text)];
    let color: number | undefined, flip = false, size: PictureItem["size"];
    const rest: string[] = [];
    for (const word of part.text.split(/\s+/)) {
      const dimensions = /^(\d+)x(\d+)$/i.exec(word);
      if (/^#[0-9a-f]$/i.test(word)) color = parseInt(word.slice(1), 16);
      else if (/^#1[0-5]$/.test(word)) color = Number(word.slice(1));
      else if (word.startsWith("#")) fail(`"${word}" is not a colour of the C64; write #0 to #f after the name.`);
      else if (dimensions) size = { width: Number(dimensions[1]), height: Number(dimensions[2]) };
      else if (word.toLowerCase() === "flip") flip = true;
      else rest.push(word);
    }
    const name = rest.join(" ");
    const found = /[a-z]/i.test(name) ? phraseNamed(name, reading) : undefined;
    if (!found && parts.length > 1 && /\s/.test(name) && LOOK.test(name)) { ignored.push(name); return []; }
    if (!found) { const near = nearest(plain(name)); missing.push({ name, nearest: near, typo: near.some((known) => known[0] === plain(name)[0] && edits(plain(name), known) <= Math.min(2, name.length / 4)) }); return []; }
    const animated = found.material !== undefined && moves(found.material.kind, found.material.version) && /\b(?:animated|moving|flowing|flows|moves)\b/i.test(name);
    return [{ ...found, flip: flip !== (found.flip ?? false), ...(color !== undefined ? { color } : {}), ...(size ? { size } : {}), ...(animated ? { animated } : {}) }];
  });
  if (!items.length) fail(missing.map(({ name, nearest: near }) => `There is no picture "${name}". Nearest names: ${near.join(", ")}.`).join(" ") + " Or draw it as SVG markup.");
  return { items, missing, ignored };
}

export function parsePictureList(text: string, reading: Reading = {}): PictureItem[] {
  const { items, missing } = readPictureList(text, reading);
  if (missing.length) unknownName(missing[0]!.name);
  return items;
}

/** Whether `svg` holds names instead of markup. */
export function isPictureList(svg: string): boolean {
  if (!svg.includes("<")) return /[a-z]/i.test(svg);
  const parts = listParts(svg);
  // Words outside of every element are names.
  if (parts.filter((part) => part.markup && /^\s*<svg\b/.test(part.text)).length > 1) return true;
  return parts.some((part) => part.markup) && parts.some((part) => !part.markup && /[a-z]{2}/i.test(part.text));
}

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
  if (picture.mono) return picture.shapes.map((shape) => (picture.winged && shape.color !== WHITE ? shape.color : to));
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

/** A picture that fills a cell up to its free `rim`, standing on the lower edge. All steps of a movement get the box of the movement. */
export function cellSvg(item: Pick<PictureItem, "picture" | "color">, shapes: readonly Shape[], box: Box, cellWidth: number, cellHeight: number, rim: { readonly x: number; readonly y: number } = { x: 0, y: 0 }): string {
  const width = cellWidth - 2 * rim.x, height = cellHeight - 2 * rim.y;
  const w = Math.max(1, box.right - box.left), h = Math.max(1, box.bottom - box.top);
  const scale = Math.min(width / w, height / h);
  // The figures of this project are drawn on the pixels of a sprite; stretched, their eyes would fall between two lines.
  const stretch = item.picture.id.startsWith("o:") ? 1 : STRETCH;
  const wide = Math.min(width, w * scale * stretch), high = Math.min(height, h * scale * stretch);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-rim.x} ${-rim.y} ${cellWidth} ${cellHeight}"><svg x="${shown((width - wide) / 2)}" y="${shown(height - high)}" width="${shown(wide)}" height="${shown(high)}" viewBox="${[box.left, box.top, w, h].map(shown).join(" ")}" preserveAspectRatio="none">${pathsOf(item.picture, shapes, item.color === undefined ? undefined : c64(item.color))}</svg></svg>`;
}

/** Markup of a list as a cell, or as a part of a screen at `place`. */
export function markupCell(markup: string, width: number, height: number, place?: { x: number; y: number }): string {
  const text = expandPictures(markup).svg;
  const match = /^\s*<(?:\w+:)?svg\b[^>]*>/.exec(text);
  const tag = match && parseTag(match[0].trim());
  const attributes = new Map(tag ? tag.attributes : []);
  if (!attributes.has("viewBox")) attributes.set("viewBox", `0 0 ${parseFloat(attributes.get("width") ?? "") || width} ${parseFloat(attributes.get("height") ?? "") || height}`);
  attributes.set("xmlns", "http://www.w3.org/2000/svg");
  for (const [key, value] of Object.entries({ ...place, width, height })) attributes.set(key, shown(value));
  return writeTag("svg", attributes, false) + (match ? text.slice(match[0].length) : `${text}</svg>`);
}

/** The pictures of a list side by side on a screen, each as large as its share allows. */
export function screenSvg(items: readonly PictureItem[], width = 320, height = 200): string {
  const columns = Math.min(items.length, Math.ceil(Math.sqrt((items.length * width) / height)));
  const rows = Math.ceil(items.length / columns);
  const cellWidth = width / columns, cellHeight = height / rows;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${items.map((item, i) => {
    const w = item.size?.width ?? cellWidth * 0.9, h = item.size?.height ?? cellHeight * 0.9;
    const x = (i % columns) * cellWidth + (cellWidth - w) / 2, y = Math.floor(i / columns) * cellHeight + (cellHeight - h) / 2;
    return item.markup === undefined ? useSvg(item, item.color === undefined ? undefined : c64(item.color), { x, y, width: w, height: h }) : markupCell(item.markup, w, h, { x, y });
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
export function expandPictures(svg: string, poseOf?: PoseOf, legs = false): { svg: string; items: PictureItem[] } {
  const items: PictureItem[] = [];
  let out = "", copied = 0;
  let open: { start: number; attributes: Map<string, string>; inner: number } | undefined;
  const write = (attributes: Map<string, string>, inside: string): string => {
    const [named] = parsePictureList(hrefOf(attributes)!.replace(/[,;]/g, " ")) as [PictureItem];
    const item = legs ? withBody(named) ?? named : named;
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
    const source = sources[picture.id[0]!];
    if (!source?.creditDuty || source.withoutDuty?.includes(picture.author)) continue;
    byAuthor.set(picture.author, (byAuthor.get(picture.author) ?? new Set()).add(subject));
  }
  if (!byAuthor.size) return undefined;
  return `Icons made by ${[...byAuthor].map(([author, subjects]) => `${author} (${[...subjects].join(", ")})`).join(", ")}, game-icons.net, CC BY 3.0, changed`;
}

const isCompound = (unknown: string): boolean => unknown.split(" ").some((word) => subjectOf(word) !== undefined);

/** Subjects whose versions an answer lists, when several are drawn. */
const LISTED = 3;

/** What the answer says about the pictures: unknown words first, then which versions exist. */
export function pictureReport(items: readonly Named[]): { versions?: string; credit?: string } {
  const notes: string[] = [];
  for (const { subject, without } of items) if (without) notes.push(`${subject} is drawn without "${without}"`);
  const seen = new Set<string>();
  const known = (words: readonly string[]): string => words.slice(0, 5).join(", ");
  for (const { subject, words, unknown } of items) {
    if (unknown === undefined) continue;
    seen.add(subject);
    // A water mill is no mill with water: two things in one name are often a third one.
    const compound = isCompound(unknown);
    notes.push(compound ? `"${unknown} ${subject}" is drawn as a plain ${subject}; if it is another thing, draw it as <svg>` : `${subject}: no version "${unknown}"${words.length ? `; has ${known(words)}` : ""}`);
  }
  for (const { subject, words } of items) {
    if (seen.has(subject) || !words.length || seen.size >= LISTED) continue;
    seen.add(subject);
    notes.push(`${subject}: also ${known(words)}`);
  }
  const flows = items.find((item) => item.material && moves(item.material.kind, item.material.version) && !(item as PictureItem).animated);
  if (flows) notes.push(`"animated ${flows.subject}" moves`);
  const credit = creditOf(items);
  // Without this, "no version" reads as if the picture were missing, and the whole list is drawn again by hand.
  const inexact = items.some(({ unknown, without }) => unknown !== undefined || without !== undefined);
  return { ...(notes.length ? { versions: `${inexact ? "All of these are drawn. " : ""}${notes.join(". ")}` } : {}), ...(credit ? { credit } : {}) };
}

/** What the answer says about names that nothing has: the nearest ones, and the call that adds them. */
export function missingReport(missing: readonly Missing[], call: { readonly op: string; readonly name?: string; readonly sharedColors?: readonly number[]; readonly background?: number }): string {
  const names = missing.map(({ name, nearest: near }) => `no "${name}" (nearest: ${near.slice(0, 4).join(", ")})`).join("; ");
  const typos = missing.filter(({ typo }) => typo), others = missing.filter(({ typo }) => !typo);
  const list = [...typos.map(({ name, nearest: near }) => [...near].sort((a, b) => edits(plain(name), a) - edits(plain(name), b))[0]!), ...others.map(({ name }) => `<svg>...${name}...</svg>`)].join(", ");
  const more = [`op:"${call.op}"`, `draw:'${list}'`, ...(call.name ? [`name:"${call.name}2"`] : []), ...(call.background === undefined ? [] : [`background:"${call.background}"`]), ...(call.sharedColors ? [`sharedColors:[${call.sharedColors.join(",")}]`] : [])];
  return `${names}. The others are drawn; to add: {${more.join(", ")}}`;
}

/** The comment line for the .inc file: the pictures, their set and licence, and the credit. Own drawings need none. */
export function pictureComment(items: readonly Named[]): string {
  const { sources } = pictureLibrary();
  const bySet = new Map<string, Set<string>>();
  for (const { picture, subject } of items) if (sources[picture.id[0]!]?.licence) bySet.set(picture.id[0]!, (bySet.get(picture.id[0]!) ?? new Set()).add(subject));
  if (!bySet.size) return "";
  const sets = [...bySet].map(([key, subjects]) => `${[...subjects].join(", ")} (${sources[key]!.name} by ${sources[key]!.by}, ${sources[key]!.licence}, changed)`);
  const credit = creditOf(items);
  return `; Pictures: ${sets.join("; ")}.${credit ? ` ${credit}.` : ""}\n`;
}

/** What a drawing of the caller shows, by the names of its cells, its ids and its comments, as far as the server has pictures of it. */
export function finishedNames(drawing: { readonly svg?: string; readonly pixels?: string }, reading: Reading = {}, asset?: string): string[] {
  const inside = drawing.pixels !== undefined
    ? [...drawing.pixels.matchAll(/^([A-Za-z][\w -]*):\s*$/gm)].map((match) => match[1]!)
    : [...(drawing.svg ?? "").matchAll(/<!--\s*([A-Za-z][\w -]{1,30}?)\s*-->|\bid=["']([A-Za-z][\w-]{1,30})["']/g)].map((match) => match[1] ?? match[2]!);
  // One drawing in one file has the name of the file.
  const labels = inside.length || asset === undefined ? inside : [asset];
  const names = labels.map((label) => plain(label.replace(/_/g, " "))).filter((name) => { const found = name && namedBy(name, reading); return found && !isCompound(found.unknown ?? ""); });
  return [...new Set(names)];
}
