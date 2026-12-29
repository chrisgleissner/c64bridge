// The score operations moved from c64_sound to c64_sidsource. Calls with the old tool name must keep working.
import assert from "#test/assert";
import test from "#test/runner";
import { knowledgeTest } from "./helpers/knowledge.mjs";
import { ToolValidationError } from "../src/tools/errors.js";
import { publishedInputSchema, publishedToolDescription } from "../src/tools/types.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { currentToolName } from "../src/tools/registry/sidsource.js";
import { classifyOperation } from "../src/tasks/resources.js";
import { lookupAllowlist } from "../src/tasks/allowlist.js";

const ctx = { client: {}, rag: {}, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {} };
const tool = (name) => toolRegistry.list().find((entry) => entry.name === name);
const opsOf = (name) => tool(name).inputSchema["x-c64bridge-operations"].map(({ op }) => op);

knowledgeTest(["TOOL-537b"], "a moved operation runs under both tool names, directly, in a batch and as a task key, and is listed once", async () => {
  const viaNew = await toolRegistry.invoke("c64_sidsource", { op: "formats", from: "midi" }, ctx);
  const viaOld = await toolRegistry.invoke("c64_sound", { op: "formats", from: "midi" }, ctx);
  assert.equal(viaNew.structuredContent.data.format.id, "midi");
  assert.deepEqual(viaOld, viaNew);
  const batch = await toolRegistry.invoke("c64_batch", { commands: [{ tool: "c64_sound", args: { op: "formats", from: "midi" } }] }, ctx);
  assert.equal(batch.isError, undefined, JSON.stringify(batch.content));
  assert.equal(lookupAllowlist("c64_sound.convert"), lookupAllowlist("c64_sidsource.convert"));
  assert.equal(lookupAllowlist("c64_sidsource.convert").tool, "c64_sidsource");
  assert.equal(lookupAllowlist("c64_sound.no_such"), undefined);
  const sound = opsOf("c64_sound");
  assert.deepEqual(opsOf("c64_sidsource").filter((op) => sound.includes(op)), []);
  const listed = `${publishedToolDescription(tool("c64_sound"))}${JSON.stringify(publishedInputSchema(tool("c64_sound").inputSchema, { tool: "c64_sound" }))}`;
  for (const op of ["convert", "validate", "sid_info", "transform"]) assert.ok(!new RegExp(`- ${op}\\(|"${op}"`).test(listed), op);
});

test("the old tool name follows the access mode and the resource class of the moved operation", async () => {
  assert.equal(currentToolName("c64_sound", "render"), "c64_sidsource");
  for (const [name, op] of [["c64_sound", "play"], ["c64_sound", undefined], ["c64_program", "render"]]) assert.equal(currentToolName(name, op), name);
  assert.equal(classifyOperation("c64_sidsource", "render", "write", "vice"), "host-only");
  const previous = process.env.C64BRIDGE_ACCESS;
  process.env.C64BRIDGE_ACCESS = "read-only";
  try {
    await assert.rejects(toolRegistry.invoke("c64_sound", { op: "convert", to: "sid", sidsource: "x" }, ctx), (error) => error instanceof ToolValidationError && /c64_sidsource operation "convert" is blocked/.test(error.message));
    assert.equal((await toolRegistry.invoke("c64_sound", { op: "formats" }, ctx)).isError, undefined);
  } finally {
    if (previous === undefined) delete process.env.C64BRIDGE_ACCESS;
    else process.env.C64BRIDGE_ACCESS = previous;
  }
});

test("both tools run their own operations only", () => {
  assert.deepEqual(opsOf("c64_sound").sort(), [
    "analyze", "audition_sfx", "capture_samples", "compile_play", "convert_sample", "generate", "note_off", "note_on", "pipeline", "play",
    "play_mod_file", "play_preset", "play_sid_file", "record_analyze", "reset", "set_volume", "silence_all",
  ]);
  assert.equal(opsOf("c64_sidsource").length, 20);
});

test("legacy clients can validate an inline score through either score tool name", async () => {
  const score = {
    sidwave: 1.7,
    title: "Compatibility",
    tempo: 120,
    voices: [{ id: 1, waveform: "triangle", patterns: { A: { length: 1, bars: 1, groove: "C4 ~ ~ ~" } } }],
    timeline: [{ bars: 1, layers: { v1: "A" } }],
  };
  const canonical = { ...score, sidsource: score.sidwave };
  delete canonical.sidwave;
  const expected = await toolRegistry.invoke("c64_sidsource", { op: "validate", sidsource: canonical }, ctx);
  assert.equal(expected.isError, undefined, JSON.stringify(expected.content));
  for (const tool of ["c64_sidwave", "c64_sound", "c64_sidsource"]) {
    assert.deepEqual(await toolRegistry.invoke(tool, { op: "validate", sidwave: score }, ctx), expected);
  }
  assert.equal(lookupAllowlist("c64_sidwave.convert"), lookupAllowlist("c64_sidsource.convert"));
  assert.ok(!tool("c64_sidwave"));
});
