import { VIC_KINDS, type ManifestSegment, type Port01Phase } from "./manifest.js";

/** Output that an adapter placed: a named segment or section, or an unnamed block (every address inclusive). */
export interface PlacedRange {
  name?: string;
  start: number;
  end: number;
  /** Bytes written or reserved; less than the extent when the block has gaps. */
  bytes: number;
}

export interface SegmentUsage {
  name: string;
  start: number;
  end: number;
  kind: string;
  size: number;
  used: number;
  free: number;
  budget?: number;
  /** Bytes used now minus bytes used in the previous build; absent without a previous build. */
  change?: number;
}

export interface Finding {
  severity: "error" | "warning";
  code: "overlap" | "undeclared" | "budget" | "vic_bank" | "vic_charrom" | "rom_shadow" | "system_area" | "io_load" | "no_start_line";
  message: string;
  segment?: string;
  /** First offending address. */
  address?: string;
}

export interface Overlap {
  a: string;
  b: string;
  start: string;
  end: string;
}

export interface MemoryMap {
  segments: SegmentUsage[];
  freeBytes: number;
  overlaps: Overlap[];
  findings: Finding[];
}

export const hex = (value: number): string => `$${value.toString(16).toUpperCase().padStart(4, "0")}`;
const range = (start: number, end: number): string => `${hex(start)}-${hex(end)}`;

/** Declared ranges that overlap, for a manifest check before any tool runs. */
export function findOverlaps(segments: readonly ManifestSegment[]): Overlap[] {
  const result: Overlap[] = [];
  for (let i = 0; i < segments.length; i++) {
    for (let j = i + 1; j < segments.length; j++) {
      const a = segments[i]!;
      const b = segments[j]!;
      const start = Math.max(a.start, b.start);
      const end = Math.min(a.end, b.end);
      if (start <= end) result.push({ a: a.name, b: b.name, start: hex(start), end: hex(end) });
    }
  }
  return result;
}

/** Address ranges that the CPU does not see as RAM for a `$01` value, with what covers them. */
export function coveredByRom(port01: number): ReadonlyArray<{ start: number; end: number; what: string }> {
  const loram = (port01 & 1) !== 0;
  const hiram = (port01 & 2) !== 0;
  const charen = (port01 & 4) !== 0;
  const covered: Array<{ start: number; end: number; what: string }> = [];
  if (loram && hiram) covered.push({ start: 0xa000, end: 0xbfff, what: "BASIC ROM" });
  if (loram || hiram) covered.push({ start: 0xd000, end: 0xdfff, what: charen ? "I/O" : "character ROM" });
  if (hiram) covered.push({ start: 0xe000, end: 0xffff, what: "KERNAL ROM" });
  return covered;
}

/** First address of the bank: bank 0 is $0000-$3FFF, bank 1 $4000-$7FFF, bank 2 $8000-$BFFF, bank 3 $C000-$FFFF. */
export function vicBankStart(bank: number): number {
  return bank * 0x4000;
}

/** Bytes of an unnamed block inside declared ranges; a block with gaps is credited in proportion to its extent. */
function covering(p: PlacedRange, segments: readonly ManifestSegment[]): number {
  let total = 0;
  for (const seg of segments) total += Math.max(0, Math.min(p.end, seg.end) - Math.max(p.start, seg.start) + 1);
  return Math.min(total, p.bytes);
}

function firstUncovered(p: PlacedRange, segments: readonly ManifestSegment[]): number {
  for (let a = p.start; a <= p.end; a++) {
    if (!segments.some((seg) => a >= seg.start && a <= seg.end)) return a;
  }
  return p.start;
}

export interface MemoryMapInput {
  segments: readonly ManifestSegment[];
  placed: readonly PlacedRange[];
  vicBank: number;
  port01Plan: readonly Port01Phase[];
  /** Bytes used per segment name in the previous build. */
  previous?: Readonly<Record<string, number>>;
}

/**
 * Segment sizes, free bytes, overlaps and findings. A placed range with a name counts for the segment of that name;
 * an unnamed one counts for each declared segment as its intersection with the segment's range.
 */
export function buildMemoryMap(input: MemoryMapInput): MemoryMap {
  const findings: Finding[] = [];
  const overlaps = findOverlaps(input.segments);
  for (const o of overlaps) {
    findings.push({ severity: "error", code: "overlap", segment: o.a, address: o.start, message: `Segments ${o.a} and ${o.b} overlap at ${o.start}-${o.end}.` });
  }
  if (input.segments.length > 0) {
    for (const p of input.placed) {
      const declared = p.name === undefined ? undefined : input.segments.find((seg) => seg.name === p.name);
      if (p.name !== undefined && !declared) {
        findings.push({ severity: "error", code: "undeclared", segment: p.name, address: hex(p.start), message: `The tool placed ${p.bytes} bytes at ${range(p.start, p.end)} in ${p.name}, which is not a segment of the manifest.` });
      } else if (declared) {
        if (p.start < declared.start || p.end > declared.end) {
          const bad = p.start < declared.start ? p.start : declared.end + 1;
          findings.push({ severity: "error", code: "undeclared", segment: declared.name, address: hex(bad), message: `Output of ${declared.name} at ${range(p.start, p.end)} lies outside its range ${range(declared.start, declared.end)}.` });
        }
      } else {
        const covered = covering(p, input.segments);
        if (covered < p.bytes) {
          const first = firstUncovered(p, input.segments);
          findings.push({ severity: "error", code: "undeclared", address: hex(first), message: `${p.bytes - covered} bytes of output at ${range(p.start, p.end)} are not in any declared segment; first uncovered address ${hex(first)}.` });
        }
      }
    }
  }
  const bankStart = vicBankStart(input.vicBank);
  const bankEnd = bankStart + 0x3fff;
  const usages: SegmentUsage[] = [];
  for (const seg of input.segments) {
    let used = 0;
    for (const p of input.placed) {
      if (p.name !== undefined) {
        if (p.name === seg.name) used += p.bytes;
      } else {
        const overlap = Math.min(p.end, seg.end) - Math.max(p.start, seg.start) + 1;
        if (overlap > 0) used += Math.min(overlap, p.bytes);
      }
    }
    const size = seg.end - seg.start + 1;
    const previous = input.previous?.[seg.name];
    usages.push({
      name: seg.name, start: seg.start, end: seg.end, kind: seg.kind, size, used, free: size - used,
      ...(seg.budget !== undefined ? { budget: seg.budget } : {}),
      ...(previous !== undefined ? { change: used - previous } : {}),
    });
    if (seg.budget !== undefined && used > seg.budget) {
      findings.push({ severity: "error", code: "budget", segment: seg.name, message: `Segment ${seg.name} uses ${used} bytes, ${used - seg.budget} bytes over its budget of ${seg.budget}.` });
    }
    if (VIC_KINDS.has(seg.kind)) {
      if (seg.start < bankStart || seg.end > bankEnd) {
        const bad = seg.start < bankStart ? seg.start : bankEnd + 1;
        findings.push({
          severity: "error", code: "vic_bank", segment: seg.name, address: hex(bad),
          message: `Segment ${seg.name} (${seg.kind}, ${range(seg.start, seg.end)}) is not inside VIC bank ${input.vicBank} (${range(bankStart, bankEnd)}); first address outside: ${hex(bad)}.`,
        });
      } else if (input.vicBank === 0 || input.vicBank === 2) {
        const shadowStart = bankStart + 0x1000;
        const shadowEnd = bankStart + 0x1fff;
        const start = Math.max(seg.start, shadowStart);
        if (start <= Math.min(seg.end, shadowEnd)) {
          findings.push({
            severity: "error", code: "vic_charrom", segment: seg.name, address: hex(start),
            message: `Segment ${seg.name} (${seg.kind}) covers ${hex(start)}, where VIC bank ${input.vicBank} sees the character ROM (${range(shadowStart, shadowEnd)}) instead of RAM.`,
          });
        }
      }
    } else {
      for (const plan of input.port01Plan) {
        if (seg.phases && !seg.phases.includes(plan.phase)) continue;
        for (const cover of coveredByRom(plan.value)) {
          const start = Math.max(seg.start, cover.start);
          if (start > Math.min(seg.end, cover.end)) continue;
          const code = seg.kind === "code";
          findings.push({
            severity: code ? "error" : "warning", code: "rom_shadow", segment: seg.name, address: hex(start),
            message: `Segment ${seg.name} (${seg.kind}) covers ${hex(start)}, which is ${cover.what} for the CPU in phase ${plan.phase} ($01=$${plan.value.toString(16).toUpperCase().padStart(2, "0")}); ${code ? "the code cannot run there" : "the CPU reads the ROM, not the data"}.`,
          });
        }
      }
    }
  }
  return {
    segments: usages,
    freeBytes: usages.reduce((sum, s) => sum + s.free, 0),
    overlaps,
    findings,
  };
}
