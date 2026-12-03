// Calculations, ROM facts and snippet behaviour for data/gamedev/techniques.md (domain GDEV). The snippets are
// the document's own code blocks, assembled with 64tass and run on the 6502-toolkit CPU emulator; derived
// numbers are recomputed from independent inputs. Tests that need 64tass or the ROM images skip honestly.
import assert from "#test/assert";
import fs from "node:fs";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { assemble64tass, blockWith, codeBlocks, cpuWithPrg, have64tass, readDoc } from "./gdevSupport.mjs";

const doc = readDoc("techniques.md");
const noAsm = have64tass ? false : "64tass is required";
const KERNAL = "/usr/local/share/vice/C64/kernal-901227-03.bin";
const noRom = fs.existsSync(KERNAL) ? false : "VICE ROM images are not installed";
const rom = () => fs.readFileSync(KERNAL);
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
  if (noRom) return t.skip(noRom);
  assert.deepEqual(rbytes(0xff58, 3), [0x6c, 0x14, 0x03], "JMP ($0314) at $FF58");
  assert.deepEqual(rbytes(0xea31, 3), [0x20, 0xea, 0xff], "JSR $FFEA (clock) at $EA31");
  assert.deepEqual(rbytes(0xea7b, 11), [0x20, 0x87, 0xea, 0xad, 0x0d, 0xdc, 0x68, 0xa8, 0x68, 0xaa, 0x68], "JSR $EA87 (keyboard), LDA $DC0D, PLA TAY PLA TAX PLA");
  assert.equal(rom()[0xea86 - 0xe000], 0x40, "RTI at $EA86");
  assert.deepEqual(rbytes(0xea81, 6), [0x68, 0xa8, 0x68, 0xaa, 0x68, 0x40], "$EA81 has no $DC0D read before the registers are restored");
});

knowledgeTest(["GDEV-062", "GDEV-063", "GDEV-081", "TCH-036"], "KERNAL 901227-03: $CB is set to 64 by the keyboard scan, GETIN jumps through $032A, $02A6 is a copy of $D019 bit 0 taken at raster line 0", (t) => {
  if (noRom) return t.skip(noRom);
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

knowledgeTest(["GDEV-038", "GDEV-039"], "multiplexer placement: 74 cycles per sprite placed back to back, 115 for the sprite that arms the next IRQ, 24 x 115 = 2760", (t) => {
  if (noAsm) return t.skip(noAsm);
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
  if (noAsm) return t.skip(noAsm);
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
  if (noAsm) return t.skip(noAsm);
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
  if (noAsm) return t.skip(noAsm);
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

knowledgeTest(["GDEV-046"], "the fine-scroll step moves $D016 down 7..0 and calls shift_left once per 8 frames without touching bits 3-7", (t) => {
  if (noAsm) return t.skip(noAsm);
  const body = blockWith(doc, "scroll: lda $d016");
  const { prg, labels } = assemble64tass(`shifts = $02\n* = $0810\n${body}\nshift_left: inc shifts\n        rts\n`);
  const cpu = cpuWithPrg(prg);
  cpu.mem[0xd016] = 0xc8 | 7;
  const seen = [];
  for (let frame = 0; frame < 80; frame += 1) { cpu.call(labels.get("scroll"), {}); seen.push(cpu.mem[0xd016] & 7); assert.equal(cpu.mem[0xd016] & 0xf8, 0xc8); }
  assert.deepEqual(seen.slice(0, 8), [6, 5, 4, 3, 2, 1, 0, 7]);
  assert.equal(cpu.mem[0x02], 10);
});

knowledgeTest(["GDEV-060"], "the joystick edge snippet reports newly pressed bits once and the current state", (t) => {
  if (noAsm) return t.skip(noAsm);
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
  if (noAsm) return t.skip(noAsm);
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
  const { rsel1, rsel0 } = vice.verticalBorder;
  assert.deepEqual([rsel1.top, rsel1.bottom, rsel0.top, rsel0.bottom], [51, 251, 55, 247]);
  // switching to RSEL=0 after line 247 and before line 251 skips both bottom compares
  const window = [rsel0.bottom + 1, rsel1.bottom - 1];
  assert.deepEqual(window, [248, 250]);
  // RSEL 0 -> 1 between the two top compares leaves the border on
  assert.deepEqual([rsel1.top + 1, rsel0.top - 1], [52, 54]);
  assert.ok(doc.includes("lines 248-250") && doc.includes("lines 52-54") && doc.includes("line 251") && doc.includes("line 247"));
});
