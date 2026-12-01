; expect: kernal-banked-out
*=$C000
        sei
        lda #$35
        sta $01
        jsr $ffd2
        lda #$37
        sta $01
        cli
        rts
