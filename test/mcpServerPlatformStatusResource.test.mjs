import test from "#test/runner";
import assert from "#test/assert";
import { knowledgeTest } from "./helpers/knowledge.mjs";
import { parseCompat } from "../scripts/hil/session.mjs";
import { describePlatformCapabilities, getPlatformStatus, setPlatform } from "../src/platform.js";
import { listSkillResources } from "../src/mcp/skills.js";
import { listKnowledgeResources } from "../src/rag/knowledgeIndex.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { operationsOf } from "../src/tools/toolHelp.js";

// mcp-server.ts auto-starts a live server on import unless opted out (it is
// always imported as a side effect by src/index.ts in real deployments, so
// it cannot gate on "am I the entrypoint"). A plain top-level `import` would
// run before this opt-out could be set, so load it dynamically instead. The
// override must be restored immediately: every test file in this repo's Bun
// runs share one process, and leaving this set would silently disable
// auto-start for every server spawned by unrelated test files afterward.
const previousSkipAutoStart = process.env.C64BRIDGE_SKIP_AUTO_START;
process.env.C64BRIDGE_SKIP_AUTO_START = "1";
const { completeResourceList, ownTestLine, renderPlatformStatusMarkdown, serverInstructions } = await import("../src/mcp-server.js");
if (previousSkipAutoStart === undefined) delete process.env.C64BRIDGE_SKIP_AUTO_START;
else process.env.C64BRIDGE_SKIP_AUTO_START = previousSkipAutoStart;

function createFakeClient(overrides = {}) {
  return {
    getAvailableBackends() {
      return ["c64u"];
    },
    async getNativeEndpointCapabilities() {
      return { machineInput: "available", machineMenuScreen: "unknown" };
    },
    ...overrides,
  };
}

test("HARD01-031 renderPlatformStatusMarkdown returns quickly even when the machine:input probe never resolves", async () => {
  const client = createFakeClient({
    async getNativeEndpointCapabilities() {
      // Simulate an unreachable/booting Ultimate: the probe never settles.
      return new Promise(() => {});
    },
  });

  const start = Date.now();
  const markdown = await renderPlatformStatusMarkdown(client);
  const elapsed = Date.now() - start;

  // Must return well inside the 10s facade HTTP timeout; the resource is
  // documented as a cheap, side-effect-free metadata read.
  assert.ok(elapsed < 2_000, `expected a fast bounded response, took ${elapsed}ms`);
  assert.match(markdown, /machine:input.*\*\*unknown\*\*/s);
});

test("renderPlatformStatusMarkdown reports a confirmed capability without waiting for the timeout", async () => {
  const client = createFakeClient();
  const start = Date.now();
  const markdown = await renderPlatformStatusMarkdown(client);
  const elapsed = Date.now() - start;

  assert.ok(elapsed < 500, `expected an immediate response, took ${elapsed}ms`);
  assert.match(markdown, /machine:input.*\*\*available\*\*/s);
});

test("platform status lists what the active backend lacks, in less than 1,500 bytes", async () => {
  const previous = getPlatformStatus().id;
  try {
    const on = {};
    for (const id of ["vice", "u2", "c64u"]) {
      setPlatform(id);
      const markdown = await renderPlatformStatusMarkdown(createFakeClient());
      assert.ok(Buffer.byteLength(markdown) < 1500, `${id}: ${Buffer.byteLength(markdown)} bytes`);
      on[id] = parseCompat(markdown)[id];
      const expected = describePlatformCapabilities(toolRegistry.list()).platforms[id];
      assert.deepEqual(on[id].tools.sort(), expected.unsupported_tools);
      assert.deepEqual(on[id].ops.sort(), expected.unsupported_operations);
    }
    assert.ok(on.vice.ops.includes("c64_disk.unmount"));
    assert.ok(on.vice.tools.includes("c64_stream"));
    assert.ok(on.u2.ops.includes("c64_input.joystick"));
    // c64_debug runs only profile_border and diagnose on c64u.
    assert.ok(on.c64u.ops.includes("c64_debug.get_registers"));
    assert.ok(!on.c64u.ops.includes("c64_debug.diagnose"));
  } finally {
    setPlatform(previous);
  }
});

knowledgeTest(["TOOL-671b"], "the server instructions name the active backend, the configured ones and the access mode, and send no client to the status resource", () => {
  const previous = { platform: getPlatformStatus().id, access: process.env.C64BRIDGE_ACCESS };
  try {
    setPlatform("vice");
    process.env.C64BRIDGE_ACCESS = "read-only";
    const text = serverInstructions({ getAvailableBackends: () => ["vice", "c64u"] });
    assert.match(text, /^Active backend: vice; configured: vice, c64u .* Access mode: read-only \(only read operations are allowed\)/m);
    assert.ok(!text.includes("c64://platform/status"));
    assert.ok(Buffer.byteLength(text) < 2048, `${Buffer.byteLength(text)} bytes; Claude Code cuts instructions at 2 KB`);
    setPlatform("c64u");
    delete process.env.C64BRIDGE_ACCESS;
    assert.match(serverInstructions({ getAvailableBackends: () => ["c64u"] }), /Active backend: c64u; configured: c64u .* Access mode: full /);
  } finally {
    setPlatform(previous.platform);
    if (previous.access === undefined) delete process.env.C64BRIDGE_ACCESS; else process.env.C64BRIDGE_ACCESS = previous.access;
  }
});

knowledgeTest(["TOOL-130"], "the first lines of the instructions name the first call of the three usual jobs, and only operations that exist", () => {
  const lines = serverInstructions({ getAvailableBackends: () => ["vice"] }).split("\n");
  assert.match(lines[0], /^c64bridge controls a Commodore 64\. One call builds the source, .* no driver for VICE of your own\. First call by job:$/);
  assert.match(lines[2], /^- Draw a sprite, tile, font, PETSCII, picture, animation without own bytes or Python: c64_graphics convert_sprites, .*make data and a preview of `pixels` text, `svg` or an image\.$/);
  const jobs = [lines[1], ...lines.slice(3, 6)];
  assert.match(jobs[0], /^- Check a program that you wrote: c64_program run_and_check \(vice\) with `path` and `script`/);
  assert.match(jobs[1], /^- A program misbehaves: c64_debug diagnose .* trace /);
  assert.match(jobs[2], /^- Own test, or a routine/);
  assert.match(jobs[3], /^- On hardware, .* c64_program upload_run_asm, upload_run_basic\.$/);
  assert.match(lines[6], /^- Music: .*c64_sidsource .*run_and_check with `frames`/);
  const operations = new Map(toolRegistry.list().map((tool) => [tool.name, operationsOf(tool)]));
  const named = [["c64_graphics", ["convert_sprites", "convert_tiles", "convert_font", "render_petscii_art", "render_bitmap"]], ["c64_program", ["run_and_check", "upload_run_asm", "upload_run_basic"]], ["c64_debug", ["diagnose", "trace"]], ["c64_test", ["unit", "run_scenario"]], ["c64_system", ["start_task"]], ["c64_memory", ["wait_until"]]];
  for (const [tool, ops] of named) for (const op of ops) assert.ok(operations.get(tool).some((operation) => operation.op === op), `${tool} ${op}`);
  const check = operations.get("c64_program").find(({ op }) => op === "run_and_check");
  for (const name of ["path", "script", "pilot", "cases"]) assert.ok(check.optional.includes(name), name);
  // run_js takes the place of c64_test as soon as c64_program has it
  assert.match(ownTestLine(["run_and_check"]), /c64_test unit .* run_scenario/);
  assert.match(ownTestLine(["run_and_check", "run_js"]), /^- Own test, or a routine with many inputs, its cycles: c64_program run_js with `path` and `code`/);
  assert.equal(jobs[2], ownTestLine(operations.get("c64_program").map(({ op }) => op)));
  // Claude Code cuts instructions at 2 KB: the longest state and the longest line for own tests still fit.
  const previous = process.env.C64BRIDGE_ACCESS;
  try {
    for (const access of ["full", "no-destructive", "read-only"]) {
      process.env.C64BRIDGE_ACCESS = access;
      const text = serverInstructions({ getAvailableBackends: () => ["c64u", "u2", "vice"] }).replace(jobs[2], ownTestLine(["run_js"]));
      assert.ok(Buffer.byteLength(text) < 2048, `${access}: ${Buffer.byteLength(text)} bytes`);
    }
  } finally {
    if (previous === undefined) delete process.env.C64BRIDGE_ACCESS; else process.env.C64BRIDGE_ACCESS = previous;
  }
});

knowledgeTest(["TOOL-132"], "the complete resource list has every document and skill with its registry description and type", () => {
  const list = completeResourceList();
  const uris = list.map(({ uri }) => uri);
  const expected = [...listKnowledgeResources(), ...listSkillResources()].map(({ uri }) => uri);
  assert.deepEqual(uris.toSorted(), [...expected, "c64://platform/status"].sort());
  for (const entry of list) assert.ok(entry.name && entry.description && entry.mimeType, entry.uri);
});

test("platform status reports the active access mode", async () => {
  const previous = process.env.C64BRIDGE_ACCESS;
  try {
    delete process.env.C64BRIDGE_ACCESS;
    assert.match(await renderPlatformStatusMarkdown(createFakeClient()), /Access mode: `full` \(`C64BRIDGE_ACCESS`\): all/);
    process.env.C64BRIDGE_ACCESS = "no-destructive";
    assert.match(await renderPlatformStatusMarkdown(createFakeClient()), /Access mode: `no-destructive`/);
    process.env.C64BRIDGE_ACCESS = "read-only";
    assert.match(await renderPlatformStatusMarkdown(createFakeClient()), /Access mode: `read-only`/);
  } finally {
    if (previous === undefined) delete process.env.C64BRIDGE_ACCESS;
    else process.env.C64BRIDGE_ACCESS = previous;
  }
});
