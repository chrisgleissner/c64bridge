; Scenario test program: holding fire on port 2 starts a sound effect on SID voice 1
; (pulse wave, gated, master volume 15). The effect ends 20 frames later, when the
; frame interrupt releases the gate. Frame interrupt at raster line 251; frame clock
; label: frame_tick. Input goes through the test hook (testhook.asm).
start    sei
         lda #$7f
         sta $dc0d
         lda $dc0d
         lda #<irq
         sta $0314
         lda #>irq
         sta $0315
         lda #251
         sta $d012
         lda $d011
         and #$7f
         sta $d011
         lda #$01
         sta $d01a
         cli
main     lda flag
         beq main
         lda #0
         sta flag
         jsr th_poll
         lda th_joy
         and #$10
         bne main
         lda left         ; the effect is already sounding
         bne main
sfx_call jsr sfx_play
         jmp main
sfx_play lda #$0f
         sta $d418
         lda #$00
         sta $d405        ; attack 0, decay 0
         lda #$f0
         sta $d406        ; sustain 15, release 0
         lda #$00
         sta $d402
         lda #$08
         sta $d403        ; pulse width $0800
         lda #$00
         sta $d400
         lda #$20
         sta $d401        ; frequency $2000
         lda #$41
         sta $d404        ; pulse, gate on
         lda #20
         sta left
         rts
irq      lda #$01
         sta $d019
frame_tick jsr th_tick
         lda #1
         sta flag
         lda left
         beq done
         dec left
         bne done
         lda #$40
         sta $d404        ; gate off
done     jmp $ea81
flag     .byte 0
left     .byte 0
         .include "../testhook/testhook.asm"
