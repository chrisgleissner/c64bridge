// Colour-limit analysis shared by the converters. A "cell" is any area with a colour limit: a sprite, a character
// cell or a bitmap cell. The report names the cell by its top-left corner in the source image.
import { TRANSPARENT, nearestOf } from "./model.js";

export interface ClashEntry {
  /** Top-left corner of the cell in the source image, in source pixels. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Index of the sprite, glyph or tile, when the converter numbers its cells. */
  readonly index?: number;
  /** Frame (sheet cell) the sprite belongs to, for sprite conversions. */
  readonly frame?: number;
  /** Every colour found in the cell, most frequent first. */
  readonly colors: readonly number[];
  /** Colours the converter kept; the others were replaced by the nearest kept colour. */
  readonly kept: readonly number[];
  /** Number of pixels that were replaced. */
  readonly replacedPixels: number;
}

/** Cells listed one by one in the text of a result; of more, only the ones that lost the most pixels. */
const LISTED_CLASHES = 5;

/** The clashes as the text of a tool result states them: every cell of a short list, or the counts and the worst cells. */
export function shownClashes(clashes: readonly ClashEntry[]): { clashes?: { cells: number; replacedPixels: number; worst: readonly ClashEntry[] } } {
  if (clashes.length <= LISTED_CLASHES) return {};
  return {
    clashes: {
      cells: clashes.length,
      replacedPixels: clashes.reduce((sum, clash) => sum + clash.replacedPixels, 0),
      worst: [...clashes].sort((left, right) => right.replacedPixels - left.replacedPixels).slice(0, LISTED_CLASHES),
    },
  };
}

/** Colours present in `pixels` (transparent excluded) and their pixel counts, most frequent first, ties by index. */
export function rankColors(pixels: ArrayLike<number>): Array<{ color: number; count: number }> {
  const counts = new Array<number>(16).fill(0);
  for (let i = 0; i < pixels.length; i += 1) {
    const color = pixels[i]!;
    if (color !== TRANSPARENT) counts[color]! += 1;
  }
  return counts
    .map((count, color) => ({ color, count }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count || a.color - b.color);
}

/**
 * Replaces every colour outside `allowed` by the nearest allowed colour. Returns the remapped pixels and a clash
 * entry when anything was replaced.
 */
export function enforceColors(
  pixels: Int8Array,
  allowed: readonly number[],
  cell: { x: number; y: number; width: number; height: number; index?: number; frame?: number },
): { pixels: Int8Array; clash?: ClashEntry } {
  const allowedSet = new Set(allowed);
  const found = rankColors(pixels);
  const outside = found.filter((entry) => !allowedSet.has(entry.color));
  if (outside.length === 0 || allowed.length === 0) return { pixels };
  const remapped = Int8Array.from(pixels);
  let replaced = 0;
  for (let i = 0; i < remapped.length; i += 1) {
    const color = remapped[i]!;
    if (color !== TRANSPARENT && !allowedSet.has(color)) {
      remapped[i] = nearestOf(color, allowed);
      replaced += 1;
    }
  }
  return {
    pixels: remapped,
    clash: {
      x: cell.x,
      y: cell.y,
      width: cell.width,
      height: cell.height,
      ...(cell.index !== undefined ? { index: cell.index } : {}),
      ...(cell.frame !== undefined ? { frame: cell.frame } : {}),
      colors: found.map((entry) => entry.color),
      kept: allowed.filter((color) => found.some((entry) => entry.color === color)),
      replacedPixels: replaced,
    },
  };
}
