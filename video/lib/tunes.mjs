// The beat grid of every tune that the video plays (SPEC.md section 8.2). A grid is a list of sections of one sound file:
// [{ name, from, origin, beat, bar }], in seconds of that file. From `from` on, beats lie at origin + k * beat and
// bar lines at origin + k * bar. The tempos are those of the SIDSource scores that were rendered or played.
import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { readWav } from "../../examples/pulse-guard/lib/audio.mjs";
import { PAL_HZ } from "../web/lib/clip.js";

/** The player starts a score one PAL frame into a rendered file. */
export const RENDER_ORIGIN = 1 / PAL_HZ;

/**
 * Beat and bar of a score in seconds; `tempo` counts quarters. The beat is the felt one: a dotted quarter in compound
 * time (12/8), an eighth in other eighth-note metres (7/8).
 */
export function meterSeconds(tempo, meter = "4/4") {
  const [count, unit] = String(meter).split("/").map(Number);
  const quarter = 60 / tempo;
  const bar = quarter * count * 4 / unit;
  const beat = unit !== 8 ? quarter * 4 / unit : count % 3 === 0 ? quarter * 1.5 : quarter / 2;
  return { beat, bar };
}

const section = (name, from, origin, meter) => ({ name, from, origin, ...meter });

/** The grid of a rendered bed, from the header of its score. */
export function bedGrid(name, score) {
  return [section(name, 0, RENDER_ORIGIN, meterSeconds(score.tempo, score.meter))];
}

/** Pulse Guard (examples/pulse-guard/pulse_guard.yaml): PAL frames per beat and per bar of each song. */
const GAME_SONGS = {
  title: { song: "title", beat: 32, bar: 128 },
  play: { song: "flight", beat: 20, bar: 80 },
  warn: { song: "boss", beat: 10, bar: 70 },
  clear: { song: "clear", beat: 20, bar: 80 },
  over: { song: "gameover", beat: 32, bar: 128 },
};
/** A requested song sounds this many frames after the state of the game changed (measured on the recording). */
const GAME_DELAY_FRAMES = 0.6;

/** The grid of the game's recording: a section from each change of state that starts a song. */
export function gameGrid(info) {
  return info.transitions.filter(({ state }) => GAME_SONGS[state]).map(({ state, frame }) => {
    const { song, beat, bar } = GAME_SONGS[state];
    const origin = info.audioOffsetSeconds + (frame + GAME_DELAY_FRAMES) / PAL_HZ;
    return section(song, origin, origin, { beat: beat / PAL_HZ, bar: bar / PAL_HZ });
  });
}

/** A take has ended where its sound stays below this (RMS, -50 dBFS) for at least this long. */
const QUIET = 0.00316 * 32768;
const QUIET_SECONDS = 0.12;

/** Where the take that starts at `from` seconds of `wav` (16 bit { samples, rate, channels }) falls silent, or the file ends. */
export function takeEnd({ samples, rate, channels }, from) {
  const window = Math.round(rate / 50) * channels;
  let quietFrom;
  for (let i = Math.round(from * rate) * channels; i + window <= samples.length; i += window) {
    let sum = 0;
    for (let k = i; k < i + window; k += 1) sum += samples[k] * samples[k];
    const seconds = i / channels / rate;
    if (Math.sqrt(sum / window) >= QUIET) quietFrom = undefined;
    else if (seconds + window / channels / rate - (quietFrom ??= seconds) >= QUIET_SECONDS) return quietFrom;
  }
  return quietFrom ?? samples.length / channels / rate;
}

/** The grids of the recorded shots that are heard. `readScore(file)` returns the parsed score of a work file. */
export function shotGrids(shots, { repoRoot, local }) {
  const readScore = (file) => parse(fs.readFileSync(file, "utf8"));
  const grids = {};
  if (shots.game) grids.game = gameGrid(shots.game.info);
  if (shots.sidsource) {
    const { soundSeconds } = shots.sidsource.info;
    const own = readScore(path.join(repoRoot, "video/shots/data/bridge_tune.yaml"));
    const back = readScore(local(shots.sidsource.info.roundtrip.scorePath));
    // Each take starts with the first note of its score and lasts until it falls silent (`until`): no cue goes past it.
    const wav = readWav(path.join(shots.sidsource.directory, "sound.wav"));
    grids.sidsource = [["v1", own], ["v2", own], ["roundtrip", back]].map(([name, score]) => ({
      ...section(name, soundSeconds[name], soundSeconds[name], meterSeconds(score.tempo, score.meter)), until: takeEnd(wav, soundSeconds[name]) }));
  }
  if (shots.midi) {
    const score = readScore(local(shots.midi.info.scorePath));
    const origin = shots.midi.info.audioOffsetSeconds;
    grids.midi = [section("midi", origin, origin, meterSeconds(score.tempo, score.meter))];
  }
  return grids;
}

/** The section of `grid` that sounds at `seconds` of its file. */
export const sectionAt = (grid, seconds) => grid.findLast((entry) => entry.from <= seconds + 1e-6) ?? grid[0];

/** How far `seconds` lies from the nearest beat (`unit: "beat"`) or bar line of the section that sounds there. */
export function gridError(grid, seconds, unit, at = seconds) {
  const found = sectionAt(grid, at);
  const period = found[unit];
  const phase = (seconds - found.origin) / period;
  return Math.abs(phase - Math.round(phase)) * period;
}

/** The beats or bar lines of `grid` between two positions of its file, each inside the section it belongs to. */
export function gridLines(grid, from, to, unit) {
  const lines = [];
  grid.forEach((entry, i) => {
    const low = Math.max(from, i === 0 ? -Infinity : entry.from);
    const next = grid[i + 1]?.from ?? Infinity;
    const period = entry[unit];
    for (let k = Math.ceil((low - entry.origin) / period - 1e-9); entry.origin + k * period <= to + 1e-9 && entry.origin + k * period < next - 0.002; k += 1) {
      lines.push(entry.origin + k * period);
    }
  });
  return lines;
}
