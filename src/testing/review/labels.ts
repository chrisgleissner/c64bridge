/** Labels as a caller writes them, with a hint for one that the program does not have. */
import { resolveAddress, UnknownLabelError } from "../assertions.js";
import { ScenarioValidationError } from "../scenario.js";

/** Letters that must change, be added or be left out to get from one name to the other; at most `most` are counted. */
function distance(left: string, right: string, most: number): number {
  if (Math.abs(left.length - right.length) > most) return most + 1;
  let row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= right.length; j += 1) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (left[i - 1] === right[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[right.length]!;
}

/** Symbols that came from a label file, which leaves out the constants of the source with some assemblers, such as 64tass. */
export const fromLabelFile = new WeakSet<ReadonlyMap<string, number>>();

/** `"Px" is no label of the program; did you mean "px"?` */
export function noLabel(name: string, symbols: ReadonlyMap<string, number>): string {
  const wanted = name.toLowerCase();
  const most = wanted.length < 4 ? 1 : 2;
  const near = [...symbols.keys()].map((known) => ({ known, by: distance(wanted, known.toLowerCase(), most) })).filter(({ by }) => by <= most && by < wanted.length).sort((left, right) => left.by - right.by);
  const what = symbols.size === 0 ? "the program has no labels, use an address such as $C000" : near.length > 0 ? `did you mean "${near[0]!.known}"?` : "";
  const text = `"${name}" is no label of the program${what === "" ? "." : `; ${what}`}`;
  return fromLabelFile.has(symbols) ? `${text.replace(/\.$/, "")}. A label file lacks constants: path with the source knows them.` : text;
}

/** The address of a label or a number; a name that the program does not have is an error at `path`. */
export function labelAddress(name: string, symbols: ReadonlyMap<string, number>, path: string): number {
  try { return resolveAddress(name, symbols, path); } catch (error) {
    if (error instanceof UnknownLabelError) throw new ScenarioValidationError(`${path}: ${noLabel(name, symbols)}`, path);
    throw error;
  }
}
