; Fixture for convert_upic (data/ultimate/converters.md): reads the pixels of a converted 16 x 4 picture with the
; Upic addressing rule (byte column = x >> 1, even x in the low nibble, odd x in the high nibble) and shows each
; pixel as a coloured block on the text screen. Runs on VICE and on hardware. It does not run the border-racing
; renderer (that needs turbo and cycle-exact code, see data/ultimate/upic.md). The picture rows are 4 bytes per
; column here because the include holds the compact bitmap (column c at c * pic_height); in a full .bin the
; column stride is 256. The include text below is the verbatim output of convert_upic for this picture.
         * = $0801
         .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00   ; 10 SYS2061
start    lda #$00
         sta $d020
         sta $d021
         lda #$93
         jsr $ffd2                ; clear the screen
         lda #0
         sta $fc                  ; y
yloop    lda #0
         sta $fb                  ; x
xloop    lda $fb
         lsr
         asl
         asl                      ; (x >> 1) * 4, pic_height = 4
         clc
         adc $fc
         tax
         lda pic_bitmap,x
         sta $fd
         lda $fb
         and #1
         beq low
         lda $fd
         lsr
         lsr
         lsr
         lsr
         jmp store
low      lda $fd
         and #$0f
store    pha
         ldx $fc
         lda rowoff,x
         clc
         adc $fb
         tax
         pla
         sta $d800,x              ; colour RAM
         lda #$a0
         sta $0400,x              ; reverse space: the block takes the colour
         inc $fb
         lda $fb
         cmp #16
         bne xloop
         inc $fc
         lda $fc
         cmp #4
         bne yloop
loop     jmp loop
rowoff   .byte 0,40,80,120
; pic: 16 x 4 pixel picture from convert_upic (data/ultimate/converters.md)
pic_width = 16
pic_height = 4
pic_columns = 8
; pic_bitmap holds pic_columns columns of pic_height bytes (compact, no 256-byte column stride)
pic_palette:
    .byte $00,$00,$00,$ff,$ff,$ff,$81,$33,$38,$75,$ce,$c8,$8e,$3c,$97,$56
    .byte $ac,$4d,$2e,$2c,$9b,$ed,$f1,$71,$8e,$50,$29,$55,$38,$00,$c4,$6c
    .byte $71,$4a,$4a,$4a,$7b,$7b,$7b,$a9,$ff,$9f,$70,$6d,$eb,$b2,$b2,$b2
pic_bitmap:
    .byte $10,$32,$54,$76,$32,$54,$76,$98,$54,$76,$98,$ba,$76,$98,$ba,$dc
    .byte $98,$ba,$dc,$fe,$ba,$dc,$fe,$10,$dc,$fe,$10,$32,$fe,$10,$32,$54
