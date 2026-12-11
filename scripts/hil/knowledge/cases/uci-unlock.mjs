// The UCI unlock sequence from software (data/ultimate/multisid.md Detection, UCI-065): $AB to $D038, then $CD to $D036, with no
// access in between. The Command Interface is switched Enabled and Disabled again before each variant, and every variant starts
// only when 256 reads of $DF1D show no $C9 (the interface is off). After the variant the program waits about 0.33 s (65,536 passes of a 5-cycle loop, the wait the firmware cartridge uses) and reads $DF1D
// 256 times. Variants: the sequence, with a read of $D012 between the writes, with a write to $D021 between them, reversed,
// and each key alone. The program runs as a PRG (the CPU sees the same bus as cartridge code).
import { BASIC_STUB } from "../device.mjs";
import { delay, hex } from "../reuProgram.mjs";

const CAT = "C64 and Cartridge Settings";
const w = (reg, v) => ` lda #$${hex(v)}\n sta $${hex(reg, 4)}`;
export const VARIANTS = {
  sequence: [w(0xd038, 0xab), w(0xd036, 0xcd)],
  readBetween: [w(0xd038, 0xab), " lda $d012", w(0xd036, 0xcd)],
  writeBetween: [w(0xd038, 0xab), " lda $d021\n sta $d021", w(0xd036, 0xcd)],
  reversed: [w(0xd036, 0xcd), w(0xd038, 0xab)],
  firstKeyOnly: [w(0xd038, 0xab)],
  secondKeyOnly: [w(0xd036, 0xcd)],
};

const count = (slot, tag) => ` ldy #0
 sty $${hex(slot, 4)}
${tag}: lda $df1d
 cmp #$c9
 bne ${tag}n
 inc $${hex(slot, 4)}
${tag}n: dey
 bne ${tag}`;

/** Variants that cannot unlock first, then the sequence, then the two with an access between the keys. */
export const ORDER = ["firstKeyOnly", "secondKeyOnly", "reversed", "sequence", "sequence+cia", "sequence+reads", "readBetween", "writeBetween"];

/** Optional code before the pre-count: CIA 2 interrupts off and timer A started (as uci-off-detection does), or 4,096 reads of $DF1D. */
export const PREAMBLES = {
  none: "",
  cia: " lda #$7f\n sta $dd0d\n lda #0\n sta $dd0e\n lda #$ff\n sta $dd04\n sta $dd05\n lda #$11\n sta $dd0e",
  reads: " ldx #16\nrdo: ldy #0\nrdi: lda $df1d\n dey\n bne rdi\n dex\n bne rdo",
};
export const program = (label) => { const [name, preamble = "none"] = label.split("+"); return build(name, preamble); };
const build = (name, preamble) => `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
${PREAMBLES[preamble]}
${delay(255, "ws")}
${count(0xc000, "pre")}
${VARIANTS[name].join("\n")}
${delay(255, "dw")}
${count(0xc001, "post")}
 lda #$a5
 sta $cfff
hang: jmp hang
`;

/** A variant is unlocked when the interface was off before (at most 15 of 256 reads $C9) and 256 of 256 reads show $C9 after. */
export const unlocked = (pre, post) => pre <= 15 && post >= 241;
export const stillOff = (pre, post) => pre <= 15 && post <= 15;

export default {
  assertions: ["A:UCI-065"],
  targets: ["c64u"],
  description: "C64U UCI unlock: the $D038/$D036 sequence, with a read or a write between the keys, reversed, and each key alone: $DF1D before and after",
  timeoutMs: 240000,
  async run(ctx) {
    const res = {};
    await ctx.configSet(CAT, "Command Interface", "Disabled");
    let on = false;
    for (const name of ORDER) {
      // Switch the interface off again only after a variant that turned it on.
      if (on) { await ctx.configSet(CAT, "Command Interface", "Enabled"); await ctx.configSet(CAT, "Command Interface", "Disabled"); }
      await ctx.writemem(0xcfff, [0]);
      await ctx.runPrg(program(name));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 20000 });
      const m = await ctx.readmem(0xc000, 2);
      res[name] = { pre: m[0], post: m[1] };
      on = unlocked(m[0], m[1]);
    }
    ctx.observe("unlock", res);
    ctx.expect("unlock", "UCI-065: the sequence turns the interface on; UCI-067: C64U 1.2.1 yes, U64 ea0ec543 no");
    ctx.check("every variant starts with the interface off (at most 15 of 256 reads of $DF1D are $C9)", Object.values(res).every((r) => r.pre <= 15), JSON.stringify(res));
    ctx.check("C64U: the sequence $AB to $D038, then $CD to $D036 turns the interface on: 241 or more of 256 reads of $DF1D are $C9", unlocked(res.sequence.pre, res.sequence.post), JSON.stringify(res.sequence), "UCI-065");
    ctx.check("C64U: a key alone or the keys in the reverse order leave the interface off", ["reversed", "firstKeyOnly", "secondKeyOnly"].every((n) => stillOff(res[n].pre, res[n].post)), JSON.stringify(res), "UCI-065");
  },
};
