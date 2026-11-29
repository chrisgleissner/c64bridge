; Bridge Card - the title and end card of the c64bridge showcase video. SPDX-License-Identifier: GPL-2.0-only
;
; PAL, ACME syntax, one raster interrupt per frame at line 251. Everything on screen follows from the number of
; interrupts since the start. The interrupt prepares the next frame; the main loop switches $D016 to the scroll
; position inside the blank rows above and below the scroller, so that no other row moves.

SCREEN  = $0400
COLOR   = $d800
LOGO    = 6                     ; first of the five logo rows
SCROLL  = SCREEN + 18 * 40
STILL   = $c8                   ; $D016: 40 columns, no scroll
ptr     = $fb
bits    = $fd
cells   = $fe

        * = $0801
        !byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00      ; 10 SYS2061

start:  sei
        cld
        lda #$7f
        sta $dc0d
        sta $dd0d
        lda $dc0d
        lda $dd0d
        lda #0
        sta $d020
        sta $d021
        sta $d015
        sta frame
        lda #$15                ; screen $0400, upper case character set
        sta $d018
        lda #STILL
        sta $d016
        sta scroll_d016

        ldx #0
.clear: lda #$20
        sta SCREEN,x
        sta SCREEN+$100,x
        sta SCREEN+$200,x
        sta SCREEN+$2e8,x
        lda #15
        sta COLOR,x
        sta COLOR+$100,x
        sta COLOR+$200,x
        sta COLOR+$2e8,x
        inx
        bne .clear

        ; the block letters: each glyph row holds three cells in bits 7-5
        lda #<(SCREEN + LOGO * 40 + 2)
        sta ptr
        lda #>(SCREEN + LOGO * 40 + 2)
        sta ptr+1
        ldx #0
.row:   ldy #0
.letter:
        lda glyphs,x
        sta bits
        lda #3
        sta cells
.cell:  lda #$20
        asl bits
        bcc .put
        lda #$a0
.put:   sta (ptr),y
        iny
        dec cells
        bne .cell
        iny                     ; the gap between letters
        inx
        cpy #36
        bne .letter
        lda ptr
        clc
        adc #40
        sta ptr
        bcc .same
        inc ptr+1
.same:  cpx #45
        bne .row

        ldx #0
.line1: lda server,x
        sta SCREEN + 13 * 40 + 10,x
        inx
        cpx #server_end - server
        bne .line1
        ldx #0
.line2: lda targets,x
        sta SCREEN + 15 * 40 + 9,x
        inx
        cpx #targets_end - targets
        bne .line2

        ldx #0
.strip: lda #$a0                ; the sixteen colours
        sta SCREEN + 24 * 40 + 12,x
        txa
        sta COLOR + 24 * 40 + 12,x
        inx
        cpx #16
        bne .strip

        ldx #0
.fill:  lda message,x
        sta SCROLL,x
        lda #14
        sta COLOR + 18 * 40,x
        inx
        cpx #40
        bne .fill
        stx position
        lda #7
        sta fine
        lda #$c7                ; 38 columns, scrolled by 7 pixels
        sta scroll_d016
        jsr wash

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
        lda #$ff
        sta $d019
        cli

main:   lda #190                ; row 17 is blank
.above: cmp $d012
        bne .above
        lda scroll_d016
        sta $d016
        lda #206                ; row 19 is blank
.below: cmp $d012
        bne .below
        lda #STILL
        sta $d016
        jmp main

irq:    cld
        lda #$01
        sta $d019
        inc frame
        dec fine                ; one pixel per frame
        bpl .scrolled
        lda #7
        sta fine
        ldx #0
.move:  lda SCROLL+1,x
        sta SCROLL,x
        inx
        cpx #39
        bne .move
        ldx position
        lda message,x
        sta SCROLL+39
        inx
        cpx #message_end - message
        bne .keep
        ldx #0
.keep:  stx position
.scrolled:
        lda fine
        ora #$c0
        sta scroll_d016
        jsr wash
        jmp $ea81

; the colour wash: the ramp entry advances by one per frame, per column and per row
wash:   lda frame
        and #15
        tay
        ldx #0
.column:
        lda ramp,y
        sta COLOR + LOGO * 40,x
        lda ramp+1,y
        sta COLOR + (LOGO + 1) * 40,x
        lda ramp+2,y
        sta COLOR + (LOGO + 2) * 40,x
        lda ramp+3,y
        sta COLOR + (LOGO + 3) * 40,x
        lda ramp+4,y
        sta COLOR + (LOGO + 4) * 40,x
        iny
        inx
        cpx #40
        bne .column
        rts

frame:       !byte 0
fine:        !byte 0
position:    !byte 0
scroll_d016: !byte 0

; C 6 4 B R I D G E, five rows
glyphs: !byte $e0,$e0,$a0,$c0,$c0,$e0,$c0,$e0,$e0
        !byte $80,$80,$a0,$a0,$a0,$40,$a0,$80,$80
        !byte $80,$e0,$e0,$c0,$c0,$40,$a0,$a0,$c0
        !byte $80,$a0,$20,$a0,$a0,$40,$a0,$a0,$80
        !byte $e0,$e0,$20,$c0,$a0,$e0,$c0,$e0,$e0

; the sixteen-step ramp, four times: the wash indexes it up to entry 15 + 39 + 4
ramp:   !byte $0e,$0e,$0e,$03,$03,$03,$0d,$0d,$01,$01,$0d,$0d,$03,$03,$03,$0e
        !byte $0e,$0e,$0e,$03,$03,$03,$0d,$0d,$01,$01,$0d,$0d,$03,$03,$03,$0e
        !byte $0e,$0e,$0e,$03,$03,$03,$0d,$0d,$01,$01,$0d,$0d,$03,$03,$03,$0e
        !byte $0e,$0e,$0e,$03,$03,$03,$0d,$0d,$01,$01,$0d,$0d,$03,$03,$03,$0e

; !scr writes lower case letters as the screen codes that the upper case set shows as capitals
server:      !scr "mcp server for vice"
server_end:
targets:     !scr "and ultimate hardware"
targets_end:
message:     !scr "        give your coding agent a c64 it can test on ... npx -y c64bridge@latest ... github.com/chrisgleissner/c64bridge ... "
message_end:
