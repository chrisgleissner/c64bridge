// Ultimate Audio sampler period per sample (issue #265). Checks data/ultimate/hardware.md "Ultimate Audio sampler"
// (rate = 6.25 MHz / (divider + 1)), data/ultimate/streaming.md (same formula) and data/ultimate/converters.md
// "convert_sample" (period = divider + 1 + fetch ticks x prescale; prescale 3/4 U64, 1/2 C64U; src/assets/sampler.ts).
// Method: voice 0 plays N samples from REU memory with volume 0 and IRQ-at-end; a C64 program times enable to the
// IRQ status bit ($DF20 even offset) with the cascaded CIA 2 timers. Registers: fpga/io/sampler/vhdl_source/sampler_regs.vhd.
import { BASIC_STUB } from "../device.mjs";

const DIVIDERS = [128, 141, 283, 391, 567, 1000];
const REPS = 5;
// k per target: measured on the U64 and the C64U (SMP-031, SMP-029); U2 and U2+L from the source (SMP-033, 50 MHz).
const PRESCALE = { u64: 3 / 4, c64u: 1 / 2, u2: 1 };
const PHI2 = { 1: 985248.4, 0: 1022727.1 }; // $02A6 = 1 PAL, 0 NTSC (nominal crystal / 18 or / 14)
const TICK = 6.25e6;

const configs = [];
for (const bits of [8, 16]) for (const div of DIVIDERS) configs.push({ bits, div, n: Math.round((0.5 * TICK) / (div + 2)) });

// Wait for 50 frames (raster line 0 once per frame, about 1 s) before the sampler is used. A run_prg start goes through
// the boot cartridge; once the program runs, the firmware polls every 10 ms until that cartridge is off and then restores
// the cartridge settings (1541ultimate C64_Subsys::restoreCart -> set_cartridge -> set_emulation_flags), which writes
// C64_SAMPLER_ENABLE = 0 and then 1 again. While that happens $DF20 reads $FF and a playing voice stops. On the U2+L
// (3.15a bc1e47f85) this fell into the first 8-bit measurements in 8 of 12 runs on 2026-12-04, about 15 ms after the
// start; with the detection loop below alone the case passed only when it fell into that loop.
const FRAMES_50 = ` ldx #50
fw1: lda $d012
 bne fw1
 lda $d011
 bmi fw1
fw2: lda $d012
 beq fw2
 dex
 bne fw1`;

const program = () => `${BASIC_STUB}
res = $c000
ptr = $fb
tix = $fd
cnt = $fe
pre = $fa
start: sei
${FRAMES_50}
 lda #$7f
 sta $dd0d
 lda $dd0d
 lda #0
 sta $c3ff
 lda $02a6
 sta $c3fe
 lda #0
 sta $f5
 sta $f6
 ldx #0
det: lda $df21
 cmp #$10
 bne detf
 lda $df23
 cmp #$10
 bne detf
 lda $df20
 bne detf
 inx
 bne det
 jmp detok
detf: ldx #0
 inc $f5
 bne det
 inc $f6
 bne det
detok: lda $f5
 sta $c3fc
 lda $f6
 sta $c3fd
 lda #<res
 sta ptr
 lda #>res
 sta ptr+1
 lda #0
 sta tix
entry: ldy tix
 lda tab,y
 cmp #$ff
 beq done
 lda #${REPS}
 sta cnt
rep: jsr measure
 dec cnt
 bne rep
 lda tix
 clc
 adc #6
 sta tix
 jmp entry
done: lda #$a5
 sta $c3ff
hang: jmp hang

measure: ldy tix
 lda #0
 sta $df20
 lda #$ff
 sta $df3f
 lda #0
 sta $df21
 lda #8
 sta $df22
 lda #1
 sta $df24
 lda #0
 sta $df25
 sta $df26
 sta $df27
 lda tab+3,y
 sta $df29
 lda tab+4,y
 sta $df2a
 lda tab+5,y
 sta $df2b
 lda tab+1,y
 sta $df2e
 lda tab+2,y
 sta $df2f
 lda #$ff
 sta $df31
 sta $df32
 sta $df33
 sta $df35
 sta $df36
 sta $df37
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
 lda $df20
 sta pre
 lda tab,y
 ldx #$11
 sta $df20
 stx $dd0e
wait: lda $df20
 beq wait
 ldx #0
 stx $dd0e
 stx $dd0f
 ldy #5
 sta (ptr),y
 dey
 lda pre
 sta (ptr),y
 ldy #0
 lda $dd07
 sta (ptr),y
 iny
 lda $dd06
 sta (ptr),y
 iny
 lda $dd05
 sta (ptr),y
 iny
 lda $dd04
 sta (ptr),y
 lda #0
 sta $df20
 lda #$ff
 sta $df3f
 lda ptr
 clc
 adc #8
 sta ptr
 bcc m1
 inc ptr+1
m1: rts

tab:
${configs.map((c) => { const len = c.n * (c.bits / 8); return ` .byte $${c.bits === 8 ? "05" : "15"}, ${c.div >> 8}, ${c.div & 255}, ${len >> 16}, ${(len >> 8) & 255}, ${len & 255}`; }).join("\n")}
 .byte $ff
`;

/** Least squares y = a x + b. */
function fit(points) {
  const n = points.length, sx = points.reduce((s, p) => s + p[0], 0), sy = points.reduce((s, p) => s + p[1], 0);
  const sxx = points.reduce((s, p) => s + p[0] * p[0], 0), sxy = points.reduce((s, p) => s + p[0] * p[1], 0);
  const a = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  return { a, b: (sy - a * sx) / n };
}

export default {
  assertions: ["A:SMP-003", "A:SMP-025", "A:SMP-027", "A:SMP-029", "A:SMP-031", "A:SMP-033", "A:SMP-034", "A:SMP-039", "A:SMP-044"],
  // u2: the U2's sampler in the C64U's cartridge port; SMP-033 gives k = 1 for the U2 and U2+L. SMP-039 and SMP-044 (the
  // U64 and C64U table and converter values) do not apply there.
  targets: ["u64", "c64u", "u2"],
  description: "Ultimate Audio sampler: time per sample for 8-bit and 16-bit data at several dividers, measured with CIA 2 from enable to the end-of-sample IRQ status bit",
  timeoutMs: 180000,
  async run(ctx) {
    // SMP-033 (k = 1) covers the U2 and the U2+L; the U2+ has k = 4/5 (SMP-032), which this case does not state.
    if (ctx.target === "u2" && /II\+$/.test(ctx.info?.product ?? "")) { ctx.check("product is a U2 or U2+L (k = 1, SMP-033)", false, `${ctx.info.product}: k = 4/5 (SMP-032) is not checked by this case`); return; }
    await ctx.configSet("C64 and Cartridge Settings", "Map Ultimate Audio $DF20-DFFF", "Enabled");
    await ctx.runPrg(program());
    const expectedMs = configs.reduce((s, c) => s + (REPS * c.n * (c.div + 2)) / TICK, 0) * 1000;
    await ctx.waitByte(0xc3ff, (b) => b === 0xa5, { firstDelayMs: expectedMs * 1.1 + 4000, timeoutMs: expectedMs * 2 + 30000, intervalMs: 1000 });
    const raw = await ctx.readmem(0xc000, configs.length * REPS * 8);
    const [detLo, detHi, pal] = await ctx.readmem(0xc3fc, 3);
    // Failed passes of the 256-read detection loop (hardware.md "Detecting the sampler") before the mapping answered.
    ctx.observe("detectionRetries", detLo + 256 * detHi);
    const phi2 = PHI2[pal] ?? PHI2[1];
    const prescale = PRESCALE[ctx.target];
    const rows = [];
    configs.forEach((c, i) => {
      const cycles = [], statuses = [];
      for (let r = 0; r < REPS; r++) {
        const o = (i * REPS + r) * 8;
        const tb = raw.readUInt16BE(o), ta = raw.readUInt16BE(o + 2);
        cycles.push((0xffff - tb) * 65536 + (0xffff - ta));
        statuses.push(raw.subarray(o + 4, o + 6).toString("hex"));
      }
      // Valid run: IRQ status $00 before enable and $01 (voice 0 only) at the end. Before the mapping takes effect
      // $DF20 is open bus; such runs are reported in `statuses` and left out.
      const valid = cycles.filter((_, r) => statuses[r] === "0001");
      const per = valid.map((x) => x / c.n);
      const mean = per.reduce((s, x) => s + x, 0) / per.length;
      const ticks = (mean * TICK) / phi2;
      const spreadTicks = ((Math.max(...per) - Math.min(...per)) * TICK) / phi2;
      const converter = c.div + 1 + (c.bits / 8) * prescale;
      rows.push({ bits: c.bits, divider: c.div, samples: c.n, reps: per.length, statuses, cyclesPerSample: +mean.toFixed(4), ticksNominalPhi2: +ticks.toFixed(4), spreadTicks: +spreadTicks.toFixed(4),
        offsetFromDividerPlus1: +(ticks - c.div - 1).toFixed(4), converterTicks: converter, deviationFromConverterPct: +((ticks / converter - 1) * 100).toFixed(4),
        deviationFromDividerPlus1Pct: +((ticks / (c.div + 1) - 1) * 100).toFixed(4), rateHz: +((TICK / ticks)).toFixed(1) });
    });
    ctx.artifact("sampler-raw.json", { pal, phi2, raw: raw.toString("hex"), rows });
    ctx.observe("videoStandard", pal === 1 ? "PAL" : "NTSC");
    ctx.observe("rows", rows.map((r) => `${r.bits}-bit div ${r.divider}: ${r.ticksNominalPhi2} ticks (spread ${r.spreadTicks}, n=${r.reps}), ${r.rateHz} Hz`));
    // Assertion IDs of the formula checks: SMP-025 (period formula), SMP-039 (table), SMP-044 (converter platform values),
    // and the measured row of the target's table line (SMP-029 C64U, SMP-031 U64).
    const formulaIds = ctx.target === "u2" ? ["SMP-025", "SMP-033"] : ["SMP-025", "SMP-039", "SMP-044", ctx.target === "c64u" ? "SMP-029" : "SMP-031"];
    const others = { c64u: ["SMP-031", "SMP-033", "SMP-034"], u64: ["SMP-029", "SMP-027", "SMP-033"], u2: ["SMP-027", "SMP-029", "SMP-031", "SMP-034", "SMP-039", "SMP-044"] }[ctx.target];
    ctx.notApplicable(others, `stated for other targets than ${ctx.target}`);
    ctx.check("sampler present: every configuration has valid runs (IRQ status $01)", rows.every((r) => r.reps > 0), rows.map((r) => `${r.bits}/${r.divider}: ${r.reps}`).join(", "), "SMP-003");
    // Fit cycles per sample = k (divider + 1 + c): c is the fetch offset in divider ticks, k the phi2 cycles per tick.
    for (const bits of [8, 16]) {
      const f = fit(rows.filter((r) => r.bits === bits).map((r) => [r.divider + 1, r.cyclesPerSample]));
      const offset = f.b / f.a;
      ctx.observe(`fit${bits}`, { offsetTicks: +offset.toFixed(4), impliedPhi2Hz: +(f.a * TICK).toFixed(1) });
      ctx.expect(`fit${bits}`, { offsetTicks: (bits / 8) * prescale, source: "converters.md / src/assets/sampler.ts" });
      ctx.check(`fit${bits}.offset`, Math.abs(offset - (bits / 8) * prescale) < 0.05, `offset ${offset.toFixed(4)} ticks, converter formula ${(bits / 8) * prescale}`, formulaIds);
    }
    ctx.expect("hardware.md", "rate = 6.25 MHz / (divider + 1), measured up to 1.2 % below");
    for (const r of rows) ctx.check(`${r.bits}-bit div ${r.divider}`, Math.abs(r.deviationFromConverterPct) < 0.05, `${r.ticksNominalPhi2} ticks vs converter ${r.converterTicks} (${r.deviationFromConverterPct} %)`, formulaIds);
    if (ctx.target === "c64u") ctx.check("6.25 MHz / (divider + 1) is above the measured rate at every divider", rows.every((r) => r.deviationFromDividerPlus1Pct > 0), rows.map((r) => r.deviationFromDividerPlus1Pct).join(", "), "SMP-027");
    else if (ctx.target === "u64") {
      const rate = (div) => rows.find((r) => r.bits === 8 && r.divider === div)?.rateHz;
      ctx.check("U64 8-bit: 43,782 Hz at divider 141 and 10,989 Hz at 567, not 43,517 and 10,909", Math.abs(rate(141) - 43782) < 5 && Math.abs(rate(567) - 10989) < 2, `${rate(141)} Hz, ${rate(567)} Hz`, "SMP-034");
    }
  },
};
