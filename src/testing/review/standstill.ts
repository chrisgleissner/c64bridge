/**
 * Whether the main program can still get anywhere. When it comes to an instruction with the registers and the variables that
 * it had there before, and meanwhile it wrote nothing that shows and read nothing that changes by itself, it does the same
 * for ever: the CPU has no other state. This is a proof and no guess from the time that has gone by; only an interrupt
 * handler that writes to what the loop reads could end it.
 */
export class Standstill {
  /** The instructions between two equal states, and the memory that they read. */
  readonly places = new Set<number>();
  readonly reads = new Set<number>();
  /** ROM code belongs to the loop. */
  rom = false;
  /** How often the same state came again. */
  private turns = 0;
  private last = Number.NaN;
  private period = 0;
  private state = "";
  private pc = -1;
  private count = 0;
  /** Instructions after which the search begins anew at another place, for a loop that is entered later or is longer. */
  private limit = 64;
  /** Sum of all changes of variables, which is 0 when they have their old values again. */
  private changes = 0;
  private spoiled = false;

  /** The instruction at `pc` is next. */
  next(pc: number, a: number, x: number, y: number, sp: number, flags: number, cycle: number, system: boolean): void {
    if (pc === this.pc && !this.spoiled && this.changes === 0 && this.state === `${a},${x},${y},${sp},${flags}`) {
      this.turns += 1;
      this.period = cycle - this.last;
      this.last = cycle;
      this.count = 0;
    } else if (this.spoiled || this.count >= this.limit) {
      if (!this.spoiled) this.limit = Math.min(this.limit * 2, 4_000_000);
      this.pc = pc;
      this.state = `${a},${x},${y},${sp},${flags}`;
      this.last = cycle;
      this.turns = this.count = this.changes = 0;
      this.spoiled = this.rom = false;
      this.places.clear();
      this.reads.clear();
    }
    this.count += 1;
    this.places.add(pc);
    this.rom ||= system;
  }

  /** The main program has changed a byte of the zero page or of the stack. */
  changed(address: number, by: number): void { this.changes += by * (address * 257 + 1); }

  /** Something happened that shows, or that depends on the time. */
  spoil(): void { this.spoiled = true; }

  /** The main program is still in the loop at `cycle`. */
  holds(cycle: number, frameCycles: number): boolean { return this.turns >= 3 && !this.spoiled && cycle - this.last <= Math.max(3 * this.period, frameCycles); }
}
