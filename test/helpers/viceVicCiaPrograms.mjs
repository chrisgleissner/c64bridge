// Assembly programs for the VICE experiments of test/knowledge/vicCiaVice.test.mjs (VIC-II, CIA 6526, KERNAL screen output).
// Each program ends with `jmp finish`; runViceProgram() appends the result stash. Results are read at $C000.
const STUB = `* = $0801
         .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00
start    sei
`;

/** VIC registers, mirrors, sprite collision and interrupt latch handling, $D018 and PETSCII to screen code conversion. Result: 448 bytes at $C000. */
export const vicRegistersProgram = STUB + `
         ldx #0
cp1      lda $d000,x
         sta $c000,x
         inx
         cpx #$40
         bne cp1
         lda $d060
         sta $c040
         lda $d0a0
         sta $c041
         lda $d3e0
         sta $c042
         lda $d361
         sta $c043
         lda $d021
         sta $c044
         lda $d020
         sta $c045
         ldx #0
         lda #$ff
sd       sta $0340,x
         inx
         cpx #63
         bne sd
         lda #$0d
         sta $07f8
         sta $07f9
         lda #100
         sta $d000
         sta $d001
         sta $d002
         sta $d003
         lda #0
         sta $d010
         sta $d01a
         lda #$03
         sta $d015
w0       lda $d012
         cmp #250
         bne w0
         lda $d01e
         lda #$0f
         sta $d019
w1       lda $d012
         cmp #200
         bne w1
         lda $d011
         bmi w1
         lda $d019
         sta $c050
         lda $d01e
         sta $c051
         lda $d01e
         sta $c052
         lda #$04
         sta $d01a
         lda $d019
         sta $c053
         lda #$04
         sta $d019
         lda $d019
         sta $c054
         lda #0
         sta $d01a
         sta $d015
         lda $d018
         sta $c060
         lda #14
         jsr $ffd2
         lda $d018
         sta $c061
         lda #142
         jsr $ffd2
         lda $d018
         sta $c062
         lda #$93
         jsr $ffd2
         ldx #$20
pr       stx $fb
         txa
         jsr $ffd2
         ldx $fb
         inx
         cpx #$80
         bne pr
         ldx #$a0
pr2      stx $fb
         txa
         jsr $ffd2
         ldx $fb
         inx
         bne pr2
         ldx #0
cs       lda $0400,x
         sta $c100,x
         inx
         cpx #192
         bne cs
         jmp finish
`;
export const vicRegistersResultLength = 448;

/** Frame length in CPU cycles over 50 frames (CIA2 timers as a 32-bit counter) and the highest raster line >= 256. Result: 18 bytes. */
export const frameProgram = STUB + `
         sei                    ; no KERNAL IRQ: one that lands on the raster poll shifts a sync point by up to about 260 cycles (about 5 cycles per frame over 50 frames)
         lda #$7f
         sta $dd0d
         lda $dd0d
         lda #$ff
         sta $dd04
         sta $dd05
         sta $dd06
         sta $dd07
         lda #$51
         sta $dd0f
         lda #$11
         sta $dd0e
         lda #0
         sta $fb
         jsr sync
         jsr sample1
         ldy #50
nxt      jsr leave
         jsr sync
         dey
         bne nxt
         jsr sample2
         lda $fb
         sta $c010
         jmp finish
sync     lda $d011
         bpl s2
         lda $d012
         cmp $fb
         bcc s2
         beq s2
         sta $fb
s2       lda $d012
         cmp #$80
         bne sync
         rts
leave    lda $d012
         cmp #$80
         beq leave
         rts
sample1  lda $dd06
         sta $c000
         lda $dd07
         sta $c001
rdsample1  lda $dd05           ; timer A high, low, high again: a low byte that wraps between the two reads changes the high byte, and the read is repeated
         sta $fc
         lda $dd04
         sta $c002
         lda $dd05
         cmp $fc
         bne rdsample1
         sta $c003
         lda $dd06
         sta $c004
         lda $dd07
         sta $c005
         rts
sample2  lda $dd06
         sta $c008
         lda $dd07
         sta $c009
rdsample2  lda $dd05           ; timer A high, low, high again: a low byte that wraps between the two reads changes the high byte, and the read is repeated
         sta $fc
         lda $dd04
         sta $c00a
         lda $dd05
         cmp $fc
         bne rdsample2
         sta $c00b
         lda $dd06
         sta $c00c
         lda $dd07
         sta $c00d
         rts
`;
export const frameResultLength = 17;

/** CIA 1 interrupt control register (read clears, mask write) and TOD hour latch. Result: 16 bytes at $C000. */
export const ciaProgram = STUB + `
         lda #$7f
         sta $dc0d
         lda $dc0d
         lda #$10
         sta $dc04
         lda #0
         sta $dc05
         lda #$19
         sta $dc0e
         jsr delay
         lda $dc0d
         sta $c000
         lda $dc0d
         sta $c001
         lda $dc0e
         sta $c002
         lda #$81
         sta $dc0d
         lda #$19
         sta $dc0e
         jsr delay
         lda $dc0d
         sta $c003
         lda $dc0d
         sta $c004
         lda #$01
         sta $dc0d
         lda #$19
         sta $dc0e
         jsr delay
         lda $dc0d
         sta $c005
         lda $dc0f
         and #$7f
         sta $dc0f
         lda #$01
         sta $dc0b
         lda #$02
         sta $dc0a
         lda #$03
         sta $dc09
         lda #$00
         sta $dc08
         lda $dc0b
         sta $c008
         lda #2
         sta $fb
d1       ldy #0
d2       ldx #0
d3       dex
         bne d3
         dey
         bne d2
         dec $fb
         bne d1
         lda $dc08
         sta $c009
         lda $dc08
         sta $c00a
         lda $dc09
         sta $c00b
         lda $dd00
         sta $c00c
         jmp finish
delay    ldx #40
dl       dex
         bne dl
         rts
`;
export const ciaResultLength = 16;

/**
 * Opens the command channel of device 8, reads the power-up status, then sends each command and reads the status.
 * Result: (commands.length + 1) strings of up to 39 characters, 0-terminated, 40 bytes apart, from $C000.
 */
export function driveStatusProgram(commands) {
  const calls = commands.map((c, i) => `
         lda #<cmd${i}
         sta $fd
         lda #>cmd${i}
         sta $fe
         jsr send
         jsr status`).join("");
  const data = commands.map((c, i) => `cmd${i}     .byte ${[...c].map((ch) => ch.charCodeAt(0)).join(",")},0`).join("\n");
  return `* = $0801
         .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00
start    lda #12
         sta $fb
w1       ldy #0
w2       ldx #0
w3       dex
         bne w3
         dey
         bne w2
         dec $fb
         bne w1
         lda #15
         ldx #8
         ldy #15
         jsr $ffba
         lda #0
         jsr $ffbd
         jsr $ffc0
         lda #0
         sta $fb
         lda #$c0
         sta $fc
         jsr status${calls}
         jmp finish
send     ldx #15
         jsr $ffc9
         ldy #0
sl       lda ($fd),y
         beq sdone
         jsr $ffd2
         iny
         bne sl
sdone    lda #13
         jsr $ffd2
         jsr $ffcc
         rts
status   ldx #15
         jsr $ffc6
         ldy #0
rl       jsr $ffcf
         cmp #13
         beq rd
         sta ($fb),y
         iny
         cpy #39
         bne rl
rd       lda #0
         sta ($fb),y
         jsr $ffcc
         clc
         lda $fb
         adc #40
         sta $fb
         bcc nc
         inc $fc
nc       rts
${data}
`;
}
