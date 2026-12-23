/** The picture: raster splits that jitter, torn and flickering objects, uneven motion of sprites and scrollers. */
import { inSystem, type Replay } from "./replay.js";
import { SCREEN_ROWS, type Step } from "./screen.js";
import { START } from "./pace.js";
import { at, count, groups, median, percentile, RANK, times, type Finding, type Judgement, type Symbols } from "./verdict.js";
import { hex2 } from "../../debugger/flow.js";

/**
 * Cycles of a raster line, counted from 0, in which a register write changes a pixel that is seen. VICE's picture has the
 * whole border from cycle 12 to 59; the 40 columns are shown from cycle 16 to 55.
 */
const BORDER = [12, 59] as const;
const WINDOW = [16, 55] as const;
/** Registers whose change is seen at once. */
const AT_ONCE = new Set([0x16, 0x20, 0x21, 0x22, 0x23, 0x24]);
const NAMES: Readonly<Record<number, string>> = { 0x16: "the fine scroll ($D016)", 0x20: "the border colour ($D020)", 0x21: "the background colour ($D021)", 0x22: "$D022", 0x23: "$D023", 0x24: "$D024" };
const inside = (value: number, [from, to]: readonly [number, number]) => value >= from && value <= to;

/** Whether a write at this place of the frame shows in the picture from the next pixel on. */
export function isSeen(register: number, line: number, cycle: number, lines: number): boolean {
  const window = line >= 51 && line <= 250;
  if (register !== 0x20) return window && inside(cycle, WINDOW);
  const drawn = lines < 300 ? line >= 28 || line <= 11 : line >= 16 && line <= 287;
  return drawn && inside(cycle, BORDER) && !(window && inside(cycle, WINDOW));
}

interface Split { readonly pc: number; readonly register: number; readonly positions: number[]; readonly frames: number[] }

/** Every colour or scroll write by instruction and by its turn in the frame, with the places at which it came. */
function splits(replay: Replay): Split[] {
  const { vic } = replay;
  const found = new Map<number, Split>();
  let frame = -1;
  let turns = new Map<number, number>();
  for (let index = 0; index < vic.count; index += 1) {
    const register = vic.register[index]!;
    if (!AT_ONCE.has(register) || inSystem(vic.pc[index]!, 7)) continue;
    const cycle = vic.cycle[index]!;
    const now = replay.frameOf(cycle);
    if (now < START) continue;
    if (now !== frame) { frame = now; turns = new Map(); }
    const key = vic.pc[index]! * 64 + register;
    const turn = turns.get(key) ?? 0;
    turns.set(key, turn + 1);
    if (turn >= 256) continue;
    const id = key * 256 + turn;
    let split = found.get(id);
    if (!split) { split = { pc: vic.pc[index]!, register, positions: [], frames: [] }; found.set(id, split); }
    split.positions.push(replay.lineOf(cycle) * replay.timing.cyclesPerLine + replay.cycleOf(cycle));
    split.frames.push(now);
  }
  return [...found.values()];
}

function judgeSplits(replay: Replay, symbols: Symbols): { faults: Finding[]; notes: Finding[]; steady: number; more: number } {
  const { cyclesPerLine, lines } = replay.timing;
  const faults: Array<Finding & { width: number }> = [];
  const shaky: Array<Finding & { width: number }> = [];
  const notes: Finding[] = [];
  let steady = 0;
  // A program that waits for nothing and has no interrupt draws stripes wherever the beam is.
  const follows = [...replay.waits.values()].some(({ left }) => left.length > 0) || [...replay.handlers.keys()].some((pc) => !inSystem(pc, 7));
  for (const { pc, register, positions } of follows ? splits(replay) : []) {
    if (positions.length < 20) continue;
    const from = percentile(positions, 0.05);
    const to = percentile(positions, 0.95);
    // A bar that moves over the lines, or the end of a routine that takes more or less time, is no split at a fixed place.
    if (to - from >= cyclesPerLine) continue;
    const seen = (position: number) => isSeen(register, Math.floor(position / cyclesPerLine) % lines, position % cyclesPerLine, lines);
    let first = -1;
    for (let position = from; position <= to && first < 0; position += 1) if (seen(position)) first = position;
    if (first < 0) { steady += 1; continue; }
    const line = Math.floor(first / cyclesPerLine);
    if (to > from) {
      // A raster interrupt comes up to 8 cycles late. In the side border that is a small step at one line, which many
      // programs accept, and the fine scroll shows only where the line has characters.
      const list = register === 0x16 || (register === 0x20 && to - from <= 8) ? shaky : faults;
      list.push({ rank: RANK.picture, width: to - from, text: `The split at line ${line} jitters: ${at(pc, symbols)} writes ${NAMES[register]} at a cycle that differs by ${times(to - from, "cycle")} (${count((to - from) * 8)} pixels) from frame to frame, in the visible part of the line. Write it in the horizontal blank (cycles ${BORDER[1] + 1} to ${BORDER[0] - 1}), or use a stable raster interrupt.` });
    } else {
      steady += 1;
      notes.push({ rank: RANK.picture, text: `${at(pc, symbols)} changes ${NAMES[register]} in the visible part of line ${line}, always at cycle ${first % cyclesPerLine}: the line has two colours.` });
    }
  }
  // Several writes behind one interrupt jitter together: the first ones are enough.
  return { faults: faults.sort((left, right) => right.width - left.width).slice(0, 2), notes: [...shaky.slice(0, 1), ...notes.slice(0, 1)], steady, more: Math.max(0, faults.length - 2) };
}

/** The number of frames from one rest to the next when it is the same all the time; a few rests can be missing or late. */
function restsEvery(stops: readonly number[]): number | undefined {
  const gaps = stops.slice(1).map((stop, index) => stop - stops[index]!);
  const usual = median(gaps);
  return gaps.filter((gap) => gap % usual !== 0).length <= gaps.length * 0.2 ? usual : undefined;
}

function judgeSprites(replay: Replay, symbols: Symbols, lateFrames: boolean): { faults: Finding[]; notes: Finding[] } {
  const faults: Finding[] = [];
  const notes: Finding[] = [];
  const byPlace = new Map<number, typeof replay.torn>();
  for (const torn of replay.torn) byPlace.set(torn.pc, [...byPlace.get(torn.pc) ?? [], torn]);
  const worst = [...byPlace.values()].map((list) => ({ list, frames: new Set(list.map(({ cycle }) => replay.frameOf(cycle))).size })).sort((left, right) => right.frames - left.frames)[0];
  if (worst && worst.frames >= 3) {
    const [first] = worst.list;
    const sprites = [...new Set(worst.list.map(({ sprite }) => sprite))].sort();
    faults.push({ rank: RANK.picture, text: `Sprite ${sprites.join(", ")} ${sprites.length > 1 ? "are" : "is"} torn in ${times(worst.frames, "frame")}: ${at(first!.pc, symbols)} moves ${sprites.length > 1 ? "them" : "it"} sideways while the beam draws it (line ${first!.line}, x ${first!.from} to ${first!.to}, frame ${replay.frameOf(first!.cycle)}). Move sprites below the picture, from line 251 on.` });
  }
  const { frames } = replay;
  let paced = false;
  for (let sprite = 0; sprite < 8; sprite += 1) {
    const bit = 1 << sprite;
    const shown = (index: number) => index >= START && index < frames.length && (frames[index]!.enabled & bit) !== 0 && (frames[index]!.reused & bit) === 0;
    const step = (index: number, axis: "x" | "y") => frames[index]![axis][sprite]! - frames[index - 1]![axis][sprite]!;
    let blinks = 0;
    let longest = 0;
    for (let index = START + 1; index < frames.length; index += 1) {
      blinks = ((frames[index]!.enabled ^ frames[index - 1]!.enabled) & bit) !== 0 ? blinks + 1 : 0;
      longest = Math.max(longest, blinks);
    }
    if (longest >= 20) notes.push({ rank: RANK.picture, text: `Sprite ${sprite} is switched on and off in every frame for ${longest} frames: it flickers at half the frame rate.` });
    if (lateFrames) continue;
    for (const axis of ["x", "y"] as const) {
      const stops: number[] = [];
      for (let index = START + 5; index < frames.length - 4; index += 1) {
        if (!Array.from({ length: 9 }, (_, offset) => shown(index - 5 + offset)).every(Boolean) || step(index, axis) !== 0) continue;
        const around = [-3, -2, -1, 1, 2, 3].map((offset) => step(index + offset, axis));
        const speed = around[0]!;
        if (Math.abs(speed) >= 2 && Math.abs(speed) < 16 && around.every((value) => value === speed)) stops.push(index);
      }
      if (groups(stops) < 3) continue;
      const speed = Math.abs(step(stops[0]! + 1, axis));
      // Six pictures of NTSC take as long as five of PAL. A program with the same speed on both repeats every sixth one.
      if (replay.timing.lines < 300 && stops.every((stop) => (stop - stops[0]!) % 6 === 0)) {
        if (!paced) notes.push({ rank: RANK.picture, text: "Sprites stand still in every sixth picture, which gives an NTSC machine the speed of a PAL one." });
        paced = true;
        break;
      }
      const rests = restsEvery(stops);
      if (rests !== undefined) {
        // A step of a walk, or a slower speed: nothing tells it from a mistake.
        if (!paced) notes.push({ rank: RANK.picture, text: `Sprite ${sprite} moves ${speed} pixels per frame ${axis === "x" ? "sideways" : "vertically"} and rests once in ${rests} frames: a wanted rhythm, or an uneven motion.` });
        paced = true;
        break;
      }
      faults.push({ rank: RANK.picture, text: `Sprite ${sprite} moves ${speed} pixels per frame ${axis === "x" ? "sideways" : "vertically"}, but stands still for one frame ${times(stops.length, "time")}, first in frame ${stops[0]}: the motion is uneven.` });
      break;
    }
  }
  return { faults, notes };
}

function judgeScreen(replay: Replay, symbols: Symbols): { faults: Finding[]; notes: Finding[]; unjudged: string[] } {
  const faults: Finding[] = [];
  const notes: Finding[] = [];
  const { screen } = replay;
  const flicker = [...screen.flicker.values()].filter(({ pc }) => !inSystem(pc, 7)).sort((left, right) => right.frames.size - left.frames.size)[0];
  if (flicker && flicker.frames.size >= 5) {
    // One or two characters are the counter or the cursor of a loop that does not wait.
    (flicker.cells / flicker.frames.size < 4 ? notes : faults).push({ rank: RANK.picture, text: `The text flickers or is missing: in ${times(flicker.frames.size, "frame")} the characters that ${at(flicker.pc, symbols)} overwrites are drawn again only after the beam has passed them (${times(Math.round(flicker.cells / flicker.frames.size), "character")} each time, first in frame ${Math.min(...flicker.frames)}). Change only what differs, or draw below line 250.` });
  }
  const scrollers = judgeScrollers(replay, symbols);
  return { faults: [...faults, ...scrollers.faults], notes: [...notes, ...scrollers.notes], unjudged: scrollers.unjudged };
}

/** Frames in which a row jumps, or in which its characters change in a way that is no movement, before something is said. */
const JUMPS = 3;
const CHANGES = 20;
/** Frames without a movement after which a scroller begins anew. */
const REST = 12;

interface Move extends Step { readonly frame: number; /** All steps that the characters allow. */ readonly options: readonly Step[] }
interface Jump { readonly row: number; readonly frame: number; readonly dx: number; readonly dy: number; readonly usual: Step }

const alike = (left: Step, right: Step) => Math.abs(left.dx - right.dx) <= 1 && Math.abs(left.dy - right.dy) <= 1;
/** Fine scroll and characters that do not belong together are 8 pixels apart, or a multiple of it. */
const apart = (step: Step, usual: Step) => {
  const by = ([one, other]: readonly [number, number]) => Math.round((one - other) / 8) * 8;
  const [x, y] = [by([step.dx, usual.dx]), by([step.dy, usual.dy])];
  return (x !== 0 || y !== 0) && alike({ dx: step.dx - x, dy: step.dy - y }, usual);
};

/** The movements of one row, in stretches without a frame about which nothing is known. */
function movesOf(replay: Replay, row: number): { stretches: Move[][]; shifted: boolean; changed: number } {
  const { screen } = replay;
  const stretches: Move[][] = [];
  let stretch: Move[] = [];
  let shifted = false;
  let changed = 0;
  let usual: Step | undefined;
  screen.compared.forEach((frame, index) => {
    if (frame < START) return;
    const steps = screen.step(index, row);
    const last = stretch[stretch.length - 1];
    if (typeof steps === "string" || (last && frame - last.frame > REST)) {
      if (steps === "changed") changed += 1;
      if (stretch.length > 0) stretches.push(stretch);
      stretch = [];
      if (typeof steps === "string") return;
    }
    shifted ||= screen.shifted(index, row);
    if (steps.some(({ dx, dy }) => dx === 0 && dy === 0)) return;
    // Of the steps that a repeated pattern allows, the one that goes on as before.
    const distance = ({ dx, dy }: Step) => Math.abs(dx - (usual?.dx ?? 0)) + Math.abs(dy - (usual?.dy ?? 0));
    const step = steps.reduce((left, right) => (distance(right) < distance(left) ? right : left));
    if (!last || alike(step, last)) usual = step;
    stretch.push({ frame, dx: step.dx, dy: step.dy, options: steps });
  });
  if (stretch.length > 0) stretches.push(stretch);
  return { stretches, shifted, changed };
}

/**
 * One or two steps that differ by 8 pixels from the equal ones before and after them: the characters and the fine scroll of
 * two different moments were shown together. A program that turns round, gets faster or rests has no such step.
 */
function jumpsOf(row: number, stretch: readonly Move[]): Jump[] {
  const jumps: Jump[] = [];
  // At four pixels per frame every second step is wrong: forward and back in turn, and forward on the whole.
  for (let index = 0; index < stretch.length - 3; index += 2) {
    const [one, two, three, four] = [stretch[index]!, stretch[index + 1]!, stretch[index + 2]!, stretch[index + 3]!];
    const usual = { dx: (one.dx + two.dx) / 2, dy: (one.dy + two.dy) / 2 };
    if ((usual.dx === 0 && usual.dy === 0) || !alike(one, three) || !alike(two, four) || !apart(one, usual) || !apart(two, usual)) continue;
    const back = Math.abs(one.dx + one.dy) < Math.abs(two.dx + two.dy) ? one : two;
    jumps.push({ row, frame: back.frame, dx: back.dx, dy: back.dy, usual });
  }
  for (let index = 2; index < stretch.length - 2; index += 1) {
    const usual = stretch[index - 1]!;
    if (!alike(usual, stretch[index - 2]!) || !apart(stretch[index]!, usual)) continue;
    const [step, next, third] = [stretch[index]!, stretch[index + 1]!, stretch[index + 2]!];
    const single = alike(next, usual) && alike(third, usual);
    // Characters that come a picture late: the two steps together are as long as two usual ones.
    const pair = apart(next, usual) && alike(third, usual) && next.options.some(({ dx, dy }) => Math.abs(step.dx + dx - 2 * usual.dx) <= 2 && Math.abs(step.dy + dy - 2 * usual.dy) <= 2);
    if (!pair && !(single && Math.max(Math.abs(usual.dx), Math.abs(usual.dy)) < 4)) continue;
    jumps.push({ row, frame: step.frame, dx: step.dx, dy: step.dy, usual });
    index += pair ? 2 : 1;
  }
  return jumps;
}

const rowsText = (rows: readonly number[]) => {
  const parts: string[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const first = index;
    while (rows[index + 1] === rows[index]! + 1) index += 1;
    parts.push(index === first ? `${rows[first]}` : `${rows[first]} to ${rows[index]}`);
  }
  return `row${rows.length > 1 ? "s" : ""} ${parts.length > 3 ? `${parts.slice(0, 3).join(", ")} and others` : parts.join(", ")}`;
};

function judgeScrollers(replay: Replay, symbols: Symbols): { faults: Finding[]; notes: Finding[]; unjudged: string[] } {
  const { screen, vic } = replay;
  const faults: Finding[] = [];
  const notes: Finding[] = [];
  const jumps: Jump[] = [];
  const unclear: number[] = [];
  const uneven: number[] = [];
  const smooth = new Set<number>();
  const moves = Array.from({ length: SCREEN_ROWS }, (_, row) => movesOf(replay, row));
  const found = moves.map(({ stretches, shifted }, row) => (shifted ? stretches.flatMap((stretch) => jumpsOf(row, stretch)) : []));
  // Up and down, characters from outside the moving area come into its first row, and nothing tells where they were before.
  const alone = ({ row, frame, usual }: Jump) => usual.dy !== 0 && ![row - 1, row + 1].some((other) => found[other]?.some((jump) => jump.frame === frame));
  moves.forEach(({ stretches, shifted, changed }, row) => {
    if (changed >= CHANGES) unclear.push(row);
    const pixels = stretches.reduce((sum, stretch) => sum + stretch.filter(({ dx, dy }) => dx % 8 !== 0 || dy % 8 !== 0).length, 0);
    if (pixels >= CHANGES) smooth.add(row);
    const sure = found[row]!.filter((jump) => !alone(jump));
    if (sure.length >= JUMPS) jumps.push(...sure);
    // Without equal steps before and after it a wrong one cannot be told from a wanted one.
    else if (shifted && pixels >= CHANGES && stretches.reduce((sum, stretch) => sum + stretch.filter((step, index) => index > 0 && alike(step, stretch[index - 1]!)).length, 0) < pixels * 0.5) uneven.push(row);
  });
  const torn = [...screen.torn.values()].filter(({ pc, frames }) => !inSystem(pc, 7) && [...frames].filter((frame) => frame >= START).length >= JUMPS).sort((left, right) => right.frames.size - left.frames.size);
  if (torn.length > 0) {
    const [{ pc, line, frames }] = torn as [(typeof torn)[number]];
    const rows = [...new Set(torn.map(({ row }) => row))].sort((left, right) => left - right);
    // Lines of text that move up once are hardly seen for a picture; in a scroller the seam comes again and again.
    (rows.some((row) => smooth.has(row)) ? faults : notes).push({ rank: RANK.picture, text: `The scroller is torn: in ${times(frames.size, "frame")} the beam reads ${rowsText(rows)} while ${at(pc, symbols)} copies the characters (line ${line}, first in frame ${Math.min(...frames)}), so a part of the row has moved and the rest has not. Copy a row when the beam has passed it, or below the picture.` });
  }
  if (jumps.length > 0) {
    const first = jumps.reduce((left, right) => (right.frame < left.frame ? right : left));
    const rows = [...new Set(jumps.map(({ row }) => row))];
    const down = first.usual.dy !== 0;
    const along = ({ dx, dy }: Step) => Math.abs(down ? dy : dx);
    const register = down ? 0x11 : 0x16;
    let writer = -1;
    for (let index = 0; index < vic.count && replay.frameOf(vic.cycle[index]!) <= first.frame; index += 1) if (vic.register[index] === register) writer = vic.pc[index]!;
    faults.push({ rank: RANK.picture, text: `The scroller jumps: it moves ${times(along(first.usual), "pixel")} per frame, but in ${times(new Set(jumps.map(({ frame }) => frame)).size, "frame")} from row ${rows[0]} on ${count(along(first))} pixels (first in frame ${first.frame}). When the beam reads the row, the fine scroll ($D0${hex2(register)}${writer < 0 ? "" : ` at ${at(writer, symbols)}`}) and the characters (at ${at(screen.writers[first.row]!, symbols)}) belong to different positions: change both between the same two pictures.` });
  }
  const tornRows = new Set(torn.map(({ row }) => row));
  const open = unclear.filter((row) => !tornRows.has(row));
  return {
    faults, notes, unjudged: [
      ...(open.length > 0 ? [`the characters of ${rowsText(open)}, which change but do not scroll`] : []),
      ...(uneven.length > 0 ? [`the scrolling of ${rowsText(uneven)}, whose speed changes all the time`] : []),
    ],
  };
}

/** Parts of the picture about which the judges say nothing. */
function unjudged(replay: Replay): string[] {
  const { screen, frames } = replay;
  const shown = Math.max(1, replay.completed - START);
  const often = (list: readonly number[]) => list.filter((frame) => frame >= START).length;
  return [
    ...(often(screen.bitmap) > shown * 0.1 ? ["the bitmap"] : []),
    ...(frames.slice(START).filter(({ reused }) => reused !== 0).length > shown * 0.1 ? ["the motion of sprites that are used more than once in a frame"] : []),
  ];
}

/** A shorter run says nothing about motion. */
const ENOUGH = START + 20;

export function judgePicture(replay: Replay, symbols: Symbols, lateFrames: boolean): Judgement {
  const split = judgeSplits(replay, symbols);
  const sprites = judgeSprites(replay, symbols, lateFrames);
  const screen = judgeScreen(replay, symbols);
  const faults = [...split.faults, ...sprites.faults, ...screen.faults];
  const open = [...unjudged(replay), ...screen.unjudged];
  const off = replay.screen.off.filter((frame) => frame >= START).length;
  const fine = replay.completed < ENOUGH ? "too few frames to judge the picture"
    : off > (replay.completed - START) * 0.9 ? "display off, picture not judged"
      : split.steady > 0 && split.faults.length === 0 ? `${times(split.steady, "raster colour change")} steady` : "no flicker, tearing or uneven motion";
  return {
    faults, notes: [...split.notes, ...sprites.notes, ...screen.notes], more: split.more,
    // With a fault in the list the values that are in order are left out, but not what was not judged.
    measured: [...(faults.length > 0 ? [] : [fine]), ...(open.length > 0 && replay.completed >= ENOUGH ? [`not judged: ${open.join(", ")}`] : [])].join("; ") || undefined,
  };
}
