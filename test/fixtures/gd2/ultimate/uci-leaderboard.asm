; UCI network fixture, version 1 (data/ultimate/networking.md, data/ultimate/uci.md).
; Opens a TCP socket through the Ultimate Command Interface to the host test server
; (c64_test run_scenario, server: { kind: "leaderboard" }), sends one request line, reads the
; one-line reply, shows it on screen row 12 and stores the outcome in the result block.
; Subset of syntax that the built-in assembler and 64tass both accept.
;
; Run it with run_prg on an Ultimate with Command Interface = Enabled. It needs no other file.
; Not verified on hardware.
;
; Parameter block, inside the PRG right after the BASIC stub (labels in the label file; the host
; patches these bytes in the PRG before the run; defaults: 127.0.0.1 port 6464, request
; "SCORE C64 1234" + LF):
;   cfg_port    $0810   port, little-endian
;   cfg_hostlen $0812   length of the host text (at most 32)
;   cfg_host    $0813   host text, ASCII, 32 bytes reserved
;   cfg_reqlen  $0833   length of the request including the final LF (at most 64)
;   cfg_req     $0834   request line, ASCII, 64 bytes reserved
; Result block (RAM, written by the program):
;   res_code    $0340   0 not finished, 1 reply received, 2 UCI not detected, 3 OPEN_TCP failed,
;                       4 WRITE_SOCKET failed, 5 no reply, 6 command timeout
;   res_len     $0341   length of the reply text (at most 60; the program keeps only the first
;                       255 received bytes, count included, so longer replies are truncated)
;   res_text    $0342   reply text up to the LF, ASCII
;   res_stat    $037E   first 2 bytes of the last UCI status string

* = $0801
        .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00   ; 10 SYS2061

res_code    = $0340
res_len     = $0341
res_text    = $0342
res_stat    = $037e

uci_ctl     = $df1c
uci_cmd     = $df1d
uci_data    = $df1e
uci_stat    = $df1f
jiffy_mid   = $a1          ; jiffy clock bytes $A0-$A2, 60 ticks per second, advanced by the KERNAL IRQ
jiffy_low   = $a2

cmd         = $c000          ; command buffer, up to 100 bytes
cmd_len     = $c0ff
rsp         = $c100          ; response data, first 255 bytes kept
rsp_len     = $c0fe
handle      = $c0fd
tries       = $c0fc
start_hi    = $c0fb
start_lo    = $c0fa
t_hi        = $c0f9
t_lo        = $c0f8
plen        = $c0f7

        jmp main
cfg_port:
        .byte $40,$19                       ; port 6464
cfg_hostlen:
        .byte 9                             ; length of "127.0.0.1"
cfg_host:
        .byte $31,$32,$37,$2e,$30,$2e,$30,$2e,$31
        .byte 0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0   ; 32 bytes in all
cfg_reqlen:
        .byte 15                            ; length of the request
cfg_req:
        .byte $53,$43,$4f,$52,$45,$20,$43,$36,$34,$20,$31,$32,$33,$34,$0a   ; "SCORE C64 1234" LF
        .byte 0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0
        .byte 0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0
        .byte 0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0     ; 64 bytes in all
main:
        lda #0
        sta res_code
        sta res_len
        lda uci_cmd
        and #$7f
        cmp #$49
        beq detected
        lda #2
        sta res_code
        jmp finish
detected:
        jsr uci_reset
        ; OPEN_TCP: 03 07 <port lo> <port hi> <host>
        lda #3
        sta cmd
        lda #7
        sta cmd+1
        lda cfg_port
        sta cmd+2
        lda cfg_port+1
        sta cmd+3
        ldx #0
copyhost:
        cpx cfg_hostlen
        beq hostdone
        lda cfg_host,x
        sta cmd+4,x
        inx
        bne copyhost
hostdone:
        txa
        clc
        adc #4
        sta cmd_len
        jsr uci_exec
        bcc open_sent
        lda #6
        sta res_code
        jmp finish
open_sent:
        lda res_stat
        cmp #$30
        bne open_failed
        lda res_stat+1
        cmp #$30
        beq open_ok
open_failed:
        lda #3
        sta res_code
        jmp finish
open_ok:
        lda rsp
        sta handle
        ; WRITE_SOCKET: 03 11 <handle> <request>
        lda #3
        sta cmd
        lda #$11
        sta cmd+1
        lda handle
        sta cmd+2
        ldx #0
copyreq:
        cpx cfg_reqlen
        beq reqdone
        lda cfg_req,x
        sta cmd+3,x
        inx
        bne copyreq
reqdone:
        txa
        clc
        adc #3
        sta cmd_len
        jsr uci_exec
        bcs write_failed
        lda res_stat
        cmp #$30
        bne write_failed
        lda res_stat+1
        cmp #$30
        beq write_ok
write_failed:
        lda #4
        sta res_code
        jmp close_socket
write_ok:
        lda #5              ; until a reply arrives
        sta res_code
        lda #100
        sta tries
poll:
        ; READ_SOCKET: 03 10 <handle> <len lo> <len hi>, 512 bytes at most
        lda #3
        sta cmd
        lda #$10
        sta cmd+1
        lda handle
        sta cmd+2
        lda #0
        sta cmd+3
        lda #2
        sta cmd+4
        lda #5
        sta cmd_len
        jsr uci_exec
        bcs readdone
        lda res_stat
        cmp #$30
        bne again
        lda res_stat+1
        cmp #$30
        bne again
        lda rsp_len         ; count (2 bytes) plus at least one payload byte
        cmp #3
        bcs gotreply
again:
        dec tries
        bne poll
        jmp readdone
gotreply:
        lda rsp_len         ; payload = bytes received minus the 2-byte count
        sec
        sbc #2
        sta plen
        ldx #0
copyreply:
        cpx plen
        beq replydone
        lda rsp+2,x
        cmp #$0a
        beq replydone
        cpx #60
        beq replydone
        sta res_text,x
        inx
        jmp copyreply
replydone:
        stx res_len
        lda #1
        sta res_code
readdone:
close_socket:
        lda #3
        sta cmd
        lda #9
        sta cmd+1
        lda handle
        sta cmd+2
        lda #3
        sta cmd_len
        jsr uci_exec
finish:
        ; show the reply on screen row 12 (ASCII letters and digits map with AND #$3F)
        ldx #0
show:
        cpx res_len
        beq shown
        lda res_text,x
        cmp #$40
        bcc plain
        and #$3f
plain:
        sta $0400+12*40,x
        inx
        jmp show
shown:
        lda res_code
        ora #$30
        sta $0400+12*40+39
hang:
        jmp hang

; Waits for STATE idle, sends cmd[0..cmd_len-1], waits for the command to finish and reads every
; response block into rsp (first 255 bytes kept; rsp_len counts the kept bytes) and the status
; string into res_stat (first 2 bytes). All waits together are bounded by 25 s of jiffy time (a
; failed OPEN_TCP takes about 18 s). Carry set on timeout, after an abort.
uci_exec:
        lda #0
        sta rsp_len
        sta res_stat
        sta res_stat+1
        jsr start_timer
idlewait:
        lda uci_ctl
        and #$30
        beq idle
        jsr timed_out
        bcc idlewait
        jmp exec_timeout
idle:
        ldx #0
sendbyte:
        cpx cmd_len
        beq sent
        lda cmd,x
        sta uci_cmd
        inx
        jmp sendbyte
sent:
        lda #$01
        sta uci_ctl
waitbusy:
        lda uci_ctl
        and #$30
        cmp #$10
        bne ready
        jsr timed_out
        bcc waitbusy
exec_timeout:
        jsr abort
        sec
        rts
ready:
readdata:
        lda uci_ctl
        bpl datadone        ; bit 7 = DATA_AV
        lda uci_data
        ldy rsp_len
        cpy #255
        beq readdata        ; drop the rest
        sta rsp,y
        inc rsp_len
        jmp readdata
datadone:
        ldy #0
readstat:
        lda uci_ctl
        and #$40            ; bit 6 = STAT_AV
        beq statdone
        lda uci_stat
        cpy #2
        bcs readstat
        sta res_stat,y
        iny
        jmp readstat
statdone:
        lda uci_ctl
        and #$30
        pha
        lda #$02            ; DATA_ACC: release the block
        sta uci_ctl
        pla
        cmp #$30            ; data-more: another block follows
        beq waitbusy
        clc
        rts

; Startup handshake: write DATA_ACC while STATE is data-last or data-more (at most 16 times),
; then ABORT and clear the error flag.
uci_reset:
        ldx #16
drain:
        lda uci_ctl
        and #$30
        cmp #$20
        bcc drained
        lda #$02
        sta uci_ctl
        dex
        bne drain
drained:
        jsr abort
        rts

abort:
        lda #$04
        sta uci_ctl
        lda #$08
        sta uci_ctl
        rts

; Stores the jiffy time ($A1:$A2) as the start of a wait; rereads when the mid byte rolled over.
start_timer:
        lda jiffy_mid
        sta start_hi
        lda jiffy_low
        sta start_lo
        lda jiffy_mid
        cmp start_hi
        bne start_timer
        rts

; Carry set when 1500 jiffies (25 s) have passed since start_timer (16-bit difference).
timed_out:
        lda jiffy_mid
        sta t_hi
        lda jiffy_low
        sta t_lo
        lda jiffy_mid
        cmp t_hi
        bne timed_out
        lda t_lo
        sec
        sbc start_lo
        sta t_lo
        lda t_hi
        sbc start_hi
        cmp #5              ; limit $05DC = 1500
        bcc not_yet
        bne is_late
        lda t_lo
        cmp #$dc
        bcc not_yet
is_late:
        sec
        rts
not_yet:
        clc
        rts
