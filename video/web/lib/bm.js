// Finding a monitor frame of a recorded call, for the steps that are shown in plain words.

export function hex(byte) {
  return byte.toString(16).padStart(2, "0");
}

const address = (value) => `$${value.toString(16).toUpperCase().padStart(4, "0")}`;
const word = (bytes, at) => bytes[at] | (bytes[at + 1] << 8);

/** The address range of a `memory get` or `memory set` request: side effects, start, end, memspace, bank. */
export function memoryRange(frame) {
  if (frame.name !== "memory get" && frame.name !== "memory set") return undefined;
  const body = frame.bytes.subarray(11);
  return { start: word(body, 1), end: word(body, 3), data: body.subarray(8) };
}

/** `{ name, dir?, start? }` against one frame; `start` is the first address as "$0801". */
export function matches(frame, wanted) {
  if (frame.name !== wanted.name || frame.dir !== (wanted.dir ?? "c2s")) return false;
  if (wanted.start === undefined) return true;
  const range = memoryRange(frame);
  return range !== undefined && address(range.start) === wanted.start.toUpperCase();
}

/** The index of the first row that matches `wanted`, after the first row matching `wanted.after` if given. */
export function findRow(rows, wanted) {
  let from = 0;
  if (wanted.after !== undefined) from = findRow(rows, { name: wanted.after }) + 1;
  const index = rows.findIndex((row, i) => i >= from && matches(row, wanted));
  if (index < 0) throw new Error(`no monitor frame matches ${JSON.stringify(wanted)}`);
  return index;
}

/**
 * When each row appears, in scene frames. With `every`, rows follow each other at that interval. Otherwise they share
 * `span` frames equally, after `pauseFrames` have been set aside for each row listed in `pauses` (row indices).
 */
export function schedule({ count, start, every, span, pauses = [], pauseFrames = 0 }) {
  if (count < 1) throw new Error("the schedule needs at least one row");
  if (every !== undefined) return Array.from({ length: count }, (_, i) => start + i * every);
  const share = (span - pauses.length * pauseFrames) / count;
  if (!(share >= 1)) throw new Error(`${count} rows and ${pauses.length} pauses do not fit into ${span} frames`);
  return Array.from({ length: count }, (_, i) => start + Math.round(i * share) + pauses.filter((p) => p < i).length * pauseFrames);
}

/**
 * The annotation of a paused row, read from the bytes. Throws when the frame does not contain what the kind says.
 * Returns { lines, dump?, mark? }: `dump` is a byte sequence to print, `mark` the index in it to emphasise.
 */
export function annotate(frame, kind) {
  const fail = (what) => {
    throw new Error(`monitor frame seq ${frame.seq} (${frame.name}) ${what}`);
  };
  if (frame.known < frame.size) fail("is not held completely in the trace");
  if (kind === "program") {
    const range = memoryRange(frame) ?? fail("is not a memory command");
    const { start, end, data } = range;
    if (frame.name !== "memory set" || start !== 0x0801 || data.length !== end - start + 1) fail("does not write a BASIC program");
    const line = word(data, 2);
    const terminator = data.indexOf(0, 4);
    if (data[4] !== 0x99 || terminator < 0) fail("has no PRINT token at the start of its first line");
    return {
      lines: [`writes ${address(start)}-${address(end)}, ${data.length} bytes`, `line ${line}, 99 = PRINT token:`],
      dump: data.subarray(0, terminator + 1),
      mark: 4,
    };
  }
  if (kind === "keys") {
    const body = frame.bytes.subarray(11);
    if (frame.name !== "keyboard feed" || body[0] !== body.length - 1) fail("is not a keyboard feed");
    const keys = [...body.subarray(1)];
    if (!keys.every((key) => key === 13 || (key >= 32 && key < 96))) fail("holds keys without a printable name");
    const text = keys.map((key) => (key === 13 ? " + RETURN" : String.fromCharCode(key))).join("");
    return { lines: [`types ${text.trim()}`] };
  }
  if (kind === "screen" || kind === "range") {
    const range = memoryRange(frame) ?? fail("is not a memory command");
    if (frame.name !== "memory get") fail("does not read memory");
    if (kind === "screen" && (range.start !== 0x0400 || range.end < 0x07e7)) fail("does not read the screen memory");
    return { lines: [`reads ${address(range.start)}-${address(range.end)}${kind === "screen" ? ": screen memory" : ""}`] };
  }
  throw new Error(`unknown annotation kind: ${kind}`);
}
