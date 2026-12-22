; A small game for the tests of a pilot: the bee flies with joystick 2 to the flower (10 points) and must not touch the
; wasp, which flies from side to side. After 60 points comes level 2, in which the wasp is faster.
*=$0801
 !word basic
 !word 2026
 !byte $9e
 !text "2064"
 !byte 0
basic: !word 0
*=$0810
start: sei
 lda #$7f
 sta $dc0d
 lda #0
 sta $d020
 sta $d021
 sta state
 sta score
 sta score+1
 ldx #0
clear: lda #$20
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
 bne clear
 ldx #62
shape: lda #$ff
 sta $0340,x
 lda #$3c
 sta $0380,x
 dex
 bpl shape
 lda #$0d
 sta $07f8
 lda #$0e
 sta $07f9
 sta $07fa
 lda #7
 sta $d027
 lda #5
 sta $d028
 lda #2
 sta $d029
 ldx #9
title: lda press,x
 sta $0590,x
 dex
 bpl title
main: lda #251
wait: cmp $d012
 bne wait
 jsr frame_work
past: lda $d012
 cmp #251
 beq past
 jmp main

frame_work: lda state
 beq at_title
 cmp #3
 beq over
 jsr move_bee
 jsr move_wasp
 jsr touch
 jmp draw
at_title: lda $dc00
 and #$10
 bne over
 lda #1
 sta state
 lda #3
 sta lives
 ldx #9
 lda #$20
wipe: sta $0590,x
 dex
 bpl wipe
 lda #7
 sta $d015
over: rts

move_bee: lda $dc00
 lsr
 bcs no_up
 ldy beey
 cpy #60
 bcc no_up
 dec beey
 dec beey
no_up: lsr
 bcs no_down
 ldy beey
 cpy #220
 bcs no_down
 inc beey
 inc beey
no_down: lsr
 bcs no_left
 ldy beex
 cpy #30
 bcc no_left
 dec beex
 dec beex
no_left: lsr
 bcs no_right
 ldy beex
 cpy #250
 bcs no_right
 inc beex
 inc beex
no_right: rts

move_wasp: lda waspx
 clc
 adc waspdx
 sta waspx
 cmp #30
 bcc turn
 cmp #240
 bcc straight
turn: lda #0
 sec
 sbc waspdx
 sta waspdx
straight: rts

touch: lda flowerx
 sec
 sbc beex
 clc
 adc #6
 cmp #13
 bcs no_flower
 lda flowery
 sec
 sbc beey
 clc
 adc #6
 cmp #13
 bcs no_flower
 lda score
 clc
 adc #10
 sta score
 bcc same_page
 inc score+1
same_page: lda score
 cmp #60
 bne same_level
 lda #2
 sta state
 lda #3
 sta waspdx
same_level: inc flower
 lda flower
 and #7
 tax
 lda xs,x
 sta flowerx
 lda ys,x
 sta flowery
no_flower: lda pause
 beq awake
 dec pause
 rts
awake: lda waspx
 sec
 sbc beex
 clc
 adc #10
 cmp #21
 bcs safe
 lda waspy
 sec
 sbc beey
 clc
 adc #10
 cmp #21
 bcs safe
 lda #50
 sta pause
 dec lives
 bne safe
 lda #3
 sta state
safe: rts

draw: lda beex
 sta $d000
 lda beey
 sta $d001
 lda flowerx
 sta $d002
 lda flowery
 sta $d003
 lda waspx
 sta $d004
 lda waspy
 sta $d005
 rts

press: !byte 16,18,5,19,19,32,6,9,18,5
xs: !byte 60,200,120,230,40,180,90,150
ys: !byte 80,200,90,190,210,70,180,100
state: !byte 0
score: !word 0
lives: !byte 0
beex: !byte 140
beey: !byte 150
flowerx: !byte 60
flowery: !byte 80
flower: !byte 0
waspx: !byte 100
waspy: !byte 140
waspdx: !byte 1
pause: !byte 0
