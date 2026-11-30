; Frame-budget fixture for profile_frame (roadmap T11).
; Frame interrupt at raster line 251 (label frame_tick, the frame clock). The main loop runs `work`
; once per frame. work is a counted loop of 1001 cycles from work to work_end: LDX #200 (2) plus 200
; iterations of DEX (2) and BNE (3, the last one 2): 2 + 200 * 5 - 1. Every 64th pass the main loop
; also runs `slow`, about 51,500 cycles (more than two frames), so main_tick does not run in the frame
; after the slow pass. Subset of syntax that the built-in assembler and 64tass both accept.
* = $C000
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
main_tick lda #0
         sta flag
         jsr work
         inc count
         lda count
         and #$3f
         bne main
         jsr slow
         jmp main
work     ldx #200
w1       dex
         bne w1
work_end rts
slow     ldy #40
s1       ldx #0
s2       dex
         bne s2
         dey
         bne s1
         rts
irq      lda #$01
         sta $d019
frame_tick lda #1
         sta flag
         jmp $ea81
flag     .byte 0
count    .byte 0
