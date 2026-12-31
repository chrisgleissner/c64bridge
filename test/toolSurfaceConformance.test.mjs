import test from "#test/runner";
import assert from "#test/assert";
import { toolRegistry } from "../src/tools/registry/index.js";
import { listAllowlistKeys } from "../src/tasks/allowlist.js";
import { toolHelp } from "../src/tools/toolHelp.js";
import { publishedInputSchema } from "../src/tools/types.js";

function tool(name) {
  return toolRegistry.list().find((entry) => entry.name === name);
}

test("c64_test published program schema lists project and tapeAddress, and a call using them validates", async () => {
  // The listing has the usual forms, the help every property.
  assert.match(publishedInputSchema(tool("c64_test").inputSchema, { tool: "c64_test" }).properties.program.description, /\{prgPath, symbolsFile\} or \{project\}/);
  const help = /^- program \(required\): .*$/m.exec(toolHelp(tool("c64_test"), "run_scenario"))[0];
  for (const name of ["prgPath", "project", "symbolsFile", "tapeAddress"]) assert.ok(help.includes(`${name}?: `), name);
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

test("start_task with an operation that cannot run as a task names exactly the allowlisted operations", async () => {
  // The listing budget leaves no room for 23 keys in the start_task line, so the refusal names them.
  const keys = listAllowlistKeys();
  assert.ok(keys.length >= 23, `expected the allowlist to have 23 entries, found ${keys.length}`);
  const result = await toolRegistry.invoke("c64_system", { op: "start_task", name: "probe", operation: "c64_memory.read", arguments: {} }, {
    client: {}, rag: {}, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "c64u" }, setPlatform() {},
  }).then((r) => r, (e) => e);
  const text = String(result.message ?? result.content?.[0]?.text);
  assert.match(text, /Unsupported background task operation 'c64_memory\.read'/);
  const listed = [...text.matchAll(/\bc64_[a-z]+\.[a-z_]+/g)].map((m) => m[0]).filter((k) => k !== "c64_memory.read");
  assert.deepEqual([...listed].sort(), [...keys].sort());
});

test("c64_sound durationSeconds states the 30 s analyze cap, 120 s on vice, and a 31 s analyze on c64u is rejected", async () => {
  assert.match(tool("c64_sound").inputSchema.properties.durationSeconds.description, /0\.5 - 30; on vice up to 120/);
  const result = await toolRegistry.invoke("c64_sound", { op: "analyze", durationSeconds: 31 }, {
    client: {}, rag: {}, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "c64u" }, setPlatform() {},
  }).then((r) => r, (e) => e);
  const text = String(result.message ?? result.content?.[0]?.text);
  assert.match(text, /durationSeconds/);
  assert.match(text, /30/);
});
