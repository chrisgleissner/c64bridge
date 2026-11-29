// Shot `sidwave` (ROUND2.md W3a and W3b): score, waveform change and GoatTracker round trip.
//
// The compiled players draw nothing: after the autostart the screen shows BASIC. While each song plays, the shot
// writes a text screen with the facts of that score into screen and colour RAM (recorded `c64_memory` writes), and
// captures it. The scores, the full `formats` response and the rendered voice stems lie beside the trace.
import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { readWav, rmsDb } from "../../examples/sidwave-showcase/lib/audio.mjs";
import { REPO_ROOT } from "../lib/mcp-client.mjs";

const V1 = "video/shots/data/bridge_tune.yaml";
const V2 = "video/shots/data/bridge_tune_v2.yaml";
/** Wall time from `play` to the screen write: the reset and the autostart of the player. */
const START_MS = 4000;
/** Seconds of each recording that the video needs from its first note: S09b plays v1 and v2, S09c the round trip. */
const SECONDS = { v1: 11, v2: 6, roundtrip: 7 };
const PLAY_MS = { v1: 13500, v2: 8500, roundtrip: 10500 };
const STEM_SECONDS = 18;

const WAVES = { tri: "TRIANGLE", saw: "SAWTOOTH" };
/** C64 colour numbers of the screen. */
const [WHITE, RED, CYAN, PURPLE, GREEN, YELLOW, ORANGE, LIGHT_GREEN, LIGHT_BLUE, GREY] = [1, 2, 3, 4, 5, 7, 8, 13, 14, 15];

/** The screen code of a character of an upper-case screen. */
function screenCode(char) {
  const code = char.charCodeAt(0);
  if (char >= "A" && char <= "Z") return code - 64;
  if (code >= 32 && code < 64) return code;
  throw new Error(`no screen code for "${char}"`);
}

/** Screen and colour RAM of a text screen: rows is { row: [text, colour] }; `bars` rows are solid colour stripes. */
function textScreen(rows, bars) {
  const screen = new Array(1000).fill(32);
  // Empty cells are black on black, which hides the cursor that waits at READY.
  const colour = new Array(1000).fill(0);
  for (const [row, tint] of Object.entries(bars)) {
    for (let column = 4; column < 36; column += 1) {
      screen[row * 40 + column] = 0xa0;
      colour[row * 40 + column] = tint;
    }
  }
  for (const [row, [text, tint]] of Object.entries(rows)) {
    if (text.length > 40) throw new Error(`screen row too long: ${text}`);
    const start = row * 40 + Math.floor((40 - text.length) / 2);
    [...text].forEach((char, i) => {
      screen[start + i] = screenCode(char);
      colour[start + i] = tint;
    });
  }
  const hex = (bytes) => `$${bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  return { screen: hex(screen), colour: hex(colour) };
}

function screenOf(score, subtitle, voiceLines, footer) {
  const sid = score.sids?.[0]?.model ?? "";
  return textScreen({
    5: [[...String(score.title).toUpperCase()].join(" "), WHITE],
    7: [subtitle, LIGHT_BLUE],
    ...Object.fromEntries(voiceLines.map((line, i) => [11 + 2 * i, line])),
    18: [footer ?? `TEMPO ${score.tempo}   ${score.mode}   SID ${sid}`, GREY],
  }, { 1: RED, 2: ORANGE, 3: YELLOW, 21: LIGHT_GREEN, 22: GREEN, 23: PURPLE });
}

/** The sounding stretches of the recording that follow at least 0.4 s of silence and last at least 3 s. */
export function soundRuns(wav, threshold = -45) {
  const step = 0.02;
  const count = Math.floor(wav.samples.length / wav.channels / wav.rate / step);
  const loud = Array.from({ length: count }, (_, i) => rmsDb(wav, i * step, (i + 1) * step) > threshold);
  const runs = [];
  let quiet = Infinity;
  let run;
  loud.forEach((value, i) => {
    if (value) {
      if (!run || quiet * step >= 0.4) runs.push((run = { from: i, to: i }));
      run.to = i;
      quiet = 0;
    } else quiet += 1;
  });
  return runs.map(({ from, to }) => {
    let start = from * step;
    while (rmsDb(wav, start, start + 0.005) <= threshold) start += 0.005;
    return { start, seconds: (to + 1) * step - start };
  }).filter((entry) => entry.seconds >= 3);
}

export default {
  name: "sidwave",
  async run(shot) {
    fs.mkdirSync(shot.workDir, { recursive: true });
    fs.mkdirSync(path.join(shot.shotDir, "stems"), { recursive: true });
    await shot.tool("c64_memory", { op: "wait_for_text", pattern: "READY.", timeoutMs: 15000 });

    const formats = await shot.call(1, "c64_sound", { op: "formats" });
    if (!Array.isArray(formats.data?.formats) || formats.data.formats.length === 0) throw new Error("formats returned no formats");
    // The trace elides long responses, so the full formats list is stored beside it for lib/facts.mjs.
    fs.writeFileSync(path.join(shot.shotDir, "formats.json"), `${JSON.stringify(formats.data, null, 2)}\n`);
    for (const [index, inputPath] of [V1, V2].entries()) {
      const validated = await shot.call(2 + index * 3, "c64_sound", { op: "validate", inputPath });
      if (validated.data?.valid !== true) throw new Error(`${inputPath}: ${validated.text}`);
      const linted = await shot.call(3 + index * 3, "c64_sound", { op: "lint", inputPath });
      if (!Array.isArray(linted.data?.findings) || linted.data.actionable !== 0) throw new Error(`${inputPath}: lint found actionable problems: ${linted.text}`);
      const compiled = await shot.call(4 + index * 3, "c64_sound", { op: "compile", inputPath, output: "prg", outputPath: path.join(shot.workDir, path.basename(inputPath, ".yaml") + ".prg"), overwrite: true });
      if (!Number.isInteger(compiled.data?.bytes) || compiled.data.bytes <= 2) throw new Error(`${inputPath}: compile returned no PRG size`);
      fs.copyFileSync(path.join(REPO_ROOT, inputPath), path.join(shot.shotDir, path.basename(inputPath)));
    }

    let number = 13;
    const write = async (address, bytes) => shot.call(number++, "c64_memory", { op: "write", address, bytes });
    /** Plays `inputPath`, writes the screen while it plays, and captures it under `mark`. */
    const play = async (call, mark, inputPath, screen) => {
      const played = await shot.call(call, "c64_sound", { op: "play", inputPath, outputDir: shot.workRel });
      if (played.data?.playing !== true) throw new Error(`${mark} was not reported playing`);
      await new Promise((resolve) => setTimeout(resolve, START_MS));
      await write("$00CC", "$01"); // the cursor stops blinking
      await write("$0286", "$0000"); // and what it still draws is black
      await write("$D020", "$0000"); // black border and background
      await write("$D800", screen.colour);
      await write("$0400", screen.screen);
      await new Promise((resolve) => setTimeout(resolve, PLAY_MS[mark] - START_MS));
      const frame = await shot.tool("c64_graphics", { op: "capture_frame", count: 1, includePixels: true });
      if (!frame.data?.frames?.[0]) throw new Error(`${mark}: no captured frame`);
      shot.mark(mark);
      shot.writer.add(frame.data.frames[0]);
      return played.data;
    };

    const score = (file) => parse(fs.readFileSync(path.resolve(REPO_ROOT, file), "utf8"));
    for (const [call, mark, file] of [[8, "v1", V1], [9, "v2", V2]]) {
      const doc = score(file);
      const wave = WAVES[doc.instruments.lead.waveform];
      if (!wave) throw new Error(`unknown lead waveform in ${file}`);
      await play(call, mark, file, screenOf(doc, "A SIDWAVE SCORE ON THE SID CHIP", [
        [`VOICE 1  ${doc.voices[0].name.toUpperCase()}`, CYAN],
        [`VOICE 2  LEAD: ${wave}`, mark === "v1" ? LIGHT_GREEN : YELLOW],
      ]));
    }

    const sng = path.join(shot.workDir, "bridge_tune.sng");
    const exported = await shot.call(10, "c64_sound", { op: "convert", inputPath: V1, to: "goattracker", outputPath: sng, overwrite: true });
    if (exported.data?.written !== true || !fs.existsSync(sng)) throw new Error(`GoatTracker export failed: ${exported.text}`);
    const roundtrip = path.join(shot.workDir, "bridge_tune_roundtrip.yaml");
    const imported = await shot.call(11, "c64_sound", { op: "convert", inputPath: sng, to: "sidwave", outputPath: roundtrip, overwrite: true });
    if (imported.data?.written !== true || !fs.existsSync(roundtrip)) throw new Error(`GoatTracker import failed: ${imported.text}`);
    fs.copyFileSync(roundtrip, path.join(shot.shotDir, path.basename(roundtrip)));
    const back = score(roundtrip);
    await play(12, "roundtrip", roundtrip, screenOf(back, "OUT TO GOATTRACKER AND BACK", [
      [`${back.voices.length} VOICES FROM THE .SNG FILE`, CYAN],
      ["PLAYING THE ROUND TRIP", YELLOW],
    ], `${back.mode}   SNG FILE ${fs.statSync(sng).size} BYTES`));

    // The voices of v1 and v2 alone, for the oscilloscope: rendered by the server from the same two scores.
    const stems = {};
    for (const [mark, inputPath] of [["v1", V1], ["v2", V2]]) {
      const rendered = await shot.call(number++, "c64_sound", { op: "render", inputPath, action: "stems", outputDir: `${shot.workRel}/stems-${mark}`, durationSeconds: STEM_SECONDS, model: "8580", overwrite: true });
      stems[mark] = (rendered.data?.files ?? []).filter((entry) => entry.voices?.length === 1).map((entry) => {
        const file = `stems/${mark}-voice${entry.voices[0]}.wav`;
        fs.copyFileSync(path.join(rendered.data.outputDir, entry.file), path.join(shot.shotDir, file));
        return { voice: Number(entry.voices[0]), file };
      });
      if (stems[mark].length < 2) throw new Error(`${mark}: expected the voice stems: ${rendered.text}`);
    }
    shot.extra.files = { stems };
    shot.extra.roundtrip = { written: true, playing: true, scorePath: roundtrip, sngBytes: fs.statSync(sng).size };

    shot.range("v2lead", shot.marks.find((entry) => entry.name === "v2").first, 1);
    shot.afterRecording = (file) => {
      const runs = soundRuns(readWav(file));
      if (runs.length !== 3) throw new Error(`expected three songs in the recording: ${JSON.stringify(runs)}`);
      const seconds = {};
      for (const [i, mark] of Object.keys(SECONDS).entries()) {
        if (runs[i].seconds < SECONDS[mark]) throw new Error(`${mark} sounds for ${runs[i].seconds.toFixed(2)} s, not ${SECONDS[mark]} s`);
        seconds[mark] = Math.round(runs[i].start * 1000) / 1000;
      }
      // Read by the mix (lib/mix.mjs) for `c64` clips of these marks.
      shot.extra.soundSeconds = seconds;
      // `v2lead` is the second recording from the first note of its lead voice, after the rests that open the intro.
      const doc = score(V2);
      const groove = doc.voices[1].patterns.intro;
      const rests = groove.groove.split(/\s+/).findIndex((token) => token !== "-");
      shot.extra.leadSeconds = Math.round(rests * groove.length * (60 / doc.tempo) * 1000) / 1000;
      seconds.v2lead = Math.round((seconds.v2 + shot.extra.leadSeconds) * 1000) / 1000;
      shot.extra.soundLengths = Object.fromEntries(Object.keys(SECONDS).map((mark, i) => [mark, Math.round(runs[i].seconds * 1000) / 1000]));
      shot.audioOffsetSeconds = seconds.v1;
    };
  },
};
