// The faults of an animation that a look at its frames in order can name.
import type { Animation } from "./drawing.js";

interface Box { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }

function box(pixels: Int8Array, width: number): Box | undefined {
  let out: Box | undefined;
  pixels.forEach((color, p) => {
    if (color < 0) return;
    const x = p % width, y = Math.floor(p / width);
    out = out ? { left: Math.min(out.left, x), top: Math.min(out.top, y), right: Math.max(out.right, x), bottom: Math.max(out.bottom, y) } : { left: x, top: y, right: x, bottom: y };
  });
  return out;
}

const moved = (a: Box, b: Box): number => Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top), Math.abs(a.right - b.right), Math.abs(a.bottom - b.bottom));

/** Pixels that change to another colour and back within three steps. */
const FLICKER_PIXELS = 4;

/** Likely faults of animations: `picture(frame)` is the shown frame, `width` pixels a row. */
export function animationFaults(animations: readonly Animation[], picture: (frame: number) => Int8Array, width: number, patterns = false): string[] {
  const out: string[] = [];
  for (const { name, frames } of animations) {
    if (frames.length < 2) continue;
    const pictures = frames.map(picture);
    const boxes = pictures.map((pixels) => box(pixels, width));
    const equal = frames.findIndex((_, i) => i > 0 && pictures[i]!.join() === pictures[i - 1]!.join());
    if (equal > 0) out.push(`anim ${name}: step ${equal + 1} looks like step ${equal}.`);
    if (!patterns && boxes.every(Boolean)) {
      const looped = animations.find((a) => a.name === name)!.mode === "loop";
      const steps = boxes.slice(1).map((b, i) => moved(boxes[i]!, b!));
      const loop = moved(boxes[boxes.length - 1]!, boxes[0]!);
      if (looped && loop > Math.max(...steps) + 2) out.push(`anim ${name}: the outline jumps ${loop} pixels from the last step to the first.`);
    }
    // A rolled pattern changes colours back and forth by design.
    if (patterns) continue;
    let flickers = 0;
    for (let i = 2; i < pictures.length; i += 1) {
      pictures[i]!.forEach((color, p) => {
        const between = pictures[i - 1]![p]!;
        if (color >= 0 && between >= 0 && color !== between && pictures[i - 2]![p] === color) flickers += 1;
      });
    }
    if (flickers >= FLICKER_PIXELS) out.push(`anim ${name}: ${flickers} pixels change colour and back; that flickers unless it is meant.`);
  }
  return out;
}
