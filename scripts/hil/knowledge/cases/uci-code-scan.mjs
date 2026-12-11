// No UCI version command (data/ultimate/uci.md UCI-007): every command code that the public firmware source does not
// define for a target answers that target's unknown-command status, so no code carries a version query. The defined
// codes of each target come from the command headers of 1541ultimate (dos.h, network_target.h, http_target.h,
// softiec_target.h); control target codes are scanned in uci-control. A scanned message is two bytes, target and code.
import { SEND_TABLE, WAIT_IDLE, WAIT_NOT_BUSY, hex, labProgram } from "../uci-lab.mjs";
import { commandBytes } from "../uci-asm.mjs";

/** Codes defined per target, from the command headers (DOS: the commands $01-$0B, $11-$17, $21-$27, $41, $42 and $F0 of the table in uci.md). Every other code of the four targets is sent. */
export const DEFINED = {
  1: [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x41, 0x42, 0xf0],
  3: [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x10, 0x11],
  5: [0x01, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x20, 0x21, 0x22, 0x23],
  6: [0x01, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x2b, 0x2c, 0x2d, 0x2e, 0x31, 0x32],
};
/** First status bytes of the unknown-command answer per target: "21,UNKNOWN COMMAND", $04, "400 BAD COMMAND". */
export const UNKNOWN = { 1: [0x32, 0x31], 3: [0x32, 0x31], 5: [0x04, 0x00], 6: [0x34, 0x30] };

export const scanned = (target) => Array.from({ length: 256 }, (_, i) => i).filter((i) => !DEFINED[target].includes(i));

/** Program that sends `<target> <code>` for every scanned code and stores status bytes 0 and 1 at $4000 + code and $4100 + code. */
export function scanProgram(target) {
  const known = DEFINED[target];
  const body = ` ldx #0
 txa
clr: sta $4000,x
 sta $4100,x
 inx
 bne clr
scn: stx $c8f0
 lda #0
 sta $c8f1
 ldy #0
sk: lda known,y
 cmp $c8f0
 bne sk2
 jmp scnext
sk2: iny
 cpy #${known.length}
 bne sk
 lda #${target}
 sta $df1d
 lda $c8f0
 sta $df1d
 lda #1
 sta $df1c
${WAIT_NOT_BUSY("sw")}
 lda $df1c
 and #$40
 beq sn1
 lda $df1f
 ldx $c8f0
 sta $4000,x
 lda $df1c
 and #$40
 beq sn1
 lda $df1f
 ldx $c8f0
 sta $4100,x
sn1: lda $df1c
 and #$80
 beq sn2
 lda $df1e
 jmp sn1
sn2: lda #$02
 sta $df1c
${WAIT_IDLE("sx")}
scnext: ldx $c8f0
 inx
 beq scdone
 jmp scn
scdone: nop`;
  const data = `known:\n .byte ${known.map((k) => `$${k.toString(16)}`).join(", ")}\n`;
  return labProgram({ body, data });
}

/** Codes whose first status bytes differ from the unknown-command answer of the target. */
export function evaluateScan(target, mem) {
  const want = UNKNOWN[target];
  // Both status bytes are compared exactly: the program clears the result area first, so a one-byte status ($04) leaves the second byte 0.
  const bad = scanned(target).filter((c) => !(mem[c] === want[0] && mem[0x100 + c] === want[1])).map((c) => `$${c.toString(16)}:${hex(mem[c])}${hex(mem[0x100 + c])}`);
  return { bad, checked: scanned(target).length };
}

export default {
  assertions: ["A:UCI-007"],
  // Not on the C64U: its 1.2.1 firmware is a closed build, so scanning undefined codes would be a blind probe.
  targets: ["u64", "u2"],
  description: "UCI: every command code that the firmware source does not define answers the unknown-command status on DOS, Network, SoftwareIEC and HTTP (no version command)",
  timeoutMs: 300000,
  async run(ctx) {
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const iec = await ctx.configGet("SoftIEC Drive Settings", "IEC Drive");
    if (iec !== "Enabled") await ctx.configSet("SoftIEC Drive Settings", "IEC Drive", "Enabled");
    const results = {};
    for (const target of [1, 3, 5, 6]) {
      await ctx.runPrg(scanProgram(target));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 120000 });
      const mem = Buffer.concat([await ctx.readmem(0x4000, 256), await ctx.readmem(0x4100, 256)]);
      results[target] = evaluateScan(target, mem);
    }
    ctx.observe("scan", results);
    const bad = Object.fromEntries(Object.entries(results).map(([t, r]) => [t, r.bad]).filter(([, b]) => b.length));
    ctx.check("every command code outside the defined ones answers the unknown-command status of DOS (1), Network (3), SoftwareIEC (5) and HTTP (6): 21,UNKNOWN COMMAND / $04 / 400", Object.keys(bad).length === 0, JSON.stringify(bad), "UCI-007");
  },
};
