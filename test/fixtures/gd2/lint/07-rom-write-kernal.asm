; expect: rom-write
*=$C000
        lda #0
        sta $e000
        rts
