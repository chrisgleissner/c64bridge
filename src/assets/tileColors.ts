// The colours of a tile that is drawn by rule (materials.ts) among those that its tile set has: the background, two shared
// colours and one from 0 to 7. A material knows what each of its colours is for, so a mark that has no fitting colour takes
// another light or dark one, or goes, and the surface stays what it is.
import { VIC_PALETTE } from "../vicBitmap.js";
import { labOf } from "./pictureReduce.js";

const LAB = VIC_PALETTE.map(([r, g, b]) => labOf(r, g, b));
const chroma = (color: number): number => Math.hypot(LAB[color]![1], LAB[color]![2]);
const GREY = 0.05;
/** The cosine of the angle between two hues with one name. */
const NAMED = 0.87;

/** Squared distance of two colours; a wrong hue names another thing, so it counts more than a wrong lightness. */
function distance(a: number, b: number): number {
  const one = LAB[a]!, other = LAB[b]!;
  const [l, u, v] = [one[0] - other[0], one[1] - other[1], one[2] - other[2]];
  return l * l + 3.2 * (u * u + v * v);
}

/** Whether two colours have clearly different hues. For a surface or a part of a picture red is no brown, and green no yellow. */
function turned(a: number, b: number, least = 0.75): boolean {
  if (chroma(a) <= GREY || chroma(b) <= GREY) return false;
  return (LAB[a]![1] * LAB[b]![1] + LAB[a]![2] * LAB[b]![2]) / (chroma(a) * chroma(b)) < least;
}

/** Whether two colours are shades of one hue, or both grey. */
export const sameHue = (a: number, b: number): boolean => (chroma(a) > GREY) === (chroma(b) > GREY) && !turned(a, b);

/** How wrong a colour is for a part of a picture that should have another. */
export function colorError(wanted: number, got: number): number {
  if (wanted === got) return 0;
  // A black line may be any dark colour; its hue is hardly seen.
  if (wanted === 0) return 0.02 + 0.8 * LAB[got]![0] ** 2;
  return 0.05 + 2 * distance(wanted, got) + 2 * foreign(wanted, got) + (turned(wanted, got, NAMED) ? 0.25 : 0);
}

/** A surface in another colour is another material: brown grass is earth. */
const surface = (wanted: number, got: number): number => (wanted === got ? 0 : 0.2 + 4 * distance(wanted, got) + (turned(wanted, got, NAMED) || (chroma(wanted) > GREY) !== (chroma(got) > GREY) ? 0.25 : 0));

/** What a hue costs where a grey belongs, and the other way round. */
const foreign = (wanted: number, got: number): number => (chroma(wanted) <= GREY && chroma(got) > GREY ? 0.2 : chroma(wanted) > GREY && chroma(got) <= GREY ? 0.15 : 0);

/** A mark on a surface: it must stay lighter or darker than the surface, and must not bring in a hue that neither has. */
function mark(wanted: number, got: number, base: number, wantedBase: number, lasting: number, moves: boolean): number {
  if (wanted === got && base === wantedBase) return 0;
  if (wanted === wantedBase) return got === base ? 0 : 0.3;
  if (got === base) return lasting ? (moves ? 2 : lasting) : moves ? 0.5 : 0.17;
  // A mark is a light or a dark neighbour of its surface or a grey: no brown waves on water, no red joints between grey stones.
  if (wanted !== got && chroma(got) > GREY && (turned(wantedBase, got) || chroma(wanted) <= GREY || turned(wanted, got))) return Infinity;
  const step = LAB[wanted]![0] - LAB[wantedBase]![0], now = LAB[got]![0] - LAB[base]![0];
  let cost = Math.abs(now) < 0.08 ? 0.05 : 0;
  if (wanted === got) return cost;
  cost += 0.01 + 0.6 * distance(wanted, got) + foreign(wanted, got);
  if (Math.sign(step) !== Math.sign(now)) cost += 0.25;
  // Hard contrast makes noise of what was a soft shade, and a pale joint makes no wall.
  return cost + Math.max(0, Math.abs(now) - Math.abs(step) - 0.1) + (lasting ? 0.5 * Math.max(0, Math.abs(step) - Math.abs(now) - 0.1) : 0);
}

/** How a tile with parts of the sizes `shares` and the best colours `wanted` looks with other colours; what `moves` must show it: the cost, and the colour of each part. */
export function tileColoring(wanted: readonly number[], shares: readonly number[], moves = false): (colors: readonly number[]) => { readonly cost: number; readonly colors: number[] } {
  // The largest marks, such as the joints of a wall, choose first.
  const marks = wanted.map((_, part) => part).filter((part) => part && shares[part]! > 0).sort((a, b) => shares[b]! - shares[a]!);
  // What the tile is known by: the joints of a wall and the gaps between leaves, else the largest mark. A few dots may go sooner than joints.
  const pattern = shares[2]! > 0.14 ? 2 : marks[0], lasting = marks.length && shares[pattern!]! < 0.08 ? 0.35 : 0.6;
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
          const one = mark(wanted[part]!, color, base, wanted[0]!, part === pattern ? lasting : 0, moves) + (taken.has(color) && !marks.some((other) => chosen[other] === color && wanted[other] === wanted[part]) ? 0.2 : 0);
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
