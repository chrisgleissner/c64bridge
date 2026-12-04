// render_sprite (C64Client.displaySprite) against the behaviour described in data/graphics/sprite-charset-best-practices.md ("Using render_sprite").
// The facade is a RAM model; expected addresses and register values are worked out by hand from the VIC-II addressing rules
// (bank base + offset, pointer = (address & $3FFF) / 64, sprite n uses the register pair $D000 + 2n), not taken from the implementation.
import assert from "#test/assert";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { C64Client } from "../../src/c64Client.js";

function setup({ dd00 = 0x03, d011 = 0x1b, d018 = 0x15, d010 = 0, d015 = 0, d01c = 0 } = {}) {
  const client = new C64Client("http://127.0.0.1:1");
  const reads = [];
  const writes = [];
  const vic = new Uint8Array(13);
  vic[0x00] = d010; vic[0x01] = d011; vic[0x05] = d015; vic[0x08] = d018; vic[0x0c] = d01c; // offsets from $D010: $D011, $D015, $D018, $D01C
  client.facadePromise = Promise.resolve({
    async readMemory(address, length) {
      reads.push([address, length]);
      if (address === 0xdd00) return Uint8Array.of(dd00);
      if (address === 0xd010) return vic.slice(0, length);
      return new Uint8Array(length);
    },
    async writeMemory(address, bytes) { writes.push({ address, bytes: Array.from(bytes) }); },
  });
  return { client, reads, writes };
}
const at = (writes, address) => writes.find((w) => w.address === address)?.bytes;

knowledgeTest(["TOOL-891"], "render_sprite takes exactly 63 sprite bytes and writes a 64-byte block padded with a zero byte", async () => {
  const { client, writes } = setup();
  const bytes = Uint8Array.from({ length: 63 }, (_, i) => i + 1);
  const ok = await client.displaySprite({ spriteBytes: bytes, spriteIndex: 0 });
  assert.equal(ok.success, true);
  const block = at(writes, 0x2000);
  assert.equal(block.length, 64);
  assert.deepEqual(block.slice(0, 63), Array.from(bytes));
  assert.equal(block[63], 0);
  for (const n of [62, 64]) {
    const bad = await setup().client.displaySprite({ spriteBytes: new Uint8Array(n), spriteIndex: 0 });
    assert.equal(bad.success, false, `${n} bytes are refused`);
  }
});

knowledgeTest(["TOOL-892"], "render_sprite reads $DD00 and $D010-$D01C, defaults to bank base + $2000 + 64 x index, falls back to $3000 then $0800, honours dataAddress and writes the pointer at screen + $03F8 + index", async () => {
  // Default: bank 0, screen $0400, charset ROM image at $1000: sprite 0 at $2000 (pointer $80), sprite 3 at $20C0 (pointer $83) with the pointer at $07FB.
  const a = setup();
  await a.client.displaySprite({ spriteBytes: new Uint8Array(63), spriteIndex: 3 });
  assert.deepEqual(a.reads, [[0xdd00, 1], [0xd010, 13]], "$DD00 and $D010-$D01C ($D018 is the ninth byte) in two reads");
  assert.equal(at(a.writes, 0x20c0)?.length, 64);
  assert.deepEqual(at(a.writes, 0x07fb), [0x83]);
  // Bank 1 ($DD00 = 2): bank base $4000, screen $4400 with D018 $15, sprite 0 at $6000, pointer $80 at $47F8.
  const b = setup({ dd00: 0x02 });
  await b.client.displaySprite({ spriteBytes: new Uint8Array(63), spriteIndex: 0 });
  assert.equal(at(b.writes, 0x6000)?.length, 64);
  assert.deepEqual(at(b.writes, 0x47f8), [0x80]);
  // Charset at $2000-$27FF (D018 = $18): sprite 0 moves to $3000, pointer $C0.
  const c = setup({ d018: 0x18 });
  await c.client.displaySprite({ spriteBytes: new Uint8Array(63), spriteIndex: 0 });
  assert.equal(at(c.writes, 0x3000)?.length, 64);
  assert.deepEqual(at(c.writes, 0x07f8), [0xc0]);
  // Hires bitmap at $2000-$3FFF (D011 bit 5, D018 bit 3): both $2000 and $3000 are taken, so $0800 is used, pointer $20.
  const d = setup({ d011: 0x3b, d018: 0x18 });
  await d.client.displaySprite({ spriteBytes: new Uint8Array(63), spriteIndex: 0 });
  assert.equal(at(d.writes, 0x0800)?.length, 64);
  assert.deepEqual(at(d.writes, 0x07f8), [0x20]);
  // Screen at $0800 with the bitmap: all three candidates overlap screen or bitmap, so the call fails.
  const e = setup({ d011: 0x3b, d018: 0x28 });
  const failed = await e.client.displaySprite({ spriteBytes: new Uint8Array(63), spriteIndex: 0 });
  assert.equal(failed.success, false);
  assert.match(JSON.stringify(failed.details), /No free sprite block/);
  assert.equal(e.writes.length, 0, "nothing is written when no block is free");
  // dataAddress overrides the default: $2040 gives pointer $81.
  const f = setup();
  await f.client.displaySprite({ spriteBytes: new Uint8Array(63), spriteIndex: 0, dataAddress: 0x2040 });
  assert.equal(at(f.writes, 0x2040)?.length, 64);
  assert.deepEqual(at(f.writes, 0x07f8), [0x81]);
});

knowledgeTest(["TOOL-893", "TOOL-894"], "render_sprite sets X, Y, X MSB, enable, multicolour and colour registers and returns the addresses and register values", async () => {
  // Sprite 2, X = 300 (MSB set, low byte $2C), Y = 100, colour 7, multicolour; other sprites already enabled keep their bits.
  const { client, writes } = setup({ d010: 0x01, d015: 0x01, d01c: 0x01 });
  const result = await client.displaySprite({ spriteBytes: new Uint8Array(63), spriteIndex: 2, x: 300, y: 100, color: 7, multicolour: true });
  assert.equal(result.success, true);
  assert.deepEqual(at(writes, 0xd004), [0x2c, 100], "X and Y of sprite 2 at $D004/$D005");
  assert.deepEqual(at(writes, 0xd010), [0x05], "X MSB of sprite 2 added to the existing bit 0");
  assert.deepEqual(at(writes, 0xd015), [0x05], "enable bit 2 added");
  assert.deepEqual(at(writes, 0xd01c), [0x05], "multicolour bit 2 added");
  assert.deepEqual(at(writes, 0xd029), [7], "colour at $D027 + 2");
  // X below 256 clears the MSB and a hires sprite clears the multicolour bit
  const low = setup({ d010: 0x04, d015: 0x00, d01c: 0x04 });
  await low.client.displaySprite({ spriteBytes: new Uint8Array(63), spriteIndex: 2, x: 24, y: 50, color: 1, multicolour: false });
  assert.deepEqual(at(low.writes, 0xd010), [0x00]);
  assert.deepEqual(at(low.writes, 0xd01c), [0x00]);
  assert.deepEqual(at(low.writes, 0xd004), [24, 50]);
  // Metadata for follow-up operations
  const d = result.details;
  const addr = (v) => parseInt(String(v).replace(/^\$/, ""), 16);
  assert.equal(addr(d.spriteAddress), 0x2080);
  assert.equal(addr(d.screenAddress), 0x0400);
  assert.equal(addr(d.pointerAddress), 0x07fa);
  assert.equal(d.pointerValue, 0x82);
  assert.equal(d.index, 2);
  assert.equal(d.x, 300);
  assert.equal(d.y, 100);
  assert.equal(d.color, 7);
  assert.equal(d.multicolour, true);
  assert.deepEqual(d.registers, { dd00: 3, d011: 0x1b, d018: 0x15, d010: 0x05, d015: 0x05, d01c: 0x05 });
});
