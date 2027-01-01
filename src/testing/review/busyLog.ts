/**
 * The CPU history of a run without its waiting, in pieces for the diagnosis. A game waits for the next frame most of the
 * time, so the last 8,192 instructions are one or two frames of it; without the waiting they are often fifty.
 */
export class BusyLog {
  /** The answer as it grows: the head and the items. */
  private answer = Buffer.alloc(16);
  private count = 0;
  private stride = 0;
  /** The item that was added last and is not finished yet. */
  private last: { readonly frame: Buffer; readonly item: number } | undefined;
  /** The present pass of a wait: from its first item to the last one, all in one answer. */
  private pass: { readonly frame: Buffer; readonly from: number; to: number; readonly spare: boolean } | undefined;
  /** The first pass of the present wait is kept. */
  private entered = false;

  /** `onFull` gets an answer to CPU History Get with about `size` instructions. */
  constructor(private readonly size: number, private readonly onFull: (answer: Buffer) => void) {}

  add(frame: Buffer, item: number, stride: number): void {
    this.last = { frame, item };
    this.stride = stride;
  }

  /** `waited`: the item added last is one of a wait that goes on; `start`: its pass begins there. Of all passes the first and the last one stay. */
  finished(waited: boolean, start: boolean): void {
    const { last, pass } = this;
    if (!last) return;
    this.last = undefined;
    if (!waited) {
      this.flush();
      this.push(last.frame, last.item, last.item);
      this.entered = false;
      if (this.count >= this.size) this.onFull(this.take());
      return;
    }
    if (pass && !start && pass.frame === last.frame) { pass.to = last.item; return; }
    // The first pass shows the registers with which an interrupt returned, and the rest of one that the end of an answer has cut leads to the next.
    if (pass && (!start || !pass.spare)) this.flush();
    this.pass = { frame: last.frame, from: last.item, to: last.item, spare: start && this.entered };
    this.entered = true;
  }

  /** The answer that was read is over, and what is kept of it no longer refers to it. */
  keep(): void {
    this.flush();
    if (this.last) this.last = { frame: Buffer.from(this.last.frame.subarray(this.last.item, this.last.item + this.stride)), item: 0 };
  }

  /** What was collected since the last time. */
  take(): Buffer {
    this.flush();
    const answer = Buffer.from(this.answer.subarray(0, 16 + this.count * this.stride));
    answer.fill(0, 0, 16);
    answer[6] = 0x86;
    answer.writeUInt32LE(this.count, 12);
    this.count = 0;
    return answer;
  }

  private flush(): void {
    if (this.pass) this.push(this.pass.frame, this.pass.from, this.pass.to);
    this.pass = undefined;
  }

  private push(frame: Buffer, from: number, to: number): void {
    const { stride } = this;
    const at = 16 + this.count * stride;
    const length = to - from + stride;
    // A copy: an answer of VICE with 60,000 instructions takes 3 MB.
    if (at + length > this.answer.length) this.answer = Buffer.concat([this.answer], Math.max(at + length, 16 + this.size * stride, this.answer.length * 2));
    frame.copy(this.answer, at, from, to + stride);
    this.count += length / stride;
  }
}
