; Scenario test program: sprite 0 moves one pixel right per frame while fire
; is held on port 2. Frame interrupt at raster line 251; frame clock label:
; frame_tick. Input goes through the test hook (testhook.asm).
start    sei
         lda #$7f         ; no CIA interrupts: the frame interrupt is the only one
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
         ldx #62          ; sprite 0 image at $2000: a filled block
         lda #$ff
fill     sta $2000,x
         dex
         bpl fill
         lda #$80         ; pointer $80 = $2000 in VIC bank 0
         sta $07f8
         lda #24
         sta $d000
         lda #100
         sta $d001
         lda #0
         sta $d010
         lda #1
         sta $d027
         sta $d015
         cli
main     lda flag
         beq main
         lda #0
         sta flag
         jsr th_poll
         lda th_joy       ; port 2, active low; bit 4 = fire
         and #$10
         bne main
         inc $d000
         bne main
         lda $d010
         eor #$01
         sta $d010
         jmp main
irq      lda #$01
         sta $d019
frame_tick jsr th_tick
         lda #1
         sta flag
         jmp $ea81        ; KERNAL: restore Y, X, A and return from interrupt
flag     .byte 0
         .include "../testhook/testhook.asm"
