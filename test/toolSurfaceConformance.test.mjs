import test from "#test/runner";
import assert from "#test/assert";
import { toolRegistry } from "../src/tools/registry/index.js";
import { listAllowlistKeys } from "../src/tasks/allowlist.js";
import { publishedInputSchema } from "../src/tools/types.js";

function tool(name) {
  return toolRegistry.list().find((entry) => entry.name === name);
}

test("c64_test published program schema lists project and tapeAddress, and a call using them validates", async () => {
  const program = publishedInputSchema(tool("c64_test").inputSchema).properties.program;
  assert.deepEqual(Object.keys(program.properties).sort(), ["prgPath", "project", "symbolsFile", "tapeAddress"]);
  const verbose = publishedInputSchema(tool("c64_test").inputSchema, { verbose: true });
  assert.ok(JSON.stringify(verbose).includes("tapeAddress"));
  const base = { op: "run_scenario", frameClock: { label: "t" }, maxFrames: 1 };
  const call = (programArg) => toolRegistry.invoke("c64_test", { ...base, program: programArg }, {
    client: {}, rag: {}, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "vice" }, setPlatform() {},
  }).then((r) => r, (e) => e);
  // tapeAddress below $0400 fails schema validation; a valid value passes it and fails later (missing project).
  const bad = await call({ project: "/nonexistent-c64bridge-project", tapeAddress: 0x100 });
  assert.match(String(bad.message ?? bad.content?.[0]?.text), /tapeAddress|0x400|1024|minimum/i);
  const good = await call({ project: "/nonexistent-c64bridge-project", tapeAddress: 0x4000 });
  assert.ok(!/tapeAddress/.test(String(good.message ?? good.content?.[0]?.text)));
});

test("c64_system start_task description names exactly the allowlisted detached operations", () => {
  const description = tool("c64_system").inputSchema.description;
  const line = description.split("\n").find((entry) => /^- start_task\b/.test(entry));
  const keys = listAllowlistKeys();
  assert.ok(keys.length >= 23, `expected the allowlist to have 23 entries, found ${keys.length}`);
  const listed = [...line.matchAll(/\bc64_[a-z]+\.[a-z_]+/g)].map((m) => m[0]);
  assert.deepEqual([...listed].sort(), [...keys].sort());
});

test("c64_sound analyze description states the 30 s cap and a 31 s analyze is rejected", async () => {
  const description = tool("c64_sound").inputSchema.description;
  const line = description.split("\n").find((entry) => /^- analyze\b/.test(entry));
  assert.match(line, /durationSeconds is 0\.5 to 30/);
  const result = await toolRegistry.invoke("c64_sound", { op: "analyze", durationSeconds: 31 }, {
    client: {}, rag: {}, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "c64u" }, setPlatform() {},
  }).then((r) => r, (e) => e);
  const text = String(result.message ?? result.content?.[0]?.text);
  assert.match(text, /durationSeconds/);
  assert.match(text, /30/);
});
