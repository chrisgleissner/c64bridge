// data/gamedev/architecture.md and data/gamedev/index.md against independent oracles:
// the crystal clocks and line counts of the VIC-II variants, the committed raw benchmark data
// (data/ultimate/bench/results/*.json, measured 2026-11-13), the VICE 3.10 memory configuration table,
// the KERNAL-03 image, the 6502 CPU model of sidwave, and the pinned firmware makefiles.
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { romSearchDirectories, skipOrFail } from "../helpers/knowledgeVice.mjs";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";
import { Cpu6502 } from "../../node_modules/sidwave/dist/sidwaveEmulator.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const architecture = read("data/gamedev/architecture.md");
const index = read("data/gamedev/index.md");
const num = (text) => Number(String(text).replace(/[^0-9.]/g, ""));
const hexNum = (text) => parseInt(String(text).replace("$", ""), 16);

/** Cells of the table row whose first cell starts with `label`. */
export function rowCells(markdown, label) {
  const line = markdown.split("\n").find((l) => l.startsWith(`| ${label}`));
  if (!line) throw new Error(`no table row "${label}"`);
  return line.replace(/<!--.*?-->/g, "").split("|").slice(1, -1).map((c) => c.trim());
}

// ---------------------------------------------------------------------------------------------- frame budget
// Oracle: the crystal frequencies and the line structure of the VIC-II (6569 PAL, 6567R8 NTSC).
const VIC = {
  pal: { clock: 17_734_475 / 18, cyclesPerLine: 63, lines: 312 },
  ntsc: { clock: 14_318_181.818 / 14, cyclesPerLine: 65, lines: 263 },
};

/** Differences between the "Frame budget" table of the document and the oracle. */
export function budgetProblems(markdown, oracle = VIC) {
  const problems = [];
  const clock = rowCells(markdown, "CPU clock");
  const lineCells = rowCells(markdown, "Cycles per line x lines");
  const frameCells = rowCells(markdown, "Cycles per frame");
  const rateCells = rowCells(markdown, "Frame rate");
  [["pal", 1], ["ntsc", 2]].forEach(([std, col]) => {
    const o = oracle[std];
    const docClock = num(clock[col]);
    if (Math.abs(docClock - o.clock) >= 1) problems.push(`${std} clock ${docClock} vs ${o.clock.toFixed(2)}`);
    const [perLine, lines] = lineCells[col].split("x").map((x) => num(x));
    if (perLine !== o.cyclesPerLine || lines !== o.lines) problems.push(`${std} lines ${lineCells[col]} vs ${o.cyclesPerLine} x ${o.lines}`);
    if (num(frameCells[col]) !== o.cyclesPerLine * o.lines) problems.push(`${std} cycles per frame ${frameCells[col]} vs ${o.cyclesPerLine * o.lines}`);
    const rate = num(rateCells[col]);
    if (rate !== Number((docClock / (o.cyclesPerLine * o.lines)).toFixed(3))) problems.push(`${std} frame rate ${rate}`);
  });
  return problems;
}

knowledgeTest(["GDEV-505", "GDEV-506", "GDEV-507", "GDEV-508"], "PAL and NTSC clock, lines, cycles per frame and frame rate follow from the crystals and the line structure", () => {
  assert.deepEqual(budgetProblems(architecture), []);
  // Negative cases: a wrong frame length and a wrong line count are reported.
  assert.ok(budgetProblems(architecture.replace("| 19,656 | 17,095 |", "| 19,665 | 17,095 |")).length > 0);
  assert.ok(budgetProblems(architecture.replace("| 63 x 312 |", "| 63 x 313 |")).length > 0);
  assert.ok(budgetProblems(architecture.replace("| 50.125 Hz |", "| 50.12 Hz |")).length > 0);
  assert.ok(budgetProblems(architecture.replace("| 985,248 Hz |", "| 985,000 Hz |")).length > 0);
});

knowledgeTest(["GDEV-049", "GDEV-513"], "25 bad lines in lines $30-$F7 at Y scroll 3, and 112 PAL lines outside the 200 display lines", () => {
  const badLines = [];
  for (let line = 0x30; line <= 0xf7; line += 1) if ((line & 7) === 3) badLines.push(line);
  assert.equal(badLines.length, 25);
  assert.equal(VIC.pal.lines - 200, 112);
  assert.match(architecture, /25 badlines in lines `\$30`-`\$F7`/);
  const bad = (yscroll) => { const l = []; for (let line = 0x30; line <= 0xf7; line += 1) if ((line & 7) === yscroll) l.push(line); return l; };
  // Bad lines of Y scroll 3 all lie in the 200 display lines 51-250; Y scroll 0 puts one on line 48, outside them (review m2).
  assert.ok(bad(3).every((l) => l >= 51 && l <= 250));
  assert.deepEqual([bad(3)[0], bad(3).at(-1)], [51, 243]);
  assert.deepEqual(bad(0).filter((l) => l < 51 || l > 250), [48]);
  assert.match(architecture, /With Y scroll 3 \(the default\) all 25 bad lines lie in lines 51-243, so the 112 PAL lines outside the 200 display lines \(312 - 200\) have none/);
  assert.match(architecture, /Y scroll 0 puts one on line 48/);
});

knowledgeTest(["GDEV-510"], "NTSC 6567R56A has 64 x 262 = 16,768 cycles per frame", () => {
  assert.equal(64 * 262, 16_768);
  assert.match(architecture, /6567R56A: 64 x 262 = 16,768 cycles/);
  assert.equal(65 * 312, 20_280, "PAL-N: 65 cycles on 312 lines");
});

// ---------------------------------------------------------------------------------------------- benchmark table
const bench = {
  u64: JSON.parse(read("data/ultimate/bench/results/ultimate-64-2026-11-13.json")),
  c64u: JSON.parse(read("data/ultimate/bench/results/c64u-2026-11-13.json")),
};
const cyclesPerFrame = (device, run, mhz, cond) => {
  const point = bench[device].runs[run].points.find((p) => p.mhz === mhz && p.cond === cond && p.load === "RAM lda");
  if (!point) throw new Error(`${device} ${run} ${mhz} MHz ${cond}: no point`);
  return point.cyclesPerFrame;
};

/** Raw values of one document row: blank, on, on + sprites, on + sprites with $D031 bit 7 set. */
export function rawRow(device, mhz) {
  return [
    cyclesPerFrame(device, "cpu-regs-all", mhz, "screen blank"),
    cyclesPerFrame(device, "cpu-regs-all", mhz, "screen on"),
    cyclesPerFrame(device, "cpu-regs-all", mhz, "on+8 sprites"),
    cyclesPerFrame(device, "cpu-regs-badbit80", mhz, "on+8 sprites"),
  ];
}

const BUDGET_ROWS = [["1 MHz", "u64", 1], ["U64 12 MHz", "u64", 12], ["U64 48 MHz", "u64", 48], ["C64U 14 MHz", "c64u", 14], ["C64U 64 MHz", "c64u", 64]];

/** Rows of the MODERN budget table that differ from the raw data. */
export function benchTableProblems(markdown) {
  const problems = [];
  for (const [label, device, mhz] of BUDGET_ROWS) {
    const cells = rowCells(markdown, label).slice(1).map(num);
    const raw = rawRow(device, mhz);
    if (JSON.stringify(cells) !== JSON.stringify(raw)) problems.push(`${label}: document ${cells} raw ${raw}`);
  }
  return problems;
}

knowledgeTest(["GDEV-516", "GDEV-705"], "the MODERN budget table equals the committed raw benchmark data", () => {
  assert.deepEqual(benchTableProblems(architecture), []);
  assert.equal(rawRow("c64u", 1).join(), rawRow("u64", 1).join(), "the 1 MHz row is the same on both devices");
  // Negative case: one changed digit is reported.
  assert.ok(benchTableProblems(architecture.replace("1,238,387", "1,238,388")).length > 0);
});

knowledgeTest(["GDEV-512", "GDEV-514"], "bad lines cost 1,081 cycles (43.2 each) and eight sprites 802 (blank) or 792 (screen on) cycles; the free-cycle figures follow", () => {
  const blank = cyclesPerFrame("u64", "cpu-regs-all", 1, "screen blank");
  const on = cyclesPerFrame("u64", "cpu-regs-all", 1, "screen on");
  const sprites = cyclesPerFrame("u64", "cpu-regs-all", 1, "on+8 sprites");
  const blankSprites = cyclesPerFrame("u64", "cpu-regs-all", 1, "blank+8 sprites");
  assert.equal(blank - on, 1081);
  assert.equal((1081 / 25).toFixed(1), "43.2");
  assert.equal(blank - blankSprites, 802);
  assert.equal(on - sprites, 792);
  assert.equal(sprites, 17_783);
  assert.equal(17_095 - 1081 - 802, 15_212, "the derived NTSC value named in the document");
  assert.match(architecture, /PAL 17,783 \(19,656 - 1,081 - 792, bench; not verified\)/);
  assert.match(architecture, /NTSC 15,219 .*the value 15,212 derived from 17,095 - 1,081 - 802/);
  // The index quotes the same two figures.
  assert.match(index, /budget 17,783 cycles per PAL frame/);
  assert.match(index, /15,219 on NTSC/);
  // Negative case: the old wording "a further 802" for the screen-on case would not give 17,783.
  assert.notEqual(blank - 1081 - 802, 17_783);
});

// The bench takes its frame records at program start, at 1 MHz, where they read one tick above 63 x 312 (bench README,
// counting convention); the turbo figure of the document comes from the turbo-probe case (frames at all 16 indices).
knowledgeTest(["GDEV-515"], "the frame length is 63 x 312 = 19,656 CIA timer ticks; the 1 MHz bench records read 19,657", () => {
  for (const device of ["u64", "c64u"]) {
    for (const [name, run] of Object.entries(bench[device].runs)) {
      if (!name.startsWith("cpu-")) continue;
      assert.equal(run.frameTicksMedian, 63 * 312 + 1, `${device} ${name}`);
    }
  }
  assert.match(architecture, /a frame lasts 19,656 CIA timer ticks \(63 x 312\), within the few ticks of delay of the polling loop that times it/);
});

knowledgeTest(["GDEV-517", "GDEV-518"], "bad lines cost 5.4 to 5.5 %, eight sprites with the screen on a further 4.0 to 4.1 % (4.2 to 4.4 % of the screen-on figure), bit 7 leaves at most 0.2 %; 48 and 64 MHz are 47 and 63 times PHI2", () => {
  const stats = { bad: [], sprites: [], spritesOfOn: [], remaining: [] };
  for (const device of ["u64", "c64u"]) {
    const points = bench[device].runs["cpu-regs-all"].points.filter((p) => p.load === "RAM lda");
    for (const mhz of [...new Set(points.map((p) => p.mhz))]) {
      const blank = cyclesPerFrame(device, "cpu-regs-all", mhz, "screen blank");
      const on = cyclesPerFrame(device, "cpu-regs-all", mhz, "screen on");
      const sprites = cyclesPerFrame(device, "cpu-regs-all", mhz, "on+8 sprites");
      stats.bad.push(((blank - on) / blank) * 100);
      stats.sprites.push(((on - sprites) / blank) * 100);
      stats.spritesOfOn.push(((on - sprites) / on) * 100);
    }
    for (const p of bench[device].runs["cpu-regs-badbit80"].points.filter((q) => q.load === "RAM lda" && q.cond === "on+8 sprites")) {
      const blank = cyclesPerFrame(device, "cpu-regs-badbit80", p.mhz, "screen blank");
      stats.remaining.push(((blank - p.cyclesPerFrame) / blank) * 100);
    }
  }
  const range = (xs) => [Math.min(...xs), Math.max(...xs)].map((x) => Number(x.toFixed(1)));
  assert.deepEqual(range(stats.bad), [5.4, 5.5]);
  assert.deepEqual(range(stats.sprites), [4.0, 4.1]);
  assert.ok(Math.max(...stats.remaining) <= 0.2, `remaining loss ${Math.max(...stats.remaining)}`);
  assert.equal(stats.remaining.length, 6, "bit 7 was measured at 1 MHz, 12 or 14 MHz and the top setting on both devices");
  assert.equal(Math.round(cyclesPerFrame("u64", "cpu-regs-all", 48, "screen blank") / 19_656), 47);
  assert.equal(Math.round(cyclesPerFrame("c64u", "cpu-regs-all", 64, "screen blank") / 19_656), 63);
  assert.match(architecture, /5\.4 to 5\.5 % of the blanked-screen figure/);
  // Sprites with the screen on, on top of the bad lines: as a share of the blanked figure (above) and of the screen-on one.
  assert.deepEqual(range(stats.spritesOfOn), [4.2, 4.4]);
  assert.match(architecture, /eight double-height sprites with the screen on a further 4\.0 to 4\.1 % of the blanked-screen figure, on top of the bad lines \(4\.2 to 4\.4 % of the screen-on figure\)/);
});

// ---------------------------------------------------------------------------------------------- the frame loop
/** The listing under "Frame loop that plays identically", as named-label source for the built-in assembler. */
export function frameLoopSource(markdown, { named = true } = {}) {
  const at = markdown.indexOf("Frame loop that plays identically");
  const fence = /```\n([\s\S]*?)```/.exec(markdown.slice(at));
  if (!fence) throw new Error("frame loop listing not found");
  let code = fence[1];
  if (named) {
    code = code
      .replace(/bcc \+/, "bcc skip")
      .replace(/^\+(\s+)sta steps/m, "skip$1sta steps")
      .replace(/^-(\s+)jsr update/m, "again$1jsr update")
      .replace(/bne -/, "bne again");
  }
  return code;
}

const FRAME = 0xc800, SEEN = 0xc801, STEPS = 0xc802, NOW = 0xc803, UPDATES = 0xc810, RENDERS = 0xc811;
const LOOP_HEADER = `* = $c000
frame = $c800
seen = $c801
steps = $c802
now = $c803
`;
const LOOP_FOOTER = `
update  inc $c810
        rts
render  inc $c811
        rts
`;

/** Runs the loop on the sidwave 6502 model. `onFrameRead(n)` is called at every read of `frame` and may change memory (an IRQ). */
function runFrameLoop(source, { seen, frame, passes, onFrameRead = () => {} }) {
  const { prg } = assemblyToPrgDetailed(LOOP_HEADER + source + LOOP_FOOTER);
  const mem = new Uint8Array(0x10000);
  mem.set(prg.subarray(2), 0xc000);
  mem[SEEN] = seen;
  mem[FRAME] = frame;
  let reads = 0;
  const cpu = new Cpu6502(mem, {
    read: (address) => {
      if (address !== FRAME) return undefined;
      const value = mem[FRAME];
      reads += 1;
      onFrameRead(reads, mem); // an IRQ that fires after this read: the next read sees the new value
      return value;
    },
    write: () => {},
  });
  cpu.pc = 0xc000;
  cpu.sp = 0xff;
  let guard = 0;
  while (mem[RENDERS] < passes && guard < 20_000) { cpu.step(); guard += 1; }
  return { updates: mem[UPDATES], renders: mem[RENDERS], seen: mem[SEEN], steps: mem[STEPS], idle: mem[RENDERS] < passes };
}

knowledgeTest(["GDEV-502", "GDEV-504"], "the frame loop runs one update per elapsed frame, at most 4, across the 8-bit wrap, and idles when no frame elapsed", () => {
  const source = frameLoopSource(architecture);
  for (const [seen, frame] of [[10, 11], [10, 13], [10, 14], [10, 20], [250, 3], [255, 0], [0, 255]]) {
    const elapsed = (frame - seen) & 0xff;
    const result = runFrameLoop(source, { seen, frame, passes: 1 });
    assert.equal(result.updates, Math.min(elapsed, 4), `seen ${seen}, frame ${frame}`);
    assert.equal(result.seen, frame, "the dropped frames are not caught up later");
  }
  const idle = runFrameLoop(source, { seen: 7, frame: 7, passes: 1 });
  assert.equal(idle.idle, true);
  assert.equal(idle.updates, 0);
  // Negative case: a cap of 5 would not satisfy the document.
  assert.notEqual(runFrameLoop(source.replace("cmp #4", "cmp #5").replace("lda #4", "lda #5"), { seen: 10, frame: 20, passes: 1 }).updates, 4);
});

/** The listing as it was before GDEV-503: it reads `frame` twice. */
const TWO_READ_LOOP = `loop    lda frame
        sec
        sbc seen
        beq loop
        cmp #4
        bcc skip
        lda #4
skip    sta steps
        lda frame
        sta seen
again   jsr update
        dec steps
        bne again
        jsr render
        jmp loop
`;

knowledgeTest(["GDEV-503"], "reading frame once loses no frame when the IRQ increments it between two reads; the two-read form loses one", () => {
  const source = frameLoopSource(architecture);
  // The IRQ fires right after the first read of `frame` in the first pass.
  const irqAfterFirstRead = (reads, mem) => { if (reads === 1) mem[FRAME] = (mem[FRAME] + 1) & 0xff; };
  const once = runFrameLoop(source, { seen: 10, frame: 12, passes: 2, onFrameRead: irqAfterFirstRead });
  // Frames 11, 12 (first pass) and 13 (second pass): three updates.
  assert.equal(once.updates, 3);
  const twice = runFrameLoop(TWO_READ_LOOP, { seen: 10, frame: 12, passes: 2, onFrameRead: irqAfterFirstRead });
  assert.equal(twice.updates, 2, "the two-read loop loses frame 13");
  assert.match(source, /sta now/);
});

knowledgeTest(["GDEV-502"], "the frame loop listing assembles with 64tass to the same bytes as the built-in assembler (named labels)", (t) => {
  const probe = spawnSync("64tass", ["--version"], { encoding: "utf8" });
  if (probe.error) return skipOrFail(t, "64tass is not installed");
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "gdev-loop-"));
  try {
    const anonymous = LOOP_HEADER + frameLoopSource(architecture, { named: false }) + LOOP_FOOTER;
    fs.writeFileSync(path.join(dir, "a.asm"), anonymous);
    const run = spawnSync("64tass", ["-a", "-o", path.join(dir, "a.prg"), path.join(dir, "a.asm")], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const tass = fs.readFileSync(path.join(dir, "a.prg"));
    const builtin = assemblyToPrgDetailed(LOOP_HEADER + frameLoopSource(architecture) + LOOP_FOOTER).prg;
    assert.equal(Buffer.compare(tass, Buffer.from(builtin)), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------- VIC banks and $01
// Oracle: VICE 3.10 src/c64/c64meminit.c lines 45-92 (configuration table, cartridge lines inactive), $A000 / $D000 / $E000.
const VICE_CONFIG = { 0: ["ram", "ram", "ram"], 1: ["ram", "chr", "ram"], 2: ["ram", "chr", "ker"], 3: ["bas", "chr", "ker"], 4: ["ram", "ram", "ram"], 5: ["ram", "io", "ram"], 6: ["ram", "io", "ker"], 7: ["bas", "io", "ker"] };
const NAME = { RAM: "ram", CHAR: "chr", KERNAL: "ker", BASIC: "bas", IO: "io" };

/** Rows of the "$01 low three bits" line that differ from the oracle. */
export function port01Problems(markdown, oracle = VICE_CONFIG) {
  const line = markdown.split("\n").find((l) => l.startsWith("- `$01` low three bits"));
  if (!line) throw new Error("line not found");
  const problems = [];
  const rows = [...line.matchAll(/`%([01]{3})` ([A-Z]+)\/([A-Z]+)\/([A-Z]+)/g)];
  if (rows.length !== 8) problems.push(`${rows.length} rows`);
  for (const [, bits, a, d, e] of rows) {
    const want = oracle[parseInt(bits, 2)];
    const got = [NAME[a], NAME[d], NAME[e]];
    if (want.join() !== got.join()) problems.push(`%${bits}: document ${got} oracle ${want}`);
  }
  return problems;
}

knowledgeTest(["GDEV-526"], "the $01 low-three-bits table equals the VICE memory configuration table", () => {
  assert.deepEqual(port01Problems(architecture), []);
  const broken = { ...VICE_CONFIG, 4: ["ram", "io", "ram"] };
  assert.ok(port01Problems(architecture, broken).length > 0, "a table with %100 = I/O is rejected");
});

knowledgeTest(["GDEV-525"], "the named $01 values ($37 default ... $31-$33) match the configuration table", () => {
  const line = architecture.split("\n").find((l) => l.startsWith("- `$01` (bits 0-2"));
  assert.ok(line);
  const config = (value) => VICE_CONFIG[value & 7];
  assert.deepEqual(config(0x37), ["bas", "io", "ker"]);
  assert.deepEqual(config(0x36), ["ram", "io", "ker"], "BASIC off");
  assert.deepEqual(config(0x35), ["ram", "io", "ram"], "I/O only");
  assert.deepEqual(config(0x34), ["ram", "ram", "ram"], "all RAM");
  for (const value of [0x31, 0x32, 0x33]) assert.equal(config(value)[1], "chr", `$${value.toString(16)} exposes the character ROM`);
  for (const phrase of ["`$37` BASIC+KERNAL+I/O (default)", "`$36` BASIC off", "`$35` I/O only", "`$34` all RAM", "`$31`, `$32` and `$33` expose char ROM"]) assert.ok(line.includes(phrase), phrase);
});

knowledgeTest(["GDEV-519", "GDEV-520", "GDEV-521", "GDEV-522"], "VIC bank table: $DD00 bits 0-1 are the inverted bank number, ranges are 16 KB, the character ROM shows in banks 0 and 2 at +$1000", () => {
  const rows = architecture.split("\n").filter((l) => /^\| [0-3] \| `%[01]{2}` \|/.test(l));
  assert.equal(rows.length, 4);
  for (const row of rows) {
    const cells = row.replace(/<!--.*?-->/g, "").split("|").slice(1, -1).map((c) => c.trim());
    const bank = Number(cells[0]);
    assert.equal(cells[1], `\`%${((~bank) & 3).toString(2).padStart(2, "0")}\``, `bank ${bank} $DD00 bits`);
    const [from, to] = cells[2].replace(/`/g, "").split("-").map(hexNum);
    assert.equal(from, bank * 0x4000);
    assert.equal(to, bank * 0x4000 + 0x3fff);
    const charRom = bank === 0 || bank === 2;
    assert.equal(/character ROM at `\$([0-9A-F]{4})-\$([0-9A-F]{4})`/.test(cells[3]), charRom, `bank ${bank} note: ${cells[3]}`);
    if (charRom) assert.ok(cells[3].includes(`$${(from + 0x1000).toString(16).toUpperCase().padStart(4, "0")}-$${(from + 0x1fff).toString(16).toUpperCase().padStart(4, "0")}`), cells[3]);
  }
});

// ---------------------------------------------------------------------------------------------- memory map template A
knowledgeTest(["GDEV-532", "GDEV-533", "GDEV-534", "GDEV-535"], "template A ranges do not overlap, sizes and shape counts follow from the addresses", () => {
  const start = architecture.indexOf("### A. Stock 64 KB game");
  const end = architecture.indexOf("### B.");
  const rows = architecture.slice(start, end).split("\n").filter((l) => /^\| `\$/.test(l));
  const spans = [];
  for (const row of rows) {
    const cells = row.replace(/<!--.*?-->/g, "").split("|").slice(1, -1).map((c) => c.trim());
    for (const part of cells[0].split("/").map((p) => p.trim())) {
      const m = /^`\$([0-9A-F]{4})(?:-\$([0-9A-F]{4}))?`$/.exec(part);
      assert.ok(m, part);
      spans.push([parseInt(m[1], 16), parseInt(m[2] ?? m[1], 16), cells[1]]);
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < spans.length; i += 1) assert.ok(spans[i][0] > spans[i - 1][1], `overlap ${spans[i - 1]} / ${spans[i]}`);
  const byStart = new Map(spans.map((s) => [s[0], s]));
  assert.equal(0x8fff - 0x0900 + 1, 34_560);
  assert.ok(byStart.get(0x0900)[2].includes("34,560 bytes"));
  assert.equal((0xdfff - 0xd000 + 1) / 64, 64, "up to 64 sprite shapes under I/O");
  assert.equal((0x10000 - 0xe000) / 64, 128, "128 shape slots at $E000-$FFFF");
  assert.ok(0xfffa >= 0xffc0, "the vectors lie in shape 127 ($FFC0-$FFFF), so 127 shapes remain");
  assert.equal(0xc000 + 0x3f8, 0xc3f8, "screen 0 pointers");
  assert.ok(architecture.includes("pointers `$C3F8`"));
  assert.ok(byStart.get(0xe000)[2].includes("up to 127 sprite shapes"));
  assert.ok(byStart.get(0xd000)[2].includes("up to 64"));
});

// ---------------------------------------------------------------------------------------------- ROM facts
const romDirs = romSearchDirectories().map((d) => path.join(d, "C64"));
const romFile = (name) => romDirs.map((d) => path.join(d, name)).find((f) => fs.existsSync(f));
const sources = JSON.parse(read("test/fixtures/knowledge/rom-facts.json"));
const ops = JSON.parse(read("test/fixtures/knowledge/cpu-mem/opcodes-vice-3.10.json")).opcodes;

function loadRom(code) {
  const file = romFile(sources.sources[code].file);
  if (!file) return undefined;
  const bytes = fs.readFileSync(file);
  assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), sources.sources[code].sha256, `${code} hash`);
  return bytes;
}

/** Zero-page accesses (address of the instruction, mnemonic, zero-page address) of the KERNAL code ranges from $E4D3 on. */
export function kernalZeroPageAccesses(rom, ranges = sources.code.ranges) {
  const found = [];
  for (const [from, to] of ranges.map(([a, b]) => [hexNum(a), hexNum(b)])) {
    if (from < 0xe000) continue;
    let pc = from;
    while (pc <= to) {
      const op = ops[rom[pc - 0xe000]];
      if (pc + op.length - 1 > to) break;
      let zp;
      if (["ZERO_PAGE", "ZERO_PAGE_X", "ZERO_PAGE_Y", "INDIRECT_X", "INDIRECT_Y"].includes(op.mode)) zp = rom[pc + 1 - 0xe000];
      else if (["ABSOLUTE", "ABSOLUTE_X", "ABSOLUTE_Y"].includes(op.mode)) {
        const address = rom[pc + 1 - 0xe000] | (rom[pc + 2 - 0xe000] << 8);
        if (address < 0x100) zp = address;
      }
      if (zp !== undefined && pc >= 0xe4d3) found.push({ pc, mnemonic: op.mnemonic, zp });
      pc += op.length;
    }
  }
  return found;
}

knowledgeTest(["GDEV-530", "GDEV-529"], "KERNAL-03 code from $E4D3 touches $02-$8F and $FF only in the RAM clear ($FD53) and two BIT skips; $FB-$FE never; $F7-$FA only near RS-232 variables", (t) => {
  const rom = loadRom("KERNAL-03");
  if (!rom) return skipOrFail(t, "the KERNAL-03 image is not installed");
  const hits = kernalZeroPageAccesses(rom);
  const basic = hits.filter((h) => (h.zp >= 0x02 && h.zp <= 0x8f) || h.zp === 0xff);
  assert.deepEqual(basic.map((h) => [h.pc.toString(16), h.mnemonic, h.zp]), [
    ["f5a8", "BIT", 0x18], ["f68c", "BIT", 0x18], ["fd53", "STA", 0x02],
  ]);
  assert.deepEqual(hits.filter((h) => h.zp >= 0xfb && h.zp <= 0xfe), []);
  const rs232 = hits.filter((h) => h.zp >= 0xf7 && h.zp <= 0xfa);
  assert.ok(rs232.length > 0);
  const close = hexNum(sources.kernal["KERNAL-03"].ramVectors.entries.find((e) => e.ram === "$031C").value); // CLOSE: $FFC3 jumps through $031C
  for (const h of rs232) {
    if (h.pc >= close && h.pc < close + 0x60) continue; // CLOSE (jump table $FFC3) frees the RS-232 buffers of device 2
    const window = rom.subarray(h.pc - 0xe000 - 48, h.pc - 0xe000 + 48);
    let near = false;
    for (let i = 0; i + 2 < window.length; i += 1) {
      const address = window[i + 1] | (window[i + 2] << 8);
      if (address >= 0x0293 && address <= 0x02a1 && ops[window[i]].length === 3) near = true;
    }
    assert.ok(near, `$${h.pc.toString(16)}: no RS-232 variable ($0293-$02A1) within 48 bytes`);
  }
  // Negative control: the scanner finds an access when one is planted in a copy of the image.
  const planted = Buffer.from(rom);
  planted[0xf000 - 0xe000] = 0xa5; // LDA $xx
  planted[0xf001 - 0xe000] = 0x40;
  const extra = kernalZeroPageAccesses(planted, [["$F000", "$F001"]]).filter((h) => h.zp === 0x40);
  assert.equal(extra.length, 1);
});

knowledgeTest(["GDEV-537"], "$EA81 restores Y, X, A and executes RTI; $EA31 is the KERNAL IRQ routine that ends there", (t) => {
  const rom = loadRom("KERNAL-03");
  if (!rom) return skipOrFail(t, "the KERNAL-03 image is not installed");
  const at = (address, n) => [...rom.subarray(address - 0xe000, address - 0xe000 + n)];
  assert.deepEqual(at(0xea81, 6), [0x68, 0xa8, 0x68, 0xaa, 0x68, 0x40], "PLA TAY PLA TAX PLA RTI");
  assert.equal(at(0xea31, 3).join(), [0x20, 0xea, 0xff].join(), "JSR $FFEA (UDTIM)");
  const facts = sources.kernal["KERNAL-03"].ramVectors.entries.find((e) => e.ram === "$0314");
  assert.equal(JSON.stringify(facts).toUpperCase().includes("$EA31"), true, "default IRQ vector");
});

// ---------------------------------------------------------------------------------------------- firmware scope
knowledgeTest(["GDEV-501", "GDEV-549"], "u64_config.cc (Turbo Control, U64 palette and SID settings) is built only for the U64 family; c64.cc, command_intf.cc and reu_preloader.cc for every target", () => {
  const { makefiles } = JSON.parse(read("test/fixtures/knowledge/gamedev/firmware-makefiles-8094c166.json"));
  for (const [target, files] of Object.entries(makefiles)) {
    const u64 = /^target\/(u64|u64ii)\//.test(target);
    assert.equal("u64_config.cc" in files, u64, `${target} u64_config.cc`);
    for (const shared of ["c64.cc", "command_intf.cc", "reu_preloader.cc"]) assert.equal(shared in files, true, `${target} ${shared}`);
  }
  assert.deepEqual(Object.keys(makefiles).sort(), [
    "target/u2/riscv/ultimate/Makefile", "target/u2plus/nios/ultimate/Makefile", "target/u2plus_L/riscv/ultimate/Makefile",
    "target/u64/nios2/ultimate/Makefile", "target/u64/riscv/ultimate/Makefile", "target/u64ii/riscv/ultimate/Makefile",
  ]);
});
