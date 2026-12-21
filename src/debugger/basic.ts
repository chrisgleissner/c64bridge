/** State of a BASIC program read from memory: listing, variables, the error it stopped with and faults that LIST does not show. */
import { detokenizeLine, listBasicProgram, type BasicListingLine } from "../tools/translation/basicDetokenizer.js";
import type { Finding } from "./findings.js";

export interface BasicReport {
  readonly state: string;
  readonly line?: string;
  readonly variables?: string;
  readonly findings: readonly Finding[];
}

const word = (memory: Uint8Array, address: number) => memory[address]! | (memory[(address + 1) & 0xffff]! << 8);

/** A BASIC float: exponent with bias 128, then a 32-bit mantissa whose top bit is the sign. */
export function basicFloat(bytes: Uint8Array): number {
  const [exponent = 0, m1 = 0, m2 = 0, m3 = 0, m4 = 0] = bytes;
  if (exponent === 0) return 0;
  const mantissa = ((m1 | 0x80) * 0x1000000 + m2 * 0x10000 + m3 * 0x100 + m4) / 0x100000000;
  return Number(((m1 & 0x80 ? -1 : 1) * mantissa * 2 ** (exponent - 128)).toPrecision(9));
}

/** Text of a string variable. Bytes outside $20-$5F are shown as a dot. */
const text = (bytes: Uint8Array) => [...bytes].map((byte) => (byte >= 0x20 && byte < 0x60 ? String.fromCharCode(byte) : ".")).join("");

/** Simple variables as `name=value`, in the order in which the program created them. */
export function basicVariables(memory: Uint8Array): string[] {
  const start = word(memory, 0x2d);
  const end = word(memory, 0x2f);
  const list: string[] = [];
  if (start < 0x0400 || end < start || end > 0xa000 || (end - start) % 7 !== 0) return list;
  for (let at = start; at < end; at += 7) {
    const [first, second] = [memory[at]!, memory[at + 1]!];
    if (first & 0x80 && !(second & 0x80)) continue; // DEF FN
    const name = String.fromCharCode(first & 0x7f) + (second & 0x7f ? String.fromCharCode(second & 0x7f) : "");
    if (first & 0x80) list.push(`${name}%=${(((memory[at + 2]! << 8) | memory[at + 3]!) << 16) >> 16}`);
    else if (second & 0x80) {
      const length = memory[at + 2]!;
      const pointer = word(memory, at + 3);
      list.push(`${name}$="${text(memory.subarray(pointer, pointer + Math.min(length, 24)))}"${length > 24 ? "..." : ""}`);
    } else list.push(`${name}=${basicFloat(memory.subarray(at + 2, at + 7))}`);
  }
  return list;
}

interface NameUse {
  readonly name: string;
  readonly line: number;
}

/** Splits a line into the parts outside strings, REM and DATA, with every keyword token replaced by its marker. */
function codeOf(bytes: Uint8Array): string {
  let out = "";
  let quoted = false;
  let data = false;
  for (const byte of bytes) {
    if (byte === 0x22) { quoted = !quoted; out += " "; continue; }
    if (quoted) continue;
    if (data && byte !== 0x3a) continue;
    data = false;
    if (byte === 0x8f) break;
    if (byte === 0x83) data = true;
    out += byte >= 0x80 ? String.fromCharCode(0x2400 + byte) : String.fromCharCode(byte);
  }
  return out;
}

/** BASIC tells variables apart by their first two characters only. */
export function nameClashes(lines: ReadonlyArray<{ number: number; bytes: Uint8Array }>): Finding[] {
  const uses = new Map<string, NameUse[]>();
  for (const { number, bytes } of lines) {
    for (const match of codeOf(bytes).matchAll(/([A-Z][A-Z0-9]*)([$%]?)(\(?)/g)) {
      const name = match[1]! + match[2]!;
      const key = `${match[1]!.slice(0, 2)}${match[2]}${match[3]}`;
      const known = uses.get(key) ?? [];
      if (!known.some((use) => use.name === name)) known.push({ name, line: number });
      uses.set(key, known);
    }
  }
  return [...uses].filter(([, names]) => names.length > 1).slice(0, 3).map(([key, names]) => ({
    kind: "basic_name_clash",
    text: `${names.map((use) => `${use.name} (first in line ${use.line})`).join(" and ")} are the same variable: BASIC uses only the first two characters, ${key.replace("(", "")}. Rename one.`,
  }));
}

const OPERATORS = new Set(["TO", "OR", "AND", "THEN", "STEP"]);

/** Names that a keyword cuts in two, as OR does in SCORE. Reported for the line of a syntax error only. */
function keywordInName(bytes: Uint8Array): string | undefined {
  const isToken = (character: string) => character >= "\u2480" && character <= "\u24cb";
  const keyword = (character: string) => detokenizeLine(Uint8Array.of(character.charCodeAt(0) - 0x2400)).trim();
  let name = "";
  let inside: string | undefined;
  for (const character of `${codeOf(bytes)} `) {
    const text = isToken(character) ? keyword(character) : character;
    // A name cannot begin with a statement, but TOTAL and ORDER begin with an operator.
    if (/^[A-Z]+$/.test(text) && (name !== "" || !isToken(character) || OPERATORS.has(text))) {
      name += text;
      if (isToken(character)) inside ??= text;
    } else {
      if (inside && !name.endsWith(inside)) return `${name} contains the keyword ${inside}, so it cannot be a variable name`;
      name = "";
      inside = undefined;
    }
  }
  return undefined;
}

const screenText = (memory: Uint8Array): string[] => {
  const base = memory[0x0288]! << 8;
  return Array.from({ length: 25 }, (_, row) => [...memory.subarray(base + row * 40, base + row * 40 + 40)]
    .map((code) => { const c = code & 0x7f; return c < 0x20 ? String.fromCharCode(c + 0x40) : c < 0x40 ? String.fromCharCode(c) : " "; }).join("").trimEnd());
};

/** Reads the BASIC program and its state; undefined when no program is in memory. `prompt`: BASIC waits for a direct-mode line. */
export function readBasic(memory: Uint8Array, prompt: boolean): BasicReport | undefined {
  const start = word(memory, 0x2b);
  const end = word(memory, 0x2d);
  if (start < 0x0400 || start >= 0xa000 || end <= start + 2 || end > 0xa000 || word(memory, start) === 0) return undefined;
  let listing: BasicListingLine[];
  try {
    listing = listBasicProgram(memory.slice(start, end), start).lines;
  } catch (error) {
    return { state: "the program in memory is damaged", findings: [{ kind: "basic_program_damaged", text: `${error instanceof Error ? error.message : String(error)}. Something wrote into the BASIC program.` }] };
  }
  // A lone SYS line is the starter of a machine program, not a BASIC program.
  if (listing.length === 0 || (listing.length === 1 && /^\s*SYS/.test(listing[0]!.text))) return undefined;
  const lines: Array<{ number: number; bytes: Uint8Array }> = [];
  for (let at = start; word(memory, at) !== 0; at = word(memory, at)) {
    let stop = at + 4;
    while (memory[stop] !== 0) stop += 1;
    lines.push({ number: word(memory, at + 2), bytes: memory.slice(at + 4, stop) });
  }
  // $3A keeps the last line number at the prompt until the next direct command is entered.
  const direct = prompt || memory[0x3a] === 0xff;
  const running = word(memory, 0x39);
  const findings = nameClashes(lines);
  const screen = screenText(memory);
  const message = [...screen].reverse().find((row) => /^\?.* {1,2}ERROR/.test(row));
  let state = direct ? "ended or stopped, BASIC waits for input" : `running line ${running}`;
  let current = direct ? undefined : running;
  if (direct && message) {
    const at = /IN (\d+)/.exec(message);
    current = at ? Number(at[1]) : undefined;
    state = `stopped with ${message.replace(/\s+/g, " ")}`;
    const broken = lines.find((line) => line.number === current);
    const why = broken && /SYNTAX/.test(message) ? keywordInName(broken.bytes) : undefined;
    findings.unshift({ kind: "basic_error", text: `${message.replace(/\s+/g, " ")}: ${listing.find((line) => line.number === current)?.text ?? "line not found"}${why ? `. ${why}` : ""}.` });
  }
  const line = listing.find((entry) => entry.number === current);
  const variables = basicVariables(memory);
  return {
    state,
    ...(line ? { line: `${line.number} ${line.text}` } : {}),
    ...(variables.length ? { variables: `${variables.slice(0, 16).join(" ")}${variables.length > 16 ? ` (+${variables.length - 16})` : ""}` } : {}),
    findings,
  };
}
