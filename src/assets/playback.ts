// Sequences of pictures: their notation, timing on PAL and NTSC, and the routine that steps through them. Used for
// sprites, characters, PETSCII and imported pictures alike; it knows nothing about what a picture is.
//
// Notation, the words after "anim name:": picture references, "3-9" for a range of numbers, then in any order
// "@10fps" (pictures per second, the same time on PAL and NTSC), "@6" (video frames per picture), "once" or
// "pingpong". Without "@" it is 8 pictures per second; without "once" or "pingpong" it loops.
//
//   parseSequence(words)              -> { refs, timing, mode }
//   stepsOf({ frames, mode })         -> the pictures in the order in which they show (pingpong goes back)
//   durations(timing, hz, steps)      -> video frames of each step at 50 or 60 Hz, spread evenly
//   realRate(timing)                  -> pictures per second on PAL and NTSC
//   distinctPictures(pictures)        -> equal pictures once, and which one each is
//   sequenceInclude(p, sequences, e)  -> tables and `<p>step` for an assembler include

export type PlayMode = "loop" | "once" | "pingpong";

export type Timing = { readonly fps: number } | { readonly videoFrames: number };

export interface Sequence {
  readonly name: string;
  /** Picture numbers from 0. */
  readonly frames: readonly number[];
  readonly timing: Timing;
  readonly mode: PlayMode;
}

export const PAL_HZ = 50;
export const NTSC_HZ = 60;
export const DEFAULT_TIMING: Timing = { fps: 8 };
/** The routine keeps the step in one byte and uses its top bit to begin again. */
export const MAX_STEPS = 127;
/** The most steps of all sequences of one include file together. */
const MAX_TABLE = 256;
/** NTSC shows 60 video frames a second. PAL shows 50, so a faster sequence skips pictures there and lasts as long. */
export const MAX_FPS = NTSC_HZ;
export const skipsOnPal = (timing: Timing): boolean => "fps" in timing && timing.fps > PAL_HZ;
/** Most cycles of one call of `<p>step`, with the jsr. */
export const STEP_CYCLES = 95;
const SKIPPING_STEP_CYCLES = 195;
/** What `<p>step_object` adds. */
export const OBJECT_CYCLES = 62;
export const stepCycles = (sequences: readonly Sequence[]): number => (sequences.some(({ timing }) => skipsOnPal(timing)) ? SKIPPING_STEP_CYCLES : STEP_CYCLES);

/** Throws a plain Error that names the word; the caller adds where it stands. */
export function parseSequence(words: readonly string[]): { refs: string[]; timing: Timing; mode: PlayMode } {
  const refs: string[] = [];
  let timing = DEFAULT_TIMING;
  let mode: PlayMode = "loop";
  for (const word of words) {
    const rate = /^@(\d+)(fps)?$/.exec(word);
    const range = /^(\d+)-(\d+)$/.exec(word);
    if (rate) {
      const value = Number(rate[1]);
      if (rate[2] && (value < 1 || value > MAX_FPS)) throw new Error(`${word}: 1 to ${MAX_FPS} pictures per second; NTSC shows ${NTSC_HZ} video frames a second, PAL ${PAL_HZ}`);
      if (!rate[2] && (value < 1 || value > 255)) throw new Error(`${word}: 1 to 255 video frames per picture`);
      timing = rate[2] ? { fps: value } : { videoFrames: value };
    } else if (word === "once" || word === "pingpong") {
      mode = word;
    } else if (range) {
      const from = Number(range[1]), to = Number(range[2]);
      const count = Math.abs(to - from) + 1;
      if (count > MAX_STEPS) throw new Error(`${word}: a sequence has at most ${MAX_STEPS} steps`);
      for (let i = 0; i < count; i += 1) refs.push(String(from + (to >= from ? i : -i)));
    } else {
      refs.push(word);
    }
  }
  return { refs, timing, mode };
}

export function stepsOf(sequence: Pick<Sequence, "frames" | "mode">): number[] {
  const { frames, mode } = sequence;
  return mode === "pingpong" ? [...frames, ...frames.slice(1, -1).reverse()] : [...frames];
}

/** Video frames of each step as the routine shows them: an accumulator, so the mean is exact. */
export function durations(timing: Timing, hz: number, steps: number): number[] {
  if ("videoFrames" in timing) return new Array<number>(steps).fill(timing.videoFrames);
  return Array.from({ length: steps }, (_, i) => Math.ceil(((i + 1) * hz) / timing.fps) - Math.ceil((i * hz) / timing.fps));
}

export function realRate(timing: Timing): { pal: number; ntsc: number } {
  const of = (hz: number): number => ("fps" in timing ? timing.fps : Math.round((hz / timing.videoFrames) * 100) / 100);
  return { pal: of(PAL_HZ), ntsc: of(NTSC_HZ) };
}

export function distinctPictures<T extends ArrayLike<number>>(pictures: readonly T[]): { distinct: T[]; index: number[] } {
  const seen = new Map<string, number>();
  const distinct: T[] = [];
  const index = pictures.map((picture) => {
    const key = Array.from(picture).join();
    const known = seen.get(key);
    if (known !== undefined) return known;
    seen.set(key, distinct.length);
    return distinct.push(picture) - 1;
  });
  return { distinct, index };
}

const bytes = (values: readonly (number | string)[]): string[] =>
  Array.from({ length: Math.ceil(values.length / 16) }, (_, i) => `    .byte ${values.slice(i * 16, i * 16 + 16).join(", ")}`);

/** An enemy and a fire run at the same time: `<p>step` with the state of one of eight objects. */
const severalObjects = (p: string, cycles: number): string[] => [
  `; Several objects at once: jsr ${p}step_object with X as above and Y = object 0-7, once per video frame each; at most ${cycles + OBJECT_CYCLES} cycles.`,
  `${p}objects:`, "    .byte $ff, $ff, $ff, $ff, $ff, $ff, $ff, $ff", `${p}object_acc:`, "    .byte 0, 0, 0, 0, 0, 0, 0, 0", `${p}object:`, "    .byte 0",
  `${p}step_object:`,
  `    sty ${p}object`, `    lda ${p}objects,y`, `    sta ${p}pos`, `    lda ${p}object_acc,y`, `    sta ${p}acc`, `    jsr ${p}step`, "    pha",
  `    ldy ${p}object`, `    lda ${p}pos`, `    sta ${p}objects,y`, `    lda ${p}acc`, `    sta ${p}object_acc,y`, "    pla", "    rts",
];

/**
 * Constants `<p>anim_<name>`, tables and `<p>step`: call it once per video frame with X = a sequence; A returns
 * `entry(picture)` of the step that shows. The state is one object's; $02A6 (KERNAL) tells PAL from NTSC.
 */
export function sequenceInclude(p: string, sequences: readonly Sequence[], entry: (picture: number) => string): string[] {
  const steps = sequences.map(stepsOf);
  for (const [i, list] of steps.entries()) {
    if (list.length > MAX_STEPS) throw new Error(`anim ${sequences[i]!.name} has ${list.length} steps; the limit is ${MAX_STEPS}`);
  }
  // The table is read with an index of one byte.
  const total = steps.reduce((sum, list) => sum + list.length, 0);
  if (total > MAX_TABLE) throw new Error(`the sequences have ${total} steps together; the limit is ${MAX_TABLE}. Put some of them in another call.`);
  const starts = steps.map((_, i) => steps.slice(0, i).reduce((sum, list) => sum + list.length, 0));
  const timings = sequences.map((sequence) => sequence.timing);
  // Above 50 pictures per second a video frame of PAL can advance by two.
  const again = timings.some(skipsOnPal) ? `${p}due` : `${p}show`;
  return [
    ...sequences.map((sequence, i) => `${p}anim_${sequence.name} = ${i}`),
    `${p}len:`, ...bytes(steps.map((list) => list.length)),
    `${p}start:`, ...bytes(starts),
    `${p}rate:`, ...bytes(timings.map((t) => ("fps" in t ? t.fps : 1))),
    `${p}pal:`, ...bytes(timings.map((t) => ("fps" in t ? PAL_HZ : t.videoFrames))),
    `${p}ntsc:`, ...bytes(timings.map((t) => ("fps" in t ? NTSC_HZ : t.videoFrames))),
    `${p}end:`, ...bytes(sequences.map((sequence, i) => (sequence.mode === "once" ? steps[i]!.length - 1 : 0))),
    `${p}seq:`, ...steps.map((list) => `    .byte ${list.map(entry).join(", ")}`),
    `; jsr ${p}step once per video frame, X = ${p}anim_...; A = the entry of the step that shows (X is kept, Y is used).`,
    `; Set ${p}pos to $ff to begin a sequence. At most ${stepCycles(sequences)} cycles with the jsr; state of one object.`,
    `${p}pos:`, "    .byte $ff", `${p}acc:`, "    .byte 0",
    `${p}step:`,
    `    ldy ${p}pos`,
    `    bpl ${p}run`,
    "    ldy #0",
    `    sty ${p}acc`,
    `    jmp ${p}show`,
    `${p}run:`,
    `    lda ${p}acc`, "    clc", `    adc ${p}rate,x`, `    sta ${p}acc`,
    `${p}due:`, "    lda $02a6", `    bne ${p}is_pal`,
    `    lda ${p}acc`, `    cmp ${p}ntsc,x`, `    bcc ${p}show`, `    sbc ${p}ntsc,x`, `    jmp ${p}next`,
    `${p}is_pal:`,
    `    lda ${p}acc`, `    cmp ${p}pal,x`, `    bcc ${p}show`, `    sbc ${p}pal,x`,
    `${p}next:`,
    `    sta ${p}acc`, "    iny", "    tya", `    cmp ${p}len,x`, `    bcc ${again}`, `    ldy ${p}end,x`, ...(again.endsWith("due") ? [`    jmp ${again}`] : []),
    `${p}show:`,
    `    sty ${p}pos`, "    tya", "    clc", `    adc ${p}start,x`, "    tay", `    lda ${p}seq,y`, "    rts",
    ...(sequences.length > 1 ? severalObjects(p, stepCycles(sequences)) : []),
  ];
}
