// Program of the case reu-registers (data/ultimate/reu.md registers and command behaviour). The program runs
// one REU experiment after the other and leaves its observations in C64 RAM; the case file judges them.
import { bytesAt, decodeRegisters, delay, dma, hex, reuProgram, snapshot, zeroAt } from "./reuProgram.mjs";

export const P = Array.from({ length: 16 }, (_, i) => (i * 17 + 3) & 255);
export const Q = P.map((b) => b ^ 0xff);
export const BASE = 0xc000;
export const LEN = 0x700;
/** Slot addresses in C64 RAM. The registers of snapshots are 11 bytes. */
export const S = {
  stash: 0xc000, autoload: 0xc010, len0: 0xc020, fixC64: 0xc030, fixReu: 0xc040, verify: 0xc050,
  fault1: 0xc060, fault2: 0xc061, stale1: 0xc062, stale2: 0xc063,
  irqCount: 0xc070, irqStatus: 0xc071, ffBefore: 0xc072, ffByte: 0xc073, ffAfter: 0xc074,
  io: 0xc078, ioColours: 0xc07e,
  wrap: 0xc080,
  idle: 0xc090, idleAfterWrite: 0xc0a0, statusAfterWrite: 0xc0aa, df06: 0xc0b0,
  autoloadBack: 0xc500, len0Back: 0xc4a0, fixC64Data: 0xc600, fixReuData: 0xc620, swapC64: 0xc640, swapReu: 0xc660, ffData: 0xc680,
};
const IDLE_ADDRS = [0xdf0b, ...Array.from({ length: 9 }, (_, i) => 0xdf0f + i)];

/** The experiment program. `irqVector` is the KERNAL IRQ vector $0314. */
export function registersProgram() {
  const rd = (addr, dst) => ` lda $${hex(addr, 4)}\n sta $${hex(dst, 4)}`;
  return reuProgram(` lda #$7f
 sta $dc0d
 sta $dd0d
 lda $dc0d
 lda $dd0d
 jmp begin
irq: lda $df00
 sta $${hex(S.irqStatus, 4)}
 inc $${hex(S.irqCount, 4)}
 jmp $ea81
begin:
${zeroAt(0xc000, 256, "z0")}
${bytesAt(0xc400, P)}
; A: stash without autoload
${dma({ cmd: 0x90, c64: 0xc400, reu: 0x010000, len: 16 })}
${snapshot(S.stash, "sa")}
; B: stash with autoload, then change the C64 data and write only $DF01
${dma({ cmd: 0xb0, c64: 0xc400, reu: 0x010000, len: 16 })}
${snapshot(S.autoload, "sb")}
${bytesAt(0xc400, Q)}
 lda #$b0
 sta $df01
${zeroAt(0xc500, 16, "zb")}
${dma({ cmd: 0x91, c64: 0xc500, reu: 0x010000, len: 16 })}
; C: length 0 with a fixed C64 address; sentinels at REU $020000, $02FFFF and $030000
 lda #$ee
 sta $c4f0
${dma({ cmd: 0x90, c64: 0xc4f0, reu: 0x020000, len: 1 })}
${dma({ cmd: 0x90, c64: 0xc4f0, reu: 0x02ffff, len: 1 })}
${dma({ cmd: 0x90, c64: 0xc4f0, reu: 0x030000, len: 1 })}
${dma({ cmd: 0x90, c64: 0xc400, reu: 0x020000, len: 0, ctrl: 0x80 })}
${snapshot(S.len0, "sc")}
${dma({ cmd: 0x91, c64: S.len0Back, reu: 0x020000, len: 1 })}
${dma({ cmd: 0x91, c64: S.len0Back + 1, reu: 0x02ffff, len: 1 })}
${dma({ cmd: 0x91, c64: S.len0Back + 2, reu: 0x030000, len: 1 })}
; D: fetch with a fixed C64 address
${zeroAt(0xc600, 32, "zd")}
${dma({ cmd: 0x91, c64: S.fixC64Data, reu: 0x010000, len: 16, ctrl: 0x80 })}
${snapshot(S.fixC64, "sd")}
; E: fetch with a fixed REU address
${zeroAt(0xc620, 32, "ze")}
${dma({ cmd: 0x91, c64: S.fixReuData, reu: 0x010000, len: 16, ctrl: 0x40 })}
${snapshot(S.fixReu, "se")}
 lda #0
 sta $df0a
; F: swap C64 $C640 (P) with REU $010100 (Q)
${bytesAt(0xc650, Q)}
${dma({ cmd: 0x90, c64: 0xc650, reu: 0x010100, len: 16 })}
${bytesAt(0xc640, P)}
${dma({ cmd: 0x92, c64: S.swapC64, reu: 0x010100, len: 16 })}
${dma({ cmd: 0x91, c64: S.swapReu, reu: 0x010100, len: 16 })}
; G: verify mismatch at index 5; flags read twice
${bytesAt(0xc670, P)}
${dma({ cmd: 0x90, c64: 0xc670, reu: 0x010200, len: 16 })}
 lda #$ee
 sta $c675
 lda $df00
${dma({ cmd: 0x93, c64: 0xc670, reu: 0x010200, len: 16 })}
${rd(0xdf00, S.fault1)}
${rd(0xdf00, S.fault2)}
${snapshot(S.verify, "sg")}
; G2: a mismatch, then a matching verify, then the first read of $DF00
${dma({ cmd: 0x93, c64: 0xc670, reu: 0x010200, len: 16 })}
 lda #$${hex(P[5])}
 sta $c675
${dma({ cmd: 0x93, c64: 0xc670, reu: 0x010200, len: 16 })}
${rd(0xdf00, S.stale1)}
${rd(0xdf00, S.stale2)}
; H: the interrupt on end of block is cleared by reading $DF00
 lda #<irq
 sta $0314
 lda #>irq
 sta $0315
 lda #0
 sta $${hex(S.irqCount, 4)}
${dma({ cmd: 0x00, c64: 0xc400, reu: 0x010000, len: 16, mask: 0xc0 })}
 cli
 lda #$90
 sta $df01
${delay(3, "dh")}
 sei
 lda #0
 sta $df09
; I: command with the $FF00 trigger
${zeroAt(0xc680, 16, "zi")}
${dma({ cmd: 0x81, c64: S.ffData, reu: 0x010100, len: 16 })}
${delay(8, "di")}
${rd(0xdf00, S.ffBefore)}
${rd(S.ffData, S.ffByte)}
 sta $ff00
${delay(1, "dj")}
${rd(0xdf00, S.ffAfter)}
; J: a fetch into $D020/$D021 with $01 = $35 goes to the VIC, with $01 = $34 to the RAM under it
${rd(0xd020, S.ioColours)}
${rd(0xd021, S.ioColours + 1)}
${bytesAt(0xc6a0, [0x02, 0x05, 0x07, 0x09])}
${dma({ cmd: 0x90, c64: 0xc6a0, reu: 0x010300, len: 4 })}
 lda #0
 sta $d020
 sta $d021
 lda #$35
 sta $01
${dma({ cmd: 0x91, c64: 0xd020, reu: 0x010300, len: 2 })}
${rd(0xd020, S.io)}
${rd(0xd021, S.io + 1)}
${dma({ cmd: 0x81, c64: 0xd020, reu: 0x010302, len: 2 })}
 lda #$34
 sta $01
 sta $ff00
${rd(0xd020, S.io + 2)}
${rd(0xd021, S.io + 3)}
 lda #$35
 sta $01
${rd(0xd020, S.io + 4)}
${rd(0xd021, S.io + 5)}
 lda #$37
 sta $01
 lda $${hex(S.ioColours, 4)}
 sta $d020
 lda $${hex(S.ioColours + 1, 4)}
 sta $d021
; K: a fetch across $FFFF; the bytes that land on $0000 and $0001 are the values those RAM cells hold now
${bytesAt(0xc6b0, [0xa0, 0xa1, 0xa2, 0xa3])}
 lda $00
 sta $c6b4
 lda $01
 sta $c6b5
${bytesAt(0xc6b6, [0xc6, 0xc7])}
${dma({ cmd: 0x90, c64: 0xc6b0, reu: 0x010400, len: 8 })}
 lda #0
 sta $02
 sta $03
 sta $fffc
 sta $fffd
 sta $fffe
 sta $ffff
${dma({ cmd: 0x91, c64: 0xfffc, reu: 0x010400, len: 8 })}
${rd(0x02, S.wrap)}
${rd(0x03, S.wrap + 1)}
 lda #$34
 sta $01
${rd(0xfffc, S.wrap + 2)}
${rd(0xfffd, S.wrap + 3)}
${rd(0xfffe, S.wrap + 4)}
${rd(0xffff, S.wrap + 5)}
 lda #$37
 sta $01
; L: reads of the registers that no transfer uses; writes to them
${IDLE_ADDRS.map((a, i) => rd(a, S.idle + i)).join("\n")}
 lda #$55
 sta $df00
${IDLE_ADDRS.map((a) => ` sta $${hex(a, 4)}`).join("\n")}
${IDLE_ADDRS.map((a, i) => rd(a, S.idleAfterWrite + i)).join("\n")}
${dma({ cmd: 0x90, c64: 0xc400, reu: 0x010000, len: 1 })}
 lda #$55
 sta $df00
${rd(0xdf00, S.statusAfterWrite)}
 lda #0
 sta $df06
${rd(0xdf06, S.df06)}
 lda #3
 sta $df06
${rd(0xdf06, S.df06 + 1)}
 lda #$ff
 sta $df06
${rd(0xdf06, S.df06 + 2)}
 lda #0
 sta $df06`);
}

/** Reads of $DF18-$DF1F, 32 times each (count of $FF at $C000, the first read of each address at $C010). */
export function uciWindowProgram() {
  return reuProgram(` lda #0
 sta $3fff
 sta $c000
 sta $c001
 sta $c002
 sta $c003
 sta $c004
 sta $c005
 sta $c006
 sta $c007
 sta $c008
 sta $c009
 sta $c00a
 sta $c00b
 sta $c00c
 sta $c00d
 sta $c00e
 sta $c00f
 lda $d011
 and #$ef
 sta $d011
 ldy #32
loop: ${Array.from({ length: 8 }, (_, i) => ` lda $${hex(0xdf18 + i, 4)}
 cmp #$ff
 bne n${i}
 inc $c0${hex(i)}
n${i}: cpy #32
 bne s${i}
 sta $c0${hex(0x10 + i)}
s${i}: `).join("\n")}
${Array.from({ length: 8 }, (_, i) => ` lda $${hex(0xde40 + i, 4)}
 cmp #$ff
 bne m${i}
 inc $c0${hex(8 + i)}
m${i}: `).join("\n")}
 dey
 beq out
 jmp loop
out: lda $d011
 ora #$10
 sta $d011`);
}

