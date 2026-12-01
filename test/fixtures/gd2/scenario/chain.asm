; Scenario test program with three raster interrupts per frame, chained through $0314 as in the
; game exemplar: irq_a at line 30, irq_b at line 121, irq_c at line 251. Each acknowledges $D019,
; sets the vector and line of the next one and counts its calls; irq_c then calls th_tick (frame
; clock label: frame_tick). Sprite 0 moves one pixel right per frame while fire is held on port 2.
start    sei
         lda #$7f         ; no CIA interrupts
         sta $dc0d
         lda $dc0d
         lda #<irq_a
         sta $0314
         lda #>irq_a
         sta $0315
         lda #30
         sta $d012
         lda $d011
         and #$7f
         sta $d011
         lda #$01
         sta $d01a
         lda #24
         sta $d000
         lda #100
         sta $d001
         lda #0
         sta $d010
         lda #1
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
irq_a    lda #$01
         sta $d019
         lda #<irq_b
         sta $0314
         lda #>irq_b
         sta $0315
         lda #121
         sta $d012
         inc cnt_a
         jmp $ea81
irq_b    lda #$01
         sta $d019
         lda #<irq_c
         sta $0314
         lda #>irq_c
         sta $0315
         lda #251
         sta $d012
         inc cnt_b
         jmp $ea81
irq_c    lda #$01
         sta $d019
         lda #<irq_a
         sta $0314
         lda #>irq_a
         sta $0315
         lda #30
         sta $d012
         inc cnt_c
frame_tick jsr th_tick
tick_ret lda #1
         sta flag
         jmp $ea81
flag     .byte 0
cnt_a    .byte 0
cnt_b    .byte 0
cnt_c    .byte 0
         .include "../testhook/testhook.asm"
