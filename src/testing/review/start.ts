/**
 * Whether a program came to its first instruction. A PRG goes into memory and is started with RUN or SYS, as a user would
 * do it; one that loads over what BASIC and the KERNAL need for that, or whose start address holds none of its code,
 * never runs. That is a fault of the program with a cause, and no failure of the check.
 */
import { codePlace, hex4 } from "../../debugger/flow.js";
import type { ProgramImage } from "../../debugger/code.js";
import { parseCpuHistory, type ViceRegisterMetadata } from "../../vice/viceClient.js";
import { FrameClockTimeoutError, ProgramCrashError } from "../scenario.js";
import { inSystem } from "./replay.js";
import { at, type Symbols } from "./verdict.js";

const BASIC_START = 0x0801;
/** Memory below the screen that BASIC and the KERNAL use, and that a start with SYS needs. */
const AREAS = [
  { name: "the zero page", from: 0x0002, to: 0x00ff }, { name: "the stack", from: 0x0100, to: 0x01ff },
  { name: "the input line and variables of BASIC", from: 0x0200, to: 0x02ff }, { name: "the vectors at $0300 to $0333", from: 0x0300, to: 0x0333 },
] as const;

const list = (names: readonly string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
const lastAddress = ({ address, bytes }: ProgramImage) => address + bytes.length - 1;

/** The load range of a program that lies over memory of the system, or undefined. That is a fact and can be wanted. */
export function loadsOver(image: ProgramImage): string | undefined {
  const names = AREAS.filter(({ from, to }) => image.address <= to && lastAddress(image) >= from).map(({ name }) => name);
  return names.length > 0 ? `loads from $${hex4(image.address)} to $${hex4(lastAddress(image))}, over ${list(names)}` : undefined;
}

/**
 * Where the first instruction of the program is awaited. A PRG over the vectors can start itself, at any of its addresses.
 * CHRGET of BASIC lies in the zero page and runs before each program, so a PRG that holds it has only its start address.
 */
export function awaited(image: ProgramImage, entry: number): { readonly address: number; readonly end?: number } {
  const holdsChrget = image.address < 0x8b && lastAddress(image) >= 0x73;
  return image.address >= BASIC_START || holdsChrget ? { address: entry } : { address: image.address, end: lastAddress(image) };
}

/** Why the program did not start. `pc`: where the CPU was instead. */
export interface NoStart { readonly kind: "unreached" | "hidden" | "unloaded"; readonly pc: number }

interface StartMonitor {
  cpuHistoryFrame(count: number): Promise<Buffer>;
  registersGet(memspace?: 0): Promise<ReadonlyArray<{ readonly id: number; readonly value: number }>>;
}

/** So long the machine must have run, in cycles, before a start that did not come is the fault of the program. */
const RAN = 2_000_000;
/** Where BASIC goes for the first statement of a program without SYS in its first line. */
export const FIRST_STATEMENT = 0xa7ae;

/**
 * Lets the machine run to the first instruction of the program; the CPU stands there afterwards. Without an answer the
 * program has started. An error that the program does not explain is thrown.
 */
export async function start(client: StartMonitor, firstFrame: () => Promise<void>, image: ProgramImage, entry: number, metadata: readonly ViceRegisterMetadata[]): Promise<NoStart | undefined> {
  const register = metadata.find(({ name }) => name.toUpperCase() === "PC")?.id;
  const where = async () => (await client.registersGet(0)).find(({ id }) => id === register)?.value ?? 0;
  const history = async (count: number) => parseCpuHistory(await client.cpuHistoryFrame(count), metadata);
  const cycles = async () => Number((await history(1)).pop()?.cycle ?? 0);
  const low = loadsOver(image) !== undefined;
  const before = low ? await cycles() : 0;
  try {
    await firstFrame();
  } catch (error) {
    // Without a cause in the program it can be a slow emulator.
    if (!low || !(error instanceof FrameClockTimeoutError) || (!(error instanceof ProgramCrashError) && await cycles() - before < RAN)) throw error;
    return { kind: "unreached", pc: await where() };
  }
  const pc = await where();
  if (low) {
    // The CPU comes from the ROM: from SYS, or through a vector. From elsewhere it has gone astray.
    const last = (await history(8)).filter((step) => step.pc !== pc).pop();
    if (last && !inSystem(last.pc, 7)) return { kind: "unreached", pc: last.pc };
    return undefined;
  }
  if (entry === FIRST_STATEMENT) return undefined;
  if (hidden(entry)) return image.address === BASIC_START ? undefined : { kind: "hidden", pc };
  return entry < image.address || entry > lastAddress(image) ? { kind: "unloaded", pc } : undefined;
}

/** ROM or chips are in front of the RAM when a program starts. */
const hidden = (address: number) => (address >= 0xa000 && address < 0xc000) || address >= 0xd000;

/** RUN needs a line at $0801: the address of the next one, behind the zero that ends it. */
export function hasBasicLine({ address, bytes }: ProgramImage): boolean {
  const next = (bytes[0]! | (bytes[1]! << 8)) - address;
  return address === BASIC_START && next >= 5 && next <= bytes.length && bytes[next - 1] === 0;
}

const NOT_STARTED = "The program did not start";

export function noStartText({ kind, pc }: NoStart, image: ProgramImage, symbols: Symbols): string {
  const [from, to] = [`$${hex4(image.address)}`, `$${hex4(lastAddress(image))}`];
  if (kind === "hidden") return `${NOT_STARTED}: it loads from ${from} to ${to} into the RAM below the ${image.address >= 0xd000 && image.address < 0xe000 ? "chips" : "ROM"}, and SYS${image.address} executes what lies in front of it. Load it elsewhere and copy it there, or start it from code below $A000 that sets $01 first.`;
  if (kind === "unloaded") return `${NOT_STARTED}: its BASIC line calls SYS${image.entry} ($${hex4(image.entry)}), but the PRG loads only from ${from} to ${to}.`;
  return `${NOT_STARTED}: its PRG ${loadsOver(image)}, which BASIC and the KERNAL need to execute SYS${image.address}. The first byte of the output is ${at(image.address, symbols)}. The CPU was at ${codePlace(pc, symbols)} instead.`;
}

/** For code at $0801 that RUN took for a BASIC program, so that it never ran. */
export function noLineText(image: ProgramImage, symbols: Symbols): string {
  return `${NOT_STARTED}: RUN looks for a BASIC line at $0801, but the output begins there with ${at(image.address, symbols)}. Put a line such as 10 SYS2061 in front of the code.`;
}
