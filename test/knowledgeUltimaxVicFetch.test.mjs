import test from "node:test";
import assert from "node:assert/strict";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { CODE_SRC, GLYPH_A, cartridge, fetchFailures } from "../scripts/hil/knowledge/cases/ultimax-vic-fetch.mjs";

const rows = (bits) => bits.map((b) => Array.from({ length: 8 }, (_, i) => (b >> (7 - i)) & 1));

test("cartridge: Ultimax lines, one 8 KB chip at $E000, vectors and pattern", async () => {
  const { prg } = await assemble(CODE_SRC);
  const crt = cartridge(prg.subarray(2));
  assert.equal(crt.subarray(0, 16).toString("latin1"), "C64 CARTRIDGE   ");
  assert.equal(crt[0x18], 1);
  assert.equal(crt[0x19], 0);
  assert.equal(crt.length, 0x40 + 0x10 + 0x2000);
  assert.equal(crt.readUInt16LE(0x50 + 0x1ffc), 0xe000);
  assert.deepEqual([...crt.subarray(0x50 + 0x1008, 0x50 + 0x1010)], new Array(8).fill(0xff));
});

test("fetchFailures: the cartridge and RAM patterns, and not the character ROM glyph", () => {
  const ok = { romh: rows(new Array(8).fill(0xff)), ram: rows(new Array(8).fill(0xf0)), rom1000: rows(new Array(8).fill(0)) };
  assert.deepEqual(fetchFailures(ok), []);
  assert.equal(fetchFailures({ ...ok, romh: ok.ram }).length, 1);
  assert.equal(fetchFailures({ ...ok, rom1000: rows(GLYPH_A) }).length, 1);
});
