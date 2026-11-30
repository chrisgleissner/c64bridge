; c64bridge test hook, version 1 (c64://gamedev/test-hook). Portable subset.
; The game calls th_tick once per displayed frame (frame interrupt) and
; th_poll once per frame before its logic, then reads th_joy, never the CIA.
; Tape: 3-byte runs (frames 1-255, port 2 byte, port 1 byte); 0 ends it.
th_frame .word 0          ; frames displayed, little-endian
th_mode  .byte 0          ; 0 = live input, 1 = replay from tape (host writes)
th_tape  .word 0          ; address of the next tape run (host writes)
th_joy   .byte $ff,$ff    ; port 2, port 1; active low as $DC00, $DC01
th_left  .byte 0          ; frames left in the current run
th_run   .byte 0,0,0      ; current run
th_tick  inc th_frame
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
th_play  lda th_left
         bne th_hold
         lda th_tape      ; patch the tape address into th_read
         sta th_read+1
         lda th_tape+1
         sta th_read+2
         ldx #0
th_read  lda $ffff,x
         sta th_run,x
         inx
         cpx #3
         bne th_read
         lda th_run
         beq th_end
         sta th_left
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
th_hold  dec th_left
         rts
th_end   lda #$ff         ; tape end: no input, back to live mode
         sta th_joy
         sta th_joy+1
         lda #0
         sta th_mode
         rts
