; Crash record handlers (c64://gamedev/crash-record, version 1), own copy for this game.
; The game vectors $0316 (BRK) and $0318 (NMI) here, and irq_c calls the watchdog check.
; crash_record is outside the game segments and survives a reset; start does not clear it.
crash_record = $CFF0

; KERNAL BRK path: stack from the top is Y, X, A, P, PC lo, PC hi.
brk_handler:
        cld              ; the interrupted code may have run with SED
        tsx
        lda $0103,x
        sta crash_record+3
        lda $0102,x
        sta crash_record+4
        lda $0101,x
        sta crash_record+5
        lda $0104,x
        sta crash_record+7
        sec
        lda $0105,x
        sbc #2
        sta crash_record+8
        lda $0106,x
        sbc #0
        sta crash_record+9
        txa
        clc
        adc #6
        sta crash_record+6
        lda #1
        jmp cr_finish

; KERNAL NMI path: A, X, Y live, stack from the top is P, PC lo, PC hi.
nmi_handler:
        cld              ; the interrupted code may have run with SED
        sta crash_record+3
        stx crash_record+4
        sty crash_record+5
        tsx
        lda $0101,x
        sta crash_record+7
        lda $0102,x
        sta crash_record+8
        lda $0103,x
        sta crash_record+9
        txa
        clc
        adc #3
        sta crash_record+6
        lda #2
        jmp cr_finish

; A = reason. Writes the common fields and halts with interrupts off.
cr_finish:
        sei
        sta crash_record+2
        lda $01
        sta crash_record+10
        lda th_frame
        sta crash_record+11
        lda th_frame+1
        sta crash_record+12
        lda #0
        sta crash_record+13
        sta crash_record+14
        sta crash_record+15
        lda #$c6
        sta crash_record
        lda #$52
        sta crash_record+1
cr_halt: jmp cr_halt

cr_heartbeat: .byte 0
cr_last:      .byte 0
cr_stall:     .byte 0
