// The score operations moved from c64_sound to c64_sidwave. Calls with the old tool name must keep working.
import assert from "#test/assert";
import test from "#test/runner";
import { knowledgeTest } from "./helpers/knowledge.mjs";
import { ToolValidationError } from "../src/tools/errors.js";
import { publishedInputSchema, publishedToolDescription } from "../src/tools/types.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { currentToolName } from "../src/tools/registry/sidwave.js";
import { classifyOperation } from "../src/tasks/resources.js";
import { lookupAllowlist } from "../src/tasks/allowlist.js";

const ctx = { client: {}, rag: {}, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {} };
const tool = (name) => toolRegistry.list().find((entry) => entry.name === name);
const opsOf = (name) => tool(name).inputSchema["x-c64bridge-operations"].map(({ op }) => op);

knowledgeTest(["TOOL-537b"], "a moved operation runs under both tool names, directly, in a batch and as a task key, and is listed once", async () => {
  const viaNew = await toolRegistry.invoke("c64_sidwave", { op: "formats", from: "midi" }, ctx);
  const viaOld = await toolRegistry.invoke("c64_sound", { op: "formats", from: "midi" }, ctx);
  assert.equal(viaNew.structuredContent.data.format.id, "midi");
  assert.deepEqual(viaOld, viaNew);
  const batch = await toolRegistry.invoke("c64_batch", { commands: [{ tool: "c64_sound", args: { op: "formats", from: "midi" } }] }, ctx);
  assert.equal(batch.isError, undefined, JSON.stringify(batch.content));
  assert.equal(lookupAllowlist("c64_sound.convert"), lookupAllowlist("c64_sidwave.convert"));
  assert.equal(lookupAllowlist("c64_sidwave.convert").tool, "c64_sidwave");
  assert.equal(lookupAllowlist("c64_sound.no_such"), undefined);
  const sound = opsOf("c64_sound");
  assert.deepEqual(opsOf("c64_sidwave").filter((op) => sound.includes(op)), []);
  const listed = `${publishedToolDescription(tool("c64_sound"))}${JSON.stringify(publishedInputSchema(tool("c64_sound").inputSchema, { tool: "c64_sound" }))}`;
  for (const op of ["convert", "validate", "sid_info", "transform"]) assert.ok(!new RegExp(`- ${op}\\(|"${op}"`).test(listed), op);
});

test("the old tool name follows the access mode and the resource class of the moved operation", async () => {
  assert.equal(currentToolName("c64_sound", "render"), "c64_sidwave");
  for (const [name, op] of [["c64_sound", "play"], ["c64_sound", undefined], ["c64_program", "render"]]) assert.equal(currentToolName(name, op), name);
  assert.equal(classifyOperation("c64_sidwave", "render", "write", "vice"), "host-only");
  const previous = process.env.C64BRIDGE_ACCESS;
  process.env.C64BRIDGE_ACCESS = "read-only";
  try {
    await assert.rejects(toolRegistry.invoke("c64_sound", { op: "convert", to: "sid", sidwave: "x" }, ctx), (error) => error instanceof ToolValidationError && /c64_sidwave operation "convert" is blocked/.test(error.message));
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
  assert.equal(opsOf("c64_sidwave").length, 20);
});
