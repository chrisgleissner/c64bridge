// Every tool reads the text of an address, a mask or a byte with parseNumericLiteral, so "0400" is refused everywhere and not
// taken for decimal 400 in some places.
import test from "#test/runner";
import assert from "#test/assert";
import { resolveAddress, UnknownLabelError } from "../src/testing/assertions.js";
import { resolveFrameClock } from "../src/testing/frameClock.js";
import { FrameProfileError, resolveRoutines } from "../src/testing/frameProfile.js";
import { checkAddresses } from "../src/testing/scenario.js";
import { evaluateAssert } from "../src/testing/assertions.js";
import { parseManifest } from "../src/project/manifest.js";
import { parseMachineProfile } from "../src/machineProfile.js";
import { executeTryRun } from "../src/tools/debugTrace.js";
import { executeFindVariable } from "../src/tools/findVariable.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { createLogger } from "./meta/helpers.mjs";

const LABELS = new Map([["score", 0xc010], ["dead", 0xc020]]);
const ambiguous = (path) => (error) => { assert.match(error.message, /^Ambiguous/); assert.equal(error.path, path); return true; };
const context = (client = {}) => ({ client: { getAvailableBackends: () => ["vice"], ...client }, platform: { id: "vice", features: [], limitedFeatures: [] }, rag: {}, logger: createLogger(), setPlatform() {} });

test("a scenario address is a label, $ or 0x hexadecimal, % binary or decimal", () => {
  for (const [text, address] of [["score", 0xc010], [".score", 0xc010], ["dead", 0xc020], ["$0400", 0x0400], ["0x400", 0x0400], ["%1010", 10], ["1024", 1024]]) assert.equal(resolveAddress(text, LABELS), address, text);
  for (const text of ["0400", "C000", "face"]) assert.throws(() => resolveAddress(text, LABELS, "$.at"), ambiguous("$.at"), text);
  assert.throws(() => resolveAddress("70000", LABELS), /range \$0000-\$FFFF/);
  assert.throws(() => resolveAddress("nobody", LABELS), UnknownLabelError);
});

test("the frame clock, routines and memory assertions refuse 0400 at its place", () => {
  assert.throws(() => resolveFrameClock({ label: "0400" }, LABELS), ambiguous("$.frameClock.label"));
  assert.throws(() => resolveFrameClock({ label: "score", counter: "0400" }, LABELS), ambiguous("$.frameClock.counter"));
  assert.throws(() => resolveFrameClock({ label: "nobody" }, LABELS), /not in the program's label file/);
  assert.throws(() => resolveRoutines([{ entry: "0400" }], LABELS), ambiguous("$.routines[0].entry"));
  assert.throws(() => resolveRoutines([{ entry: "nobody" }], LABELS), FrameProfileError);
  assert.throws(() => checkAddresses([{ frame: 1, assert: [{ memory: { at: "0400", type: "u8", equals: 1 } }] }], LABELS), ambiguous("$.timeline[0].assert[0].memory.at"));
});

test("c64_test unit refuses 0400 as an entry and in memory", async () => {
  const unit = async (args) => toolRegistry.invoke("c64_test", { op: "unit", source: "* = $1000\nsub: lda #5\n sta $0400\n rts", entry: "sub", cases: [{ expect: { memory: [{ at: "$0400", bytes: [5] }] } }], ...args }, context());
  assert.equal((await unit({})).structuredContent.data.passed, true);
  for (const [args, path] of [[{ entry: "0400" }, "$.entry"], [{ cases: [{ expect: { memory: [{ at: "0400", bytes: [5] }] } }] }, "$.cases[0].expect.memory[0].at"]]) {
    const result = await unit(args);
    assert.equal(result.isError, true, path);
    assert.match(result.content[0].text, /Ambiguous number "0400"/);
    assert.ok(JSON.stringify(result).includes(path), JSON.stringify(result));
  }
  assert.match((await unit({ entry: "nobody" })).content[0].text, /entry nobody is not a label of the program \(labels: sub\)/);
});

test("a memory assertion names the address that it read", async () => {
  const observer = { readMemory: async (_address, length) => new Uint8Array(length) };
  assert.equal((await evaluateAssert({ memory: { at: "score", type: "u8", equals: 1 } }, observer, LABELS)).at, "score ($C010)");
  assert.equal((await evaluateAssert({ memory: { at: "1024", type: "u16", equals: 1 } }, observer, LABELS)).at, "$0400");
});

test("bytes of try_run and find_variable, addresses of a manifest and of a machine profile use the same forms", async () => {
  const tryRun = (args) => executeTryRun({ op: "try_run", ...args }, context());
  await assert.rejects(tryRun({ regs: "A=010" }), ambiguous("$.regs"));
  await assert.rejects(tryRun({ regs: "A=$100" }), /must be a byte/);
  const find = await executeFindVariable({ op: "find_variable", test: "010" }, context());
  assert.match(find.content[0].text, /Ambiguous number "010"/);
  assert.match((await executeFindVariable({ op: "find_variable", test: "300" }, context())).content[0].text, /a byte value such as/);
  const manifest = (start) => parseManifest({ name: "p", toolchain: { kind: "builtin" }, sources: ["a.asm"], entry: "a.asm", segments: [{ name: "code", start, end: "$2000", kind: "code" }] });
  assert.equal(manifest("0x1000").segments[0].start, 0x1000);
  assert.equal(manifest("4096").segments[0].start, 0x1000);
  assert.throws(() => manifest("0801"), ambiguous("$.segments[0].start"));
  assert.throws(() => manifest("code"), /expected an address/);
  const sid = (address) => parseMachineProfile({ sids: [{ address }] });
  assert.deepEqual(sid("0xD420"), sid("$D420"));
  assert.throws(() => sid("D420"), /SID address must be/);
});

test("c64_vice resource_set takes a number with a base and refuses one that could have two", async () => {
  const set = [];
  const client = { viceResourceGet: async () => ({ type: "int", value: 0 }), viceResourceSet: async (name, value) => { set.push(value); } };
  const invoke = (value) => toolRegistry.invoke("c64_vice", { op: "resource_set", name: "SidEngine", value }, context(client));
  for (const value of ["$10", "16", 16, "-1", "true"]) assert.notEqual((await invoke(value)).isError, true, JSON.stringify(value));
  assert.deepEqual(set, [16, 16, 16, -1, 1]);
  assert.match((await invoke("010")).content[0].text, /Ambiguous number "010"/);
});
