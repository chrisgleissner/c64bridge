/**
 * Scenario assertions: pure evaluation against a stopped machine seen through a MachineObserver.
 * Backend-neutral; the observer hides how memory, VIC registers, the screen and the picture are read.
 */
import { analyzeCapturedAudio, judgeAudio, observeRegisters, SID_REGISTER_COUNT, type CapturedAudio } from "../audio/audioAssertion.js";
import { assertAddressRange, assertNotBareHex, parseNumericLiteral } from "../numericArg.js";
import type { Assert, AssertKind } from "./scenario.js";

export interface MachineObserver {
  /** RAM as the CPU sees it (the current $01 banking). */
  readMemory(address: number, length: number): Promise<Uint8Array>;
  /** I/O registers ($D000-$DFFF) regardless of the $01 banking. */
  readIo(address: number, length: number): Promise<Uint8Array>;
  /** The text screen where the VIC-II shows it, 25 rows of 40 characters joined by "\n". */
  readScreenText(): Promise<string>;
  /** SHA-256 of the current picture, 64 lower-case hex digits. */
  frameHash(): Promise<string>;
  /** Audio captured on the frame, for backends whose SID registers cannot be read back (hardware). When absent, the SID registers are read with readIo. */
  captureAudio?(): Promise<CapturedAudio>;
}

export interface AssertOutcome {
  readonly kind: AssertKind;
  readonly passed: boolean;
  readonly expected: unknown;
  readonly observed: unknown;
  /** The address that a memory assertion read, with its label. */
  readonly at?: string;
}

/**
 * Resolves a label of the program's label file, or a number in the forms of `parseNumericLiteral`. A text that could be
 * hexadecimal or decimal, such as `0400`, is refused with `path` as the place of the error.
 */
export function resolveAddress(text: string, symbols: ReadonlyMap<string, number>, path?: string): number {
  const label = symbols.get(text) ?? symbols.get(text.replace(/^\./, ""));
  if (label !== undefined) return label;
  const address = parseNumericLiteral(text, path);
  if (address !== undefined) {
    assertAddressRange(address, undefined, path);
    return address;
  }
  assertNotBareHex(text, path);
  throw new UnknownLabelError(text);
}

export class UnknownLabelError extends Error {
  constructor(readonly label: string) {
    super(`Label "${label}" is not in the program's label file.`);
    this.name = "UnknownLabelError";
  }
}

/** Packed BCD, most significant byte first: [$01, $23, $45] is 12345. Returns null for a nibble above 9. */
export function decodeBcd(bytes: Uint8Array): number | null {
  let value = 0;
  for (const byte of bytes) {
    const high = byte >> 4;
    const low = byte & 0x0f;
    if (high > 9 || low > 9) return null;
    value = value * 100 + high * 10 + low;
  }
  return value;
}

function hex(value: number, digits: number): string {
  return `$${value.toString(16).toUpperCase().padStart(digits, "0")}`;
}

function withinLimits(value: number, limits: { equals?: number; min?: number; max?: number }): boolean {
  if (limits.equals !== undefined && value !== limits.equals) return false;
  if (limits.min !== undefined && value < limits.min) return false;
  if (limits.max !== undefined && value > limits.max) return false;
  return true;
}

/** The row that shares the longest run of characters (at least two, not only spaces) with `wanted`, or -1. */
function closestRow(rows: readonly string[], wanted: string): number {
  let best = -1;
  let longest = 1;
  for (const [index, row] of rows.entries()) {
    const line = row.toLowerCase();
    for (let from = 0; from + longest < wanted.length; from += 1) {
      while (from + longest < wanted.length) {
        const run = wanted.slice(from, from + longest + 1);
        if (run.trim().length < 2 || !line.includes(run)) break;
        longest += 1;
        best = index;
      }
    }
  }
  return best;
}

export async function evaluateAssert(assert: Assert, observer: MachineObserver, symbols: ReadonlyMap<string, number>): Promise<AssertOutcome> {
  if ("memory" in assert) {
    const { at, type, bytes, equals, min, max, mask } = assert.memory;
    const limits = {
      ...(equals === undefined ? {} : { equals }), ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }), ...(mask === undefined ? {} : { mask }),
    };
    const address = resolveAddress(at, symbols);
    const length = type === "u8" ? 1 : type === "u16" ? 2 : (bytes ?? 1);
    const where = hex(address, 4);
    const named = { at: symbols.has(at) ? `${at} (${where})` : where };
    if (address + length > 0x10000) {
      return { kind: "memory", passed: false, expected: limits, ...named, observed: `${at} (${where}) plus ${length} bytes runs past $FFFF` };
    }
    const data = await observer.readMemory(address, length);
    const value = type === "u8" ? data[0]! & (mask ?? 0xff) : type === "u16" ? (data[0]! | (data[1]! << 8)) & (mask ?? 0xffff) : decodeBcd(data);
    if (value === null) {
      return { kind: "memory", passed: false, expected: limits, ...named, observed: `not BCD: ${[...data].map((byte) => hex(byte, 2)).join(" ")}` };
    }
    return { kind: "memory", passed: withinLimits(value, limits), expected: limits, ...named, observed: value };
  }
  if ("screenText" in assert) {
    const { text, present } = assert.screenText;
    const screen = await observer.readScreenText();
    // The screen codes do not tell the case: "Game Over" typed as PETSCII is GAME OVER or game over, depending on the character set.
    const wanted = text.toLowerCase();
    const rows = screen.split("\n");
    const row = rows.findIndex((line) => line.toLowerCase().includes(wanted));
    const found = row >= 0;
    const passed = found === present;
    const shown = found ? row : closestRow(rows, wanted);
    return {
      kind: "screenText", passed, expected: { text, present },
      observed: { present: found, ...(passed || shown < 0 ? {} : { [found ? "row" : "closestRow"]: shown, text: rows[shown]!.trim() }) },
    };
  }
  if ("sprite" in assert) {
    const { index, x, y, enabled } = assert.sprite;
    // $D000+2n X low, $D001+2n Y, $D010 X bit 8, $D015 enable (one bit per sprite).
    const registers = await observer.readIo(0xd000, 0x16);
    const bit = 1 << index;
    const observed = {
      x: registers[index * 2]! | ((registers[0x10]! & bit) !== 0 ? 0x100 : 0),
      y: registers[index * 2 + 1]!,
      enabled: (registers[0x15]! & bit) !== 0,
    };
    const expected = { ...(x === undefined ? {} : { x }), ...(y === undefined ? {} : { y }), ...(enabled === undefined ? {} : { enabled }) };
    const passed = (x === undefined || observed.x === x) && (y === undefined || observed.y === y) && (enabled === undefined || observed.enabled === enabled);
    const shown = { ...(x === undefined ? {} : { x: observed.x }), ...(y === undefined ? {} : { y: observed.y }), ...(enabled === undefined ? {} : { enabled: observed.enabled }) };
    return { kind: "sprite", passed, expected, observed: shown };
  }
  if ("audio" in assert) {
    const observation = observer.captureAudio
      ? analyzeCapturedAudio(await observer.captureAudio())
      : observeRegisters(await observer.readIo(0xd400, SID_REGISTER_COUNT), assert.audio.voice);
    const verdict = judgeAudio(assert.audio, observation);
    return { kind: "audio", passed: verdict.passed, expected: assert.audio, observed: verdict.observed };
  }
  const hash = await observer.frameHash();
  return { kind: "frameHash", passed: hash.startsWith(assert.frameHash), expected: assert.frameHash, observed: hash.slice(0, Math.max(16, assert.frameHash.length)) };
}
