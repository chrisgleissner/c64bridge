// What the two FLI viewers (fliViewer.ts, fliStripViewer.ts) share: an assembler, and the timing of the video standards.

/**
 * Per video standard: the cycles of a raster line, the cycles that the double interrupt needs before it compares $D012
 * (`settle`), and those from there to the code of the second picture line, with one sprite (`lead`), with two
 * (`leadWithTwoSprites`) and without one (`leadWithoutSprite`). The last four were measured with x64sc.
 */
export const FLI_STANDARDS = {
  pal: { cycles: 63, settle: 44, lead: 253, leadWithTwoSprites: 251, leadWithoutSprite: 258 },
  ntsc: { cycles: 65, settle: 46, lead: 261, leadWithTwoSprites: 259, leadWithoutSprite: 266 },
  ntscold: { cycles: 64, settle: 45, lead: 257, leadWithTwoSprites: 255, leadWithoutSprite: 262 },
} as const;
export type FliStandard = keyof typeof FLI_STANDARDS;

export const word = (value: number): [number, number] => [value & 0xff, value >> 8];

/** Machine code at a fixed address. */
export class Code {
  readonly bytes: number[] = [];
  constructor(private readonly origin: number) {}
  get here(): number { return this.origin + this.bytes.length; }
  add(...bytes: number[]): void { this.bytes.push(...bytes); }
  lda(value: number): void { this.add(0xa9, value); }
  sta(address: number): void { this.add(0x8d, ...word(address)); }
  poke(value: number, address: number): void { this.lda(value); this.sta(address); }
  /** Instructions of exactly `cycles` cycles that change only flags. */
  wait(cycles: number): void {
    if (cycles === 1 || cycles < 0) throw new Error(`cannot wait ${cycles} cycles`);
    let left = cycles;
    if (left & 1) { this.add(0x24, 0xea); left -= 3; } // BIT $EA
    for (; left > 0; left -= 2) this.add(0xea); // NOP
  }
  branch(opcode: number, target: number): void { this.add(opcode, (target - this.here - 2) & 0xff); }
}

/** The raster line of the first picture line, and the one of the interrupt. */
export const FIRST_LINE = 51;
export const IRQ_LINE = 45;
