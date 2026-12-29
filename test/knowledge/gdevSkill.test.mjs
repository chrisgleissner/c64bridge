// .github/skills/game-development/SKILL.md: tool names, operations, arguments, limits and result fields are compared with
// the tool registry and the code behind it. Every operation and argument in the skill text must exist.
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { toolRegistry } from "../../src/tools/registry/index.js";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";
import { MAX_FRAMES_LIMIT, parseTimeline } from "../../src/testing/scenario.js";
import { parseMachineProfile, planUltimateProfile, planViceProfile } from "../../src/machineProfile.js";
import { SFX_PRESETS } from "../../src/tools/sidsourceSfxPresets.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// The skill holds what every game needs; the arguments of the later steps are in data/gamedev/workflow.md.
const skill = [".github/skills/game-development/SKILL.md", "data/gamedev/workflow.md"].map((file) => fs.readFileSync(path.join(root, file), "utf8")).join("\n");

const operations = (tool) => {
  const descriptor = toolRegistry.list().find((t) => t.name === tool);
  assert.ok(descriptor, `tool ${tool}`);
  const ops = process.env.C64BRIDGE_VERBOSE_SCHEMA === "1" ? descriptor.inputSchema["x-c64bridge-operations"] : undefined;
  return ops;
};

/** Required and optional argument names of an operation, from the verbose registry schema. */
function argumentsOf(tool, op) {
  const previous = process.env.C64BRIDGE_VERBOSE_SCHEMA;
  process.env.C64BRIDGE_VERBOSE_SCHEMA = "1";
  try {
    const descriptor = toolRegistry.list().find((t) => t.name === tool);
    const found = descriptor.inputSchema["x-c64bridge-operations"]?.find((entry) => entry.op === op);
    assert.ok(found, `${tool} has no op ${op} in the verbose schema`);
    return new Set([...(found.required ?? []), ...(found.optional ?? [])]);
  } finally {
    if (previous === undefined) delete process.env.C64BRIDGE_VERBOSE_SCHEMA;
    else process.env.C64BRIDGE_VERBOSE_SCHEMA = previous;
  }
}

/** [tool, op, arguments that the skill names for it] */
const CLAIMS = {
  "GDEV-612": [["c64_project", "init", ["dir", "name", "toolchain"]], ["c64_project", "build", ["dir", "listing"]], ["c64_project", "status", ["dir"]], ["c64_program", "run_prg", ["symbolsFile"]]],
  "GDEV-613": [["c64_select_backend", "select", ["backend"]], ["c64_program", "load_prg", ["symbolsFile"]], ["c64_debug", "create_checkpoint", ["address"]], ["c64_debug", "wait_for_state", []]],
  "GDEV-614": [["c64_debug", "diagnose", ["codeRange", "frameCounter", "crashRecord"]]],
  "GDEV-615": [["c64_debug", "profile_border", ["markers", "idleColor"]]],
  "GDEV-616": [["c64_debug", "profile_frame", ["frameClock", "frames", "routines", "mainLoop"]]],
  "GDEV-618": [["c64_program", "run_prg", ["path", "location", "symbolsFile"]]],
  "GDEV-619": [["c64_input", "joystick", ["port", "controls", "action", "durationMs"]], ["c64_input", "key", ["key"]]],
  "GDEV-620": [["c64_sound", "capture_samples", ["count"]]],
  "GDEV-622": [["c64_test", "run_scenario", ["program", "frameClock", "maxFrames", "timeline", "timelinePath", "hardReset", "snapshot", "verbose", "mode", "server", "machine"]]],
  "GDEV-623": [["c64_test", "matrix", ["scenarioPath", "program", "frameClock", "maxFrames", "axes"]]],
  "GDEV-629": [["c64_test", "record", ["program", "frameClock", "frames", "outputPath", "overwrite", "timeline"]], ["c64_test", "replay", ["program", "frameClock", "timelinePath", "maxFrames"]]],
  "GDEV-631": [["c64_test", "unit", ["source", "prgPath", "symbolsFile", "entry", "cases"]]],
  "GDEV-632": [["c64_test", "fuzz", ["program", "frameClock", "seed", "runs", "framesPerRun", "stateHash", "softlockFrames", "outputDir", "maxFailures", "frameTimeoutMs", "policy"]]],
  "GDEV-633": [["c64_program", "lint", ["source", "path", "rules", "cycles"]]],
  "GDEV-634": [["c64_sidsource", "compile", ["output", "origin", "outputDir", "assembler"]]],
  "GDEV-637": [["c64_sound", "audition_sfx", ["sfxPreset", "effect", "voice", "includeScore"]]],
  "GDEV-638": [["c64_config", "apply_profile", ["machine"]], ["c64_config", "restore", ["path"]], ["c64_config", "write_cfg", ["machine", "prgPath"]], ["c64_config", "get", []], ["c64_config", "set", []]],
};

knowledgeTest(["GDEV-612", "GDEV-613", "GDEV-614", "GDEV-615", "GDEV-616", "GDEV-618", "GDEV-619", "GDEV-620", "GDEV-622", "GDEV-623", "GDEV-629", "GDEV-631", "GDEV-632", "GDEV-633", "GDEV-634", "GDEV-637", "GDEV-638"], "every tool, operation and argument that the skill names exists in the tool registry, and the skill text names each of them", () => {
  for (const [id, claims] of Object.entries(CLAIMS)) {
    for (const [tool, op, args] of claims) {
      const known = argumentsOf(tool, op);
      assert.ok(skill.includes(tool), `${id}: the skill never names ${tool}`);
      assert.ok(skill.includes(`"${op}"`), `${id}: the skill never names op "${op}"`);
      for (const arg of args) {
        assert.ok(known.has(arg), `${id}: ${tool} ${op} has no argument ${arg}`);
        assert.ok(skill.includes(arg), `${id}: the skill never names ${arg}`);
      }
    }
  }
  // Negative case: an argument that the registry does not have is detected.
  assert.equal(argumentsOf("c64_debug", "diagnose").has("frameCounterLabel"), false);
});

knowledgeTest(["GDEV-612", "GDEV-613"], "c64_project init, build and status return what the skill lists: prgPath, labelsPath, diagnostics and a memoryMap with findings", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gdev-skill-"));
  const ctx = { client: { getAvailableBackends: () => ["vice"] }, platform: { id: "vice", features: [], limitedFeatures: [] }, rag: {}, logger: { info() {}, warn() {}, error() {}, debug() {} }, setPlatform() {} };
  const data = (result) => result.structuredContent?.data ?? JSON.parse(result.content[0].text);
  try {
    const init = await toolRegistry.invoke("c64_project", { op: "init", dir, name: "gdev", toolchain: "builtin" }, ctx);
    assert.equal(init.isError, undefined, JSON.stringify(init.content));
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "c64project.json"), "utf8"));
    for (const key of ["segments", "vicBank", "port01Plan"]) assert.ok(key in manifest, `c64project.json has ${key}`);
    assert.ok(manifest.segments.length > 0 && ["name", "start", "end", "kind"].every((k) => k in manifest.segments[0]));
    const build = data(await toolRegistry.invoke("c64_project", { op: "build", dir, listing: true }, ctx));
    const result = build.data ?? build;
    for (const key of ["prgPath", "labelsPath", "memoryMap"]) assert.ok(key in result, `build result has ${key}`);
    assert.ok(Array.isArray(result.memoryMap.findings), "memoryMap.findings is an array");
    assert.deepEqual(result.memoryMap.findings, [], "a fresh project has no findings");
    const status = data(await toolRegistry.invoke("c64_project", { op: "status", dir }, ctx));
    assert.ok(JSON.stringify(status).includes("builtin"), "status lists the detected tools");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

knowledgeTest(["GDEV-619", "GDEV-620", "GDEV-626", "GDEV-625"], "joystick (default tap 80 ms), capture_samples (at most 65536) and the scenario limits (maxFrames 200000, frameHash 8-64 hex, bcd 1-4 bytes) are the ones in the skill", () => {
  const previous = process.env.C64BRIDGE_VERBOSE_SCHEMA;
  process.env.C64BRIDGE_VERBOSE_SCHEMA = "1";
  try {
    const find = (tool, op) => toolRegistry.list().find((t) => t.name === tool).inputSchema["x-c64bridge-operations"].find((e) => e.op === op).inputSchema.properties;
    assert.equal(find("c64_input", "joystick").durationMs.default, 80);
    assert.deepEqual(find("c64_input", "joystick").action.enum, ["press", "release", "tap"]);
    assert.equal(find("c64_sound", "capture_samples").count.maximum, 65_536);
  } finally {
    if (previous === undefined) delete process.env.C64BRIDGE_VERBOSE_SCHEMA;
    else process.env.C64BRIDGE_VERBOSE_SCHEMA = previous;
  }
  assert.equal(MAX_FRAMES_LIMIT, 200_000);
  const step = (assert_) => parseTimeline([{ frame: 5, assert: [assert_] }], 10);
  assert.doesNotThrow(() => step({ frameHash: "abcdef01" }));
  assert.doesNotThrow(() => step({ frameHash: "a".repeat(64) }));
  assert.throws(() => step({ frameHash: "abcdef0" }), /8 to 64 hex/);
  assert.throws(() => step({ frameHash: "a".repeat(65) }), /8 to 64 hex/);
  assert.doesNotThrow(() => step({ memory: { at: "$0400", type: "bcd", bytes: 4, equals: 12 } }));
  assert.throws(() => step({ memory: { at: "$0400", type: "bcd", bytes: 5, equals: 12 } }));
  assert.throws(() => step({ memory: { at: "$0400", type: "u8", bytes: 1, equals: 12 } }), /only allowed with type bcd/);
  assert.doesNotThrow(() => parseTimeline([{ frame: 0, input: { joy2: ["fire"], key: "\r" } }, { frame: 3, input: { joy2: [] } }], 10));
  assert.throws(() => parseTimeline([{ frame: 1, assert: [{ memory: { at: "$0400", type: "u8", equals: 1 }, sprite: { index: 0, x: 1 } }] }], 10), /exactly one/);
  assert.doesNotThrow(() => step({ sprite: { index: 7, x: 511 } }));
  assert.throws(() => step({ sprite: { index: 0, x: 512 } }));
  assert.doesNotThrow(() => step({ audio: { voice: 3, active: true, levelMin: 100 } }));
  assert.throws(() => step({ audio: { voice: 4, active: true } }));
});

knowledgeTest(["GDEV-621"], "upload_run_asm writes one PRG from the lowest to the highest origin and fills the gaps with zeros", () => {
  const { prg } = assemblyToPrgDetailed("* = $0801\n lda #1\n* = $0810\n lda #2\n");
  assert.equal(prg[0] | (prg[1] << 8), 0x0801);
  assert.deepEqual([...prg.subarray(2, 4)], [0xa9, 0x01]);
  assert.deepEqual([...prg.subarray(4, 2 + 0x0f)], new Array(0x0f - 2).fill(0), "the gap is zero");
  assert.deepEqual([...prg.subarray(2 + 0x0f, 2 + 0x11)], [0xa9, 0x02]);
});

knowledgeTest(["GDEV-638"], "the machine profile of the skill is valid; the Ultimate plan sets Turbo Control to Manual with CPU Speed; VICE lists turbo, UCI and the REU image as unsupported", () => {
  const profile = parseMachineProfile({ turbo: 48, reu: { sizeMb: 16 }, commandInterface: true, sids: [{ address: "$D420" }], videoStandard: "PAL" });
  const plan = planUltimateProfile(profile, { u64: "U64 Specific Settings", cartridge: "C64 and Cartridge Settings", all: ["SID Addressing", "SID Sockets Configuration", "Audio Mixer", "UltiSID Configuration"] });
  assert.equal(plan.settings["U64 Specific Settings"]["Turbo Control"], "Manual");
  assert.ok(plan.settings["U64 Specific Settings"]["CPU Speed"].toString().includes("48"));
  assert.equal(plan.settings["C64 and Cartridge Settings"]["RAM Expansion Unit"], "Enabled");
  assert.equal(plan.settings["C64 and Cartridge Settings"]["Command Interface"], "Enabled");
  const vice = planViceProfile(parseMachineProfile({ turbo: 48, commandInterface: true, reu: { sizeMb: 16, image: "x.reu" }, sids: [{ address: "$D400" }, { address: "$D420" }], videoStandard: "PAL" }));
  assert.deepEqual(vice.unsupported.map((u) => u.item).sort(), ["commandInterface", "reu.image", "turbo"]);
  assert.ok(vice.settings.VICE.REU === 1 && vice.settings.VICE.REUsize === 16 * 1024 && "SidStereo" in vice.settings.VICE && "MachineVideoStandard" in vice.settings.VICE);
  // Turbo speeds: 5 MHz only on the Ultimate 64, 64 MHz only on the Elite II and the C64 Ultimate (the speeds the device reports decide).
  assert.throws(() => parseMachineProfile({ turbo: 7 }));
  const speeds = (labels, turbo) => planUltimateProfile(parseMachineProfile({ turbo }), { u64: "U64 Specific Settings", all: [], speeds: labels }).unsupported.length;
  const u64Labels = [" 1", " 2", " 3", " 4", " 5", " 6", " 8", "10", "12", "14", "16", "20", "24", "32", "40", "48"];
  assert.equal(speeds(u64Labels, 64), 1, "no 64 MHz on the Ultimate 64");
  assert.equal(speeds(u64Labels, 5), 0);
  assert.equal(speeds(u64Labels.filter((l) => l.trim() !== "5").concat("64"), 5), 1, "no 5 MHz on the C64 Ultimate");
});

knowledgeTest(["GDEV-634", "GDEV-635", "GDEV-636", "GDEV-637", "GDEV-679"], "a game build has the entry table origin+0 init, +3 play, +6 stop, +9 sfx and the cycle fields of the skill; the eight preset names match", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gdev-sound-"));
  const ctx = { client: { getAvailableBackends: () => ["vice"] }, platform: { id: "vice", features: [], limitedFeatures: [] }, rag: {}, logger: { info() {}, warn() {}, error() {}, debug() {} }, setPlatform() {} };
  try {
    const result = await toolRegistry.invoke("c64_sidsource", { op: "compile", inputPath: path.join(root, "examples/starfall/music/starfall.sidsource.yaml"), output: "game", origin: 0x1900, outputDir: dir, assembler: "acme" }, ctx);
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    const data = result.structuredContent?.data ?? JSON.parse(result.content[0].text);
    assert.deepEqual(data.contract.entryPoints, { init: 0x1900, play: 0x1903, stop: 0x1906, sfx: 0x1909 });
    for (const key of ["worst", "estimatedWorst", "withEffects"]) assert.ok(key in data.cycles, `cycles.${key}`);
    assert.ok("worst" in data.cycles.withEffects && "sfxWorst" in data.cycles.withEffects);
    assert.equal(typeof data.contract.playCallsPerFrame, "number");
    assert.ok(data.cycles.estimatedWorst >= data.cycles.worst, "the estimate is an upper bound of the measured worst case here");
    assert.equal(data.cycles.kinds.worst, "measured");
    assert.equal(data.cycles.kinds.estimatedWorst, "estimated");
    assert.match(data.contract.registers.sfx.in, /A = effect index/);
    assert.equal(data.cycles.withEffects.worst, 2258, "Starfall README: worst case 2,258 cycles");
    assert.equal(data.cycles.estimatedWorst, 3595, "Starfall README: estimated upper bound 3,595");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual([...SFX_PRESETS].sort(), ["explosion", "game_over", "hit", "jump", "menu_blip", "pickup", "power_up", "shot"]);
  for (const name of SFX_PRESETS) assert.ok(skill.includes(`\`${name}\``), `the skill names preset ${name}`);
});

knowledgeTest(["GDEV-638"], "the sidecar .cfg statements: write_cfg takes prgPath, restore takes path, and the skill says a host upload and run_crt do not apply a sidecar", () => {
  assert.ok(argumentsOf("c64_config", "write_cfg").has("prgPath"));
  assert.ok(argumentsOf("c64_config", "restore").has("path"));
  assert.match(skill, /A POST upload \(`run_prg` with `location: "host"`\) and `run_crt` do not apply it/);
  assert.ok(!/one rejected value makes the whole file unapplied/.test(skill));
});
