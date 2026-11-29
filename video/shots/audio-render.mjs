// Stage `audio-render` (SCRIPT.md): the bed and the voice stems of the converted MIDI score, rendered by the server
// without VICE. It needs the recording of shot `midi`.
//
//   calls 1-5  the chapter beds and card sting
//   call 6     the stems (call 3 of the `midi` shot table)
import fs from "node:fs";
import path from "node:path";
import { readWav, rmsDb } from "../../examples/sidwave-showcase/lib/audio.mjs";
import { McpClient, REPO_ROOT, serverEnv } from "../lib/mcp-client.mjs";
import { Trace } from "../lib/trace.mjs";

const NAME = "audio-render";
const BEDS = {
  drive: "chiptune_drive",
  calm: "ambient_filter",
  basic: "arp_ballad",
  tour: "funk_bass",
  sting: "title_fanfare",
};
const BED_DIR = "video/.cache/work/bed";
const STEMS = "video/.cache/work/midi/stems";
const STEM_SECONDS = 18;

/** The length of a rendered file; fails when it is silent. */
function audible(file) {
  const wav = readWav(file);
  const seconds = wav.samples.length / wav.rate / wav.channels;
  if (!(rmsDb(wav, 0, seconds) > -45)) throw new Error(`${file} is silent`);
  return { path: file, seconds: Math.round(seconds * 1000) / 1000 };
}

/** Runs through `node video/shots/run.mjs audio-render`, which passes its cache directory and writers. */
async function record({ cache, indexShot, writeJson, shotsRoot = path.join(cache, "shots"), server }) {
  const started = performance.now();
  const midi = path.resolve(shotsRoot, "midi", "shot.json");
  if (!fs.existsSync(midi)) throw new Error(`record shot midi first (${midi} is missing)`);
  const score = JSON.parse(fs.readFileSync(midi, "utf8")).scorePath;
  const shotDir = path.resolve(shotsRoot, NAME);
  const stateDir = path.join(cache, "state", NAME);
  indexShot(NAME, undefined);
  for (const directory of [shotDir, stateDir, path.join(REPO_ROOT, STEMS)]) fs.rmSync(directory, { recursive: true, force: true });
  for (const directory of [shotDir, stateDir, path.join(REPO_ROOT, BED_DIR)]) fs.mkdirSync(directory, { recursive: true });
  const configFile = path.join(stateDir, "c64bridge.json");
  writeJson(configFile, { vice: {} });

  const trace = new Trace(path.join(shotDir, "trace.jsonl"));
  // Rendering uses no emulator. Should the server want one after all, the missing binary makes that an error instead
  // of an emulator that this tooling did not start.
  const env = { ...serverEnv({ port: 6539, stateDir, configFile }), VICE_BINARY: path.join(stateDir, "no-vice") };
  const client = new McpClient({ env, trace, stderrFile: path.join(cache, "logs", `${NAME}.server.log`), timeoutMs: 300000, ...server });
  const files = {};
  try {
    const info = await client.start();
    trace.proc({ name: "server", version: info.serverInfo.version, serverName: info.serverInfo.name, protocolVersion: info.protocolVersion });
    const call = async (number, args) => {
      const output = await client.callTool("c64_sound", args, { call: number });
      if (output.isError) throw new Error(`${NAME} call ${number} failed: ${output.text.slice(0, 600)}`);
      return output.data;
    };
    files.beds = {};
    let number = 1;
    for (const [name, score] of Object.entries(BEDS)) {
      const outputPath = `${BED_DIR}/${score}.wav`;
      // A cut must never reach the end of a rendered bed and jump to sample zero mid-phrase.
      // The tour bed spans S10 and its following card; leave room for director timing changes.
      const durationSeconds = { sting: 6, tour: 140 }[name] ?? 70;
      await call(number++, { op: "render", inputPath: `data/sound/examples/${score}.yaml`, outputPath,
        durationSeconds, model: "8580", overwrite: true });
      files.beds[name] = audible(path.join(REPO_ROOT, outputPath));
    }
    files.bed = files.beds.drive;
    const stems = await call(6, { op: "render", inputPath: score, action: "stems", outputDir: STEMS, durationSeconds: STEM_SECONDS, model: "8580", overwrite: true });
    const rendered = (stems?.files ?? []).map((entry) => ({ ...audible(path.join(stems.outputDir, entry.file)), voices: entry.voices }));
    files.mix = rendered.find((entry) => !entry.voices);
    files.stems = rendered.filter((entry) => entry.voices);
    if (!files.mix || files.stems.length !== 3 || rendered.some((entry) => Math.abs(entry.seconds - STEM_SECONDS) > 0.1)) {
      throw new Error(`expected a mix and three voice stems of ${STEM_SECONDS} s: ${JSON.stringify(rendered)}`);
    }
  } finally {
    await client.close();
    trace.close();
  }
  writeJson(path.join(shotDir, "shot.json"), { frames: 0, marks: {}, transitions: [], audioOffsetSeconds: 0, files });
  indexShot(NAME, shotDir);
  return { name: NAME, directory: shotDir, frames: 0, marks: {}, seconds: (performance.now() - started) / 1000 };
}

export default { name: NAME, record };
