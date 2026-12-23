/** The picture: changes while the beam draws, characters that go and come back, and the motion of sprites and scrollers. */
import type { Replay } from "./replay.js";
import { SCREEN_ROWS, type Step } from "./screen.js";
import { START } from "./pace.js";
import { at, count, groups, percentile, ranges, times, type Measurement, type Observation, type Symbols } from "./measurement.js";
import { hex2 } from "../../debugger/flow.js";

/**
 * Cycles of a raster line, counted from 0, in which a register write changes a pixel that is seen. VICE's picture has the
 * whole border from cycle 12 to 59; the 40 columns are shown from cycle 16 to 55.
 */
const BORDER = [12, 59] as const;
const WINDOW = [16, 55] as const;
/** Registers whose change is seen at once. */
const AT_ONCE = new Set([0x16, 0x18, 0x20, 0x21, 0x22, 0x23, 0x24]);
const NAMES: Readonly<Record<number, string>> = { 0x16: "the fine scroll ($D016)", 0x18: "the screen or its characters ($D018)", 0x20: "the border colour ($D020)", 0x21: "the background colour ($D021)", 0x22: "$D022", 0x23: "$D023", 0x24: "$D024" };
const inside = (value: number, [from, to]: readonly [number, number]) => value >= from && value <= to;

/** Whether a write at this place of the frame shows in the picture from the next pixel on. */
export function isSeen(register: number, line: number, cycle: number, lines: number): boolean {
  const window = line >= 51 && line <= 250;
  if (register === 0x18) return window;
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
    if (!AT_ONCE.has(register) || vic.system[index]) continue;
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

/** Writes that change the picture at a place where the beam draws: how steady that place is. */
function lookAtSplits(replay: Replay, symbols: Symbols): Observation[] {
  const { cyclesPerLine, lines } = replay.timing;
  const seen: Array<Observation & { readonly width: number }> = [];
  for (const { pc, register, positions } of splits(replay)) {
    if (positions.length < 20) continue;
    const from = percentile(positions, 0.05);
    const to = percentile(positions, 0.95);
    // A bar that moves over the lines is no change at a fixed place.
    if (to - from >= cyclesPerLine) continue;
    let first = -1;
    for (let position = from; position <= to && first < 0; position += 1) if (isSeen(register, Math.floor(position / cyclesPerLine) % lines, position % cyclesPerLine, lines)) first = position;
    if (first < 0) continue;
    const line = Math.floor(first / cyclesPerLine);
    if (register === 0x18) { seen.push({ weight: 40, width: 0, text: `${at(pc, symbols)} changes ${NAMES[register]} at line ${line} in ${times(positions.length, "frame")}, in the middle of the picture.` }); continue; }
    const change = `${at(pc, symbols)} changes ${NAMES[register]} in the visible part of line ${line}, in ${times(positions.length, "frame")}`;
    if (to > from) seen.push({ weight: 50, width: to - from, text: `${change}, at a cycle that differs by ${times(to - from, "cycle")} (${count((to - from) * 8)} pixels) from frame to frame.` });
    else seen.push({ weight: 5, width: 0, text: `${change}, always at cycle ${first % cyclesPerLine}.` });
  }
  return seen.sort((left, right) => right.weight - left.weight || right.width - left.width);
}

function lookAtSprites(replay: Replay, symbols: Symbols): { seen: Observation[]; looked: number[] } {
  const seen: Observation[] = [];
  const byPlace = new Map<number, typeof replay.torn>();
  for (const torn of replay.torn) byPlace.set(torn.pc, [...byPlace.get(torn.pc) ?? [], torn]);
  const worst = [...byPlace.values()].map((list) => ({ list, frames: new Set(list.map(({ cycle }) => replay.frameOf(cycle))).size })).sort((left, right) => right.frames - left.frames)[0];
  if (worst && worst.frames >= 3) {
    const [first] = worst.list as [(typeof worst.list)[number]];
    seen.push({ weight: first.system ? 20 : 65, text: `Sprite ${ranges(worst.list.map(({ sprite }) => sprite))}: in ${times(worst.frames, "frame")} ${at(first.pc, symbols)}${first.system ? " in the ROM" : ""} moves it sideways while the beam draws it (line ${first.line}, x ${first.from} to ${first.to}, first in frame ${replay.frameOf(first.cycle)}), so its parts stand at two places.` });
  }
  const { frames } = replay;
  const looked: number[] = [];
  const same = new Map<string, number[]>();
  for (let sprite = 0; sprite < 8; sprite += 1) {
    const bit = 1 << sprite;
    const shown = frames.map(({ enabled, reused }, index) => index >= START && (enabled & bit) !== 0 && (reused & bit) === 0);
    if (shown.filter(Boolean).length >= 20) looked.push(sprite);
    const step = (index: number, axis: "x" | "y") => frames[index]![axis][sprite]! - frames[index - 1]![axis][sprite]!;
    let blinks = 0;
    let longest = 0;
    for (let index = START + 1; index < frames.length; index += 1) {
      blinks = ((frames[index]!.enabled ^ frames[index - 1]!.enabled) & bit) !== 0 ? blinks + 1 : 0;
      longest = Math.max(longest, blinks);
    }
    const see = (text: string) => same.set(text, [...same.get(text) ?? [], sprite]);
    if (longest >= 20) see(`switched on and off in every frame for ${longest} frames.`);
    for (const axis of ["x", "y"] as const) {
      const stops: number[] = [];
      for (let index = START + 5; index < frames.length - 4; index += 1) {
        if (step(index, axis) !== 0 || !shown.slice(index - 5, index + 4).every(Boolean)) continue;
        const around = [-3, -2, -1, 1, 2, 3].map((offset) => step(index + offset, axis));
        if (Math.abs(around[0]!) >= 2 && Math.abs(around[0]!) < 16 && around.every((value) => value === around[0])) stops.push(index);
      }
      if (groups(stops) < 3) continue;
      see(`moves ${Math.abs(step(stops[0]! + 1, axis))} pixels per frame ${axis === "x" ? "sideways" : "vertically"}, and stands still for a single frame ${times(stops.length, "time")}, first in frame ${stops[0]}.`);
      break;
    }
  }
  return { seen: [...seen, ...[...same].map(([text, sprites]) => ({ weight: 45, text: `Sprite ${ranges(sprites)}: ${text}` }))], looked };
}

/** Frames in which a row jumps, or in which its characters change in a way that is no movement, before something is said. */
const JUMPS = 3;
const MOVES = 20;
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
function movesOf(replay: Replay, row: number): { stretches: Move[][]; shifted: boolean } {
  const { screen } = replay;
  const stretches: Move[][] = [];
  let stretch: Move[] = [];
  let shifted = false;
  let usual: Step | undefined;
  screen.compared.forEach((frame, index) => {
    if (frame < START) return;
    const steps = screen.step(index, row);
    const last = stretch[stretch.length - 1];
    if (typeof steps === "string" || (last && frame - last.frame > REST)) {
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
  return { stretches, shifted };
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

function lookAtText(replay: Replay, symbols: Symbols): { seen: Observation[]; scrolling: number[] } {
  const { screen, vic } = replay;
  const seen: Observation[] = [];
  const flicker = [...screen.flicker.values()].sort((left, right) => right.frames.size - left.frames.size)[0];
  if (flicker && flicker.frames.size >= 5) {
    const cells = Math.round(flicker.cells / flicker.frames.size);
    // One or two characters are the counter or the cursor of a loop that does not wait.
    seen.push({ weight: cells < 4 ? 15 : 62, text: `In ${times(flicker.frames.size, "frame")} the characters that ${at(flicker.pc, symbols)} overwrites are drawn again only after the beam has passed them (${times(cells, "character")} each time, first in frame ${Math.min(...flicker.frames)}), so they are missing or flicker.` });
  }
  const moves = Array.from({ length: SCREEN_ROWS }, (_, row) => movesOf(replay, row));
  const found = moves.map(({ stretches, shifted }, row) => (shifted ? stretches.flatMap((stretch) => jumpsOf(row, stretch)) : []));
  // Up and down, characters from outside the moving area come into its first row, and nothing tells where they were before.
  const alone = ({ row, frame, usual }: Jump) => usual.dy !== 0 && ![row - 1, row + 1].some((other) => found[other]?.some((jump) => jump.frame === frame));
  const jumps: Jump[] = [];
  const scrolling: number[] = [];
  moves.forEach(({ stretches, shifted }, row) => {
    const sure = found[row]!.filter((jump) => !alone(jump));
    if (sure.length >= JUMPS) jumps.push(...sure);
    // Without equal steps before and after it a jump cannot be seen.
    const smooth = stretches.reduce((sum, stretch) => sum + stretch.filter((step, index) => index > 0 && alike(step, stretch[index - 1]!)).length, 0);
    if (sure.length >= JUMPS || (shifted && smooth >= MOVES)) scrolling.push(row);
  });
  const torn = [...screen.torn.values()].filter(({ frames }) => [...frames].filter((frame) => frame >= START).length >= JUMPS).sort((left, right) => right.frames.size - left.frames.size);
  if (torn.length > 0) {
    const [{ pc, line, frames }] = torn as [(typeof torn)[number]];
    const rows = ranges(torn.map(({ row }) => row));
    // Text that moves up once is hardly seen for a picture; in a scroller the seam comes again and again.
    seen.push({ weight: torn.some(({ row }) => scrolling.includes(row)) ? 64 : 25, text: `In ${times(frames.size, "frame")} the beam reads row ${rows} while ${at(pc, symbols)} moves the characters (line ${line}, first in frame ${Math.min(...frames)}), so a part has moved and the rest has not.` });
  }
  if (jumps.length > 0) {
    const first = jumps.reduce((left, right) => (right.frame < left.frame ? right : left));
    const down = first.usual.dy !== 0;
    const along = ({ dx, dy }: Step) => Math.abs(down ? dy : dx);
    const register = down ? 0x11 : 0x16;
    let writer = -1;
    for (let index = 0; index < vic.count && replay.frameOf(vic.cycle[index]!) <= first.frame; index += 1) if (vic.register[index] === register) writer = vic.pc[index]!;
    const characters = screen.writers[first.row]!;
    seen.push({ weight: 66, text: `Row ${ranges(jumps.map(({ row }) => row))}: ${times(along(first.usual), "pixel")} per frame, but ${count(along(first))} pixels in ${times(new Set(jumps.map(({ frame }) => frame)).size, "frame")} (first in frame ${first.frame}): the fine scroll ($D0${hex2(register)}${writer < 0 ? "" : ` at ${at(writer, symbols)}`}) and the characters${characters < 0 ? "" : ` (at ${at(characters, symbols)})`} did not change between the same two pictures.` });
  }
  return { seen, scrolling };
}

/** A shorter run says nothing about motion. */
const ENOUGH = START + 20;

export function lookAtPicture(replay: Replay, symbols: Symbols): Measurement {
  const { screen, completed } = replay;
  const shown = Math.max(1, completed - START);
  const often = (list: readonly number[]) => list.filter((frame) => frame >= START).length / shown;
  const off: Observation[] = often(screen.off) > 0.9 ? [{ weight: 85, text: "The display is off (bit 4 of $D011 is 0): only the border colour shows." }] : [];
  if (completed < ENOUGH || off.length > 0) return { seen: off, looked: [], values: [] };
  const sprites = lookAtSprites(replay, symbols);
  const text = lookAtText(replay, symbols);
  return {
    seen: [...lookAtSplits(replay, symbols), ...sprites.seen, ...text.seen], values: [],
    looked: ["colour changes", ...(sprites.looked.length > 0 ? [`motion of sprite ${ranges(sprites.looked)}`] : []), ...(text.scrolling.length > 0 ? [`scrolling of row ${ranges(text.scrolling)}`] : []), ...(screen.compared.length > 20 ? ["redrawn text"] : [])],
  };
}
