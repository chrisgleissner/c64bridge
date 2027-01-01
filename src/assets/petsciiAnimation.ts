// PETSCII pictures written as the characters themselves, and PETSCII animation: 40x25 screens, per step only the cells
// that change, and a routine that writes them.
//
// `chars` rows are the C64's upper-case and graphics characters. "text |7" colours the row, "text |77.2" column by
// column; "color 7" and "color ♥=2" set the defaults; "at 10,5" places the picture, else it is in the middle. With an
// "anim name: ..." line, "name:" starts a frame, "b = a right 1:" copies one, "2: text" replaces a row and "2,5: text"
// cells from column 5; "anim name: a right 1 x10" moves a frame over the screen in 10 pictures.
import { findGlyphByBasicChar, getChargenGlyphs } from "../chargen.js";
import { ToolValidationError } from "../tools/errors.js";
import { byteLines } from "./output.js";
import { NTSC_HZ, PAL_HZ, STEP_CYCLES, distinctPictures, parseSequence, sequenceInclude, skipsOnPal, stepsOf, type Sequence } from "./playback.js";

export interface CharScreen {
  /** 1000 screen codes. */
  readonly codes: Uint8Array;
  /** 1000 colour RAM values. */
  readonly colors: Uint8Array;
}

export interface CharSheet {
  readonly screens: CharScreen[];
  readonly animations: Sequence[];
}

const COLUMNS = 40;
const ROWS = 25;
const SPACE = 32;
const MAX_TEXT = 256 * 1024;

const fail = (message: string): never => { throw new ToolValidationError(message, { path: "$.chars" }); };

/** Block elements, as their bitmaps, and lines that the character table has no Unicode name for. */
const BLOCKS: Readonly<Record<string, (x: number, y: number) => boolean>> = {
  "▘": (x, y) => x < 4 && y < 4, "▝": (x, y) => x >= 4 && y < 4, "▖": (x, y) => x < 4 && y >= 4, "▗": (x, y) => x >= 4 && y >= 4,
  "▀": (_, y) => y < 4, "▄": (_, y) => y >= 4, "▌": (x) => x < 4, "▐": (x) => x >= 4, "█": () => true, "■": () => true,
  "◢": (x, y) => x + y >= 7, "◣": (x, y) => y >= x, "◤": (x, y) => x + y <= 7, "◥": (x, y) => x >= y,
  "▚": (x, y) => x < 4 === y < 4, "▞": (x, y) => x < 4 !== y < 4,
  "▛": (x, y) => x < 4 || y < 4, "▜": (x, y) => x >= 4 || y < 4, "▙": (x, y) => x < 4 || y >= 4, "▟": (x, y) => x >= 4 || y >= 4,
  "▁": (_, y) => y === 7, "▂": (_, y) => y >= 6, "▃": (_, y) => y >= 5, "▔": (_, y) => y === 0,
  "▏": (x) => x === 0, "▎": (x) => x < 2, "▍": (x) => x < 3, "▕": (x) => x === 7,
};
const ALIASES: Readonly<Record<string, number>> = { "\\": 77, "|": 93, "●": 81, "○": 87, "┌": 112, "┐": 110, "└": 109, "┘": 125, "├": 107, "┤": 115, "┬": 114, "┴": 113, "░": 102, "▒": 102, "▓": 102, "◆": 90, "★": 42, "•": 81 };

let blockCodes: Map<string, number> | undefined;
/** The screen code that shows `character`, or undefined. */
export function screenCodeOf(character: string): number | undefined {
  if (!blockCodes) {
    blockCodes = new Map(Object.entries(ALIASES));
    for (const [name, set] of Object.entries(BLOCKS)) {
      const rows = Array.from({ length: 8 }, (_, y) => Array.from({ length: 8 }, (__, x) => (set(x, y) ? 1 : 0)).reduce<number>((a, b) => a * 2 + b, 0));
      // The ROM's thin lines are two pixels wide for some widths; the nearest character of at most a few pixels off.
      let best: { code: number; off: number } | undefined;
      for (const glyph of getChargenGlyphs()) {
        const off = rows.reduce((sum, row, y) => sum + [...(row ^ glyph.bitmap[y]!).toString(2)].filter((bit) => bit === "1").length, 0);
        if (!best || off < best.off) best = { code: glyph.screenCode, off };
      }
      if (best && best.off <= 8) blockCodes.set(name, best.code);
    }
  }
  if (character === " ") return SPACE;
  const alias = blockCodes.get(character);
  if (alias !== undefined) return alias;
  if (character === "_") return blockCodes.get("▁");
  const glyph = findGlyphByBasicChar(character);
  return glyph && glyph.screenCode < 128 ? glyph.screenCode : undefined;
}

interface Frame {
  readonly name: string | undefined;
  /** Rows of cells: screen code and colour, colour -1 for the default. */
  rows: Array<Array<{ code: number; color: number; character: string }>>;
}

const blank = (): { code: number; color: number; character: string } => ({ code: SPACE, color: -1, character: " " });

export function parseCharSheet(text: string, options: { color?: number; at?: readonly [number, number] } = {}): CharSheet {
  if (text.length > MAX_TEXT) fail(`chars has ${text.length} characters; the limit is ${MAX_TEXT}.`);
  const lines = text.split("\n").map((raw) => (/^\s*```/.test(raw) ? "" : raw.replace(/\r$/, "").replace(/\s+$/, "")));
  const animated = lines.some((line) => /^anim\s+\w+\s*:/.test(line));
  let color = options.color ?? 1;
  let at = options.at;
  const byCharacter = new Map<string, number>();
  const frames: Frame[] = [];
  const animLines: Array<{ name: string; words: string[]; line: number }> = [];
  let frame: Frame | undefined;
  let derived = false;

  const cellsOfRow = (row: string, line: number): Frame["rows"][number] => {
    const coloured = /^(.*?) ?\|([0-9a-f.]+)$/i.exec(row);
    const [body, colours] = coloured && / \|[0-9a-f.]+$/i.test(row) ? [coloured[1]!, coloured[2]!] : [row, ""];
    return [...body.replace(/\s+$/, "")].map((character, x) => {
      const code = screenCodeOf(character) ?? fail(`chars line ${line}, column ${x + 1}: "${character}" is not a character of the C64 upper-case set.`);
      const digit = colours.length === 1 ? colours : colours[x];
      return { code, character, color: digit === undefined || digit === "." ? -1 : parseInt(digit, 16) };
    });
  };
  const named = (name: string, line: number): Frame => frames.find((known) => known.name === name) ?? fail(`chars line ${line}: there is no frame "${name}".`);

  // Text on the screen can look like the start of a frame ("SCORE:"). In capitals it is one only if an animation or a copy names it.
  const mentioned = new Set(lines.flatMap((row) => (/^anim\s|^[A-Za-z]\w*\s*=/.test(row) ? row.slice(row.search(/[:=]/) + 1).match(/[A-Za-z]\w*/g) ?? [] : [])));
  const isText = (row: string): boolean => { const word = /^([A-Z][A-Z0-9_]*)\s*:$/.exec(row)?.[1]; return word !== undefined && !mentioned.has(word); };

  lines.forEach((row, index) => {
    const line = index + 1;
    const defaults = /^color((?:\s+(?:\S=)?[0-9a-f])+)$/.exec(row);
    const place = /^at\s+(\d+)\s*,\s*(\d+)$/.exec(row);
    const anim = /^anim\s+([A-Za-z]\w*)\s*:(.+)$/.exec(row);
    const heading = animated && !isText(row) ? /^([A-Za-z]\w*)(?:\s*=\s*([A-Za-z]\w*)((?:\s+\w+)*))?\s*:$/.exec(row) : null;
    const patch = derived ? /^\s*(\d+)(?:\s*,\s*(\d+))?:(.*)$/.exec(row) : null;
    if (defaults) {
      for (const word of defaults[1]!.trim().split(/\s+/)) {
        if (word.length === 1) color = parseInt(word, 16);
        else byCharacter.set(word[0]!, parseInt(word.slice(2), 16));
      }
    } else if (place && !frame?.rows.length) {
      at = [Number(place[1]), Number(place[2])];
    } else if (anim) {
      animLines.push({ name: anim[1]!, words: anim[2]!.trim().split(/[\s,]+/), line });
      frame = undefined;
      derived = false;
    } else if (heading) {
      const [, name, base, words] = heading;
      frame = { name, rows: base === undefined ? [] : change(named(base, line).rows, words!.trim().split(/\s+/).filter(Boolean), line) };
      derived = base !== undefined;
      frames.push(frame);
    } else if (patch) {
      const y = Number(patch[1]) - 1;
      const column = patch[2] === undefined ? undefined : Number(patch[2]) - 1;
      // "2: text" replaces the row; one space after the colon belongs to the syntax.
      const cells = cellsOfRow(patch[3]!.replace(/^ /, ""), line);
      if (y < 0 || y >= ROWS || (column ?? 0) < 0) fail(`chars line ${line}: rows and columns count from 1.`);
      while (frame!.rows.length <= y) frame!.rows.push([]);
      const kept = column === undefined ? [] : [...frame!.rows[y]!];
      while (kept.length < (column ?? 0)) kept.push(blank());
      cells.forEach((cell, x) => { kept[(column ?? 0) + x] = cell; });
      frame!.rows[y] = kept;
    } else if (frame) {
      if (derived && row) fail(`chars line ${line}: a copy takes only lines such as "2: text" or "2,5: text".`);
      if (!derived) frame.rows.push(cellsOfRow(row, line));
    } else if (row) {
      if (animated) fail(`chars line ${line}: an animation begins each frame with a line "name:".`);
      frames.push(frame = { name: undefined, rows: [cellsOfRow(row, line)] });
    }
  });
  for (const known of frames) while (known.rows.length && !known.rows[known.rows.length - 1]!.length) known.rows.pop();
  if (!frames.length) fail("chars has no rows.");

  const width = Math.max(1, ...frames.flatMap((known) => known.rows.map((row) => row.length)));
  const height = Math.max(1, ...frames.map((known) => known.rows.length));
  if (width > COLUMNS || height > ROWS) fail(`chars is ${width} x ${height}; the screen has ${COLUMNS} columns and ${ROWS} rows.`);
  const [left, top] = at ?? [Math.floor((COLUMNS - width) / 2), Math.floor((ROWS - height) / 2)];
  if (left + width > COLUMNS || top + height > ROWS) fail(`at ${left},${top}: a picture of ${width} x ${height} leaves the screen of ${COLUMNS} columns and ${ROWS} rows.`);
  const screens: CharScreen[] = frames.map((known) => {
    const screen = { codes: new Uint8Array(1000).fill(SPACE), colors: new Uint8Array(1000).fill(color) };
    known.rows.forEach((row, y) => row.forEach((cell, x) => {
      const p = (top + y) * COLUMNS + left + x;
      screen.codes[p] = cell.code;
      screen.colors[p] = cell.color >= 0 ? cell.color : byCharacter.get(cell.character) ?? color;
    }));
    return screen;
  });

  const moved = (screen: CharScreen, dx: number, dy: number): CharScreen => {
    const from = (p: number): number => (((Math.floor(p / COLUMNS) - dy) % ROWS + ROWS) % ROWS) * COLUMNS + ((p % COLUMNS - dx) % COLUMNS + COLUMNS) % COLUMNS;
    return { codes: Uint8Array.from({ length: 1000 }, (_, p) => screen.codes[from(p)]!), colors: Uint8Array.from({ length: 1000 }, (_, p) => screen.colors[from(p)]!) };
  };
  const indexOfScreen = (screen: CharScreen): number => {
    const known = screens.findIndex((other) => other.codes.join() === screen.codes.join() && other.colors.join() === screen.colors.join());
    return known >= 0 ? known : screens.push(screen) - 1;
  };
  const frameIndex = (name: string, line: number): number => frames.indexOf(named(name, line));
  const animations = animLines.map(({ name, words, line }): Sequence => {
    let parsed: ReturnType<typeof parseSequence>;
    try { parsed = parseSequence(words); }
    catch (error) { return fail(`chars line ${line}: ${(error as Error).message}.`); }
    const { refs, timing, mode } = parsed;
    let list: number[];
    const roll = MOVES[refs[1] ?? ""];
    if (roll && refs.length >= 3) {
      const by = Number(refs[2]);
      const size = roll[0] ? COLUMNS : ROWS;
      const times = /^x(\d+)$/.exec(refs[3] ?? "");
      if (!Number.isInteger(by) || by < 1 || refs.length > (times ? 4 : 3) || (!times && size % by)) fail(`chars line ${line}: write "${refs[0]} ${refs[1]} N" with N dividing ${size}, or add xK for K pictures.`);
      const base = screens[frameIndex(refs[0]!, line)]!;
      list = Array.from({ length: Math.min(times ? Number(times[1]) : size / by, 128) }, (_, i) => indexOfScreen(moved(base, roll[0] * by * i, roll[1] * by * i)));
    } else {
      list = refs.map((ref) => frameIndex(ref, line));
    }
    if (!list.length) fail(`chars line ${line}: the animation has no frames.`);
    return { name, frames: list, timing, mode };
  });
  return { screens, animations };
}

const MOVES: Readonly<Record<string, readonly [number, number]>> = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };

/** The words of "b = a right 1 flip:": rows of the frame rolled or mirrored within its own size. */
function change(rows: Frame["rows"], words: readonly string[], line: number): Frame["rows"] {
  const width = Math.max(0, ...rows.map((row) => row.length));
  let cells = rows.map((row) => Array.from({ length: width }, (_, x) => row[x] ?? blank()));
  for (let i = 0; i < words.length; i += 1) {
    const move = MOVES[words[i]!];
    const by = Number(words[i + 1]);
    if (!move || !Number.isInteger(by)) fail(`chars line ${line}: "${words[i]}" is not a change; write left N, right N, up N or down N.`);
    const from = cells;
    const height = from.length;
    cells = from.map((row, y) => row.map((_, x) => from[(((y - move![1] * by) % height) + height) % height]![(((x - move![0] * by) % width) + width) % width]!));
    i += 1;
  }
  return cells;
}

/** A cell that shows nothing keeps the colour it had, so it is not written again. */
function settleColors(from: CharScreen, to: CharScreen): CharScreen {
  return { codes: to.codes, colors: to.colors.map((color, p) => (to.codes[p] === SPACE ? from.colors[p]! : color)) };
}

interface Write { readonly address: number; readonly value: number; readonly row: number }

/** The stores of one step, from the top of the screen down. */
function writesOf(from: CharScreen, to: CharScreen): { writes: Write[]; cells: number } {
  const writes: Write[] = [];
  let cells = 0;
  for (let row = 0; row < ROWS; row += 1) {
    const inRow: Write[] = [];
    for (let p = row * COLUMNS; p < (row + 1) * COLUMNS; p += 1) {
      const code = from.codes[p] !== to.codes[p];
      const color = to.codes[p] !== SPACE && from.colors[p] !== to.colors[p];
      if (code) inRow.push({ address: 0x0400 + p, value: to.codes[p]!, row });
      // A cell that was a space may have any colour in the colour RAM.
      if (color || (code && from.codes[p] === SPACE && to.codes[p] !== SPACE)) inRow.push({ address: 0xd800 + p, value: to.colors[p]!, row });
      if (code || color) cells += 1;
    }
    // One load serves all stores of a value in a row.
    writes.push(...inRow.sort((a, b) => a.value - b.value || a.address - b.address));
  }
  return { writes, cells };
}

/** Cycles of `<p>animate` with its jsr around the stores of a step. */
export const CALL_CYCLES = STEP_CYCLES + 65;
/** More for a routine that can take two steps in one call. */
const CATCH_UP_CYCLES = 80;
/** Raster lines from 251 to the first line of the picture, and cycles of a line. */
const VIDEO = { pal: { blank: 112, line: 63 }, ntsc: { blank: 63, line: 65 } } as const;
const BADLINE_CYCLES = 43;

interface Delta {
  readonly source: string[];
  readonly cells: number;
  readonly cycles: number;
  /** Whether every store is made before the beam draws its row, when the call starts at line 251. */
  readonly tearFree: { pal: boolean; ntsc: boolean };
}

function deltaOf(from: CharScreen, to: CharScreen): Delta {
  const { writes, cells } = writesOf(from, to);
  const source: string[] = [];
  const tearFree = { pal: true, ntsc: true };
  let cycles = CALL_CYCLES;
  let loaded = -1;
  for (const { address, value, row } of writes) {
    if (value !== loaded) {
      source.push(`    lda #${value}`);
      cycles += 2;
      loaded = value;
    }
    source.push(`    sta ${address}`);
    cycles += 4;
    for (const system of ["pal", "ntsc"] as const) {
      const { blank: lines, line } = VIDEO[system];
      // One line of slack for the wait for the raster.
      if (cycles > (lines - 1) * line + row * (8 * line - BADLINE_CYCLES)) tearFree[system] = false;
    }
  }
  source.push("    rts");
  return { source, cells, cycles, tearFree };
}

export interface CharAnimation {
  /** The include file: tables, `<p>init`, `<p>reset` and `<p>animate`. */
  readonly include: string;
  /** A program that shows the first animation. */
  readonly program: string;
  /** Every picture as 1000 screen codes and 1000 colours. */
  readonly data: Uint8Array;
  readonly pictures: number;
  readonly steps: number;
  readonly cellsPerStep: number[];
  readonly largestStep: { cells: number; cycles: number };
  readonly fitsBlank: { pal: boolean; ntsc: boolean };
  readonly tearFree: { pal: boolean; ntsc: boolean };
  readonly note: string | undefined;
}

export function buildCharAnimation(name: string, sheet: CharSheet, colors: { border: number; background: number }): CharAnimation {
  const p = `${name}_`;
  const { screens, animations } = sheet;
  // Colours of cells that show nothing follow the screen before, along each animation.
  const settled: CharScreen[] = [...screens];
  for (const animation of animations) for (let i = 1; i < animation.frames.length; i += 1) settled[animation.frames[i]!] = settleColors(settled[animation.frames[i - 1]!]!, settled[animation.frames[i]!]!);
  const { distinct, index } = distinctPictures(settled.map((screen) => [...screen.codes, ...screen.colors]));
  const pictures = distinct.map((bytes): CharScreen => ({ codes: Uint8Array.from(bytes.slice(0, 1000)), colors: Uint8Array.from(bytes.slice(1000)) }));

  const deltas: Delta[] = [];
  const known = new Map<string, number>();
  const deltaOfStep: number[] = [];
  const positions: Sequence[] = [];
  const cellsPerStep: number[] = [];
  for (const animation of animations) {
    const steps = stepsOf(animation).map((frame) => index[frame]!);
    const offset = deltaOfStep.length;
    steps.forEach((picture, i) => {
      // The step before the first is the last: the sequence loops, or starts again.
      // A sequence that plays once starts from its first picture, as `reset` draws it.
      const from = i === 0 && animation.mode === "once" ? picture : steps[(i + steps.length - 1) % steps.length]!;
      const delta = deltaOf(pictures[from]!, pictures[picture]!);
      const key = delta.source.join("\n");
      let at = known.get(key);
      if (at === undefined) {
        known.set(key, at = deltas.push(delta) - 1);
      }
      deltaOfStep.push(at);
      if (i || animation.mode !== "once") cellsPerStep.push(delta.cells);
    });
    positions.push({ ...animation, mode: animation.mode === "once" ? "once" : "loop", frames: steps.map((_, i) => offset + i) });
  }
  if (deltaOfStep.length > 255) fail(`The animations have ${deltaOfStep.length} steps together; the limit is 255.`);
  const played = deltas;
  const slowest = played.reduce((worst, delta) => (delta.cycles > worst.cycles ? delta : worst), { cells: 0, cycles: CALL_CYCLES } as Delta);
  // Above 50 pictures per second a video frame of PAL can take two steps; each writes only its changes, so both are written.
  const double = animations.some(({ timing }) => skipsOnPal(timing));
  const one = double ? { ...slowest, cycles: slowest.cycles + CATCH_UP_CYCLES } : slowest;
  const largest = double ? { ...one, cells: 2 * one.cells, cycles: 2 * one.cycles - CATCH_UP_CYCLES } : one;
  const fits = (system: "pal" | "ntsc"): boolean => (system === "pal" ? largest : one).cycles <= (VIDEO[system].blank - 1) * VIDEO[system].line;
  const fitsBlank = { pal: fits("pal"), ntsc: fits("ntsc") };
  const tearFree = { pal: fitsBlank.pal || (!double && played.every((delta) => delta.tearFree.pal)), ntsc: played.every((delta) => delta.tearFree.ntsc) };
  const slow = ([["PAL", PAL_HZ, VIDEO.pal, 312], ["NTSC", NTSC_HZ, VIDEO.ntsc, 263]] as const).filter(([system, , video, total]) => (system === "PAL" ? largest : one).cycles > total * video.line - 25 * BADLINE_CYCLES).map(([system]) => system);
  const late = (["pal", "ntsc"] as const).filter((system) => !fitsBlank[system]).map((system) => system.toUpperCase());
  const note = late.length === 0 ? undefined : [
    `The largest step does not fit into one vertical blank on ${late.join(" and ")}.`,
    (["pal", "ntsc"] as const).every((system) => fitsBlank[system] || tearFree[system]) ? "It still does not tear: the rows are written from the top, ahead of the beam." : "That step shows parts of two pictures for one video frame.",
    slow.length ? `It takes longer than a video frame on ${slow.join(" and ")}, which delays the animation.` : "",
    "Fewer changing cells, one colour or a smaller object help.",
  ].filter(Boolean).join(" ");

  const first = animations.map((animation) => index[animation.frames[0]!]!);
  const shown = [...new Set(first)];
  // Four loops of 250, so that the bytes behind the screen (the sprite pointers) stay.
  const draw = (picture: number): string[] => [
    `${p}draw${picture}:`, "    ldx #0", `${p}loop${picture}:`,
    ...[0, 250, 500, 750].flatMap((at) => [
      `    lda ${p}picture${picture} + ${at},x`, `    sta ${0x0400 + at},x`,
      `    lda ${p}picture${picture} + ${1000 + at},x`, `    sta ${0xd800 + at},x`,
    ]),
    "    inx", "    cpx #250", `    bne ${p}loop${picture}`, "    rts",
  ];
  const include = [
    `; PETSCII animation: screen $0400, colour RAM, the character ROM. jsr ${p}init with X = ${p}anim_..., then`,
    `; jsr ${p}animate with the same X once per video frame at raster line 251. jsr ${p}reset (X = ...) draws the`,
    `; first picture again, which also starts a sequence that plays once. ${p}animate takes at most ${largest.cycles} cycles.`,
    ...sequenceInclude(p, positions, (step) => String(deltaOfStep[step]!)),
    `${p}init:`,
    `    lda #${colors.border}`, "    sta $d020", `    lda #${colors.background}`, "    sta $d021",
    "    lda #$00", "    sta $d015", "    lda #$15", "    sta $d018", "    lda #$c8", "    sta $d016", "    lda #$1b", "    sta $d011",
    `${p}reset:`,
    `    lda ${p}first_lo,x`, `    sta ${p}go + 1`, `    lda ${p}first_hi,x`, `    sta ${p}go + 2`,
    "    txa", "    pha", `${p}go:`, "    jsr $ffff",
    "    lda #$ff", `    sta ${p}pos`, `    sta ${p}last`, "    pla", "    tax", "    rts",
    `${p}animate:`,
    `    jsr ${p}step`,
    ...(double ? [
      // One step after the other up to the one that shows.
      `${p}more:`, `    ldy ${p}last`, `    cpy ${p}pos`, `    beq ${p}done`, "    iny", "    tya", `    cmp ${p}len,x`, `    bcc ${p}write`, `    ldy ${p}end,x`,
      `${p}write:`, `    sty ${p}last`, "    txa", "    pha", "    tya", "    clc", `    adc ${p}start,x`, "    tay", `    lda ${p}seq,y`, "    tay",
    ] : [`    ldy ${p}pos`, `    cpy ${p}last`, `    beq ${p}done`, `    sty ${p}last`, "    tay"]),
    `    lda ${p}delta_lo,y`, `    sta ${p}call + 1`, `    lda ${p}delta_hi,y`, `    sta ${p}call + 2`,
    `${p}call:`, "    jsr $ffff", ...(double ? ["    pla", "    tax", `    jmp ${p}more`] : []),
    `${p}done:`, "    rts",
    `${p}last:`, "    .byte $ff",
    `${p}first_lo:`, `    .byte ${first.map((picture) => `<${p}draw${picture}`).join(", ")}`,
    `${p}first_hi:`, `    .byte ${first.map((picture) => `>${p}draw${picture}`).join(", ")}`,
    `${p}delta_lo:`, ...deltas.map((_, i) => `    .byte <${p}delta${i}`),
    `${p}delta_hi:`, ...deltas.map((_, i) => `    .byte >${p}delta${i}`),
    ...deltas.flatMap((delta, i) => [`${p}delta${i}:`, ...delta.source]),
    ...shown.flatMap((picture) => [
      ...draw(picture),
      `${p}picture${picture}:`, ...byteLines(pictures[picture]!.codes, 16), ...byteLines(pictures[picture]!.colors, 16),
    ]),
    "",
  ].join("\n");
  const program = [
    "*=$0801", "    .word $080b, 10", "    .byte $9e", '    .text "2061"', "    .byte 0, 0, 0",
    // BASIC's ROM makes room for a long include.
    "    sei", "    lda #$36", "    sta $01", "    ldx #0", `    jsr ${p}init`,
    "main:", "    lda $d012", "    cmp #251", "    beq main",
    "wait:", "    lda $d012", "    cmp #251", "    bne wait", "    ldx #0", `    jsr ${p}animate`, "    jmp main",
    `.include "${name}.inc"`, "",
  ].join("\n");
  return {
    include, program, data: Uint8Array.from(distinct.flat()), pictures: pictures.length, steps: positions.reduce((sum, sequence) => sum + sequence.frames.length, 0),
    cellsPerStep, largestStep: { cells: largest.cells, cycles: largest.cycles }, fitsBlank, tearFree, note,
  };
}
