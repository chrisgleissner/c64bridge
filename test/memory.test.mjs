import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { __memoryHelpersForTests, memoryModule } from "../src/tools/memory.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { setViceSymbols, clearViceSymbols } from "../src/tools/translation/symbolRegistry.js";

const isVice = (process.env.C64_MODE ?? "").toLowerCase() === "vice";
const testC64uOnly = isVice ? test.skip : test;

function createLogger() {
  return { debug() {}, info() {}, warn() {}, error() {} };
}

function createMockClient(overrides = {}) {
  return {
    async readScreen() { return "READY.\n"; },
    async readMemory(address, length) {
      return {
        success: true,
        data: "$AABBCCDD",
        details: { address: "0400", length: 4 },
      };
    },
    async writeMemory(address, bytes) {
      return {
        success: true,
        details: { address: "0400", length: 2 },
      };
    },
    async writeMemoryRaw(address, bytes) {
      return undefined;
    },
    async pause() { return { success: true }; },
    async resume() { return { success: true }; },
    async pinFacade() { return { type: "mock" }; },
    ...overrides,
  };
}

test.afterEach(() => {
  clearViceSymbols();
});

test("memory helpers normalise records, hex payloads, and address labels", () => {
  assert.deepEqual(__memoryHelpersForTests.toRecord({ ok: true }), { ok: true });
  assert.equal(__memoryHelpersForTests.toRecord("boom"), undefined);
  assert.equal(__memoryHelpersForTests.normaliseFailure(undefined), undefined);
  assert.deepEqual(__memoryHelpersForTests.normaliseFailure("boom"), { value: "boom" });
  assert.equal(__memoryHelpersForTests.cleanHex(" $aa bb_cc "), "AABBCC");
  assert.deepEqual(
    __memoryHelpersForTests.parseUserHex("AA BB", "$.bytes"),
    { bytes: Uint8Array.of(0xAA, 0xBB), canonical: "$AABB" },
  );
  assert.equal(__memoryHelpersForTests.formatByte(0x0f), "$0F");
  assert.equal(__memoryHelpersForTests.resolveAddressLabel({ address: 1024 }, "0400"), "$0400");
  assert.equal(__memoryHelpersForTests.resolveAddressLabel({ address: "0401" }, "0400"), "$0401");
  assert.equal(__memoryHelpersForTests.resolveAddressLabel({}, "0402"), "$0402");
  assert.equal(__memoryHelpersForTests.resolveLength({ length: 4 }), 4);
  assert.equal(__memoryHelpersForTests.resolveLength({ length: "4" }), undefined);
  assert.equal(__memoryHelpersForTests.supportsMachinePause({ platform: { id: "c64u" } }), true);
  assert.equal(__memoryHelpersForTests.supportsMachinePause({ platform: { id: "vice" } }), false);
  assert.deepEqual(
    __memoryHelpersForTests.stripOperationDiscriminator({ op: "read", address: "$0400", length: 2 }),
    { address: "$0400", length: 2 },
  );
});

test("memory helpers accept a $ prefix on each byte group", () => {
  // The write schema pattern allows "$" anywhere, so "$A9 $00" must parse.
  assert.equal(__memoryHelpersForTests.parseUserHex("$A9 $00", "$.bytes").canonical, "$A900");
  assert.equal(__memoryHelpersForTests.parseUserHex("$a9\t$00 ff", "$.bytes").canonical, "$A900FF");
  assert.equal(__memoryHelpersForTests.parseUserHex("$AABB", "$.bytes").canonical, "$AABB");
  assert.throws(
    () => __memoryHelpersForTests.parseUserHex("A$90", "$.bytes"),
    /non-hexadecimal/,
  );
});

test("memory helpers reject malformed firmware hex payloads", () => {
  assert.throws(
    () => __memoryHelpersForTests.parseUserHex("ABC", "$.bytes"),
    /even number of characters/,
  );
  assert.throws(
    () => __memoryHelpersForTests.parseUserHex("AAZZ", "$.bytes"),
    /non-hexadecimal/,
  );
  assert.throws(
    () => __memoryHelpersForTests.parseFirmwareHex(42, "post-read"),
    /invalid post-read hex data/,
  );
  assert.throws(
    () => __memoryHelpersForTests.parseFirmwareHex("ABC", "pre-read"),
    /malformed pre-read hex data/,
  );
  assert.throws(
    () => __memoryHelpersForTests.parseFirmwareHex("AAZZ", "post-read"),
    /malformed post-read hex data/,
  );
});

// --- read_screen ---

test("read_screen returns screen contents", async () => {
  const ctx = {
    client: createMockClient({
      async readScreen() { return "HELLO WORLD"; },
    }),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("read_screen", {}, ctx);
  assert.equal(res.content?.[0].type, "text");
  assert.ok(res.content?.[0].text.includes("HELLO WORLD"));
  assert.equal(res.metadata?.success, true);
  assert.equal(res.metadata?.screen, "HELLO WORLD");
});

test("read_screen handles exception", async () => {
  const ctx = {
    client: createMockClient({
      async readScreen() { throw new Error("hardware error"); },
    }),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("read_screen", {}, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "unknown");
});

// --- read ---

test("read succeeds with valid response", async () => {
  const ctx = {
    client: createMockClient(),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("read", { address: "$0400", length: 4 }, ctx);
  assert.equal(res.content?.[0].type, "text");
  assert.ok(res.content?.[0].text.includes("Read 4 bytes starting at $0400."));
  // The bytes are in the text content as well as in structured content.
  assert.ok(res.content?.[0].text.includes("$AABBCCDD"), res.content?.[0].text);
  assert.equal(res.structuredContent?.type, "json");
  const data = res.structuredContent?.data;
  assert.equal(data.success, true);
  assert.equal(data.hexData, "$AABBCCDD");
  assert.equal(data.address, "$0400");
  assert.equal(data.length, 4);
  assert.ok(data.details);
  assert.equal(res.metadata?.success, true);
  assert.equal(res.metadata?.hexData, "$AABBCCDD");
});

test("read uses default length when not provided", async () => {
  const ctx = {
    client: createMockClient(),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("read", { address: "$0400" }, ctx);
  assert.ok(res.content?.[0].text.includes("Read 4 bytes starting at $0400."));
  assert.equal(res.metadata?.success, true);
  assert.equal(res.structuredContent?.data.success, true);
});

test("read formats numeric response addresses as hexadecimal", async () => {
  const ctx = {
    client: createMockClient({
      async readMemory() {
        return {
          success: true,
          data: "$AA",
          details: { address: 1024, length: 1 },
        };
      },
    }),
    logger: createLogger(),
  };

  const res = await memoryModule.invoke("read", { address: "$0400", length: 1 }, ctx);

  assert.equal(res.isError, undefined);
  assert.equal(res.metadata.address, "$0400");
  assert.equal(res.structuredContent?.data.address, "$0400");
});

test("read falls back to the requested address when the response omits one", async () => {
  const ctx = {
    client: createMockClient({
      async readMemory() {
        return {
          success: true,
          data: "$AA",
          details: {},
        };
      },
    }),
    logger: createLogger(),
  };

  const res = await memoryModule.invoke("read", { address: "$0400", length: 1 }, ctx);

  assert.equal(res.isError, undefined);
  assert.equal(res.metadata.address, "$0400");
  assert.equal(res.structuredContent?.data.address, "$0400");
});

test("read handles failure response", async () => {
  const ctx = {
    client: createMockClient({
      async readMemory() {
        return { success: false, details: { error: "invalid address" } };
      },
    }),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("read", { address: "$0400", length: 8 }, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

test("read handles failure with scalar details", async () => {
  const ctx = {
    client: createMockClient({
      async readMemory() {
        return { success: false, details: "address out of range" };
      },
    }),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("read", { address: "$FFF0", length: 2 }, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

test("read handles failure with null details", async () => {
  const ctx = {
    client: createMockClient({
      async readMemory() {
        return { success: false, details: null };
      },
    }),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("read", { address: "$0400", length: 1 }, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

test("read handles exception", async () => {
  const ctx = {
    client: createMockClient({
      async readMemory() { throw new Error("network timeout"); },
    }),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("read", { address: "$0400", length: 8 }, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "unknown");
});

test("read handles response without details", async () => {
  const ctx = {
    client: createMockClient({
      async readMemory() {
        return { success: true, data: "$AA55" };
      },
    }),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("read", { address: "$0400", length: 2 }, ctx);
  assert.ok(res.content?.[0].text.includes("Read 2 bytes starting at $0400."));
  const data = res.structuredContent?.data;
  assert.equal(data.success, true);
  assert.equal(data.hexData, "$AA55");
  assert.equal(data.address, "$0400");
  assert.equal(data.length, 2);
  assert.equal(res.metadata?.hexData, "$AA55");
});

// --- write ---

test("write succeeds with valid response", async () => {
  const ctx = {
    client: createMockClient(),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("write", { address: "$0400", bytes: "$AA55" }, ctx);
  assert.equal(res.content?.[0].type, "text");
  assert.ok(res.content?.[0].text.includes("Wrote"));
  assert.equal(res.metadata?.success, true);
  assert.equal(res.metadata?.bytes, "$AA55");
});

test("write handles numeric address in details", async () => {
  const ctx = {
    client: createMockClient({
      async writeMemory() {
        return { success: true, details: { address: 1024, length: 2 } };
      },
    }),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("write", { address: "$0400", bytes: "$AA55" }, ctx);
  assert.equal(res.metadata?.success, true);
  assert.equal(res.metadata?.address, "$0400");
});

test("write handles string address without $ prefix", async () => {
  const ctx = {
    client: createMockClient({
      async writeMemory() {
        return { success: true, details: { address: "0400", length: 2 } };
      },
    }),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("write", { address: "$0400", bytes: "$AA55" }, ctx);
  assert.equal(res.metadata?.success, true);
  assert.ok(res.metadata?.address?.startsWith("$"));
});

test("write handles empty address string in details", async () => {
  const ctx = {
    client: createMockClient({
      async writeMemory() {
        return { success: true, details: { address: "", length: 2 } };
      },
    }),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("write", { address: "$0400", bytes: "$AA" }, ctx);
  assert.equal(res.metadata?.success, true);
});

test("write handles failure response", async () => {
  const ctx = {
    client: createMockClient({
      async writeMemory() {
        return { success: false, details: { error: "protected memory" } };
      },
    }),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("write", { address: "$D000", bytes: "$FF" }, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

test("write handles failure with undefined details", async () => {
  const ctx = {
    client: createMockClient({
      async writeMemory() {
        return { success: false, details: undefined };
      },
    }),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("write", { address: "$0400", bytes: "$AA" }, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

test("write handles exception", async () => {
  const ctx = {
    client: createMockClient({
      async writeMemory() { throw new Error("connection error"); },
    }),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("write", { address: "$0400", bytes: "$AA55" }, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "unknown");
});

test("write handles response without length in details", async () => {
  const ctx = {
    client: createMockClient({
      async writeMemory() {
        return { success: true, details: { address: "0400" } };
      },
    }),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("write", { address: "$0400", bytes: "$AABB" }, ctx);
  assert.equal(res.metadata?.success, true);
  assert.equal(res.metadata?.length, 2); // HARD06 PROGMEM-11: the byte count comes from the bytes written
  assert.match(res.content[0].text, /Wrote 2 bytes/);
});

testC64uOnly("write verifies written bytes when verify flag is set", async () => {
  const events = [];
  const ctx = {
    client: createMockClient({
      async pause() {
        events.push("pause");
        return { success: true };
      },
      async resume() {
        events.push("resume");
        return { success: true };
      },
      readCount: 0,
      async readMemory(address, length) {
        events.push(`read-${length}`);
        this.readCount += 1;
        if (this.readCount === 1) {
          return {
            success: true,
            data: "$0000",
            details: { address: "0400", length: Number(length) },
          };
        }
        return {
          success: true,
          data: "$AABB",
          details: { address: "0400", length: Number(length) },
        };
      },
      async writeMemory(address, bytes) {
        events.push(`write-${bytes}`);
        return {
          success: true,
          details: { address: "0400", length: 2 },
        };
      },
    }),
    logger: createLogger(),
  };

  const res = await memoryModule.invoke("write", { address: "$0400", bytes: "$AABB", verify: true }, ctx);
  assert.equal(res.metadata?.success, true);
  assert.equal(res.metadata?.verified, true);
  assert.equal(res.metadata?.verification?.preRead, "$0000");
  assert.equal(res.metadata?.verification?.postRead, "$AABB");
  assert.equal(res.metadata?.verification?.readLength, 2);
  assert.ok(events.includes("pause"));
  assert.ok(events.includes("resume"));
});

testC64uOnly("HARD01-016 write-verify pins the facade so a concurrent backend switch cannot retarget an in-flight step", async () => {
  const events = [];
  let activeFacadeType = "vice";
  const viceFacade = { type: "vice" };
  const c64uFacade = { type: "c64u" };

  const ctx = {
    client: createMockClient({
      async pinFacade() {
        return activeFacadeType === "vice" ? viceFacade : c64uFacade;
      },
      async pause(facade) {
        events.push({ op: "pause", facade: facade?.type });
        // Simulate a concurrent c64_select_backend firing between steps.
        activeFacadeType = "c64u";
        return { success: true };
      },
      readCount: 0,
      async readMemory(address, length, facade) {
        this.readCount += 1;
        events.push({ op: `read-${this.readCount}`, facade: facade?.type });
        return {
          success: true,
          data: this.readCount === 1 ? "$0000" : "$AABB",
          details: { address: "0400", length: Number(length) },
        };
      },
      async writeMemory(address, bytes, facade) {
        events.push({ op: "write", facade: facade?.type });
        return { success: true, details: { address: "0400", length: 2 } };
      },
      async resume(facade) {
        events.push({ op: "resume", facade: facade?.type });
        return { success: true };
      },
    }),
    logger: createLogger(),
  };

  const res = await memoryModule.invoke("write", { address: "$0400", bytes: "$AABB", verify: true }, ctx);

  assert.equal(res.metadata?.success, true);
  assert.equal(res.metadata?.verified, true);
  // Every step must use the facade pinned at the start of the invocation
  // (vice), never the one made active by the mid-flight switch (c64u).
  assert.ok(events.every((event) => event.facade === "vice"), JSON.stringify(events));
  assert.deepEqual(events.map((event) => event.op), ["pause", "read-1", "write", "read-2", "resume"]);
});

testC64uOnly("write aborts when expected bytes mismatch and abortOnMismatch is true", async () => {
  const events = [];
  const ctx = {
    client: createMockClient({
      async pause() {
        events.push("pause");
        return { success: true };
      },
      async resume() {
        events.push("resume");
        return { success: true };
      },
      async readMemory() {
        events.push("read");
        return {
          success: true,
          data: "$0000",
          details: { address: "0400", length: 2 },
        };
      },
    }),
    logger: createLogger(),
  };

  const res = await memoryModule.invoke("write", {
    address: "$0400",
    bytes: "$AABB",
    expected: "$FFFF",
    verify: true,
  }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
  assert.ok(events.includes("pause"));
  assert.ok(events.includes("read"));
  assert.ok(events.includes("resume"));
});

test("write records pre-read mismatches when abortOnMismatch is false", async () => {
  const ctx = {
    client: createMockClient({
      readCount: 0,
      async pause() { return { success: true }; },
      async resume() { return { success: true }; },
      async readMemory(address, length) {
        this.readCount += 1;
        if (this.readCount === 1) {
          return {
            success: true,
            data: "$0F0F",
            details: { address: "0400", length: Number(length) },
          };
        }
        return {
          success: true,
          data: "$AABB",
          details: { address: "0400", length: Number(length) },
        };
      },
      async writeMemory(address, bytes) {
        return {
          success: true,
          details: { address: "0400", length: 2 },
        };
      },
    }),
    logger: createLogger(),
  };

  const res = await memoryModule.invoke("write", {
    address: "$0400",
    bytes: "$AABB",
    expected: "$FFFF",
    abortOnMismatch: false,
    verify: true,
  }, ctx);

  assert.equal(res.metadata?.success, true);
  assert.equal(res.metadata?.verified, true);
  const mismatches = res.metadata?.verification?.preReadMismatches;
  assert.ok(Array.isArray(mismatches));
  assert.ok(mismatches.length > 0);
});

test("write verification uses masks and skips pause on vice", async () => {
  const events = [];
  const ctx = {
    client: createMockClient({
      readCount: 0,
      async pause() {
        events.push("pause");
        return { success: true };
      },
      async resume() {
        events.push("resume");
        return { success: true };
      },
      async readMemory(_address, length) {
        this.readCount += 1;
        return {
          success: true,
          data: this.readCount === 1 ? "$0F0F" : "$AABB",
          details: { address: "0400", length: Number(length) },
        };
      },
      async writeMemory() {
        events.push("write");
        return { success: true, details: { address: "0400", length: 2 } };
      },
    }),
    logger: createLogger(),
    platform: { id: "vice", features: [], limitedFeatures: [] },
  };

  const res = await memoryModule.invoke("write", {
    address: "$0400",
    bytes: "$AABB",
    expected: "$FFFF",
    mask: "$0000",
    verify: true,
  }, ctx);

  assert.equal(res.isError, undefined);
  assert.equal(res.metadata?.verified, true);
  assert.equal(res.metadata?.paused, false);
  assert.equal(res.metadata?.verification?.mask, "$0000");
  assert.deepEqual(events, ["write"]);
});

testC64uOnly("write verification fails when pause fails", async () => {
  const ctx = {
    client: createMockClient({
      async pause() {
        return { success: false, details: "pause failed" };
      },
    }),
    logger: createLogger(),
  };

  const res = await memoryModule.invoke("write", { address: "$0400", bytes: "$AA", verify: true }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

testC64uOnly("HARD01-017 a successful write-verify that cannot resume the machine reports failure, not a clean success", async () => {
  const ctx = {
    client: createMockClient({
      readCount: 0,
      async pause() { return { success: true }; },
      async resume() { return { success: false, details: "firmware timeout" }; },
      async readMemory(_address, length) {
        this.readCount += 1;
        if (this.readCount === 1) {
          return { success: true, data: "$0000", details: { address: "0400", length: Number(length) } };
        }
        return { success: true, data: "$AABB", details: { address: "0400", length: Number(length) } };
      },
      async writeMemory() {
        return { success: true, details: { address: "0400", length: 2 } };
      },
    }),
    logger: createLogger(),
  };

  const res = await memoryModule.invoke("write", { address: "$0400", bytes: "$AABB", verify: true }, ctx);

  // The write itself was verified successfully, but the machine could not
  // be resumed: this must surface as an actionable failure, not success.
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
  assert.equal(res.metadata?.error?.details?.machinePaused, true);
  assert.ok(String(res.metadata?.error?.details?.recovery ?? "").includes("resume"));
});

testC64uOnly("write verification handles malformed firmware reads and writeback failures", async () => {
  const loggerCalls = [];
  const baseLogger = createLogger();
  const ctx = {
    client: createMockClient({
      readCount: 0,
      async pause() { return { success: true }; },
      async resume() { return { success: false, details: "resume failed" }; },
      async readMemory(_address, length) {
        this.readCount += 1;
        if (this.readCount === 1) {
          return { success: true, data: "$ABC", details: { address: "0400", length: Number(length) } };
        }
        return { success: true, data: "$AA", details: { address: "0400", length: Number(length) } };
      },
    }),
    logger: {
      ...baseLogger,
      warn(message, details) {
        loggerCalls.push({ message, details });
      },
    },
  };

  const malformedPreRead = await memoryModule.invoke("write", { address: "$0400", bytes: "$AA", verify: true }, ctx);
  assert.equal(malformedPreRead.isError, true);
  assert.equal(malformedPreRead.metadata?.error?.kind, "execution");
  assert.ok(loggerCalls.some((entry) => entry.message.includes("resume reported failure")));

  const postReadFailureCtx = {
    client: createMockClient({
      readCount: 0,
      async pause() { return { success: true }; },
      async resume() { return { success: true }; },
      async readMemory(_address, length) {
        this.readCount += 1;
        if (this.readCount === 1) {
          return { success: true, data: "$00", details: { address: "0400", length: Number(length) } };
        }
        return { success: false, details: "post-read failed" };
      },
      async writeMemory() {
        return { success: true, details: { address: "0400", length: 1 } };
      },
    }),
    logger: createLogger(),
  };

  const postReadFailure = await memoryModule.invoke("write", { address: "$0400", bytes: "$AA", verify: true }, postReadFailureCtx);
  assert.equal(postReadFailure.isError, true);
  assert.equal(postReadFailure.metadata?.error?.kind, "execution");

  const writeFailureCtx = {
    client: createMockClient({
      async pause() { return { success: true }; },
      async resume() { return { success: true }; },
      async readMemory(_address, length) {
        return { success: true, data: "$00", details: { address: "0400", length: Number(length) } };
      },
      async writeMemory() {
        return { success: false, details: "write failed" };
      },
    }),
    logger: createLogger(),
  };

  const writeFailure = await memoryModule.invoke("write", { address: "$0400", bytes: "$AA", verify: true }, writeFailureCtx);
  assert.equal(writeFailure.isError, true);
  assert.equal(writeFailure.metadata?.error?.kind, "execution");
});

testC64uOnly("write verification handles thrown resume errors and malformed post-read payloads", async () => {
  const loggerCalls = [];
  const ctx = {
    client: createMockClient({
      readCount: 0,
      async pause() { return { success: true }; },
      async resume() {
        throw new Error("resume exploded");
      },
      async readMemory(_address, length) {
        this.readCount += 1;
        if (this.readCount === 1) {
          return { success: true, data: "$00", details: { address: "0400", length: Number(length) } };
        }
        return { success: true, data: "$ABC", details: { address: "0400", length: Number(length) } };
      },
      async writeMemory() {
        return { success: true, details: { address: "0400", length: 1 } };
      },
    }),
    logger: {
      ...createLogger(),
      warn(message, details) {
        loggerCalls.push({ message, details });
      },
    },
  };

  const res = await memoryModule.invoke("write", { address: "$0400", bytes: "$AA", verify: true }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
  assert.ok(loggerCalls.some((entry) => entry.message.includes("Failed to resume C64 after write")));
});

test("write fails when post-write verification detects differences", async () => {
  const ctx = {
    client: createMockClient({
      readCount: 0,
      async pause() { return { success: true }; },
      async resume() { return { success: true }; },
      async readMemory(address, length) {
        this.readCount += 1;
        if (this.readCount === 1) {
          return {
            success: true,
            data: "$0000",
            details: { address: "0400", length: Number(length) },
          };
        }
        return {
          success: true,
          data: "$AA00",
          details: { address: "0400", length: Number(length) },
        };
      },
      async writeMemory(address, bytes) {
        return {
          success: true,
          details: { address: "0400", length: 2 },
        };
      },
    }),
    logger: createLogger(),
  };

  const res = await memoryModule.invoke("write", {
    address: "$0400",
    bytes: "$AABB",
    verify: true,
  }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

test("disassemble accepts 0x-prefixed addresses and includes symbol annotations", async () => {
  setViceSymbols([["start", 0x0810]]);
  const ctx = {
    client: createMockClient({
      async readMemoryRaw(address, length) {
        assert.equal(address, 0x0810);
        assert.equal(length, 4);
        return Uint8Array.of(0xA9, 0x00, 0x60, 0xEA);
      },
    }),
    logger: createLogger(),
    platform: { id: "vice", features: [], limitedFeatures: [] },
  };

  const res = await toolRegistry.invoke("c64_memory", { op: "disassemble", address: "0x0810", length: 4 }, ctx);

  assert.equal(res.isError, undefined);
  assert.match(res.content[0].text, /start:/);
  assert.match(res.content[0].text, /LDA/);
});

test("disassemble annotates with registered symbols on every backend (HARD04-002)", async () => {
  setViceSymbols([["stale", 0x0810]]);
  const ctx = {
    client: createMockClient({
      async readMemoryRaw(address, length) {
        assert.equal(address, 0x0810);
        assert.equal(length, 4);
        return Uint8Array.of(0xA9, 0x00, 0x60, 0xEA);
      },
    }),
    logger: createLogger(),
    platform: { id: "c64u", features: [], limitedFeatures: [] },
  };

  const res = await toolRegistry.invoke("c64_memory", { op: "disassemble", address: "$0810", length: 4 }, ctx);

  assert.equal(res.isError, undefined);
  assert.match(res.content[0].text, /stale:/i);
});

test("disassemble completes an instruction that the length cuts, and reads only its missing bytes", async () => {
  const memory = new Map([[0xc000, 0xea], [0xc001, 0xad], [0xc002, 0x0d], [0xc003, 0xdc]]);
  const reads = [];
  const ctx = {
    client: createMockClient({
      async readMemoryRaw(address, length) {
        reads.push([address, length]);
        return Uint8Array.from({ length }, (_, index) => memory.get(address + index) ?? 0x60);
      },
    }),
    logger: createLogger(),
    platform: { id: "vice", features: [], limitedFeatures: [] },
  };

  const cut = await toolRegistry.invoke("c64_memory", { op: "disassemble", address: "$C000", length: 2 }, ctx);
  assert.match(cut.content[0].text, /LDA \$DC0D/);
  assert.doesNotMatch(cut.content[0].text, /\.byte/);
  assert.deepEqual(reads, [[0xc000, 2], [0xc002, 2]]);

  // At the end of memory there is nothing more to read.
  memory.set(0xffff, 0xad);
  const last = await toolRegistry.invoke("c64_memory", { op: "disassemble", address: "$FFFF", length: 1 }, ctx);
  assert.match(last.content[0].text, /\.byte/);
});

test("disassemble rejects unknown symbols", async () => {
  const ctx = {
    client: createMockClient(),
    logger: createLogger(),
  };

  const res = await toolRegistry.invoke("c64_memory", { op: "disassemble", address: "missing_label", length: 4 }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata.error.kind, "validation");
});

test("disassemble accepts decimal addresses", async () => {
  const ctx = {
    client: createMockClient({
      async readMemoryRaw(address, length) {
        assert.equal(address, 2064);
        assert.equal(length, 1);
        return Uint8Array.of(0xEA);
      },
    }),
    logger: createLogger(),
    platform: { id: "vice", features: [], limitedFeatures: [] },
  };

  const res = await toolRegistry.invoke("c64_memory", { op: "disassemble", address: "2064", length: 1 }, ctx);

  assert.equal(res.isError, undefined);
  assert.match(res.content[0].text, /NOP/);
});

test("disassemble rejects out-of-range addresses", async () => {
  const ctx = {
    client: createMockClient(),
    logger: createLogger(),
  };

  const res = await toolRegistry.invoke("c64_memory", { op: "disassemble", address: "$10000", length: 1 }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata.error.kind, "validation");
});

test("disassemble rejects ranges that wrap past $FFFF", async () => {
  const ctx = {
    client: createMockClient(),
    logger: createLogger(),
  };

  const res = await toolRegistry.invoke("c64_memory", { op: "disassemble", address: "$FFF0", length: 32 }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata.error.kind, "validation");
});

test("disassemble surfaces read failures as unknown errors", async () => {
  const ctx = {
    client: createMockClient({
      async readMemoryRaw() {
        throw new Error("read failed");
      },
    }),
    logger: createLogger(),
  };

  const res = await toolRegistry.invoke("c64_memory", { op: "disassemble", address: "$0810", length: 1 }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata.error.kind, "unknown");
});

test("copy_memory writes raw bytes through the shared client path", async () => {
  const writes = [];
  const ctx = {
    client: createMockClient({
      async readMemoryRaw(address, length) {
        assert.equal(address, 0x2000);
        assert.equal(length, 3);
        return Uint8Array.of(0xAA, 0xBB, 0xCC);
      },
      async writeMemoryRaw(address, bytes) {
        writes.push({ address, bytes: Array.from(bytes) });
      },
    }),
    logger: createLogger(),
  };

  const res = await toolRegistry.invoke("c64_memory", { op: "copy_memory", source: "$2000", dest: "$3000", length: 3 }, ctx);

  assert.equal(res.isError, undefined);
  assert.deepEqual(writes, [{ address: 0x3000, bytes: [0xAA, 0xBB, 0xCC] }]);
});

test("copy_memory surfaces raw write failures", async () => {
  const ctx = {
    client: createMockClient({
      async readMemoryRaw() {
        return Uint8Array.of(0xAA, 0xBB);
      },
      async writeMemoryRaw() {
        throw new Error("write failed");
      },
    }),
    logger: createLogger(),
  };

  const res = await toolRegistry.invoke("c64_memory", { op: "copy_memory", source: "$2000", dest: "$3000", length: 2 }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata.error.kind, "unknown");
});

test("copy_memory rejects address ranges that wrap past $FFFF", async () => {
  const ctx = {
    client: createMockClient(),
    logger: createLogger(),
  };

  const res = await toolRegistry.invoke("c64_memory", { op: "copy_memory", source: "$FFFE", dest: "$2000", length: 4 }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata.error.kind, "validation");
});

test("fill_memory writes raw repeating bytes through the shared client path", async () => {
  const writes = [];
  const ctx = {
    client: createMockClient({
      async writeMemoryRaw(address, bytes) {
        writes.push({ address, bytes: Array.from(bytes) });
      },
    }),
    logger: createLogger(),
  };

  const res = await toolRegistry.invoke("c64_memory", { op: "fill_memory", address: "$4000", length: 5, pattern: "AA 55" }, ctx);

  assert.equal(res.isError, undefined);
  assert.deepEqual(writes, [{ address: 0x4000, bytes: [0xAA, 0x55, 0xAA, 0x55, 0xAA] }]);
});

test("fill_memory surfaces raw write failures", async () => {
  const ctx = {
    client: createMockClient({
      async writeMemoryRaw() {
        throw new Error("fill failed");
      },
    }),
    logger: createLogger(),
  };

  const res = await toolRegistry.invoke("c64_memory", { op: "fill_memory", address: "$4000", length: 2, pattern: "AA" }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata.error.kind, "unknown");
});

test("fill_memory rejects address ranges that wrap past $FFFF", async () => {
  const ctx = {
    client: createMockClient(),
    logger: createLogger(),
  };

  const res = await toolRegistry.invoke("c64_memory", { op: "fill_memory", address: "$FFFF", length: 2, pattern: "AA" }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata.error.kind, "validation");
});

test("search_memory finds matches and respects maxResults", async () => {
  const ctx = {
    client: createMockClient({
      async readMemoryRaw(address, length) {
        assert.equal(address, 0x2000);
        assert.equal(length, 8);
        return Uint8Array.of(0xAA, 0xBB, 0xAA, 0xBB, 0x00, 0xAA, 0xBB, 0xCC);
      },
    }),
    logger: createLogger(),
  };

  const res = await toolRegistry.invoke("c64_memory", {
    op: "search_memory",
    startAddress: "$2000",
    endAddress: "$2007",
    pattern: "AA BB",
    maxResults: 2,
  }, ctx);

  assert.equal(res.isError, undefined);
  assert.deepEqual(res.structuredContent?.data.matches, ["$2000", "$2002"]);
  assert.equal(res.structuredContent?.data.found, 2);
  assert.equal(res.structuredContent?.data.totalMatches, 3);
  assert.equal(res.structuredContent?.data.truncated, true);
});

test("search_memory rejects reversed ranges", async () => {
  const ctx = {
    client: createMockClient(),
    logger: createLogger(),
  };

  const res = await toolRegistry.invoke("c64_memory", {
    op: "search_memory",
    startAddress: "$2007",
    endAddress: "$2000",
    pattern: "AA",
  }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata.error.kind, "validation");
});

test("compare_memory reports identical buffers", async () => {
  const ctx = {
    client: createMockClient({
      async readMemoryRaw(_address, length) {
        return Uint8Array.of(...new Array(length).fill(0x55));
      },
    }),
    logger: createLogger(),
  };

  const res = await toolRegistry.invoke("c64_memory", {
    op: "compare_memory",
    address1: "$3000",
    address2: "$3100",
    length: 4,
  }, ctx);

  assert.equal(res.isError, undefined);
  assert.equal(res.structuredContent?.data.identical, true);
  assert.equal(res.structuredContent?.data.diffCount, 0);
});

test("compare_memory reports differences and respects maxDiffs", async () => {
  const ctx = {
    client: createMockClient({
      async readMemoryRaw(address, length) {
        assert.equal(length, 4);
        return address === 0x3000
          ? Uint8Array.of(0x10, 0x20, 0x30, 0x40)
          : Uint8Array.of(0x10, 0x21, 0x31, 0x40);
      },
    }),
    logger: createLogger(),
  };

  const res = await toolRegistry.invoke("c64_memory", {
    op: "compare_memory",
    address1: "$3000",
    address2: "$3100",
    length: 4,
    maxDiffs: 1,
  }, ctx);

  assert.equal(res.isError, undefined);
  assert.equal(res.structuredContent?.data.identical, false);
  assert.equal(res.structuredContent?.data.diffCount, 2);
  assert.equal(res.structuredContent?.data.returnedDiffs, 1);
  assert.equal(res.structuredContent?.data.truncated, true);
  assert.deepEqual(res.structuredContent?.data.diffs, [{
    offset: 1,
    address1: "$3001",
    address2: "$3101",
    value1: "$20",
    value2: "$21",
  }]);
});

test("compare_memory surfaces read failures as unknown errors", async () => {
  const ctx = {
    client: createMockClient({
      async readMemoryRaw() {
        throw new Error("compare failed");
      },
    }),
    logger: createLogger(),
  };

  const res = await toolRegistry.invoke("c64_memory", {
    op: "compare_memory",
    address1: "$3000",
    address2: "$3100",
    length: 4,
  }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata.error.kind, "unknown");
});

test("compare_memory rejects address ranges that wrap past $FFFF", async () => {
  const ctx = {
    client: createMockClient(),
    logger: createLogger(),
  };

  const res = await toolRegistry.invoke("c64_memory", {
    op: "compare_memory",
    address1: "$FFFE",
    address2: "$3000",
    length: 4,
  }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata.error.kind, "validation");
});

test("save_memory writes a PRG header and payload to disk", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-memory-"));
  const outputPath = path.join(tempDir, "dump.prg");
  const ctx = {
    client: createMockClient({
      async readMemoryRaw(address, length) {
        assert.equal(address, 0x2000);
        assert.equal(length, 3);
        return Uint8Array.of(0x11, 0x22, 0x33);
      },
    }),
    logger: createLogger(),
  };

  try {
    const res = await toolRegistry.invoke("c64_memory", { op: "save_memory",
      startAddress: "$2000",
      endAddress: "$2002",
      filePath: outputPath,
    }, ctx);

    assert.equal(res.isError, undefined);
    const written = fs.readFileSync(outputPath);
    assert.deepEqual(Array.from(written), [0x00, 0x20, 0x11, 0x22, 0x33]);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("save_memory omits the PRG header when asPrg is false", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-memory-"));
  const outputPath = path.join(tempDir, "dump.bin");
  const ctx = {
    client: createMockClient({
      async readMemoryRaw(address, length) {
        assert.equal(address, 0x2000);
        assert.equal(length, 2);
        return Uint8Array.of(0x11, 0x22);
      },
    }),
    logger: createLogger(),
  };

  try {
    const res = await toolRegistry.invoke("c64_memory", {
      op: "save_memory",
      startAddress: "$2000",
      endAddress: "$2001",
      filePath: outputPath,
      asPrg: false,
    }, ctx);

    assert.equal(res.isError, undefined);
    const written = fs.readFileSync(outputPath);
    assert.deepEqual(Array.from(written), [0x11, 0x22]);
    assert.equal(res.metadata.asPrg, false);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("save_memory rejects reversed ranges", async () => {
  const ctx = {
    client: createMockClient(),
    logger: createLogger(),
  };

  const res = await toolRegistry.invoke("c64_memory", {
    op: "save_memory",
    startAddress: "$2002",
    endAddress: "$2000",
    filePath: "/tmp/ignored.bin",
  }, ctx);

  assert.equal(res.isError, true);
  assert.equal(res.metadata.error.kind, "validation");
});

test("save_memory surfaces filesystem write failures", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-memory-"));
  const ctx = {
    client: createMockClient({
      async readMemoryRaw() {
        return Uint8Array.of(0x11, 0x22);
      },
    }),
    logger: createLogger(),
  };
  try {
    fs.writeFileSync(path.join(dir, "file"), "");
    const res = await toolRegistry.invoke("c64_memory", {
      op: "save_memory",
      startAddress: "$2000",
      endAddress: "$2001",
      filePath: path.join(dir, "file", "below-a-file.bin"),
    }, ctx);

    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /ENOTDIR|EEXIST|not a directory/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("write with verify reports a failed pre-read with its cause", async () => {
  const ctx = {
    client: createMockClient({
      async pause() { return { success: true }; },
      async resume() { return { success: true }; },
      async readMemory() { return { success: false, details: { message: "read refused" } }; },
    }),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("write", { address: "$0400", bytes: "$AABB", verify: true }, ctx);
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /^C64 backend reported failure while reading memory: read refused$/);
});

test("disassemble with instructionCount reads 3 bytes per instruction, clamped at $FFFF, and returns lines", async () => {
  const reads = [];
  const ctx = {
    client: createMockClient({
      async readMemoryRaw(address, length) {
        reads.push([address, length]);
        return new Uint8Array(length).fill(0xea);
      },
    }),
    logger: createLogger(),
    platform: { id: "c64u", features: [], limitedFeatures: [] },
  };

  const res = await toolRegistry.invoke("c64_memory", { op: "disassemble", address: "$C000", instructionCount: 100 }, ctx);
  assert.equal(res.isError, undefined);
  assert.deepEqual(reads[0], [0xc000, 300]);
  assert.equal(res.metadata.instructionCount, 100);
  assert.equal(res.metadata.lines.length, 100);
  assert.equal(res.metadata.lines[0].mnemonic, "NOP");

  const near = await toolRegistry.invoke("c64_memory", { op: "disassemble", address: "$FFFE", instructionCount: 10 }, ctx);
  assert.equal(near.isError, undefined);
  assert.deepEqual(reads[1], [0xfffe, 2]);
});

test("read and write reject ambiguous or out-of-range addresses as validation errors before any device call", async () => {
  let calls = 0;
  const ctx = {
    client: createMockClient({
      async readMemory() { calls += 1; return { success: true, data: "$00", details: {} }; },
      async writeMemory() { calls += 1; return { success: true, details: {} }; },
    }),
    logger: createLogger(),
  };
  for (const address of ["C000", "0400", "$FFFF", "$10000"]) {
    const length = address === "$FFFF" ? 2 : 1;
    const read = await memoryModule.invoke("read", { address, length }, ctx);
    assert.equal(read.isError, true, `read ${address}`);
    assert.equal(read.metadata?.error?.kind, "validation", `read ${address}`);
    const write = await memoryModule.invoke("write", { address, bytes: length === 2 ? "$AABB" : "$AA" }, ctx);
    assert.equal(write.isError, true, `write ${address}`);
    assert.equal(write.metadata?.error?.kind, "validation", `write ${address}`);
  }
  assert.equal(calls, 0);
  const ok = await memoryModule.invoke("read", { address: "%1000000000000", length: 1 }, ctx);
  assert.equal(ok.isError, undefined);
  assert.equal(calls, 1);
});

test("search_memory and compare_memory report truncated:false when nothing was cut off", async () => {
  const ctx = {
    client: createMockClient({
      async readMemoryRaw(address, length) {
        return address === 0x3100 ? Uint8Array.of(1, 2, 3, 9) : Uint8Array.of(1, 2, 3, 4);
      },
    }),
    logger: createLogger(),
  };
  const search = await toolRegistry.invoke("c64_memory", { op: "search_memory", startAddress: "$3000", endAddress: "$3003", pattern: "02", maxResults: 5 }, ctx);
  assert.equal(search.structuredContent?.data.truncated, false);
  assert.equal(search.structuredContent?.data.totalMatches, 1);
  const compare = await toolRegistry.invoke("c64_memory", { op: "compare_memory", address1: "$3000", address2: "$3100", length: 4, maxDiffs: 5 }, ctx);
  assert.equal(compare.structuredContent?.data.diffCount, 1);
  assert.equal(compare.structuredContent?.data.truncated, false);
});

// --- F-05: read format dump ---
test("read format dump lists 16 bytes per line with address and PETSCII column", async () => {
  const bytes = Buffer.from([...Buffer.from("HELLO WORLD!"), 0x00, 0x0d, 0xff, 0x20, 0x41, 0x42, 0x43]);
  const ctx = {
    client: createMockClient({
      async readMemory() {
        return { success: true, data: `$${bytes.toString("hex").toUpperCase()}`, details: { address: "0400", length: bytes.length } };
      },
    }),
    logger: createLogger(),
  };
  const res = await memoryModule.invoke("read", { address: "$0400", length: bytes.length, format: "dump" }, ctx);
  assert.equal(res.isError, undefined);
  const dump = res.structuredContent.data.dump;
  assert.equal(dump.length, 2);
  assert.equal(dump[0], "$0400: 48 45 4C 4C 4F 20 57 4F 52 4C 44 21 00 0D FF 20  |HELLO WORLD!... |");
  assert.ok(dump[1].startsWith("$0410: 41 42 43"));
  assert.ok(dump[1].endsWith("|ABC|"));
  assert.ok(res.content[0].text.includes(dump[0]));
  assert.equal(res.structuredContent.data.hexData, `$${bytes.toString("hex").toUpperCase()}`);
});

test("read defaults to the unchanged hex output and rejects unknown formats", async () => {
  const ctx = { client: createMockClient(), logger: createLogger() };
  const res = await memoryModule.invoke("read", { address: "$0400", length: 4 }, ctx);
  assert.equal(res.structuredContent.data.dump, undefined);
  assert.ok(res.content[0].text.endsWith("$AABBCCDD"));
  const bad = await memoryModule.invoke("read", { address: "$0400", length: 4, format: "xxd" }, ctx);
  assert.equal(bad.isError, true);
});

function maskedWriteCtx(readBack) {
  let written = false;
  return {
    client: createMockClient({
      async pause() { return { success: true }; },
      async resume() { return { success: true }; },
      async readMemory() { return { success: true, data: written ? readBack : "$00" }; },
      async writeMemory() { written = true; return { success: true }; },
    }),
    logger: createLogger(),
    platform: { id: "c64u", features: [], limitedFeatures: [] },
  };
}

test("HARD03-036 write verify applies mask to the post-write comparison", async () => {
  const ok = await toolRegistry.invoke("c64_memory", { op: "write", address: "$D020", bytes: "01", verify: true, mask: "0F" }, maskedWriteCtx("$F1"));
  assert.equal(ok.isError, undefined);
  const bad = await toolRegistry.invoke("c64_memory", { op: "write", address: "$D020", bytes: "01", verify: true, mask: "0F" }, maskedWriteCtx("$F2"));
  assert.equal(bad.isError, true);
});
