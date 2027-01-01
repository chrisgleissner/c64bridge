// Movements of a named picture: its outlines are bent before they become C64 pixels, so every step is drawn afresh and no
// pixel is pushed around. A movement is a function of the place in the picture (0 to 1, the ground at 1) and of the time
// (0 to 1, one round).
import { WING_SHAPES, boxOf, warped, type Box, type Picture, type Shape, type Warp } from "./pictures.js";

type Motion = (x: number, y: number, t: number, picture: Body) => readonly [number, number];
const TURN = 2 * Math.PI;
const sin = (t: number): number => Math.sin(TURN * t);
const cos = (t: number): number => Math.cos(TURN * t);

/** What a movement needs to know about the picture. */
export interface Body {
  readonly tall: boolean;
  /** Height where the legs begin, and their middles from left to right; none when the lower part is in one piece. */
  readonly hip: number;
  readonly legs: readonly number[];
  /** The part of a full turn after which the picture is itself again: 1/4 for a cross, 1 for most. */
  readonly round: number; /** Its left half is its right half mirrored. */ readonly mirrored: boolean }

const around = (x: number, y: number, sx: number, sy: number, angle: number, aspect: number): readonly [number, number] => {
  const dx = (x - 0.5) * sx * aspect, dy = (y - 0.5) * sy;
  return [0.5 + (dx * Math.cos(angle) - dy * Math.sin(angle)) / aspect, 0.5 + dx * Math.sin(angle) + dy * Math.cos(angle)];
};

const walk = (swing: number, lift: number): Motion => (x, y, t, { legs, hip }) => {
  const deep = Math.max(0, (y - hip) / Math.max(0.05, 1 - hip));
  const bob = 0.03 * (0.5 + 0.5 * cos(2 * t)) * (1 - Math.min(1, deep));
  if (legs.length < 2) {
    // A front view or a body without legs: one side lifts, then the other.
    const side = Math.max(-1, Math.min(1, (x - 0.5) * 5));
    return [x + swing * 0.15 * sin(t) * (1 - y), y + bob - lift * deep * Math.max(0, side * sin(t))];
  }
  let near = 0;
  legs.forEach((leg, i) => { if (Math.abs(leg - x) < Math.abs(legs[near]! - x)) near = i; });
  const sign = near % 2 ? -1 : 1;
  const room = Math.min(...legs.slice(1).map((leg, i) => leg - legs[i]!));
  const reach = Math.min(swing, Math.max(0.05, room * 0.55));
  return [x + sign * reach * sin(t) * deep, y + bob - lift * deep * Math.max(0, sign * cos(t))];
};

/** A wave through the body, along its longer side. */
const wave = (size: number): Motion => (x, y, t, { tall }) => (tall ? [x + size * (0.35 + 0.65 * y) * sin(y * 0.9 - t), y] : [x, y + size * (1 - 0.65 * x) * sin(x * 0.9 + t)]);

const MOTIONS: Readonly<Record<string, Motion>> = {
  walk: walk(0.13, 0.1),
  run: walk(0.2, 0.16),
  swim: wave(0.075),
  /** A flag or cloth: the left edge holds. */
  wave: (x, y, t) => [x - 0.03 * x * cos(x - t), y + 0.13 * Math.min(1, x * 1.4) * sin(x - t)],
  flicker: (x, y, t) => { const up = Math.max(0, 1 - y); return [x + 0.17 * up ** 1.4 * sin(t + up * 0.7), 1 - up * (1 + 0.1 * up * sin(2 * t + 0.2))]; },
  hop: (x, y, t) => {
    const up = Math.max(0, -cos(t)), flat = Math.max(0, cos(t));
    const high = 1 + 0.1 * up - 0.24 * flat, wide = 1 - 0.07 * up + 0.14 * flat;
    return [0.5 + (x - 0.5) * wide, 1 - (1 - y) * high - 0.24 * (0.5 - 0.5 * cos(t))];
  },
  bob: (x, y, t) => [x, y - 0.06 * sin(t)],
  sway: (x, y, t) => [x + 0.13 * Math.max(0, 1 - y) ** 1.3 * sin(t), y],
  // Seen from the front or above, wings fold towards the body; from the side they swing up and down.
  flap: (x, y, t, { mirrored }) => {
    const out = Math.min(1, Math.abs(x - 0.5) * 2), up = 0.5 + 0.5 * cos(t);
    return mirrored ? [x - (x - 0.5) * 0.5 * up * out ** 0.5, y - 0.2 * out ** 1.5 * (2 * up - 1)] : [x - (x - 0.5) * 0.2 * up * out, y - 0.27 * out ** 1.5 * cos(t) - 0.02 * sin(t)];
  },
  pulse: (x, y, t) => [0.5 + (x - 0.5) * (1 + 0.11 * sin(t)), 0.5 + (y - 0.5) * (1 + 0.11 * sin(t))],
};
/** Movements that need the sides of the picture as they are, not as shares. */
const TURNS: Readonly<Record<string, (x: number, y: number, t: number, aspect: number, round: number) => readonly [number, number]>> = {
  spin: (x, y, t, aspect, round) => around(x, y, 1, 1, TURN * t * round, aspect),
  // A coin: narrow, then its back, which is the front mirrored.
  turn: (x, y, t, aspect) => { const c = cos(t); return around(x, y, Math.abs(c) < 0.16 ? 0.16 : c, 1, 0, aspect); },
};
const ALSO: Readonly<Record<string, string>> = { jump: "hop", fly: "flap", float: "bob", hover: "bob", rotate: "spin", burn: "flicker", swing: "sway", beat: "pulse", flow: "swim", slither: "swim", crawl: "walk" };

export const MOTION_NAMES: readonly string[] = [...Object.keys(MOTIONS), ...Object.keys(TURNS)];
/** The movement of water, lava and other materials; a picture that flows swims. */
export const motionOf = (word: string): string | undefined => { const name = ALSO[word] ?? word; return MOTION_NAMES.includes(name) ? name : undefined; };

const ROWS = 48;

/** The filled places of a picture on a coarse grid. */
function maskOf(picture: Picture): boolean[][] {
  const edges: Array<readonly [number, number, number, number]> = [];
  for (const { commands } of warped(picture, (x, y) => [x, y])) {
    let x = 0, y = 0, startX = 0, startY = 0;
    for (const [op, ...v] of commands) {
      const toX = op === "Z" ? startX : v[0]!, toY = op === "Z" ? startY : v[1]!;
      if (op === "M") { startX = toX; startY = toY; } else edges.push([x, y, toX, toY]);
      x = toX; y = toY;
    }
    edges.push([Number.NaN, 0, 0, 0]);
  }
  const mask = Array.from({ length: ROWS }, () => new Array<boolean>(ROWS).fill(false));
  for (let row = 0; row < ROWS; row += 1) {
    const at = ((row + 0.5) / ROWS) * picture.height;
    let cuts: number[] = [];
    for (const [x0, y0, x1, y1] of edges) {
      if (Number.isNaN(x0)) {
        cuts.sort((a, b) => a - b);
        for (let i = 0; i + 1 < cuts.length; i += 2) {
          for (let column = Math.max(0, Math.ceil((cuts[i]! / picture.width) * ROWS - 0.5)); column < ROWS && column + 0.5 <= (cuts[i + 1]! / picture.width) * ROWS; column += 1) mask[row]![column] = true;
        }
        cuts = [];
      } else if (y0 <= at !== y1 <= at) cuts.push(x0 + ((at - y0) / (y1 - y0)) * (x1 - x0));
    }
  }
  return mask;
}

function roundOf(mask: readonly boolean[][], aspect: number): number {
  const same = (parts: number): boolean => {
    let both = 0, either = 0;
    for (let row = 0; row < ROWS; row += 1) for (let column = 0; column < ROWS; column += 1) {
      const [x, y] = around((column + 0.5) / ROWS, (row + 0.5) / ROWS, 1, 1, TURN / parts, aspect);
      const a = mask[row]![column]!, b = mask[Math.floor(y * ROWS)]?.[Math.floor(x * ROWS)] ?? false;
      if (a && b) both += 1;
      if (a || b) either += 1;
    }
    return both > 0.86 * either;
  };
  // A disc is itself after any turn: what is drawn on it shows the full one.
  if (same(7) && same(11)) return 1;
  return 1 / ([8, 6, 5, 4, 3, 2].find(same) ?? 1);
}

function isMirrored(mask: readonly boolean[][]): boolean {
  let both = 0, either = 0;
  for (const row of mask) for (let x = 0; x < ROWS; x += 1) {
    if (row[x] && row[ROWS - 1 - x]) both += 1;
    if (row[x] || row[ROWS - 1 - x]) either += 1;
  }
  return both > 0.85 * either;
}

/** The legs are what stands apart in the lowest part of the picture; the hip is where they meet. */
export function bodyOf(picture: Picture): Body {
  const mask = maskOf(picture);
  const pieces = (row: number): Array<readonly [number, number]> => {
    const found: Array<readonly [number, number]> = [];
    for (let x = 0; x < ROWS; x += 1) {
      if (!mask[row]![x]) continue;
      const from = x;
      while (x < ROWS && mask[row]![x]) x += 1;
      if (x - from >= 2) found.push([from, x]);
    }
    return found;
  };
  let legs: number[] = [], low = ROWS - 1;
  for (let row = ROWS - 2; row > ROWS * 0.72; row -= 1) {
    const found = pieces(row);
    if (found.length > legs.length && found.length <= 5) { legs = found.map(([from, to]) => (from + to) / 2 / ROWS); low = row; }
  }
  let hip = low;
  while (legs.length > 1 && hip > ROWS * 0.45 && pieces(hip).length > 1) hip -= 1;
  return { tall: picture.height > picture.width * 1.15, legs: legs.length > 1 ? legs : [], hip: legs.length > 1 ? hip / ROWS : 0.68, round: roundOf(mask, picture.width / picture.height), mirrored: isMirrored(mask) };
}

export interface Movement { readonly steps: ReadonlyArray<readonly Shape[]>; readonly box: Box }

/** `count` steps of a movement, and the box that holds all of them. */
export function movementOf(picture: Picture, name: string, count: number, flip = false): Movement {
  const body = bodyOf(picture);
  const aspect = picture.width / picture.height;
  const steps = Array.from({ length: count }, (_, i) => {
    const t = i / count;
    const warp: Warp = (x, y) => (TURNS[name] ? TURNS[name]!(x, y, t, aspect, body.round) : MOTIONS[name]!(x, y, t, body));
    // Wings that the server added move alone.
    if (name === "flap" && picture.winged) {
      const still = { ...body, mirrored: false };
      return [...warped({ ...picture, shapes: picture.shapes.slice(0, WING_SHAPES) }, (x, y) => MOTIONS.flap!(x, y, t, still), flip), ...warped({ ...picture, shapes: picture.shapes.slice(WING_SHAPES) }, (x, y) => [x, y - 0.03 * cos(t + 0.5)], flip)];
    }
    return warped(picture, warp, flip);
  });
  return { steps, box: boxOf(steps.flat()) };
}

/** Pictures of one round: 4, and more at a higher rate, so that a round lasts about half a second. */
export const stepsAt = (rate: number): number => Math.max(4, Math.min(30, Math.round(rate / 2)));
