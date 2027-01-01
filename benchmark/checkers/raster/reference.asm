; Reference solution of the raster task (never shown to an agent)
SPLIT1 = 140
SPLIT2 = 204
MARK = 172
scr = $0400+20*40
textptr = $20
xs = $22
note = $23
wait = $24
        * = $0801
        .word e
        .word 10
        .byte $9e
        .text "2064"
        .byte 0
e       .word 0
        * = $0810
        sei
        lda #$35
        sta $01
        lda #$7f
        sta $dc0d
        sta $dd0d
        lda $dc0d
        lda $dd0d
        ldx #0
clr     lda #32
        sta $0400,x
        sta $0500,x
        sta $0600,x
        sta $06e8,x
        lda #1
        sta $d800,x
        sta $d900,x
        sta $da00,x
        sta $dae8,x
        inx
        bne clr
        ldx #12
ti      lda title,x
        and #$3f
        sta $0400+2*40+13,x
        dex
        bpl ti
        ldx #24
        lda #0
si      sta $d400,x
        dex
        bpl si
        lda #15
        sta $d418
        ldx #2
in      ldy vo,x
        lda ad,x
        sta $d405,y
        lda sr,x
        sta $d406,y
        lda #8
        sta $d403,y
        dex
        bpl in
        lda #0
        sta textptr
        sta note
        sta $d015
        lda #7
        sta xs
        lda #1
        sta wait
        lda #6
        sta $d020
        sta $d021
        lda #<irqa
        sta $fffe
        lda #>irqa
        sta $ffff
        lda #<nmi
        sta $fffa
        lda #>nmi
        sta $fffb
        lda #$1b
        sta $d011
        lda #SPLIT1-4
        sta $d012
        lda #1
        sta $d01a
        sta $d019
        cli
loop    inc $fb
        bne loop
        inc $fc
        jmp loop
nmi     rti

        .align 256
; --- first split: double interrupt, then exact timing over the bad line ---
irqa    pha
        txa
        pha
        tya
        pha
        lda #<irqa2
        sta $fffe
        lda #>irqa2
        sta $ffff
        inc $d012
        lda #1
        sta $d019
        tsx
        cli
        .fill 20,$ea
irqa2   txs
        ldx #DELAY1
w2      dex
        bne w2
        lda #2
        sta $d020
        sta $d021
        lda #<irqm
        sta $fffe
        lda #>irqm
        sta $ffff
        lda #MARK-3
        sta $d012
        lda #1
        sta $d019
        jmp out

; --- marker in line 172: the colour changes in the middle of the line, so every cycle counts ---
irqm    pha
        txa
        pha
        tya
        pha
        lda #<irqm2
        sta $fffe
        lda #>irqm2
        sta $ffff
        inc $d012
        lda #1
        sta $d019
        tsx
        cli
        .fill 20,$ea
irqm2   txs
        ldx #7
m1      dex
        bne m1
        .fill STABNOPS,$ea
        .fill 1,$ea
        lda $d012
        cmp $d012               ; read in the last or the first cycle of a line
.if STABLE
        beq m2
m2
.else
        nop
.endif
        ldx #9                  ; over the bad line 171
m3      dex
        bne m3
        nop
        lda #5
        ldx #2
        sta $d021
        ldy #3
m4      dey
        bne m4
        nop
        stx $d021
        lda #<irqb
        sta $fffe
        lda #>irqb
        sta $ffff
        lda #SPLIT2-4
        sta $d012
        lda #1
        sta $d019
        jmp out

; --- second split, then the fine scroll of the row ---
irqb    pha
        txa
        pha
        tya
        pha
        lda #<irqb2
        sta $fffe
        lda #>irqb2
        sta $ffff
        inc $d012
        lda #1
        sta $d019
        tsx
        cli
        .fill 20,$ea
irqb2   txs
        ldx #DELAY1
w4      dex
        bne w4
        lda #0
        sta $d020
        sta $d021
        lda xs
        sta $d016
        lda #<irqc
        sta $fffe
        lda #>irqc
        sta $ffff
        lda #221
        sta $d012
        lda #1
        sta $d019
out     pla
        tay
        pla
        tax
        pla
        rti

; --- below the scroller: normal scroll value, move the text ---
irqc    pha
        txa
        pha
        tya
        pha
        lda #$c8
        sta $d016
        dec xs
        bpl noshift
        lda #7
        sta xs
        ldx #0
sh      lda scr+1,x
        sta scr,x
        inx
        cpx #39
        bne sh
        ldx textptr
        lda msg,x
        bne ok
        ldx #0
        lda msg
ok      and #$3f
        sta scr+39
        inx
        stx textptr
noshift lda #<irqd
        sta $fffe
        lda #>irqd
        sta $ffff
        lda #<290
        sta $d012
        lda $d011
        ora #$80
        sta $d011
        lda #1
        sta $d019
        jmp out

; --- lower border: colour of the next picture, music ---
irqd    pha
        txa
        pha
        tya
        pha
        lda #6
        sta $d020
        sta $d021
        lda $d011
        and #$7f
        sta $d011
        lda #SPLIT1-4
        sta $d012
        lda #<irqa
        sta $fffe
        lda #>irqa
        sta $ffff
        lda #1
        sta $d019
.if TUNE
        jsr music
.endif
        jmp out

music   dec wait
        beq step
        lda wait
        cmp #2
        bne mout
        lda #$10
        sta $d404
        lda #$40
        sta $d40b
        lda #$20
        sta $d412
mout    rts
step    lda #8
        sta wait
        lda note
        lsr a
        lsr a
        lsr a
        lsr a
        tax
        lda chord,x
        sta wait2
        lda note
        and #15
        tay
        lda lead,y
        ldx #0
        jsr play
        lda note
        and #3
        bne nobass
        lda #0
        ldx #1
        jsr play
nobass  lda note
        and #1
        beq nomid
        lda note
        lsr a
        and #3
        tay
        lda arp,y
        ldx #2
        jsr play
nomid   inc note
        lda note
        and #127
        sta note
        rts
play    clc
        adc wait2
        clc
        adc oct,x
        tay
        lda flo,y
        pha
        lda fhi,y
        pha
        ldy vo,x
        pla
        sta $d401,y
        pla
        sta $d400,y
        lda wave,x
        and #$fe
        sta $d404,y
        lda wave,x
        sta $d404,y
        rts
wait2   .byte 0
vo      .byte 0,7,14
ad      .byte $09,$0a,$08
sr      .byte $80,$90,$60
wave    .byte $11,$41,$21
oct     .byte 24,0,12
lead    .byte 0,4,7,12,11,7,4,7,9,7,4,2,0,2,4,7
arp     .byte 0,4,7,4
chord   .byte 0,9,5,7,0,4,5,7
flo     .for i = 0, i < 60, i = i + 1
        .byte <int(440*(2**((i+24-57)/12.0))*17.02841)
        .endfor
fhi     .for i = 0, i < 60, i = i + 1
        .byte >int(440*(2**((i+24-57)/12.0))*17.02841)
        .endfor
title   .text "STABLE RASTER"
msg     .text "THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG 0123456789 *** COMMODORE 64 ***    "
        .byte 0
