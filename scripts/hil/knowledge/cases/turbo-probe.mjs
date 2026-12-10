// Turbo start-up checks of data/gamedev/techniques.md section 10 and the C64-time statements of data/ultimate/hardware.md
// ("Timing") and data/gamedev/architecture.md (MODERN budget), on the Ultimate 64. CIA 2 counts phi2 whatever the CPU
// speed, so it is the independent clock for every figure.
//  - GDEV-084/085: $D030 and $D031 read at the first instruction after the run_prg reset in each Turbo Control mode, the
//    registers mode and TurboEnable Bit with both Badline Timing values.
//  - GDEV-091/094: the speed probe of step 3 (copied from the document), 20 samples at 1, 2, 4, 32 and 48 MHz.
//  - GDEV-515/ULT-054: at each of the 16 speed indices, three PAL frames (raster line $F8 to $F8) timed by CIA 2 with
//    the frame routine of the bench (turbo-cpu.asm framecal, same instructions between start and stop); at 1 and 48 MHz the voice 3 oscillator of the SID at
//    $D400 timed by CIA 2; at 48 MHz a screen-on loop against the same loop with the screen blanked (bad-line stalls).
// Each speed is confirmed first by a fixed-cycle loop timed by CIA 2.
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../../session.mjs";
import { BASIC_STUB } from "../device.mjs";

const U64 = "U64 Specific Settings";
const LOOP = (n) => n * (256 * (255 * 5 + 4 + 5) - 1 + 8) - 1; // cycles of `measure` with X = n (nested dey/dex/dec loop)
// U64 speed table (data/ultimate/hardware.md); the two top entries deliver one cycle per phi2 less (ULT-053).
export const U64_MHZ = [1, 2, 3, 4, 5, 6, 8, 10, 12, 14, 16, 20, 24, 32, 40, 48];
export const expectedRatio = (idx) => U64_MHZ[idx] - Number(idx >= 14);
// Speed index and the probe values that data/gamedev/techniques.md gives for the Ultimate 64 Elite (the 32 MHz values are
// replaced by those of the served text, u64Probe32Values).
export const PROBE_SPEEDS = [
  { idx: 0, mhz: 1, allowed: [4], id: "GDEV-091" },
  { idx: 1, mhz: 2, allowed: [8, 9], id: "GDEV-091" },
  { idx: 3, mhz: 4, allowed: [17, 18], id: "GDEV-091" },
  { idx: 13, mhz: 32, allowed: [141, 142], id: "GDEV-094" },
  { idx: 15, mhz: 48, allowed: [196, 197], id: "GDEV-091" },
];
const SAMPLES = 20;
const SID_STEPS = 100, SID_FREQ = 0x0100; // $D41B (accumulator bits 23-16) steps every 65536 / $0100 = 256 ticks

const ENTRY = `
 sei
 lda $d030
 sta $c000
 lda $d031
 sta $c001`;

export const entryProgram = () => `${BASIC_STUB}
start:${ENTRY}
 lda #$a5
 sta $c0ff
hang: jmp hang
`;

// Per speed index: write $D031, time the fixed loop ($C010 + 4 idx), take three frame records ($C200 + 6 idx), and at
// the probe speeds run the probe 20 times ($C100 + 20 k).
const speedSteps = (speeds = U64_MHZ, probes = PROBE_SPEEDS) => speeds.map((_, idx) => {
  const k = probes.findIndex((s) => s.idx === idx);
  return `
 lda #${idx}
 sta $d031
 lda #<($c010+${idx * 4})
 ldx #1
 jsr measure
 ldy #0
fr${idx}: sty $fa
 jsr frame
 ldy $fa
 sta $c200+${idx * 6},y
 txa
 sta $c201+${idx * 6},y
 iny
 iny
 cpy #6
 bne fr${idx}${k < 0 ? "" : `
 ldy #0
p${idx}: sty $fa
 jsr speed
 ldy $fa
 sta $c100+${k * SAMPLES},y
 iny
 cpy #${SAMPLES}
 bne p${idx}`}`;
}).join("\n");

export const fullProgram = (speeds = U64_MHZ, probes = PROBE_SPEEDS) => `${BASIC_STUB}
start:${ENTRY}
 lda #$7f
 sta $dc0d
 sta $dd0d
 lda $dc0d
 lda $dd0d
 lda #0
 sta $d015
 sta $d40e
 lda #${SID_FREQ >> 8}
 sta $d40f
 lda #$20
 sta $d412
; wait about 5.5 s on CIA 2 (84 timer B steps of 65536 ticks) to leave the 1 MHz hold after the reset (ULT-060)
 lda #0
 sta $dd0e
 sta $dd0f
 lda #$ff
 sta $dd04
 sta $dd05
 sta $dd06
 sta $dd07
 lda #$51
 sta $dd0f
 lda #$11
 sta $dd0e
wt: lda $dd06
 cmp #$ab
 bcs wt
; 1 MHz: SID
 lda #0
 sta $d031
 jsr sid
 sta $c090
 stx $c091
${speedSteps(speeds, probes)}
; 48 MHz (index 15 is still selected): SID, screen on against blanked
 jsr sid
 sta $c082
 stx $c083
 lda #<$c084
 ldx #16
 jsr measureon
 lda #<$c088
 ldx #16
 jsr measure
 lda #0
 sta $d031
 lda #$a5
 sta $c0ff
hang: jmp hang

; speed probe of data/gamedev/techniques.md section 10, step 3 (cnt = $fe)
speed:  lda #$fa
s1:     cmp $d012
        bne s1
w:      cmp $d012
        beq w
        tax
        inx
        lda #0
        sta $fe
l:      inc $fe
        beq full
        cpx $d012
        beq l
        lda $fe
        rts
full:   lda #$ff
        rts

; CIA 2 timers A and B chained from $FFFF, stopped (timers_init of turbo-cpu.asm)
tinit: lda #0
 sta $dd0e
 sta $dd0f
 lda #$ff
 sta $dd04
 sta $dd05
 sta $dd06
 sta $dd07
 lda #$50
 sta $dd0f
 lda #$10
 sta $dd0e
 lda #$41
 sta $dd0f
 rts
; stop timer A; ticks = $FFFF - timer A (A low, X high); timer B stays $FFFF below 65536 ticks
tstop: lda #0
 sta $dd0e
tread: lda #$ff
 sec
 sbc $dd04
 pha
 lda #$ff
 sbc $dd05
 tax
 pla
 rts

; one PAL frame as framecal of data/ultimate/bench/turbo-cpu.asm measures it: sync to line $F8, start, sync, stop
frame: jsr tinit
 lda #$f8
 jsr sync
 lda #1
 sta $dd0e
 lda #$f8
 jsr sync
 lda #0
 sta $dd0e
 jmp tread
sync: cmp $d012
 beq sync
sync2: cmp $d012
 bne sync2
 rts

; ${SID_STEPS} steps of $D41B (voice 3 sawtooth, frequency $${SID_FREQ.toString(16)})
sid: jsr tinit
 lda $d41b
d1: cmp $d41b
 beq d1
 lda #1
 sta $dd0e
 lda $d41b
 clc
 adc #${SID_STEPS}
d2: cmp $d41b
 bne d2
 jmp tstop

; fixed-cycle loop timed by CIA 2 timers A and B chained (32 bits), result big-endian at $C0xx (A = low byte of the
; address), X = outer count; measure blanks the screen, measureon keeps it on
measureon: ldy #$1b
 bne mgo
measure: ldy #$0b
mgo: sty $d011
 sta $fb
 stx $fd
 lda #$c0
 sta $fc
 lda #0
 sta $dd0e
 sta $dd0f
 lda #$ff
 sta $dd04
 sta $dd05
 sta $dd06
 sta $dd07
 lda #$51
 sta $dd0f
 ldx #0
 ldy #0
 lda #$11
 sta $dd0e
m1: dey
 bne m1
 dex
 bne m1
 dec $fd
 bne m1
 lda #0
 sta $dd0e
 sta $dd0f
 ldy #0
 lda $dd07
 sta ($fb),y
 iny
 lda $dd06
 sta ($fb),y
 iny
 lda $dd05
 sta ($fb),y
 iny
 lda $dd04
 sta ($fb),y
 lda #$1b
 sta $d011
 rts
`;

const h = (b) => `$${b.toString(16).toUpperCase().padStart(2, "0")}`;
const cia32 = (m, o) => (0xffff - m.readUInt16BE(o)) * 65536 + (0xffff - m.readUInt16BE(o + 2));
const median = (a) => [...a].sort((x, y) => x - y)[(a.length - 1) >> 1];

/** Decode the result block ($C000-$C27F) of the full program. */
export function decodeProbe(m, speeds = U64_MHZ, probes = PROBE_SPEEDS) {
  return {
    speeds: speeds.map((mhz, idx) => ({ idx, mhz, ratio: +(LOOP(1) / cia32(m, 0x10 + 4 * idx)).toFixed(3), frames: [0, 1, 2].map((r) => m.readUInt16LE(0x200 + idx * 6 + 2 * r)) })),
    probes: probes.map((s, k) => ({ ...s, samples: [...m.subarray(0x100 + k * SAMPLES, 0x100 + (k + 1) * SAMPLES)] })),
    sid: { "1": m.readUInt16LE(0x90), [String(speeds.at(-1))]: m.readUInt16LE(0x82) },
    top: { onRatio: +(LOOP(16) / cia32(m, 0x84)).toFixed(3), blankRatio: +(LOOP(16) / cia32(m, 0x88)).toFixed(3) },
  };
}

/**
 * Failures per ID (and `speed` for the precondition) of the decoded block. Tolerances:
 *  - A speed counts as taken when the CIA-timed loop gives the expected cycles per phi2 within 3 percent (as in
 *    turbo-registers); neighbouring indices differ by at least 4 percent (40 against 47 at the top).
 *  - Frames: a PAL frame is 63 x 312 = 19,656 phi2 cycles. The start and the stop each follow a poll of $D012 that
 *    takes 7 CPU cycles (cmp abs, bne), so each end can be up to 7 CPU cycles late: 7 / ratio ticks. The median of the
 *    three records must lie within that latency plus the one tick of the counting convention (README: 19,657 for an
 *    aligned 1 MHz record); a raster clocked like the CPU would give 19,656 / ratio.
 *  - SID: the interval starts and ends at a change of $D412's readback $D41B, polled every 7 cycles at most; it is
 *    100 steps of 256 ticks, so one step (256 ticks) covers both edges, and an oscillator clocked with the 47x CPU
 *    clock would give about 545 ticks.
 *  - Bad lines take 5.4 to 5.5 percent of the blanked figure (bench); the 16-pass loop lasts about 5.7 frames, so the
 *    frame phase shifts the loss by at most a sixth of it: the screen-on loop must be at least 3 percent slower.
 */
export function probeFailures(d) {
  const f = { "GDEV-091": [], "GDEV-094": [], "GDEV-515": [], "ULT-054": [], speed: [] };
  for (const s of d.speeds) {
    if (Math.abs(s.ratio / expectedRatio(s.idx) - 1) > 0.03) f.speed.push(`index ${s.idx}: ${s.ratio} cycles per phi2`);
    if (Math.abs(median(s.frames) - 19656) > Math.ceil(7 / expectedRatio(s.idx)) + 1) {
      f["GDEV-515"].push(`index ${s.idx}: frames ${s.frames.join(",")}`);
      if (s.idx === 0 || s.idx === 15) f["ULT-054"].push(`${s.mhz} MHz: frames ${s.frames.join(",")}`);
    }
  }
  for (const p of d.probes) {
    if (p.samples.length !== SAMPLES || p.samples.some((v) => !p.allowed.includes(v))) f[p.id].push(`${p.mhz} MHz: ${p.samples.join(",")}`);
  }
  // GDEV-094 names the U64 values at 32 and 48 MHz (142 and 196-197) as model-specific.
  const top = d.probes.find((p) => p.mhz === 48);
  if (top.samples.some((v) => !top.allowed.includes(v))) f["GDEV-094"].push(`48 MHz: ${top.samples.join(",")}`);
  for (const [mhz, ticks] of Object.entries(d.sid)) if (Math.abs(ticks - SID_STEPS * 256) > 256) for (const id of ["ULT-054", "GDEV-515"]) f[id].push(`${mhz} MHz: ${SID_STEPS} SID steps in ${ticks} ticks`);
  if (Math.abs(d.top.blankRatio / 47 - 1) > 0.03) f.speed.push(`48 MHz blanked loop: ${d.top.blankRatio}`);
  if (!(d.top.onRatio < d.top.blankRatio * 0.97)) f["ULT-054"].push(`48 MHz: screen on ${d.top.onRatio}, blanked ${d.top.blankRatio} cycles per phi2`);
  return f;
}

/**
 * GDEV-032: the fixed-cycle loop (an exact CPU cycle count) timed in phi2 cycles at every speed index. At 1 MHz it
 * takes its cycle count (within 3 percent, as above); at every other index fewer phi2 cycles, so it spans fewer
 * raster lines (63 phi2 each); the frame wait on raster line $F8 still measures one PAL frame (line accuracy), within
 * the frame tolerance of probeFailures.
 */
export function rasterTimingFailures(speeds) {
  const f = [];
  if (speeds.length !== 16) f.push(`${speeds.length} speed indices`);
  for (const s of speeds) {
    if (s.idx === 0 && Math.abs(s.ratio - 1) > 0.03) f.push(`1 MHz: ${s.ratio} cycles per phi2`);
    if (s.idx > 0 && !(s.ratio > 1.9)) f.push(`index ${s.idx}: ${s.ratio} cycles per phi2`);
    if (Math.abs(median(s.frames) - 19656) > Math.ceil(7 / expectedRatio(s.idx)) + 1) f.push(`index ${s.idx}: frames ${s.frames.join(",")}`);
  }
  return f;
}

/** GDEV-084/085 for the reads at the first instruction; runs = { key: { mode, badline, d030, d031 } }. */
export function entryFailures(runs) {
  const f = { "GDEV-084": [], "GDEV-085": [] };
  for (const [key, r] of Object.entries(runs)) {
    if (r.mode === "Off" || r.mode === "Manual") { if (r.d031 !== "$FF") f["GDEV-085"].push(`${key}: $D031 ${r.d031}`); continue; }
    if (r.d031 !== "$00") f["GDEV-084"].push(`${key}: $D031 ${r.d031}`);
    const want030 = r.mode === "TurboEnable Bit" ? "$FE" : "$FF";
    if (r.d030 !== want030) f["GDEV-085"].push(`${key}: $D030 ${r.d030}`);
  }
  const has = (mode, badline) => Object.values(runs).some((r) => r.mode === mode && (!badline || r.badline === badline));
  for (const mode of ["U64 Turbo Registers", "TurboEnable Bit"]) for (const badline of ["Enabled", "Disabled"]) if (!has(mode, badline)) f["GDEV-084"].push(`no run: ${mode}, Badline Timing ${badline}`);
  for (const mode of ["Off", "Manual", "U64 Turbo Registers", "TurboEnable Bit"]) if (!has(mode)) f["GDEV-085"].push(`no run: ${mode}`);
  return f;
}

export const ENTRY_RUNS = [["Off"], ["Manual"], ["U64 Turbo Registers", "Enabled"], ["U64 Turbo Registers", "Disabled"], ["TurboEnable Bit", "Enabled"], ["TurboEnable Bit", "Disabled"]];

/**
 * The two U64 probe values at 32 MHz that the served sentence gives ("141 or 142 at 32 MHz") and the range of its model
 * comparison ("U64 141-142 / 196-197"); both must name the same values.
 */
export function u64Probe32Values(text) {
  const line = text.split("\n").find((s) => s.includes("A:GDEV-094"));
  const a = /(\d+) or (\d+) at 32 MHz/.exec(line ?? "");
  const b = /U64 (\d+)-(\d+) \//.exec(line ?? "");
  if (!a || !b) throw new Error("U64 32 MHz probe values missing from served text");
  if (a[1] !== b[1] || a[2] !== b[2]) throw new Error(`U64 32 MHz probe values differ within the served text: ${a[1]} or ${a[2]} against ${b[1]}-${b[2]}`);
  return [Number(a[1]), Number(a[2])];
}

// The C64U speed probe values are taken from the served sentence, including the saturated byte.
export function c64uProbeSpeeds(text) {
  const line = text.split("\n").find((s) => s.includes("A:GDEV-092"));
  const m = /it returned (\d+), (\d+) or (\d+), (\d+) or (\d+), (\d+) at 48 MHz and `\$([0-9A-F]+)`/.exec(line ?? "");
  if (!m) throw new Error("C64U speed probe values missing from served text");
  const n = m.slice(1, 7).map(Number);
  const model32 = /C64U (\d+) \/ (\d+)/.exec(line);
  if (!model32) throw new Error("C64U 32 MHz probe value missing");
  return [[0, 1, [n[0]]], [1, 2, n.slice(1, 3)], [3, 4, n.slice(3, 5)], [12, 32, [Number(model32[1])]], [14, 48, [n[5]]], [15, 64, [parseInt(m[7], 16)]]].map(([idx, mhz, allowed]) => ({ idx, mhz, allowed }));
}
export function c64uSampleCount(text) {
  const line = text.split("\n").find((s) => s.includes("A:GDEV-092"));
  const match = /\((\d+) samples per speed\)/.exec(line ?? "");
  if (!match) throw new Error("C64U sample count missing");
  return Number(match[1]);
}
export function c64uProbeFailures(probes, count = SAMPLES) {
  return probes.flatMap((p) => p.samples.length !== count || p.samples.some((v) => !p.allowed.includes(v)) ? [`${p.mhz} MHz: ${p.samples.join(",")}`] : []);
}
const TECHNIQUES = path.join(REPO, "data/gamedev/techniques.md");
const HARDWARE = path.join(REPO, "data/ultimate/hardware.md");
const ARCHITECTURE = path.join(REPO, "data/gamedev/architecture.md");
export function c64uFrameTicks(text) {
  const line = text.split("\n").find((s) => s.includes("A:GDEV-515"));
  const m = /\((\d+) x (\d+)\)/.exec(line ?? "");
  if (!m) throw new Error("PAL raster dimensions missing from served text");
  return Number(m[1]) * Number(m[2]);
}
function c64uSpeeds(text) {
  const line = text.split("\n").find((s) => s.startsWith("| Elite II / C64U |"));
  if (!line) throw new Error("C64U speed table missing");
  return line.split("|").slice(2, -1).map((s) => Number(s.trim()));
}

export default {
  assertions: ["A:GDEV-084", "A:GDEV-085", "A:GDEV-091", "A:GDEV-094", "A:GDEV-515", "A:ULT-054", "A:GDEV-092", "A:ULT-054b", "A:GDEV-032"],
  targets: ["u64", "c64u"],
  needs: ["config:U64 Specific Settings"],
  description: "Turbo registers after the reset per mode; speed probe, frame length at every speed index and SID timing, timed by CIA 2",
  timeoutMs: 240_000,
  async run(ctx) {
    if (ctx.target === "c64u") {
      const speeds = c64uSpeeds(fs.readFileSync(HARDWARE, "utf8"));
      const text = fs.readFileSync(TECHNIQUES, "utf8");
      const probes = c64uProbeSpeeds(text);
      const count = c64uSampleCount(text);
      const frameTicks = c64uFrameTicks(fs.readFileSync(ARCHITECTURE, "utf8"));
      if (count < SAMPLES || count % SAMPLES) throw new Error(`unsupported C64U sample count ${count}`);
      await ctx.configSet(U64, "Turbo Control", "C64U Turbo Registers");
      await ctx.configSet(U64, "Badline Timing", "Enabled");
      const measurements = [];
      for (let repeat = 0; repeat < count / SAMPLES; repeat++) {
        await ctx.writemem(0xc0ff, [0]);
        await ctx.runPrg(fullProgram(speeds, probes));
        await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 25000, timeoutMs: 60000, intervalMs: 2000 });
        const m = await ctx.readmem(0xc000, 0x280);
        ctx.artifact(`probe-${repeat + 1}.bin`, m);
        measurements.push(decodeProbe(m, speeds, probes));
      }
      ctx.observe("probe", measurements);
      // Same three percent precondition as the U64: catches an untaken index before checking samples.
      const speedsOk = measurements.every((d) => d.speeds.every((s) => Math.abs(s.ratio / (s.mhz - Number(s.idx >= 14)) - 1) <= 0.03));
      ctx.check("each speed index took effect", speedsOk, JSON.stringify(measurements.map((d) => d.speeds)));
      const combined = probes.map((p, i) => ({ ...p, samples: measurements.flatMap((d) => d.probes[i].samples) }));
      const failures = c64uProbeFailures(combined, count);
      ctx.check("GDEV-092 speed probe", failures.length === 0, failures.join("; "), "GDEV-092");
      // As for U64: frame polling is at most seven CPU cycles late; SID polling allows one 256-tick step;
      // the screen-on loop loses at least 3 percent because its phase shifts at most a sixth of a frame's stalls.
      const timing = measurements.flatMap((d) => d.speeds.filter((s) => Math.abs(median(s.frames) - frameTicks) > Math.ceil(7 / (s.mhz - Number(s.idx >= 14))) + 1));
      const sidOk = measurements.every((d) => Object.values(d.sid).every((ticks) => Math.abs(ticks - SID_STEPS * 256) <= 256));
      const priority = measurements.every((d) => d.top.onRatio < d.top.blankRatio * 0.97);
      ctx.check("ULT-054b C64 time and VIC priority", timing.length === 0 && sidOk && priority, JSON.stringify({ timing, measurements: measurements.map((d) => ({ sid: d.sid, top: d.top })) }), "ULT-054b");
      ctx.notApplicable(["GDEV-084", "GDEV-085", "GDEV-091", "GDEV-094", "GDEV-515", "ULT-054", "GDEV-032"], "U64 assertions");
      return;
    }
    ctx.notApplicable(["GDEV-092", "ULT-054b"], "C64U assertions");
    // The 32 MHz values come from the served text, so a change of the text is checked against this run.
    const served32 = u64Probe32Values(fs.readFileSync(TECHNIQUES, "utf8"));
    const probes = PROBE_SPEEDS.map((s) => (s.mhz === 32 ? { ...s, allowed: served32 } : s));
    const runs = {};
    for (const [mode, badline] of ENTRY_RUNS) {
      await ctx.configSet(U64, "Turbo Control", mode);
      if (mode === "Manual") await ctx.configSet(U64, "CPU Speed", " 8");
      if (badline) await ctx.configSet(U64, "Badline Timing", badline);
      await ctx.writemem(0xc0ff, [0]);
      await ctx.runPrg(entryProgram());
      await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 15000, intervalMs: 500 });
      const m = await ctx.readmem(0xc000, 2);
      runs[`${mode}${badline ? `, Badline Timing ${badline}` : ""}`] = { mode, badline: badline ?? (await ctx.configGet(U64, "Badline Timing")), d030: h(m[0]), d031: h(m[1]) };
    }
    ctx.observe("afterReset", runs);
    // Registers mode with Badline Timing Enabled; the program writes $D031 with bit 7 clear.
    await ctx.configSet(U64, "Turbo Control", "U64 Turbo Registers");
    await ctx.configSet(U64, "Badline Timing", "Enabled");
    await ctx.writemem(0xc0ff, [0]);
    await ctx.runPrg(fullProgram(U64_MHZ, probes));
    // No reads while the program runs (a REST read pauses the CPU): 5.5 s hold, about 6 s of loops and frames at 1-4 MHz.
    await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 25000, timeoutMs: 60000, intervalMs: 2000 });
    const m = await ctx.readmem(0xc000, 0x280);
    ctx.artifact("probe.bin", m);
    const d = decodeProbe(m, U64_MHZ, probes);
    ctx.observe("probe", d);
    ctx.observe("probe32Histogram", Object.fromEntries(d.probes.map((p) => [`${p.mhz} MHz`, p.samples.reduce((h, v) => ({ ...h, [v]: (h[v] ?? 0) + 1 }), {})])));
    const e = entryFailures(runs);
    const p = probeFailures(d);
    ctx.expect("after reset", "$D031 $00 in U64 Turbo Registers and TurboEnable Bit (both Badline Timing values), $FF in Off and Manual; $D030 $FF in the registers mode, $FE in TurboEnable Bit");
    ctx.expect("probe", probes.map((s) => `${s.mhz} MHz: ${s.allowed.join(" or ")}`).join("; "));
    ctx.expect("C64 time", "frame median 19,656 ticks (+1, + poll latency 7 / speed) at every index; 100 $D41B steps in 25,600 +-256 ticks at 1 and 48 MHz; screen-on loop at least 3 % slower than blanked at 48 MHz");
    ctx.check("each speed index took effect (CIA-timed loop)", p.speed.length === 0, p.speed.join("; "));
    for (const id of ["GDEV-084", "GDEV-085"]) ctx.check(`${id} register reads after the reset`, e[id].length === 0, e[id].join("; "), id);
    const raster = rasterTimingFailures(d.speeds);
    ctx.check("GDEV-032 a fixed-cycle loop in phi2 time per speed", raster.length === 0, raster.length ? raster.join("; ") : d.speeds.map((s) => `${s.mhz} MHz ${s.ratio}`).join(", "), "GDEV-032");
    for (const id of ["GDEV-091", "GDEV-094", "GDEV-515", "ULT-054"]) ctx.check(`${id} probe and timing`, p[id].length === 0, p[id].join("; "), id);
  },
};
