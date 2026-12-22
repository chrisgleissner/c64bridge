import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import { toolRegistry } from "../src/tools/registry/index.js";
import { setPlatform, getPlatformStatus } from "../src/platform.js";

const noopLogger = { debug() {}, info() {}, warn() {}, error() {} };
const originalPlatform = getPlatformStatus().id;

test.after(() => setPlatform(originalPlatform));

function makeCtx({ platformId = "c64u", clientOverrides = {} } = {}) {
  const stubClient = {
    async readMemoryRaw(address, length) {
      return new Uint8Array(length);
    },
    async writeMemoryRaw() {},
    async injectKeyboardQueue() {},
    async getActiveBackendType() { return platformId; },
    async readMemory(addressInput, lengthInput) {
      const length = parseInt(String(lengthInput), 10);
      return {
        success: true,
        details: {
          address: String(addressInput),
          length,
          bytes: "$00",
        },
      };
    },
    async writeMemory(addressInput, bytesInput) {
      return {
        success: true,
        details: { address: String(addressInput), bytes: String(bytesInput) },
      };
    },
    async pause() { return { success: true }; },
    async resume() { return { success: true }; },
    ...clientOverrides,
  };
  return {
    client: stubClient,
    rag: {},
    logger: noopLogger,
    platform: { id: platformId, features: [], limitedFeatures: [] },
    setPlatform,
  };
}

// ---------------------------------------------------------------------------
// c64_batch
// ---------------------------------------------------------------------------

test("c64_batch is registered and supports both backends", () => {
  const tool = toolRegistry.list().find((d) => d.name === "c64_batch");
  assert.ok(tool, "c64_batch should be registered");
  const platforms = tool.metadata?.platforms ?? [];
  assert.ok(platforms.includes("c64u"));
  assert.ok(platforms.includes("vice"));
});

test("c64_batch executes commands in order and aggregates results", async () => {
  let calls = 0;
  const ctx = makeCtx({
    clientOverrides: {
      async readMemory(addressInput, lengthInput) {
        calls++;
        const length = parseInt(String(lengthInput), 10);
        return { success: true, details: { address: String(addressInput), length, bytes: "$00" } };
      },
    },
  });

  const result = await toolRegistry.invoke("c64_batch", {
    commands: [
      { tool: "c64_memory", args: { op: "read", address: "$0400", length: 1 }, description: "first" },
      { tool: "c64_memory", args: { op: "read", address: "$0401", length: 1 }, description: "second" },
    ],
  }, ctx);

  if (result.isError) {
    throw new Error(`batch failed: ${JSON.stringify(result, null, 2)}`);
  }
  assert.equal(result.isError, undefined);
  const data = result.structuredContent?.data;
  if (!data || data.total !== 2) {
    throw new Error(`unexpected batch data: ${JSON.stringify(data, null, 2)}`);
  }
  assert.equal(data.total, 2);
  assert.equal(data.succeeded, 2);
  assert.equal(data.failed, 0);
  assert.equal(data.results.length, 2);
  assert.equal(calls, 2);
});

test("c64_batch stops on first error by default", async () => {
  const ctx = makeCtx();
  const result = await toolRegistry.invoke("c64_batch", {
    commands: [
      { tool: "c64_memory", args: { op: "read", address: "$0400", length: -1 } },
      { tool: "c64_memory", args: { op: "read", address: "$0400", length: 1 } },
    ],
  }, ctx);

  const data = result.structuredContent?.data;
  assert.equal(data.executed, 1, "should stop after first failure");
  assert.equal(data.failed, 1);
  assert.equal(data.succeeded, 0);
});

test("c64_batch with stopOnError=false continues through failures", async () => {
  const ctx = makeCtx();
  const result = await toolRegistry.invoke("c64_batch", {
    stopOnError: false,
    commands: [
      { tool: "c64_memory", args: { op: "read", address: "$0400", length: -1 } },
      { tool: "c64_memory", args: { op: "read", address: "$0400", length: 1 } },
    ],
  }, ctx);
  const data = result.structuredContent?.data;
  assert.equal(data.executed, 2);
  assert.equal(data.failed, 1);
  assert.equal(data.succeeded, 1);
});

test("c64_batch refreshes platform context after backend switches", async () => {
  setPlatform("c64u");
  const ctx = makeCtx({
    platformId: "c64u",
    clientOverrides: {
      getAvailableBackends() {
        return ["c64u", "vice"];
      },
      async getActiveBackendType() { return getPlatformStatus().id; },
      switchBackend(target) {
        setPlatform(target);
      },
      async viceCheckpointList() {
        return [];
      },
    },
  });

  const result = await toolRegistry.invoke("c64_batch", {
    commands: [
      { tool: "c64_select_backend", args: { op: "select", backend: "vice" } },
      { tool: "c64_debug", args: { op: "list_checkpoints" } },
    ],
  }, ctx);

  assert.equal(result.isError, undefined);
  const data = result.structuredContent?.data;
  assert.equal(data.failed, 0);
  assert.equal(data.succeeded, 2);
  assert.equal(data.results[1].success, true);
});

test("c64_batch rejects nested batch execution", async () => {
  const ctx = makeCtx();
  const result = await toolRegistry.invoke("c64_batch", {
    stopOnError: false,
    commands: [
      { tool: "c64_batch", args: { commands: [{ tool: "c64_memory", args: { op: "read", address: "$0400", length: 1 } }] } },
      { tool: "c64_memory", args: { op: "read", address: "$0400", length: 1 } },
    ],
  }, ctx);

  const data = result.structuredContent?.data;
  assert.equal(data.executed, 2);
  assert.equal(data.failed, 1);
  assert.equal(data.succeeded, 1);
  assert.match(data.results[0].error, /Nested c64_batch execution is not supported/);
});

test("c64_batch rejects unknown tools per command without aborting the batch", async () => {
  const ctx = makeCtx();
  const result = await toolRegistry.invoke("c64_batch", {
    stopOnError: false,
    commands: [
      { tool: "c64_does_not_exist", args: {}, description: "bogus" },
      { tool: "c64_memory", args: { op: "read", address: "$0400", length: 1 } },
    ],
  }, ctx);
  const data = result.structuredContent?.data;
  assert.equal(data.executed, 2);
  assert.equal(data.failed, 1);
  assert.equal(data.succeeded, 1);
  assert.equal(data.results[0].success, false);
  assert.equal(data.results[1].success, true);
});

test("c64_batch reports invalid arguments with structured validation metadata", async () => {
  const result = await toolRegistry.invoke("c64_batch", { commands: "not-an-array" }, makeCtx());
  assert.equal(result.isError, true);
  assert.equal(result.metadata?.error?.kind, "validation");
  assert.ok(result.content[0].text.length > 0);
});

// ---------------------------------------------------------------------------
// c64_graphics get_display_state
// ---------------------------------------------------------------------------

function buildVicState({ d011 = 0x1B, d016 = 0xC8, d018 = 0x14, dd00 = 0x03, d020 = 0x0E, d021 = 0x06 } = {}) {
  // Construct the 8-byte block returned by readMemoryRaw(0xD011, 8)
  const vicBlock = new Uint8Array(8);
  vicBlock[0] = d011;
  vicBlock[5] = d016;
  vicBlock[7] = d018;
  return {
    async readMemoryRaw(address, length) {
      if (address === 0xD011 && length === 8) return vicBlock;
      if (address === 0xD020 && length === 2) return Uint8Array.of(d020, d021);
      if (address === 0xDD00 && length === 1) return Uint8Array.of(dd00);
      return new Uint8Array(length);
    },
  };
}

test("c64_graphics.get_display_state works on c64u", async () => {
  const ctx = makeCtx({
    platformId: "c64u",
    clientOverrides: buildVicState({ d011: 0x1B }),
  });
  const result = await toolRegistry.invoke("c64_graphics", { op: "get_display_state" }, ctx);
  assert.equal(result.isError, undefined);
  const data = result.structuredContent?.data;
  assert.equal(data.backend, "c64u");
  assert.equal(typeof data.mode, "string");
  assert.equal(data.borderColor, 0x0E);
  assert.equal(data.backgroundColor, 0x06);
  assert.equal(data.screenVisible, true);
});

test("c64_graphics.get_display_state works on vice with same shape", async () => {
  const ctx = makeCtx({
    platformId: "vice",
    clientOverrides: buildVicState({ d011: 0x3B, d016: 0xD8 }), // bitmap+multicolor
  });
  const result = await toolRegistry.invoke("c64_graphics", { op: "get_display_state" }, ctx);
  assert.equal(result.isError, undefined);
  const data = result.structuredContent?.data;
  assert.equal(data.backend, "vice");
  assert.equal(data.mode, "multicolor_bitmap");
  assert.ok(typeof data.screenRamAddress === "string");
  assert.ok(typeof data.charOrBitmapAddress === "string");
});

test("c64_graphics.get_display_state reports the bitmap address from D018 bit 3", async () => {
  const ctx = makeCtx({
    platformId: "c64u",
    clientOverrides: buildVicState({ d011: 0x3B, d018: 0x1D }),
  });
  const result = await toolRegistry.invoke("c64_graphics", { op: "get_display_state" }, ctx);
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent?.data.charOrBitmapAddress, "$2000");
});

const displayState = async (registers) => {
  const result = await toolRegistry.invoke("c64_graphics", { op: "get_display_state" }, makeCtx({ platformId: "vice", clientOverrides: buildVicState(registers) }));
  assert.equal(result.isError, undefined);
  return result.structuredContent.data;
};

test("[A:TOOL-947] get_display_state reports the mode bit combinations that show a black window as invalid", async () => {
  // ECM with BMM, with MCM and with both (Bauer, "The VIC-II", 3.7.3.6 to 3.7.3.8).
  for (const registers of [{ d011: 0x7B, d016: 0x08 }, { d011: 0x5B, d016: 0x18 }, { d011: 0x7B, d016: 0x18 }]) {
    const state = await displayState(registers);
    assert.equal(state.mode, "invalid", JSON.stringify(registers));
    assert.match(state.warnings.join(" "), /black/);
  }
  for (const [registers, mode] of [[{ d011: 0x5B, d016: 0x08 }, "extended_color_text"], [{ d011: 0x3B, d016: 0x08 }, "hires_bitmap"], [{ d011: 0x3B, d016: 0x18 }, "multicolor_bitmap"], [{ d011: 0x1B, d016: 0x18 }, "multicolor_text"]]) {
    assert.equal((await displayState({ ...registers, d018: 0x18 })).mode, mode);
  }
});

test("[A:TOOL-948] get_display_state says where the VIC-II reads the character ROM instead of RAM", async () => {
  // $DD00 bits 0-1: 3 = bank 0, 2 = bank 1, 1 = bank 2, 0 = bank 3.
  for (const [dd00, address, inRom] of [[3, "$1000", true], [2, "$5000", false], [1, "$9000", true], [0, "$D000", false]]) {
    const state = await displayState({ dd00, d018: 0x14 });
    assert.equal(state.charOrBitmapAddress, address);
    assert.equal(state.charsetInRom, inRom, address);
  }
  assert.equal((await displayState({ d018: 0x16 })).charsetInRom, true);
  assert.equal((await displayState({ d018: 0x18 })).charsetInRom, false);
  // Bitmap at $0000 of bank 2: its bytes from $9000 on come from ROM. At $2000 of the bank all of it is RAM.
  const low = await displayState({ d011: 0x3B, d016: 0x08, d018: 0x80, dd00: 1 });
  assert.equal(low.charsetInRom, false);
  assert.match(low.warnings.join(" "), /\$9000-\$9FFF.*bitmap/);
  assert.equal((await displayState({ d011: 0x3B, d016: 0x08, d018: 0x88, dd00: 1 })).warnings, undefined);
  // Screen memory at $1400.
  assert.match((await displayState({ d018: 0x58 })).warnings.join(" "), /screen codes at \$1400/);
});

test("[A:TOOL-948] c64_extract sprites marks blocks that the VIC-II cannot see", async () => {
  const memory = new Uint8Array(0x10000).fill(0xff);
  const scan = async (address) => {
    const client = { async readMemory(from, length) { const start = parseInt(from.slice(1), 16); return { success: true, data: `$${Buffer.from(memory.slice(start, start + Number(length))).toString("hex")}` }; } };
    const result = await toolRegistry.invoke("c64_extract", { op: "sprites", address, length: 128, pauseDuringRead: false }, makeCtx({ platformId: "vice", clientOverrides: client }));
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    return JSON.parse(result.content[0].text);
  };
  for (const [address, hidden] of [["$1000", [true, true]], ["$9FC0", [true, undefined]], ["$5000", [undefined, undefined]], ["$2000", [undefined, undefined]]]) {
    const data = await scan(address);
    assert.deepEqual(data.sprites.map((sprite) => sprite.vicSeesRom), hidden, address);
    assert.equal(/character ROM/.test((data.warnings ?? []).join(" ")), hidden.includes(true), address);
  }
});

// ---------------------------------------------------------------------------
// c64_batch failure reporting and bounds
// ---------------------------------------------------------------------------

test("c64_batch sets isError when any command failed and keeps the results", async () => {
  const ctx = makeCtx();
  const result = await toolRegistry.invoke("c64_batch", {
    stopOnError: false,
    commands: [
      { tool: "c64_memory", args: { op: "read", address: "$0400", length: 1 } },
      { tool: "c64_memory", args: { op: "read", address: "$0400", length: -1 } },
    ],
  }, ctx);
  assert.equal(result.isError, true);
  assert.equal(result.metadata?.success, false);
  const data = result.structuredContent?.data;
  assert.equal(data.succeeded, 1);
  assert.equal(data.failed, 1);
  assert.equal(data.results[0].success, true);
});

test("c64_batch with only successful commands has no isError", async () => {
  const result = await toolRegistry.invoke("c64_batch", {
    commands: [{ tool: "c64_memory", args: { op: "read", address: "$0400", length: 1 } }],
  }, makeCtx());
  assert.equal(result.isError, undefined);
});

test("c64_batch per-command errors keep the allowed values", async () => {
  const result = await toolRegistry.invoke("c64_batch", {
    commands: [{ tool: "c64_memory", args: { op: "nope" } }],
  }, makeCtx());
  assert.equal(result.isError, true);
  const error = result.structuredContent.data.results[0].error;
  assert.match(error, /allowed: .*read/);
});

test("c64_batch limits the number of commands to 64", async () => {
  const tool = toolRegistry.list().find((d) => d.name === "c64_batch");
  assert.equal(tool.inputSchema.properties.commands.maxItems, 64);

  const command = { tool: "c64_memory", args: { op: "read", address: "$0400", length: 1 } };
  const ok = await toolRegistry.invoke("c64_batch", { commands: Array.from({ length: 64 }, () => command) }, makeCtx());
  assert.equal(ok.isError, undefined);

  const tooMany = await toolRegistry.invoke("c64_batch", { commands: Array.from({ length: 65 }, () => command) }, makeCtx());
  assert.equal(tooMany.isError, true);
  assert.equal(tooMany.metadata?.error?.kind, "validation");
  assert.match(tooMany.content[0].text, /too many items/);
  assert.match(tooMany.content[0].text, /maxItems: 64/);
});

// ---------------------------------------------------------------------------
// HARD03-011 running result caps
// ---------------------------------------------------------------------------

function captureBatchCtx(makePixels) {
  return makeCtx({
    clientOverrides: {
      async captureFrames(options) {
        const frames = Array.from({ length: options.count ?? 1 }, () => {
          const pixels = makePixels();
          return { frameNumber: null, width: pixels.length, height: 1, bitsPerPixel: 8, pixels, complete: true };
        });
        return { backend: "c64u", frames };
      },
    },
  });
}

test("HARD03-011 c64_batch fails the command that pushes the total result size over 2 MiB", async () => {
  const ctx = captureBatchCtx(() => new Uint8Array(1_100_000));
  const command = { tool: "c64_graphics", args: { op: "capture_frame", count: 1, includePixels: true } };
  const result = await toolRegistry.invoke("c64_batch", { commands: [command, command, command] }, ctx);
  const results = result.structuredContent.data.results;
  assert.equal(results[0].success, true);
  assert.equal(results[1].success, false);
  assert.match(results[1].error, /2097152 byte limit/);
  assert.equal(results.length, 2, "stopOnError stops at the failing command");
  assert.equal(result.isError, true);
  assert.ok(Buffer.byteLength(JSON.stringify(result.structuredContent.data)) < 3 * 1024 * 1024);
});

test("HARD03-011 c64_batch fails the command that pushes the image count over 4", async () => {
  const ctx = captureBatchCtx(() => new Uint8Array(8));
  const command = { tool: "c64_graphics", args: { op: "capture_frame", count: 4, format: "png" } };
  const result = await toolRegistry.invoke("c64_batch", { commands: [command, command] }, ctx);
  const results = result.structuredContent.data.results;
  assert.equal(results[0].success, true);
  assert.equal(results[1].success, false);
  assert.match(results[1].error, /at most 4/);
  assert.equal(result.content.filter((entry) => entry.type === "image").length, 4);
});

test("MEDIA-16: get_display_state masks live and unused register bits and has no raster8 field", async () => {
  const ctx = makeCtx({
    platformId: "c64u",
    // Read-back as the VIC-II returns it: D011 bit 7 = live raster bit 8, D016 bits 6-7, D018 bit 0 and D020/D021 high nibbles read 1.
    clientOverrides: buildVicState({ d011: 0x9B, d016: 0xC8, d018: 0x15, d020: 0xFE, d021: 0xF6 }),
  });
  const result = await toolRegistry.invoke("c64_graphics", { op: "get_display_state" }, ctx);
  const data = result.structuredContent?.data;
  assert.equal("raster8" in data, false);
  assert.deepEqual(
    [data.registers.d011, data.registers.d016, data.registers.d018, data.registers.d020, data.registers.d021],
    ["$1B", "$08", "$14", "$0E", "$06"],
  );
});
