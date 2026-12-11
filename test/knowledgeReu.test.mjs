import test from "#test/runner";
import assert from "#test/assert";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { viceArgsFor } from "../scripts/hil/knowledge/run.mjs";
import { UCI_ROUTINE } from "../scripts/hil/knowledge/uci-asm.mjs";
import regCase, { judge, judgeUciWindow } from "../scripts/hil/knowledge/cases/reu-registers.mjs";
import { LEN, P, Q, registersProgram, S, uciWindowProgram } from "../scripts/hil/knowledge/reuRegisters.mjs";
import timingCase, { judgeRun } from "../scripts/hil/knowledge/cases/reu-timing.mjs";
import { CAL, CAL_CYCLES, COMMANDS, costs, decodeTiming, experiments, SLOT, timingProgram } from "../scripts/hil/knowledge/reuTiming.mjs";
import cartsCase, { geoExpected, judgeGeo } from "../scripts/hil/knowledge/cases/reu-carts.mjs";
import { crtImage, geoProgram, GEO_ALT, GEO_LOCATIONS, readbackHeld, readbackPrg, readbackRom } from "../scripts/hil/knowledge/reuCarts.mjs";
import { POLL_CYCLES, countOf, fileBytes, loadReu, modFile, textOf, TMO_START } from "../scripts/hil/knowledge/reuLoading.mjs";
import { decodeRegisters } from "../scripts/hil/knowledge/reuProgram.mjs";

const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;
const opts = { skip: skipOnBun };

// ---- reu-registers --------------------------------------------------------------------------------------------------------
/** The registers a snapshot of $DF00-$DF0A shows: status, command, C64 address, REU address, length. */
const regs = ({ status = 0x50, c64, reu, len }) => [status, 0x10, c64 & 255, c64 >> 8, reu & 255, (reu >> 8) & 255, 0xf8 | (reu >> 16), len & 255, len >> 8, 0x1f, 0x3f];
/** Memory image of a run, built from the documented behaviour (reu.md): Ultimate values, or VICE values for the verify. */
function image(vice = false) {
  const m = Buffer.alloc(LEN);
  const put = (a, bytes) => Buffer.from(bytes).copy(m, a - 0xc000);
  put(S.stash, regs({ c64: 0xc410, reu: 0x010010, len: 1 }));
  put(S.autoload, regs({ c64: 0xc400, reu: 0x010000, len: 16 }));
  put(S.len0, regs({ c64: 0xc400, reu: 0x030000, len: 1 }));
  put(S.len0Back, [Q[0], Q[0], 0xee]);
  put(S.fixC64, regs({ c64: S.fixC64Data, reu: 0x010010, len: 1 }));
  put(S.fixC64Data, [Q[15]]);
  put(S.fixReu, regs({ c64: S.fixReuData + 16, reu: 0x010000, len: 1 }));
  put(S.fixReuData, Array(16).fill(Q[0]));
  put(S.autoloadBack, Q);
  put(S.swapC64, Q);
  put(S.swapReu, P);
  put(S.verify, regs({ status: 0x10, c64: vice ? 0xc676 : 0xc675, reu: vice ? 0x010206 : 0x010205, len: vice ? 10 : 11 }));
  m[S.fault1 - 0xc000] = 0x30;
  m[S.fault2 - 0xc000] = 0x10;
  m[S.stale1 - 0xc000] = 0x70;
  m[S.stale2 - 0xc000] = 0x10;
  m[S.irqCount - 0xc000] = 1;
  m[S.irqStatus - 0xc000] = 0xd0;
  m[S.ffBefore - 0xc000] = 0x10;
  m[S.ffAfter - 0xc000] = 0x50;
  put(S.ffData, P);
  put(S.io, [0xf2, 0xf5, 7, 9, 0xf2, 0xf5]);
  put(S.wrap, [0xc6, 0xc7, 0xa0, 0xa1, 0xa2, 0xa3]);
  put(S.idle, Array(10).fill(0xff));
  put(S.idleAfterWrite, Array(10).fill(0xff));
  m[S.statusAfterWrite - 0xc000] = 0x50;
  put(S.df06, [0xf8, 0xfb, 0xff]);
  return m;
}
const failed = (r) => r.checks.filter((c) => !c.ok).flatMap((c) => c.ids);
const mutate = (fn, vice = false) => { const m = image(vice); fn(m, (a, bytes) => Buffer.from(bytes).copy(m, a - 0xc000)); return judge(m, vice ? "vice" : "u64"); };

test("reu-registers: the documented behaviour passes every check, on an Ultimate and on VICE", opts, () => {
  assert.deepEqual(failed(judge(image(), "u64")), []);
  assert.deepEqual(failed(judge(image(true), "vice")), []);
  assert.ok(judge(image(), "u64").checks.length >= 17);
});

test("reu-registers: each wrong register behaviour fails the check of its ID", opts, () => {
  assert.ok(failed(mutate((m, put) => put(S.stash, regs({ c64: 0xc400, reu: 0x010000, len: 16 })))).includes("REU-032"), "address registers not advancing");
  assert.ok(failed(mutate((m, put) => put(S.stash, regs({ c64: 0xc410, reu: 0x010010, len: 0 })))).includes("REU-041"), "length not 1");
  assert.ok(failed(mutate((m, put) => put(S.autoload, regs({ c64: 0xc410, reu: 0x010010, len: 1 })))).includes("REU-042"), "autoload not restored");
  assert.ok(failed(mutate((m, put) => put(S.autoloadBack, P))).includes("REU-042"), "second transfer not repeated");
  assert.ok(failed(mutate((m, put) => put(S.len0, regs({ c64: 0xc400, reu: 0x020001, len: 1 })))).includes("REU-034"), "length 0 moved one byte");
  assert.ok(failed(mutate((m, put) => put(S.len0Back, [Q[0], Q[0], Q[0]]))).includes("REU-034"), "length 0 moved more than 65536");
  assert.ok(failed(mutate((m, put) => put(S.verify, regs({ c64: 0xc675, reu: 0x010205, len: 10 })))).includes("REU-034"), "remaining count of an Ultimate must be 11");
  assert.ok(failed(mutate((m, put) => put(S.verify, regs({ c64: 0xc675, reu: 0x010205, len: 11 })), true)).includes("REU-034"), "remaining count of VICE must be 10");
  assert.ok(failed(mutate((m, put) => put(S.fixC64Data, [Q[0], 1]))).includes("REU-049"), "fixed C64 address advanced");
  assert.ok(failed(mutate((m, put) => put(S.fixReuData, [...Array(15).fill(Q[0]), Q[15]]))).includes("REU-050"), "fixed REU address advanced");
  assert.ok(failed(mutate((m, put) => put(S.swapC64, P))).includes("REU-043"), "swap that copies");
  assert.ok(failed(mutate((m) => { m[S.fault2 - 0xc000] = 0x30; })).includes("REU-047"), "FAULT not cleared by the read");
  assert.ok(failed(mutate((m) => { m[S.irqCount - 0xc000] = 7; })).includes("REU-153"), "IRQ not cleared by the read");
  assert.ok(failed(mutate((m) => { m[S.ffBefore - 0xc000] = 0x50; })).includes("REU-081"), "command ran without $FF00");
  assert.ok(failed(mutate((m, put) => put(S.io, [0xf0, 0xf0, 7, 9, 0xf0, 0xf0]))).includes("REU-081"), "transfer did not reach the VIC");
  assert.ok(failed(mutate((m, put) => put(S.wrap, [0, 0, 0xa0, 0xa1, 0xa2, 0xa3]))).includes("REU-048"), "no wrap");
  assert.ok(failed(mutate((m, put) => put(S.idle, [0xff, 0xff, 0xdf, ...Array(7).fill(0xff)]))).includes("REU-055"), "an idle register not $FF");
  assert.ok(failed(mutate((m, put) => put(S.idleAfterWrite, [0x55, ...Array(9).fill(0xff)]))).includes("REU-056"), "a write changed an idle register");
  assert.ok(failed(mutate((m, put) => put(S.df06, [0x00, 0x03, 0xff]))).includes("REU-094"), "$DF06 bits 7-3 not 1");
  assert.ok(failed(mutate((m) => { m[S.ffAfter - 0xc000] = 0x10; })).includes("REU-081"), "no END OF BLOCK after the $FF00 write");
  assert.ok(failed(mutate((m) => { m[S.statusAfterWrite - 0xc000] = 0x00; })).includes("REU-056"), "flags of the last transfer lost by a write to $DF00");
  assert.ok(failed(mutate((m) => { m[S.statusAfterWrite - 0xc000] = 0x60; })).includes("REU-056"), "a write set a FAULT flag (bits 7-5 must be $40)");
  assert.ok(failed(mutate((m) => { m[S.irqStatus - 0xc000] = 0x40; })).includes("REU-153"), "IRQ pending bit missing in the handler");
  assert.ok(failed(mutate((m) => { m[S.irqStatus - 0xc000] = 0x80; })).includes("REU-153"), "END OF BLOCK missing in the handler");
});

test("reu-registers: the $DF18-$DF1F window fails when one address answers $FF in all 32 reads, and is inconclusive on a floating-high bus", opts, () => {
  const mem = (ff, control) => { const m = Buffer.alloc(0x20); m.set(ff, 0); m.set(control, 8); return m; };
  const noise = Array(8).fill(0);
  assert.equal(judgeUciWindow(mem(noise, noise)).ok, true);
  assert.equal(judgeUciWindow(mem([31, 1, 0, 5, 0, 0, 2, 9], noise)).ok, true, "a driven register returns $FF every time, so one read that is not $FF shows the REU does not drive the address");
  const driven = judgeUciWindow(mem([0, 0, 0, 0, 0, 32, 0, 0], noise));
  assert.equal(driven.ok, false);
  assert.equal(driven.inconclusive, false);
  const floating = judgeUciWindow(mem(Array(8).fill(32), Array(8).fill(32)));
  assert.equal(floating.inconclusive, true);
  assert.equal(floating.ok, false);
});

test("reu-registers: the programs assemble and fit below $9000", opts, async () => {
  for (const src of [registersProgram(), uciWindowProgram()]) { const { prg } = await assemble(src); assert.ok(prg.length > 100 && prg.length < 0x2000); }
  assert.deepEqual(regCase.assertions.length, 15);
});

test("decodeRegisters masks bits 7-3 of $DF06 out of the bank", opts, () => {
  const r = decodeRegisters(regs({ c64: 1, reu: 0x030000, len: 5 }));
  assert.equal(r.reu, 0x030000);
  assert.equal(r.df06, 0xfb);
});

// ---- reu-timing -----------------------------------------------------------------------------------------------------------
/** A result block for a given speed (CPU cycles per tick) and per-byte cost (CPU cycles) of stash/fetch/verify/swap. */
function timingMem({ speed = 1, cost = { stash: 1, fetch: 1, verify: 1, swap: 2 }, overhead = 36, screenExtra = 84 } = {}) {
  const m = Buffer.alloc(0x100);
  const calTicks = Math.round(CAL_CYCLES / speed);
  const v = (0xffff - calTicks) & 0xffff;
  m[CAL - SLOT] = v >> 8; m[CAL - SLOT + 1] = v & 255;
  experiments().forEach((e, k) => {
    const ticks = Math.round(overhead + (e.n * cost[e.name]) / speed + (e.screen ? screenExtra : 0));
    const t0 = 0xfff0, t1 = (t0 - ticks) & 0xffff;
    m[8 * k] = t0 >> 8; m[8 * k + 1] = t0 & 255; m[8 * k + 2] = t1 >> 8; m[8 * k + 3] = t1 & 255; m[8 * k + 4] = 0x50;
  });
  return m;
}
const timingFailed = (mem, target, mhz) => { const t = decodeTiming(mem); return judgeRun(t, costs(t), target, mhz).filter((c) => !c.ok); };

test("reu-timing: 1 CPU cycle per byte at 1, 2 and 3 MHz passes; the table value of VICE swap is 2", opts, () => {
  for (const mhz of [1, 2, 3]) assert.deepEqual(timingFailed(timingMem({ speed: mhz }), "u64", mhz), [], `${mhz} MHz`);
  assert.deepEqual(timingFailed(timingMem({}), "vice", 1), []);
});

test("reu-timing: a wrong cost, a wrong speed, a status without END OF BLOCK or a faster screen-on run fails", opts, () => {
  const ids = (fails) => fails.flatMap((c) => c.ids ?? []);
  assert.ok(ids(timingFailed(timingMem({ cost: { stash: 2, fetch: 2, verify: 2, swap: 2 } }), "u64", 1)).includes("REU-095"));
  assert.ok(ids(timingFailed(timingMem({ cost: { stash: 1, fetch: 1, verify: 1, swap: 1 } }), "vice", 1)).includes("REU-154"));
  assert.ok(timingFailed(timingMem({ speed: 1 }), "u64", 2).length > 0, "the speed label must match the measured speed");
  const noEob = timingMem({}); noEob[4] = 0x10;
  assert.ok(ids(timingFailed(noEob, "u64", 1)).includes("REU-060"));
  const screenFails = (extra, mhz = 1) => timingFailed(timingMem({ speed: mhz, screenExtra: extra }), "u64", mhz).filter((c) => /screen on/.test(c.key));
  assert.equal(screenFails(-50).length, 1);
  assert.equal(screenFails(0).length, 1, "equal ticks: no bad line in the window");
  assert.equal(screenFails(39).length, 1, "less than one bad line (40 cycles)");
  assert.equal(screenFails(41).length, 0);
  assert.equal(screenFails(14, 3).length, 0, "40 cycles are 13.3 ticks at 3 MHz");
  assert.equal(screenFails(13, 3).length, 1);
  assert.ok(ids(timingFailed(timingMem({ cost: { stash: 1, fetch: 1, verify: 1, swap: 1 } }), "u64", 1)).includes("REU-095"), "swap costs 2 on every target");
  assert.ok(ids(timingFailed(timingMem({ cost: { stash: 1, fetch: 1, verify: 1, swap: 3 } }), "c64u", 1)).includes("REU-095"));
  assert.ok(ids(timingFailed(timingMem({ cost: { stash: 0.2, fetch: 1, verify: 1, swap: 2 }, overhead: 0 }), "u64", 1)).includes("REU-002"), "a transfer shorter than its byte count in cycles");
  assert.ok(timingFailed(timingMem({ speed: 2.2 }), "u64", 2).length > 0, "speed off by more than 2 ticks of the calibration loop");
  assert.ok(ids(timingFailed(timingMem({ speed: 3, cost: { stash: 1, fetch: 1.5, verify: 1, swap: 2 } }), "u64", 3)).includes("REU-060"), "fetch rate of 2 bytes per tick at 3 MHz");
});

test("reu-timing: the speed check accepts the 8 cycles of timer start and read and nothing beyond", opts, () => {
  const withCal = (ticks) => { const m = timingMem({}); const v = (0xffff - ticks) & 0xffff; m[CAL - SLOT] = v >> 8; m[CAL - SLOT + 1] = v & 255; return m; };
  const speedFails = (ticks) => timingFailed(withCal(ticks), "vice", 1).filter((c) => /CPU speed/.test(c.key)).length;
  assert.equal(speedFails(1286), 0, "the value read on VICE");
  assert.equal(speedFails(1280), 0);
  assert.equal(speedFails(1290), 0);
  assert.equal(speedFails(1279), 1);
  assert.equal(speedFails(1291), 1);
});

test("reu-timing: the calibration constant is the cycle count of its loop and the program assembles", opts, async () => {
  // ldx #0 (2), 255 x (dex 2 + bne taken 3), dex 2 + bne not taken 2
  assert.equal(CAL_CYCLES, 2 + 255 * 5 + 4);
  const { prg } = await assemble(timingProgram({ waitFrames: 400 }));
  assert.ok(prg.length > 500 && prg.length < 0x1800);
  assert.equal(COMMANDS.length, 4);
  assert.deepEqual(timingCase.assertions, ["A:REU-002", "A:REU-060", "A:REU-095", "A:REU-154"]);
});

// ---- reu-carts ------------------------------------------------------------------------------------------------------------
test("reu-carts: GeoRAM expectations alias block 8 and 256 onto block 0 with 128 KB only", opts, () => {
  assert.deepEqual(geoExpected(1024), GEO_LOCATIONS.map((l) => l.marker));
  assert.deepEqual(geoExpected(8), [0x55, 0x22, 0x33, 0x55, 0x55]);
});

test("reu-carts: judgeGeo reads the first and last byte and the alternative register pairs from the image", opts, () => {
  const m = Buffer.alloc(0x140);
  GEO_LOCATIONS.forEach((l, i) => { m[0x100 + 2 * i] = l.marker; m[0x101 + 2 * i] = l.marker + 1; });
  GEO_ALT.forEach((_, k) => GEO_LOCATIONS.slice(0, 3).forEach((l, i) => { m[0x120 + 8 * k + 2 * i] = l.marker; m[0x121 + 8 * k + 2 * i] = l.marker + 1; }));
  const j = judgeGeo(m, "16 MB");
  assert.deepEqual(j.first, j.want);
  assert.deepEqual(j.alt[2][1], [0x22, 0x23]);
  assert.equal(readbackHeld(m), false);
  m.set([0xa5, 0x5a, 0x3c, 0xc3], 0);
  assert.equal(judgeGeo(m, "16 MB").readbackHeld, true);
});

test("reu-carts: the cartridge image has the CRT layout and its ROM starts with the cold start vector and the CBM80 signature", opts, async () => {
  const rom = await readbackRom();
  assert.equal(rom.length, 0x4000);
  assert.deepEqual([...rom.subarray(0, 2)], [0x09, 0x80]);
  assert.deepEqual([...rom.subarray(4, 9)], [0xc3, 0xc2, 0xcd, 0x38, 0x30]);
  const crt = crtImage({ type: 8, exrom: 0, game: 0, rom, name: "T" });
  assert.equal(crt.subarray(0, 16).toString("latin1"), "C64 CARTRIDGE   ");
  assert.equal(crt.readUInt16BE(22), 8);
  assert.equal(crt.length, 64 + 16 + 0x4000);
  assert.equal(crt.subarray(64, 68).toString("latin1"), "CHIP");
  assert.equal(crt.readUInt16BE(64 + 12), 0x8000);
  assert.equal(crt.readUInt16BE(64 + 14), 0x4000);
  const { prg } = await assemble(geoProgram());
  assert.ok(prg.length > 200);
  assert.deepEqual(cartsCase.assertions, ["A:REU-020", "A:REU-155", "A:REU-156", "A:REU-159"]);
  assert.ok((await assemble(readbackPrg())).prg.length > 50);
});

// ---- reu-loading ----------------------------------------------------------------------------------------------------------
test("reu-loading: LOAD_REU command bytes, reply decoding, test files and the MOD", opts, () => {
  assert.deepEqual(loadReu(0xab0f1000, 0xfe000010), [0x01, 0x21, 0x00, 0x10, 0x0f, 0xab, 0x10, 0x00, 0x00, 0xfe]);
  assert.deepEqual(loadReu(0x080000, 16), [0x01, 0x21, 0x00, 0x00, 0x08, 0x00, 0x10, 0x00, 0x00, 0x00]);
  const reply = String.fromCharCode(0x20, 0, 0, 0) + "TEXT";
  assert.equal(countOf(reply), 32);
  assert.equal(textOf(reply), "TEXT");
  assert.equal(countOf(String.fromCharCode(0xfd, 0xff, 0xff, 0xff)), -3);
  assert.equal(fileBytes("f32.bin").length, 32);
  assert.equal(fileBytes("f128k.bin").length, 131136);
  assert.equal(fileBytes("f1m.bin").length, 1 << 20);
  assert.notDeepEqual([...fileBytes("f128k.bin").subarray(0, 16)], [...fileBytes("f128k.bin").subarray(131056, 131072)]);
  const mod = modFile();
  assert.equal(mod.subarray(1080, 1084).toString("latin1"), "M.K.");
  assert.equal(mod.length, 1084 + 1024 + 2000);
});

test("reu-loading: POLL_CYCLES is the cycle count of the busy-wait loop of the UCI routine", opts, () => {
  const lines = UCI_ROUTINE.split("\n");
  const from = (label) => lines.findIndex((l) => l.startsWith(`${label}:`));
  const ins = (l) => { const [op, arg = ""] = l.replace(/^\w+:/, "").trim().split(/\s+/); return { op, arg }; };
  // NMOS 6502 cycles of the instructions in the loop: zero page 3, absolute 4, immediate 2, implied 2, branch not taken 2, taken 3, jsr and rts 6.
  const cycles = ({ op, arg }, taken) => {
    if (["jsr", "rts"].includes(op)) return 6;
    if (["sec", "clc"].includes(op)) return 2;
    if (["bcc", "beq", "bne"].includes(op)) return taken ? 3 : 2;
    if (arg.startsWith("#")) return 2;
    return /^\$[0-9a-f]{4}/i.test(arg) ? 4 : 3;
  };
  const rest = lines.slice(from("utick")).map(ins);
  const utick = rest.slice(0, rest.findIndex((x) => x.op === "rts") + 1);
  const loop = lines.slice(from("ubusy"), from("ubusy") + 6).map(ins);
  assert.deepEqual(loop.map((x) => x.op), ["jsr", "bcc", "lda", "and", "cmp", "beq"]);
  const total = utick.reduce((a, x) => a + cycles(x), 0) + loop.reduce((a, x) => a + cycles(x, x.op === "beq"), 0);
  assert.equal(total, POLL_CYCLES);
  assert.equal(TMO_START, 0x20ffff);
});

// ---- runner: emulator options ----------------------------------------------------------------------------------------------
test("viceArgsFor: the options of the selected cases, an error when two cases ask for different ones", opts, () => {
  assert.deepEqual(viceArgsFor([{ name: "a" }, { name: "b", viceArgs: ["-reu"] }]), ["-reu"]);
  assert.deepEqual(viceArgsFor([{ name: "a", viceArgs: ["-reu", "-reusize", "16384"] }, { name: "b", viceArgs: ["-reu", "-reusize", "16384"] }]), ["-reu", "-reusize", "16384"]);
  assert.deepEqual(viceArgsFor([]), []);
  assert.throws(() => viceArgsFor([{ name: "a", viceArgs: ["-reu"] }, { name: "b", viceArgs: ["-georam"] }]), /different emulator options/);
});

// ---- uci-softiec-chkin ----------------------------------------------------------------------------------------
import chkinCase, { SIZES, blocksFor, fileData } from "../scripts/hil/knowledge/cases/uci-softiec-chkin.mjs";

test("uci-softiec-chkin: blocks per read are 1 for up to 32 bytes, then one per 256 bytes", opts, () => {
  assert.deepEqual(SIZES.map(blocksFor), [1, 1, 2, 2, 3, 4]);
  assert.equal(fileData(600).length, 600);
  assert.deepEqual(chkinCase.assertions, ["A:UCI-206"]);
});

import ramCase, { AREAS, pattern, survivors } from "../scripts/hil/knowledge/cases/ram-reset.mjs";
test("ram-reset: survivors counts the bytes that still hold the pattern of each area", opts, () => {
  const all = AREAS.map((a) => [...pattern(a)]);
  assert.deepEqual(Object.values(survivors(all)), [256, 256, 256, 256]);
  const cleared = AREAS.map(() => Array(256).fill(0));
  assert.equal(Object.values(survivors(cleared)).every((n) => n < 8), true);
  const half = AREAS.map((a, i) => [...pattern(a)].map((b, k) => (i === 2 && k < 100 ? 0 : b)));
  assert.equal(survivors(half).$9000 < 256, true);
  assert.notDeepEqual(pattern(0x4000), pattern(0x9000));
  assert.deepEqual(ramCase.assertions, ["A:GDEV-790"]);
});

import { u64StripProblems } from "../scripts/hil/knowledge/cases/led-config.mjs";
test("led-config: the U64 mode and pattern lists of the document pass, a sixth mode or a fourth pattern fails", opts, () => {
  const good = { "LedStrip Mode": { values: ["Off", "Fixed Color", "SID Music", "Rainbow", "Programmatic"] }, "LedStrip Pattern": { values: ["SingleColor", "Left to Right", "Right to Left"] } };
  assert.deepEqual(u64StripProblems(good), []);
  assert.equal(u64StripProblems({ ...good, "LedStrip Mode": { values: [...good["LedStrip Mode"].values, "Default"] } }).length, 1);
  assert.equal(u64StripProblems({ ...good, "LedStrip Pattern": { values: [...good["LedStrip Pattern"].values, "Outward"] } }).length, 1);
  assert.equal(u64StripProblems({}).length, 1);
});

import { fetchProgram, stashProgram, program as loadProgram, openRead, CLOSE, fetch as fetchAsm, fillReu, saveTmo } from "../scripts/hil/knowledge/reuLoading.mjs";
test("reu-loading: the stash and fetch programs assemble and the stash writes every byte before the DMA", opts, async () => {
  const bytes = Buffer.from(Array.from({ length: 32 }, (_, i) => 0xe0 ^ i));
  const src = stashProgram(bytes);
  assert.equal((src.match(/ sta \$c8[0-9a-f]{2}/g) ?? []).length, 32, "a Buffer.map would turn the immediates into zeros and break the source");
  assert.ok(!/lda #\$0\n|^0$/m.test(src.split("\n").slice(9, 11).join("\n")));
  assert.ok((await assemble(src)).prg.length > 100);
  assert.ok((await assemble(fetchProgram())).prg.length > 40);
});

test("reu-loading: the UCI program with LOAD_REU commands, fills and timers assembles", opts, async () => {
  const p = loadProgram([openRead("f32.bin"), { bytes: [1, 0x21, 0, 0, 0xf, 0, 0x20, 0, 0, 0], after: fetchAsm(0xcc00, 0x0f0000, 32) }, CLOSE, { bytes: [4, 8, 0, 0, 0], after: saveTmo(0xcc00) }], { pre: fillReu(0xee, 0xcd00, 0, 64, "g1"), timed: true });
  assert.ok((await assemble(p)).prg.length > 300);
});

import { modBig, modFetchProgram } from "../scripts/hil/knowledge/reuLoading.mjs";
test("reu-loading: the large MOD is longer than a 128 KB REU, keeps the MOD header and has a pattern at offset $030000", opts, async () => {
  const b = modBig();
  assert.equal(b.length, 200000);
  assert.equal(b.subarray(1080, 1084).toString("latin1"), "M.K.");
  assert.notDeepEqual([...b.subarray(0x30000, 0x30010)], [...b.subarray(0x30010, 0x30020)]);
  assert.ok(b.length > 131072 && 0x30040 <= b.length);
  assert.ok((await assemble(modFetchProgram())).prg.length > 60);
});

import { keyStartWrites } from "../scripts/hil/knowledge/reuCarts.mjs";
test("reu-carts: the key start writes the program without its load address, the BASIC end pointer and RUN + CR to the keyboard buffer", opts, () => {
  const w = keyStartWrites(Buffer.from([0x01, 0x08, 0xaa, 0xbb, 0xcc]));
  assert.deepEqual(w[0], [0x0801, [0xaa, 0xbb, 0xcc]]);
  assert.deepEqual(w[1], [0x2d, [0x04, 0x08]]);
  assert.deepEqual(w[2], [0x0277, [0x52, 0x55, 0x4e, 0x0d]]);
  assert.deepEqual(w[3], [0xc6, [4]]);
});

// ---- reu-loading verdicts -------------------------------------------------------------------------------------------------
import { judgeControl128k, judgeModAtZero, judgeModBeyond, judgeRestReads, judgeRestWrites, judgeRunning, runningShare } from "../scripts/hil/knowledge/reuLoading.mjs";
import loadingCase from "../scripts/hil/knowledge/cases/reu-loading.mjs";

test("reu-loading: the running share needs at least half of the elapsed cycles in the poll loop", opts, () => {
  assert.equal(runningShare(1827, 102882).toFixed(3), "0.906");
  assert.equal(judgeRunning(1827, 102882).ok, true);
  assert.equal(judgeRunning(1000, 102882).ok, false, "the bound is 1,008.65 passes");
  assert.equal(judgeRunning(1009, 102882).ok, true);
  assert.equal(judgeRunning(0, 102882).ok, false, "a C64 halted for the command counts no passes");
  assert.equal(judgeRunning(10, 0).ok, false);
  assert.ok(loadingCase.assertions.includes("A:REU-157") && !loadingCase.assertions.includes("A:REU-110"));
});

test("reu-loading: the verdicts fail for a wrong count, a wrapped surplus, a refused-range change and a MOD at the wrong place", opts, () => {
  const F = fileBytes("f128k.bin");
  const resp = (n) => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b.toString("latin1"); };
  const low = F.subarray(0, 16), high = F.subarray(131056, 131072);
  assert.equal(judgeControl128k(resp(131072), low, high, F), true);
  assert.equal(judgeControl128k(resp(131136), low, high, F), false, "count must be the REU size, not the file size");
  assert.equal(judgeControl128k(resp(131072), F.subarray(131072, 131088), high, F), false, "the surplus wrapped to offset 0");
  assert.equal(judgeControl128k(resp(131072), low, F.subarray(131072, 131088), F), false);
  assert.equal(judgeRestReads({ readLast: 200, over: 400, above: 400 }), true);
  assert.equal(judgeRestReads({ readLast: 200, over: 200, above: 400 }), false);
  assert.equal(judgeRestReads({ readLast: 200, over: 400, above: 200 }), false);
  const w = { writeOver: 400, writeAbove: 400, tail: [1, 2, 3, 4], tailAfter: [1, 2, 3, 4], zero: [5, 6], zeroAfter: [5, 6] };
  assert.equal(judgeRestWrites(w), true);
  assert.equal(judgeRestWrites({ ...w, writeAbove: 200 }), false);
  assert.equal(judgeRestWrites({ ...w, tailAfter: [1, 2, 3, 9] }), false);
  assert.equal(judgeRestWrites({ ...w, zeroAfter: [5, 7] }), false);
  const mod = modBig();
  assert.equal(judgeModAtZero(200, mod.subarray(0, 64), mod.subarray(2108, 2172), mod), true);
  assert.equal(judgeModAtZero(200, mod.subarray(64, 128), mod.subarray(2108, 2172), mod), false);
  assert.equal(judgeModAtZero(500, mod.subarray(0, 64), mod.subarray(2108, 2172), mod), false);
  assert.equal(judgeModBeyond(200, mod.subarray(0x30000, 0x30040), mod), true);
  assert.equal(judgeModBeyond(200, Buffer.alloc(64), mod), false, "nothing beyond 128 KB");
});

// ---- reu-carts verdicts -----------------------------------------------------------------------------------------------------
import { judgeAlias, judgeProhibit, reuOff, windowWorks } from "../scripts/hil/knowledge/cases/reu-carts.mjs";

test("reu-carts: reuOff, judgeProhibit, windowWorks and judgeAlias fail for the wrong picture", opts, () => {
  const held = Buffer.alloc(0x11); held.set([0xa5, 0x5a, 0x3c, 0xc3], 0); held[0x10] = 1;
  const off = Buffer.alloc(0x11); off[0x10] = 1;
  const notRun = Buffer.alloc(0x11); // the code never reached its end marker
  assert.equal(reuOff(off), true);
  assert.equal(reuOff(held), false);
  assert.equal(reuOff(notRun), false, "a cartridge whose code did not run is not a switched-off REU");
  const partial = Buffer.from(off); partial[2] = 0x3c; // one register still holds its value
  assert.equal(reuOff(partial), false);
  assert.equal(judgeProhibit({ a: null, b: off }), true);
  assert.equal(judgeProhibit({ a: null, b: null }), false, "no prohibiting cartridge ran");
  assert.equal(judgeProhibit({ a: held, b: off }), false, "every one that ran must show the REU off");
  const j = (first, last) => ({ want: [1, 2, 3], first, last });
  assert.equal(windowWorks(j([1, 2, 3], [2, 3, 4])), true);
  assert.equal(windowWorks(j([1, 2, 9], [2, 3, 4])), false);
  assert.equal(windowWorks(j([1, 2, 3], [2, 3, 5])), false);
  assert.equal(judgeAlias("16 MB", [10, 0, 0, 20, 30]), true);
  assert.equal(judgeAlias("16 MB", [10, 0, 0, 10, 30]), false, "block 8 aliases block 0 at 16 MB");
  assert.equal(judgeAlias("128 KB", [10, 0, 0, 10, 10]), true);
  assert.equal(judgeAlias("128 KB", [10, 0, 0, 20, 10]), false, "block 8 must alias block 0 at 128 KB");
  assert.equal(judgeAlias("128 KB", [10, 0, 0, 10, 30]), false);
  assert.ok(cartsCase.assertions.includes("A:REU-159"));
});

// ---- ram-reset and uci-softiec-chkin verdicts -------------------------------------------------------------------------------
import { keptAll, resetRan } from "../scripts/hil/knowledge/cases/ram-reset.mjs";
import { judgeBlocks, judgeStatus } from "../scripts/hil/knowledge/cases/uci-softiec-chkin.mjs";

test("ram-reset: the verdict needs all 256 bytes in all four areas and a marker that the reset cleared", opts, () => {
  assert.equal(keptAll({ a: 256, b: 256, c: 256, d: 256 }), true);
  assert.equal(keptAll({ a: 256, b: 256, c: 255, d: 256 }), false);
  assert.equal(keptAll({ a: 256, b: 256, c: 256 }), false, "an area missing");
  assert.equal(resetRan(Array(16).fill(0)), true);
  assert.equal(resetRan(Array(16).fill(0xa5)), false, "a reset that did nothing leaves the marker");
  assert.equal(resetRan([...Array(15).fill(0), 1]), false);
  assert.equal(resetRan([]), false);
});

test("uci-softiec-chkin: the block and status verdicts fail for a wrong size, block count or status byte", opts, () => {
  const row = (size, over = {}) => { const blocks = blocksFor(size); return { size, respCount: size, blocks, statCount: blocks - 1, statusHex: "00".repeat(blocks - 1), timeout: false, ...over }; };
  const rows = SIZES.map((n) => row(n));
  assert.equal(judgeBlocks(rows) && judgeStatus(rows), true);
  assert.equal(judgeBlocks([row(33, { respCount: 32 })]), false, "a byte lost");
  assert.equal(judgeBlocks([row(33, { blocks: 1 })]), false, "block count");
  assert.equal(judgeBlocks([row(33, { timeout: true })]), false);
  assert.equal(judgeStatus([row(289, { statusHex: "00" })]), false, "a status byte missing");
  assert.equal(judgeStatus([row(289, { statusHex: "0003" })]), false, "$03 after a block");
  assert.equal(judgeStatus([row(32, { statCount: 1, statusHex: "00" })]), false, "the first block has no status byte");
});
