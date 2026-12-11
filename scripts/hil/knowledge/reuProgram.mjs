// Building blocks for the REU knowledge cases: assembler text for register setup, DMA and snapshots, and the decoder of
// the $DF00-$DF0A register snapshot. The cases reu-registers, reu-timing, reu-carts and reu-loading use them.
import { BASIC_STUB } from "./device.mjs";

export const hex = (n, w = 2) => n.toString(16).padStart(w, "0");

/** `lda #v / sta addr` for each byte of `list`, starting at `addr`. */
export const bytesAt = (addr, list) => list.map((b, i) => ` lda #$${hex(b)}\n sta $${hex(addr + i, 4)}`).join("\n");

/** Zero `n` bytes from `addr` (n <= 256) with a loop; `tag` names the loop label. */
export const zeroAt = (addr, n, tag) => ` lda #0
 ldx #${n - 1}
${tag}: sta $${hex(addr, 4)},x
 dex
 bpl ${tag}`;

/**
 * Set all REU registers and write the command last. cmd: $DF01 value; c64: C64 address; reu: 24-bit REU address; len: 0-65535
 * (0 = 65,536 bytes); ctrl: $DF0A (fix bits); mask: $DF09 (interrupt mask).
 */
export const dma = ({ cmd, c64, reu, len, ctrl = 0, mask = 0 }) => ` lda #$${hex(c64 & 255)}
 sta $df02
 lda #$${hex(c64 >> 8)}
 sta $df03
 lda #$${hex(reu & 255)}
 sta $df04
 lda #$${hex((reu >> 8) & 255)}
 sta $df05
 lda #$${hex(reu >> 16)}
 sta $df06
 lda #$${hex(len & 255)}
 sta $df07
 lda #$${hex(len >> 8)}
 sta $df08
 lda #$${hex(mask)}
 sta $df09
 lda #$${hex(ctrl)}
 sta $df0a
 lda #$${hex(cmd)}
 sta $df01`;

/** Copy $DF00-$DF0A to `dst`; the read of $DF00 comes first and clears the flags. */
export const snapshot = (dst, tag) => ` ldx #0
${tag}: lda $df00,x
 sta $${hex(dst, 4)},x
 inx
 cpx #11
 bne ${tag}`;

/** Busy loop of about 1,300 cycles per unit (X counts 256 times, 5 cycles each); keeps A and Y. */
export const delay = (units, tag) => ` ldy #${units}
${tag}o: ldx #0
${tag}i: dex
 bne ${tag}i
 dey
 bne ${tag}o`;

/** Decode a 11-byte snapshot of $DF00-$DF0A. `bank` is $DF06 without the bits 7-3 that read 1. */
export function decodeRegisters(b) {
  const r = [...b];
  return {
    status: r[0], command: r[1], c64: r[2] | (r[3] << 8), reu: r[4] | (r[5] << 8) | ((r[6] & 7) << 16),
    df06: r[6], length: r[7] | (r[8] << 8), mask: r[9], control: r[10],
  };
}

/** The REU test programs start at $0801 with interrupts off; `done` writes $A5 to $CFFF. */
export const reuProgram = (body) => `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
${body}
 lda #$a5
 sta $cfff
hang: jmp hang
`;
