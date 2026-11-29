#!/usr/bin/env node
// Builds the showcase video (SPEC.md section 4): `npm --prefix video run build`. See video/README.md.
//
// Every stage writes below <cache>/<stage>/<key>/, where <cache> is video/.cache or $VIDEO_CACHE and <key> is a hash of
// the stage's code and inputs. A stage whose key already has a result is not run again.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assemblyToPrgDetailed } from "6502-toolkit/assembler";
import { portIsFree } from "../examples/sidwave-showcase/lib/vice.mjs";
import { chromeVersion } from "./lib/cdp.mjs";
import * as checks from "./lib/checks.mjs";
import { claimFailures, CUTS, derive } from "./lib/derive.mjs";
import { encode, outputNames } from "./lib/encode.mjs";
import { loadFormats, loadShots } from "./lib/facts.mjs";
import { McpClient, REPO_ROOT, serverEnv } from "./lib/mcp-client.mjs";
import { loadSource, mixCut, planAudio, readMix } from "./lib/mix.mjs";
import { checkReadingTime } from "./lib/reading.mjs";
import { checkTransitions, transitionTable, writeExcerpts } from "./lib/transitions.mjs";
import { bedGrid, shotGrids } from "./lib/tunes.mjs";
import { contactSheet, posterJpeg, tracesArchive, youtubeFull, youtubeShort } from "./lib/package.mjs";
import { Trace } from "./lib/trace.mjs";
import { openRomDir, pinnedRomHashes, startViceSession } from "./lib/vice-session.mjs";
import { renderNamedStill, renderSegments, renderStills } from "./render.mjs";
import { buildPulseGuard } from "./shots/game.mjs";
import { runShot } from "./shots/run.mjs";
import { exportArchitecture } from "./export-architecture.mjs";
import { chapterList } from "./web/components/indicator.js";
import { conversionView } from "./web/lib/conversion.js";
import { parse } from "yaml";

const VIDEO = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(VIDEO, "out");
/** Tool arguments name files below the repository, so the work directories of the shots cannot move with the cache. */
const SHOT_CACHE = path.join(VIDEO, ".cache");
const WORK = path.join(SHOT_CACHE, "work");

export const STAGES = ["preflight", "productions", "capture", "audio-render", "derive", "mix", "frames", "encode", "package"];
const CAPTURE_SHOTS = ["card", "lists", "hello", "bugfix", "game", "debug", "midi", "preset", "sidwave", "tour"];

export const USAGE = `usage: npm --prefix video run build -- [flags]
  --cut full|short     build one cut (default: both)
  --scene S06[,S07]    render these scenes only; stops after stage frames
  --from <stage>       do not run earlier stages: use their cached results
  --to <stage>         stop after this stage
  --no-cache           run every stage again, also with an unchanged key
  --draft              every second frame, crf 28; acceptance checks only with --check
  --check              run the acceptance checks in a draft build too
  --upload-master      also write both cuts scaled by 2
  --server npx         record with the published package instead of dist/
Stages: ${STAGES.join(", ")}`;

export function parseFlags(argv) {
  const options = { cuts: [...CUTS], scenes: undefined, from: STAGES[0], to: STAGES.at(-1), noCache: false, draft: false, check: false, uploadMaster: false, server: "local" };
  const switches = { "--no-cache": "noCache", "--draft": "draft", "--check": "check", "--upload-master": "uploadMaster" };
  const oneOf = (value, allowed, flag) => {
    if (!allowed.includes(value)) throw new Error(`${flag} takes ${allowed.join(", ")}, not ${value}\n${USAGE}`);
    return value;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (switches[flag]) {
      options[switches[flag]] = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined) throw new Error(`unknown flag or missing value: ${flag}\n${USAGE}`);
    i += 1;
    if (flag === "--cut") options.cuts = [oneOf(value, CUTS, flag)];
    else if (flag === "--scene") options.scenes = value.split(",");
    else if (flag === "--from") options.from = oneOf(value, STAGES, flag);
    else if (flag === "--to") options.to = oneOf(value, STAGES, flag);
    else if (flag === "--server") options.server = oneOf(value, ["local", "npx"], flag);
    else throw new Error(`unknown flag: ${flag}\n${USAGE}`);
  }
  if (options.scenes && STAGES.indexOf(options.to) > STAGES.indexOf("frames")) options.to = "frames";
  if (STAGES.indexOf(options.from) > STAGES.indexOf(options.to)) throw new Error(`--from ${options.from} lies after the last stage to run, ${options.to}`);
  return options;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** { "<path relative to the repository>": sha256 } of files, and of all files below directories. */
export function hashInputs(files, root = REPO_ROOT) {
  const found = files.flatMap((entry) => {
    const file = path.resolve(root, entry);
    return fs.statSync(file).isDirectory() ? checks.filesBelow(file) : [file];
  }).sort();
  return Object.fromEntries(found.map((file) => [path.relative(root, file), sha256(fs.readFileSync(file))]));
}
/** The same value always gives the same key, whatever the order in which an object got its properties. */
const sorted = (_name, value) => (value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value);
export const cacheKey = (parts) => sha256(JSON.stringify(parts, sorted)).slice(0, 16);
const keyOf = (files, extra) => cacheKey({ files: hashInputs(files), extra });

/**
 * Runs the stages below one cache directory. `step` runs `work(directory)` unless the key already has a result, and
 * returns { key, directory, result, cached }. With `mustExist`, a missing result is an error.
 */
export function createCache({ root, noCache = false, log = console.log }) {
  const timings = [];
  return {
    root,
    timings,
    async step(stage, key, work, { name = stage, mustExist = false } = {}) {
      const directory = path.join(root, stage, name === stage ? key : `${name}-${key}`);
      const done = path.join(directory, "result.json");
      if (fs.existsSync(done) && (!noCache || mustExist)) {
        log(`${name}: cached`);
        timings.push({ stage, name, seconds: 0, cached: true });
        return { key, directory, result: readJson(done), cached: true };
      }
      if (mustExist) throw new Error(`stage ${stage} (${name}) has no cached result for the current inputs: run without --from, or with an earlier --from`);
      fs.rmSync(directory, { recursive: true, force: true });
      fs.mkdirSync(directory, { recursive: true });
      const started = performance.now();
      const result = (await work(directory)) ?? {};
      // A stage whose work was done in a batch beforehand (frames) reports its own time.
      const seconds = Math.round((result.seconds ?? (performance.now() - started) / 1000) * 10) / 10;
      writeJson(done, result);
      log(`${name}: ${seconds} s`);
      timings.push({ stage, name, seconds, cached: false });
      return { key, directory, result, cached: false };
    },
    /** Records which result of a stage is the newest, for a later run that starts after it. */
    remember(stage, value) {
      writeJson(path.join(root, stage, "latest.json"), value);
    },
    latest(stage) {
      const file = path.join(root, stage, "latest.json");
      if (!fs.existsSync(file)) throw new Error(`stage ${stage} has no cached result in ${root}: run it first (without --from)`);
      return readJson(file);
    },
  };
}

function tool(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error) throw new Error(`${command} was not found on PATH`);
  return `${result.stdout}${result.stderr}`.split("\n")[0].trim();
}

function gitCommit() {
  const result = spawnSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "unknown";
}

/** What identifies the server under test, and how runShot starts it. */
function serverUnderTest(mode, cacheRoot) {
  const { version } = readJson(path.join(REPO_ROOT, "package.json"));
  if (mode === "npx") {
    // npx resolves a package of the current directory first, which in the repository is c64bridge itself. An empty
    // prefix makes it use the published package, while relative tool arguments still start at the repository root.
    const prefix = path.join(cacheRoot, "npx");
    fs.mkdirSync(prefix, { recursive: true });
    return { identity: { mode, version }, launch: { command: "npx", args: ["-y", "--prefix", prefix, `c64bridge@${version}`] } };
  }
  const dist = path.join(REPO_ROOT, "dist");
  if (!fs.existsSync(path.join(dist, "mcp-server.js"))) throw new Error("dist/mcp-server.js is missing: run `npm ci && npm run build` in the repository root");
  return { identity: { mode, version, commit: gitCommit(), dist: cacheKey(hashInputs(["dist"])) }, launch: undefined };
}

/** The programs SCRIPT.md sends with upload_run_basic, as the tool arguments written there. */
export function scriptPrograms(script) {
  return [...script.matchAll(/\| `c64_program` \| `(\{"op":"upload_run_basic".*?\})` \|/g)].map((match) => JSON.parse(match[1]));
}

/** Runs each BASIC program of SCRIPT.md on the Open ROMs; the one with the typo must report it, the others must run. */
async function probeBasic({ directory, server, romDir }) {
  const programs = scriptPrograms(fs.readFileSync(path.join(VIDEO, "SCRIPT.md"), "utf8"));
  if (programs.length < 3) throw new Error(`SCRIPT.md names ${programs.length} upload_run_basic programs, expected at least 3`);
  const configFile = path.join(directory, "c64bridge.json");
  writeJson(configFile, { vice: {} });
  const trace = new Trace(path.join(directory, "trace.jsonl"));
  let vice;
  let client;
  try {
    vice = await startViceSession({ shotDir: directory, trace, romDir, logFile: path.join(directory, "vice.log") });
    client = new McpClient({ env: serverEnv({ port: vice.port, stateDir: path.join(directory, "state"), configFile }), trace, stderrFile: path.join(directory, "server.log"), ...server });
    await client.start();
    const results = [];
    for (const args of programs) {
      await client.callTool("c64_system", { op: "reset", waitForReady: true, readyTimeoutMs: 15000 });
      const typo = args.program.includes("PRONT");
      const run = await client.callTool("c64_program", { ...args, verify: true, ...(typo ? { autoFix: false } : {}) });
      if (typo) {
        if (!run.isError || !run.text.includes("?SYNTAX ERROR IN 20")) throw new Error(`the program with the typo did not report ?SYNTAX ERROR IN 20: ${run.text.slice(0, 400)}`);
      } else {
        if (run.isError) throw new Error(`a program of SCRIPT.md failed: ${run.text.slice(0, 400)}`);
        const screen = await client.callTool("c64_memory", { op: "read_screen" });
        const expected = [...args.program.matchAll(/PRINT "([^"]*)"/g)].map((m) => m[1]);
        const missing = expected.filter((line) => !screen.text.includes(line));
        if (missing.length) throw new Error(`the screen does not show ${missing.join(", ")}`);
      }
      results.push({ program: args.program, expectedError: typo });
    }
    return results;
  } finally {
    try {
      await vice?.stop();
    } finally {
      await client?.close();
      trace.close();
    }
  }
}

/** The release number of a tool's version line, without the package suffix of the operating system. */
export const releaseVersion = (line) => line.replace(/^(\S+ version \d+(?:\.\d+)*).*$/s, "$1");

async function preflight(cache, options) {
  const server = serverUnderTest(options.server, cache.root);
  const tools = {
    node: process.version,
    ffmpeg: releaseVersion(tool("ffmpeg", ["-version"])),
    ffprobe: releaseVersion(tool("ffprobe", ["-version"])),
    vice: tool("x64sc", ["--version"]),
    xvfb: (tool("Xvfb", ["-version"]), "found"),
  };
  let chrome;
  try {
    chrome = chromeVersion();
  } catch (error) {
    // Stages up to audio-render run in a container without Chrome (SPEC.md section 3.4).
    if (STAGES.indexOf(options.to) >= STAGES.indexOf("frames")) throw error;
  }
  const romDir = openRomDir();
  const roms = Object.fromEntries(Object.keys(pinnedRomHashes()).map((file) => [file, sha256(fs.readFileSync(path.join(romDir, file)))]));
  const ports = [];
  for (let port = 6530; port <= 6539; port += 1) if (await portIsFree(port)) ports.push(port);
  if (ports.length < 2) throw new Error(`no free monitor port pair between 6530 and 6539 (free: ${ports.join(", ") || "none"})`);
  const key = keyOf(["video/build.mjs", "video/SCRIPT.md", "video/lib/mcp-client.mjs", "video/lib/vice-session.mjs", "video/lib/bm-tap.mjs", "examples/sidwave-showcase/lib/vice.mjs"],
    { server: server.identity, vice: tools.vice, roms });
  const probe = await cache.step("preflight", key, async (directory) => ({ programs: await probeBasic({ directory, server: server.launch, romDir }) }));
  const result = { server: server.identity, tools, chrome, roms, freePorts: ports, probe: probe.result };
  cache.remember("preflight", result);
  return result;
}

const PULSE_GUARD = ["examples/sidwave-showcase/build.mjs", "examples/sidwave-showcase/pulse_guard.asm", "examples/sidwave-showcase/pulse_guard.yaml", "examples/sidwave-showcase/art.txt", "examples/sidwave-showcase/lib/sidwave.mjs"];

async function productions(cache) {
  const key = keyOf([...PULSE_GUARD, "video/build.mjs", "video/shots/game.mjs", "video/productions"], { server: readJson(path.join(REPO_ROOT, "package.json")).version });
  const step = await cache.step("productions", key, async (directory) => {
    await buildPulseGuard(directory);
    const source = fs.readFileSync(path.join(VIDEO, "productions/bridge_card/bridge_card.asm"), "utf8");
    const bridgeCardBytes = assemblyToPrgDetailed(source).prg.length;
    if (bridgeCardBytes >= 1024) throw new Error(`the Bridge Card assembles to ${bridgeCardBytes} bytes, not under 1 KiB`);
    return { bridgeCardBytes };
  });
  cache.remember("productions", { directory: path.relative(cache.root, step.directory), key });
}

const SHOT_CODE = ["video/lib/mcp-client.mjs", "video/lib/bm-tap.mjs", "video/lib/bm-frames.mjs", "video/lib/bm-names.mjs", "video/lib/vice-session.mjs",
  "video/lib/step.mjs", "video/lib/trace.mjs", "video/lib/png.mjs", "video/shots/run.mjs", "examples/sidwave-showcase/lib/vice.mjs",
  "examples/sidwave-showcase/lib/audio.mjs", "Dockerfile.sidwave-render"];
const SHOT_INPUTS = {
  card: ["video/productions/bridge_card/bridge_card.asm"],
  game: [...PULSE_GUARD, "examples/sidwave-showcase/lib/pilot.mjs"],
  debug: [...PULSE_GUARD, "examples/sidwave-showcase/lib/pilot.mjs", "video/shots/game.mjs"],
  midi: ["examples/sidwave-showcase/convert/harbour_lights.mid"],
  sidwave: ["video/shots/midi.mjs", "video/shots/data/bridge_tune.yaml", "video/shots/data/bridge_tune_v2.yaml"],
  preset: ["video/shots/midi.mjs", "data/sound/examples/chiptune_drive.yaml"],
  tour: [...PULSE_GUARD, "doc/img/logo.png"],
  "audio-render": ["data/sound/examples/chiptune_drive.yaml", "data/sound/examples/ambient_filter.yaml",
    "data/sound/examples/arp_ballad.yaml", "data/sound/examples/funk_bass.yaml", "data/sound/examples/title_fanfare.yaml"],
};
/** The parts of video/.cache/work that a shot writes and later stages read. */
const workParts = (name) => (name === "audio-render" ? ["bed", "midi/stems"] : [name]);

const copy = (from, to) => {
  fs.rmSync(to, { recursive: true, force: true });
  if (fs.existsSync(from)) fs.cpSync(from, to, { recursive: true });
};

/** Puts the work files of a cached shot back, since a later recording with other inputs may have replaced them. */
function restoreShot(name, directory) {
  for (const part of workParts(name)) copy(path.join(directory, "work", part), path.join(WORK, part));
  const palette = path.join(directory, "palette.json");
  if (fs.existsSync(palette)) {
    fs.mkdirSync(SHOT_CACHE, { recursive: true });
    fs.copyFileSync(palette, path.join(SHOT_CACHE, "palette.json"));
  }
}

async function recordShot(cache, name, { server, identity, preflightResult, depends, prepare }) {
  const key = keyOf([...SHOT_CODE, `video/shots/${name}.mjs`, ...(SHOT_INPUTS[name] ?? [])],
    { server: identity, vice: preflightResult.tools.vice, roms: preflightResult.roms, depends });
  const step = await cache.step(name === "audio-render" ? name : "capture", key, async (directory) => {
    prepare?.(directory);
    const recorded = await runShot(name, { shotsRoot: directory, server });
    for (const part of workParts(name)) copy(path.join(WORK, part), path.join(directory, "work", part));
    if (name === "card") fs.copyFileSync(path.join(SHOT_CACHE, "palette.json"), path.join(directory, "palette.json"));
    // Traces name host paths of the recording machine, which may differ from the one that renders (SPEC.md section 10).
    return { frames: recorded.frames, paths: { repo: REPO_ROOT, home: os.homedir() } };
  }, { name });
  restoreShot(name, step.directory);
  return { key, directory: path.relative(cache.root, step.directory), paths: step.result.paths };
}

async function capture(cache, preflightResult, options) {
  const server = serverUnderTest(options.server, cache.root);
  const common = { server: server.launch, identity: server.identity, preflightResult };
  const shots = {};
  // The card shot writes the palette that all other frames use.
  shots.card = await recordShot(cache, "card", common);
  const queue = CAPTURE_SHOTS.filter((name) => name !== "card");
  const failures = [];
  const jobs = Math.max(1, Math.min(3, Math.floor(os.cpus().length / 2)));
  await Promise.all(Array.from({ length: jobs }, async () => {
    for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
      try {
        shots[name] = await recordShot(cache, name, { ...common, depends: shots.card.key });
      } catch (error) {
        failures.push(`${name}: ${error.stack ?? error.message}`);
      }
    }
  }));
  if (failures.length) throw new Error(`capture failed:\n${failures.join("\n")}`);
  cache.remember("capture", shots);
}

async function audioRender(cache, preflightResult, options) {
  const server = serverUnderTest(options.server, cache.root);
  const { midi } = cache.latest("capture");
  const shot = await recordShot(cache, "audio-render", {
    server: server.launch, identity: server.identity, preflightResult, depends: midi.key,
    // The stage reads the recording of shot midi next to its own.
    prepare: (directory) => {
      fs.mkdirSync(path.join(directory, "midi"), { recursive: true });
      fs.copyFileSync(path.join(cache.root, midi.directory, "midi/shot.json"), path.join(directory, "midi/shot.json"));
    },
  });
  cache.remember("audio-render", { "audio-render": shot });
}

/** The recorded shots of the newest capture: their directories, keys and recording paths; restores their work files. */
export function recordedShots(cache) {
  const all = { ...cache.latest("capture"), ...cache.latest("audio-render") };
  for (const [name, shot] of Object.entries(all)) restoreShot(name, path.join(cache.root, shot.directory));
  return {
    all,
    index: Object.fromEntries(Object.entries(all).map(([name, shot]) => [name, path.join(cache.root, shot.directory, name)])),
    palette: path.join(cache.root, all.card.directory, "palette.json"),
    // All shots of one cache are recorded on the same machine.
    paths: all.card.paths,
  };
}

async function deriveStage(cache, shots, mustExist) {
  const pulse = cache.latest("productions");
  const key = keyOf(["README.md", "package.json", "video/timeline.yaml", "video/claims.yaml", "video/lib/derive.mjs", "video/lib/facts.mjs",
    "video/lib/checks.mjs", "video/lib/claims.mjs", "video/lib/srt.mjs", "video/lib/timeline.mjs", "video/web/lib/trace.js", "video/web/lib/clip.js",
    "examples/sidwave-showcase/pulse_guard.yaml"], { shots: Object.fromEntries(Object.entries(shots.all).map(([n, s]) => [n, s.key])), pulse: pulse.key });
  return cache.step("derive", key, (directory) => {
    derive({ videoRoot: VIDEO, shots: shots.index, pulseGuard: path.join(cache.root, pulse.directory), palette: shots.palette, outDir: directory });
    return {};
  }, { mustExist });
}

const RENDER_CODE = ["video/web", "video/render.mjs", "video/lib/cdp.mjs", "video/lib/serve.mjs", "video/lib/redact.mjs"];

/** The video frames that check 5 renders again: 0, 777 and the last one (in a draft, the nearest rendered ones). */
export function determinismFrames(timeline, draft) {
  return [0, 777, timeline.frames - 1].map((n) => {
    const scene = timeline.scenes.find((entry) => n >= entry.start && n < entry.start + entry.frames);
    return draft ? n - ((n - scene.start) % 2) : n;
  });
}

async function framesStage(cache, shots, data, options, mustExist) {
  const timelines = Object.fromEntries(options.cuts.map((cut) => [cut, readJson(path.join(data, `timeline.${cut}.json`))]));
  const code = hashInputs(RENDER_CODE);
  const shared = hashInputs([path.join(data, "facts.json"), path.join(data, "palette.json")], data);
  const chrome = /\d+/.exec(chromeVersion())[0];
  const wanted = options.cuts.flatMap((cut) => timelines[cut].scenes.filter((scene) => !options.scenes || options.scenes.includes(scene.id))
    .map((scene) => {
      const timeline = timelines[cut];
      const key = cacheKey({
        code, shared, envelope: hashInputs([path.join(data, `envelope.${cut}.json`)], data), chrome, draft: options.draft, scene,
        page: { cut, width: timeline.width, height: timeline.height, fps: timeline.fps },
        shots: (scene.shots ?? []).map((name) => shots.all[name]?.key),
      });
      return { cut, scene: scene.id, key, name: `${cut}-${scene.id}` };
    }));
  const missing = options.scenes?.filter((id) => !wanted.some((job) => job.scene === id));
  if (missing?.length) throw new Error(`no scene ${missing.join(", ")} in cut ${options.cuts.join(", ")}`);

  const cached = (job) => fs.existsSync(path.join(cache.root, "frames", `${job.name}-${job.key}`, "result.json"));
  const todo = mustExist ? [] : wanted.filter((job) => options.noCache || !cached(job));
  const rendered = new Map();
  const temporary = path.join(cache.root, "frames", `render-${process.pid}`);
  if (todo.length) {
    const started = performance.now();
    const results = await renderSegments({
      dataDir: data, outDir: temporary, cuts: options.cuts, shots: shots.index, paths: shots.paths, draft: options.draft, check: true,
      select: (cut, scene) => todo.some((job) => job.cut === cut && job.scene === scene),
      hashFrames: (timeline, scene) => determinismFrames(timeline, options.draft).filter((n) => n >= scene.start && n < scene.start + scene.frames),
    });
    for (const result of results) rendered.set(`${result.cut}-${result.scene}`, result);
    const total = results.reduce((sum, result) => sum + result.frames, 0);
    const seconds = (performance.now() - started) / 1000;
    console.log(`frames: ${total} frames rendered in ${seconds.toFixed(1)} s (${(total / seconds).toFixed(1)} per second)`);
  }
  const segments = [];
  for (const job of wanted) {
    const step = await cache.step("frames", job.key, (directory) => {
      const result = rendered.get(job.name);
      fs.renameSync(result.file, path.join(directory, "segment.mkv"));
      writeJson(path.join(directory, "audit.json"), result.audits);
      return { frames: result.frames, screenshots: result.screenshots, seconds: result.seconds, hashes: result.hashes };
    }, { name: job.name, mustExist: mustExist || !rendered.has(job.name) });
    segments.push({ ...job, directory: step.directory, file: path.join(step.directory, "segment.mkv"), hashes: step.result.hashes });
  }
  fs.rmSync(temporary, { recursive: true, force: true });
  return { timelines, segments };
}

/** The recorded shots and rendered beds as the mix reads them, each with its beat grid. */
export function audioSources(shots) {
  const loaded = loadShots(shots.index);
  // shot.json holds absolute paths of the recording machine; the files lie in the work directory.
  const local = (file) => path.join(WORK, file.split("/video/.cache/work/").at(-1));
  for (const [name, grid] of Object.entries(shotGrids(loaded, { repoRoot: REPO_ROOT, local }))) loaded[name].grid = grid;
  const scores = { drive: "chiptune_drive", calm: "ambient_filter", basic: "arp_ballad", tour: "funk_bass", sting: "title_fanfare" };
  const beds = Object.fromEntries(Object.entries(scores).map(([name, score]) => {
    const rendered = loaded["audio-render"].info.files.beds[name];
    const header = parse(fs.readFileSync(path.join(REPO_ROOT, `data/sound/examples/${score}.yaml`), "utf8"));
    return [name, { file: local(rendered.path), seconds: rendered.seconds, tempo: header.tempo, grid: bedGrid(name, header) }];
  }));
  // The sting is the second bar of the fanfare: its call.
  Object.assign(beds.sting, { startBar: 1, bars: 1 });
  beds.neon_run = beds.drive;
  return { loaded, beds };
}

async function mixStage(cache, shots, data, cuts, mustExist) {
  const { loaded, beds } = audioSources(shots);
  const mixes = {};
  for (const cut of cuts) {
    const timeline = readJson(path.join(data, `timeline.${cut}.json`));
    const key = keyOf(["video/lib/mix.mjs", "video/lib/tunes.mjs", "video/lib/loudness.mjs", "video/web/lib/clip.js", "examples/sidwave-showcase/lib/audio.mjs", path.join(data, `timeline.${cut}.json`)],
      { shots: Object.fromEntries(Object.entries(shots.all).map(([n, s]) => [n, s.key])), ffmpeg: tool("ffmpeg", ["-version"]) });
    const step = await cache.step("mix", key, (directory) => {
      const report = mixCut(timeline, { shots: loaded, beds, outDir: directory });
      console.log(`mix ${cut}: ${report.lufs} LUFS, true peak ${report.truePeak} dBTP (${report.loudnorm.mode} loudnorm)`);
      return { ...report, file: path.basename(report.file), envelope: path.basename(report.envelope) };
    }, { name: cut, mustExist });
    fs.copyFileSync(path.join(step.directory, step.result.envelope), path.join(data, `envelope.${cut}.json`));
    mixes[cut] = { key, file: path.join(step.directory, step.result.file), report: step.result };
  }
  return mixes;
}

async function encodeStage(cache, { timelines, segments }, mixes, version, options, mustExist) {
  // A full build leaves no file of an earlier version or run behind.
  if (options.cuts.length === CUTS.length) fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const names = outputNames(version);
  for (const [cut, timeline] of Object.entries(timelines)) {
    const parts = timeline.scenes.map((scene) => {
      const segment = segments.find((entry) => entry.cut === cut && entry.scene === scene.id);
      return { file: segment.file, frames: scene.frames, key: segment.key };
    });
    const variants = [{ file: names[cut].video, scale: 1 }, ...(options.uploadMaster ? [{ file: names[cut].master, scale: 2 }] : [])];
    for (const variant of variants) {
      const key = keyOf(["video/lib/encode.mjs"], { segments: parts.map((p) => p.key), mix: mixes[cut].key, draft: options.draft, scale: variant.scale, version });
      const step = await cache.step("encode", key, async (directory) => {
        await encode({ segments: parts, audio: mixes[cut].file, out: path.join(directory, variant.file), cut, fps: timeline.fps, draft: options.draft, scale: variant.scale });
        return {};
      }, { name: `${cut}${variant.scale === 1 ? "" : "-master"}`, mustExist });
      fs.copyFileSync(path.join(step.directory, variant.file), path.join(OUT, variant.file));
    }
  }
}

/** QA pictures: out/qa/<cut>/<scene>-<pct>[-guides].png and one contact sheet per cut. */
async function qaStills(cache, shots, data, timelines) {
  const temporary = path.join(cache.root, "package-stills");
  fs.rmSync(path.join(OUT, "qa"), { recursive: true, force: true });
  for (const guides of [false, true]) {
    const stills = await renderStills({ dataDir: data, outDir: temporary, cuts: Object.keys(timelines), percents: [10, 50, 90], shots: shots.index, paths: shots.paths, guides });
    for (const still of stills) {
      const file = path.join(OUT, "qa", still.cut, path.basename(still.file));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.copyFileSync(still.file, file);
    }
  }
  for (const [cut, timeline] of Object.entries(timelines)) {
    const files = timeline.scenes.flatMap((scene) => [10, 50, 90].map((pct) => path.join(OUT, "qa", cut, `${scene.id}-${pct}.png`)));
    contactSheet(files, path.join(OUT, "qa", `${cut}-sheet.png`), { cut });
  }
  fs.rmSync(temporary, { recursive: true, force: true });
}

/** Checks 16-23 use the compiled full timeline, both published descriptions and both rendered end cards. */
export function round2BuildChecks({ timelines, facts, shots, thumbnailText, out = OUT }) {
  const timeline = timelines.full;
  const descriptions = ["full", "short"].map((cut) => ({
    name: `${cut} description`, text: fs.readFileSync(path.join(out, `youtube-${cut}.md`), "utf8"),
  }));
  const endCards = ["full", "short"].map((cut) => ({
    name: `${cut} end card`,
    text: timelines[cut].scenes.flatMap((scene) => scene.beats ?? [])
      .filter((beat) => beat.do === "end-panel").flatMap((beat) => beat.lines ?? [])
      .map((line) => line.text).filter((text) => typeof text === "string").join("\n"),
  }));
  const shortTexts = timelines.short.scenes.flatMap((scene) => [
    ...(scene.captions ?? []).map((caption) => ({ name: `short ${scene.id} caption`, text: caption.text })),
    ...(scene.beats ?? []).filter((beat) => beat.do === "end-panel")
      .map((beat) => ({ name: `short ${scene.id} end panel`, text: (beat.lines ?? []).map((line) => line.text ?? "").join("\n") })),
  ]);
  return checks.round2Checks({
    timeline,
    indicatorTitles: chapterList(timeline).map(({ title }) => title),
    overviewTitles: timeline.scenes.flatMap((scene) => scene.beats ?? []).find((beat) => beat.do === "overview")?.rows ?? [],
    toolNames: facts.toolNames,
    toolOps: facts.toolOps,
    recordedFormats: loadFormats(shots.index.sidwave),
    viewFormats: conversionView(facts.formats),
    texts: [...descriptions, ...shortTexts, { name: "thumbnail", text: thumbnailText }],
    descriptions,
    endCards,
  });
}

/** Check 24: the transitions of every built cut, with their excerpts, spectrograms and table below out/qa/audio/. */
export function checkAudioTransitions({ shots, timelines, mixes }) {
  const { loaded, beds } = audioSources(shots);
  const directory = path.join(OUT, "qa", "audio");
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  const sources = new Map();
  const load = (file) => {
    if (!sources.has(file)) sources.set(file, loadSource(file));
    return sources.get(file);
  };
  const table = [];
  const failures = Object.entries(timelines).flatMap(([cut, timeline]) => {
    const plan = planAudio(timeline, { shots: loaded, beds });
    const samples = readMix(mixes[cut].file);
    writeExcerpts(plan, mixes[cut].file, directory);
    table.push(...transitionTable(plan, samples), "");
    return checkTransitions(plan, samples, load);
  });
  fs.writeFileSync(path.join(directory, "transitions.txt"), `${table.join("\n")}\n`);
  return failures;
}

function acceptanceChecks({ cache, shots, data, frames, mixes, preflightResult, version, options, traceSources, thumbnailText }) {
  const { timelines, segments } = frames;
  const round2Timelines = Object.fromEntries(CUTS.map((cut) => [cut, timelines[cut] ?? readJson(path.join(data, `timeline.${cut}.json`))]));
  const cuts = Object.keys(timelines);
  const names = outputNames(version);
  const video = (cut) => path.join(OUT, names[cut].video);
  const audits = Object.fromEntries(cuts.map((cut) => [cut, segments.filter((s) => s.cut === cut).flatMap((s) => readJson(path.join(s.directory, "audit.json")))]));
  const loaded = loadShots(shots.index);
  for (const [name, shot] of Object.entries(loaded)) {
    const directory = path.join(shot.directory, "frames");
    shot.frameFiles = fs.existsSync(directory) ? fs.readdirSync(directory).filter((file) => file.endsWith(".png")).length : 0;
    if (name === "game") shot.sound = checks.measureSound(path.join(shot.directory, "sound.wav"));
  }
  const timelineDoc = parse(fs.readFileSync(path.join(VIDEO, "timeline.yaml"), "utf8"));
  const facts = readJson(path.join(data, "facts.json"));
  const perCut = async (check) => (await Promise.all(cuts.map(check))).flat();
  const seconds = (cut, frame) => frame / timelines[cut].fps;

  return checks.runChecks([
    { id: 1, name: "resolution, frame rate and duration", run: () => perCut((cut) => [
      ...checks.checkTimelineDuration(timelines[cut]),
      ...checks.checkVideo(cut, checks.probeVideo(video(cut)), { ...checks.EXPECTED[cut], frames: timelines[cut].frames }),
    ]) },
    { id: 2, name: "loudness and silences", run: () => perCut((cut) => checks.checkLoudness(cut, checks.measureAudio(video(cut)),
      mixes[cut].report.silences.map(({ from, to }) => [seconds(cut, from), seconds(cut, to)]))) },
    { id: 3, name: "black and frozen intervals", run: () => perCut((cut) => checks.checkBlackFreeze(cut, checks.detectBlackAndFreeze(video(cut)),
      timelines[cut].scenes.filter((scene) => scene.static).map((scene) => [seconds(cut, scene.start), seconds(cut, scene.start + scene.frames)]))) },
    { id: 4, name: "first frame", run: () => perCut((cut) => {
      const [scene] = timelines[cut].scenes;
      return checks.checkFirstFrame(cut, { brightShare: checks.firstFrameBrightShare(video(cut)), audit: audits[cut].find((a) => a.frame === 0), title: scene.beats.find((beat) => beat.do === "title" && beat.at === 0)?.name });
    }) },
    { id: 5, name: "determinism", run: async () => {
      const failures = [];
      const outDir = path.join(cache.root, "determinism");
      for (const cut of cuts) {
        const sequential = Object.assign({}, ...segments.filter((s) => s.cut === cut).map((s) => s.hashes));
        const fresh = {};
        // A fresh Chrome for every frame, last frame first.
        for (const n of determinismFrames(timelines[cut], options.draft).reverse()) {
          const [still] = await renderStills({ dataDir: data, outDir, cuts: [cut], frames: [n], shots: shots.index, paths: shots.paths, workers: 1 });
          fresh[n] = sha256(fs.readFileSync(still.file));
        }
        failures.push(...checks.checkDeterminism(cut, sequential, fresh));
      }
      fs.rmSync(outDir, { recursive: true, force: true });
      return failures;
    } },
    { id: 6, name: "shots", run: () => checks.checkShots(loaded) },
    { id: 7, name: "trace integrity", run: () => checks.checkTraces(timelines, loaded, audits) },
    { id: 8, name: "claims", run: () => claimFailures({ videoRoot: VIDEO, facts, timelineDoc }) },
    { id: 9, name: "text fit", run: () => checks.checkFit(audits) },
    { id: 10, name: "safe areas", run: () => [...checks.checkSafe(audits), ...checks.checkOverlap(audits)] },
    { id: 11, name: "caption contrast", run: () => checks.checkContrast(audits) },
    { id: 12, name: "privacy", run: () => {
      const needles = checks.privacyNeedles({ home: os.homedir(), user: os.userInfo().username });
      if (shots.paths.home !== os.homedir()) needles.push(...checks.privacyNeedles({ home: shots.paths.home }).slice(-1));
      const outputs = checks.filesBelow(OUT).filter((file) => path.basename(file) !== "report.json" && !file.endsWith(".tar.gz"))
        .map((file) => ({ name: path.relative(OUT, file), text: fs.readFileSync(file).toString("latin1") }));
      const traces = traceSources.map((source) => ({ name: source.name, text: `${source.text}\n${checks.decodedHex(source.text)}` }));
      const rendered = cuts.map((cut) => ({ name: `rendered text of the ${cut} cut`, text: audits[cut].map((audit) => audit.text).join("\n") }));
      return checks.checkPrivacy([...outputs, ...traces, ...rendered], needles);
    } },
    { id: 13, name: "ROMs", run: () => checks.checkRoms(preflightResult.roms, pinnedRomHashes(), loaded) },
    { id: 14, name: "npm package", run: () => checks.checkPackageFiles(checks.packedFiles(REPO_ROOT)) },
    { id: 15, name: "reading time", run: () => checkReadingTime(timelines) },
    ...round2BuildChecks({ timelines: round2Timelines, facts, shots, thumbnailText }),
    { id: 24, name: "audio transitions", run: () => checkAudioTransitions({ shots, timelines, mixes }) },
  ]);
}

async function packageStage(cache, { shots, data, derived, frames, mixes, preflightResult, version, options }) {
  const started = performance.now();
  const facts = readJson(path.join(data, "facts.json"));
  const { timelines } = frames;
  const names = outputNames(version);
  for (const cut of Object.keys(timelines)) {
    fs.copyFileSync(path.join(derived, `captions.${cut}.srt`), path.join(OUT, names[cut].captions));
  }
  fs.writeFileSync(path.join(OUT, "youtube-full.md"), youtubeFull({ facts,
    timeline: timelines.full ?? readJson(path.join(data, "timeline.full.json")), captionsFile: names.full.captions }));
  fs.writeFileSync(path.join(OUT, "youtube-short.md"), youtubeShort({ facts }));
  // The thumbnail uses shots of the full cut, whose timeline the derive stage always writes.
  const { file: thumbnail, text: thumbnailText } = await renderNamedStill({ name: "thumbnail", dataDir: data,
    outDir: path.join(cache.root, "thumbnail"), shots: shots.index, paths: shots.paths, includeText: true });
  fs.copyFileSync(thumbnail, path.join(OUT, "c64bridge-video-thumbnail.png"));
  posterJpeg(thumbnail, path.join(OUT, "video-poster.jpg"));
  await qaStills(cache, shots, data, timelines);
  const traceSources = tracesArchive(shots.index, {
    directory: path.join(cache.root, "traces"), archive: path.join(OUT, `c64bridge-video-traces-${version}.tar.gz`), paths: shots.paths,
  });
  await exportArchitecture({ out: path.join(OUT, "architecture"), shots: shots.index,
    palette: readJson(shots.palette) });

  const outputs = Object.fromEntries(checks.filesBelow(OUT).filter((file) => !file.includes(`${path.sep}qa${path.sep}`) && !file.endsWith("manifest.json"))
    .map((file) => [path.relative(OUT, file), { bytes: fs.statSync(file).size, sha256: sha256(fs.readFileSync(file)) }]));
  const spike = path.join(SHOT_CACHE, "spike.json");
  writeJson(path.join(OUT, "c64bridge-video-manifest.json"), {
    version, draft: options.draft, cuts: Object.keys(timelines),
    server: preflightResult.server,
    tools: { ...preflightResult.tools, chrome: chromeVersion() },
    roms: preflightResult.roms,
    inputs: hashInputs(["README.md", "package.json", "video/timeline.yaml", "video/claims.yaml", "video/productions"]),
    shots: Object.fromEntries(Object.entries(shots.all).map(([name, shot]) => [name, shot.key])),
    loudness: Object.fromEntries(Object.entries(mixes).map(([cut, { report }]) => [cut, { lufs: report.lufs, truePeak: report.truePeak }])),
    spike: fs.existsSync(spike) ? readJson(spike) : undefined,
    stages: cache.timings,
    outputs,
  });

  if (options.draft && !options.check) {
    console.log("checks: skipped in a draft build (use --check)");
  } else {
    const results = await acceptanceChecks({ cache, shots, data, frames, mixes, preflightResult, version, options, traceSources, thumbnailText });
    const report = JSON.stringify({ draft: options.draft, cuts: Object.keys(timelines), checks: results }, null, 2)
      .split(REPO_ROOT).join("<repo>").split(os.homedir()).join("~");
    writeJson(path.join(OUT, "qa/report.json"), JSON.parse(report));
    for (const result of results) {
      console.log(`check ${String(result.id).padStart(2)} ${result.passed ? "pass" : "FAIL"}  ${result.name}`);
      for (const failure of result.failures.slice(0, 15)) console.log(`      ${failure}`);
      if (result.failures.length > 15) console.log(`      ... ${result.failures.length - 15} more in out/qa/report.json`);
    }
    const failed = results.filter((result) => !result.passed);
    if (failed.length) throw new Error(`${failed.length} acceptance checks failed (${failed.map((r) => r.id).join(", ")}); see video/out/qa/report.json`);
  }
  console.log(`package: ${((performance.now() - started) / 1000).toFixed(1)} s`);
}

export async function build(options) {
  const root = path.resolve(process.env.VIDEO_CACHE || SHOT_CACHE);
  const cache = createCache({ root, noCache: options.noCache });
  const first = STAGES.indexOf(options.from);
  const last = STAGES.indexOf(options.to);
  const runs = (stage) => STAGES.indexOf(stage) >= first && STAGES.indexOf(stage) <= last;
  const wanted = (stage) => STAGES.indexOf(stage) <= last;
  const skipped = (stage) => STAGES.indexOf(stage) < first;
  const started = performance.now();
  try {
    const preflightResult = runs("preflight") ? await preflight(cache, options) : cache.latest("preflight");
    if (runs("productions")) await productions(cache);
    if (runs("capture")) await capture(cache, preflightResult, options);
    if (runs("audio-render")) await audioRender(cache, preflightResult, options);
    if (!wanted("derive")) return;
    const shots = recordedShots(cache);
    const derived = (await deriveStage(cache, shots, skipped("derive"))).directory;
    const data = path.join(derived, "data");
    if (!wanted("mix")) return;
    const mixes = await mixStage(cache, shots, data, options.cuts, skipped("mix"));
    if (!wanted("frames")) return;
    const frames = await framesStage(cache, shots, data, options, skipped("frames"));
    if (options.scenes) for (const segment of frames.segments) console.log(`${segment.cut} ${segment.scene}: ${segment.file}`);
    if (!wanted("encode")) return;
    const { version } = readJson(path.join(data, "facts.json"));
    if (runs("encode")) await encodeStage(cache, frames, mixes, version, options, false);
    if (!wanted("package")) return;
    await packageStage(cache, { shots, data, derived, frames, mixes, preflightResult, version, options });
  } finally {
    const total = Math.round((performance.now() - started) / 100) / 10;
    writeJson(path.join(root, "timings.json"), { totalSeconds: total, draft: options.draft, stages: cache.timings });
    console.log(`total: ${total} s`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // An interrupted run ends through process.exit, whose handlers end every started process.
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));
  try {
    await build(parseFlags(process.argv.slice(2)));
    process.exit(0);
  } catch (error) {
    console.error(error.stack ?? error.message);
    process.exit(1);
  }
}
