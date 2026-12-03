// KERNAL version and colour RAM after a screen clear (data/basic/basic-pitfalls.md "Colour RAM after a clear", BAS-045;
// data/kernal/rom-routines.md KRN-021): with $0286 = 2 and $D021 = 5, CHROUT of 147 fills colour RAM with $0286
// (KERNAL 901227-03) or with $D021 (901227-02). The program also stores $FF80 (KERNAL version byte, ROM banked in).
import { BASIC_STUB } from "../device.mjs";

const program = `${BASIC_STUB}
start: lda #0
 sta $c0ff
 lda $ff80
 sta $c000
 lda #2
 sta $0286
 lda #5
 sta $d021
 lda #147
 jsr $ffd2
 ldx #0
cp: lda $d800,x
 and #$0f
 sta $c010,x
 inx
 cpx #4
 bne cp
 lda $d800+999
 and #$0f
 sta $c014
 lda #$0e
 sta $0286
 lda #6
 sta $d021
 lda #147
 jsr $ffd2
 lda #$a5
 sta $c0ff
hang: jmp hang
`;

export default {
  // The KERNAL version byte $FF80 is recorded (ff80) but not checked; KRN-021 is checked from the ROM image in test/knowledge.
  assertions: ["A:BAS-045"],
  targets: ["u64", "c64u", "vice"],
  description: "KERNAL version byte $FF80 and colour RAM after CHROUT 147 with $0286 = 2 and $D021 = 5",
  timeoutMs: 60000,
  async run(ctx) {
    await ctx.runPrg(program);
    await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 20000 });
    const m = await ctx.readmem(0xc000, 0x15);
    const versions = { 0xaa: "901227-01", 0x00: "901227-02", 0x03: "901227-03" };
    ctx.observe("ff80", `$${m[0].toString(16).padStart(2, "0")} (${versions[m[0]] ?? "other"})`);
    ctx.observe("colourRamAfterClear", [...m.subarray(0x10, 0x15)].join(","));
    ctx.expect("colourRamAfterClear", "901227-03: 2,2,2,2,2 (text colour $0286); 901227-02 would give 5 (background)");
    ctx.check("colour RAM = $0286", [...m.subarray(0x10, 0x15)].every((v) => v === 2), [...m.subarray(0x10, 0x15)].join(","), "BAS-045");
  },
};
