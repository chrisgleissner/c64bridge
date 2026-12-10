import test from "node:test";
import assert from "node:assert/strict";
import { REPS, basicSource, decodeBasicTiming, median, parseBasicTimingText } from "../scripts/hil/knowledge/cases/basic-loop-timing.mjs";

const doc = [
  "  - Measured on Ultimate 64 Elite, firmware 3.15a, 2026-12-10, PAL, at 1 MHz: one iteration takes 1.32 ms; a line predicts about 21 jiffies for 250 iterations, 1 to 2 jiffies less than measured (loop startup). <!-- A:SID-109 -->",
  "  - Measured on the same device: 237 to 238 jiffies for 3000 iterations, 40 to 41 for 500, 22 for 250 (T1/T2 = 5.9, T1/T3 = 10.8). <!-- A:SID-110 -->",
  "  - `NEXT` without the variable name takes 20 % less time than `NEXT I` (190 jiffies for 3000 iterations, 1.06 ms per iteration). <!-- A:SID-111 -->",
  "Values: one iteration takes 1.32 ms at 1 MHz. <!-- A:SID-109 -->",
].join("\n");

test("parseBasicTimingText reads ranges, single values, ratios and the standard from the served lines", () => {
  const p = parseBasicTimingText(doc);
  assert.deepEqual(p.ms, [1.32, 1.32]);
  assert.deepEqual(p.n3000, [237, 238]);
  assert.deepEqual(p.n500, [40, 41]);
  assert.deepEqual(p.n250, [22, 22]);
  assert.deepEqual(p.ratios, [5.9, 10.8]);
  assert.equal(p.predicted, 21);
  assert.deepEqual(p.less, [1, 2]);
  assert.equal(p.pct, 20);
  assert.deepEqual(p.next3000, [190, 190]);
  assert.equal(p.msNext, 1.06);
  assert.equal(p.standard, "PAL");
  assert.throws(() => parseBasicTimingText(doc.replace("T1/T2", "T1/T9")), /SID-110 ratios missing/);
});

test("decodeBasicTiming reads eight bytes per repetition, the jiffy total and the CIA 2 ticks (timers count down)", () => {
  const m = Buffer.alloc(0x100);
  for (let r = 0; r < REPS; r++) [237 + (r & 1), 40, 22, 190].forEach((v, k) => { m[r * 8 + 2 * k] = v; });
  m[0x80] = 0x8e; m[0x81] = 0x0d; // 3470 jiffies
  // 56,983,831 ticks: B counts 868 steps of 65536 below $FFFF, A 0x3a97 below $FFFF
  const t = 56983831, hi = Math.floor(t / 65536), lo = t % 65536;
  m.writeUInt16BE(0xffff - hi, 0x82); m.writeUInt16BE(0xffff - lo, 0x84);
  m[0xff] = 0xa5;
  const d = decodeBasicTiming(m);
  assert.equal(d.jiffies, 3470);
  assert.equal(d.ticks, t);
  assert.equal(d.done, true);
  assert.deepEqual(d.reps[1], { n3000: 238, n500: 40, n250: 22, next3000: 190 });
  assert.equal(median([3, 1, 2]), 2);
});

test("the BASIC program times the four loops of the text with I as its first variable", () => {
  const src = basicSource();
  assert.match(src, /^10 I=0:/);
  for (const loop of ["FOR I=1 TO 3000:NEXT I:", "FOR I=1 TO 500:NEXT I:", "FOR I=1 TO 250:NEXT I:", "FOR I=1 TO 3000:NEXT:"]) assert.ok(src.includes(loop), loop);
});
