// Animated characters: the tiles of the frames become one tile set in which a character that changes from frame to frame
// is its own character, and a routine that either rewrites the bytes of those characters or switches whole charsets.
import { Buffer } from "node:buffer";
import { ToolValidationError } from "../tools/errors.js";
import type { Animation } from "./drawing.js";
import { sequenceInclude, stepCycles, type Sequence } from "./playback.js";
import type { TileSet } from "./model.js";
import { byteLines } from "./output.js";
import { MAX_CHARS, type ConvertTilesResult } from "./tiles.js";

export type AnimationKind = "chars" | "sets";

/** Most charsets of 2 KB that "sets" writes. */
const MAX_SETS = 4;
/** Most characters that one animation rewrites; the routine copies them with an 8-bit index. */
const MAX_REWRITTEN = 31;

interface AnimatedRun {
  readonly name: string;
  /** Timing and mode; its frames number the data below. */
  readonly sequence: Sequence;
  /** First animated character and how many follow it. */
  readonly first: number;
  readonly chars: number;
  readonly steps: number;
  /** steps x chars x 8 bytes. */
  readonly data: Uint8Array;
}

export interface AnimatedTiles {
  readonly result: ConvertTilesResult;
  readonly runs: readonly AnimatedRun[];
  readonly kind: AnimationKind;
  /** "sets": the charsets, 2048 bytes each. */
  readonly sets?: Uint8Array;
  /** Which drawn cells are tiles of the map, in order. */
  readonly tileCells: readonly number[];
}

const fail = (message: string): never => { throw new ToolValidationError(message, { path: "$.pixels" }); };
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/**
 * `result` converted one tile for each drawn cell, side by side. A cell that an animation shows only as a later frame is
 * not a tile of its own; the tile of the first frame is the animated one.
 */
export function animateTiles(result: ConvertTilesResult, animations: readonly Animation[], kind: AnimationKind): AnimatedTiles {
  const { set } = result;
  const firsts = new Set(animations.map((animation) => animation.frames[0]!));
  const later = new Set(animations.flatMap((animation) => animation.frames.slice(1)).filter((cell) => !firsts.has(cell)));
  const tileCells = set.map.map((_, cell) => cell).filter((cell) => !later.has(cell));
  const tileOf = (cell: number) => set.tiles[set.map[cell]!]!;
  const bytesOf = (char: number): string => Array.from(set.charset.bytes.subarray(char * 8, char * 8 + 8)).join(",");

  // A character is what it shows in every step: animated ones first, grouped by animation, then the static ones.
  const chars: Array<{ frames: string[] }> = [];
  const keys = new Map<string, number>();
  const numberOf = (key: string, frames: string[]): number => {
    const known = keys.get(key);
    if (known !== undefined) return known;
    keys.set(key, chars.length);
    return chars.push({ frames }) - 1;
  };
  const animated = new Map<number, number[]>();
  const inks = new Map<number, number[]>();
  const runs: Array<Omit<AnimatedRun, "data" | "chars"> & { chars: number }> = [];
  animations.forEach((animation, a) => {
    const frames = animation.frames.map(tileOf);
    let head = frames[0]!;
    // A character without a set bit shows paper in every colour, so it takes the colour of a frame that draws there.
    // So does a multicolor character (colour 8 to 15) without the bit pair 11.
    const empty = (char: number): boolean => bytesOf(char) === "0,0,0,0,0,0,0,0";
    const inkless = (char: number): boolean => set.charset.bytes.subarray(char * 8, char * 8 + 8).every((byte) => !(byte & (byte >> 1) & 0x55));
    const draws = (tile: typeof head, i: number): boolean => (tile.colors.length === tile.chars.length
      ? !empty(tile.chars[i]!) && !(set.shared && tile.colors[i]! >= 8 && inkless(tile.chars[i]!)) : !tile.chars.every(empty));
    const colors = head.colors.map((color, i) => frames.find((tile) => draws(tile, i))?.colors[i] ?? color);
    head = { chars: head.chars, colors };
    if (frames.some((tile) => tile.colors.some((color, i) => draws(tile, i) && color !== colors[i]))) {
      fail(`anim ${animation.name}: its frames use different colours; an animated character keeps its colour, so draw them with the same colours.`);
    }
    if (animated.has(animation.frames[0]!)) fail(`anim ${animation.name}: another animation already starts with the same cell.`);
    const first = chars.length;
    const numbers = head.chars.map((char, position) => {
      const sequence = frames.map((tile) => bytesOf(tile.chars[position]!));
      return sequence.every((bytes) => bytes === sequence[0]) ? -1 : numberOf(`${a}:${sequence.join(";")}`, sequence);
    });
    animated.set(animation.frames[0]!, numbers);
    inks.set(animation.frames[0]!, colors);
    runs.push({ name: animation.name, sequence: { ...animation, frames: frames.map((_, i) => i) }, first, chars: chars.length - first, steps: frames.length });
  });
  const tiles = tileCells.map((cell) => {
    const tile = tileOf(cell);
    const moving = animated.get(cell);
    return { colors: inks.get(cell) ?? tile.colors, chars: tile.chars.map((char, p) => (moving && moving[p]! >= 0 ? moving[p]! : numberOf(bytesOf(char), [bytesOf(char)]))) };
  });
  if (chars.length > MAX_CHARS) fail(`The tiles and their animations need ${chars.length} characters; a charset holds ${MAX_CHARS}.`);

  const charsAt = (step: (char: { frames: string[] }, index: number) => string, list = chars, from = 0): Uint8Array =>
    Uint8Array.from(list.flatMap((char, i) => step(char, from + i).split(",").map(Number)));
  const unique: typeof tiles = [];
  const map = tiles.map((tile) => {
    const key = `${tile.chars.join()}|${tile.colors.join()}`;
    const at = unique.findIndex((other) => `${other.chars.join()}|${other.colors.join()}` === key);
    return at >= 0 ? at : unique.push(tile) - 1;
  });
  const charset = charsAt((char) => char.frames[0]!);
  const next: TileSet = { ...set, charset: { glyphs: chars.length, bytes: charset }, tiles: unique, map, mapColumns: map.length, mapRows: 1 };

  let sets: Uint8Array | undefined;
  const runData = runs.map((run) => {
    if (kind === "chars" && run.chars > MAX_REWRITTEN) fail(`anim ${run.name} changes ${run.chars} characters; rewriting takes at most ${MAX_REWRITTEN}. Use animation "sets".`);
    const own = chars.slice(run.first, run.first + run.chars);
    const data = Uint8Array.from(Array.from({ length: run.steps }, (_, step) => [...charsAt((char) => char.frames[step]!, own, run.first)]).flat());
    return { ...run, data };
  });
  if (kind === "sets") {
    if (new Set(runs.map((run) => JSON.stringify([run.sequence.timing, run.sequence.mode]))).size > 1) fail('Animations that switch charsets share one rate; give them the same, or use animation "chars".');
    // Played once, each track ends on its last picture; repeated, all start again together.
    const once = runs[0]?.sequence.mode === "once";
    const count = once ? Math.max(...runs.map((run) => run.steps)) : runs.reduce((all, run) => (all * run.steps) / gcd(all, run.steps), 1);
    if (count > MAX_SETS) fail(`The animations need ${count} charsets of 2 KB; "sets" writes at most ${MAX_SETS}. Use animation "chars".`);
    sets = new Uint8Array(count * 2048);
    for (let step = 0; step < count; step += 1) {
      const runOf = (index: number) => runs.find((run) => index >= run.first && index < run.first + run.chars);
      sets.set(charsAt((char, index) => char.frames[once ? Math.min(step, (runOf(index)?.steps ?? 1) - 1) : step % (runOf(index)?.steps ?? 1)]!), step * 2048);
    }
  }
  return { result: { ...result, set: next, charsUsed: chars.length }, runs: runData.filter((run) => run.chars > 0), kind, ...(sets ? { sets } : {}), tileCells };
}

/** Cycles of one call that copies the characters of every animation. */
export const rewriteCycles = (runs: readonly AnimatedRun[]): number => runs.reduce((sum, run) => sum + stepCycles([run.sequence]) + 30 + run.chars * 8 * 15, 12);

/** What follows the tile include: the frames and `<name>_animate`. */
export function tileAnimationInclude(name: string, animated: AnimatedTiles): string {
  const p = `${name}_`;
  const { runs, kind, sets } = animated;
  if (!runs.length) return "";
  const lines: string[] = [];
  if (kind === "sets") {
    const count = sets!.length / 2048;
    lines.push(
      `; ${p}charset holds ${count} charsets of 2 KB (also in ${name}.sets) and must be 2 KB aligned.`,
      `; jsr ${p}animate once per video frame, in the lower border: it shows the set of the step through $D018.`,
      `${p}sets = ${count}`,
      ...sequenceInclude(p, [{ ...runs[0]!.sequence, name: "all", frames: Array.from({ length: count }, (_, i) => i) }], (set) => `((${p}charset + ${set * 2048}) & $3800) >> 10`),
      `${p}animate:`, "    ldx #0", `    jsr ${p}step`, `    sta ${p}bits`, "    lda $d018", "    and #$f1", `    ora ${p}bits`, "    sta $d018", "    rts",
      `${p}bits:`, "    .byte 0",
    );
    return `${lines.join("\n")}\n`;
  }
  lines.push(
    `; jsr ${p}animate once per video frame, in the lower border: it rewrites the animated characters in ${p}charset.`,
    `; ${runs.map((run) => `${run.name}: character(s) ${run.first} to ${run.first + run.chars - 1}`).join("; ")}. At most ${rewriteCycles(runs)} cycles when all change at once.`,
  );
  for (const run of runs) {
    const q = `${p}${run.name}_`;
    const size = run.chars * 8;
    const frames = Array.from({ length: run.steps }, (_, step) => step);
    lines.push(
      `${q}lo:`, `    .byte ${frames.map((step) => `<(${q}frames + ${step * size} - 1)`).join(", ")}`,
      `${q}hi:`, `    .byte ${frames.map((step) => `>(${q}frames + ${step * size} - 1)`).join(", ")}`,
      `${q}frames:`, ...byteLines(run.data, 8),
      // The set starts with frame 0, so nothing is copied before the first change.
      `${q}shown:`, "    .byte 0",
      ...sequenceInclude(q, [run.sequence], (frame) => String(frame)),
    );
  }
  lines.push(`${p}animate:`);
  for (const run of runs) {
    const q = `${p}${run.name}_`;
    lines.push(
      "    ldx #0", `    jsr ${q}step`, `    cmp ${q}shown`, `    beq ${q}done`, `    sta ${q}shown`, "    tax",
      `    lda ${q}lo,x`, `    sta ${q}load + 1`, `    lda ${q}hi,x`, `    sta ${q}load + 2`,
      `    ldy #${run.chars * 8}`,
      `${q}load:`, "    lda $ffff,y", `    sta ${p}charset + ${run.first * 8 - 1},y`, "    dey", `    bne ${q}load`,
      `${q}done:`,
    );
  }
  lines.push("    rts");
  return `${lines.join("\n")}\n`;
}

export const tileFrameBytes = (animated: AnimatedTiles): Uint8Array => animated.sets ?? Buffer.concat(animated.runs.map((run) => Buffer.from(run.data)));
