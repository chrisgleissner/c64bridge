/**
 * The input tape of the test hook (c64://gamedev/test-hook): a list of 3-byte runs
 * (frame count 1-255, port 2 byte, port 1 byte) that ends with a run of frame count 0.
 *
 * The N-th call of th_poll (counting from 0) delivers the state of frame N, the same state that
 * the VICE runner applies at the frame-clock stop of frame N: the joystick of a step holds from its
 * frame on until a later step sets the port again.
 */
import { type FrameActions } from "./scenario.js";

export const MAX_TAPE_RUN = 255;

/** Tape bytes that cover frames 0 to `lastFrame` (inclusive) and end with the zero run. */
export function buildInputTape(actions: ReadonlyMap<number, FrameActions>, lastFrame: number): Uint8Array {
  const out: number[] = [];
  const changes = [...actions.entries()].filter(([, entry]) => entry.joy1 !== undefined || entry.joy2 !== undefined).sort((a, b) => a[0] - b[0]);
  let port2 = 0xff;
  let port1 = 0xff;
  let cursor = 0;
  let next = 0;
  const emit = (from: number, to: number) => {
    let left = to - from;
    while (left > 0) {
      const count = Math.min(left, MAX_TAPE_RUN);
      out.push(count, port2, port1);
      left -= count;
    }
  };
  while (cursor <= lastFrame) {
    // Apply every change at the cursor, then hold the state until the next change frame.
    while (next < changes.length && changes[next]![0] <= cursor) {
      const entry = changes[next]![1];
      if (entry.joy2 !== undefined) port2 = entry.joy2;
      if (entry.joy1 !== undefined) port1 = entry.joy1;
      next += 1;
    }
    const end = next < changes.length ? Math.min(changes[next]![0], lastFrame + 1) : lastFrame + 1;
    emit(cursor, end);
    cursor = end;
  }
  out.push(0, 0xff, 0xff);
  return Uint8Array.from(out);
}
