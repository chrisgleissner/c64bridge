import assert from "node:assert/strict";
import test from "node:test";
import { KBD_SETTLE_JIFFIES, MAX_STOP_CYCLE, PAL_HZ, WAV_TOLERANCE_S, cpuHistoryChecks, highestRasterLine, jiffies, joyportDriven, joyportIdle, parseWav, runUntilJiffies, screenText, stopsAtFrameStart, wavHeaderOnly, wavNear, wavWellFormed } from "../scripts/hil/knowledge/viceLogic.mjs";

const wavFile = (samples, { fix = true } = {}) => {
  const b = Buffer.alloc(44 + samples * 2);
  b.write("RIFF", 0, "latin1"); b.writeUInt32LE(fix ? 36 + samples * 2 : 0, 4); b.write("WAVE", 8, "latin1"); b.write("fmt ", 12, "latin1");
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(48000, 24); b.writeUInt32LE(96000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36, "latin1"); b.writeUInt32LE(fix ? samples * 2 : 0, 40);
  return b;
};

test("a WAV file is judged by its header sizes and its length", () => {
  assert.deepEqual(parseWav(null), { error: "missing" });
  assert.deepEqual(parseWav(Buffer.alloc(20)), { error: "20 bytes" });
  const header = parseWav(wavFile(0));
  assert.ok(wavHeaderOnly(header) && wavWellFormed(header));
  const five = parseWav(wavFile(240000));
  assert.equal(five.seconds, 5);
  assert.ok(wavWellFormed(five) && !wavHeaderOnly(five));
  assert.ok(wavNear(five, 5) && wavNear(five, 5 + WAV_TOLERANCE_S - 0.001) && !wavNear(five, 5 + WAV_TOLERANCE_S + 0.001));
  assert.ok(!wavNear(header, 5));
  // a file that VICE did not close: the sizes in the header are still 0 although samples follow
  const open = parseWav(wavFile(240000, { fix: false }));
  assert.ok(!wavWellFormed(open) && !wavNear(open, 5));
  // truncated: the header promises more than the file holds
  const cut = wavFile(240000).subarray(0, 44 + 1000);
  assert.ok(!wavWellFormed(parseWav(cut)));
  const lying = wavFile(1000); lying.writeUInt32LE(4000, 40);
  assert.ok(!wavWellFormed(parseWav(lying)));
  assert.ok(!wavNear(parseWav(Buffer.concat([wavFile(0), Buffer.alloc(2)])), 0));
});

test("the WAV tolerance is the 32 ms sound buffer plus one PAL frame", () => {
  assert.equal(PAL_HZ, 985248);
  assert.ok(Math.abs(WAV_TOLERANCE_S - (0.032 + 0.019951)) < 1e-4);
});

test("a CPU stop belongs to the frame start only on line 0 within the longest instruction", () => {
  assert.equal(MAX_STOP_CYCLE, 8);
  assert.ok(stopsAtFrameStart([{ line: 0, cycle: 0 }, { line: 0, cycle: 8 }]));
  assert.ok(!stopsAtFrameStart([{ line: 0, cycle: 9 }]));
  assert.ok(!stopsAtFrameStart([{ line: 1, cycle: 0 }]));
  assert.ok(!stopsAtFrameStart([]));
});

test("raster lines and joyport lines are decoded from the program results", () => {
  assert.equal(highestRasterLine([0, 0, 55, 1]), 311);
  assert.equal(highestRasterLine([0, 0, 6, 1]), 262);
  assert.equal(highestRasterLine([0, 0, 200, 0]), 200);
  assert.deepEqual(joyportDriven({ dc00: 0xe2, dc01: 0xe1 }), { port1: 1, port2: 2 });
  assert.ok(joyportIdle({ dc00: 0xff, dc01: 0xff }, { dc00: 0xff, dc01: 0xff }));
  assert.ok(!joyportIdle({ dc00: 0xff, dc01: 0xff }, { dc00: 0xfe, dc01: 0xff }));
  assert.ok(!joyportIdle({ dc00: 0x7f, dc01: 0xff }, { dc00: 0x7f, dc01: 0xff }));
});

test("MON-141 gets a check only from a build without CPU history", () => {
  const withHistory = { type: 0x86, err: 0 };
  const missing = cpuHistoryChecks({ withHistory, noHistory: null });
  assert.equal(missing.length, 1);
  assert.ok(missing.every((c) => !c.ids.includes("MON-141")));
  const none = { first: 0x8f, second: 0x8f, shortBody: 0x8f, ping: 0 };
  const run = cpuHistoryChecks({ withHistory, noHistory: none });
  const mon = run.filter((c) => c.ids.includes("MON-141"));
  assert.equal(mon.length, 1);
  assert.ok(mon[0].ok);
  assert.ok(!cpuHistoryChecks({ withHistory, noHistory: { ...none, second: 0 } }).find((c) => c.ids.includes("MON-141")).ok);
  assert.ok(!cpuHistoryChecks({ withHistory: { type: 0x86, err: 0x8f }, noHistory: null })[0].ok);
});

test("the keyboard feed check waits for a stated jiffy count and reads the screen once", async () => {
  assert.equal(jiffies([0, 1, 2]), 258);
  assert.equal(KBD_SETTLE_JIFFIES, 180);
  let j = 0, steps = 0;
  const r = await runUntilJiffies({ step: async () => { j += 50; steps++; }, read: async () => [0, 0, j] });
  assert.deepEqual(r, { reached: true, jiffies: 200, rounds: 4 });
  assert.equal(steps, 4);
  const already = await runUntilJiffies({ step: async () => { throw new Error("must not step"); }, read: async () => [0, 1, 0] });
  assert.equal(already.rounds, 0);
  const stuck = await runUntilJiffies({ step: async () => {}, read: async () => [0, 0, 10], maxRounds: 3 });
  assert.deepEqual(stuck, { reached: false, jiffies: 10, rounds: 3 });
});

test("a screen dump shows letters and spaces", () => {
  const screen = Buffer.alloc(1000, 0x20);
  screen.set([8, 9], 0); screen.set([1, 2, 3], 40);
  assert.equal(screenText(screen), "HI\nABC");
});
