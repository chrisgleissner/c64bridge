import test from "#test/runner";
import assert from "#test/assert";
import { C64Client } from "../src/c64Client.js";
import { screenCodesToAscii } from "../src/petscii.js";
import { startMockC64Server } from "../scripts/mockC64Server.mjs";
import { withMocks } from "./helpers/gd2Mocks.mjs";

// Screen codes 1, 2, 0x41, 0x42 then a space: "AB" + graphics in the upper-case set, "abAB" in the lower-case set.
const CODES = [0x01, 0x02, 0x41, 0x42];

test("screenCodesToAscii shows letters with the right case in each character set", () => {
  const bytes = Uint8Array.from([...CODES, 0x20]);
  assert.equal(screenCodesToAscii(bytes, { columns: 40, rows: 25 }).slice(0, 2), "AB");
  assert.equal(screenCodesToAscii(bytes, { columns: 40, rows: 25, charset: "lower" }), "abAB");
  // Reverse-video letters show the same letter.
  assert.equal(screenCodesToAscii(Uint8Array.of(0x81, 0xc1), { charset: "lower" }), "aA");
});

test("readScreen follows the VIC bank, screen base and character set", async (t) => {
  const mock = await startMockC64Server();
  t.after(async () => { await mock.close(); });
  const client = new C64Client(mock.baseUrl);
  const memory = mock.state.memory;

  // Default state: $0400, upper-case set. $D018=$14 and $DD00 bank 0.
  memory[0xd018] = 0x14;
  memory[0xdd00] = 0x03;
  let detailed = await client.readScreenDetailed();
  assert.equal(detailed.baseAddress, 0x0400);
  assert.equal(detailed.charset, "upper");
  assert.ok(detailed.text.includes("READY."));

  // Lower-case set ($D018 bit 1), same screen: "READY." is stored as upper-case-set screen codes 18,5,1,4,25.
  memory[0xd018] = 0x16;
  detailed = await client.readScreenDetailed();
  assert.equal(detailed.charset, "lower");
  assert.ok(detailed.text.includes("ready."), detailed.text);

  // Screen moved to $0800 in bank 0 ($D018 high nibble 2) holding "abAB" as lower-case-set codes.
  memory.fill(0x20, 0x0800, 0x0800 + 1000);
  memory.set(CODES, 0x0800);
  memory[0xd018] = 0x26;
  assert.equal(await client.readScreen(), "abAB");

  // VIC bank 1 ($DD00 bits 0-1 = %10): base $4000 + $0400 * 1.
  memory.fill(0x20, 0x4400, 0x4400 + 1000);
  memory.set(CODES, 0x4400);
  memory[0xdd00] = 0x02;
  memory[0xd018] = 0x16 | 0x10;
  detailed = await client.readScreenDetailed();
  assert.equal(detailed.baseAddress, 0x4400);
  assert.equal(detailed.text, "abAB");
});

test("readScreen falls back to $0400 when the VIC registers read as zero", async (t) => {
  const mock = await startMockC64Server();
  t.after(async () => { await mock.close(); });
  const client = new C64Client(mock.baseUrl);
  mock.state.memory[0xd018] = 0;
  mock.state.memory[0xdd00] = 0;
  const detailed = await client.readScreenDetailed();
  assert.equal(detailed.baseAddress, 0x0400);
  assert.equal(detailed.charset, "upper");
});

test("read_screen reports the screen base and character set", async () => {
  const { memoryModule } = await import("../src/tools/memory.js");
  const ctx = {
    client: {
      async readScreen() { return "X"; },
      async readScreenDetailed() { return { text: "abAB", baseAddress: 0x0800, charset: "lower" }; },
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const res = await memoryModule.invoke("read_screen", {}, ctx);
  assert.equal(res.metadata.screen, "abAB");
  assert.equal(res.metadata.screenBase, "$0800");
  assert.equal(res.metadata.charset, "lower");
});

test("[A:TOOL-733b] a screen read names reverse video and a bitmap", async (t) => {
  const mock = await startMockC64Server();
  t.after(async () => { await mock.close(); });
  const client = new C64Client(mock.baseUrl);
  const { memory } = mock.state;
  memory.fill(0x20, 0x0400, 0x0400 + 1000);
  memory[0xd018] = 0x14;
  memory[0xdd00] = 0x03;
  memory[0xd011] = 0x1b;
  assert.equal("reverse" in await client.readScreenDetailed(), false);
  memory.fill(0x81, 0x0400 + 4 * 40, 0x0400 + 4 * 40 + 22); // row 4, columns 0-21
  memory[0x0400 + 40 + 39] = 0x82; // the end of row 1 and the start of row 2 are two runs
  memory[0x0400 + 80] = 0x82;
  memory[0x0400 + 200] = 0xa0; // the cursor
  assert.equal((await client.readScreenDetailed()).reverse, "1:39, 2:0, 4:0-21");
  assert.equal(await client.showsBitmap(), false);
  for (let row = 5; row < 25; row += 1) for (let column = 0; column < 4; column += 2) memory[0x0400 + row * 40 + column] = 0x81;
  assert.match((await client.readScreenDetailed()).reverse, /, and 13 more$/);

  memory[0xd011] = 0x5b; // extended colour mode: bits 6-7 choose the background
  assert.equal("reverse" in await client.readScreenDetailed(), false);
  memory[0xd011] = 0x3b;
  const { bitmap, reverse } = await client.readScreenDetailed();
  assert.deepEqual([bitmap, reverse], [true, undefined]);
  assert.equal(await client.showsBitmap(), true);
});

test("[A:TOOL-733b] read_screen and wait_for_screen_text say when the text is not visible", async () => {
  const { memoryModule } = await import("../src/tools/memory.js");
  const { tools } = await import("../src/tools/meta/screen.js");
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const client = (detail, bitmap) => ({
    async readScreen() { return "READY."; }, async readScreenDetailed() { return { text: "READY.", baseAddress: 0x0400, charset: "upper", ...detail }; }, showsBitmap: bitmap,
  });
  const read = async (detail) => (await memoryModule.invoke("read_screen", {}, { client: client(detail), logger })).metadata;
  assert.match((await read({ bitmap: true })).mode, /bitmap.*not visible/);
  assert.equal((await read({ reverse: "4:0-21" })).reverse, "4:0-21");
  const wait = async (bitmap) => (await tools[0].execute({ pattern: "READY" }, { client: client({}, bitmap), logger })).structuredContent.data;
  assert.match((await wait(async () => true)).warnings[0], /bitmap.*not visible/);
  assert.equal((await wait(async () => false)).warnings, undefined);
  assert.equal((await wait(async () => { throw new Error("no answer"); })).matched, true);
});

test("a screen read on VICE takes $D011 from the I/O bank in the same stop", async () => {
  await withMocks("vice", async (client) => {
    await client.writeMemory("$0400", `$${"81".repeat(3)}${"20".repeat(37)}`);
    await client.writeMemory("$D011", "$1B");
    assert.equal((await client.readScreenDetailed()).reverse?.split(", ")[0], "0:0-2");
    await client.writeMemory("$D011", "$3B");
    assert.equal((await client.readScreenDetailed()).bitmap, true);
    assert.equal(await client.showsBitmap(), true);
  });
});
