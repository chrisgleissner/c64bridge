// The colours of a tile that is drawn by rule (materials.ts) among those that its tile set has: the background, two shared
// colours and one from 0 to 7. A material knows what each of its colours is for, so a mark that has no fitting colour takes
// another light or dark one, or goes, and the surface stays what it is.
import { VIC_PALETTE } from "../vicBitmap.js";
import { labOf } from "./pictureReduce.js";

const LAB = VIC_PALETTE.map(([r, g, b]) => labOf(r, g, b));
const chroma = (color: number): number => Math.hypot(LAB[color]![1], LAB[color]![2]);
const GREY = 0.05;

/** Squared distance of two colours; a wrong hue names another thing, so it counts more than a wrong lightness. */
function distance(a: number, b: number): number {
  const one = LAB[a]!, other = LAB[b]!;
  const [l, u, v] = [one[0] - other[0], one[1] - other[1], one[2] - other[2]];
  return l * l + 3.2 * (u * u + v * v);
}

/** Whether two colours have clearly different hues. */
function turned(a: number, b: number): boolean {
  if (chroma(a) <= GREY || chroma(b) <= GREY) return false;
  return (LAB[a]![1] * LAB[b]![1] + LAB[a]![2] * LAB[b]![2]) / (chroma(a) * chroma(b)) < 0.75;
}

/** A surface in another colour is another material: brown grass is earth. */
const surface = (wanted: number, got: number): number => (wanted === got ? 0 : 0.12 + 2 * distance(wanted, got) + (turned(wanted, got) || (chroma(wanted) > GREY) !== (chroma(got) > GREY) ? 0.25 : 0));

/** What a hue costs where a grey belongs, and the other way round. */
const foreign = (wanted: number, got: number): number => (chroma(wanted) <= GREY && chroma(got) > GREY ? 0.2 : chroma(wanted) > GREY && chroma(got) <= GREY ? 0.15 : 0);

/** A mark on a surface: it must stay lighter or darker than the surface, and must not bring in a hue that neither has. */
function mark(wanted: number, got: number, base: number, wantedBase: number, lasting: boolean, moves: boolean): number {
  if (wanted === got && base === wantedBase) return 0;
  if (wanted === wantedBase) return got === base ? 0 : 0.3;
  if (got === base) return lasting ? (moves ? 2 : 0.6) : 0.17;
  const step = LAB[wanted]![0] - LAB[wantedBase]![0], now = LAB[got]![0] - LAB[base]![0];
  let cost = Math.abs(now) < 0.08 ? 0.05 : 0;
  if (wanted === got) return cost;
  cost += 0.01 + 0.6 * distance(wanted, got) + foreign(wanted, got);
  if (turned(wanted, got) && (turned(wantedBase, got) || chroma(wantedBase) <= GREY)) cost += 0.6;
  if (Math.sign(step) !== Math.sign(now)) cost += 0.25;
  // Hard contrast makes noise of what was a soft shade, and a pale joint makes no wall.
  return cost + Math.max(0, Math.abs(now) - Math.abs(step) - 0.1) + (lasting ? 0.5 * Math.max(0, Math.abs(step) - Math.abs(now) - 0.1) : 0);
}

/** How a tile with parts of the sizes `shares` and the best colours `wanted` looks with other colours; what `moves` must show it: the cost, and the colour of each part. */
export function tileColoring(wanted: readonly number[], shares: readonly number[], moves = false): (colors: readonly number[]) => { readonly cost: number; readonly colors: number[] } {
  // The largest marks, such as the joints of a wall, choose first.
  const marks = wanted.map((_, part) => part).filter((part) => part && shares[part]! > 0).sort((a, b) => shares[b]! - shares[a]!);
  // What the tile is known by: the joints of a wall and the gaps between leaves, else the largest mark.
  const pattern = shares[2]! > 0.14 ? 2 : marks[0];
  return (colors) => {
    let least = Infinity, best: number[] = [];
    for (const base of colors) {
      let cost = shares[0]! > 0 ? 2 * surface(wanted[0]!, base) : 0;
      const chosen = wanted.map(() => base);
      const taken = new Set<number>();
      for (const part of marks) {
        if (cost >= least) break;
        let low = Infinity, pick = base;
        for (const color of colors) {
          const one = mark(wanted[part]!, color, base, wanted[0]!, part === pattern, moves) + (taken.has(color) && !marks.some((other) => chosen[other] === color && wanted[other] === wanted[part]) ? 0.2 : 0);
          if (one < low) { low = one; pick = color; }
        }
        cost += low * 2 * Math.sqrt(shares[part]!);
        chosen[part] = pick;
        if (pick !== base) taken.add(pick);
      }
      if (cost < least) { least = cost; best = chosen; }
    }
    return { cost: least, colors: best };
  };
}
