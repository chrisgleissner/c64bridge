// Stage `mix` (DESIGN.md section 8, REVIEW.md U22): one tune at a time.
//
// A scene's `audio` in timeline.yaml is one entry or a list of entries. A list entry starts at its scene frame `at`
// (a number, or { full, short }; an entry with only the other cut's key is absent from this one).
//
//   { bed: neon_run, gainDb?, restart? }       a music bed; it carries on across scenes until another tune follows
//   { bed: sting }                             a sting that stands alone in front of the entry that starts with it
//   { source: game, shot, mark?, gainDb? }     the sound that belongs to the C64 frames: each `c64` beat of that shot
//                                              starts the sound of its clip; without such a beat, the sound of `mark`
//   { source: recording, shot, from?, fromMark? } a recording from its first note, `from` seconds later, or a named mark
//
// `insert: true` marks a bed that is not the chapter's (check 16).
//
// The plan is a list of cues that never overlap. Every change from one cue to the next is made the same way
// (`planAudio`): the outgoing tune ends on one of its beats with a short fade, less than 0.4 s of silence follow, and
// the incoming tune starts. A bed or sting starts on a bar line of its own. A recorded sound (game, SID or MIDI) belongs
// to its picture: it starts exactly where the picture starts and ends before the picture does, so the tune in front of
// it ends, or a bed moves its phase, to meet the cut. A sting is a cue of one bar in between. Every cue is levelled to
// the same loudness; the final mix targets -14 LUFS.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { measure, normaliseFilter } from "../../examples/sidwave-showcase/lib/audio.mjs";
import { clipRange, PAL_HZ } from "../web/lib/clip.js";
import { loudness } from "./loudness.mjs";
import { gridLines, sectionAt } from "./tunes.mjs";

export const RATE = 48000;
export const END_FADE_SECONDS = 1.5;
export const TARGET_LUFS = -14;
/** The measured AAC encode can raise the peak above that of the PCM master. */
export const MIX_TRUE_PEAK = -3.5;
/** The loudness of every tune before the final gain. */
export const CUE_LUFS = -18;
/** The silence between two tunes: at least, as a rule, and at most (below 0.4 s). */
export const MIN_GAP_SECONDS = 0.02;
export const USUAL_GAP_SECONDS = 0.08;
export const MAX_GAP_SECONDS = 0.39;
/** Into recorded sound, whose start the picture fixes, the beat in front of it may lie this far ahead (below 0.4 s). */
export const MAX_LOCKED_GAP_SECONDS = 0.3995;
/** The fades of a transition: into the first note, and at most this long out of the last beat. */
export const ATTACK_SECONDS = 0.005;
export const RELEASE_SECONDS = 0.25;
/** A change of tune lies at most this far from the change of picture that asks for it. */
const REACH_SECONDS = 4;

const perCut = (value, cut) => (value !== null && typeof value === "object" ? value[cut] : value);

/** The sound of the C64 clips of a scene: [{ at, offset }] with `offset` in seconds into the shot's recording. */
function clipSound(scene, entry, shot, from, to) {
  const beats = scene.beats.filter((beat) => beat.do === "c64" && (beat.soundClip ?? beat.clip)?.shot === entry.shot && beat.at >= from && beat.at < to)
    .sort((a, b) => a.at - b.at);
  const clips = beats.length ? beats.map((beat) => ({ at: beat.at, clip: beat.soundClip ?? beat.clip })) : [{ at: from, clip: { shot: entry.shot, mark: entry.mark } }];
  return clips.map(({ at, clip }) => {
    // A shot whose recording has gaps records the position of each mark in sound.wav.
    const positions = shot.info.soundSeconds;
    if (positions && clip.mark !== undefined && Object.hasOwn(positions, clip.mark)) {
      return { at, offset: positions[clip.mark] + (clip.skip ?? 0) / PAL_HZ };
    }
    return { at, offset: shot.info.audioOffsetSeconds + clipRange(shot.info, clip).first / PAL_HZ };
  });
}

/**
 * What each scene of a compiled cut asks to hear, in order: [{ at (seconds), scene, kind, tune, file, grid, gainDb,
 * offset?, lock?, restart?, length?, seconds? }]. `offset`: where a free tune starts in its file; `lock`: { at,
 * offset } of a sound that belongs to the picture.
 */
function requests(compiled, { shots, beds }) {
  const found = [];
  for (const scene of compiled.scenes) {
    if (!scene.audio) throw new Error(`scene ${scene.id} has no audio entry`);
    const entries = [scene.audio].flat().map((entry) => ({ entry, at: entry.at === undefined ? 0 : perCut(entry.at, compiled.cut) }))
      .filter(({ at }) => at !== undefined)
      // At the same frame the sting comes first.
      .sort((a, b) => a.at - b.at || Number(b.entry.bed === "sting") - Number(a.entry.bed === "sting"));
    if (entries[0]?.at !== 0) throw new Error(`scene ${scene.id}: the first audio entry of the ${compiled.cut} cut must start at frame 0`);
    entries.forEach(({ entry, at }) => {
      if (!(at < scene.frames)) throw new Error(`scene ${scene.id}: audio entry at ${at} lies outside the scene`);
      const to = entries.find((other) => other.at > at)?.at ?? scene.frames;
      const base = { scene: scene.id, gainDb: entry.gainDb ?? 0 };
      const seconds = (frame) => (scene.start + frame) / compiled.fps;
      if (entry.bed !== undefined) {
        const bed = beds[entry.bed];
        if (!bed) throw new Error(`scene ${scene.id}: no bed ${entry.bed}`);
        const grid = bed.grid;
        found.push({ ...base, at: seconds(at), kind: entry.bed === "sting" ? "sting" : "bed", tune: entry.bed, file: bed.file, grid, tempo: bed.tempo,
          offset: grid[0].origin + (bed.startBar ?? 0) * grid[0].bar, restart: Boolean(entry.restart || scene.restart),
          ...(bed.bars === undefined ? {} : { length: bed.bars * grid[0].bar }), ...(bed.seconds === undefined ? {} : { seconds: bed.seconds }) });
        return;
      }
      const shot = shots[entry.shot];
      if (!shot) throw new Error(`scene ${scene.id}: audio names shot ${entry.shot}, which is not recorded`);
      if (!shot.grid) throw new Error(`scene ${scene.id}: the sound of shot ${entry.shot} has no beat grid`);
      const sound = { ...base, file: path.join(shot.directory, "sound.wav"), grid: shot.grid };
      if (entry.source === "game") {
        const clips = clipSound(scene, entry, shot, at, to);
        if (clips[0].at !== at) throw new Error(`scene ${scene.id}: no clip of shot ${entry.shot} starts at frame ${at}`);
        for (const clip of clips) {
          found.push({ ...sound, at: seconds(clip.at), kind: "game", tune: entry.shot, lock: { at: seconds(clip.at), offset: clip.offset } });
        }
        return;
      }
      if (entry.source !== "recording") throw new Error(`scene ${scene.id}: unknown audio source ${entry.source}`);
      const mark = entry.fromMark === undefined ? undefined : shot.info.soundSeconds?.[entry.fromMark];
      if (entry.fromMark !== undefined && !Number.isFinite(mark)) throw new Error(`scene ${scene.id}: shot ${entry.shot} has no sound mark ${entry.fromMark}`);
      found.push({ ...sound, at: seconds(at), kind: "recording", tune: entry.shot,
        lock: { at: seconds(at), offset: mark ?? shot.info.audioOffsetSeconds + (entry.from ?? 0) } });
    });
  }
  // A bed or a recording that simply goes on is not a change.
  return found.filter((request, i) => {
    const before = found[i - 1];
    if (!before || before.file !== request.file || before.kind !== request.kind) return true;
    if (request.kind === "bed") return request.restart;
    if (request.lock) return Math.abs(request.lock.offset - before.lock.offset - (request.lock.at - before.lock.at)) > 0.001;
    return true;
  });
}

/** Where the cue that plays `request` from `start` is in its file. */
const offsetAt = (request, start) => (request.lock ? request.lock.offset + (start - request.lock.at) : request.offset);

/** The moments after `start` at which a cue of `request` can end: its beats, or the end of its fixed length. */
function endings(request, start, from, to) {
  const offset = offsetAt(request, start);
  if (request.length !== undefined) return [start + request.length];
  // A cue lasts at least one beat.
  const low = Math.max(from, start + sectionAt(request.grid, offset).beat);
  return gridLines(request.grid, offset + low - start, offset + to - start, "beat")
    // The first line of a later section is the downbeat of another song, not a beat of this one.
    .filter((line) => !request.grid.some((entry, i) => i > 0 && Math.abs(line - entry.from) < 0.002))
    // A recorded take has ended where it falls silent.
    .filter((line) => line <= (sectionAt(request.grid, line - 0.001).until ?? Infinity))
    .map((line) => start + line - offset);
}

/**
 * The transition primitive: every way to change from the cue of `out` (starting at `start`) to `into`, best first, as
 * [{ end, start }]. The outgoing tune ends on a beat, and recorded sound ends before its picture does. A recorded sound
 * starts where its picture starts, after a beat that lies at most MAX_LOCKED_GAP_SECONDS ahead. A bed or sting starts on
 * a bar line, MIN_GAP_SECONDS to MAX_GAP_SECONDS after the beat.
 */
export function transitions(out, start, into) {
  const at = into.lock?.at ?? into.at;
  // The picture of a recorded sound ends where the next request begins.
  const latest = out.lock ? at : at + REACH_SECONDS;
  if (into.lock) {
    return endings(out, start, at - MAX_LOCKED_GAP_SECONDS, Math.min(latest, at))
      .filter((end) => at - end >= -1e-9 && at - end <= MAX_LOCKED_GAP_SECONDS + 1e-9).reverse().map((end) => ({ end, start: at }));
  }
  // A free tune follows the beat nearest to the change of picture; a beat before it is preferred.
  const cost = (end) => Math.abs(end - at) + (end > at ? 0.05 : 0);
  const ends = endings(out, start, at - REACH_SECONDS, latest).filter((end) => end <= latest + 1e-9).sort((a, b) => cost(a) - cost(b));
  const gaps = Array.from({ length: Math.floor((MAX_GAP_SECONDS - MIN_GAP_SECONDS) / 0.01) + 1 }, (_, i) => MIN_GAP_SECONDS + i * 0.01)
    .sort((a, b) => Math.abs(a - USUAL_GAP_SECONDS) - Math.abs(b - USUAL_GAP_SECONDS));
  return ends.flatMap((end) => gaps.map((gap) => ({ end, start: end + gap })));
}

/** The start and end of the cue of every request: the first set of transitions that works, in order of preference. */
function schedule(list, total) {
  const cues = [];
  let budget = 20000;
  const place = (i, start) => {
    if (i === list.length - 1) {
      cues[i] = { start, end: total };
      return start < total;
    }
    for (const way of transitions(list[i], start, list[i + 1])) {
      if (budget <= 0) break;
      budget -= 1;
      cues[i] = { start, end: way.end };
      if (way.start < total && place(i + 1, way.start)) return true;
    }
    deepest = Math.max(deepest, i);
    return false;
  };
  let deepest = 0;
  const [first] = list;
  const starts = first.lock ? [first.lock.at] : Array.from({ length: 38 }, (_, i) => i * 0.01);
  for (const start of starts) if (place(0, start)) return cues;
  const [a, b] = [list[deepest], list[deepest + 1]];
  throw new Error(`no musical transition from ${a.tune} (${a.scene}) to ${b?.tune} (${b?.scene}) at ${b?.at.toFixed(2)} s`);
}

/**
 * The plan of one compiled cut: { cut, fps, seconds, cues, scenes }. A cue: { scene, kind, tune, file, grid, start,
 * end (seconds of the cut), offset (seconds into its file at `start`), at (the change of picture), gainDb, lock? }.
 *
 * shots  { name: { directory, info, grid } }
 * beds   { name: { file, grid, tempo, seconds?, startBar?, bars? } }
 */
export function planAudio(compiled, { shots, beds }) {
  const list = requests(compiled, { shots, beds });
  const seconds = compiled.frames / compiled.fps;
  const cues = schedule(list, seconds).map(({ start, end }, i) => {
    const { length, restart, offset, seconds: sourceSeconds, ...request } = list[i];
    const snap = (value) => Math.round(value * RATE) / RATE;
    // `until`: where the picture of a recorded sound ends.
    const next = list[i + 1];
    return { ...request, start: snap(start), end: snap(end), offset: offsetAt(list[i], snap(start)),
      ...(request.lock ? { until: next ? next.lock?.at ?? next.at : seconds } : {}) };
  });
  const scenes = compiled.scenes.map(({ id, start, frames, layout, card }) => ({ id, from: start / compiled.fps, to: (start + frames) / compiled.fps, layout, ...(card ? { card } : {}) }));
  return { cut: compiled.cut, fps: compiled.fps, seconds, cues, scenes };
}

const smooth = (fraction) => {
  const t = Math.max(0, Math.min(1, fraction));
  return t * t * (3 - 2 * t);
};

/** The short fade out of a cue; the last one fades with the end of the cut. */
export function releaseSeconds(plan, index) {
  const cue = plan.cues[index];
  if (index === plan.cues.length - 1) return Math.min(END_FADE_SECONDS, cue.end - cue.start);
  return Math.min(RELEASE_SECONDS, sectionAt(cue.grid, cue.offset + cue.end - cue.start - 0.001).beat);
}

/** A level correction at the start or the end of a cue holds this long and then eases out. */
const LEVEL_HOLD_SECONDS = 3;
/** What a window may differ from the cue's level before it is corrected, and the most it is corrected by. */
const LEVEL_SLACK_DB = 1.5;
const LEVEL_LIMIT_DB = 9;

/**
 * The gain of a cue in dB, as a function of the seconds since its start: its loudness brought to CUE_LUFS, and its
 * first and last seconds, which meet the neighbouring tunes, kept close to that as well.
 */
function cueGain(cue, samples) {
  const length = samples.length / 2 / RATE;
  const target = CUE_LUFS + cue.gainDb;
  const base = target - loudness(samples, 0, samples.length / 2);
  if (!Number.isFinite(base)) return () => 0;
  const ramp = Math.min(LEVEL_HOLD_SECONDS, (length - 2 * LEVEL_HOLD_SECONDS) / 2);
  const correction = (from, to) => {
    const off = target - base - loudness(samples, Math.round(from * RATE), Math.round(to * RATE));
    if (!Number.isFinite(off)) return 0;
    return Math.sign(off) * Math.min(LEVEL_LIMIT_DB, Math.max(0, Math.abs(off) - LEVEL_SLACK_DB));
  };
  if (ramp < 1) return () => base;
  const head = correction(0, LEVEL_HOLD_SECONDS);
  const tail = correction(length - LEVEL_HOLD_SECONDS, length);
  const weight = (since) => 1 - smooth((since - LEVEL_HOLD_SECONDS) / ramp);
  return (t) => base + head * weight(t) + tail * weight(length - t);
}

/**
 * Mixes the cues of a plan into interleaved stereo samples. `load(file)` returns the normalised interleaved stereo
 * samples (Float32Array, RATE) of a source. Each sample comes from one cue at most: an overlap is an error.
 */
export function composeMix(plan, { load }) {
  const sampleOf = (seconds) => Math.round(seconds * RATE);
  const out = new Float32Array(sampleOf(plan.seconds) * 2);
  let written = 0;
  plan.cues.forEach((cue, index) => {
    const start = sampleOf(cue.start);
    const end = Math.min(out.length / 2, sampleOf(cue.end));
    if (start < written) throw new Error(`two tunes at once: ${cue.tune} (${cue.scene}) starts at ${cue.start.toFixed(3)} s before the tune in front of it ends`);
    written = end;
    const source = load(cue.file);
    const first = sampleOf(cue.offset);
    if (first < 0 || first + (end - start) > source.length / 2) {
      throw new Error(`${cue.file}: rendered source does not cover ${cue.scene} from ${cue.start.toFixed(3)} s to ${cue.end.toFixed(3)} s`);
    }
    const excerpt = source.subarray(first * 2, (first + end - start) * 2);
    const gain = cueGain(cue, excerpt);
    const attack = sampleOf(ATTACK_SECONDS);
    const release = sampleOf(releaseSeconds(plan, index));
    const length = end - start;
    let level = 0;
    for (let k = 0; k < length; k += 1) {
      // The level moves slowly: once per millisecond is enough.
      if (k % 48 === 0) level = 10 ** (gain(k / RATE) / 20);
      const fade = smooth(k / attack) * smooth((length - 1 - k) / release);
      out[(start + k) * 2] = excerpt[k * 2] * level * fade;
      out[(start + k) * 2 + 1] = excerpt[k * 2 + 1] * level * fade;
    }
  });
  return out;
}

/** RMS of each video frame, scaled so the loudest frame is 1. */
export function frameEnvelope(samples, frames, fps) {
  const rms = [];
  for (let frame = 0; frame < frames; frame += 1) {
    const start = Math.round(frame * RATE / fps) * 2;
    const end = Math.min(samples.length, Math.round((frame + 1) * RATE / fps) * 2);
    let sum = 0;
    for (let i = start; i < end; i += 1) sum += samples[i] * samples[i];
    rms.push(Math.sqrt(sum / Math.max(1, end - start)));
  }
  const peak = rms.reduce((highest, value) => Math.max(highest, value), 0);
  return peak > 0 ? rms.map((value) => Math.round(value / peak * 1000) / 1000) : rms;
}

function ffmpeg(args, { input, binary = false } = {}) {
  const result = spawnSync("ffmpeg", ["-hide_banner", "-nostdin", "-y", ...args], { input, maxBuffer: 512 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`ffmpeg ${args.join(" ")} failed:\n${result.stderr?.toString().slice(-3000)}`);
  return binary ? result.stdout : result.stderr.toString();
}

const floats = (bytes) => new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + (bytes.length & ~7)));

/** A source normalised to -16 LUFS as interleaved stereo floats at RATE. Mono is copied to both channels. */
export function loadSource(file) {
  const { filter } = normaliseFilter(file);
  const channels = /Audio:[^\n]*\bmono\b/.test(spawnSync("ffmpeg", ["-hide_banner", "-i", file], { encoding: "utf8" }).stderr) ? "pan=stereo|c0=c0|c1=c0," : "";
  return floats(ffmpeg(["-i", file, "-map", "0:a", "-af", `highpass=f=20,${filter},${channels}aresample=${RATE}`, "-ac", "2", "-f", "f32le", "-"], { binary: true }));
}

/** The samples of a finished mix, as interleaved stereo floats at RATE. */
export const readMix = (file) => floats(ffmpeg(["-i", file, "-map", "0:a", "-ar", String(RATE), "-ac", "2", "-f", "f32le", "-"], { binary: true }));

/**
 * Writes interleaved stereo floats to `file` at TARGET_LUFS: one constant gain, then an oversampled peak limiter whose
 * delay is compensated, so that every sample keeps its place and no passage is raised against another.
 */
export function loudnormTo(file, samples) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-mix-"));
  try {
    const raw = path.join(directory, "mix.f32le");
    fs.writeFileSync(raw, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
    const source = ["-f", "f32le", "-ar", String(RATE), "-ac", "2", "-i", raw];
    const read = (args) => {
      const log = ffmpeg([...args, "-af", `loudnorm=I=${TARGET_LUFS}:print_format=json`, "-f", "null", "-"]);
      return JSON.parse(log.slice(log.lastIndexOf("{"), log.lastIndexOf("}") + 1));
    };
    const first = read(source);
    const ceiling = (10 ** (MIX_TRUE_PEAK / 20)).toFixed(5);
    let gain = TARGET_LUFS - Number(first.input_i);
    // The limiter takes a little loudness away; a second pass makes up for it.
    for (let pass = 0; pass < 2; pass += 1) {
      ffmpeg([...source, "-af", `volume=${gain.toFixed(3)}dB,aresample=192000,alimiter=limit=${ceiling}:attack=5:release=60:level=false:latency=true,aresample=${RATE}`, "-c:a", "pcm_s24le", file]);
      if (pass === 0) gain += TARGET_LUFS - Number(read(["-i", file]).input_i);
    }
    return { mode: "linear", gainDb: Math.round(gain * 1000) / 1000, input: { lufs: Number(first.input_i), truePeak: Number(first.input_tp) } };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/** Writes <outDir>/audio.<cut>.wav and returns its loudness report. */
export function mixCut(compiled, { shots, beds, outDir, load = loadSource, cache = new Map() }) {
  const plan = planAudio(compiled, { shots, beds });
  const samples = composeMix(plan, {
    load: (file) => {
      if (!cache.has(file)) cache.set(file, load(file));
      return cache.get(file);
    },
  });
  fs.mkdirSync(outDir, { recursive: true });
  const envelope = path.join(outDir, `envelope.${compiled.cut}.json`);
  const frame = (seconds) => Math.round(seconds * compiled.fps);
  fs.writeFileSync(envelope, `${JSON.stringify({ rms: frameEnvelope(samples, compiled.frames, compiled.fps),
    beds: plan.cues.filter((cue) => cue.kind === "bed" && cue.tempo)
      .map((cue) => ({ from: frame(cue.start), to: frame(cue.end), beatStart: (cue.start - (cue.offset - cue.grid[0].origin)) * compiled.fps, tempo: cue.tempo })) })}\n`);
  const file = path.join(outDir, `audio.${compiled.cut}.wav`);
  const loudnorm = loudnormTo(file, samples);
  const cues = plan.cues.map(({ grid, lock, ...cue }) => ({ ...cue, file: path.basename(cue.file) }));
  // No silence is declared: the gaps between tunes are shorter than the silence that check 2 reports.
  return { file, envelope, loudnorm, ...measure(file), silences: [], cues };
}
