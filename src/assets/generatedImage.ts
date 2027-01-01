// A picture made by an image model, turned into a sprite sheet that convert_sprites can read: the size of the drawn
// pixel is found, the background removed, the figures located, and all of them brought to one scale, one anchor and one
// set of C64 colours. loadFigures (background, drawn pixel, figures) and drawnColors also serve tiles and full pictures.
import fs from "node:fs";
import path from "node:path";
import { readHostFile, resolveHostPath } from "../hostPaths.js";
import { ToolValidationError } from "../tools/errors.js";
import { VIC_PALETTE } from "../vicBitmap.js";
import { toOklab } from "../vicConvert.js";
import { MAX_ASSET_FILE_BYTES, TRANSPARENT, loadRgbaImage, type IndexedImage, type SpriteMode } from "./model.js";
import { byteLines } from "./output.js";
import { DEFAULT_TIMING, PAL_HZ, durations, parseSequence, stepsOf, type Sequence } from "./playback.js";

export const SPRITE_FITS = ["auto", "1x1", "2x1", "1x2", "2x2"] as const;
export type SpriteFit = (typeof SPRITE_FITS)[number];

export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export interface GeneratedSheetOptions {
  /** Sprites per figure, across x down. Default "auto". */
  readonly fit?: SpriteFit;
  /** Expected number of figures; checked. */
  readonly frames?: number;
  /** "keep" leaves the height of a jump in the sprite, "table" aligns the feet and reports the heights. Default: keep when the scale allows it. */
  readonly movement?: "keep" | "table";
  readonly mode?: SpriteMode;
  readonly overlay?: boolean;
  /** Keep this many pictures, chosen evenly from those found. */
  readonly count?: number;
  /** Equal or nearly equal pictures are stored once (an animation). */
  readonly once?: boolean;
}

export interface GeneratedSheet {
  /** Cells of cellWidth x cellHeight, one figure each, in reading order; multicolor pixels are doubled. */
  readonly image: IndexedImage;
  readonly mode: SpriteMode;
  readonly overlay: boolean;
  readonly cellWidth: number;
  readonly cellHeight: number;
  /** Size of the drawn pixel in the source, when the picture is drawn in large pixels. */
  readonly pixelSize?: number;
  /** Sprite pixels per drawn pixel (per source pixel without a grid). */
  readonly scale: number;
  /** For each picture, which cell of `image` shows it. */
  readonly order: readonly number[];
  /** Rows each picture stands above the ground line; only when the height is not kept in the sprites. */
  readonly lift?: readonly number[];
  readonly choice: string;
  readonly warnings: readonly string[];
}

const PLAIN_ADVICE = "Ask the image generator for a plain one-colour or transparent background with space around each figure.";
const MAX_FRAMES = 64;

const fail = (message: string): never => {
  throw new ToolValidationError(message, { path: "$.inputPath" });
};

const median = (values: number[]): number => {
  if (values.length === 0) return 0;
  values.sort((a, b) => a - b);
  return values[values.length >> 1]!;
};

// ---- background ----

interface Mask {
  /** 1 = part of a figure. */
  readonly solid: Uint8Array;
  readonly warnings: string[];
}

/** Marks every pixel of `allowed` that is connected to the border. */
function flood(width: number, height: number, allowed: (p: number) => boolean): Uint8Array {
  const seen = new Uint8Array(width * height);
  const stack: number[] = [];
  const push = (p: number): void => {
    if (!seen[p] && allowed(p)) {
      seen[p] = 1;
      stack.push(p);
    }
  };
  for (let x = 0; x < width; x += 1) { push(x); push((height - 1) * width + x); }
  for (let y = 0; y < height; y += 1) { push(y * width); push(y * width + width - 1); }
  while (stack.length) {
    const p = stack.pop()!;
    const x = p % width;
    if (x > 0) push(p - 1);
    if (x < width - 1) push(p + 1);
    if (p >= width) push(p - width);
    if (p < width * (height - 1)) push(p + width);
  }
  return seen;
}

interface Component { readonly pixels: number[]; x0: number; y0: number; x1: number; y1: number }

/** Connected areas of the pixels for which `inside` holds (4 neighbours). */
function components(width: number, height: number, inside: (p: number) => boolean): Component[] {
  const seen = new Uint8Array(width * height);
  const found: Component[] = [];
  for (let start = 0; start < width * height; start += 1) {
    if (seen[start] || !inside(start)) continue;
    const part: Component = { pixels: [start], x0: width, y0: height, x1: 0, y1: 0 };
    seen[start] = 1;
    for (let i = 0; i < part.pixels.length; i += 1) {
      const p = part.pixels[i]!;
      const x = p % width;
      const y = (p - x) / width;
      if (x < part.x0) part.x0 = x;
      if (x >= part.x1) part.x1 = x + 1;
      if (y < part.y0) part.y0 = y;
      if (y >= part.y1) part.y1 = y + 1;
      for (const next of [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, p - width, p + width]) {
        if (next >= 0 && next < width * height && !seen[next] && inside(next)) {
          seen[next] = 1;
          part.pixels.push(next);
        }
      }
    }
    found.push(part);
  }
  return found;
}

function removeBackground({ width, height, data }: RgbaImage): Mask {
  const size = width * height;
  let clear = 0;
  for (let p = 0; p < size; p += 1) if (data[p * 4 + 3]! < 128) clear += 1;
  if (clear > size * 0.05) return { solid: Uint8Array.from({ length: size }, (_, p) => (data[p * 4 + 3]! < 128 ? 0 : 1)), warnings: [] };

  // The background colour as a plane over the picture (a plain colour or a gentle gradient), fitted to the border.
  const ring = Math.max(1, Math.round(Math.min(width, height) / 100));
  const border: number[] = [];
  for (let y = 0; y < height; y += 1) {
    const full = y < ring || y >= height - ring;
    for (let x = 0; x < width; x += full || x !== ring - 1 ? 1 : Math.max(1, width - 2 * ring + 1)) border.push(y * width + x);
  }
  const planes = [0, 1, 2].map((c) => [median(border.map((p) => data[p * 4 + c]!)), 0, 0]);
  const distance = (p: number): number => {
    const x = (p % width) / width - 0.5;
    const y = Math.floor(p / width) / height - 0.5;
    let sum = 0;
    for (let c = 0; c < 3; c += 1) {
      const plane = planes[c]!;
      sum += (data[p * 4 + c]! - plane[0]! - plane[1]! * x - plane[2]! * y) ** 2;
    }
    return Math.sqrt(sum);
  };
  let noise = 0;
  for (let round = 0; round < 5; round += 1) {
    const residuals = border.map(distance);
    noise = median([...residuals]);
    // The first rounds accept much, so that a gradient can tilt the plane.
    const limit = Math.max(20, noise * 3, [200, 90, 50, 30, 30][round]!);
    const used = border.filter((_, i) => residuals[i]! <= limit);
    if (used.length < 3) break;
    for (let c = 0; c < 3; c += 1) {
      let n = 0, sx = 0, sy = 0, sv = 0, sxx = 0, syy = 0, sxv = 0, syv = 0;
      for (const p of used) {
        const x = (p % width) / width - 0.5;
        const y = Math.floor(p / width) / height - 0.5;
        const v = data[p * 4 + c]!;
        n += 1; sx += x; sy += y; sv += v; sxx += x * x; syy += y * y; sxv += x * v; syv += y * v;
      }
      const vx = sxx - (sx * sx) / n;
      const vy = syy - (sy * sy) / n;
      const bx = vx > 1e-9 ? (sxv - (sx * sv) / n) / vx : 0;
      const by = vy > 1e-9 ? (syv - (sy * sv) / n) / vy : 0;
      planes[c] = [(sv - bx * sx - by * sy) / n, bx, by];
    }
  }
  const tolerance = Math.min(80, Math.max(36, noise * 6));
  const matching = border.filter((p) => distance(p) <= tolerance).length;
  if (matching < border.length * 0.75) {
    fail(`The background is not one plain colour: only ${Math.round((100 * matching) / border.length)} % of the border matches. ${PLAIN_ADVICE} For a full picture use render_bitmap.`);
  }
  const warnings: string[] = [];
  const far = new Float32Array(size);
  for (let p = 0; p < size; p += 1) far[p] = distance(p);
  const loose = flood(width, height, (p) => far[p]! <= tolerance);
  const tight = Math.max(14, noise * 3);
  const strict = flood(width, height, (p) => far[p]! <= tight);
  // Pixels that only the wide tolerance removes, away from any edge: a part of a figure close to the background colour.
  let solidCount = 0;
  let inner = 0;
  for (let y = 3; y < height - 3; y += 1) {
    for (let x = 3; x < width - 3; x += 1) {
      const p = y * width + x;
      if (!strict[p]) solidCount += 1;
      if (loose[p] && !strict[p] && loose[p - 3] && loose[p + 3] && loose[p - 3 * width] && loose[p + 3 * width]
        && !strict[p - 3] && !strict[p + 3] && !strict[p - 3 * width] && !strict[p + 3 * width]) inner += 1;
    }
  }
  const near = inner > solidCount * 0.01;
  const removed = near ? strict : loose;
  if (near) warnings.push("Parts of a figure have nearly the background colour; check the preview for missing or extra pixels, or use a background of another colour.");
  const solid = Uint8Array.from(removed, (value) => (value ? 0 : 1));
  // Enclosed areas of exactly the background colour are holes; areas that are only near it stay.
  // White and black are also colours of eyes, teeth and outlines, so an enclosed area of such a background stays.
  const backdrop = lab(Math.max(0, Math.min(255, planes[0]![0]!)), Math.max(0, Math.min(255, planes[1]![0]!)), Math.max(0, Math.min(255, planes[2]![0]!)));
  const common = Math.hypot(backdrop[1], backdrop[2]) < 0.04 && (backdrop[0] > 0.93 || backdrop[0] < 0.2);
  const figure = solid.reduce((sum, value) => sum + value, 0);
  let kept = 0;
  for (const part of components(width, height, (p) => solid[p] === 1 && far[p]! <= tolerance)) {
    if (part.pixels.length < Math.max(40, size * 0.0001)) continue;
    const mean = part.pixels.reduce((sum, p) => sum + far[p]!, 0) / part.pixels.length;
    if (!common && mean <= Math.max(9, noise * 2)) for (const p of part.pixels) solid[p] = 0;
    // Worth a word only when it may be a hole: exactly the background colour, and not tiny.
    else if (common && mean <= Math.max(9, noise * 2) && part.pixels.length > figure * 0.005) kept += 1;
  }
  if (kept && !near) warnings.push("Areas in the background colour inside a figure were kept (eyes, teeth); if they are holes, ask for a magenta background.");
  return { solid, warnings };
}

// ---- the drawn pixel ----

interface Box { x0: number; y0: number; x1: number; y1: number }

/** Colour change per column (or row) inside a box; the silhouette counts as a change. */
function edgeProfile(image: RgbaImage, solid: Uint8Array, box: Box, vertical: boolean): Float64Array {
  const { width, data } = image;
  const length = vertical ? box.y1 - box.y0 : box.x1 - box.x0;
  const across = vertical ? box.x1 - box.x0 : box.y1 - box.y0;
  const step = vertical ? width : 1;
  const out = new Float64Array(length);
  for (let i = 1; i < length; i += 1) {
    for (let j = 0; j < across; j += 1) {
      const p = vertical ? (box.y0 + i) * width + box.x0 + j : (box.y0 + j) * width + box.x0 + i;
      const q = p - step;
      if (solid[p] !== solid[q]) { out[i]! += 200; continue; }
      if (!solid[p]) continue;
      const change = Math.abs(data[p * 4]! - data[q * 4]!) + Math.abs(data[p * 4 + 1]! - data[q * 4 + 1]!) + Math.abs(data[p * 4 + 2]! - data[q * 4 + 2]!);
      if (change > 30) out[i]! += change;
    }
  }
  return out;
}

interface Wave { readonly strength: number; readonly total: number }

/** How well the edges of a profile repeat with period `pitch`. */
function wave(profile: Float64Array, pitch: number): Wave {
  let re = 0, im = 0, total = 0;
  for (let i = 0; i < profile.length; i += 1) {
    const value = profile[i]!;
    if (!value) continue;
    const angle = (2 * Math.PI * i) / pitch;
    re += value * Math.cos(angle);
    im += value * Math.sin(angle);
    total += value;
  }
  return { strength: total ? Math.hypot(re, im) / total : 0, total };
}

/** The size of the drawn pixel of fake pixel art, or undefined for a smooth picture. */
export function findPixelSize(image: RgbaImage, solid: Uint8Array, boxes: readonly Box[]): number | undefined {
  // Measured in small windows: a generated grid drifts, so it does not repeat exactly across a large figure.
  const windows = boxes.slice(0, 16).flatMap((box) => {
    const across = Math.max(1, Math.round((box.x1 - box.x0) / 160));
    const down = Math.max(1, Math.round((box.y1 - box.y0) / 160));
    return Array.from({ length: across * down }, (_, i) => ({
      x0: box.x0 + Math.floor(((box.x1 - box.x0) * (i % across)) / across), x1: box.x0 + Math.floor(((box.x1 - box.x0) * ((i % across) + 1)) / across),
      y0: box.y0 + Math.floor(((box.y1 - box.y0) * Math.floor(i / across)) / down), y1: box.y0 + Math.floor(((box.y1 - box.y0) * (Math.floor(i / across) + 1)) / down),
    }));
  });
  const profiles = windows.flatMap((box) => [edgeProfile(image, solid, box, false), edgeProfile(image, solid, box, true)]);
  const smallest = Math.max(1, Math.min(...boxes.map((box) => Math.max(box.x1 - box.x0, box.y1 - box.y0))));
  const most = Math.min(48, smallest / 6);
  const scores: Array<{ pitch: number; score: number }> = [];
  for (let pitch = 3; pitch <= most; pitch += pitch < 12 ? 0.05 : 0.1) {
    let sum = 0, weight = 0;
    for (const profile of profiles) {
      const found = wave(profile, pitch);
      sum += found.strength * found.total;
      weight += found.total;
    }
    scores.push({ pitch, score: weight ? sum / weight : 0 });
  }
  const best = Math.max(0, ...scores.map((entry) => entry.score));
  if (best < 0.27) return undefined; // smooth pictures measured up to 0.22, drawn pixels from 0.3
  // A pixel of size p also repeats at p/2 and p/3: the largest strong period is the pixel.
  let chosen = scores.length - 1;
  while (chosen >= 0 && scores[chosen]!.score < best * 0.75) chosen -= 1;
  while (chosen > 0 && scores[chosen - 1]!.score > scores[chosen]!.score) chosen -= 1;
  return Math.round(scores[chosen]!.pitch * 100) / 100;
}

/**
 * Grid lines of a drawn pixel of about `pitch` along a profile: from the strongest edge on, each next line is moved to
 * the edge close to one pixel further, so that the lines follow an irregular grid.
 */
function gridLines(profile: Float64Array, pitch: number): number[] {
  let start = 0;
  for (let i = 1; i < profile.length; i += 1) if (profile[i]! > profile[start]!) start = i;
  const reach = Math.max(1, Math.round(pitch * 0.25));
  const march = (direction: number): number[] => {
    const lines: number[] = [];
    let at = start;
    while (direction > 0 ? at < profile.length : at > 0) {
      const next = at + direction * pitch;
      let best = Math.round(next);
      let bestValue = 0;
      for (let i = Math.round(next) - reach; i <= Math.round(next) + reach; i += 1) {
        const value = (profile[i] ?? 0) * (1 - Math.abs(i - next) / (pitch * 0.7));
        if (value > bestValue) { bestValue = value; best = i; }
      }
      // Without an edge the pitch alone carries the grid on.
      at = bestValue > 0 ? best : next;
      lines.push(Math.round(at));
    }
    return lines;
  };
  return [...march(-1).reverse(), start, ...march(1)];
}

/** A figure in its own units: drawn pixels, or source pixels for a smooth picture. */
export interface Figure {
  readonly width: number;
  readonly height: number;
  /** RGB per unit. */
  readonly rgb: Uint8Array;
  readonly solid: Uint8Array;
  /** Units between the bottom of the figure and the ground line of its row. */
  lift: number;
  /** Size correction of the image it comes from, when several images draw the figure differently large. */
  size: number;
  /** Bottom of the figure in its image, in units, and the image size. */
  readonly bottom: number;
  readonly canvas: string;
}

function sampleFigure(image: RgbaImage, solid: Uint8Array, box: Box, pitch: number | undefined): Pick<Figure, "width" | "height" | "rgb" | "solid"> {
  const size = pitch ?? 1;
  const xs = pitch ? gridLines(edgeProfile(image, solid, box, false), size) : Array.from({ length: box.x1 - box.x0 + 1 }, (_, i) => i);
  const ys = pitch ? gridLines(edgeProfile(image, solid, box, true), size) : Array.from({ length: box.y1 - box.y0 + 1 }, (_, i) => i);
  const width = xs.length - 1;
  const height = ys.length - 1;
  const rgb = new Uint8Array(width * height * 3);
  const inside = new Uint8Array(width * height);
  const channels: number[][] = [[], [], []];
  // A smooth picture has a rim of mixed colours towards the background; it is not part of the figure's colours.
  const rim = pitch ? 0 : Math.round(Math.max(box.x1 - box.x0, box.y1 - box.y0) / 180);
  const inRim = (p: number): boolean => rim > 0 && !(solid[p - rim] && solid[p + rim] && solid[p - rim * image.width] && solid[p + rim * image.width]);
  for (let j = 0; j < height; j += 1) {
    for (let i = 0; i < width; i += 1) {
      // The middle half of the drawn pixel: its soft edges stay out.
      const marginX = Math.floor((xs[i + 1]! - xs[i]!) / 4);
      const marginY = Math.floor((ys[j + 1]! - ys[j]!) / 4);
      let count = 0, covered = 0;
      for (const channel of channels) channel.length = 0;
      for (let y = box.y0 + ys[j]! + marginY; y < box.y0 + ys[j + 1]! - marginY; y += 1) {
        for (let x = box.x0 + xs[i]! + marginX; x < box.x0 + xs[i + 1]! - marginX; x += 1) {
          count += 1;
          const p = y * image.width + x;
          if (x < box.x0 || x >= box.x1 || y < box.y0 || y >= box.y1 || !solid[p]) continue;
          covered += 1;
          if (inRim(p)) continue;
          for (let c = 0; c < 3; c += 1) channels[c]!.push(image.data[p * 4 + c]!);
        }
      }
      if (!count || covered * 2 < count) continue;
      const at = j * width + i;
      // 2: part of the shape, colour still to be taken from a neighbour.
      inside[at] = channels[0]!.length ? 1 : 2;
      for (let c = 0; c < 3; c += 1) rgb[at * 3 + c] = pitch ? median(channels[c]!) : channels[c]![0]!;
    }
  }
  for (let pass = 0; pass < rim + 2; pass += 1) {
    for (let p = 0; p < inside.length; p += 1) {
      if (inside[p] !== 2) continue;
      const from = [p - 1, p + 1, p - width, p + width].find((q) => inside[q] === 1);
      if (from === undefined) continue;
      rgb.copyWithin(p * 3, from * 3, from * 3 + 3);
      inside[p] = 1;
    }
  }
  return trim({ width, height, rgb, solid: inside.map((value) => (value === 1 ? 1 : 0)) });
}

function trim(figure: { width: number; height: number; rgb: Uint8Array; solid: Uint8Array }): { width: number; height: number; rgb: Uint8Array; solid: Uint8Array } {
  let x0 = figure.width, y0 = figure.height, x1 = 0, y1 = 0;
  figure.solid.forEach((value, p) => {
    if (!value) return;
    const x = p % figure.width;
    const y = Math.floor(p / figure.width);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1);
  });
  const width = Math.max(0, x1 - x0);
  const height = Math.max(0, y1 - y0);
  const rgb = new Uint8Array(width * height * 3);
  const solid = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const from = (y + y0) * figure.width + x0;
    solid.set(figure.solid.subarray(from, from + width), y * width);
    rgb.set(figure.rgb.subarray(from * 3, (from + width) * 3), y * width * 3);
  }
  return { width, height, rgb, solid };
}

// ---- the figures of a sheet ----

interface Group extends Box { area: number; readonly parts: Component[] }

const join = (a: Group, b: Group): Group => ({
  x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1),
  area: a.area + b.area, parts: [...a.parts, ...b.parts],
});

/** Free space between two boxes; negative when they overlap on both axes. */
const gap = (a: Box, b: Box): number => Math.max(a.x0 - b.x1, b.x0 - a.x1, a.y0 - b.y1, b.y0 - a.y1);

/** Joins the parts of the picture to figures: overlapping and small parts to their neighbour, and down to `expected`. */
function groupFigures(parts: readonly Component[], expected: number | undefined): Group[] {
  const largest = Math.max(...parts.map((part) => part.pixels.length));
  let groups: Group[] = parts.filter((part) => part.pixels.length >= Math.max(6, largest * 0.002))
    .map((part) => ({ x0: part.x0, y0: part.y0, x1: part.x1, y1: part.y1, area: part.pixels.length, parts: [part] }));
  const merge = (i: number, j: number): void => {
    groups[i] = join(groups[i]!, groups[j]!);
    groups.splice(j, 1);
  };
  const closest = (filter: (a: Group, b: Group) => boolean): [number, number] | undefined => {
    let best: [number, number] | undefined;
    let bestGap = Infinity;
    for (let i = 0; i < groups.length; i += 1) {
      for (let j = i + 1; j < groups.length; j += 1) {
        const distance = gap(groups[i]!, groups[j]!);
        if (distance < bestGap && filter(groups[i]!, groups[j]!)) { bestGap = distance; best = [i, j]; }
      }
    }
    return best;
  };
  for (let pair = closest((a, b) => gap(a, b) < 0); pair; pair = closest((a, b) => gap(a, b) < 0)) merge(...pair);
  if (groups.length > 4 * MAX_FRAMES) fail(`The picture has ${groups.length} separate parts and no sprite figures. ${PLAIN_ADVICE}`);
  const extent = (group: Box): number => Math.max(group.x1 - group.x0, group.y1 - group.y0);
  const typical = (): number => Math.max(...groups.map(extent));
  // Small parts (a spark, a drop, a loose hand) belong to the figure next to them.
  for (;;) {
    const main = Math.max(...groups.map((group) => group.area));
    const reach = typical() * 0.25;
    const pair = closest((a, b) => Math.min(a.area, b.area) < main * 0.12 && gap(a, b) < reach);
    if (!pair || (expected !== undefined && groups.length <= expected)) break;
    merge(...pair);
  }
  if (expected !== undefined) {
    while (groups.length > expected) merge(...closest(() => true)!);
  }
  return groups;
}

/** Cuts the widest group at its thinnest column until there are `expected`. */
function splitTouching(groups: Group[], expected: number, solid: Uint8Array, width: number, height: number): Group[] {
  while (groups.length < expected) {
    const widest = [...groups].sort((a, b) => (b.x1 - b.x0) - (a.x1 - a.x0))[0]!;
    const across = widest.x1 - widest.x0;
    const columns = Math.max(2, Math.min(expected - groups.length + 1, Math.round(across / Math.max(1, widest.y1 - widest.y0))));
    let cut = 0, fewest = Infinity;
    for (let x = Math.round(widest.x0 + (across / columns) * 0.7); x < widest.x0 + (across / columns) * 1.3; x += 1) {
      let count = 0;
      for (let y = widest.y0; y < widest.y1; y += 1) count += solid[y * width + x]!;
      if (count < fewest) { fewest = count; cut = x; }
    }
    if (cut <= widest.x0 || cut >= widest.x1) break;
    const halves = [[widest.x0, cut], [cut, widest.x1]].map(([from, to]) => {
      const pixels = widest.parts.flatMap((part) => part.pixels.filter((p) => p % width >= from! && p % width < to!));
      let y0 = height, y1 = 0;
      for (const p of pixels) { const y = Math.floor(p / width); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
      return { x0: from!, x1: to!, y0, y1, area: pixels.length, parts: [{ pixels, x0: from!, x1: to!, y0, y1 }] };
    });
    groups.splice(groups.indexOf(widest), 1, ...halves);
  }
  return groups;
}

const overlap = (a: readonly Group[], b: readonly Group[]): boolean => a.some((p) => b.some((q) => p.x0 < q.x1 && q.x0 < p.x1));

/** Rows of the sheet from top to bottom, each from left to right. */
function readingOrder(groups: Group[]): Group[][] {
  const rows: Group[][] = [];
  for (const group of [...groups].sort((a, b) => (a.y0 + a.y1) - (b.y0 + b.y1))) {
    const row = rows[rows.length - 1];
    const middle = (group.y0 + group.y1) / 2;
    // A jumping figure is high above the others of its row and still overlaps them.
    if (row && (middle < Math.max(...row.map((g) => g.y1)) || group.y0 < Math.max(...row.map((g) => (g.y0 + g.y1) / 2)))) row.push(group);
    else rows.push([group]);
  }
  // Rows of a sheet have figures above one another; a figure that only stands higher (a jump) is in the same row.
  for (let i = rows.length - 1; i > 0; i -= 1) {
    if (!overlap(rows[i - 1]!, rows[i]!)) rows[i - 1]!.push(...rows.splice(i, 1)[0]!);
  }
  for (const row of rows) row.sort((a, b) => a.x0 - b.x0);
  return rows;
}

export interface Figures {
  readonly figures: Figure[];
  readonly pixelSize?: number;
  readonly warnings: string[];
}

/** Background removed, figures found and sampled: one colour for each drawn pixel. */
export function loadFigures(image: RgbaImage, expected?: number): Figures {
  const { width, height } = image;
  if (width < 8 || height < 8) fail(`The image is ${width} x ${height} pixels; there is no figure to cut out.`);
  if (expected !== undefined && (expected < 1 || expected > MAX_FRAMES)) {
    throw new ToolValidationError(`frames must be 1 to ${MAX_FRAMES}.`, { path: "$.frames" });
  }
  const { solid, warnings } = removeBackground(image);
  const parts = components(width, height, (p) => solid[p] === 1);
  if (!parts.some((part) => part.pixels.length >= 12)) fail(`No figure found: the whole picture is background. ${PLAIN_ADVICE}`);
  let groups = groupFigures(parts, expected);
  if (expected !== undefined && groups.length < expected) {
    const found = groups.length;
    groups = splitTouching(groups, expected, solid, width, height);
    if (groups.length !== expected) fail(`Found ${found} figure(s), not ${expected}. Check frames, or ask for more space between the figures.`);
    warnings.push(`Only ${found} separate figure(s) were found for ${expected} frames; touching figures were cut at the thinnest column. Check the preview.`);
  }
  if (groups.length > MAX_FRAMES) fail(`Found ${groups.length} figures; the limit is ${MAX_FRAMES}. ${PLAIN_ADVICE}`);
  if (groups.length === 1 && (groups[0]!.x1 - groups[0]!.x0) * (groups[0]!.y1 - groups[0]!.y0) > width * height * 0.97) {
    fail(`The picture is filled and has no background around a figure. ${PLAIN_ADVICE} For a full picture use render_bitmap.`);
  }
  const rows = readingOrder(groups);
  // Only the pixels of a group count inside its box, so a neighbour that reaches into it stays out.
  const own = rows.flat().map((group) => {
    const mask = new Uint8Array(width * height);
    for (const part of group.parts) for (const p of part.pixels) mask[p] = 1;
    return mask;
  });
  const pixelSize = findPixelSize(image, solid, rows.flat());
  let index = 0;
  const unit = pixelSize ?? 1;
  const figures = rows.flatMap((row) => {
    const ground = Math.max(...row.map((group) => group.y1));
    return row.map((group) => ({ ...sampleFigure(image, own[index++]!, group, pixelSize), lift: (ground - group.y1) / unit, size: 1, bottom: group.y1 / unit, canvas: `${width}x${height}` }));
  });
  if (figures.some((figure) => figure.width === 0)) fail(`A figure is too thin to sample. ${PLAIN_ADVICE}`);
  return { figures, ...(pixelSize ? { pixelSize } : {}), warnings };
}

/**
 * Figures of several images (or frames of a GIF) in order, as one animation. An image whose figures are a little larger
 * or smaller than those of the first is scaled to match; images of one size with one figure each share a ground line.
 */
export function loadAnimation(images: readonly RgbaImage[], expected?: number): Figures {
  if (images.length === 1) return loadFigures(images[0]!, expected);
  const loaded = images.map((image, i) => {
    try {
      return loadFigures(image);
    } catch (error) {
      return fail(`Image ${i + 1}: ${(error as Error).message}`);
    }
  });
  // Each note once, whatever the number of images that give it.
  const warnings = [...new Set(loaded.flatMap((entry) => entry.warnings))];
  const extent = (entry: Figures): number => median(entry.figures.map((figure) => Math.sqrt(figure.solid.reduce((a, b) => a + b, 0))));
  const reference = extent(loaded[0]!);
  const differing: number[] = [];
  loaded.forEach((entry, i) => {
    const factor = reference / extent(entry);
    // Small differences are the generator's; large ones are meant (an explosion grows).
    if (factor < 0.75 || factor > 1.33) differing.push(i + 1);
    else if (Math.abs(factor - 1) > 0.04) for (const figure of entry.figures) figure.size = factor;
  });
  if (differing.length) warnings.push(`The figures of image(s) ${differing.slice(0, 6).join(", ")} differ much in size from the first; their size is kept.`);
  const figures = loaded.flatMap((entry) => entry.figures);
  if (loaded.every((entry) => entry.figures.length === 1) && new Set(figures.map((figure) => figure.canvas)).size === 1) {
    const ground = Math.max(...figures.map((figure) => figure.bottom * figure.size));
    for (const figure of figures) figure.lift = ground / figure.size - figure.bottom;
  }
  if (figures.length > MAX_FRAMES) fail(`Found ${figures.length} figures; the limit is ${MAX_FRAMES}.`);
  if (expected !== undefined && figures.length !== expected) fail(`Found ${figures.length} figures in ${images.length} images, not ${expected}.`);
  const sizes = loaded.flatMap((entry) => (entry.pixelSize ? [entry.pixelSize] : []));
  return { figures, ...(sizes.length === loaded.length ? { pixelSize: median(sizes) } : {}), warnings };
}

/** One tile of a sheet as a box of the picture; it may reach past the figure it holds. */
export interface TileBoxes {
  readonly solid: Uint8Array;
  /** In reading order. */
  readonly boxes: ReadonlyArray<Readonly<Box>>;
  readonly columns: number;
  readonly rows: number;
  readonly pixelSize?: number;
  readonly warnings: readonly string[];
}

/**
 * The tiles of a sheet: separate squares on a plain background, as loadFigures finds figures, or a seamless sheet
 * without gaps, which `expected` cuts into equal squares.
 */
export function loadTiles(image: RgbaImage, expected?: number): TileBoxes {
  const { width, height } = image;
  if (width < 8 || height < 8) fail(`The image is ${width} x ${height} pixels; there are no tiles to cut out.`);
  if (expected !== undefined && (expected < 1 || expected > MAX_FRAMES)) {
    throw new ToolValidationError(`frames must be 1 to ${MAX_FRAMES}.`, { path: "$.frames" });
  }
  let solid: Uint8Array | undefined;
  let warnings: readonly string[] = [];
  let groups: Group[] = [];
  try {
    ({ solid, warnings } = removeBackground(image));
    const mask = solid;
    const parts = components(width, height, (p) => mask[p] === 1);
    if (parts.length) groups = groupFigures(parts, undefined);
  } catch (error) {
    // A seamless sheet has no background; its border is the tiles themselves.
    if (!(error instanceof ToolValidationError)) throw error;
  }
  let boxes: Box[];
  let columns: number;
  let rows: number;
  const largest = Math.max(0, ...groups.map((group) => (group.x1 - group.x0) * (group.y1 - group.y0)));
  // Tiles are squares of one size; anything much smaller is dirt of the background.
  const tiles = groups.filter((group) => (group.x1 - group.x0) * (group.y1 - group.y0) > largest * 0.25);
  if (tiles.length > 1) {
    if (expected !== undefined && tiles.length !== expected) fail(`Found ${tiles.length} tiles, not ${expected}. Check frames, or ask for wider gaps between the tiles.`);
    if (tiles.length > MAX_FRAMES) fail(`Found ${tiles.length} tiles; the limit is ${MAX_FRAMES}.`);
    const order = readingOrder(tiles);
    columns = Math.max(...order.map((row) => row.length));
    rows = order.length;
    const w = median(tiles.map((group) => group.x1 - group.x0));
    const h = median(tiles.map((group) => group.y1 - group.y0));
    // A tile with an open side (a ladder) keeps its place in a square of the common size.
    boxes = order.flat().map((group) => {
      const x0 = Math.round((group.x0 + group.x1 - w) / 2);
      const y0 = Math.round((group.y0 + group.y1 - h) / 2);
      return { x0, y0, x1: x0 + w, y1: y0 + h };
    });
  } else {
    const whole = tiles[0] && (tiles[0].x1 - tiles[0].x0) * (tiles[0].y1 - tiles[0].y0) < width * height * 0.97 ? tiles[0] : { x0: 0, y0: 0, x1: width, y1: height };
    if (whole.x1 === width && whole.y1 === height && whole.x0 === 0 && whole.y0 === 0) {
      solid = Uint8Array.from({ length: width * height }, (_, p) => (image.data[p * 4 + 3]! < 128 ? 0 : 1));
      warnings = [];
    }
    if (expected === undefined) fail("The tiles of this picture have no gaps between them: give frames, the number of tiles.");
    const w = whole.x1 - whole.x0;
    const h = whole.y1 - whole.y0;
    // The grid of `expected` cells that are closest to square.
    const skew = (c: number): number => Math.abs(Math.log((w / c) / (h / (expected! / c))));
    columns = Array.from({ length: expected! }, (_, i) => i + 1).filter((c) => expected! % c === 0).sort((a, b) => skew(a) - skew(b))[0]!;
    rows = expected! / columns;
    if (skew(columns) > 0.25) fail(`${expected} tiles do not divide a picture of ${w} x ${h} pixels into squares. Check frames.`);
    boxes = Array.from({ length: expected! }, (_, i) => ({
      x0: whole.x0 + Math.round(((i % columns) * w) / columns), x1: whole.x0 + Math.round((((i % columns) + 1) * w) / columns),
      y0: whole.y0 + Math.round((Math.floor(i / columns) * h) / rows), y1: whole.y0 + Math.round(((Math.floor(i / columns) + 1) * h) / rows),
    }));
  }
  const inside = boxes.map((box) => ({ x0: Math.max(0, box.x0), y0: Math.max(0, box.y0), x1: Math.min(width, box.x1), y1: Math.min(height, box.y1) }));
  const pixelSize = findPixelSize(image, solid!, inside);
  return { solid: solid!, boxes, columns, rows, ...(pixelSize ? { pixelSize } : {}), warnings };
}

// ---- colours ----

export type Lab = readonly [number, number, number];

const LINEAR = Float64Array.from({ length: 256 }, (_, v) => (v <= 10 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));

export function lab(r: number, g: number, b: number): Lab {
  const out = new Float64Array(3);
  toOklab(LINEAR[Math.round(r)]!, LINEAR[Math.round(g)]!, LINEAR[Math.round(b)]!, out, 0);
  return [out[0]!, out[1]!, out[2]!];
}

export const PALETTE_LAB = VIC_PALETTE.map(([r, g, b]) => lab(r, g, b));

/** Hue counts most, then saturation, then lightness: a red stays red and a saturated colour does not turn grey. */
const difference = (a: Lab, b: Lab): number => {
  const saturation = (Math.hypot(a[1], a[2]) - Math.hypot(b[1], b[2])) ** 2;
  const hue = Math.max(0, (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 - saturation);
  return 0.7 * (a[0] - b[0]) ** 2 + 2 * saturation + 4 * hue;
};

/** Outline and pupil are black: very dark colours, and dark ones without much hue (a dark red stays red). */
const isBlack = (color: Lab): boolean => color[0] < 0.22 || (color[0] < 0.32 && Math.hypot(color[1], color[2]) < 0.1) || (color[0] < 0.36 && Math.hypot(color[1], color[2]) < 0.13 && color[2] < 0);


function nearestColor(color: Lab): number {
  if (isBlack(color)) return 0;
  let best = 0;
  for (let i = 1; i < 16; i += 1) if (difference(color, PALETTE_LAB[i]!) < difference(color, PALETTE_LAB[best]!)) best = i;
  return best;
}

/** Twelve or fewer main colours of a picture, and which of them a colour belongs to. */
export function groupColors(sample: readonly Lab[]): { centres: Lab[]; closest: (color: Lab) => number } {
  // Farthest-point start, then k-means: deterministic.
  const centres: Lab[] = [sample[0]!];
  const nearest = sample.map((color) => difference(color, centres[0]!));
  while (centres.length < 12) {
    let far = 0;
    for (let i = 1; i < sample.length; i += 1) if (nearest[i]! > nearest[far]!) far = i;
    if (nearest[far]! < 0.002) break;
    centres.push(sample[far]!);
    sample.forEach((color, i) => { nearest[i] = Math.min(nearest[i]!, difference(color, sample[far]!)); });
  }
  const closest = (color: Lab): number => {
    let best = 0;
    for (let i = 1; i < centres.length; i += 1) if (difference(color, centres[i]!) < difference(color, centres[best]!)) best = i;
    return best;
  };
  for (let round = 0; round < 6; round += 1) {
    const sums = centres.map(() => [0, 0, 0, 0]);
    for (const color of sample) {
      const sum = sums[closest(color)]!;
      sum[0]! += color[0]; sum[1]! += color[1]; sum[2]! += color[2]; sum[3]! += 1;
    }
    sums.forEach((sum, i) => { if (sum[3]) centres[i] = [sum[0]! / sum[3]!, sum[1]! / sum[3]!, sum[2]! / sum[3]!]; });
  }
  return { centres, closest };
}

/**
 * The C64 colour of every unit of every figure. The colours of the sheet are grouped first, so that a colour which
 * varies a little between frames or within a surface becomes the same C64 colour everywhere.
 */
export function drawnColors(figures: readonly Figure[]): Int8Array[] {
  const labs = figures.map((figure) => Array.from(figure.solid, (solid, p) => (solid ? lab(figure.rgb[p * 3]!, figure.rgb[p * 3 + 1]!, figure.rgb[p * 3 + 2]!) : undefined)));
  const all = labs.flat().filter((color): color is Lab => color !== undefined);
  const step = Math.max(1, Math.floor(all.length / 20_000));
  const sample = all.filter((_, i) => i % step === 0);
  const { centres, closest } = groupColors(sample);
  const colors = centres.map(nearestColor);
  return labs.map((figure) => Int8Array.from(figure, (color) => (color === undefined ? TRANSPARENT : colors[closest(color)]!)));
}

// ---- reduction to the sprite ----

interface Indexed { readonly width: number; readonly height: number; readonly pixels: Int8Array }

/**
 * Reduces a figure to width x height target pixels of `stepX` x `stepY` units, starting at the unit (left, top). A
 * target pixel takes the colour that covers most of it; dark lines weigh more, so that outlines survive.
 */
function reduce(source: Indexed, width: number, height: number, left: number, top: number, stepX: number, stepY: number, skip = -2): Int8Array {
  const out = new Int8Array(width * height).fill(TRANSPARENT);
  const weights = new Float64Array(16);
  for (let ty = 0; ty < height; ty += 1) {
    const ya = top + ty * stepY;
    const yb = ya + stepY;
    for (let tx = 0; tx < width; tx += 1) {
      const xa = left + tx * stepX;
      const xb = xa + stepX;
      weights.fill(0);
      let covered = 0;
      for (let y = Math.max(0, Math.floor(ya)); y < Math.min(source.height, Math.ceil(yb)); y += 1) {
        const h = Math.min(yb, y + 1) - Math.max(ya, y);
        for (let x = Math.max(0, Math.floor(xa)); x < Math.min(source.width, Math.ceil(xb)); x += 1) {
          const color = source.pixels[y * source.width + x]!;
          if (color === TRANSPARENT || color === skip) continue;
          const area = h * (Math.min(xb, x + 1) - Math.max(xa, x));
          covered += area;
          weights[color]! += area * (color === 0 ? 1.8 : 1);
        }
      }
      if (covered < stepX * stepY * 0.45) continue;
      let best = 0;
      for (let c = 1; c < 16; c += 1) if (weights[c]! > weights[best]!) best = c;
      out[ty * width + tx] = best;
    }
  }
  return out;
}

/** Small black or white areas inside the figure (pupil, glint): each keeps at least the target pixel at its centre. */
function keepDetails(source: Indexed, target: Int8Array, width: number, height: number, left: number, top: number, stepX: number, stepY: number, colors: readonly number[]): void {
  const limit = source.pixels.reduce((sum, color) => sum + (color === TRANSPARENT ? 0 : 1), 0) * 0.04;
  for (const color of colors) {
    for (const part of components(source.width, source.height, (p) => source.pixels[p] === color)) {
      if (part.pixels.length < 2 || part.pixels.length > limit) continue;
      const w = part.x1 - part.x0;
      const h = part.y1 - part.y0;
      if (Math.max(w, h) > 2.5 * Math.min(w, h) || part.pixels.length < w * h * 0.5) continue;
      const x = Math.floor(((part.x0 + part.x1) / 2 - left) / stepX);
      const y = Math.floor(((part.y0 + part.y1) / 2 - top) / stepY);
      if (x >= 0 && y >= 0 && x < width && y < height) target[y * width + x] = color;
    }
  }
}

/** Black, white and the three greys. */
const GREYS: readonly number[] = [0, 1, 11, 12, 15];

/** How much is lost when colour `from` is shown as `to`: losing the hue altogether is worse than a wrong shade of it. */
const swap = (from: number, to: number): number =>
  difference(PALETTE_LAB[from]!, PALETTE_LAB[to]!) + (!GREYS.includes(from) && GREYS.includes(to) ? 0.06 : 0);

/** The `count` colours that change the picture least. Small areas count for more than their size: eyes, a plume, a belt. */
function choosePalette(histogram: readonly number[], count: number): number[] {
  const present = histogram.flatMap((n, color) => (n ? [color] : []));
  if (present.length <= count) return present;
  // A plume or a flame is small beside the greys of armour or metal: the main hue keeps a place.
  const total = histogram.reduce((a, b) => a + b, 0);
  const hue = present.filter((color) => !GREYS.includes(color) && histogram[color]! > total * 0.025).sort((a, b) => histogram[b]! - histogram[a]!)[0];
  let best: number[] = [];
  let bestCost = Infinity;
  const search = (from: number, chosen: number[]): void => {
    if (chosen.length === count) {
      let cost = 0;
      for (const color of present) {
        cost += histogram[color]! ** 0.6 * (color === 0 || color === 1 ? 1.5 : 1) * Math.min(...chosen.map((c) => difference(PALETTE_LAB[color]!, PALETTE_LAB[c]!)));
      }
      if (cost < bestCost) { bestCost = cost; best = [...chosen]; }
      return;
    }
    for (let i = from; i < present.length; i += 1) search(i + 1, [...chosen, present[i]!]);
  };
  search(0, []);
  if (hue !== undefined && best.every((color) => GREYS.includes(color))) {
    // It takes the place of the grey that another grey replaces best.
    const out = [...best].sort((a, b) => histogram[a]! - histogram[b]!).find((color) => color !== 1) ?? best[0]!;
    return best.map((color) => (color === out ? hue : color));
  }
  return best;
}

const recolor = (pixels: Int8Array, palette: readonly number[]): Int8Array => pixels.map((color) => {
  if (color === TRANSPARENT || palette.includes(color)) return color;
  return [...palette].sort((a, b) => swap(color, a) - swap(color, b))[0]!;
});

const FITS: ReadonlyArray<{ fit: Exclude<SpriteFit, "auto">; across: number; down: number }> = [
  { fit: "1x1", across: 1, down: 1 }, { fit: "2x1", across: 2, down: 1 }, { fit: "1x2", across: 1, down: 2 }, { fit: "2x2", across: 2, down: 2 },
];

/** The whole conversion, up to the sheet that convertSprites reads. */
export function generatedSheet(sources: RgbaImage | readonly RgbaImage[], options: GeneratedSheetOptions = {}): GeneratedSheet {
  const all = loadAnimation(Array.isArray(sources) ? sources : [sources as RgbaImage], options.frames);
  const { pixelSize, warnings } = all;
  let figures = all.figures;
  if (options.count !== undefined) {
    if (options.count < 1 || options.count > figures.length) {
      throw new ToolValidationError(`count must be 1 to ${figures.length}, the number of figures found.`, { path: "$.count" });
    }
    figures = Array.from({ length: options.count }, (_, i) => figures[Math.floor((i * figures.length) / options.count!)]!);
  }
  const colors = drawnColors(figures);
  const wide = Math.round(Math.max(...figures.map((figure) => figure.width * figure.size)));
  const tall = Math.round(Math.max(...figures.map((figure) => figure.height * figure.size)));
  const raised = Math.round(Math.max(...figures.map((figure) => (figure.height + figure.lift) * figure.size)));
  // Drawn pixels are never enlarged; a smooth picture has no size of its own and fills the sprites.
  const scaleFor = (across: number, down: number, height: number): number =>
    Math.min(pixelSize ? 1 : Infinity, (24 * across) / wide, (21 * down) / height);

  // The smallest layout that keeps nearly all of the detail that the largest one could show.
  const wanted = options.fit && options.fit !== "auto" ? FITS.find((entry) => entry.fit === options.fit)! : undefined;
  const largest = scaleFor(2, 2, tall);
  const layout = wanted ?? FITS.find((entry) => scaleFor(entry.across, entry.down, tall) >= largest * (pixelSize ? 0.85 : 0.9))!;
  const feet = scaleFor(layout.across, layout.down, tall);
  const keep = options.movement === "keep" || (options.movement === undefined && scaleFor(layout.across, layout.down, raised) >= feet * 0.999);
  let scale = keep ? scaleFor(layout.across, layout.down, raised) : feet;
  // A figure that is a few drawn pixels too large still shows better 1:1 than resampled, but it must fit.
  if (pixelSize && scale > 0.97) scale = 1;
  const cellWidth = 24 * layout.across;
  const cellHeight = 21 * layout.down;

  const histogram = new Array<number>(16).fill(0);
  for (const figure of colors) for (const color of figure) if (color !== TRANSPARENT) histogram[color]! += 1;
  const total = histogram.reduce((a, b) => a + b, 0);
  const fills = histogram.filter((n, color) => color !== 0 && n > total * 0.04).length;
  const perFrame = layout.across * layout.down;
  let mode: SpriteMode;
  let overlay: boolean;
  let why: string;
  if (options.mode !== undefined || options.overlay !== undefined) {
    overlay = options.overlay === true;
    mode = options.mode ?? (overlay ? "multicolor" : "hires");
    why = "as asked";
  } else if (fills <= 1 && histogram[0]! < total * 0.5) {
    [mode, overlay, why] = ["hires", false, "one main colour"];
  } else if (histogram[0]! > total * 0.08 && fills >= 2 && perFrame <= 2) {
    [mode, overlay, why] = ["multicolor", true, "dark outline and several colours"];
  } else {
    [mode, overlay, why] = ["multicolor", false, perFrame > 2 ? "several colours; an outline layer would need all 8 sprites" : "several colours"];
  }
  if (overlay && mode !== "multicolor") mode = "multicolor";

  const multicolor = mode === "multicolor";
  const lowRes = multicolor ? cellWidth / 2 : cellWidth;
  const reduced = colors.map((pixels, i) => {
    const source = figures[i]!;
    const figure = { width: source.width, height: source.height, pixels };
    const own = scale * source.size;
    // Figures stand on the bottom row, in the middle of the cell; at 1:1 the drawn pixels keep their own edges.
    let left = figure.width / 2 - cellWidth / 2 / own;
    let top = figure.height + (keep ? source.lift : 0) - cellHeight / own;
    if (own === 1) [left, top] = [Math.round(left), Math.round(top)];
    const lowStep = (multicolor ? 2 : 1) / own;
    const fill = reduce(figure, lowRes, cellHeight, left, top, lowStep, 1 / own, overlay ? 0 : -2);
    keepDetails(figure, fill, lowRes, cellHeight, left, top, lowStep, 1 / own, overlay ? [1] : [0, 1]);
    let outline: Int8Array | undefined;
    if (overlay || !multicolor) {
      outline = reduce(figure, cellWidth, cellHeight, left, top, 1 / own, 1 / own);
      keepDetails(figure, outline, cellWidth, cellHeight, left, top, 1 / own, 1 / own, [0, 1]);
    }
    return { fill, outline };
  });

  const count = (pick: (entry: (typeof reduced)[number]) => Int8Array): number[] => {
    const out = new Array<number>(16).fill(0);
    for (const entry of reduced) for (const color of pick(entry)) if (color !== TRANSPARENT) out[color]! += 1;
    return out;
  };
  let image: Int8Array[];
  if (!multicolor) {
    const used = count((entry) => entry.outline!);
    const ink = used.map((n, color) => ({ n, color })).filter((entry) => entry.color !== 0).sort((a, b) => b.n - a.n)[0];
    const color = ink?.n ? ink.color : used[0] ? 0 : 1;
    // One colour: dark lines inside the figure become gaps, which keeps eyes and limbs apart.
    const gaps = used[0]! < used.reduce((a, b) => a + b, 0) * 0.35;
    image = reduced.map(({ outline }) => outline!.map((pixel, p) => {
      if (pixel === TRANSPARENT) return TRANSPARENT;
      const inner = p % cellWidth > 0 && p % cellWidth < cellWidth - 1 && [p - 1, p + 1, p - cellWidth, p + cellWidth].every((q) => (outline![q] ?? TRANSPARENT) !== TRANSPARENT);
      return pixel === 0 && gaps && inner ? TRANSPARENT : color;
    }));
  } else {
    const palette = choosePalette(count((entry) => entry.fill), 3);
    image = reduced.map(({ fill, outline }) => {
      const mapped = recolor(fill, palette);
      const wideFill = new Int8Array(cellWidth * cellHeight);
      for (let p = 0; p < wideFill.length; p += 1) {
        const y = Math.floor(p / cellWidth);
        wideFill[p] = outline && outline[p] === 0 ? 0 : mapped[y * lowRes + ((p % cellWidth) >> 1)]!;
      }
      return wideFill;
    });
  }

  let cells = image;
  let order = figures.map((_, i) => i);
  if (options.once) {
    cells = [];
    order = image.map((cell) => {
      const known = cells.findIndex((other) => cell.reduce((n, color, p) => n + (color === other[p] ? 0 : 1), 0) <= 2);
      return known >= 0 ? known : cells.push(cell) - 1;
    });
  }
  const sheet = new Int8Array(cellWidth * cells.length * cellHeight).fill(TRANSPARENT);
  cells.forEach((cell, i) => {
    for (let y = 0; y < cellHeight; y += 1) sheet.set(cell.subarray(y * cellWidth, (y + 1) * cellWidth), y * cellWidth * cells.length + i * cellWidth);
  });
  const lift = figures.map((figure) => Math.round(figure.lift * figure.size * scale));
  if (scale < 0.6 && pixelSize) warnings.push(`The figures are ${wide} x ${tall} drawn pixels and were reduced to ${Math.round(scale * 100)} %: fine detail is lost. Use fit "2x2" or ask for a smaller drawing.`);
  return {
    image: { width: cellWidth * cells.length, height: cellHeight, pixels: sheet },
    order,
    mode, overlay, cellWidth, cellHeight,
    ...(pixelSize ? { pixelSize } : {}),
    scale: Math.round(scale * 1000) / 1000,
    ...(!keep && lift.some((rows) => rows > 0) ? { lift } : {}),
    choice: `${layout.fit} ${overlay ? "outline over multicolor" : mode}: figures ${wide} x ${tall} at ${Math.round(scale * 100)} %, ${wanted ? "fit as asked" : "smallest that holds them"}; ${why}`,
    warnings,
  };
}

/** The heights of the pictures for the program that moves the sprites. */
export function liftInclude(name: string, lift: readonly number[]): string {
  return `; Rows each picture is drawn above the ground: subtract from the sprite Y position.\n${name}_lift:\n${byteLines(lift, 16).join("\n")}\n`;
}

/**
 * The height for every video frame of one cycle, between the pictures' own heights: the movement is smooth while the
 * pose changes more slowly. `frames` are the video frames of each step. Undefined when one byte cannot index the cycle.
 */
export function pathInclude(name: string, lift: readonly number[], frames: readonly number[]): string | undefined {
  const total = frames.reduce((a, b) => a + b, 0);
  if (total > 256) return undefined;
  const path = frames.flatMap((hold, i) => Array.from({ length: hold }, (_, t) => Math.round(lift[i]! + ((lift[(i + 1) % lift.length]! - lift[i]!) * t) / hold)));
  return `; Height for each video frame of one cycle (PAL), between the pictures: count 0 to ${name}_path_len - 1.\n${name}_path_len = ${total & 0xff || 256}\n${name}_path:\n${byteLines(path, 16).join("\n")}\n`;
}

/** Every picture of an animated GIF as RGBA, composed as a viewer shows them. */
export async function gifPictures(bytes: Uint8Array): Promise<RgbaImage[]> {
  const { GifReader } = await import("omggif");
  const reader = new GifReader(bytes);
  const { width, height } = reader;
  const count = reader.numFrames();
  if (width * height > 1 << 22 || count > MAX_FRAMES) fail(`The GIF has ${count} pictures of ${width} x ${height}; the limit is ${MAX_FRAMES} pictures.`);
  let canvas = new Uint8Array(width * height * 4);
  return Array.from({ length: count }, (_, i) => {
    const info = reader.frameInfo(i);
    const before = info.disposal === 3 ? canvas.slice() : undefined;
    reader.decodeAndBlitFrameRGBA(i, canvas);
    const shown = { width, height, data: canvas.slice() };
    if (info.disposal === 2) for (let y = info.y; y < info.y + info.height; y += 1) canvas.fill(0, (y * width + info.x) * 4, (y * width + info.x + info.width) * 4);
    if (before) canvas = before;
    return shown;
  });
}

// ---- the arguments of convert_sprites ----

export interface GeneratedArgs {
  readonly inputPath?: string;
  readonly inputPaths?: readonly string[];
  readonly fit?: string;
  readonly frames?: number;
  readonly count?: number;
  readonly movement?: string;
  /** The words of a sequence, as after "anim name:" in pixel text: "1-8 @10fps pingpong". */
  readonly anim?: string;
  readonly mode?: string;
  readonly overlay?: boolean;
  readonly cellWidth?: number;
  readonly cellHeight?: number;
  readonly svg?: string;
  readonly pixels?: string;
}

const PICTURE_FILE = /\.(png|gif|bmp|jpe?g)$/i;

/** The folder check does not read, so it resolves as a target: a read accepts regular files only. */
const folderPath = (input: string): string => resolveHostPath(input, { purpose: "write" });

function isFolder(input: string): boolean {
  try {
    return fs.statSync(folderPath(input)).isDirectory();
  } catch {
    return false;
  }
}

/** True when convert_sprites is to read pictures of an image generator and not a sheet of cells. */
export function wantsGenerated(args: GeneratedArgs): boolean {
  // With an svg, anim is the picture rate of its own movement.
  const played = args.inputPath !== undefined && !/\.(svg|txt)$/i.test(args.inputPath) ? args.anim : undefined;
  return [args.fit, args.frames, args.count, args.movement, played, args.inputPaths].some((value) => value !== undefined)
    || (args.inputPath !== undefined && isFolder(args.inputPath));
}

export async function readPictures(paths: readonly string[]): Promise<{ images: RgbaImage[]; files: string[] }> {
  const images: RgbaImage[] = [];
  const files: string[] = [];
  for (const input of paths) {
    let names = [input];
    if (isFolder(input)) {
      const folder = folderPath(input);
      names = fs.readdirSync(folder).filter((name) => PICTURE_FILE.test(name))
        .sort((a, b) => a.localeCompare(b, "en", { numeric: true })).map((name) => path.join(folder, name));
      if (!names.length) fail(`${folder} has no PNG, GIF, BMP or JPEG files.`);
    }
    for (const file of names) {
      if (files.push(file) > MAX_FRAMES) fail(`More than ${MAX_FRAMES} picture files.`);
      const bytes = await readHostFile(file, { maxBytes: MAX_ASSET_FILE_BYTES });
      if (bytes.subarray(0, 4).toString("latin1") === "GIF8") {
        images.push(...await gifPictures(bytes));
      } else {
        if (bytes.subarray(1, 4).toString("latin1") === "PNG" && bytes.includes("acTL")) {
          fail(`${path.basename(file)} is an animated PNG; only GIF animations are read. Give the pictures as files or as a GIF.`);
        }
        images.push(await loadRgbaImage(file));
      }
    }
  }
  return { images, files };
}

export interface GeneratedInput {
  /** The sheet for convertSprites, with its sequences. */
  readonly image: IndexedImage & { readonly colors: { readonly warnings: readonly string[] }; readonly animations: readonly Sequence[] };
  readonly args: { readonly mode: SpriteMode; readonly overlay: boolean; readonly cellWidth: number; readonly cellHeight: number };
  /** The files read, which the output must not replace. */
  readonly inputs: readonly string[];
  readonly report: Record<string, unknown>;
  /** Tables of heights to append to the assembler include. */
  include(name: string): string;
}

export async function loadGenerated(args: GeneratedArgs): Promise<GeneratedInput> {
  const given = args.inputPaths ?? (args.inputPath !== undefined ? [args.inputPath] : []);
  if (!given.length || args.svg !== undefined || args.pixels !== undefined || (args.inputPaths && args.inputPath !== undefined)) {
    throw new ToolValidationError("Give the picture as inputPath (a file or a folder) or as inputPaths (files in order), not as svg or pixels.", { path: "$.inputPath" });
  }
  if (args.cellWidth !== undefined || args.cellHeight !== undefined) {
    throw new ToolValidationError("Pictures of an image generator have no cells: use fit instead of cellWidth and cellHeight.", { path: "$.fit" });
  }
  let sequence: ReturnType<typeof parseSequence> | undefined;
  if (args.anim !== undefined) {
    try {
      sequence = parseSequence(args.anim.trim().split(/[\s,]+/).filter(Boolean));
    } catch (error) {
      throw new ToolValidationError(`anim: ${(error as Error).message}`, { path: "$.anim" });
    }
  }
  const { images, files } = await readPictures(given);
  const animated = sequence !== undefined || args.count !== undefined;
  const sheet = generatedSheet(images, {
    fit: args.fit as SpriteFit | undefined, frames: args.frames, count: args.count, once: animated,
    movement: args.movement as GeneratedSheetOptions["movement"], mode: args.mode as SpriteMode | undefined, overlay: args.overlay,
  });
  const pictures = sheet.order.length;
  let animations: Sequence[] = [];
  let shownPictures: number[] = [];
  if (animated) {
    shownPictures = (sequence?.refs.length ? sequence.refs : sheet.order.map((_, i) => String(i + 1))).map((ref) => {
      const number = Number(ref);
      if (!(Number.isInteger(number) && number >= 1 && number <= pictures)) {
        throw new ToolValidationError(`anim: "${ref}" is not a picture number from 1 to ${pictures}.`, { path: "$.anim" });
      }
      return number - 1;
    });
    animations = [{ name: "all", frames: shownPictures.map((i) => sheet.order[i]!), timing: sequence?.timing ?? DEFAULT_TIMING, mode: sequence?.mode ?? "loop" }];
  }
  const stored = sheet.image.width / sheet.cellWidth;
  return {
    image: { ...sheet.image, colors: { warnings: [] }, animations },
    args: { mode: sheet.mode, overlay: sheet.overlay, cellWidth: sheet.cellWidth, cellHeight: sheet.cellHeight },
    inputs: files,
    report: {
      layout: sheet.choice,
      ...(sheet.pixelSize ? { pixelSize: sheet.pixelSize } : {}),
      ...(stored < pictures ? { pictures, stored, storedAs: sheet.order.map((i) => i + 1) } : {}),
      ...(sheet.lift ? { lift: sheet.lift } : {}),
      ...(sheet.warnings.length ? { notes: sheet.warnings } : {}),
    },
    include(name) {
      if (!sheet.lift) return "";
      const lift = sheet.lift;
      let text = liftInclude(name, lift);
      if (animations.length) {
        const steps = stepsOf({ frames: shownPictures, mode: animations[0]!.mode });
        text += pathInclude(name, steps.map((i) => lift[i]!), durations(animations[0]!.timing, PAL_HZ, steps.length)) ?? "";
      }
      return text;
    },
  };
}
