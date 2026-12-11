// Turbo registers per `Turbo Control` mode (data/ultimate/hardware.md "Turbo (CPU speed)", tables of modes and
// registers; "VICE versus an Ultimate"). For each mode a program reads $D030, $D031, $D07A, $D0BC right after the
// run_prg reset, measures the CPU speed once and reads $D0BC again (inside the forced 1 MHz window), waits 5.5 s,
// then writes the registers and measures the CPU speed after each write with a fixed-cycle loop timed by CIA 2
// (screen blanked, so no badline stalls).
import { BASIC_STUB } from "../device.mjs";
import { readItem } from "../config-item.mjs";

export const LOOP_CYCLES = 4 * (256 * (255 * 5 + 4 + 5) - 1 + 8) - 1; // nested dey/bne, dex/bne, dec/bne loop below
export const PHI2 = { 1: 985248.4, 0: 1022727.1 };

// Steps after the wait: [label, assembler code before the measurement]
const STEPS = [
  ["initial", ""],
  ["d031=$0F", " lda #$0f\n sta $d031"],
  ["d031=$8F", " lda #$8f\n sta $d031"],
  ["d031=$8E", " lda #$8e\n sta $d031"],
  ["d031=$00", " lda #$00\n sta $d031"],
  ["d031=$0F,d030=$00", " lda #$0f\n sta $d031\n lda #$00\n sta $d030"],
  ["d031=$0F,d030=$01", " lda #$01\n sta $d030"],
  ["write d07b", " lda #$00\n sta $d07b"],
  ["write d07a", " lda #$00\n sta $d07a"],
];

export const MEASURE = `measure: stx $fb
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
 lda #4
 sta $fd
 ldx #0
 ldy #0
 lda #$11
 sta $dd0e
l1: dey
 bne l1
 dex
 bne l1
 dec $fd
 bne l1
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
 rts
`;

// ULT-047: `$D031` bit 7 at 1 MHz (speed index 0), screen blanked, screen on, and screen on with eight double-height
// sprites; and the value a `$D07B` write loads at CPU Speed index 3. Each loop lasts about 1.3 s (some 66 frames).
export const BIT7_LOOPS = ["blank", "screen on", "sprites"].flatMap((display) => [0x00, 0x80].map((d031) => ({ display, d031 })));
const bit7Program = () => `${BASIC_STUB}
start: sei
 lda #$7f
 sta $dd0d
 lda #0
 sta $c0ff
 sta $d015
 lda $d031
 sta $c000
 ldx #$60
 jsr measure
 ldx #16
 lda #100
sp: sta $d000,x
 dex
 bpl sp
 lda #0
 sta $d010
 lda #$ff
 sta $d017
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
 sta $d07b
 lda $d031
 sta $c001
 lda #$03
 sta $d031
 lda $d031
 sta $c002
 lda #$83
 sta $d031
 lda $d031
 sta $c003
${BIT7_LOOPS.map(({ display, d031 }, i) => ` lda $d011
 ${display === "blank" ? "and #$ef" : "ora #$10"}
 sta $d011
 lda #${display === "sprites" ? 255 : 0}
 sta $d015
 lda #${d031}
 sta $d031
 ldx #<($c040+${i * 4})
 jsr measure`).join("\n")}
 lda #0
 sta $d031
 sta $d015
 lda $d011
 ora #$10
 sta $d011
 lda #$a5
 sta $c0ff
hang: jmp hang

${MEASURE}`;

/** Cycles per phi2 of the six loops of bit7Program, from the $C000 block. */
export function decodeBit7(m) {
  const ratios = BIT7_LOOPS.map((l, i) => {
    const o = 0x40 + i * 4;
    return { ...l, ratio: +(LOOP_CYCLES / ((0xffff - m.readUInt16BE(o)) * 65536 + (0xffff - m.readUInt16BE(o + 2)))).toFixed(5) };
  });
  return { afterReset: m[0], afterD07b: m[1], read03: m[2], read83: m[3], ratios };
}

/**
 * Failures of ULT-047; `runs` maps each `Badline Timing` value to a decoded block. Tolerances: with bit 7 set every
 * display keeps the blanked figure within 0.2 percent (the bound of hardware.md "Timing"); with bit 7 clear bad lines
 * take 5.4 to 5.5 percent (bench), widened by 0.2 for the frame phase of a 66-frame loop, and the sprites a further
 * 4.2 to 4.4 percent of the screen-on figure, of which at least 3.5 is required.
 */
export function bit7Failures(runs) {
  const f = [];
  for (const [badline, loaded] of [["Enabled", 0x03], ["Disabled", 0x83]]) {
    const r = runs[badline];
    if (!r) { f.push(`no run with Badline Timing ${badline}`); continue; }
    if (r.afterD07b !== loaded) f.push(`${badline}: $D031 after a $D07B write ${r.afterD07b}`);
    if (r.read03 !== 0x03 || r.read83 !== 0x83) f.push(`${badline}: $D031 reads ${r.read03}, ${r.read83} after writing $03, $83`);
    const at = (display, d031) => r.ratios.find((x) => x.display === display && x.d031 === d031).ratio;
    const loss = (a, b) => 100 * (1 - b / a);
    for (const d031 of [0, 0x80]) if (Math.abs(at("blank", d031) - 1) > 0.002) f.push(`${badline}: blanked loop ${at("blank", d031)} cycles per phi2`);
    for (const display of ["screen on", "sprites"]) if (!(Math.abs(loss(at("blank", 0x80), at(display, 0x80))) < 0.2)) f.push(`${badline}: bit 7 set, ${display} ${at(display, 0x80)}`);
    const bad = loss(at("blank", 0), at("screen on", 0)), sprites = loss(at("screen on", 0), at("sprites", 0));
    if (!(bad > 5.2 && bad < 5.7)) f.push(`${badline}: bit 7 clear, bad-line loss ${bad.toFixed(2)} %`);
    if (!(sprites > 3.5)) f.push(`${badline}: bit 7 clear, sprite loss ${sprites.toFixed(2)} %`);
  }
  return f;
}

// UPIC-019: `$D031` = `$8F` is written as the first action of a program started by run_prg, then the loop is timed
// EARLY_LOOPS times in a row (about 1.3 s each at 1 MHz). The first loop must run at 1 MHz although `$D031` reads `$8F`;
// a later loop runs at the top speed once the forced 1 MHz window has ended.
export const EARLY_LOOPS = 8;
const earlyProgram = () => `${BASIC_STUB}
start: sei
 lda #$7f
 sta $dd0d
 lda #0
 sta $c0ff
 lda #$8f
 sta $d031
 lda $d031
 sta $c000
 lda $d011
 and #$ef
 sta $d011
${Array.from({ length: EARLY_LOOPS }, (_, i) => ` ldx #<($c040+${i * 4})
 jsr measure`).join("\n")}
 lda #0
 sta $d031
 lda $d011
 ora #$10
 sta $d011
 lda #$a5
 sta $c0ff
hang: jmp hang

${MEASURE}`;

/** Cycles per phi2 of each early loop, and the `$D031` value read back before the first. */
export function decodeEarly(m) {
  const ratios = Array.from({ length: EARLY_LOOPS }, (_, i) => {
    const o = 0x40 + i * 4;
    return +(LOOP_CYCLES / ((0xffff - m.readUInt16BE(o)) * 65536 + (0xffff - m.readUInt16BE(o + 2)))).toFixed(4);
  });
  return { d031: m[0], ratios };
}

const program = () => `${BASIC_STUB}
start: sei
 lda #$7f
 sta $dd0d
 lda #0
 sta $c0ff
 lda $d030
 sta $c000
 lda $d031
 sta $c001
 lda $d07a
 sta $c002
 lda $d0bc
 sta $c003
 lda $02a6
 sta $c004
 lda $d011
 and #$ef
 sta $d011
 ldx #$68
 jsr measure
 lda $d0bc
 sta $c005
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
${STEPS.map(([, code], i) => `${code}
 lda $d030
 sta $c010+${i * 2}
 lda $d031
 sta $c011+${i * 2}
 lda $d0bc
 sta $c030+${i}
 ldx #<($c040+${i * 4})
 jsr measure`).join("\n")}
 lda #0
 sta $d031
 lda $d011
 ora #$10
 sta $d011
 lda #$a5
 sta $c0ff
hang: jmp hang

${MEASURE}`;

const MODES = {
  u64: ["Off", "Manual", "U64 Turbo Registers", "TurboEnable Bit"],
  c64u: ["Off", "Manual", "C64U Turbo Registers", "TurboEnable Bit"],
  vice: [null],
};
const TOP = { u64: 48, c64u: 64 };
const MANUAL_SPEED = " 8";
const U64_SETTINGS = "U64 Specific Settings";
const DETECT = "SuperCPU Detect (D0BC)";

export default {
  assertions: ["A:ULT-047", "A:ULT-028", "A:ULT-029", "A:ULT-030", "A:ULT-031", "A:ULT-048", "A:ULT-049", "A:ULT-056", "A:ULT-179", "A:ULT-186", "A:UPIC-012", "A:UPIC-013", "A:UPIC-019", "A:UPIC-052", "A:ULT-022", "A:ULT-200", "A:ULT-035", "A:GDEV-087", "A:GDEV-544"],
  targets: ["u64", "c64u", "vice"],
  needs: ["config:U64 Specific Settings"],
  description: "Turbo registers $D030/$D031/$D07A/$D07B/$D0BC per Turbo Control mode, and the CPU speed after each register write, timed with CIA 2",
  timeoutMs: 420000,
  async run(ctx) {
    const h = (b) => `$${b.toString(16).toUpperCase().padStart(2, "0")}`;
    const results = {};
    // ULT-047/ULT-056 depend on `Badline Timing`: the four mode runs use the device's setting (recorded); one more
    // registers-mode run uses the other value, so the event that loads $D031 bit 7 is observed for both values.
    let badline;
    if (ctx.hw) { try { badline = await ctx.configGet("U64 Specific Settings", "Badline Timing"); } catch (e) { ctx.observe("badlineTimingError", String(e.message ?? e)); } }
    ctx.observe("badlineTiming", badline ?? null);
    const otherBadline = badline === "Enabled" ? "Disabled" : badline === "Disabled" ? "Enabled" : undefined;
    const runs = MODES[ctx.target].map((mode) => [mode, mode, badline, "Enabled"]);
    if (ctx.hw && otherBadline) runs.push([`${MODES[ctx.target][2]}, Badline Timing ${otherBadline}`, MODES[ctx.target][2], otherBadline, "Enabled"]);
    if (ctx.hw) runs.push(...MODES[ctx.target].map((mode) => [`${mode}, SuperCPU Detect Disabled`, mode, badline, "Disabled"]));
    // UPIC-012: the registers mode with `CPU Speed` set to the top entry of the list the device gives.
    const speedItem = ctx.hw ? await readItem(ctx, U64_SETTINGS, "CPU Speed") : null;
    const topEntry = speedItem?.values?.at(-1);
    ctx.observe("cpuSpeedValues", speedItem?.values ?? null);
    const TOP_KEY = `${MODES[ctx.target][2]}, CPU Speed ${topEntry}`;
    if (ctx.hw && ctx.target === "c64u" && topEntry) runs.push([TOP_KEY, MODES.c64u[2], badline, "Enabled", topEntry]);
    for (const [key, mode, badlineValue, detect, speed] of runs) {
      if (mode) {
        await ctx.configSet(U64_SETTINGS, "Turbo Control", mode);
        await ctx.configSet(U64_SETTINGS, "CPU Speed", speed ?? MANUAL_SPEED);
        await ctx.configSet(U64_SETTINGS, DETECT, detect);
        const configured = await ctx.configGet(U64_SETTINGS, DETECT);
        if (configured !== detect) throw new Error(`SuperCPU Detect: expected ${detect}, read ${configured}`);
        if (badlineValue) await ctx.configSet(U64_SETTINGS, "Badline Timing", badlineValue);
      }
      await ctx.writemem(0xc0ff, [0]);
      await ctx.runPrg(program());
      await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 19000, timeoutMs: 60000, intervalMs: 1000 });
      const m = await ctx.readmem(0xc000, 0x80);
      const phi2 = PHI2[m[4]] ?? PHI2[1];
      const steps = {};
      STEPS.forEach(([label], i) => {
        const o = 0x40 + i * 4;
        const cia = (0xffff - m.readUInt16BE(o)) * 65536 + (0xffff - m.readUInt16BE(o + 2));
        steps[label] = { d030: h(m[0x10 + i * 2]), d031: h(m[0x11 + i * 2]), d0bc: h(m[0x30 + i]), mhz: +((LOOP_CYCLES / cia) * (phi2 / 1e6)).toFixed(3), ratio: +(LOOP_CYCLES / cia).toFixed(4) };
      });
      const startCia = (0xffff - m.readUInt16BE(0x68)) * 65536 + (0xffff - m.readUInt16BE(0x6a));
      const start = { ratio: +(LOOP_CYCLES / startCia).toFixed(4), mhz: +((LOOP_CYCLES / startCia) * (phi2 / 1e6)).toFixed(3), d0bcAfter: h(m[5]) };
      let configured;
      if (ctx.hw && mode) {
        configured = { "Turbo Control": await ctx.configGet(U64_SETTINGS, "Turbo Control"), "CPU Speed": await ctx.configGet(U64_SETTINGS, "CPU Speed"), "Badline Timing": await ctx.configGet(U64_SETTINGS, "Badline Timing") };
        // ULT-022: the writes to $D030/$D031/$D07A/$D07B of the program are not writes of the configuration items.
        ctx.check(`${key}: the register writes of the program left Turbo Control, CPU Speed and Badline Timing as set`, configured["Turbo Control"] === mode && configured["CPU Speed"] === (speed ?? MANUAL_SPEED) && configured["Badline Timing"] === badlineValue, JSON.stringify(configured), "ULT-022");
      }
      results[key ?? "vice"] = { configured, afterReset: { d030: h(m[0]), d031: h(m[1]), d07a: h(m[2]), d0bc: h(m[3]) }, start, steps };
    }
    if (ctx.target === "u64") {
      const bit7 = {};
      await ctx.configSet(U64_SETTINGS, "Turbo Control", MODES.u64[2]);
      await ctx.configSet(U64_SETTINGS, "CPU Speed", " 4");
      for (const value of ["Enabled", "Disabled"]) {
        await ctx.configSet(U64_SETTINGS, "Badline Timing", value);
        await ctx.writemem(0xc0ff, [0]);
        await ctx.runPrg(bit7Program());
        await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 17000, timeoutMs: 40000, intervalMs: 1000 });
        bit7[value] = decodeBit7(await ctx.readmem(0xc000, 0x80));
      }
      ctx.observe("bit7", bit7);
      const f = bit7Failures(bit7);
      ctx.check("ULT-047 $D031 bit 7 at 1 MHz and the $D07B load per Badline Timing", f.length === 0, f.length ? f.join("; ") : JSON.stringify(bit7), ["ULT-047", "ULT-035"]);
    } else ctx.notApplicable(["ULT-047"], "measured on the U64");
    ctx.artifact("turbo.json", results);
    ctx.observe("modes", results);
    // Speeds compare the CPU cycles per phi2 cycle (`ratio`) with the MHz label of the speed index (hardware.md table).
    const near = (a, b) => Math.abs(a / b - 1) < 0.03;
    if (!ctx.hw) {
      const r = results.vice;
      ctx.expect("vice", "$D030/$D031 read $FF; speed 1x (hardware.md VICE table)");
      ctx.check("vice $D030/$D031", r.afterReset.d030 === "$FF" && r.afterReset.d031 === "$FF", JSON.stringify(r.afterReset));
      ctx.check("vice speed", Object.values(r.steps).every((s) => near(s.ratio, 1)), JSON.stringify(r.steps));
      ctx.notApplicable(["ULT-047", "ULT-028", "ULT-029", "ULT-030", "ULT-031", "ULT-048", "ULT-049", "ULT-056", "ULT-179", "ULT-186", "UPIC-012", "UPIC-013", "UPIC-019", "UPIC-052", "ULT-022", "ULT-200", "ULT-035", "GDEV-087", "GDEV-544"], "Ultimate turbo modes; VICE has none (the VICE reads above name no ID)");
      return;
    }
    const [off, manual, regs, enableBit] = MODES[ctx.target];
    const top = TOP[ctx.target];
    ctx.expect("Off", "1 MHz; $D030/$D031 read $FF");
    ctx.check("Off reads $FF", results[off].afterReset.d030 === "$FF" && results[off].afterReset.d031 === "$FF", JSON.stringify(results[off].afterReset), "ULT-028");
    ctx.check("Off speed 1 MHz", Object.values(results[off].steps).every((s) => near(s.ratio, 1)), JSON.stringify(results[off].steps), ["ULT-028", "ULT-186"]);
    ctx.expect("Manual", `CPU Speed (${MANUAL_SPEED.trim()} MHz) applies; $D031 reads $FF; $D07A/$D07B no effect`);
    ctx.check("Manual $D031 $FF", results[manual].afterReset.d031 === "$FF", results[manual].afterReset.d031, ["ULT-029", "ULT-200"]);
    // Every step of the Manual run includes the writes to $D031, $D07A and $D07B: none changes the speed.
    ctx.check("Manual speed, register writes without effect", Object.values(results[manual].steps).every((s) => near(s.ratio, 8)), JSON.stringify(results[manual].steps), ["ULT-029", "ULT-200", "ULT-049", "ULT-186"]);
    ctx.expect(regs, `after reset $D031 $00 and 1 MHz; $0F/$8F top speed ${top} MHz; $00 1 MHz; $D07B -> CPU Speed; $D07A -> 1 MHz, $D031 $00`);
    const r = results[regs].steps;
    ctx.check(`${regs} after reset`, results[regs].afterReset.d031 === "$00" && near(r.initial.ratio, 1), `${results[regs].afterReset.d031}, ${r.initial.mhz} MHz`, "ULT-030");
    ctx.check(`${regs} $0F`, near(r["d031=$0F"].ratio, top), `${r["d031=$0F"].ratio}x`, ["ULT-030", "ULT-186", "GDEV-087", "GDEV-544"]);
    ctx.check(`${regs} $8F`, near(r["d031=$8F"].ratio, top), `${r["d031=$8F"].ratio}x`, ["ULT-030", "ULT-186", "GDEV-087"]);
    ctx.check(`${regs} $00`, near(r["d031=$00"].ratio, 1), `${r["d031=$00"].mhz} MHz`, ["ULT-030", "ULT-186"]);
    ctx.check(`${regs} $D07B`, near(r["write d07b"].ratio, 8), `${r["write d07b"].mhz} MHz, $D031 ${r["write d07b"].d031}`, ["ULT-030", "ULT-049"]);
    ctx.check(`${regs} $D07A`, near(r["write d07a"].ratio, 1) && r["write d07a"].d031 === "$00", `${r["write d07a"].mhz} MHz, $D031 ${r["write d07a"].d031}`, ["ULT-030", "ULT-049"]);
    ctx.check("$D07A reads $FF in every mode", MODES[ctx.target].every((mode) => results[mode].afterReset.d07a === "$FF"), MODES[ctx.target].map((mode) => results[mode].afterReset.d07a).join(" "), "ULT-049");
    ctx.expect("TurboEnable Bit", "as registers mode plus $D030 bit 0 (0 = 1 MHz, 1 = selected speed)");
    const e = results[enableBit].steps;
    ctx.check("TurboEnable $D030=0", near(e["d031=$0F,d030=$00"].ratio, 1), `${e["d031=$0F,d030=$00"].mhz} MHz`, ["ULT-031", "ULT-048", "ULT-186"]);
    ctx.check("TurboEnable $D030=1 selects CPU Speed", near(e["d031=$0F,d030=$01"].ratio, 8), `${e["d031=$0F,d030=$01"].ratio}x, $D031 ${e["d031=$0F,d030=$01"].d031}`, ["ULT-031", "ULT-048", "ULT-186"]);
    // ULT-049: $D07B and $D07A act in TurboEnable Bit mode as well (the step before them left $D030 bit 0 = 1).
    ctx.check(`${enableBit} $D07B`, near(e["write d07b"].ratio, 8), `${e["write d07b"].mhz} MHz, $D031 ${e["write d07b"].d031}`, "ULT-049");
    ctx.check(`${enableBit} $D07A`, near(e["write d07a"].ratio, 1) && e["write d07a"].d031 === "$00", `${e["write d07a"].mhz} MHz, $D031 ${e["write d07a"].d031}`, "ULT-049");
    // ULT-048: $D030 bit 0 acts only in TurboEnable Bit mode; in the registers mode its reads stay $FF.
    ctx.check("$D030 reads $FF outside TurboEnable Bit mode", [off, manual, regs].every((mode) => results[mode].afterReset.d030 === "$FF"), [off, manual, regs].map((mode) => results[mode].afterReset.d030).join(" "), "ULT-048");
    for (const [key, mode, , detect] of runs) {
      const { afterReset, steps } = results[key];
      // The first measurement runs right after the run_prg reset, inside the window in which the core holds 1 MHz
      // (ULT-060); $D0BC is read right after it. $D0BC follows the selected speed, not the running one: in Manual mode
      // (CPU Speed 8 MHz selected) it reads $01 while the CPU still runs at 1 MHz; after a reset the other modes select
      // 1 MHz ($D031 $00, $D030 bit 0 clear), so it reads $FF.
      const { start } = results[key];
      const expectedAtStart = detect === "Enabled" && mode === manual ? "$01" : "$FF";
      ctx.check(`${key}: $D0BC after the start measurement is ${expectedAtStart}`, start.d0bcAfter === expectedAtStart, `${start.ratio}x, ${start.d0bcAfter} (entry read ${afterReset.d0bc})`, "ULT-186");
      // The 1 MHz hold in Manual mode is a U64 measurement; issue 279 reports 8 MHz from the first instruction on the C64U,
      // so there the start speed is recorded only.
      if (mode === manual && ctx.target === "u64") ctx.check(`${key}: the CPU runs at 1 MHz right after the reset although 8 MHz is selected`, near(start.ratio, 1), `${start.ratio}x`, "ULT-186");
      for (const [step, { d0bc, ratio }] of Object.entries(steps)) {
        if (detect === "Disabled") ctx.check(`${key}: CPU speed after ${step}`, near(ratio, results[mode].steps[step].ratio), `${ratio}x`, "ULT-186");
        const expected = detect === "Enabled" && ratio > 1.03 ? "$01" : "$FF";
        ctx.check(`${key}: $D0BC after ${step} is ${expected}`, d0bc === expected, `${ratio}x, ${d0bc}`, "ULT-186");
      }
    }
    // UPIC-019: the first action of the program writes $D031 = $8F; the first timing loop must still run at 1 MHz.
    await ctx.configSet(U64_SETTINGS, "Turbo Control", regs);
    await ctx.writemem(0xc0ff, [0]);
    await ctx.runPrg(earlyProgram());
    await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 12000, timeoutMs: 90000, intervalMs: 1000 });
    const early = decodeEarly(await ctx.readmem(0xc000, 0x80));
    ctx.observe("earlyWrite", early);
    ctx.check("a $D031 write as the first action of a started program: it reads $8F, the first loop still runs at 1 MHz, a later loop at the top speed", early.d031 === 0x8f && near(early.ratios[0], 1) && early.ratios.slice(1).some((x) => near(x, top)), JSON.stringify(early), "UPIC-019");
    if (ctx.target === "u64") {
      const turboItem = await readItem(ctx, U64_SETTINGS, "Turbo Control");
      ctx.observe("turboControlValues", turboItem.values);
      ctx.check("U64: Turbo Control lists Off, Manual, U64 Turbo Registers, TurboEnable Bit; the top CPU Speed entry is 48", JSON.stringify(turboItem.values) === JSON.stringify(MODES.u64) && parseInt(topEntry, 10) === 48, JSON.stringify({ turbo: turboItem.values, speed: speedItem?.values }), "GDEV-544");
    }
    if (ctx.target === "c64u") {
      // UPIC-012: the item values of the device decide the mode label and the top CPU Speed entry; the registers mode with
      // that entry runs index 15 and a $D07B write at the top speed.
      const turboItem = await readItem(ctx, U64_SETTINGS, "Turbo Control");
      ctx.observe("turboControlValues", turboItem.values);
      ctx.check("Turbo Control lists C64U Turbo Registers and not U64 Turbo Registers", turboItem.values?.includes("C64U Turbo Registers") && !turboItem.values.includes("U64 Turbo Registers"), JSON.stringify(turboItem.values), ["UPIC-012", "GDEV-544"]);
      ctx.check("the top CPU Speed entry is 64", parseInt(topEntry, 10) === 64, JSON.stringify(speedItem?.values), ["UPIC-012", "GDEV-544"]);
      const t = results[TOP_KEY]?.steps;
      ctx.check("registers mode with CPU Speed at its top entry: $D031 = $8F and a $D07B write run at 64 MHz", t && near(t["d031=$8F"].ratio, 64) && near(t["write d07b"].ratio, 64), JSON.stringify(t && { d8f: t["d031=$8F"], d07b: t["write d07b"] }), "UPIC-012");
      // UPIC-052: 63 CPU cycles per phi2 at 64 MHz (3,969 per PAL line); the loop count is exact to 0.01 percent, so 0.05 is a wide bound.
      ctx.check("index 15 runs 63 cycles per phi2", Math.abs(r["d031=$8F"].ratio - 63) < 0.05 && Math.abs(t["d031=$8F"].ratio - 63) < 0.05, `${r["d031=$8F"].ratio}, ${t["d031=$8F"].ratio}`, "UPIC-052");
      // UPIC-013: index 15 is 64 MHz and index 14 is 48 MHz (47 cycles per phi2); near() is 3 percent, far below the 34 percent between them.
      ctx.check("index 15 runs at 64 MHz and index 14 at 48 MHz", near(r["d031=$8F"].ratio, 64) && near(r["d031=$8E"].ratio, 47) && !near(r["d031=$8E"].ratio, 64), JSON.stringify({ i15: r["d031=$8F"].ratio, i14: r["d031=$8E"].ratio }), ["UPIC-013", "GDEV-087"]);
    } else ctx.notApplicable(["UPIC-012", "UPIC-013", "UPIC-052"], "stated for the C64 Ultimate; the U64 table is from the public source");
    ctx.check("Registers: writes to $D030 do not change speed",
      ["d031=$0F,d030=$00", "d031=$0F,d030=$01"].every((step) => near(r[step].ratio, r["d031=$0F"].ratio)),
      JSON.stringify(r), "ULT-048");
    if (ctx.target === "c64u") {
      ctx.check("C64U: $D031 reads the CPU Speed index ($05) after a write to $D07B", r["write d07b"].d031 === "$05", r["write d07b"].d031, "ULT-179");
      ctx.check("C64U: $D030 reads $FE after a reset in TurboEnable Bit mode", results[enableBit].afterReset.d030 === "$FE", results[enableBit].afterReset.d030, "ULT-179");
      const s0f = e["d031=$0F"];
      ctx.check("C64U TurboEnable: $0F to $D031 sets $D030 bit 0 and runs at the top speed", (parseInt(s0f.d030.slice(1), 16) & 1) === 1 && near(s0f.ratio, top - 1), `$D030 ${s0f.d030}, ${s0f.ratio}x`, "ULT-179");
      const s00 = e["d031=$0F,d030=$00"];
      ctx.check("C64U TurboEnable: $00 to $D030 sets $D031 to $00 and 1 MHz", s00.d031 === "$00" && near(s00.ratio, 1), `$D031 ${s00.d031}, ${s00.ratio}x`, "ULT-179");
      const s01 = e["d031=$0F,d030=$01"];
      ctx.check("C64U TurboEnable: $01 to $D030 selects CPU Speed ($D031 $05)", s01.d031 === "$05" && near(s01.ratio, 8), `$D031 ${s01.d031}, ${s01.ratio}x`, "ULT-179");
      // ULT-056: the value a $D07B write loads into $D031 carries bit 7 = 1 with Badline Timing Disabled and 0 with
      // Enabled; after the reset $D031 reads $00 with either value. CPU Speed is 8 MHz (index 5).
      const other = results[`${regs}, Badline Timing ${otherBadline}`];
      if (other) {
        const byValue = { [badline]: results[regs], [otherBadline]: other };
        ctx.check("C64U registers mode: a $D07B write loads $D031 = $05 (Badline Timing Enabled) or $85 (Disabled)", byValue.Enabled.steps["write d07b"].d031 === "$05" && byValue.Disabled.steps["write d07b"].d031 === "$85", `Enabled ${byValue.Enabled.steps["write d07b"].d031}, Disabled ${byValue.Disabled.steps["write d07b"].d031}`, ["ULT-056", "ULT-035"]);
        ctx.check("C64U registers mode: $D031 reads $00 after the reset with either Badline Timing value", byValue.Enabled.afterReset.d031 === "$00" && byValue.Disabled.afterReset.d031 === "$00", `Enabled ${byValue.Enabled.afterReset.d031}, Disabled ${byValue.Disabled.afterReset.d031}`, "ULT-056");
      }
    } else ctx.notApplicable(["ULT-056", "ULT-179"], "stated for the C64 Ultimate 1.2.1 only");
  },
};
