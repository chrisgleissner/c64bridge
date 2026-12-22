import test from "#test/runner";
import assert from "#test/assert";
import { addressSchema } from "../src/tools/schema.js";
import { debugModuleGroup } from "../src/tools/debug.js";
import { metaModule } from "../src/tools/meta/index.js";
import { unknownErrorResult } from "../src/tools/errors.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { clearViceSymbols, setViceSymbols } from "../src/tools/translation/symbolRegistry.js";
import { createLogger, tmpPath } from "./meta/helpers.mjs";

// Strings that Number.parseInt would partially accept ("$08G0" -> $0008,
// "$20ZZ" -> $0020) or misread ("0XC000" -> 0 when the 0x check is case-sensitive).
const MALFORMED = ["$08G0", "$20ZZ", "0x12G4", "12ab", "1e3", "$", "0x", "$-10", "+100", "0x 10", "$1_000"];
const WELL_FORMED = [
  ["$C000", 0xC000],
  ["$c000", 0xC000],
  ["0xC000", 0xC000],
  ["0XC000", 0xC000],
  ["49152", 0xC000],
  ["  $0801  ", 0x0801],
];

function createViceCtx(calls) {
  const stub = { debug() {}, info() {}, warn() {}, error() {} };
  return {
    client: {
      async viceCheckpointCreate(options) {
        calls.push(options);
        return {
          id: 1, hit: false, start: options.start, end: options.end ?? options.start, stopOnHit: true, enabled: true,
          temporary: false, operations: { execute: true, load: false, store: false }, hitCount: 0, ignoreCount: 0,
          hasCondition: false, memspace: 0,
        };
      },
    },
    rag: {},
    logger: stub,
    platform: { id: "vice", features: [], limitedFeatures: [] },
    setPlatform() { return { id: "vice", features: [], limitedFeatures: [] }; },
  };
}

test("c64_debug create_checkpoint rejects malformed addresses and accepts $, 0x/0X and decimal", async () => {
  for (const address of MALFORMED) {
    const calls = [];
    const result = await debugModuleGroup.invoke("c64_debug", { op: "create_checkpoint", address }, createViceCtx(calls));
    assert.equal(result.isError, true, `address ${JSON.stringify(address)} should be rejected`);
    assert.equal(calls.length, 0, `address ${JSON.stringify(address)} must not reach VICE`);
  }
  for (const [address, expected] of WELL_FORMED) {
    const calls = [];
    const result = await debugModuleGroup.invoke("c64_debug", { op: "create_checkpoint", address }, createViceCtx(calls));
    assert.equal(result.isError, undefined, `address ${JSON.stringify(address)} should be accepted`);
    assert.equal(calls[0].start, expected);
  }
});

function createReadCtx(reads) {
  return {
    platform: { id: "vice" },
    client: {
      async readMemory(address, length) {
        reads.push(address);
        return { success: true, data: `$${"00".repeat(Number(length))}` };
      },
    },
    logger: createLogger(),
  };
}

test("extract_sprites_from_ram rejects malformed addresses and accepts $, 0x/0X and decimal", async () => {
  for (const address of MALFORMED) {
    const reads = [];
    const result = await metaModule.invoke("extract_sprites_from_ram", { address, length: 64 }, createReadCtx(reads));
    assert.equal(result.isError, true, `address ${JSON.stringify(address)} should be rejected`);
    assert.equal(reads.length, 0, `address ${JSON.stringify(address)} must not be read`);
  }
  for (const [address, expected] of WELL_FORMED) {
    const reads = [];
    await metaModule.invoke("extract_sprites_from_ram", { address, length: 64, includeBase64: false }, createReadCtx(reads));
    assert.equal(reads[0], `$${expected.toString(16).toUpperCase().padStart(4, "0")}`, `address ${JSON.stringify(address)}`);
  }
});

test("rip_charset_from_ram rejects malformed addresses", async () => {
  for (const address of MALFORMED) {
    const reads = [];
    const result = await metaModule.invoke("rip_charset_from_ram", { address }, createReadCtx(reads));
    assert.equal(result.isError, true, `address ${JSON.stringify(address)} should be rejected`);
    assert.equal(reads.length, 0, `address ${JSON.stringify(address)} must not be read`);
  }
  const reads = [];
  await metaModule.invoke("rip_charset_from_ram", { address: "0X3000" }, createReadCtx(reads));
  assert.equal(reads[0], "$3000");
});

test("memory_dump_to_file rejects malformed addresses and accepts $, 0x/0X and decimal", async () => {
  const { file } = tmpPath("address-parsing", "dump.bin");
  for (const address of MALFORMED) {
    const reads = [];
    const result = await metaModule.invoke("memory_dump_to_file", { address, length: 4, outputPath: file, format: "binary" }, createReadCtx(reads));
    assert.equal(result.isError, true, `address ${JSON.stringify(address)} should be rejected`);
    assert.equal(reads.length, 0, `address ${JSON.stringify(address)} must not be read`);
  }
  for (const [address, expected] of WELL_FORMED) {
    const reads = [];
    const result = await metaModule.invoke("memory_dump_to_file", { address, length: 4, outputPath: file, format: "binary", overwrite: true }, createReadCtx(reads));
    assert.equal(result.isError, undefined, `address ${JSON.stringify(address)} should be accepted`);
    assert.equal(reads[0], `$${expected.toString(16).toUpperCase().padStart(4, "0")}`, `address ${JSON.stringify(address)}`);
  }
});

test("shared numeric parser accepts $, 0x, %, decimal and rejects ambiguous forms", async () => {
  const { parseNumericLiteral, assertNotBareHex } = await import("../src/numericArg.js");
  assert.equal(parseNumericLiteral("$C000"), 0xc000);
  assert.equal(parseNumericLiteral("0xc000"), 0xc000);
  assert.equal(parseNumericLiteral("%1010"), 10);
  assert.equal(parseNumericLiteral("1024"), 1024);
  assert.equal(parseNumericLiteral("0"), 0);
  assert.equal(parseNumericLiteral("screen_ram"), undefined);
  assert.throws(() => parseNumericLiteral("0400"), (e) => e.kind === "validation" && /leading zero/.test(e.message));
  assert.throws(() => assertNotBareHex("C000"), (e) => e.kind === "validation" && /\$C000/.test(e.message));
  assertNotBareHex("screen_ram");
});

test("c64_memory ops other than read/write accept % binary and reject bare hex", async () => {
  const { toolRegistry } = await import("../src/tools/registry/index.js");
  const ctx = { client: { async readMemoryRaw(a, l) { return new Uint8Array(l); } }, logger: createLogger(), platform: { id: "c64u", features: [], limitedFeatures: [] } };
  const ok = await toolRegistry.invoke("c64_memory", { op: "disassemble", address: "%1100000000000000", length: 1 }, ctx);
  assert.equal(ok.isError, undefined);
  for (const address of ["C000", "0400"]) {
    const bad = await toolRegistry.invoke("c64_memory", { op: "disassemble", address, length: 1 }, ctx);
    assert.equal(bad.isError, true);
    assert.equal(bad.metadata?.error?.kind, "validation");
  }
});

const AMBIGUOUS = ["0400", "C000"];

test("HARD03-024 memory_dump rejects leading-zero decimal and bare hex", async () => {
  const { file } = tmpPath("address-parsing-024", "dump.bin");
  for (const address of AMBIGUOUS) {
    const reads = [];
    const result = await metaModule.invoke("memory_dump_to_file", { address, length: 4, outputPath: file, format: "binary" }, createReadCtx(reads));
    assert.equal(result.isError, true, `address ${address} should be rejected`);
    assert.equal(reads.length, 0);
  }
});

test("HARD03-024 sprite and charset extraction reject leading-zero decimal and bare hex", async () => {
  for (const address of AMBIGUOUS) {
    for (const [tool, extra] of [["extract_sprites_from_ram", { length: 64 }], ["rip_charset_from_ram", {}]]) {
      const reads = [];
      const result = await metaModule.invoke(tool, { address, ...extra }, createReadCtx(reads));
      assert.equal(result.isError, true, `${tool} address ${address} should be rejected`);
      assert.equal(reads.length, 0);
    }
  }
});

test("HARD03-024 c64_debug create_checkpoint and wait_for_state reject leading-zero decimal and bare hex", async () => {
  for (const address of AMBIGUOUS) {
    const calls = [];
    const result = await debugModuleGroup.invoke("c64_debug", { op: "create_checkpoint", address }, createViceCtx(calls));
    assert.equal(result.isError, true, `create_checkpoint ${address}`);
    assert.equal(calls.length, 0);
    const ctx = createViceCtx(calls);
    ctx.client.viceRegistersAvailable = async () => [{ id: 3, name: "PC" }];
    ctx.client.viceRegistersGet = async () => [];
    const waited = await debugModuleGroup.invoke("c64_debug", { op: "wait_for_state", expectedPC: address, timeoutMs: 50 }, ctx);
    assert.equal(waited.isError, true, `wait_for_state ${address}`);
  }
});

test("addresses may be JSON integers where the published schema says so", async () => {
  const status = { id: "vice", features: [], limitedFeatures: [] };
  const memory = new Uint8Array(0x10000);
  const calls = [];
  const ctx = createViceCtx(calls);
  Object.assign(ctx.client, {
    readMemoryRaw: async (address, length) => { calls.push(["read", address, length]); return memory.slice(address, address + length); },
    writeMemoryRaw: async (address, bytes) => { calls.push(["write", address, bytes.length]); },
  });
  const invoke = (tool, args) => toolRegistry.invoke(tool, args, { ...ctx, platform: status }).catch(unknownErrorResult);

  assert.notEqual((await invoke("c64_memory", { op: "copy_memory", source: 1024, dest: "2048", length: 4 })).isError, true);
  assert.deepEqual(calls, [["read", 1024, 4], ["write", 2048, 4]]);
  calls.length = 0;
  assert.notEqual((await invoke("c64_debug", { op: "create_checkpoint", address: 49152, endAddress: 49155 })).isError, true);
  assert.deepEqual([calls[0].start, calls[0].end], [0xc000, 0xc003]);
  for (const address of [-1, 65536, 1.5]) {
    const result = await invoke("c64_memory", { op: "read", address, length: 1 });
    assert.match(result.content[0].text, /integer from 0 to 65535 \(at \$\.address\)/);
  }
  assert.match((await invoke("c64_memory", { op: "read", address: true, length: 1 })).content[0].text, /Expected a string or an integer/);

  for (const [tool, names] of [["c64_memory", ["address", "source", "dest", "startAddress", "endAddress", "address1", "address2"]], ["c64_debug", ["address", "endAddress", "expectedPC"]], ["c64_extract", ["address"]]]) {
    const { properties } = toolRegistry.list().find(({ name }) => name === tool).inputSchema;
    for (const name of names) {
      assert.ok(properties[name].type.includes("string") && properties[name].type.includes("integer"), `${tool}.${name}: ${JSON.stringify(properties[name])}`);
    }
  }
});

test("bundle_run accepts program labels and JSON integers as range addresses", async () => {
  const reads = [];
  const { dir } = tmpPath("addressParsing", "bundle");
  const ctx = { ...createViceCtx([]), logger: createLogger() };
  Object.assign(ctx.client, {
    readScreen: async () => "READY.",
    readMemoryRaw: async (address, length) => { reads.push(address); return new Uint8Array(length); },
    readMemory: async (address, length) => { reads.push(Number(String(address).replace("$", "0x"))); return { success: true, data: `$${"00".repeat(Number(length))}` }; },
  });
  setViceSymbols([["counter", 0xc006]]);
  try {
    const result = await metaModule.invoke("bundle_run_artifacts", {
      runId: "labels", outputPath: dir, captureScreen: false, memoryRanges: [{ address: "counter", length: 1 }, { address: 1024, length: 1 }],
    }, ctx);
    assert.notEqual(result.isError, true, result.content[0].text);
    assert.deepEqual(reads, [0xc006, 1024]);
  } finally {
    clearViceSymbols();
  }
});

test("addressSchema enforces maxLength on labels and accepts integers beside it", () => {
  const schema = addressSchema({ maxLength: 4 });
  assert.equal(schema.parse("loop", "$.entry"), "loop");
  assert.equal(schema.parse(49152, "$.entry"), "49152");
  assert.throws(() => schema.parse("loop2", "$.entry"), /length ≤ 4/);
  assert.throws(() => schema.parse("", "$.entry"), /length ≥ 1/);
  assert.throws(() => schema.parse(null, "$.entry"), /required/);
  for (const value of [-1, 65536, 1.5]) assert.throws(() => schema.parse(value, "$.entry"), /integer from 0 to 65535/);
});
