; c64bridge test hook, version 1 (c64://gamedev/test-hook). Portable subset.
; Call th_tick once per frame (frame interrupt), th_poll once per frame before the logic, read th_joy.
; Tape: 3-byte runs (frames 1-255, port 2 byte, port 1 byte); 0 ends it. th_halt: see th_tick.
th_frame .word 0          ; frames displayed, little-endian
th_mode  .byte 0          ; 0 = live input, 1 = replay from tape (host writes)
th_tape  .word 0          ; address of the next tape run (host writes)
th_halt  .word $ffff      ; th_tick spins while th_frame == th_halt; $ffff = never (host writes)
th_joy   .byte $ff,$ff    ; port 2, port 1; active low as $DC00, $DC01
th_run   .byte 0,0,0      ; current run: frames left, port 2, port 1
th_line  .byte 0,0,0      ; at the halt: raster line (low byte, $D011) and $D019
th_wait  .byte 0,0        ; raster wait after the halt: previous $D012, raster wraps left
th_read  .byte $bd,$ff,$ff,$60 ; lda tape,x and rts; th_play writes the tape address
th_tick  lda th_frame     ; halt here while th_frame == th_halt, so the host sees frame th_frame
         cmp th_halt
         bne th_go
         lda th_frame+1
         cmp th_halt+1
         bne th_go
         and th_frame     ; both bytes $ff: never halt
         cmp #$ff
         beq th_go
         lda $d019        ; note the VIC interrupt latches and where the frame stops
         sta th_line+2
th_note  lda $d012
         sta th_line
         lda $d011
         sta th_line+1
         lda $d012        ; the same line again: both reads were in one line
         cmp th_line
         bne th_note
th_spin  lda th_frame     ; spin until the host writes another th_halt
         cmp th_halt
         bne th_rel
         lda th_frame+1
         cmp th_halt+1
         beq th_spin
th_rel   lda $d012        ; released: wait for the raster line of the halt, at most six raster wraps
         sta th_wait      ; th_wait: previous $D012; th_wait+1: wraps left (two per frame at any CPU speed)
         lda #6
         sta th_wait+1
th_sync  lda $d012
         cmp th_wait
         sta th_wait
         bcs th_look      ; not lower than before: no wrap
         dec th_wait+1
         beq th_go        ; about three frames gone, line not seen: go on without the acknowledge
th_look  cmp th_line      ; the line of the halt (bit 8 in $D011 bit 7)
         bne th_sync
         lda $d011
         eor th_line+1
         bmi th_sync
         lda $d012        ; the same line again: both reads were in one line
         cmp th_line
         bne th_sync
         lda #$01         ; acknowledge the raster interrupt that latched while halted,
         bit th_line+2    ; unless it was pending before the halt
         bne th_go
         sta $d019
th_go    inc th_frame
         bne th_tickx
         inc th_frame+1
th_tickx rts
th_poll  lda th_mode
         bne th_play
         lda $dc00
         sta th_joy
         lda $dc01
         sta th_joy+1
         rts
th_play  lda th_run
         bne th_hold
         lda th_tape      ; put the tape address into th_read
         sta th_read+1
         lda th_tape+1
         sta th_read+2
         ldx #0
th_next  jsr th_read
         sta th_run,x
         inx
         cpx #3
         bne th_next
         lda th_run
         beq th_end
         lda th_run+1
         sta th_joy
         lda th_run+2
         sta th_joy+1
         clc              ; th_tape += 3
         lda th_tape
         adc #3
         sta th_tape
         bcc th_hold
         inc th_tape+1
th_hold  dec th_run
         rts
th_end   lda #$ff         ; tape end: no input, back to live mode
         sta th_joy
         sta th_joy+1
         dec th_mode
         rts
