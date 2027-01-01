// Named pictures as C64 pixels. A picture comes as many samples for each pixel, in flat colours; it gets the few colours
// that a sprite or character can show, and every pixel is then decided from its samples: thin parts stay in one piece,
// small parts of high contrast (eyes, windows) keep a pixel, and single pixels that belong to nothing go.
import { VIC_PALETTE } from "../vicBitmap.js";
import { toOklab } from "../vicConvert.js";
import { TRANSPARENT, luminance } from "./model.js";

export interface Samples { readonly width: number; readonly height: number; readonly data: Uint8Array }

export interface ReduceOptions {
  /** The cell in pixels, and the samples of a pixel in each direction. */
  readonly width: number;
  readonly height: number;
  readonly samples: number;
  /** One ink, three colours in double-width pixels, or those three with an outline in single pixels. */
  readonly kind: "hires" | "multicolor" | "outlined";
  /** Pictures of one group keep their colours: the steps of a movement. Default: each on its own. */
  readonly groupOf?: (index: number) => number;
  /** The two colours that all pictures share, when they are given. */
  readonly shared?: readonly [number, number];
  /** Colours that the third colour may have: 0 to 7 in characters. */
  readonly ownColors?: number;
  /** The background, when it is known: the picture then avoids it at its edge. */
  readonly paper?: number;
  /** Tiles that are drawn pixel by pixel in colours of the C64: they only take part in the choice of the colours. */
  readonly exact?: ReadonlyArray<{ readonly pixels: Int8Array; readonly group: number }>;
  /** Centred pictures that are their own mirror image stay so; off where several things stand in one picture. */
  readonly symmetric?: boolean;
  /** Drawings that are moved by their samples: parts of up to a whole pixel count as thin, or a leg between two columns is lost, and a hole is not mirrored, or it cuts a leg off. */
  readonly moved?: (index: number) => boolean;
  /** Named pictures as sprites: each source colour gets the C64 colour that people expect of the thing, and not the nearest one. */
  readonly expected?: boolean;
  /** Multicolor pictures that get a black line around them; black is then one of the two shared colours. */
  readonly inked?: (index: number) => boolean;
  /** Pictures whose light and shadow were added, which need no lines between them. */
  readonly flat?: (index: number) => boolean;
}

type Lab = readonly [number, number, number];
const LAB_CACHE = new Map<number, Lab>();
const linear = (value: number): number => { const v = value / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
export function labOf(r: number, g: number, b: number): Lab {
  const key = (r << 16) | (g << 8) | b;
  let lab = LAB_CACHE.get(key);
  if (!lab) {
    const out = new Float64Array(3);
    toOklab(linear(r), linear(g), linear(b), out, 0);
    LAB_CACHE.set(key, lab = [out[0]!, out[1]!, out[2]!]);
    if (LAB_CACHE.size > 50_000) LAB_CACHE.clear();
  }
  return lab;
}
const PALETTE_LAB: readonly Lab[] = VIC_PALETTE.map(([r, g, b]) => labOf(r, g, b));

/** Squared distance; the hue counts more than in plain OKLab, because a wrong hue names another thing. */
function distance(a: Lab, b: Lab): number {
  return (a[0] - b[0]) ** 2 + 3.2 * ((a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
}

/** How far a C64 colour is from a colour of the picture. The colours of the C64 are paler, so the hue and the lightness decide, and grey stands for a real colour only at a price. */
function mismatch(source: Lab, color: number): number {
  const shown = PALETTE_LAB[color]!;
  // Near black no colour is seen, and cream is nearly white.
  const pale = 0.68 * Math.min(1, source[0] / 0.42);
  const from = pale * Math.hypot(source[1], source[2]), to = Math.hypot(shown[1], shown[2]);
  const turn = 2 * (from * to - pale * (source[1] * shown[1] + source[2] * shown[2]));
  return (source[0] - shown[0]) ** 2 + 1.5 * (from - to) ** 2 + 5 * turn + (from > 0.035 && to < 0.02 ? (source[0] > 0.87 ? 0.015 : 0.075) : 0) + (from < 0.03 && to > 0.04 ? 0.05 : 0);
}

/** What each C64 colour stands for in a picture, as lightness, chroma and hue: orange fur is orange (8), not the light red that is nearest to it, and cream is white. */
const MEANINGS: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>> = [
  [[0, 0, 0], [0.22, 0, 0]],
  [[1, 0, 0], [0.93, 0, 0], [0.95, 0.05, 85], [0.91, 0.07, 78]],
  [[0.43, 0.11, 19], [0.55, 0.2, 27], [0.65, 0.24, 27], [0.6, 0.22, 15]],
  [[0.79, 0.09, 190], [0.8, 0.13, 215], [0.72, 0.15, 232], [0.88, 0.07, 210]],
  [[0.5, 0.16, 324], [0.4, 0.1, 314], [0.55, 0.2, 305], [0.65, 0.2, 320]],
  [[0.67, 0.16, 142], [0.5, 0.13, 144], [0.74, 0.2, 150], [0.64, 0.17, 130]],
  [[0.38, 0.17, 275], [0.5, 0.2, 260], [0.35, 0.08, 265]],
  [[0.93, 0.15, 111], [0.9, 0.16, 95], [0.84, 0.17, 82], [0.8, 0.165, 72], [0.9, 0.12, 90]],
  [[0.5, 0.1, 51], [0.58, 0.1, 42], [0.68, 0.18, 44], [0.74, 0.18, 55], [0.68, 0.12, 62], [0.79, 0.12, 66]],
  [[0.37, 0.08, 77], [0.42, 0.055, 47], [0.48, 0.08, 50], [0.3, 0.05, 40]],
  [[0.63, 0.11, 17], [0.76, 0.145, 21], [0.76, 0.1, 33], [0.85, 0.08, 36], [0.86, 0.075, 55], [0.78, 0.16, 355]],
  [[0.41, 0, 0], [0.33, 0, 0], [0.46, 0.03, 285], [0.3, 0.06, 320]],
  [[0.58, 0, 0], [0.62, 0.03, 100], [0.55, 0.04, 240]],
  [[0.92, 0.15, 142], [0.87, 0.2, 128], [0.8, 0.21, 133], [0.88, 0.1, 150]],
  [[0.6, 0.185, 280], [0.62, 0.19, 255], [0.75, 0.1, 265], [0.68, 0.17, 290]],
  [[0.76, 0, 0], [0.85, 0.02, 285], [0.7, 0.03, 250], [0.83, 0, 0]],
];
const MEANING_LAB: ReadonlyArray<readonly Lab[]> = MEANINGS.map((list) => list.map(([l, c, h]) => [l, c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)] as const));
/** Beyond this distance in hue the colour is another one to the eye: a red apple is not orange, and a grey muzzle is not brown. */
const OTHER_HUE = 0.01;
function meant(source: Lab, color: number): number {
  let least = Infinity;
  for (const lab of MEANING_LAB[color]!) {
    const hue = 4 * ((source[1] - lab[1]) ** 2 + (source[2] - lab[2]) ** 2);
    least = Math.min(least, (source[0] - lab[0]) ** 2 + Math.min(0.06, hue) + Math.min(0.15, 6 * Math.max(0, hue - OTHER_HUE)));
  }
  return least;
}

interface Area { readonly lab: Lab; readonly rgb: number; weight: number; edge: number }
/** The flat colours of a picture, their shares, and how much they touch each other and the outside. */
interface Shares { readonly areas: Area[]; readonly touch: Float64Array }

/** A colour of the C64 stays what it is. */
const PALETTE_RGB: readonly number[] = VIC_PALETTE.map(([r, g, b]) => (r << 16) | (g << 8) | b);
const mismatchOf = (area: Area, color: number, expected = false): number => (area.rgb === PALETTE_RGB[color] ? 0 : (expected ? meant : mismatch)(area.lab, color));

const MAX_AREAS = 24;

function sharesOf(pictures: readonly Samples[]): Shares {
  const counts = new Map<number, number>();
  const keyOf = (data: Uint8Array, p: number): number => (data[p * 4 + 3]! < 128 ? -1 : (data[p * 4]! << 16) | (data[p * 4 + 1]! << 8) | data[p * 4 + 2]!);
  for (const { data } of pictures) for (let p = 0; p < data.length / 4; p += 1) { const key = keyOf(data, p); if (key >= 0) counts.set(key, (counts.get(key) ?? 0) + 1); }
  const ranked = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const areas: Area[] = ranked.slice(0, MAX_AREAS).map(([rgb]) => ({ rgb, lab: labOf(rgb >> 16, (rgb >> 8) & 255, rgb & 255), weight: 0, edge: 0 }));
  const index = new Map<number, number>([[-1, -1]]);
  for (const [rgb] of ranked) index.set(rgb, nearest(areas, labOf(rgb >> 16, (rgb >> 8) & 255, rgb & 255)));
  const touch = new Float64Array(areas.length * areas.length);
  let total = 0, edges = 0;
  for (const { width, height, data } of pictures) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const here = index.get(keyOf(data, y * width + x))!;
        if (here >= 0) { areas[here]!.weight += 1; total += 1; }
        for (const [nx, ny] of [[x + 1, y], [x, y + 1]] as const) {
          const there = nx < width && ny < height ? index.get(keyOf(data, ny * width + nx))! : -1;
          if (here === there) continue;
          edges += 1;
          if (here < 0) areas[there]!.edge += 1;
          else if (there < 0) areas[here]!.edge += 1;
          else { touch[here * areas.length + there]! += 1; touch[there * areas.length + here]! += 1; }
        }
      }
    }
  }
  for (const area of areas) { area.weight /= Math.max(1, total); area.edge /= Math.max(1, edges); }
  for (let i = 0; i < touch.length; i += 1) touch[i]! /= Math.max(1, edges);
  return { areas, touch };
}

function nearest(areas: readonly Area[], lab: Lab): number {
  let best = 0;
  for (let i = 1; i < areas.length; i += 1) if (distance(areas[i]!.lab, lab) < distance(areas[best]!.lab, lab)) best = i;
  return best;
}

/** What each area costs in each of the 16 colours, and the pairs of areas that touch. */
interface Costs { readonly areas: readonly Area[]; readonly wrong: Float64Array; readonly pairs: ReadonlyArray<{ a: number; b: number; cost: number }> }

/** What a detail of a tile costs in a colour of another hue, in a grey, and a grey detail in a hue. */
function strangeness(one: Lab, other: Lab): number {
  const a = Math.hypot(one[1], one[2]), b = Math.hypot(other[1], other[2]);
  if (a <= 0.05) return b <= 0.05 ? 0 : 0.12;
  if (b <= 0.05) return 0.05;
  return (one[1] * other[1] + one[2] * other[2]) / (a * b) < 0.6 ? 0.25 : 0;
}

function costsOf({ areas, touch }: Shares, paper: number | undefined, expected = false, inked = false): Costs {
  const wrong = new Float64Array(areas.length * 16);
  areas.forEach((area, i) => {
    // What names the thing is its largest part: the red of a cherry before its leaf.
    const weight = area.weight ** (expected ? 0.9 : 0.7) + area.edge * (expected ? 0.1 : 0.2);
    for (let color = 0; color < 16; color += 1) {
      let d = mismatchOf(area, color, expected);
      // A tile repeats over the whole screen: a pink crest on blue water is worse than a grey one or none.
      if (paper === -1 && area.rgb !== PALETTE_RGB[color]) d += strangeness(area.lab, PALETTE_LAB[color]!);
      // Most programs have a black or dark screen: a black edge needs a known other background.
      // In a black line small dark parts, such as a nose, are black as well.
      if (area.edge > 0.02 && color === (paper ?? 0) && !(inked && area.weight < 0.2)) d += 0.05 + area.edge * 0.4;
      wrong[i * 16 + color] = d * weight;
    }
  });
  const pairs: Array<{ a: number; b: number; cost: number }> = [];
  for (let a = 0; a < areas.length; a += 1) {
    for (let b = a + 1; b < areas.length; b += 1) {
      const length = touch[a * areas.length + b]!;
      // Neighbours that melt together lose their border; the eye sees it long before the colours are far apart.
      if (length) pairs.push({ a, b, cost: Math.min(0.5, Math.sqrt(distance(areas[a]!.lab, areas[b]!.lab))) * Math.sqrt(length) * MELT });
    }
  }
  return { areas, wrong, pairs };
}
const MELT = 0.2;

/** How badly the colours show the picture: wrong colours, neighbours that melt together, and an edge lost in the background. */
function costOf({ areas, wrong, pairs }: Costs, colors: readonly number[], map: Int8Array): number {
  let cost = 0;
  for (let i = 0; i < areas.length; i += 1) {
    let best = Infinity;
    for (const color of colors) {
      const d = wrong[i * 16 + color]!;
      if (d < best) { best = d; map[i] = color; }
    }
    cost += best;
  }
  // An area may take its second best colour to stand out from its neighbour.
  for (const pair of pairs) {
    if (map[pair.a] !== map[pair.b]) continue;
    let gain = 0, area = -1, to = -1;
    for (const one of [pair.a, pair.b]) {
      const now = map[one]!;
      for (const color of colors) {
        if (color === now) continue;
        let change = wrong[one * 16 + color]! - wrong[one * 16 + now]!;
        if (change >= pair.cost) continue;
        for (const other of pairs) {
          const near = other.a === one ? other.b : other.b === one ? other.a : -1;
          if (near >= 0) change += (map[near] === color ? other.cost : 0) - (map[near] === now ? other.cost : 0);
        }
        if (change < gain) { gain = change; area = one; to = color; }
      }
    }
    const was = area >= 0 ? wrong[area * 16 + map[area]!]! : 0;
    if (area >= 0) { map[area] = to; cost += wrong[area * 16 + to]! - was; }
  }
  for (const pair of pairs) if (map[pair.a] === map[pair.b]) cost += pair.cost;
  return cost;
}

/** The colours of every group, with two that all of them share. */
function chooseColors(groups: readonly Shares[], options: ReduceOptions, tiles: readonly Shares[] = []): { colors: number[][]; cost: number } {
  const map = new Int8Array(MAX_AREAS);
  const all = Array.from({ length: 16 }, (_, color) => color).filter((color) => options.kind !== "outlined" || color !== 0);
  const own = all.filter((color) => color < (options.ownColors ?? 16));
  if (options.kind === "hires") {
    return { cost: 0, colors: groups.map((shares) => {
      // The ink is the colour of the picture as a whole; on a dark screen it must stand out.
      let best = 1, least = Infinity;
      for (const color of all) {
        if (color === (options.paper ?? 0)) continue;
        const cost = shares.areas.reduce((sum, area) => sum + area.weight * mismatchOf(area, color, options.expected), 0) + (options.paper === undefined && luminance(color) < 70 ? 0.03 : 0);
        if (cost < least) { least = cost; best = color; }
      }
      return [best];
    }) };
  }
  // A tile without holes may use the background as its fourth colour.
  const costs = [...groups.map((shares) => costsOf(shares, options.paper, options.expected, options.inked !== undefined)), ...tiles.map((shares) => costsOf(shares, -1))];
  const paper = (index: number): number[] => (index >= groups.length && options.paper !== undefined ? [options.paper] : []);
  let best: number[][] = [], least = Infinity;
  for (let a = 0; a < 16; a += 1) {
    for (let b = a + 1; b < 16; b += 1) {
      if (options.shared ? a !== Math.min(...options.shared) || b !== Math.max(...options.shared) : !all.includes(a) || !all.includes(b) || (options.inked && a !== 0)) continue;
      let sum = 0;
      const chosen: number[][] = [];
      for (const [index, shares] of costs.entries()) {
        let one: number[] = [a, b], cost = Infinity;
        for (const c of own) {
          const with3 = costOf(shares, [a, b, c, ...paper(index)], map);
          if (with3 < cost) { cost = with3; one = [a, b, c, ...paper(index)]; }
        }
        sum += cost;
        chosen.push(one);
        if (sum >= least) break;
      }
      if (sum < least) { least = sum; best = chosen; }
    }
  }
  // Alone, a sprite has its main colour as its own, so that a program can change it.
  if (options.inked && groups.length === 1 && !options.shared && best[0]?.length === 3) {
    const [line, second, own] = best[0] as [number, number, number];
    costOf(costs[0]!, best[0]!, map);
    const share = (color: number): number => groups[0]!.areas.reduce((sum, area, i) => sum + (map[i] === color ? area.weight : 0), 0);
    if (share(second) > share(own)) best = [[line, own, second]];
  }
  return { colors: best, cost: least };
}

/** A minimum or maximum over a box of `rx` and `ry` samples to each side. */
export function spread(mask: Uint8Array, width: number, height: number, rx: number, ry: number, grow: boolean): Uint8Array {
  const pass = (from: Uint8Array, count: number, length: number, step: number, next: number, r: number): Uint8Array => {
    const out = new Uint8Array(from.length);
    for (let line = 0; line < count; line += 1) {
      let sum = 0;
      const at = (i: number): number => (i < 0 || i >= length ? 0 : from[line * next + i * step]!);
      for (let i = -r; i <= r; i += 1) sum += at(i);
      for (let i = 0; i < length; i += 1) {
        out[line * next + i * step] = grow ? (sum > 0 ? 1 : 0) : sum === 2 * r + 1 ? 1 : 0;
        sum += at(i + r + 1) - at(i - r);
      }
    }
    return out;
  };
  return pass(pass(mask, height, width, 1, width, rx), width, height, width, 1, ry);
}

interface Region { readonly color: number; readonly size: number; readonly x: number; readonly y: number; readonly left: number; readonly right: number; readonly top: number; readonly bottom: number; readonly inside: boolean; readonly around: number }

/** The connected areas of one colour that are small: their middle, and the colour that surrounds them. */
function smallRegions(labels: Int8Array, width: number, height: number, most: number): Region[] {
  const seen = new Uint8Array(labels.length);
  const found: Region[] = [];
  const queue = new Int32Array(labels.length);
  for (let start = 0; start < labels.length; start += 1) {
    if (seen[start]) continue;
    const color = labels[start]!;
    let head = 0, tail = 0, sx = 0, sy = 0, left = width, right = 0, top = height, bottom = 0, inside = true;
    const around = new Map<number, number>();
    queue[tail++] = start; seen[start] = 1;
    while (head < tail) {
      const p = queue[head++]!;
      const x = p % width, y = (p - x) / width;
      sx += x; sy += y;
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]] as const) {
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) { inside = false; continue; }
        const q = ny * width + nx, other = labels[q]!;
        if (other !== color) { around.set(other, (around.get(other) ?? 0) + 1); if (other === TRANSPARENT) inside = false; }
        else if (!seen[q]) { seen[q] = 1; queue[tail++] = q; }
      }
    }
    if (tail > most || !around.size) continue;
    found.push({ color, size: tail, x: sx / tail, y: sy / tail, left, right, top, bottom, inside, around: [...around].sort((a, b) => b[1] - a[1])[0]![0] });
  }
  return found;
}

/** Whether a picture is its own mirror image: few samples differ, and nowhere as many as make a detail of a pixel. */
const isMirrored = (labels: Int8Array, width: number, samples: number): boolean => {
  const columns = width / samples;
  const different = new Uint16Array(Math.ceil(labels.length / width / samples) * columns);
  let same = 0, drawn = 0;
  for (let p = 0; p < labels.length; p += 1) {
    const x = p % width, other = labels[p - x + width - 1 - x]!;
    if (labels[p] === TRANSPARENT && other === TRANSPARENT) continue;
    drawn += 1;
    if (labels[p] === other) same += 1;
    else different[Math.floor((p - x) / width / samples) * columns + Math.floor(x / samples)]! += 1;
  }
  return drawn > 0 && same / drawn > 0.93 && different.every((count) => count < samples * samples * 0.45);
};

/** One picture of colour labels as pixels of `scaleX` columns each. */
function pixelsOf(labels: Int8Array, options: ReduceOptions, scaleX: number, moved = false): Int8Array {
  const { width, height, samples } = options;
  const wide = width * samples, high = height * samples;
  const columns = Math.floor(width / scaleX);
  const blockWidth = samples * scaleX, area = blockWidth * samples;
  const solid = Uint8Array.from(labels, (color) => (color === TRANSPARENT ? 0 : 1));
  const thinnest = moved ? 0.5 : 0.36;
  // What a box of most of a pixel does not fit into is a thin part.
  const rx = Math.max(1, Math.floor(blockWidth * thinnest)), ry = Math.max(1, Math.floor(samples * thinnest));
  const kept = spread(spread(solid, wide, high, rx, ry, false), wide, high, rx, ry, true);
  const mirrored = !moved && options.symmetric !== false && isMirrored(labels, wide, samples);
  const regions = smallRegions(labels, wide, high, area * 5);

  const draw = (dx: number, dy: number): { out: Int8Array; error: number } => {
    const out = new Int8Array(columns * height).fill(TRANSPARENT);
    const cover = new Float64Array(columns * height), thin = new Float64Array(columns * height);
    const votes = new Float64Array(columns * height * 16);
    for (let y = 0; y < high; y += 1) {
      const cy = Math.floor((y + dy) / samples);
      if (cy < 0 || cy >= height) continue;
      for (let x = 0; x < wide; x += 1) {
        const p = y * wide + x;
        if (!solid[p]) continue;
        const cx = Math.floor((x + dx) / blockWidth);
        if (cx < 0 || cx >= columns) continue;
        const c = cy * columns + cx;
        cover[c]! += 1;
        if (!kept[p]) thin[c]! += 1;
        votes[c * 16 + labels[p]!]! += 1;
      }
    }
    for (let c = 0; c < out.length; c += 1) {
      const share = cover[c]! / area;
      let on = share >= 0.5;
      if (!on && thin[c]! / area >= 0.2) {
        const x = c % columns, y = (c - x) / columns;
        const at = (i: number, j: number): number => (i < 0 || j < 0 || i >= columns || j >= height ? 0 : cover[j * columns + i]! / area);
        // The strongest pixel across the line carries it.
        on = (share > at(x - 1, y) && share >= at(x + 1, y)) || (share > at(x, y - 1) && share >= at(x, y + 1));
      }
      if (!on) continue;
      let best = -1, most = 0;
      for (let color = 0; color < 16; color += 1) if (votes[c * 16 + color]! > most) { most = votes[c * 16 + color]!; best = color; }
      out[c] = best;
    }
    // Small areas that no pixel shows get the one at their middle.
    for (const region of [...regions].sort((a, b) => b.size - a.size)) {
      if (!region.inside && region.color !== TRANSPARENT) continue;
      if (region.size < area * (region.color === TRANSPARENT ? 0.35 : 0.16)) continue;
      const contrast = region.color === TRANSPARENT || region.around === TRANSPARENT ? 1 : distance(PALETTE_LAB[region.color]!, PALETTE_LAB[region.around]!);
      if (contrast < 0.06) continue;
      const x0 = Math.max(0, Math.floor((region.left + dx) / blockWidth)), x1 = Math.min(columns - 1, Math.floor((region.right + dx) / blockWidth));
      const y0 = Math.max(0, Math.floor((region.top + dy) / samples)), y1 = Math.min(height - 1, Math.floor((region.bottom + dy) / samples));
      let shown = false;
      for (let y = y0; y <= y1 && !shown; y += 1) for (let x = x0; x <= x1; x += 1) if (out[y * columns + x] === region.color) { shown = true; break; }
      if (shown) continue;
      const cx = Math.floor((region.x + dx) / blockWidth), cy = Math.floor((region.y + dy) / samples);
      if (cx >= 0 && cy >= 0 && cx < columns && cy < height) out[cy * columns + cx] = region.color;
    }
    despeckle(out, columns, height, votes, cover, area);
    if (mirrored) for (let y = 0; y < height; y += 1) for (let x = 0; x < columns >> 1; x += 1) out[y * columns + columns - 1 - x] = out[y * columns + x]!;
    let error = 0;
    for (let y = 0; y < high; y += 1) {
      const cy = Math.floor((y + dy) / samples);
      for (let x = 0; x < wide; x += 1) {
        const cx = Math.floor((x + dx) / blockWidth);
        const shown = cy < 0 || cy >= height || cx < 0 || cx >= columns ? TRANSPARENT : out[cy * columns + cx]!;
        const wanted = labels[y * wide + x]!;
        if (shown !== wanted) error += shown === TRANSPARENT || wanted === TRANSPARENT ? 1 : Math.min(1, 0.3 + 3 * distance(PALETTE_LAB[shown]!, PALETTE_LAB[wanted]!));
      }
    }
    return { out, error };
  };
  // The place of the grid that loses least; a movement keeps one place, or it would tremble.
  let best = draw(0, 0);
  if (options.groupOf === undefined) {
    const stepX = Math.max(1, Math.floor(blockWidth / 4)), stepY = Math.max(1, Math.floor(samples / 4));
    for (const j of [-1, 0, 1]) for (const i of mirrored ? [0] : [-1, 0, 1]) {
      if (!i && !j) continue;
      const other = draw(i * stepX, j * stepY);
      if (other.error < best.error * 0.985) best = other;
    }
  }
  return best.out;
}

/** A pixel without a neighbour of its colour goes when its samples did not want it clearly. */
function despeckle(out: Int8Array, columns: number, height: number, votes: Float64Array, cover: Float64Array, area: number): void {
  const from = Int8Array.from(out);
  for (let c = 0; c < out.length; c += 1) {
    const color = from[c]!;
    const x = c % columns, y = (c - x) / columns;
    const near = new Map<number, number>();
    for (let j = -1; j <= 1; j += 1) for (let i = -1; i <= 1; i += 1) {
      if (!i && !j) continue;
      const other = x + i < 0 || x + i >= columns || y + j < 0 || y + j >= height ? TRANSPARENT : from[(y + j) * columns + x + i]!;
      near.set(other, (near.get(other) ?? 0) + (i && j ? 1 : 2));
    }
    if (near.has(color)) continue;
    const wanted = color === TRANSPARENT ? 1 - cover[c]! / area : votes[c * 16 + color]! / area;
    if (wanted >= 0.45) continue;
    const [other] = [...near].sort((a, b) => b[1] - a[1])[0]!;
    // An eye stands alone in an area of one colour and stays.
    if (color !== TRANSPARENT && (near.get(other) ?? 0) >= 9 && other !== TRANSPARENT && distance(PALETTE_LAB[color]!, PALETTE_LAB[other]!) > 0.06) continue;
    out[c] = other;
  }
}

const samplesOf = (pixels: Int8Array, width: number, height: number): Samples => {
  const data = new Uint8Array(pixels.length * 4);
  pixels.forEach((color, p) => data.set([...VIC_PALETTE[color]!, 255], p * 4));
  return { width, height, data };
};

/** The pictures as colour indexes, `width` x `height` each; double-width pixels are written twice. */
export const reducePictures = (pictures: readonly Samples[], options: ReduceOptions): Int8Array[] => reduceTogether(pictures, options).pictures;

/** The same with the two colours that all pictures share. */
export function reduceTogether(pictures: readonly Samples[], options: ReduceOptions): { pictures: Int8Array[]; tiles: Int8Array[]; paper?: number; shared?: readonly [number, number] } {
  const groupOf = options.groupOf ?? ((index: number): number => index);
  const numbers = [...new Set(pictures.map((_, i) => groupOf(i)))];
  const shares = numbers.map((group) => sharesOf(pictures.filter((_, i) => groupOf(i) === group)));
  const exact = options.exact ?? [];
  const tileGroups = [...new Set(exact.map((tile) => tile.group))];
  const tileShares = tileGroups.map((group) => sharesOf(exact.filter((tile) => tile.group === group).map(({ pixels }) => samplesOf(pixels, options.width, options.height))));
  // Without a picture that lets the background through, the background is a free colour too.
  const papers = options.paper !== undefined || pictures.length || !exact.length ? [options.paper] : [...new Set(exact.flatMap(({ pixels }) => [...new Set(pixels)]))];
  let chosen = { colors: [] as number[][], cost: Infinity }, paper = options.paper;
  for (const candidate of papers) {
    const next = chooseColors(shares, { ...options, paper: candidate }, tileShares);
    if (next.cost < chosen.cost) { chosen = next; paper = candidate; }
  }
  const { colors } = chosen;
  const tiles = exact.map(({ pixels, group }) => {
    const index = tileGroups.indexOf(group), map = new Int8Array(MAX_AREAS);
    const { areas } = tileShares[index]!;
    costOf(costsOf(tileShares[index]!, -1), colors[shares.length + index]!, map);
    return Int8Array.from(pixels, (color) => map[areas.findIndex((area) => area.rgb === PALETTE_RGB[color])]!);
  });
  const scaleX = options.kind === "multicolor" ? 2 : 1;
  const reduced = pictures.map((picture, i) => {
    const group = numbers.indexOf(groupOf(i));
    const labels = labelled(picture, shares[group]!, colors[group]!, options);
    const figure = pixelsOf(labels, options, scaleX, options.moved?.(i));
    const cells = scaleX === 2 && options.inked?.(i) ? inked(options.flat?.(i) ? figure : parted(figure, picture, labels, shares[group]!, options, scaleX), Math.floor(options.width / scaleX), options.height) : figure;
    const out = new Int8Array(options.width * options.height).fill(TRANSPARENT);
    const columns = Math.floor(options.width / scaleX);
    for (let p = 0; p < out.length; p += 1) {
      const x = Math.floor((p % options.width) / scaleX);
      if (x < columns) out[p] = cells[Math.floor(p / options.width) * columns + x]!;
    }
    return options.kind === "outlined" ? outlined(out, options.width, options.height) : out;
  });
  return { pictures: reduced, tiles, ...(paper === undefined ? {} : { paper }), ...(options.kind === "hires" ? {} : { shared: options.shared ?? ([colors[0]![0]!, colors[0]![1]!] as const) }) };
}

function labelled({ data }: Samples, shares: Shares, colors: readonly number[], options: ReduceOptions): Int8Array {
  const map = new Int8Array(MAX_AREAS);
  if (options.kind === "hires") inkMap(shares, colors[0]!, map); else costOf(costsOf(shares, options.paper, options.expected, options.inked !== undefined), colors, map);
  const known = new Map<number, number>();
  const labels = new Int8Array(data.length / 4);
  for (let p = 0; p < labels.length; p += 1) {
    if (data[p * 4 + 3]! < 128) { labels[p] = TRANSPARENT; continue; }
    const key = (data[p * 4]! << 16) | (data[p * 4 + 1]! << 8) | data[p * 4 + 2]!;
    let color = known.get(key);
    if (color === undefined) known.set(key, color = map[nearest(shares.areas, labOf(key >> 16, (key >> 8) & 255, key & 255))]!);
    labels[p] = color;
  }
  return labels;
}

/** With one ink, areas that differ clearly from the main colour and do not make the edge are cut out. */
function inkMap({ areas }: Shares, ink: number, map: Int8Array): void {
  const main = areas.reduce((sum, area) => sum + area.weight * area.lab[0], 0);
  let cut = 0;
  areas.map((area, i) => ({ area, i, gap: Math.abs(area.lab[0] - main) })).sort((a, b) => b.gap - a.gap).forEach(({ area, i, gap }) => {
    const hole = gap > 0.2 && area.edge < 0.08 && cut + area.weight < 0.35 && (area.lab[0] < main || cut === 0);
    if (hole) cut += area.weight;
    map[i] = hole ? TRANSPARENT : ink;
  });
}

/** Parts of a picture that got the same colour, parted by a black line on the darker one: the bands of a barrel, the lid of a chest. */
function parted(figure: Int8Array, { data }: Samples, labels: Int8Array, { areas }: Shares, { width, height, samples }: ReduceOptions, scaleX: number): Int8Array {
  const columns = Math.floor(width / scaleX), block = samples * scaleX, wide = width * samples;
  const known = new Map<number, number>();
  const areaOf = Array.from(figure, (color, p) => {
    if (color <= 0) return -1;
    const votes = new Map<number, number>(), left = (p % columns) * block, top = Math.floor(p / columns) * samples;
    for (let y = top; y < top + samples; y += 1) for (let x = left; x < left + block; x += 1) {
      const q = y * wide + x;
      if (labels[q] !== color) continue;
      const key = (data[q * 4]! << 16) | (data[q * 4 + 1]! << 8) | data[q * 4 + 2]!;
      let area = known.get(key);
      if (area === undefined) known.set(key, area = nearest(areas, labOf(key >> 16, (key >> 8) & 255, key & 255)));
      votes.set(area, (votes.get(area) ?? 0) + 1);
    }
    return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? -1;
  });
  const out = Int8Array.from(figure);
  const pixels = figure.filter((color) => color > 0).length;
  let lines = 0;
  for (let p = 0; p < figure.length; p += 1) {
    for (const q of [p % columns < columns - 1 ? p + 1 : -1, p + columns]) {
      const a = areaOf[p]!, b = areaOf[q] ?? -1;
      if (a < 0 || b < 0 || a === b || figure[p] !== figure[q] || distance(areas[a]!.lab, areas[b]!.lab) < PARTED) continue;
      if (areas[a]!.weight < LARGE || areas[b]!.weight < LARGE) continue;
      const at = areas[a]!.lab[0] < areas[b]!.lab[0] ? p : q;
      if (out[at]) lines += 1;
      out[at] = 0;
    }
  }
  // Many small parts would become a net of lines.
  return lines > pixels * 0.25 ? figure : out;
}
const PARTED = 0.026, LARGE = 0.05;

/** A black line in the free pixels beside the picture. */
function inked(picture: Int8Array, columns: number, height: number): Int8Array {
  return picture.map((color, p) => {
    if (color !== TRANSPARENT) return color;
    const x = p % columns, y = (p - x) / columns;
    const beside = [x > 0 ? p - 1 : -1, x < columns - 1 ? p + 1 : -1, y > 0 ? p - columns : -1, y < height - 1 ? p + columns : -1];
    return beside.some((q) => q >= 0 && picture[q]! > 0) ? 0 : color;
  });
}

/** A black outline of single pixels along the edge of the picture. */
function outlined(picture: Int8Array, width: number, height: number): Int8Array {
  const out = Int8Array.from(picture);
  for (let p = 0; p < out.length; p += 1) {
    if (picture[p] === TRANSPARENT) continue;
    const x = p % width, y = (p - x) / width;
    if (x === 0 || y === 0 || x === width - 1 || y === height - 1 || [p - 1, p + 1, p - width, p + width].some((q) => picture[q] === TRANSPARENT)) out[p] = 0;
  }
  return out;
}
