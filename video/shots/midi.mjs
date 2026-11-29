// Shot `midi` (SCRIPT.md): a MIDI file is inspected, converted and played on the SID, and VICE records the sound.
import fs from "node:fs";
import { readWav, rmsDb } from "../../examples/sidwave-showcase/lib/audio.mjs";

const MIDI = "examples/sidwave-showcase/convert/harbour_lights.mid";
const SUMMARY = "Playing 'Harbour Lights' (Standard MIDI File, converted; 3 voices, PAL, 36.9 s loop) on vice. 1 kind of conversion loss, see losses.";
const WAIT_MS = 18000;
/** Sound S09 plays from the first note. */
const NEEDED_SECONDS = 16;

const WINDOW = 0.05;

/**
 * The time of the first note: the first 50 ms above -45 dBFS with most of the following second above it too, which
 * leaves out the clicks VICE records during boot and reset. `soundStart` of lib/step.mjs asks for 80 % of 5 ms blocks
 * and starts late on arpeggios, whose short blocks are often flat.
 */
export function firstNote(wav, threshold = -45) {
  const windows = Math.floor(wav.samples.length / wav.channels / wav.rate / WINDOW);
  const loud = Array.from({ length: windows }, (_, i) => rmsDb(wav, i * WINDOW, (i + 1) * WINDOW) > threshold);
  const index = loud.findIndex((value, i) => value && loud.slice(i, i + 20).filter(Boolean).length >= 12);
  if (index < 0) return undefined;
  let time = index * WINDOW;
  while (rmsDb(wav, time, time + 0.005) <= threshold) time += 0.005;
  return time;
}

/** Sets audioOffsetSeconds to the first note and fails when less than `needed` seconds of sound follow it. */
export function alignToFirstNote(shot, wavFile, needed) {
  const wav = readWav(wavFile);
  const offset = firstNote(wav);
  if (offset === undefined) throw new Error(`${wavFile} holds no sustained sound`);
  const seconds = wav.samples.length / wav.rate / wav.channels - offset;
  if (seconds < needed) throw new Error(`${wavFile} holds ${seconds.toFixed(2)} s from the first note, not ${needed} s`);
  shot.audioOffsetSeconds = Math.round(offset * 1000) / 1000;
  shot.extra.soundSecondsFromFirstNote = Math.round(seconds * 1000) / 1000;
}

/** Waits for the recording, then captures the one picture of the shot under the mark `playing`. */
export async function recordPlaying(shot, ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
  const capture = await shot.tool("c64_graphics", { op: "capture_frame", count: 1, includePixels: true });
  shot.mark("playing");
  shot.writer.add(capture.data.frames[0]);
}

export default {
  name: "midi",
  async run(shot) {
    // Only this shot and `audio-render` write here, so earlier outputs are removed.
    fs.rmSync(shot.workDir, { recursive: true, force: true });
    fs.mkdirSync(shot.workDir, { recursive: true });
    await shot.tool("c64_memory", { op: "wait_for_text", pattern: "READY.", timeoutMs: 15000 });

    const inspected = await shot.call(1, "c64_sound", { op: "inspect", inputPath: MIDI });
    if (!/MIDI/i.test(inspected.text)) throw new Error(`call 1 does not report MIDI: ${inspected.text.slice(0, 600)}`);
    const played = await shot.call(2, "c64_sound", { op: "play", inputPath: MIDI, outputDir: shot.workRel });
    const { summary, losses, score } = played.data ?? {};
    if (summary !== SUMMARY) throw new Error(`call 2 summary: ${summary}`);
    if (losses?.length !== 1 || !losses[0].message.startsWith("Drum voice: 1 hits dropped") || !losses[0].message.includes("drum velocity is not imported.")) {
      throw new Error(`call 2 losses: ${JSON.stringify(losses)}`);
    }
    if (!score?.outputPath || !fs.existsSync(score.outputPath)) throw new Error(`call 2 wrote no score: ${JSON.stringify(score)}`);
    shot.extra.scorePath = score.outputPath;
    await recordPlaying(shot, WAIT_MS);
    shot.afterRecording = (wav) => alignToFirstNote(shot, wav, NEEDED_SECONDS);
  },
};
