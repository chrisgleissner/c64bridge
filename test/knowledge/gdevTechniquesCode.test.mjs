// Calculations, ROM facts and snippet behaviour for data/gamedev/techniques.md (domain GDEV). The snippets are
// the document's own code blocks, assembled with 64tass and run on the 6502-toolkit CPU emulator; derived
// numbers are recomputed from independent inputs. Tests that need 64tass or the ROM images skip honestly.
import { checkConstants } from "../helpers/multiplexer.mjs";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { findRomImage, gateRom } from "../helpers/knowledgeVice.mjs";
import { assemble64tass, blockWith, codeBlocks, cpuWithPrg, have64tass, readDoc, skipOrFail64tass } from "./gdevSupport.mjs";

const doc = readDoc("techniques.md");
const noAsm = have64tass ? false : "64tass is required";
const rom = () => fs.readFileSync(findRomImage("C64/kernal-901227-03.bin"));
const rbytes = (addr, n) => Array.from(rom().subarray(addr - 0xe000, addr - 0xe000 + n));

// --- derived timing numbers (calc) ---------------------------------------------------------------------------
const CLOCK = { pal: 985248, ntsc: 14318181.818 / 14 };
const FRAME = { pal: 63 * 312, ntsc: 65 * 263, ntscOld: 64 * 262 };

knowledgeTest(["GDEV-018", "GDEV-068", "GDEV-069", "GDEV-071"], "frame cycles, the PAL/NTSC tune speed ratio of 19.4 percent and the one-in-six skip rate", () => {
  assert.deepEqual(FRAME, { pal: 19656, ntsc: 17095, ntscOld: 16768 });
  const palFps = CLOCK.pal / FRAME.pal;
  const ntscFps = CLOCK.ntsc / FRAME.ntsc;
  assert.equal(palFps.toFixed(3), "50.125");
  assert.equal(ntscFps.toFixed(3), "59.826");
  assert.equal(((ntscFps / palFps - 1) * 100).toFixed(1), "19.4");
  const skipped = (ntscFps * 5) / 6;
  assert.equal(skipped.toFixed(2), "49.86");
  assert.equal(((1 - skipped / palFps) * 100).toFixed(1), "0.5");
  // the document states these numbers
  for (const text of ["59.826 / 50.125", "49.86 calls per second", "0.5 % slow", "19.4 % fast"]) assert.ok(doc.includes(text), text);
});

knowledgeTest(["GDEV-021"], "no documented 6502 instruction takes more than 7 cycles (opcode fixture measured on x64sc 3.10)", () => {
  const fixture = JSON.parse(fs.readFileSync(new URL("../fixtures/knowledge/cpu-mem/opcodes-vice-3.10.json", import.meta.url), "utf8"));
  const official = new Set("ADC AND ASL BCC BCS BEQ BIT BMI BNE BPL BRK BVC BVS CLC CLD CLI CLV CMP CPX CPY DEC DEX DEY EOR INC INX INY JMP JSR LDA LDX LDY LSR NOP ORA PHA PHP PLA PLP ROL ROR RTI RTS SBC SEC SED SEI STA STX STY TAX TAY TSX TXA TXS TYA".split(" "));
  const rows = fixture.opcodes.filter((o) => official.has(o.mnemonic));
  assert.ok(rows.length >= 151);
  const worst = Math.max(...rows.map((o) => o.cycles.base + (o.cycles.pageCross ?? 0)));
  assert.equal(worst, 7);
  assert.ok(rows.some((o) => o.cycles.base === 7), "BRK, ASL abs,x and similar take 7");
});

// --- ROM facts ------------------------------------------------------------------------------------------------
knowledgeTest(["GDEV-010", "GDEV-011", "GDEV-012"], "KERNAL 901227-03: IRQ entry jumps through $0314; $EA31 acknowledges CIA 1 at $EA7E, $EA81 only restores registers", (t) => {
  if (!gateRom(t)) return;
  assert.deepEqual(rbytes(0xff58, 3), [0x6c, 0x14, 0x03], "JMP ($0314) at $FF58");
  assert.deepEqual(rbytes(0xea31, 3), [0x20, 0xea, 0xff], "JSR $FFEA (clock) at $EA31");
  assert.deepEqual(rbytes(0xea7b, 11), [0x20, 0x87, 0xea, 0xad, 0x0d, 0xdc, 0x68, 0xa8, 0x68, 0xaa, 0x68], "JSR $EA87 (keyboard), LDA $DC0D, PLA TAY PLA TAX PLA");
  assert.equal(rom()[0xea86 - 0xe000], 0x40, "RTI at $EA86");
  assert.deepEqual(rbytes(0xea81, 6), [0x68, 0xa8, 0x68, 0xaa, 0x68, 0x40], "$EA81 has no $DC0D read before the registers are restored");
});

knowledgeTest(["GDEV-701"], "KERNAL 901227-03 enables the CIA 1 timer A interrupt at reset ($FF6E) and enters $0314 for every IRQ ($FF48), so a raster handler ending with jmp $EA81 needs CIA 1 interrupts off", (t) => {
  if (!gateRom(t)) return;
  assert.deepEqual(rbytes(0xff6e, 15), [0xa9, 0x81, 0x8d, 0x0d, 0xdc, 0xad, 0x0e, 0xdc, 0x29, 0x80, 0x09, 0x11, 0x8d, 0x0e, 0xdc], "LDA #$81, STA $DC0D (timer A IRQ on), start timer A");
  assert.deepEqual(rbytes(0xff48, 19), [0x48, 0x8a, 0x48, 0x98, 0x48, 0xba, 0xbd, 0x04, 0x01, 0x29, 0x10, 0xf0, 0x03, 0x6c, 0x16, 0x03, 0x6c, 0x14, 0x03], "no test of the IRQ source before JMP ($0314)");
  assert.ok(!rbytes(0xff48, 19).some((b, i, a) => b === 0x0d && a[i + 1] === 0xdc), "the entry does not read $DC0D");
});

knowledgeTest(["GDEV-062", "GDEV-063", "GDEV-081", "TCH-036"], "KERNAL 901227-03: $CB is set to 64 by the keyboard scan, GETIN jumps through $032A, $02A6 is a copy of $D019 bit 0 taken at raster line 0", (t) => {
  if (!gateRom(t)) return;
  assert.deepEqual(rbytes(0xea8c, 4), [0xa0, 0x40, 0x84, 0xcb], "LDY #$40, STY $CB at $EA8C");
  assert.deepEqual(rbytes(0xffe4, 3), [0x6c, 0x2a, 0x03], "GETIN: JMP ($032A)");
  assert.deepEqual(rbytes(0xff5e, 12), [0xad, 0x12, 0xd0, 0xd0, 0xfb, 0xad, 0x19, 0xd0, 0x29, 0x01, 0x8d, 0xa6], "wait for raster 0, LDA $D019, AND #1, STA $02A6");
  assert.deepEqual(rbytes(0xffd5, 3), [0x4c, 0x9e, 0xf4], "LOAD: JMP $F49E");
});

// --- sprite multiplexer placement code: cycle counts ---------------------------------------------------------
function muxCpu(nspr, rasterNow) {
  const block = blockWith(doc, "mux:    ldy slot");
  const source = `slot = $02\nnspr = $03\nnline = $04\nsy = $c010\nsx = $c110\nsp = $c210\nsc = $c310\nmsb = $c410\nhw2 = $c510\nclr = $c610\n* = $0810\n${block}\n`;
  const { prg, labels } = assemble64tass(source);
  const writes = [];
  const cpu = cpuWithPrg(prg, { read: (a) => (a === 0xd012 ? rasterNow : undefined), write: (a, v) => { if (a === 0xd012) writes.push(v); } });
  for (let i = 0; i < 32; i += 1) {
    cpu.mem[0xc010 + i] = 60 + i * 3; // sy, ascending
    cpu.mem[0xc510 + i] = 2 * (i & 7); // hw2
    cpu.mem[0xc610 + i] = 0xff - (1 << (i & 7)); // clr
  }
  cpu.mem[0x03] = nspr;
  return { cpu, mux: labels.get("mux"), writes };
}

knowledgeTest(["GDEV-038", "GDEV-700"], "multiplexer placement: 74 cycles per sprite placed back to back, 115 for the sprite that arms the next IRQ, 24 x 115 = 2760", (t) => {
  if (noAsm) return skipOrFail64tass(t, noAsm);
  const run = (n, raster = 10) => {
    const { cpu, mux, writes } = muxCpu(n, raster);
    cpu.mem[0x02] = 0;
    return { cycles: cpu.call(mux, {}), writes, cpu };
  };
  const base = run(1).cycles;
  // adding one more sprite to a run that stays below 8 adds one back-to-back pass (74 cycles)
  for (let n = 1; n < 7; n += 1) assert.equal(run(n + 1).cycles - run(n).cycles, 74, `n = ${n}`);
  // 9 sprites: the 9th is the first that reuses a hardware sprite; it arms the next IRQ (line sy[0] + 22) when the raster is still early
  const nine = run(9, 10);
  assert.equal(nine.writes.length, 1, "armed one raster IRQ");
  assert.equal(nine.writes[0], 60 + 22);
  const eight = run(8);
  // slot = 8: ldy slot (3) + 115 for the pass that places sprite 8 and arms the IRQ for sprite 9
  const { cpu, mux } = muxCpu(10, 10);
  cpu.mem[0x02] = 8;
  assert.equal(cpu.call(mux, {}), 3 + 115, "sprite 8 of 10: placed, then the next IRQ is armed");
  const last = muxCpu(9, 10);
  last.cpu.mem[0x02] = 8;
  assert.equal(last.cpu.call(last.mux, {}), 3 + 64 + 3 + 3 + 6, "the last sprite: no IRQ is armed");
  assert.ok(base > 0 && eight.cycles > base);
  assert.equal(24 * 115, 2760);
  // Sprite 9 of 10 when its line has already passed goes through the wait path and is placed at once:
  // ldy slot (3) + sprite 8 (64) + sprite 9 through the wait path + cpy, bcs done, rts (3 + 3 + 6).
  const passed = muxCpu(10, 200);
  passed.cpu.mem[0x02] = 8;
  const viaWait = passed.cpu.call(passed.mux, {}) - (3 + 64) - (3 + 3 + 6);
  assert.equal(passed.writes.length, 0, "no IRQ armed: the line has passed");
  assert.equal(viaWait, 112, "check (36) + wait exit (12) + placement (64)");
  assert.ok(viaWait <= 115);
  assert.match(doc, /costs at most 115 cycles plus the wait, which lasts less than 3 raster lines/);
});

// --- sprite multiplexer placement code: raster-timed model -----------------------------------------------------
// Oracle: VIC-II rules, not the document. Bauer 3.8.1 (VIC-AUG): a sprite whose Y matches the raster in cycle 55 while
// its DMA is off starts its DMA in that line and is displayed in lines Y+1..Y+21; the DMA is off again from cycle 16 of
// line Y+21. Raster IRQ: VICE 3.10 viciisc/vicii-cycle.c:464-474 (latched when the line starts to equal the compare
// value, also when $D012 is written to the current line). Bad lines (Bauer 3.5, YSCROLL 3): the CPU makes no bus cycle
// in cycles 12-54 of lines $30-$F7 with (line & 7) = 3. PAL: 63 cycles per line. Sprite DMA stalls are not modelled.
const MUX_LINE = 63;
function muxProgram(source = doc) {
  const block = blockWith(source, "mux:    ldy slot");
  return assemble64tass(`slot = $02\nnspr = $03\nnline = $04\nsy = $c000\nsx = $c100\nsp = $c200\nsc = $c300\nmsb = $c400\nhw2 = $c500\nclr = $c600\n* = $0810
main:   inc $c800,x       ; a 7-cycle instruction: the longest IRQ latency
        jmp main
irq:    pha               ; IRQ entry of section 1, then the placement
        txa
        pha
        tya
        pha
        lda #$ff
        sta $d019
        jsr mux
        pla
        tay
        pla
        tax
        pla
        rti
${block}
`);
}

/**
 * Runs one frame: the frame-start IRQ at line `start` (slot = 0) places the sorted list `ys`, later IRQs the rest.
 * Returns per placement (in list order) the bus cycle of its first write (Y) and of its last (colour), and per hardware
 * sprite the lines in which its DMA started.
 */
function muxFrame({ prg, labels }, ys, { start = 10, phase = 0, badLines = false } = {}) {
  const mem = new Uint8Array(65536);
  ys.forEach((y, i) => {
    mem[0xc000 + i] = y; mem[0xc100 + i] = 100 + i; mem[0xc200 + i] = 0x80 + i; mem[0xc300 + i] = i & 15;
    mem[0xc500 + i] = 2 * (i & 7); mem[0xc600 + i] = 0xff - (1 << (i & 7));
  });
  mem[0xfffe] = labels.get("irq") & 255;
  mem[0xffff] = labels.get("irq") >> 8;
  let t = phase;
  let vicDone = phase - 1;
  let compare = start;
  let latch = 0;
  let matched = false;
  const yreg = new Array(8).fill(-1);
  const dmaStart = new Array(8).fill(-1000);
  const starts = [[], [], [], [], [], [], [], []];
  const placements = [];
  const lineOf = (c) => Math.floor(c / MUX_LINE);
  const vicTo = (c) => {
    for (let k = vicDone + 1; k <= c; k += 1) {
      const line = lineOf(k);
      if (line === compare) { if (!matched) { latch = 1; matched = true; } } else matched = false;
      if (k % MUX_LINE === 55) {
        for (let h = 0; h < 8; h += 1) if (line >= dmaStart[h] + 21 && yreg[h] === (line & 255)) { dmaStart[h] = line; starts[h].push(line); }
      }
    }
    vicDone = Math.max(vicDone, c);
  };
  const stalled = (c) => { const line = lineOf(c), cyc = c % MUX_LINE; return badLines && line >= 0x30 && line <= 0xf7 && (line & 7) === 3 && cyc >= 12 && cyc <= 54; };
  const cpu = cpuWithPrg(prg, {
    read: (a) => (a === 0xd012 ? lineOf(t) & 255 : a === 0xd011 ? ((lineOf(t) >> 1) & 0x80) | 0x1b : undefined),
    write: (a, v) => {
      if (a === 0xd012) compare = v;
      if (a === 0xd019 && (v & 1)) latch = 0;
      if (a >= 0xd000 && a <= 0xd00f && (a & 1)) { yreg[(a - 0xd000) >> 1] = v; placements.push({ first: t }); }
      if (a >= 0xd027 && a <= 0xd02e) placements[placements.length - 1].last = t;
    },
  });
  for (let a = 0xc000; a <= 0xffff; a += 1) cpu.mem[a] = mem[a]; // tables at $C000-$C6FF, IRQ vector
  cpu.mem[0x02] = 0; // slot
  cpu.mem[0x03] = ys.length; // nspr
  let busCycles = 0;
  cpu.bus = () => { while (stalled(t)) t += 1; vicTo(t); t += 1; busCycles += 1; };
  cpu.pc = labels.get("main");
  cpu.sp = 0xff;
  cpu.i = 0;
  cpu.x = 0;
  const cyclesBefore = cpu.cycles;
  while (lineOf(t) < 290) {
    if (latch && !cpu.i) cpu.irq(); else cpu.step();
  }
  assert.equal(busCycles, cpu.cycles - cyclesBefore, "the model sees one bus cycle per CPU cycle");
  return { placements, starts, lineOf };
}

/** Seeded random sorted Y lists of 9 to 24 sprites; `gap` gives the minimum Y(k) - Y(k-8). */
function muxLists(count, seed, gap) {
  const rnd = lcg(seed);
  const lists = [];
  while (lists.length < count) {
    const n = 9 + ((rnd() >>> 16) % 16);
    const ys = [];
    let y = 30 + ((rnd() >>> 16) % 10);
    for (let k = 0; k < n; k += 1) {
      if (k >= 8) y = Math.max(y, ys[k - 8] + gap + ((rnd() >>> 16) % 6));
      ys.push(y);
      y += (rnd() >>> 16) % 4;
    }
    if (ys[n - 1] < 234) lists.push(ys);
  }
  return lists;
}

/** The sort-stage check of the document (PAL): end time T(k) of each placement and whether the sprite is kept. */
function sortCheck(ys, { first, step } = checkConstants(doc)) {
  const T = [];
  return ys.map((y, k) => {
    if (k < 8) { T.push(0); return true; }
    T.push(Math.max(63 * (ys[k - 8] + 22) + first, T[k - 1] + step));
    return T[k] < 63 * y + 55;
  });
}

function muxRun(program, lists, options) {
  const out = { early: [], late: [], first: 0, firstNoStall: 0, step: 0, missedKept: [], lateDropped: 0 };
  lists.forEach((ys, i) => {
    const { placements, starts, lineOf } = muxFrame(program, ys, { ...options, phase: (i * 7) % MUX_LINE });
    const keep = sortCheck(ys);
    placements.forEach((p, k) => {
      if (k >= 8 && lineOf(p.first) < ys[k - 8] + 22) out.early.push({ ys, k, line: lineOf(p.first) });
      const late = p.last >= ys[k] * MUX_LINE + 55;
      const shown = starts[k & 7].includes(ys[k]);
      if (keep[k] && (late || !shown)) out.missedKept.push({ ys, k });
      if (!keep[k] && late) out.lateDropped += 1;
      if (k < 8) return;
      const irqLine = ys[k - 8] + 22;
      if (placements[k - 1].last < irqLine * MUX_LINE) out.first = Math.max(out.first, p.last - irqLine * MUX_LINE);
      else out.step = Math.max(out.step, p.last - placements[k - 1].last);
    });
  });
  return out;
}

knowledgeTest(["GDEV-698", "GDEV-699", "GDEV-033", "GDEV-034"], "multiplexer placement on a raster-timed model: no sprite is rewritten before line Y(k-8)+22, and every sprite that passes the sort-stage check is written in time and displayed", (t) => {
  if (noAsm) return skipOrFail64tass(t, noAsm);
  const program = muxProgram();
  const lists = muxLists(400, 4242, 22);
  const plain = muxRun(program, lists, { badLines: false });
  const bad = muxRun(program, lists, { badLines: true });
  for (const r of [plain, bad]) {
    assert.deepEqual(r.early.slice(0, 1), [], "a sprite was rewritten while the old display of its hardware sprite was still running");
    assert.deepEqual(r.missedKept.slice(0, 1), [], "a sprite that passes the sort-stage check was not displayed");
    assert.ok(r.lateDropped > 0, "the lists include sprites that the check drops and that are indeed late");
  }
  // The figures of the check hold for bad lines alone; the rest is for the DMA of displayed sprites, which the model does not have
  // (mediaVice.test.mjs runs the code on x64sc).
  assert.ok(plain.first <= 112 && bad.first <= 155 && bad.step <= 156, JSON.stringify({ plain: plain.first, bad: bad.first, step: bad.step }));
  assert.ok(plain.first > 100 && bad.first > 140 && bad.step > 140, "the bounds are not loose");
  assert.deepEqual(checkConstants(doc), { first: 190, step: 190 });
  assert.match(doc, /with 156 cycles, enough without sprite DMA/);
  // A lone sprite: the check keeps Y(k) = Y(k-8) + 25 and drops + 24.
  assert.match(doc, /`Y\(k\) >= Y\(k-8\) \+ 25`/);
  assert.deepEqual(sortCheck([40, 60, 80, 100, 120, 140, 160, 180, 65]).at(-1), true);
  assert.deepEqual(sortCheck([40, 60, 80, 100, 120, 140, 160, 180, 64]).at(-1), false);
  // Negative case: the previous code placed a sprite at once when its line was less than 3 lines away.
  const previous = doc.replace("bcs wait          ; raster at line 253", "bcs place         ; raster at line 253").replace("bcs wait          ; line nline passed", "bcs place         ; line nline passed");
  assert.notEqual(previous, doc);
  assert.ok(muxRun(muxProgram(previous), lists.slice(0, 100), { badLines: false }).early.length > 0, "the model detects the early rewrite of the previous code");
});

knowledgeTest(["GDEV-714"], "multiplexer ceiling of genres.md: 4 rows of 8 sprites 46 lines apart pass the sort-stage check and are all displayed by the raster-timed model", (t) => {
  if (noAsm) return skipOrFail64tass(t, noAsm);
  const program = muxProgram();
  const rows = (gap) => { const ys = []; for (let y = 50; y + 21 <= 250; y += gap) for (let i = 0; i < 8; i += 1) ys.push(y); return ys; };
  const ys = rows(46);
  assert.equal(ys.length, 32);
  assert.ok(sortCheck(ys).every(Boolean), "every sprite passes the check");
  for (const badLines of [false, true]) {
    const { starts } = muxFrame(program, ys, { badLines });
    const shown = ys.filter((y, k) => starts[k & 7].includes(y)).length;
    assert.equal(shown, 32, `bad lines ${badLines}`);
  }
  // Negative case: rows 24 lines apart are not all displayed by the model.
  const dense = rows(24).filter((y) => y < 234);
  const { starts } = muxFrame(program, dense, { badLines: true });
  assert.ok(dense.filter((y, k) => starts[k & 7].includes(y)).length < dense.length);
});

// --- multiply and divide ---------------------------------------------------------------------------------------
const MD_SYMS = "f1 = $02\nf2 = $03\nm1 = $04\nm2 = $06\nprod = $08\ndvd = $0c\ndvs = $0e\nrem = $10\n* = $0810\n";
function mulDivProgram() {
  const block = blockWith(doc, "mul8    lda #0");
  return assemble64tass(MD_SYMS + block);
}
function routineSize(labels, name, next) { return labels.get(next) - labels.get(name); }
const lcg = (seed) => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);

knowledgeTest(["GDEV-116", "GDEV-117", "GDEV-118", "GDEV-119", "GDEV-120", "GDEV-121"], "mul8, mul16, div8 and div16 of the document: results, byte counts, cycle ranges and division by zero", (t) => {
  if (noAsm) return skipOrFail64tass(t, noAsm);
  const { prg, labels } = mulDivProgram();
  const sizes = { mul8: routineSize(labels, "mul8", "mul16"), mul16: routineSize(labels, "mul16", "div8"), div8: routineSize(labels, "div8", "div16") };
  assert.deepEqual(sizes, { mul8: 18, mul16: 39, div8: 19 });
  const end = prg.length - 2 + (prg[0] | (prg[1] << 8));
  assert.equal(end - labels.get("div16"), 44);
  const range = () => ({ min: Infinity, max: 0 });
  const note = (r, c) => { r.min = Math.min(r.min, c); r.max = Math.max(r.max, c); };
  const cpu = cpuWithPrg(prg);
  // mul8 and div8: all 65,536 input pairs
  const m8 = range();
  const d8 = range();
  for (let a = 0; a < 256; a += 1) {
    for (let b = 0; b < 256; b += 1) {
      cpu.mem[0x02] = a; cpu.mem[0x03] = b;
      note(m8, cpu.call(labels.get("mul8"), {}));
      assert.equal((cpu.a << 8) | cpu.mem[0x02], a * b, `mul8 ${a}*${b}`);
      cpu.mem[0x02] = a; cpu.mem[0x03] = b;
      note(d8, cpu.call(labels.get("div8"), {}));
      if (b === 0) assert.equal(cpu.mem[0x02], 0xff, "div8 by zero: quotient $FF");
      else { assert.equal(cpu.mem[0x02], Math.floor(a / b), `div8 ${a}/${b}`); assert.equal(cpu.a, a % b, `div8 rem ${a}/${b}`); }
    }
  }
  assert.deepEqual(m8, { min: 134, max: 166 });
  assert.deepEqual(d8, { min: 158, max: 174 });
  // mul16 and div16: all pairs of edge values plus pseudo-random pairs
  const edge = [0, 1, 2, 3, 0x7f, 0x80, 0xff, 0x100, 0x7fff, 0x8000, 0xfffe, 0xffff];
  const rnd = lcg(12345);
  const pairs = [];
  for (const a of edge) for (const b of edge) pairs.push([a, b]);
  for (let i = 0; i < 4000; i += 1) pairs.push([rnd() >>> 16, rnd() >>> 16]);
  const m16 = range();
  const d16 = range();
  for (const [a, b] of pairs) {
    cpu.mem[0x04] = a & 255; cpu.mem[0x05] = a >> 8; cpu.mem[0x06] = b & 255; cpu.mem[0x07] = b >> 8;
    note(m16, cpu.call(labels.get("mul16"), {}));
    const prod = cpu.mem[0x08] + cpu.mem[0x09] * 256 + cpu.mem[0x0a] * 65536 + cpu.mem[0x0b] * 16777216;
    assert.equal(prod, a * b, `mul16 ${a}*${b}`);
    cpu.mem[0x0c] = a & 255; cpu.mem[0x0d] = a >> 8; cpu.mem[0x0e] = b & 255; cpu.mem[0x0f] = b >> 8;
    note(d16, cpu.call(labels.get("div16"), {}));
    const q = cpu.mem[0x0c] | (cpu.mem[0x0d] << 8);
    const r = cpu.mem[0x10] | (cpu.mem[0x11] << 8);
    if (b === 0) assert.equal(q, 0xffff, "div16 by zero: quotient $FFFF");
    else { assert.equal(q, Math.floor(a / b), `div16 ${a}/${b}`); assert.equal(r, a % b, `div16 rem ${a}/${b}`); }
  }
  assert.deepEqual(m16, { min: 623, max: 927 });
  assert.deepEqual(d16, { min: 655, max: 1007 });
});

knowledgeTest(["GDEV-055", "GDEV-054"], "the overlap table ok[x1-x2 mod 256] is 1 exactly for |dx| < width, and the tile cell formula maps sprite coordinates to text cells", () => {
  for (const width of [8, 16, 24, 32]) {
    const ok = Array.from({ length: 256 }, (_, d) => (d < width || d > 256 - width ? 1 : 0));
    for (let x1 = 0; x1 < 256; x1 += 1) for (let x2 = 0; x2 < 256; x2 += 1) {
      const real = Math.abs(x1 - x2);
      if (real <= 256 - width) assert.equal(ok[(x1 - x2) & 255], real < width ? 1 : 0, `${x1} ${x2} ${width}`);
      else assert.equal(ok[(x1 - x2) & 255], 1, `false overlap beyond 256-width: ${x1} ${x2} ${width}`);
    }
  }
  // a sprite at X=24, Y=50 sits in the first text cell; the last text pixel column/line map to cell 39/24
  const cell = (x, y) => [(x - 24) >> 3, (y - 50) >> 3];
  assert.deepEqual(cell(24, 50), [0, 0]);
  assert.deepEqual(cell(24 + 319, 50 + 199), [39, 24]);
});

knowledgeTest(["GDEV-122"], "table-of-squares identity a*b = f(a+b) - f(a-b), f(n) = floor(n*n/4), for all byte pairs", () => {
  const f = (n) => Math.floor((n * n) / 4);
  for (let a = 0; a < 256; a += 1) for (let b = 0; b <= a; b += 1) assert.equal(f(a + b) - f(a - b), a * b);
});

// --- other snippets ---------------------------------------------------------------------------------------------
knowledgeTest(["GDEV-077"], "the 8-bit Galois LFSR of the document has period 255 over 1..255 and stays at 0 for seed 0", (t) => {
  if (noAsm) return skipOrFail64tass(t, noAsm);
  const { prg, labels } = assemble64tass(`seed = $02\n* = $0810\n${blockWith(doc, "rnd:    lda seed")}\n`);
  const cpu = cpuWithPrg(prg);
  cpu.mem[0x02] = 1;
  const seen = new Set();
  for (let i = 0; i < 255; i += 1) { cpu.call(labels.get("rnd"), {}); seen.add(cpu.mem[0x02]); }
  assert.equal(seen.size, 255);
  assert.equal(cpu.mem[0x02], 1, "back at the seed after 255 steps");
  assert.ok(!seen.has(0));
  cpu.mem[0x02] = 0;
  cpu.call(labels.get("rnd"), {});
  assert.equal(cpu.mem[0x02], 0, "seed 0 is a fixed point");
});

knowledgeTest(["GDEV-072"], "the NTSC play-call skip pattern calls play 50 times in 60 frames, skipping every sixth", (t) => {
  if (noAsm) return skipOrFail64tass(t, noAsm);
  const body = blockWith(doc, "dec tick");
  const { prg, labels } = assemble64tass(`tick = $02\ncount = $03\n* = $0810\nframe:\n${body}\n        rts\nplay:   inc count\n        rts\n`);
  const cpu = cpuWithPrg(prg);
  cpu.mem[0x02] = 5;
  let longestRun = 0, run = 0, skips = 0;
  for (let frame = 0; frame < 60; frame += 1) {
    const before = cpu.mem[0x03];
    cpu.call(labels.get("frame"), {});
    if (cpu.mem[0x03] === before) { skips += 1; longestRun = Math.max(longestRun, run); run = 0; } else run += 1;
  }
  assert.equal(cpu.mem[0x03], 50);
  assert.equal(skips, 10);
});

/** Runs the scroll step 80 times; returns the pixel position of a marker on the visible screen after each frame, and the A of each shift_left call. */
function scrollPositions(body) {
  // shift_left model: the last of its seven calls copies row 12 of the visible screen one column left into the hidden one
  const { prg, labels } = assemble64tass(`steps = $c800\n* = $0810\n${body}
shift_left: ldy $02
        sta steps,y
        inc $02
        cmp #1
        bne out
        ldx #0
        lda $d018
        and #$10
        bne back
fore:   lda $c000+481,x
        sta $c400+480,x
        inx
        cpx #39
        bne fore
        rts
back:   lda $c400+481,x
        sta $c000+480,x
        inx
        cpx #39
        bne back
out:    rts
`);
  const cpu = cpuWithPrg(prg);
  cpu.mem[0xd016] = 0xc8 | 7;
  cpu.mem[0xd018] = 0x04; // screen $C000 of VIC bank 3
  cpu.mem[0xc000 + 480 + 30] = 1;
  const positions = [];
  for (let frame = 0; frame < 80; frame += 1) {
    cpu.call(labels.get("scroll"), {});
    assert.equal(cpu.mem[0xd016] & 0xf8, 0xc8, "bits 3-7 stay");
    const screen = cpu.mem[0xd018] & 0x10 ? 0xc400 : 0xc000;
    const column = cpu.mem.subarray(screen + 480, screen + 520).indexOf(1);
    assert.ok(column >= 0, `the marker is on the visible screen in frame ${frame}`);
    positions.push(8 * column + (cpu.mem[0xd016] & 7));
  }
  return { positions, calls: [...cpu.mem.subarray(0xc800, 0xc800 + cpu.mem[0x02])] };
}

knowledgeTest(["GDEV-802", "GDEV-803"], "the fine-scroll step moves the visible picture left by exactly one pixel in each of 80 frames, and shift_left gets 7..1", (t) => {
  if (noAsm) return skipOrFail64tass(t, noAsm);
  const body = blockWith(doc, "scroll: lda $d016");
  const { positions, calls } = scrollPositions(body);
  assert.deepEqual(positions, Array.from({ length: 80 }, (_, i) => 8 * 30 + 7 - 1 - i));
  assert.deepEqual(calls.slice(0, 8), [7, 6, 5, 4, 3, 2, 1, 7]);
  const rows = new Set([7, 6, 5, 4, 3, 2, 1].flatMap((a) => [0, 1, 2, 3].map((i) => 4 * (a - 1) + i)).filter((r) => r <= 24));
  assert.equal(rows.size, 25, "the seven parts cover the screen");
  // the old recipe: $D018 changes at the next call
  const flip = "        lda $d018\n        eor #$10            ; ... and show that screen ($C000 or $C400) in the same frame\n        sta $d018\n";
  assert.ok(body.includes(flip));
  const late = body.replace(flip, "        inc $03\n").replace("scroll: ", "scroll: lda $03\n        beq now\n        lda #0\n        sta $03\n        lda $d018\n        eor #$10\n        sta $d018\nnow:    ");
  const old = scrollPositions(late).positions;
  assert.ok(old.some((x, i) => i > 0 && x - old[i - 1] === 7), "the late flip jumps back 7 pixels");
});

knowledgeTest(["GDEV-060"], "the joystick edge snippet reports newly pressed bits once and the current state", (t) => {
  if (noAsm) return skipOrFail64tass(t, noAsm);
  const body = blockWith(doc, "joy_cur");
  const { prg, labels } = assemble64tass(`joy_cur = $02\njoy_prev = $03\njoy_edge = $04\n* = $0810\nread:\n${body}\n        rts\n`);
  const cpu = cpuWithPrg(prg);
  const steps = [[0xff, 0x00, 0x00], [0xfe, 0x01, 0x01], [0xfe, 0x01, 0x00], [0xee, 0x11, 0x10], [0xff, 0x00, 0x00], [0xef, 0x10, 0x10]];
  for (const [port, cur, edge] of steps) {
    cpu.mem[0xdc00] = port;
    cpu.call(labels.get("read"), {});
    assert.deepEqual([cpu.mem[0x02], cpu.mem[0x04]], [cur, edge], `port ${port.toString(16)}`);
  }
});

knowledgeTest(["GDEV-047"], "the unrolled copy lda abs,x / sta abs,x costs 9 cycles per byte and 8640 cycles for 24 rows", (t) => {
  if (noAsm) return skipOrFail64tass(t, noAsm);
  const { prg, labels } = assemble64tass("* = $0810\ncp: lda $c001,x\n sta $c401,x\n rts\n");
  const cpu = cpuWithPrg(prg);
  const cycles = cpu.call(labels.get("cp"), { x: 0 }) - 6; // minus RTS
  assert.equal(cycles, 9);
  assert.equal(24 * 40 * cycles, 8640);
  assert.equal(cpu.call(labels.get("cp"), { x: 0xff }) - 6, 10, "the load crosses a page: one more cycle, the store never pays it");
});

// --- bitmap formulas -----------------------------------------------------------------------------------------------
knowledgeTest(["GDEV-114"], "bitmap byte and bit positions of the document's formulas equal the 8x8 cell layout", () => {
  for (const text of ["`base + 40 * (y AND 248) + (y AND 7) + (x AND 504)`", "bit `7 - (x AND 7)`", "`base + 40 * (y AND 248) + (y AND 7) + 2 * (x AND 252)`", "bit pair `(3 - (x AND 3)) * 2`"]) assert.ok(doc.includes(text), text);
  for (let y = 0; y < 200; y += 1) {
    for (let x = 0; x < 320; x += 1) {
      const cell = (y >> 3) * 40 + (x >> 3);
      assert.equal(40 * (y & 248) + (y & 7) + (x & 504), cell * 8 + (y & 7));
      assert.equal(7 - (x & 7), 7 - (x % 8));
    }
    for (let x = 0; x < 160; x += 1) {
      const cell = (y >> 3) * 40 + (x >> 2);
      assert.equal(40 * (y & 248) + (y & 7) + 2 * (x & 252), cell * 8 + (y & 7));
    }
  }
});

knowledgeTest(["GDEV-113", "GDEV-028"], "register values of the bitmap and open-border snippets decode as the comments say", () => {
  const bit = (v, n) => (v >> n) & 1;
  const D011 = { BMM: 5, DEN: 4, RSEL: 3, ECM: 6, RST8: 7 };
  const v3b = 0x3b;
  assert.deepEqual([bit(v3b, D011.BMM), bit(v3b, D011.DEN), bit(v3b, D011.RSEL), v3b & 7, bit(v3b, D011.RST8)], [1, 1, 1, 3, 0]);
  const v13 = 0x13, v1b = 0x1b;
  assert.deepEqual([bit(v13, D011.DEN), bit(v13, D011.RSEL), v13 & 7, bit(v13, 7)], [1, 0, 3, 0]);
  assert.deepEqual([bit(v1b, D011.DEN), bit(v1b, D011.RSEL), v1b & 7, bit(v1b, 7)], [1, 1, 3, 0]);
  assert.equal(0x18 & 0x10, 0x10, "$D016 $18 sets MCM (bit 4)");
  assert.equal(0x18 & 0x08, 0x08, "$D016 $18 sets CSEL (bit 3)");
  assert.equal((0x18 >> 4) * 0x400, 0x0400, "$D018 $18: screen at $0400");
  assert.equal(((0x18 >> 3) & 1) * 0x2000, 0x2000, "$D018 $18: bitmap at $2000");
  assert.ok(doc.includes("lda #$3b") && doc.includes("lda #$13") && doc.includes("lda #$1b"));
});

knowledgeTest(["GDEV-024", "GDEV-025", "GDEV-026"], "vertical border compare lines of VICE 3.10 give the document's open-border windows", () => {
  const vice = JSON.parse(fs.readFileSync(new URL("../fixtures/knowledge/gamedev-1/vice-3.10-vic.json", import.meta.url), "utf8"));
  // When VICE_SOURCE_DIR names the VICE 3.10 source the compare lines are parsed from viciitypes.h and must match the fixture.
  const header = process.env.VICE_SOURCE_DIR ? path.join(process.env.VICE_SOURCE_DIR, "src/viciisc/viciitypes.h") : null;
  if (header && fs.existsSync(header)) {
    const text = fs.readFileSync(header, "utf8");
    const line = (name) => Number(new RegExp(`#define\\s+${name}\\s+(0x[0-9a-fA-F]+|\\d+)`).exec(text)?.[1]);
    assert.deepEqual([line("VICII_25ROW_START_LINE"), line("VICII_25ROW_STOP_LINE"), line("VICII_24ROW_START_LINE"), line("VICII_24ROW_STOP_LINE")], [51, 251, 55, 247], "viciitypes.h");
  }
  const { rsel1, rsel0 } = vice.verticalBorder;
  assert.deepEqual([rsel1.top, rsel1.bottom, rsel0.top, rsel0.bottom], [51, 251, 55, 247]);
  // switching to RSEL=0 after line 247 and before line 251 skips both bottom compares
  const window = [rsel0.bottom + 1, rsel1.bottom - 1];
  assert.deepEqual(window, [248, 250]);
  // RSEL 0 -> 1 between the two top compares leaves the border on
  assert.deepEqual([rsel1.top + 1, rsel0.top - 1], [52, 54]);
  assert.ok(doc.includes("lines 248-250") && doc.includes("lines 52-54") && doc.includes("line 251") && doc.includes("line 247"));
});

knowledgeTest(["GDEV-708"], "6567R56A tune speed and the one-in-six skip rate (calculation from the 64 x 262 frame)", () => {
  const fps = CLOCK.ntsc / FRAME.ntscOld;
  const palFps = CLOCK.pal / FRAME.pal;
  assert.equal(fps.toFixed(2), "60.99");
  assert.equal(((fps / palFps - 1) * 100).toFixed(1), "21.7");
  const skipped = (fps * 5) / 6;
  assert.equal(skipped.toFixed(1), "50.8");
  assert.equal(((skipped / palFps - 1) * 100).toFixed(1), "1.4");
  for (const text of ["6567R56A", "60.99 frames per second", "21.7 % fast", "50.8 calls per second", "1.4 % fast"]) assert.ok(doc.includes(text), text);
});
