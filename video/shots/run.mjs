#!/usr/bin/env node
// Records shots: `node video/shots/run.mjs [--jobs N] [--out <directory>] <shot>...`
//
// Each shot gets its own server, VICE (Open ROMs, no warp, sound recorded), binary monitor tap, trace and frames.
// The result goes to <directory>/<shot> (default video/.cache/shots/<shot>) and is entered in video/.cache/shots.json.
//
// A shot module in this directory exports `default { name, run(shot), viceArgs? }`; see `createShot` for what `shot`
// offers. A stage that needs no VICE exports `default { name, record(options) }` instead. In one command, `card` runs
// first (it writes the palette) and `audio-render` last (it reads the output of `midi`).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpClient, REPO_ROOT, serverEnv } from "../lib/mcp-client.mjs";
import { FrameWriter, stepFrames, textStep } from "../lib/step.mjs";
import { Trace } from "../lib/trace.mjs";
import { openRomDir, startViceSession } from "../lib/vice-session.mjs";

export const CACHE = path.join(REPO_ROOT, "video/.cache");
const SHOT_INDEX = path.join(CACHE, "shots.json");
/** Derived by the card shot from captured frames; until then frames use VICE's own palette, stored as provisional. */
const PALETTE = path.join(CACHE, "palette.json");
const PROVISIONAL_PALETTE = path.join(CACHE, "palette.provisional.json");
const SHOT_FILES = { tour: new URL("./tour.mjs", import.meta.url), sidsource: new URL("./sidsource.mjs", import.meta.url) };

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temporary, file);
}

/** Merges one entry into shots.json; `undefined` removes it. */
function indexShot(name, directory) {
  const index = fs.existsSync(SHOT_INDEX) ? JSON.parse(fs.readFileSync(SHOT_INDEX, "utf8")) : {};
  if (directory === undefined) delete index[name];
  else index[name] = directory;
  writeJson(SHOT_INDEX, index);
}

function framePalette(emulatorPalette) {
  if (fs.existsSync(PALETTE)) return JSON.parse(fs.readFileSync(PALETTE, "utf8"));
  const palette = emulatorPalette.slice(0, 16);
  if (palette.length !== 16) throw new Error(`VICE reported ${emulatorPalette.length} palette entries`);
  writeJson(PROVISIONAL_PALETTE, palette);
  return palette;
}

/** What a shot script works with. */
function createShot({ name, client, trace, writer, shotDir }) {
  const workRel = `video/.cache/work/${name}`;
  const marks = [];
  const ranges = {};
  const transitions = [];
  const checked = (output, what, expectError) => {
    if (output.isError !== expectError) {
      throw new Error(expectError ? `${what} succeeded but an error was expected: ${output.text.slice(0, 600)}` : `${what} failed: ${output.text.slice(0, 600)}`);
    }
    return output;
  };
  return {
    name,
    client,
    trace,
    writer,
    shotDir,
    repoRoot: REPO_ROOT,
    /** The work directory of the shot, absolute and relative to the repository root (for tool arguments). */
    workDir: path.join(REPO_ROOT, workRel),
    workRel,
    /** Seconds into sound.wav of frame 0; a stepped shot with sound sets it from `alignSound`. */
    audioOffsetSeconds: 0,
    /** Set by a shot to run a check on the finished sound recording; it gets the path of sound.wav. */
    afterRecording: undefined,
    marks,
    ranges,
    transitions,
    /** Further fields of shot.json. */
    extra: {},
    /** A mark with its own length, for clips that overlap each other. */
    range(markName, first, count) {
      if (ranges[markName] || marks.some((m) => m.name === markName)) throw new Error(`mark ${markName} set twice`);
      if (!(first >= 0 && count > 0 && first + count <= writer.count)) throw new Error(`mark ${markName} (frames ${first} to ${first + count}) leaves the ${writer.count} captured frames`);
      ranges[markName] = { first, count };
    },
    /** Stores the palette of all later recordings and uses it for the following frames of this shot. */
    writePalette(palette) {
      writeJson(PALETTE, palette);
      writer.palette = palette;
    },
    /** Names the frames from here to the next mark. */
    mark(markName) {
      if (marks.some((m) => m.name === markName)) throw new Error(`mark ${markName} set twice`);
      marks.push({ name: markName, first: writer.count });
      trace.mark(markName, writer.count);
    },
    transition(state, frame = writer.count) {
      transitions.push({ state, frame });
    },
    /** Call `number` of the shot table. Fails unless the result is an error exactly when `expectError` is set. */
    async call(number, tool, args, { expectError = false, timeoutMs } = {}) {
      const output = await client.callTool(tool, args, { call: number, timeoutMs });
      return checked(output, `${name} call ${number} (${tool} ${args.op})`, expectError);
    },
    /** A tool call outside the shot table. */
    async tool(tool, args) {
      return checked(await client.callTool(tool, args), `${name}: ${tool} ${args.op}`, false);
    },
    request: (method, params) => client.request(method, params),
    textStep: (count) => textStep({ client, writer, count }),
    step: (options) => stepFrames({ client, writer, ...options }),
  };
}

export async function loadShot(name) {
  if (!/^[a-z0-9-]+$/.test(name) || name === "run") throw new Error(`not a shot name: ${name}`);
  const file = SHOT_FILES[name] ?? new URL(`./${name}.mjs`, import.meta.url);
  if (!fs.existsSync(file)) throw new Error(`no shot ${name} (${fileURLToPath(file)})`);
  return (await import(file.href)).default;
}

/** Records one shot from nothing. `server` replaces the local build: { command, args }. */
export async function runShot(name, { shotsRoot = path.join(CACHE, "shots"), server } = {}) {
  const definition = await loadShot(name);
  // The writers are passed in: a stage that imported this module would wait for it while it waits for the stage.
  if (definition.record) return definition.record({ cache: CACHE, indexShot, writeJson, shotsRoot, server });
  const romDir = openRomDir();
  const shotDir = path.resolve(shotsRoot, name);
  const stateDir = path.join(CACHE, "state", name);
  indexShot(name, undefined);
  fs.rmSync(shotDir, { recursive: true, force: true });
  fs.rmSync(stateDir, { recursive: true, force: true });
  // The work directory is not emptied: earlier pipeline stages put the inputs of a shot there.
  for (const directory of [shotDir, stateDir, path.join(CACHE, "work", name)]) fs.mkdirSync(directory, { recursive: true });
  const configFile = path.join(stateDir, "c64bridge.json");
  writeJson(configFile, { vice: {} });

  const started = performance.now();
  const trace = new Trace(path.join(shotDir, "trace.jsonl"));
  let vice;
  let client;
  let shot;
  let ending;
  try {
    vice = await startViceSession({ shotDir, trace, romDir, logFile: path.join(CACHE, "logs", `${name}.vice.log`), viceArgs: definition.viceArgs });
    trace.proc({ name: "vice", args: vice.args, display: vice.display, port: vice.port, vicePort: vice.vicePort });
    const palette = framePalette(vice.palette);
    client = new McpClient({ env: serverEnv({ port: vice.port, stateDir, configFile }), trace, stderrFile: path.join(CACHE, "logs", `${name}.server.log`), ...server });
    const info = await client.start();
    trace.proc({ name: "server", version: info.serverInfo.version, serverName: info.serverInfo.name, protocolVersion: info.protocolVersion });
    const writer = new FrameWriter(path.join(shotDir, "frames"), palette);
    shot = createShot({ name, client, trace, writer, shotDir });
    await definition.run(shot);
    if (trace.counts.bm === 0) throw new Error("no monitor traffic passed the tap: the server did not use the recorded VICE");
  } finally {
    // VICE ends first: a shot that leaves the CPU stopped then has no sound after its last frame.
    try {
      ending = await vice?.stop();
    } finally {
      await client?.close();
      trace.close();
    }
  }
  if (ending.exitCode !== 0) throw new Error(`VICE did not quit cleanly (code ${ending.exitCode}, signal ${ending.signal}); the sound recording may be incomplete`);
  if (!fs.existsSync(vice.wav) || fs.statSync(vice.wav).size <= 44) throw new Error(`VICE recorded no sound in ${vice.wav}`);
  await shot.afterRecording?.(vice.wav);

  const frames = shot.writer.count;
  const marks = Object.fromEntries(shot.marks.map((mark, index) => [mark.name, { first: mark.first, count: (shot.marks[index + 1]?.first ?? frames) - mark.first }]));
  Object.assign(marks, shot.ranges);
  writeJson(path.join(shotDir, "shot.json"), { frames, marks, transitions: shot.transitions, audioOffsetSeconds: shot.audioOffsetSeconds, ...shot.extra });
  indexShot(name, shotDir);
  return { name, directory: shotDir, frames, marks, seconds: (performance.now() - started) / 1000 };
}

async function main(argv) {
  const names = [];
  const options = {};
  let jobs = 1;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--jobs") jobs = Number(argv[++i]);
    else if (argv[i] === "--out") options.shotsRoot = path.resolve(argv[++i]);
    else if (argv[i].startsWith("--")) throw new Error(`unknown option ${argv[i]}`);
    else names.push(argv[i]);
  }
  if (!names.length || !Number.isInteger(jobs) || jobs < 1 || jobs > 3) throw new Error("usage: node video/shots/run.mjs [--jobs 1-3] [--out <directory>] <shot>...");
  const requested = [...new Set(names)];
  const phases = [
    requested.filter((name) => name === "card"),
    requested.filter((name) => name !== "card" && name !== "audio-render"),
    requested.filter((name) => name === "audio-render"),
  ];
  let failed = 0;
  for (const queue of phases) {
    await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, async () => {
      for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
        try {
          const result = await runShot(name, options);
          console.log(`${name}: ${result.frames} frames in ${result.seconds.toFixed(1)} s -> ${result.directory}`);
        } catch (error) {
          failed += 1;
          console.error(`${name}: FAILED: ${error.stack ?? error.message}`);
        }
      }
    }));
  }
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // An interrupted run ends through process.exit, whose handlers end every started process.
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));
  await main(process.argv.slice(2));
}
