; expect: page-cross-branch
*=$C0FF
; @timed
tick:   nop
        lda #0
        beq tick
        rts
