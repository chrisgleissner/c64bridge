; Fuzz test program: sprite 0 walks left and right with the port 2 joystick (X from 24 to 200,
; starting at 40). Frame clock label: frame_tick. Planted defects, selected by the test with
; text replacement of the marker line below:
;   crash: left and fire held while X is at the left edge executes a JAM opcode.
;   ram:   start-up executes a JAM when the byte at $C000 (outside the program) reached 2 in an earlier start.
;   lock:  the same input sets "dead", after which the main loop ignores all input.
start    sei
;;INIT;;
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
         ldx #62
         lda #$ff
fill     sta $2000,x
         dex
         bpl fill
         lda #$80
         sta $07f8
         lda px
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
         lda dead
         bne main
         lda th_joy
         sta joy
         and #$04         ; left pressed when the bit is 0
         bne goright
         lda px
         cmp #24
         bne stepleft
         lda joy
         and #$10         ; fire pressed when the bit is 0
         bne goright
;;DEFECT;;
         jmp goright
stepleft dec px
goright  lda joy
         and #$08
         bne showx
         lda px
         cmp #200
         beq showx
         inc px
showx    lda px
         sta $d000
         jmp main
irq      lda #$01
         sta $d019
frame_tick jsr th_tick
         lda #1
         sta flag
         jmp $ea81
flag     .byte 0
dead     .byte 0
joy      .byte 0
px       .byte 40
         .include "../testhook/testhook.asm"
