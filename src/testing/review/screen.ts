/**
 * What the beam reads from the text screen. The VIC reads the 40 characters of a row once, on the first line of the row,
 * so a character that is erased and drawn again is seen only when that line passes in between, and a scroller is smooth
 * only when the characters and the fine scroll that hold at that moment fit each other.
 */

/** Characters that the program took off the screen and put back while the beam read their row. */
export interface FlickerRecord {
  /** The instruction that took them off. */
  readonly pc: number;
  readonly frames: Set<number>;
  cells: number;
}

/** A frame in which rows of the screen moved by another distance than before. */
export interface ScrollStep {
  readonly frame: number;
  /** Pixels, right and down positive. */
  readonly dx: number;
  readonly dy: number;
  /** The first of the rows, and all of them as bits. */
  readonly row: number;
  readonly rows: number;
}

const ROWS = 25;
const COLUMNS = 40;
/** A character that comes back later than this, in frames, was meant to be away: an object moved over it, or it blinks. */
const LONGEST_GAP = 0.5;

export class ScreenWatch {
  readonly flicker = new Map<number, FlickerRecord>();
  readonly steps: ScrollStep[] = [];
  /** Rows whose characters were moved at some moment, as bits: they scroll. A row that only swings with the fine scroll does not. */
  scrolling = 0;
  /** Cycle at which the beam reads the next row. */
  next = Number.POSITIVE_INFINITY;
  base = 0x0400;
  private row = 0;
  private top = 0;
  private readonly since = new Float64Array(1000).fill(-1);
  private readonly old = new Uint8Array(1000);
  private readonly by = new Uint16Array(1000);
  private seen = new Uint8Array(1000);
  private before = new Uint8Array(1000);
  private fine = new Int8Array(ROWS * 2);
  private fineBefore = new Int8Array(ROWS * 2);
  private shown = false;
  private shownBefore = false;

  constructor(private readonly ram: Uint8Array, private readonly io: Uint8Array, private readonly cyclesPerLine: number, private readonly frameCycles: number) { this.moved(); }

  /** The program chose another screen or bank. */
  moved(): void {
    const base = (3 - (this.io[0xd00]! & 3)) * 0x4000 + (this.io[0x18]! >> 4) * 0x400;
    if (base === this.base) return;
    this.base = base;
    this.since.fill(-1);
  }

  private get text(): boolean { return (this.io[0x11]! & 0x30) === 0x10; }
  /** Cycle within the frame at which the characters of a row are read. */
  private readAt(row: number): number { return (48 + 8 * row + (this.io[0x11]! & 7)) * this.cyclesPerLine + 14; }

  startFrame(top: number): void {
    this.top = top;
    this.row = 0;
    this.next = top + this.readAt(0);
  }

  write(address: number, before: number, value: number, cycle: number, frame: number, pc: number): void {
    const cell = address - this.base;
    if (before === value || !this.text) return;
    const since = this.since[cell]!;
    if (since >= 0 && value === this.old[cell] && cycle - since < LONGEST_GAP * this.frameCycles) {
      const passed = cycle - this.top - this.readAt(Math.floor(cell / COLUMNS));
      if ((passed < 0 ? passed + this.frameCycles : passed) < cycle - since) {
        const by = this.by[cell]!;
        let record = this.flicker.get(by);
        if (!record) { record = { pc: by, frames: new Set(), cells: 0 }; this.flicker.set(by, record); }
        record.frames.add(frame);
        record.cells += 1;
      }
    }
    this.since[cell] = cycle;
    this.old[cell] = before;
    this.by[cell] = pc;
  }

  /** The beam has reached the row. */
  read(frame: number): void {
    const { row } = this;
    if (row === 0) this.shown = this.text;
    if (this.text) {
      const from = this.base + row * COLUMNS;
      this.seen.set(this.ram.subarray(from, from + COLUMNS), row * COLUMNS);
      this.fine[row * 2] = this.io[0x16]! & 7;
      this.fine[row * 2 + 1] = this.io[0x11]! & 7;
    } else this.shown = false;
    this.row += 1;
    if (this.row < ROWS) {
      this.next = this.top + this.readAt(this.row);
      return;
    }
    this.next = Number.POSITIVE_INFINITY;
    if (this.shown && this.shownBefore) this.compare(frame);
    [this.seen, this.before] = [this.before, this.seen];
    [this.fine, this.fineBefore] = [this.fineBefore, this.fine];
    this.shownBefore = this.shown;
  }

  private compare(frame: number): void {
    const found = new Map<string, { dx: number; dy: number; row: number; rows: number }>();
    for (let row = 0; row < ROWS; row += 1) {
      const shift = this.shiftOf(row);
      if (!shift) continue;
      if (shift.columns !== 0 || shift.lines !== 0) this.scrolling |= 1 << row;
      const dx = shift.columns * 8 + this.fine[row * 2]! - this.fineBefore[row * 2]!;
      const dy = shift.lines * 8 + this.fine[row * 2 + 1]! - this.fineBefore[(row - shift.lines) * 2 + 1]!;
      if (dx === 0 && dy === 0) continue;
      const key = `${dx},${dy}`;
      const known = found.get(key);
      if (known) known.rows |= 1 << row; else found.set(key, { dx, dy, row, rows: 1 << row });
    }
    for (const step of found.values()) this.steps.push({ frame, ...step });
  }

  /** Where the characters of the row were a frame ago. Undefined for a row that says nothing: empty, uniform or new. */
  private shiftOf(row: number): { columns: number; lines: number } | undefined {
    const { seen, before } = this;
    const at = row * COLUMNS;
    let changes = 0;
    for (let column = 1; column < COLUMNS; column += 1) if (seen[at + column] !== seen[at + column - 1]) changes += 1;
    if (changes < 4) return undefined;
    const equal = (columns: number, lines: number) => {
      const from = (row - lines) * COLUMNS;
      if (from < 0 || from >= ROWS * COLUMNS) return false;
      let wrong = 0;
      const first = Math.max(0, columns);
      const end = COLUMNS + Math.min(0, columns);
      for (let column = first; column < end; column += 1) if (seen[at + column] !== before[from + column - columns]) wrong += 1;
      // New characters come in at the edge; one or two may differ because an object moves over the row.
      return wrong <= 2;
    };
    for (const [columns, lines] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1], [-2, 0], [2, 0]] as const) if (equal(columns, lines)) return { columns, lines };
    return undefined;
  }
}
