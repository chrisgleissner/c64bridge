// Which memory a VICE access means: a loaded program goes to RAM, the screen is what the VIC-II displays, registers are the
// chips, and the memory tools read what the CPU reads. The mock's `banked` option keeps RAM, I/O and ROM apart.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { C64Client } from "../src/c64Client.js";
import { getPlatformStatus } from "../src/platform.js";
import { readScreenThroughFacade } from "../src/monitor/screenRead.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { ViceBackend } from "../src/device.js";
import { MOCK_ROM_BYTE, startViceMockServer } from "../src/vice/mockServer.js";
import { setPlatform } from "../src/platform.js";

const originalPlatform = getPlatformStatus().id;
test.before(() => setPlatform("vice"));
test.after(() => setPlatform(originalPlatform));
const RAM = 1, IO = 3;
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const hex = (values) => Buffer.from(values).toString("hex").toUpperCase();

/** Runs `fn(backend, mock)` against the banked mock; the backend manages no process. */
async function withBankedVice(fn) {
  const mock = await startViceMockServer({ banked: true });
  const backend = new ViceBackend({ host: "127.0.0.1", port: mock.port });
  backend.manageProcess = false;
  try {
    return await fn(backend, mock);
  } finally {
    await ViceBackend.endAllSessions();
    await mock.stop();
  }
}

const bank = (mock, address, length, id) => Array.from({ length }, (_, i) => mock.peek(address + i, id));

/** $CFFE-$E001: one contiguous file whose middle lies under the I/O registers. */
const underIo = Uint8Array.from([0xfe, 0xcf, 0xea, 0xea, ...new Array(0x1000).fill(0x5a), 0xa5, 0xa5]);

for (const [name, load] of [["runPrg", (b) => b.runPrg(underIo)], ["loadPrg", (b) => b.loadPrg(underIo)]]) {
  test(`${name} puts bytes for $D000-$DFFF into RAM and leaves the chip registers alone`, async () => {
    await withBankedVice(async (backend, mock) => {
      const registers = bank(mock, 0xd000, 0x1000, IO);
      assert.equal((await load(backend)).success, true);
      assert.ok(bank(mock, 0xd000, 0x1000, RAM).every((value) => value === 0x5a), "the RAM under I/O holds the program");
      assert.deepEqual(bank(mock, 0xe000, 2, RAM), [0xa5, 0xa5]);
      assert.equal(hex(bank(mock, 0xd000, 0x1000, IO)), hex(registers));
    });
  });
}

test("a memory write to $D020 still reaches the register, as on an Ultimate", async () => {
  await withBankedVice(async (backend, mock) => {
    await backend.writeMemory(0xd020, Uint8Array.of(2));
    assert.deepEqual([mock.peek(0xd020, IO), mock.peek(0xd020, RAM)], [2, 0]);
    assert.equal((await backend.readMemory(0xe000, 1))[0], MOCK_ROM_BYTE);
  });
});

/** Like withBankedVice, with a client and `call(tool, args)`, which returns the tool result. */
async function withTools(fn) {
  await withBankedVice(async (backend, mock) => {
    const client = new C64Client("http://127.0.0.1:1");
    client.facadePromise = Promise.resolve(backend);
    client.activeType = "vice";
    const ctx = { client, logger, platform: getPlatformStatus() };
    await fn({ mock, backend, client, ctx, call: (name, args) => toolRegistry.invoke(name, args, ctx) });
  });
}
const put = (mock, address, values, id = RAM) => values.forEach((value, i) => mock.poke(address + i, value, id));
const HELLO = [8, 5, 12, 12, 15];

test("[A:TOOL-760b] the text screen is read from the RAM below BASIC and KERNAL ROM", async () => {
  await withTools(async ({ mock, client, ctx, backend }) => {
    for (const [dd00, d018, address] of [[0x95, 0x84, 0xa000], [0x94, 0x94, 0xe400]]) {
      put(mock, address, [...HELLO, ...new Array(995).fill(0x20)]);
      mock.poke(0xdd00, dd00, IO);
      mock.poke(0xd018, d018, IO);
      const screen = await client.readScreenDetailed();
      assert.equal(screen.baseAddress, address);
      assert.match(screen.text, /^HELLO/);
      assert.match(await readScreenThroughFacade(ctx, backend), /^HELLO/);
    }
  });
});

test("screen and display state use the registers while the program has banked I/O out", async () => {
  await withTools(async ({ mock, client, call }) => {
    put(mock, 0x0400, HELLO);
    put(mock, 0xd011, [0x3b, 0, 0, 0, 0, 0x18, 0, 0x18], IO);
    put(mock, 0xd020, [6, 7], IO);
    mock.poke(0xdd00, 0x97, IO);
    mock.poke(0x0001, 0x34, RAM);
    const state = (await call("c64_graphics", { op: "get_display_state" })).structuredContent.data;
    assert.equal(state.mode, "multicolor_bitmap", JSON.stringify(state));
    assert.deepEqual([mock.peek(0xd020, 0), mock.peek(0xd020, IO)], [0, 6]);
    assert.match(JSON.stringify(state), /"bank":0/);
    assert.equal((await client.readScreenDetailed()).baseAddress, 0x0400);
  });
});

test("a verified write under ROM succeeds, because the bytes are in the RAM below it", async () => {
  await withTools(async ({ mock, call }) => {
    for (const address of [0xa400, 0xe500]) {
      const text = `$${address.toString(16)}`;
      const written = await call("c64_memory", { op: "write", address: text, bytes: "$AABBCCDD", verify: true });
      assert.ok(!written.isError, JSON.stringify(written.content));
      assert.deepEqual(bank(mock, address, 4, RAM), [0xaa, 0xbb, 0xcc, 0xdd]);
      const again = await call("c64_memory", { op: "write", address: text, bytes: "$01", expected: "$AA" });
      assert.ok(!again.isError, JSON.stringify(again.content));
    }
    const register = await call("c64_memory", { op: "write", address: "$d020", bytes: "$05", verify: true });
    assert.ok(!register.isError, "a register is read back as a register");
  });
});

test("range operations read the RAM below ROM with bank ram, and say so when they return ROM", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-memory-view-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await withTools(async ({ mock, call }) => {
    const data = [0x11, 0x22, 0x33, 0x44];
    put(mock, 0xe500, data);
    const ok = async (name, args) => {
      const result = await call(name, args);
      assert.ok(!result.isError, `${args.op}: ${JSON.stringify(result.content)}`);
      return result;
    };
    const file = path.join(dir, "ram.bin");
    const save = { op: "save_memory", startAddress: "$E500", endAddress: "$E503", filePath: file, asPrg: false };
    await ok("c64_memory", { ...save, bank: "ram" });
    assert.deepEqual([...fs.readFileSync(file)], data);
    const rom = await ok("c64_memory", save);
    assert.deepEqual([...fs.readFileSync(file)], new Array(4).fill(MOCK_ROM_BYTE));
    assert.match(rom.content[0].text, /KERNAL ROM \(\$E000-\$FFFF\).*bank: "ram"/);

    await ok("c64_memory", { op: "copy_memory", source: "$E500", dest: "$4000", length: 4, bank: "ram" });
    assert.deepEqual(bank(mock, 0x4000, 4, RAM), data);
    const found = await ok("c64_memory", { op: "search_memory", startAddress: "$E000", endAddress: "$FFFF", pattern: "22 33", bank: "ram" });
    assert.deepEqual(found.structuredContent.data.matches, ["$E501"]);
    const same = await ok("c64_memory", { op: "compare_memory", address1: "$E500", address2: "$4000", length: 4, bank: "ram" });
    assert.equal(same.structuredContent.data.identical, true);
    const code = await ok("c64_memory", { op: "disassemble", address: "$E500", length: 2, bank: "ram" });
    assert.match(code.content[0].text, /11 22/);

    const dump = path.join(dir, "dump.bin");
    await ok("c64_extract", { op: "memory_dump", address: "$E500", length: 4, outputPath: dump, format: "binary", bank: "ram" });
    assert.deepEqual([...fs.readFileSync(dump)], data);
    const romDump = await ok("c64_extract", { op: "memory_dump", address: "$E500", length: 4, outputPath: dump, format: "binary" });
    assert.match(JSON.stringify(romDump.structuredContent), /KERNAL ROM/);

    mock.poke(0x0001, 0x35, RAM); // KERNAL and BASIC banked out: the CPU reads the RAM, so there is nothing to note
    assert.ok(!/ROM/.test((await ok("c64_memory", save)).content[0].text));
    assert.deepEqual([...fs.readFileSync(file)], data);
    const unknown = await call("c64_memory", { ...save, bank: "nope" });
    assert.match(JSON.stringify(unknown), /Unknown VICE memory bank/);
  });
});

test("sprites and character sets are extracted from the RAM that the VIC-II displays", async () => {
  await withTools(async ({ mock, call }) => {
    put(mock, 0xe000, new Array(63).fill(0xff));
    const sprites = await call("c64_extract", { op: "sprites", address: "$E000", length: 64 });
    const text = JSON.stringify(sprites.structuredContent ?? sprites);
    assert.match(text, /\$?E000/, text.slice(0, 400));
    assert.ok(!sprites.isError);
  });
});
