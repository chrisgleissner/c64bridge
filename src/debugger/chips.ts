/**
 * Interrupt state of the VIC-II and the CIAs. The CIA interrupt masks, the timer latches and the raster compare line
 * cannot be read back through the bus, so they are taken from a VICE snapshot file.
 */
import { hex2 } from "./flow.js";

export interface CiaState {
  /** Enabled sources: bit 0 timer A, 1 timer B, 2 TOD alarm, 3 serial, 4 FLAG. */
  readonly mask: number;
  readonly pending: number;
  readonly controlA: number;
  readonly controlB: number;
  readonly latchA: number;
  readonly latchB: number;
}

export interface ChipState {
  readonly vicMask: number;
  readonly vicPending: number;
  readonly rasterLine: number;
  readonly cia1: CiaState;
  readonly cia2: CiaState;
}

const FILE_HEADER = 58;
const MODULE_HEADER = 22;

/** Module data by name; empty for a file that is not a snapshot of the known layout. */
function modules(file: Uint8Array): Map<string, { major: number; data: Buffer }> {
  const buffer = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  const found = new Map<string, { major: number; data: Buffer }>();
  if (buffer.toString("latin1", 0, 18) !== "VICE Snapshot File") return found;
  for (let at = FILE_HEADER; at + MODULE_HEADER <= buffer.length;) {
    const name = buffer.toString("latin1", at, at + 16).replace(/\0.*$/s, "");
    const size = buffer.readUInt32LE(at + 18);
    if (size < MODULE_HEADER) break;
    found.set(name, { major: buffer[at + 16]!, data: buffer.subarray(at + MODULE_HEADER, at + size) });
    at += size;
  }
  return found;
}

/** CIA module version 2: ORA ORB DDRA DDRB, timers, TOD, SDR, mask, CRA, CRB, latches, flags (VICE ciacore.c). */
function cia(data: Buffer): CiaState {
  return { mask: data[13]! & 0x1f, controlA: data[14]!, controlB: data[15]!, latchA: data.readUInt16LE(16), latchB: data.readUInt16LE(18), pending: data[20]! & 0x1f };
}

/** Undefined when the snapshot has another layout, so a newer VICE loses this detail and nothing else. */
export function parseChipState(file: Uint8Array): ChipState | undefined {
  const all = modules(file);
  const [vic, cia1, cia2] = [all.get("VIC-II"), all.get("CIA1"), all.get("CIA2")];
  if (!vic || !cia1 || !cia2 || vic.major !== 1 || cia1.major !== 2 || cia2.major !== 2 || vic.data.length < 83 || cia1.data.length < 21) return undefined;
  // Model byte, 64 registers, cycle, flags and line (4 bytes each), start-of-frame flag, IRQ status, compare line.
  return { vicMask: vic.data[1 + 0x1a]! & 0x0f, vicPending: vic.data[78]! & 0x0f, rasterLine: vic.data.readUInt32LE(79), cia1: cia(cia1.data), cia2: cia(cia2.data) };
}

const VIC_SOURCES = ["raster", "sprite-background", "sprite-sprite", "light pen"];
const CIA_SOURCES = ["timer A", "timer B", "TOD alarm", "serial", "FLAG"];

/** Enabled interrupt sources in words; `irq` for the IRQ line, `nmi` for the NMI line. */
export function interruptSources(chips: ChipState): { irq: string[]; nmi: string[] } {
  const ciaSources = (state: CiaState, name: string) => CIA_SOURCES.flatMap((source, bit) => {
    if (!(state.mask & (1 << bit))) return [];
    const timer = bit === 0 ? [state.controlA, state.latchA] as const : bit === 1 ? [state.controlB, state.latchB] as const : undefined;
    return [`${name} ${source}${timer ? timer[0] & 1 ? ` every ${timer[1] + 1} cycles` : " (stopped)" : ""}`];
  });
  const vic = VIC_SOURCES.flatMap((source, bit) => (chips.vicMask & (1 << bit) ? [`VIC ${source}${bit === 0 ? ` at line ${chips.rasterLine}` : ""}`] : []));
  return { irq: [...vic, ...ciaSources(chips.cia1, "CIA1")], nmi: ciaSources(chips.cia2, "CIA2") };
}

/** Requests that are enabled and not acknowledged. */
export function pendingInterrupts(chips: ChipState): string[] {
  return [
    ...(chips.vicMask & chips.vicPending ? [`VIC ($D019=$${hex2(chips.vicPending)})`] : []),
    ...(chips.cia1.mask & chips.cia1.pending ? ["CIA1"] : []),
  ];
}
