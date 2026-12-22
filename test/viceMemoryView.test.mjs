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
import { viceBankIds } from "../src/vice/memoryBanks.js";
import { ViceClient } from "../src/vice/viceClient.js";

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

/** How often the reads since `from` touched a timer or control register of the CIA at `page`; each one costs VICE a cycle of its interrupt flags. */
const ciaReads = (mock, page, from) => mock.memoryReads.slice(from).filter(([, , id]) => id !== RAM)
  .reduce((sum, [start, end]) => sum + Array.from({ length: 256 }, (_, i) => page + i).filter((a) => a >= start && a <= end && [4, 5, 6, 7, 14, 15].includes(a & 15)).length, 0);

test("[A:TOOL-975] reading the screen leaves the CIA timers alone, because VICE then loses interrupt flags of a running serial transfer", async () => {
  await withTools(async ({ mock, client }) => {
    put(mock, 0x0400, HELLO);
    const from = mock.memoryReads.length;
    assert.match((await client.readScreenDetailed()).text, /^HELLO/);
    assert.deepEqual([ciaReads(mock, 0xdc00, from), ciaReads(mock, 0xdd00, from)], [0, 0]);
  });
});

test("[A:TOOL-975] a memory block reads the registers of a CIA once and repeats them for the mirrors", async () => {
  await withBankedVice(async (_backend, mock) => {
    const client = new ViceClient();
    await client.connect(mock.port, "127.0.0.1");
    try {
      const cia = (page) => Array.from({ length: 16 }, (_, i) => i < 2 ? 0xff : (page >> 8) + i * 3 & 0xff);
      for (const page of [0xdc00, 0xdd00]) for (let mirror = 0; mirror < 256; mirror += 16) put(mock, page + mirror, cia(page), IO);
      put(mock, 0xde00, [0x77], IO);
      put(mock, 0xdc10, [0x42, 0x43]);
      const { io } = await viceBankIds(client);
      const reads = {
        "cpu view, 64 KB": [0, 0xffff, (a, b) => client.memGet(a, b), 0],
        "io bank": [0xd000, 0xdfff, (a, b) => client.memGetBank(a, b, io), IO],
        "only mirrors": [0xdc1d, 0xdc3f, (a, b) => client.memGetBank(a, b, io), IO],
        "end in the mirrors of CIA 2": [0xdc0e, 0xdd12, (a, b) => client.memGet(a, b), 0],
      };
      for (const [name, [start, end, read, id]] of Object.entries(reads)) {
        const from = mock.memoryReads.length;
        const bytes = await read(start, end);
        const expected = Buffer.from(bank(mock, start, end - start + 1, id));
        assert.ok(Buffer.from(bytes).equals(expected), `${name}: other bytes`);
        assert.ok(ciaReads(mock, 0xdc00, from) <= 6 && ciaReads(mock, 0xdd00, from) <= 6, `${name}: ${JSON.stringify(mock.memoryReads.slice(from))}`);
      }
      // Until the CPU runs or something is written, the registers cannot change.
      await client.memSet(0xdc05, Buffer.of(0x99), io);
      let from = mock.memoryReads.length;
      const [first, second] = await Promise.all([client.memGet(0xd000, 0xdfff), client.memGetBank(0xd000, 0xdfff, io)]);
      assert.deepEqual([first[0xc05], first[0xcf5], second[0xc05]], [0x99, 0x99, 0x99]);
      assert.deepEqual([ciaReads(mock, 0xdc00, from), ciaReads(mock, 0xdd00, from)], [6, 6]);
      from = mock.memoryReads.length;
      await client.exitMonitor();
      await client.memGetBank(0xd000, 0xdfff, io);
      assert.equal(ciaReads(mock, 0xdc00, from), 6, "read again after the CPU ran");
      // With I/O banked out the CPU sees RAM there, which has no mirrors.
      mock.poke(0x0001, 0x34, RAM);
      assert.deepEqual([...(await client.memGet(0xdc10, 0xdc11))], [0x42, 0x43]);
      assert.ok(Buffer.from(await client.memGet(0xdc02, 0xffff)).equals(Buffer.from(bank(mock, 0xdc02, 0x23fe, 0))), "RAM under I/O");
      assert.deepEqual([...(await client.memGetBank(0xdc10, 0xdc11, RAM))], [0x42, 0x43]);
    } finally {
      client.close();
    }
  });
});

test("[A:TOOL-975] of a running machine the timers and the control registers of a CIA are read apart, and the debugger reads neither", async () => {
  await withBankedVice(async (backend, mock) => {
    const values = Array.from({ length: 16 }, (_, i) => (i < 2 ? 0xff : 0x30 + i));
    for (let mirror = 0; mirror < 256; mirror += 16) put(mock, 0xdc00 + mirror, values, IO);
    const since = async (read) => {
      const [reads, commands] = [mock.memoryReads.length, mock.commands.length];
      const bytes = [...await read()];
      const relevant = mock.commands.slice(commands).map(([command]) => command).filter((command) => command === 1 || command === 0xaa);
      return { bytes, reads: mock.memoryReads.slice(reads).map(([start, end]) => [start, end]).filter(([start]) => start !== 1), commands: relevant };
    };
    // 0xAA lets the CPU run.
    const running = await since(() => backend.readMemory(0xdc00, 16));
    assert.deepEqual(running.bytes, values);
    assert.deepEqual(running.reads, [[0xdc00, 0xdc0d], [0xdc0e, 0xdc0f]]);
    assert.deepEqual(running.commands.slice(-4), [1, 0xaa, 1, 0xaa]);
    assert.deepEqual((await since(() => backend.readMemoryView("io", 0xdc00, 256))).reads, [[0xdc00, 0xdc0d], [0xdc0e, 0xdc0f]]);
    assert.deepEqual((await since(() => backend.readMemory(0xdc04, 4))).reads, [[0xdc04, 0xdc07]], "four registers are harmless");

    const client = new C64Client("http://127.0.0.1:1");
    client.facadePromise = Promise.resolve(backend);
    const { bytes, reads } = await since(() => client.viceInspect((monitor) => monitor.memGet(0xd000, 0xdfff)));
    assert.deepEqual(bytes.slice(0xc00, 0xc10), values.map((value, i) => ([4, 5, 6, 7, 14, 15].includes(i) ? 0 : value)));
    assert.ok(!reads.some(([start, end]) => start <= 0xdc07 && end >= 0xdc04), JSON.stringify(reads));
    // What a trace asks for by address is read.
    assert.deepEqual((await since(() => client.viceInspect((monitor) => monitor.memGet(0xdc04, 0xdc04)))).bytes, [values[4]]);

    // A stopped CPU stays where it is.
    await backend.pause();
    const stopped = await since(() => backend.readMemory(0xdc00, 16));
    assert.deepEqual([stopped.reads, stopped.commands.includes(0xaa)], [[[0xdc00, 0xdc0f]], false]);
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
    const save = { op: "save_memory", startAddress: "$E500", endAddress: "$E503", filePath: file, asPrg: false, overwrite: true };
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
    const romDump = await ok("c64_extract", { op: "memory_dump", address: "$E500", length: 4, outputPath: dump, format: "binary", overwrite: true });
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
