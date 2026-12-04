// data/gamedev/genres*.md: the budget terms and every per-genre budget line are recomputed from independent
// oracles: the VIC-II line structure and crystal clocks, the 6502 opcode cycle table of 6502-toolkit, code run on the
// 6502-toolkit CPU (the multiplexer of techniques section 2 and the bitmap clear loop the table describes), the
// committed raw benchmark data (data/ultimate/bench/results/*.json, measured 2026-11-13) and Bauer's sprite DMA rule
// (2 cycles per sprite and line, a 3-cycle BA lead per band). No expected number is parsed from the genre files.
// The game technique claims are `reference` rows.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OPCODE_CYCLES } from "6502-toolkit/opcodeInventory";
import { assemblyToPrgDetailed } from "6502-toolkit/assembler";
import { Cpu6502 } from "6502-toolkit/cpu6502";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { createPromptRegistry } from "../../src/prompts/registry.js";
import { RESOURCE_URIS } from "../../src/rag/resourceUris.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const strip = (text) => text.replace(/ ?<!--.*?-->/g, "");
const techniquesRaw = read("data/gamedev/techniques.md");
const genres = strip(read("data/gamedev/genres.md"));
const action = strip(read("data/gamedev/genres-action.md"));
const world = strip(read("data/gamedev/genres-world.md"));
const techniques = strip(techniquesRaw);
const num = (text) => Number(String(text).replace(/,/g, ""));
const fmt = (n) => n.toLocaleString("en-US");
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
/** A mutated copy of `text`; fails when `from` is not in it, so a negative case can never be a no-op. */
function mutate(text, from, to) {
  assert.ok(text.includes(from), `negative case: ${JSON.stringify(from)} is not in the text`);
  return text.replace(from, to);
}

// ------------------------------------------------------------------------------------------------ oracles
const PAL = { clock: 17_734_475 / 18, cyclesPerLine: 63, lines: 312 };
const NTSC = { clock: 14_318_181.818 / 14, cyclesPerLine: 65, lines: 263 };
const frameOf = (v) => v.cyclesPerLine * v.lines;
const msPerFrame = (v) => 1000 / (v.clock / frameOf(v));
const cyc = (opcode) => OPCODE_CYCLES[opcode].base;
const COPY = cyc(0xbd) + cyc(0x9d); // lda abs,x + sta abs,x (no page crossing)
const bench = {
  u64: JSON.parse(read("data/ultimate/bench/results/ultimate-64-2026-11-13.json")),
  c64u: JSON.parse(read("data/ultimate/bench/results/c64u-2026-11-13.json")),
};
const cpuPoint = (device, mhz, cond) => bench[device].runs["cpu-regs-all"].points.find((p) => p.mhz === mhz && p.cond === cond && p.load === "RAM lda");
const BADLINES = cpuPoint("u64", 1, "screen blank").cyclesPerFrame - cpuPoint("u64", 1, "screen on").cyclesPerFrame;
const FRAME48 = cpuPoint("u64", 48, "on+8 sprites").cyclesPerFrame;
const FRAME64 = cpuPoint("c64u", 64, "on+8 sprites").cyclesPerFrame;

/** Loads a PRG into a fresh 64 KB memory and returns a CPU over it. */
function cpuFor(prg, hooks) {
  const mem = new Uint8Array(65536);
  mem.set(prg.subarray(2), prg[0] | (prg[1] << 8));
  return new Cpu6502(mem, hooks);
}

// Multiplexer cost: the placement code block of techniques section 2 with the IRQ handler of techniques section 1
// (KERNAL off, vector $FFFE), run on the 6502-toolkit CPU. A sorted list of 24 sprites 4 lines apart; the raster
// reads line 10, so every IRQ arms the next one (no wait path).
function muxCosts(source = techniquesRaw) {
  const blocks = [...source.matchAll(/```\n([\s\S]*?)```/g)].map((m) => m[1]).filter((b) => b.includes("mux:    ldy slot"));
  assert.equal(blocks.length, 1, "one multiplexer code block in techniques section 2");
  const { prg, symbols } = assemblyToPrgDetailed(`slot = $02\nnspr = $03\nnline = $04\nsy = $c000\nsx = $c100\nsp = $c200\nsc = $c300\nmsb = $c400\nhw2 = $c500\nclr = $c600\n* = $0810
main:   jmp main
irq:    pha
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
${blocks[0]}`);
  const irqCost = (slot, n) => {
    const cpu = cpuFor(prg, { read: (a) => (a === 0xd012 ? 10 : undefined) });
    for (let i = 0; i < 32; i += 1) { cpu.mem[0xc000 + i] = 60 + 4 * i; cpu.mem[0xc500 + i] = 2 * (i & 7); cpu.mem[0xc600 + i] = 0xff - (1 << (i & 7)); }
    cpu.mem[0xfffe] = symbols.get("irq") & 255;
    cpu.mem[0xffff] = symbols.get("irq") >> 8;
    cpu.mem[0x02] = slot;
    cpu.mem[0x03] = n;
    cpu.pc = symbols.get("main");
    cpu.sp = 0xff;
    cpu.i = 0;
    const start = cpu.cycles;
    cpu.irq();
    for (let steps = 0; cpu.pc !== symbols.get("main"); steps += 1) { assert.ok(steps < 10_000, "IRQ returns"); cpu.step(); }
    return { cycles: cpu.cycles - start, slotAfter: cpu.mem[0x02] };
  };
  const first = irqCost(0, 24);
  const next = irqCost(8, 24);
  const last = irqCost(23, 24);
  assert.equal(first.slotAfter, 8, "the frame-start IRQ places 8 sprites");
  assert.equal(next.slotAfter, 9, "a later IRQ places one sprite");
  for (let k = 9; k < 23; k += 1) assert.equal(irqCost(k, 24).cycles, next.cycles, `IRQ for sprite ${k}`);
  return { first: first.cycles, next: next.cycles, last: last.cycles };
}
const MUX = muxCosts();
const muxOf = (n) => MUX.first + MUX.next * (n - 9) + MUX.last;

// Bitmap clear as the table describes it: 40 `sta abs,x` per pass, stride 200, X from 200 down to 1.
const CLEAR_SRC = `* = $c000\nclear:  lda #0\n        ldx #200\nloop:\n${Array.from({ length: 40 }, (_, i) => `        sta $2000-1+${200 * i},x`).join("\n")}\n        dex\n        bne loop\n        rts\n`;
function runClear() {
  const { prg, symbols } = assemblyToPrgDetailed(CLEAR_SRC);
  const cpu = cpuFor(prg);
  cpu.mem.fill(0xff, 0x1f00, 0x4000);
  const cycles = cpu.call(symbols.get("clear"), {}) - cyc(0x60); // without the closing rts
  const bytes = prg.length - 2 - 1; // without the rts
  return { cycles, bytes, mem: cpu.mem };
}
const CLEAR = runClear();
const STA_ABS_BYTES = assemblyToPrgDetailed("* = $c000\n sta $2000\n").prg.length - 2;

const ALLOCATIONS = new Set(["music", "road"]);
/** Cycles of one oracle term, `null` for an allocation; throws for an unknown label. */
export function termValue(label, arg) {
  const k = arg === undefined ? 1 : Number(arg);
  switch (label) {
    case "frame": return frameOf(PAL);
    case "badlines": return BADLINES;
    case "dma": { const [n, h] = arg.split("x").map(Number); return 2 * n * h + 3 * Math.ceil(n / 8) * h; }
    case "mux": return muxOf(k);
    case "scroll": return Math.ceil((960 * COPY) / k);
    case "colour": return 40 * k * COPY;
    case "flip": return Math.ceil((1000 * COPY) / k);
    case "bmclear": return Math.ceil(CLEAR.cycles / k);
    default:
      if (ALLOCATIONS.has(label)) return null;
      throw new Error(`unknown budget term ${label}`);
  }
}

const LINE = /`(19,656 frame(?: - [\d,]+ [a-z0-9]+(?:\([^)]*\))?)+ = -?[\d,]+ logic)`/g;

/** Every budget line of a text: { text, terms: [{ value, label, arg }], logic }. */
export function budgetLines(markdown) {
  return [...markdown.matchAll(LINE)].map((m) => {
    const [lhs, rhs] = m[1].split(" = ");
    const terms = lhs.split(" - ").map((t) => {
      const tm = /^([\d,]+) ([a-z0-9]+)(?:\(([^)]*)\))?$/.exec(t);
      return { value: num(tm[1]), label: tm[2], arg: tm[3] };
    });
    return { text: m[1], terms, logic: num(rhs.replace(" logic", "")) };
  });
}

/** Problems of the budget lines of a text: an unknown term, a term that differs from its oracle, or a wrong sum. */
export function budgetProblems(markdown) {
  const problems = [];
  for (const line of budgetLines(markdown)) {
    for (const term of line.terms) {
      let expected;
      try { expected = termValue(term.label, term.arg); } catch (e) { problems.push(`${line.text}: ${e.message}`); continue; }
      if (expected !== null && expected !== term.value) problems.push(`${line.text}: ${term.label}${term.arg ? `(${term.arg})` : ""} is ${fmt(expected)}`);
    }
    const [first, ...rest] = line.terms;
    const sum = rest.reduce((acc, t) => acc - t.value, first.value);
    if (sum !== line.logic) problems.push(`${line.text}: result is ${fmt(sum)}`);
  }
  return problems;
}

const GENRE_DOCS = `${action}\n${world}`;

// ------------------------------------------------------------------------------------------------ tests
knowledgeTest(["GDEV-711"], "the budget-term table follows from the line structure, the opcode cycle table, code run on a 6502 model, Bauer's sprite DMA rule and the bench data", () => {
  assert.equal(COPY, 9, "lda abs,x + sta abs,x");
  assert.deepEqual(MUX, { first: 691, next: 173, last: 133 });
  const rows = Object.fromEntries(genres.split("## 2. Budget terms")[1].split("\n").filter((l) => l.startsWith("| `")).map((l) => {
    const cells = l.split("|").slice(1, -1).map((c) => c.trim());
    return [cells[0].replace(/`/g, ""), cells];
  }));
  assert.deepEqual(Object.keys(rows), ["frame", "badlines", "dma(NxH)", "mux(N)", "scroll(K)", "colour(R)", "flip(K)", "bmclear(K)"]);
  assert.equal(num(rows.frame[1]), frameOf(PAL));
  assert.match(genres, /63 cycles x 312 lines \(NTSC 65 x 263 = 17,095\)/);
  assert.equal(frameOf(NTSC), 17_095);
  assert.equal(num(rows.badlines[1]), BADLINES);
  assert.equal(rows["dma(NxH)"][1], "2·N·H + 3·⌈N/8⌉·H");
  assert.match(genres, /`dma\(8x21\)` = 399/);
  assert.equal(termValue("dma", "8x21"), 399);
  // mux(N) = first + next·(N - 9) + last = next·N - (9·next - first - last)
  assert.equal(rows["mux(N)"][1], `${MUX.next}·N - ${9 * MUX.next - MUX.first - MUX.last} (N > 8)`);
  assert.match(rows["mux(N)"][2], new RegExp(`${MUX.first} for the frame-start IRQ that places 8 sprites, ${MUX.next} for each IRQ that places one more, ${MUX.last} for the last`));
  assert.equal(rows["scroll(K)"][1], `${fmt(960 * COPY)} / K`);
  assert.equal(rows["colour(R)"][1], `${40 * COPY}·R`);
  assert.match(rows["colour(R)"][2], new RegExp(`\`colour\\(24\\)\` = ${fmt(termValue("colour", 24))}`));
  assert.equal(rows["flip(K)"][1], `${fmt(1000 * COPY)} / K`);
  assert.equal(rows["bmclear(K)"][1], `${fmt(CLEAR.cycles)} / K`);
  // The clear loop clears exactly the 8,000 bitmap bytes, and its size and the unrolled alternative are as stated.
  assert.equal(CLEAR.cycles, 41_003);
  assert.ok(CLEAR.mem.subarray(0x2000, 0x2000 + 8000).every((b) => b === 0), "bitmap cleared");
  assert.equal(CLEAR.mem[0x1fff], 0xff, "byte before the bitmap kept");
  assert.equal(CLEAR.mem[0x2000 + 8000], 0xff, "byte after the bitmap kept");
  assert.match(rows["bmclear(K)"][2], new RegExp(`\\(stride 200, X from 200 down to 1; ${CLEAR.bytes} bytes of code\\)`));
  assert.match(rows["bmclear(K)"][2], new RegExp(`\`sta abs\` per byte \\(${cyc(0x8d)} cycles\\) would need ${fmt(8000 * STA_ABS_BYTES)} bytes of code`));
  // The bench measured 802 cycles for 8 sprites of 42 lines on a blanked screen; the DMA rule gives 798 (0.5 % less).
  const sprites42 = cpuPoint("u64", 1, "screen blank").cyclesPerFrame - cpuPoint("u64", 1, "blank+8 sprites").cyclesPerFrame;
  assert.equal(sprites42, 802);
  assert.ok(Math.abs(termValue("dma", "8x42") - sprites42) / sprites42 < 0.01);
  // Negative cases: the BA lead is counted, and a changed multiplexer listing changes the term.
  assert.notEqual(termValue("dma", "8x21"), 2 * 8 * 21);
  const slower = muxCosts(mutate(techniquesRaw, "        sta $d027,x\n        iny", "        sta $d027,x\n        nop\n        iny"));
  assert.deepEqual([slower.first - MUX.first, slower.next - MUX.next], [2 * 8, 2], "a 2-cycle nop per placed sprite raises the cost");
});

knowledgeTest(["GDEV-711", "GDEV-715", "GDEV-716", "GDEV-717", "GDEV-718", "GDEV-719", "GDEV-720", "GDEV-721", "GDEV-722", "GDEV-723", "GDEV-724", "GDEV-725", "GDEV-726", "GDEV-727", "GDEV-728", "GDEV-729", "GDEV-730"], "every per-genre budget line uses the oracle value of each term and subtracts correctly", () => {
  const lines = budgetLines(GENRE_DOCS);
  assert.equal(lines.length, 16, "budget lines in genres-action.md and genres-world.md");
  assert.deepEqual(budgetProblems(GENRE_DOCS), []);
  // Negative cases: a changed result, a changed oracle term, a changed allocation, a changed argument and a renamed
  // or misspelt term are each reported.
  assert.ok(budgetProblems(mutate(GENRE_DOCS, "= 13,242 logic", "= 13,243 logic")).length > 0);
  assert.ok(budgetProblems(mutate(GENRE_DOCS, "1,197 dma(24x21)", "1,196 dma(24x21)")).length > 0);
  assert.ok(budgetProblems(mutate(GENRE_DOCS, "4,000 road", "3,000 road")).length > 0);
  assert.ok(budgetProblems(mutate(GENRE_DOCS, "3,419 mux(24) - 1,080", "3,419 mux(23) - 1,080")).length > 0);
  assert.ok(budgetProblems(mutate(GENRE_DOCS, "2,035 mux(16) - 2,500", "2,035 sort(16) - 2,500")).length > 0);
  assert.ok(budgetProblems(mutate(GENRE_DOCS, "1,081 badlines", "1,081 badline")).length > 0);
  assert.ok(budgetProblems(mutate(GENRE_DOCS, "8,640 colour(24) - 2,500 music = 5,956", "8,640 colour(25) - 2,500 music = 5,956")).length > 0);
});

knowledgeTest(["GDEV-712", "GDEV-719"], "NTSC leaves 2,561 cycles less per frame than PAL, so the run-and-gun swap frame overruns on NTSC", () => {
  const diff = frameOf(PAL) - frameOf(NTSC);
  assert.equal(diff, 2561);
  assert.match(genres, new RegExp(`subtract ${fmt(diff)} \\(19,656 - 17,095\\)`));
  const runAndGun = budgetLines(action.split("## 4. ")[1].split("\n## ")[0]);
  assert.equal(runAndGun.length, 1);
  const logic = runAndGun[0].logic;
  assert.ok(logic > 0 && logic - diff < 0, `PAL ${logic}, NTSC ${logic - diff}`);
  assert.match(action, new RegExp(`The swap frame leaves ${fmt(logic)} cycles on PAL and overruns on NTSC \\(${fmt(diff)} fewer\\)`));
});

knowledgeTest(["GDEV-713", "GDEV-516", "GDEV-705"], "the CPU work outside `logic` of every budget line is at most the stated share of the 48 MHz frame", () => {
  assert.match(genres, new RegExp(`48 MHz setting gives ${fmt(FRAME48)} CPU cycles per PAL frame with the screen on and 8 sprites, the 64 MHz setting ${fmt(FRAME64)}`));
  // The bench frame already contains the bad lines and the sprite DMA, so only the other terms are CPU work.
  const work = (l) => l.terms.slice(1).filter((t) => !["badlines", "dma"].includes(t.label)).reduce((a, t) => a + t.value, 0);
  const worst = Math.max(...budgetLines(GENRE_DOCS).map(work));
  const share = ((100 * worst) / FRAME48).toFixed(1);
  assert.match(genres, new RegExp(`is at most ${fmt(worst)} cycles, ${esc(share)} % of the 48 MHz frame`));
});

// Sort-stage check of techniques section 2 (GDEV-699). Its constants are the extremes of the raster-timed model of the
// placement code in gdevTechniquesCode.test.mjs, which also shows that the 40-sprite layout below is displayed.
const CHECK = { first: 155, step: 156 };
function keptSprites(candidates) {
  const kept = [];
  const T = [];
  for (const y of candidates) {
    const k = kept.length;
    if (k < 8) { kept.push(y); T.push(0); continue; }
    const t = Math.max(63 * (kept[k - 8] + 22) + CHECK.first, T[k - 1] + CHECK.step);
    if (t < 63 * y + 55) { kept.push(y); T.push(t); }
  }
  return kept;
}
const rowsOf8 = (gap) => { const ys = []; for (let y = 50; y + 21 <= 250; y += gap) for (let i = 0; i < 8; i += 1) ys.push(y); return ys; };

knowledgeTest(["GDEV-714"], "multiplexer ceiling under the sort-stage check: full rows need 41 lines, rows 24 apart keep 36 of 64, a staggered layout keeps 60", () => {
  assert.match(techniques, new RegExp(esc(`\`T(k) = max(63 * (Y(k-8) + 22) + ${CHECK.first}, T(k-1) + ${CHECK.step})\` is less than \`63 * Y(k) + 55\``)));
  const rowCycles = CHECK.first + 7 * CHECK.step;
  assert.equal(rowCycles, 1247);
  assert.equal(Math.round(rowCycles / 63), 20);
  let gap = 21;
  while (keptSprites(rowsOf8(gap)).length !== rowsOf8(gap).length) gap += 1;
  assert.equal(gap, 41);
  assert.equal(rowsOf8(41).length, 40);
  assert.deepEqual([rowsOf8(24).length, keptSprites(rowsOf8(24)).length], [64, 36]);
  // Greedy: a first row of 8 at Y 50, then each sprite at the first line the check allows, while Y + 21 <= 250.
  const greedy = Array(8).fill(50);
  for (let y = 50; y + 21 <= 250; ) {
    if (keptSprites([...greedy, y]).length === greedy.length + 1) greedy.push(y); else y += 1;
  }
  assert.equal(greedy.length, 60);
  assert.match(genres, new RegExp(`the 8 writes of a row take up to ${fmt(rowCycles)} cycles \\(about 20 lines\\), so full rows of 8 need ${gap} lines between rows \\(5 rows, 40 sprites; rows 24 lines apart keep 36 of 64\\)`));
  assert.match(genres, new RegExp(`keeps ${greedy.length} sprites, the last at Y ${greedy.at(-1)}`));
  // Negative case: without the check every row of 8 at 24 lines would be kept.
  assert.notEqual(keptSprites(rowsOf8(24)).length, 64);
});

knowledgeTest(["GDEV-738", "REU-066"], "a full scroll shift is 2.1 % of the 48 MHz frame; at top speed a CPU copy of 1,000 bytes beats the REU fetch", () => {
  const shift = termValue("scroll", 1) + termValue("colour", 24);
  const share = ((100 * shift) / FRAME48).toFixed(1);
  assert.equal(share, "2.1");
  assert.match(action, new RegExp(`\`scroll\\(1\\)\` \\+ \`colour\\(24\\)\` = ${fmt(shift)} cycles, ${esc(share)} % of the 48 MHz frame`));
  assert.equal(1000 * COPY, 9000);
  // 1 byte per PHI2 cycle at 1-3 MHz: the 1 MHz fetch of the bench moves 1 byte per tick with the screen blanked.
  const blank1 = bench.u64.runs["reu-regs-all"].points.filter((p) => p.mhz === 1 && p.cond === "screen blank");
  assert.ok(blank1.length > 0 && blank1.every((p) => p.fetchBperTick === 1));
  assert.match(action, /at 1-3 MHz a 1,000-byte room arrives in about 1,000 PHI2 cycles instead of a 9,000-cycle copy/);
  const top = (device) => {
    const points = bench[device].runs["reu-regs-all"].points;
    const mhz = Math.max(...points.map((p) => p.mhz));
    const fetch = median(points.filter((p) => p.mhz === mhz && p.cond === "screen blank").map((p) => p.fetchBperTick));
    return { mhz, copy: Math.round(9000 / cpuPoint(device, mhz, "screen blank").multiple), fetch: Math.round(1000 / fetch) };
  };
  const u64 = top("u64");
  const c64u = top("c64u");
  assert.ok(u64.copy < u64.fetch && c64u.copy < c64u.fetch, "the CPU copy is faster at top speed");
  assert.match(action, new RegExp(`U64 at ${u64.mhz} MHz ${u64.copy} against ${u64.fetch} for the fetch, C64U at ${c64u.mhz} MHz ${c64u.copy} against ${c64u.fetch}`));
});

knowledgeTest(["GDEV-788", "REU-064"], "a 1,000-byte REU transfer at 1 byte per PHI2 cycle holds the CPU for about 16 raster lines", () => {
  const blank1 = bench.c64u.runs["reu-regs-all"].points.filter((p) => p.mhz === 1 && p.cond === "screen blank");
  assert.ok(blank1.length > 0 && blank1.every((p) => p.fetchBperTick === 1 && p.stashBperTick === 1));
  const lines = 1000 / 1 / PAL.cyclesPerLine;
  assert.equal(Math.round(lines), 16);
  assert.match(genres, new RegExp(`so 1,000 bytes hold the CPU for about ${Math.round(lines)} raster lines`));
});

knowledgeTest(["GDEV-763"], "one frame lasts 19.95 ms on PAL and 16.72 ms on NTSC", () => {
  assert.equal(msPerFrame(PAL).toFixed(2), "19.95");
  assert.equal(msPerFrame(NTSC).toFixed(2), "16.72");
  assert.match(action, /One frame is 19\.95 ms on PAL and 16\.72 ms on NTSC/);
});

knowledgeTest(["GDEV-781"], "a full bitmap clear takes 2.09 PAL frames at 1 MHz and 4.9 % of the 48 MHz frame", () => {
  const clear = termValue("bmclear", 1);
  const frames = (clear / frameOf(PAL)).toFixed(2);
  const share = ((100 * clear) / FRAME48).toFixed(1);
  assert.deepEqual([frames, share], ["2.09", "4.9"]);
  assert.match(world, new RegExp(`A full clear costs ${fmt(clear)} cycles \\(\`bmclear\\(1\\)\`\\), ${esc(frames)} PAL frames at 1 MHz and ${esc(share)} % of the 48 MHz frame`));
});

knowledgeTest(["GDEV-786"], "an input delay of 2 or 3 PAL frames is 39.9 or 59.85 ms", () => {
  assert.equal((2 * msPerFrame(PAL)).toFixed(1), "39.9");
  assert.equal((3 * msPerFrame(PAL)).toFixed(2), "59.85");
  assert.match(world, /an input delay of 2 frames is 39\.9 ms and of 3 frames 59\.85 ms on PAL/);
});

// VIC addressing (Mapping the C64, $DD00 and $D018; Bauer 3.7.3): bank = 3 - ($DD00 & 3); screen matrix at
// ($D018 >> 4) * $400, bitmap at ($D018 & 8) * $400 inside the bank; the VIC sees the character ROM at bank offset
// $1000-$1FFF in banks 0 and 2.
knowledgeTest(["GDEV-787", "GDEV-103"], "the two-bank double-buffered bitmap layout follows from the VIC addressing rules", () => {
  const vic = (dd00bits, d018) => {
    const base = (3 - dd00bits) * 0x4000;
    return { base, bank: 3 - dd00bits, screen: base + (d018 >> 4) * 0x400, bitmap: base + (d018 & 8) * 0x400 };
  };
  const romImage = (bank) => (bank === 0 || bank === 2 ? [bank * 0x4000 + 0x1000, bank * 0x4000 + 0x1fff] : null);
  const overlaps = (a0, a1, r) => r !== null && a0 <= r[1] && a1 >= r[0];
  const section = world.split("## 6. ")[1].split("\n## ")[0];
  const m = /bank 1 \(`%(\d\d)`; screen matrix `\$(\w{4})`, bitmap `\$(\w{4})`\) and bank 2 \(`%(\d\d)`; screen matrix `\$(\w{4})`, bitmap `\$(\w{4})`.*?`\$D018` = `\$(\w\w)` in both/.exec(section);
  assert.ok(m, "layout sentence");
  const d018 = parseInt(m[7], 16);
  for (const [bits, screen, bitmap, bank] of [[m[1], m[2], m[3], 1], [m[4], m[5], m[6], 2]]) {
    const v = vic(parseInt(bits, 2), d018);
    assert.equal(v.bank, bank);
    assert.equal(v.screen, parseInt(screen, 16), `bank ${bank} screen matrix`);
    assert.equal(v.bitmap, parseInt(bitmap, 16), `bank ${bank} bitmap`);
    assert.ok(!overlaps(v.screen, v.screen + 999, romImage(bank)) && !overlaps(v.bitmap, v.bitmap + 7999, romImage(bank)), `bank ${bank}: clear of the character ROM image`);
  }
  // Two bitmaps in one bank (offsets $0000 and $2000) leave no 1 KB-aligned free block for the screen matrix.
  const used = (o) => (o < 8000) || (o >= 0x2000 && o < 0x2000 + 8000);
  const freeMatrix = Array.from({ length: 16 }, (_, i) => i * 0x400).filter((o) => !Array.from({ length: 1000 }, (_, j) => o + j).some(used));
  assert.deepEqual(freeMatrix, []);
  assert.match(section, /two bitmaps in one bank leave no room for the screen matrix/);
  // Negative case: the bank 0 bitmap at offset $0000 would overlap the character ROM image.
  assert.ok(overlaps(0x0000, 0x0000 + 7999, romImage(0)));
});

test("every genre of the router has its section, and every section has each field the entry file promises", () => {
  const sections = (markdown) => markdown.split("\n## ").slice(1).map((s) => ({ title: s.split("\n")[0], body: s }));
  const docs = { "genres-action": sections(action), "genres-world": sections(world) };
  const router = genres.split("## 3. Genre router")[1].split("\n").filter((l) => /^\| [A-Z0-9]/.test(l) && !l.startsWith("| Genre"));
  assert.equal(router.length, 15);
  for (const row of router) {
    const section = row.split("|").map((c) => c.trim())[2];
    const m = /(genres-action|genres-world)`? (\d+)/.exec(section);
    assert.ok(m, row);
    assert.ok(docs[m[1]].some((s) => s.title.startsWith(`${m[2]}. `)), `${m[1]} section ${m[2]}`);
  }
  assert.match(genres, /Each genre section lists: reference games \(classic and recent, each technique claim with a public source in the registry\), screen, sprites, collision, data, input, sound, memory, a PAL cycle budget for the stock track, what the modern track changes, and pitfalls\./);
  const fields = ["Screen", "Sprites", "Collision", "Data", "Input", "Sound", "Memory", "Budget", "Modern", "Pitfalls"];
  const missing = (s) => fields.filter((f) => !new RegExp(`^- ${f}[ ,:]`, "m").test(s.body));
  for (const s of [...docs["genres-action"], ...docs["genres-world"]]) assert.deepEqual(missing(s), [], s.title);
  // Negative case: a section without its Memory line is reported.
  const first = docs["genres-action"][0];
  assert.deepEqual(missing({ body: first.body.replace(/^- Memory: .*$/m, "") }), ["Memory"]);
});

test("the game-development prompt routes a genre to the genre entry file", () => {
  const registry = createPromptRegistry();
  const withGenre = registry.resolve("game-development", { genre: "shooter" });
  assert.ok(withGenre.resources.some((r) => r.uri === RESOURCE_URIS.gamedev.genres));
  assert.match(withGenre.messages.map((m) => m.content).join("\n"), /genre is `shooter`: read `c64:\/\/gamedev\/genres`/);
  const without = registry.resolve("game-development", {});
  assert.equal(without.resources.some((r) => r.uri === RESOURCE_URIS.gamedev.genres), false);
});
