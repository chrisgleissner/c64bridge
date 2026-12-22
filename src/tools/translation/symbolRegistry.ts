/**
 * In-process symbol registry for VICE debug sessions.
 * Maps addresses to label names so the disassembler can annotate output.
 * Cleared and repopulated each time a new program is loaded.
 */

const viceAddressToLabel: Map<number, string> & { exactOnly?: ReadonlySet<number> } = new Map<number, string>();
// Every registered name, including several names for one address (the address
// map keeps only the last one). A repeated name keeps its last address.
const viceNameToAddress = new Map<string, number>();

/** Name to address, with the names among them that the source defines as numbers (`BONUS = 2100`, `lives = $02`). */
export class SymbolTable extends Map<string, number> {
  readonly constants = new Set<string>();
}

/** The names that are numbers and not places in the program, where the source of the symbols tells them apart. */
export function constantsOf(symbols: unknown): ReadonlySet<string> {
  return symbols instanceof SymbolTable ? symbols.constants : new Set();
}

/** Names by address. An address in `exactOnly` has a constant as its name, which says nothing about the addresses above it. */
export type AddressNames = ReadonlyMap<number, string> & { readonly exactOnly?: ReadonlySet<number> };

/** Constants here are usually variables and registers; elsewhere, and at the CPU port, the number is as likely a length, a score or a colour. */
const constantIsPlace = (address: number) => (address >= 0x02 && address <= 0xff) || (address >= 0xd000 && address <= 0xdfff);

/**
 * The name of each address; the last label of an address wins. A constant names an address only without a label there, and
 * two constants give both names, because `score = $07` and `yellow = 7` look the same. Three or more give none.
 */
export function namesByAddress(symbols: Iterable<readonly [string, number]>): Map<number, string> & { exactOnly: ReadonlySet<number> } {
  const constants = constantsOf(symbols);
  const names = new Map<number, string>();
  const shared = new Map<number, string[]>();
  for (const [name, address] of symbols) {
    // The names of a linker (__MAIN_SIZE__, __STACKSIZE__) are sizes and limits, not places in the program.
    if (address < 0 || address > 0xffff || /^__\w+__$/.test(name)) continue;
    if (!constants.has(name)) names.set(address, name);
    else if (constantIsPlace(address)) shared.set(address, [...(shared.get(address) ?? []), name]);
  }
  const exactOnly = new Set<number>();
  for (const [address, found] of shared) {
    if (names.has(address) || found.length > 2) continue;
    names.set(address, found.join("/"));
    exactOnly.add(address);
  }
  return Object.assign(names, { exactOnly });
}

/** Named address ranges of the program that last loaded its symbols (a `c64_project build`); empty otherwise. */
export interface ProgramSegment {
  readonly name: string;
  readonly start: number;
  readonly end: number;
}
let programSegments: readonly ProgramSegment[] = [];

/** The bytes of the program that last loaded its symbols, as they were before it ran. */
export interface ProgramImage {
  readonly address: number;
  readonly bytes: Uint8Array;
  readonly entry: number;
  /** The program may give the memory of its start-up code to something else, so changes there are no damage. */
  readonly reusesStart?: boolean;
}
let programImage: ProgramImage | undefined;

/** Call it after `setViceSymbols`, which clears it. */
export function setProgramImage(image: ProgramImage): void {
  programImage = { ...image, bytes: Uint8Array.from(image.bytes) };
}

export function getProgramImage(): ProgramImage | undefined {
  return programImage;
}

/** Replaces the segments; call it after `setViceSymbols`, which clears them. */
export function setProgramSegments(segments: readonly ProgramSegment[]): void {
  programSegments = segments.map((s) => ({ ...s }));
}

export function getProgramSegments(): readonly ProgramSegment[] {
  return programSegments;
}

export function setViceSymbols(nameToAddress: Iterable<readonly [string, number]>): void {
  viceAddressToLabel.clear();
  viceNameToAddress.clear();
  programSegments = [];
  programImage = undefined;
  // An iterator can be read only once.
  const symbols = nameToAddress instanceof Map ? nameToAddress as ReadonlyMap<string, number> : new Map(nameToAddress);
  const names = namesByAddress(symbols);
  for (const [address, name] of names) viceAddressToLabel.set(address, name);
  viceAddressToLabel.exactOnly = names.exactOnly;
  for (const [name, address] of symbols) if (address >= 0 && address <= 0xffff) viceNameToAddress.set(name, address);
}

export function getViceSymbol(address: number): string | undefined {
  return viceAddressToLabel.get(address);
}

export function getSymbolAddress(name: string): number | undefined {
  return viceNameToAddress.get(name);
}

export function clearViceSymbols(): void {
  viceAddressToLabel.clear();
  viceNameToAddress.clear();
  programSegments = [];
  programImage = undefined;
}

/** Every registered label name with its address. */
export function getViceSymbolNames(): ReadonlyMap<string, number> {
  return viceNameToAddress;
}

export function getViceSymbols(): AddressNames {
  return viceAddressToLabel;
}

/** Formats accepted by parseSymbolFile, for warnings and descriptions. */
export const SYMBOL_FILE_FORMATS = "VICE 'al C:0810 .name', 64tass/ACME 'name = $0810', KickAssembler '.label name=$0810'";

/** Headings in the label file of `c64_project build`. The monitor of VICE takes a line that begins with `;` as a comment. */
export const CONSTANTS_HEADING = "; constants: numbers, not places in the program";
export const LABELS_HEADING = "; labels";

function parseAssignedAddress(text: string): number | undefined {
  // Hex needs a $ or 0x prefix; bare digits are decimal, as 64tass and ACME emit them.
  const hexMatch = /^(?:\$|0x)([0-9A-Fa-f]+)$/i.exec(text);
  if (hexMatch) return parseInt(hexMatch[1]!, 16);
  if (/^[0-9]+$/.test(text)) return parseInt(text, 10);
  return undefined;
}

/**
 * Parse a symbol/label file into a name->address map.
 *
 * Supported line formats (unrecognised lines are ignored):
 *   VICE:         al C:0810 .main | add_label 0x0810 .main (bare digits are hex)
 *   64tass, ACME: main = $0810 | main = 2064 (bare digits are decimal)
 *   KickAssembler: .label main=$0810 (.namespace lines and braces are ignored)
 *
 * The names between the comment lines of `c64_project build` (CONSTANTS_HEADING, LABELS_HEADING) are constants.
 */
export function parseSymbolFile(content: string): SymbolTable {
  const symbols = new SymbolTable();
  let constants = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === CONSTANTS_HEADING || line === LABELS_HEADING) constants = line === CONSTANTS_HEADING;
    if (!line || line.startsWith(";") || line.startsWith("#") || line.startsWith("//")) continue;
    let name: string | undefined;
    let addr: number | undefined;
    const vice = /^(?:add_label|al)\s+(?:[A-Za-z]+:)?(?:0x|\$)?([0-9A-Fa-f]+)\s+\.?(\S+)/i.exec(line);
    if (vice) {
      addr = parseInt(vice[1]!, 16);
      name = vice[2]!;
    } else {
      const assigned = /^(?:\.label\s+)?([A-Za-z_.][\w.]*)\s*=\s*(\S+?)\s*(?:[;].*)?$/.exec(line);
      if (assigned) {
        name = assigned[1]!;
        addr = parseAssignedAddress(assigned[2]!);
      }
    }
    if (name && addr !== undefined && !isNaN(addr) && addr >= 0 && addr <= 0xffff) {
      symbols.set(name, addr);
      if (constants) symbols.constants.add(name); else symbols.constants.delete(name);
    }
  }
  return symbols;
}

export const parseViceSymbolFile = parseSymbolFile;
