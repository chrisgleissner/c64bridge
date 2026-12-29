// facts.json (SPEC.md section 5.3): everything on screen that changes with a release, taken from the recorded traces, the
// README and the Pulse Guard build. `evidence` holds the values that claims.yaml entries about the traffic refer to.
import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { callNumbers, findMessage, monitorFrames, parseTrace, resultText, serverVersion } from "../web/lib/trace.js";

const CLIENTS = { claudeCode: "Claude Code", codex: "Codex CLI", copilot: "GitHub Copilot CLI" };

/** The VICE install command of each client, from the client table of the README. */
export function installCommands(readme) {
  return Object.fromEntries(Object.entries(CLIENTS).map(([key, client]) => {
    const row = readme.split("\n").find((line) => line.startsWith(`| [${client}]`) && line.includes("C64_MODE=vice"));
    const command = row && [...row.matchAll(/`([^`]*C64_MODE=vice[^`]*)`/g)][0]?.[1];
    if (!command) throw new Error(`README.md: the client table has no VICE install command for ${client}`);
    return [key, { vice: command }];
  }));
}

/** The counts of the generated "MCP API Reference" sentence of the README. */
export function readmeCounts(readme) {
  const found = /exposes \*\*(\d+) tools\*\*, \*\*(\d+) resources\*\*, and \*\*(\d+) prompts\*\*/.exec(readme);
  if (!found) throw new Error("README.md: the sentence with the tool, resource and prompt counts was not found");
  const [tools, resources, prompts] = found.slice(1).map(Number);
  return { tools, resources, prompts };
}

/**
 * resources/list also names the packaged skills (c64://skills/...) and c64://platform/status. The README counts only the
 * remaining knowledge resources.
 */
export function resourceBreakdown(names) {
  const skills = names.filter((uri) => uri.startsWith("c64://skills/")).length;
  const status = names.filter((uri) => uri === "c64://platform/status").length;
  return { knowledge: names.length - skills - status, skills, status };
}

/** Fails when the lists of the recorded server and the README disagree. */
export function crossCheckCounts({ tools, prompts, resourceBreakdown: breakdown }, readme) {
  const stated = readmeCounts(readme);
  const recorded = { tools, resources: breakdown.knowledge, prompts };
  const differences = Object.keys(stated).filter((key) => stated[key] !== recorded[key])
    .map((key) => `${key}: README.md says ${stated[key]}, the recorded server lists ${recorded[key]}${key === "resources" ? " (without skills and platform status)" : ""}`);
  if (differences.length) throw new Error(`counts differ: ${differences.join("; ")}`);
}

export function pulseGuardFacts({ build, scoreText }) {
  const score = parse(scoreText);
  const songs = score?.songs?.length;
  const effects = Object.keys(score?.effects ?? {}).length;
  if (!Number.isInteger(build?.prgBytes) || !songs || !effects) throw new Error("Pulse Guard: the build information or the score names no size, songs or effects");
  if (effects !== build.effects?.length) throw new Error(`Pulse Guard: the score has ${effects} effects, the build ${build.effects?.length}`);
  return { prgBytes: build.prgBytes, programBytes: build.programBytes, songs, effects };
}

/** Number of successful capture_frame calls with pixels in a trace, counting the commands of c64_batch calls. */
export function captureCalls(records) {
  const succeeded = new Set(records.filter((r) => r.ch === "mcp" && r.kind === "response" && r.isError === false).map((r) => r.id));
  let count = 0;
  for (const record of records) {
    if (record.ch !== "mcp" || record.kind !== "request" || record.method !== "tools/call" || !succeeded.has(record.id) || typeof record.raw !== "string") continue;
    const { name, arguments: args } = JSON.parse(record.raw).params;
    const calls = name === "c64_batch" ? args.commands : [{ tool: name, args }];
    count += calls.filter((c) => c.tool === "c64_graphics" && c.args?.op === "capture_frame" && c.args.includePixels === true).length;
  }
  return count;
}

const json = (found) => {
  try {
    return JSON.parse(resultText(found.message));
  } catch {
    return undefined;
  }
};
const text = (found) => resultText(found.message);
const succeeded = (found) => found.record.isError === false;

/** Evaluates `test` and reports false when the trace lacks the message it reads, so that only the claim fails. */
function holds(test) {
  try {
    return Boolean(test());
  } catch {
    return false;
  }
}

/**
 * What the traces show for the statements of the video. `shots` is { name: { trace, info, vars? } }; `labels` are the
 * Pulse Guard labels.
 */
export function traceEvidence(shots, labels) {
  const at = (shot, call, part = "response") => findMessage(shots[shot].trace, { call, part });
  const helloFrames = () => monitorFrames(shots.hello.trace, 2);
  const requests = () => helloFrames().filter((frame) => frame.dir === "c2s");
  const body = (frame) => String.fromCharCode(...frame.bytes.subarray(11, frame.known));
  const typed = () => requests().findIndex((frame) => frame.name === "keyboard feed" && body(frame).includes("RUN"));
  const lines = ["HELLO FROM YOUR AGENT", "I CAN SEE THIS SCREEN"];
  const joystick = () => shots.game.trace.filter((r) => r.ch === "mcp" && r.kind === "request" && typeof r.raw === "string" && r.raw.includes('"op":"joystick"')).length;

  return {
    helloUsesBinaryMonitor: holds(() => requests().length > 0),
    writesAndTypesRun: holds(() => typed() > 0 && requests().slice(0, typed()).some((frame) => frame.name === "memory set")),
    // A memory get of the text screen ($0400) after the keyboard feed. Body: side effects, start, end, bank.
    readsScreenAfterRun: holds(() => typed() >= 0 && requests().slice(typed() + 1)
      .some((frame) => frame.name === "memory get" && frame.bytes[12] === 0x00 && frame.bytes[13] === 0x04)),
    helloReadBack: holds(() => lines.every((line) => text(at("hello", 3)).includes(line))),
    framesFromCapture: holds(() => Object.values(shots).every((shot) => captureCalls(shot.trace) >= shot.info.frames)),
    allShotsOnVice: holds(() => Object.values(shots).filter((shot) => shot.info.frames > 0)
      .every((shot) => shot.trace.some((r) => r.ch === "proc" && r.name === "vice"))),
    cardRunsOnC64: holds(() => succeeded(at("card", 1)) && text(at("card", 2)).includes("MCP SERVER FOR VICE")),
    bugReportsLine: holds(() => at("bugfix", 2).record.isError && text(at("bugfix", 2)).includes("?SYNTAX ERROR IN 20")),
    bugFixConfirmed: holds(() => succeeded(at("bugfix", 3)) && text(at("bugfix", 4)).includes("ALL SYSTEMS GO")),
    gameLoadedAndRun: holds(() => succeeded(at("game", 3))),
    gameSteeredByJoystick: holds(() => joystick() > 1),
    gameReadsRamEveryFrame: holds(() => shots.game.vars.frames.length === shots.game.info.frames),
    breakpointByLabel: holds(() => at("debug", 5, "request").request.params.arguments.address === "sfx" && succeeded(at("debug", 5))),
    registerAIsShotEffect: holds(() => {
      const hit = json(at("debug", 7));
      return hit.matched === true && Number.parseInt(hit.pc.slice(1), 16) === labels.sfx &&
        hit.registers.find((register) => register.name === "A").value === labels.sidsource_fx_shot;
    }),
    shotSpawned: holds(() => {
      const { before, after } = shots.debug.info.shotY;
      return before.every((y) => y === 0) && after.some((y) => y !== 0);
    }),
    gameResumed: holds(() => succeeded(at("debug", 13)) && shots.debug.info.marks.resumed.count > 1),
    midiPlayed: holds(() => json(at("midi", 2)).playing === true),
    lossIsOneDrumHit: holds(() => {
      const [loss, ...more] = json(at("midi", 2)).losses;
      return more.length === 0 && loss.code === "notes.drums" && loss.count === 1;
    }),
    presetPlays: holds(() => succeeded(at("preset", 1))),
  };
}

const read = (directory, file) => fs.readFileSync(path.join(directory, file), "utf8");

/** The full tools/list operation metadata saved beside the elided lists trace. */
export function loadToolOps(directory) {
  const file = path.join(directory, "tools.json");
  if (!fs.existsSync(file)) throw new Error(`shot lists is missing tools.json: ${file}`);
  const content = fs.readFileSync(file, "utf8");
  if (!content.trim()) throw new Error(`shot lists has empty tools.json: ${file}`);
  let tools;
  try {
    tools = JSON.parse(content);
  } catch (error) {
    throw new Error(`shot lists has invalid tools.json: ${file}`, { cause: error });
  }
  if (!Array.isArray(tools) || tools.length === 0) throw new Error(`shot lists has empty tools.json: ${file}`);
  return tools;
}

/** The full `formats` response, which shot `sidsource` stores beside its trace (the trace elides it). */
export function loadFormats(directory) {
  const file = path.join(directory, "formats.json");
  if (!fs.existsSync(file)) throw new Error(`shot sidsource is missing formats.json: ${file}`);
  const formats = JSON.parse(fs.readFileSync(file, "utf8")).formats;
  if (!Array.isArray(formats) || !formats.length) throw new Error(`shot sidsource has no formats in ${file}`);
  return formats;
}

/** The recorded shots as { name: { directory, trace, info, vars? } } from { name: directory }. */
export function loadShots(index) {
  return Object.fromEntries(Object.entries(index).map(([name, directory]) => {
    const shot = { directory, trace: parseTrace(read(directory, "trace.jsonl")), info: JSON.parse(read(directory, "shot.json")) };
    if (fs.existsSync(path.join(directory, "vars.json"))) shot.vars = JSON.parse(read(directory, "vars.json"));
    return [name, shot];
  }));
}

/**
 * shots           { name: shot directory } of every recorded shot
 * readme          README.md
 * pulseGuard      { build, labels, scoreText } of the `productions` stage
 */
export function buildFacts({ shots: index, readme, license, pulseGuard }) {
  const shots = loadShots(index);
  const lists = shots.lists.trace;
  const listed = (method) => findMessage(lists, { method, part: "response" }).record.names;
  const version = serverVersion(lists);
  const others = Object.entries(shots).filter(([, shot]) => serverVersion(shot.trace) !== version).map(([name]) => name);
  if (!version || others.length) throw new Error(`the shots were not all recorded from server ${version}: ${others.join(", ")}`);
  const vice = /VICE (\d+\.\d+)/.exec(text(findMessage(lists, { call: 1, part: "response" })))?.[1];
  if (!vice) throw new Error("shot lists reports no VICE version");
  const names = { tools: listed("tools/list"), resources: listed("resources/list"), prompts: listed("prompts/list") };
  const facts = {
    version,
    vice,
    license,
    tools: names.tools.length,
    resources: names.resources.length,
    prompts: names.prompts.length,
    resourceBreakdown: resourceBreakdown(names.resources),
    toolNames: names.tools,
    // toolOps
    toolOps: loadToolOps(shots.lists.directory),
    resourceNames: names.resources,
    promptNames: names.prompts,
    install: installCommands(readme),
    pulseGuard: pulseGuardFacts(pulseGuard),
    // sidsource
    ...(() => {
      if (!shots.sidsource) return {};
      const reply = (number) => {
        const found = findMessage(shots.sidsource.trace, { call: number, part: "response" });
        if (found.record.isError) throw new Error(`sidsource call ${number} failed`);
        const value = JSON.parse(resultText(found.message));
        if (!value || typeof value !== "object") throw new Error(`sidsource call ${number} has no data`);
        return value;
      };
      const formats = loadFormats(shots.sidsource.directory);
      const validation = { v1: reply(2), v2: reply(5) };
      if (validation.v1.valid !== true || validation.v2.valid !== true) throw new Error("sidsource score validation failed");
      const lint = { v1: reply(3), v2: reply(6) };
      const compiled = { v1: reply(4), v2: reply(7) };
      const exported = reply(10);
      const imported = reply(11);
      const replayed = reply(12);
      const scoreFile = (name) => {
        const text = read(shots.sidsource.directory, name);
        return { file: name, text, doc: parse(text) };
      };
      return {
        formats,
        sidsource: {
          scores: { v1: scoreFile("bridge_tune.yaml"), v2: scoreFile("bridge_tune_v2.yaml"), roundtrip: scoreFile("bridge_tune_roundtrip.yaml") },
          sngBytes: shots.sidsource.info.roundtrip?.sngBytes,
          roundtripBytes: replayed.program?.bytes,
          playing: { v1: reply(8).playing === true, v2: reply(9).playing === true },
          validation,
          lint,
          compileBytes: { v1: compiled.v1.bytes, v2: compiled.v2.bytes },
          losses: { goattracker: exported.losses ?? [], roundtrip: imported.losses ?? [] },
          roundtrip: { exported: exported.written === true, imported: imported.written === true,
            playing: replayed.playing === true, result: replayed.summary, scorePath: shots.sidsource.info.roundtrip?.scorePath },
        },
      };
    })(),
    // The enum of play_preset, recorded by shot `preset` because the tools/list response is elided from the trace.
    examples: shots.preset.info.presets.length,
    underTheHood: callNumbers(shots.hello.trace, 2),
    evidence: traceEvidence(shots, pulseGuard.labels),
  };
  crossCheckCounts(facts, readme);
  return facts;
}
