; expect: rom-write
*=$C000
        lda #$36
        sta $01
        lda #0
        sta $e000
        rts
