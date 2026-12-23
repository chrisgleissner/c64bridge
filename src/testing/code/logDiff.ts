/** Where the logs of two runs of the same code differ. */
import type { LogLine } from "./codeProcess.js";

/** Lines that one side has where the other has none, or others; `left` and `right` are indexes into the logs. */
export interface Difference { readonly left: readonly number[]; readonly right: readonly number[] }

/** Longest part that is compared line by line for insertions; the rest is compared place by place. */
const MOST_CELLS = 4_000_000;

/** The differences of the texts, in order; a text that comes in another frame is the same text. */
export function differences(left: readonly LogLine[], right: readonly LogLine[]): Difference[] {
  // The same frames mean the same steps of the code: the lines belong together one by one.
  if (left.length === right.length && left.every(({ frame }, index) => frame === right[index]!.frame)) return hunks(placeByPlace(left, right, 0, left.length), 0, left.length, left.length);
  let from = 0;
  while (from < left.length && from < right.length && left[from]!.text === right[from]!.text) from += 1;
  let ends = 0;
  while (ends < left.length - from && ends < right.length - from && left[left.length - 1 - ends]!.text === right[right.length - 1 - ends]!.text) ends += 1;
  const [rows, columns] = [left.length - from - ends, right.length - from - ends];
  if (rows === 0 && columns === 0) return [];
  const pairs = rows * columns <= MOST_CELLS ? common(left, right, from, rows, columns) : placeByPlace(left, right, from, Math.min(rows, columns));
  return hunks(pairs, from, from + rows, from + columns);
}

/** What lies between the pairs of equal lines. */
function hunks(pairs: ReadonlyArray<readonly [number, number]>, from: number, rows: number, columns: number): Difference[] {
  const found: Difference[] = [];
  let [row, column] = [from, from];
  for (const [nextRow, nextColumn] of [...pairs, [rows, columns] as const]) {
    if (nextRow > row || nextColumn > column) found.push({ left: range(row, nextRow), right: range(column, nextColumn) });
    [row, column] = [nextRow + 1, nextColumn + 1];
  }
  return found;
}

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => from + index);

function placeByPlace(left: readonly LogLine[], right: readonly LogLine[], from: number, count: number): Array<readonly [number, number]> {
  return range(from, from + count).filter((index) => left[index]!.text === right[index]!.text).map((index) => [index, index] as const);
}

/** The longest common part, as pairs of indexes. */
function common(left: readonly LogLine[], right: readonly LogLine[], from: number, rows: number, columns: number): Array<readonly [number, number]> {
  const width = columns + 1;
  const best = new Uint32Array((rows + 1) * width);
  for (let row = rows - 1; row >= 0; row -= 1) {
    for (let column = columns - 1; column >= 0; column -= 1) {
      best[row * width + column] = left[from + row]!.text === right[from + column]!.text ? best[(row + 1) * width + column + 1]! + 1 : Math.max(best[(row + 1) * width + column]!, best[row * width + column + 1]!);
    }
  }
  const pairs: Array<readonly [number, number]> = [];
  for (let row = 0, column = 0; row < rows && column < columns;) {
    if (left[from + row]!.text === right[from + column]!.text) { pairs.push([from + row, from + column]); row += 1; column += 1; }
    else if (best[(row + 1) * width + column]! >= best[row * width + column + 1]!) row += 1;
    else column += 1;
  }
  return pairs;
}
