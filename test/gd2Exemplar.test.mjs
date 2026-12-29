// Roadmap T14: the reference game exemplar builds with c64_project and its scenarios are valid; on a real VICE
// (VICE_TEST_TARGET=vice VICE_AVAILABLE=1) every scenario passes on PAL and NTSC.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toolRegistry } from "../src/tools/registry/index.js";
import { parseTimeline } from "../src/testing/scenario.js";
import { parseSymbolFile } from "../src/tools/translation/symbolRegistry.js";
import { EXEMPLAR_FILES, readKnowledgeResource } from "../src/rag/knowledgeIndex.js";
import { RESOURCE_URIS } from "../src/rag/resourceUris.js";
import { createLogger } from "./meta/helpers.mjs";
import { testHookInclude } from "../scripts/sync-exemplar-testhook.mjs";
import { realVice, realViceSession } from "./helpers/gd1Vice.mjs";
import { withViceLock } from "./helpers/knowledgeVice.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXEMPLAR = path.join(ROOT, "examples", "starfall");
const manifest = JSON.parse(fs.readFileSync(path.join(EXEMPLAR, "c64project.json"), "utf8"));

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer().once("error", reject).listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

const context = () => ({
  client: { getAvailableBackends: () => ["vice"] },
  platform: { id: "vice", features: [], limitedFeatures: [] },
  rag: {},
  logger: createLogger(),
  setPlatform() {},
});

/** Copies the exemplar to a temporary directory and builds it there with c64_project build. */
async function buildCopy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gd2-exemplar-"));
  fs.cpSync(EXEMPLAR, dir, { recursive: true });
  const result = await toolRegistry.invoke("c64_project", { op: "build", dir }, context());
  return { dir, result, data: JSON.parse(result.content[0].text) };
}

function scenarioSteps(name) {
  const steps = JSON.parse(fs.readFileSync(path.join(EXEMPLAR, name), "utf8"));
  return parseTimeline(steps, Math.max(...steps.map((s) => s.frame)) + 1);
}

test("exemplar builds with c64_project and the built-in assembler, inside its segments", async () => {
  const { dir, result, data } = await buildCopy();
  try {
    assert.equal(result.isError, undefined, result.content[0].text);
    assert.equal(data.data?.ok ?? data.ok, true, result.content[0].text);
    const build = data.data ?? data;
    assert.deepEqual(build.tools.map((t) => t.name), ["builtin"]);
    assert.deepEqual(build.memoryMap.overlaps, []);
    const used = Object.fromEntries(build.memoryMap.segments.map((s) => [s.name, s.used]));
    for (const name of ["code", "sprites", "music"]) assert.ok(used[name] > 0, `segment ${name} is empty`);
    // Screen B and the character set are written at run time; they are declared so that the hardware
    // input tape after the highest segment end does not overlap them.
    assert.equal(used.screen_b, 0);
    assert.equal(used.charset, 0);
    const prg = fs.readFileSync(build.prgPath);
    // Load address $0801 and the BASIC line 10 SYS 2061.
    assert.deepEqual([...prg.subarray(0, 14)], [0x01, 0x08, 0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x31, 0x00, 0x00, 0x00]);
    const labels = parseSymbolFile(fs.readFileSync(build.labelsPath, "utf8"));
    // SYS 2061 ($080D) jumps over the sprite shapes to start.
    const start = labels.get("start");
    assert.deepEqual([...prg.subarray(2061 - 0x0801 + 2, 2061 - 0x0801 + 5)], [0x4c, start & 0xff, start >> 8]);
    // Every label a scenario or the README profile names exists.
    const named = new Set(["frame_tick", "irq_a", "irq_a_end", "irq_b", "irq_b_music", "irq_b_end", "irq_c", "irq_c_end", "main", "main_work", "zones_done", "logic_done", "main_done", "th_halt", "th_line"]);
    for (const file of manifest.scenarios) {
      for (const step of scenarioSteps(file)) {
        for (const assertion of step.assert ?? []) if (assertion.memory && !/^\$/.test(assertion.memory.at)) named.add(assertion.memory.at);
      }
    }
    for (const label of named) assert.ok(labels.has(label), `label ${label} is missing`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("exemplar passes c64_program lint with no findings (roadmap T10)", async () => {
  const result = await toolRegistry.invoke("c64_program", { op: "lint", path: path.join(EXEMPLAR, "src", "main.asm") }, context());
  const data = result.structuredContent?.data ?? result.structuredContent ?? JSON.parse(result.content[0].text);
  assert.deepEqual(data.findings, [], JSON.stringify(data));
});

test("exemplar testhook.asm is the include of data/gamedev/test-hook.md", () => {
  const include = testHookInclude(fs.readFileSync(path.join(ROOT, "data", "gamedev", "test-hook.md"), "utf8"));
  assert.equal(fs.readFileSync(path.join(EXEMPLAR, "src", "testhook.asm"), "utf8"), include,
    "run node scripts/sync-exemplar-testhook.mjs");
});

test("exemplar resources serve every project file and nothing else", () => {
  const base = RESOURCE_URIS.gamedev.exemplar;
  for (const file of [...manifest.sources, ...manifest.scenarios, "c64project.json", "music/starfall.sidsource.yaml"]) {
    assert.ok(Object.prototype.hasOwnProperty.call(EXEMPLAR_FILES, file), `${file} is not served`);
  }
  for (const file of Object.keys(EXEMPLAR_FILES)) {
    const resource = readKnowledgeResource(`${base}/${file}`, ROOT);
    assert.equal(resource?.text, fs.readFileSync(path.join(EXEMPLAR, file), "utf8"), file);
  }
  assert.match(readKnowledgeResource(base, ROOT).text, /# Starfall/);
  for (const bad of ["README.md", "../index.md", "src/../c64project.json", "build/starfall.prg", "toString"]) {
    assert.equal(readKnowledgeResource(`${base}/${bad}`, ROOT), undefined, bad);
  }
});

test("real VICE: every exemplar scenario passes on PAL and NTSC", { skip: !realVice }, async () => {
  const { dir } = await buildCopy();
  try {
    // A free port and the lock keep the emulator of another run on this computer out of this one.
    const port = await freePort();
    await withViceLock(() => realViceSession({ port, display: ":92" }, async (call) => {
      for (const file of manifest.scenarios) {
        const steps = JSON.parse(fs.readFileSync(path.join(EXEMPLAR, file), "utf8"));
        // One request for each video standard, because the soak runs 3000 frames and a request may take 120 s.
        for (const videoStandard of file.endsWith("-pal.json") ? ["PAL"] : file.endsWith("-ntsc.json") ? ["NTSC"] : ["PAL", "NTSC"]) {
          const report = await call("c64_test", {
            op: "matrix",
            scenarioPath: path.join(dir, file),
            program: { project: dir },
            frameClock: { label: "frame_tick" },
            maxFrames: Math.max(...steps.map((s) => s.frame)) + 1,
            axes: { videoStandard: [videoStandard] },
          });
          assert.equal(report.passed, true, `${file} ${videoStandard}: ${JSON.stringify(report.configurations)}`);
        }
      }
    }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
