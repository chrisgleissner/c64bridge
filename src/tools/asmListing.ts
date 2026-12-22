/**
 * The listing of an assembled program: complete in files, and in the result only the part that answers a question
 * (the address of a line, the bytes of a label, the cycles of a routine or a loop).
 */
import { writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { viceLabelText } from "../project/toolchain.js";
import { createDefaultRunDirectory } from "../runArtifacts.js";
import { constantsOf } from "./translation/symbolRegistry.js";
import type { ListingEntry } from "./translation/assembler.js";

/** A listing up to this length is returned whole. */
const WHOLE_LISTING_CHARS = 2500;
/** Space for the parts that the caller named. */
const PARTS_CHARS = 3000;
const MAX_PART_LINES = 60;

const BRANCHES = new Set([0x10, 0x30, 0x50, 0x70, 0x90, 0xb0, 0xd0, 0xf0]);
const JMP = 0x4c;
/** RTS, RTI, JMP and JMP (indirect): the code does not run on to the next line. */
const ENDS = new Set([0x60, 0x40, JMP, 0x6c]);

const hex = (value: number, digits = 4): string => `$${value.toString(16).toUpperCase().padStart(digits, "0")}`;

const range = (min: number, max: number): string => (min === max ? `${min}` : `${min}-${max}`);

interface Cycles { readonly min: number; readonly max: number }

/** The cycles of a line. A branch that is taken needs 3, and 4 when its target is in another page than the next instruction. */
function cyclesOf(entry: ListingEntry): Cycles | undefined {
  if (entry.cycles === undefined) return undefined;
  const target = isBranch(entry) ? targetOf(entry)! : undefined;
  if (target === undefined) return { min: entry.cycles, max: entry.maxCycles ?? entry.cycles };
  return { min: entry.cycles, max: ((entry.address + 2) ^ target) & 0xff00 ? 4 : 3 };
}

/** `23 $C02F EE 20 D0 6cy | irq: inc $d020`; the cycles from the best to the worst case. */
function rowText(entry: ListingEntry): string {
  const bytes = entry.bytes.map((byte) => hex(byte, 2).slice(1)).join(" ") + (entry.byteCount > entry.bytes.length ? " ..." : "");
  const cost = cyclesOf(entry);
  const cycles = cost ? ` ${range(cost.min, cost.max)}cy` : "";
  return `${entry.line} ${hex(entry.address)} ${bytes}${cycles} | ${entry.text.trim()}`;
}

/** The rows, with the name of the file where it changes. */
export function listingText(entries: readonly ListingEntry[]): string {
  let file: string | undefined;
  return entries.flatMap((entry) => {
    const line = rowText(entry);
    if (entry.file === file) return [line];
    file = entry.file;
    return [`${entry.file}:`, line];
  }).join("\n");
}

const isBranch = (entry: ListingEntry): boolean => entry.cycles !== undefined && BRANCHES.has(entry.bytes[0]!);

/** The address that a branch or an absolute JMP goes to. */
function targetOf(entry: ListingEntry): number | undefined {
  const [opcode, low = 0, high = 0] = entry.bytes;
  if (entry.cycles === undefined || opcode === undefined) return undefined;
  if (BRANCHES.has(opcode)) return (entry.address + 2 + (low < 0x80 ? low : low - 0x100)) & 0xffff;
  return opcode === JMP ? low | (high << 8) : undefined;
}

/** The lines from an address to the end of its routine, or of its data up to the next label. */
function blockAt(entries: readonly ListingEntry[], address: number, labels: ReadonlySet<number>): ListingEntry[] {
  const start = entries.findIndex((entry) => entry.address === address && entry.byteCount > 0);
  if (start < 0) return [];
  const block: ListingEntry[] = [];
  const isCode = entries[start]!.cycles !== undefined;
  let reach = address;
  for (let index = start, next = address; index < entries.length; index += 1) {
    const entry = entries[index]!;
    if (entry.byteCount === 0) continue;
    if (entry.address !== next || (entry.cycles !== undefined) !== isCode) break;
    if (!isCode && block.length > 0 && labels.has(entry.address)) break;
    block.push(entry);
    next = entry.address + entry.byteCount;
    const target = targetOf(entry);
    if (target !== undefined && isBranch(entry)) reach = Math.max(reach, target);
    if (isCode && ENDS.has(entry.bytes[0]!) && next > reach) break;
  }
  return block;
}

function cycleSum(costs: ReadonlyArray<Cycles | undefined>): Cycles {
  return costs.reduce<Cycles>((sum, cost) => ({ min: sum.min + (cost?.min ?? 0), max: sum.max + (cost?.max ?? 0) }), { min: 0, max: 0 });
}

/** Cycles of one pass of the loop that the last jump back to the start of the block closes. */
function loopNote(block: readonly ListingEntry[]): string {
  const start = block[0]!.address;
  const last = block.map(targetOf).lastIndexOf(start);
  if (last < 0) return "";
  const back = block[last]!;
  const { min, max } = cycleSum(block.slice(0, last).map((entry) => {
    const target = isBranch(entry) ? targetOf(entry)! : start;
    // A branch out of the loop is not taken while the loop goes on.
    return target < start || target > back.address ? { min: entry.cycles!, max: entry.cycles! } : cyclesOf(entry);
  }));
  const jump = cyclesOf(back)!.max;
  return `; loop to line ${back.line}: ${range(min + jump, max + jump)} cycles per pass`;
}

function partText(name: string, entries: readonly ListingEntry[]): string {
  if (entries.length === 0) return `${name}: no line of the program has this name, number or address.`;
  const first = entries[0]!;
  const last = entries[entries.length - 1]!;
  const bytes = entries.reduce((sum, entry) => sum + entry.byteCount, 0);
  const { min, max } = cycleSum(entries.map(cyclesOf));
  const cycles = max === 0 ? "" : `, ${range(min, max)} cycles when each line runs once${entries.some((entry) => entry.bytes[0] === 0x20 && entry.cycles !== undefined) ? ", without the routines that JSR calls" : ""}`;
  const shown = entries.slice(0, MAX_PART_LINES);
  return [
    `${name}: ${basename(first.file)} line${first.line === last.line ? "" : "s"} ${range(first.line, last.line)}, ${hex(first.address)}-${hex(last.address + Math.max(last.byteCount, 1) - 1)}, ${bytes} bytes${cycles}${loopNote(entries)}`,
    ...shown.map((entry) => `  ${rowText(entry)}`),
    ...(entries.length > shown.length ? [`  ${entries.length - shown.length} more lines`] : []),
  ].join("\n");
}

/** The lines that one item names: a label, `$C020`, `120`, `120-160` or `file.asm:120-160`. */
function part(item: string, main: string, entries: readonly ListingEntry[], symbols: ReadonlyMap<string, number>, labels: ReadonlySet<number>): string {
  const lines = /^(?:(.+):)?(\d+)(?:-(\d+))?$/.exec(item);
  if (lines) {
    const [, file, from, to] = lines;
    return partText(item, entries.filter((entry) => (file ? basename(entry.file) === basename(file) : entry.file === main)
      && entry.line >= Number(from) && entry.line <= Number(to ?? from)));
  }
  const address = /^\$[0-9a-f]{1,4}$/i.test(item) ? Number.parseInt(item.slice(1), 16) : symbols.get(item);
  if (address === undefined) {
    const known = [...symbols.keys()].filter((name) => name.toLowerCase().includes(item.toLowerCase())).slice(0, 5);
    return `${item}: no such label${known.length > 0 ? `; there are ${known.join(", ")}` : ""}.`;
  }
  // An address inside an instruction or a table belongs to the line that holds it.
  const holder = entries.find((entry) => address >= entry.address && address < entry.address + entry.byteCount);
  if (holder && holder.address !== address) return partText(item, [holder]);
  const block = blockAt(entries, address, labels);
  return block.length === 0 && symbols.has(item) ? `${item} = ${hex(address)}, outside the program.` : partText(item, block);
}

export interface ListingRequest {
  readonly entries: readonly ListingEntry[];
  readonly symbols: ReadonlyMap<string, number>;
  readonly prg: Uint8Array;
  /** The source file; undefined for a source passed as text. */
  readonly fileName?: string;
  /** true, or the parts that the caller wants to read, separated by commas. */
  readonly listing: true | string;
}

export interface ListingAnswer {
  readonly files: { readonly prg: string; readonly labels: string; readonly listing: string } | undefined;
  readonly text: string;
}

/** Places in the program and numbers apart, so that a later debug call does not take a number for the name of a place. */
function placesAndNumbers(symbols: ReadonlyMap<string, number>): [ReadonlyMap<string, number>, ReadonlyMap<string, number>] {
  const constants = constantsOf(symbols);
  const of = (isNumber: boolean) => new Map([...symbols].filter(([name]) => constants.has(name) === isNumber));
  return [of(false), of(true)];
}

/** Writes PRG, label file and listing to a new folder and returns the paths with the parts that were asked for. */
export async function answerListing({ entries, symbols, prg, fileName, listing }: ListingRequest): Promise<ListingAnswer> {
  const whole = listingText(entries);
  let files: ListingAnswer["files"];
  let head: string;
  try {
    const folder = await createDefaultRunDirectory("asm");
    const stem = join(folder, fileName ? basename(fileName, extname(fileName)) : "program");
    files = { prg: `${stem}.prg`, labels: `${stem}.labels`, listing: `${stem}.lst` };
    await Promise.all([writeFile(files.prg, prg), writeFile(files.labels, viceLabelText(...placesAndNumbers(symbols))), writeFile(files.listing, `${whole}\n`)]);
    head = `Files: ${stem}.prg, .labels (a symbolsFile) and .lst (line, address, bytes, cycles | source).`;
  } catch (error) {
    // The program runs already, so the answer still names what was asked for.
    files = undefined;
    head = `The listing could not be written: ${error instanceof Error ? error.message : String(error)}.`;
  }
  if (listing !== true) {
    const labels = new Set(symbols.values());
    const parts: string[] = [];
    let used = 0;
    const items = listing.split(",").map((item) => item.trim()).filter(Boolean);
    for (const [index, item] of items.entries()) {
      const text = part(item, fileName ?? "(input)", entries, symbols, labels);
      if (used > 0 && used + text.length > PARTS_CHARS) { parts.push(`No space for ${items.slice(index).join(", ")}: read the .lst file.`); break; }
      parts.push(text);
      used += text.length;
    }
    return { files, text: [head, ...parts].join("\n") };
  }
  if (whole.length <= WHOLE_LISTING_CHARS) return { files, text: `${head}\n${whole}` };
  return { files, text: `${head} ${entries.length} lines; listing: "label,120-140" returns only these parts.` };
}
