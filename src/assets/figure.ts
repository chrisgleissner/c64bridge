// Figures of several sprites: which hardware sprite shows which piece, and the assembly that places and animates them.
//
// Three ways to show a figure, the first that fits:
//   direct   at most 8 sprites: each has a hardware sprite of its own.
//   shared   more, but a hardware sprite is free again before the next piece needs one: a raster interrupt gives it the
//            next piece while nothing of it is on the screen, so the moment does not matter.
//   sliding  a grid of 5 to 8 sprites a line: every hardware sprite starts again directly below itself, and its picture
//            would have to change within one raster line. Instead the data are cut into blocks that overlap: two
//            blocks that follow each other hold the same lines around the change, so the pointer can change at any time in
//            at least 5 lines. This costs a few blocks more, and no second screen and no exact timing.
import { ToolValidationError } from "../tools/errors.js";
import { byteLines, hexByte } from "./output.js";
import { sequenceInclude, stepCycles, type Sequence } from "./playback.js";

export const SPRITES_ON_A_LINE = 8;
const LINES = 21;

/** One sprite of a part, drawn in at least one picture. */
export interface FigurePiece {
  /** Offset in the part. */
  readonly x: number;
  readonly y: number;
  readonly multicolor: boolean;
  /** 63 bytes and the colour for each picture. */
  readonly bytes: readonly Uint8Array[];
  readonly colors: readonly number[];
}

export interface FigurePart {
  /** Empty for a figure that is one part. */
  readonly name: string;
  /** Front ones first. */
  readonly pieces: readonly FigurePiece[];
  readonly pictures: number;
  readonly animations: readonly Sequence[];
  /** Where each picture stands from the corner of the figure; without it the part is the figure. */
  readonly places?: ReadonlyArray<{ readonly x: number; readonly y: number }>;
}

/** What the plan needs of a piece: the first and last line that it can cover, counted from the top of the figure. */
export interface Span {
  readonly x: number;
  readonly top: number;
  readonly bottom: number;
  /** The sprites of a part move together; their first lines in each of its pictures. */
  readonly part?: string;
  readonly tops?: readonly number[];
}

interface FigureEvent {
  /** Raster line minus the Y register of the top of the figure. */
  readonly line: number;
  /** From this raster line on, minus the same, the event would change nothing that can be seen. */
  readonly last: number;
  /** shared: the pieces that take over, and their hardware sprites. */
  readonly pieces?: readonly number[];
  /** sliding: the block to show, and the row whose Y to write. */
  readonly block?: number;
  readonly row?: number;
}

export interface FigurePlan {
  readonly kind: "direct" | "shared" | "sliding";
  /** Hardware sprite of each piece. */
  readonly slots: readonly number[];
  readonly used: number;
  readonly events: readonly FigureEvent[];
  /** sliding: the first line of each block. */
  readonly starts?: readonly number[];
  readonly busiest: number;
}

const fail = (message: string, path = "$.cellWidth"): never => { throw new ToolValidationError(message, { path }); };

/** Most sprites that can stand on one raster line, and how many of them each part has there. */
export function busiestLine(spans: readonly Span[]): { line: number; sprites: number; parts: string } {
  const parts = new Map<string, Span[]>();
  for (const span of spans) parts.set(span.part ?? "", [...(parts.get(span.part ?? "") ?? []), span]);
  const topsOf = (span: Span): readonly number[] => span.tops ?? [span.top];
  const on = (list: readonly Span[], line: number): number => Math.max(...topsOf(list[0]!).map((_, state) => list.filter((span) => topsOf(span)[state]! <= line && (span.tops ? topsOf(span)[state]! + LINES - 1 : span.bottom) >= line).length));
  let best = { line: 0, sprites: 0, parts: "" };
  for (const line of new Set(spans.flatMap(topsOf))) {
    const counts = [...parts].map(([name, list]) => ({ name, sprites: on(list, line) })).filter(({ sprites }) => sprites);
    const sprites = counts.reduce((sum, count) => sum + count.sprites, 0);
    if (sprites > best.sprites) best = { line, sprites, parts: counts.map((count) => `${count.name} ${count.sprites}`).join(", ") };
  }
  return best;
}

/** Lines between an event and the start of the piece that it sets up: 8 pieces with a bad line and other sprites around. */
const SETUP_LINES = 11;
/** A piece below this raster line is under the border. */
const LAST_LINE = 250;

const FEWER = "Make a part narrower or let it turn less, take the overlay away, or draw what stands still as characters.";

/** `columns` x positions in a grid, each one over the whole height, when the pieces form one. */
export function planFigure(spans: readonly Span[], grid?: { readonly rows: number; readonly height: number }): FigurePlan {
  const { sprites: busiest, line, parts } = busiestLine(spans);
  if (busiest > SPRITES_ON_A_LINE) {
    fail(`Line ${line + 1} of the figure needs ${busiest} sprites${grid ? "" : ` (${parts})`}; the C64 shows ${SPRITES_ON_A_LINE} on a line. A sprite is 24 x 21 pixels, and an overlay takes two for each. `
      + (grid ? 'The widest figure is 192 pixels, or 96 with overlay. For a larger one use convert_tiles: characters, and what moves in <g class="sprite" id="arm">.' : FEWER), grid ? "$.cellWidth" : "$.svg");
  }
  if (spans.length <= SPRITES_ON_A_LINE) return { kind: "direct", slots: spans.map((_, i) => i), used: spans.length, events: [], busiest };
  return shared(spans, busiest) ?? (grid && sliding(spans, grid, busiest))
    ?? fail(`The ${spans.length} sprites of the figure stand too close above each other to share the ${SPRITES_ON_A_LINE} of the C64: a hardware sprite needs ${SETUP_LINES} free lines before it shows the next one, in every picture of a movement. ${FEWER}`, "$.svg");
}

/** Whether the sprites can be shown without blocks of a grid that slides. */
export const canShare = (spans: readonly Span[]): boolean =>
  spans.length > 0 && busiestLine(spans).sprites <= SPRITES_ON_A_LINE && (spans.length <= SPRITES_ON_A_LINE || shared(spans, 0) !== undefined);

function shared(spans: readonly Span[], busiest: number): FigurePlan | undefined {
  const order = spans.map((_, i) => i).sort((a, b) => spans[a]!.top - spans[b]!.top || a - b);
  const slots = new Array<number>(spans.length).fill(-1);
  const until = new Array<number>(SPRITES_ON_A_LINE).fill(-Infinity);
  const windows: Array<{ piece: number; from: number; to: number }> = [];
  for (const piece of order) {
    const { top, bottom } = spans[piece]!;
    const to = top - SETUP_LINES;
    // The last line of the piece before is drawn one raster line below its number, so the line after that is free.
    const slot = until.findIndex((end) => end === -Infinity || end + 2 <= to);
    if (slot < 0) return undefined;
    if (until[slot]! >= 0) windows.push({ piece, from: until[slot]! + 2, to });
    until[slot] = bottom;
    slots[piece] = slot;
  }
  const events: FigureEvent[] = [];
  let group: { pieces: number[]; from: number; to: number } | undefined;
  const close = (): void => {
    if (group) events.push({ line: group.from, last: LAST_LINE - Math.min(...group.pieces.map((piece) => spans[piece]!.top)) + group.from, pieces: group.pieces });
  };
  for (const { piece, from, to } of windows.sort((a, b) => a.from - b.from)) {
    if (group && from <= group.to) group = { pieces: [...group.pieces, piece], from, to: Math.min(to, group.to) };
    else { close(); group = { pieces: [piece], from, to }; }
  }
  close();
  return { kind: "shared", slots, used: Math.max(...slots) + 1, events, busiest };
}

/** Lines that two blocks share at least, and lines before a start of the sprite by which its Y is written. */
const OVERLAP = 5;
const Y_LINES = 6;

function sliding(spans: readonly Span[], { rows, height }: { rows: number; height: number }, busiest: number): FigurePlan | undefined {
  const columns = [...new Set(spans.map((span) => span.x))].length * (spans.length / new Set(spans.map((span) => `${span.x},${span.top}`)).size);
  if (columns > SPRITES_ON_A_LINE) return undefined;
  // The Y of row k is written by a change of blocks between the starts of row k - 1 and of row k.
  const from = (row: number): number => LINES * (row - 1) + 1;
  const to = (row: number): number => LINES * row - Y_LINES;
  interface Way { readonly starts: readonly number[]; readonly overlap: number }
  const best = new Map<number, Way>([[0, { starts: [0], overlap: LINES }]]);
  const better = (a: Way, b: Way | undefined): boolean => !b || a.starts.length < b.starts.length || (a.starts.length === b.starts.length && a.overlap > b.overlap);
  let found: Way | undefined;
  for (let start = 0; start < height; start += 1) {
    const way = best.get(start);
    if (!way) continue;
    if (start + LINES >= height && start >= from(rows - 1)) { if (better(way, found)) found = way; continue; }
    for (let step = 1; step <= LINES - OVERLAP; step += 1) {
      const next = start + step;
      if (Array.from({ length: rows - 1 }, (_, i) => i + 1).some((row) => start < from(row) && next > to(row))) break;
      const longer = { starts: [...way.starts, next], overlap: Math.min(way.overlap, LINES - step) };
      if (better(longer, best.get(next))) best.set(next, longer);
    }
  }
  if (!found) return undefined;
  const { starts } = found;
  let written = 0;
  const events = starts.slice(1).map((line, i): FigureEvent => {
    const row = written + 1 < rows && line >= from(written + 1) ? (written += 1) : undefined;
    return { line, last: LAST_LINE - (starts[i]! + LINES - line), block: i + 1, ...(row !== undefined ? { row } : {}) };
  });
  return { kind: "sliding", slots: spans.map((_, i) => i % columns), used: columns, events, starts, busiest };
}

// Assembly -------------------------------------------------------------------------------------------------------------

/** Most cycles of an instruction, with a page crossing. */
function cyclesOf(line: string): number {
  const [, op, operand = ""] = /^ {4}(\w+)\s*([^;]*)/.exec(line) ?? [];
  if (!op) return 0;
  if (/^(bcc|bcs|beq|bne|bmi|bpl)$/.test(op)) return 4;
  if (op === "jsr" || op === "rts") return 6;
  if (op === "jmp") return 3;
  if (op === "pha") return 3;
  if (op === "pla") return 4;
  if (!operand.trim() || operand.startsWith("#") || operand.trim() === "a") return 2;
  if (/^(asl|rol|lsr|ror|inc|dec)$/.test(op)) return operand.includes(",") ? 7 : 6;
  return operand.includes(",") ? 5 : 4;
}
export const cycleSum = (lines: readonly string[]): number => lines.reduce((sum, line) => sum + cyclesOf(line), 0);

/** KERNAL entry of an interrupt, the wait for the end of an instruction, and the way back. */
const INTERRUPT_CYCLES = 7 + 7 + 29 + 22;

/** Blocks of 64 bytes, equal ones once. */
class Blocks {
  readonly list: Uint8Array[] = [];
  private readonly known = new Map<string, number>();
  add(bytes: Uint8Array): number {
    const key = Array.from(bytes).join();
    let index = this.known.get(key);
    if (index === undefined) {
      index = this.list.push(bytes) - 1;
      this.known.set(key, index);
    }
    return index;
  }
}

export interface FigureCode {
  /** Sprite data, each 64 bytes, for a place that is a multiple of 64. */
  readonly data: string[];
  /** Constants, variables, tables and routines. */
  readonly code: string[];
  readonly blocks: number;
  /** Most cycles of one call of `<p>animate`, and of one interrupt. */
  readonly cycles: number;
  readonly interruptCycles: number;
}

/**
 * `prefix` is "boss_". `body` names the variables of the character position when the figure stands on characters; without
 * it the figure has `<p>x` and `<p>y`.
 */
export function figureInclude(prefix: string, parts: readonly FigurePart[], plan: FigurePlan, shared: readonly [number, number], body = false): FigureCode {
  const p = prefix;
  const blocks = new Blocks();
  const pieces = parts.flatMap((part, at) => part.pieces.map((piece) => ({ ...piece, part, at })));
  const q = (part: FigurePart): string => (part.name ? `${p}${part.name}_` : p);
  const slot = (register: string, number: number): string => `${register} + ${number} + ${p}first`;
  const pair = (register: string, number: number): string => `${register} + ${2 * number} + 2*${p}first`;
  const bits = (slots: readonly number[]): string => `(${hexByte(slots.reduce((sum, s) => sum | (1 << s), 0))} << ${p}first)`;
  const tables: string[] = [];
  const pointer = (block: number): string => `(${p}sprite${block} & $3fff) / 64`;
  const list = (label: string, values: readonly (string | number)[]): void => {
    tables.push(`${label}:`);
    for (let i = 0; i < values.length; i += 8) tables.push(`    .byte ${values.slice(i, i + 8).join(", ")}`);
  };
  /** Loads what a picture needs: a number when all have the same, else from a table. Y is the picture of the part. */
  let inY = "";
  const load = (out: string[], part: FigurePart, label: string, values: readonly (string | number)[]): void => {
    if (values.every((value) => value === values[0])) { out.push(`    lda #${values[0]}`); return; }
    if (inY !== q(part)) { out.push(`    ldy ${q(part)}picture`); inY = q(part); }
    if (!tables.includes(`${label}:`)) list(label, values);
    out.push(`    lda ${label},y`);
  };
  const constant = (values: readonly number[]): boolean => values.every((value) => value === values[0]);

  /** sliding: the lines of a column from `start` on; the sprite counts its lines from its own start. */
  const columns = plan.kind === "sliding" ? Array.from({ length: plan.used }, (_, column) => pieces.filter((_piece, i) => plan.slots[i] === column)) : [];
  const blockOf = (column: number, start: number, picture: number): Uint8Array => {
    const out = new Uint8Array(63);
    for (let line = start; line < start + LINES; line += 1) {
      const piece = columns[column]!.find((one) => one.y === Math.floor(line / LINES) * LINES);
      if (piece) out.set(piece.bytes[picture]!.subarray((line % LINES) * 3, (line % LINES) * 3 + 3), (line % LINES) * 3);
    }
    return out;
  };
  const pictures = (part: FigurePart): number[] => Array.from({ length: part.pictures }, (_, i) => i);
  const pieceBlocks = plan.kind === "sliding" ? [] : pieces.map((piece) => piece.bytes.map((bytes) => blocks.add(bytes)));
  const slidingBlocks = plan.starts?.map((start) => columns.map((_, column) => pictures(parts[0]!).map((picture) => blocks.add(blockOf(column, start, picture))))) ?? [];

  // Who is where at the start of a frame, and who takes over later.
  const later = new Set(plan.events.flatMap((event) => event.pieces ?? []));
  const first = pieces.map((_, i) => i).filter((i) => !later.has(i) && (plan.kind !== "sliding" || pieces[i]!.y === 0));
  // A register is written once when nothing changes it later.
  const fixedColor = (i: number): boolean => constant(pieces[i]!.colors) && !plan.events.some((event) => event.pieces?.some((other) => plan.slots[other] === plan.slots[i]));

  const top = body || plan.events.length ? `${p}top` : `${p}y`;
  const variables: string[] = [];
  const byte = (name: string, value = 0): void => { variables.push(`${name}:`, `    .byte ${value}`); };
  if (body || plan.events.length) byte(`${p}top`);

  // <p>init -----------------------------------------------------------------------------------------------------------
  const all = Array.from({ length: plan.used }, (_, i) => i);
  const multicolor = first.filter((i) => pieces[i]!.multicolor).map((i) => plan.slots[i]!);
  const set = (register: string, clear: readonly number[], on: readonly number[]): string[] => [
    `    lda ${register}`, ...(clear.length ? [`    and #$ff - ${bits(clear)}`] : []), ...(on.length ? [`    ora #${bits(on)}`] : []), `    sta ${register}`,
  ];
  const init = [
    ...(pieces.some((piece) => piece.multicolor) ? [`    lda #${shared[0]}`, "    sta $d025", `    lda #${shared[1]}`, "    sta $d026"] : []),
    ...first.filter(fixedColor).flatMap((i) => [`    lda #${pieces[i]!.colors[0]}`, `    sta ${slot("$d027", plan.slots[i]!)}`]),
    ...set("$d01c", all, multicolor), ...set("$d01d", all, []), ...set("$d017", all, []), ...set("$d01b", all, []),
  ];
  if (plan.events.length) {
    init.push("    sei", "    lda #$7f", "    sta $dc0d", "    lda $dc0d", "    lda $d011", "    and #$7f", "    sta $d011",
      "    lda #0", "    sta $d01a", "    lda #1", "    sta $d019", `    lda #<${p}irq`, "    sta $0314", `    lda #>${p}irq`, "    sta $0315", "    cli");
  }
  const show = [...set("$d015", [], all)];

  // <p>animate --------------------------------------------------------------------------------------------------------
  const animate: string[] = [];
  let extra = 0;
  if (body) {
    // The first column of the text is X 24, its first line is drawn by a sprite with Y 50.
    byte(`${p}base`); byte(`${p}base_hi`);
    animate.push(`    lda ${p}row`, "    asl a", "    asl a", "    asl a", "    clc", "    adc #50", `    sta ${p}top`,
      "    lda #0", `    sta ${p}base_hi`, `    lda ${p}col`, "    asl a", "    asl a", "    asl a", `    rol ${p}base_hi`, "    clc", "    adc #24", `    sta ${p}base`, `    bcc ${p}based`, `    inc ${p}base_hi`, `${p}based:`);
  }
  for (const part of parts) {
    const n = q(part);
    if (part.animations.length) {
      byte(`${n}last`, 255);
      if (part.name) animate.push(`    ldx ${n}play`);
      animate.push(`    cpx ${n}last`, `    beq ${n}same`, `    stx ${n}last`, "    lda #$ff", `    sta ${n}pos`, `${n}same:`, `    jsr ${n}step`, `    sta ${n}picture`);
      extra += stepCycles(part.animations) - 6;
    } else if (part.pictures > 1) animate.push(...(part.name ? [] : [`    stx ${n}picture`]));
    if (part.pictures > 1) byte(`${n}picture`);
  }
  if (!body && plan.events.length) animate.push(`    lda ${p}y`, `    sta ${p}top`);

  animate.push("    lda #0", `    sta ${p}msb`);
  byte(`${p}msb`);
  const shadows = new Map<string, string>();
  const msbOf = new Map<number, string>();
  plan.events.forEach((event, e) => {
    const moved = (event.pieces ?? []).filter((i) => changesX(i, e));
    if (moved.length) { byte(`${p}msb${e}`); animate.push(`    sta ${p}msb${e}`); moved.forEach((i) => msbOf.set(i, `${p}msb${e}`)); }
  });
  function before(i: number, event: number): number {
    for (let e = event - 1; e >= 0; e -= 1) {
      const found = plan.events[e]!.pieces?.find((other) => plan.slots[other] === plan.slots[i]);
      if (found !== undefined) return found;
    }
    return first.find((other) => plan.slots[other] === plan.slots[i])!;
  }
  function changesX(i: number, event: number): boolean {
    const old = pieces[before(i, event)]!;
    return old.at !== pieces[i]!.at || old.x !== pieces[i]!.x;
  }
  inY = "";
  parts.forEach((part, at) => {
    const n = q(part);
    const mine = pieces.map((_, i) => i).filter((i) => pieces[i]!.at === at);
    let base = `${p}x`, baseHi = `${p}x + 1`, baseY = top;
    if (body) {
      [base, baseHi, baseY] = [`${p}at`, `${p}at_hi`, `${p}at_y`];
      if (!variables.includes(`${p}at:`)) { byte(`${p}at`); byte(`${p}at_hi`); byte(`${p}at_y`); }
      const places = part.places!;
      const word = (value: number): number => value & 0xffff;
      load(animate, part, `${n}place_x`, places.map((place) => word(place.x) & 255));
      animate.push("    clc", `    adc ${p}base`, `    sta ${p}at`);
      load(animate, part, `${n}place_hi`, places.map((place) => word(place.x) >> 8));
      animate.push(`    adc ${p}base_hi`, `    sta ${p}at_hi`, `    lda ${p}at`, "    clc", `    adc ${n}x`, `    sta ${p}at`, `    lda ${p}at_hi`, `    adc ${n}x + 1`, `    sta ${p}at_hi`);
      load(animate, part, `${n}place_y`, places.map((place) => place.y));
      animate.push("    clc", `    adc ${p}top`, `    bcc ${n}down`, "    lda #$ff", `${n}down:`, "    clc", `    adc ${n}y`, `    sta ${p}at_y`);
    }
    // Columns: left of the picture a sprite waits at X 0, under the border.
    [...new Set(mine.map((i) => pieces[i]!.x))].forEach((x, c) => {
      const here = mine.filter((i) => pieces[i]!.x === x);
      const l = `${n}c${c}`;
      const now = [...new Set(here.filter((i) => first.includes(i)).map((i) => plan.slots[i]!))];
      const shadowed = here.filter((i) => msbOf.has(i));
      // `tax` and not Y, which holds the picture.
      animate.push(`    lda ${base}`, "    clc", `    adc #${x}`, "    tax", `    lda ${baseHi}`, "    adc #0", `    beq ${l}s`, `    bpl ${l}h`, "    ldx #0", `    beq ${l}s`, `${l}h:`);
      if (now.length) animate.push(`    lda ${p}msb`, `    ora #${bits(now)}`, `    sta ${p}msb`);
      for (const name of new Set(shadowed.map((i) => msbOf.get(i)!))) animate.push(`    lda ${name}`, `    ora #${bits(shadowed.filter((i) => msbOf.get(i) === name).map((i) => plan.slots[i]!))}`, `    sta ${name}`);
      animate.push(`${l}s:`, ...now.map((s) => `    stx ${pair("$d000", s)}`));
      extra -= 6; // either the left or the right way
      if (shadowed.length) {
        byte(`${l}x`);
        animate.push(`    stx ${l}x`);
        shadowed.forEach((i) => shadows.set(`x${i}`, `${l}x`));
      }
    });
    // Rows: below line 255 a sprite waits at Y 255, under the border.
    let added = 0;
    const needed = [...new Set(mine.filter((i) => body || first.includes(i)).map((i) => pieces[i]!.y))].sort((a, b) => a - b);
    needed.forEach((y, r) => {
      if (r === 0) animate.push(`    lda ${baseY}`);
      if (y > added) { animate.push("    clc", `    adc #${y - added}`, `    bcc ${n}r${r}`, "    lda #$ff", `${n}r${r}:`); added = y; }
      const here = mine.filter((i) => pieces[i]!.y === y);
      animate.push(...here.filter((i) => first.includes(i)).map((i) => `    sta ${pair("$d001", plan.slots[i]!)}`));
      const waiting = here.filter((i) => later.has(i));
      if (waiting.length) {
        byte(`${n}r${r}y`);
        animate.push(`    sta ${n}r${r}y`);
        waiting.forEach((i) => shadows.set(`y${i}`, `${n}r${r}y`));
      }
    });
    for (const i of mine.filter((one) => first.includes(one))) picture(animate, i, 0, !fixedColor(i));
  });
  animate.push("    lda $d010", `    and #$ff - ${bits(all)}`, `    ora ${p}msb`, "    sta $d010");
  const moded = plan.events.flatMap((event, e) => (event.pieces ?? []).filter((i) => pieces[before(i, e)]!.multicolor !== pieces[i]!.multicolor));
  if (moded.length) animate.push(...set("$d01c", all, multicolor));

  function picture(out: string[], i: number, block: number, color: boolean): void {
    const piece = pieces[i]!;
    const n = `${p}${i}`;
    const chosen = plan.kind === "sliding" ? slidingBlocks[block]![plan.slots[i]!]! : pieceBlocks[i]!;
    load(out, piece.part, plan.kind === "sliding" ? `${p}block${block}_${plan.slots[i]}` : `${n}_pointer`, chosen.map(pointer));
    out.push(`    sta ${slot(`${p}pointers`, plan.slots[i]!)}`);
    if (color) {
      load(out, piece.part, `${n}_color`, piece.colors);
      out.push(`    sta ${slot("$d027", plan.slots[i]!)}`);
    }
  }

  // The interrupts ----------------------------------------------------------------------------------------------------
  const arm = (line: FigureEvent, e: number, stop: string, go: readonly string[]): string[] => [
    `    lda #<${p}event${e}`, `    sta ${p}event + 1`, `    lda #>${p}event${e}`, `    sta ${p}event + 2`,
    `    lda ${p}top`, "    clc", `    adc #${line.line}`, `    bcs ${stop}`, `    cmp #${Math.min(255, line.last)}`, `    bcs ${stop}`, "    sta $d012", ...go,
  ];
  const interrupts: string[] = [];
  let interruptCycles = 0;
  if (plan.events.length) {
    animate.push(...arm(plan.events[0]!, 0, `${p}stop`, ["    lda #1", "    sta $d019", "    sta $d01a", "    rts"]), `${p}stop:`, "    lda #0", "    sta $d01a");
    plan.events.forEach((event, e) => {
      inY = "";
      const out: string[] = [`${p}event${e}:`];
      if (event.block !== undefined) {
        for (let column = 0; column < plan.used; column += 1) picture(out, plan.slots.indexOf(column), event.block, false);
        if (event.row !== undefined) out.push(`    lda ${p}top`, "    clc", `    adc #${LINES * event.row}`, ...all.map((s) => `    sta ${pair("$d001", s)}`));
      } else {
        const taking = event.pieces!;
        let row = "";
        for (const i of [...taking].sort((a, b) => pieces[a]!.at - pieces[b]!.at || pieces[a]!.y - pieces[b]!.y)) {
          const from = shadows.get(`y${i}`) ?? `${p}top + ${pieces[i]!.y}`;
          if (from !== row) out.push(...(shadows.has(`y${i}`) ? [`    lda ${from}`] : [`    lda ${p}top`, "    clc", `    adc #${pieces[i]!.y}`]));
          row = from;
          out.push(`    sta ${pair("$d001", plan.slots[i]!)}`);
        }
        for (const i of taking) picture(out, i, 0, true);
        const moved = taking.filter((i) => changesX(i, e));
        for (const i of moved) out.push(`    lda ${shadows.get(`x${i}`)}`, `    sta ${pair("$d000", plan.slots[i]!)}`);
        if (moved.length) out.push("    lda $d010", `    and #$ff - ${bits(moved.map((i) => plan.slots[i]!))}`, `    ora ${p}msb${e}`, "    sta $d010");
        const mode = taking.filter((i) => pieces[before(i, e)]!.multicolor !== pieces[i]!.multicolor);
        if (mode.length) out.push(...set("$d01c", mode.map((i) => plan.slots[i]!), mode.filter((i) => pieces[i]!.multicolor).map((i) => plan.slots[i]!)));
      }
      const next = plan.events[e + 1];
      // When the next line has passed already, its work is done at once.
      if (next) out.push(...arm(next, e + 1, `${p}off`, ["    cmp $d012", `    bcc ${p}event`, "    rts"]));
      else out.push(`    jmp ${p}off`);
      interruptCycles = Math.max(interruptCycles, INTERRUPT_CYCLES + cycleSum(out) + 20);
      interrupts.push(...out);
    });
    // Branches reach 128 bytes, so an event goes on over a jump of its own.
    const near = interrupts.flatMap((line) => {
      const match = /^ {4}bcs (\w+off)$/.exec(line), back = /^ {4}bcc (\w+event)$/.exec(line);
      return match ? ["    bcc *+5", `    jmp ${match[1]}`] : back ? ["    bcs *+5", `    jmp ${back[1]}`] : [line];
    });
    interrupts.splice(0, interrupts.length,
      `${p}irq:`, "    lda $d019", "    and #1", `    beq ${p}other`, "    sta $d019", `    jsr ${p}event`, "    jmp $ea81", `${p}other:`, "    jmp $ea31",
      `; With an interrupt of your own: when line $d012 is reached, acknowledge it and jsr ${p}event.`,
      `${p}event:`, "    jmp $ffff", ...near, `${p}off:`, "    lda #0", "    sta $d01a", "    rts");
  }
  animate.push("    rts");

  const data = blocks.list.flatMap((bytes, i) => [`${p}sprite${i}:`, ...byteLines([...bytes, 0], 16)]);
  const code = [
    `${p}first = 0          ; first hardware sprite of the ${plan.used} that the figure uses`,
    `${p}pointers = $07f8   ; the sprite pointers behind the screen`,
    ...(body ? [] : [`${p}x:`, "    .word 24", `${p}y:`, "    .byte 50"]),
    ...parts.flatMap((part) => (part.name ? [
      `${p}${part.name}_x:    ; moves ${part.name} away from its place`, "    .word 0", `${p}${part.name}_y:`, "    .byte 0",
      ...(part.animations.length ? [`${p}${part.name}_play:    ; its animation`, "    .byte 0"] : []),
      `${p}${part.name}_bits = ${bits(pieces.flatMap((piece, i) => (piece.part === part ? [plan.slots[i]!] : [])))}    ; its sprites in $d015`,
    ] : [])),
    ...variables, ...tables,
    ...parts.flatMap((part) => (part.animations.length ? sequenceInclude(q(part), part.animations, String) : [])),
    `${p}init:`, ...init, ...show, "    rts",
    `${p}animate:`, ...animate, ...interrupts,
  ];
  return { data, code, blocks: blocks.list.length, cycles: cycleSum(animate) + extra + 6, interruptCycles };
}
