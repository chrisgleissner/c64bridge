; expect: kernal-banked-out
*=$C000
        lda #$34
        sta $01
        jmp $e544
