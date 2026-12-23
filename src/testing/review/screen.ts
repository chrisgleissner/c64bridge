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

/** Rows that the beam read while the program copied them: a part had moved already, the rest stood at the old place. */
export interface TornRow {
  /** The instruction that copied them. */
  readonly pc: number;
  readonly row: number;
  readonly line: number;
  readonly frames: Set<number>;
}

/** Pixels from one frame to the next, right and down positive. */
export interface Step { readonly dx: number; readonly dy: number }

/** What a row of the screen did from the frame before: the steps that its characters allow, or why nothing can be said. */
export type RowStep = readonly Step[] | "empty" | "changed";

const ROWS = 25;
const COLUMNS = 40;
export const SCREEN_ROWS = ROWS;
/** A character that comes back later than this, in frames, was meant to be away: an object moved over it, or it blinks. */
const LONGEST_GAP = 0.5;
/** Cycles between two stores of a loop that copies a row, bad lines included. */
const COPYING = 200;
/** Where the characters of a row can come from, in columns and lines. A program that scrolls faster moves nothing smoothly. */
const SHIFTS = [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1], [-2, 0], [2, 0]] as const;
/** In the log: the shifts that fit as bits, or this. */
const EMPTY = 0x80;
/** Values of the log for each row: shifts, fine scroll sideways, and down for a shift by 0, -1 and 1 lines. */
const FIELDS = 5;
const MOST_FRAMES = 20_000;

export class ScreenWatch {
  readonly flicker = new Map<number, FlickerRecord>();
  readonly torn = new Map<string, TornRow>();
  /** Frames that were compared with the one before, and for each of them the values of all rows. */
  readonly compared: number[] = [];
  private log = new Int8Array(ROWS * FIELDS * 64);
  /** The instruction that wrote the characters of each row last. */
  readonly writers = new Uint16Array(ROWS);
  /** Characters that were changed, by frame. */
  readonly drawn = new Map<number, number>();
  /** Frames in which a bitmap was shown, and those with the display switched off. */
  readonly bitmap: number[] = [];
  readonly off: number[] = [];
  /** The last store to each row. */
  private readonly lastCell = new Int16Array(ROWS).fill(-2);
  private readonly lastCycle = new Float64Array(ROWS).fill(Number.NEGATIVE_INFINITY);
  private readonly lastPc = new Int32Array(ROWS).fill(-1);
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
    if (!this.text) return;
    const row = Math.floor(cell / COLUMNS);
    const last = this.lastCycle[row]!;
    if (last < this.top + this.readAt(row) && pc === this.lastPc[row] && Math.abs(cell - this.lastCell[row]!) === 1 && cycle - last < COPYING) this.copies(cell, this.lastCell[row]!, last, cycle, frame, pc);
    this.lastCell[row] = cell; this.lastCycle[row] = cycle; this.lastPc[row] = pc;
    if (before === value) return;
    this.writers[row] = pc;
    this.drawn.set(frame, (this.drawn.get(frame) ?? 0) + 1);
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

  /** Two stores of a loop. When the beam has read the row between them, it saw a part of the copy: does that show? */
  private copies(cell: number, lastCell: number, lastCycle: number, cycle: number, frame: number, pc: number): void {
    const row = Math.floor(cell / COLUMNS);
    const read = this.top + this.readAt(row);
    if (lastCycle >= read || cycle < read || !this.shown || !this.shownBefore) return;
    // After the last row the two pictures have changed places.
    const [now, then] = this.next === Number.POSITIVE_INFINITY ? [this.before, this.seen] : [this.seen, this.before];
    const from = row * COLUMNS;
    const column = cell - from;
    const [copied, left] = cell > lastCell ? [[0, column], [column, COLUMNS]] as const : [[column + 1, COLUMNS], [0, column + 1]] as const;
    const wrong = ([start, end]: readonly [number, number], columns: number, lines: number, other = now) => {
      let count = 0;
      if (row - lines < 0 || row - lines >= ROWS) return COLUMNS;
      for (let at = Math.max(start, columns); at < Math.min(end, COLUMNS + columns); at += 1) if (other[from + at] !== then[from + at - columns - lines * COLUMNS]) count += 1;
      return count;
    };
    // Blanks are found everywhere: a row that is erased has not moved.
    let changes = 0;
    for (let at = copied[0] + 1; at < copied[1]; at += 1) if (now[from + at] !== now[from + at - 1]) changes += 1;
    if (changes < 3) return;
    // The copied part has moved, the rest has not, and it would look different at its new place.
    if (wrong(left, 0, 0) > 0 || wrong(copied, 0, 0) < 3) return;
    if (!SHIFTS.slice(1).some(([columns, lines]) => wrong(copied, columns, lines) <= 1 && wrong(left, columns, lines, then) >= 2)) return;
    const key = `${pc},${row}`;
    let record = this.torn.get(key);
    if (!record) { record = { pc, row, line: Math.floor(this.readAt(row) / this.cyclesPerLine), frames: new Set() }; this.torn.set(key, record); }
    record.frames.add(frame);
  }

  /** The beam has reached the row. */
  read(frame: number): void {
    const { row } = this;
    if (row === 0) {
      this.shown = this.text;
      if ((this.io[0x11]! & 0x10) === 0) this.off.push(frame); else if (this.io[0x11]! & 0x20) this.bitmap.push(frame);
    }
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
    const index = this.compared.length;
    if (index >= MOST_FRAMES) return;
    this.compared.push(frame);
    const size = ROWS * FIELDS;
    if ((index + 1) * size > this.log.length) { const larger = new Int8Array(this.log.length * 2); larger.set(this.log); this.log = larger; }
    const { fine, fineBefore, log } = this;
    for (let row = 0; row < ROWS; row += 1) {
      const at = index * size + row * FIELDS;
      log[at] = this.shiftsOf(row);
      log[at + 1] = fine[row * 2]! - fineBefore[row * 2]!;
      const down = fine[row * 2 + 1]!;
      log[at + 2] = down - fineBefore[row * 2 + 1]!;
      log[at + 3] = row < ROWS - 1 ? down - fineBefore[row * 2 + 3]! : 0;
      log[at + 4] = row > 0 ? down - fineBefore[row * 2 - 1]! : 0;
    }
  }

  /** What `row` did in the frame `compared[index]`. A pattern that repeats allows more than one step. */
  step(index: number, row: number): RowStep {
    const at = (index * ROWS + row) * FIELDS;
    const { log } = this;
    const shifts = log[at]! & 0xff;
    if (shifts === EMPTY) return "empty";
    if (shifts === 0) return "changed";
    return SHIFTS.flatMap(([columns, lines], shift) => ((shifts >> shift) & 1) === 0 ? [] : [{ dx: columns * 8 + log[at + 1]!, dy: lines * 8 + log[at + (lines === 0 ? 2 : lines < 0 ? 3 : 4)]! }]);
  }

  /** Whether the characters of `row` were moved in the frame `compared[index]`. */
  shifted(index: number, row: number): boolean {
    const shifts = this.log[(index * ROWS + row) * FIELDS]! & 0xff;
    return shifts !== EMPTY && shifts !== 0 && (shifts & 1) === 0;
  }

  /** The shifts that lead from the row a frame ago to this one, as bits. EMPTY for a row without a pattern. */
  private shiftsOf(row: number): number {
    const { seen, before } = this;
    const at = row * COLUMNS;
    let changes = 0;
    for (let column = 1; column < COLUMNS; column += 1) if (seen[at + column] !== seen[at + column - 1]) changes += 1;
    if (changes < 4) return EMPTY;
    let found = 0;
    SHIFTS.forEach(([columns, lines], shift) => {
      const from = (row - lines) * COLUMNS;
      if (from < 0 || from >= ROWS * COLUMNS) return;
      let wrong = 0;
      const end = COLUMNS + Math.min(0, columns);
      for (let column = Math.max(0, columns); column < end; column += 1) if (seen[at + column] !== before[from + column - columns]) wrong += 1;
      // New characters come in at the edge; one or two may differ because an object moves over the row.
      if (wrong <= 2) found |= 1 << shift;
    });
    return found;
  }
}
