// Dummy read of an indexed store (data/ultimate/hardware.md "`sta abs,x` to I/O adds a dummy read"; uci.md
// "Indexed stores do a dummy read"). Reading CIA 1 ICR $DC0D clears its flags, so a store that reads first clears a
// pending timer A flag. With CIA 1 interrupts masked, the program lets timer A underflow once and writes $00 (no mask
// change) to $DC0D in three ways, then reads $DC0D: `sta $dc0d` (no read), `sta $dc00,x` with X = $0D (read of $DC0D
// on a 6502), and `sta $dbff,x` with X = $0E (page crossing: the dummy read goes to $DB0D, not to the ICR).
import { BASIC_STUB } from "../device.mjs";

const arm = ` lda $dc0d
 lda #$10
 sta $dc04
 lda #0
 sta $dc05
 lda #$19
 sta $dc0e
 ldy #60
w\\@: dey
 bne w\\@`;

const program = `${BASIC_STUB}
start: sei
 lda #0
 sta $c0ff
 lda #$7f
 sta $dc0d
 lda #0
 sta $dc0e
ARM1
 lda #0
 sta $dc0d
 lda $dc0d
 sta $c000
ARM2
 lda #0
 ldx #$0d
 sta $dc00,x
 lda $dc0d
 sta $c001
ARM3
 lda #0
 ldx #$0e
 sta $dbff,x
 lda $dc0d
 sta $c002
 lda #$a5
 sta $c0ff
hang: jmp hang
`;

export default {
  assertions: ["A:CPU-001"],
  targets: ["u64", "c64u", "vice"],
  description: "6510 indexed store dummy read, seen through CIA 1 ICR $DC0D clear-on-read (absolute, indexed, indexed with page crossing)",
  timeoutMs: 60000,
  async run(ctx) {
    const src = ["ARM1", "ARM2", "ARM3"].reduce((s, k, i) => s.replace(k, arm.replaceAll("w\\@", `w${i}`)), program);
    await ctx.runPrg(src);
    await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 20000 });
    const m = await ctx.readmem(0xc000, 3);
    const icr = { absolute: m[0], indexedSamePage: m[1], indexedPageCross: m[2] };
    ctx.observe("icrAfterStore", Object.fromEntries(Object.entries(icr).map(([k, v]) => [k, `$${v.toString(16).padStart(2, "0")}`])));
    ctx.expect("icrAfterStore", "absolute $01 (flag kept), indexed same page $00 (dummy read cleared it), indexed page crossing $01");
    ctx.check("absolute keeps flag", (icr.absolute & 1) === 1, String(icr.absolute), "CPU-001");
    ctx.check("indexed same page clears flag (dummy read)", (icr.indexedSamePage & 1) === 0, String(icr.indexedSamePage), "CPU-001");
    ctx.check("indexed page crossing keeps flag", (icr.indexedPageCross & 1) === 1, String(icr.indexedPageCross), "CPU-001");
  },
};
