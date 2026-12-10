// Stable raster by double IRQ (data/gamedev/techniques.md, GDEV-023 and GDEV-027) on the Ultimate 64, PAL, Turbo Control Off.
// A program with the screen off ($D011 = $0B, so the whole picture is border) changes $D020 from black to white and back on 24
// consecutive raster lines at fixed cycles after the IRQ code. The edge position in each line is read from the video stream
// (384 x 272 pixels, 8 pixels per phi2 cycle; the pixels are decoded here from the 4-bit packets, low nibble first), and
// the spread of the first (black to white) edge over all lines of all complete frames is the measurement.
//  - double IRQ: IRQ 1 on line 100 installs IRQ 2 for line 101, saves SP, runs `cli` and a NOP sled; IRQ 2 restores SP, runs a
//    delay loop of `cnt` passes (5 cycles each) plus `pad` cycles, reads $D012 twice (lda/cmp) and branches with `beq` to the next
//    instruction. The sweep covers 20 consecutive values of the total delay, 5 * cnt + pad. IRQ 2 stores whether the two reads
//    saw different lines; the program counts frames and "different" frames at $C000/$C002.
//  - control: one raster IRQ on line 100 whose handler runs the same 24 lines after a fixed delay, with two main loops
//    (`jmp *`, and `inc` + `jmp`).
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../../session.mjs";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { listen, localAddressFor, parseVideoHeader, groupFrames } from "../streams.mjs";

const U64 = "U64 Specific Settings";
const DOC = path.join(REPO, "data/gamedev/techniques.md");
export const LINE = 100;
export const LINES = 24;
export const CYCLES_PER_LINE = 63; // PAL
const WHITE = 22; // cycles from the write of white to the write of black (sty + padding + stx)

/** Instructions that take exactly n cycles (n >= 2) from nops (2), `bit $ea` (3) and `bit $eaea` (4). */
export function padCycles(n) {
  if (n === 0) return [];
  if (n < 2) throw new Error(`cannot pad ${n} cycle`);
  const out = [];
  let left = n;
  if (left % 2 === 1) { out.push({ asm: "bit $ea", cycles: 3 }); left -= 3; }
  for (; left > 0; left -= 2) out.push({ asm: "nop", cycles: 2 });
  return out;
}
const asm = (list) => list.map((i) => ` ${i.asm}`).join("\n");
export const cyclesOf = (list) => list.reduce((a, i) => a + i.cycles, 0);

/** One raster line of the block: black to white at its first instruction, white to black WHITE cycles later; 63 cycles in all. */
export function blockLine() {
  return [{ asm: "sty $d020", cycles: 4 }, ...padCycles(WHITE - 4), { asm: "stx $d020", cycles: 4 }, ...padCycles(CYCLES_PER_LINE - WHITE - 4)];
}
export const block = () => Array.from({ length: LINES }, blockLine).flat();

const SETUP = (extra) => `${BASIC_STUB}
start: sei
 lda #$35
 sta $01
 lda #$7f
 sta $dc0d
 sta $dd0d
 lda $dc0d
 lda $dd0d
 lda #$0b
 sta $d011
 lda #0
 sta $d015
 sta $d020
 sta $c000
 sta $c001
 sta $c002
 sta $c003
 lda #<nmi
 sta $fffa
 lda #>nmi
 sta $fffb
 lda #${LINE}
 sta $d012
 lda #$01
 sta $d01a
 lda #$ff
 sta $d019
${extra}
nmi: rti
`;

// Frame counter and "different lines" counter at the end of every handler.
// A delay of 5 * (r + 1) - 1 cycles, r = the low 3 bits of CIA 1 timer A (free-running at 16421 cycles, unrelated to the 19656-cycle
// frame), ends every handler: the main loop's phase against the next interrupt then changes unpredictably from frame to frame,
// so the interrupt latency of IRQ 1 varies (with a fixed or cycling delay the phase can repeat and a run shows no jitter).
const COUNT = (withDiff) => ` lda $dc04
 and #7
 tax
 inx
rd: dex
 bne rd
 inc $c000
 bne c1
 inc $c001
c1:${withDiff ? ` lda $fb
 and #$02
 bne c2
 inc $c002
 bne c2
 inc $c003
c2:` : ""}`;

/** Double IRQ program with the delay of `cnt` loop passes (5 cycles each) and `pad` cycles (2 or more) before the double read. */
export function doubleProgram({ cnt, pad, lead }) {
  return SETUP(` lda #<irq1
 sta $fffe
 lda #>irq1
 sta $ffff
 ldy #1
 ldx #0
 cli
main: jmp main
irq1:
 lda #<irq2
 sta $fffe
 lda #>irq2
 sta $ffff
 lda #$01
 sta $d019
 inc $d012
 tsx
 cli
${asm(Array(24).fill({ asm: "nop", cycles: 2 }))}
irq2:
 txs
 ldx #${cnt}
d1: dex
 bne d1
${asm(padCycles(pad))}
 lda $d012
 cmp $d012
 php
 beq next
next:
 pla
 sta $fb
 ldx #0
${asm(padCycles(lead))}
${asm(block())}
 lda #<irq1
 sta $fffe
 lda #>irq1
 sta $ffff
 lda #${LINE}
 sta $d012
 lda #$01
 sta $d019
${COUNT(true)}
 rti
`);
}

/** Control: one raster IRQ whose handler runs the block after `lead` cycles; main loop `jmp *` or `inc` + `jmp`. */
export function controlProgram({ lead, mainLoop }) {
  return SETUP(` lda #<irq
 sta $fffe
 lda #>irq
 sta $ffff
 ldy #1
 ldx #0
 cli
main: ${mainLoop === "inc" ? "inc $c010\n jmp main" : "jmp main"}
irq:
${asm(padCycles(lead))}
${asm(block())}
 lda #$01
 sta $d019
${COUNT(false)}
 rti
`);
}

/** x of the first and second colour change of a row of 4-bit pixels (low nibble first), or null for a row without two changes. */
export function rowEdges(payload, rowOffset, width) {
  const px = (x) => { const b = payload[rowOffset + (x >> 1)]; return x & 1 ? b >> 4 : b & 15; };
  const edges = [];
  for (let x = 1; x < width && edges.length < 3; x++) if (px(x) !== px(x - 1)) edges.push(x);
  return edges.length === 2 ? edges : null;
}

/** First edges of every row of a complete frame (rows 0..height-1) given as packets; null when a packet is short. */
export function frameEdges(packets, width, height) {
  const out = [];
  const bpl = width / 2;
  for (const p of packets) {
    for (let k = 0; k < p.h.lpp; k++) {
      const off = 12 + k * bpl;
      if (p.msg.length < off + bpl) return null;
      const e = rowEdges(p.msg, off, width);
      if (e) out.push({ row: p.h.line + k, x0: e[0], x1: e[1] });
    }
  }
  return out.length ? out : null;
}

/** Spread (max - min, in pixels) of the first edge, and of the second, over rows with edges, in every complete frame of a capture. */
export function edgeSpread(framesEdges, rows = LINES) {
  const rowsWith = framesEdges.filter((f) => f.length === rows);
  const x0 = rowsWith.flatMap((f) => f.map((e) => e.x0)), x1 = rowsWith.flatMap((f) => f.map((e) => e.x1));
  if (!x0.length) return { frames: 0, spread: NaN, spread1: NaN, min: NaN, max: NaN, rows: framesEdges.map((f) => f.length) };
  return { frames: rowsWith.length, ofFrames: framesEdges.length, spread: Math.max(...x0) - Math.min(...x0), spread1: Math.max(...x1) - Math.min(...x1), min: Math.min(...x0), max: Math.max(...x0), min1: Math.min(...x1), max1: Math.max(...x1) };
}

/** The values that the served text gives: double-IRQ spread and frame minimum, single-IRQ control loop and spread. */
export function parseRasterText(text) {
  const l = text.split("\n").find((s) => s.includes("A:GDEV-023 ")) ?? "";
  const a = /Of (\d+) delay settings, (\d+) gave a measurable edge over at least (\d+) frames of 24 lines: the best kept it at the same x \(spread (\d+) pixels\)/.exec(l);
  const o = /one more also had spread 0, its reads never differing; the other (\d+) spread (\d+) to (\d+) pixels/.exec(l);
  const b = /control program \(main loop `([^`]+)`\) spread (\d+) pixels \((\d+) cycles\)/.exec(l);
  if (!a || !o || !b) throw new Error("raster statement values missing from the served text");
  return { settings: Number(a[1]), measurable: Number(a[2]), minFrames: Number(a[3]), spread: Number(a[4]), others: Number(o[1]), low: Number(o[2]), high: Number(o[3]), loop: b[1], control: Number(b[2]), controlCycles: Number(b[3]) };
}

/**
 * GDEV-023 / GDEV-027 verdicts from the measured results.
 * doubles: per combination { label, spread, frames (counter), different (counter), complete }; controls: { mainLoop, spread, complete }.
 * Every setting is checked against the served statement: the number of settings, the number with a measurable edge, the two
 * settings with spread 0 (one whose second read differs in some but not all frames, one whose reads never differ) and the
 * spread of each other setting (low to high pixels).
 */
export function rasterFailures(doubles, controls, served) {
  const out = [];
  const good = doubles.filter((d) => d.complete >= served.minFrames && Number.isFinite(d.spread));
  const best = good.length ? Math.min(...good.map((d) => d.spread)) : NaN;
  if (best !== served.spread) out.push(["GDEV-027", `best double-IRQ spread ${best} px over >= ${served.minFrames} frames, served ${served.spread}`]);
  const c = controls.find((x) => x.mainLoop === served.loop);
  if (!c || c.spread !== served.control || served.control !== served.controlCycles * 8) out.push(["GDEV-027", `control ${served.loop} spread ${c?.spread}, served ${served.control} px = ${served.controlCycles} cycles at 8 px per cycle`]);
  if (doubles.length !== served.settings || good.length !== served.measurable) out.push(["GDEV-023", `${doubles.length} settings, ${good.length} with a measurable edge; served ${served.settings} and ${served.measurable}`]);
  const zero = good.filter((d) => d.spread === 0);
  const partial = zero.filter((d) => d.different > 0 && d.different < d.frames), never = zero.filter((d) => d.different === 0);
  if (zero.length !== 2 || partial.length !== 1 || never.length !== 1) out.push(["GDEV-023", `settings with spread 0: ${zero.map((d) => `${d.label} (${d.different} of ${d.frames} differ)`).join(", ") || "none"}; served one with partial reads and one with reads that never differ`]);
  const rest = good.filter((d) => d.spread !== 0);
  if (rest.length !== served.others || rest.some((d) => d.spread < served.low || d.spread > served.high)) out.push(["GDEV-023", `other settings: ${rest.length} (served ${served.others}), spreads ${rest.map((d) => d.spread).join(",")} px, served ${served.low} to ${served.high}`]);
  return out;
}

const FRAME_W = 384, FRAME_H = 272;

export default {
  assertions: ["A:GDEV-023", "A:GDEV-027"],
  targets: ["u64"],
  needs: ["streams"],
  description: "Double-IRQ raster stability: the edge position of a $D020 change over 24 lines, measured in the video stream",
  timeoutMs: 600_000,
  async run(ctx) {
    await ctx.configSet(U64, "Turbo Control", "Off");
    const me = await localAddressFor(HOSTS.u64);
    const L = await listen();
    let streaming = false;
    const results = [];
    // One program: run it, let it settle, take the frames that arrive during the next 2 s, then read the counters.
    const measure = async (label, prg, { counters = true } = {}) => {
      await ctx.runPrg(prg);
      await ctx.sleep(1500);
      const t0 = Number(process.hrtime.bigint()) / 1e6;
      await ctx.sleep(2000);
      const t1 = Number(process.hrtime.bigint()) / 1e6;
      const packets = L.got.filter((d) => d.t >= t0 && d.t <= t1 && d.msg.length >= 12).map((d) => ({ ...d, h: parseVideoHeader(d.msg) }));
      const frames = groupFrames(packets).slice(1, -1).filter((f) => f.packets.length === 68);
      const edges = frames.map((f) => frameEdges(f.packets, FRAME_W, FRAME_H)).filter(Boolean);
      const s = edgeSpread(edges);
      let n = null;
      if (counters) { const m = await ctx.readmem(0xc000, 4); n = { frames: m[0] + 256 * m[1], different: m[2] + 256 * m[3] }; }
      const r = { label, ...s, ...n, complete: frames.length };
      results.push(r);
      return r;
    };
    try {
      await ctx.rest("PUT", `/v1/streams/video:start?ip=${me}:${L.port}`);
      streaming = true;
      await ctx.sleep(1000);
      const lead = Number(process.env.RASTER_LEAD ?? 12);
      const combos = [];
      const only = process.env.RASTER_K ? process.env.RASTER_K.split(",").map(Number) : null; // exploration only
      for (let k = 0; k < 20; k++) if (!only || only.includes(k)) combos.push({ k, cnt: 6 + Math.floor(k / 5), pad: 2 + (k % 5) });
      const doubles = [];
      for (const c of combos) doubles.push({ ...c, ...(await measure(`double cnt=${c.cnt} pad=${c.pad}`, (await ctx.assemble(doubleProgram({ ...c, lead }))).prg)) });
      const controls = [];
      for (const mainLoop of ["jmp", "inc"]) controls.push({ mainLoop, ...(await measure(`control ${mainLoop}`, (await ctx.assemble(controlProgram({ lead, mainLoop }))).prg, { counters: false })) });
      ctx.observe("double", doubles);
      ctx.observe("control", controls);
      ctx.artifact("raster.json", { doubles, controls });
      const served = parseRasterText(fs.readFileSync(DOC, "utf8"));
      const fails = rasterFailures(doubles, controls, served);
      for (const id of ["GDEV-023", "GDEV-027"]) {
        const f = fails.filter((x) => x[0] === id).map((x) => x[1]);
        ctx.check(`${id}: raster edge spreads match the served text`, f.length === 0, f.join("; ") || `best ${served.spread}, control ${served.control} px`, id);
      }
    } finally {
      try { L.s.close(); } catch { /* closed */ }
      if (streaming) { try { await ctx.rest("PUT", "/v1/streams/video:stop"); } catch { /* checked below */ } }
    }
  },
};
