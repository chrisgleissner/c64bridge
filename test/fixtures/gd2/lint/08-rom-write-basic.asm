; expect: rom-write
*=$C000
        lda #$37
        sta $01
        lda #1
        sta $b000
        rts
