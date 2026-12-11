import test from "node:test";
import assert from "node:assert/strict";
import { FILE_BYTES, cycleCountedLines, decodeLoad, loadFailures, loadProgram, parseLoadSpeeds } from "../scripts/hil/knowledge/cases/turbo-iec-load.mjs";
import { assemble } from "../scripts/hil/knowledge/device.mjs";

const text = [
  "- Cycle-counted 1 MHz code runs too fast under turbo. KERNAL `LOAD` from a 1541 (IEC) worked at 16 and 48 MHz (measured U64); test each fastloader. <!-- A:ULT-059 -->",
  "4. Fastloaders under turbo: KERNAL IEC LOAD worked at 16 and 48 MHz (measured U64). <!-- A:ULT-059 -->",
  "- Other line about KERNAL LOAD worked at 3 and 4 MHz. <!-- A:ULT-202 -->",
].join("\n");

test("parseLoadSpeeds reads the speeds of every ULT-059 LOAD sentence and ignores other IDs", () => {
  assert.deepEqual(parseLoadSpeeds(text), [[16, 48], [16, 48]]);
  assert.throws(() => parseLoadSpeeds("nothing"), /missing/);
  assert.equal(cycleCountedLines(text).length, 1);
});

const mem = (records, save = { carry: 0, st: 0 }) => {
  const m = Buffer.alloc(0x200);
  m[0xf1] = save.carry; m[0xf2] = save.st;
  records.forEach((r, k) => {
    const o = 0x100 + 16 * k;
    m[o] = r.carry; m[o + 1] = r.st; m.writeUInt16LE(r.end, o + 2); m[o + 4] = r.mismatches;
    const ticks = Math.round(328710 / r.ratio);
    m.writeUInt16BE(0xffff - Math.floor(ticks / 65536), o + 8); m.writeUInt16BE(0xffff - (ticks % 65536), o + 10);
  });
  return m;
};
const ok = (ratio) => ({ carry: 0, st: 0x40, end: 0x4000 + FILE_BYTES, mismatches: 0, ratio });

test("loadFailures accepts SAVE and LOAD at 1, 16 and 48 MHz and rejects a KERNAL error, a short load, wrong bytes, an untaken speed and a failed SAVE", () => {
  const speeds = [1, 16, 48];
  const good = decodeLoad(mem([ok(1), ok(16), ok(47)]), speeds);
  assert.deepEqual(loadFailures(good, speeds), []);
  assert.equal(good.loads[1].ratio, 16);
  assert.equal(loadFailures(decodeLoad(mem([ok(1), { ...ok(16), carry: 1 }, ok(47)]), speeds), speeds).length, 1);
  assert.equal(loadFailures(decodeLoad(mem([ok(1), ok(16), { ...ok(47), end: 0x4100 }]), speeds), speeds).length, 1);
  assert.equal(loadFailures(decodeLoad(mem([ok(1), ok(16), { ...ok(47), mismatches: 3 }]), speeds), speeds).length, 1);
  assert.equal(loadFailures(decodeLoad(mem([ok(1), ok(1), ok(47)]), speeds), speeds).length, 1);
  assert.equal(loadFailures(decodeLoad(mem([ok(1), ok(16), ok(47)], { carry: 1, st: 0 }), speeds), speeds).length, 1);
});

test("the load program assembles for the three speed indices", async () => {
  assert.ok((await assemble(loadProgram([0, 10, 15]))).prg.length > 300);
});
