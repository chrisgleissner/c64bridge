// 6502 UCI exchange routine for knowledge cases (data/ultimate/uci.md "Exchange"), with every wait bounded.
// Call: cmdptr -> command bytes, cmdlen (16 bit) = count, outp -> 128-byte result slot. jsr uci.
// Slot: +0 $DF1C before, +1 $DF1C after PUSH_CMD, +2 $DF1C when STATE left busy, +3/+4 response count,
// +5 status count, +6 1 = timeout, +7 $DF1C at the end, +8 blocks, +9 $DF1D at the end,
// +14/+15 number of status bytes read (16 bit; +5 stops at 48),
// +16..+79 first 64 response bytes, +80..+127 first 48 status bytes.

export const UCI_ZP = `cmdptr = $f7
cmdlen = $f9
outp = $fb
tmo = $02
uidx = $fd
`;

export const UCI_ROUTINE = `
uci: ldy #0
 lda #0
uclr: sta (outp),y
 iny
 cpy #16
 bne uclr
 lda #$ff
 sta tmo
 sta tmo+1
 lda #$20
 sta tmo+2
 lda $df1c
 ldy #0
 sta (outp),y
 lda cmdptr
 sta upt+1
 lda cmdptr+1
 sta upt+2
 ldx cmdlen
 ldy cmdlen+1
 txa
 bne uwr
 tya
 beq upush
uwr:
upt: lda $ffff
 sta $df1d
 inc upt+1
 bne uw2
 inc upt+2
uw2: dex
 cpx #$ff
 bne uw3
 dey
uw3: txa
 bne uwr
 tya
 bne uwr
upush: lda #$01
 sta $df1c
 lda $df1c
 ldy #1
 sta (outp),y
ubusy: jsr utick
 bcc uout
 lda $df1c
 and #$30
 cmp #$10
 beq ubusy
 ldy #8
 lda (outp),y
 clc
 adc #1
 sta (outp),y
 lda $df1c
 ldy #2
 sta (outp),y
urd: lda $df1c
 bpl ust
 lda $df1e
 jsr ustore
 jmp urd
ust: lda $df1c
 and #$40
 beq uacc
 lda $df1f
 pha
 jsr ucnt
 ldy #5
 lda (outp),y
 cmp #48
 bcs ust2
 adc #80
 tay
 pla
 sta (outp),y
 ldy #5
 lda (outp),y
 adc #1
 sta (outp),y
 jmp ust
ust2: pla
 jmp ust
uacc: lda $df1c
 and #$30
 cmp #$20
 bcc uend
 pha
 lda #$02
 sta $df1c
 pla
 cmp #$30
 beq ubusy
uend: lda $df1c
 ldy #7
 sta (outp),y
 lda $df1d
 ldy #9
 sta (outp),y
 rts
uout: lda #1
 ldy #6
 sta (outp),y
 jmp uend
ustore: pha
 ldy #4
 lda (outp),y
 bne usk
 dey
 lda (outp),y
 cmp #64
 bcs usk
 adc #16
 tay
 pla
 sta (outp),y
 jmp uinc
usk: pla
uinc: ldy #3
 lda (outp),y
 clc
 adc #1
 sta (outp),y
 bne uinc2
 iny
 lda (outp),y
 adc #0
 sta (outp),y
 cmp #$10
 bcc uinc2
 pla
 pla
 jmp uout
uinc2: rts
ucnt: ldy #14
 lda (outp),y
 clc
 adc #1
 sta (outp),y
 bne ucnt2
 ldy #15
 lda (outp),y
 adc #0
 sta (outp),y
ucnt2: rts
utick: sec
 lda tmo
 sbc #1
 sta tmo
 lda tmo+1
 sbc #0
 sta tmo+1
 lda tmo+2
 sbc #0
 sta tmo+2
 rts
`;

const latin = (b) => Buffer.from(b).toString("latin1");

/** Decode one 128-byte slot written by the routine. */
export function parseSlot(buf) {
  const cycles = (65535 - (buf[10] | (buf[11] << 8))) * 65536 + (65535 - (buf[12] | (buf[13] << 8)));
  const respCount = buf[3] | (buf[4] << 8);
  const resp = buf.subarray(16, 16 + Math.min(64, respCount));
  const stat = buf.subarray(80, 80 + Math.min(48, buf[5]));
  return {
    before: buf[0], afterPush: buf[1], afterBusy: buf[2], end: buf[7], df1d: buf[9], blocks: buf[8], timeout: buf[6] === 1, cycles,
    respCount, statCount: buf[5], statTotal: buf[14] | (buf[15] << 8), resp: latin(resp), respHex: Buffer.from(resp).toString("hex"), status: latin(stat), statusHex: Buffer.from(stat).toString("hex"),
  };
}

/** Assembler source for a command table entry: label, 16-bit length, bytes. */
export function commandBytes(bytes) {
  const rows = [];
  for (let i = 0; i < bytes.length; i += 16) rows.push(` .byte ${[...bytes.slice(i, i + 16)].map((b) => `$${b.toString(16).padStart(2, "0")}`).join(", ")}`);
  return rows.join("\n");
}

/** Bytes of an ASCII string. */
export const ascii = (s) => [...Buffer.from(s, "latin1")];

// Wait for 50 frames: raster line 0 ($D012 = 0 with $D011 bit 7 clear) once per frame.
export const FRAMES_50 = ` ldx #50
fw1: lda $d012
 bne fw1
 lda $d011
 bmi fw1
fw2: lda $d012
 beq fw2
 dex
 bne fw1`;

/**
 * Recovery of an interface left busy by an earlier program (data/ultimate/uci.md UCI-054): wait for STATE to leave
 * busy, acknowledge data ($02) until STATE is below data-last, then ABORT ($04) and CLR_ERR ($08). Every wait is
 * bounded by 256 polls. `tag` makes the labels unique.
 */
export const UCI_RECOVER = (tag) => ` ldy #0
${tag}w: lda $df1c
 and #$30
 cmp #$10
 bne ${tag}r
 dey
 bne ${tag}w
${tag}r: ldy #0
${tag}l: lda $df1c
 and #$30
 cmp #$20
 bcc ${tag}d
 lda #$02
 sta $df1c
 dey
 bne ${tag}l
${tag}d: lda #$04
 sta $df1c
 lda #$08
 sta $df1c`;

/**
 * Wait until the firmware has handled an ABORT written to $DF1C: ABORT_P (bit 2) clears together with the reset of
 * STATE and of the command buffer. Bounded by 65536 polls (about 0.85 s at 1 MHz); `tag` makes the labels unique.
 */
export const UCI_ABORT_DONE = (tag) => ` ldx #0
 ldy #0
${tag}: lda $df1c
 and #$04
 beq ${tag}d
 dex
 bne ${tag}
 dey
 bne ${tag}
${tag}d:`;

/**
 * Program that sends each command of `cmds` (arrays of bytes) and stores slot i at $C000 + 128 i, then writes $A5 to
 * $CFFF. `pre` is assembler code run first (after SEI), `post` after the commands. With `recover` (default) the
 * program first waits 50 frames (about 1 s, counted on raster line 0, so independent of the CPU speed), stores $DF1C
 * at $CFFD, runs UCI_RECOVER, waits until ABORT_P ($DF1C bit 2) is clear (UCI_ABORT_DONE) and stores $DF1C at $CFFE.
 * On Ultimate 64 Elite 3.15a the first commands sent right after a run_prg start were sometimes answered with no status
 * and not executed (2026-12-03), which the frame wait avoids. The firmware handles the ABORT of UCI_RECOVER later, with
 * a reset of STATE and of the command buffer; a command pushed before that is lost and desynchronises the next ones
 * (U64 ea0ec543, 2026-12-04: the first command was lost in 9 of 1000 repeats of this start, in 0 of 1000 with the wait).
 */
export function uciProgram(commands, { pre = "", post = "", stub, timed = false, recover = true }) {
  if (commands.length > 24) throw new Error("at most 24 commands");
  // An entry is the command bytes, or { bytes, after } where `after` is assembler code run after that command
  // (for example to copy a handle from the slot into a later command at label cmd<i>).
  const cmds = commands.map((c) => (Array.isArray(c) ? c : c.bytes));
  const after = commands.map((c) => (Array.isArray(c) ? "" : c.after ?? ""));
  const table = cmds.map((c, i) => `cmd${i}:\n${commandBytes(c)}`).join("\n");
  // With `timed`, CIA2 timer A (latch $FFFF) and timer B (counting A underflows) run around each exchange; the
  // slot gets TB at +10/+11 and TA at +12/+13, so elapsed cycles = (65535 - TB) * 65536 + (65535 - TA).
  const timerStart = timed ? ` lda #0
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
` : "";
  const timerStop = timed ? ` lda #0
 sta $dd0e
 ldy #10
 lda $dd06
 sta (outp),y
 iny
 lda $dd07
 sta (outp),y
 iny
 lda $dd04
 sta (outp),y
 iny
 lda $dd05
 sta (outp),y
` : "";
  const calls = cmds.map((c, i) => ` lda #<cmd${i}
 sta cmdptr
 lda #>cmd${i}
 sta cmdptr+1
 lda #${c.length & 255}
 sta cmdlen
 lda #${c.length >> 8}
 sta cmdlen+1
 lda #<($c000+${i * 128})
 sta outp
 lda #>($c000+${i * 128})
 sta outp+1
${timerStart} jsr uci
${timerStop}${after[i]}`).join("\n");
  return `${stub}${UCI_ZP}
start: sei
 lda #0
 sta $cfff
${recover ? `${FRAMES_50}\n lda $df1c\n sta $cffd\n${UCI_RECOVER("rcv")}\n${UCI_ABORT_DONE("rcw")}\n lda $df1c\n sta $cffe` : ""}
${pre}
${calls}
${post}
 lda #$a5
 sta $cfff
uhang: jmp uhang
${UCI_ROUTINE}
${table}
`;
}
