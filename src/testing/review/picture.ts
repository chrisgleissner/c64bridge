/** The picture: raster splits that jitter, torn and flickering objects, uneven motion of sprites and scrollers. */
import { inSystem, type Replay } from "./replay.js";
import { START } from "./pace.js";
import { at, count, groups, percentile, RANK, times, type Finding, type Judgement, type Symbols } from "./verdict.js";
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

function judgeSplits(replay: Replay, symbols: Symbols): { faults: Finding[]; notes: Finding[]; steady: number } {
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
  return { faults: faults.sort((left, right) => right.width - left.width).slice(0, 2), notes: [...shaky.slice(0, 1), ...notes.slice(0, 1)], steady };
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
      faults.push({ rank: RANK.picture, text: `Sprite ${sprite} moves ${speed} pixels per frame ${axis === "x" ? "sideways" : "vertically"}, but stands still for one frame ${times(stops.length, "time")}, first in frame ${stops[0]}: the motion is uneven.` });
      break;
    }
  }
  return { faults, notes };
}

function judgeScreen(replay: Replay, symbols: Symbols): { faults: Finding[]; notes: Finding[] } {
  const faults: Finding[] = [];
  const notes: Finding[] = [];
  const { screen, vic } = replay;
  const flicker = [...screen.flicker.values()].filter(({ pc }) => !inSystem(pc, 7)).sort((left, right) => right.frames.size - left.frames.size)[0];
  if (flicker && flicker.frames.size >= 5) {
    // One or two characters are the counter or the cursor of a loop that does not wait.
    (flicker.cells / flicker.frames.size < 4 ? notes : faults).push({ rank: RANK.picture, text: `The text flickers or is missing: in ${times(flicker.frames.size, "frame")} the characters that ${at(flicker.pc, symbols)} overwrites are drawn again only after the beam has passed them (${times(Math.round(flicker.cells / flicker.frames.size), "character")} each time, first in frame ${Math.min(...flicker.frames)}). Change only what differs, or draw below line 250.` });
  }
  const steps = screen.steps.filter(({ frame, rows }) => frame >= START && (rows & screen.scrolling) !== 0);
  const byMove = new Map<string, number>();
  for (const { dx, dy } of steps) byMove.set(`${dx},${dy}`, (byMove.get(`${dx},${dy}`) ?? 0) + 1);
  const [move, often] = [...byMove].reduce((left, right) => (right[1] > left[1] ? right : left), ["", 0]);
  if (often < 20) return { faults, notes };
  const [dx, dy] = move.split(",").map(Number) as [number, number];
  const jumps = steps.filter((step) => Math.abs(step.dx - dx) >= 3 || Math.abs(step.dy - dy) >= 3);
  if (new Set(jumps.map(({ frame }) => frame)).size >= 2 && jumps.length < often) {
    const [first] = jumps;
    const register = dy === 0 ? 0x16 : 0x11;
    let writer = -1;
    for (let index = 0; index < vic.count && replay.frameOf(vic.cycle[index]!) <= first!.frame; index += 1) if (vic.register[index] === register) writer = vic.pc[index]!;
    const along = (step: { dx: number; dy: number }) => Math.abs(dy === 0 ? step.dx : step.dy);
    faults.push({ rank: RANK.picture, text: `The scroller jumps: it moves ${times(along({ dx, dy }), "pixel")} per frame, but in ${times(new Set(jumps.map(({ frame }) => frame)).size, "frame")} from row ${31 - Math.clz32((first!.rows & screen.scrolling) & -(first!.rows & screen.scrolling))} on ${count(along(first!))} pixels (first in frame ${first!.frame}). The beam reads the row between the change of $D0${hex2(register)}${writer < 0 ? "" : ` at ${at(writer, symbols)}`} and the move of the characters. Do both below the picture, or above the first row.` });
  }
  return { faults, notes };
}

export function judgePicture(replay: Replay, symbols: Symbols, lateFrames: boolean): Judgement {
  const split = judgeSplits(replay, symbols);
  const sprites = judgeSprites(replay, symbols, lateFrames);
  const screen = judgeScreen(replay, symbols);
  return {
    faults: [...split.faults, ...sprites.faults, ...screen.faults], notes: [...split.notes, ...sprites.notes, ...screen.notes],
    measured: split.steady > 0 && split.faults.length === 0 ? `${times(split.steady, "raster colour change")} steady` : "no flicker, tearing or uneven motion",
  };
}
