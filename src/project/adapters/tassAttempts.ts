/** The options with which 64tass assembles a source that does not name them, for single sources and for projects. */
import type { TassOptions } from "./tassOptions.js";

export interface TassAttempt {
  readonly ok: boolean;
  readonly prg?: Uint8Array;
  readonly errors: ReadonlyArray<{ readonly message: string }>;
  /** No other options help: 64tass could not run, or it reached the time limit. */
  readonly final?: boolean;
}

export interface ChosenOptions<T> {
  readonly result: T;
  readonly options: TassOptions;
  /** Reasons for the options, for a message. */
  readonly why: string;
}

/** Single sources take a fraction of a second. More time than this is an endless loop. */
export const SOURCE_TIMEOUT_MS = 8_000;

export const NO_BYTES = "the source produces no bytes";
export const TOO_FAR = /^branch too far by /;
const SETS_ADDRESS = /^[^;"']*\*\s*=|\.org\b/m;
const SYSTEM_AREA_END = 0x0200;

/** What is wrong with the start address of a program: 64tass begins at 0 where the source sets none, and no program loads there. */
export function missingStart(text: string, prg: Uint8Array, start?: number): string | undefined {
  if (prg.length < 3 || (prg[0]! | (prg[1]! << 8)) >= SYSTEM_AREA_END || SETS_ADDRESS.test(text)) return undefined;
  return `the source sets no start address; begin with * = ${start === undefined ? "$0801 and a BASIC line, or with * = $c000" : `$${start.toString(16).padStart(4, "0")}`}`;
}

/** Whether `-a` is right for a source that does not say so, from what it changes in the program. */
export function needsAscii(plain: Uint8Array, ascii: Uint8Array): boolean {
  if (plain.length !== ascii.length) return true;
  // The bytes of lower-case letters are graphics characters in PETSCII and in screen codes. Capitals as they are written are letters there.
  return plain.some((byte, index) => byte !== ascii[index] && ((byte >= 0x61 && byte <= 0x7a) || (byte >= 0x41 && byte <= 0x5a && ascii[index] === byte - 0x40)));
}

const isSame = (a: Uint8Array | undefined, b: Uint8Array | undefined): boolean => a !== undefined && b !== undefined && Buffer.from(a).equals(b);

/**
 * Runs 64tass until it accepts the source: names without regard to case and then with it, and far branches as jumps when nothing
 * else is wrong. Then it decides about `-a`. `before` is a program that the user built from this source.
 */
export async function chooseOptions<T extends TassAttempt>(run: (options: TassOptions) => Promise<T>, before?: Uint8Array): Promise<ChosenOptions<T>> {
  let options: TassOptions = { caseSensitive: false };
  let result = await run(options);
  if (!result.ok && !result.final) {
    const other = await run({ caseSensitive: true });
    if (other.ok || other.errors.length < result.errors.length) { result = other; options = { caseSensitive: true }; }
  }
  if (!result.ok && !result.final && result.errors.every(({ message }) => TOO_FAR.test(message))) {
    const long = await run({ ...options, longBranch: true });
    if (long.ok) { result = long; options = { ...options, longBranch: true }; }
  }
  if (!result.ok) return { result, options, why: "" };
  const far = options.longBranch ? "; -B turns the branches that are too far into jumps, and 64tass needs it for this source" : "";
  const withAscii = await run({ ...options, ascii: true });
  if (!withAscii.ok || isSame(withAscii.prg, result.prg)) return { result, options, why: far };
  const isAscii = !isSame(before, result.prg) && (isSame(before, withAscii.prg) || needsAscii(result.prg!, withAscii.prg!));
  return isAscii ? { result: withAscii, options: { ...options, ascii: true }, why: ` (-a: text as PETSCII)${far}` } : { result, options, why: ` (without -a: text as it is written)${far}` };
}
