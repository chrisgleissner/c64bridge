/**
 * A test puts its keys into the buffer of the KERNAL. On a C64 they come from there only when the keyboard is scanned, by
 * the KERNAL at $EA87 or by a read of $DC01: an own interrupt that ends with `jmp $ea81` leaves a dead keyboard.
 */
const QUIET = 25;
/** The interrupt of the KERNAL scans about once per frame. */
const PAUSE = 3;

export const DEAD_KEYBOARD = "The keyboard is dead: the test puts its keys into the buffer of the KERNAL and the program took them, but nothing scans the keyboard, so no key works on a C64. An own interrupt must call $FF9F, or end with jmp $EA31";

export class KeyboardWatch {
  /** Frames without a scan. */
  private quiet = 0;
  private given = false;
  /** The program took a key in the middle of a time without a scan. */
  dead = false;

  /** Enough is known for a first key: the keyboard is scanned, or it was not for some frames. */
  known = false;
  /** More frames have to be seen for a verdict. */
  get open(): boolean { return this.given && !this.dead; }

  /** One frame went by. */
  frame(scanned: boolean, keysWaiting: boolean): void {
    this.quiet = scanned ? 0 : this.quiet + 1;
    this.known = scanned || this.quiet >= PAUSE;
    if (scanned) this.given = false;
    if (this.given && !keysWaiting && this.quiet >= QUIET) this.dead = true;
  }

  /** Frames went by that nobody looked at. */
  skip(): void {
    this.quiet = 0;
    this.known = false;
    this.given = false;
  }

  /** A key was put into the buffer. A program that turns the interrupts off after it took the key is no such case. */
  key(): void { if (this.quiet >= PAUSE) this.given = true; }
}
