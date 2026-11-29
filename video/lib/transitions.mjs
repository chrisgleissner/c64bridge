// Acceptance check 24 (SPEC.md section 8.2): every change of music is clean. It works on the plan of the mix and on the
// samples of the finished mix, and it writes an excerpt, a spectrogram and a table row for every boundary.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loudness } from "./loudness.mjs";
import { ATTACK_SECONDS, END_FADE_SECONDS, MAX_GAP_SECONDS, RATE } from "./mix.mjs";
import { gridError, sectionAt } from "./tunes.mjs";

export const MAX_BEAT_ERROR_SECONDS = 0.005;
/** Recorded sound may lie at most this far from its picture, at its start, along it and past its end. */
export const MAX_SYNC_SECONDS = 0.08;
export const MAX_LEVEL_JUMP_LU = 6;
/** The window of the short-term loudness (EBU R 128). */
const SHORT_TERM_SECONDS = 3;
/** Quieter than this (RMS, -50 dBFS) is silence; a gap between tunes, fades included, stays below this long. */
const SILENT_RMS = 0.00316;
const MAX_SILENCE_SECONDS = 0.5;
/** A gap holds nothing louder than this. */
const SILENT_PEAK = 0.004;
/** At the first and the last sample of a cue, and half a millisecond around it, the mix is nearly at rest. */
const EDGE_PEAK = 0.02;
const EDGE_STEP = 0.05;
const EDGE_SAMPLES = Math.round(RATE * 0.0005);
/** The windows in which the mix must be the planned tune and nothing else. */
const WINDOW = Math.round(RATE * 0.1);
/** Windows quieter than this (RMS) are not compared: their fades and the codec noise dominate. */
const COMPARE_FLOOR = 0.01;
/** The share of a window that may differ from the planned tune after the best gain; the peak limiter takes some. */
const RESIDUE_LIMIT = 0.1;
const RESIDUE_WINDOWS = 3;
/** A card's sting and a title's first note lie within this of the scene's start. */
const DECLARED_REACH_SECONDS = 1;

const sample = (seconds) => Math.round(seconds * RATE);
const name = (cue) => (cue ? `${cue.tune}${cue.lock ? ` (${sectionAt(cue.grid, cue.offset + 0.001).name})` : ""}` : "silence");

/** The distance of the end of a cue from a beat of its tune, in seconds. */
export const endError = (cue) => {
  const position = cue.offset + cue.end - cue.start;
  return gridError(cue.grid, position, "beat", position - 0.001);
};
/**
 * How far a recorded sound lies from its picture, in seconds: its position against the picture, the delay of its start,
 * and the time it plays on after the picture has gone. 0 for a bed or sting.
 */
export const syncError = (cue) => (cue.lock ? Math.max(Math.abs(cue.offset - cue.lock.offset - (cue.start - cue.lock.at)),
  Math.abs(cue.start - cue.lock.at), cue.end - cue.until) : 0);
/** The distance of the start of a cue from a bar line of its tune, in seconds. */
export const startError = (cue) => gridError(cue.grid, cue.offset, "bar", cue.offset + 0.001);

/**
 * Every boundary of a plan, in order: the changes of tune, and the changes of scene over which a tune carries on.
 * [{ seconds, scene, out?, into?, continues?, beatError, before, after }] with indexes of cues.
 */
export function boundaries(plan) {
  const found = plan.cues.map((into, i) => ({ seconds: i ? (plan.cues[i - 1].end + into.start) / 2 : into.start, scene: into.scene,
    out: i ? i - 1 : undefined, into: i }));
  for (const scene of plan.scenes.slice(1)) {
    if (plan.cues.some((cue) => Math.abs(cue.at - scene.from) < 1e-6)) continue;
    const i = plan.cues.findIndex((cue) => cue.start <= scene.from && cue.end > scene.from);
    // A scene that starts in a gap belongs to the change around it.
    if (i >= 0) found.push({ seconds: scene.from, scene: scene.id, out: i, into: i, continues: true });
  }
  return found.sort((a, b) => a.seconds - b.seconds);
}

/** The short-term loudness on both sides of a boundary, each within its own tune. */
function levels(plan, samples, boundary) {
  const out = plan.cues[boundary.out];
  const into = plan.cues[boundary.into];
  const [endOut, startIn] = boundary.continues ? [boundary.seconds, boundary.seconds] : [out?.end, into.start];
  return {
    before: out ? loudness(samples, sample(Math.max(out.start, endOut - SHORT_TERM_SECONDS)), sample(endOut)) : -Infinity,
    after: loudness(samples, sample(startIn), sample(Math.min(into.end, startIn + SHORT_TERM_SECONDS))),
  };
}

export function checkPlan(plan) {
  const failures = [];
  const at = (cue) => `${plan.cut} ${cue.scene} ${cue.start.toFixed(3)} s`;
  if (!plan.cues.length) return [`${plan.cut}: the mix plan has no tune`];
  plan.cues.forEach((cue, i) => {
    const before = plan.cues[i - 1];
    const gap = cue.start - (before?.end ?? 0);
    if (gap < -1 / RATE) failures.push(`${at(cue)}: two tunes are audible at once, ${name(before)} and ${name(cue)}`);
    else if (gap >= MAX_GAP_SECONDS + 0.01) failures.push(`${at(cue)}: ${gap.toFixed(3)} s without music in front of ${name(cue)}`);
    // Where recorded sound starts is set by its picture; a bed or sting starts on a bar.
    if (!cue.lock && !(startError(cue) <= MAX_BEAT_ERROR_SECONDS)) failures.push(`${at(cue)}: ${name(cue)} does not start on a bar (${(startError(cue) * 1000).toFixed(1)} ms)`);
    if (i < plan.cues.length - 1 && !(endError(cue) <= MAX_BEAT_ERROR_SECONDS)) failures.push(`${at(cue)}: ${name(cue)} does not end on a beat (${(endError(cue) * 1000).toFixed(1)} ms)`);
    const sync = syncError(cue);
    if (!(sync <= MAX_SYNC_SECONDS)) failures.push(`${at(cue)}: the sound of ${cue.tune} is ${sync.toFixed(3)} s out of step with the picture`);
  });
  if (plan.seconds - plan.cues.at(-1).end >= MAX_GAP_SECONDS) failures.push(`${plan.cut}: the music ends before the cut does`);
  for (const scene of plan.scenes) {
    const title = scene.layout === "title" || scene.layout === "title-v";
    if (!scene.card && !title) continue;
    const declared = plan.cues.some((cue, i) => cue.scene === scene.id && Math.abs(cue.start - scene.from) <= DECLARED_REACH_SECONDS &&
      (!scene.card || (cue.kind === "sting" && plan.cues[i + 1]?.scene === scene.id)));
    if (!declared) failures.push(`${plan.cut} ${scene.id}: the ${scene.card ? "chapter card" : "title screen"} has no declared transition`);
  }
  return failures;
}

const peakOf = (samples, from, to) => {
  let peak = 0;
  for (let n = Math.max(0, from) * 2; n < Math.min(samples.length, to * 2); n += 1) peak = Math.max(peak, Math.abs(samples[n]));
  return peak;
};
/** The largest step between neighbouring samples of one channel in [from, to). */
const stepOf = (samples, from, to) => {
  let step = 0;
  for (let n = Math.max(2, from * 2); n < Math.min(samples.length, to * 2); n += 1) step = Math.max(step, Math.abs(samples[n] - samples[n - 2]));
  return step;
};

/** The share of a window of the mix that its planned source does not explain, with the best gain for the window. */
function residue(samples, source, from, shift) {
  let mm = 0;
  let ms = 0;
  let ss = 0;
  for (let k = 0; k < WINDOW * 2; k += 1) {
    const mixed = samples[from * 2 + k];
    const planned = source[(from + shift) * 2 + k] ?? 0;
    mm += mixed * mixed;
    ms += mixed * planned;
    ss += planned * planned;
  }
  if (mm < COMPARE_FLOOR ** 2 * WINDOW * 2) return 0;
  return ss > 0 ? Math.max(0, mm - ms * ms / ss) / mm : 1;
}

/** The silences inside the music of a cut that last too long: [[from, to]] in seconds, the closing fade left out. */
function silences(plan, samples) {
  const window = Math.round(RATE / 100);
  const last = sample(plan.cues.at(-1).end - END_FADE_SECONDS);
  const found = [];
  let quietFrom;
  for (let n = sample(plan.cues[0].start); n + window <= last; n += window) {
    let sum = 0;
    for (let k = n * 2; k < (n + window) * 2; k += 1) sum += samples[k] * samples[k];
    if (Math.sqrt(sum / (window * 2)) < SILENT_RMS) quietFrom ??= n;
    else {
      if (quietFrom !== undefined && (n - quietFrom) / RATE >= MAX_SILENCE_SECONDS) found.push([quietFrom / RATE, n / RATE]);
      quietFrom = undefined;
    }
  }
  return found;
}

/** `samples`: the finished mix; `load(file)`: the source of a cue, as the mix read it. */
export function checkSamples(plan, samples, load) {
  const failures = [];
  const where = (seconds) => `${plan.cut} ${seconds.toFixed(3)} s`;
  const length = samples.length / 2;
  let silentFrom = 0;
  plan.cues.forEach((cue, i) => {
    const start = sample(cue.start);
    const end = Math.min(length, sample(cue.end));
    if (peakOf(samples, silentFrom, start - EDGE_SAMPLES) > SILENT_PEAK) failures.push(`${where(cue.start)}: sound in the gap in front of ${name(cue)}`);
    silentFrom = end + EDGE_SAMPLES;
    for (const [edge, inner] of [[start, start], [end, end - 1]]) {
      if (peakOf(samples, inner, inner + 1) > EDGE_PEAK || stepOf(samples, edge - EDGE_SAMPLES, edge + EDGE_SAMPLES) > EDGE_STEP) {
        failures.push(`${where(edge / RATE)}: click at a boundary of ${name(cue)}`);
      }
    }
    const source = load(cue.file);
    const shift = sample(cue.offset) - start;
    let wrong = 0;
    // Inside the fades the gain moves within a window, so they are left out.
    for (let from = start + sample(ATTACK_SECONDS); from + WINDOW <= end - sample(i === plan.cues.length - 1 ? 1.5 : 0.25); from += WINDOW) {
      wrong = residue(samples, source, from, shift) > RESIDUE_LIMIT ? wrong + 1 : 0;
      if (wrong === RESIDUE_WINDOWS) failures.push(`${where(from / RATE)}: something besides ${name(cue)} is audible (two tunes at once)`);
    }
  });
  if (peakOf(samples, silentFrom, length) > SILENT_PEAK) failures.push(`${where(silentFrom / RATE)}: sound after the last tune`);
  failures.push(...silences(plan, samples).map(([from, to]) => `${where(from)}: silent for ${(to - from).toFixed(2)} s, a gap stays below ${MAX_SILENCE_SECONDS} s`));
  for (const boundary of boundaries(plan)) {
    const into = plan.cues[boundary.into];
    if (boundary.continues) {
      const at = sample(boundary.seconds);
      const around = Math.max(stepOf(samples, at - WINDOW, at - EDGE_SAMPLES), stepOf(samples, at + EDGE_SAMPLES, at + WINDOW));
      if (stepOf(samples, at - EDGE_SAMPLES, at + EDGE_SAMPLES) > Math.max(EDGE_STEP, 2 * around)) failures.push(`${where(boundary.seconds)}: click at the start of ${boundary.scene}`);
    }
    if (boundary.out === undefined || (!boundary.continues && into.kind === "sting")) continue;
    const { before, after } = levels(plan, samples, boundary);
    if (!(Math.abs(after - before) <= MAX_LEVEL_JUMP_LU)) {
      failures.push(`${where(boundary.seconds)}: short-term level jumps from ${before.toFixed(1)} to ${after.toFixed(1)} LUFS into ${name(into)}`);
    }
  }
  return failures;
}

export const checkTransitions = (plan, samples, load) => [...checkPlan(plan), ...checkSamples(plan, samples, load)];

/** The table of the boundaries of one cut, as lines of text. */
export function transitionTable(plan, samples) {
  const rows = boundaries(plan).map((boundary) => {
    const out = plan.cues[boundary.out];
    const into = plan.cues[boundary.into];
    const error = boundary.continues ? "-" : (Math.max(out ? endError(out) : 0, into.lock ? 0 : startError(into)) * 1000).toFixed(2);
    const { before, after } = levels(plan, samples, boundary);
    const level = (value) => (Number.isFinite(value) ? value.toFixed(1) : "-");
    const sync = !boundary.continues && into.lock ? (syncError(into) * 1000).toFixed(1) : "-";
    return [boundary.seconds.toFixed(3), boundary.scene, name(out), boundary.continues ? "continues" : name(into), error, sync, `${level(before)} / ${level(after)}`];
  });
  const head = ["time s", "scene", "outgoing", "incoming", "beat error ms", "sync ms", "LUFS before / after"];
  const widths = head.map((title, i) => Math.max(title.length, ...rows.map((row) => row[i].length)));
  return [`${plan.cut} cut`, ...[head, ...rows].map((row) => row.map((cell, i) => cell.padEnd(widths[i])).join("  ").trimEnd())];
}

/** Writes a 4 s excerpt and a spectrogram of every boundary of `mixFile` to `outDir`, named by cut, time and scene. */
export function writeExcerpts(plan, mixFile, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const run = (args) => {
    const result = spawnSync("ffmpeg", ["-v", "error", "-nostdin", "-y", ...args], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`ffmpeg ${args.join(" ")} failed:\n${result.stderr?.slice(-2000)}`);
  };
  for (const boundary of boundaries(plan)) {
    const base = path.join(outDir, `${plan.cut}-${boundary.seconds.toFixed(3).padStart(7, "0")}s-${boundary.scene}`);
    run(["-ss", Math.max(0, boundary.seconds - 2).toFixed(3), "-t", "4", "-i", mixFile, "-c:a", "pcm_s16le", `${base}.wav`]);
    run(["-i", `${base}.wav`, "-lavfi", "showspectrumpic=s=1024x512:legend=1", "-frames:v", "1", `${base}.png`]);
  }
}
