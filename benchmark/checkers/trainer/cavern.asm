; CAVERN: the game of the trainer task. The source never reaches the agent.
; The program is stored exclusive-ored; the loader at $0801 moves it to $6000.
KEY     = $5a
ptr     = $fb
playlo  = $7e00
playhi  = $7e01
air     = $7e02
airdiv  = $7e03
flag    = $7e04
scorelo = $7e05
scorehi = $7e06
seed    = $7e07
rocky   = $7e10
rocklo  = $7e14
rockhi  = $7e18
rockw   = $7e1c
pause   = $7e20
lives   = $7e3a
steps   = $7e3b

        * = $0801
        .word bend
        .word 1982
        .byte $9e
        .text "2064"
        .byte 0
bend    .word 0
        * = $0810
        sei
        ldx #0
        ldy #(bodyend-body+255)/256
ld1     lda packed,x
        eor #KEY
ld2     sta $6000,x
        inx
        bne ld1
        inc ld1+2
        inc ld2+2
        dey
        bne ld1
        jmp $6000
packed
        .logical $6000
body    cld
        lda #<irq
        sta $0314
        lda #>irq
        sta $0315
        lda #$7f
        sta $dc0d
        lda $dc0d
        lda #251
        sta $d012
        lda $d011
        and #$7f
        sta $d011
        lda #1
        sta $d01a
        sta $d019
        sta seed
        ldx #62
cs      lda shman,x
        sta $3000,x
        lda shrock,x
        sta $3040,x
        dex
        bpl cs
        lda #15
        sta $d418
        cli

title   jsr clear
        lda #0
        sta $d015
        sta $d020
        sta $d021
        ldx #0
t1      lda ttitle,x
        beq t2
        and #$3f
        sta $0400+8*40+16,x
        inx
        bne t1
t2      ldx #0
t3      lda tfire,x
        beq t4
        and #$3f
        sta $0400+14*40+10,x
        inx
        bne t3
t4      jsr frame
        inc seed
        lda $dc00
        and #16
        beq t4
t5      jsr frame
        inc seed
        lda $dc00
        and #16
        bne t5

        jsr clear
        ldx #0
g1      lda tstat,x
        beq g2
        and #$3f
        sta $0400,x
        inx
        bne g1
g2      ldx #39
g3      lda #160
        sta $0400+23*40,x
        lda #8
        sta $d800+23*40,x
        dex
        bpl g3
        lda #$57
        sta $0400+22*40+36
        lda #3
        sta $d800+22*40+36
        lda #0
        sta scorelo
        sta scorehi
        ldy #3
        sty lives
        jsr setup

main    jsr frame
        jsr sound
        jsr walk
        jsr valve
        jsr rocks
        jsr breathe
        jsr draw
        jsr status
        jsr hit
        bcc main
; hit by a rock
        jsr die
        dec lives
        beq over
        jsr setup
        jmp main

; the air is used up (called from breathe, never returns there)
noair   pla
        pla
        jsr die
        lda lives
        sec
        sbc #1
        sta lives
        bne alive
over    jsr status
        ldx #0
o1      lda tover,x
        beq o2
        and #$3f
        sta $0400+12*40+15,x
        inx
        bne o1
o2      ldy #120
o3      jsr frame
        dey
        bne o3
        jmp title
alive   jsr setup
        jmp main

; start position of man, rocks and air; used at each life
setup   lda #172
        sta playlo
        lda #0
        sta playhi
        sta airdiv
        lda #$60
        sta air
        ldx #2
s1      lda #0
        sta rocky,x
        lda first,x
        sta rockw,x
        dex
        bpl s1
        lda #7
        sta $d015
        lda #1
        sta $d027
        lda #15
        sta $d028
        sta $d029
        lda #$c0
        sta $07f8
        lda #$c1
        sta $07f9
        sta $07fa
        rts

die     lda #2
        sta $d020
        lda #$81
        sta $d412
        lda #$0a
        sta $d413
        lda #4
        sta $d40f
        ldy #40
d1      jsr frame
        dey
        bne d1
        lda #$80
        sta $d412
        lda #0
        sta $d020
        rts

walk    lda $dc00
        and #4
        bne w1
        lda playlo
        sec
        sbc #2
        sta playlo
        bcs w0
        dec playhi
w0      lda playhi
        bne w9
        lda playlo
        cmp #24
        bcs w9
        lda #24
        sta playlo
        rts
w1      lda $dc00
        and #8
        bne w9
        lda playlo
        clc
        adc #2
        sta playlo
        bcc w2
        inc playhi
w2      lda playhi
        beq w9
        lda playlo
        cmp #64
        bcc w9
        lda #64
        sta playlo
w9      rts

; the air valve at the right wall fills the bottle again
valve   lda playhi
        beq v9
        lda playlo
        cmp #48
        bcc v9
        lda #$60
        sta air
v9      rts

; two rocks, each aimed at the place of the man when it starts
rocks   ldx #1
r1      lda rocky,x
        bne r3
        dec rockw,x
        bne r9
        lda #40
        sta rocky,x
        lda playlo
        sta rocklo,x
        lda playhi
        sta rockhi,x
        jmp r9
r3      clc
        adc #2
        sta rocky,x
        cmp #226
        bcc r9
        lda #0
        sta rocky,x
        jsr rnd
        and #31
        ora #16
        sta rockw,x
        sed
        lda scorelo
        clc
        adc #5
        sta scorelo
        lda scorehi
        adc #0
        sta scorehi
        cld
r9      dex
        bpl r1
        rts

rnd     lda seed
        asl a
        bcc rn
        eor #$1d
rn      sta seed
        rts

breathe inc airdiv
        lda airdiv
        cmp #6
        bcc b9
        lda #0
        sta airdiv
        sed
        lda air
        sec
        sbc #1
        sta air
        cld
        bne b9
        jsr status
        jmp noair
b9      rts

hit     ldx #1
h1      lda rocky,x
        cmp #202
        bcc h9
        lda rocklo,x
        sec
        sbc playlo
        sta ptr
        lda rockhi,x
        sbc playhi
        beq h2
        cmp #$ff
        bne h9
        lda ptr
        cmp #$f2
        bcs hyes
        bcc h9
h2      lda ptr
        cmp #14
        bcc hyes
h9      dex
        bpl h1
        clc
        rts
hyes    sec
        rts

draw    lda playlo
        sta $d000
        lda #211
        sta $d001
        lda rocklo
        sta $d002
        lda rocky
        sta $d003
        lda rocklo+1
        sta $d004
        lda rocky+1
        sta $d005
        lda rockhi+1
        asl a
        ora rockhi
        asl a
        ora playhi
        sta $d010
        rts

status  lda scorehi
        ldx #6
        jsr two
        lda scorelo
        ldx #8
        jsr two
        lda air
        ldx #16
        jsr two
        lda lives
        ora #$30
        sta $0400+26
        rts
two     pha
        lsr a
        lsr a
        lsr a
        lsr a
        ora #$30
        sta $0400,x
        pla
        and #15
        ora #$30
        sta $0401,x
        rts

sound   inc steps
        lda steps
        and #15
        bne sn1
        lda #$20
        sta $d404
        lda steps
        lsr a
        lsr a
        lsr a
        lsr a
        and #7
        tax
        lda bass,x
        sta $d401
        lda #$09
        sta $d405
        lda #$21
        sta $d404
sn1     rts

clear   ldx #0
c1      lda #32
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
        bne c1
        rts

frame   lda flag
        beq frame
        lda #0
        sta flag
        rts

irq     lda #1
        sta $d019
        sta flag
        jmp $ea81

first   .byte 30,75,0
bass    .byte 4,4,6,4,7,6,5,3
ttitle  .text "CAVERN"
        .byte 0
tfire   .text "PRESS FIRE TO ENTER"
        .byte 0
tstat   .text "SCORE 0000  AIR 00  LIVES 0"
        .byte 0
tover   .text "GAME OVER"
        .byte 0
shman   .byte 0,60,0, 0,126,0, 0,126,0, 0,126,0, 0,60,0, 0,24,0, 1,255,128, 3,255,192
        .byte 3,126,192, 3,126,192, 3,126,192, 3,126,192, 0,126,0, 0,126,0, 0,102,0
        .byte 0,102,0, 0,102,0, 0,102,0, 0,102,0, 1,231,128, 1,231,128
shrock  .byte 0,126,0, 1,255,128, 7,255,224, 15,255,240, 15,255,240, 31,255,248, 31,255,248
        .byte 63,255,252, 63,255,252, 63,255,252, 63,255,252, 31,255,252, 31,255,248
        .byte 31,255,248, 15,255,248, 15,255,240, 7,255,240, 7,255,224, 1,255,192, 0,255,0, 0,60,0
bodyend
        .here
