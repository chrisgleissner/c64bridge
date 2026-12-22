/**
 * In-process symbol registry for VICE debug sessions.
 * Maps addresses to label names so the disassembler can annotate output.
 * Cleared and repopulated each time a new program is loaded.
 */

const viceAddressToLabel = new Map<number, string>();
// Every registered name, including several names for one address (the address
// map keeps only the last one). A repeated name keeps its last address.
const viceNameToAddress = new Map<string, number>();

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
  for (const [name, address] of nameToAddress) {
    if (address >= 0 && address <= 0xffff) {
      // The names of a linker (__MAIN_SIZE__, __STACKSIZE__) are sizes and limits, not places in the program.
      if (!/^__\w+__$/.test(name)) viceAddressToLabel.set(address, name);
      viceNameToAddress.set(name, address);
    }
  }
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

export function getViceSymbols(): ReadonlyMap<number, string> {
  return viceAddressToLabel;
}

/** Formats accepted by parseSymbolFile, for warnings and descriptions. */
export const SYMBOL_FILE_FORMATS = "VICE 'al C:0810 .name', 64tass/ACME 'name = $0810', KickAssembler '.label name=$0810'";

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
 */
export function parseSymbolFile(content: string): Map<string, number> {
  const symbols = new Map<string, number>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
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
    }
  }
  return symbols;
}

export const parseViceSymbolFile = parseSymbolFile;
