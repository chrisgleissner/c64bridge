// Turbo registers per `Turbo Control` mode (data/ultimate/hardware.md "Turbo (CPU speed)", tables of modes and
// registers; "VICE versus an Ultimate"). For each mode a program reads $D030, $D031, $D07A, $D0BC right after the
// run_prg reset, waits 5.5 s (past the forced 1 MHz window), then writes the registers and measures the CPU speed
// with a fixed-cycle loop timed by CIA 2 (screen blanked, so no badline stalls).
import { BASIC_STUB } from "../device.mjs";

const LOOP_CYCLES = 4 * (256 * (255 * 5 + 4 + 5) - 1 + 8) - 1; // nested dey/bne, dex/bne, dec/bne loop below
const PHI2 = { 1: 985248.4, 0: 1022727.1 };

// Steps after the wait: [label, assembler code before the measurement]
const STEPS = [
  ["initial", ""],
  ["d031=$0F", " lda #$0f\n sta $d031"],
  ["d031=$8F", " lda #$8f\n sta $d031"],
  ["d031=$00", " lda #$00\n sta $d031"],
  ["d031=$0F,d030=$00", " lda #$0f\n sta $d031\n lda #$00\n sta $d030"],
  ["d031=$0F,d030=$01", " lda #$01\n sta $d030"],
  ["write d07b", " lda #$00\n sta $d07b"],
  ["write d07a", " lda #$00\n sta $d07a"],
];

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

measure: stx $fb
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

const MODES = {
  u64: ["Off", "Manual", "U64 Turbo Registers", "TurboEnable Bit"],
  c64u: ["Off", "Manual", "C64U Turbo Registers", "TurboEnable Bit"],
  vice: [null],
};
const TOP = { u64: 48, c64u: 64 };
const MANUAL_SPEED = " 8";

export default {
  assertions: ["A:ULT-028", "A:ULT-029", "A:ULT-030", "A:ULT-031", "A:ULT-048", "A:ULT-049", "A:ULT-050", "A:ULT-179"],
  targets: ["u64", "c64u", "vice"],
  description: "Turbo registers $D030/$D031/$D07A/$D07B/$D0BC per Turbo Control mode, and the CPU speed after each register write, timed with CIA 2",
  timeoutMs: 240000,
  async run(ctx) {
    const h = (b) => `$${b.toString(16).toUpperCase().padStart(2, "0")}`;
    const results = {};
    for (const mode of MODES[ctx.target]) {
      if (mode) {
        await ctx.configSet("U64 Specific Settings", "Turbo Control", mode);
        await ctx.configSet("U64 Specific Settings", "CPU Speed", MANUAL_SPEED);
      }
      await ctx.runPrg(program());
      await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 9000, timeoutMs: 60000, intervalMs: 1000 });
      const m = await ctx.readmem(0xc000, 0x80);
      const phi2 = PHI2[m[4]] ?? PHI2[1];
      const steps = {};
      STEPS.forEach(([label], i) => {
        const o = 0x40 + i * 4;
        const cia = (0xffff - m.readUInt16BE(o)) * 65536 + (0xffff - m.readUInt16BE(o + 2));
        steps[label] = { d030: h(m[0x10 + i * 2]), d031: h(m[0x11 + i * 2]), mhz: +((LOOP_CYCLES / cia) * (phi2 / 1e6)).toFixed(3), ratio: +(LOOP_CYCLES / cia).toFixed(4) };
      });
      results[mode ?? "vice"] = { afterReset: { d030: h(m[0]), d031: h(m[1]), d07a: h(m[2]), d0bc: h(m[3]) }, steps };
    }
    ctx.artifact("turbo.json", results);
    ctx.observe("modes", results);
    // Speeds compare the CPU cycles per phi2 cycle (`ratio`) with the MHz label of the speed index (hardware.md table).
    const near = (a, b) => Math.abs(a / b - 1) < 0.03;
    if (!ctx.hw) {
      const r = results.vice;
      ctx.expect("vice", "$D030/$D031 read $FF; speed 1x (hardware.md VICE table)");
      ctx.check("vice $D030/$D031", r.afterReset.d030 === "$FF" && r.afterReset.d031 === "$FF", JSON.stringify(r.afterReset));
      ctx.check("vice speed", Object.values(r.steps).every((s) => near(s.ratio, 1)), JSON.stringify(r.steps));
      return;
    }
    const [off, manual, regs, enableBit] = MODES[ctx.target];
    const top = TOP[ctx.target];
    ctx.expect("Off", "1 MHz; $D030/$D031 read $FF");
    ctx.check("Off reads $FF", results[off].afterReset.d030 === "$FF" && results[off].afterReset.d031 === "$FF", JSON.stringify(results[off].afterReset));
    ctx.check("Off speed 1 MHz", Object.values(results[off].steps).every((s) => near(s.ratio, 1)), JSON.stringify(results[off].steps));
    ctx.expect("Manual", `CPU Speed (${MANUAL_SPEED.trim()} MHz) applies; $D031 reads $FF; $D07A/$D07B no effect`);
    ctx.check("Manual $D031 $FF", results[manual].afterReset.d031 === "$FF", results[manual].afterReset.d031);
    ctx.check("Manual speed", Object.values(results[manual].steps).every((s) => near(s.ratio, 8)), JSON.stringify(results[manual].steps));
    ctx.expect(regs, `after reset $D031 $00 and 1 MHz; $0F/$8F top speed ${top} MHz; $00 1 MHz; $D07B -> CPU Speed; $D07A -> 1 MHz, $D031 $00`);
    const r = results[regs].steps;
    ctx.check(`${regs} after reset`, results[regs].afterReset.d031 === "$00" && near(r.initial.ratio, 1), `${results[regs].afterReset.d031}, ${r.initial.mhz} MHz`);
    ctx.check(`${regs} $0F`, near(r["d031=$0F"].ratio, top), `${r["d031=$0F"].ratio}x`);
    ctx.check(`${regs} $8F`, near(r["d031=$8F"].ratio, top), `${r["d031=$8F"].ratio}x`);
    ctx.check(`${regs} $00`, near(r["d031=$00"].ratio, 1), `${r["d031=$00"].mhz} MHz`);
    ctx.check(`${regs} $D07B`, near(r["write d07b"].ratio, 8), `${r["write d07b"].mhz} MHz, $D031 ${r["write d07b"].d031}`);
    ctx.check(`${regs} $D07A`, near(r["write d07a"].ratio, 1) && r["write d07a"].d031 === "$00", `${r["write d07a"].mhz} MHz, $D031 ${r["write d07a"].d031}`);
    ctx.expect("TurboEnable Bit", "as registers mode plus $D030 bit 0 (0 = 1 MHz, 1 = selected speed)");
    const e = results[enableBit].steps;
    ctx.check("TurboEnable $D030=0", near(e["d031=$0F,d030=$00"].ratio, 1), `${e["d031=$0F,d030=$00"].mhz} MHz`);
    ctx.check("TurboEnable $D030=1 selects CPU Speed", near(e["d031=$0F,d030=$01"].ratio, 8), `${e["d031=$0F,d030=$01"].ratio}x, $D031 ${e["d031=$0F,d030=$01"].d031}`);
  },
};
