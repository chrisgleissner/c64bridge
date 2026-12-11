import { BASIC_STUB } from "./device.mjs";

// The 6510 side of ULT-086/ULT-088: the program steps through phases ($C0F0) and waits for the host ($C0F1).
export const bankProgram = `${BASIC_STUB}
start: sei
 lda #$7f
 sta $dd0d
 lda $dd0d
 lda #$37
 sta $01
 lda #6
 sta $d020
 ldx #3
c1: lda $a000,x
 sta $c100,x
 lda $e000,x
 sta $c104,x
 lda $a000,x
 eor #$ff
 sta $a000,x
 lda $e000,x
 eor #$ff
 sta $e000,x
 dex
 bpl c1
 jsr timer
 lda #1
 jsr phase
 lda $dd0d
 sta $c10c
 jsr timer
 lda $dd0d
 sta $c10d
 lda #$30
 sta $01
 lda #2
 jsr phase
 lda $d020
 sta $c10e
 lda #$37
 sta $01
 lda $d020
 sta $c10f
 lda #3
 jsr phase
 lda $d020
 sta $c110
 lda #4
 sta $c0f0
hang: jmp hang
phase: sta $c0f0
pw: cmp $c0f1
 bne pw
 rts
timer: lda #<1000
 sta $dd04
 lda #>1000
 sta $dd05
 lda #$19
 sta $dd0e
 ldx #0
tw: dex
 bne tw
 ldx #0
tw2: dex
 bne tw2
 rts
`;
